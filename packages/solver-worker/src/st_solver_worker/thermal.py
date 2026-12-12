"""热演化与相变物理（spec-009）：牛顿加热/冷却 + Antoine 沸点(气压) + 沸腾蒸发失水。

职责边界（arch/physics.md，与化学事实层分列）：
- 本模块只做「外加热源 → 温度变化 → 沸腾 → 蒸发失水」的**物理层演化**，输出新的
  温度与液体体积；不碰 pH/物种/平衡（由 solver.solve() 用更新后的温度与浓缩组成求解）。
- 所有物性常数从物化 ruleset 的 physics_constants 读取（NIST/IAPWS 来源锚定），
  绝不写死 ΔT、绝不写死升温速率；h·A 散热系数为 ruleset 中标注的表现层近似。
- 能量守恒：输入热 = 显热（升温）+ 相变潜热（蒸发）+ 散热，逐项可溯源。

物理口径：
- 加热/冷却：dT/dt = (P_heat − h·A·(T − T_env)) / (m·cp)
- 沸点-气压：Antoine NIST/CRC mmHg-°C 惯例 T_bp = B/(A − log10(P_mmHg)) − C
- 沸腾：T 钳制在 T_bp，净功率全部用于汽化：dm_evap/dt = P_net / ΔHvap(J/g)
- 蒸发失水：只蒸发溶剂（水），溶质留下 → 体积减少、浓度上升（调用方据此重算）
"""
from __future__ import annotations

import math
from pathlib import Path
from typing import Any

from .solver import load_ruleset, solve
from . import phenomena

# 水摩尔质量 g/mol（IUPAC 标准原子量，用于蒸发焓 kJ/mol → J/g 换算）。
_WATER_MOLAR_MASS_G_PER_MOL = 18.01528
_J_PER_KJ = 1000.0


def load_thermal(root: Path | None = None) -> dict[str, Any]:
    """从物化 ruleset 读取物理常数（单一事实源；默认取 water_thermal 卡）。"""
    ruleset = load_ruleset(root)
    physics = ruleset.get("physics_constants") or []
    card = next((p for p in physics if p.get("constants_id") == "water_thermal"), None)
    if card is None:
        raise RuntimeError("ruleset 缺 physics_constants/water_thermal（spec-009 热演化无法起步）")
    return card["constants"]


def boiling_point_C(pressure_mmHg: float, consts: dict[str, Any] | None = None,
                    root: Path | None = None) -> float:
    """Antoine 方程反解沸点（°C）：T_bp = B/(A − log10(P_mmHg)) − C。

    气压来源：调用方传入（默认标准大气压 760 mmHg）。惯例陷阱：NIST/CRC 的
    A/B/C 是 mmHg-°C 惯例，不可与 DIPPR(bar/K) 混用；自检 760mmHg→约 100°C。
    """
    consts = consts or load_thermal(root)
    antoine = consts["antoine_water"]
    if pressure_mmHg <= 0:
        raise ValueError("气压必须为正")
    a, b, c = float(antoine["A"]), float(antoine["B"]), float(antoine["C"])
    return b / (a - math.log10(pressure_mmHg)) - c


def vaporization_J_per_g(consts: dict[str, Any] | None = None, root: Path | None = None) -> float:
    """水蒸发潜热 J/g：kJ/mol ÷ (g/mol) × 1000。"""
    consts = consts or load_thermal(root)
    kj_per_mol = float(consts["water_enthalpy_vaporization_kJ_per_mol"]["value"])
    return kj_per_mol * _J_PER_KJ / _WATER_MOLAR_MASS_G_PER_MOL


