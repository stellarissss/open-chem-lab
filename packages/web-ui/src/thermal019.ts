/**
 * thermal019.ts — 019 台面级通用热浴 / 干燥 / 分解推进（纯函数，不依赖 zustand）
 *
 * 职责：把 apparatus 卡与 thermalBath 物理层连接到台面实体。
 * - 浴的识别与物性一律读卡（type === "bath"、physics.bath_medium），零 apparatus_id 特判；
 * - 干燥失水读持液/结晶水账，分解读事实层平衡分解压与动力学；
 * - 热坩埚称量漂移由热浮力气流速度派生，不写死误差数值。
 */
import {
  airProperties, AMBIENT_CO2_PARTIAL_PRESSURE_ATM, bathEnergyStep, bathHeatTransferCoeff,
  bathSelfEnergyStep, DESICCATOR_VAPOR_PRESSURE_KPA, dryingMassLossG, decompositionStep,
  hydrateEquilibriumPressureKPa, KELVIN_OFFSET_K, oilCombustionRateGPerS,
  silicaGelVaporPressureKPa, VAPOR_GAS_CONSTANT_J_PER_KGK,
  type BathMediumKind, type BathMediumProps, type BathSelfResult, type DecompositionRule,
  type ThermalBathConstants,
} from "./thermalBath";
import { WATER_DENSITY_G_ML, WATER_MOLAR_MASS_G_MOL } from "./benchSolids";

export interface ThermalApparatus {
  apparatus_id: string;
  type?: string;
  capacity_mL?: number;
  max_temp_K?: number;
  physics?: {
    empty_mass_g?: number;
    material?: string;
    wall_thickness_mm?: number;
    bath_medium?: BathMediumKind;
    bath_cp_J_per_gK?: number;
    bath_density_g_ml?: number;
    bath_conductivity_W_per_mK?: number;
    bath_viscosity_mPa_s?: number;
    bath_expansion_per_K?: number;
    bath_fill_mL?: number;
    resolution_g?: number;
    capacity_g?: number;
    draft_shield?: boolean;
    desiccant?: string;
    desiccant_mass_g?: number;
    desiccant_capacity_g_per_g?: number;
    flash_point_K?: number;
    autoignition_K?: number;
    thermal_shock_limit_K?: number;
    perforated_plate_height_frac?: number;
    jaw_opening_mm?: number;
    lid?: {
      enabled?: boolean;
      lid_mass_g?: number;
      lid_height_mm?: number;
      closed_gap_mm?: number;
      ajar_gap_mm?: number;
      open_gap_mm?: number;
      ref_gap_mm?: number;
      slide_mm?: number;
    };
    door?: {
      enabled?: boolean;
      opening_width_mm?: number;
      opening_height_mm?: number;
      closed_leak_frac?: number;
    };
  };
  render?: { height_mm?: number; width_mm?: number };
  heating?: { power_W?: number; kind?: string };
}

export interface ThermalItem {
  instance_id: string;
  apparatus_id: string;
  kind?: string;
  x_mm: number;
  z_mm: number;
  volume_mL?: number;
  temperature_K?: number;
  solids?: Array<{ compound_id: string; mass_g: number }>;
  filter?: { holdUp_mL?: number };
  bath_of?: { bath_id: string; at_ms: number };
  /** 019 干燥与恒重账（含水/结晶水、称量序列、恒重判定） */
  dry_state?: {
    removable_water_g: number;
    weighings_g: number[];
    constant_weight: boolean;
    in_desiccator?: boolean;
    desiccator_id?: string;
  };
  /** 019 干燥器湿气账：硅胶吸附水 + 密闭空气水汽，物料守恒闭环 */
  desiccant_state?: { water_g: number; capacity_g: number; silica_g: number };
  /** 019 浴的相变/燃烧可见态 */
  boiling?: boolean;
  smoking?: boolean;
  burning?: boolean;
  /** 019 热分解账（剩余可分解摩尔、累计进度、累计 CO₂） */
  decomposition?: {
    compound_id: string;
    remaining_mol: number;
    extent_mol: number;
    gas_co2_mol: number;
  };
  /** 019 分析天平防风罩是否关闭；马弗炉炉膛温度 */
  draft_shield_open?: boolean;
  furnace_temperature_K?: number;
  /** 干燥器磨口滑盖开合（0=合、1=全滑开，连续派生水汽分压与硅胶加湿） */
  desiccator_lid_open?: boolean;
  /** 马弗炉铰链门开合（进入散热能量账） */
  furnace_door_open?: boolean;
  /** 坩埚盖开/留缝/闭三档与派生连续缝隙 mm */
  crucible_lid_state?: "open" | "ajar" | "closed";
  crucible_lid_gap_mm?: number;
  /** 试剂瓶塞是否拔开（敞口蒸发/吸湿） */
  cap_open?: boolean;
}

