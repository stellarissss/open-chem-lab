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
    phases: list[dict[str, Any]] | None = None,
    max_temperature_K: float | None = None,
    slurry: dict[str, Any] | None = None,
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
            # 016 返修：相变与封顶的出口在空容器里也必须存在（键集一致），
            # 否则 thermal_settle 读 transforms/heat_capped_J 时 KeyError → 整条热 tick 500。
            "heat_to_latent_J": 0.0, "heat_capped_J": 0.0,
            "heat_capacity_J_per_K": 0.0, "transforms": [],
            "heat_lost_J": 0.0, "heat_from_reaction_J": extra_heat_J,
            "boiling_point_C": t_bp_C, "energy_balance_J": 0.0,
        }

    # 016 补章：连片凝固（slurry）后自然对流被掐断，表面换热从「对流」降为「导热」。
    # 有效热导取 Maxwell–Eucken（球形夹杂）：
    #   k_eff = k_l·(k_s + 2k_l − 2φ(k_l − k_s)) / (k_s + 2k_l + φ(k_l − k_s))
    # 导热主导的表面换热 h_cond = k_eff / L（L = 液柱高，与 path_mm 同源），
    # 取 h 与 h_cond 的较小值。凝固后同一杯降同样的温要更久——这是断言，不是感觉。
    h_surface = heat_loss_W_per_m2K
    if slurry and slurry.get("gelled"):
        phi = min(0.95, max(0.0, float(slurry.get("phi", 0.0))))  # 固相体积分数上限 0.95（堆积极限近似，04 §5 表现层；非化学事实）
        k_s = float(slurry.get("k_s", 1.0))
        k_l = float(slurry.get("k_l", 0.6))
        k_eff = k_l * (k_s + 2 * k_l - 2 * phi * (k_l - k_s)) / (k_s + 2 * k_l + phi * (k_l - k_s))
        depth_m = max(1e-3, float(slurry.get("depth_m", 0.05)))
        h_surface = min(heat_loss_W_per_m2K, k_eff / depth_m)

    heat_lost_J = h_surface * exposed_area_m2 * (temperature_K - t_env) * dt
    # 热源做功 + 反应热（可为负）：两者都是"进入这杯液体的能量"，同账结算
    heat_in_J = power_W * dt + extra_heat_J
    # 散热可能使净热为负（冷却）；显热可为负（降温）
    rem_J = heat_in_J - heat_lost_J

    to_sensible_J = 0.0
    to_vapor_J = 0.0
    to_latent_J = 0.0
    capped_J = 0.0
    evaporated_g = 0.0
    new_T = temperature_K
    boiling = False
    transforms: list[dict[str, Any]] = []

    # ── 相变平台（016 返修）：跨熔点温度钉住，直到潜热吸放完毕再走显热 ──────────
    # 这是「冰浴钉 0 ℃」「三水合醋酸钠熔在 58 ℃」的同一套机制，不是两条特判。
    # 走法：沿温度轴逐段消耗 rem_J——每段先把显热用掉，遇到相变点就钉住，
    # 把剩余能量灌进潜热；灌满（固体全转完）才继续升温。
    phase_list = sorted(
        [p for p in (phases or [])
         if float(p.get("mass_g", 0)) > 1e-9 and float(p.get("latent_J_per_g", 0)) > 0],
        key=lambda p: float(p["temperature_K"]),
    )
    # 0) 已经「泡在比熔点更热的液体里」的固体：先按**液体显热 + 本拍净热**把它熔掉。
    #    这一步不能省——把冰块丢进 80 ℃ 的水，冰是靠水的显热化的，不是靠热源。
    #    能量账必须写成「显热变化 + 净热 = 潜热」，否则散热项（loss）会凭空消失：
    #    首版只记 lat，冰浴步就留下 −4.8 J 残差，被下面的能量守恒断言当场抓住。
    if phase_list:
        for ph in phase_list:
            tm = float(ph["temperature_K"])
            if tm >= new_T - 1e-9:
                break
            cap_before = heat_capacity_J_per_K
            sensible_available = cap_before * (new_T - tm)
            excess = sensible_available + rem_J          # rem_J 为负时是净失热，会少吃一点
            lat = float(ph["mass_g"]) * float(ph["latent_J_per_g"])
            if excess <= 1e-12:
                break
            if excess >= lat:
                transforms.append({"temperature_K": tm, "mass_g": float(ph["mass_g"]),
                                   "compound_id": ph.get("compound_id"), "direction": "melt"})
                to_sensible_J -= sensible_available
                # 多出来的部分本该让水结冰（本片不建模结冰），仍记作相变潜热——能量不丢
                to_latent_J += excess
                heat_capacity_J_per_K -= float(ph["mass_g"]) * solid_cp_J_per_gK
                rem_J = 0.0
                # 冰化完就停在相变点：再往下的冷量本该让水结冰，而本片不建模「结冰」相变。
                # 宁可钉在 0 ℃（冰水共存的真实读数），也不让一杯液态水跑到 −16 ℃ 这种
                # 物理上不存在的状态里。
                new_T = tm
            else:
                dm = excess / float(ph["latent_J_per_g"])
                transforms.append({"temperature_K": tm, "mass_g": dm,
                                   "compound_id": ph.get("compound_id"), "direction": "melt"})
                to_sensible_J -= sensible_available
                to_latent_J += excess
                heat_capacity_J_per_K -= dm * solid_cp_J_per_gK
                rem_J = 0.0
                new_T = tm
                break

    if rem_J > 0:
        for ph in phase_list:
            tm = float(ph["temperature_K"])
            if tm < new_T - 1e-9:
                continue          # 已经在当前温度以下：这一轮不会再向上穿过它
            need = heat_capacity_J_per_K * (tm - new_T)
            if rem_J <= need:
                new_T += rem_J / heat_capacity_J_per_K
                to_sensible_J += rem_J
                rem_J = 0.0
                break
            rem_J -= need
            to_sensible_J += need
            new_T = tm
            lat = float(ph["mass_g"]) * float(ph["latent_J_per_g"])
            if rem_J < lat:
                dm = rem_J / float(ph["latent_J_per_g"])
                transforms.append({"temperature_K": tm, "mass_g": dm,
                                   "compound_id": ph.get("compound_id"), "direction": "melt"})
                to_latent_J += rem_J
                heat_capacity_J_per_K -= dm * solid_cp_J_per_gK
                rem_J = 0.0
                break
            rem_J -= lat
            to_latent_J += lat
            transforms.append({"temperature_K": tm, "mass_g": float(ph["mass_g"]),
                               "compound_id": ph.get("compound_id"), "direction": "melt"})
            heat_capacity_J_per_K -= float(ph["mass_g"]) * solid_cp_J_per_gK
    elif rem_J < 0:
        # 冷却方向：水里有冰时，水把热交给冰、自己停在 0 ℃（冰浴的本质）。
        for ph in reversed(phase_list):
            # 只有溶剂相（冰）会在冷却方向上把体系钉在相变点；
            # 盐的熔点不是凝固边界——把烧杯钉在 58 ℃ 是错的（热冰就因为这一条永远冷不下来）。
            if not ph.get("pinnable"):
                continue
            tm = float(ph["temperature_K"])
            if tm > new_T + 1e-9:
                continue
            need = heat_capacity_J_per_K * (new_T - tm)
            if -rem_J <= need:
                new_T += rem_J / heat_capacity_J_per_K
                to_sensible_J += rem_J
                rem_J = 0.0
                break
            rem_J += need
            to_sensible_J -= need
            new_T = tm
            # 已经到相变点还在失热：再往下本该让水结冰（放潜热）。本片不建模结冰，
            # 于是把这段冷量记成「冻结放热」——能量账合上、温度钉在相变点、**冰不减少**。
            # 早先这里错记成 melt（失热却把冰化掉），既反物理又会让冰凭空消失。
            # 符号：结冰放热，故潜热项记负数（rem_J 本身是负的，直接加）。
            to_latent_J += rem_J
            rem_J = 0.0
            break

    # ── 余能走显热（升到沸点或降温），**先算完温度再封顶** ────────────────────
    if rem_J > 0:
        if new_T < t_bp_K - 1e-9:
            need = heat_capacity_J_per_K * (t_bp_K - new_T)
            if rem_J <= need:
                new_T += rem_J / heat_capacity_J_per_K
                to_sensible_J += rem_J
                rem_J = 0.0
            else:
                rem_J -= need
                to_sensible_J += need
                new_T = t_bp_K
        if rem_J > 0:
            boiling = True
    elif rem_J < 0:
        new_T += rem_J / heat_capacity_J_per_K
        to_sensible_J += rem_J
        if extra_heat_J == 0.0:
            # 纯散热时温度渐近环境温度、不会低于它（牛顿冷却的边界）；
            # 有反应热时不设这个下限：真实吸热溶解会把溶液压到室温以下。
            new_T = max(t_env, new_T)
            to_sensible_J = heat_capacity_J_per_K * (new_T - temperature_K)
        rem_J = 0.0

    # ── 液相线封顶（016 返修）：有晶体在场时，温度不得超过该组成的液相线 ────────
    # 越过液相线的能量不会让温度继续升，而是把晶体溶回去（吸热）。这就是相平衡：
    # 多出来的显热 = 回溶潜热，温度停在液相线上。关掉这段，新断言必须 FAIL。
    if max_temperature_K is not None and new_T > max_temperature_K + 1e-9:
        over_J = heat_capacity_J_per_K * (new_T - max_temperature_K)
        capped_J += over_J
        to_sensible_J -= over_J
        new_T = max_temperature_K

    # ── 沸腾蒸发：温度已钉在沸点，余热全部用于汽化 ───────────────────────────
    if boiling and rem_J > 0:
        evaporated_g = min(mass_g, rem_J / h_vap)
        to_vapor_J = evaporated_g * h_vap

    if rem_J < 0 and extra_heat_J == 0.0:
        # 纯散热时温度渐近环境温度、不会低于它（牛顿冷却的边界）；
        # 但**有反应热时不能设这个下限**：真实吸热溶解（如 NaCl、NH4NO3）确实会把
        # 溶液压到室温以下（冰盐混合物就靠这个），而下一 tick 的牛顿项会自动拉回来。
        new_T = max(t_env, new_T)
        # 修正显热账（被下限截掉的部分不算进液体）
        to_sensible_J = heat_capacity_J_per_K * (new_T - temperature_K)

    evaporated_mL = evaporated_g / (density / 1000.0)  # g → mL（1 g/mL）
    new_volume_mL = max(0.0, volume_mL - evaporated_mL)
    # 能量账本：输入热 = 显热 + 汽化潜热 + 相变潜热 + 散热 + 被液相线截住的能量
    # （被截住的那部分没有消失：它去溶晶体了，由前端按 capped_J 回溶，账在调用方合上）
    energy_balance_J = heat_in_J - (
        to_sensible_J + to_vapor_J + to_latent_J + heat_lost_J + capped_J)

    return {
        "temperature_K": new_T,
        "volume_mL": new_volume_mL,
        "evaporated_mL": evaporated_mL,
        "boiling": boiling,
        "heat_to_sensible_J": to_sensible_J,
        "heat_to_vapor_J": to_vapor_J,
        "heat_to_latent_J": to_latent_J,
        "heat_capped_J": capped_J,
        "transforms": transforms,
        "heat_capacity_J_per_K": heat_capacity_J_per_K,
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
    phases: list[dict[str, Any]] | None = None,
    max_temperature_K: float | None = None,
    slurry: dict[str, Any] | None = None,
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
        phases=phases, max_temperature_K=max_temperature_K,
        slurry=slurry,
        consts=consts, root=root,
    )
    volume_after_mL = step["volume_mL"]
    concentrated = concentrate_substances(substances, volume_before_mL, volume_after_mL)

    spec = solve({
        "container_id": container_id,
        "substances": concentrated,
        "temperature_K": step["temperature_K"],
    }, root=root)
    # 018：传浓缩后的物质清单，热结算的同时保留液-液分层指令——
    # 否则加热会让界面/乳化带从指令里消失（只派生温度与颜色），表现层误判为单相。
    directives = phenomena.derive(spec, timestamp_ms, root=root, path_mm=path_mm,
                                  substances=concentrated)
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
        # 相变与相平衡的出口（016 返修）：哪些固体真的熔了、多少能量被液相线截住
        "transforms": step["transforms"],
        "heat_capped_J": round(step["heat_capped_J"], 4),
        "heat_capacity_J_per_K": round(step["heat_capacity_J_per_K"], 4),
        "energy": {
            "heat_to_sensible_J": round(step["heat_to_sensible_J"], 4),
            "heat_to_vapor_J": round(step["heat_to_vapor_J"], 4),
            "heat_to_latent_J": round(step["heat_to_latent_J"], 4),
            "heat_capped_J": round(step["heat_capped_J"], 4),
            "heat_lost_J": round(step["heat_lost_J"], 4),
            "heat_from_reaction_J": round(step["heat_from_reaction_J"], 4),
            "energy_balance_J": round(step["energy_balance_J"], 6),
        },
    }
