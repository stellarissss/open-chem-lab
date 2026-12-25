/**
 * thermalBath.ts — 019 通用热浴耦合、蒸气压驱动干燥与热分解物理（纯函数层）
 *
 * 设计纪律（AGENTS.md「生成论 / 涌现主义」）：
 * - 换热系数、失水速率、分解速率全部由事实层签核的物性与无量纲关联式派生；
 *   不写死介质 h、不写死现象温度、不写死恒重秒数。
 * - 所有常数从 `physics/thermal_bath.json` 经 gateway 下发，本模块只放
 *   单位换算与无量纲关联式的数学常量（逐条标注来源）。
 * - 能量与物料守恒：q_J 是浴—容器之间唯一的热交换通道，一正一负。
 */

/** 开尔文 ↔ 摄氏（SI 定义）。 */
export const KELVIN_OFFSET_K = 273.15;
/** mmHg → kPa（1 mmHg = 133.322387415 Pa，NIST）。 */
export const MMHG_TO_KPA = 0.133322387415;
/** 水蒸气摩尔质量 kg/mol（IUPAC 标准原子量，与 thermal.json 同源）。 */
export const WATER_MOLAR_MASS_KG_PER_MOL = 0.01801528;
/** 通用气体常数 J/(mol·K)（CODATA 2018，thermal.json）。 */
export const GAS_CONSTANT_J_PER_MOLK = 8.314462618;
/** 水蒸气比气体常数 J/(kg·K) = R/M。 */
export const VAPOR_GAS_CONSTANT_J_PER_KGK = GAS_CONSTANT_J_PER_MOLK / WATER_MOLAR_MASS_KG_PER_MOL;
/** 标准大气压 kPa（BIPM/SI 精确定义）。 */
export const STANDARD_ATMOSPHERE_KPA = 101.325;
/** 干燥器内硅胶干燥剂维持的水汽分压 kPa（25 °C 硅胶平衡水汽压 <0.001 kPa 量级）。 */
export const DESICCATOR_VAPOR_PRESSURE_KPA = 0.001;
/** 环境 CO₂ 分压 atm（NOAA 大气本底约 420 ppm，敞口容器）。 */
export const AMBIENT_CO2_PARTIAL_PRESSURE_ATM = 4.2e-4;

export type BathMediumKind = "ice" | "water" | "oil" | "sand";

/** 浴介质物性（来自 apparatus 卡 + physics/thermal_bath.json 签核值）。 */
export interface BathMediumProps {
  cp_J_per_gK: number;
  density_g_ml: number;
  conductivity_W_per_mK: number;
  viscosity_mPa_s: number;
  expansion_per_K: number;
}

/** 019 物理常数卡（gateway /bench/catalog.physics_constants.thermal_bath）。 */
export interface ThermalBathConstants {
  gravity_m_per_s2: { value: number };
  air_conductivity_W_per_mK: { value: number };
  air_expansion_per_K: { value: number };
  water_vapor_diffusivity_m2_s: { value: number };
  water_conductivity_W_per_mK: { value: number };
  water_expansion_per_K: { value: number };
  water_cp_J_per_gK?: { value: number };
  ambient_vapor_partial_pressure_kPa: { value: number };
  water_vapor_antoine: { A: number; B: number; C: number };
  calcium_carbonate_decomposition_log10_p_eq: { A: number; B: number; C: number };
  calcium_carbonate_decomposition_enthalpy_kJ_per_mol: { value: number };
  calcium_carbonate_activation_energy_kJ_per_mol: { value: number };
  calcium_carbonate_rate_prefactor_per_s: { value: number };
  water_viscosity_mPa_s?: { value: number };
  water_density_g_ml?: { value: number };
  stainless_steel_cp_J_per_gK?: { value: number };
  polypropylene_cp_J_per_gK?: { value: number };
  porcelain_cp_J_per_gK?: { value: number };
  cast_iron_cp_J_per_gK?: { value: number };
  stefan_boltzmann_W_per_m2K4?: { value: number };
  bath_surface_emissivity?: { value: number };
  oil_flame_heat_to_bath_fraction?: { value: number };
  air_co2_partial_pressure_atm?: { value: number };
  calcium_oxide_hydration_log10_p_eq?: { A: number; B: number; C: number };
  co2_air_diffusivity_m2_s?: { value: number };
  furnace_cavity_emissivity?: { value: number };
  dropper_rinse_residual_mL?: { value: number };
  surface_tension_water_N_m?: { value: number };
  weber_splash_crit?: { value: number };
  glass_rod_guide_velocity_factor?: { value: number };
  air_density_kg_per_m3?: { value: number };
  air_viscosity_Pa_s?: { value: number };
  air_cp_J_per_kgK?: { value: number };
  water_boiling_point_K?: { value: number };
  water_enthalpy_vaporization_J_per_g?: { value: number };
  paraffin_oil_flash_point_K?: { value: number };
  paraffin_oil_autoignition_K?: { value: number };
  paraffin_oil_combustion_enthalpy_J_per_g?: { value: number };
  silica_gel_adsorption_25C?: {
    value?: number;
    units?: string;
    values?: Record<string, number>;
  };
  /** 水合物逐级平衡水汽压常数表：键 hydrate_equilibrium_<compound_id> */
  [key: string]: unknown;
}