const BATH_TYPES = new Set(["bath", "ice_bath"]);
const HEATER_TYPES = new Set(["burner", "hot_plate", "muffle_furnace"]);

export const isBathApparatus = (ap?: ThermalApparatus): boolean =>
  Boolean(ap && BATH_TYPES.has(ap.type ?? ""));
export const isBathItem = (item: ThermalItem, apparatus: readonly ThermalApparatus[]): boolean =>
  isBathApparatus(apparatus.find((a) => a.apparatus_id === item.apparatus_id));
export const isHeaterApparatus = (ap?: ThermalApparatus): boolean =>
  Boolean(ap && (HEATER_TYPES.has(ap.type ?? "") || ap.heating));
export const isAnalyticalBalance = (ap?: ThermalApparatus): boolean =>
  ap?.type === "analytical_balance" || Boolean(ap?.physics?.draft_shield);
export const isDesiccator = (ap?: ThermalApparatus): boolean => ap?.type === "desiccator";
export const isMuffleFurnace = (ap?: ThermalApparatus): boolean => ap?.type === "muffle_furnace";
export const isCrucible = (ap?: ThermalApparatus): boolean => ap?.type === "crucible";

/** 冰浴归通用浴的 medium=ice；其余按卡上 bath_medium。 */
export function bathMediumOf(ap: ThermalApparatus | undefined): BathMediumKind {
  if (ap?.type === "ice_bath") return "ice";
  return ap?.physics?.bath_medium ?? "water";
}

/** 浴介质物性（来自器材卡 + thermal_bath 签核常数；冰浴水相取水的签核物性）。 */
export function bathPropsOf(ap: ThermalApparatus, constants: ThermalBathConstants): BathMediumProps {
  const p = ap.physics;
  const medium = bathMediumOf(ap);
  if (medium === "ice") {
    const w = waterPropsOf(constants);
    return w;
  }
  const cp = p?.bath_cp_J_per_gK ?? 0;
  const density = p?.bath_density_g_ml ?? 0;
  if (!cp || !density) throw new Error(`${ap.apparatus_id}: 缺浴介质 cp/density（未签核不进热账）`);
  return {
    cp_J_per_gK: cp,
    density_g_ml: density,
    conductivity_W_per_mK: p?.bath_conductivity_W_per_mK ?? 0,
    viscosity_mPa_s: p?.bath_viscosity_mPa_s ?? 0,
    expansion_per_K: p?.bath_expansion_per_K ?? 0,
  };
}

/** 冰浴水相的签核物性（thermal_bath.json，与 thermal.json 水比热一致）。 */
export function waterPropsOf(constants: ThermalBathConstants): BathMediumProps {
  return {
    cp_J_per_gK: 4.184,
    density_g_ml: constants.water_density_g_ml?.value ?? 0.9982,
    conductivity_W_per_mK: constants.water_conductivity_W_per_mK.value,
    viscosity_mPa_s: constants.water_viscosity_mPa_s?.value ?? 1.002,
    expansion_per_K: constants.water_expansion_per_K.value,
  };
}

