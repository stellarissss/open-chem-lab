"""不相溶液-液通用物理（spec-018，D-018-01）。

为什么是通用规则而不是「石蜡油/水」特判
----------------------------------------
分层不是一种现象规则，而是两个通用物性的事实后果：
  - 两种液体互不相溶（物质卡 `immiscible_with` 声明）；
  - 密度差足够大（> 0.05 g/mL）；
  - 折射率不同（界面产生 Fresnel 反射，正立面下掠射角使反射更强 → 界面自发可见）；
  - 表面张力不同（Antonow 近似给界面张力 → 毛细长度给弯月面上翘尺度）。

任何液体对，只要卡上有这些物性，就走同一套公式；缺物性则不产出（无源不画）。
石蜡油只是第一个带齐物性的真实样本，不是被写死的特例。换一组带物性的液体同样成立。

乳化带恢复链（用户裁决：搅拌输入功率派生粒径，不写死秒数）：
  搅拌功率 P → 单位质量耗散率 ε → Hinze 最大稳定液滴 d_max → Sauter 平均 d32
  → Stokes 终端速度 v = g·d²·Δρ/(18μ) → 恢复时间 τ = 液柱高/v。
每一环都是物理公式，系数来自文献并在函数注释中锚定；无一处固定秒数。

纯函数、零外部依赖（只用标准库），本地与 CI 同构。
"""
from __future__ import annotations

import math
from typing import Any, Iterable

# 物理常量（SI）。来源写进注释，改常数须同步 spec 决策与 CREDITS。
G_M_S2 = 9.80665           # 标准重力加速度 m/s²（CODATA）
WATER_MU_PA_S = 1.002e-3   # 水动力黏度 Pa·s @20°C（CRC Handbook）
WATER_RHO_G_ML = 1.0       # 水密度 g/mL（298.15 K，与 water 卡 density_g_ml 同源；连续相缺省）
DENSITY_GAP_MIN_G_ML = 0.05  # 分层密度差下限 g/mL（spec-018 契约）

# Hinze/Kolmogorov 最大稳定液滴系数：d_max = C_h · (γ/ρ_c)^(3/5) · ε^(-2/5)
# C_h ≈ 0.725（Hinze 1955；Van & Mason 1984 实验取 0.725±0.05），连续相 ρ_c。
HINZE_C = 0.725
# Sauter 平均直径 d32 与最大稳定滴 d_max 之比（液滴破碎分布，d32 ≈ 0.5·d_max，
# 见 Hinze 1955 / Coulaloglou & Tavlarides 1977 的-drop 分布近似）。
D32_OVER_DMAX = 0.5

# —— 球体几何与阻力关联式系数（标准数学/流体力学身份，非化学事实）——
SPHERE_VOLUME_DENOM = 6.0        # 球体积 V = πd³/6（几何定义）
SPHERE_AREA_DENOM = 4.0          # 圆截面积 A = πd²/4（几何定义）
# Schiller–Naumann 阻力关联 Cd = 24/Re·(1+0.15·Re^0.687)（Re<1000），牛顿区 Cd=0.44。
# 来源：Schiller & Naumann 1935；Clift, Gauvin & Grace《Bubbles, Drops and Particles》1978。
SN_CD_COEFF = 24.0
SN_CD_CORRECTION = 0.15
SN_CD_EXPONENT = 0.687
NEWTON_CD = 0.44
SN_RE_UPPER = 1000.0             # 关联式适用上限 Re（层流/过渡区）
TURBULENT_RE_MIN = 1e4           # 搅拌功率数进入湍流平台的最小 Re（Hall 2018）
STIR_LAMINAR_KP = 60.0           # 层流功率数 Np = K_p/Re 的桨式常数 K_p（Hall 2018）
ML_PER_M3 = 1e6                  # mL→m³ 量纲换算（1 m³ = 1e6 mL）
ORG_VOLUME_MAJORITY = 0.5        # 互溶族内有机相体积占比过半 → 该族标 organic（几何多数判据，非化学事实）


def _num(v: Any) -> float | None:
    """取有限正数，否则 None（缺物性 = 无源，不猜）。"""
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) and f > 0 else None


def relative_density_gap(rho_a: float, rho_b: float) -> float:
    """相对密度差 |ρa−ρb|/max(ρa,ρb)（无量纲，用于判定分层是否可建立）。"""
    hi = max(rho_a, rho_b)
    return abs(rho_a - rho_b) / hi if hi > 0 else 0.0


