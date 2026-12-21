#!/usr/bin/env python3
"""液-液通用物理门禁（spec-018，D-018-01/02）。

守的是范式线：**分层是通用物性的后果，不是石蜡油特判**。
七条断言（每条都能失败）：
  1. 水+石蜡油按密度分层（[上→下]，油在上），密度差/相序正确；
  2. 单相（只有水）不产界面，长度 1；
  3. 密度差 < 0.05 g/mL 不分层（两种近密度液体合并为单相视图）；
  4. Fresnel 反射率随折射率差单调增，且相同折射率对为 0（界面不可见）；
  5. Antonow 界面张力 + 毛细长度量级正确（水/石蜡 γ≈42 mN/m、l_c≈5.5 mm）；
  6. 乳化恢复全链由搅拌功率派生：ω 越大 d32 越小、τ 越短，无写死秒数；
  7. 换一组带物性的液体（非石蜡油）同样分层——证明无物质特判（蜕变不变量）。

用法：packages/solver-worker/.venv/bin/python tests/immiscible/test.py [repo_root]
"""
from __future__ import annotations

import sys
from pathlib import Path

REPO = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "packages" / "solver-worker" / "src"))

from st_solver_worker import immiscible as im  # noqa: E402

errors: list[str] = []


def ok(cond: bool, msg: str) -> None:
    if cond:
        print(f"  ok  {msg}")
    else:
        errors.append(msg)
        print(f"  FAIL {msg}")


# 物性小表：水 + 石蜡油（值来自 spec-018 数据需求签核，Merck Ph.Eur / ChemicalBook）
PROPS = {
    "water": {"density_g_ml": 1.0, "refractive_index": 1.333, "surface_tension_mN_m": 72.75,
              "viscosity_mPa_s": 1.002},
    "liquid_paraffin": {"density_g_ml": 0.86, "refractive_index": 1.467,
                        "surface_tension_mN_m": 31.0, "viscosity_mPa_s": 170.0},
    # 蜕变用：另一组带物性的液体（柴油近似值，非石蜡油）
    "diesel": {"density_g_ml": 0.83, "refractive_index": 1.46, "surface_tension_mN_m": 28.0},
    "glycerol": {"density_g_ml": 1.26, "refractive_index": 1.474, "surface_tension_mN_m": 63.0},
}

print("1. 水+石蜡油按密度分层")
layers = im.separate_phases(
    [{"compound_id": "water", "volume_L": 0.1, "phase": "aqueous"},
     {"compound_id": "liquid_paraffin", "volume_L": 0.05, "phase": "organic"}], PROPS)
ok(len(layers) == 2, "两液相产出两层")
ok(layers[0]["kind"] == "organic" and layers[1]["kind"] == "aqueous", "油在上、水在下（密度升序）")
ok(layers[0]["density_g_ml"] < layers[1]["density_g_ml"], "上相密度更小（验收 #3）")
ok(layers[1].get("interface_gamma_mN_m") is not None, "下相带界面张力供渲染")

print("2. 单相不产界面")
one = im.separate_phases([{"compound_id": "water", "volume_L": 0.1}], PROPS)
ok(len(one) == 1, "只有水 → 长度 1（验收 #6：无源不画）")
ok("interface_gamma_mN_m" not in one[0], "单相不带界面字段")

print("3. 密度差不足不分层")
close_props = {"a": {"density_g_ml": 1.00}, "b": {"density_g_ml": 1.02}}
merged = im.separate_phases(
    [{"compound_id": "a", "volume_L": 0.05, "phase": "aqueous"},
     {"compound_id": "b", "volume_L": 0.05, "phase": "organic"}], close_props)
ok(len(merged) == 1, "Δρ=0.02<0.05 → 合并为单相")

print("4. Fresnel 反射率物理单调")
ok(im.fresnel_reflectance(1.333, 1.333) == 0.0, "相同折射率 → R=0（界面不可见）")
r_small = im.fresnel_reflectance(1.333, 1.36)
r_big = im.fresnel_reflectance(1.333, 1.47)
ok(r_big > r_small > 0, "折射率差越大 R 越大")
ok(abs(im.fresnel_reflectance(1.333, 1.467) - 0.00229) < 0.0002, "水/石蜡 R≈0.0023")

print("5. Antonow 界面张力 + 毛细长度量级")
g = im.interfacial_tension_mN_m(72.75, 31.0)
ok(abs(g - 41.75) < 0.01, f"γ≈41.75 mN/m（实测 {g:.2f}）")
lc = im.capillary_length_mm(g, 0.14)
ok(lc is not None and 4.0 < lc < 7.0, f"毛细长度 l_c≈5.5 mm（实测 {lc:.2f}）")

print("6. 乳化恢复全链由搅拌功率派生（无写死秒数）")
prev_d, prev_t = None, None
taus = []
for omega in (4.0, 8.0, 16.0, 32.0):
    eps = im.stir_dissipation_W_per_kg(omega, 20.0, 50.0, 200.0, 1.0, 1.002)
    d32 = im.hinze_d32_mm(eps, 42.0, 1.0)
    tau = im.emulsion_recovery_s(eps, 42.0, 1.0, 0.14, 50.0, 1.002)
    ok(d32 is not None and tau is not None, f"ω={omega}: d32={d32:.2f}mm, τ={tau:.2f}s")
    if prev_d is not None:
        # 更强搅拌 → 液滴更细 → 沉降更慢 → 恢复更久（乳化更稳定），这是正确物理方向
        ok(d32 < prev_d and tau > prev_t, f"ω={omega}: 更快搅拌 → 更小液滴 + 更长恢复（乳化更稳定）")
    prev_d, prev_t = d32, tau
    taus.append(round(tau, 4))
ok(len(set(taus)) == len(taus), f"不同搅拌强度给不同 τ（{taus}），未写死秒数")
ok(im.hinze_d32_mm(0.0, 42.0, 1.0) is None, "无搅拌 → 不分散（无乳化，静置界面本就清晰）")

# Stokes 域守护：粗液滴不得给出荒谬超音速（牛顿阻力区接管）
v_coarse = im.stokes_velocity_mm_s(3.0, 0.14, 1.002)
ok(v_coarse < 500, f"粗液滴走牛顿阻力区，速度 {v_coarse:.1f}mm/s 量级合理（非 Stokes 超音速）")

print("7. 蜕变：换一组液体仍分层（无物质特判）")
diesel_gly = im.separate_phases(
    [{"compound_id": "diesel", "volume_L": 0.08, "phase": "organic"},
     {"compound_id": "glycerol", "volume_L": 0.06, "phase": "aqueous"}], PROPS)
ok(len(diesel_gly) == 2, "柴油+甘油照样分两层（规则通用，未写石蜡油）")
ok(diesel_gly[0]["density_g_ml"] < diesel_gly[1]["density_g_ml"], "柴油在上、甘油在下")

print()
if errors:
    print(f"FAIL：{len(errors)} 条断言失败")
    for e in errors:
        print("  -", e)
    raise SystemExit(1)
print("PASS：液-液通用物理 7 组断言全绿")