/** 容器浸没深度与浸湿面积（底面 + 侧壁浸入段，按浴深与容器高取小者）。 */
export function wettedGeometryOf(
  bath: ThermalItem, vessel: ThermalItem, apparatus: readonly ThermalApparatus[],
): { area_mm2: number; length_m: number } {
  const bAp = apparatus.find((a) => a.apparatus_id === bath.apparatus_id);
  const vAp = apparatus.find((a) => a.apparatus_id === vessel.apparatus_id);
  const vR = Math.max(4, (vAp?.render?.width_mm ?? 60) / 2 - 1.5);
  const bR = Math.max(10, (bAp?.render?.width_mm ?? 160) / 2 - 3);
  const vH = vAp?.render?.height_mm ?? 80;
  const bH = bAp?.render?.height_mm ?? 100;
  const bVol = bAp?.physics?.bath_fill_mL ?? bath.volume_mL ?? 700;
  const bathDepth = Math.min(bH, (bVol * 1000) / (Math.PI * bR * bR));
  const submerged = Math.max(0, Math.min(vH, bathDepth));
  const area_mm2 = Math.PI * vR * vR + 2 * Math.PI * vR * submerged;
  return { area_mm2, length_m: Math.max(1e-3, submerged / 1000) };
}

/** 坐浴一步换热：返回能量守恒的 q_J 与物性派生的 h。 */
export function bathVesselExchange(
  bath: ThermalItem, vessel: ThermalItem, apparatus: readonly ThermalApparatus[],
  constants: ThermalBathConstants, dt_s: number,
): ReturnType<typeof bathEnergyStep> {
  const bAp = apparatus.find((a) => a.apparatus_id === bath.apparatus_id)!;
  const geo = wettedGeometryOf(bath, vessel, apparatus);
  return bathEnergyStep({
    bath_temperature_K: bath.temperature_K ?? 298.15,
    vessel_temperature_K: vessel.temperature_K ?? 298.15,
    wetted_area_mm2: geo.area_mm2,
    characteristic_length_m: geo.length_m,
    medium: bathMediumOf(bAp),
    props: bathPropsOf(bAp, constants),
    dt_s, constants,
  });
}

/** 空气自然对流换热系数（也由 Nu(Ra,Pr) 派生，用于马弗炉炉膛与浴面散热）。 */
export function airConvectionCoeff(
  deltaT_K: number, length_m: number, constants: ThermalBathConstants,
): number {
  return bathHeatTransferCoeff("water", airProperties(constants), deltaT_K, length_m, constants).h_W_per_m2K;
}

export interface DryingStepResult {
  /** 本拍失水 g（进物料账，扣持液/结晶水）。 */
  lost_g: number;
  /** 自由水（滤饼持液）失水 g。 */
  free_water_g: number;
  /** 结晶水失水 g（由步阶平衡水汽压驱动）。 */
  hydrate_water_g: number;
  /** 本拍环境水汽分压 kPa（干燥器由硅胶湿气账派生）。 */
  ambient_vapor_pressure_kPa: number;
  /** 是否进入恒重（药典 0.3 mg，连续两次称量差）。 */
  constant_weight: boolean;
}

/** 干燥器内水汽分压：由硅胶含水量沿事实层吸附等温线反推；滑盖开合时向环境 RH 连续混合。 */
export function desiccatorVaporPressureKPa(
  desiccator: ThermalItem | undefined, temperature_K: number, constants: ThermalBathConstants,
  lid_open_frac = desiccator?.desiccator_lid_open ? 1 : 0,
): number {
  const ambient = constants.ambient_vapor_partial_pressure_kPa.value;
  const sealed = !desiccator?.desiccant_state
    ? DESICCATOR_VAPOR_PRESSURE_KPA
    : (desiccator.desiccant_state.capacity_g > 0
      && desiccator.desiccant_state.water_g >= desiccator.desiccant_state.capacity_g)
        ? ambient
        : Math.max(DESICCATOR_VAPOR_PRESSURE_KPA,
          silicaGelVaporPressureKPa(
            desiccator.desiccant_state.water_g, desiccator.desiccant_state.silica_g,
            temperature_K, constants, ambient));
  const f = Math.max(0, Math.min(1, lid_open_frac));
  return sealed + f * (ambient - sealed);
}

/**
 * 干燥器滑盖敞开时硅胶从环境吸收的水汽 g（进硅胶湿气账）。
 * 平衡含水量由事实层吸附等温线二分反解，吸收速率由开口面积与水蒸气扩散系数派生。
 */
