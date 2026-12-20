"""电对世界模型的纯函数层（spec-017 / D-017-08 ~ D-017-13）。

只放可独立单测的数学与计量：能斯特条件电势、ΔE 判向、平衡限度、电子/质子结算。
不读文件、不碰 PHREEQC、不做 I/O —— 引擎求解与数据装载在 solver.py。

符号约定（与 `schemas/redox_couple.v1.schema.json` 同源）：
    还原半反应（couple 的书写方向）：
        ox_coeff·Ox + n_e·e⁻ + m_H·H⁺ → red_coeff·Red
    E = E° − (RT·ln10 / n_e·F)·log10(a_Red^red_coeff / a_Ox^ox_coeff)
          − (RT·ln10·m_H / n_e·F)·(pH − E0_ph_basis)
    E0 以 `E0_ph_basis` 为锚点经质子项归一化到溶液实际 pH；跨基准的原始 E° 不直接比较。
"""
from __future__ import annotations

import math
from typing import Any, Callable

# 气体常数 / 法拉第常数（SI 定义值）
R_J_MOL_K = 8.314462618
F_C_MOL = 96485.33212
T_REF_K = 298.15
# 25 °C 的能斯特斜率 V（log10 底）：0.05916 V
NERNST_SLOPE_25C = R_J_MOL_K * T_REF_K * math.log(10.0) / F_C_MOL

# 活度下限：物种完全缺席时 log(0) 会发散，钳到 1e-12（D-017-09 的数值护栏）。
# 只影响接近零的活度；不是化学阈值，不改写平衡后的真实活度。
ACTIVITY_FLOOR = 1e-12
# ΔE 数值容差（V）：低于此视为推进到了 ΔE→0 的平衡限度。
DELTA_E_TOL_V = 1e-4
# 单调性守护的噪声容差（V）：二分求根假设 ΔE 随 ξ 单调递减；允许 PHREEQC 求解噪声，
# 但任一样本点出现超过该容差的回升就判假设失效并诚实降级，不给错误根。
MONOTONIC_TOL_V = 1e-5


class NonMonotonicError(ValueError):
    """ΔE(ξ) 在采样点间回升：单调递减假设不成立，二分结果不可信（D-017-14）。"""


def nernst_slope(temperature_K: float = T_REF_K) -> float:
    """能斯特斜率 RT·ln10/F（V，每 ten-fold 活度比）。"""
    return R_J_MOL_K * float(temperature_K) * math.log(10.0) / F_C_MOL


def conditional_potential(couple: dict[str, Any], *, a_oxidized: float,
                          a_reduced: float, ph: float,
                          temperature_K: float = T_REF_K) -> float:
    """电对在给定活度与 pH 下的条件电势 E（V，vs SHE）。

    标准态（a_ox=a_red=1 且 pH=E0_ph_basis）下退化为 E0_V —— 这是验收 1 的「算得 E=E°」。
    """
    n = float(couple["n_electrons"])
    m = float(couple.get("n_protons", 0.0))
    ox_ct = float(couple.get("oxidized_species_coeff", 1.0))
    red_ct = float(couple.get("reduced_species_coeff", 1.0))
    if n <= 0:
        raise ValueError("n_electrons 必须 > 0")
    a_ox = max(float(a_oxidized), ACTIVITY_FLOOR)
    a_red = max(float(a_reduced), ACTIVITY_FLOOR)
    slope = nernst_slope(temperature_K)
    log_term = red_ct * math.log10(a_red) - ox_ct * math.log10(a_ox)
    basis = float(couple.get("E0_ph_basis", 0.0))
    return (
        float(couple["E0_V"])
        - (slope / n) * log_term
        - (slope * m / n) * (float(ph) - basis)
    )


def delta_e(couple_ox: dict[str, Any], couple_red: dict[str, Any], *,
            a_ox_of_ox: float, a_red_of_ox: float,
            a_ox_of_red: float, a_red_of_red: float,
            ph: float, temperature_K: float = T_REF_K
            ) -> tuple[float, float, float]:
    """两电对相遇：返回 (E_ox, E_red, ΔE=E_ox−E_red)。ΔE>0 方向为 oxidant 被还原。"""
    e_ox = conditional_potential(couple_ox, a_oxidized=a_ox_of_ox,
                                 a_reduced=a_red_of_ox, ph=ph, temperature_K=temperature_K)
    e_red = conditional_potential(couple_red, a_oxidized=a_ox_of_red,
                                  a_reduced=a_red_of_red, ph=ph, temperature_K=temperature_K)
    return e_ox, e_red, e_ox - e_red