/** 水合物步阶（签核事实层，ln(P_kPa) = A − B/T + C）。 */
export interface HydrateEquilibriumStep {
  from_hydrate_waters: number;
  to_hydrate_waters: number;
  waters_released: number;
  A: number;
  B: number;
  C: number;
  convention: string;
  valid_T_C?: [number, number];
  self_check?: string;
  source: { kind: string; ref: string };
}

/** 由事实层常数反查某物质在某结晶水数下的下一步脱水平衡水汽压 kPa；未签核返回 null。 */
export function hydrateEquilibriumPressureKPa(
  compound_id: string, hydrate_waters: number, temperature_K: number,
  constants: ThermalBathConstants,
): number | null {
  const card = constants[`hydrate_equilibrium_${compound_id}`] as
    | { steps?: HydrateEquilibriumStep[] } | undefined;
  const step = card?.steps?.find((s) => s.from_hydrate_waters === hydrate_waters);
  if (!step || temperature_K <= 0) return null;
  const lnP = step.A - step.B / temperature_K + step.C;
  return Math.max(0, Math.exp(lnP));
}

/**
 * 硅胶平衡吸附等温线（25 ℃ 签核表，按 RH 插值）反推给定含水量下的水汽分压 kPa。
 * 新鲜硅胶 θ≈0 → p≈0；吸附越多 p 越高，饱和（θ≥0.40）后失去干燥能力。
 */
export function silicaGelVaporPressureKPa(
  water_g: number, silica_g: number, temperature_K: number,
  constants: ThermalBathConstants, ambient_vapor_pressure_kPa: number,
): number {
  const table = constants.silica_gel_adsorption_25C?.values;
  if (!table || silica_g <= 0 || temperature_K <= 0) return ambient_vapor_pressure_kPa;
  const theta = Math.max(0, water_g / silica_g);
  // 事实层表 `silica_gel_adsorption_25C.values` 的键是相对湿度 RH(%)、值是平衡吸附量
  // (g H2O / g SiO2)；沿吸附量升序插值反推 RH，再按 Antoine 换算成水汽分压。
  const entries = Object.entries(table)
    .map(([rhKey, load]) => ({ rh: Number(rhKey), load: Number(load) }))
    .filter((e) => Number.isFinite(e.rh) && Number.isFinite(e.load))
    .sort((a, b) => a.load - b.load);
  if (entries.length === 0) return ambient_vapor_pressure_kPa;
  let rh = entries[entries.length - 1]!.rh;
  for (let i = 1; i < entries.length; i++) {
    const lo = entries[i - 1]!;
    const hi = entries[i]!;
    if (theta <= hi.load) {
      const f = hi.load > lo.load ? (theta - lo.load) / (hi.load - lo.load) : 1;
      rh = lo.rh + Math.max(0, Math.min(1, f)) * (hi.rh - lo.rh);
      break;
    }
  }
  // 干燥器起始水汽不超过环境；饱和硅胶的极限是环境分压，不能凭空高于环境
  return Math.min(ambient_vapor_pressure_kPa,
    (rh / 100) * waterVaporPressureKPa(temperature_K, constants.water_vapor_antoine));
}

/** 供氧扩散限制下的油浴燃烧速率 g/s：ṁ = Y_O2·ρ_air·Sh·D_O2·A / L。 */
export function oilCombustionRateGPerS(
  radius_m: number, height_m: number, temperature_K: number,
  constants: ThermalBathConstants,
): number {
  const air = airProperties(constants);
  const L = Math.max(1e-3, height_m);
  const area_m2 = Math.PI * radius_m * radius_m;
  const D_O2 = 2.0e-5; // O2–air 25 ℃ 分子扩散系数 m²/s（CRC Handbook）
  const sh = sherwoodNaturalConvection(air, temperature_K - 298.15, L, D_O2, constants);
  const rho_air_kg_m3 = air.density_g_ml * 1000;
  return 0.231 * rho_air_kg_m3 * (sh * D_O2 / L) * area_m2 * 1000;
}

/** 空气物性（thermal.json 签核；标准干空气 20 °C）。 */
const AIR_DENSITY_KG_PER_M3 = 1.204;
const AIR_VISCOSITY_PA_S = 1.81e-5;
const AIR_CP_J_PER_KGK = 1005.0;

export interface BathExchangeArgs {
  bath_temperature_K: number;
  vessel_temperature_K: number;
  /** 浸湿面积 mm²（底面 + 侧壁浸入段，由几何派生）。 */
  wetted_area_mm2: number;
  /** 特征长度 m（取浸湿高度或浴等效直径，由几何派生）。 */
  characteristic_length_m: number;
  medium: BathMediumKind;
  props: BathMediumProps;
  dt_s: number;
  constants: ThermalBathConstants;
}

export interface BathExchangeResult {
  /** 浴 → 容器的热量 J（正为容器吸热，浴等量放热）。 */
  q_J: number;
  /** 由 Nu(Ra,Pr) 派生的换热系数 W/(m²·K)。 */
  h_W_per_m2K: number;
  rayleigh: number;
  prandtl: number;
  nusselt: number;
}

/** Pr = ν/α = cp·μ/k（物性派生，无经验档位）。 */
export function prandtlOf(props: BathMediumProps): number {
  const cp_J_per_kgK = props.cp_J_per_gK * 1000;
  const mu_Pa_s = props.viscosity_mPa_s / 1000;
  return cp_J_per_kgK * mu_Pa_s / props.conductivity_W_per_mK;
}