def thermal_step(
    temperature_K: float,
    volume_mL: float,
    power_W: float,
    heat_loss_W_per_m2K: float,
    exposed_area_m2: float,
    env_temperature_K: float,
    dt_s: float,
    pressure_mmHg: float = 760.0,
    extra_heat_J: float = 0.0,
    solids_mass_g: float = 0.0,
    solid_cp_J_per_gK: float = 0.8,
    consts: dict[str, Any] | None = None,
    root: Path | None = None,
) -> dict[str, Any]:
    """推进一个热演化时间步（能量守恒、无写死 ΔT）。

    参数：
        temperature_K 当前液体温度；volume_mL 当前液体体积（≈水质量 g，密度 1g/mL）
        power_W 热源标称功率（来自 apparatus 卡 heating.power_W）
        heat_loss_W_per_m2K 散热系数 h（物理层近似、来源锚定）
        exposed_area_m2 容器暴露换热面积 m²（表现层几何近似）
        env_temperature_K 环境温度；dt_s 时间步长（来自真实帧间隔、非预设）
        pressure_mmHg 环境气压（决定沸点）
        extra_heat_J 本步由**化学过程**额外放出/吸收的热 J（正为放热）。溶解吸热为负、
            结晶放热为正——它是操作产生的能量，与热源功率一起进同一本能量账，
            不能在前端换算成 ΔT（比热与水量属于求解侧，D-010-03）。
        solids_mass_g 容器内未溶/待熔固体的质量 g（016）：干固体加热必须能升温，
            否则「三水合醋酸钠干熔 58 °C」在热账起点就被跳过。
        solid_cp_J_per_gK 固相比热 J/(g·K)（缺省 0.8，盐类晶体的常见量级）。

    返回：
        temperature_K 演化后温度；volume_mL 蒸发失水后体积；evaporated_mL 本步蒸发量
        boiling 是否处于沸腾；heat_to_sensible_J 显热；heat_to_vapor_J 潜热；
        heat_lost_J 散热；boiling_point_C 当前气压沸点；energy_balance_J 能量账本残差
    """
    consts = consts or load_thermal(root)
    cp = float(consts["water_cp_J_per_gK"]["value"])          # J/(g·K)
    density = float(consts["water_density_g_per_L"]["value"])  # g/L
    h_vap = vaporization_J_per_g(consts)                       # J/g

    dt = max(0.0, min(dt_s, 1.0))  # 单步上限 1s，防卡顿导致数值跳变（表现层节流）
    mass_g = volume_mL * density / 1000.0  # mL→L→g（1 g/mL）
    solid_mass = max(0.0, solids_mass_g)
    # 016：热容 = 液体 + 固相。没有这一项，干固体永远停在环境温度（相变无从发生）。
    heat_capacity_J_per_K = mass_g * cp + solid_mass * solid_cp_J_per_gK
    t_bp_C = boiling_point_C(pressure_mmHg, consts)
    t_bp_K = t_bp_C + 273.15
    t_env = env_temperature_K

    # 净输入热功率：热源 − 自然对流散热（牛顿冷却项）
    if mass_g <= 0 and solid_mass <= 0:
        # 无液体：不升温、不蒸发，如实返回（无写死数值）
        # 注意：键集必须与正常分支**完全一致**——thermal_settle 无条件读
        # heat_from_reaction_J，缺键会让「空烧杯放上灯架点火」整条热 tick 500。
        return {
            "temperature_K": t_env, "volume_mL": 0.0, "evaporated_mL": 0.0,
            "boiling": False, "heat_to_sensible_J": 0.0, "heat_to_vapor_J": 0.0,
            "heat_lost_J": 0.0, "heat_from_reaction_J": extra_heat_J,
            "boiling_point_C": t_bp_C, "energy_balance_J": 0.0,
        }

    heat_lost_J = heat_loss_W_per_m2K * exposed_area_m2 * (temperature_K - t_env) * dt
    # 热源做功 + 反应热（可为负）：两者都是"进入这杯液体的能量"，同账结算
    heat_in_J = power_W * dt + extra_heat_J
    # 散热可能使净热为负（冷却）；显热可为负（降温）
    available_J = heat_in_J - heat_lost_J

    to_sensible_J = 0.0
    to_vapor_J = 0.0
    evaporated_g = 0.0
    new_T = temperature_K
    boiling = False

    if available_J >= 0:
        # 先算升到沸点所需显热
        headroom_K = max(0.0, t_bp_K - temperature_K)
        heat_to_boil_J = heat_capacity_J_per_K * headroom_K
        if available_J <= heat_to_boil_J:
            # 未到沸点：全部变显热
            to_sensible_J = available_J
            new_T = temperature_K + available_J / heat_capacity_J_per_K
        else:
            # 到沸点：显热用满，温度钳制，余热带入相变
            to_sensible_J = heat_to_boil_J
            new_T = t_bp_K
            boiling = True
            to_vapor_J = available_J - heat_to_boil_J
            evaporated_g = min(mass_g, to_vapor_J / h_vap)
            to_vapor_J = evaporated_g * h_vap  # 蒸发完则余量不再计入（守恒）
    else:
        # 净热为负：冷却，显热为负、温度下降
        to_sensible_J = available_J
        new_T = temperature_K + available_J / heat_capacity_J_per_K
        # 纯散热时温度渐近环境温度、不会低于它（牛顿冷却的边界）；
        # 但**有反应热时不能设这个下限**：真实吸热溶解（如 NaCl、NH4NO3）确实会把
        # 溶液压到室温以下（冰盐混合物就靠这个），而下一 tick 的牛顿项
        # (T<T_env → heat_lost 为负 → 从环境吸热) 会自动把它拉回来。
        if extra_heat_J == 0.0:
            new_T = max(t_env, new_T)
        # 冷却不产生新蒸发（沸腾中的惯性蒸发留待连续帧处理，不写死）

    evaporated_mL = evaporated_g / (density / 1000.0)  # g → mL（1 g/mL）
    new_volume_mL = max(0.0, volume_mL - evaporated_mL)
    # 能量账本：输入热 = 显热 + 潜热 + 散热（本步守恒，残差应≈0）
    energy_balance_J = heat_in_J - (to_sensible_J + to_vapor_J + heat_lost_J)

    return {
        "temperature_K": new_T,
        "volume_mL": new_volume_mL,
        "evaporated_mL": evaporated_mL,
        "boiling": boiling,
        "heat_to_sensible_J": to_sensible_J,
        "heat_to_vapor_J": to_vapor_J,
        "heat_lost_J": heat_lost_J,
        "heat_from_reaction_J": extra_heat_J,
        "boiling_point_C": t_bp_C,
        "energy_balance_J": energy_balance_J,
    }


