#!/usr/bin/env python3
"""成核参数推导工具（016）：从既有权威数据算出固-液界面能与介稳阈值。

为什么需要它
------------
结晶动力学参数长期被当成"只能实测"的量，于是缺省值只能标 estimated、验收只能写定性判据。
实际不然：界面能 γ 可由**溶解度 + 晶体密度**经公认关联式算出（Mersmann），也可由熔化焓经
Turnbull 关系交叉校验。两者都是本项目已有的数据，因此覆盖率随溶解度数据增长，而不是随
"谁做过成核实验"增长。

本脚本不 import 任何运行时管线（不共享 benchSolids 的插值实现），是**独立可证伪**的参考值
生成器：改动运行时若与这里的值漂移，`--check` 会报错。

用法
----
    python3 tools/derive-nucleation.py            # 只报告，不写盘
    python3 tools/derive-nucleation.py --write    # 写入各物质卡的 properties.nucleation
    python3 tools/derive-nucleation.py --check     # 校验已存值与重算值一致（CI 用）

口径
----
* 浓度一律换算到**无水物摩尔浓度** mol/m³：晶体侧的 c_sol = 1000·ρ_c/M_hyd
  （每 m³ 晶体里无水盐的摩尔数），溶液侧的 c_eq 由溶解度曲线的质量分数算出。
  这样水合物卡与非水合物卡在同一口径上比较，不会重演"拿水合物质量直接比无水物曲线"的旧错。
* γ_Mersmann = 0.414·k_B·T·(N_A·c_sol)^(2/3)·ln(c_sol/c_eq)
* γ_Turnbull = 0.32·ΔH_fus/(N_A^(1/3)·V_m^(2/3))（分子晶体系数区间 0.30–0.35 取中值）
* σ*：取"临界核半径达到 r_ref = 2 nm"时的过饱和度，
  r* = 2γv/(k_B·T·ln S)  ⇒  σ* = exp(2γv/(k_B·T·r_ref)) − 1。
  该锚点由两个实测体系反推校准（KNO₃ 介稳区 3 K、醋酸钠熔体过冷 89 K 时 r* 均落在 1–3 nm），
  因此它是**可证伪的结构性取值**，不是拍脑袋的常数。
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

K_B = 1.380649e-23
N_A = 6.02214076e23
R = 8.314462618
T_REF = 298.15
RHO_SOLUTION = 1100.0  # kg/m³，稀到中等浓度溶液的近似；对 ln 的影响 < 5%
R_REF_NM = 2.0
SIGMA_STAR_HETERO_CAP = 0.05  # 异质成核主导时的有效介稳阈值上界（Δc/c_sat）
TURNBULL_K = 0.32
M_WATER_KG = 0.0180153

ROOT = Path(__file__).resolve().parent.parent


def molMassAnhydrous(props: dict) -> float:
    """无水物摩尔质量 g/mol（水合物卡由 M_hyd − n·M_H2O 导出）。"""
    m = float(props["molar_mass_g_mol"])
    n = int(props.get("hydrate_waters") or 0)
    if n:
        return m - n * 18.0153
    return m


def solubilityAnhydrousG(props: dict, temperatureK: float) -> float:
    """在给定温度下每 100 g 水能溶的无水物克数（口径统一到 anhydrous）。"""
    curve = props.get("solubility_curve") or []
    if len(curve) < 2:
        raise ValueError("溶解度曲线点不足")
    pts = sorted(curve, key=lambda p: p["temperature_K"])
    n = int(props.get("hydrate_waters") or 0)
    hyd = float(props["molar_mass_g_mol"])
    anhy = molMassAnhydrous(props)
    basis = props.get("solubility_basis", "anhydrous_per_100g_water")
    if n and basis == "hydrate_per_100g_water":
        # 曲线给的是"每 100 g 水能溶多少水合物"，换算成无水物质量
        pass
    if temperatureK <= pts[0]["temperature_K"]:
        a, b, t = pts[0], pts[1], pts[0]["temperature_K"]
    elif temperatureK >= pts[-1]["temperature_K"]:
        a, b, t = pts[-2], pts[-1], pts[-1]["temperature_K"]
    else:
        for i in range(len(pts) - 1):
            if pts[i]["temperature_K"] <= temperatureK <= pts[i + 1]["temperature_K"]:
                a, b = pts[i], pts[i + 1]
                t = temperatureK
                break
    span = b["temperature_K"] - a["temperature_K"]
    f = 0.0 if span <= 0 else (t - a["temperature_K"]) / span
    g = a["g_per_100g_water"] + f * (b["g_per_100g_water"] - a["g_per_100g_water"])
    if n and basis == "hydrate_per_100g_water":
        g *= anhy / hyd
    return max(g, 1e-6)


def derive(props: dict) -> dict:
    hyd = float(props["molar_mass_g_mol"])
    anhy = molMassAnhydrous(props)
    rho_c = float(props["crystal_density_g_ml"])  # g/mL == 1000 kg/m³
    g_sat = solubilityAnhydrousG(props, T_REF)
    w = g_sat / (100.0 + g_sat)                     # 无水盐质量分数
    c_eq = w * RHO_SOLUTION / (anhy / 1000.0)        # mol/m³
    c_sol = 1e6 * rho_c / hyd                        # mol/m³（每 m³ 晶体的无水盐摩尔数；ρ_c g/cm³ = 1e6 g/m³）
    if c_eq >= c_sol:
        raise ValueError(f"饱和浓度 {c_eq:.0f} ≥ 晶体浓度 {c_sol:.0f}，数据不自洽")

    gamma = 0.414 * K_B * T_REF * (N_A * c_sol) ** (2.0 / 3.0) * math.log(c_sol / c_eq)

    cross = None
    melting = props.get("melting") or {}
    if melting.get("enthalpy_J_per_g"):
        dH = float(melting["enthalpy_J_per_g"]) * hyd / 1000.0   # J/mol（水合物口径）
        V_m = hyd / (rho_c * 1e6)                                # m³/mol
        g_tb = TURNBULL_K * dH / (N_A ** (1.0 / 3.0) * V_m ** (2.0 / 3.0))
        cross = {
            "method": "turnbull",
            "gamma_mJ_m2": round(g_tb * 1000.0, 3),
            "rel_diff": round(abs(g_tb - gamma) / max(gamma, 1e-12), 4),
        }

    v = hyd / (rho_c * 1e6) / N_A              # 分子体积 m³
    sigma_homog = math.exp(2.0 * gamma * v / (K_B * T_REF * R_REF_NM * 1e-9)) - 1.0
    # 有效阈值：烧杯里的成核几乎都由器壁/杂质催化（异质），均质 CNT 的核构成上界。
    # 取两者的较小值，并如实记录两者——收紧而不是放宽，是可审计的保守假设。
    sigma_star = min(sigma_homog, SIGMA_STAR_HETERO_CAP)

    return {
        "gamma_mJ_m2": round(gamma * 1000.0, 3),
        "sigma_star": round(sigma_star, 4),
        "sigma_star_homogeneous": round(sigma_homog, 4),
        "cross": cross,
        "inputs": {
            "c_eq_mol_m3": round(c_eq, 1),
            "c_sol_mol_m3": round(c_sol, 1),
            "solubility_g_anhydrous_per_100g_water": round(g_sat, 3),
            "molar_mass_anhydrous": round(anhy, 3),
            "crystal_density_g_ml": rho_c,
        },
    }


def compoundPaths() -> list[Path]:
    return sorted(p for p in (ROOT / "content" / "rules").rglob("*.json") if p.parent.name == "compounds")


def main(argv: list[str]) -> int:
    write = "--write" in argv
    check = "--check" in argv
    rows, errors = [], []

    for path in compoundPaths():
        card = json.loads(path.read_text(encoding="utf-8"))
        props = card.get("properties") or {}
        if not props.get("solubility_curve") or props.get("insoluble"):
            continue
        if props.get("phase") != "solid":
            continue
        try:
            d = derive(props)
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{card['compound_id']}: {exc}")
            continue

        existing = props.get("nucleation") or {}
        measured = existing.get("level") == "measured"
        rows.append((card["compound_id"], d, measured, path, card))

        if check:
            if measured:
                continue
            if not existing:
                errors.append(f"{card['compound_id']}: 有溶解度曲线但缺 nucleation（覆盖率未达标）")
                continue
            for key in ("gamma_mJ_m2", "sigma_star"):
                old = existing.get(key)
                new = d[key]
                if old is None or abs(float(old) - new) > max(1e-3, abs(new) * 1e-6):
                    errors.append(f"{card['compound_id']}.{key}: 存档 {old} ≠ 重算 {new}（数据或公式漂移）")

    # 报告
    print(f"{'compound':38s} {'γ_M(mJ/m²)':>11s} {'γ_TB':>8s} {'rel':>6s} {'σ*':>7s}  level")
    for cid, d, measured, _, _ in rows:
        tb = d["cross"]["gamma_mJ_m2"] if d["cross"] else "-"
        rel = d["cross"]["rel_diff"] if d["cross"] else "-"
        print(f"{cid:38s} {d['gamma_mJ_m2']:11.2f} {str(tb):>8s} {str(rel):>6s} {d['sigma_star']:7.3f}  "
              f"{'measured(保留)' if measured else 'derived'}")

    if not rows:
        print("[derive-nucleation] 没有可推导的固体卡", file=sys.stderr)
        return 1

    if write:
        for cid, d, measured, path, card in rows:
            if measured:
                continue
            props = card["properties"]
            cross = d["cross"]
            props["nucleation"] = {
                "gamma_mJ_m2": d["gamma_mJ_m2"],
                "gamma_method": "mersmann",
                "gamma_source": {
                    "kind": "computed",
                    "ref": "tools/derive-nucleation.py (Mersmann 1990; inputs: solubility_curve + crystal_density)",
                },
                **({"gamma_crosscheck": cross} if cross else {}),
                "sigma_star": d["sigma_star"],
                "sigma_star_homogeneous": d["sigma_star_homogeneous"],
                "induction_ref_s": 10,
                "level": "derived",
                "note": (
                    f"γ 由 Mersmann 关联式从既有数据算出（c_sol={d['inputs']['c_sol_mol_m3']}, "
                    f"c_eq={d['inputs']['c_eq_mol_m3']} mol/m³）；σ* 取临界核 r*=2 nm 的过饱和度。"
                    "诱导时间按 t_ind=t_ref·(σ/σ*−1)^−2，t_ref 为唯一可测标定量。"
                ),
            }
            card["rule_revision"] = int(card.get("rule_revision") or 1) + 1
            path.write_text(json.dumps(card, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"[derive-nucleation] 已写入 {sum(1 for r in rows if not r[2])} 张卡")

    if errors:
        print(f"[derive-nucleation] 失败 {len(errors)} 项：", file=sys.stderr)
        for e in errors:
            print(f"  X {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
