#!/usr/bin/env python3
"""体系复杂度门禁（spec-015 阶段 D / 验收 7）。

守的是「半定量、只作刻画、不阻塞求解」这三句话：
  1. 摩尔质量解析（含括号、电荷、水合盐）与独立算式一致，解析不了就返回 None；
  2. 指标定义自洽：等分 n 态的香农熵 = ln n；richness 按 1e-9 阈值；
  3. 稀释不改变份额 ⇒ 熵与数均摩尔质量不变（定义使然，不是巧合）；
  4. 混合使 richness 不降、熵不降；重盐的数均摩尔质量更大；
  5. 指标是纯加法：缺失时 solved 出口与不带该字段时完全一致。

用法：packages/solver-worker/.venv/bin/python tests/complexity/test.py [repo_root]
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

REPO = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "packages" / "solver-worker" / "src"))

from st_solver_worker import complexity, solver  # noqa: E402

errors: list[str] = []


def check(cond: bool, msg: str) -> None:
    if not cond:
        errors.append(msg)
        print(f"[complexity] FAIL {msg}")


def sub(cid: str, conc: float, vol: float = 0.05) -> dict:
    return {"compound_id": cid, "concentration_mol_L": conc, "volume_L": vol}


def main() -> int:
    # ---------------------------------------------------------------- 1 摩尔质量
    cases = {
        "Na+": 22.990,
        "Cl-": 35.45,
        "H2O": 1.008 * 2 + 15.999,
        "MnO4-": 54.938 + 15.999 * 4,
        "Fe(OH)2+": 55.845 + 2 * (15.999 + 1.008),
        "Fe2(OH)2+4": 2 * 55.845 + 2 * (15.999 + 1.008),
        "CO3-2": 12.011 + 3 * 15.999,
        "CaSO4:2H2O": 40.078 + 32.06 + 4 * 15.999 + 2 * (2 * 1.008 + 15.999),
    }
    for formula, expect in cases.items():
        got = complexity.molar_mass(formula)
        check(got is not None, f"{formula} 解析失败")
        if got is not None:
            check(abs(got - expect) < 0.02, f"{formula} 摩尔质量 {got} ≠ 独立算式 {expect}")
    for bad in ["Xx2", "Ca(SO4", "", "??"]:
        check(complexity.molar_mass(bad) is None, f"非法式 {bad!r} 未被判为不可解析")
    print("[complexity] 摩尔质量解析通过（含括号/电荷/水合盐，非法式返回 None）")

    # ---------------------------------------------------------------- 2 定义自洽
    even = [{"species_id": f"A{i}", "concentration_mol_L": 1.0} for i in range(4)]
    cx = complexity.compute(even)
    check(cx is not None and cx["species_richness"] == 4, "richness 不是 4")
    check(abs(cx["shannon_entropy"] - math.log(4)) < 1e-3, f"等分 4 态熵 ≠ ln4：{cx['shannon_entropy']}")
    below = even + [{"species_id": "trace", "concentration_mol_L": 1e-12}]
    check(complexity.compute(below)["species_richness"] == 4, "低于 1e-9 的物种被计入 richness")
    check(complexity.compute([]) is None, "空体系仍返回指标")

    # ---------------------------------------------------------------- 3 稀释不变
    salt = solver.solve({"container_id": "cx-1", "timestamp_ms": 0,
                         "substances": [sub("sodium_chloride", 0.1)]}, root=REPO)
    dilute = solver.solve({"container_id": "cx-2", "timestamp_ms": 0,
                           "substances": [sub("sodium_chloride", 0.01)]}, root=REPO)
    a, b = salt.get("complexity"), dilute.get("complexity")
    check(a and b, "求解出口缺 complexity")
    if a and b:
        check(a["species_richness"] == b["species_richness"], "稀释改变了物种数（份额不变，不该变）")
        check(abs(a["shannon_entropy"] - b["shannon_entropy"]) < 0.05,
              f"稀释改变了香农熵：{a['shannon_entropy']} → {b['shannon_entropy']}")
        if "mean_molar_mass_g_mol" in a and "mean_molar_mass_g_mol" in b:
            check(abs(a["mean_molar_mass_g_mol"] - b["mean_molar_mass_g_mol"]) < 1.0,
                  f"稀释改变了数均摩尔质量：{a['mean_molar_mass_g_mol']} → {b['mean_molar_mass_g_mol']}")

    # ---------------------------------------------------------------- 4 混合与重盐
    mixed = solver.solve({"container_id": "cx-3", "timestamp_ms": 0,
                          "substances": [sub("sodium_chloride", 0.05), sub("calcium_chloride", 0.05)]},
                         root=REPO)
    m = mixed.get("complexity")
    check(m is not None, "混合体系缺 complexity")
    if m and a:
        check(m["species_richness"] >= a["species_richness"], "混合后物种数下降")
        check(m["shannon_entropy"] >= a["shannon_entropy"] - 0.02, "混合后熵显著下降")
    heavy = solver.solve({"container_id": "cx-4", "timestamp_ms": 0,
                          "substances": [sub("barium_chloride", 0.1)]}, root=REPO).get("complexity")
    if heavy and a:
        check(heavy["mean_molar_mass_g_mol"] > a["mean_molar_mass_g_mol"],
              f"BaCl₂ 的数均摩尔质量不大于 NaCl：{heavy['mean_molar_mass_g_mol']} vs {a['mean_molar_mass_g_mol']}")
    for tag, cx in [("NaCl", a), ("CaCl₂混合", m), ("BaCl₂", heavy)]:
        if cx:
            print(f"[complexity] {tag}: richness={cx['species_richness']} "
                  f"H={cx['shannon_entropy']} mean_molar_mass_g_mol={cx.get('mean_molar_mass_g_mol', '—')} "
                  f"coverage={cx['molar_mass_coverage']}")

    # ---------------------------------------------------------------- 5 纯加法
    for r in (salt, mixed):
        check(r["outcome"] == "solved", f"带 complexity 的体系出口变了：{r['outcome']}")
        check(r.get("complexity", {}).get("semi_quantitative") is True, "缺 semi_quantitative 标记")

    if errors:
        print(f"\n[complexity] {len(errors)} 条断言失败")
        return 1
    print("\n[complexity] 通过：摩尔质量解析、熵定义、稀释不变、混合/重盐单调、纯加法出口")
    return 0


if __name__ == "__main__":
    sys.exit(main())