/** Rayleigh 数 Ra = g·β·|ΔT|·L³/(ν·α)，浮力相对黏性与扩散输运。 */
export function rayleighOf(
  props: BathMediumProps, deltaT_K: number, length_m: number, constants: ThermalBathConstants,
): number {
  const rho_kg_per_m3 = props.density_g_ml * 1000;
  const cp_J_per_kgK = props.cp_J_per_gK * 1000;
  const mu_Pa_s = props.viscosity_mPa_s / 1000;
  const nu_m2_s = mu_Pa_s / rho_kg_per_m3;
  const alpha_m2_s = props.conductivity_W_per_mK / (rho_kg_per_m3 * cp_J_per_kgK);
  return constants.gravity_m_per_s2.value * props.expansion_per_K
    * Math.abs(deltaT_K) * length_m ** 3 / (nu_m2_s * alpha_m2_s);
}

/**
 * Churchill–Chu 竖直壁自然对流关联式（1975，Incropera §9.3）：
 * Nu = 0.68 + 0.670·Ra^(1/4) / [1 + (0.492/Pr)^(9/16)]^(4/9)。
 * Ra→0 时 Nu→0.68（纯导热极限），无分段跳变。
 */
export function nusseltNaturalConvection(rayleigh: number, prandtl: number): number {
  if (rayleigh <= 0 || prandtl <= 0) return 0.68;
  return 0.68 + 0.670 * rayleigh ** 0.25
    / (1 + (0.492 / prandtl) ** (9 / 16)) ** (4 / 9);
}

/**
 * 浴—容器自然对流换热系数 h = Nu·k/L（沙浴按颗粒填充床有效导热 h = k/L，无对流）。
 * 换浴液即换物性 → h 自发改变；不存在任何介质专用 h 常数。
 */
export function bathHeatTransferCoeff(
  medium: BathMediumKind, props: BathMediumProps,
  deltaT_K: number, length_m: number, constants: ThermalBathConstants,
): { h_W_per_m2K: number; rayleigh: number; prandtl: number; nusselt: number } {
  const L = Math.max(1e-3, length_m);
  const prandtl = prandtlOf(props);
  const rayleigh = medium === "sand"
    ? 0
    : rayleighOf(props, deltaT_K, L, constants);
  const nusselt = medium === "sand"
    ? 1.0
    : nusseltNaturalConvection(rayleigh, prandtl);
  return { h_W_per_m2K: nusselt * props.conductivity_W_per_mK / L, rayleigh, prandtl, nusselt };
}

/** 一步浴—容器换热（能量守恒：浴失 = 容器得）。 */
export function bathEnergyStep(args: BathExchangeArgs): BathExchangeResult {
  const deltaT = args.bath_temperature_K - args.vessel_temperature_K;
  const { h_W_per_m2K, rayleigh, prandtl, nusselt } = bathHeatTransferCoeff(
    args.medium, args.props, deltaT, args.characteristic_length_m, args.constants,
  );
  const area_m2 = Math.max(0, args.wetted_area_mm2) * 1e-6;
  const q_J = h_W_per_m2K * area_m2 * deltaT * Math.max(0, args.dt_s);
  return { q_J, h_W_per_m2K, rayleigh, prandtl, nusselt };
}

/**
 * 水饱和蒸气压 kPa（Antoine mmHg-°C，NIST/CRC）：
 * log10(P_mmHg) = A − B/(T_C + C)，P_kPa = P_mmHg × 0.133322387415。
 */
export function waterVaporPressureKPa(
  temperature_K: number, antoine: { A: number; B: number; C: number },
): number {
  if (temperature_K <= 0) return 0;
  const t_C = temperature_K - KELVIN_OFFSET_K;
  const log10P = antoine.A - antoine.B / (t_C + antoine.C);
  return 10 ** log10P * MMHG_TO_KPA;
}

/** 空气物性（干空气 20 °C，CRC；Nu 关联式中的 Pr/ν 输入）。 */
export function airProperties(constants: ThermalBathConstants): BathMediumProps {
  return {
    cp_J_per_gK: (constants.air_cp_J_per_kgK?.value ?? AIR_CP_J_PER_KGK) / 1000,
    density_g_ml: (constants.air_density_kg_per_m3?.value ?? AIR_DENSITY_KG_PER_M3) / 1000,
    conductivity_W_per_mK: constants.air_conductivity_W_per_mK.value,
    viscosity_mPa_s: (constants.air_viscosity_Pa_s?.value ?? AIR_VISCOSITY_PA_S) * 1000,
    expansion_per_K: constants.air_expansion_per_K.value,
  };
}

/**
 * 自然对流传质 Sherwood 数（湿表面蒸发经典关联式 Sh = 2 + 0.6·Ra_m^(1/4)，
 * 绝对静止空气极限 Sh→2，即纯分子扩散；Ra_m = g·β·|ΔT|·L³/(ν·D_v)）。
 */
export function sherwoodNaturalConvection(
  props: BathMediumProps, deltaT_K: number, length_m: number, D_m2_s: number,
  constants: ThermalBathConstants,
): number {
  const rho = props.density_g_ml * 1000;
  const nu = (props.viscosity_mPa_s / 1000) / rho;
  const raM = constants.gravity_m_per_s2.value * props.expansion_per_K
    * Math.abs(deltaT_K) * length_m ** 3 / (nu * D_m2_s);
  return 2.0 + 0.6 * raM ** 0.25;
}

