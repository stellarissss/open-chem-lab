"""现象派生（spec-003 / 014）：从 solution_speciation 客观状态派生 st.phenomenon.v1 指令。

01 第三节：现象由状态派生——事实层只给物性参数（指示剂 pKa 与两形态色），
表现层按状态实时计算现象。指示剂变色区间由 pKa±1 派生，随求解 pH 渐变而非阈值跳变。

Henderson–Hasselbalch：
    [In-]/[HIn] = 10^(pH - pKa)
    碱式分数 f = ratio / (1 + ratio) ∈ (0,1)  → 直接作为指令 intensity
    表现层按 f 在 acid_color ↔ base_color 间连续混色。

014 沉淀：指令强度按**固相质量浓度**归一（10 g/L 视为完全浑浊，表现层近似），
沉降速度用 Stokes `v = g·d²·Δρ / 18μ`（d 取卡上 d50，Δρ 取固相密度 − 溶液密度），
时间常数由前端按「液柱高 / v」算——不写死「几秒沉降」。
"""
from __future__ import annotations

import math
from pathlib import Path
from typing import Any

from .solver import load_ruleset

# 水的动力黏度 25 °C：0.890 mPa·s（NIST）；沉淀沉降在近室温下进行，温度外推未建模。
_WATER_VISCOSITY_PA_S = 0.890e-3
# 浑浊度归一：2 g/L 固相视为「完全浑浊」（表现层近似，标注在指令 physics 里）。
# 为什么不是 10：细颗粒（3–8 µm）的消光很强，2 g/L 的氢氧化铁/硫酸钡悬浮液在烧杯里
# 已经明显不透光。按 10 归一会让 2.1 g/L 的红褐色絮体只染出一点灰蓝（观感与事实脱节）。
_TURBID_MASS_G_PER_L = 2.0


def stokes_settling_mm_s(d50_mm: float, solid_density_g_ml: float,
                         fluid_density_g_ml: float = 1.0) -> float:
    """Stokes 终端沉降速度 mm/s（稀悬浮液、Re≪1 适用）。"""
    d_m = max(0.0, d50_mm) / 1000.0
    delta_rho = max(0.0, solid_density_g_ml - fluid_density_g_ml) * 1000.0  # kg/m³
    v_m_s = 9.81 * d_m * d_m * delta_rho / (18.0 * _WATER_VISCOSITY_PA_S)
    return v_m_s * 1000.0



def _indicator_cards(ruleset: dict[str, Any],
                     added_ids: set[str] | None = None) -> list[dict[str, Any]]:
    """只返回实际加入体系的指示剂卡（倒什么看什么）。

    added_ids=None 表示求解输出未提供 indicators 字段——此时不派生任何指示剂，
    避免对空体系或无指示剂溶液凭空产生变色（违反事实零错与涌现可玩性）。
    """
    if not added_ids:
        return []
    cards: list[dict[str, Any]] = []
    for compound in ruleset.get("compounds", []):
        cid = compound["compound_id"]
        if cid not in added_ids:
            continue
        indicator = (compound.get("presentation") or {}).get("indicator")
        if not indicator:
            continue
        cards.append({
            "compound_id": cid,
            "pka": float(indicator["pka"]),
            "acid_color": indicator["acid_color"],
            "base_color": indicator["base_color"],
        })
    return cards


def indicator_directives(speciation: dict[str, Any], timestamp_ms: int = 0,
                         ruleset: dict[str, Any] | None = None,
                         root: Path | None = None) -> list[dict[str, Any]]:
    """按求解 pH 为每个已签核指示剂产出连续混色现象指令。

    非 solved 出口不产出指令（无定量解就不编造现象）。
    """
    if speciation.get("outcome") != "solved":
        return []
    ruleset = ruleset or load_ruleset(root)
    ph = float(speciation["ph"])
    container_id = speciation["container_id"]
    directives: list[dict[str, Any]] = []
    added_ids = set(speciation.get("indicators") or [])

    for idx, card in enumerate(_indicator_cards(ruleset, added_ids)):
        pka = card["pka"]
        ratio = 10 ** (ph - pka)          # [In-]/[HIn]
        fraction_base = ratio / (1.0 + ratio)
        directives.append({
            "schema_version": "st.phenomenon.v1",
            "directive_id": f"{container_id}-indicator-{card['compound_id']}-{timestamp_ms}",
            "container_id": container_id,
            "type": "color_change",
            "timestamp_ms": timestamp_ms,
            "intensity": round(fraction_base, 6),
            "physics": {
                "ph": ph,
                "pka": pka,
                "acid_color": card["acid_color"],
                "base_color": card["base_color"],
                "indicator_ratio": round(ratio, 6),
            },
            "trigger": {
                "observable": "indicator_ratio",
                "source": "solution_speciation",
                "condition": f"pH={ph:.4f} vs pKa={pka}",
                "derivation": "henderson_hasselbalch",
            },
        })
    return directives