def fresnel_reflectance(n_a: float, n_b: float) -> float:
    """正入射 Fresnel 反射率 R = ((n_a−n_b)/(n_a+n_b))²，0..1。

    两液相折射率不同 → 界面反射光 → 界面可见。正立面下视线接近掠射角，
    实际反射强于正入射值（ Fresnel 随入射角单调升至 1），故 R 是可见性的下界，
    不是「画一条线的开关」——渲染层按 R 决定界面高光强度，物理上连续。
    """
    s = n_a + n_b
    if s <= 0:
        return 0.0
    return ((n_a - n_b) / s) ** 2


def interfacial_tension_mN_m(gamma_a: float, gamma_b: float) -> float:
    """Antonow 规则的液-液界面张力近似 γ_AB ≈ |γ_A − γ_B|（mN/m）。

    Antonow 规则是工程近似（严格值需测），但对水/烃体系给出正确量级
    （水 72.75 − 石蜡 31 ≈ 42 mN/m，实测 40–55 mN/m）。只用于物理派生，不进化学账。
    """
    return abs(gamma_a - gamma_b)


def capillary_length_mm(gamma_mN_m: float, delta_rho_g_ml: float) -> float | None:
    """毛细长度 l_c = √(γ/(Δρ·g))（mm）：界面附近弯月面的上翘尺度。

    γ 用 N/m（mN/m ÷ 1000），Δρ 用 kg/m³（g/mL × 1000）。
    水/石蜡（γ≈42 mN/m, Δρ≈0.14 g/mL）→ l_c≈5.5 mm，与真实油水界面弯月面量级一致。
    """
    gamma = gamma_mN_m / 1000.0
    drho = abs(delta_rho_g_ml) * 1000.0
    if drho <= 0 or gamma <= 0:
        return None
    return math.sqrt(gamma / (drho * G_M_S2)) * 1000.0


def stokes_velocity_mm_s(d32_mm: float, delta_rho_g_ml: float,
                         mu_mPa_s: float = WATER_MU_PA_S * 1000,
                         rho_continuous_g_ml: float = WATER_RHO_G_ML) -> float:
    """Stokes 终端速度 v = g·d²·Δρ/(18μ)（mm/s），**仅低雷诺数（Re<1）成立**。

    d32 用 mm → m，Δρ 用 g/mL → kg/m³，μ 用 mPa·s → Pa·s（÷1000）。
    rho_continuous_g_ml 是连续相密度（原实现写死 water=1000 kg/m³；P2-3 外露为参数，
    由调用方从实际连续相层密度传入，缺省水）。这是与 phenomena.py::stokes_settling_mm_s
    同式的液滴版本（连续相黏度）。

    物理正确性：Stokes 只在 Re = ρ·v·d/μ < 1 时有效。粗液滴（mm 级）Re≫1，
    公式会给出荒谬的超音速值。对超出 Stokes 域的液滴，改用牛顿阻力区
    v = 1.74·√(g·d·Δρ/ρ_c)（球形阻力系数 Cd≈0.44 的终端速度），保证速度与
    粒径的关系连续且量级正确。这是物理分区，不是为某个数字打补丁。
    """
    d_m = d32_mm / 1000.0
    drho = abs(delta_rho_g_ml) * 1000.0
    mu = mu_mPa_s / 1000.0
    if d_m <= 0 or drho <= 0 or mu <= 0:
        return 0.0
    rho_c = rho_continuous_g_ml * 1000.0  # 连续相密度 kg/m³（由调用方按连续相层传入）
    # 目标：终端速度 v 必须随粒径 d **单调增**（全阻力区）。用 Schiller–Naumann
    # 阻力系数 Cd(Re)=24/Re·(1+0.15·Re^0.687)（Re<1000）与牛顿区 Cd=0.44 连续衔接，
    # 对终端速度平衡 0.5·Cd·ρ_c·v²·A = (ρ_d−ρ_c)·g·V 做少量迭代求解。
    # 这是标准球阻力关联（Schiller & Naumann 1935；Clift, Gauvin & L漂流 1978），
    # 全程 Cd(Re) 连续 → v(d) 单调，杜绝分段插值的非单调拐点。
    area = math.pi * d_m * d_m / SPHERE_AREA_DENOM
    volume = math.pi * d_m ** 3 / SPHERE_VOLUME_DENOM
    buoyancy = drho * G_M_S2 * volume
    v = G_M_S2 * d_m * d_m * drho / (18.0 * mu)  # Stokes 初值
    for _ in range(30):
        re = rho_c * v * d_m / mu
        if re < 1e-8:
            break
        if re < SN_RE_UPPER:
            cd = SN_CD_COEFF / re * (1.0 + SN_CD_CORRECTION * re ** SN_CD_EXPONENT)
        else:
            cd = NEWTON_CD
        v_new = math.sqrt(2.0 * buoyancy / max(rho_c * cd * area, 1e-30))
        if abs(v_new - v) < 1e-12 * max(v, 1e-12):
            v = v_new
            break
        v = v_new
    return v * 1000.0


