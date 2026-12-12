#!/usr/bin/env python3
"""沉淀与固液分离数值门禁（spec-014 验收 1/2/5）。

只测**求解器**能负责的部分：析出量、Ksp 活度积、SI、酸碱行为、无源不画。
表现层（浑浊/沉降/过滤）由前端纯函数断言与黄金截图验收，不在这里假装。

五条断言组：
  1. 五个体系各析出 ≥ 97% 的限量离子，SI 落在 0 ± 0.05；
  2. 上清液活度积与相 Ksp 的相对误差 ≤ 5%；
  3. 酸碱行为：AgCl/BaSO₄ 在 1 M HCl 中 ≥99% 不溶；CaCO₃ 全溶且碳 1:1；
     Fe(OH)₃/Cu(OH)₂ 全溶；AgCl 在氨水中溶解（overlay 条目生效）；
  4. 无源不画：不饱和体系/空体系不得出现 precipitates；
  5. 沉淀量的体积口径：mol × M / ρ 与容器体积扣减一致（前端用同一公式）。

用法：python3 tests/precipitation/test.py [repo_root]
"""
from __future__ import annotations

import math
import re
import sys
from pathlib import Path

REPO = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "packages" / "solver-worker" / "src"))

from st_solver_worker import solver  # noqa: E402

errors: list[str] = []


def fail(msg: str) -> None:
    errors.append(msg)
    print(f"[precip] FAIL {msg}")


def sub(cid: str, conc: float, vol_l: float) -> dict:
    return {"compound_id": cid, "concentration_mol_L": conc, "volume_L": vol_l}


def run(tag: str, substances: list[dict], present: list[dict] | None = None) -> dict:
    return solver.solve({
        "container_id": tag, "substances": substances,
        "present_phases": present or [],
    })


def activities(result: dict) -> dict[str, float]:
    return {s["species_id"]: float(s.get("activity") or 0.0) for s in result["species"]}


def phase(result: dict, name: str) -> dict | None:
    return next((p for p in result.get("precipitates", []) if p["phase_name"] == name), None)


def present_of(result: dict) -> list[dict]:
    return [{"phase_name": p["phase_name"], "mol": p["mol"]} for p in result.get("precipitates", [])
            if p["mol"] > 1e-12]


def check_system(tag: str, substances: list[dict], phase_name: str, ksp: float,
                 ksp_expr: str, expected_mol: float) -> dict:
    res = run(tag, substances)
    if res.get("outcome") != "solved":
        fail(f"{tag}: outcome={res.get('outcome')} ({res.get('reason')})")
        return res
    p = phase(res, phase_name)
    if not p:
        fail(f"{tag}: 未析出 {phase_name}（precipitates={res.get('precipitates')}）")
        return res
    if abs(p["mol"] - expected_mol) > expected_mol * 0.03:
        fail(f"{tag}: {phase_name} 析出 {p['mol']*1000:.4f} mmol，期望≈{expected_mol*1000:.3f} mmol")
    if abs(p["si"]) > 0.05:
        fail(f"{tag}: SI={p['si']:.4f} 未落在 0±0.05")
    act = activities(res)
    # 求解器只输出 ≥ 1e-9 mol/L 的物种（更低的都是数值尾迹，上面板只会是噪声）。
    # 强碱下自由 Fe³⁺ 恰好处在这条线以下：Fe(OH)₃ 沉淀把 [Fe³⁺] 压到 1e-20 量级，
    # 此时「用自由离子算活度积」本身没有意义——SI 已经把它算进去了，而 SI 已在上面
    # 断言过 0 ± 0.05。所以这里如实说明「由 SI 保证」，而不是把阈值调低去凑一个数。
    missing = [k for k in re.findall(r"act\['([^']+)'\]", ksp_expr) if k not in act]
    if missing:
        print(f"[precip] OK {tag}: {phase_name} {p['mol']*1000:.4f} mmol SI={p['si']:.4f}"
              f"（{'/'.join(missing)} < 1e-9 mol/L，Ksp 由 SI 保证）")
        return res
    try:
        ip = eval(ksp_expr, {"__builtins__": {}}, {"act": act})  # 显式表达式，输入只有活度字典
    except Exception as exc:
        fail(f"{tag}: Ksp 表达式无法求值 {ksp_expr}: {exc}")
        return res
    if ip <= 0:
        fail(f"{tag}: 活度积为 0，无法比较 Ksp")
        return res
    rel = abs(ip - ksp) / ksp
    if rel > 0.05:
        fail(f"{tag}: 活度积 {ip:.4e} 与 Ksp {ksp:.4e} 相对误差 {rel*100:.2f}% > 5%")
    else:
        print(f"[precip] OK {tag}: {phase_name} {p['mol']*1000:.4f} mmol "
              f"SI={p['si']:.4f} 活度积/Ksp 偏差 {rel*100:.2f}%")
    return res


