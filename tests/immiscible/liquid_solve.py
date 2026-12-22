#!/usr/bin/env python3
"""非水液相（惰性有机相）与液-液分层端到端门禁（spec-018 返修，P1-3 验收）。

守的是「两相共存是数据驱动的通用后果」：
  1. 事实层：多组真实不相溶液体（轻相/重相/不同黏度）均仅凭卡上物性被判为惰性非水液相；
  2. 求解：水+油不再 `out-of-coverage`，油体积不稀释水相（pH 与无油时逐位相同），
     出口如实列出 `inert_liquids`（含体积/密度/依据）；
  3. 纯油相（无水相）诚实说「无显著变化」而不是 degraded；
  4. 分层：重有机相（苯甲酸苄酯）沉在水下、轻有机相（煤油/大豆油）浮在水上——
     方向由密度与通用堆叠规则派生，不写死物质；
  5. 热结算仍保留 phase_separation 指令（加热/冷却不会把界面误清成单相）。

用法：packages/solver-worker/.venv/bin/python tests/immiscible/liquid_solve.py
"""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "packages" / "solver-worker" / "src"))

from st_solver_worker import phenomena, solver, thermal  # noqa: E402

errors: list[str] = []


def ok(cond: bool, msg: str) -> None:
    if cond:
        print(f"  ok  {msg}")
    else:
        errors.append(msg)
        print(f"  FAIL {msg}")


rs = solver.load_ruleset(ROOT)
W = lambda v: {"compound_id": "water", "concentration_mol_L": 1.0, "volume_L": v}

print("1. 事实层：多组不相溶液体凭卡上物性自动归入惰性非水液相")
cards = solver.inert_liquid_cards(rs)
for cid in ("liquid_paraffin", "kerosene", "soybean_oil", "benzyl_benzoate"):
    ok(cid in cards, f"{cid} 被识别为惰性非水液相（无物质名单特判）")
ok(len(cards) >= 4, f"至少 4 种不相溶液体（{sorted(cards)}）")
dens = [cards[c]["density_g_ml"] for c in ("kerosene", "liquid_paraffin", "soybean_oil", "benzyl_benzoate")]
ok(any(d < 1.0 for d in dens) and any(d > 1.0 for d in dens),
   f"密度跨水两侧（{dens}）——轻相上浮/重相下沉皆有真实样本")
ok("hcl" not in cards and "water" not in cards, "可溶电解质/水不被误判为惰性液相")

print("2. 求解：水+油不再覆盖外，油体积不进水相稀释")
res = solver.solve({"container_id": "b1", "substances": [W(0.1), {
    "compound_id": "liquid_paraffin", "concentration_mol_L": 1.0, "volume_L": 0.05}]}, rs, ROOT)
ok(res.get("outcome") == "no_significant_change", f"水+油出口 no_significant_change（{res.get('outcome')}）")
ok("out-of-coverage" not in str(res.get("reason", "")), f"不再回答覆盖外（reason={res.get('reason')}）")
liq = res.get("inert_liquids") or []
ok(len(liq) == 1 and liq[0]["compound_id"] == "liquid_paraffin" and abs(liq[0]["volume_mL"] - 50.0) < 1e-6,
   f"inert_liquids 如实列出油相体积（{liq}）")
ok(abs(float(res.get("ph", 0)) - 6.999) < 0.01, f"水下纯水中性点 pH≈7.0（{res.get('ph'):.4f}）")

acid = [{"compound_id": "hcl", "concentration_mol_L": 0.1, "volume_L": 0.1}, W(0.1)]
with_oil = acid + [{"compound_id": "kerosene", "concentration_mol_L": 1.0, "volume_L": 0.2}]
ph_plain = float(solver.solve({"container_id": "b2", "substances": acid}, rs, ROOT).get("ph", 0))
r_oil = solver.solve({"container_id": "b3", "substances": with_oil}, rs, ROOT)
ok(r_oil.get("outcome") == "solved", "酸+水+煤油仍正常求解（solved）")
ok(abs(float(r_oil.get("ph", 0)) - ph_plain) < 1e-9,
   f"油体积不稀释水相：pH 与无油逐位相同（{r_oil.get('ph')} vs {ph_plain}）")
ok(any(x["compound_id"] == "kerosene" for x in (r_oil.get("inert_liquids") or [])),
   "出口列出煤油 inert_liquids")

print("3. 纯油相：诚实「无显著变化」而不是 degraded")
oil_only = solver.solve({"container_id": "b4", "substances": [
    {"compound_id": "soybean_oil", "concentration_mol_L": 1.0, "volume_L": 0.05}]}, rs, ROOT)
ok(oil_only.get("outcome") == "no_significant_change", f"纯大豆油出口 {oil_only.get('outcome')}")
ok(any(x["compound_id"] == "soybean_oil" for x in (oil_only.get("inert_liquids") or [])),
   "纯油相仍如实列出 inert_liquids")
ok("no aqueous phase" in str(oil_only.get("reason", "")), f"原因说明无水相（{oil_only.get('reason')}）")