export function desiccatorAmbientUptakeG(
  desiccator: ThermalItem, dt_s: number, constants: ThermalBathConstants,
  lid_open_frac = 0, opening_diameter_mm = 200,
): number {
  const f = Math.max(0, Math.min(1, lid_open_frac));
  const d = desiccator.desiccant_state;
  if (!d || f <= 0 || dt_s <= 0 || d.capacity_g <= 0 || d.silica_g <= 0) return 0;
  const ambient = constants.ambient_vapor_partial_pressure_kPa.value;
  const T = desiccator.temperature_K ?? 298.15;
  // 二分反解等温线：使 p(w*) = 环境分压的硅胶含水量
  let lo = d.water_g, hi = d.capacity_g;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    if (silicaGelVaporPressureKPa(mid, d.silica_g, T, constants, ambient) < ambient) lo = mid;
    else hi = mid;
  }
  const gapG = Math.max(0, lo - d.water_g);
  if (gapG <= 1e-9) return 0;
  // 开口几何来自器材卡（钟罩外径），有效扩散面积按圆口 0.85 占位；特征长度取口径
  const diameterM = Math.max(0.01, opening_diameter_mm / 1000);
  const areaM2 = f * diameterM * diameterM * 0.85;
  const lengthM = diameterM;
  const rhoVaporGPerM3 = ambient * 1000 / (VAPOR_GAS_CONSTANT_J_PER_KGK * T) * 1000;
  const k_m = constants.water_vapor_diffusivity_m2_s.value / lengthM;
  return Math.min(gapG, k_m * areaM2 * rhoVaporGPerM3 * dt_s);
}

/**
 * 马弗炉铰链门敞开时的额外散热功率 W（叠加在炉体外壳散热之上）：
 * 炉口按空腔发射率走 Stefan–Boltzmann 辐射 + 空气自然对流。
 */
export function furnaceDoorOpenLossW(
  temperature_K: number, ambient_temperature_K: number,
  opening_width_mm: number, opening_height_mm: number,
  constants: ThermalBathConstants,
): number {
  const areaM2 = (opening_width_mm / 1000) * (opening_height_mm / 1000);
  const dT = temperature_K - ambient_temperature_K;
  if (areaM2 <= 0 || dT <= 0) return 0;
  const sigma = constants.stefan_boltzmann_W_per_m2K4?.value ?? 5.670374419e-8;
  const eps = constants.furnace_cavity_emissivity?.value ?? 0.95;
  const radiationW = eps * sigma * areaM2
    * (temperature_K ** 4 - ambient_temperature_K ** 4);
  const convectionW = airConvectionCoeff(dT, Math.sqrt(areaM2), constants) * areaM2 * dT;
  return radiationW + convectionW;
}

/** 干燥器建立湿气账（硅胶质量与饱和容量来自器材卡与事实层等温线）。 */
export function ensureDesiccantState(
  desiccator: ThermalItem, apparatus: readonly ThermalApparatus[],
): ThermalItem["desiccant_state"] {
  if (desiccator.desiccant_state) return desiccator.desiccant_state;
  const ap = apparatus.find((a) => a.apparatus_id === desiccator.apparatus_id);
  const silica_g = ap?.physics?.desiccant_mass_g ?? 0;
  if (silica_g <= 0) return undefined;
  const cap = silica_g * (ap?.physics?.desiccant_capacity_g_per_g ?? 0.40);
  return { water_g: 0, capacity_g: cap, silica_g };
}

/**
 * 干燥一步：自由水由 Antoine p_sat(T) − p_env 驱动；结晶水由步阶平衡压
 * p_eq_hydrate(T) − p_env 驱动。两者分流且均受物料账硬边界限制：
 * 常温 50 %RH 下 CuSO4·5H2O 的 p_eq=1.04 kPa < p_env=1.17 kPa，自发失水为零。
 */
