#!/usr/bin/env python3
"""氧化还原电对世界模型门禁（spec-017）。

守的是范式线：**电对是数据原语，方向与限度由电势算出**，不写死反应方向、不写死现象、
不留 teaching 近似、有机还原剂只供电子与质子不进平衡网络。

十条验收断言（每条都能失败）：
  1. Fe³⁺/Fe²⁺ 单独存在：标准态 E=E°；无反应、无质子交换；
  2. Fe³⁺ + I⁻：ΔE=0.771−0.535>0，方向由电势推出（与输入顺序无关）、到平衡 ΔE→0；
  3. MnO₄⁻ 酸性 + Fe²⁺：紫褪色由 MnO₄⁻ 浓度下降经 Beer–Lambert 派生，无专用现象规则；
  4. MnO₄⁻ 还原消耗 8H⁺：质子收支按 m·ξ 结算，pH 随之上升；关掉质子账这条就红；
  5. 电对出口无 teaching（schema 与数据都不含教学近似字段）；
  6. 抗坏血酸独立路径：供电子 + 质子，不进 PHREEQC 元素账（无碳物种、pH 下降）；
  7. 全库无「银镜/斐林」等写死现象规则（静态扫描 + 注入自检会红）；
  8. 黄金截图 56–58 由真实链路脚本产出，脚本无 setState 注入终态（且已入指纹锁）；
  9. 数值守护：ΔE(ξ) 非单调时 solve_extent 抛错、求解器诚实降级（reason 前缀
     `redox non-monotonic:`），不给错误根；
  10. 多电对竞争压力（6 电对）：注入 Cu²⁺/Cu⁺ 与 CrO₄²⁻/Cr³⁺ 两个测试电对后，
      求解收敛（不触预算降级）、6 电对全部入账、投料正序/逆序结果一致。

用法：packages/solver-worker/.venv/bin/python tests/redox/test.py [repo_root]
"""
from __future__ import annotations

import copy
import hashlib
import json
import re
import sys
from pathlib import Path

import jsonschema

REPO = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "packages" / "solver-worker" / "src"))

from st_solver_worker import colorimetry, electrochem, solver  # noqa: E402

errors: list[str] = []
PATH_MM = 45.0


def check(cond: bool, msg: str) -> None:
    if not cond:
        errors.append(msg)
        print(f"[redox] FAIL {msg}")


def load_ruleset() -> dict:
    rs = solver.load_ruleset(REPO)
    if "redox_couples" not in rs:
        couples = []
        cdir = REPO / "content" / "electrochemistry" / "couples"
        for p in sorted(cdir.glob("*.json")):
            couples.append(json.loads(p.read_text(encoding="utf-8")))
        rs["redox_couples"] = couples
    return rs


def solve(rs: dict, subs: list[dict]) -> dict:
    system = {"container_id": "redox-test", "substances": subs, "temperature_K": 298.15}
    return solver.solve(system, rs, REPO)


def species_map(out: dict) -> dict[str, float]:
    return {s["species_id"]: float(s["concentration_mol_L"]) for s in out.get("species", [])}


def sub(cid: str, conc: float, vol: float) -> dict:
    return {"compound_id": cid, "concentration_mol_L": conc, "volume_L": vol}


def find_record(out: dict, oxidant: str, reductant: str) -> dict | None:
    for r in out.get("redox") or []:
        if r.get("oxidant_couple") == oxidant and r.get("reductant_couple") == reductant:
            return r
    return None