export interface DryingArgs {
  /** 表面温度 K（由热账给出）。 */
  surface_temperature_K: number;
  /** 环境气温 K。 */
  ambient_temperature_K: number;
  /** 有效蒸发表面积 m²（滤饼/晶体床面积，由几何派生）。 */
  wet_area_m2: number;
  /** 特征长度 m（湿斑/坩埚口径，由几何派生）。 */
  characteristic_length_m: number;
  /** 环境水汽分压 kPa（干燥器内由湿气账派生；常温敞口由 RH 派生）。 */
  ambient_vapor_pressure_kPa: number;
  /** 表面平衡水汽分压 kPa（自由水=Antoine p_sat；结晶水=步阶 p_eq_hydrate）。缺省取 p_sat(T)。 */
  surface_vapor_pressure_kPa?: number;
  /** 本拍可失水质量上限 g（湿饼持液 + 水合物结晶水，物料账硬边界）。 */
  removable_water_g: number;
  dt_s: number;
  constants: ThermalBathConstants;
}

/**
 * 蒸气压驱动传质失水 g：
 * k_m = Sh·D/L [m/s]，通量 J = k_m·(p_sat(T) − p_env)/(R_v·T) [kg/(m²·s)]。
 * 恒重由连续称量差自然涌现，不给固定干燥秒数。
 */
export function dryingMassLossG(args: DryingArgs): number {
  if (args.dt_s <= 0 || args.wet_area_m2 <= 0 || args.removable_water_g <= 0) return 0;
  const pSat = args.surface_vapor_pressure_kPa ??
    waterVaporPressureKPa(args.surface_temperature_K, args.constants.water_vapor_antoine);
  const drivingKPa = pSat - args.ambient_vapor_pressure_kPa;
  if (drivingKPa <= 0) return 0;
  const air = airProperties(args.constants);
  const sh = sherwoodNaturalConvection(
    air, args.surface_temperature_K - args.ambient_temperature_K,
    Math.max(1e-3, args.characteristic_length_m),
    args.constants.water_vapor_diffusivity_m2_s.value, args.constants,
  );
  const k_m = sh * args.constants.water_vapor_diffusivity_m2_s.value
    / Math.max(1e-3, args.characteristic_length_m);
  // kPa → Pa：×1000；R_v·T 得水蒸气密度 kg/m³；×1000 得 g
  const flux_g_per_m2s = k_m * (drivingKPa * 1000)
    / (VAPOR_GAS_CONSTANT_J_PER_KGK * args.surface_temperature_K) * 1000;
  return Math.min(args.removable_water_g, flux_g_per_m2s * args.wet_area_m2 * args.dt_s);
}

/** 019 热分解签核规则（来自 compound 卡 thermal_decomposition，经 gateway 下发）。 */
export interface DecompositionRule {
  product_solid: string;
  gas_product: string;
  gas_mol_per_mol: number;
  log10_p_eq: { A: number; B: number; C: number };
  enthalpy_kJ_per_mol: number;
  activation_energy_kJ_per_mol: number;
  rate_prefactor_per_s: number;
}

/**
 * 平衡分解压 atm（签核关联式 log10 p_eq = A − B/T + C）。
 * 密闭容器产物气体分压上升会抬高分解阈值，构成真实的自抑制。
 */
export function decompositionEquilibriumPressureAtm(
  temperature_K: number, rule: Pick<DecompositionRule, "log10_p_eq">,
): number {
  const c = rule.log10_p_eq;
  if (temperature_K <= 0) return 0;
  return 10 ** (c.A - c.B / temperature_K + c.C);
}

export interface DecompositionArgs {
  temperature_K: number;
  /** 环境/顶空产物气体分压 atm（敞口取 AMBIENT_CO2_PARTIAL_PRESSURE_ATM）。 */
  co2_partial_pressure_atm: number;
  /** 剩余可分解反应物摩尔数 mol。 */
  remaining_mol: number;
  dt_s: number;
  rule: DecompositionRule;
}

export interface DecompositionResult {
  /** 本拍反应进度 mol（= 固相产物生成 mol = 气体释放 mol × 1/gas_mol_per_mol）。 */
  extent_mol: number;
  /** 本拍吸收的分解热 J（进同一能量账）。 */
  heat_absorbed_J: number;
  p_eq_atm: number;
  /** 热力学驱动力 1 − p_gas/p_eq（≤0 时不分解）。 */
  driving: number;
}

/**
 * 表面反应控制的一级热分解动力学（通用，读事实层规则）：
 * k = k₀·exp(−Ea/(R·T))，dξ = k·(1 − p_gas/p_eq(T))·n_remaining·dt。
 * 热力学门槛（p_eq）与动力学速率（Ea/k₀）均来自签核事实层，不为特定物质写死温度或时间。
 */