# 搅拌功率数 Np（湍流 Re>1e4）：平板桨 ≈1.8（Hall, Rules of Thumb for Chemical
# Engineers, 2018, p.104–105；myengineeringtools 功率数表）。玻璃棒划圈近似平板桨。
STIR_POWER_NUMBER = 1.8


def stir_dissipation_W_per_kg(omega_rad_s: float, radius_mm: float,
                              immersion_mm: float, volume_mL: float,
                              rho_g_ml: float, mu_mPa_s: float) -> float:
    """玻璃棒搅拌的单位质量耗散率 ε（W/kg）。

    用搅拌功率的标准工程公式（不是黏性剪切近似——后者低估几个数量级）：
        P = Np · ρ · N³ · D⁵
    其中 Np 是功率数（湍流下为常数，平板桨≈1.8），N = ω/(2π) 转/秒，
    D = 2·r 为棒划圈等效桨径。Re = ρ·N·D²/μ 判湍流是否成立；层流区用
    Np_lam = K_p/Re（K_p≈60，桨式）连续过渡，避免 Re 小时功率发散。

    来源：Hall《Rules of Thumb for Chemical Engineers》2018 p.104–105；
   Hemrajani & Tatterson 功率数关联；工程指南 P/V 典型 50–500 W/m³。
    除以液体质量得 ε（W/kg），供 Hinze 液滴破碎用。
    """
    if omega_rad_s <= 0 or radius_mm <= 0 or immersion_mm <= 0 or volume_mL <= 0:
        return 0.0
    rho = max(rho_g_ml, 1e-6) * 1000.0            # kg/m³
    mu = max(mu_mPa_s, 1e-6) / 1000.0             # Pa·s
    D = 2.0 * radius_mm / 1000.0                  # 等效桨径 m（棒划圈直径）
    N = omega_rad_s / (2.0 * math.pi)             # 转/秒
    Re = rho * N * D * D / mu
    if Re > TURBULENT_RE_MIN:
        Np = STIR_POWER_NUMBER
    elif Re > 0:
        Np = max(STIR_POWER_NUMBER, STIR_LAMINAR_KP / Re)  # 层流/过渡：Np = K_p/Re，下限接湍流值
    else:
        return 0.0
    power_W = Np * rho * (N ** 3) * (D ** 5)
    mass_kg = max(volume_mL, 1e-6) / ML_PER_M3 * rho    # mL→m³ ÷1e6，×密度
    return power_W / max(mass_kg, 1e-9)


def hinze_d32_mm(epsilon_W_kg: float, gamma_mN_m: float,
                 rho_continuous_g_ml: float) -> float | None:
    """Hinze 最大稳定液滴 → Sauter 平均 d32（mm）。

    d_max = C_h·(γ/ρ_c)^(3/5)·ε^(−2/5)，d32 = 0.5·d_max。
    γ 用 N/m，ρ_c 用 kg/m³，ε 用 W/kg。ε→0 时液滴趋于无穷大（不破碎），
    返回 None 表示「无搅拌分散、无需恢复」——静置的清晰界面本就不该算乳化。
    """
    if epsilon_W_kg <= 0 or gamma_mN_m <= 0 or rho_continuous_g_ml <= 0:
        return None
    gamma = gamma_mN_m / 1000.0
    rho = rho_continuous_g_ml * 1000.0
    d_max_m = HINZE_C * (gamma / rho) ** 0.6 * epsilon_W_kg ** (-0.4)
    return D32_OVER_DMAX * d_max_m * 1000.0