def concentrate_substances(
    substances: list[dict[str, Any]], volume_before_mL: float, volume_after_mL: float,
) -> list[dict[str, Any]]:
    """蒸发失水后按比例浓缩溶质：浓度按体积反比上升，体积随溶剂减少。

    只作用于溶质（指示剂为痕量探针，浓度随体积浓缩但量不变）；水作为溶剂按新体积记。
    不虚构反应、不改物质的量，只按守恒重算浓度/体积。
    """
    if volume_before_mL <= 0 or volume_after_mL <= 0 or volume_after_mL >= volume_before_mL:
        return substances
    ratio = volume_before_mL / volume_after_mL  # 浓缩倍数 > 1
    out: list[dict[str, Any]] = []
    for s in substances:
        item = dict(s)
        item["concentration_mol_L"] = float(s.get("concentration_mol_L", 0.0)) * ratio
        item["volume_L"] = float(s.get("volume_L", 0.0)) / ratio
        out.append(item)
    return out


def thermal_settle(
    container_id: str,
    substances: list[dict[str, Any]],
    temperature_K: float,
    power_W: float,
    dt_s: float,
    exposed_area_m2: float = 0.01,
    env_temperature_K: float = 298.15,
    pressure_mmHg: float = 760.0,
    heat_loss_W_per_m2K: float | None = None,
    timestamp_ms: int = 0,
    extra_heat_J: float = 0.0,
    solids_mass_g: float = 0.0,
    solid_cp_J_per_gK: float = 0.8,
    root: Path | None = None,
    path_mm: float | None = None,
) -> dict[str, Any]:
    """热演化一步的完整结算（供热调度 tick 调用）：

    1. thermal_step 牛顿演化温度 + 沸腾蒸发失水（能量守恒、无写死 ΔT）；
    2. concentrate_substances 按失水比例浓缩溶质（守恒、不虚构）；
    3. 更新后的温度与浓缩组成进入 solve() 实时重算 pH/平衡（温度入求解）；
    4. 由求解状态派生现象（温度/沸腾指令）。

    返回 st.container_state 风格载荷供 gateway 定向推送：温度、体积、沸腾/蒸发、求解出口。
    """
    consts = load_thermal(root)
    h = heat_loss_W_per_m2K
    if h is None:
        h = float(consts["heat_loss_coeff_W_per_m2K"]["value"])

    volume_before_mL = sum(float(s.get("volume_L", 0.0)) for s in substances) * 1000.0
    step = thermal_step(
        temperature_K=temperature_K, volume_mL=volume_before_mL,
        power_W=power_W, heat_loss_W_per_m2K=h, exposed_area_m2=exposed_area_m2,
        env_temperature_K=env_temperature_K, dt_s=dt_s,
        pressure_mmHg=pressure_mmHg, extra_heat_J=extra_heat_J,
        solids_mass_g=solids_mass_g, solid_cp_J_per_gK=solid_cp_J_per_gK,
        consts=consts, root=root,
    )
    volume_after_mL = step["volume_mL"]
    concentrated = concentrate_substances(substances, volume_before_mL, volume_after_mL)

    spec = solve({
        "container_id": container_id,
        "substances": concentrated,
        "temperature_K": step["temperature_K"],
    }, root=root)
    directives = phenomena.derive(spec, timestamp_ms, root=root, path_mm=path_mm)
    # 沸腾：过热/相变状态派生（物理层状态，非化学事实层数值）
    if step["boiling"]:
        directives.append({
            "schema_version": "st.phenomenon.v1",
            "directive_id": f"{container_id}-boiling-{timestamp_ms}",
            "container_id": container_id,
            "type": "gas_bubble",  # 沸腾 = 剧烈气泡，归并到协议合法类型（12 类无 boiling）
            "timestamp_ms": timestamp_ms,
            "intensity": round(min(1.0, step["evaporated_mL"] / max(volume_before_mL, 1e-6) * 50), 6),
            "physics": {
                "boiling": True,  # 区分沸腾与普通气泡（表现层据此渲染翻滚+蒸汽）
                "temperature_K": round(step["temperature_K"], 4),
                "boiling_point_C": round(step["boiling_point_C"], 4),
                "evaporated_mL": round(step["evaporated_mL"], 6),
            },
            "trigger": {
                "observable": "temperature_vs_boiling_point",
                "source": "thermal_model",
                "condition": f"T={step['temperature_K']:.2f}K >= T_bp={step['boiling_point_C']:.2f}C",
                "derivation": "antoine_boiling",
            },
        })

    return {
        "container_id": container_id,
        "temperature_K": step["temperature_K"],
        "boiling_point_C": step["boiling_point_C"],
        "volume_mL": volume_after_mL,
        "evaporated_mL": step["evaporated_mL"],
        "boiling": step["boiling"],
        "concentrated_substances": concentrated,
        "speciation": spec,
        "directives": directives,
        "energy": {
            "heat_to_sensible_J": round(step["heat_to_sensible_J"], 4),
            "heat_to_vapor_J": round(step["heat_to_vapor_J"], 4),
            "heat_lost_J": round(step["heat_lost_J"], 4),
            "heat_from_reaction_J": round(step["heat_from_reaction_J"], 4),
            "energy_balance_J": round(step["energy_balance_J"], 6),
        },
    }