print("4. 分层方向：重有机相下沉 / 轻有机相上浮（由卡上密度派生）")
for cid, top, bottom in (("benzyl_benzoate", "aqueous", "organic"),
                         ("kerosene", "organic", "aqueous"),
                         ("soybean_oil", "organic", "aqueous")):
    spec = {"container_id": "c", "outcome": "no_significant_change", "ph": 7.0}
    subs = [W(0.1), {"compound_id": cid, "concentration_mol_L": 1.0, "volume_L": 0.05}]
    dirs = phenomena.derive(spec, 1, ruleset=rs, root=ROOT, substances=subs)
    sep = next((d for d in dirs if d["type"] == "phase_separation"), None)
    ok(sep is not None, f"水+{cid} 派生 phase_separation")
    if sep:
        layers = sep["physics"]["layers"]
        ok(len(layers) == 2 and layers[0]["kind"] == top and layers[1]["kind"] == bottom,
           f"{cid}: 上={layers[0]['kind']} 下={layers[1]['kind']}（期望 上={top} 下={bottom}）")
        ok(layers[1].get("fresnel_reflectance", 0) > 0 and layers[1].get("capillary_length_mm", 0) > 0,
           f"{cid}: 界面 Fresnel+毛细长度由物性派生（ref={layers[1].get('fresnel_reflectance')}）")

print("5. 热结算保留分层指令（界面不因加热/冷却被误清成单相）")
settled = thermal.thermal_settle(
    container_id="h1",
    substances=[W(0.1), {"compound_id": "liquid_paraffin", "concentration_mol_L": 1.0, "volume_L": 0.05}],
    temperature_K=298.15, power_W=0.0, dt_s=1.0, root=ROOT, timestamp_ms=2)
ok(any(d.get("type") == "phase_separation" for d in settled.get("directives", [])),
   "thermal_settle 的 directives 仍含 phase_separation（乳化/界面记忆不被误清）")
ok(settled.get("speciation", {}).get("outcome") != "degraded", "含油体系热结算不降级")

print("6. N1 三液体同杯：互溶合并为一有机相（真实物理，非三层假象）")
all_three = [W(0.06),
             {"compound_id": "kerosene", "concentration_mol_L": 1.0, "volume_L": 0.03},
             {"compound_id": "benzyl_benzoate", "concentration_mol_L": 1.0, "volume_L": 0.03}]
dirs3 = phenomena.derive({"container_id": "c3", "outcome": "no_significant_change", "ph": 7.0},
                         3, ruleset=rs, root=ROOT, substances=all_three)
sep3 = next((d for d in dirs3 if d["type"] == "phase_separation"), None)
ok(sep3 is not None, "三液体同杯仍产出 phase_separation（不再塌缩为单层 aqueous）")
if sep3:
    L = sep3["physics"]["layers"]
    ok(len(L) == 2 and L[0]["kind"] == "organic" and L[1]["kind"] == "aqueous",
       f"真实互溶：煤油+苯甲酸苄酯合成一有机相在上，水在下（{[(x['kind'], x['density_g_ml']) for x in L]}）")
    ok(abs(L[0]["density_g_ml"] - 0.959) < 1e-3,
       f"混合有机相体积加权密度 0.959（{L[0]['density_g_ml']}）")
    ok(L[0]["volume_mL"] == 60.0 and L[1]["volume_mL"] == 60.0,
       f"两相体积守恒（{L[0]['volume_mL']} + {L[1]['volume_mL']} = 120 mL）")
    ok(L[1].get("interface_gamma_mN_m", 0) > 0 and L[1].get("fresnel_reflectance", 0) > 0
       and L[1].get("capillary_length_mm", 0) > 0,
       "Δρ=0.041<0.05 仍分层且界面物理齐全（不互溶是热力学判据，密度差只管沉降速度）")

print("7. N2 连续相按体积分数最大层判定（少量重相沉底不误取为连续相）")
# 5 mL 苯甲酸苄酯（ρ1.118）沉在 100 mL 水底：连续相应是水（ρ1.0, μ1.002），
# 而非密度最大但仅占 5% 的有机相——否则恢复时间被高估近 2 倍。
heavy_small = [W(0.1), {"compound_id": "benzyl_benzoate", "concentration_mol_L": 1.0, "volume_L": 0.005}]
stir = {"omega_rad_s": 8.0, "radius_mm": 20.0, "immersion_mm": 50.0}
dirs_s = phenomena.derive({"container_id": "cs", "outcome": "no_significant_change", "ph": 7.0},
                          4, ruleset=rs, root=ROOT, substances=heavy_small, stir=stir, path_mm=40.0)
sep_s = next((d for d in dirs_s if d["type"] == "phase_separation"), None)
ok(sep_s is not None and "recovery_s" in sep_s.get("physics", {}),
   "少量重相+大量水搅拌派生恢复时间")
ok(sep_s is not None and abs(sep_s["physics"]["recovery_s"] - 0.2759) < 0.02,
   f"τ≈0.2759 s（连续相=水，非密度最大相的 0.5349 s；实测 {sep_s['physics']['recovery_s'] if sep_s else None}）")

print()
if errors:
    print(f"FAIL：{len(errors)} 条断言失败")
    for e in errors:
        print("  -", e)
    raise SystemExit(1)
print("PASS：非水液相/分层端到端 7 组断言全绿")