export function decompositionStep(args: DecompositionArgs): DecompositionResult {
  const pEq = decompositionEquilibriumPressureAtm(args.temperature_K, args.rule);
  const driving = pEq > 0 ? 1 - args.co2_partial_pressure_atm / pEq : 0;
  const empty: DecompositionResult = { extent_mol: 0, heat_absorbed_J: 0, p_eq_atm: pEq, driving: Math.max(0, driving) };
  if (driving <= 0 || args.remaining_mol <= 0 || args.dt_s <= 0 || args.temperature_K <= 0) return empty;
  const k0 = args.rule.rate_prefactor_per_s;
  const ea_J_per_mol = args.rule.activation_energy_kJ_per_mol * 1000;
  const k = k0 * Math.exp(-ea_J_per_mol / (GAS_CONSTANT_J_PER_MOLK * args.temperature_K));
  const extent = Math.min(args.remaining_mol, k * driving * args.remaining_mol * args.dt_s);
  const heat = extent * args.rule.enthalpy_kJ_per_mol * 1000;
  return { extent_mol: extent, heat_absorbed_J: heat, p_eq_atm: pEq, driving };
}

/**
 * 恒重判定（中国药典四部凡例：连续两次干燥或炽灼后称重差异 <0.3 mg）。
 * 0.5 mg 分度下两次读数差只能是 0 或 0.5 mg 的整数倍，故等价于连续两次量化读数相同。
 */
export function constantWeightReached(weighings_g: readonly number[], threshold_mg = 0.3): boolean {
  if (weighings_g.length < 2) return false;
  const last = weighings_g[weighings_g.length - 1];
  const prev = weighings_g[weighings_g.length - 2];
  if (last === undefined || prev === undefined || !Number.isFinite(last) || !Number.isFinite(prev)) return false;
  return Math.abs(last - prev) * 1000 < threshold_mg;
}

/* ── 盖缝气体交换 / 灼烧产物回吸 / 倾倒飞溅（全部由几何 + 事实层常数连续派生） ── */

export type LidState = "open" | "ajar" | "closed";

export interface LidGeometry {
  closed_gap_mm?: number;
  ajar_gap_mm?: number;
  open_gap_mm?: number;
  ref_gap_mm?: number;
}

/** 三档操作姿态 → 连续盖缝宽度 mm（姿态离散，物理量连续）。 */
export function lidGapMmOf(state: LidState, lid: LidGeometry | undefined): number {
  const gap = state === "closed"
    ? (lid?.closed_gap_mm ?? 0.2)
    : state === "ajar"
      ? (lid?.ajar_gap_mm ?? 2.0)
      : (lid?.open_gap_mm ?? 40.0);
  return Math.max(0, gap);
}

/**
 * 盖缝气体交换系数（0..1）：环缝面积 / (敞口面积 + 参考环缝面积)。
 * 瓷盖非磨口，闭合仍留 0.2 mm 配合缝；留缝与敞开均按同一几何连续计算，
 * 不给三档各写一套速率常数。
 */
export function lidExchangeFractionOf(
  gap_mm: number, radius_mm: number, ref_gap_mm = 10,
): number {
  if (gap_mm <= 0 || radius_mm <= 0) return 0;
  const rim = 2 * Math.PI * radius_mm * Math.min(gap_mm, ref_gap_mm * 4);
  const full = Math.PI * radius_mm * radius_mm + 2 * Math.PI * radius_mm * ref_gap_mm;
  return Math.max(0, Math.min(1, rim / full));
}

export interface CaoReabsorptionArgs {
  /** 当前可回吸的 CaO 质量 g（物料账硬边界）。 */
  cao_mass_g: number;
  temperature_K: number;
  /** 盖缝宽度 mm（由 lidGapMmOf 派生）。 */
  gap_mm: number;
  /** 坩埚口半径 mm（几何派生交换面积）。 */
  radius_mm: number;
  /** 环境水汽分压 kPa（敞口取 RH 派生，干燥器由湿气账派生）。 */
  ambient_vapor_pressure_kPa: number;
  /** 环境 CO₂ 分压 atm（事实层 air_co2_partial_pressure_atm）。 */
  ambient_co2_atm?: number;
  /** CaCO₃ 平衡分解压关联式（同一平衡常数驱动逆反应碳酸化）。 */
  calcium_carbonate_log10_p_eq: { A: number; B: number; C: number };
  dt_s: number;
  constants: ThermalBathConstants;
}

export interface CaoReabsorptionResult {
  /** 吸水生成 Ca(OH)₂ 消耗的 H₂O 质量 g。 */
  hydration_water_g: number;
  /** 吸 CO₂ 生成 CaCO₃ 消耗的 CO₂ 质量 g。 */
  carbonation_co2_g: number;
  /** 消耗 CaO 质量 g（≤ cao_mass_g）。 */
  cao_consumed_g: number;
  /** 生成 Ca(OH)₂ 质量 g（= 消耗 CaO + 吸收 H₂O）。 */
  hydroxide_g: number;
  /** 生成 CaCO₃ 质量 g（= 消耗 CaO + 吸收 CO₂）。 */
  carbonate_g: number;
  /** 盖缝气体交换系数。 */
  exchange_fraction: number;
}

const M_CAO_G_PER_MOL = 56.077;
const M_H2O_G_PER_MOL = 18.01528;
const M_CO2_G_PER_MOL = 44.009;
// 产物摩尔质量严格由反应物相加，保证浮点意义下的质量守恒
const M_CAOH2_G_PER_MOL = M_CAO_G_PER_MOL + M_H2O_G_PER_MOL;
const M_CACO3_G_PER_MOL = M_CAO_G_PER_MOL + M_CO2_G_PER_MOL;