export function dryingStep(
  item: ThermalItem, apparatus: readonly ThermalApparatus[],
  constants: ThermalBathConstants, dt_s: number,
  solidSpecs?: readonly { compound_id: string; hydrate_waters?: number; molar_mass_g_mol: number }[],
  desiccator?: ThermalItem,
): DryingStepResult {
  const ds = item.dry_state;
  const empty: DryingStepResult = {
    lost_g: 0, free_water_g: 0, hydrate_water_g: 0,
    ambient_vapor_pressure_kPa: constants.ambient_vapor_partial_pressure_kPa.value,
    constant_weight: ds?.constant_weight ?? false,
  };
  if (!ds || ds.removable_water_g <= 0 || dt_s <= 0) return empty;
  const ap = apparatus.find((a) => a.apparatus_id === item.apparatus_id);
  const radiusM = Math.max(0.005, (ap?.render?.width_mm ?? 40) / 2000);
  const T = item.temperature_K ?? 298.15;
  const pEnv = ds.in_desiccator
    ? desiccatorVaporPressureKPa(desiccator, T, constants)
    : constants.ambient_vapor_partial_pressure_kPa.value;
  const base = {
    surface_temperature_K: T, ambient_temperature_K: 298.15,
    wet_area_m2: Math.PI * radiusM * radiusM, characteristic_length_m: radiusM * 2,
    ambient_vapor_pressure_kPa: pEnv, dt_s, constants,
  };
  const freeG = Math.max(0, item.filter?.holdUp_mL ?? 0) * WATER_DENSITY_G_ML;
  const freeLoss = freeG > 0
    ? dryingMassLossG({ ...base, removable_water_g: Math.min(freeG, ds.removable_water_g) })
    : 0;
  let hydrateLoss = 0;
  const remaining = Math.max(0, ds.removable_water_g - freeLoss);
  const solids = item.solids ?? [];
  if (remaining > 0 && solidSpecs && solids.length > 0) {
    for (const s of solids) {
      const spec = solidSpecs.find((x) => x.compound_id === s.compound_id);
      const n = spec?.hydrate_waters ?? 0;
      if (n <= 0 || !spec || spec.molar_mass_g_mol <= 0) continue;
      const pEq = hydrateEquilibriumPressureKPa(s.compound_id, n, T, constants);
      if (pEq === null) continue; // 未签核步阶的结晶水不进失水账
      const waterG = s.mass_g * n * WATER_MOLAR_MASS_G_MOL / spec.molar_mass_g_mol;
      hydrateLoss += dryingMassLossG({
        ...base, surface_vapor_pressure_kPa: pEq,
        removable_water_g: Math.min(waterG, Math.max(0, remaining - hydrateLoss)),
      });
    }
  }
  const free_water_g = Math.min(freeG, freeLoss);
  const hydrate_water_g = Math.min(remaining, hydrateLoss);
  return {
    lost_g: Math.min(ds.removable_water_g, free_water_g + hydrate_water_g),
    free_water_g, hydrate_water_g, ambient_vapor_pressure_kPa: pEnv,
    constant_weight: ds.constant_weight,
  };
}

/** 热分解一步：CO₂ 分压来自通用顶空气体账，反作用于平衡分解压。 */
export function decompositionTick(
  item: ThermalItem, co2_partial_pressure_atm: number,
  rule: DecompositionRule, dt_s: number,
) {
  const d = item.decomposition;
  if (!d || d.remaining_mol <= 0) return null;
  return decompositionStep({
    temperature_K: item.temperature_K ?? 298.15,
    co2_partial_pressure_atm,
    remaining_mol: d.remaining_mol,
    dt_s, rule,
  });
}

/**
 * 热坩埚直接上分析天平的读数漂移 g：
 * 热表面加热上方空气柱 → 上升气流速度与浮力差 ∝ ΔT/T，产生单向读数偏低；
 * 防风罩关闭时气流被抑制（残余仍存在）。漂移量由热账与气体常数派生，不给固定误差表。
 */
export function hotLoadBalanceDriftG(
  load_temperature_K: number, ambient_K: number, shield_closed: boolean,
  constants: ThermalBathConstants,
): number {
  const dT = load_temperature_K - ambient_K;
  if (dT <= 1) return 0;
  // 上升气流特征速度 v = sqrt(g·β·ΔT·L)（自然对流尺度）；
  // 浮力/气流对盘面的等效托举力 ∝ ρ_air·v²·A_pan / g，折算为质量 g。
  const air = airProperties(constants);
  const L = 0.04; // 坩埚典型特征尺寸 m（瓷坩埚 φ40 mm 卡上规格）
  const v = Math.sqrt(constants.gravity_m_per_s2.value * air.expansion_per_K * dT * L);
  const rho = air.density_g_ml * 1000; // kg/m³ ≈ g/L
  const area_m2 = Math.PI * (0.04) ** 2;
  const drag_N = 0.5 * rho * v * v * area_m2;
  const shieldFactor = shield_closed ? 0.05 : 1.0;
  // 牛顿 → 克：÷g×1000；rho kg/m³ 与 g/L 数值相等
  return -drag_N / constants.gravity_m_per_s2.value * 1000 * shieldFactor;
}

