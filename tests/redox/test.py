#!/usr/bin/env python3
"""氧化还原解耦门禁（spec-015 阶段 C）。

守的是这条线：**氧化态由数据给，求解器不猜；电子转移是显式规则，不是一步跳终态**。

七条断言组：
  1. `redox` 块契约：必填字段缺失被 schema 拒绝；现有规则合法；
  2. 价态门禁：多价态元素裸写（`Fe` 而不是 `Fe(3)`）→ degraded 且 reason 指明；
     现有全部卡都不触发误报；
  3. 无还原剂：Fe(III) 溶液里 `Fe+2` 恒为 0，不被 redox 平衡「瞬移」；
  4. 刚加入还原剂（t=0）：转化量与产物都为 0，颜色与加之前一致；
  5. 随时间推进：f(t)=1−exp(−k·t) 单调上升，产物单调增加，颜色同步变浅；
  6. 守恒：Fe(3) 的减少量 == Fe(2) 的增加量；转化量不超过还原剂电子当量；
  7. 独立的 Fe(II) 溶液：`Fe+3` 为 0、近无色——价态由输入决定，不由平衡分配。

用法：packages/solver-worker/.venv/bin/python tests/redox/test.py [repo_root]
"""
from __future__ import annotations

import copy
import json
import math
import sys
from pathlib import Path

import jsonschema

REPO = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "packages" / "solver-worker" / "src"))

from st_solver_worker import colorimetry, solver  # noqa: E402

errors: list[str] = []
PATH_MM = 45.0


def check(cond: bool, msg: str) -> None:
    if not cond:
        errors.append(msg)
        print(f"[redox] FAIL {msg}")


def load_ruleset() -> dict:
    """真实 ruleset + 候选还原体系。

    候选卡（ascorbic_acid / ferrous_chloride）只改了内存里的 playable/review：
    它们还没被用户签核，物理数据本身不做任何改动——测试守的是机制，不是签核状态。
    """
    rs = solver.load_ruleset(REPO)
    # 两张卡已签核并物化进 ruleset（2026-12-11）；若尚未物化则从事实层直接补，
    # 保证本测试只依赖卡文件存在，不依赖物化时序。
    have = {c["compound_id"] for c in rs.get("compounds", [])}
    for cid in ("ascorbic_acid", "ferrous_chloride"):
        if cid in have:
            continue
        card = json.loads((REPO / "content" / "rules" / "neutralization" / "compounds" / f"{cid}.json")
                          .read_text(encoding="utf-8"))
        rs["compounds"].append(card)
    rule = json.loads((REPO / "content" / "rules" / "neutralization" / "rules"
                       / "fe3_reduction_by_ascorbic_acid.json").read_text(encoding="utf-8"))
    rs["reaction_rules"].append(rule)
    return rs


def solve(rs: dict, subs: list[dict], t: float | None = None) -> dict:
    system = {"container_id": "redox-test", "substances": subs, "temperature_K": 298.15}
    if t is not None:
        system["reaction_time_s"] = t
    return solver.solve(system, rs, REPO)


def species_map(out: dict) -> dict[str, float]:
    return {s["species_id"]: float(s["concentration_mol_L"]) for s in out.get("species", [])}


def color_of(out: dict) -> dict | None:
    return colorimetry.liquid_color(species_map(out), PATH_MM, root=REPO)