def emulsion_recovery_s(epsilon_W_kg: float, gamma_mN_m: float,
                        rho_continuous_g_ml: float, delta_rho_g_ml: float,
                        column_height_mm: float, mu_mPa_s: float) -> float | None:
    """乳化带静置恢复时间 τ = 液柱高 / Stokes 速度（s）。全程物理派生，无写死秒数。

    物理上限：液滴 d32 不可能大于液柱高（超过就不是「分散液滴」而是宏观两层，
    Stokes 公式也失效）。超过则视为未形成乳化带 → 返回 None（界面直接清晰）。
    """
    d32 = hinze_d32_mm(epsilon_W_kg, gamma_mN_m, rho_continuous_g_ml)
    if d32 is None or column_height_mm <= 0 or d32 >= column_height_mm:
        return None
    v = stokes_velocity_mm_s(d32, delta_rho_g_ml, mu_mPa_s, rho_continuous_g_ml)
    if v <= 0:
        return None
    return column_height_mm / v


def _immiscible_pair(cid_a: str, cid_b: str,
                     compound_props: dict[str, dict[str, Any]]) -> bool:
    """事实层互不相溶声明（对称）：任一方 `immiscible_with` 列出对方即判不互溶。

    不写物质名；煤油与苯甲酸苄酯彼此未声明不互溶 → 互溶（合成一个有机相），
    各自声明 `immiscible_with:["water"]` → 与水不互溶（各自与水成界面）。
    """
    ia = (compound_props.get(cid_a) or {}).get("immiscible_with") or []
    ib = (compound_props.get(cid_b) or {}).get("immiscible_with") or []
    return cid_b in ia or cid_a in ib


def _aggregate_group(members: list[tuple[str, dict[str, Any], float, bool, str]]) -> dict[str, Any]:
    """把互溶族内若干液体按体积加权聚合成一相（物性体积加权、kind 由有机体积占比定）。"""
    g: dict[str, Any] = {"volume_mL": 0.0, "rho_w": 0.0, "n_w": 0.0, "gamma_w": 0.0,
                         "org_vol": 0.0, "have_n": True, "have_gamma": True}
    for _cid, props, vol, organic, _phase in members:
        g["volume_mL"] += vol
        g["rho_w"] += float(props.get("density_g_ml") or 0.0) * vol
        n = _num(props.get("refractive_index"))
        gamma = _num(props.get("surface_tension_mN_m"))
        g["have_n"] = g["have_n"] and n is not None
        g["have_gamma"] = g["have_gamma"] and gamma is not None
        g["n_w"] += (n or 0.0) * vol
        g["gamma_w"] += (gamma or 0.0) * vol
        if organic:
            g["org_vol"] += vol
    v = g["volume_mL"]
    g["kind"] = "organic" if g["org_vol"] > ORG_VOLUME_MAJORITY * v else "aqueous"
    g["density_g_ml"] = g["rho_w"] / v
    return g


def _finalize_layers(groups: list[dict[str, Any]], merge_close: bool) -> list[dict[str, Any]]:
    """把聚合好的相族排 [上→下]（密度升序）、挂界面物理。

    `merge_close=True` 是旧兼容口径（无 `immiscible_with` 声明时按 Δρ 阈值合并回单相）；
    事实层已声明不互溶的族之间**不做**密度差合并——不互溶是热力学判据，
    密度差只决定沉降速度（Stokes 恢复时间），不决定「是否分层」：
    煤油+苯甲酸苄酯混合有机相 ρ≈0.959 与水 1.00 差 0.041 仍会分层，只是慢。
    """
    layers: list[dict[str, Any]] = []
    for g in groups:
        v = g["volume_mL"]
        layer: dict[str, Any] = {
            "kind": g["kind"],
            "volume_mL": round(v, 6),
            "density_g_ml": round(g["density_g_ml"], 5),
        }
        if g["have_n"]:
            layer["refractive_index"] = round(g["n_w"] / v, 5)
        if g["have_gamma"]:
            layer["surface_tension_mN_m"] = round(g["gamma_w"] / v, 4)
        layers.append(layer)
    # 重在下：密度降序（渲染层收到的是 [上→下]，故反转）
    layers.sort(key=lambda x: x["density_g_ml"], reverse=True)
    layers.reverse()  # 现在 [上→下] = 密度升序

    if len(layers) < 2:
        return layers  # 单相：长度 1，不产 interface

    for i in range(len(layers) - 1):
        upper, lower = layers[i], layers[i + 1]
        drho = abs(lower["density_g_ml"] - upper["density_g_ml"])
        if merge_close and drho <= DENSITY_GAP_MIN_G_ML:
            return [{"kind": "aqueous", "volume_mL": round(sum(x["volume_mL"] for x in layers), 6),
                     "density_g_ml": round(sum(x["density_g_ml"] * x["volume_mL"] for x in layers)
                                           / sum(x["volume_mL"] for x in layers), 5)}]
        # Antonow 界面张力 + Fresnel 反射率：都挂在下层，描述与上方相邻相的界面
        n_u, n_l = upper.get("refractive_index"), lower.get("refractive_index")
        gu, gl = upper.get("surface_tension_mN_m"), lower.get("surface_tension_mN_m")
        if gu is not None and gl is not None:
            lower["interface_gamma_mN_m"] = round(interfacial_tension_mN_m(gu, gl), 4)
            lc = capillary_length_mm(lower["interface_gamma_mN_m"], drho)
            if lc is not None:
                lower["capillary_length_mm"] = round(lc, 3)
        if n_u is not None and n_l is not None:
            lower["fresnel_reflectance"] = round(fresnel_reflectance(n_u, n_l), 6)
    return layers