/** 坐入容器的换热系数（供求解器侧按同一 h 下推，保证浴失 = 容器得）。 */
export function bathExchangeHOf(
  bath: ThermalItem, vessel: ThermalItem, apparatus: readonly ThermalApparatus[],
  constants: ThermalBathConstants,
): number {
  const bAp = apparatus.find((a) => a.apparatus_id === bath.apparatus_id);
  if (!bAp) return 0;
  const geo = wettedGeometryOf(bath, vessel, apparatus);
  return bathHeatTransferCoeff(
    bathMediumOf(bAp), bathPropsOf(bAp, constants),
    (bath.temperature_K ?? 298.15) - (vessel.temperature_K ?? 298.15),
    geo.length_m, constants,
  ).h_W_per_m2K;
}

/**
 * 浴自身一步热账：介质热容 + 槽体热容 + 环境散热 + 加热器功率 − 向坐入容器传热。
 * 冰浴的 0 ℃ 钉温来自冰潜热（ice 卡 enthalpy_J_per_g），不是恒温器特判。
 */
export function bathSelfStep(
  bath: ThermalItem, apparatus: readonly ThermalApparatus[],
  constants: ThermalBathConstants, heaterPowerW: number, heatToVesselsJ: number,
  dt_s: number, iceLatentJPerG = 333.55,
): BathSelfResult {
  const ap = apparatus.find((a) => a.apparatus_id === bath.apparatus_id)!;
  const props = bathPropsOf(ap, constants);
  const medium = bathMediumOf(ap);
  const medium_mL = bath.volume_mL && bath.volume_mL > 0
    ? bath.volume_mL
    : (medium === "ice" ? 350 : (ap.physics?.bath_fill_mL ?? 0));
  const medium_mass_g = medium_mL * props.density_g_ml;
  const shell_cp = ap.physics?.material === "polypropylene"
    ? (constants.polypropylene_cp_J_per_gK?.value ?? 1.90)
    : (constants.stainless_steel_cp_J_per_gK?.value ?? 0.50);
  const wall_mm = ap.physics?.wall_thickness_mm ?? 2;
  const radius_m = Math.max(0.01, ((ap.render?.width_mm ?? 160) / 2 - wall_mm) / 1000);
  const height_m = Math.max(0.01, (ap.render?.height_mm ?? 100) / 1000);
  const ice_mass_g = medium === "ice"
    ? (bath.solids ?? []).filter((s) => s.compound_id === "ice").reduce((n, s) => n + s.mass_g, 0)
    : 0;
  return bathSelfEnergyStep({
    bath_temperature_K: bath.temperature_K ?? 298.15,
    ambient_temperature_K: 298.15,
    medium,
    medium_mass_g, medium_cp_J_per_gK: props.cp_J_per_gK,
    shell_mass_g: ap.physics?.empty_mass_g ?? 0, shell_cp_J_per_gK: shell_cp,
    radius_m, height_m, heater_power_W: heaterPowerW, heat_to_vessels_J: heatToVesselsJ,
    ice_mass_g, ice_latent_J_per_g: iceLatentJPerG,
    max_temperature_K: ap.max_temp_K,
    boiling_point_K: medium === "water" ? constants.water_boiling_point_K?.value ?? 373.15 : undefined,
    vaporization_enthalpy_J_per_g: medium === "water"
      ? constants.water_enthalpy_vaporization_J_per_g?.value ?? 2256.4 : undefined,
    flash_point_K: medium === "oil"
      ? (ap.physics?.flash_point_K ?? constants.paraffin_oil_flash_point_K?.value) : undefined,
    autoignition_K: medium === "oil"
      ? (ap.physics?.autoignition_K ?? constants.paraffin_oil_autoignition_K?.value) : undefined,
    combustion_enthalpy_J_per_g: medium === "oil"
      ? constants.paraffin_oil_combustion_enthalpy_J_per_g?.value : undefined,
    combustion_rate_g_per_s: medium === "oil"
      ? oilCombustionRateGPerS(radius_m, height_m, bath.temperature_K ?? 298.15, constants)
      : undefined,
    surface_emissivity: constants.bath_surface_emissivity?.value,
    combustion_heat_to_bath_fraction: constants.oil_flame_heat_to_bath_fraction?.value,
    dt_s, constants,
  });
}