def main() -> int:
    rs = load_ruleset()
    rule_path = (REPO / "content" / "rules" / "neutralization" / "rules"
                 / "fe3_reduction_by_ascorbic_acid.json")
    rule = json.loads(rule_path.read_text(encoding="utf-8"))
    schema = json.loads((REPO / "schemas" / "reaction_rule.v1.schema.json").read_text(encoding="utf-8"))

    # ------------------------------------------------------------ 1 redox 契约
    jsonschema.validate(rule, schema)
    check(True, "现有 redox 规则应通过 schema")
    broken = copy.deepcopy(rule)
    del broken["redox"]["reductant"]
    try:
        jsonschema.validate(broken, schema)
        check(False, "缺 reductant 的 redox 规则未被 schema 拒绝")
    except jsonschema.ValidationError:
        check(True, "缺 reductant 的 redox 规则被拒")
    other_rule = copy.deepcopy(rule)
    other_rule["redox"]["electrons_per_reductant"] = 0
    try:
        jsonschema.validate(other_rule, schema)
        check(False, "electrons_per_reductant=0 未被拒绝")
    except jsonschema.ValidationError:
        check(True, "electrons_per_reductant=0 被拒")

    # ------------------------------------------------------------ 2 价态门禁
    check(solver.valence_violation(["ferric_chloride"], rs, REPO) is None,
          "ferric_chloride 已显式 Fe(3)，不应触发价态门禁")
    check(solver.valence_violation(["ferrous_chloride"], rs, REPO) is None,
          "ferrous_chloride 已显式 Fe(2)，不应触发价态门禁")
    bare = copy.deepcopy(rs)
    for c in bare["compounds"]:
        if c["compound_id"] == "ferric_chloride":
            c["properties"]["element_composition"] = {"Fe": 1, "Cl": 3}
    violation = solver.valence_violation(["ferric_chloride"], bare, REPO)
    check(violation == ("ferric_chloride", "Fe"),
          f"裸写 Fe 应被门禁捕获，实际 {violation}")
    out = solve(bare, [{"compound_id": "ferric_chloride", "concentration_mol_L": 0.1, "volume_L": 0.1}])
    check(out["outcome"] == "degraded", "裸写价态的体系应诚实降级")
    check("valence-undeclared" in str(out.get("reason", "")),
          f"降级原因须指明价态缺失，实际 {out.get('reason')!r}")
    print(f"[redox] 价态门禁 reason: {out.get('reason', '')[:70]}")

    # 现有 31 张卡全部不误报
    all_ids = [c["compound_id"] for c in solver.load_ruleset(REPO)["compounds"]]
    check(solver.valence_violation(all_ids, solver.load_ruleset(REPO), REPO) is None,
          "现有化合物卡中不应有裸写多价态元素")

    # ------------------------------------------------------------ 3 无还原剂
    fe3_only = [{"compound_id": "ferric_chloride", "concentration_mol_L": 0.1, "volume_L": 0.1}]
    out0 = solve(rs, fe3_only)
    m0 = species_map(out0)
    check(m0.get("Fe+2", 0.0) <= 1e-9,
          f"无还原剂时 Fe+2 必须为 0，实际 {m0.get('Fe+2')}")
    check("redox" not in out0, "无还原剂时不应产生 redox 记录")
    print(f"[redox] 无还原剂：Fe+2={m0.get('Fe+2', 0.0):.2e}  outcome={out0['outcome']}")

    # ------------------------------------------------------------ 4 t=0
    # 足量还原剂：10 mmol Fe(III) 需要 5 mmol 抗坏血酸（2 e⁻/分子），取 6 mmol（60 mL）。
    # 用 10 mL（1 mmol）只能还原 20%，剩下的 Fe(III) 仍把溶液染成黄棕——限量试剂的结果
    # 是对的，但那不是「褪色」的演示条件。
    with_vc = fe3_only + [{"compound_id": "ascorbic_acid", "concentration_mol_L": 0.1,
                           "volume_L": 0.06}]
    out_t0 = solve(rs, with_vc, 0.0)
    rep0 = (out_t0.get("redox") or [{}])[0]
    check(rep0.get("converted_mmol_per_L") == 0.0,
          f"t=0 转化量必须为 0，实际 {rep0.get('converted_mmol_per_L')}")
    check(species_map(out_t0).get("Fe+2", 0.0) <= 1e-9,
          "t=0 时 Fe+2 必须为 0（刚倒进去，还没反应）")
    c_before, c_zero = color_of(out0), color_of(out_t0)
    check(c_before is not None and c_zero is not None, "两条都应产生颜色指令")
    if c_before and c_zero:
        delta = max(abs(a - b) for a, b in zip(c_before["rgb"], c_zero["rgb"]))
        check(delta <= 8, f"t=0 的颜色应与未加还原剂几乎一致（实测最大通道差 {delta}）")

    # ------------------------------------------------------------ 5 单调推进
    fractions, converted, amax, rgbs = [], [], [], []
    for t in (0, 5, 15, 30, 60, 120, 300, 900):
        out = solve(rs, with_vc, float(t))
        rep = (out.get("redox") or [{}])[0]
        fractions.append(float(rep.get("fraction", 0.0)))
        converted.append(float(rep.get("converted_mmol_per_L", 0.0)))
        col = color_of(out)
        amax.append(col["absorbance_max"] if col else 0.0)
        rgbs.append(tuple(col["rgb"]) if col else (255, 255, 255))
    check(all(b >= a - 1e-12 for a, b in zip(fractions, fractions[1:])),
          f"fraction 必须单调不减，实际 {fractions}")
    check(all(b >= a - 1e-12 for a, b in zip(converted, converted[1:])),
          f"转化量必须单调不减，实际 {converted}")
    # A_max 的波长在两种价态之间会换：Fe(III) 水解物在可见区，Fe(II) 的峰在 950 nm。
    # 完全还原后 A_max 由 Fe(II) 的近红外尾部接管，可能比「还剩一点 Fe(III)」时略高
    # （实测 0.13781 → 0.13815，+0.25%）。所以判「整体显著下降」，不在末段卡死。
    check(all(b <= a + 0.02 for a, b in zip(amax, amax[1:])),
          f"A_max 应随还原进行而下降（允许末端换峰微升），实际 {amax}")
    check(amax[-1] < amax[1] * 0.5, f"5 分钟内 A_max 应有显著下降，实际 {amax}")
    # 黄棕 → 近无色/淡青：红通道权重下降（R 已饱和，看 G−R 与 B−R 的收窄更稳）
    check(rgbs[-1][1] - rgbs[-1][0] > rgbs[1][1] - rgbs[1][0],
          f"绿相对红应上升：{rgbs[1]} → {rgbs[-1]}")
    check(rgbs[-1][2] > rgbs[1][2], f"蓝通道应上升：{rgbs[1]} → {rgbs[-1]}")
    check(rgbs[-1][1] >= rgbs[1][1], f"绿通道应上升：{rgbs[1]} → {rgbs[-1]}")
    print(f"[redox] 演化：f={['%.3f' % f for f in fractions]}")
    print(f"[redox] 颜色：{rgbs[1]} → {rgbs[4]} → {rgbs[-1]}  A_max {amax[1]:.2f} → {amax[-1]:.2f}")

    # 解析解校验：t=ln2/k 时 fraction 应为 0.5
    k = float(rule["kinetics"]["rate_constant_25C"])
    half = solve(rs, with_vc, math.log(2) / k)
    rep_half = (half.get("redox") or [{}])[0]
    check(abs(float(rep_half.get("fraction", 0)) - 0.5) < 1e-6,
          f"半衰期处 fraction 应为 0.5，实际 {rep_half.get('fraction')}")

    # ------------------------------------------------------------ 6 守恒
    totals = {"Fe(3)": 10.0 / 0.11 * 1000 / 1000, "Cl": 30.0}
    fe_initial = totals["Fe(3)"]
    reports = solver._redox_transfer(
        {"substances": [{"compound_id": "ascorbic_acid", "concentration_mol_L": 0.1,
                         "volume_L": 0.01}], "reaction_time_s": 300.0},
        totals, rs, 0.11)
    check(len(reports) == 1, f"应只产出一条 redox 记录（规则去重），实际 {len(reports)}")
    fe_after = totals["Fe(3)"] + totals.get("Fe(2)", 0.0)
    check(abs(fe_after - fe_initial) < 1e-9,
          f"Fe 总量须守恒：{fe_initial:.6f} → {fe_after:.6f}")
    rep = reports[0]
    # 电子守恒：转移的 Fe 摩尔 × 1 e⁻  ==  VC 摩尔 × 2 e⁻
    n_red_mol = 0.1 * 0.01
    check(rep["converted_mmol_per_L"] * 0.11 / 1000 <= n_red_mol * 2 + 1e-12,
          f"转化量不得超过还原剂电子当量：{rep['converted_mmol_per_L']}")
    check(abs(rep["converted_mmol_per_L"] - rep["capacity_mmol_per_L"] * rep["fraction"]) < 1e-4,
          "converted 必须等于 capacity × fraction")
    print(f"[redox] 守恒：Fe(3) {fe_initial:.4f} → {totals['Fe(3)']:.4f} + Fe(2) {totals['Fe(2)']:.4f}")

    # 还原剂限量：VC 极少时 capacity 被电子当量卡住
    few = fe3_only + [{"compound_id": "ascorbic_acid", "concentration_mol_L": 0.1,
                       "volume_L": 0.001}]
    out_few = solve(rs, few, 900.0)
    rep_few = (out_few.get("redox") or [{}])[0]
    check(abs(rep_few.get("capacity_mmol_per_L", 0) - (0.1 * 0.001 * 2 * 1000 / 0.101)) < 1e-6,
          f"VC 限量时 capacity 应等于电子当量，实际 {rep_few.get('capacity_mmol_per_L')}")

    # ------------------------------------------------------------ 7 纯 Fe(II)
    out_fe2 = solve(rs, [{"compound_id": "ferrous_chloride", "concentration_mol_L": 0.1,
                          "volume_L": 0.1}])
    m_fe2 = species_map(out_fe2)
    check(m_fe2.get("Fe+3", 0.0) <= 1e-9,
          f"纯 Fe(II) 溶液不应自行出现 Fe+3，实际 {m_fe2.get('Fe+3')}")
    check(m_fe2.get("Fe+2", 0.0) > 0.09,
          f"Fe(II) 应几乎全部留在二价，实际 {m_fe2.get('Fe+2')}")
    col_fe2 = color_of(out_fe2)
    check(col_fe2 is not None, "0.1 M Fe(II) 应有一条（极淡的）颜色指令")
    if col_fe2:
        r, g, b = col_fe2["rgb"]
        check(g >= r, f"Fe(II) 不应偏红：{col_fe2['rgb']}")
        check(abs(g - b) <= 20, f"Fe(II) 应近无色（青绿极淡）：{col_fe2['rgb']}")
    print(f"[redox] 纯 Fe(II)：Fe+3={m_fe2.get('Fe+3', 0.0):.2e} rgb={col_fe2['rgb'] if col_fe2 else None}")

    if errors:
        print(f"\n[redox] 失败 {len(errors)} 项")
        return 1
    print("\n[redox] 通过：价态显式、无还原剂不瞬移、随时间推进、守恒且颜色联动")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