/**
 * CaO 敞口/留缝回吸（CaO+H₂O→Ca(OH)₂、CaO+CO₂→CaCO₃）：
 * 摩尔通量 ṅ = D·A_gap·Δp/(R·T·L)，Δp 由环境分压与各自签核平衡压之差给出；
 * A_gap 由盖缝宽度连续派生，物料账硬上限为当前 CaO 质量。
 * 同一个 CaCO₃ 平衡分解压同时驱动 019 高温分解与其逆过程常温碳酸化。
 */
export function caoReabsorptionStep(args: CaoReabsorptionArgs): CaoReabsorptionResult {
  const empty: CaoReabsorptionResult = {
    hydration_water_g: 0, carbonation_co2_g: 0, cao_consumed_g: 0,
    hydroxide_g: 0, carbonate_g: 0,
    exchange_fraction: lidExchangeFractionOf(args.gap_mm, args.radius_mm, 10),
  };
  if (args.dt_s <= 0 || args.cao_mass_g <= 0 || args.temperature_K <= 0 || args.radius_mm <= 0) return empty;
  const c = args.constants;
  const refGap = 10;
  const f = lidExchangeFractionOf(args.gap_mm, args.radius_mm, refGap);
  if (f <= 0) return { ...empty, exchange_fraction: 0 };
  const radiusM = args.radius_mm / 1000;
  const areaM2 = f * Math.PI * radiusM * radiusM;
  const lengthM = Math.max(0.005, radiusM);
  const denom = GAS_CONSTANT_J_PER_MOLK * args.temperature_K * lengthM;

  // 水合：Ca(OH)₂ ⇌ CaO + H₂O(g) 的平衡水汽压
  const hyd = c.calcium_oxide_hydration_log10_p_eq;
  let nHydMol = 0;
  if (hyd) {
    const pEqKPa = 10 ** (hyd.A - hyd.B / args.temperature_K + hyd.C) * STANDARD_ATMOSPHERE_KPA;
    const dPPa = (args.ambient_vapor_pressure_kPa - pEqKPa) * 1000;
    if (dPPa > 0) {
      const dH2O = c.water_vapor_diffusivity_m2_s.value;
      nHydMol = Math.max(0, dH2O * areaM2 * dPPa / denom * args.dt_s);
    }
  }
  // 碳酸化：CaCO₃ ⇌ CaO + CO₂(g) 的逆反应
  const pEqCo2Atm = decompositionEquilibriumPressureAtm(args.temperature_K,
    { log10_p_eq: args.calcium_carbonate_log10_p_eq });
  const pAmbCo2Atm = args.ambient_co2_atm ?? c.air_co2_partial_pressure_atm?.value ?? AMBIENT_CO2_PARTIAL_PRESSURE_ATM;
  let nCarbMol = 0;
  if (c.co2_air_diffusivity_m2_s) {
    const dPPa = (pAmbCo2Atm - pEqCo2Atm) * STANDARD_ATMOSPHERE_KPA * 1000;
    if (dPPa > 0) {
      nCarbMol = Math.max(0, c.co2_air_diffusivity_m2_s.value * areaM2 * dPPa / denom * args.dt_s);
    }
  }
  // CaO 池共享，先满足水合再碳酸化；硬边界保证质量守恒
  const caoMol = args.cao_mass_g / M_CAO_G_PER_MOL;
  const nH = Math.min(nHydMol, caoMol);
  const nC = Math.min(nCarbMol, Math.max(0, caoMol - nH));
  return {
    hydration_water_g: nH * M_H2O_G_PER_MOL,
    carbonation_co2_g: nC * M_CO2_G_PER_MOL,
    cao_consumed_g: (nH + nC) * M_CAO_G_PER_MOL,
    hydroxide_g: nH * M_CAOH2_G_PER_MOL,
    carbonate_g: nC * M_CACO3_G_PER_MOL,
    exchange_fraction: f,
  };
}

export interface PourSplashArgs {
  /** 本拍倾倒体积流率 mL/s（由 integratePour 的倾角积分给出）。 */
  flow_mL_s: number;
  /** 出流口内径 mm（由几何派生）。 */
  mouth_diameter_mm: number;
  /** 是否经玻璃棒引流。 */
  guided_by_rod: boolean;
  /** 液体密度 g/mL。 */
  density_g_ml: number;
  constants: ThermalBathConstants;
}

/**
 * 倾倒飞溅比例：We = ρv²d/σ 超过签核临界 Weber 数即发生射流破碎，
 * 超出量连续映射为飞溅比例；玻璃棒引流以沿棒膜流速度折减 v，从而抑制飞溅。
 * 飞溅体积从目标转入台面液渍，不凭空消失。
 */
export function pourSplashFractionOf(args: PourSplashArgs): number {
  if (args.flow_mL_s <= 0 || args.mouth_diameter_mm <= 0 || args.density_g_ml <= 0) return 0;
  const dM = args.mouth_diameter_mm / 1000;
  const areaM2 = Math.PI * (dM / 2) ** 2;
  const qM3S = args.flow_mL_s * 1e-6;
  const vFree = qM3S / areaM2;
  const guide = args.guided_by_rod
    ? (args.constants.glass_rod_guide_velocity_factor?.value ?? 0.35)
    : 1;
  const v = vFree * guide;
  const sigma = args.constants.surface_tension_water_N_m?.value ?? 0.072;
  const weCrit = args.constants.weber_splash_crit?.value ?? 8;
  const we = (args.density_g_ml * 1000) * v * v * dM / sigma;
  if (we <= weCrit) return 0;
  // 超出临界 Weber 数后连续增长，上限 0.35（大部分液体仍进入目标，极端猛倒才大面积洒出）
  return Math.min(0.35, 0.35 * (1 - Math.exp(-(we - weCrit) / (weCrit * 3))));
}