/** 马弗炉炉膛—载荷换热：空气自然对流 + Stefan–Boltzmann 高温辐射（同一能量账）。 */
export function furnaceLoadExchange(args: {
  furnace_temperature_K: number;
  load_temperature_K: number;
  load_area_m2: number;
  emissivity: number;
  dt_s: number;
  constants: ThermalBathConstants;
}): { q_J: number; h_conv: number; h_rad: number } {
  const Tf = args.furnace_temperature_K;
  const Tl = args.load_temperature_K;
  const dT = Tf - Tl;
  if (dT <= 0 || args.dt_s <= 0 || args.load_area_m2 <= 0) return { q_J: 0, h_conv: 0, h_rad: 0 };
  const h_conv = airConvectionCoeff(Math.abs(dT), 0.2, args.constants);
  const sigma = args.constants.stefan_boltzmann_W_per_m2K4?.value ?? 5.670374419e-8;
  // 线性化辐射换热系数 h_rad = ε·σ·(Tf+Tl)·(Tf²+Tl²)
  const h_rad = args.emissivity * sigma * (Tf + Tl) * (Tf * Tf + Tl * Tl);
  return { q_J: (h_conv + h_rad) * args.load_area_m2 * dT * args.dt_s, h_conv, h_rad };
}

/** 炉膛载荷自身能量账：与 furnaceLoadExchange 严格互反，不经过求解器的 1 s 步长上限。 */
export function furnaceLoadStep(args: {
  furnace_temperature_K: number;
  load_temperature_K: number;
  load_mass_g: number;
  load_cp_J_per_gK: number;
  load_area_m2: number;
  emissivity: number;
  dt_s: number;
  constants: ThermalBathConstants;
}): { temperature_K: number; q_J: number } {
  const { q_J } = furnaceLoadExchange(args);
  const C = Math.max(1e-6, args.load_mass_g * args.load_cp_J_per_gK);
  return { temperature_K: args.load_temperature_K + q_J / C, q_J };
}

/**
 * 顶空 CO₂ 分压 atm（密闭容器由装置态气相账 n_CO2·R·T/V 派生；敞口为大气本底）。
 * 分解产气进同一个 pendingGas → deviceStore 通道，因此 p_CO2 上升会自发抑制分解。
 */
export function co2PartialPressureAtm(
  gas: { air: number; co2: number; h2: number; vapor: number } | undefined,
  sealed: boolean, temperature_K: number, headspace_mL: number,
): number {
  if (!sealed || !gas || headspace_mL <= 0) return AMBIENT_CO2_PARTIAL_PRESSURE_ATM;
  const total = gas.air + gas.co2 + gas.h2 + gas.vapor;
  if (total <= 0) return AMBIENT_CO2_PARTIAL_PRESSURE_ATM;
  const p_total_kPa = (total * 8.314462618 * Math.max(1, temperature_K)) / (headspace_mL * 1e-6) / 1000;
  return (gas.co2 / total) * (p_total_kPa / 101.325);
}

/** 宿主口径几何回调（由台面层注入，纯函数层不依赖场景常量）。 */
export interface ContainmentGeometry {
  bathMouthRadiusOf: (host: ThermalItem) => number;
  desiccatorMouthRadiusOf: (host: ThermalItem) => number;
  furnaceMouthRadiusOf: (host: ThermalItem) => number;
}

/**
 * 关系重算（按位置派生，不靠手工清字段）：
 * `bath_of` / `dry_state.in_desiccator` / `furnace_of` 一律由当前坐标重新判定，
 * 杜绝拖出后出现炉膛关系残留或干燥器标记残留。
 */