def extent_transfer(couple_ox: dict[str, Any], couple_red: dict[str, Any],
                    extent_ox: float) -> dict[str, float]:
    """按氧化剂半反应进度 ξ_ox 换算两电对的元素总量增量（mmol/L）。

    电子守恒：ξ_ox·n_ox = ξ_red·n_red。
    aqueous_network 电对按 oxidized_element/reduced_element 键增减 `extent_element_mol`；
    independent_organic 电对没有元素键，不产生元素账增量（只结算电子与质子）。
    """
    n_ox = float(couple_ox["n_electrons"])
    n_red = float(couple_red["n_electrons"])
    extent_red = extent_ox * n_ox / n_red
    deltas: dict[str, float] = {}

    def _move(couple: dict[str, Any], extent: float, sign: int) -> None:
        eo = couple.get("oxidized_element")
        er = couple.get("reduced_element")
        if not eo or not er or couple.get("path") == "independent_organic":
            return
        amount = extent * float(couple.get("extent_element_mol", 1.0))
        # sign=+1：该电对被还原（氧化态 → 还原态）；sign=-1：被氧化（还原态 → 氧化态）
        deltas[eo] = deltas.get(eo, 0.0) - sign * amount
        deltas[er] = deltas.get(er, 0.0) + sign * amount

    _move(couple_ox, extent_ox, +1)
    _move(couple_red, extent_red, -1)
    return deltas


def protons_exchanged(couple_ox: dict[str, Any], couple_red: dict[str, Any],
                      extent_ox: float) -> float:
    """净质子交换（mmol/L，释放为正、消耗为负）。

    氧化剂半反应消耗 m_ox·ξ_ox 个 H⁺；还原剂半反应（逆向）释放 m_red·ξ_red 个 H⁺。
    """
    n_ox = float(couple_ox["n_electrons"])
    n_red = float(couple_red["n_electrons"])
    m_ox = float(couple_ox.get("n_protons", 0.0))
    m_red = float(couple_red.get("n_protons", 0.0))
    extent_red = extent_ox * n_ox / n_red
    return extent_red * m_red - extent_ox * m_ox


def solve_extent(evaluate: Callable[[float], float], max_extent: float,
                 *, tol_v: float = DELTA_E_TOL_V,
                 max_iterations: int = 60) -> tuple[float, str]:
    """在 [0, max_extent] 上求 ΔE(ξ)=0；依赖 ΔE 随 ξ 单调递减，并对此有显式守护。

    返回 (extent, limit)：
      - ΔE(0) ≤ 0            → (0, "none")       无自发方向
      - ΔE(max_extent) > tol → (max_extent, "depleted") 反应物耗尽（调用方区分哪一侧）
      - 否则二分到 ΔE≈0      → (extent, "equilibrium")

    任一样本点出现超过 `MONOTONIC_TOL_V` 的回升 → 抛 `NonMonotonicError`（调用方降级）。
    """
    max_extent = max(0.0, float(max_extent))
    if max_extent <= 0.0:
        return 0.0, "none"

    # 采样账：每对 (ξ, ΔE) 互相核验单调性（向后一点不应更高、向前一点不应更低）。
    samples: list[tuple[float, float]] = []

    def probe(x: float) -> float:
        v = float(evaluate(x))
        for x1, v1 in samples:
            if abs(x - x1) <= 1e-15:
                continue
            if (x > x1 and v > v1 + MONOTONIC_TOL_V) or (x < x1 and v < v1 - MONOTONIC_TOL_V):
                raise NonMonotonicError(
                    f"ΔE non-monotonic between ξ={x1:.6g} ({v1:.6g} V) "
                    f"and ξ={x:.6g} ({v:.6g} V)")
        samples.append((x, v))
        return v

    d0 = probe(0.0)
    if d0 <= 0.0:
        return 0.0, "none"
    dmax = probe(max_extent)
    if dmax > tol_v:
        return max_extent, "depleted"
    lo, hi = 0.0, max_extent
    for _ in range(max_iterations):
        mid = 0.5 * (lo + hi)
        dm = probe(mid)
        if abs(dm) <= tol_v or (hi - lo) <= max(1e-12, max_extent * 1e-9):
            return mid, "equilibrium"
        if dm > 0.0:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi), "equilibrium"  # 二分中点 = 区间算术平均（算法骨架，非化学事实）