def precipitate_directives(speciation: dict[str, Any], timestamp_ms: int = 0,
                           ruleset: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    """固相 → precipitate 指令（014）。

    强度 = 固相质量浓度 / 10 g/L（表现层归一，越浑浊越接近 1）。
    颜色直接取求解出口（来自固相卡 presentation.solid_color），不接受前端配色表；
    沉降速度由 Stokes 从 d50 与密度算，指令里给 mm/s，前端按液柱高算时间常数。
    没有 precipitates（空体系 / 未饱和）就不产指令——「无源不画」（验收 5）。
    """
    if speciation.get("outcome") != "solved":
        return []
    container_id = speciation["container_id"]
    out: list[dict[str, Any]] = []
    for idx, p in enumerate(speciation.get("precipitates") or []):
        try:
            mol = float(p.get("mol") or 0.0)
            mass_per_l = float(p.get("mass_g_per_l") or 0.0)
            d50 = float(p.get("d50_mm") or 0.001)
            rho = float(p.get("density_g_ml") or 2.7)
            si = float(p.get("si") or 0.0)
        except (TypeError, ValueError):
            continue
        if mol <= 1e-12:
            # 相量归零 = 已回溶：不发沉淀指令（杯底不该留一层看不见的固相）
            continue
        intensity = min(1.0, mass_per_l / _TURBID_MASS_G_PER_L)
        out.append({
            "schema_version": "st.phenomenon.v1",
            "directive_id": f"{container_id}-precipitate-{p.get('phase_name')}-{timestamp_ms}-{idx}",
            "container_id": container_id,
            "type": "precipitate",
            "timestamp_ms": timestamp_ms,
            "intensity": round(intensity, 6),
            "physics": {
                "phase_name": p.get("phase_name"),
                "compound_id": p.get("compound_id"),
                "color": p.get("color") or "#f2f2f2",
                "mol": mol,
                "si": si,
                "d50_mm": d50,
                "density_g_ml": rho,
                "mass_g_per_l": mass_per_l,
                "volume_fraction": float(p.get("volume_fraction") or 0.0),
                "stokes_mm_s": round(stokes_settling_mm_s(d50, rho), 6),
                "turbidity_scale_g_per_l": _TURBID_MASS_G_PER_L,
            },
            "trigger": {
                "observable": "saturation_index",
                "source": "solution_speciation",
                "condition": f"{p.get('phase_name')} SI={si:.4f}",
                "derivation": "phase_equilibrium",
            },
        })
    return out


def temperature_directive(speciation: dict[str, Any], timestamp_ms: int = 0) -> dict[str, Any] | None:
    """温度偏离参考 298.15K 时派生 temperature_change 指令（错误操作后果可视反馈）。"""
    if speciation.get("outcome") != "solved":
        return None
    temp = float(speciation.get("temperature_K", 298.15))
    delta = temp - 298.15
    if abs(delta) < 0.5:
        return None
    container_id = speciation["container_id"]
    intensity = min(1.0, abs(delta) / 40.0)
    return {
        "schema_version": "st.phenomenon.v1",
        "directive_id": f"{container_id}-temperature-{timestamp_ms}",
        "container_id": container_id,
        "type": "temperature_change",
        "timestamp_ms": timestamp_ms,
        "intensity": round(intensity, 6),
        "physics": {"temperature_K": temp, "delta_K": round(delta, 4)},
        "trigger": {
            "observable": "temperature_K",
            "source": "solution_speciation",
            "condition": f"delta_K={delta:.4f}",
            "derivation": "delta",
        },
    }


def derive(speciation: dict[str, Any], timestamp_ms: int = 0,
           ruleset: dict[str, Any] | None = None,
           root: Path | None = None) -> list[dict[str, Any]]:
    """统一派生入口：指示剂混色 + 温度变化 + 固相沉淀。"""
    out = indicator_directives(speciation, timestamp_ms, ruleset, root)
    out += precipitate_directives(speciation, timestamp_ms, ruleset or load_ruleset(root))
    temp = temperature_directive(speciation, timestamp_ms)
    if temp:
        out.append(temp)
    return out


def heat_directives(heat: dict[str, Any], container_id: str = "heat-beaker",
                    timestamp_ms: int = 0) -> list[dict[str, Any]]:
    """从错误操作后果热效应派生 st.phenomenon.v1 指令（spec-005 飞溅链路）。

    事实层热结果（solve_heat / dilution_heat）不是 solution_speciation（浓酸属浓区
    不进稀区平衡），故走独立派生入口，触发来源标为 apparatus（操作状态）：

    - splash：仅水入浓酸时 splash_risk=true 派生；intensity 由绝热温升归一化
      （表现层近似，不进事实层）；trigger.observable=addition_order。
    - temperature_change：温升超阈值时派生，与溶液温度指令同构。
    无定量热解（outcome != solved）不派生任何指令（诚实降级）。
    """
    if heat.get("outcome") != "solved":
        return []
    out: list[dict[str, Any]] = []
    delta_T = float(heat.get("delta_T_K", 0.0))

    if heat.get("splash_risk"):
        out.append({
            "schema_version": "st.phenomenon.v1",
            "directive_id": f"{container_id}-splash-{timestamp_ms}",
            "container_id": container_id,
            "type": "splash",
            "timestamp_ms": timestamp_ms,
            "intensity": round(min(1.0, delta_T / 40.0), 6),
            "physics": {
                "addition_order": heat.get("addition_order"),
                "delta_T_K": round(delta_T, 4),
                "heat_released_kj": heat.get("heat_released_kj"),
            },
            "trigger": {
                "observable": "addition_order",
                "source": "apparatus",
                "condition": f"addition_order={heat.get('addition_order')}",
                "derivation": "flash_boiling",
            },
        })

    if delta_T >= 0.5:
        out.append({
            "schema_version": "st.phenomenon.v1",
            "directive_id": f"{container_id}-temperature-{timestamp_ms}",
            "container_id": container_id,
            "type": "temperature_change",
            "timestamp_ms": timestamp_ms,
            "intensity": round(min(1.0, delta_T / 40.0), 6),
            "physics": {"temperature_K": heat.get("final_temperature_K"),
                        "delta_K": round(delta_T, 4)},
            "trigger": {
                "observable": "temperature_K",
                "source": "apparatus",
                "condition": f"delta_K={delta_T:.4f}",
                "derivation": "delta",
            },
        })
    return out