export function reconcileContainment<T extends ThermalItem>(
  items: readonly T[], apparatus: readonly ThermalApparatus[], geo: ContainmentGeometry,
  at_ms = Date.now(),
): T[] {
  const clean = items.map((it) => ({
    ...it,
    bath_of: undefined,
    furnace_of: undefined,
    dry_state: it.dry_state
      ? { ...it.dry_state, in_desiccator: false, desiccator_id: undefined }
      : undefined,
  }));
  const baths = clean.filter((h) => isBathApparatus(apparatus.find((a) => a.apparatus_id === h.apparatus_id)));
  const dryers = clean.filter((h) => isDesiccator(apparatus.find((a) => a.apparatus_id === h.apparatus_id)));
  const furnaces = clean.filter((h) => isMuffleFurnace(apparatus.find((a) => a.apparatus_id === h.apparatus_id)));
  return clean.map((it) => {
    const ap = apparatus.find((a) => a.apparatus_id === it.apparatus_id);
    if (!it || (it.kind !== "vessel" && it.kind !== "reagent_bottle") || isBathApparatus(ap)) return it;
    const d = (h: ThermalItem) => Math.hypot(it.x_mm - h.x_mm, it.z_mm - h.z_mm);
    const bath = baths.find((h) => d(h) <= geo.bathMouthRadiusOf(h)
      && ((h.volume_mL ?? 0) > 1e-6 || (h.solids?.length ?? 0) > 0));
    if (bath) return { ...it, bath_of: { bath_id: bath.instance_id, at_ms } };
    const dryer = dryers.find((h) => d(h) <= geo.desiccatorMouthRadiusOf(h));
    if (dryer) return {
      ...it,
      dry_state: it.dry_state
        ? { ...it.dry_state, in_desiccator: true, desiccator_id: dryer.instance_id }
        : { removable_water_g: 0, weighings_g: [], constant_weight: false,
          in_desiccator: true, desiccator_id: dryer.instance_id },
    };
    const furnace = furnaces.find((h) => d(h) <= geo.furnaceMouthRadiusOf(h));
    if (furnace) return { ...it, furnace_of: { furnace_id: furnace.instance_id } };
    return it;
  });
}

/** 浮标候选（距离 / 选中物 / 动作权重共同择优）。 */
export interface NearbyCandidate {
  kind: string;
  sourceId: string;
  targetId: string;
  x_mm: number;
  y_mm: number;
  z_mm: number;
  /** 动作基础权重（空间专用动作高，空盘辅助动作低）。 */
  priority?: number;
}

/**
 * 浮标择优：按「与当前选中物的距离 + 空间邻近度 + 动作权重」统一打分，
 * 不再按固定优先级短路（空分析天平的防风罩不会吞掉靠近炉膛的装炉动作）。
 */
export function selectNearbyAction<T extends NearbyCandidate>(
  candidates: readonly T[], selectedId: string | null, selectedPos?: { x_mm: number; z_mm: number },
): T | null {
  let best: T | null = null;
  let bestScore = -Infinity;
  for (const c of candidates) {
    let score = c.priority ?? 0;
    if (selectedPos) {
      const d = Math.hypot(c.x_mm - selectedPos.x_mm, c.z_mm - selectedPos.z_mm);
      score -= d / 100;
    }
    if (selectedId && (c.sourceId === selectedId || c.targetId === selectedId)) score += 30;
    if (score > bestScore) { bestScore = score; best = c; }
  }
  return best;
}

/** 浮标锚点高度限制在可视区（避免投到屏幕边角无法点击）。 */
export function clampNearbyAnchorY(y_mm: number, max_y_mm = 330): number {
  return Math.max(40, Math.min(max_y_mm, y_mm));
}

/**
 * 起拖锚点补偿：pointerToBench() 一律反算到 y=0 台面平面，
 * 抓 elevated 器材（秤盘/浴口/干燥器底）时必须记录「器材坐标 − 指针台面坐标」，
 * 全程加到 dragTo 上，否则起拖瞬间跳移（纯函数，供集成门禁判定）。
 */
export function grabOffsetOf(
  item: { x_mm: number; z_mm: number } | undefined,
  pointerBench: { x: number; z: number } | null,
): { x: number; z: number } {
  return item && pointerBench
    ? { x: item.x_mm - pointerBench.x, z: item.z_mm - pointerBench.z }
    : { x: 0, z: 0 };
}

/** 水蒸气气体常数与温度偏移导出（供前端气体账与读数显示）。 */
export { VAPOR_GAS_CONSTANT_J_PER_KGK, KELVIN_OFFSET_K };