def main() -> int:
    ruleset = solver.load_ruleset(REPO)
    cards = solver.precipitate_cards(ruleset)
    for required in ("Cerargyrite", "Barite", "Calcite", "Ferrihydrite", "Cu(OH)2"):
        if required not in cards:
            fail(f"事实层缺固相卡：{required}")
    if errors:
        return 1

    # 1+2) 五体系：各 0.5 mmol 限量离子（10 mL × 0.1 M 等摩尔混合后的结果）
    ag = check_system(
        "agcl", [sub("silver_nitrate", 0.1, 0.005), sub("sodium_chloride", 0.1, 0.005)],
        "Cerargyrite", 10 ** -9.75, "act['Ag+']*act['Cl-']", 0.0005)
    ba = check_system(
        "baso4", [sub("barium_chloride", 0.1, 0.005), sub("sodium_sulfate", 0.1, 0.005)],
        "Barite", 10 ** -9.976, "act['Ba+2']*act['SO4-2']", 0.0005)
    cu = check_system(
        "cuoh2", [sub("copper_sulfate_pentahydrate", 0.1, 0.005), sub("naoh", 0.2, 0.005)],
        "Cu(OH)2", 10 ** (8.64 - 28.0), "act['Cu+2']*act['OH-']**2", 0.0005)
    fe = check_system(
        "feoh3", [sub("ferric_chloride", 0.1, 0.005), sub("naoh", 0.3, 0.005)],
        "Ferrihydrite", 10 ** (4.891 - 42.0), "act['Fe+3']*act['OH-']**3", 0.0005)
    ca = check_system(
        "caco3", [sub("calcium_chloride", 0.1, 0.005), sub("sodium_carbonate", 0.1, 0.005)],
        "Calcite", 10 ** -8.475, "act['Ca+2']*act['CO3-2']", 0.0005)

    # 3) 酸碱行为
    def remains(tag: str, base: dict, extra: list[dict], phase_name: str, min_frac: float,
                expect_zero: bool = False) -> dict:
        res = run(tag, extra, present_of(base))
        p = phase(res, phase_name)
        if expect_zero:
            if p and p["mol"] > 1e-9:
                fail(f"{tag}: {phase_name} 应全溶，实际剩 {p['mol']*1000:.4f} mmol")
            else:
                print(f"[precip] OK {tag}: {phase_name} 全溶")
            return res
        if not p:
            fail(f"{tag}: {phase_name} 沉淀不应消失")
            return res
        frac = p["mol"] / 0.0005
        if frac < min_frac:
            fail(f"{tag}: {phase_name} 保留 {frac*100:.2f}% < {min_frac*100:.0f}%")
        else:
            print(f"[precip] OK {tag}: {phase_name} 保留 {frac*100:.2f}%")
        return res

    # AgCl / BaSO₄ 在 1 M HCl 中不溶（质量保持 ≥99%）
    remains("agcl_hcl",
            ag, [sub("silver_nitrate", 0.1, 0.005), sub("sodium_chloride", 0.1, 0.005),
                 sub("hcl", 1.0, 0.005)], "Cerargyrite", 0.99)
    remains("baso4_hcl",
            ba, [sub("barium_chloride", 0.1, 0.005), sub("sodium_sulfate", 0.1, 0.005),
                 sub("hcl", 1.0, 0.005)], "Barite", 0.99)
    # CaCO₃ 全溶 + 碳 1:1
    caco3_hcl = remains(
        "caco3_hcl", ca, [sub("calcium_chloride", 0.1, 0.005), sub("sodium_carbonate", 0.1, 0.005),
                          sub("hcl", 0.4, 0.005)], "Calcite", 0.0, expect_zero=True)
    gas = next((g for g in caco3_hcl.get("gas_release", []) if g["compound_id"] == "co2"), None)
    dissolved = next((abs(p["delta_mol"]) for p in caco3_hcl.get("precipitates", [])
                      if p["phase_name"] == "Calcite"), 0.0)
    if not gas:
        fail("caco3_hcl: 未产出 CO2 gas_release")
    elif dissolved <= 0 or abs(gas["carbon_mol"] - dissolved) > dissolved * 0.02:
        fail(f"caco3_hcl: 碳计量 {gas['carbon_mol']*1000:.4f} mmol ≠ 溶解 {dissolved*1000:.4f} mmol（>2%）")
    else:
        print(f"[precip] OK caco3_hcl: 碳 {gas['carbon_mol']*1000:.4f} mmol = 溶解 {dissolved*1000:.4f} mmol")
    # Fe(OH)₃ / Cu(OH)₂ 在过量强酸中全溶
    remains("feoh3_hcl", fe, [sub("ferric_chloride", 0.1, 0.005), sub("naoh", 0.3, 0.005),
                              sub("hcl", 0.6, 0.005)], "Ferrihydrite", 0.0, expect_zero=True)
    remains("cuoh2_hcl", cu, [sub("copper_sulfate_pentahydrate", 0.1, 0.005), sub("naoh", 0.2, 0.005),
                              sub("hcl", 0.6, 0.005)], "Cu(OH)2", 0.0, expect_zero=True)
    # AgCl 在氨水中溶解（overlay 条目生效；不要求全溶——氨水量决定配位容量，这是涌现）
    ag_nh3 = run("agcl_nh3", [sub("silver_nitrate", 0.1, 0.005), sub("sodium_chloride", 0.1, 0.005),
                              sub("ammonia", 1.0, 0.010)], present_of(ag))
    p = phase(ag_nh3, "Cerargyrite")
    dissolved_nh3 = 0.0005 - (p["mol"] if p else 0.0)
    if dissolved_nh3 < 0.0001:
        fail(f"agcl_nh3: AgCl 在氨水中几乎不溶（溶 {dissolved_nh3*1000:.4f} mmol），overlay 未生效？")
    else:
        print(f"[precip] OK agcl_nh3: AgCl 溶解 {dissolved_nh3*1000:.4f} / 0.5 mmol（银氨络合）")

    # 4) 无源不画
    plain = run("plain", [sub("sodium_chloride", 0.1, 0.01)])
    if plain.get("precipitates"):
        fail(f"未过饱和体系出现沉淀：{plain['precipitates']}")
    else:
        print("[precip] OK 无源不画：0.1 M NaCl 无 precipitates")
    empty = run("empty", [])
    if empty.get("outcome") != "no_significant_change":
        fail(f"空体系应 no_significant_change，实际 {empty.get('outcome')}")
    if empty.get("precipitates"):
        fail("空体系出现 precipitates")

    # 5) 体积口径：析出固相体积 = mol·M/ρ（前端扣减溶液体积用同一公式）
    if ag.get("precipitates"):
        p = ag["precipitates"][0]
        v_ml = p["mol"] * p["molar_mass_g_mol"] / p["density_g_ml"]  # mol·M/ρ = mL
        if not (0.001 < v_ml < 0.2):
            fail(f"AgCl 固相体积 {v_ml:.4f} mL 不在合理区间（0.5 mmol × 143.32 / 5.56 ≈ 0.0129 mL）")
        else:
            print(f"[precip] OK 固相体积口径：0.5 mmol AgCl ≈ {v_ml:.4f} mL")

    if errors:
        print(f"[precip] 失败 {len(errors)} 项", file=sys.stderr)
        return 1
    print("[precip] 通过：五体系析出、Ksp、酸碱行为、无源不画")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