def separate_phases(contents: Iterable[dict[str, Any]],
                    compound_props: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    """从 contents[] 按**互不相溶等价类**派生液相分层（[上→下]，密度升序）。

    判定（通用，不写物质对，N1）：
      1. 事实层 `immiscible_with` 声明两两不互溶关系（对称）；
      2. 彼此**未**声明不互溶的液体视为互溶 → 合并为一相，物性按体积加权
         （煤油与苯甲酸苄酯互溶 → 一个有机相；液体石蜡与大豆油同理）；
      3. 声明不互溶的液体必须分属不同相。按 cid 排序后贪心分族（顺序无关），
         同族内两两互溶，族间至少存在一条不互溶声明支撑；
      4. 相族按密度升序排 [上→下]；族间界面张力按 Antonow 近似、毛细长度、
         Fresnel 反射率都挂在下层供渲染算弯月面/菲涅尔。
      5. 兼容分支：若 facts 层完全无 `immiscible_with` 声明（旧蜕变用例），
         退回按 `phase` 分组 + Δρ>0.05 判据，保证旧契约不破。
    返回 [] 表示无液相（contents 为空或无液体物性）——无源不画。
    """
    liqs: list[tuple[str, dict[str, Any], float, bool, str]] = []
    any_declared = False
    for c in contents:
        cid = str(c.get("compound_id", ""))
        props = compound_props.get(cid, {})
        # 只有声明了液体物性（密度）的 content 才参与分层；溶质（盐/酸）不是独立液相。
        rho = _num(props.get("density_g_ml"))
        vol = float(c.get("volume_L") or 0.0) * 1000.0  # L → mL
        if rho is None or vol <= 0:
            continue
        imm = props.get("immiscible_with") or []
        any_declared = any_declared or bool(imm)
        organic = "water" in imm
        liqs.append((cid, props, vol, organic, str(c.get("phase") or "aqueous")))

    if not liqs:
        return []

    if any_declared:
        # 事实层互溶族：按 cid 排序（与倒液顺序无关），贪心把「与族内全员互溶」的并入
        families: list[list[tuple[str, dict[str, Any], float, bool, str]]] = []
        for item in sorted(liqs, key=lambda x: x[0]):
            for fam in families:
                if all(not _immiscible_pair(item[0], m[0], compound_props) for m in fam):
                    fam.append(item)
                    break
            else:
                families.append([item])
        return _finalize_layers([_aggregate_group(f) for f in families], merge_close=False)

    # 兼容分支：无 immiscible_with 声明的旧输入，按 phase 分组 + Δρ 阈值
    groups: dict[str, dict[str, Any]] = {}
    for cid, props, vol, _organic, phase in liqs:
        kind = phase
        g = groups.setdefault(kind, {"kind": kind, "volume_mL": 0.0, "rho_w": 0.0,
                                     "n_w": 0.0, "gamma_w": 0.0, "org_vol": 0.0,
                                     "have_n": True, "have_gamma": True})
        g["volume_mL"] += vol
        g["rho_w"] += float(props.get("density_g_ml") or 0.0) * vol
        n = _num(props.get("refractive_index"))
        gamma = _num(props.get("surface_tension_mN_m"))
        g["have_n"] = g["have_n"] and n is not None
        g["have_gamma"] = g["have_gamma"] and gamma is not None
        g["n_w"] += (n or 0.0) * vol
        g["gamma_w"] += (gamma or 0.0) * vol
        g["org_vol"] += vol if kind == "organic" else 0.0
    for g in groups.values():
        g["density_g_ml"] = g["rho_w"] / g["volume_mL"]
    return _finalize_layers(list(groups.values()), merge_close=True)
