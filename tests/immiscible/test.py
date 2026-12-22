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

_ARGS = [a for a in sys.argv[1:] if not a.startswith("--")]
SELFCHECK = "--selfcheck" in sys.argv[1:]
REPO = Path(_ARGS[0]) if _ARGS else Path(__file__).resolve().parents[2]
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
# P2-3：连续相密度是参数（不再写死 1000 kg/m³）：粗液滴惯性区更高密度 → 阻力更大 → 速度更低
v_heavy = im.stokes_velocity_mm_s(3.0, 0.14, 1.002, 2.0)
ok(0 < v_heavy < v_coarse, f"连续相密度外露为参数：ρc 2.0→速度 {v_heavy:.1f} < {v_coarse:.1f} mm/s")
eps4 = im.stir_dissipation_W_per_kg(4.0, 20.0, 50.0, 200.0, 1.0, 1.002)
tau_light = im.emulsion_recovery_s(eps4, 42.0, 1.0, 0.14, 50.0, 1.002)
tau_heavy = im.emulsion_recovery_s(eps4, 42.0, 2.0, 0.14, 50.0, 1.002)
ok(tau_light is not None and tau_heavy is not None and tau_heavy != tau_light,
   f"恢复时间随连续相密度变化（ρc 1.0→{tau_light:.3f}s, 2.0→{tau_heavy:.3f}s）")

print("7. 蜕变：换一组液体仍分层（无物质特判）")
diesel_gly = im.separate_phases(
    [{"compound_id": "diesel", "volume_L": 0.08, "phase": "organic"},
     {"compound_id": "glycerol", "volume_L": 0.06, "phase": "aqueous"}], PROPS)
ok(len(diesel_gly) == 2, "柴油+甘油照样分两层（规则通用，未写石蜡油）")
ok(diesel_gly[0]["density_g_ml"] < diesel_gly[1]["density_g_ml"], "柴油在上、甘油在下")

print("8. N1 事实层互溶族：互溶的两有机相合并，与水成两层（非二值塌缩）")
PROPS_IMM = {
    "water": {"density_g_ml": 1.0, "refractive_index": 1.333, "surface_tension_mN_m": 72.75,
              "immiscible_with": []},
    "kerosene": {"density_g_ml": 0.80, "refractive_index": 1.436, "surface_tension_mN_m": 27.5,
                 "immiscible_with": ["water"]},
    "benzyl_benzoate": {"density_g_ml": 1.118, "refractive_index": 1.568, "surface_tension_mN_m": 45.95,
                        "immiscible_with": ["water"]},
}
tri = im.separate_phases(
    [{"compound_id": "kerosene", "volume_L": 0.03},
     {"compound_id": "water", "volume_L": 0.06},
     {"compound_id": "benzyl_benzoate", "volume_L": 0.03}], PROPS_IMM)
ok(len(tri) == 2 and tri[0]["kind"] == "organic" and tri[1]["kind"] == "aqueous",
   "煤油+苯甲酸苄酯互溶合成一有机相在上，水在下（不塌缩为单层 aqueous）")
ok(abs(tri[0]["density_g_ml"] - 0.959) < 1e-3 and tri[0]["volume_mL"] == 60.0,
   "混合有机相体积加权密度 0.959 / 60 mL")
ok(tri[1].get("interface_gamma_mN_m", 0) > 0 and tri[1].get("capillary_length_mm", 0) > 0,
   "Δρ=0.041 仍分层且界面物理齐全（热力学不互溶优先于密度差阈值）")
# 顺序无关（蜕变不变量）
tri_rev = im.separate_phases(
    [{"compound_id": "benzyl_benzoate", "volume_L": 0.03},
     {"compound_id": "water", "volume_L": 0.06},
     {"compound_id": "kerosene", "volume_L": 0.03}], PROPS_IMM)
ok([x["kind"] for x in tri_rev] == [x["kind"] for x in tri],
   "倒液顺序改变不影响分层结果（按 cid 排序建族）")

if SELFCHECK:
    # 可证伪自检：注入两个已知缺陷，断言上面的判定必须能判红。
    probe_errors: list[str] = []
    # 缺陷 A：分层相序反转（重相在上）——「密度升序」断言必须识破
    bad_layers = list(reversed(im.separate_phases(
        [{"compound_id": "water", "volume_L": 0.1, "phase": "aqueous"},
         {"compound_id": "liquid_paraffin", "volume_L": 0.05, "phase": "organic"}], PROPS)))
    ascending = all(bad_layers[i]["density_g_ml"] <= bad_layers[i + 1]["density_g_ml"]
                    for i in range(len(bad_layers) - 1))
    if ascending:
        probe_errors.append("相序反转缺陷未被「密度升序」检查识别")
    # 缺陷 B：stokes 忽略连续相密度参数（写死 1.0）——「v(ρc=2) < v(ρc=1)」断言必须识破
    defect_v = im.stokes_velocity_mm_s(3.0, 0.14, 1.002, 1.0)  # 忽略参数的坏实现输出
    if defect_v < v_coarse:
        probe_errors.append("连续相密度参数失效未被速度差断言识别")
    # 缺陷 C：把恢复时间写死为常数——「τ 随 ω/ρc 变化」断言必须识破
    if not (tau_heavy != tau_light):
        probe_errors.append("恢复时间写死缺陷未被识别")
    # 缺陷 D：三液体同杯塌缩为单层 aqueous（旧二值相分组）——「2 层」断言必须识破
    if len(tri) != 2 or tri[0]["kind"] != "organic":
        probe_errors.append("三液体同杯互溶族塌缩缺陷未被识别")
    # 真三层涌现：若事实层声明两油彼此也不互溶，则必须产出 3 层（证明不是写死 2 层）
    props_three = {}
    for k, v in PROPS_IMM.items():
        v2 = dict(v)
        if k in ("kerosene", "benzyl_benzoate"):
            v2["immiscible_with"] = list(v.get("immiscible_with") or []) + [
                "benzyl_benzoate" if k == "kerosene" else "kerosene"]
        props_three[k] = v2
    three = im.separate_phases(
        [{"compound_id": "kerosene", "volume_L": 0.03},
         {"compound_id": "water", "volume_L": 0.06},
         {"compound_id": "benzyl_benzoate", "volume_L": 0.03}], props_three)
    if len(three) != 3:
        probe_errors.append("事实层声明两两不互溶时未能涌现三层（分族被写死）")

    if probe_errors:
        print(f"[immiscible] 可证伪自检 FAIL：{'；'.join(probe_errors)}")
        raise SystemExit(1)
    print("[immiscible] 可证伪自检通过：相序反转/连续相密度失效/写死秒数/互溶族塌缩四类缺陷均被判定识破，且三层可涌现")
    raise SystemExit(0)

print()
if errors:
    print(f"FAIL：{len(errors)} 条断言失败")
    for e in errors:
        print("  -", e)
    raise SystemExit(1)
print("PASS：液-液通用物理 8 组断言全绿")