export interface BathSelfArgs {
  bath_temperature_K: number;
  ambient_temperature_K: number;
  medium: BathMediumKind;
  /** 介质质量 g（由浴装填体积 × 签核密度派生；冰浴含水相质量）。 */
  medium_mass_g: number;
  /** 介质比热 J/(g·K)（来自器材卡 bath_cp_J_per_gK；冰浴水相取水比热）。 */
  medium_cp_J_per_gK: number;
  /** 浴槽空重 g 与比热（来自器材卡与签核金属比热）。 */
  shell_mass_g: number;
  shell_cp_J_per_gK: number;
  /** 浴等效半径 m 与高度 m（暴露换热面积与环境特征长度，来自卡 render 尺寸）。 */
  radius_m: number;
  height_m: number;
  /** 本拍热源输入 W（点火时来自加热器材卡，否则 0）。 */
  heater_power_W: number;
  /** 本拍向所有坐入容器传出的总热量 J（正 = 浴失热，与容器侧 heat_lost_J 严格互反）。 */
  heat_to_vessels_J: number;
  /** 冰介质未熔冰质量 g 与熔化潜热 J/g（仅 medium==="ice" 时提供，来自 ice 卡）。 */
  ice_mass_g?: number;
  ice_latent_J_per_g?: number;
  /** 器材卡/物性给出的额定上限温度 K（仅用于界面告警，不截断能量账）。 */
  max_temperature_K?: number;
  /** 介质沸点 K（水浴由 Antoine 得 373.15 K；油/沙无正常沸点则不填）。 */
  boiling_point_K?: number;
  /** 介质汽化潜热 J/g（水 2256.4 J/g，与 water_enthalpy_vaporization 同源）。 */
  vaporization_enthalpy_J_per_g?: number;
  /** 闪点 K（达到即冒烟）与自燃点 K（达到且供氧足即起火）。 */
  flash_point_K?: number;
  autoignition_K?: number;
  /** 介质燃烧热 J/g（液体石蜡 46000 J/g，签核值）。 */
  combustion_enthalpy_J_per_g?: number;
  /** 供氧扩散限制的燃烧速率 g/s（缺省由浴面空气自然传质派生）。 */
  combustion_rate_g_per_s?: number;
  /** 浴槽外表面发射率（Stefan–Boltzmann 辐射散热，缺省取事实层）。 */
  surface_emissivity?: number;
  /** 扩散火焰释放热中传入浴体的比例（其余随火焰离开体系，缺省取事实层）。 */
  combustion_heat_to_bath_fraction?: number;
  dt_s: number;
  constants: ThermalBathConstants;
}

export interface BathSelfResult {
  temperature_K: number;
  /** 本拍净蓄热 J（= 输入 + 燃烧入浴热 − 环境散热 − 向容器传热），严格守恒不丢弃。 */
  stored_J: number;
  /** 向环境散热 J（空气自然对流 + Stefan–Boltzmann 辐射 + 火焰未入浴热）。 */
  heat_loss_J: number;
  /** 其中 Stefan–Boltzmann 辐射散热 J（高温下按 T⁴ 增长，抑制热失控）。 */
  heat_loss_radiation_J: number;
  /** 本拍熔化的冰质量 g（冰未化完钉在 273.15 K）。 */
  ice_melted_g: number;
  /** 本拍沸腾汽化的介质质量 g（超额净热按汽化潜热消耗介质）。 */
  vaporized_g: number;
  /** 本拍燃烧消耗的介质质量 g（达自燃点后燃烧放热进同一能量账）。 */
  burned_g: number;
  boiling: boolean;
  smoking: boolean;
  burning: boolean;
  /** 本拍结束时剩余介质质量 g（供上层扣减 volume_mL）。 */
  medium_mass_g_after: number;
  h_ambient_W_per_m2K: number;
  capped: boolean;
}

/**
 * 浴自身能量账（通用，不区分水/油/沙/冰）：
 * C·dT = (P_in − h_amb·A_exposed·(T−T_env) − Σq_to_vessels + q_combustion)·dt − 潜热。
 * 冰浴的 0 ℃ 钉温是「冰潜热优先吃掉净热」的自然结果，不是恒温器特判；
 * 水浴达沸点后超额净热按汽化潜热汽化介质（介质蒸干后才允许继续升温），
 * 油浴越过闪点冒烟、达自燃点起火并消耗介质——所有后果均由同一能量/物料账涌现。
 */
