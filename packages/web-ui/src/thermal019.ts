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
  KELVIN_OFFSET_K, VAPOR_GAS_CONSTANT_J_PER_KGK,
  type BathMediumKind, type BathMediumProps, type BathSelfResult, type DecompositionRule,
  type ThermalBathConstants,
} from "./thermalBath";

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
    thermal_shock_limit_K?: number;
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
  bath_of?: { bath_id: string; at_ms: number };
  /** 019 干燥与恒重账（含水/结晶水、称量序列、恒重判定） */
  dry_state?: {
    removable_water_g: number;
    weighings_g: number[];
    constant_weight: boolean;
    in_desiccator?: boolean;
  };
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
  /** 是否进入恒重（药典 0.3 mg，连续两次称量差）。 */
  constant_weight: boolean;
}

/**
 * 干燥一步：表面温度取容器实时热账，驱动力 p_sat(T) − p_env。
 * 干燥器内 p_env 降至 DESICCATOR_VAPOR_PRESSURE_KPA，冷却期仍继续失水。
 */
export function dryingStep(
  item: ThermalItem, apparatus: readonly ThermalApparatus[],
  constants: ThermalBathConstants, dt_s: number,
): DryingStepResult {
  const ds = item.dry_state;
  if (!ds || ds.removable_water_g <= 0) return { lost_g: 0, constant_weight: ds?.constant_weight ?? false };
  const ap = apparatus.find((a) => a.apparatus_id === item.apparatus_id);
  const radiusM = Math.max(0.005, (ap?.render?.width_mm ?? 40) / 2000);
  const area_m2 = Math.PI * radiusM * radiusM;
  const pEnv = ds.in_desiccator
    ? DESICCATOR_VAPOR_PRESSURE_KPA
    : constants.ambient_vapor_partial_pressure_kPa.value;
  const lost_g = dryingMassLossG({
    surface_temperature_K: item.temperature_K ?? 298.15,
    ambient_temperature_K: 298.15,
    wet_area_m2: area_m2,
    characteristic_length_m: radiusM * 2,
    ambient_vapor_pressure_kPa: pEnv,
    removable_water_g: ds.removable_water_g,
    dt_s, constants,
  });
  return { lost_g, constant_weight: ds.constant_weight };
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
  const medium_mL = medium === "ice"
    ? (bath.volume_mL ?? 350)
    : (ap.physics?.bath_fill_mL ?? bath.volume_mL ?? 0);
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

/** 水蒸气气体常数与温度偏移导出（供前端气体账与读数显示）。 */
export { VAPOR_GAS_CONSTANT_J_PER_KGK, KELVIN_OFFSET_K };