def main() -> int:
    rs = load_ruleset()
    rs_off = copy.deepcopy(rs)
    rs_off["redox_couples"] = []          # 关闭电对（基线与对照）
    couples = {c["couple_id"]: c for c in rs["redox_couples"]}
    sol_schema = json.loads((REPO / "schemas" / "solution_speciation.v1.schema.json")
                            .read_text(encoding="utf-8"))
    couple_schema = json.loads((REPO / "schemas" / "redox_couple.v1.schema.json")
                               .read_text(encoding="utf-8"))
    rule_schema = json.loads((REPO / "schemas" / "reaction_rule.v1.schema.json")
                             .read_text(encoding="utf-8"))

    # ------------------------------------------------------------ 0 电对数据契约
    for cid, c in couples.items():
        jsonschema.validate(c, couple_schema)
        check(c.get("signoff") == "signed", f"{cid}: 电对应已签核（signed）")
        check(bool((c.get("source") or {}).get("ref")) and
              bool((c.get("source") or {}).get("sha256")),
              f"{cid}: 来源锚点/哈希缺失")
        check(bool((c.get("review") or {}).get("reviewer")),
              f"{cid}: 签核缺 reviewer")
    print(f"[redox] 电对数据 {len(couples)} 条通过契约与签核检查")

    # ------------------------------------------------------------ 1 单独电对
    fe = couples["Fe3+/Fe2+"]
    e_std = electrochem.conditional_potential(
        fe, a_oxidized=1.0, a_reduced=1.0, ph=fe["E0_ph_basis"])
    check(abs(e_std - fe["E0_V"]) < 1e-12,
          f"标准活度下 E 应等于 E°，实际 {e_std} vs {fe['E0_V']}")
    fe_only = [sub("ferric_chloride", 0.1, 0.1)]
    out_fe = solve(rs, fe_only)
    check(not out_fe.get("redox"), f"Fe(III) 单独存在不应有 redox 记录：{out_fe.get('redox')}")
    check(species_map(out_fe).get("Fe+2", 0.0) <= 1e-9,
          f"无还原剂时 Fe+2 必须为 0，实际 {species_map(out_fe).get('Fe+2')}")
    out_fe_off = solve(rs_off, fe_only)
    check(abs(float(out_fe["ph"]) - float(out_fe_off["ph"])) < 1e-9,
          f"单独电对不应有质子交换：pH {out_fe['ph']} vs 关闭电对 {out_fe_off['ph']}")
    print(f"[redox] 1 单独 Fe(III)：E={e_std:.3f} V（=E°），无 redox 记录，pH 不变")

    # ------------------------------------------------------------ 2 Fe³⁺ + I⁻
    io = couples["I2/I-"]
    check(abs((fe["E0_V"] - io["E0_V"]) - 0.236) < 1e-6,
          f"标准电势差应 = 0.771−0.535 = 0.236，实际 {fe['E0_V'] - io['E0_V']}")
    mix = [sub("ferric_chloride", 0.1, 0.1), sub("potassium_iodide", 0.1, 0.05)]
    out_i = solve(rs, mix)
    rec = find_record(out_i, "Fe3+/Fe2+", "I2/I-")
    check(rec is not None, "Fe³⁺+I⁻ 应产出 Fe3+/Fe2+ → I2/I- 的 redox 记录")
    if rec:
        check(rec["direction"] == "oxidant_reduced", f"方向应由 ΔE>0 推出：{rec}")
        check(abs(rec["delta_E"]) <= 5e-4,
              f"平衡时 ΔE 应→0，实际 {rec['delta_E']}")
        check(rec["converted_mmol_per_L"] > 1.0, f"应有显著转化：{rec['converted_mmol_per_L']}")
        check(abs(rec["protons_exchanged"]) < 1e-9,
              f"Fe³⁺/I⁻ 两半反应都不带质子，质子交换应为 0：{rec['protons_exchanged']}")
    m_i = species_map(out_i)
    check(m_i.get("Fe+2", 0.0) > 0.02, f"应有 Fe²⁺ 生成：{m_i.get('Fe+2')}")
    check(m_i.get("I2", 0.0) > 0.01, f"应有 I₂ 生成：{m_i.get('I2')}")
    if rec:
        conv = float(rec["converted_mmol_per_L"])
        # 电子守恒：每 mol 转化 = 1 mol Fe³⁺ 还原 = 5? 不——Fe n=1，I₂ 半反应 2e/2I：
        # 转化 ξ 电子当量 = ξ → I₂ 生成 = ξ/2
        check(abs(m_i.get("I2", 0.0) * 1000.0 - conv / 2.0) <= max(0.02 * conv, 0.05),
              f"I₂ 生成应与电子守恒（ξ/2）：I₂={m_i.get('I2', 0) * 1000:.2f} mM, ξ={conv:.2f}")
        check(abs(m_i.get("Fe+2", 0.0) * 1000.0 - conv) <= max(0.02 * conv, 0.05),
              f"Fe²⁺ 生成应 = ξ：Fe²⁺={m_i.get('Fe+2', 0) * 1000:.2f} mM, ξ={conv:.2f}")
    # 换序即反：输入物质顺序颠倒，方向/产物不变（方向不是规则顺序给的）
    out_rev = solve(rs, list(reversed(mix)))
    rec_rev = find_record(out_rev, "Fe3+/Fe2+", "I2/I-")
    check(rec_rev is not None, "颠倒投料顺序仍应由同一电对方向反应")
    if rec and rec_rev:
        check(abs(rec_rev["converted_mmol_per_L"] - rec["converted_mmol_per_L"]) < 1e-3,
              f"转化量不应依赖投料顺序：{rec['converted_mmol_per_L']} vs "
              f"{rec_rev['converted_mmol_per_L']}")
    check(not any(isinstance(r.get("redox"), dict) for r in rs.get("reaction_rules") or []),
          "规则库不应再含逐反应写死的 redox 块")
    print(f"[redox] 2 Fe³⁺+I⁻：ΔE°=+0.236 V → Fe3+/Fe2+ 氧化 I2/I-；→ "
          f"ξ={rec['converted_mmol_per_L']:.2f} mM, I₂={m_i.get('I2', 0) * 1000:.2f} mM"
          if rec else "[redox] 2 缺记录")

    # ------------------------------------------------------------ 3 MnO₄⁻ + Fe²⁺ 紫褪色
    perm = [sub("potassium_permanganate", 0.02, 0.02), sub("ferrous_chloride", 0.1, 0.1)]
    out_mn_off = solve(rs_off, perm)
    out_mn = solve(rs, perm)
    m_before, m_after = species_map(out_mn_off), species_map(out_mn)
    check(m_before.get("MnO4-", 0.0) > 2e-3, f"反应前应有 MnO₄⁻：{m_before.get('MnO4-')}")
    check(m_after.get("MnO4-", 0.0) <= 1e-6,
          f"反应后 MnO₄⁻ 应耗尽：{m_after.get('MnO4-')}")
    rec_mn = find_record(out_mn, "MnO4-/Mn2+", "Fe3+/Fe2+")
    check(rec_mn is not None and rec_mn["direction"] == "oxidant_reduced",
          f"MnO₄⁻ 是氧化剂（电势更高）：{rec_mn}")
    if rec_mn:
        check(rec_mn["limit"] == "oxidant_depleted",
              f"MnO₄⁻ 限量应判 oxidant_depleted：{rec_mn['limit']}")
    # 紫褪色由物种浓度经 Beer–Lambert 派生：A(540) 随 MnO₄⁻ 消失而骤降
    a_before, _wl, _ = colorimetry.absorbance(m_before, PATH_MM, root=REPO)
    a_after, _wl2, _ = colorimetry.absorbance(m_after, PATH_MM, root=REPO)
    i540 = int(round(540 - 360))
    check(a_before[i540] > 50.0 * max(a_after[i540], 1e-9),
          f"A540 应随 MnO₄⁻ 耗尽而骤降：{a_before[i540]:.2f} → {a_after[i540]:.2f}")
    col_b = colorimetry.liquid_color(m_before, PATH_MM, root=REPO)
    col_a = colorimetry.liquid_color(m_after, PATH_MM, root=REPO)
    check(col_b is not None and col_a is not None, "两侧都应有液体颜色指令")
    if col_b and col_a:
        rb, ga, bb = col_b["rgb"]
        ra, gaa, ba = col_a["rgb"]
        check(rb > ga and bb > ga, f"反应前应呈紫红（R/B 高于 G）：{col_b['rgb']}")
        check(gaa > ba, f"反应后紫应褪去（不再是蓝>绿的紫色）：{col_a['rgb']}")
        print(f"[redox] 3 KMnO₄+Fe²⁺：A540 {a_before[i540]:.1f} → {a_after[i540]:.2f}，"
              f"rgb {col_b['rgb']} → {col_a['rgb']}")
    # 没有为这个反应写专用规则
    rule_cards = [p for p in (REPO / "content" / "rules").rglob("*.json")
                  if p.parent.name == "rules"]
    rules_text = "\n".join(p.read_text(encoding="utf-8") for p in rule_cards)
    check("MnO4" not in rules_text and "permanganate" not in rules_text,
          "反应规则里不应有 MnO4 专用规则")
    check('"redox"' not in rules_text, "规则卡里不应残留 redox 写死块")

    # ------------------------------------------------------------ 4 质子收支：MnO₄⁻ 耗 8H⁺
    # 用不带 Fe(III) 水解干扰的还原剂 I⁻：MnO₄⁻ + 5I⁻ + 8H⁺ → Mn²⁺ + (5/2)I₂ + 4H₂O
    # 净质子被消耗 → 无缓冲水中 pH 上升；若质子账不结算（m·ξ=0）两条断言都红。
    pm = [sub("potassium_permanganate", 0.02, 0.01), sub("potassium_iodide", 0.1, 0.05)]
    out_pm_off = solve(rs_off, pm)
    out_pm = solve(rs, pm)
    rec_pm = find_record(out_pm, "MnO4-/Mn2+", "I2/I-")
    check(rec_pm is not None, "KMnO₄+KI 应有 MnO4-/Mn2+ → I2/I- 记录")
    check(float(out_pm["ph"]) > float(out_pm_off["ph"]) + 1.0,
          f"还原消耗 H⁺ 应使 pH 上升：{out_pm_off['ph']:.2f} → {out_pm['ph']:.2f}")
    if rec_pm:
        conv = float(rec_pm["converted_mmol_per_L"])
        check(rec_pm["protons_exchanged"] < 0,
              f"MnO₄⁻ 还原应净消耗质子：{rec_pm['protons_exchanged']}")
        check(abs(rec_pm["protons_exchanged"] + 8.0 * conv) < 1e-6,
              f"质子收支应为 m·ξ = −8ξ：protons={rec_pm['protons_exchanged']} vs "
              f"−8×{conv:.6f}")
        check(abs(float(out_pm["ph"]) - float(out_pm_off["ph"])) > 1.0,
              "关掉质子收支（m=0）时这条 pH 关联会失败")
        check(rec_pm["protons_exchanged"] < 0 and float(out_pm["ph"]) > float(out_pm_off["ph"]),
              "交叉断言：质子消耗（<0）必须伴随 pH 上升（报告账与实际来源方向一致）")
        m_pm = species_map(out_pm)
        check(abs(m_pm.get("I2", 0.0) * 1000.0 - conv * 5.0 / 2.0) <= max(0.03 * conv, 0.01),
              f"I₂ 生成应满足电子守恒 5ξ/2：{m_pm.get('I2', 0) * 1000:.4f} vs {conv * 2.5:.4f}")
        print(f"[redox] 4 KMnO₄+KI：pH {out_pm_off['ph']:.2f} → {out_pm['ph']:.2f}，"
              f"ξ={conv:.4f} mM，protons={rec_pm['protons_exchanged']:.4f} mM")

    # ------------------------------------------------------------ 5 teaching 退役
    fe_vc = [sub("ferric_chloride", 0.1, 0.1), sub("ascorbic_acid", 0.1, 0.06)]
    outcomes = [out_i, out_mn, solve(rs, fe_vc), out_pm]
    for out in outcomes:
        check("redox" in out and len(out["redox"]) >= 1, "体系应产出 redox 出口")
        jsonschema.validate(out, sol_schema)
        check("teaching" not in json.dumps(out, ensure_ascii=False),
              "redox 出口不得携带 teaching 字段")
    redox_props = set(sol_schema["properties"]["redox"]["items"]["properties"].keys())
    check("teaching" not in redox_props, "solution_speciation.redox 契约不得再有 teaching")
    check("teaching" not in (rule_schema["$defs"]["Kinetics"].get("properties") or {}),
          "kinetics 契约不得再有 teaching")
    check("redox" not in (rule_schema.get("properties") or {}),
          "reaction_rule 契约不得再有写死 redox 块")
    for p in (REPO / "content" / "rules").rglob("*.json"):
        check("teaching" not in p.read_text(encoding="utf-8"),
              f"{p.name}: 数据里残留 teaching")
    print("[redox] 5 验收出口：schema 合规、全库无 teaching、无写死 redox 块")

    # ------------------------------------------------------------ 6 抗坏血酸独立路径
    vc_card = json.loads((REPO / "content" / "rules" / "neutralization" / "compounds"
                          / "ascorbic_acid.json").read_text(encoding="utf-8"))
    check("element_composition" not in (vc_card.get("properties") or {}),
          "抗坏血酸卡不得给 element_composition（D-017-11）")
    vc_couple = couples["dehydroascorbate/ascorbate"]
    check(vc_couple["path"] == "independent_organic"
          and "element" not in vc_couple and "oxidized_element" not in vc_couple,
          f"抗坏血酸电对应为独立有机路径且无元素键：{vc_couple}")
    out_vc = solve(rs, fe_vc)
    rec_vc = find_record(out_vc, "Fe3+/Fe2+", "dehydroascorbate/ascorbate")
    check(rec_vc is not None and rec_vc["direction"] == "oxidant_reduced",
          f"抗坏血酸应由电势路径还原 Fe³⁺：{rec_vc}")
    if rec_vc:
        conv_vc = float(rec_vc["converted_mmol_per_L"])
        check(conv_vc > 1.0, f"应有显著转化：{conv_vc}")
        # 抗坏血酸半反应 2H⁺/2e⁻，Fe 半反应 1e⁻/mol → 净释放 H⁺ = ξ
        check(rec_vc["protons_exchanged"] > 0,
              f"抗坏血酸氧化应释放质子：{rec_vc['protons_exchanged']}")
        check(abs(rec_vc["protons_exchanged"] - conv_vc) < 1e-4,
              f"净质子应为 ξ（2H⁺/2e⁻ ÷ Fe 1e⁻）：{rec_vc['protons_exchanged']} vs {conv_vc}")
    m_vc = species_map(out_vc)
    # 没有碳进入平衡网络：任何出口物种都不含 C 元素（Cl 的 C 不算：按元素式解析）
    c_species = [sid for sid in m_vc if "C" in (solver._species_elements(sid) or frozenset())]
    check(not c_species, f"独立路径不得把有机碳送进 PHREEQC 元素账：{c_species}")
    out_fe_base = solve(rs, [sub("ferric_chloride", 0.1, 0.1)])
    check(float(out_vc["ph"]) < float(out_fe_base["ph"]),
          f"释放质子应使 pH 低于单独 Fe(III)：{out_fe_base['ph']:.3f} → {out_vc['ph']:.3f}")
    if rec_vc:
        check(rec_vc["protons_exchanged"] > 0 and float(out_vc["ph"]) < float(out_fe_base["ph"]),
              "交叉断言：质子释放（>0）必须伴随 pH 下降（报告账与实际来源方向一致）")
    print(f"[redox] 6 抗坏血酸独立路径：ξ={rec_vc['converted_mmol_per_L']:.2f} mM，"
          f"H⁺释放 {rec_vc['protons_exchanged']:.2f} mM，pH "
          f"{out_fe_base['ph']:.2f}→{out_vc['ph']:.2f}，无碳物种"
          if rec_vc else "[redox] 6 缺记录")

    # ------------------------------------------------------------ 7 无写死现象规则
    forbidden = re.compile(r"银镜|斐林|fehling|silver[_ ]mirror|tollens", re.I)

    def scan_special(texts: list[tuple[str, str]]) -> list[str]:
        return [where for where, txt in texts if forbidden.search(txt)]

    corpus = [(str(p.relative_to(REPO)), p.read_text(encoding="utf-8"))
              for p in (REPO / "content" / "rules").rglob("*.json")]
    for name in ("solver.py", "phenomena.py"):
        p = REPO / "packages" / "solver-worker" / "src" / "st_solver_worker" / name
        corpus.append((name, p.read_text(encoding="utf-8")))
    hits = scan_special(corpus)
    check(not hits, f"全库不得有银镜/斐林专用规则或特判：{hits}")
    fake = [("injected", json.dumps({"rule_id": "silver_mirror_demo",
                                     "note": "银镜反应，用于自检"})),
            ("injected2", "def fehling_test(): pass")]
    check(len(scan_special(fake)) == 2, "注入专用规则时扫描必须判红（自检）")
    print(f"[redox] 7 写死现象扫描：{len(corpus)} 份文件 0 命中；注入自检 2/2 命中")

    # ------------------------------------------------------------ 8 黄金截图 56–58
    script = REPO / "tests" / "visual-baseline" / "capture-redox.mjs"
    check(script.exists(), "缺 tests/visual-baseline/capture-redox.mjs")
    if script.exists():
        txt = script.read_text(encoding="utf-8")
        shots = ["56-permanganate-fade.png", "57-iodine-brown.png", "58-fe-redox.png",
                 "59-redox-panel.png"]
        for name in shots:
            check(name in txt, f"截图脚本未产出 {name}")
        check("setState" not in txt,
              "截图脚本不得用 setState 注入终态（颜色必须由真实求解链路派生）")
        check("solveContainer" in txt, "截图脚本必须走真实求解链路 solveContainer")
        check("redox_elapsed_s" not in txt and "reaction_time_s" not in txt,
              "截图脚本不得再依赖时间轴参数（017 瞬时平衡）")
        check("29-redox-ascorbic.png" not in txt,
              "29 号旧时间轴截图应退役（由 56–58 承接）")
        check("redox-item" in txt and "data-direction" in txt and "redox-scale" in txt,
              "59 号面板截图必须以真实 DOM 核对物种面板的氧化还原区块（数据属性/电势尺）")
        # 指纹锁：56–58 一旦产出即入 golden-sha256.json，逐张校验存在/字节/哈希
        lock_path = REPO / "tests" / "visual-baseline" / "golden-sha256.json"
        lock = json.loads(lock_path.read_text(encoding="utf-8"))
        arts = lock.get("artifacts") or {}
        for name in shots:
            check(name in arts, f"{name} 未入 golden-sha256.json 指纹锁")
            if name in arts:
                fp = REPO / "tests" / "visual-baseline" / name
                if not fp.exists():
                    check(False, f"缺黄金截图 {name}")
                else:
                    raw = fp.read_bytes()
                    check(len(raw) == arts[name].get("bytes"),
                          f"{name} 字节数不符：{len(raw)} vs {arts[name].get('bytes')}")
                    sha = hashlib.sha256(raw).hexdigest()
                    check(sha == arts[name].get("sha256"),
                          f"{name} sha256 不符：{sha[:12]} vs {arts[name].get('sha256', '')[:12]}")
        if not (REPO / "tests" / "visual-baseline" / "29-redox-ascorbic.png").exists():
            print("[redox] 8 29 号旧截图已退役；56–59 已入指纹锁")
        else:
            check(False, "29-redox-ascorbic.png 应退役删除（时间轴口径已作废）")

    # ------------------------------------------------------------ 9 数值守护：非单调 → 降级
    import math
    f_nonmono = lambda x: 1.1 - 2.0 * x + 0.5 * math.exp(-((x - 0.625) / 0.03) ** 2)
    try:
        electrochem.solve_extent(f_nonmono, 1.0)
        check(False, "非单调 ΔE(ξ) 应触发 NonMonotonicError（二分假设守护失效）")
    except electrochem.NonMonotonicError as exc:
        print(f"[redox] 9 非单调守护触发：{exc}")
    orig_solve_extent = electrochem.solve_extent

    def _inject_nonmono(*_a, **_k):
        raise electrochem.NonMonotonicError("injected non-monotonic response")

    electrochem.solve_extent = _inject_nonmono
    try:
        out_deg = solve(rs, mix)
    finally:
        electrochem.solve_extent = orig_solve_extent
    check(out_deg.get("outcome") == "degraded",
          f"非单调响应应走 degraded，实际 outcome={out_deg.get('outcome')}")
    check(str(out_deg.get("reason") or "").startswith("redox non-monotonic:"),
          f"降级 reason 应以 redox non-monotonic: 开头，实际 {out_deg.get('reason')!r}")
    check(solve(rs, mix).get("outcome") != "degraded", "恢复后同一体系应正常求解（降级由注入触发）")

    # ------------------------------------------------------------ 10 多电对竞争压力（6 电对）
    def _stress_couple(cid, ox, red, el_ox, el_red, ext, n, m, e0):
        return {
            "schema_version": "st.redox_couple.v1", "couple_id": cid,
            "oxidized_species": ox, "reduced_species": red,
            "path": "aqueous_network", "element": el_ox.split("(")[0],
            "oxidized_element": el_ox, "reduced_element": el_red,
            "oxidized_species_coeff": 1, "reduced_species_coeff": 1,
            "extent_element_mol": ext, "n_electrons": n, "n_protons": m,
            "E0_V": e0, "E0_ph_basis": 0.0,
            "source": {"kind": "test", "ref": "tests/redox 压力用例（非内容库签核数据）",
                       "license": "CC0-1.0", "snapshot_date": "2026-12-20", "sha256": "test"},
            "review": {"reviewer": "test", "date": "2026-12-20"},
            "signoff": "signed", "rule_revision": 1, "note": "压力用例临时电对",
        }

    rs_stress = copy.deepcopy(rs)
    rs_stress["redox_couples"] = list(rs_stress["redox_couples"]) + [
        # CrO4²⁻ + 8H⁺ + 3e⁻ → Cr³⁺ + 4H₂O（E°≈+1.35 V）；Cu²⁺ + e⁻ → Cu⁺（E°≈+0.159 V）
        _stress_couple("CrO4-2/Cr+3", "CrO4-2", "Cr+3", "Cr(6)", "Cr(3)", 1, 3, 8, 1.35),
        _stress_couple("Cu+2/Cu+", "Cu+2", "Cu+", "Cu(2)", "Cu(1)", 1, 1, 0, 0.159),
    ]
    stress_subs = [
        sub("potassium_permanganate", 0.02, 0.02), sub("potassium_dichromate", 0.05, 0.03),
        sub("ferric_chloride", 0.1, 0.05), sub("copper_sulfate_pentahydrate", 0.05, 0.05),
        sub("potassium_iodide", 0.1, 0.08), sub("ascorbic_acid", 0.1, 0.06),
    ]
    out_fwd = solve(rs_stress, stress_subs)
    out_rev = solve(rs_stress, list(reversed(stress_subs)))
    check(out_fwd.get("outcome") == "solved" and out_rev.get("outcome") == "solved",
          f"6 电对竞争应收敛（不触预算/轮次降级）：fwd={out_fwd.get('outcome')}/"
          f"{out_fwd.get('reason')} rev={out_rev.get('outcome')}/{out_rev.get('reason')}")
    recs_fwd = out_fwd.get("redox") or []
    recs_rev = out_rev.get("redox") or []
    check(len(recs_fwd) >= 10, f"6 电对应产出多条平衡记录：{len(recs_fwd)} 条")
    involved = {r["oxidant_couple"] for r in recs_fwd} | {r["reductant_couple"] for r in recs_fwd}
    check(len(involved) == 6, f"6 个电对都应参与（入账）：{sorted(involved)}")
    mn_dh = find_record(out_fwd, "MnO4-/Mn2+", "dehydroascorbate/ascorbate")
    check(mn_dh is not None and mn_dh["direction"] == "oxidant_reduced"
          and mn_dh["limit"] == "oxidant_depleted",
          f"最强氧化剂 MnO₄⁻ 应优先吃掉抗坏血酸并耗尽：{mn_dh}")

    def _sig(out: dict) -> list[tuple]:
        return sorted((r["oxidant_couple"], r["reductant_couple"], r["direction"], r["limit"],
                       round(r["converted_mmol_per_L"], 5))
                      for r in (out.get("redox") or []))

    check(_sig(out_fwd) == _sig(out_rev),
          "6 电对竞争的结果不得依赖投料顺序（正序 vs 逆序逐条一致）")
    check(abs(float(out_fwd["ph"]) - float(out_rev["ph"])) < 1e-9,
          f"正/逆序 pH 应一致：{out_fwd['ph']} vs {out_rev['ph']}")
    print(f"[redox] 10 6 电对竞争：records={len(recs_fwd)}，involved={len(involved)}，"
          f"pH={float(out_fwd['ph']):.4f}，正序/逆序一致；MnO₄⁻→抗坏血酸 ξ="
          f"{mn_dh['converted_mmol_per_L']:.3f} mM（耗尽）" if mn_dh else "[redox] 10 缺记录")

    if errors:
        print(f"\n[redox] 失败 {len(errors)} 项")
        return 1
    print("\n[redox] 通过：电对数据驱动、能斯特判向、质子收支进账、无 teaching、无写死现象")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