export function bathSelfEnergyStep(args: BathSelfArgs): BathSelfResult {
  const dt = Math.max(0, args.dt_s);
  const T = args.bath_temperature_K;
  const dT = T - args.ambient_temperature_K;
  const air = airProperties(args.constants);
  const L = Math.max(1e-3, args.height_m);
  const { h_W_per_m2K: hAmb } = bathHeatTransferCoeff("water", air, dT, L, args.constants);
  const area_m2 = Math.PI * args.radius_m ** 2 + 2 * Math.PI * args.radius_m * args.height_m;
  // 高温辐射散热：ε·σ·A·(T⁴−T_env⁴)·dt。事实上自由对流的 h 在千开尔文量级不足，
  // 辐射才是抑制热失控的主导项；常数来自事实层，不写死温度天花板。
  const sigma = args.constants.stefan_boltzmann_W_per_m2K4?.value ?? 5.670374419e-8;
  const emissivity = args.surface_emissivity ?? args.constants.bath_surface_emissivity?.value ?? 0.85;
  const heat_loss_radiation_J = emissivity * sigma * area_m2
    * (T ** 4 - args.ambient_temperature_K ** 4) * dt;
  let heat_loss_J = hAmb * area_m2 * dT * dt + heat_loss_radiation_J;
  const medium_mass_g = Math.max(0, args.medium_mass_g);
  const shellCapacity = Math.max(1e-6, args.shell_mass_g * args.shell_cp_J_per_gK);
  const capacity_J_per_K = Math.max(1e-6,
    medium_mass_g * args.medium_cp_J_per_gK + shellCapacity);

  // 闪点 / 自燃点后果：燃烧放热按事实层分配入浴/随火焰逸散，介质等量消耗
  let burned_g = 0;
  let burning = false;
  let smoking = Number.isFinite(args.flash_point_K) && T >= (args.flash_point_K as number);
  let qCombToBath = 0;
  if (Number.isFinite(args.autoignition_K) && T >= (args.autoignition_K as number)
    && (args.combustion_enthalpy_J_per_g ?? 0) > 0 && medium_mass_g > 0) {
    const rate = args.combustion_rate_g_per_s ??
      oilCombustionRateGPerS(args.radius_m, args.height_m, T, args.constants);
    burned_g = Math.min(medium_mass_g, Math.max(0, rate) * dt);
    if (burned_g > 0) {
      burning = true;
      smoking = true;
      const qCombTotal = burned_g * (args.combustion_enthalpy_J_per_g as number);
      const fraction = args.combustion_heat_to_bath_fraction
        ?? args.constants.oil_flame_heat_to_bath_fraction?.value ?? 0.12;
      qCombToBath = qCombTotal * Math.max(0, Math.min(1, fraction));
      heat_loss_J += qCombTotal - qCombToBath;
    }
  }
  let net_J = args.heater_power_W * dt - heat_loss_J - args.heat_to_vessels_J + qCombToBath;
  const medium_after_burn = Math.max(0, medium_mass_g - burned_g);

  let ice_melted_g = 0;
  let stored_J = net_J;
  let T_next = T;
  const ice_g = args.medium === "ice" ? (args.ice_mass_g ?? 0) : 0;
  const latent = args.ice_latent_J_per_g ?? 0;
  let iceHeld = false;
  if (ice_g > 0 && latent > 0 && net_J > 0) {
    // 冰水共存：净热先按 333.55 J/g 熔冰，冰没化完温度不动。
    const melt = Math.min(ice_g, net_J / latent);
    ice_melted_g = melt;
    stored_J = melt * latent;
    T_next = 273.15;
    iceHeld = melt < ice_g - 1e-9;
    if (!iceHeld) {
      // 冰刚化完：余能按化冰后的总热容升温，不与熔冰潜热双重计数
      const extra = Math.max(0, net_J - ice_g * latent);
      const capAfter = Math.max(1e-6,
        (medium_mass_g + ice_g) * args.medium_cp_J_per_gK + shellCapacity);
      T_next = 273.15 + extra / capAfter;
      stored_J = net_J;
    }
  } else if (ice_g > 0) {
    // 冰水共存：本片不建模结冰，净热为负也钉在三相点（能量记入 stored_J，不凭空消失）
    T_next = 273.15;
  }

  // 沸腾汽化：超额净热按汽化潜热汽化介质，介质蒸干后温度才允许越过沸点
  let vaporized_g = 0;
  let boiling = false;
  let capped = false;
  const Tb = args.boiling_point_K;
  const Lv = args.vaporization_enthalpy_J_per_g;
  let medium_mass_g_after = medium_after_burn;
  if (!iceHeld && Number.isFinite(Tb) && (Lv ?? 0) > 0) {
    const tBoil = Tb as number;
    const capBoil = Math.max(1e-6, medium_after_burn * args.medium_cp_J_per_gK + shellCapacity);
    const T_raw = T + net_J / capBoil;
    if (T_raw > tBoil && medium_after_burn > 0) {
      const qToBoil = Math.max(0, (tBoil - T) * capBoil);
      const qLatent = Math.max(0, net_J - qToBoil);
      vaporized_g = Math.min(medium_after_burn, qLatent / (Lv as number));
      medium_mass_g_after = Math.max(0, medium_after_burn - vaporized_g);
      boiling = true;
      capped = true;
      const qExtra = Math.max(0, qLatent - vaporized_g * (Lv as number));
      T_next = medium_mass_g_after > 1e-9 ? tBoil : tBoil + qExtra / shellCapacity;
    } else {
      T_next = T_raw;
    }
  } else if (!iceHeld) {
    T_next = T + net_J / capacity_J_per_K;
  }
  if (Number.isFinite(args.flash_point_K) && T_next >= (args.flash_point_K as number)) smoking = true;

  return {
    temperature_K: T_next, stored_J, heat_loss_J, heat_loss_radiation_J, ice_melted_g,
    vaporized_g, burned_g, boiling, smoking, burning, medium_mass_g_after,
    h_ambient_W_per_m2K: hAmb, capped,
  };
}
