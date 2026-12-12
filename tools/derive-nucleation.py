#!/usr/bin/env python3
"""成核参数导出（016 返修版）：界面能 γ 与介稳阈值 σ*。

## 这一版为什么推翻重写

上一版有三个结构性错误，不是数值 bug：

1. **单位错**：`dH = enthalpy_J_per_g * M / 1000` 把 J/mol 当成了 kJ/mol，Turnbull 值
   系统性小 1000 倍（三水合醋酸钠算出 0.066 mJ/m²，实测 55.6）。验收 8 里「两式差 96.89%」
   就是这么来的——不是物理不合，是换算写错。
2. **裸常数**：`SIGMA_STAR_HETERO_CAP = 0.05` 把所有 derived 卡的 σ* 压成同一个值，
   物质之间没有任何区分度，且这个 0.05 没有任何来源。
3. **范畴错误**：把 Turnbull（晶体/自身熔体界面，60–110 mJ/m²）与 Mersmann（晶体/稀溶液界面，
   2–18 mJ/m²）当成同一个量的两个估计，要求它们相等。实测差 1.6–31 倍：它们本就不同。

## 这一版的口径

- **γ 分域**：`gamma_domain ∈ {solution, melt}`。溶液结晶用 Mersmann（有实测则用实测）；
  熔体结晶用 Turnbull（有实测则用实测）。两域的值分字段存（`gamma_mJ_m2` / `gamma_melt`），
  互不替代。
- **σ* 有定义**：均质成核率首次达到 1 cm⁻³·s⁻¹ 的过饱和度——这是 MSZW 的操作定义，
  不是拟合参数。由 γ、分子体积与温度经 CNT 算出，因此**逐物质不同、可复算**。
  有实测 MSZW 时取实测值；两者都在时互为对拍（比值须在 0.5–2 之间）。
- **可证伪**：`--check` 对每张 derived 卡全量复算；任何输入变化都必须让结果变化。

## 为什么独立于运行时

本脚本不 import 任何运行时管线（不共享 benchSolids 的插值实现），是**独立可证伪**的参考值
生成器：改动运行时若与这里的值漂移，`--check` 会报错。

用法：
    python3 tools/derive-nucleation.py            # 打印
    python3 tools/derive-nucleation.py --write    # 写回卡片
    python3 tools/derive-nucleation.py --check    # 校验卡片与复算一致（CI）
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

K_B = 1.380649e-23
N_A = 6.02214076e23

T_REF = 298.15
RHO_SOLUTION = 1100.0          # kg/m³，稀到中等浓度溶液的近似；只进 ln，影响 < 5%

# ── CNT 动力学常数（都带来源，见 CREDITS「结晶与成核参数」）────────────────
# 均质成核率 J = A·exp(−16πγ³v²/(3k³T³ln²S))。A 是经典 CNT 的动力学前因子，
# 分子晶体常见 1e30–1e33 m⁻³s⁻¹（Mersmann 2001 第 5 章；Kashchiev 2000 §7）。
# 取上界：A 只出现在 ln(A/J) 里、再开方，两个数量级只让 σ* 变 ~30 %，不改变量级。
NUCLEATION_PREFACTOR = 1e33    # m⁻³s⁻¹
# MSZW 的操作定义：成核率到 1 个核/(cm³·s) 就算「看得出来开始结晶」。
SIGMA_RATE_THRESHOLD = 1e6     # m⁻³s⁻¹ == 1 cm⁻³s⁻¹
# Turnbull 系数：分子/离子晶体 0.30–0.35（Turnbull & Fisher 1949；Mersmann 2001 取 0.32）。
TURNBULL_K = 0.32
# 实测 σ* 与 CNT 预测的允许比值带宽（对拍用；超出说明 γ 或 MSZW 至少有一个错）。
SIGMA_AGREEMENT_BAND = (0.5, 2.0)

ROOT = Path(__file__).resolve().parent.parent


def molMassAnhydrous(props: dict) -> float:
    """无水物摩尔质量 g/mol（水合物卡由 M_hyd − n·M_H2O 导出）。"""
    m = float(props["molar_mass_g_mol"])
    n = int(props.get("hydrate_waters") or 0)
    return m - n * 18.0153 if n else m


def solubilityAnhydrousG(props: dict, temperatureK: float) -> float:
    """给定温度下每 100 g 水能溶的无水物克数。

    **唯一**的 hydrate→anhydrous 换算点（旧版在插值前写了个空 `pass`、插值后又算一遍，
    等于同一件事写两份）。曲线口径由 `solubility_basis` 声明，缺省按无水物。
    """
    curve = props.get("solubility_curve") or []
    if len(curve) < 2:
        raise ValueError("溶解度曲线点不足")
    pts = sorted(curve, key=lambda p: p["temperature_K"])
    if temperatureK <= pts[0]["temperature_K"]:
        a, b, t = pts[0], pts[1], pts[0]["temperature_K"]
    elif temperatureK >= pts[-1]["temperature_K"]:
        a, b, t = pts[-2], pts[-1], pts[-1]["temperature_K"]
    else:
        a = b = pts[0]
        t = temperatureK
        for i in range(len(pts) - 1):
            if pts[i]["temperature_K"] <= temperatureK <= pts[i + 1]["temperature_K"]:
                a, b = pts[i], pts[i + 1]
                break
    span = b["temperature_K"] - a["temperature_K"]
    f = 0.0 if span <= 0 else (t - a["temperature_K"]) / span
    g = a["g_per_100g_water"] + f * (b["g_per_100g_water"] - a["g_per_100g_water"])

    n = int(props.get("hydrate_waters") or 0)
    basis = props.get("solubility_basis") or "anhydrous_per_100g_water"
    if n and basis == "hydrate_per_100g_water":
        g *= molMassAnhydrous(props) / float(props["molar_mass_g_mol"])
    return max(g, 1e-6)


def molarVolume(props: dict) -> float:
    """晶体中每个化学式单元的分子体积 m³（ρ g/cm³ = 1e6 g/m³）。"""
    return float(props["molar_mass_g_mol"]) / (float(props["crystal_density_g_ml"]) * 1e6) / N_A


def gammaMersmann(props: dict, temperatureK: float = T_REF) -> float:
    """溶液域界面能 J/m²（Mersmann 2001）：γ = 0.414·k_B·T·(N_A·ρ_c/M)^(2/3)·ln(c_sol/c_eq)。"""
    anhy = molMassAnhydrous(props)
    rho_c = float(props["crystal_density_g_ml"])
    g_sat = solubilityAnhydrousG(props, temperatureK)
    w = g_sat / (100.0 + g_sat)
    c_eq = w * RHO_SOLUTION / (anhy / 1000.0)      # mol/m³
    c_sol = 1e6 * rho_c / anhy                     # mol/m³（每 m³ 晶体的无水物摩尔数）
    if c_eq >= c_sol:
        raise ValueError(f"饱和浓度 {c_eq:.0f} ≥ 晶体浓度 {c_sol:.0f}，数据不自洽")
    return 0.414 * K_B * temperatureK * (N_A * c_sol) ** (2.0 / 3.0) * math.log(c_sol / c_eq)


def gammaTurnbull(props: dict) -> float | None:
    """熔体域界面能 J/m²（Turnbull 1949）：γ = k·ΔH_fus/(N_A^(1/3)·V_m^(2/3))。

    `ΔH_fus` 必须换成 **J/mol**：每克 × 摩尔质量。旧版多除了 1000（把 J/mol 当 kJ/mol），
    这就是「两式差 96.89 %」的真正来源。
    """
    melt = props.get("melting") or {}
    if not melt.get("enthalpy_J_per_g"):
        return None
    hyd = float(props["molar_mass_g_mol"])
    dH_mol = float(melt["enthalpy_J_per_g"]) * hyd            # J/mol
    V_m = hyd / (float(props["crystal_density_g_ml"]) * 1e6)  # m³/mol
    return TURNBULL_K * dH_mol / (N_A ** (1.0 / 3.0) * V_m ** (2.0 / 3.0))


def sigmaStarFromGamma(gamma: float, v_m: float, temperatureK: float = T_REF) -> float:
    """CNT 成核率阈值给出的 σ*：J(σ*) = 1 cm⁻³s⁻¹。

    J = A·exp(−B/ln²S)，B = 16πγ³v²/(3k³T³)，S = 1 + σ。
    解得 ln S* = sqrt(B / ln(A/J_thr))。这个定义让 σ* 成为**可复算的物理量**：
    γ 越大、分子越大、温度越低，σ* 越大——物质之间自然拉开区分度。
    """
    B = 16.0 * math.pi * gamma ** 3 * v_m ** 2 / (3.0 * K_B ** 3 * temperatureK ** 3)
    lnS = math.sqrt(B / math.log(NUCLEATION_PREFACTOR / SIGMA_RATE_THRESHOLD))
    return math.exp(lnS) - 1.0


def derive(props: dict) -> dict:
    """复算一张卡的所有可复算量。

    σ* 一律按**卡片自己的 γ** 算：measured 卡若拿 Mersmann 的 γ 去算「均质上界」，
    对拍就成了「实测 γ 去比 Mersmann γ 推出来的阈值」，等于自己打自己。
    """
    gamma_sol = gammaMersmann(props)
    nuc = props.get("nucleation") or {}
    # 卡上的 γ 以 mJ/m² 存，计算要 J/m²——这里少除一次 1000 会让 B 放大 1e9 倍（直接溢出）
    gamma_used = (float(nuc.get("gamma_mJ_m2") or 0.0) / 1000.0
                  if nuc.get("gamma_method") == "measured" else gamma_sol)
    gamma_melt = gammaTurnbull(props)
    v = molarVolume(props)
    sigma_cnt = sigmaStarFromGamma(gamma_used, v)
    # 探针温度上的无水物溶解度：供 `tests/crystallization` 第 17 节与**运行时插值**
    # 对拍。曲线本身是事实层数据，但「水合物→无水物」的换算与分段插值在两处各写一遍
    # （本脚本 vs benchSolids/benchPhysics），一处改了另一处不知道就会静默漂移。
    probes = (298.15, 308.15, 318.15, 328.15, 338.15, 348.15, 353.15)
    return {
        "gamma_mersmann_mJ_m2": round(gamma_sol * 1000.0, 3),
        "gamma_turnbull_mJ_m2": None if gamma_melt is None else round(gamma_melt * 1000.0, 3),
        "sigma_star_cnt": round(sigma_cnt, 4),
        "solubility_probes": {f"{t:.2f}": round(solubilityAnhydrousG(props, t), 4) for t in probes},
        "inputs": {
            "molar_mass_anhydrous": round(molMassAnhydrous(props), 3),
            "molar_volume_m3": f"{v:.4e}",
            "crystal_density_g_ml": props["crystal_density_g_ml"],
            "solubility_g_anhydrous_per_100g_water": round(solubilityAnhydrousG(props, T_REF), 3),
            "nucleation_prefactor_m3s": NUCLEATION_PREFACTOR,
            "sigma_rate_threshold_m3s": SIGMA_RATE_THRESHOLD,
            "turnbull_k": TURNBULL_K,
        },
    }


def compoundPaths() -> list[Path]:
    return sorted(p for p in (ROOT / "content" / "rules").rglob("*.json") if p.parent.name == "compounds")


def cards() -> list[tuple[Path, dict]]:
    out = []
    for p in compoundPaths():
        d = json.loads(p.read_text())
        if (d.get("properties") or {}).get("solubility_curve"):
            out.append((p, d))
    return out


TURNBULL_SOURCE = {
    "kind": "computed",
    "ref": "Turnbull 关系 k=0.32（tools/derive-nucleation.py；输入 melting.enthalpy_J_per_g 与晶体密度）",
}


def applyToCard(props: dict, row: dict) -> dict:
    """把复算结果写进卡片的 nucleation 段（保持人手写的 measured 值不动）。"""
    nuc = dict(props.get("nucleation") or {})
    method = nuc.get("gamma_method", "mersmann")
    nuc["gamma_domain"] = nuc.get("gamma_domain") or ("melt" if method == "turnbull" else "solution")
    nuc["sigma_basis"] = nuc.get("sigma_basis") or "concentration_ratio"

    if method == "measured":
        # 实测 γ 是权威：只补复算出来的旁证，不改实测值。
        # σ*：有实测 MSZW → 用它（sigma_star_measured）；没有 → 就用由本卡 γ 算出的 CNT 值。
        nuc["sigma_star_homogeneous"] = round(row["sigma_star_cnt"], 4)
        measured_sigma = nuc.pop("sigma_star_measured", None)
        if measured_sigma:
            nuc["sigma_star"] = measured_sigma
            nuc["sigma_star_measured"] = measured_sigma
        else:
            nuc["sigma_star"] = round(row["sigma_star_cnt"], 4)
            nuc.pop("sigma_star_measured", None)
        if row["gamma_turnbull_mJ_m2"] is not None:
            nuc["gamma_melt"] = {
                "gamma_mJ_m2": row["gamma_turnbull_mJ_m2"], "method": "turnbull",
                "source": TURNBULL_SOURCE,
            }
        if nuc["gamma_domain"] == "solution":
            nuc["gamma_crosscheck"] = {
                "method": "mersmann",
                "gamma_mJ_m2": row["gamma_mersmann_mJ_m2"],
                "rel_diff": round(abs(row["gamma_mersmann_mJ_m2"] - nuc["gamma_mJ_m2"]) / nuc["gamma_mJ_m2"], 4),
                "compared": "measured_vs_mersmann",
            }
        else:
            tm = (nuc.get("gamma_melt") or {}).get("gamma_mJ_m2")
            if tm:
                nuc["gamma_crosscheck"] = {
                    "method": "turnbull",
                    "gamma_mJ_m2": tm,
                    "rel_diff": round(abs(tm - nuc["gamma_mJ_m2"]) / nuc["gamma_mJ_m2"], 4),
                    "compared": "turnbull_vs_measured",
                }
    else:
        nuc["gamma_mJ_m2"] = row["gamma_mersmann_mJ_m2"]
        nuc["gamma_method"] = "mersmann"
        nuc["gamma_domain"] = "solution"
        inp = row["inputs"]
        nuc["note"] = (
            f"γ 由 Mersmann 关联式从溶解度与晶体密度算出（c_sol={inp['solubility_g_anhydrous_per_100g_water']} g 无水物/100 g 水，"
            f"M_anhy={inp['molar_mass_anhydrous']} g/mol，ρ_c={inp['crystal_density_g_ml']} g/cm³）；"
            f"σ* 由该 γ 经 CNT 成核率阈值（J=1 cm⁻³s⁻¹，A=1e33 m⁻³s⁻¹）算得 "
            f"exp(√(B/ln(A/J)))−1 = {row['sigma_star_cnt']}——逐物质不同、可复算，不是统一常数。"
            "诱导时间 t_ind=t_ref·(σ/σ*−1)^−2，t_ref 为唯一可测量标定量。" )
        nuc["sigma_star"] = round(row["sigma_star_cnt"], 4)
        nuc["sigma_star_homogeneous"] = round(row["sigma_star_cnt"], 4)
        nuc.pop("gamma_crosscheck", None)   # 溶液域没有第二条独立估计，就不造假象
        if row["gamma_turnbull_mJ_m2"] is not None:
            nuc["gamma_melt"] = {
                "gamma_mJ_m2": row["gamma_turnbull_mJ_m2"], "method": "turnbull",
                "source": TURNBULL_SOURCE,
                "note": "熔体域值，只作审计：与溶液域的 Mersmann 值不是同一个量，不参与溶液成核计算。",
            }
    nuc["level"] = "measured" if method == "measured" else "derived"
    return nuc


def check() -> int:
    bad = 0
    items = cards()
    for p, d in items:
        props = d["properties"]
        row = derive(props)
        nuc = props.get("nucleation") or {}
        if not nuc:
            print(f"MISS  {p.stem}: 缺 nucleation")
            bad += 1
            continue
        tol = 5e-4
        if nuc.get("gamma_method") == "measured":
            exp = row["sigma_star_cnt"]
            got = nuc.get("sigma_star_homogeneous")
            if got is None or abs(got - exp) > max(tol, exp * 0.02):
                print(f"DRIFT {p.stem}: sigma_star_homogeneous 卡上 {got} ≠ 复算 {exp}")
                bad += 1
            # 实测 σ* 必须与 CNT 预测对拍：这条会真正抓住 γ 用错
            # （若把 KNO₃ 的 γ 换成 Mersmann 的 17.75，CNT 给 0.448，与实测 0.035 差 12.8 倍 → 报警）
            ss = nuc.get("sigma_star_measured")
            if ss and exp > 0:
                ratio = ss / exp
                lo, hi = SIGMA_AGREEMENT_BAND
                if not (lo <= ratio <= hi):
                    print(f"DRIFT {p.stem}: 实测 σ* {ss} 与 CNT 预测 {exp:.4f} 差 {ratio:.2f} 倍（带宽 {lo}–{hi}）")
                    bad += 1
        else:
            for key, exp in (("gamma_mJ_m2", row["gamma_mersmann_mJ_m2"]),
                             ("sigma_star", row["sigma_star_cnt"])):
                got = nuc.get(key)
                if got is None or abs(got - exp) > max(tol, abs(exp) * 0.02):
                    print(f"DRIFT {p.stem}: {key} 卡上 {got} ≠ 复算 {exp}")
                    bad += 1
        gm = nuc.get("gamma_melt")
        if row["gamma_turnbull_mJ_m2"] is not None and not gm:
            print(f"MISS  {p.stem}: 有熔化焓却没有 gamma_melt（Turnbull 值）")
            bad += 1
        if gm and row["gamma_turnbull_mJ_m2"] is not None:
            if abs(gm["gamma_mJ_m2"] - row["gamma_turnbull_mJ_m2"]) > max(tol, row["gamma_turnbull_mJ_m2"] * 0.02):
                print(f"DRIFT {p.stem}: gamma_melt 卡上 {gm['gamma_mJ_m2']} ≠ 复算 {row['gamma_turnbull_mJ_m2']}")
                bad += 1
    if bad:
        print(f"[nucleation] {bad} 处漂移")
        return 1
    print(f"[nucleation] {len(items)} 张卡与复算一致")
    return 0


def write() -> int:
    n = 0
    for p, d in cards():
        props = d["properties"]
        if not props.get("nucleation"):
            continue
        row = derive(props)
        props["nucleation"] = applyToCard(props, row)
        p.write_text(json.dumps(d, ensure_ascii=False, indent=2) + "\n")
        n += 1
        print(f"  {p.stem:34s} γ_sol={row['gamma_mersmann_mJ_m2']:7.2f}  "
              f"γ_melt={str(row['gamma_turnbull_mJ_m2']):>7s}  σ*={row['sigma_star_cnt']:.4f}")
    print(f"[nucleation] 写回 {n} 张卡")
    return 0


def main(argv: list[str]) -> int:
    if "--check" in argv:
        return check()
    if "--write" in argv:
        return write()
    for p, d in cards():
        row = derive(d["properties"])
        print(f"{p.stem:34s} {json.dumps(row, ensure_ascii=False)}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
