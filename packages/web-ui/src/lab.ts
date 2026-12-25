import { create } from "zustand";
import type { BenchSnapshot, PhenomenonDirective, SolutionSpeciation } from "@st/protocol";
import {
  balanceReading, DROPPER_DISPLACEMENT_ML_PER_S, DROPPER_FILL_S, fillRatio, flowRate,
  integratePour, liquidHeightMm, spoonMassG, SURFACE_TENSION_WATER_N_M, tateDropVolumeMl,
  type VesselGeometry,
} from "./benchPhysics";
import {
  agePrecipitates, applyPrecipitates, blendSolidColors, crystallizationStep, dissolveStep,
  applyMeltTransforms, dissolveByHeat, liquidusCapK, phaseListOf,
  accrueCharge, chargeYieldOf, cakePurityOf, crystallizedFractionOf,
  envTemperatureKOf as envTempOfPure, mergeCharge, scaleCharge,
  molarMassAnhydrous, dissolvedAnhydrousMassG, saturationAnhydrousPer100g, type ChargeEntry,
  metalReactionStep,
  solidFormStep, type SolidForm,
  boilOverLossMl, motherLiquorOutflow, payloadMassG, scaleContents, washHoldUp,
  precipitateMassG, splitAliquot, WATER_DENSITY_G_ML, WATER_MOLAR_MASS_G_MOL, waterMassG,
  type ContentsEntry, type NucleationState, type PrecipitateEntry, type PrecipitateSpec,
  type SolidEntry, type SolidSpec,
} from "./benchSolids";
import {
  cakeThicknessMm, wetFraction, wetCakeColor, colorLiteral, FUNNEL_CONE_AREA_MM2, thicknessHoldUpFactor,
} from "./cakePhysics";
export type { PrecipitateEntry, PrecipitateSpec, SolidSpec } from "./benchSolids";

import { EMPTY_VISUAL, transformVisual } from "./phenomenaVisual";
import { levelForVolume } from "./scene/profiles";
import {
  airConvectionCoeff, bathExchangeHOf, bathMediumOf, bathPropsOf, bathSelfStep,
  co2PartialPressureAtm, decompositionTick,
  furnaceLoadStep,
  clampNearbyAnchorY, desiccatorAmbientUptakeG, desiccatorVaporPressureKPa, dryingStep,
  ensureDesiccantState, furnaceDoorOpenLossW,
  hotLoadBalanceDriftG, isAnalyticalBalance, isBathApparatus,
  isBathItem, isCrucible, isDesiccator, isMuffleFurnace, reconcileContainment,
  selectNearbyAction, wettedGeometryOf,
  type ContainmentGeometry, type NearbyCandidate, type ThermalApparatus, type ThermalItem,
} from "./thermal019";
import {
  AMBIENT_CO2_PARTIAL_PRESSURE_ATM, caoReabsorptionStep, constantWeightReached,
  dryingMassLossG, lidGapMmOf, pourSplashFractionOf,
  type DecompositionRule, type LidState, type ThermalBathConstants,
} from "./thermalBath";
import {
  BOROSILICATE_3_3, P_ATM_PA, R_J_PER_MOL_K, SODA_LIME, damageStep, dryWallStepC, emberTest,
  hash32, innerWallTempC, bubbleRatePerS, jointKindFor, leakAreaMm2, sampleJoint, seededRandom,
  shardImpulse, shardLayout, stopperSizeFit, carbonateYieldCapMol, hydrostaticBackPressurePa, headspaceMl,
  collectedGasPurity, kozenyCarmanAlpha, retentionFraction, ruthStep,
  type GlassMaterial, type JointKind, type Point2, type PortKind,
} from "./devicePhysics";
import {
  createDeviceState, createVesselDevice, drainEvents, stepDevice, vesselLeakFlowM3S,
  type DeviceState, type PortSeal,
} from "./benchDevice";
import { brimVolumeMl, shapeFor, type VesselShape } from "./scene/profiles";
import { BURNER_GRID_Y } from "./scene/burner";
import { PLACE } from "./scene/world";


// 唯一取数口：/api/* 与 /ws 全部经 gateway；web-ui 不直连求解库（01 第六节依赖规则）。

export interface SpeciesRow {
  name: string;
  concentration: number;
  activity?: number;
  moleFraction?: number;
  phase?: string;
}

/** 物种面板统一视图模型（数值原样呈现不加工）。 */
export interface PanelData {
  containerId: string;
  ph: number;
  ionicStrength: number;
  temperatureK?: number;
  /** 求解出口的溶液密度 g/mL（天平载荷与体积核算用，禁止写死 1.0） */
  densityGml?: number;
  activityModel?: string;
  outcome: string;
  confidence?: number;
  reason?: string;
  species: SpeciesRow[];
  hiddenReactions: string[];
  phenomena: PhenomenonDirective[];
  /**
   * 017：氧化还原电对瞬时平衡记录（求解出口 `solution_speciation.redox[]` 原值直传）。
   * 数值零加工；方向/限度/转化量/质子收支全部由求解器按能斯特与守恒算出。
   */
  redox: RedoxRow[];
  timestampMs?: number;
  speciationId?: string;
  rulesetVersion?: string;
}

/** 一条电对相遇的瞬时平衡记录（`RedoxRow` 与协议 `redox[]` 一一对应）。 */
export interface RedoxRow {
  oxidantCouple: string;
  reductantCouple: string;
  eOx: number;
  eRed: number;
  deltaE: number;
  direction: string;
  limit: string;
  /** 按 oxidant_couple 半反应式书写的反应进度 ξ（mmol/L） */
  convertedMmolPerL: number;
  /** 净质子交换（mmol/L，释放为正、消耗为负），半反应计量账而非游离 H⁺ 浓度差 */
  protonsExchanged: number;
}

export function fromSpeciation(spec: SolutionSpeciation): PanelData {
  return {
    containerId: spec.container_id,
    // 纯非水液相（无水相）契约出口 ph=null → PanelData 用 NaN 表示「无 pH」，
    // 所有 Number.isFinite 守卫（快照表/pH 计/物种面板/选择条）自动隐藏，绝不显示 7.00（N3）。
    ph: typeof spec.ph === "number" ? spec.ph : Number.NaN,
    ionicStrength: spec.ionic_strength,
    temperatureK: spec.temperature_K,
    densityGml: spec.density_g_ml,
    activityModel: spec.activity_model,
    // 求解降级时可能没有 pH：此时不能冒充 solved，否则读数面板会对 undefined 调 toFixed
    outcome: spec.outcome ?? (typeof spec.ph === "number" && Number.isFinite(spec.ph) ? "solved" : "unresolved"),
    confidence: spec.confidence,
    reason: spec.reason,
    species: spec.species.map((s) => ({
      name: s.species_id,
      concentration: s.concentration_mol_L,
      activity: s.activity,
      moleFraction: s.mole_fraction,
    })),
    hiddenReactions: spec.hidden_reactions ?? [],
    phenomena: [],
    redox: (spec.redox ?? []).map((r) => ({
      oxidantCouple: r.oxidant_couple,
      reductantCouple: r.reductant_couple,
      eOx: r.E_ox,
      eRed: r.E_red,
      deltaE: r.delta_E,
      direction: r.direction,
      limit: r.limit,
      convertedMmolPerL: r.converted_mmol_per_L,
      protonsExchanged: r.protons_exchanged,
    })),
    timestampMs: spec.timestamp_ms,
    speciationId: spec.speciation_id,
    rulesetVersion: spec.ruleset_version,
  };
}

/** 试剂架条目：gateway /bench/catalog 从物化 ruleset 派生，前端零硬编码。 */
export interface ReagentOption {
  compound_id: string;
  label: string;
  /** 英文名（事实层 names.en；用于柜检索，不在卡片上屏） */
  label_en?: string | null;
  /** CAS 号（事实层有则给；检索字段之一） */
  cas?: string | null;
  formula: string;
  concentration_mol_L: number;
  hazard: boolean;
  /** 一句危险性说明（GHS notes，详情卡用） */
  hazard_notes?: string | null;
  solvent: boolean;
  /** 事实层签核的试剂类别（酸/碱/盐/指示剂/溶剂）；前端分类只读此字段 */
  category?: string | null;
  applicability: string | null;
  solution_color: string | null;
}

export interface ApparatusOption {
  apparatus_id: string;
  names: { zh: string; en: string };
  type: string;
  capacity_mL?: number;
  max_temp_K?: number;
  asset?: string;
  graduations?: number[];
  render?: { height_mm: number; width_mm: number; baseline_frac: number; mouth_frac: number };
  heating?: { power_W: number; kind: string; applicability?: string };
  /** 物理参数（010：天平分辨率/量程、药匙勺容、探针时间常数、瓶壁厚） */
  physics?: {
    wall_thickness_mm?: number;
    resolution_g?: number;
    capacity_g?: number;
    response_tau_s?: number;
    angle_of_repose_deg?: number;
    spoon_volume_mL?: number;
    tip_outer_mm?: number;
    empty_mass_g?: number;
    thermal_shock_sensitive?: boolean;
    /** 材质（011）：决定热震极限与应变点，硼硅 180 K / 钠钙 50 K */
    material?: string;
    thermal_shock_limit_K?: number;
    strain_point_K?: number;
    /** 塞子被顶飞的阈值 kPa（由卡给，不由代码写死） */
    stopper_hold_kPa?: number;
    stopper_bottom_mm?: number;
    stopper_top_mm?: number;
    stopper_height_mm?: number;
    stopper_holes?: number;
    neck_inner_mm?: number;
    tube_length_mm?: number;
    tube_inner_mm?: number;
    tube_outer_mm?: number;
    tube_outlet_dx_mm?: number;
    tube_outlet_dy_mm?: number;
    filter_pore_um?: number;
    filter_area_mm2?: number;
    cloth_area_mm2?: number;
    /** 接口种类（011 §2 装置拓扑） */
    port_kinds?: string[];
    /** 放大镜口径/焦距/倍率（016 补章·晶面观察）：倍率 = 250/f */
    lens_diameter_mm?: number;
    focal_length_mm?: number;
    magnification?: number;
    /** 漏斗滤纸锥面有效过滤面积 mm²（018 滤饼厚度派生，来源同 funnel_60mm 卡） */
    filter_cone_area_mm2?: number;
    /** 019 天平盘面高度、分析天平防风罩、干燥剂与浴介质物性 */
    pan_height_mm?: number;
    draft_shield?: boolean;
    desiccant?: string;
    bath_medium?: "ice" | "water" | "oil" | "sand";
    bath_cp_J_per_gK?: number;
    bath_density_g_ml?: number;
    bath_conductivity_W_per_mK?: number;
    bath_viscosity_mPa_s?: number;
    bath_expansion_per_K?: number;
    bath_fill_mL?: number;
    /** 019 盖/门/瓷板/钳口几何（开合状态与物理账同源） */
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
}

/** 细滤饼的持液量 mL/g（工程典型值 1–2；絮体滤饼取 1.2）。只影响洗涤曲线，不参与化学。 */
const HOLDUP_ML_PER_G = 1.2;

/** 台面上一件器材实例（试剂瓶与容器统一，皆为可摆放容器）。 */
export interface BenchItem {
  instance_id: string;
  apparatus_id: string;
  kind: "vessel" | "reagent_bottle" | "solid_jar" | "tool" | "heater";
  label: string;
  formula?: string;
  hazard?: boolean;
  /** 底座中心 x（mm，台面左右）。 */
  x_mm: number;
  /** 底座中心 z（mm，台面纵深，+ 朝向观察者）。 */
  z_mm: number;
  /** 倾角（度，正为向右倾倒；玩家持瓶倾倒用）。 */
  tilt_deg: number;
  /**
   * 刚体位姿（物理层写回，渲染层只读）：
   * - `fall_y_mm`：底面离支撑面的高度（自由落体/堆叠时 > 0；落地为 0）
   * - `fall_rot_deg`：倒伏角（重心出界后绕支撑边转过的角度；与玩家倾角相加）
   * 二者都不参与化学账，只决定「这东西现在在哪、歪成什么样」。
   */
  fall_y_mm?: number;
  fall_rot_deg?: number;
  /** 刚体状态：拖动中锁为运动学体；已躺倒可扶正。 */
  rigid?: { tipping?: boolean; asleep?: boolean; tipped?: boolean };
  /** 溶液体积 mL（已溶部分；未溶固体不占溶液体积，堆积见 solids） */
  volume_mL: number;
  temperature_K: number;
  contents: Array<{ compound_id: string; concentration_mol_L: number; volume_L: number; phase?: "aqueous" | "organic" }>;
  /** 未溶固体（spec-010）：加进去没溶掉的那部分，质量与粒径来自事实层 */
  solids: SolidEntry[];
  /**
   * 成核状态（016）：每个溶质的「连续过饱和时长 / 是否已起晶 / 通道」。
   * 求解器无状态，诱导期必须由前端按真实 dt 记账——切走标签页再回来，
   * 该等多久还是多久，而不是「回来就结晶」。
   */
  nucleation?: Record<string, NucleationState>;
  /**
   * 固相形态（016 补章）：每个晶体相的悬浮/沉降分布与容器级 φ/凝胶判据。
   * 纯派生量，由 `solidFormStep` 每拍按 Stokes 与真实 dt 算出；不进任何质量账。
   */
  solidForm?: SolidForm;
  /**
   * 沉淀（014）：相平衡解出来的固相。与 `solids` 分栏——solids 走溶解度曲线，
   * 沉淀走 log K；混在一起会让「再加酸能不能溶」这两条判据互相冒充。
   */
  precipitates?: PrecipitateEntry[];
  /** 最近一次求解出口的溶液密度 g/mL（未求解时缺省，按水+溶质质量算载荷） */
  solution_density_g_ml?: number;
  /**
   * 最近一次**玩家实际**的加入方向（飞溅等安全后果的触发源，D-010-06）。
   * 以前每次求解都硬传 acid_into_water，等于替玩家假设了操作顺序——
   * 「把水倒进浓酸」这条真实且危险的路径就永远走不到。
   */
  addition_order?: "acid_into_water" | "water_into_acid";
  reagent?: ReagentOption;
  /** 固体试剂条目（solid_jar 持有） */
  solid?: SolidSpec;
  /** 天平皮重 g 与去皮时的容器（换了容器就按新毛重显示，等于自动清皮） */
  tare_g?: number;
  tare_container_id?: string;
  power_W?: number;
  lit?: boolean;
  /**
   * 器壁干烧温度 °C（spec-011）：有液膜时被钳在沸点附近，无液时才会真的往上冲。
   * 只有空烧才会用到，所以缺省 = 环境温度。
   */
  dry_wall_c?: number;
  /** 损伤累积 0..1（到 1 就裂） */
  damage?: number;
  /** 完好 / 已裂（0.15 s 窗口） / 已碎（永久损毁，只剩碎片） */
  status?: "intact" | "cracked" | "broken";
  /** 裂纹起裂时刻（performance.now 口径，视觉用来画扩展动画） */
  cracked_at_ms?: number;
  /**
   * 装配在谁身上（011）：塞子插在锥形瓶上、导管插在塞子上。
   * 有值的件不落台面，而是坐在宿主端口上——位置跟宿主走，高度由 `toolBaseYOf` 抬。
   */
  mounted_on?: string;
  /** 插入深度 mm（接合抽样给的几何量，决定塞子露多少在外面） */
  mount_depth_mm?: number;
  /** 接合轴偏 mm（歪向哪一侧，视觉用） */
  mount_coax_mm?: number;
  /**
   * 被顶飞的塞子（011）：这里只存**初速与起点**，轨迹由场景层的 rapier2d 刚体算。
   * 落地静止后由场景层回调 `landEjected` 把最终位置写回 x_mm / z_mm 并清掉本字段。
   * 不在这里逐帧存坐标——否则 60 Hz 的状态快照会把整棵树重渲染一遍。
   */
  eject?: {
    x_mm: number; y_mm: number; z_mm: number;
    vx_mm_s: number; vy_mm_s: number; omega_rad_s: number;
  };
  /**
   * 浸在水槽里（011 集气）：集气瓶倒扣入水后由场景演倒扣/下沉动画，
   * 逻辑上从这一帧起它就在水里——出水要先把气留住（盖毛玻璃片），否则气就没了。
   */
  submerged_in?: { trough_id: string; at_ms: number; inverted: boolean };
  /** 排水法收集到的气体（体积 mL / 纯度 0..1 / 累计进气体积） */
  collected_gas?: { kind: "co2" | "h2" | "o2"; volume_mL: number; purity: number; purged_mL: number };
  /**
   * 过滤（spec-011 §14 #27）。漏斗是**通道**不是容器：液体倒进去当拍就按 Ruth 方程
   * 过掉，滤饼留在纸上。`cake_g` 越厚过液越慢，`d32_mm` 是滤饼的粒径（决定比阻）。
   */
  /**
   * 滤饼湿/干态展示开关（018，表现层）：true=看干饼本色 `cake_color_dry`，false=看被母液
   * 染深的湿饼色 `cake_color`。两色都由 store 从持液账真实派生，切换只决定展示哪一面，
   * 不写任何化学账（不进 filter 对象、不改质量/纯度/持液）。验收 #2 的同一饼两态对比用。
   */
  cake_dry_view?: boolean;
  filter?: {
    cake_g: number; filtrate_mL: number; d32_mm: number;
    /** 滤饼颜色（014）：按截留固相质量加权，取不到时不画颜色 */
    cake_color?: string;
    /** 干饼固有色（018）：固相混色，湿干对比时作基准，不随母液变 */
    cake_color_dry?: string;
    /** 滤饼厚度派生读数 mm（018）：h = m/(ρ_bulk·A_cone)，与 cake_g 同源不独立记账 */
    cake_thickness_mm?: number;
    /** 持液权重 w（018）：渲染层据此在干饼色与母液色间插值 */
    wet_fraction?: number;
    /** 沉淀截留质量 g（与未溶固体分开记账，便于面板区分「滤的是渣还是沉淀」） */
    precipitate_g?: number;
    /**
     * 滤饼中**晶体**的质量 g（016）：origin=crystal 的那部分单独记账。
     * 收率 = 它 / 体系里该物质总量，必须与质量账对得上（spec-016 验收 6）。
     */
    crystal_g?: number;
    /**
     * 滤饼空隙持液总量 mL（= 饼质量 × 持液率，上限 60 % 本体液）。
     * 组成由 `holdUp` 给出；清水洗涤时按混合池指数稀释，滤液因此由浊变清（014，016 验收 6）。
     */
    holdUp_mL?: number;
    holdUp?: ContentsEntry[];
  };
  /** 水槽里的水（只有水槽用，mL）。集气瓶灌满/气体排水都在这笔账上。 */
  water_mL?: number;
  /** 装配落点：port = 插在端口（缺省）；mouth = 贴在宿主瓶口（毛玻璃片） */
  mount_point?: "port" | "mouth";
  /** 木条验满的瞬时闪光（H₂ 爆鸣 / O₂ 复燃），场景层按这个时刻播一帧亮斑 */
  flash_at_ms?: number;
  /** 暴沸飞溅发生的时刻与强度（016）：场景层在液面播一簇液滴，同一时刻只播一次 */
  splash_at_ms?: number;
  splash_intensity?: number;
  /**
   * 坐在浴里（016 冰浴）：容器底部浸在水浴中，环境温度改由**浴温**给。
   * 浴温不是常数——冰浴自己也走热账（冰熔化吸 333.55 J/g，未化完钉 273.15 K），
   * 这里只记「谁坐在谁的浴里」，温度每拍从浴容器实时读（D-016-12）。
   */
  bath_of?: { bath_id: string; at_ms: number };
  /**
   * 019 干燥与恒重账：记录可失水（湿饼持液 + 水合物结晶水）、称量序列与药典恒重判定。
   * 恒重由连续两次 0.5 mg 量化读数差 <0.3 mg 派生，不给固定干燥秒数。
   */
  dry_state?: {
    removable_water_g: number;
    weighings_g: number[];
    constant_weight: boolean;
    in_desiccator?: boolean;
    desiccator_id?: string;
  };
  /** 019 干燥器湿气账：硅胶吸附水与饱和容量，失水进本账，水汽分压由吸附等温线派生。 */
  desiccant_state?: { water_g: number; capacity_g: number; silica_g: number };
  /** 019 浴相变/燃烧可见态（沸腾、闪点冒烟、自燃起火）。 */
  boiling?: boolean;
  smoking?: boolean;
  burning?: boolean;
  /** 019 热分解账：剩余可分解摩尔、累计进度、累计 CO₂ 摩尔（进顶空账并反作用平衡压）。 */
  decomposition?: {
    compound_id: string;
    remaining_mol: number;
    extent_mol: number;
    gas_co2_mol: number;
  };
  /** 019 分析天平防风罩开启状态；马弗炉炉膛温度（由功率与散热能量守恒派生）。 */
  draft_shield_open?: boolean;
  /** 019 坩埚置于马弗炉炉膛内（位置即关系，与 bath_of 对称）。 */
  furnace_of?: { furnace_id: string; at_ms: number };
  furnace_temperature_K?: number;
  /** 干燥器磨口滑盖开合 / 马弗炉铰链门开合，均进入物理账 */
  desiccator_lid_open?: boolean;
  furnace_door_open?: boolean;
  /** 坩埚盖开/留缝/闭三档 + 连续缝隙 mm（决定 CaO 回吸与热损） */
  crucible_lid_state?: LidState;
  crucible_lid_gap_mm?: number;
  /** 试剂瓶塞是否拔开（敞口蒸发/吸湿） */
  cap_open?: boolean;
  /** 滴管管壁/胶头沾附残液（交叉污染账，体积与组成守恒） */
  dropper_contamination?: { volume_mL: number; contents: ContentsEntry[] };
  /** 坩埚钳夹住的容器实例 ID */
  tongs_of?: string;
  /** 倾倒飞溅累计体积 mL（进入台面液渍，不凭空消失） */
  spilled_mL?: number;
  /**
   * 投料账（016，`D-016-14`）：这个容器从开台以来**累计放进了多少无水物**。
   * 收率的分母读它，析出量不读它——两个数各有独立来源，才能互相对账。
   * 加固体、倾倒、滴加都记；倒出液体按体积比例扣减（账随料走）。
   */
  charge?: ChargeEntry[];
}

/** 倒扣的集气瓶口离水槽底的高度 mm：留这点缝，水才能进出（真实用瓷板/瓶口垫起）。 */
export const TROUGH_CLEARANCE_MM = 14;

export type BenchMode = "idle" | "dragging" | "pouring" | "heating";

/**
 * 一片玻璃碎片（spec-011 §8）。store 只存**描述**：多边形、质量、初始落位与冲量。
 * 刚体与网格由 `scene/stage.ts` 的 `Physics2D` 持有——物理世界不进状态树，
 * 否则每次 store 快照都会带上几百个浮点数，且 zustand 的浅比较直接失效。
 */
export interface DebrisPiece {
  debris_id: string;
  /** 来自哪个容器（抹布清理、倾斜判定按残骸归属） */
  vessel_id: string;
  /** 多边形（器皿局部 mm，原点底部中心） */
  points: Point2[];
  /** 面积分数（质量守恒） */
  area_fraction: number;
  /** 质量 g（= 器皿自重 × 面积分数） */
  mass_g: number;
  /** 生成时的台面落位（mm） */
  x_mm: number;
  y_mm: number;
  z_mm: number;
  /** 初始冲量 */
  vx_mm_s: number;
  vy_mm_s: number;
  omega_rad_s: number;
  /** 材质（碎片的折射/色调用） */
  material: "borosilicate_3_3" | "soda_lime";
}

/**
 * 一处接合（spec-011 §3）。`seal_quality` 是**随样本派生的量**，与塞子的落位几何
 * 同源：塞子看起来歪、露头、坐太深，和它实际漏不漏是同一件事。
 * UI 上永远不显示这个数字——玩家靠看和试（011 §5 红线）。
 */
export interface JointRecord {
  joint_id: string;
  kind: JointKind;
  /** 被插入/被套的一方（位置不动，是宿主） */
  host_id: string;
  /** 插进去/套上去的一方（吸附到 host 端口上） */
  guest_id: string;
  seal_quality: number;
  leak_area_mm2: number;
  /** 缝长 mm（接合处周长）。漏率对周长一次方，不能拿面积的平方根代替。 */
  perimeter_mm: number;
  insert_depth_mm: number;
  coax_offset_mm: number;
  size_fit: number;
  wetted: boolean;
  /** 抽样档位（仅调试/日志，不进 UI） */
  tier: string;
  /** 接口上抹过肥皂水（只有抹过，漏气才看得见气泡——真实就是这样） */
  soaped?: boolean;
}

export interface NearbyAction {
  sourceId: string;
  targetId: string;
  kind: "pour" | "heat" | "add_solid" | "connect" | "submerge" | "lift" | "ignite" | "ember"
    | "weigh" | "shield" | "desiccator" | "furnace"
    | "crucible_lid" | "desiccator_lid" | "furnace_door" | "bottle_cap" | "tongs";
  /** connect 时的接合类型（由端口矩阵决定；其余动作无此字段） */
  joint?: JointKind;
  /** 场景世界坐标（mm），HUD 浮标定位用。 */
  x_mm: number;
  y_mm: number;
  z_mm: number;
  /** 动作权重（浮标择优打分用；值越大越优先，空盘辅助动作取负权重） */
  priority?: number;
}

export interface DragState {
  instanceId: string;
  /** 指针在台面平面上的落点（mm）。 */
  x_mm: number;
  z_mm: number;
  valid: boolean;
}

/** 计量终态规则（活泼金属 + 水）：计量精确、现象定性，来源在卡上。 */
export interface EndpointRule {
  rule_id: string;
  system: string;
  reaction?: { equation?: string };
  endpoint: {
    reactants_compounds: Record<string, number>;
    solvent_compound: string;
    products_compounds: Record<string, number>;
    gas_product?: { compound_id: string; mol_per_extent: number };
    heat_kJ_per_extent: number;
    qualitative?: { rate?: string; flame?: string; note?: string };
    /** 结构化发射出口：元素引用。颜色由色度管线按谱线算，本字段只说明「谁在发光」。 */
    emission?: { elements: string[] };
    gas_solubility?: string;
  };
  thermo?: { delta_h_kj_mol?: number };
  effects?: string[];
  source?: { ref?: string };
  confidence?: { level?: string; note?: string };
}

export interface LabState {
  reagents: ReagentOption[];
  /** 固体试剂（事实层 phase=solid 的可玩物质，含堆密度/粒径/溶解度曲线） */
  solids: SolidSpec[];
  /** 沉淀产物参数（熟化界面能/光敏色）：只用于表现层陈化，不参与化学计算 */
  precipitateSpecs: PrecipitateSpec[];
  /** 活泼金属等计量终态规则（来自 reaction_rules，前端只消费不改数） */
  endpoints: EndpointRule[];
  /** 化合物物性小表（摩尔质量/密度/相态）：计量反应把 mol 折算成体积与质量用 */
  compoundPhysics: Record<string, { molar_mass_g_mol?: number; density_g_ml?: number | null; crystal_density_g_ml?: number | null; phase?: string | null; refractive_index?: number | null; surface_tension_mN_m?: number | null; viscosity_mPa_s?: number | null; immiscible_with?: string[] | null }>;
  apparatus: ApparatusOption[];
  rulesetVersion: string;
  /** 元素 → 焰色 rgb（由求解侧色度管线按发射谱线算出；缺失 = 该元素无谱线，不点焰） */
  flameColors: Record<string, number[]>;
  catalogLoaded: boolean;
  /** 019 物理层常数（经 gateway 从物化 ruleset 下发；前端不另存一份）。 */
  physicsConstants: ThermalBathConstants | null;
  /** 019 热分解规则（compound_id → 事实层签核的 p_eq/ΔH/Ea/k0）。 */
  decompositionRules: Record<string, DecompositionRule>;
  loadCatalog: () => Promise<void>;
  /**
   * 常用架（收藏）的试剂 id，最多 6 个。收藏是**取用偏好**，不是台面布局——
   * 所以只持久化这一串 id（`st.favorites.v1`），台面本身每次清空（04 §3.2）。
   */
  favorites: string[];
  /** 收藏/取消收藏；满 6 位时拒绝并返回 false（卡片据此提示）。 */
  toggleFavorite: (compoundId: string) => boolean;
  /** 刚体洒液出口（arch/physics.md §1.4）：扣体积 → 按浓度扣溶质 → 记事件 → 提示。 */
  spillFrom: (instanceId: string, volumeMl: number, reason: "tip") => void;
  /** 刚体跌碎出口：清内容 + 置 broken（碎片由场景层按同一份记录生成）。 */
  breakVessel: (instanceId: string, cause: "fall") => void;
  /** 「扶正」请求：刚体在场景层，UI 只发请求、由 stage 执行并清空。 */
  standUpRequest: string | null;
  requestStandUp: (instanceId: string) => void;

  items: BenchItem[];
  selectedId: string | null;
  /**
   * 017 返修（P1-3 默认取景）：放入器材后的一次自动聚焦请求（场景层消费，不进求解）。
   * `seq` 递增保证「同一位置再放一件」也能触发；清台归零。
   */
  autoFocus: { x_mm: number; y_mm: number; zoom: number; seq: number } | null;
  hoverId: string | null;
  mode: BenchMode;
  nearby: NearbyAction | null;
  pourSourceId: string | null;
  pourTargetId: string | null;
  drag: DragState | null;
  /** 加热态：热源实例 → 被加热容器实例 */
  /** 主加热对（HUD 的「熄火」指向它；真正的加热集合见 heatings） */
  heating: { heaterId: string; vesselId: string } | null;
  /**
   * 全部在加热的「热源-容器」对。台面允许多盏灯同时点着——真实实验室就是这样，
   * 而且画面上两团火都在烧时，两套都必须真的在演化（011 复审 P1-20）。
   */
  heatings: { heaterId: string; vesselId: string }[];
  /** 药匙里正握着的固体（舀起→转移之间的过渡态，不落台面也不进容器） */
  heldSolid: SolidEntry | null;
  /** 舀取蓄积态（按住时长 → 勺内填充率，HUD 进度条用） */
  scoopHold: { jarId: string; ratio: number } | null;
  /** 搅拌态：玻璃棒 → 容器（转速由手势圆周速度产生） */
  stirring: { rodId: string; vesselId: string; rateRadS: number } | null;
  /**
   * 滴管持握态（两步先吸后滴）：空管按在液面上=吸，管里有液=滴。
   * squeeze_mL 是**已挤出的空气体积**，攒够一滴的 V_drop 就落一滴——滴速由此产生，
   * 不是定时器节拍（换了滴管口径，总流量不变、滴数变化）。
   */
  dropperHold: {
    toolId: string; mode: "suck" | "drop"; squeeze_mL: number; drops: number;
    /** 本次按压下的单滴体积 mL（由 Tate 定律从尖端孔径/表面张力/密度算出，全程恒定） */
    dropVolumeMl: number;
    hostId: string | null; startedAtMs: number;
  } | null;

  panelByContainer: Record<string, PanelData>;
  /** 乳化带静置恢复记忆（018，P1-1）：求解只给搅拌时的初始厚度与恢复时间 τ，
   *  停搅拌后由前端时钟按 exp(−t/τ) 渐隐，不给求解器塞状态。 */
  emulsionById: Record<string, { h0: number; tauS: number; mm: number }>;
  /** 各容器最近一次求解出口原文（快照汇编要用原值，不能拿面板视图糊上去） */
  speciationById: Record<string, SolutionSpeciation>;
  selectedPanel: PanelData | null;
  temperatureHistory: Record<string, Array<{ t: number; T_K: number }>>;
  /** 各容器待结算的溶解/结晶热 J（正为吸热）：由求解器换算为温升，前端不碰比热 */
  pendingHeatJ: Record<string, number>;
  /**
   * 各冰浴盆待吸收的热 J（坐进去的容器通过盆壁倒进来的那部分）。
   * 冰浴不是「恒温器」：盆里 250 g 冰按 333.55 J/g 熔化，烧杯放出的热正好拿去化冰。
   * 少了这一项，冰浴就是个无限冷源——烧杯凉了、冰一块没少（能量凭空消失）。
   */
  bathHeatJ: Record<string, number>;
  loading: boolean;
  error: string | null;
  opCount: number;

  placeFromShelf: (kind: "reagent" | "apparatus" | "solid", id: string, x_mm?: number, z_mm?: number) => string | null;
  startDrag: (instanceId: string) => void;
  dragTo: (x_mm: number, z_mm: number) => void;
  endDrag: () => void;
  select: (instanceId: string | null) => void;
  setHover: (instanceId: string | null) => void;
  /** 重算临近交互锚点（倾倒在两容器之间、点火在热源与容器之间）。 */
  refreshNearby: () => void;
  beginPour: (sourceId: string, targetId: string) => void;
  setPourTilt: (deg: number) => void;
  /** 倾倒帧积分：转移量由托里拆利流速 × 真实 dt 产生（操作产生体积，非预设）。 */
  pourTick: (dtS: number) => void;
  /**
   * 过滤演化一步（spec-011 §14 #27）：漏斗里排队的液体按 Ruth 方程往下漏。
   * 倒完不用守着——滤饼越厚越慢，这是玩家能看出来的「越滤越难」。
   */
  filterTick: (dtS: number) => void;
  endPour: () => Promise<void>;
  /** 天平去皮：把当前载荷记为皮重（换容器时自动清零）。 */
  tareBalance: (balanceId: string) => void;
  /** 019 分析天平称量：0.5 mg 量化读数、入恒重序列，药典 0.3 mg 判恒重。 */
  weighSample: (itemId: string, balanceId: string) => number | null;
  /** 019 分析天平防风罩开关（未关时热对流/气流导致读数漂移）。 */
  toggleDraftShield: (balanceId: string) => void;
  /** 019 把热坩埚放入干燥器冷却（低水汽分压继续失水，防热震）。 */
  placeInDesiccator: (itemId: string, desiccatorId: string) => void;
  loadFurnace: (itemId: string, furnaceId: string) => void;
  /** 坩埚盖开/留缝/闭三档循环；缝隙量连续派生气体交换与 CaO 回吸。 */
  cycleCrucibleLid: (itemId: string) => void;
  /** 干燥器磨口滑盖开合（进入水汽分压与硅胶湿气账）。 */
  toggleDesiccatorLid: (desiccatorId: string) => void;
  /** 马弗炉铰链门开合（进入炉口辐射/对流散热账）。 */
  toggleFurnaceDoor: (furnaceId: string) => void;
  /** 试剂瓶塞拔开/盖回（敞口蒸发与吸湿）。 */
  toggleBottleCap: (bottleId: string) => void;
  /** 坩埚钳夹取/松开（夹具可自由使用，不阻断徒手操作）。 */
  toggleTongsGrip: (tongsId: string, itemId?: string) => void;
  /** 药匙从广口瓶取粉：fillRatio 由「按住蓄积」的时长给出（0–1）。 */
  scoopSolid: (jarId: string, fillRatio: number) => Promise<number>;
  /** 把勺里的粉倒进目标容器（未溶，进 solids）。 */
  depositHeldSolid: (targetId: string) => Promise<void>;
  /** 溶解演化一步：传质 → 溶解度上限 → 过饱和析出，全部按真实 dt 积分。 */
  dissolveTick: (dtS: number) => void;
  /**
   * 乳化带静置恢复一步（018，P1-1）：停搅拌后按求解派生的 τ 指数衰变
   * `h(t) = h0·exp(−t/τ)`；搅拌中保持初始厚度。真实 dt 驱动，暂停闸门停即停。
   */
  emulsionTick: (dtS: number) => void;
  /** 按住滴管：空管吸液 / 有液滴出（mode 由管里有没有液决定，不设模式开关）。 */
  dropperStart: (toolId: string) => void;
  /** 滴管按压推进：吸液充盈 与 挤出空气→落滴 都按真实 dt 积分。 */
  dropperTick: (dtS: number) => void;
  /** 松开胶头：收尾并把本次滴加作为一条 dose 事件入账。 */
  dropperEnd: () => Promise<void>;
  /**
   * 结算某容器的溶解/结晶热：把焦耳数交给热演化端点换成温度。
   * 前端不做比热换算（比热/水量属于求解侧），这里只搬运 J——
   * 溶解吸热为正（dissolveStep 的口径），热演化里「进液体的能量」为负，故取相反数。
   */
  settleDissolutionHeat: (vesselId: string) => Promise<void>;
  /** 台面快照：汇编当前台面状态并发给网关（抽屉里出摘要，可导出 JSON）。 */
  takeSnapshot: () => Promise<void>;
  snapshot: BenchSnapshot | null;
  snapshotBusy: boolean;
  toggleHeat: (heaterId: string, vesselId: string) => Promise<void>;
  tickHeat: (dtS: number) => Promise<void>;
  reportFocus: (containerId: string, focused: boolean) => Promise<void>;
  closeItem: (instanceId: string) => void;
  clearBench: () => void;
  /**
   * 实验时钟闸门（默认 false = 走）。
   *
   * 页面上有三条按真实经过时间推进的时钟：热（900 ms）、溶解/结晶热（250 ms）、
   * 滴管（100 ms）。玩家侧必须这样——切走标签页再回来，反应该继续走。
   * 但**黄金截图采集**要的是「同一脚本两次跑出同一张图」：脚本自己在批量调
   * `dissolveTick` / `tickHeat` 快进，若页面时钟同时也在按墙钟积分，同一个
   * `settleTicks` 每次跑出的晶体量都不一样（实测 16.05 g vs 21.4 g）。
   *
   * 闸门只停**自动**推进，物理仍由显式 tick 驱动——不是跳过物理，是把「时间由谁给」
   * 交给脚本。玩家侧不调用它，行为不变。
   */
  clockPaused: boolean;
  setClockPaused: (paused: boolean) => void;
  reportOp: (opType: string, detail: Record<string, unknown>) => Promise<void>;

  /** 一次性提示（塞飞、炸裂等后果的即时反馈）；3 秒后自动清掉 */
  notice: { text: string; at: number } | null;
  /**
   * 洒液事件累计（同一只容器 1.2 s 内的连续扣账算一次事件）。
   * 物理层每步报「这一步洒了多少」（~0.1 mL），直接把单步量写成提示，
   * 玩家会看到「洒出 0.2 mL」——而实际洒了 15 mL。提示必须读**事件累计**。
   */
  spillNotice: { instanceId: string; total: number; mol: number; at: number } | null;
  /** 台面上的接合关系（011）：谁插在谁身上、封得怎么样 */
  joints: JointRecord[];
  /**
   * 建立接合（011 §3）：抽样 → 记录 → 把 guest 吸附到 host 端口。
   * 质量是**抽**出来的（四档 70/20/8/2%），不是玩家「按得久」按出来的——
   * 后者是伪手法，会让整套检漏玩法失效。
   */
  connectJoints: (hostId: string, guestId: string, kind: JointKind) => JointRecord | null;
  /** 塞子落地静止：把刚体算出来的落点写回台面坐标（场景层调用，一次） */
  landEjected: (instanceId: string, x_mm: number, z_mm: number) => void;
  /** 拔开（重新接 = 重新抽样，这是「重塞一次」的唯一手段） */
  disconnectJoint: (jointId: string) => void;
  /**
   * 往接口上抹肥皂水（检漏）。只产生现象：冒泡或不动。
   * 有压差才有泡——没加热、没产气的装置抹了也不冒，这在真实实验室里也一样。
   */
  soapJoint: (jointId: string) => { bubbles: boolean; ratePerS: number };

  /**
   * 集气瓶倒扣入水（011）：把瓶子按进水里、翻转 180°、灌满水。
   * 这是「排水法」的起手——瓶里没有水就集不到气（进气只会把空气推来推去）。
   * 动画由场景层按 `submerged_in.at_ms` 演，store 只记最终位置与水的账。
   */
  submergeJar: (jarId: string, troughId: string) => boolean;
  /** 把集气瓶提出水面：盖了毛玻璃片才留得住气，没盖就全跑光（真实后果）。 */
  liftJar: (jarId: string) => void;
  /** 用本生灯点燃木条（验满的第一步；不许凭空点燃）。 */
  igniteSplint: (splintId: string, burnerId: string) => boolean;
  /** 验满：燃着的木条靠近瓶口，结果只给现象；纯度不足时「无明显变化」。 */
  testEmber: (splintId: string, jarId: string) => "extinguished" | "pop" | "rekindle" | "none";

  /** 留在台面上的玻璃碎片（永久损毁；抹布擦掉前一直在，容器会叠在上面倾斜） */
  debris: DebrisPiece[];
  /**
   * 装置演化一步（spec-011 §7）：干烧壁温 → 损伤累积 → 裂纹 → 0.15 s 后贯穿 → 碎片。
   * 只有「空烧」才走得动这条链：有液膜时内壁被钳在沸点附近，烧多久都不裂。
   */
  deviceTick: (dtS: number) => void;
  /** 抹布清理：擦掉某块残骸的碎片（清完容器才不会再倾斜） */
  sweepDebris: (vesselId: string) => void;

  wsStatus: "off" | "connecting" | "on" | "error";
  connectWs: () => () => void;
}

/** 环境温度 K（25°C，物理层参考态；与 solver 参考态 298.15K 对齐）。 */
export const ENV_TEMPERATURE_K = 298.15;

/**
 * 容器所处的环境温度：默认室温；坐在冰浴里时是**浴温**（016）。
 * 纯函数在 `benchSolids.envTemperatureKOf`（可单测），这里只补室温兜底。
 */
export function envTemperatureKOf(item: BenchItem, items: readonly BenchItem[]): number {
  return envTempOfPure(item, items, ENV_TEMPERATURE_K);
}
const DEFAULT_BURNER_POWER_W = 300;

/** 浴盆口径半径 mm：来自卡 render.width_mm（冰浴 140 → 63，与 016 判定一致）。 */
export function bathMouthRadiusOf(bath: BenchItem, apparatus: readonly ApparatusOption[]): number {
  const ap = apparatus.find((a) => a.apparatus_id === bath.apparatus_id);
  return Math.max(40, (ap?.render?.width_mm ?? 140) / 2 - 7);
}

/** 统一加热功率读取：自加热浴/炉取器材卡 ap.heating.power_W，传统热源回落 item.power_W。 */
export function powerOf(heaterId: string | undefined, state = useLab.getState()): number {
  if (!heaterId) return 0;
  const item = state.items.find((i) => i.instance_id === heaterId);
  if (!item) return 0;
  const ap = state.apparatus.find((a) => a.apparatus_id === item.apparatus_id);
  return ap?.heating?.power_W ?? item.power_W ?? 0;
}

/** 位置关系几何（供 reconcileContainment 统一按坐标派生，不手工清字段）。 */
export function containmentGeometryOf(apparatus: readonly ApparatusOption[]): ContainmentGeometry {
  return {
    bathMouthRadiusOf: (host) => bathMouthRadiusOf(host as BenchItem, apparatus),
    desiccatorMouthRadiusOf: (host) => Math.max(40,
      ((apparatus.find((a) => a.apparatus_id === host.apparatus_id)?.render?.width_mm ?? 200) / 2) - 12),
    furnaceMouthRadiusOf: (host) => Math.max(45,
      ((apparatus.find((a) => a.apparatus_id === host.apparatus_id)?.render?.width_mm ?? 260) / 2) - 20),
  };
}

/**
 * 两股内容物混合后的温度 K（热容加权）。
 *
 * 这不是「锦上添花」：热过滤/重结晶靠的就是「把 80 ℃ 的溶剂倒进 25 ℃ 的滤饼」，
 * 若倒完温度不变，饼永远不溶、母液永远不饱和，整条提纯链在物理上不成立。
 * 比热取水的 4.18 J/(g·K)（液体主项）；固相比热 0.8 已在 `solids_cp` 里另计，
 * 这里只做一阶近似——量级差 < 2 倍，不影响「热的那股把冷的那股带热」这个方向。
 */
export function mixTemperatureK(tA: number, mA: number, tB: number, mB: number): number {
  const WATER_CP_J_PER_GK = 4.18;
  const ca = WATER_CP_J_PER_GK * Math.max(0, mA);
  const cb = WATER_CP_J_PER_GK * Math.max(0, mB);
  const denom = ca + cb;
  if (!Number.isFinite(tA) || !Number.isFinite(tB) || denom < 1e-9) {
    return Number.isFinite(tA) ? tA : tB;
  }
  return (ca * tA + cb * tB) / denom;
}

/** 常见酸（判定「水入酸」的飞溅前提，011 的危险后果会用它）。 */
const ACID_IDS = new Set(["hcl", "hno3", "sulfuric_acid_conc", "acetic_acid"]);

/** 工具类器材的 apparatus 卡 type（不装液体、无腔体，交互各自定义）。 */
export const TOOL_TYPES = new Set([
  "balance", "analytical_balance", "desiccator", "clay_triangle", "bath", "muffle_furnace",
  "spatula", "stirrer", "thermometer", "ph_meter", "dropper", "splint", "magnifier",
  "crucible_tongs",
]);
/** 019：浴槽与马弗炉自带电源与独立热账，走装置几何（不归入本生灯类 heater）。 */
const HEATER_TYPES = new Set(["burner", "hot_plate"]);
/** 分析天平的防风罩影响热坩埚称量漂移；默认开启（真实操作是要手动关上）。 */
const ANALYTICAL_BALANCE_RESOLUTION_G = 0.0005;
/**
 * 装置类（011）：没有液体、没有读数，但有接口与装配关系。它们在台面上按「工具」路径处理
 * （kind = "tool" → 用卡里的 render 尺寸判占地、按 toolBaseYOf 落位），
 * 几何由 `scene/apparatus.ts` 生成，而不是容器路径——否则铁架台会被画成一个烧杯。
 */
export const RIG_TYPES = new Set([
  "retort_stand", "clamp", "iron_ring", "tripod", "wire_gauze", "funnel", "filter_paper",
  "stopper", "glass_tube", "rubber_tubing", "pneumatic_trough", "glass_plate",
  "soap_bottle", "cleaning_cloth",
]);
/**
 * 需要「插到容器口/液面上」工作的器具：落点进容器占地时吸附到轴心，并允许与容器重叠。
 * 玻璃棒不在其列——它要偏离轴心划圈才产生搅拌半径（20 mm）。
 */
const INSERTS_INTO_VESSEL = new Set(["dropper", "digital_thermometer", "ph_meter_pen"]);

/**
 * 悬在器皿**上方**观察的器械：它不占台面面积，与下方的皿是上下关系。
 *
 * 放大镜 φ50 要对准 φ90 的表面皿观察晶面，两者的占地圆必然相交（中心距 <35 mm 才
 * 完全不交），若按 2D 占地判冲突，「举着放大镜看晶体」这个动作在几何上永远成立不了——
 * 而它正是这一片（晶面观察）唯一的操作。与滴管插杯口同理：上下叠放不是抢台面。
 */
const HOVERS_OVER = new Set(["magnifier_50mm"]);

/**
 * 装置状态机（011 §6）：容器 → 顶空压强 → 漏气 → 塞飞/开裂。
 * 放在模块级而不是 zustand state 里：它每帧都在变，进状态树会让每次 set 都
 * 深拷贝上百个浮点数，而这套数字**永远不该出现在 UI 上**（011 §5 红线）。
 */
let deviceStore: DeviceState | null = null;
function ensureDeviceState(): DeviceState {
  if (!deviceStore) deviceStore = createDeviceState();
  return deviceStore;
}

/**
 * 检漏的瞬时结果：容器 id → 冒泡速率（个/s）。
 * 只在「接口抹过肥皂水」时写值——没抹肥皂时气体照样在漏，只是看不见。
 */
export const bubbleRate = new Map<string, number>();

/**
 * 速率的「新鲜度」时间戳（performance.now()）。
 *
 * 装置演化是 4 Hz，渲染是 60 Hz。如果每帧把速率清掉再靠事件重填，只有 1/15 的帧
 * 能拿到速率，气泡就少了 15 倍（实测每秒只冒 4 个，看着像卡住）。
 * 改成带时间戳、由渲染侧判过期：速率在 0.7 s 内有效，漏气一停自然过期消失。
 */
export const bubbleRateAt = new Map<string, number>();

/** 气泡速率有效期 ms：装置演化间隔 250 ms，留 3 个周期余量。 */
export const BUBBLE_RATE_TTL_MS = 700;

/**
 * 每对（宿主, 客件, 接合种类）已经试过几次。
 * 用途只有一个：**重塞要能抽到不一样的结果**。真实手感就是「这个塞子塞歪了，
 * 拔出来重新塞一遍」——如果重塞永远回到同一个倒霉结果，玩家会以为游戏在整他。
 */
const jointAttempts = new Map<string, number>();

/** 容器内的反应冒泡（碳酸盐遇酸、活泼金属遇水）：与检漏共用气泡池，但来源是「气在液里生成」。 */
export const reactionBubble = new Map<string, number>();
export const reactionBubbleAt = new Map<string, number>();

/**
 * 水下排气口的冒泡：水封检漏与「还没接集气瓶」的排水集气共用。
 * 存位置而不是只存速率——气泡要从**管口**冒出来，不是从容器口冒出来。
 */
export const outletBubble = new Map<string, {
  rate: number; x_mm: number; y_mm: number; z_mm: number; top_mm: number; at: number;
}>();

/** 本次演化里，某容器的气经导管送到了哪（集气瓶 / 水槽 / 空气）。 */
const outletRoutes = new Map<string, {
  tubeId: string; jarId?: string; troughId?: string; x_mm: number; y_mm: number; z_mm: number;
}>();

/**
 * 本拍生成的「气」（mol），等下一拍装置演化把它并进顶空。
 * 分种记账：碳酸盐产 CO₂、活泼金属产 H₂——顶空里两种气都在，抽真空/排水集气
 * 拿到的纯度是**按种算**的，不能把 H₂ 记成 CO₂（那会把爆鸣验成「余烬熄灭」）。
 */
const pendingGas = new Map<string, { co2: number; h2: number }>();

function addPendingGas(id: string, gas: Partial<{ co2: number; h2: number }>): void {
  const cur = pendingGas.get(id) ?? { co2: 0, h2: 0 };
  cur.co2 += Math.max(0, gas.co2 ?? 0);
  cur.h2 += Math.max(0, gas.h2 ?? 0);
  pendingGas.set(id, cur);
}

/**
 * 焰色：只做「元素 → 已算好的 rgb」的查表，前端不维护任何颜色常数。
 * 表由求解侧 `colorimetry.emission_color` 按 flame_lines.json 的发射谱线算出
 * （与溶液色共用同一份 CIE 匹配函数与 sRGB 转换）。无谱线的元素不在这里，
 * 因而不点焰——「没有数据就没有颜色」，不拿一个近似的 hex 顶上。
 */
export function flameColorOf(elements: string[] | undefined,
                             table: Record<string, number[]>): string | null {
  for (const el of elements ?? []) {
    const rgb = table[el];
    if (Array.isArray(rgb) && rgb.length === 3) {
      return "#" + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v)))
        .toString(16).padStart(2, "0")).join("");
    }
  }
  return null;
}

/**
 * 正在烧的金属焰（容器实例 → 颜色 + 强度 + 截止时刻）。
 * 只做「表现」：强度由本拍产气/放热速率给，没有反应就没有焰（诚实计算红线）。
 */
export const metalFlame = new Map<string, { color: string; intensity: number; until: number }>();

/**
 * 刚起晶的容器（容器实例 → 哪个溶质、哪条通道、时刻）。
 * 只做「表现」：场景层据此播一次晶核闪现；没有成核事件就不会有晶体视觉（无源不画）。
 */
export const crystalBurst = new Map<
  string, { compound_id: string; channel: string; at: number }
>();

/**
 * 本拍被玻璃棒刮壁的容器（dragTo 判定，dissolveTick 消费后清空）。
 * 刮壁与搅拌、导流三条判据互斥：见 dragTo 里的「贴壁 + 切向位移」条件。
 */
const scratchPending = new Set<string>();
/** 各容器已累计的贴壁切向位移 mm（离开壁面即清零）。 */
const scratchAccum = new Map<string, number>();

/**
 * 碳酸盐 + 酸的产气预算 mol。
 * 产气随「碳酸盐真正溶解进溶液」的摩尔数走（溶解速率由 Noyes–Whitney 给），
 * 但总产气量必须被**酸当量**封顶——酸不够时再多的碳酸钠也变不出 CO₂。
 */
const acidBudget = new Map<string, { mol: number }>();

/** 碳酸盐/碳酸氢盐：按 compound_id 判定（事实层命名，不另立清单文件）。 */
function isCarbonate(id: string): boolean {
  return id.includes("carbonate") || id.includes("bicarbonate");
}

/** 酸的可用质子数：硫酸二元，其余一元（浓硫酸按 H₂SO₄ 计）。 */
function acidProtons(id: string): number {
  return id === "sulfuric_acid_conc" ? 2 : 1;
}

/**
 * 这个组分是不是酸。
 * **不能只看名字里有没有 "acid"**：hcl / hno3 的名字里没有这个词，
 * 而它们恰恰是台面上最常用的两种酸——只查正则会得到「倒了半瓶盐酸也不产气」这种假世界。
 */
function isAcid(id: string): boolean {
  return ACID_IDS.has(id) || /acid/.test(id);
}

/** 容器里现有酸还能放出多少 mol CO₂（每 mol CO₂ 消耗 2 mol H⁺）。 */
function acidCapacityMol(item: BenchItem): number {
  let h = 0;
  for (const c of item.contents) {
    if (c.compound_id === "water") continue;
    if (isAcid(c.compound_id)) {
      h += c.concentration_mol_L * c.volume_L * acidProtons(c.compound_id);
    }
  }
  return carbonateYieldCapMol(h);
}

/** 水槽内腔（mm）与当前水面高度（mm，自槽底）。 */
function troughGeometry(trough: BenchItem): { w: number; d: number; wall: number; level: number } {
  const ap = useLab.getState().apparatus.find((a) => a.apparatus_id === trough.apparatus_id);
  const w = ap?.render?.width_mm ?? 200;
  const h = ap?.render?.height_mm ?? 80;
  const d = Math.round(w * 0.75);
  const wall = 4;
  const innerW = w - wall * 2;
  const innerD = d - wall * 2;
  const vol = trough.water_mL ?? 0;
  const level = wall + Math.max(0, Math.min(h - wall - 1, (vol * 1000) / Math.max(1, innerW * innerD)));
  return { w: innerW, d: innerD, wall, level };
}

/**
 * 一个容器的气体出口（011 集气）：顺着接合链找到末端玻璃导管，
 * 用卡上的 `tube_outlet_dx/dy` 算出口落点，再判断它是否浸在水槽里、是否被倒扣的集气瓶罩住。
 *
 * 有导管 = 有出口，哪怕没伸进水里：开口的导管本来就是通大气的，
 * 不能因为「玩家没把它放进水槽」就让烧瓶继续憋压（那是上一轮才修掉的物理错误）。
 */
function outletOf(
  vessel: BenchItem, items: BenchItem[], joints: JointRecord[],
): { tubeId: string; tubeInnerMm: number; tubeLengthMm: number; x_mm: number; y_mm: number; z_mm: number } | null {
  let cur = vessel.instance_id;
  let last: BenchItem | null = null;
  for (let hop = 0; hop < 4; hop++) {
    const j = joints.find((jj) => jj.host_id === cur
      && (jj.kind === "stopper_in_neck" || jj.kind === "tube_in_stopper" || jj.kind === "tubing_over_tube"));
    if (!j) break;
    const guest = items.find((i) => i.instance_id === j.guest_id);
    if (!guest) break;
    if (guest.apparatus_id.startsWith("glass_tube") || guest.apparatus_id === "rubber_tubing") last = guest;
    cur = guest.instance_id;
  }
  if (!last || !last.apparatus_id.startsWith("glass_tube")) return null;
  const ap = useLab.getState().apparatus.find((a) => a.apparatus_id === last!.apparatus_id);
  const dx = Number(ap?.physics?.tube_outlet_dx_mm ?? 0);
  const dy = Number(ap?.physics?.tube_outlet_dy_mm ?? (ap?.physics?.tube_length_mm ?? 200));
  return {
    tubeId: last.instance_id,
    tubeInnerMm: Number(ap?.physics?.tube_inner_mm ?? 5.6),
    tubeLengthMm: Number(ap?.physics?.tube_length_mm ?? 200),
    x_mm: last.x_mm + dx,
    y_mm: toolBaseYOf(last, items) + dy,
    z_mm: last.z_mm,
  };
}

/**
 * 把 store 里的接合关系翻译成物理端口。
 * 两个非显然的细节：
 *  1) 没有接合 = 敞口（不是「q=0 的塞子」）：敞口容器与大气直通，永远不建压；
 *  2) 单孔塞没插导管，孔是敞的——「塞了但没接管」在物理上就是个开口，
 *     拿它去集气会一直漏，这跟真实实验室一模一样。
 */
function portsForVessel(
  vessel: BenchItem, items: BenchItem[], joints: JointRecord[], apparatus: ApparatusOption[],
): PortSeal[] {
  const ap = apparatus.find((a) => a.apparatus_id === vessel.apparatus_id);
  const neck = ap?.physics?.neck_inner_mm ?? 17.5;
  const mine = joints.filter((j) => j.host_id === vessel.instance_id);
  const neckPerim = Math.PI * neck;
  if (mine.length === 0) {
    return [{
      port_id: `${vessel.instance_id}-mouth`,
      kind: "vessel_mouth",
      joined_to: null,
      seal_quality: 0,
      open_to_air: true,
      leak_area_mm2: Math.PI * (neck / 2) ** 2,
      perimeter_mm: neckPerim,
      joint: null,
    }];
  }
  const ports: PortSeal[] = mine.map((j) => ({
    port_id: j.joint_id,
    kind: "vessel_mouth" as const,
    joined_to: j.guest_id,
    seal_quality: j.seal_quality,
    open_to_air: false,
    leak_area_mm2: j.leak_area_mm2,
    perimeter_mm: j.perimeter_mm || neckPerim,
    joint: j.kind,
  }));
  const stopperJoint = mine.find((j) => j.kind === "stopper_in_neck");
  if (stopperJoint) {
    const guest = items.find((i) => i.instance_id === stopperJoint.guest_id);
    const guestAp = guest
      ? apparatus.find((a) => a.apparatus_id === guest.apparatus_id) : undefined;
    const holes = guestAp?.physics?.stopper_holes ?? 0;
    const tubes = joints.filter((j) => j.host_id === stopperJoint.guest_id
      && j.kind === "tube_in_stopper");
    const holeMm = guestAp?.physics?.tube_inner_mm ?? 6;
    // 已插进去的导管：孔被占住了，但**导管与孔之间的那道缝**照样是条漏路。
    // 这一条以前漏掉了，结果是「导管松松地插在塞孔里」完全不影响顶空压强——
    // 真实实验室里这是最常被忽略、又最常出事的一处。
    for (const t of tubes) {
      ports.push({
        port_id: t.joint_id,
        kind: "stopper_hole",
        joined_to: t.guest_id,
        seal_quality: t.seal_quality,
        open_to_air: false,
        leak_area_mm2: t.leak_area_mm2,
        perimeter_mm: t.perimeter_mm,
        joint: t.kind,
      });
    }
    for (let i = tubes.length; i < holes; i++) {
      ports.push({
        port_id: `${stopperJoint.joint_id}-hole${i}`,
        kind: "stopper_hole",
        joined_to: null,
        seal_quality: 0,
        open_to_air: true,
        leak_area_mm2: Math.PI * (holeMm / 2) ** 2,
        perimeter_mm: Math.PI * holeMm,
        joint: null,
      });
    }
  }
  return ports;
}

/** 多边形顶点均值（碎片刚体原点要落在质心，才不会绕角落甩）。 */
function centroidOf(points: Point2[]): Point2 {
  const n = Math.max(1, points.length);
  return {
    x: points.reduce((sum, p) => sum + p.x, 0) / n,
    y: points.reduce((sum, p) => sum + p.y, 0) / n,
  };
}

/**
 * 碎片片数：按受热/爆裂面积定，夹在 6–16。
 * 小烧杯不该炸成 16 片（视觉过碎），大集气瓶也不该只 6 片（看不出炸）。
 */
function denomShardCount(widthMm: number, heightMm: number): number {
  return Math.round(Math.max(6, Math.min(16, (widthMm * heightMm) / 900)));
}

let instanceSeq = 0;
const nextId = (prefix: string) => `${prefix}-${++instanceSeq}`;

/** 器材几何（mm）：来自 apparatus 卡 / 内置标准器型。 */
export function shapeOf(item: BenchItem): VesselShape {
  const ap = useLab.getState().apparatus.find((a) => a.apparatus_id === item.apparatus_id);
  return shapeFor(item.apparatus_id, ap?.capacity_mL, ap);
}

/** 工具类器材的外形尺寸（来自卡 render；无液体，不参与倾角物理）。 */
export function toolSizeOf(item: BenchItem): { width_mm: number; height_mm: number } | null {
  if (item.kind !== "tool" && item.kind !== "solid_jar") return null;
  const ap = useLab.getState().apparatus.find((a) => a.apparatus_id === item.apparatus_id);
  if (!ap?.render) return null;
  return { width_mm: ap.render.width_mm, height_mm: ap.render.height_mm };
}

/** 倾角物理用的简化几何（口径来自卡，物理模型不依赖渲染细节）。 */
export function physicsGeometryOf(item: BenchItem): VesselGeometry {
  const shape = shapeOf(item);
  return {
    mouthWidth_mm: shape.mouthRadius_mm * 2,
    height_mm: shape.height_mm,
    capacity_mL: shape.capacity_mL,
  };
}

/** 容器的有效容量 mL：水槽按内腔体积算，其余按器型（容量是几何量，不是写死常数）。 */
/**
 * 已炸裂的容器只剩「逻辑空壳」：视觉与装置层都已销毁，它不能再接液、接合、加热。
 * 交互层必须在**每一个入口**都认这条，否则水会倒进一个画面里不存在的瓶子。
 */
export function isBroken(item: BenchItem | undefined | null): boolean {
  return Boolean(item?.status?.startsWith("broken"));
}

/**
 * 试剂的操作提示（2026-12-13 测评 4.3）。
 *
 * 判据直接来自事实层 `reagent_solution.applicability`（如「酸碱指示剂，痕量滴加」），
 * 不在前端维护「酚酞/甲基橙」名单——试剂卡说它是痕量试剂，界面才提示；
 * 新增指示剂只要卡上写了，提示自动出现。
 */
export function usageHintOf(item: BenchItem | undefined | null): string | null {
  const text = item?.reagent?.applicability ?? "";
  if (!/痕量|指示剂|逐滴/.test(text)) return null;
  return "建议用滴管逐滴：指示剂痕量即够，直接倾倒会严重过量";
}

export function capacityOf(item: BenchItem): number {
  if (item.apparatus_id === "pneumatic_trough") {
    const ap = useLab.getState().apparatus.find((a) => a.apparatus_id === item.apparatus_id);
    const w = ap?.render?.width_mm ?? 200;
    const h = ap?.render?.height_mm ?? 80;
    const d = Math.round(w * 0.75);
    const wall = 4;
    return ((w - wall * 2) * (d - wall * 2) * (h - wall - 1)) / 1000; // mm³ → mL
  }
  return shapeOf(item).capacity_mL;
}

/**
 * 集气瓶能装到瓶口的水量（brim，mL）。倒扣入水必须灌满到瓶口——
 * 标称 250 mL 是刻度，不是「瓶子的全部容积」；按标称灌，瓶里会留一截空气。
 */
export function gasJarBrimOf(item: BenchItem): number {
  if (item.apparatus_id !== "gas_jar_250ml") return capacityOf(item);
  return Math.max(1, Math.round(brimVolumeMl(shapeOf(item))));
}

export function itemFill(item: BenchItem): number {  return fillRatio({ volume_mL: item.volume_mL, tilt_deg: item.tilt_deg }, physicsGeometryOf(item));
}

/**
 * 求解用光程 mm：液层高度（与液体网格裁剪同一口径，spec-015）。
 * 半满的杯子颜色更浅不是氛围效果——A = ε·c·l 里的 l 就是这个数。
 */
export function pathMmOf(item: BenchItem): number {
  return liquidHeightMm({ volume_mL: item.volume_mL, tilt_deg: item.tilt_deg },
    physicsGeometryOf(item));
}

/**
 * 广口瓶初始装量：粉体占内腔高度的 55%（场景初始条件，不是化学参数）。
 * 写成比例而非克数：同一只瓶子装 NaCl 与装 CuSO₄ 的质量天然不同（堆密度不同），
 * 硬写一个克数等于替玩家假设「每瓶都是 100 g」。
 */
const JAR_FILL_FRACTION = 0.55;

/** 广口瓶内腔截面积 × 装填高度 → 初始装粉质量 g（由瓶的 mm 尺寸与堆密度算，无写死克数）。 */
export function jarFillMassG(spec: SolidSpec, apparatus: ApparatusOption[]): number {
  const ap = apparatus.find((a) => a.apparatus_id === "reagent_jar");
  const width = ap?.render?.width_mm ?? 60;
  const height = ap?.render?.height_mm ?? 90;
  const wall = ap?.physics?.wall_thickness_mm ?? 2.2;
  const r = Math.max(1, width / 2 - wall);
  const h = Math.max(1, height - wall * 2) * JAR_FILL_FRACTION;
  const volumeMl = (Math.PI * r * r * h) / 1000; // mm³ → mL
  return volumeMl * spec.bulk_density_g_ml;
}

/**
 * 器皿自重 g（天平毛重的皮重项）。
 *
 * 为什么必须有：真实天平上放一只空 250 mL 烧杯读 95 g 左右，玩家先按「去皮」
 * 再称药才是称量。没有自重这一项，「去皮」就退化成「把内容物当成零」——
 * 读数永远是内容物质量，玩家无法理解毛重/皮重/净重，天平也就不再是天平。
 * 数值来自 apparatus 卡 `physics.empty_mass_g`（器材规格，非化学数值）。
 */
export function emptyMassOf(item: BenchItem): number {
  const ap = useLab.getState().apparatus.find((a) => a.apparatus_id === item.apparatus_id);
  const fromCard = ap?.physics?.empty_mass_g;
  return Number.isFinite(fromCard) ? (fromCard as number) : 0;
}

/** 容器总载荷 g（器皿自重 + 溶液 + 未溶固体）。 */
export function itemLoadMassG(item: BenchItem, solids: readonly SolidSpec[]): number {
  const specs: Record<string, SolidSpec> = {};
  for (const s of solids) specs[s.compound_id] = s;
  return emptyMassOf(item) + payloadMassG(
    { volume_mL: item.volume_mL, temperature_K: item.temperature_K,
      contents: item.contents, solids: item.solids,
      solution_density_g_ml: item.solution_density_g_ml },
    specs,
  );
}

/**
 * 019 可失水质量 g：滤饼持液 + 水合物结晶水，全部从物料账派生。
 * 数据来自 fact 层 `hydrate_waters` / `molar_mass_g_mol` 与滤饼 `holdUp_mL`，无写死物质名单。
 */
export function removableWaterOf(item: BenchItem, solids: readonly SolidSpec[]): number {
  const specs = new Map(solids.map((s) => [s.compound_id, s]));
  let g = item.filter?.holdUp_mL ? item.filter.holdUp_mL * WATER_DENSITY_G_ML : 0;
  for (const s of item.solids) {
    const spec = specs.get(s.compound_id);
    if (!spec?.hydrate_waters || spec.molar_mass_g_mol <= 0) continue;
    g += s.mass_g * (spec.hydrate_waters * WATER_MOLAR_MASS_G_MOL) / spec.molar_mass_g_mol;
  }
  return g;
}

/** 建立/增量更新干燥账：新加湿料后重置称量序列（新的干燥循环开始）。 */
export function ensureDryState(item: BenchItem, solids: readonly SolidSpec[]): BenchItem {
  const water = removableWaterOf(item, solids);
  if (water <= 1e-9) return item;
  const prev = item.dry_state?.removable_water_g ?? 0;
  return {
    ...item,
    dry_state: {
      removable_water_g: Math.max(prev, water),
      weighings_g: [],
      constant_weight: false,
      in_desiccator: item.dry_state?.in_desiccator,
    },
  };
}

/** 建立热分解账：只认事实层签核了 `thermal_decomposition` 的固相（未签核不进账）。 */
export function ensureDecomposition(
  item: BenchItem, solids: readonly SolidSpec[], rules: Record<string, DecompositionRule>,
): BenchItem {
  if (item.decomposition || Object.keys(rules).length === 0) return item;
  const specs = new Map(solids.map((s) => [s.compound_id, s]));
  for (const s of item.solids) {
    if (!rules[s.compound_id]) continue;
    const M = specs.get(s.compound_id)?.molar_mass_g_mol;
    if (!M || M <= 0) continue;
    return {
      ...item,
      decomposition: {
        compound_id: s.compound_id,
        remaining_mol: s.mass_g / M,
        extent_mol: 0,
        gas_co2_mol: 0,
      },
    };
  }
  return item;
}

/** 器材在台面上的占地矩形（mm，含 4 mm 安全边）。 */
export function footprint(item: BenchItem): { x0: number; x1: number; z0: number; z1: number } {
  if (item.kind === "heater") {
    return { x0: item.x_mm - 48, x1: item.x_mm + 48, z0: item.z_mm - 48, z1: item.z_mm + 48 };
  }
  const tool = toolSizeOf(item);
  if (tool) {
    const halfW = tool.width_mm / 2 + 2;
    const halfD = Math.max(tool.width_mm, 40) / 2 + 2;
    return { x0: item.x_mm - halfW, x1: item.x_mm + halfW, z0: item.z_mm - halfD, z1: item.z_mm + halfD };
  }
  const shape = shapeOf(item);
  const halfW = shape.width_mm / 2 + 2;
  const halfD = (shape.kind === "box" ? shape.depth_mm : shape.width_mm) / 2 + 2;
  return { x0: item.x_mm - halfW, x1: item.x_mm + halfW, z0: item.z_mm - halfD, z1: item.z_mm + halfD };
}

function overlaps(a: BenchItem, b: BenchItem): boolean {
  const fa = footprint(a);
  const fb = footprint(b);
  return fa.x0 < fb.x1 && fa.x1 > fb.x0 && fa.z0 < fb.z1 && fa.z1 > fb.z0;
}

/** 一个「候选位置」是否与已有器材冲突（不构造假实例，避免几何查错）。 */
function hitsExisting(x: number, z: number, halfW: number, halfD: number, items: BenchItem[], ignoreId?: string): boolean {
  for (const it of items) {
    if (it.instance_id === ignoreId) continue;
    if (it.kind === "heater") continue;
    const f = footprint(it);
    if (x - halfW < f.x1 && x + halfW > f.x0 && z - halfD < f.z1 && z + halfD > f.z0) return true;
  }
  return false;
}

/**
 * 容器支撑面高度：落在电子天平托盘上抬到盘面，置于本生灯正上方抬到加热网（04 §二.2）。
 * 天平优先：整台天平比灯大得多，两者重叠时容器显然是在称量而不是在烧。
 */
export function supportYOf(item: BenchItem, items: BenchItem[]): number {
  if (item.kind !== "vessel" && item.kind !== "reagent_bottle") return 0;
  const f = footprint(item);
  const balance = items.find((it) => {
    if (it.kind !== "tool") return false;
    const bAp = useLab.getState().apparatus.find((a) => a.apparatus_id === it.apparatus_id);
    if (it.apparatus_id !== "electronic_balance" && !isAnalyticalBalance(bAp)) return false;
    const analytical = isAnalyticalBalance(bAp);
    if (analytical) {
      const bf = footprint(it);
      return f.x0 < bf.x1 && f.x1 > bf.x0 && f.z0 < bf.z1 && f.z1 > bf.z0;
    }
    return Math.abs(f.x0 + f.x1 - it.x_mm * 2) < 150 && Math.abs(f.z0 + f.z1 - it.z_mm * 2) < 130;
  });
  if (balance) {
    const ap = useLab.getState().apparatus.find((a) => a.apparatus_id === balance.apparatus_id);
    return ap?.physics?.pan_height_mm ?? ap?.render?.height_mm ?? 60; // 盘面高度与卡同源
  }
  // 干燥器内多孔瓷板支撑：坩埚落在板上，不陷进底部硅胶层（高度与几何同源）
  const des = item.dry_state?.in_desiccator
    ? items.find((it) => it.instance_id === item.dry_state!.desiccator_id)
    : undefined;
  if (des) {
    const ap = useLab.getState().apparatus.find((a) => a.apparatus_id === des.apparatus_id);
    const frac = ap?.physics?.perforated_plate_height_frac ?? 0.2856;
    return (ap?.render?.height_mm ?? 220) * frac + 1.75; // 瓷板厚 3.5 mm，顶面 +1.75
  }
  const burner = items.find((it) => it.kind === "heater"
    && f.x0 < it.x_mm + 36 && f.x1 > it.x_mm - 36
    && f.z0 < it.z_mm + 36 && f.z1 > it.z_mm - 36);
  return burner ? BURNER_GRID_Y : 0;
}

/**
 * 工具正下方/正中的容器（滴管吸与滴、探针读数的共同判定）。
 * 按台面占地判定而不是 3D 相交：正立面主视图里"把滴管放在杯口"就是二维投影里落进杯口。
 */
export function hostVesselOf(tool: BenchItem, items: BenchItem[]): BenchItem | null {
  let best: BenchItem | null = null;
  for (const it of items) {
    if (it.instance_id === tool.instance_id) continue;
    if (it.kind !== "vessel" && it.kind !== "reagent_bottle") continue;
    const f = footprint(it);
    if (tool.x_mm < f.x0 || tool.x_mm > f.x1 || tool.z_mm < f.z0 || tool.z_mm > f.z1) continue;
    // 多个容器重叠时取最近的那个（中心距最小），避免"选到隔壁瓶"
    if (!best || Math.hypot(it.x_mm - tool.x_mm, it.z_mm - tool.z_mm)
      < Math.hypot(best.x_mm - tool.x_mm, best.z_mm - tool.z_mm)) best = it;
  }
  return best;
}

/**
 * 器具的安放高度 mm（底座 y）。
 *
 * - 探针（温度计/pH 计）要**插进液体里**才读数，所以底座落在台面（尖端自然没入液面下）；
 * - 滴管是要**悬在杯口上方**往下的，落在杯口高度才既看得见又符合用法；
 * - 其余（药匙/玻璃棒/天平）平放台面。
 */
export function toolBaseYOf(item: BenchItem, items: BenchItem[]): number {
  if (item.kind !== "tool") return 0;
  // 装配件（011）：塞子插在瓶口里、导管插在塞子里。
  // 位置跟宿主走，高度 = 宿主底高 + 宿主身高 − 插入深度（插多深就沉多少）。
  if (item.mounted_on) {
    const host = items.find((i) => i.instance_id === item.mounted_on);
    if (host) {
      // 毛玻璃片贴的是**瓶口**：倒扣在水里时瓶口在槽底（不是瓶子的顶端），
      // 按顶端算会把玻片放到水面以上、瓶底的位置，看起来像贴在空气上。
      if (item.mount_point === "mouth") {
        return host.submerged_in
          ? TROUGH_CLEARANCE_MM
          : supportYOf(host, items) + shapeOf(host).height_mm;
      }
      // 宿主本身也是工具（滤纸垫在漏斗口上）：高度要按**卡上的 render.height_mm** 叠，
      // 不能拿 `shapeOf`——`shapeFor` 给不出漏斗/滤纸的形状，会退化成 135 mm 的瓶子，
      // 滤纸就飘到半空去了。
      // 滤纸垫在漏斗里：锥顶坐在锥斗底（颈口），而不是按「宿主高度 − 插入深度」浮在半空。
      // 锥深由 60° 全角与口半径反解，和漏斗几何同源。
      if (item.apparatus_id === "filter_paper_90mm" && host.apparatus_id === "funnel_60mm") {
        const ap = useLab.getState().apparatus.find((a) => a.apparatus_id === host.apparatus_id);
        const mouthR = (ap?.render?.width_mm ?? 60) / 2;
        const coneH = mouthR / Math.tan(Math.PI / 6);
        return toolBaseYOf(host, items) + (ap?.render?.height_mm ?? 127) - coneH - 1.5;
      }
      if (host.kind === "tool") {
        const hostAp = useLab.getState().apparatus
          .find((a) => a.apparatus_id === host.apparatus_id);
        const hostH = hostAp?.render?.height_mm ?? 60;
        return toolBaseYOf(host, items) + hostH
          - Math.max(0, Math.min(item.mount_depth_mm ?? 4, hostH));
      }
      return supportYOf(host, items) + shapeOf(host).height_mm
        - Math.max(0, Math.min(item.mount_depth_mm ?? 8, shapeOf(host).height_mm));
    }
  }
  if (item.apparatus_id === "dropper") {
    const host = hostVesselOf(item, items);
    if (!host) return 0;
    return supportYOf(host, items) + shapeOf(host).height_mm;
  }
  // 探针（温度计/pH 计）要**插进液体里**：底座随容器升降（杯子在天平上就跟着抬），
  // 探头尖端落在杯底上方——真实用法就是插到底，不是悬在液面上。
  if (item.apparatus_id === "digital_thermometer" || item.apparatus_id === "ph_meter_pen") {
    const host = hostVesselOf(item, items);
    return host ? supportYOf(host, items) : 0;
  }
  return 0;
}

/** 天平托盘上的容器（按台面占地重叠判定，不看 select 状态；019 泛化到分析天平）。 */
export function onPanOf(balance: BenchItem, items: BenchItem[]): BenchItem[] {
  const bAp = useLab.getState().apparatus.find((a) => a.apparatus_id === balance.apparatus_id);
  if (!isAnalyticalBalance(bAp) && balance.apparatus_id !== "electronic_balance") return [];
  const bf = footprint(balance);
  return items.filter((it) => {
    if (it.instance_id === balance.instance_id) return false;
    if (it.kind !== "vessel" && it.kind !== "reagent_bottle") return false;
    const f = footprint(it);
    return f.x0 < bf.x1 && f.x1 > bf.x0 && f.z0 < bf.z1 && f.z1 > bf.z0;
  });
}

/** 天平载荷 g（未去皮）与读数（量化、超量程为 null；分析天平含热坩埚气流漂移）。 */
export function balanceReadingOf(
  balance: BenchItem, items: BenchItem[], solids: readonly SolidSpec[],
): { load_g: number; reading_g: number | null; capacity_g: number; resolution_g: number } {
  const ap = useLab.getState().apparatus.find((a) => a.apparatus_id === balance.apparatus_id);
  const analytical = isAnalyticalBalance(ap);
  const capacity = ap?.physics?.capacity_g ?? (analytical ? 200 : 500);
  const res = ap?.physics?.resolution_g ?? (analytical ? ANALYTICAL_BALANCE_RESOLUTION_G : 0.01);
  const pan = onPanOf(balance, items);
  // 去皮绑定容器：同一容器继续称才减皮重；换容器即按新毛重显示
  const weighed = balance.tare_container_id
    ? pan.filter((p) => p.instance_id === balance.tare_container_id)
    : pan;
  let load = weighed.reduce((sum, it) => sum + itemLoadMassG(it, solids), 0);
  const constants = useLab.getState().physicsConstants;
  if (analytical && constants) {
    // 热坩埚直接上分析天平：热空气自然对流托举盘面 → 读数单向偏低；关防风罩抑制到 5 %
    for (const it of weighed) {
      load += hotLoadBalanceDriftG(it.temperature_K, ENV_TEMPERATURE_K,
        !balance.draft_shield_open, constants);
    }
  }
  return {
    load_g: load,
    reading_g: balanceReading(load - (balance.tare_g ?? 0), res, capacity),
    capacity_g: capacity,
    resolution_g: res,
  };
}

/** 在台面上找一个不重叠空位（mm）；两维栅格扫描，找不到返回 null，绝不叠放。 */
function findFreeSpot(items: BenchItem[], widthMm: number, depthMm: number, z: number): { x_mm: number; z_mm: number } | null {
  const halfW = widthMm / 2 + 4;
  const halfD = depthMm / 2 + 4;
  const stepX = widthMm + 12;
  const stepZ = depthMm + 14;
  const zRows: number[] = [];
  for (let k = 0; k < 8; k++) {
    const zz = z + (k % 2 === 0 ? 1 : -1) * Math.ceil(k / 2) * stepZ;
    if (zz >= PLACE.zMin + halfD && zz <= PLACE.zMax - halfD) zRows.push(zz);
  }
  // 从左往右扫会把连续取件全堆在台面左端（011 复审 P1-7）：
  // 改成**从台面中心向两侧交替**，先占中间、再向两边铺开，构图自然、右侧不再空着。
  const xs: number[] = [];
  const xMin = PLACE.xMin + halfW;
  const xMax = PLACE.xMax - halfW;
  if (xMin <= xMax) {
    const mid = Math.max(xMin, Math.min(xMax, 0));
    xs.push(mid);
    for (let n = 1; n <= 40; n++) {
      const r = mid + n * stepX;
      const l = mid - n * stepX;
      if (r <= xMax) xs.push(r);
      if (l >= xMin) xs.push(l);
      if (r > xMax && l < xMin) break;
    }
  }
  for (const zz of zRows) {
    for (const x of xs) {
      if (!hitsExisting(x, zz, halfW, halfD, items)) return { x_mm: x, z_mm: zz };
    }
  }
  return null;
}

/** 只能当「配件」用的器材：管、塞、玻片、滤纸。见 detectNearby。 */
const NOT_A_CONTAINER = /^(glass_tube|rubber_tubing|rubber_stopper|glass_plate|filter_paper)/;

export function detectNearby(a: BenchItem, b: BenchItem, threshold = 190): NearbyAction | null {
  if (a.instance_id === b.instance_id) return null;
  if (a.kind === "heater" || b.kind === "heater") return null;
  // 碎掉的容器没有口、没有壶嘴：不能当倾倒的源，也不能当靶
  if (isBroken(a) || isBroken(b)) return null;
  const aTrough = a.apparatus_id === "pneumatic_trough";
  const bTrough = b.apparatus_id === "pneumatic_trough";
  // 漏斗是 tool，但它是**接液通道**：可以往里倒（这就是过滤的起手式），倒不出来
  const aFunnel = a.apparatus_id === "funnel_60mm";
  const bFunnel = b.apparatus_id === "funnel_60mm";
  // 水槽是「装水的槽」：可以往里倒，但倒不出来（没有壶嘴，也不该被抬起来）。
  // 其余工具不装东西：药匙/玻璃棒/探针有自己的交互，不进倾倒的源/靶。
  if ((a.kind === "tool" && !aTrough && !aFunnel) || (b.kind === "tool" && !bTrough && !bFunnel)) return null;
  if (a.kind === "solid_jar" || b.kind === "solid_jar") return null;
  // 管、塞、玻片、滤纸不是容器：没有自由液面，也没有壶嘴——既倒不出也倒不进。
  // （不排除的话，塞好导管的锥形瓶旁边放个集气瓶就会一直挂一个「倾倒」浮标压在管子上，
  //   既是假交互，又挡住装置本身。）
  if (NOT_A_CONTAINER.test(a.apparatus_id) || NOT_A_CONTAINER.test(b.apparatus_id)) return null;
  const dx = a.x_mm - b.x_mm;
  const dz = a.z_mm - b.z_mm;
  if (Math.hypot(dx, dz) > threshold) return null;
  if (aFunnel || bFunnel) {
    const funnel = aFunnel ? a : b;
    const other = aFunnel ? b : a;
    if (other.volume_mL <= 0.2 || other.contents.length === 0) return null;
    return {
      sourceId: other.instance_id, targetId: funnel.instance_id, kind: "pour",
      x_mm: (a.x_mm + b.x_mm) / 2,
      y_mm: Math.max(shapeOf(a).height_mm, shapeOf(b).height_mm) + 44,
      z_mm: (a.z_mm + b.z_mm) / 2,
    };
  }
  const aHas = a.volume_mL > 0.2 && a.contents.length > 0;
  const bHas = b.volume_mL > 0.2 && b.contents.length > 0;
  let source: BenchItem, target: BenchItem;
  if (aTrough || bTrough) {
    source = aTrough ? b : a;
    target = aTrough ? a : b;
    if (source.instance_id === target.instance_id) return null;
    if (source.volume_mL <= 0.2) return null;
  } else if (aHas && !bHas) { source = a; target = b; }
  else if (!aHas && bHas) { source = b; target = a; }
  else if (a.kind === "reagent_bottle") { source = a; target = b; }
  else if (b.kind === "reagent_bottle") { source = b; target = a; }
  else { source = a; target = b; }
  return {
    sourceId: source.instance_id, targetId: target.instance_id, kind: "pour",
    x_mm: (a.x_mm + b.x_mm) / 2,
    // 浮标高度随容器高度：固定 120 mm 会压在量筒（250 mm）瓶身上（04 §八 不得遮挡器材）
    y_mm: Math.max(shapeOf(a).height_mm, shapeOf(b).height_mm) + 44,
    z_mm: (a.z_mm + b.z_mm) / 2,
  };
}

/**
 * 手持固体时的落点检测：以拿在手上的那瓶为锚，找最近的可装容器。
 * 勺里的粉不在台面上，所以不能走 detectNearby 的两两配对。
 */
export function detectSolidNearby(items: BenchItem[], jarId: string, threshold = 230): NearbyAction | null {
  const jar = items.find((i) => i.instance_id === jarId);
  if (!jar) return null;
  let best: { target: BenchItem; d: number } | null = null;
  for (const it of items) {
    if (it.instance_id === jarId || it.kind === "heater" || it.kind === "tool" || it.kind === "solid_jar") continue;
    if (isBroken(it)) continue;
    const d = Math.hypot(it.x_mm - jar.x_mm, it.z_mm - jar.z_mm);
    if (d > threshold) continue;
    if (!best || d < best.d) best = { target: it, d };
  }
  if (!best) return null;
  return {
    sourceId: jar.instance_id, targetId: best.target.instance_id, kind: "add_solid",
    x_mm: (jar.x_mm + best.target.x_mm) / 2,
    y_mm: shapeOf(best.target).height_mm + 44,
    z_mm: (jar.z_mm + best.target.z_mm) / 2,
  };
}

/** 加热临近检测：热源 + 容器足够近 → 返回加热操作锚点。 */
/** 019 电热浴槽与马弗炉自带加热器：点自己的「通电/断电」浮标，不依赖外部火源。 */
export function detectSelfHeatingNearby(items: BenchItem[], apparatus: readonly ApparatusOption[]): NearbyAction | null {
  for (const it of items) {
    const ap = apparatus.find((a) => a.apparatus_id === it.apparatus_id);
    const selfHeat = (isBathApparatus(ap) && bathMediumOf(ap) !== "ice") || isMuffleFurnace(ap);
    if (!selfHeat || isBroken(it)) continue;
    return {
      sourceId: it.instance_id, targetId: it.instance_id, kind: "heat", priority: 25,
      x_mm: it.x_mm, y_mm: clampNearbyAnchorY((ap?.render?.height_mm ?? 110) + 36), z_mm: it.z_mm,
    };
  }
  return null;
}

export function detectHeatingNearby(items: BenchItem[], threshold = 130): NearbyAction | null {
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i]!, b = items[j]!;
      const heater = a.kind === "heater" ? a : b.kind === "heater" ? b : null;
      const vessel = a.kind !== "heater" ? a : b.kind !== "heater" ? b : null;
      if (!heater || !vessel) continue;
      if (isBroken(vessel)) continue;
      if (Math.hypot(heater.x_mm - vessel.x_mm, heater.z_mm - vessel.z_mm) > threshold) continue;
      return {
        sourceId: heater.instance_id, targetId: vessel.instance_id, kind: "heat",
        x_mm: (heater.x_mm + vessel.x_mm) / 2,
        y_mm: BURNER_GRID_Y + shapeOf(vessel).height_mm + 30,
        z_mm: (heater.z_mm + vessel.z_mm) / 2,
      };
    }
  }
  return null;
}

/**
 * 集气瓶入水（011）：瓶子空、没盖片、槽里水够 —— 才浮出「按进水里」。
 * 这是**排水集气**的起手式：倒扣进水，瓶里灌满水，之后进来的每一口气都把水顶出去。
 */
export function detectSubmergeNearby(items: BenchItem[], threshold = 220): NearbyAction | null {
  for (const jar of items) {
    if (jar.apparatus_id !== "gas_jar_250ml" || jar.submerged_in) continue;
    if (jar.volume_mL > 0.5) continue;
    for (const trough of items) {
      if (trough.apparatus_id !== "pneumatic_trough") continue;
      if (Math.hypot(jar.x_mm - trough.x_mm, jar.z_mm - trough.z_mm) > threshold) continue;
      const brim = gasJarBrimOf(jar);
      if ((trough.water_mL ?? 0) < brim * 0.98) continue;
      return {
        sourceId: jar.instance_id, targetId: trough.instance_id, kind: "submerge",
        x_mm: trough.x_mm,
        y_mm: troughGeometry(trough).level + shapeOf(jar).height_mm + 46,
        z_mm: trough.z_mm,
      };
    }
  }
  return null;
}

/** 提出水面：倒扣在水里的集气瓶，随时可以提出来（盖没盖片决定气保不保得住）。 */
export function detectLiftNearby(items: BenchItem[]): NearbyAction | null {
  for (const jar of items) {
    if (!jar.submerged_in) continue;
    const trough = items.find((i) => i.instance_id === jar.submerged_in!.trough_id);
    return {
      sourceId: jar.instance_id, targetId: trough?.instance_id ?? jar.instance_id, kind: "lift",
      x_mm: jar.x_mm,
      y_mm: (trough ? troughGeometry(trough).level : 0) + shapeOf(jar).height_mm + 52,
      z_mm: jar.z_mm,
    };
  }
  return null;
}

/** 点燃木条：木条靠近已经点着的本生灯。火只能从有火的地方来。 */
export function detectIgniteNearby(items: BenchItem[], threshold = 200): NearbyAction | null {
  for (const splint of items) {
    if (splint.apparatus_id !== "wooden_splint" || splint.lit) continue;
    for (const heater of items) {
      if (heater.kind !== "heater" || !heater.lit) continue;
      if (Math.hypot(splint.x_mm - heater.x_mm, splint.z_mm - heater.z_mm) > threshold) continue;
      return {
        sourceId: splint.instance_id, targetId: heater.instance_id, kind: "ignite",
        x_mm: (splint.x_mm + heater.x_mm) / 2,
        y_mm: BURNER_GRID_Y + 96,
        z_mm: (splint.z_mm + heater.z_mm) / 2,
      };
    }
  }
  return null;
}

/**
 * 验满：把燃着的木条伸到集气瓶口。
 * **不校验瓶里有没有气**——空瓶也是答案（火照常烧 → 没满/不是那种气），
 * 假交互才是错的：真实实验室里你根本没法「先知道结果再决定要不要测」。
 */
export function detectEmberNearby(items: BenchItem[], threshold = 170): NearbyAction | null {
  for (const splint of items) {
    if (splint.apparatus_id !== "wooden_splint" || !splint.lit) continue;
    for (const jar of items) {
      if (jar.apparatus_id !== "gas_jar_250ml" || jar.submerged_in) continue;
      if (Math.hypot(splint.x_mm - jar.x_mm, splint.z_mm - jar.z_mm) > threshold) continue;
      return {
        sourceId: splint.instance_id, targetId: jar.instance_id, kind: "ember",
        x_mm: jar.x_mm,
        y_mm: shapeOf(jar).height_mm + 52,
        z_mm: jar.z_mm,
      };
    }
  }
  return null;
}

/** 019 分析天平：盘上有容器 → 称量读数；空盘 → 开关防风罩。 */
export function detectWeighNearby(
  items: BenchItem[], apparatus: readonly ApparatusOption[],
): NearbyAction | null {
  for (const balance of items) {
    const ap = apparatus.find((a) => a.apparatus_id === balance.apparatus_id);
    if (!isAnalyticalBalance(ap)) continue;
    const pan = onPanOf(balance, items);
    if (pan.length > 0) {
      const it = pan[0]!;
      return {
        sourceId: balance.instance_id, targetId: it.instance_id, kind: "weigh", priority: 72,
        x_mm: balance.x_mm,
        y_mm: clampNearbyAnchorY((ap?.physics?.pan_height_mm ?? 95) + shapeOf(it).height_mm + 48),
        z_mm: balance.z_mm,
      };
    }
    return {
      sourceId: balance.instance_id, targetId: balance.instance_id, kind: "shield", priority: -40,
      x_mm: balance.x_mm, y_mm: clampNearbyAnchorY((ap?.render?.height_mm ?? 320) + 26), z_mm: balance.z_mm,
    };
  }
  return null;
}

/** 019 坩埚靠近干燥器 → 放入冷却；靠近马弗炉 → 装入炉膛。 */
export function detectDesiccatorNearby(
  items: BenchItem[], apparatus: readonly ApparatusOption[], threshold?: number,
): NearbyAction | null {
  const geo = containmentGeometryOf(apparatus);
  for (const d of items) {
    const dAp = apparatus.find((a) => a.apparatus_id === d.apparatus_id);
    const radius = threshold ?? geo.desiccatorMouthRadiusOf(d) + 75;
    for (const c of items) {
      if (!isCrucible(apparatus.find((a) => a.apparatus_id === c.apparatus_id))) continue;
      if (c.dry_state?.in_desiccator) continue;
      if (Math.hypot(c.x_mm - d.x_mm, c.z_mm - d.z_mm) > radius) continue;
      return {
        sourceId: c.instance_id, targetId: d.instance_id, kind: "desiccator", priority: 65,
        x_mm: d.x_mm, y_mm: clampNearbyAnchorY((dAp?.render?.height_mm ?? 220) + 36), z_mm: d.z_mm,
      };
    }
  }
  return null;
}

export function detectFurnaceNearby(
  items: BenchItem[], apparatus: readonly ApparatusOption[], threshold?: number,
): NearbyAction | null {
  const geo = containmentGeometryOf(apparatus);
  for (const f of items) {
    const fAp = apparatus.find((a) => a.apparatus_id === f.apparatus_id);
    // 阈值按炉体实际宽度派生：炉半宽 + 80 mm（260 mm 炉 → 210 mm），不是写死 160 mm。
    const radius = threshold ?? geo.furnaceMouthRadiusOf(f) + 90;
    for (const c of items) {
      if (!isCrucible(apparatus.find((a) => a.apparatus_id === c.apparatus_id))) continue;
      if (c.furnace_of?.furnace_id === f.instance_id) continue;
      if (Math.hypot(c.x_mm - f.x_mm, c.z_mm - f.z_mm) > radius) continue;
      return {
        sourceId: c.instance_id, targetId: f.instance_id, kind: "furnace", priority: 70,
        x_mm: f.x_mm, y_mm: clampNearbyAnchorY((fAp?.render?.height_mm ?? 260) + 36), z_mm: f.z_mm,
      };
    }
  }
  return null;
}

/** 019 全部候选动作（供统一打分，消除固定优先级短路与浮标抢占）。 */
function nearbyCandidatesOf(
  items: BenchItem[], apparatus: readonly ApparatusOption[], joints: unknown, selectedId: string | null,
): NearbyAction[] {
  const out: NearbyAction[] = [];
  // 每台分析天平：盘上有物才给称量，空盘防风罩仅在选中该天平时才给低权重候选
  for (const balance of items) {
    const ap = apparatus.find((a) => a.apparatus_id === balance.apparatus_id);
    if (!isAnalyticalBalance(ap)) continue;
    const pan = onPanOf(balance, items);
    if (pan.length > 0) {
      const it = pan[0]!;
      out.push({
        sourceId: balance.instance_id, targetId: it.instance_id, kind: "weigh", priority: 72,
        x_mm: balance.x_mm,
        y_mm: clampNearbyAnchorY((ap?.physics?.pan_height_mm ?? 95) + shapeOf(it).height_mm + 48),
        z_mm: balance.z_mm,
      });
    } else if (selectedId === balance.instance_id) {
      out.push({
        sourceId: balance.instance_id, targetId: balance.instance_id, kind: "shield", priority: -10,
        x_mm: balance.x_mm, y_mm: clampNearbyAnchorY((ap?.render?.height_mm ?? 320) + 26), z_mm: balance.z_mm,
      });
    }
  }
  const geo = containmentGeometryOf(apparatus);
  for (const d of items) {
    const dAp = apparatus.find((a) => a.apparatus_id === d.apparatus_id);
    if (!isDesiccator(dAp)) continue;
    const radius = geo.desiccatorMouthRadiusOf(d) + 75;
    for (const c of items) {
      if (!isCrucible(apparatus.find((a) => a.apparatus_id === c.apparatus_id))) continue;
      if (c.dry_state?.in_desiccator) continue;
      if (Math.hypot(c.x_mm - d.x_mm, c.z_mm - d.z_mm) > radius) continue;
      out.push({
        sourceId: c.instance_id, targetId: d.instance_id, kind: "desiccator", priority: 65,
        x_mm: d.x_mm, y_mm: clampNearbyAnchorY((dAp?.render?.height_mm ?? 220) + 36), z_mm: d.z_mm,
      });
    }
  }
  for (const f of items) {
    const fAp = apparatus.find((a) => a.apparatus_id === f.apparatus_id);
    if (!isMuffleFurnace(fAp)) continue;
    const radius = geo.furnaceMouthRadiusOf(f) + 90;
    for (const c of items) {
      if (!isCrucible(apparatus.find((a) => a.apparatus_id === c.apparatus_id))) continue;
      if (c.furnace_of?.furnace_id === f.instance_id) continue;
      if (Math.hypot(c.x_mm - f.x_mm, c.z_mm - f.z_mm) > radius) continue;
      out.push({
        sourceId: c.instance_id, targetId: f.instance_id, kind: "furnace", priority: 70,
        x_mm: f.x_mm, y_mm: clampNearbyAnchorY((fAp?.render?.height_mm ?? 260) + 36), z_mm: f.z_mm,
      });
    }
  }
  for (const it of items) {
    const ap = apparatus.find((a) => a.apparatus_id === it.apparatus_id);
    const selfHeat = (isBathApparatus(ap) && bathMediumOf(ap) !== "ice") || isMuffleFurnace(ap);
    if (!selfHeat || isBroken(it)) continue;
    out.push({
      sourceId: it.instance_id, targetId: it.instance_id, kind: "heat", priority: 25,
      x_mm: it.x_mm, y_mm: clampNearbyAnchorY((ap?.render?.height_mm ?? 110) + 36), z_mm: it.z_mm,
    });
  }
  // 真实开合与夹具动作：选中对应器材时浮标浮现，优先级低于空间主操作（装炉/入干燥器/称量）
  for (const it of items) {
    if (selectedId !== it.instance_id || isBroken(it)) continue;
    const ap = apparatus.find((a) => a.apparatus_id === it.apparatus_id);
    if (!ap) continue;
    const h = ap.render?.height_mm ?? 100;
    // 浮标挂在**实际顶部**之上：坩埚/试剂瓶可能坐在瓷板、天平盘或浴里，
    // 只加自身高度会把浮标压进器身中部，挡住直接拾取拖动。
    const top = supportYOf(it, items) + h;
    if (isCrucible(ap)) {
      out.push({ sourceId: it.instance_id, targetId: it.instance_id, kind: "crucible_lid",
        priority: 30, x_mm: it.x_mm, y_mm: clampNearbyAnchorY(top + 34), z_mm: it.z_mm });
    } else if (isDesiccator(ap)) {
      out.push({ sourceId: it.instance_id, targetId: it.instance_id, kind: "desiccator_lid",
        priority: 30, x_mm: it.x_mm, y_mm: clampNearbyAnchorY(top + 34), z_mm: it.z_mm });
    } else if (isMuffleFurnace(ap)) {
      out.push({ sourceId: it.instance_id, targetId: it.instance_id, kind: "furnace_door",
        priority: 30, x_mm: it.x_mm, y_mm: clampNearbyAnchorY(top + 34), z_mm: it.z_mm });
    } else if (it.kind === "reagent_bottle") {
      out.push({ sourceId: it.instance_id, targetId: it.instance_id, kind: "bottle_cap",
        priority: 10, x_mm: it.x_mm, y_mm: clampNearbyAnchorY(top + 30), z_mm: it.z_mm });
    } else if (ap.type === "crucible_tongs") {
      const near = items.find((c) => isCrucible(apparatus.find((a) => a.apparatus_id === c.apparatus_id))
        && Math.hypot(c.x_mm - it.x_mm, c.z_mm - it.z_mm) < 150);
      out.push({ sourceId: it.instance_id, targetId: near?.instance_id ?? it.instance_id, kind: "tongs",
        priority: 35, x_mm: it.x_mm, y_mm: clampNearbyAnchorY(top + 36), z_mm: it.z_mm });
    }
  }
  const connect = detectConnectNearby(items, [...apparatus], joints as Parameters<typeof detectConnectNearby>[2]);
  if (connect) out.push({ ...connect, priority: 50 });
  const heating = detectHeatingNearby(items);
  if (heating) out.push({ ...heating, priority: 20 });
  return out;
}

/** 一件器材能接的端口（卡上的 `port_kinds`；没有就是不能接）。 */
function portsOf(item: BenchItem, apparatus: ApparatusOption[]): PortKind[] {  const ap = apparatus.find((a) => a.apparatus_id === item.apparatus_id);
  return (ap?.physics?.port_kinds as PortKind[] | undefined) ?? [];
}

const HOST_KINDS = new Set(["vessel", "reagent_bottle"]);
/** 承接口：被插入/被套的一方。接合方向由它决定，而不是由器材类型决定。 */
const RECEIVING_PORTS = new Set<PortKind>([
  "vessel_mouth", "jar_mouth", "stopper_hole", "funnel_mouth", "ring", "rod",
]);

/**
 * 两件器材的端口能不能接上（不看重不重叠）。
 * 拖拽落点的冲突判定要用它：装配本来就是「叠在宿主上」，
 * 按 2D 占地判冲突会让「把塞子对准瓶口」永远被判成非法落点，玩家拖到头也接不上。
 */
function portsCompatible(a: BenchItem, b: BenchItem, apparatus: ApparatusOption[]): boolean {
  const pa = portsOf(a, apparatus);
  const pb = portsOf(b, apparatus);
  if (pa.length === 0 || pb.length === 0) return false;
  for (const x of pa) {
    for (const y of pb) {
      if (jointKindFor(x, y)) return true;
    }
  }
  return false;
}

/**
 * 接合临近检测（011 §2）：两件端口兼容且靠得够近 → 浮出「连接」。
 *
 * 阈值比倾倒小得多（80 vs 190）：接合是「对准了才接」，倾倒只要够得着。
 * 两个阈值重叠的区间里接合优先——先看能不能接上，接不上再谈倒。
 */
export function detectConnectNearby(
  items: BenchItem[], apparatus: ApparatusOption[], joints: JointRecord[], threshold = 80,
): NearbyAction | null {
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i]!, b = items[j]!;
      if (a.mounted_on || b.mounted_on) continue; // 已经装好了，不再提供接合
      if (isBroken(a) || isBroken(b)) continue;
      const pa = portsOf(a, apparatus);
      const pb = portsOf(b, apparatus);
      if (pa.length === 0 || pb.length === 0) continue;
      if (Math.hypot(a.x_mm - b.x_mm, a.z_mm - b.z_mm) > threshold) continue;
      const already = joints.some((jt) =>
        (jt.host_id === a.instance_id && jt.guest_id === b.instance_id)
        || (jt.host_id === b.instance_id && jt.guest_id === a.instance_id));
      if (already) continue;
      let kind: JointKind | null = null;
      let hostIsA = HOST_KINDS.has(a.kind);
      for (const x of pa) {
        for (const y of pb) {
          kind = jointKindFor(x, y);
          if (kind) {
            // 方向由**承接口**决定：瓶口/塞孔/铁圈是「被插入」的一方。
            // 塞子对瓶口是 guest，对导管却是 host——同一件器材在两个接合里方向相反。
            hostIsA = RECEIVING_PORTS.has(x) || !RECEIVING_PORTS.has(y);
            break;
          }
        }
        if (kind) break;
      }
      if (!kind) continue;
      const host = hostIsA ? a : b;
      const guest = hostIsA ? b : a;
      return {
        sourceId: guest.instance_id, targetId: host.instance_id, kind: "connect", joint: kind,
        x_mm: (a.x_mm + b.x_mm) / 2,
        y_mm: Math.max(shapeOf(a).height_mm, shapeOf(b).height_mm) + 30,
        z_mm: (a.z_mm + b.z_mm) / 2,
      };
    }
  }
  return null;
}

/**
 * 混合两份内容物：按 (n_i, V_i) 代数合并，Σ V 依旧等于混合后总体积。
 *
 * 早期实现让「命中的那条」写成新总体积、新来的那条保留自己的体积，于是
 * 0.1 L HCl 倒进 0.25 L 水里后 Σ V = 0.45 L，求解器按 0.45 L 归一，浓度偏低 22%
 * ——体积记账一旦和摩尔记账脱钩，读数就会系统性偏低，且不报错。
 */
function mergeContents(
  base: BenchItem["contents"], moved: BenchItem["contents"],
  compoundPhysics?: LabState["compoundPhysics"],
): BenchItem["contents"] {
  const phaseOf = (c: BenchItem["contents"][number]): "aqueous" | "organic" => {
    if (c.phase) return c.phase;
    const imm = compoundPhysics?.[c.compound_id]?.immiscible_with;
    return Array.isArray(imm) && imm.includes("water") ? "organic" : "aqueous";
  };
  // 018：按 (compound_id, 相) 合并——同一物质在水相与油相里不是同一份账；
  // 只按 compound_id 合并会把分层信息抹平（倒出的上层油回来变回「水溶液」）。
  const map = new Map<string, { compound_id: string; phase: "aqueous" | "organic"; n: number; v: number }>();
  for (const c of [...base, ...moved]) {
    const ph = phaseOf(c);
    const key = `${c.compound_id}|${ph}`;
    const e = map.get(key) ?? { compound_id: c.compound_id, phase: ph, n: 0, v: 0 };
    e.n += c.concentration_mol_L * c.volume_L;
    e.v += c.volume_L;
    map.set(key, e);
  }
  return [...map.values()].map((e) => ({
    compound_id: e.compound_id,
    phase: e.phase,
    volume_L: e.v,
    concentration_mol_L: e.v > 1e-12 ? e.n / e.v : 0,
  }));
}

/**
 * 选液前置（018，D-017-03）：上层先出。
 *
 * 倾倒不是把 contents 按总体积等比例削——真实倒液体时，先倒出密度最小的上层相，
 * 上层倒空后下层才出来。做法是把 contents 按相分组（同相内等比例一起走，不同相
 * 之间按密度升序轻先出），这是**选液**这一步，后续 charge/固相/沉淀按「倒出的
 * 水相比例」削减，倒纯油相时不动溶质账（油里没有盐）。
 *
 * 相由物质卡 immiscible_with 派生（不写物质对）：声明与水不互溶的液体是 organic，
 * 其余 aqueous；密度差 ≤0.05 g/mL 时视为单相（退化成等比例，不产生相序分支）。
 * 返回 aqueousFraction = 倒出的水相体积 / 原水相总体积，供调用方结算随液走的账。
 */
function selectPourSlice(
  contents: BenchItem["contents"],
  compoundPhysics: LabState["compoundPhysics"],
  transferred_mL: number,
): { moved: BenchItem["contents"]; left: BenchItem["contents"]; aqueousFraction: number } {
  const totalL = contents.reduce((s, c) => s + c.volume_L, 0);
  if (totalL <= 1e-12 || transferred_mL <= 1e-6) {
    return { moved: [], left: contents, aqueousFraction: 0 };
  }
  const transferredL = Math.min(transferred_mL / 1000, totalL);
  const densityOf = (c: BenchItem["contents"][number]): number => {
    const p = compoundPhysics[c.compound_id];
    return Number(p?.density_g_ml ?? 1.0) || 1.0;
  };
  const phaseOf = (c: BenchItem["contents"][number]): "aqueous" | "organic" => {
    if (c.phase) return c.phase;
    const imm = compoundPhysics[c.compound_id]?.immiscible_with;
    return Array.isArray(imm) && imm.includes("water") ? "organic" : "aqueous";
  };
  // 按相聚合：同相内等比例一起走；每相取体积加权密度定相序
  const groups = new Map<"aqueous" | "organic", { entries: number[]; vol: number; rho: number }>();
  contents.forEach((c, i) => {
    const ph = phaseOf(c);
    const g = groups.get(ph) ?? { entries: [], vol: 0, rho: 0 };
    g.entries.push(i);
    g.vol += c.volume_L;
    g.rho += densityOf(c) * c.volume_L;
    groups.set(ph, g);
  });
  const ordered = [...groups.values()].map((g) => ({ ...g, rho: g.rho / Math.max(g.vol, 1e-12) }));
  ordered.sort((a, b) => a.rho - b.rho); // 轻在上，先出

  // 密度差不足 → 单相：退化成等比例（避免把均匀水溶液拆成先后两股）
  const lightest = ordered[0];
  const heaviest = ordered[ordered.length - 1];
  const maxGap = ordered.length > 1 && lightest && heaviest ? heaviest.rho - lightest.rho : 0;
  const movedVol = new Array(contents.length).fill(0) as number[];
  let remainingL = transferredL;
  if (maxGap <= 0.05) {
    const ratio = transferredL / totalL;
    contents.forEach((c, i) => { movedVol[i] = c.volume_L * ratio; });
  } else {
    for (const g of ordered) {
      if (remainingL <= 1e-12) break;
      const take = Math.min(remainingL, g.vol);
      const ratio = g.vol > 1e-12 ? take / g.vol : 0;
      for (const i of g.entries) movedVol[i] = (contents[i]?.volume_L ?? 0) * ratio;
      remainingL -= take;
    }
  }
  const moved: BenchItem["contents"] = [];
  const left: BenchItem["contents"] = [];
  contents.forEach((c, i) => {
    const mv = movedVol[i] ?? 0;
    if (mv > 1e-12) moved.push({ ...c, volume_L: mv });
    const rest = c.volume_L - mv;
    if (rest > 1e-12) left.push({ ...c, volume_L: rest });
  });
  const aqueousTotal = contents.reduce((s, c) => s + (phaseOf(c) === "aqueous" ? c.volume_L : 0), 0);
  const aqueousMoved = contents.reduce((s, c, i) => s + (phaseOf(c) === "aqueous" ? (movedVol[i] ?? 0) : 0), 0);
  const aqueousFraction = aqueousTotal > 1e-12 ? aqueousMoved / aqueousTotal : 0;
  return { moved, left, aqueousFraction };
}

export function selectedDirectives(panel: PanelData | null): PhenomenonDirective[] {
  return panel?.phenomena ?? [];
}

/**
 * 固相形态是否变化到需要写回 store。
 *
 * 悬浮/沉降是连续过程，每拍都变；若逐拍 set 会让整个台面每帧重渲染。判据取
 * 有物理意义的阈值：悬浮质量变化 >0.1 mg、φ 变化 >1e-4、或凝胶态翻转。
 * 无晶体（settle 为空）时恒为 false，空杯子不会因为这条被判「变了」。
 */
function solidFormChanged(a: SolidForm | undefined, b: SolidForm): boolean {
  if (!a) return b.settle.length > 0;
  if (a.settle.length !== b.settle.length) return true;
  if (a.slurry.gelled !== b.slurry.gelled) return true;
  if (Math.abs(a.slurry.phi - b.slurry.phi) > 1e-4) return true;
  for (let i = 0; i < b.settle.length; i += 1) {
    const cur = b.settle[i];
    if (!cur) continue;
    if (Math.abs((a.settle[i]?.suspended_g ?? 0) - cur.suspended_g) > 1e-4) return true;
  }
  return false;
}

/**
 * 悬浮液倾倒：析出的固相随液流按同一比例走。
 *
 * 为什么与未溶固体（`solids`，倾倒也留在杯底）不同：沉淀粒度 3–8 µm，搅拌/倾倒时
 * 完全悬浮，倒出去的就是浑浊液；未溶试剂是休止角堆在杯底的粗颗粒，倾倒时留在原处。
 * 两条通道各自对应一种真实存在，混成一条两边都不对。
 */
function splitPrecipitates(
  list: readonly PrecipitateEntry[] | undefined, ratio: number,
): { moved: PrecipitateEntry[]; left: PrecipitateEntry[] } {
  const moved: PrecipitateEntry[] = [];
  const left: PrecipitateEntry[] = [];
  for (const p of list ?? []) {
    const m = p.mol * ratio;
    if (m > 1e-12) moved.push({ ...p, mol: m });
    const rest = p.mol - m;
    if (rest > 1e-12) left.push({ ...p, mol: rest });
  }
  return { moved, left };
}

/** 同名相合并（两股悬浮液混进同一容器，相量相加，不新开一条同名记录）。 */
function mergePrecipitates(
  base: readonly PrecipitateEntry[] | undefined,
  moved: readonly PrecipitateEntry[],
): PrecipitateEntry[] {
  const out = (base ?? []).map((p) => ({ ...p }));
  for (const p of moved) {
    const hit = out.find((x) => x.phase_name === p.phase_name);
    if (hit) {
      hit.mol += p.mol;
      hit.si = p.si;
    } else {
      out.push({ ...p });
    }
  }
  return out.filter((p) => p.mol > 1e-12);
}

/** 019 浴介质外观色：来自器材卡的 bath_medium（液体石蜡淡琥珀、干石英砂米黄、水/冰水淡青）。 */
export function bathLiquidColorOf(medium: string): [number, number, number, number] {
  return medium === "oil" ? [238, 198, 112, 0.52]
    : medium === "sand" ? [218, 202, 165, 0.96]
      : medium === "ice" ? [218, 238, 248, 0.36]
        : [198, 226, 240, 0.30];
}

export function visualOf(item: BenchItem) {
  const st = useLab.getState();
  const bathAp = st.apparatus.find((a) => a.apparatus_id === item.apparatus_id);
  if (isBathApparatus(bathAp)) {
    return { ...EMPTY_VISUAL, overlays: [], layers: [],
      liquid: bathLiquidColorOf(bathMediumOf(bathAp)) };
  }
  const panel = st.panelByContainer[item.instance_id];
  if (!panel?.phenomena?.length) return null;
  const vis = transformVisual(panel.phenomena);
  // 018 P1-1：求解给的是搅拌中的初始乳化带厚度 h0 与恢复时间 τ（recovery_s）。
  // 停搅拌后由前端时钟按 exp(−t/τ) 渐隐；无记忆条目（已衰减完/清台）即无乳化带。
  // 注意：停搅拌后的下一次常规求解不带 emulsion 字段（无 stir 输入），此时
  // 仍须沿用记忆里的衰减值，否则乳化带会在那次求解瞬间消失。
  const e = useLab.getState().emulsionById[item.instance_id];
  if (e && vis.layers.length >= 2) {
    vis.emulsion_mm = Math.max(0, e.mm);
    vis.recovery_s = e.tauS;
  } else if (vis.recovery_s && vis.recovery_s > 0) {
    vis.emulsion_mm = 0;
  }
  return vis;
}

/**
 * 求解指令到达时同步乳化带记忆（018，P1-1）。
 * - 本次请求带搅拌输入且有 >1 液相 → 以指令的 emulsion_mm / recovery_s 重新记入，满厚度；
 * - 本次无搅拌但仍有分层 → 保留正在衰减的旧记忆（不在下一次常规求解时瞬间抹掉）；
 * - 单相/无分层 → 清掉（乳化带不再存在）。
 */
export function syncEmulsionFromDirectives(
  containerId: string, directives: PhenomenonDirective[], stirred: boolean,
): void {
  const sep = directives.find((d) => d.type === "phase_separation") as
    { physics?: Record<string, unknown> } | undefined;
  const physics = sep?.physics;
  const layers = Array.isArray(physics?.layers) ? physics!.layers as unknown[] : [];
  const h0 = typeof physics?.emulsion_mm === "number" ? physics.emulsion_mm : 0;
  const tauS = typeof physics?.recovery_s === "number" ? physics.recovery_s : 0;
  useLab.setState((s) => {
    const cur = s.emulsionById[containerId];
    if (!sep || layers.length < 2) {
      if (!cur) return s;
      const next = { ...s.emulsionById };
      delete next[containerId];
      return { emulsionById: next };
    }
    if (stirred && h0 > 0 && tauS > 0) {
      return { emulsionById: { ...s.emulsionById, [containerId]: { h0, tauS, mm: h0 } } };
    }
    return s;
  });
}

/** WS 单例（StrictMode 双挂载防护）。 */
let stateWs: WebSocket | null = null;
let stateWsRefs = 0;
let reconnectTimer = 0;
let reconnectDelay = 1500;

/** 向已连接的 gateway 订阅容器状态（新放置的容器必须补订，否则收不到后续推送）。 */
function subscribeContainer(id: string): void {
  if (stateWs?.readyState === WebSocket.OPEN) {
    stateWs.send(JSON.stringify({ type: "subscribe", channel: "container_state", container_id: id }));
  }
}

/** 玻璃棒拖动的上一帧位置与时刻（搅拌转速由手势圆周速度产生，不设固定档位）。 */
let rodLast = { x: 0, z: 0, t: 0 };

/** 本次倾倒开始前目标容器的体积（mL）：用于记录**实际转移量**而非目标总量。 */
let pourStartVolumeMl = 0;
/** 倒进漏斗时，真正接液的是漏斗下面的瓶子（漏斗自己不存液体）。 */
let pourFunnelBottleId: string | null = null;

/** 常用架持久化：只存 id 串，不存台面布局（04 §3.2）。坏数据/无 localStorage 时静默回空。 */
const FAVORITES_KEY = "st.favorites.v1";
const FAVORITES_MAX = 6;

function loadFavorites(): string[] {
  try {
    const raw = globalThis.localStorage?.getItem(FAVORITES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === "string").slice(0, FAVORITES_MAX);
  } catch {
    return [];
  }
}

function saveFavorites(ids: string[]): void {
  try { globalThis.localStorage?.setItem(FAVORITES_KEY, JSON.stringify(ids)); } catch { /* 隐私模式：本次会话内仍生效 */ }
}

/**
 * 019 B/C 每拍推进：蒸气压驱动干燥失水 + 平衡分解压/动力学热分解。
 * 两条账都从物料账扣减、不写死终点时间；产气进顶空自抑制，吸热进 pendingHeatJ 同账。
 */
function advance019(dtS: number, dev: DeviceState): void {
  const st = useLab.getState();
  const constants = st.physicsConstants;
  if (!constants) return;
  const rules = st.decompositionRules;
  const specs = new Map(st.solids.map((s) => [s.compound_id, s]));
  const patches = new Map<string, Partial<BenchItem>>();
  const heatDelta = new Map<string, number>();
  const desiccantDelta = new Map<string, number>();
  const geo = containmentGeometryOf(st.apparatus);
  for (const item of st.items) {
    if (isBroken(item) || (item.kind !== "vessel" && item.kind !== "reagent_bottle")) continue;
    let patch: Partial<BenchItem> = {};
    let changed = false;

    // B · 干燥失水（自由水 p_sat(T)、结晶水 p_eq_hydrate(T)，分别进物料账）
    if (item.dry_state && item.dry_state.removable_water_g > 0) {
      const hostDes = item.dry_state?.in_desiccator
        ? st.items.find((d) => d.instance_id === item.dry_state!.desiccator_id)
          ?? st.items.find((d) => isDesiccator(st.apparatus.find((a) => a.apparatus_id === d.apparatus_id))
            && Math.hypot(item.x_mm - d.x_mm, item.z_mm - d.z_mm) <= geo.desiccatorMouthRadiusOf(d))
        : undefined;
      const dry = dryingStep(item as ThermalItem & BenchItem, st.apparatus, constants, dtS,
        st.solids, hostDes as (ThermalItem & BenchItem) | undefined);
      const lost = Math.min(dry.lost_g, item.dry_state.removable_water_g);
      if (lost > 1e-9) {
        let rest = Math.min(lost, dry.free_water_g);
        let filter = item.filter;
        if (filter?.holdUp_mL && rest > 0) {
          const take = Math.min(rest, filter.holdUp_mL * WATER_DENSITY_G_ML);
          filter = { ...filter, holdUp_mL: Math.max(0, filter.holdUp_mL - take / WATER_DENSITY_G_ML) };
          rest -= take;
        }
        rest = dry.hydrate_water_g;
        let solids = item.solids;
        if (rest > 1e-9) {
          solids = item.solids.map((s) => {
            const spec = specs.get(s.compound_id);
            if (!spec?.hydrate_waters || spec.molar_mass_g_mol <= 0) return s;
            const hydrateWater = s.mass_g * spec.hydrate_waters * WATER_MOLAR_MASS_G_MOL / spec.molar_mass_g_mol;
            const take = Math.min(rest, hydrateWater);
            rest -= take;
            return { ...s, mass_g: Math.max(0, s.mass_g - take) };
          }).filter((s) => s.mass_g > 1e-9);
        }
        // 滑盖闭合时失水进硅胶湿气账；滑盖敞开时水汽逸散入室内空气，不进硅胶
        if (hostDes && !hostDes.desiccator_lid_open) {
          const ds = ensureDesiccantState(hostDes as ThermalItem & BenchItem, st.apparatus);
          if (ds) desiccantDelta.set(hostDes.instance_id, (desiccantDelta.get(hostDes.instance_id) ?? 0) + lost);
        }
        patch = {
          ...patch, solids, filter,
          dry_state: {
            ...item.dry_state,
            removable_water_g: Math.max(0, item.dry_state.removable_water_g - lost),
            constant_weight: false, // 失水后必须重新称量，旧的恒重结论失效
          },
        };
        changed = true;
      }
    }

    // C · 热分解（事实层签核规则驱动；密闭顶空分压自抑制，吸热进能量账）
    if (item.decomposition) {
      const rule = rules[item.decomposition.compound_id];
      if (rule) {
        const v = dev.vessels[item.instance_id];
        const sealed = Boolean(v && v.ports.length > 0
          && v.ports.every((p) => !p.open_to_air && p.seal_quality > 0.1) && !v.outlet);
        const head_mL = v ? headspaceMl(v.capacity_mL, v.liquid_mL, v.temperature_K) : 0;
        const pGas = co2PartialPressureAtm(v?.gas, sealed, item.temperature_K, head_mL);
        const r = decompositionTick(item as ThermalItem & BenchItem, pGas, rule, dtS);
        if (r && r.extent_mol > 1e-12) {
          const M = specs.get(item.decomposition.compound_id)?.molar_mass_g_mol ?? 0;
          const Mprod = specs.get(rule.product_solid)?.molar_mass_g_mol ?? 0;
          const solids = [...item.solids];
          const idx = solids.findIndex((s) => s.compound_id === item.decomposition!.compound_id);
          if (idx >= 0) solids[idx] = { ...solids[idx]!, mass_g: Math.max(0, solids[idx]!.mass_g - r.extent_mol * M) };
          const productGain = r.extent_mol * Mprod;
          if (productGain > 1e-9) {
            const pidx = solids.findIndex((s) => s.compound_id === rule.product_solid);
            if (pidx >= 0) solids[pidx] = { ...solids[pidx]!, mass_g: solids[pidx]!.mass_g + productGain };
            else solids.push({ compound_id: rule.product_solid, mass_g: productGain, d32_mm: 0.05 });
          }
          const gasMol = r.extent_mol * rule.gas_mol_per_mol;
          if (v && sealed) v.gas.co2 += gasMol; // 敞口产气逸散到大气，不计入顶空
          heatDelta.set(item.instance_id, (heatDelta.get(item.instance_id) ?? 0) + r.heat_absorbed_J);
          patch = {
            ...patch, solids,
            decomposition: {
              ...item.decomposition,
              remaining_mol: Math.max(0, item.decomposition.remaining_mol - r.extent_mol),
              extent_mol: item.decomposition.extent_mol + r.extent_mol,
              gas_co2_mol: item.decomposition.gas_co2_mol + gasMol,
            },
          };
          changed = true;
        }
      }
    }
    // CaO 敞口/留缝回吸：CaO+H₂O→Ca(OH)₂、CaO+CO₂→CaCO₃，
    // 由盖缝面积、签核平衡压与气体扩散系数派生；盖严抑制、恒重因质量变化自动失效
    const caoIdx = item.solids.findIndex((s) => s.compound_id === "calcium_oxide" && s.mass_g > 1e-9);
    if (caoIdx >= 0 && !isBroken(item)) {
      const itemAp = st.apparatus.find((a) => a.apparatus_id === item.apparatus_id);
      const hostDes = st.items.find((d) => d.instance_id === item.dry_state?.desiccator_id);
      const inFurnace = st.items.find((f) => f.instance_id === item.furnace_of?.furnace_id);
      let gap = item.crucible_lid_gap_mm
        ?? lidGapMmOf(item.crucible_lid_state ?? "open", itemAp?.physics?.lid);
      if (inFurnace && !inFurnace.furnace_door_open) gap = 0;
      else if (hostDes && !hostDes.desiccator_lid_open) gap = Math.min(gap, 0.2);
      const pEnv = hostDes
        ? desiccatorVaporPressureKPa(hostDes as ThermalItem & BenchItem,
          item.temperature_K ?? ENV_TEMPERATURE_K, constants)
        : constants.ambient_vapor_partial_pressure_kPa.value;
      const reabs = caoReabsorptionStep({
        cao_mass_g: item.solids[caoIdx]!.mass_g,
        temperature_K: item.temperature_K ?? ENV_TEMPERATURE_K,
        gap_mm: gap,
        radius_mm: Math.max(5, (itemAp?.render?.width_mm ?? 40) / 2),
        ambient_vapor_pressure_kPa: pEnv,
        calcium_carbonate_log10_p_eq: constants.calcium_carbonate_decomposition_log10_p_eq,
        dt_s: dtS, constants,
      });
      if (reabs.cao_consumed_g > 1e-12) {
        const solids = item.solids.map((s) => ({ ...s }));
        solids[caoIdx]!.mass_g = Math.max(0, solids[caoIdx]!.mass_g - reabs.cao_consumed_g);
        const addSolid = (id: string, massG: number) => {
          const idx = solids.findIndex((s) => s.compound_id === id);
          if (idx >= 0) solids[idx]!.mass_g += massG;
          else solids.push({ compound_id: id, mass_g: massG, d32_mm: 0.05 });
        };
        if (reabs.hydroxide_g > 0) addSolid("calcium_hydroxide", reabs.hydroxide_g);
        if (reabs.carbonate_g > 0) addSolid("calcium_carbonate", reabs.carbonate_g);
        patch = {
          ...patch, solids: solids.filter((s) => s.mass_g > 1e-9),
          ...(item.dry_state ? { dry_state: { ...item.dry_state, constant_weight: false } } : {}),
        };
        changed = true;
      }
    }
    // 试剂瓶塞拔开后按 Antoine 蒸气压自然蒸发/吸湿（盖回即停，不写固定蒸发秒数）
    if (item.cap_open && item.kind === "reagent_bottle" && item.volume_mL > 1e-4) {
      const ap = st.apparatus.find((a) => a.apparatus_id === item.apparatus_id);
      const rM = Math.max(3, (ap?.physics?.neck_inner_mm ?? 20) / 2) / 1000;
      const T = item.temperature_K ?? ENV_TEMPERATURE_K;
      const lossG = dryingMassLossG({
        surface_temperature_K: T, ambient_temperature_K: ENV_TEMPERATURE_K,
        wet_area_m2: Math.PI * rM * rM, characteristic_length_m: rM * 2,
        ambient_vapor_pressure_kPa: constants.ambient_vapor_partial_pressure_kPa.value,
        removable_water_g: item.volume_mL * WATER_DENSITY_G_ML,
        dt_s: dtS, constants,
      });
      if (lossG > 1e-9) {
        const left = Math.max(0, item.volume_mL - lossG / WATER_DENSITY_G_ML);
        patch = { ...patch, volume_mL: left,
          contents: scaleContents(item.contents, left / item.volume_mL) };
        changed = true;
      }
    }
    if (changed) patches.set(item.instance_id, patch);
  }
  // 干燥器湿气账：盖合时失水进硅胶；滑盖敞开时硅胶按环境 RH 反向吸湿
  for (const [id, water] of desiccantDelta) {
    const des = st.items.find((i) => i.instance_id === id);
    if (!des) continue;
    const ds = des.desiccant_state ?? ensureDesiccantState(des as ThermalItem & BenchItem, st.apparatus);
    if (!ds) continue;
    patches.set(id, { ...(patches.get(id) ?? {}),
      desiccant_state: { ...ds, water_g: ds.water_g + water } });
  }
  for (const des of st.items) {
    if (!des.desiccator_lid_open || !des.desiccant_state) continue;
    const desAp = st.apparatus.find((a) => a.apparatus_id === des.apparatus_id);
    const uptake = desiccatorAmbientUptakeG(
      des as ThermalItem & BenchItem, dtS, constants, 1, desAp?.render?.width_mm ?? 200);
    if (uptake > 1e-9) {
      patches.set(des.instance_id, { ...(patches.get(des.instance_id) ?? {}),
        desiccant_state: { ...des.desiccant_state, water_g: des.desiccant_state.water_g + uptake } });
    }
  }
  if (patches.size > 0 || heatDelta.size > 0) {
    useLab.setState((s) => ({
      items: s.items.map((it) => patches.has(it.instance_id)
        ? { ...it, ...patches.get(it.instance_id) } : it),
      pendingHeatJ: Object.fromEntries(
        Array.from(new Set([...Object.keys(s.pendingHeatJ), ...heatDelta.keys()])).map((id) =>
          [id, (s.pendingHeatJ[id] ?? 0) + (heatDelta.get(id) ?? 0)]),
      ),
    }));
  }
}

export const useLab = create<LabState>((set, get) => ({
  reagents: [], solids: [], precipitateSpecs: [], apparatus: [], rulesetVersion: "—",
  flameColors: {}, catalogLoaded: false, physicsConstants: null, decompositionRules: {},
  loadCatalog: async () => {
    if (get().catalogLoaded) return;
    try {
      const res = await fetch("/api/v1/bench/catalog");
      if (!res.ok) throw new Error(`catalog HTTP ${res.status}`);
      const data = await res.json() as {
        ruleset_version: string; reagents: ReagentOption[]; solids?: SolidSpec[];
        precipitates?: PrecipitateSpec[];
        apparatus: ApparatusOption[]; endpoints?: EndpointRule[];
        compound_physics?: LabState["compoundPhysics"];
        physics_constants?: { thermal_bath?: ThermalBathConstants };
        decomposition_rules?: Record<string, DecompositionRule>;
      };
      set({ reagents: data.reagents, solids: data.solids ?? [],
        precipitateSpecs: data.precipitates ?? [], apparatus: data.apparatus,
        endpoints: data.endpoints ?? [], compoundPhysics: data.compound_physics ?? {},
        physicsConstants: data.physics_constants?.thermal_bath ?? null,
        decompositionRules: data.decomposition_rules ?? {},
        rulesetVersion: data.ruleset_version, catalogLoaded: true });
      // 焰色是「元素 → 发射谱线经 CIE 管线算出的 rgb」，由求解侧提供；
      // 拉不到就不点焰（诚实降级），绝不在前端补一张「词 → hex」表。
      void fetch("/api/v1/optics/flame-colors")
        .then((r) => (r.ok ? r.json() : null))
        .then((fc: { elements?: Record<string, { rgb?: number[] }> } | null) => {
          if (!fc?.elements) return;
          const table: Record<string, number[]> = {};
          for (const [el, v] of Object.entries(fc.elements)) {
            if (Array.isArray(v?.rgb) && v.rgb.length === 3) table[el] = v.rgb;
          }
          set({ flameColors: table });
        })
        .catch(() => { /* 求解侧不可达：保持空表 */ });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : "目录读取失败" });
    }
  },

  items: [], selectedId: null, autoFocus: null, hoverId: null, mode: "idle", nearby: null,
  favorites: loadFavorites(),
  standUpRequest: null,
  clockPaused: false,
  endpoints: [],
  compoundPhysics: {},
  pourSourceId: null, pourTargetId: null, drag: null, heating: null, heatings: [],
  heldSolid: null, scoopHold: null, stirring: null, dropperHold: null,
  snapshot: null, snapshotBusy: false,
  panelByContainer: {}, speciationById: {}, selectedPanel: null, temperatureHistory: {}, pendingHeatJ: {}, bathHeatJ: {}, emulsionById: {},
  loading: false, error: null, opCount: 0,
  debris: [],
  notice: null,
  spillNotice: null,
  joints: [],
  wsStatus: "off",

  toggleFavorite: (compoundId) => {
    const cur = get().favorites;
    const at = cur.indexOf(compoundId);
    if (at >= 0) {
      const next = cur.filter((x) => x !== compoundId);
      saveFavorites(next);
      set({ favorites: next });
      return true;
    }
    if (cur.length >= FAVORITES_MAX) return false;
    const next = [...cur, compoundId];
    saveFavorites(next);
    set({ favorites: next });
    return true;
  },

  spillFrom: (instanceId, volumeMl, reason) => {
    const item = get().items.find((i) => i.instance_id === instanceId);
    if (!item || !(volumeMl > 1e-6)) return;
    const amount = Math.min(item.volume_mL, volumeMl);
    if (!(amount > 1e-6)) return;
    const f = amount / item.volume_mL;
    const solutes = item.contents.map((c) => ({
      compound_id: c.compound_id,
      mol: c.concentration_mol_L * c.volume_L * f,
    })).filter((x) => x.mol > 1e-9).sort((a, b) => b.mol - a.mol);
    // 提示读**化学式**而不是内部 id：`洒出 12.4 mL（含 naoh 0.031 mol）` 是把实现细节
    // 漏给玩家；NaOH 才是台面上那瓶东西的名字（04 §3.5 结算提示口径）。
    const main = solutes[0];
    const mainFormula = main
      ? (get().reagents.find((r) => r.compound_id === main.compound_id)?.formula
        ?? get().solids.find((sd) => sd.compound_id === main.compound_id)?.formula
        ?? main.compound_id)
      : null;
    const now = Date.now();
    const prev = get().spillNotice;
    // 同一只容器 1.2 s 内的连续扣账属于同一次倾倒：累计后再报，
    // 否则提示读到的是「最后一步洒了 0.2 mL」而不是「这一倒洒了 15 mL」
    const same = prev && prev.instanceId === instanceId && now - prev.at < 1200;
    const total = (same ? prev!.total : 0) + amount;
    const molTotal = (same ? prev!.mol : 0) + (main?.mol ?? 0);
    const molText = molTotal > 0 && molTotal < 0.01 ? molTotal.toFixed(4) : molTotal.toFixed(3);
    set((s0) => ({
      items: s0.items.map((it) => it.instance_id === instanceId ? {
        ...it,
        volume_mL: Math.max(0, it.volume_mL - amount),
        contents: it.contents.map((c) => ({ ...c, volume_L: c.volume_L * (1 - f) })),
        // 悬浮的沉淀随液流走；未溶粗颗粒留在原地（与倾倒同一口径，D-016-05）
        precipitates: (it.precipitates ?? []).map((pp) => (
          "mass_g" in pp ? { ...pp, mass_g: (pp as { mass_g?: number }).mass_g! * (1 - f) } : pp
        )),
      } : it),
      spillNotice: { instanceId, total, mol: molTotal, at: now },
      notice: {
        text: `洒出 ${total.toFixed(1)} mL`
          + (main && mainFormula ? `（含 ${mainFormula} ${molText} mol）` : ""),
        at: now,
      },
    }));
    void get().reportOp("spill", {
      target_instance_id: instanceId,
      payload: { volume_mL: Math.round(amount * 100) / 100, reason },
    });
  },

  breakVessel: (instanceId, cause) => {
    const item = get().items.find((i) => i.instance_id === instanceId);
    if (!item || (item.status ?? "intact") === "broken") return;
    const shape = shapeOf(item);
    const w = Math.max(24, shape.width_mm);
    const h = Math.max(30, shape.height_mm);
    const ap = get().apparatus.find((a) => a.apparatus_id === item.apparatus_id);
    const massG = ap?.physics?.empty_mass_g ?? 95;
    const seed = `${instanceId}|fall|${Math.round((item.fall_y_mm ?? 0))}`;
    const cells = shardLayout({ widthMm: w, heightMm: h, seed, count: denomShardCount(w, h) });
    const rnd = seededRandom(hash32(seed));
    let seq = 0;
    const born: DebrisPiece[] = [];
    for (const c of cells) {
      const ctr = centroidOf(c.points);
      const imp = shardImpulse({
        shard: c, centerMm: { x: w / 2, y: h * 0.4 }, severity: 0.35,
        originMm: { x: w / 2, y: 0 }, rnd,
      });
      born.push({
        debris_id: `debris-${instanceId}-fall-${seq++}`,
        vessel_id: instanceId,
        points: c.points.map((pt) => ({ x: pt.x - w / 2, y: pt.y })),
        area_fraction: c.areaFraction,
        mass_g: massG * c.areaFraction,
        x_mm: item.x_mm + ctr.x - w / 2,
        y_mm: Math.max(0, item.fall_y_mm ?? 0) + ctr.y,
        z_mm: (seq % 10) * 1.2 - 6,
        vx_mm_s: imp.vxMmS * 0.4, vy_mm_s: imp.vyMmS * 0.4, omega_rad_s: imp.omegaRadS * 0.4,
        material: ap?.physics?.material === "soda_lime" ? "soda_lime" : "borosilicate_3_3",
      });
    }
    set((s0) => ({
      items: s0.items.map((it) => it.instance_id === instanceId ? {
        ...it, status: "broken" as const, damage: 1, volume_mL: 0, contents: [], solids: [],
        precipitates: [], fall_y_mm: 0, fall_rot_deg: 0,
        temperature_K: ENV_TEMPERATURE_K, dry_wall_c: 25,
      } : it),
      debris: [...s0.debris, ...born],
      selectedId: s0.selectedId === instanceId ? null : s0.selectedId,
      notice: { text: `${item.label}摔碎了——碎片留在台面上`, at: Date.now() },
      heatings: s0.heatings.filter((p) => p.vesselId !== instanceId && p.heaterId !== instanceId),
      stirring: s0.stirring?.vesselId === instanceId ? null : s0.stirring,
    }));
    void get().reportOp("break", {
      target_instance_id: instanceId,
      payload: { cause, shard_count: born.length },
    });
  },

  requestStandUp: (instanceId) => set({ standUpRequest: instanceId }),

  placeFromShelf: (kind, id, xMm, zMm) => {
    const items = get().items;
    let item: BenchItem;
    // 落位：指定坐标若已占用则就近安置；无空位则拒绝（04 §二.2 禁叠放）
    const resolveSpot = (widthMm: number, depthMm: number, fallbackZ: number, hover = false) => {
      const halfW = widthMm / 2 + 2;
      const halfD = depthMm / 2 + 2;
      if (xMm != null) {
        const want = { x_mm: xMm, z_mm: zMm ?? fallbackZ };
        // 上方观察型器械不占台面：给在哪就落在哪，不必给它腾一块空地
        if (hover || !hitsExisting(want.x_mm, want.z_mm, halfW, halfD, items)) return want;
      }
      return findFreeSpot(items, widthMm, depthMm, zMm ?? fallbackZ);
    };
    if (kind === "reagent") {
      const reagent = get().reagents.find((r) => r.compound_id === id);
      if (!reagent) return null;
      const shape = shapeFor("reagent_bottle");
      const spot = resolveSpot(shape.width_mm, shape.kind === "box" ? shape.depth_mm : shape.width_mm, 60);
      if (!spot) { set({ error: "台面已无空位：先移走或移除器材" }); return null; }
      item = {
        instance_id: nextId("reagent"), apparatus_id: "reagent_bottle", kind: "reagent_bottle",
        label: reagent.label, formula: reagent.formula, hazard: reagent.hazard,
        x_mm: spot.x_mm, z_mm: spot.z_mm, tilt_deg: 0, volume_mL: shape.capacity_mL,
        temperature_K: ENV_TEMPERATURE_K,
        contents: [{
          compound_id: reagent.compound_id,
          concentration_mol_L: reagent.concentration_mol_L,
          volume_L: shape.capacity_mL / 1000,
          // 018：瓶装液体按卡上 immiscible_with 定相（与水不互溶 → organic），倒出/合并时保留分层身份
          phase: (get().compoundPhysics[reagent.compound_id]?.immiscible_with ?? []).includes("water") ? "organic" as const : "aqueous" as const,
        }],
        solids: [],
        reagent,
      };
    } else if (kind === "solid") {
      const solid = get().solids.find((s) => s.compound_id === id);
      if (!solid) return null;
      const shape = shapeFor("reagent_jar", 250);
      const spot = resolveSpot(shape.width_mm, shape.width_mm, 60);
      if (!spot) { set({ error: "台面已无空位：先移走或移除器材" }); return null; }
      item = {
        instance_id: nextId("jar"), apparatus_id: "reagent_jar", kind: "solid_jar",
        label: solid.label, formula: solid.formula, hazard: solid.hazard,
        x_mm: spot.x_mm, z_mm: spot.z_mm, tilt_deg: 0, volume_mL: 0,
        temperature_K: ENV_TEMPERATURE_K, contents: [],
        // 瓶里本来就有一堆粉：质量由瓶腔与堆密度算，玩家看得见、挖得动
        solids: [{ compound_id: solid.compound_id, mass_g: jarFillMassG(solid, get().apparatus), d32_mm: solid.d32_mm }],
        solid,
      };
    } else {
      const ap = get().apparatus.find((a) => a.apparatus_id === id);
      if (!ap) return null;
      const isHeater = HEATER_TYPES.has(ap.type ?? "");
      const isTool = TOOL_TYPES.has(ap.type ?? "") || RIG_TYPES.has(ap.type ?? "");
      const shape = shapeFor(ap.apparatus_id, ap.capacity_mL, ap);
      const size = ap.type === "muffle_furnace" ? (ap.render?.width_mm ?? 260)
        : isHeater ? 96 : (ap.render?.width_mm ?? shape.width_mm);
      const spot = resolveSpot(size, size, isHeater ? -40 : 60, HOVERS_OVER.has(ap.apparatus_id));
      if (!spot) { set({ error: "台面已无空位：先移走或移除器材" }); return null; }
      item = {
        instance_id: nextId(isHeater ? "burner" : isTool ? "tool" : "vessel"), apparatus_id: ap.apparatus_id,
        kind: isHeater ? "heater" : isTool ? "tool" : "vessel", label: ap.names.zh,
        x_mm: spot.x_mm, z_mm: spot.z_mm, tilt_deg: 0, volume_mL: 0,
        temperature_K: ENV_TEMPERATURE_K, contents: [], solids: [],
        power_W: isHeater ? (ap.heating?.power_W ?? DEFAULT_BURNER_POWER_W) : undefined,
        lit: isHeater ? false : undefined,
        // 水槽是**常备盛水**的器材（像洗瓶/水槽，不是每次现装）：拖出来就有约 1.4 L 水。
        // 集满一槽要倒 6 瓶蒸馏水，那不叫真实，那叫搬水。水位可被集气瓶带走，可再补水。
        water_mL: ap.type === "pneumatic_trough"
          ? Math.round((((ap.render?.width_mm ?? 200) - 8) * (Math.round((ap.render?.width_mm ?? 200) * 0.75) - 8)
            * ((ap.render?.height_mm ?? 80) - 5)) / 1000 * 0.72)
          : undefined,
        // 漏斗自带一张「空账」：没垫滤纸时它就是个通到底的锥子（什么也挡不住）
        filter: ap.type === "funnel" ? { cake_g: 0, filtrate_mL: 0, d32_mm: 0 } : undefined,
        // 019：分析天平防风罩默认敞开（真实操作就是要手动关罩）；马弗炉炉膛从室温起
        draft_shield_open: isAnalyticalBalance(ap) ? true : undefined,
        furnace_temperature_K: isMuffleFurnace(ap) ? ENV_TEMPERATURE_K : undefined,
        // 真实操作起点：干燥器滑盖闭合、炉门关闭、坩埚盖敞开、试剂瓶塞盖回
        desiccator_lid_open: isDesiccator(ap) ? false : undefined,
        furnace_door_open: isMuffleFurnace(ap) ? false : undefined,
        crucible_lid_state: isCrucible(ap) ? "open" : undefined,
        crucible_lid_gap_mm: isCrucible(ap)
          ? lidGapMmOf("open", ap.physics?.lid) : undefined,
        cap_open: (ap.type === "reagent_bottle" || ap.type === "reagent_jar") ? false : undefined,
        desiccant_state: isDesiccator(ap) ? ensureDesiccantState(
          { instance_id: "pending", apparatus_id: ap.apparatus_id, kind: "tool",
            x_mm: 0, z_mm: 0 } as ThermalItem & BenchItem, get().apparatus) : undefined,
        boiling: false, smoking: false, burning: false,
      };
      // 019 通用浴装填（冰浴/水浴/油浴/沙浴）：拖出来就是常备介质，介质质量与热容
      // 一律由卡上 bath_fill_mL × 签核密度/比热派生，不混进化学溶液账。
      // 冰浴另预置 250 g 真冰：冰按 333.55 J/g 熔化，化完浴温自然回升（不是恒温器）。
      if (isBathApparatus(ap)) {
        const medium = bathMediumOf(ap);
        const fill = ap.physics?.bath_fill_mL ?? 350;
        if (medium === "ice") {
          const iceSpec = get().solids.find((sd) => sd.compound_id === "ice");
          item = {
            ...item,
            volume_mL: 350,
            temperature_K: 273.15,
            // 常备冰水浴预置内容物：操作起点，不是绕过求解的反应结论
            contents: [{ compound_id: "water", concentration_mol_L: 55.5, volume_L: 0.35 }],
            solids: iceSpec
              ? [{ compound_id: "ice", mass_g: 250, d32_mm: iceSpec.d32_mm }]
              : [],
          };
        } else {
          item = { ...item, volume_mL: fill, temperature_K: ENV_TEMPERATURE_K };
        }
      }
    }
    // 自动聚焦：把新放入的这件拉到玩家常用近景（默认全景 zoom=1 下烧杯只有约 60×90 px）。
    // 高度越大倍率越低，小件不低于 1.4×、上限 2.2×；只改相机，不改任何物理/化学状态。
    const itemH = item.kind === "heater" ? 130 : shapeOf(item).height_mm;
    const focusZoom = Math.max(1.4, Math.min(2.2, 260 / Math.max(110, itemH)));
    set({
      items: [...items, item], selectedId: item.instance_id, mode: "dragging",
      autoFocus: {
        x_mm: item.x_mm, y_mm: Math.max(65, itemH * 0.52), zoom: focusZoom,
        seq: (get().autoFocus?.seq ?? 0) + 1,
      },
      drag: { instanceId: item.instance_id, x_mm: item.x_mm, z_mm: item.z_mm, valid: true },
    });
    subscribeContainer(item.instance_id);
    void get().reportOp("place", { target_instance_id: item.instance_id, payload: { position_mm: { x: item.x_mm, z: item.z_mm } } });
    return item.instance_id;
  },

  startDrag: (instanceId) => {
    const item = get().items.find((i) => i.instance_id === instanceId);
    if (!item) return;
    set({ mode: "dragging", selectedId: instanceId, nearby: null,
      drag: { instanceId, x_mm: item.x_mm, z_mm: item.z_mm, valid: true } });
  },

  dragTo: (xMm, zMm) => {
    const { drag, items } = get();
    if (!drag) return;
    // 非法坐标不许进状态：NaN 穿过 Math.min/max 仍是 NaN，写进 x_mm/z_mm 后
    // 器材会被摆到世界之外（序列化成 null），整个渲染层读到非法位置（011 复审 P1-25）。
    if (!Number.isFinite(xMm) || !Number.isFinite(zMm)) return;
    const item = items.find((i) => i.instance_id === drag.instanceId);
    if (!item) return;
    const halfW = item.kind === "heater" ? 48 : shapeOf(item).width_mm / 2;
    let x = Math.max(PLACE.xMin + halfW, Math.min(PLACE.xMax - halfW, xMm));
    let z = Math.max(PLACE.zMin + 20, Math.min(PLACE.zMax - 20, zMm));
    // 滴管/探针要插进杯口：落点进容器占地就吸附到容器轴心。
    // 不吸附的话"对准杯口"退化成像素级操作，而尖端判定又要求落点在杯口投影内。
    if (INSERTS_INTO_VESSEL.has(item.apparatus_id)) {
      const host = hostVesselOf({ ...item, x_mm: x, z_mm: z }, items);
      if (host) { x = host.x_mm; z = host.z_mm; }
    }
    // 019 通用浴是个「盆」：容器落进任意浴口就吸附到盆轴心。盆壁会把杯子导向中心，
    // 于是「坐浴」不必是像素级瞄准；而位置本身就是关系（endDrag 按盆口半径判定）。
    // 盆口已有别的容器时不再吸附，让它照常撞冲突——一只盆只坐一只杯。
    const appForDrag = get().apparatus;
    if (item.kind === "vessel" && !isBathApparatus(appForDrag.find((a) => a.apparatus_id === item.apparatus_id))) {
      const bath = items.find((it) => isBathApparatus(appForDrag.find((a) => a.apparatus_id === it.apparatus_id))
        && Math.hypot(x - it.x_mm, z - it.z_mm) <= bathMouthRadiusOf(it, appForDrag)
        && !items.some((o) => o.kind === "vessel"
          && !isBathApparatus(appForDrag.find((a) => a.apparatus_id === o.apparatus_id))
          && Math.hypot(o.x_mm - it.x_mm, o.z_mm - it.z_mm) < 10));
      if (bath) { x = bath.x_mm; z = bath.z_mm; }
    }
    const moved = { ...item, x_mm: x, z_mm: z };
    // 坩埚钳夹住容器后是夹持关系：钳口与器物本就重叠，且拖动任一方另一方随行。
    const heldId = item.apparatus_id === "crucible_tongs" ? item.tongs_of : undefined;
    const holdingId = items.find((it) => it.apparatus_id === "crucible_tongs"
      && it.tongs_of === item.instance_id)?.instance_id;
    const companion: { id: string; x_mm: number; z_mm: number } | null = (() => {
      if (heldId) {
        const held = items.find((it) => it.instance_id === heldId);
        if (!held) return null;
        const ox = held.x_mm - item.x_mm;
        const oz = held.z_mm - item.z_mm;
        const halfW = shapeOf(held).width_mm / 2;
        return {
          id: held.instance_id,
          x_mm: Math.max(PLACE.xMin + halfW, Math.min(PLACE.xMax - halfW, x + ox)),
          z_mm: Math.max(PLACE.zMin + 20, Math.min(PLACE.zMax - 20, z + oz)),
        };
      }
      if (holdingId) return { id: holdingId, x_mm: x + 28, z_mm: z };
      return null;
    })();
    const clash = items.some((it) => {
      if (it.instance_id === item.instance_id) return false;
      if (it.instance_id === companion?.id) return false; // 夹持对随行，不按占地判冲突
      const heaterVessel = (item.kind === "heater" && it.kind !== "heater")
        || (item.kind !== "heater" && it.kind === "heater");
      if (heaterVessel) return false; // 容器与本生灯允许上下关系（灯在下、容器在上）
      // 容器落到天平托盘上是称量的基本动作，二者允许上下关系（019 含分析天平）
      const itBalance = it.kind === "tool" && (it.apparatus_id === "electronic_balance"
        || isAnalyticalBalance(appForDrag.find((a) => a.apparatus_id === it.apparatus_id)));
      const itemBalance = item.apparatus_id === "electronic_balance"
        || isAnalyticalBalance(appForDrag.find((a) => a.apparatus_id === item.apparatus_id));
      if ((itBalance && (item.kind === "vessel" || item.kind === "reagent_bottle"))
        || (itemBalance && (it.kind === "vessel" || it.kind === "reagent_bottle"))) return false;
      // 019 容器坐进任意浴 / 干燥器 / 马弗炉 / 泥三角都是「上下叠放」，不是抢台面；
      // 但只认「落点在口径内」——半搭在盆沿上仍算抢台面（真实盆沿是斜壁，放不住）。
      const itBath = isBathApparatus(appForDrag.find((a) => a.apparatus_id === it.apparatus_id));
      const itemBath = isBathApparatus(appForDrag.find((a) => a.apparatus_id === item.apparatus_id));
      const bathR = (b: BenchItem) => bathMouthRadiusOf(b, appForDrag);
      const inBath = Math.hypot(moved.x_mm - it.x_mm, moved.z_mm - it.z_mm)
          <= (itBath ? bathR(it) : bathR(item))
        && ((itBath && item.kind === "vessel") || (itemBath && it.kind === "vessel"));
      if (inBath) return false;
      const itAp = appForDrag.find((a) => a.apparatus_id === it.apparatus_id);
      const itemAp = appForDrag.find((a) => a.apparatus_id === item.apparatus_id);
      const inDesiccator = (isDesiccator(itAp) && isCrucible(itemAp))
        || (isDesiccator(itemAp) && isCrucible(itAp));
      const inFurnace = (isMuffleFurnace(itAp) && isCrucible(itemAp))
        || (isMuffleFurnace(itemAp) && isCrucible(itAp));
      const onClayTriangle = (it.apparatus_id === "clay_triangle" && isCrucible(itemAp))
        || (item.apparatus_id === "clay_triangle" && isCrucible(itAp));
      if (inDesiccator || inFurnace || onClayTriangle) return false;
      // 插入型器具（滴管/温度计/pH 计）是**竖直占位**的细杆：它插在容器里，
      // 而容器可能正坐在天平或灯架上。按 2D 占地判冲突会让「天平上的杯子里插温度计」
      // 被天平挡住——真实操作里这三者是上下叠放，不是抢同一块台面。
      const inserts = INSERTS_INTO_VESSEL.has(item.apparatus_id) || INSERTS_INTO_VESSEL.has(it.apparatus_id);
      if (inserts) return false;
      // 放大镜悬在皿上方观察晶面：同上，是上下关系而不是抢台面
      const hovers = HOVERS_OVER.has(item.apparatus_id) || HOVERS_OVER.has(it.apparatus_id);
      if (hovers) return false;
      // 集气瓶要能拖到水槽上（松手即倒扣入水）；毛玻璃片也要能盖到水下的瓶口上。
      // 按 2D 占地判冲突会让这两步永远落不下去。
      const overTrough = it.apparatus_id === "pneumatic_trough"
        && (item.apparatus_id === "gas_jar_250ml" || item.apparatus_id === "glass_plate");
      if (overTrough) return false;
      // 端口兼容的两件就该叠在一起（塞子进瓶口、导管进塞子孔）。
      // 不放行的话 dragTo 会判「落点被占」，位置停在 100 mm 外，接合浮标永远不出现。
      if (portsCompatible(moved, it, get().apparatus)) return false;
      return overlaps(moved, it);
    });
    if (clash) {
      set({ drag: { ...drag, x_mm: x, z_mm: z, valid: false } });
      return;
    }
    set({
      drag: { ...drag, x_mm: x, z_mm: z, valid: true },
      items: items.map((it) => {
        if (it.instance_id === item.instance_id) return { ...it, x_mm: x, z_mm: z };
        if (companion && it.instance_id === companion.id) {
          return { ...it, x_mm: companion.x_mm, z_mm: companion.z_mm };
        }
        return it;
      }),
    });

    // 玻璃棒在容器口内划圈 = 搅拌：转速 ω = v/r（r 为棒在杯内偏离轴心的半径 20 mm），
    // 只提高传质系数、不改溶解度上限（D-010-01 职责分离）。
    if (item.apparatus_id === "stirring_rod") {
      const now = performance.now();
      const dt = Math.max(0.016, (now - rodLast.t) / 1000);
      const prevX = rodLast.x;
      const prevZ = rodLast.z;
      const speed = Math.hypot(x - prevX, z - prevZ) / dt; // mm/s
      rodLast = { x, z, t: now };
      const vessel = items.find((it) => {
        if (it.instance_id === item.instance_id) return false;
        if (it.kind !== "vessel" && it.kind !== "reagent_bottle") return false;
        const f = footprint(it);
        return x > f.x0 && x < f.x1 && z > f.z0 && z < f.z1;
      });
      const rate = vessel ? Math.min(12, Math.max(0, speed / 20)) : 0;

      // ── 刮壁（016）──────────────────────────────────────────────────────
      // 判据三条同时成立：① 容器里有液（棒尖在液面以下）；② 棒已贴到内壁
      // （偏离轴心 > 内半径 80%）；③ 这一段的位移以**切向**为主（不是径向捅）。
      // 这样与「搅拌」（液面下但离壁远）和「导流」（倾倒态、棒贴外壁/瓶口、
      // 不在液面下）三条互斥，不需要弹窗确认。累计切向位移过 15 mm（约 1/4 圈）
      // 才算「刮到」——真实操作里也不是碰一下壁就起晶。
      if (vessel && vessel.volume_mL > 0.05 && speed > 15) {
        const f = footprint(vessel);
        const rIn = Math.max(4, (f.x1 - f.x0) / 2 - 1.5);
        const rx = x - vessel.x_mm;
        const rz = z - vessel.z_mm;
        const rOff = Math.hypot(rx, rz);
        if (rOff > 0.8 * rIn) {
          const dx = x - prevX;
          const dz = z - prevZ;
          const segLen = Math.hypot(dx, dz);
          if (segLen > 1e-6) {
            const ux = rx / Math.max(1e-6, rOff);
            const uz = rz / Math.max(1e-6, rOff);
            const radial = Math.abs(dx * ux + dz * uz);
            const tangential = Math.sqrt(Math.max(0, segLen * segLen - radial * radial));
            if (tangential > radial) {
              const acc = (scratchAccum.get(vessel.instance_id) ?? 0) + tangential;
              if (acc >= 15) {
                scratchAccum.delete(vessel.instance_id);
                scratchPending.add(vessel.instance_id);
              } else {
                scratchAccum.set(vessel.instance_id, acc);
              }
            }
          }
        } else {
          scratchAccum.delete(vessel.instance_id);
        }
      }
      const prev = get().stirring;
      const next = vessel && rate > 0.2
        ? { rodId: item.instance_id, vesselId: vessel.instance_id, rateRadS: rate }
        : null;
      if ((prev?.vesselId ?? null) !== (next?.vesselId ?? null)
        || Math.abs((prev?.rateRadS ?? 0) - (next?.rateRadS ?? 0)) > 0.05) {
        set({ stirring: next });
      }
    }
  },

  endDrag: () => {
    const { stirring: stir, drag } = get();
    const draggedId = drag?.instanceId;
    set({ mode: "idle", drag: null, stirring: null });
    // 搅拌是操作事实（转速驱动 Re），松棒时入账一条；没转就不记，避免刷空事件
    if (stir) {
      void get().reportOp("stir", {
        target_instance_id: stir.vesselId,
        payload: { stir_rate_rad_s: stir.rateRadS },
      });
    }
    // 集气瓶拖到水槽上方松手 = 自动倒扣入水（一步操作，动画由场景层演）。
    // 这是「排水集气」的起手式：瓶里灌满水，之后进气才能把水顶出去。
    if (!draggedId) return;
    const st = get();
    const dropped = st.items.find((i) => i.instance_id === draggedId);
    if (!dropped) return;

    // 019 通用坐浴 / 干燥器 / 炉膛关系（泛化 016 冰浴）：位置即关系，
    // 统一由 reconcileContainment 按坐标重算，杜绝手工清字段造成的 furnace_of / in_desiccator 残留。
    const appForEnd = st.apparatus;
    set({ items: reconcileContainment(get().items, appForEnd, containmentGeometryOf(appForEnd)) as BenchItem[] });
    // 直接把热坩埚拖进干燥器（含用坩埚钳夹着送入）与点击「放入冷却」是同一非法操作，后果必须一致（不阻止，按真实热震开裂）
    const tongsCarried = get().items.find((i) => i.instance_id === draggedId)?.tongs_of;
    for (const cid of [draggedId, ...(tongsCarried ? [tongsCarried] : [])]) {
      const moved = get().items.find((i) => i.instance_id === cid);
      if (!moved?.dry_state?.in_desiccator) continue;
      const des = get().items.find((d) => d.instance_id === moved.dry_state!.desiccator_id);
      const desAp = appForEnd.find((a) => a.apparatus_id === des?.apparatus_id);
      const limit = desAp?.physics?.thermal_shock_limit_K ?? 60;
      const dT = Math.abs(moved.temperature_K - ENV_TEMPERATURE_K);
      if (des && des.status !== "cracked" && dT > limit) {
        set((s) => ({
          items: s.items.map((it) => it.instance_id === des.instance_id
            ? { ...it, damage: Math.min(1, (it.damage ?? 0) + 0.5), status: "cracked" as const } : it),
          error: `热坩埚（${Math.round(moved.temperature_K - 273.15)} ℃）直接拖入干燥器：温差 ${Math.round(dT)} K 超过器壁热震上限 ${limit} K，干燥器开裂`,
        }));
        void get().reportOp("desiccate", {
          source_instance_id: moved.instance_id, target_instance_id: des.instance_id,
          payload: { thermal_shock: true, delta_T_K: dT, via: "drag" },
        });
      }
    }

    if (dropped.apparatus_id !== "gas_jar_250ml" || dropped.submerged_in) return;
    const trough = st.items.find((t) => {
      if (t.apparatus_id !== "pneumatic_trough") return false;
      const geo = troughGeometry(t);
      return Math.abs(dropped.x_mm - t.x_mm) <= geo.w / 2
        && Math.abs(dropped.z_mm - t.z_mm) <= geo.d / 2;
    });
    if (trough) get().submergeJar(dropped.instance_id, trough.instance_id);
  },

  select: (instanceId) => {
    set((s) => ({
      selectedId: instanceId,
      selectedPanel: instanceId ? (s.panelByContainer[instanceId] ?? null) : null,
    }));
    // 选中物改变时同步重算浮标：选中坩埚靠近炉膛应立刻出现「装炉」，
    // 而不是等下一次拖拽才刷新（P1-5 / P1-7）。
    get().refreshNearby();
  },

  setHover: (instanceId) => set({ hoverId: instanceId }),

  refreshNearby: () => {
    const { items, mode, nearby, heating, heldSolid, selectedId } = get();
    let next: NearbyAction | null = null;
    // 手里握着粉时，锚点是那瓶试剂：先找容器，再谈别的交互
    if (heldSolid && selectedId && mode === "idle" && !heating) {
      next = detectSolidNearby(items, selectedId);
      const same = (!next && !nearby)
        || Boolean(next && nearby && next.kind === nearby.kind
          && next.sourceId === nearby.sourceId && next.targetId === nearby.targetId);
      if (!same) set({ nearby: next });
      return;
    }
    if (mode === "idle" && !heating) {
      // 集气/验满这条链的浮标排在最前：它们只在自己那一对器材到位时才出现，
      // 一旦出现，玩家要做的就是那件事，不该被别的浮标盖住。
      next = detectLiftNearby(items) ?? detectSubmergeNearby(items)
        ?? detectEmberNearby(items) ?? detectIgniteNearby(items);
      if (!next) {
        const { apparatus, joints } = get();
        const candidates: NearbyCandidate[] = nearbyCandidatesOf(items, apparatus, joints, selectedId);
        outer: for (let i = 0; i < items.length; i++) {
          for (let j = i + 1; j < items.length; j++) {
            const a = detectNearby(items[i]!, items[j]!);
            if (a) { candidates.push({ ...a, priority: a.kind === "connect" ? 55 : 35 }); }
          }
        }
        const selected = selectedId ? items.find((it) => it.instance_id === selectedId) : undefined;
        const best = selectNearbyAction(candidates, selectedId,
          selected ? { x_mm: selected.x_mm, z_mm: selected.z_mm } : undefined);
        next = best as NearbyAction | null;
      }
    }
    const same = (!next && !nearby)
      || Boolean(next && nearby && next.kind === nearby.kind
        && next.sourceId === nearby.sourceId && next.targetId === nearby.targetId);
    if (!same) set({ nearby: next });
  },

  beginPour: (sourceId, targetId) => {
    const { items } = get();
    const target = items.find((i) => i.instance_id === targetId);
    const source = items.find((i) => i.instance_id === sourceId);
    if (isBroken(source) || isBroken(target)) {
      set({ error: "容器已经碎了：倒不进一个不存在的东西里" });
      return;
    }
    // 倒进漏斗：真正接液的是漏斗下面的瓶子，起点体积要记在瓶子上，
    // 否则「滤过去了多少」永远记成 0（漏斗自己按设计不存液体）。
    const bottle = target?.apparatus_id === "funnel_60mm" && target.mounted_on
      ? items.find((i) => i.instance_id === target.mounted_on) : undefined;
    pourFunnelBottleId = bottle?.instance_id ?? null;
    pourStartVolumeMl = target?.apparatus_id === "pneumatic_trough"
      ? (target.water_mL ?? 0)
      : bottle ? bottle.volume_mL : (target?.volume_mL ?? 0);
    // 倾倒前必须拔开磨口塞：这一下由操作自然完成，盖回则由玩家自行决定
    set({
      mode: "pouring", pourSourceId: sourceId, pourTargetId: targetId,
      nearby: null, selectedId: sourceId, error: null,
      items: source?.kind === "reagent_bottle" && !source.cap_open
        ? items.map((it) => it.instance_id === sourceId ? { ...it, cap_open: true } : it)
        : items,
    });
  },

  setPourTilt: (deg) => {
    const { pourSourceId, items } = get();
    if (!pourSourceId) return;
    // 倾角是操作量，不是任意数：NaN/Infinity 会让流量积分进未定义区间，
    // 写进状态后序列化成 null，源瓶也在画面里转到奇怪的角度（011 复审 P1-23）。
    if (!Number.isFinite(deg)) return;
    const tilt = Math.max(-180, Math.min(180, deg));
    set({ items: items.map((it) => it.instance_id === pourSourceId ? { ...it, tilt_deg: tilt } : it) });
  },

  pourTick: (dtS) => {
    if (!Number.isFinite(dtS) || dtS <= 0) return;
    const { pourSourceId, pourTargetId, items } = get();
    if (!pourSourceId || !pourTargetId) return;
    const src = items.find((i) => i.instance_id === pourSourceId);
    const dst = items.find((i) => i.instance_id === pourTargetId);
    if (!src || !dst || src.contents.length === 0 || src.volume_mL <= 0) return;
    if (isBroken(src) || isBroken(dst)) return;

    /* ---------- 过滤：漏斗是通道，不是容器 ---------- */
    // 倒进漏斗的液体先落在锥斗里（容量就是卡上的 60 mL），然后由 `filterTick`
    // 按 Ruth 方程一滴滴漏下去。倒得太猛会先把漏斗灌满——真实如此，不替玩家匀速。
    if (dst.apparatus_id === "funnel_60mm") {
      const pour = integratePour({ volume_mL: src.volume_mL, tilt_deg: src.tilt_deg }, physicsGeometryOf(src), dtS);
      // 漏斗容量取卡上的 60 mL（`shapeFor` 给不出漏斗形状，会退化成 250 mL 的瓶子）
      const funnelCapMl = get().apparatus.find((a) => a.apparatus_id === dst.apparatus_id)
        ?.capacity_mL ?? 60;
      const roomMl = Math.max(0, funnelCapMl - dst.volume_mL);
      // 凝胶态：倒进漏斗也只能一滴一滴渗（与普通倾倒同一口径）
      const gelledF = src.solidForm?.slurry.gelled === true;
      const moved = Math.min(
        pour.transferred_mL, src.volume_mL, roomMl,
        gelledF ? 0.15 * dtS : Number.POSITIVE_INFINITY,
      );
      if (moved <= 1e-4) {
        if (roomMl <= 0.01 && get().error !== "漏斗满了") {
          set({ error: "漏斗满了：等它漏下去再倒" });
        }
        return;
      }
      // 018：选液前置——上层先出（按物性派生相序，不写物质对）；随液走的固相/沉淀/投料账
      // 按倒出的水相比例削减，倒纯油相时不扣这些水相账（油里没有盐/晶体）。
      const slice = selectPourSlice(src.contents, get().compoundPhysics, moved);
      const ratio = slice.aqueousFraction;
      const movedLiquid = slice.moved;
      const leftLiquid = slice.left;
      const movedSolids = src.solids
        .map((s) => ({ ...s, mass_g: gelledF ? 0 : s.mass_g * ratio }))
        .filter((s) => s.mass_g > 1e-9);
      const leftSolids = gelledF ? src.solids : src.solids
        .map((s) => ({ ...s, mass_g: s.mass_g * (1 - ratio) }))
        .filter((s) => s.mass_g > 1e-9);
      const srcVolume = Math.max(0, src.volume_mL - moved);
      // 悬浮的沉淀随液流进锥斗，等着被滤纸截留（否则漏斗里只有清液，滤不出滤饼）
      const precip = splitPrecipitates(src.precipitates, ratio);
      // 投料账跟着液体走：倒进漏斗的那一份记在漏斗头上（滤液再进瓶时继续带）
      const movedCharge = (src.charge ?? [])
        .map((c) => ({ ...c, anhydrous_g: c.anhydrous_g * ratio }))
        .filter((c) => c.anhydrous_g > 1e-9);
      // 倒进漏斗的可能是 80 ℃ 的热溶剂（热过滤/重结晶）：温度按热容混合，
      // 否则滤饼永远在室温、永远不溶，提纯链在物理上不成立。
      const mixedTF = mixTemperatureK(
        src.temperature_K, itemLoadMassG(src, get().solids) * ratio,
        dst.temperature_K, itemLoadMassG(dst, get().solids),
      );
      set({
        items: items.map((it) => {
          if (it.instance_id === src.instance_id) {
            return {
              ...it, volume_mL: srcVolume, solids: leftSolids,
              precipitates: precip.left.length > 0 ? precip.left : undefined,
              contents: srcVolume > 1e-3 ? leftLiquid : [],
              charge: scaleCharge(it.charge, 1 - ratio),
            };
          }
          if (it.instance_id === dst.instance_id) {
            return {
              ...it,
              temperature_K: mixedTF,
              volume_mL: it.volume_mL + moved,
              contents: mergeContents(it.contents, movedLiquid, get().compoundPhysics),
              // 悬浮固体跟着液体一起落在纸上，等着被截留
              solids: [...it.solids, ...movedSolids],
              precipitates: mergePrecipitates(it.precipitates, precip.moved),
              charge: mergeCharge(it.charge, movedCharge),
            };
          }
          return it;
        }),
        error: null,
      });
      return;
    }

    const dstCapacity = dst.kind === "heater" ? 0 : capacityOf(dst);
    const dstUsed = dst.apparatus_id === "pneumatic_trough" ? (dst.water_mL ?? 0) : dst.volume_mL;
    const room = Math.max(0, dstCapacity - dstUsed);
    if (room <= 0.01) {
      if (get().error !== "目标容器已满") set({ error: "目标容器已满：无法继续倒入" });
      return;
    }
    const flow = integratePour({ volume_mL: src.volume_mL, tilt_deg: src.tilt_deg }, physicsGeometryOf(src), dtS);
    // 体积守恒：转移量同时受流速、源余量、目标剩余容量三者约束。
    // 只对 volume 做 min(capacity) 而 contents 全量合并，会让「体积」与「组成」脱钩
    // （物质凭空消失/凭空浓缩），这是状态自洽的硬约束。
    // 凝胶态（016 补章）：固相搭成骨架锁住母液，倾角再大也只能一滴一滴渗出来。
    // 3 滴/秒 ≈ 0.15 mL/s（一滴 0.05 mL）——倒扣 5 s 流出 <1 mL，与 D-017-03 同口径。
    const gelled = src.solidForm?.slurry.gelled === true;
    const flowCapMl = gelled ? 0.15 * dtS : Number.POSITIVE_INFINITY;
    const transferred = Math.min(flow.transferred_mL, src.volume_mL, room, flowCapMl);
    if (transferred <= 1e-4) return;
    // 细颈猛倒的射流破碎飞溅：We=ρv²d/σ 连续判据，玻璃棒引流降低有效冲击速度。
    // 飞溅体积记入台面 spilled_mL，不凭空消失。
    const consts = get().physicsConstants;
    const srcAp = get().apparatus.find((a) => a.apparatus_id === src.apparatus_id);
    const rodNear = items.some((it) => it.apparatus_id === "stirring_rod"
      && Math.hypot(it.x_mm - (src.x_mm + dst.x_mm) / 2, it.z_mm - (src.z_mm + dst.z_mm) / 2) < 80);
    const splashFrac = consts ? pourSplashFractionOf({
      flow_mL_s: transferred / dtS,
      mouth_diameter_mm: srcAp?.physics?.neck_inner_mm ?? shapeOf(src).mouthRadius_mm * 2,
      guided_by_rod: rodNear,
      density_g_ml: src.solution_density_g_ml ?? WATER_DENSITY_G_ML,
      constants: consts,
    }) : 0;
    const splash_mL = transferred * splashFrac;
    const intoDst = Math.max(0, transferred - splash_mL);
    // 018：选液前置——上层先出。倒出的各相体积由物性派生；charge/晶体/沉淀按倒出的
    // 水相比例削减（倒纯油相不动水相账），相序只在选液这一步判一次，不重复进各分支。
    const slice = selectPourSlice(src.contents, get().compoundPhysics, intoDst);
    const ratio = slice.aqueousFraction;
    // 悬浮的晶体随液流走、沉底的留在原容器；未溶试剂（reagent）按 016 口径留在杯底。
    // 凝胶态整杯冻结：晶体与孔隙液都不参与倾倒，只有极少量母液从表面渗出。
    const movedSolids: SolidEntry[] = [];
    const leftSolids: SolidEntry[] = [];
    for (const s of src.solids) {
      const sf = s.origin === "crystal"
        ? src.solidForm?.settle.find((x) => x.compound_id === s.compound_id) : undefined;
      const travel = gelled || !sf ? 0 : Math.min(s.mass_g, sf.suspended_g);
      const out = travel * ratio;
      if (out > 1e-9) movedSolids.push({ ...s, mass_g: out });
      const rest = s.mass_g - out;
      if (rest > 1e-9) leftSolids.push({ ...s, mass_g: rest });
    }
    const moved = slice.moved;
    const remaining = slice.left;
    const srcVolume = Math.max(0, src.volume_mL - transferred);
    const precip = splitPrecipitates(src.precipitates, ratio);
    const captureFrac = transferred > 0 ? intoDst / transferred : 0;
    // 投料账随液体转移（016，D-016-14）：倒走的溶质不再属于源容器，
    // 否则「倒掉一半母液」之后收率还按全量算，账立刻不平。
    const movedCharge = (src.charge ?? [])
      .map((c) => ({ ...c, anhydrous_g: c.anhydrous_g * ratio * captureFrac }))
      .filter((c) => c.anhydrous_g > 1e-9);
    // 混合温度：热水倒进冷水，水就是温的——这条不做，热过滤与重结晶都无从谈起。
    const mixedT = mixTemperatureK(
      src.temperature_K, itemLoadMassG(src, get().solids) * ratio * captureFrac,
      dst.temperature_K, itemLoadMassG(dst, get().solids),
    );
    set({
      items: items.map((it) => {
        if (it.instance_id === src.instance_id) {
          return {
            ...it, volume_mL: srcVolume,
            precipitates: precip.left.length > 0 ? precip.left : undefined,
            contents: srcVolume > 1e-3 ? remaining : [],
            solids: leftSolids,
            charge: scaleCharge(it.charge, 1 - ratio),
            spilled_mL: (it.spilled_mL ?? 0) + splash_mL,
            splash_at_ms: splash_mL > 1e-4 ? Date.now() : it.splash_at_ms,
          };
        }
        if (it.instance_id === dst.instance_id) {
          if (intoDst <= 1e-4) return it;
          if (it.apparatus_id === "pneumatic_trough") {
            return { ...it, water_mL: (it.water_mL ?? 0) + intoDst };
          }
          return {
            ...it,
            temperature_K: mixedT,
            volume_mL: it.volume_mL + intoDst,
            contents: mergeContents(it.contents, moved, get().compoundPhysics),
            // 悬浮的晶体随液流走到新容器（沉底的留在原处）；飞溅部分留不到目标里
            solids: movedSolids.length > 0
              ? [...it.solids, ...movedSolids.map((s) => ({ ...s, mass_g: s.mass_g * captureFrac }))]
              : it.solids,
            // 悬浮的沉淀随液流走：倒进另一只烧杯，浑浊也跟着过去（不会「固相留在原瓶」）
            precipitates: mergePrecipitates(it.precipitates,
              precip.moved.map((p) => ({ ...p, mol: p.mol * captureFrac }))),
            charge: mergeCharge(it.charge, movedCharge),
          };
        }
        return it;
      }),
      error: null,
    });
  },

  filterTick: (dtS) => {
    if (!(dtS > 0)) return;
    const { items, joints, apparatus } = get();
    const paperAp = apparatus.find((a) => a.apparatus_id === "filter_paper_90mm");
    const poreMm = (paperAp?.physics?.filter_pore_um ?? 2.5) / 1000;
    const areaMm2 = (paperAp as { physics?: { filter_area_mm2?: number } } | undefined)
      ?.physics?.filter_area_mm2 ?? 2124;
    /** 每个漏斗这一拍漏下去多少、留下多少（先算完再一次性写，避免读到半更新的瓶子） */
    const plan = new Map<string, {
      pass: number; kept: SolidEntry[]; through: SolidEntry[]; liquid: BenchItem["contents"];
      cake_g: number; d32_mm: number; bottleId: string;
      /** 沉淀（014）：截留进滤饼的与穿透进滤液的，各自按 mol 记 */
      precipKept: PrecipitateEntry[]; precipThrough: PrecipitateEntry[];
      precipKeptG: number; crystalKeptG: number; cakeColor: string | null;
      /** 018：干饼色 / 湿饼显示色 / 厚度 / 持液权重 */
      cakeColorDry: string | null; cakeColorWet: string | null;
      cakeThicknessMm: number; wetFraction: number;
      holdUp_mL: number; holdUp: ContentsEntry[];
    }>();
    for (const it of items) {
      if (it.apparatus_id !== "funnel_60mm" || it.volume_mL <= 1e-3) continue;
      const bottle = it.mounted_on
        ? items.find((i) => i.instance_id === it.mounted_on) : undefined;
      // 漏斗底下什么都没有：滤液流到台面上，直接损失（不弹窗、不阻止）
      if (!bottle) {
        plan.set(it.instance_id, {
          pass: 0, kept: [], through: [], liquid: [], cake_g: it.filter?.cake_g ?? 0,
          d32_mm: it.filter?.d32_mm ?? 0, bottleId: "",
          precipKept: [], precipThrough: [], precipKeptG: 0,
          crystalKeptG: 0, cakeColor: it.filter?.cake_color ?? null,
          cakeColorDry: it.filter?.cake_color_dry ?? it.filter?.cake_color ?? null,
          cakeColorWet: it.filter?.cake_color ?? null,
          cakeThicknessMm: it.filter?.cake_thickness_mm ?? 0,
          wetFraction: it.filter?.wet_fraction ?? 0,
          holdUp_mL: it.filter?.holdUp_mL ?? 0, holdUp: it.filter?.holdUp ?? [],
        });
        continue;
      }
      const paper = joints.some((j) => j.host_id === it.instance_id && j.kind === "paper_in_funnel");
      const f = it.filter ?? { cake_g: 0, filtrate_mL: 0, d32_mm: 0 };
      const solidsG = it.solids.reduce((s, x) => s + x.mass_g, 0) + precipitateMassG(it.precipitates);
      const cKgM3 = solidsG / Math.max(1e-9, it.volume_mL / 1000);
      const alpha = paper && f.cake_g > 0.02 ? kozenyCarmanAlpha(Math.max(0.002, f.d32_mm)) : 0;
      // 驱动力 = 漏斗里液柱的重力水头；没垫纸就是重力把液体灌下去（什么都挡不住）
      const m3 = paper
        ? ruthStep({
          V_m3: f.filtrate_mL / 1e6,
          A_m2: areaMm2 / 1e6,
          deltaPPa: 9.81 * Math.max(12, it.volume_mL),
          viscosityPaS: 1.002e-3,
          alpha_m2: alpha,
          cKgM3,
          Rm_m1: 1e9,
          dtS,
        })
        : it.volume_mL / 1e6;
      const room = Math.max(0, capacityOf(bottle) - bottle.volume_mL);
      const pass = Math.min(m3 * 1e6, it.volume_mL, room);
      // 阈值只挡浮点噪声，不能挡「慢」：Ruth 方程在厚饼下每拍只有 1e-4 mL 量级，
      // 早先按 1e-4 丢弃，等于把「滤得很慢」变成「滤不动了」——12 h 后液面纹丝不动。
      if (pass <= 1e-9) continue;
      const ratio = pass / it.volume_mL;
      const carried = it.solids
        .map((s) => ({ ...s, mass_g: s.mass_g * ratio }))
        .filter((s) => s.mass_g > 1e-9);
      const kept: SolidEntry[] = [];
      const through: SolidEntry[] = [];
      for (const s of carried) {
        const ret = paper ? retentionFraction(s.d32_mm, poreMm) : 0;
        const keepG = s.mass_g * ret;
        if (keepG > 1e-9) kept.push({ ...s, mass_g: keepG });
        if (s.mass_g - keepG > 1e-9) through.push({ ...s, mass_g: s.mass_g - keepG });
      }
      const keptG = kept.reduce((s, x) => s + x.mass_g, 0);
      // ── 母液持留与洗涤（014）─────────────────────────────────────────────
      // 滤饼不是一张干纸：细滤饼夹带 1–2 mL/g 母液。往漏斗里加清水时，清水把母液
      // 顶出去，滤液由浊变清——这就是洗涤。用「理想置换」近似：先出来的是母液
      // （体积 ≤ 持液量），之后才是本体液；置换完成后母液组成回到本体。
      const holdVol = Math.max(0, f.holdUp_mL ?? 0);
      const hold = f.holdUp ?? [];
      const outLiquid = motherLiquorOutflow(it.contents, it.volume_mL, hold, holdVol, pass);
      // 沉淀与未溶固体同样按「随悬浮液同步搬运」处理：滤纸截留的进滤饼，
      // 穿透的随滤液进瓶（滤液不会绝对清澈——细颗粒真的会穿过去）。
      const precipKept: PrecipitateEntry[] = [];
      const precipThrough: PrecipitateEntry[] = [];
      let precipKeptG = 0;
      for (const p of it.precipitates ?? []) {
        const carriedMol = p.mol * ratio;
        if (carriedMol <= 1e-15) continue;
        const ret = paper ? retentionFraction(p.d50_mm, poreMm) : 0;
        const keptMol = carriedMol * ret;
        if (keptMol > 1e-15) {
          precipKept.push({ ...p, mol: keptMol });
          precipKeptG += keptMol * p.molar_mass_g_mol;
        }
        if (carriedMol - keptMol > 1e-15) {
          precipThrough.push({ ...p, mol: carriedMol - keptMol });
        }
      }
      // 滤饼**干色基准** = 旧干饼色 + 新截留固相按质量加权。
      // 018：这里必须用 `cake_color_dry`（干基准），不能用 `cake_color`（湿显示色）——
      // 后者已被母液染深，拿它累加会把「干饼本色」也染成母液色，湿干两态永远同色。
      // 016：未溶固体/晶体也要进混合——滤出来的若是晶体，滤饼就该是晶体色（胆矾是蓝的，
      // 不是白纸色）。颜色取固相卡的 `color`，与晶体视觉同源。
      const solidColors = new Map(get().solids.map((s) => [s.compound_id, s.color] as const));
      const keptCrystalG = kept.reduce((n, s) => n + (s.origin === "crystal" ? s.mass_g : 0), 0);
      const dryBase = f.cake_color_dry ?? f.cake_color;
      const cakeColor = blendSolidColors([
        ...(dryBase ? [{ color: dryBase, mass_g: f.cake_g }] : []),
        ...precipKept.map((p) => ({ color: p.color, mass_g: p.mol * p.molar_mass_g_mol })),
        ...kept.map((s) => ({
          color: solidColors.get(s.compound_id) ?? "#f2f1ea",
          mass_g: s.mass_g,
        })),
      ]) ?? f.cake_color ?? null;
      const cakeG = f.cake_g + keptG + precipKeptG;
      // 滤饼比阻要认**全部**截留物：早先只算未溶固体的 d32，纯沉淀的滤饼拿到 d32=0，
      // 比阻被算成无限大——4 h 只滤过 12 mL。沉淀只有 d50，按 d50 参与加权（同一粒径口径近似）。
      const d32Next = keptG + precipKeptG > 0
        ? (kept.reduce((s, x) => s + x.mass_g * x.d32_mm, 0)
           + precipKept.reduce((s, x) => s + x.mol * (x.molar_mass_g_mol ?? 0) * x.d50_mm, 0))
          / (keptG + precipKeptG)
        : f.d32_mm;
      // 018 P2-2：ρ_bulk 优先级：固相卡 bulk_density_g_ml → 0.55·ρ_crystal（湿饼堆密度
      // 近似，D-017-04 / CREDITS 标注待实测）→ 1.27 g/mL 兜底（典型硅酸盐粉体堆密度
      // 1.2–1.4 的中值；仅用于厚度显示派生，不进任何质量/收率账）。
      const rhoCrystal = get().compoundPhysics[kept[0]?.compound_id ?? ""]?.crystal_density_g_ml ?? null;
      const rhoBulk = get().solids.find((sd) => sd.compound_id === kept[0]?.compound_id)?.bulk_density_g_ml
        ?? (rhoCrystal ? 0.55 * rhoCrystal : 1.27);
      const coneArea = get().apparatus.find((a) => a.apparatus_id === "funnel_60mm")
        ?.physics?.filter_cone_area_mm2 ?? FUNNEL_CONE_AREA_MM2;
      const thickness = cakeThicknessMm(cakeG, rhoBulk, coneArea);
      // ── 持液与洗涤（014 置换语义 / 016 验收 6）───────────────────────────
      // 滤饼空隙里的液体不是「一加清水就换掉」：它是一个混合池，本拍通过的空隙体积份额
      // 决定持液与本体液混合多少。C_new = C_old + (C_bulk − C_old)·(1 − e^{−pass/V_hold})。
      // 这个式子在两种情形下都自洽：本体液仍是母液 → 浓度不变（没在洗）；
      // 本体液是清水 → 按床体积指数变清，2 倍床体积后剩 13.5 %（下降 86.5 %）。
      // 原来每拍把持液重设成本体液，等于「洗涤一步到位」，2 倍床体积的验收条件根本不存在。
      // 018 P2-6：持液量不是常数 mL/g——厚饼排液路径长（达西 τ ∝ H），残余母液更多；
      // 因子来自 Kozeny–Carman 渗透率 + 重力排液（cakePhysics.thicknessHoldUpFactor）。
      const holdUpPerG = HOLDUP_ML_PER_G * thicknessHoldUpFactor(thickness, d32Next);
      const holdVolTotal = Math.min(it.volume_mL * 0.6, cakeG * holdUpPerG);
      const newHold = washHoldUp(f.holdUp ?? [], holdVolTotal, it.contents, pass);
      const wWet = wetFraction(holdVolTotal, cakeG, rhoBulk);
      const reagentColor = new Map(get().reagents.map((r) => [r.compound_id, r.solution_color] as const));
      const motherHex = newHold.map((h) => colorLiteral(reagentColor.get(h.compound_id) ?? null))
        .find((x): x is string => !!x) ?? null;
      const cakeDry = cakeColor;
      const cakeWet = wetCakeColor(cakeDry, motherHex, wWet) ?? cakeDry;
      plan.set(it.instance_id, {
        pass, kept, through,
        liquid: outLiquid,
        cake_g: cakeG,
        cakeColorDry: cakeDry,
        cakeColorWet: cakeWet,
        cakeThicknessMm: thickness,
        wetFraction: wWet,
        d32_mm: d32Next,
        bottleId: bottle.instance_id,
        precipKept, precipThrough, precipKeptG, crystalKeptG: keptCrystalG,
        cakeColor: cakeWet, // 显示湿饼色；干饼基准在 cakeColorDry
        holdUp_mL: holdVolTotal, holdUp: newHold,
      });
    }
    if (plan.size === 0) return;
    set({
      items: items.map((it) => {
        const p = plan.get(it.instance_id);
        if (p) {
          const left = Math.max(0, it.volume_mL - p.pass);
          const restSolid = it.solids
            .map((s) => ({ ...s, mass_g: s.mass_g * (1 - (p.pass / Math.max(1e-9, it.volume_mL))) }))
            .filter((s) => s.mass_g > 1e-9);
          const keepRatio = Math.max(0, 1 - (p.pass / Math.max(1e-9, it.volume_mL)));
          return {
            ...it,
            volume_mL: p.pass > 0 ? left : 0,       // 底下没瓶子 → 全流光
            contents: left > 1e-3 ? it.contents.map((c) => ({
              ...c, volume_L: c.volume_L * (left / Math.max(1e-9, it.volume_mL)),
            })) : [],
            solids: p.pass > 0 ? restSolid : [],
            // 沉淀只留「没被这一拍搬走」的部分；截留的在滤饼里、穿透的已进瓶
            precipitates: (it.precipitates ?? [])
              .map((x) => ({ ...x, mol: x.mol * keepRatio }))
              .filter((x) => x.mol > 1e-12),
            filter: {
              cake_g: p.cake_g,
              filtrate_mL: (it.filter?.filtrate_mL ?? 0) + p.pass,
              d32_mm: p.d32_mm,
              ...(p.cakeColorDry ? { cake_color_dry: p.cakeColorDry } : {}),
              // 显示色取湿饼色（有母液染色时）；无湿色则沿用固相混色
              ...((() => {
                const wetColor = p.cakeColorWet ?? p.cakeColor;
                return wetColor ? { cake_color: wetColor } : {};
              })()),
              // 018：厚度/持液权重由 filterTick 派生，写回 filter 的对外字段（snake_case）。
              // plan 内部为 camelCase，上一轮写回读错字段名导致读数恒为 0。
              cake_thickness_mm: p.cakeThicknessMm,
              wet_fraction: p.wetFraction,
              precipitate_g: (it.filter?.precipitate_g ?? 0) + p.precipKeptG,
              crystal_g: (it.filter?.crystal_g ?? 0) + p.crystalKeptG,
              holdUp_mL: p.holdUp_mL,
              ...(p.holdUp.length > 0 ? { holdUp: p.holdUp } : {}),
            },
          };
        }
        const asBottle = [...plan.values()].find((v) => v.bottleId === it.instance_id);
        if (asBottle) {
          return {
            ...it,
            volume_mL: it.volume_mL + asBottle.pass,
            contents: mergeContents(it.contents, asBottle.liquid, get().compoundPhysics),
            // 穿过去的细颗粒随滤液进瓶——滤液不会「绝对清澈」，这是真的
            solids: [...it.solids, ...asBottle.through],
            precipitates: [
              ...(it.precipitates ?? []),
              ...asBottle.precipThrough,
            ].reduce<PrecipitateEntry[]>((acc, x) => {
              // 同相合并（同 compound + phase），否则滤液里会出现十条同相条目
              const hit = acc.find((y) => y.phase_name === x.phase_name && y.compound_id === x.compound_id);
              if (hit) hit.mol += x.mol;
              else acc.push({ ...x });
              return acc;
            }, []),
          };
        }
        return it;
      }),
      error: null,
    });
  },

  endPour: async () => {
    const { pourSourceId, pourTargetId, items } = get();
    // 加入方向由**这一倒的实际内容**判定：源全是水、目标含酸 → 把水倒进酸里（会飞溅）；
    // 其余按把酸倒进水里。方向是玩家操作的结果，不是求解器替玩家假设的默认值。
    const srcNow = items.find((i) => i.instance_id === pourSourceId);
    const dstNow = items.find((i) => i.instance_id === pourTargetId);
    const srcIsWater = Boolean(srcNow) && srcNow!.contents.length > 0
      && srcNow!.contents.every((c) => c.compound_id === "water");
    const dstHasAcid = Boolean(dstNow) && dstNow!.contents.some((c) => ACID_IDS.has(c.compound_id));
    const order: "acid_into_water" | "water_into_acid" =
      srcIsWater && dstHasAcid ? "water_into_acid" : "acid_into_water";
    if (pourTargetId) {
      set({ items: get().items.map((it) => it.instance_id === pourTargetId
        ? { ...it, addition_order: order } : it) });
    }
    set({
      mode: "idle", pourSourceId: null, pourTargetId: null,
      items: items.map((it) => (it.tilt_deg ? { ...it, tilt_deg: 0 } : it)),
    });
    if (!pourSourceId || !pourTargetId) return;
    const target = get().items.find((i) => i.instance_id === pourTargetId);
    if (!target) return;
    const isTrough = target.apparatus_id === "pneumatic_trough";
    const isFunnel = target.apparatus_id === "funnel_60mm";
    const funnelBottle = isFunnel && pourFunnelBottleId
      ? get().items.find((i) => i.instance_id === pourFunnelBottleId) : undefined;
    const transferredMl = isTrough
      ? Math.max(0, (target.water_mL ?? 0) - pourStartVolumeMl)
      : isFunnel
        ? Math.max(0, (funnelBottle?.volume_mL ?? pourStartVolumeMl) - pourStartVolumeMl)
        : Math.max(0, target.volume_mL - pourStartVolumeMl);
    // 水槽没有化学组成，不进求解器；瓶装水也只是「装进槽里」。
    // 过滤时求解的是**滤液所在的瓶子**——漏斗里没有溶液。
    if (isFunnel) {
      if (funnelBottle) await solveContainer(funnelBottle.instance_id);
      await get().reportOp("pour", {
        source_instance_id: pourSourceId, target_instance_id: pourTargetId,
        payload: {
          transferred_volume_L: transferredMl / 1000,
          through_filter: true,
          cake_g: target.filter?.cake_g ?? 0,
          pore_um: get().apparatus.find((a) => a.apparatus_id === "filter_paper_90mm")
            ?.physics?.filter_pore_um ?? null,
        },
      });
      set({ selectedId: funnelBottle?.instance_id ?? pourTargetId });
      pourFunnelBottleId = null;
      return;
    }
    if (!isTrough && target.contents.length > 0) await solveContainer(pourTargetId);
    const pourState = get();
    set({
      items: pourState.items.map((it) => {
        if (it.instance_id !== pourTargetId) return it;
        const next = ensureDryState(it, pourState.solids);
        return ensureDecomposition(next, pourState.solids, pourState.decompositionRules);
      }),
      selectedId: pourTargetId,
    });
    await get().reportOp("pour", {
      source_instance_id: pourSourceId, target_instance_id: pourTargetId,
      // 记录实际转移量（目标当前体积 − 倾倒前体积），不是目标总量
      payload: { transferred_volume_L: transferredMl / 1000 },
    });
  },

  // ── spec-010：舀取 / 加入 / 溶解 ───────────────────────────────────────────
  tareBalance: (balanceId) => {
    const { items, solids } = get();
    const balance = items.find((i) => i.instance_id === balanceId);
    if (!balance) return;
    const pan = onPanOf(balance, items);
    const load = pan.reduce((sum, it) => sum + itemLoadMassG(it, solids), 0);
    set({
      items: items.map((it) => it.instance_id === balanceId
        ? {
          ...it, tare_g: load,
          // 只在托盘上恰好一只容器时绑定它：多只容器时 tare 记的是总和，
          // 若仍绑第一只，读数会变成「A − (A+B)」，负数被夹成 0，加东西也不涨。
          tare_container_id: pan.length === 1 ? pan[0]!.instance_id : undefined,
        }
        : it),
    });
    // 去皮是称量动作的一部分：把皮重记进事件流，事后能复算"读数 = 毛重 − 皮重"
    void get().reportOp("weigh", {
      target_instance_id: balanceId,
      payload: { tare_g: load, mass_g: Math.max(0, load) },
    });
  },

  /** 019 分析天平称量：读数按分度量化、含热坩埚气流漂移；连续两次差 <0.3 mg 即恒重。 */
  weighSample: (itemId, balanceId) => {
    const st = get();
    const balance = st.items.find((i) => i.instance_id === balanceId);
    const item = st.items.find((i) => i.instance_id === itemId);
    if (!balance || !item || isBroken(item)) return null;
    const bAp = st.apparatus.find((a) => a.apparatus_id === balance.apparatus_id);
    if (!isAnalyticalBalance(bAp)) return null;
    if (!onPanOf(balance, st.items).some((p) => p.instance_id === itemId)) return null;
    const { reading_g, resolution_g } = balanceReadingOf(balance, st.items, st.solids);
    if (reading_g == null) {
      set({ error: `超分析天平量程（${bAp?.physics?.capacity_g ?? 200} g）` });
      return null;
    }
    const weighing = Number(reading_g.toFixed(4));
    set({
      items: st.items.map((it) => {
        if (it.instance_id === itemId && it.dry_state) {
          const weighings_g = [...it.dry_state.weighings_g, weighing].slice(-10);
          return {
            ...it,
            dry_state: {
              ...it.dry_state,
              weighings_g,
              constant_weight: constantWeightReached(weighings_g),
            },
          };
        }
        return it.instance_id === balanceId ? { ...it, tare_g: it.tare_g } : it;
      }),
      error: null,
    });
    void get().reportOp("weigh", {
      target_instance_id: balanceId,
      payload: { mass_g: weighing, resolution_g, item_id: itemId,
        ...(item.dry_state ? { constant_weight: item.dry_state.constant_weight } : {}) },
    });
    return weighing;
  },

  /** 019 分析天平防风罩：不关罩时热对流漂移可见。 */
  toggleDraftShield: (balanceId) => set((s) => ({
    items: s.items.map((it) => it.instance_id === balanceId
      ? { ...it, draft_shield_open: !it.draft_shield_open } : it),
  })),

  /** 019 放入干燥器：低水汽分压冷却并继续失水；热坩埚直接入内按热震损坏器壁（不阻止）。 */
  placeInDesiccator: (itemId, desiccatorId) => {
    const st = get();
    const item = st.items.find((i) => i.instance_id === itemId);
    const des = st.items.find((i) => i.instance_id === desiccatorId);
    if (!item || !des || isBroken(item)) return;
    const desAp = st.apparatus.find((a) => a.apparatus_id === des.apparatus_id);
    if (!isDesiccator(desAp)) return;
    const dT = Math.abs(item.temperature_K - ENV_TEMPERATURE_K);
    const limit = desAp?.physics?.thermal_shock_limit_K ?? 60;
    const thermalShock = dT > limit;
    const nextItems = st.items.map((it) => {
      if (it.instance_id === itemId) {
        return {
          ...it, x_mm: des.x_mm, z_mm: des.z_mm,
          dry_state: {
            removable_water_g: it.dry_state?.removable_water_g ?? removableWaterOf(it, st.solids),
            weighings_g: it.dry_state?.weighings_g ?? [],
            constant_weight: it.dry_state?.constant_weight ?? false,
            in_desiccator: true, desiccator_id: desiccatorId,
          },
        };
      }
      if (it.instance_id === desiccatorId) {
        // 放入坩埚必须先滑开磨口盖；之后玩家可滑合密封，忘记滑合则硅胶被环境加湿
        return {
          ...it, desiccator_lid_open: true,
          ...(thermalShock ? { damage: Math.min(1, (it.damage ?? 0) + 0.5), status: "cracked" as const } : {}),
        };
      }
      return it;
    });
    set({
      items: reconcileContainment(nextItems, st.apparatus, containmentGeometryOf(st.apparatus)) as BenchItem[],
      error: thermalShock ? `热坩埚（${Math.round(item.temperature_K - 273.15)} ℃）直接入干燥器：温差 ${Math.round(dT)} K 超过器壁热震上限 ${limit} K，干燥器开裂` : null,
    });
    void get().reportOp("desiccate", {
      source_instance_id: itemId, target_instance_id: desiccatorId,
      payload: { thermal_shock: thermalShock, delta_T_K: dT },
    });
  },

  /** 019 装入马弗炉：炉膛供热由 Stefan–Boltzmann 辐射 + 空气对流派生；热震依然真实可见。 */
  loadFurnace: (itemId, furnaceId) => {
    const st = get();
    const item = st.items.find((i) => i.instance_id === itemId);
    const furnace = st.items.find((i) => i.instance_id === furnaceId);
    if (!item || !furnace || isBroken(item)) return;
    const fAp = st.apparatus.find((a) => a.apparatus_id === furnace.apparatus_id);
    if (!isMuffleFurnace(fAp)) return;
    const itemAp = st.apparatus.find((a) => a.apparatus_id === item.apparatus_id);
    const shockLimit = itemAp?.physics?.thermal_shock_limit_K ?? Infinity;
    const furnaceT = furnace.furnace_temperature_K ?? ENV_TEMPERATURE_K;
    const thermalShock = Math.abs(furnaceT - item.temperature_K) > shockLimit;
    const nextItems = st.items.map((it) => {
      if (it.instance_id === itemId) {
        return {
          ...it, x_mm: furnace.x_mm, z_mm: furnace.z_mm,
          furnace_of: { furnace_id: furnaceId, at_ms: Date.now() },
          ...(thermalShock ? { damage: Math.min(1, (it.damage ?? 0) + 0.6), status: "cracked" as const } : {}),
        };
      }
      // 装取必须打开铰链门；灼烧阶段玩家须关门保温，否则炉口辐射+对流散热使炉温上不去
      if (it.instance_id === furnaceId) return { ...it, furnace_door_open: true };
      return it;
    });
    set({
      items: reconcileContainment(nextItems, st.apparatus, containmentGeometryOf(st.apparatus)) as BenchItem[],
      error: thermalShock ? `红热炉膛（${Math.round(furnaceT - 273.15)} ℃）中骤然放入冷坩埚：温差超过 ${shockLimit} K 热震上限，坩埚开裂` : null,
    });
    void get().reportOp("furnace_load", {
      source_instance_id: itemId, target_instance_id: furnaceId,
      payload: { furnace_temperature_K: furnaceT, thermal_shock: thermalShock },
    });
  },

  /** 坩埚盖三档循环：开 → 留缝 → 闭，缝隙宽度由器材卡派生并进入气体交换账。 */
  cycleCrucibleLid: (itemId) => {
    const st = get();
    const item = st.items.find((i) => i.instance_id === itemId);
    if (!item || isBroken(item)) return;
    const ap = st.apparatus.find((a) => a.apparatus_id === item.apparatus_id);
    if (!isCrucible(ap)) return;
    const order: LidState[] = ["open", "ajar", "closed"];
    const next = order[(order.indexOf(item.crucible_lid_state ?? "open") + 1) % order.length]!;
    const gap_mm = lidGapMmOf(next, ap?.physics?.lid);
    set({
      items: st.items.map((it) => it.instance_id === itemId
        ? { ...it, crucible_lid_state: next, crucible_lid_gap_mm: gap_mm } : it),
    });
    void get().reportOp("crucible_lid", {
      target_instance_id: itemId, payload: { state: next, gap_mm },
    });
  },

  /** 干燥器滑盖开合：滑开时水汽分压向环境 RH 混合，硅胶被环境加湿。 */
  toggleDesiccatorLid: (desiccatorId) => {
    const st = get();
    const des = st.items.find((i) => i.instance_id === desiccatorId);
    if (!des) return;
    const ap = st.apparatus.find((a) => a.apparatus_id === des.apparatus_id);
    if (!isDesiccator(ap)) return;
    const open = !des.desiccator_lid_open;
    set({ items: st.items.map((it) => it.instance_id === desiccatorId
      ? { ...it, desiccator_lid_open: open } : it) });
    void get().reportOp("desiccator_lid", {
      target_instance_id: desiccatorId, payload: { open },
    });
  },

  /** 马弗炉铰链门开合：开门时炉口辐射与对流散热进入能量账。 */
  toggleFurnaceDoor: (furnaceId) => {
    const st = get();
    const f = st.items.find((i) => i.instance_id === furnaceId);
    if (!f) return;
    const ap = st.apparatus.find((a) => a.apparatus_id === f.apparatus_id);
    if (!isMuffleFurnace(ap)) return;
    const open = !f.furnace_door_open;
    set({ items: st.items.map((it) => it.instance_id === furnaceId
      ? { ...it, furnace_door_open: open } : it) });
    void get().reportOp("furnace_door", {
      target_instance_id: furnaceId, payload: { open },
    });
  },

  /** 试剂瓶塞拔开/盖回：敞口时按 Antoine 蒸气压蒸发/吸湿，盖回后停止。 */
  toggleBottleCap: (bottleId) => {
    const st = get();
    const b = st.items.find((i) => i.instance_id === bottleId);
    if (!b || b.kind !== "reagent_bottle") return;
    const open = !b.cap_open;
    set({ items: st.items.map((it) => it.instance_id === bottleId
      ? { ...it, cap_open: open } : it) });
    void get().reportOp("bottle_cap", {
      target_instance_id: bottleId, payload: { open },
    });
  },

  /** 坩埚钳夹取/松开：夹具可选使用，不阻断徒手操作。 */
  toggleTongsGrip: (tongsId, itemId) => {
    const st = get();
    const tongs = st.items.find((i) => i.instance_id === tongsId);
    if (!tongs || tongs.apparatus_id !== "crucible_tongs") return;
    const grip = itemId && itemId !== tongs.tongs_of ? itemId : undefined;
    if (grip && !st.items.some((i) => i.instance_id === grip && !isBroken(i))) return;
    set({ items: st.items.map((it) => it.instance_id === tongsId
      ? { ...it, tongs_of: grip } : it) });
    void get().reportOp("tongs_grip", {
      source_instance_id: tongsId, target_instance_id: grip ?? tongs.tongs_of,
      payload: { gripping: Boolean(grip) },
    });
  },

  scoopSolid: async (jarId, fillRatio) => {
    const { items, apparatus } = get();
    // 非法填充率不许参与质量计算：NaN 会一路穿过 clamp，`Math.min(NaN, jarMass)`
    // 仍是 NaN，罐内质量被写成 0——一个坏入参凭空蒸发整罐固体（011 复审 P1-24）。
    if (!Number.isFinite(fillRatio)) return 0;
    const jar = items.find((i) => i.instance_id === jarId);
    if (!jar) return 0;
    // 舀取顺序：先刮杯底晶体，再舀投料粉末。真实操作就是这个顺序——杯底那层晶体
    // 是看得见的、要单独取出来观察的，而勺头一次只装一样东西。
    const crystal = jar.solids.find((s) => s.origin === "crystal" && s.mass_g > 1e-9);
    const entry = crystal ?? jar.solids.find((s) => s.mass_g > 1e-9);
    if (!entry) return 0;
    const spec = get().solids.find((s) => s.compound_id === entry.compound_id);
    if (!spec) return 0;
    const spoon = apparatus.find((a) => a.apparatus_id === "spatula");
    const spoonVolume = spoon?.physics?.spoon_volume_mL ?? 0.2;
    // 勺取质量 = 堆密度 × 勺容 × 填充率；填充率由按住时长蓄积（手势产生，非随机）
    const want = spoonMassG(fillRatio, spoonVolume, spec.bulk_density_g_ml);
    const taken = Math.min(want, entry.mass_g);
    if (taken <= 1e-9) return 0;
    const left = entry.mass_g - taken;
    set({
      items: items.map((it) => it.instance_id === jarId
        ? { ...it, solids: it.solids
            .map((s) => (s === entry ? { ...s, mass_g: left } : s))
            .filter((s) => s.mass_g > 1e-9) }
        : it),
      // 整条 spread 带走 origin/d50_mm/no_melt/anhydrous：晶体舀到表面皿上仍要按晶习、
      // 按真实粒度渲染。只留 compound_id + mass，等于把晶体降级成试剂粉末——表现层
      // 读不到真相，只能猜一个形状，那就不再是「同一批晶体换了个地方」。
      heldSolid: { ...entry, mass_g: taken },
      selectedId: jarId,
      error: null,
    });
    return taken;
  },

  depositHeldSolid: async (targetId) => {
    const { heldSolid, items } = get();
    if (!heldSolid) return;
    const target = items.find((i) => i.instance_id === targetId);
    if (!target || target.kind === "heater" || target.kind === "solid_jar") return;
    const merged = [...target.solids];
    // 按（物质 + 来源）配对：晶体与同名投料粉末是两种固相，混成一条就把 origin 丢了，
    // 杯底那堆晶体会被当成「还有粉末没溶」，沉降账与渲染一起错。
    const originOf = (s: { origin?: "reagent" | "crystal" }): "reagent" | "crystal" =>
      s.origin ?? "reagent";
    const wantOrigin = originOf(heldSolid);
    const same = merged.find((s) => s.compound_id === heldSolid.compound_id
      && originOf(s) === wantOrigin);
    if (same) same.mass_g += heldSolid.mass_g;
    else merged.push({ ...heldSolid });
    // 投料账入账（016，D-016-14）：称了多少就记多少，折无水物（水合物的结晶水不算盐）。
    // 收率的分母从这里来——不是从「当前溶液浓度」倒推，否则分子分母同源、实现错了也恒成立。
    const spec = get().solids.find((x) => x.compound_id === heldSolid.compound_id);
    const anhy = spec
      ? heldSolid.mass_g * (molarMassAnhydrous(spec) / Math.max(1e-6, spec.molar_mass_g_mol))
      : heldSolid.mass_g;
    const state = get();
    set({
      items: items.map((it) => {
        if (it.instance_id !== targetId) return it;
        let next: BenchItem = { ...it, solids: merged, charge: accrueCharge(it.charge ?? [], heldSolid.compound_id, anhy) };
        next = ensureDryState(next, state.solids);
        return ensureDecomposition(next, state.solids, state.decompositionRules);
      }),
      heldSolid: null,
      selectedId: targetId,
      error: null,
    });
    // 固体入容器不改溶液组成（还没溶），但「加了什么、加了多少」是操作事实
    await get().reportOp("add_solid", {
      target_instance_id: targetId,
      payload: { mass_g: heldSolid.mass_g, compound_id: heldSolid.compound_id },
    });
  },

  emulsionTick: (dtS) => {
    if (!(dtS > 0)) return;
    const { emulsionById, stirring } = get();
    const ids = Object.keys(emulsionById);
    if (ids.length === 0) return;
    let changed = false;
    const next = { ...emulsionById };
    for (const id of ids) {
      const e = emulsionById[id];
      if (!e) continue;
      const on = stirring?.vesselId === id && Math.abs(stirring.rateRadS) > 0;
      if (on) {
        if (e.mm !== e.h0) { next[id] = { ...e, mm: e.h0 }; changed = true; }
        continue;
      }
      if (!(e.tauS > 0)) { delete next[id]; changed = true; continue; }
      const mm = e.mm * Math.exp(-dtS / e.tauS);
      if (mm < 0.01) { delete next[id]; changed = true; }
      else if (Math.abs(mm - e.mm) > 1e-9) { next[id] = { ...e, mm }; changed = true; }
    }
    if (changed) set({ emulsionById: next });
  },

  dissolveTick: (dtS) => {
    const { items, solids, stirring } = get();
    if (dtS <= 0) return;
    const specs: Record<string, SolidSpec> = {};
    for (const s of solids) specs[s.compound_id] = s;
    const { endpoints, compoundPhysics } = get();
    // 物性一律从卡上取：摩尔质量决定「多少克 = 多少 mol」，密度决定产物占多少体积。
    // 固体试剂缺卡时退回 solids 里的同名字段；两者都没有就不反应（不猜数字）。
    const molarMassOf = (id: string): number | null => {
      const p = compoundPhysics[id];
      if (p?.molar_mass_g_mol && p.molar_mass_g_mol > 0) return p.molar_mass_g_mol;
      return specs[id]?.molar_mass_g_mol ?? null;
    };
    const apparentDensityOf = (id: string): number => {
      const p = compoundPhysics[id];
      return p?.crystal_density_g_ml ?? p?.density_g_ml ?? specs[id]?.crystal_density_g_ml ?? 1;
    };
    let changed = false;
    const heat: Record<string, number> = {};
    /** 本拍新生成的 CO₂：跟着「碳酸盐真正溶进溶液」的摩尔数走 */
    const made = new Map<string, number>();
    /** 本拍新生成的 H₂（活泼金属 + 水）：计量终态直接给，不经过溶解模型 */
    const madeH2 = new Map<string, number>();
    const nowMs = performance.now();
    // 上一拍玻璃棒刮壁命中的容器（见 dragTo 的刮壁判据）：本拍消费一次即清空。
    const scratches = new Set(scratchPending);
    scratchPending.clear();
    const next = items.map((it) => {
      // 加热器与固体试剂瓶不参与固液平衡；破瓶不参与任何化学。
      // 注意：**不再以「有没有未溶固体」为门槛**——澄清的过饱和液同样要判成核，
      // 否则介稳区、晶种、刮壁这一整套真实体验永远不会发生（016 根因之一）。
      if (it.kind === "heater" || it.kind === "solid_jar") return it;
      if (isBroken(it)) return it;
      if (it.volume_mL <= 0.05) {
        // 干堆（表面皿/蒸发皿上的晶体）没有液体，溶解与成核都无从谈起，但**固相形态仍然存在**：
        // 粒度、晶习、全部落底这三件事与有没有母液无关。若在此直接返回，`solidForm` 永远
        // 是 undefined——渲染层读不到真相，只能把「一堆晶体」画成默认形状，物理层就断了一截。
        const sfDry = solidFormStep(it, specs, dtS, { stirRateRadS: 0, levelHeightMm: 0 });
        if (solidFormChanged(it.solidForm, sfDry)) {
          changed = true;
          return { ...it, solidForm: sfDry };
        }
        return it;
      }

      // ── 活泼金属 + 水：计量终态 ──────────────────────────────────────────
      // 钠/钾在水里不是「溶解」，是不可逆反应：金属被吃掉、碱进溶液、氢气冒出来、
      // 放热把水温顶上去。这一支走 endpoint（卡上精确计量 + 定性现象），
      // 与下面的「固 ⇌ 溶」平衡模型并列，谁也不冒充谁。
      let cur = it;
      for (const rule of endpoints) {
        if (cur.solids.length === 0) break;
        const res = metalReactionStep({
          contents: cur.contents, solids: cur.solids, volume_mL: cur.volume_mL,
          endpoint: rule.endpoint, molarMassOf, apparentDensityOf,
          waterG: waterMassG(cur.contents, specs), dtS,
        });
        if (!res || !(res.extent > 0)) continue;
        changed = true;
        cur = { ...cur, contents: res.contents, solids: res.solids, volume_mL: res.volume_mL };
        if (res.gasMol > 0) {
          madeH2.set(it.instance_id, (madeH2.get(it.instance_id) ?? 0) + res.gasMol);
          // 焰色只在卡的 emission.elements 有谱线时才点：颜色由发射谱线算，卡上的词只作文案
          const color = flameColorOf(rule.endpoint.emission?.elements, get().flameColors);
          if (color) {
            const flowMlS = (res.gasMol * 0.0245 * 1e6) / Math.max(0.02, dtS);
            // 产气越快，焰越旺；封顶 1。反应一停（没有新气）焰在 1.2 s 内收掉。
            metalFlame.set(it.instance_id, {
              color, intensity: Math.max(0.15, Math.min(1, flowMlS / 120)), until: nowMs + 1200,
            });
          }
        }
        if (Math.abs(res.heat_J) > 1e-9) {
          heat[it.instance_id] = (heat[it.instance_id] ?? 0) + res.heat_J;
        }
      }
      // ── 熔化（016）──────────────────────────────────────────────────────
      // 不在这里熔：熔化是**热账的结果**，由 tickHeat 把 phases 交给求解器，
      // 求解器在相变点上钉住温度、灌满潜热，再把 `transforms` 回给
      // `applyMeltTransforms()` 落地。前端再按 dm/dt = h·A·ΔT/L 熔一次
      // 会与潜热平台双重计数，且那个 h 是拍出来的（D-016-12）。

      const rate = stirring?.vesselId === it.instance_id ? stirring.rateRadS : 0;
      const out = dissolveStep(cur, specs, dtS, rate, capacityOf(it));
      if (out.dissolved_g > 0) {
        changed = true;
        if (Math.abs(out.heat_J) > 1e-9) heat[it.instance_id] = (heat[it.instance_id] ?? 0) + out.heat_J;
      }
      // 碳酸盐溶进酸里 → 立即按 1:1 放 CO₂（CO₃²⁻ + 2H⁺ → CO₂↑ + H₂O）。
      // 速率由 Noyes–Whitney 的溶解速率给，不另造一个「产气速率常数」；
      // 总量由酸当量封顶（酸不够时再多的碳酸钠也变不出气）。
      if (out.dissolved_g > 0 && cur.contents.some((c) => isAcid(c.compound_id))) {
        let mol = 0;
        for (const before of cur.solids) {
          if (!isCarbonate(before.compound_id)) continue;
          const after = out.solids.find((x) => x.compound_id === before.compound_id);
          const dm = before.mass_g - (after?.mass_g ?? 0);
          if (dm <= 0) continue;
          const spec = specs[before.compound_id];
          if (spec?.molar_mass_g_mol) mol += dm / spec.molar_mass_g_mol;
        }
        if (mol > 0) {
          let budget = acidBudget.get(it.instance_id);
          if (!budget) {
            budget = { mol: acidCapacityMol(it) };
            acidBudget.set(it.instance_id, budget);
          }
          const dMol = Math.min(mol, budget.mol);
          budget.mol -= dMol;
          if (dMol > 0) made.set(it.instance_id, (made.get(it.instance_id) ?? 0) + dMol);
        }
      }
      const dissolved: BenchItem = out.dissolved_g > 0
        ? { ...cur, contents: out.contents, solids: out.solids, volume_mL: out.volume_mL }
        : cur;

      // ── 成核与生长（016）────────────────────────────────────────────────
      // 过饱和 → 介稳（σ<σ* 永不成核）/ 均质成核（累计到诱导期）/ 引晶（同种固体）/
      // 刮壁（棒沿内壁移动）→ 有限速率生长。全部确定性，不掷骰。
      const cry = crystallizationStep(dissolved, specs, dtS, {
        scratch: scratches.has(it.instance_id),
        stirRateRadS: rate,
      });
      const stateChanged = cry.nucleation !== (dissolved.nucleation ?? {});
      const grew = cry.grown_g > 1e-9 || cry.events.length > 0;
      if (grew) {
        changed = true;
        if (Math.abs(cry.heat_J) > 1e-9) heat[it.instance_id] = (heat[it.instance_id] ?? 0) + cry.heat_J;
        for (const ev of cry.events) {
          crystalBurst.set(it.instance_id, {
            compound_id: ev.compound_id, channel: ev.channel, at: nowMs,
          });
          if (ev.channel !== "seed") {
            void get().reportOp("crystallize", {
              target_instance_id: it.instance_id,
              payload: {
                compound_id: ev.compound_id,
                channel: ev.channel,
                sigma: Math.round(ev.sigma * 1000) / 1000,
              },
            });
          }
        }
      }
      const afterCry: BenchItem = grew
        ? {
          ...dissolved, contents: cry.contents, solids: cry.solids,
          volume_mL: cry.volume_mL, nucleation: cry.nucleation,
        }
        : stateChanged ? { ...dissolved, nucleation: cry.nucleation } : dissolved;

      // ── 固相形态（016 补章）：Stokes 沉降 + 搅拌再悬浮 + φ/凝胶 ────────────
      // 每拍按真实 dt 积分悬浮/沉降；纯派生量，不进质量账。液柱高取求解同一口径
      // （`pathMmOf`），所以半满的杯子沉降更慢是几何后果，不是另一套参数。
      const sf = solidFormStep(afterCry, specs, dtS, {
        stirRateRadS: rate, levelHeightMm: pathMmOf(afterCry),
      });
      if (solidFormChanged(it.solidForm, sf)) changed = true;
      const outItem: BenchItem = it.solidForm === sf ? afterCry : { ...afterCry, solidForm: sf };
      return outItem === it ? it : outItem;
    });
    if (changed) {
      set({
        items: next,
        // 溶解热交给求解器记账（它持有比热与水质量），前端只搬运焦耳数
        pendingHeatJ: { ...get().pendingHeatJ, ...heat },
      });
    }
    if (made.size || madeH2.size) {
      for (const id of new Set([...made.keys(), ...madeH2.keys()])) {
        const co2 = made.get(id) ?? 0;
        const h2 = madeH2.get(id) ?? 0;
        addPendingGas(id, { co2, h2 });
        // 液面上的气泡强度：体积流率 → 可数气泡频率（与检漏同一个换算式）
        const flowMlS = ((co2 + h2) * 0.0245 * 1e6) / Math.max(0.05, dtS);
        reactionBubble.set(id, Math.max(1, bubbleRatePerS(flowMlS / 1e6)));
        reactionBubbleAt.set(id, nowMs);
      }
    }

    // ── 陈化（014）：Ostwald 熟化 + 光敏变色 ────────────────────────────────
    // 与溶解共用同一只 250 ms 时钟：熟化是「小颗粒溶解、大颗粒长大」的净效果，
    // 只改 d50（沉降变快、滤饼比阻变小）与显示色；mol 不动，质量守恒。
    // 没有沉淀的容器在 agePrecipitates 首行就返回同一引用，零分配。
    const pSpecs: Record<string, PrecipitateSpec> = {};
    for (const sp of get().precipitateSpecs) pSpecs[sp.compound_id] = sp;
    if (Object.keys(pSpecs).length > 0) {
      let aged: typeof items | null = null;
      for (let i = 0; i < items.length; i += 1) {
        const it = items[i]!;
        const nextP = agePrecipitates(it.precipitates, dtS, it.temperature_K, pSpecs);
        if (nextP && nextP !== it.precipitates) {
          if (!aged) aged = items.slice();
          aged[i] = { ...it, precipitates: nextP };
        }
      }
      if (aged) set({ items: aged });
    }
  },

  // ── spec-010：逐滴（两步先吸后滴） ─────────────────────────────────────────
  dropperStart: (toolId) => {
    const { items, apparatus } = get();
    const tool = items.find((i) => i.instance_id === toolId);
    if (!tool || tool.apparatus_id !== "dropper") return;
    const host = hostVesselOf(tool, items);
    if (!host) {
      set({ error: "滴管要对准容器口：空管吸液，管里有液则滴出" });
      return;
    }
    // 一步只做一件事：管里有液就是滴、空管就是吸。**不设模式开关**——
    // 长按不会从吸切到滴，避免"吸到一半又开始往外滴"这种现实中不会发生的动作。
    const mode: "suck" | "drop" = tool.volume_mL > 1e-6 ? "drop" : "suck";
    const card = apparatus.find((a) => a.apparatus_id === "dropper");
    const rho = host.solution_density_g_ml ?? WATER_DENSITY_G_ML;
    const vDrop = tateDropVolumeMl(
      card?.physics?.tip_outer_mm ?? 1.2, SURFACE_TENSION_WATER_N_M, rho,
    );
    // 吸液时管尖没入液面；滴液时悬在杯口不沾液面。接触液面即沾走一份残液（物料守恒），
    // 下一次滴出/吸液时随管内液体带出（交叉污染）。
    const residualMl = get().physicsConstants?.dropper_rinse_residual_mL?.value ?? 0.02;
    const liquidSurfaceY = supportYOf(host, items) + levelForVolume(shapeOf(host), host.volume_mL);
    const touchedLiquid = mode === "suck"
      || toolBaseYOf(tool, items) <= liquidSurfaceY + 1;
    if (touchedLiquid && host.volume_mL > residualMl && host.contents.length > 0) {
      const slice = splitAliquot(host.contents, host.volume_mL, residualMl);
      set({
        items: items.map((it) => it.instance_id === host.instance_id
          ? { ...it, volume_mL: Math.max(0, it.volume_mL - slice.movedL), contents: slice.kept }
          : it.instance_id === toolId
            ? { ...it, dropper_contamination: { volume_mL: slice.movedL, contents: slice.moved } }
            : it),
      });
    }
    set({
      dropperHold: {
        toolId, mode, squeeze_mL: 0, drops: 0, dropVolumeMl: vDrop,
        hostId: host.instance_id, startedAtMs: Date.now(),
      },
      selectedId: toolId, error: null,
    });
  },

  dropperTick: (dtS) => {
    const hold = get().dropperHold;
    if (!hold || dtS <= 0) return;
    const { items, apparatus } = get();
    const tool = items.find((i) => i.instance_id === hold.toolId);
    const host = items.find((i) => i.instance_id === hold.hostId);
    if (!tool || !host) { set({ dropperHold: null }); return; }
    const card = apparatus.find((a) => a.apparatus_id === "dropper");
    const capacity = card?.capacity_mL ?? 2;

    if (hold.mode === "suck") {
      if (host.volume_mL <= 1e-6 || host.contents.length === 0) {
        set({ error: "瓶里没有液体可吸" });
        return;
      }
      // 吸液速率 = 容量 / 充盈时长（手感参数）：管子容积决定吸多快，不按"秒数给体积"
      const rate = capacity / DROPPER_FILL_S;
      const take = Math.min(rate * dtS, capacity - tool.volume_mL, host.volume_mL);
      if (take <= 1e-9) return;
      const { kept, moved, movedL } = splitAliquot(host.contents, host.volume_mL, take);
      // 管壁残液/胶头沾液随下一次吸液进入管内：交叉污染进物料账，不凭空消失
      const contam = tool.dropper_contamination;
      const carryMl = contam && contam.contents.length > 0
        ? Math.min(contam.volume_mL, Math.max(0, capacity - tool.volume_mL - take))
        : 0;
      const carry = carryMl > 1e-9 && contam
        ? splitAliquot(contam.contents, contam.volume_mL, carryMl) : null;
      const carryLeft = carry && contam
        ? (contam.volume_mL - carry.movedL > 1e-9
          ? { volume_mL: contam.volume_mL - carry.movedL, contents: carry.kept } : undefined)
        : contam;
      set({
        items: items.map((it) => {
          if (it.instance_id === tool.instance_id) {
            return {
              ...it,
              volume_mL: it.volume_mL + movedL + (carry?.movedL ?? 0),
              contents: mergeContents(
                mergeContents(it.contents, moved, get().compoundPhysics),
                carry?.moved ?? [], get().compoundPhysics),
              dropper_contamination: carryLeft,
              // 密度随液体走：同一支滴管先吸水再吸饱和盐水，滴体积会变（Tate 定律里 ρ 在分母）
              solution_density_g_ml: host.solution_density_g_ml ?? WATER_DENSITY_G_ML,
            };
          }
          if (it.instance_id === host.instance_id) {
            const left = Math.max(0, it.volume_mL - movedL);
            return { ...it, volume_mL: left, contents: left > 1e-3 ? kept : [] };
          }
          return it;
        }),
        error: null,
      });
      return;
    }

    // ── 滴：挤出空气 → 攒够一滴的体积就落一滴 ──
    const room = Math.max(0, shapeOf(host).capacity_mL - host.volume_mL);
    let squeeze = hold.squeeze_mL + DROPPER_DISPLACEMENT_ML_PER_S * dtS;
    let drops = hold.drops;
    let toolVolume = tool.volume_mL;
    let toolContents = tool.contents;
    let hostVolume = host.volume_mL;
    let hostContents = host.contents;
    let emitted = 0;
    while (squeeze >= hold.dropVolumeMl && toolVolume > 1e-6 && room - emitted >= hold.dropVolumeMl) {
      squeeze -= hold.dropVolumeMl;
      // 一滴 = 从管内等分取走 V_drop：溶质与体积一起走，进容器的浓度与管内一致
      const split = splitAliquot(toolContents, toolVolume, hold.dropVolumeMl);
      toolContents = split.kept;
      toolVolume = Math.max(0, toolVolume - split.movedL);
      hostContents = mergeContents(hostContents, split.moved, get().compoundPhysics);
      hostVolume += split.movedL;
      emitted += split.movedL;
      drops += 1;
    }
    if (emitted <= 1e-9) {
      if (room < hold.dropVolumeMl) set({ error: "目标容器已满：滴不进去了" });
      else if (squeeze !== hold.squeeze_mL) set({ dropperHold: { ...hold, squeeze_mL: squeeze } });
      return;
    }
    set({
      items: items.map((it) => {
        if (it.instance_id === tool.instance_id) {
          return { ...it, volume_mL: toolVolume, contents: toolVolume > 1e-3 ? toolContents : [] };
        }
        if (it.instance_id === host.instance_id) {
          return { ...it, volume_mL: hostVolume, contents: hostContents };
        }
        return it;
      }),
      dropperHold: { ...hold, squeeze_mL: squeeze, drops },
      error: null,
    });
  },

  dropperEnd: async () => {
    const hold = get().dropperHold;
    set({ dropperHold: null });
    if (!hold) return;
    // 滴完管壁挂液按事实层残液量留作下一次交叉污染（物料账守恒）
    if (hold.mode === "drop") {
      const residualMl = get().physicsConstants?.dropper_rinse_residual_mL?.value ?? 0.02;
      const tool = get().items.find((i) => i.instance_id === hold.toolId);
      if (tool && tool.volume_mL > residualMl && tool.contents.length > 0) {
        const slice = splitAliquot(tool.contents, tool.volume_mL, residualMl);
        set((s) => ({ items: s.items.map((it) => it.instance_id === tool.instance_id
          ? { ...it, volume_mL: Math.max(0, it.volume_mL - slice.movedL), contents: slice.kept,
              dropper_contamination: { volume_mL: slice.movedL, contents: slice.moved } }
          : it) }));
      }
    }
    if (hold.mode !== "drop" || hold.drops <= 0 || !hold.hostId) return;
    // 一次按压 = 一条 dose 事件：滴数与单滴体积都入账，累计体积可被外部复算
    await get().reportOp("dose", {
      target_instance_id: hold.hostId,
      payload: {
        drop_count: hold.drops,
        drop_volume_L: hold.dropVolumeMl / 1000,
        duration_ms: Math.max(0, Date.now() - hold.startedAtMs),
      },
    });
    await solveContainer(hold.hostId);
    set({ selectedId: hold.hostId });
  },

  settleDissolutionHeat: async (vesselId) => {
    const q = get().pendingHeatJ[vesselId] ?? 0;
    if (Math.abs(q) < 0.5) return; // 半焦耳以下不惊动求解器
    const vessel = get().items.find((i) => i.instance_id === vesselId);
    if (!vessel || vessel.contents.length === 0) return;
    // 先清零再请求：请求失败也不重放，否则同一笔热量会被反复计入
    set((s) => ({ pendingHeatJ: { ...s.pendingHeatJ, [vesselId]: 0 } }));
    // 请求在途期间溶液组成可能已经变了（溶解还在推进、玩家又倒了一股）。
    // 拿**数组引用**当版本号：dissolveStep/addMoles 每次都换新数组，
    // 因此引用不变 ⇔ 这份 concentrated_substances 仍是当前组成。
    // 不做这个判定，回来的是「发出请求那一刻」的旧组成，会把刚溶掉的盐写没
    // （实测：0.66/1.76/3.52 g 三杯，第三杯的 Cu²⁺ 被回写成 1.21 mM）。
    const sentContents = vessel.contents;
    try {
      const shape = shapeOf(vessel);
      const baseR = shape.kind === "box" ? shape.width_mm / 2 - shape.wall_mm : shape.width_mm / 2 - 1.5;
      const contactMm2 = Math.min(Math.PI * baseR * baseR, Math.PI * 36 * 36);
      const res = await fetch("/api/v1/bench/thermal", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          container_id: vesselId, substances: vessel.contents,
          temperature_K: vessel.temperature_K, power_W: 0, dt_s: 0.25,
          exposed_area_m2: contactMm2 * 1e-6, env_temperature_K: ENV_TEMPERATURE_K,
          pressure_mmHg: 760, extra_heat_J: -q, timestamp_ms: Date.now(),
          // 015：热结算顺带重算颜色，光程必须跟着当前液层走
          path_mm: pathMmOf(vessel),
        }),
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) throw new Error(`热演化 HTTP ${res.status}`);
      const d = await res.json() as {
        temperature_K: number; volume_mL: number; concentrated_substances: BenchItem["contents"];
        speciation: SolutionSpeciation; directives: PhenomenonDirective[];
      };
      if (!Number.isFinite(d.temperature_K)) throw new Error("热演化返回缺少 temperature_K");
      const panel = fromSpeciation(d.speciation);
      panel.phenomena = d.directives;
      syncEmulsionFromDirectives(vesselId, d.directives, false);
      set((s) => {
        const cur = s.items.find((it) => it.instance_id === vesselId);
        // 组成已变：温度照收（那笔热是真实发生过的），但组成与现象作废——
        // 旧解只描述「过去的这一杯」，写回去就是静默丢料。随后补一次正常求解。
        const fresh = cur?.contents === sentContents;
        if (!fresh) {
          return {
            items: s.items.map((it) => it.instance_id === vesselId
              ? { ...it, temperature_K: d.temperature_K } : it),
          };
        }
        return {
          items: s.items.map((it) => it.instance_id === vesselId
            ? { ...it, temperature_K: d.temperature_K,
              contents: Array.isArray(d.concentrated_substances) ? d.concentrated_substances : it.contents }
            : it),
          panelByContainer: { ...s.panelByContainer, [vesselId]: panel },
          speciationById: { ...s.speciationById, [vesselId]: d.speciation },
          selectedPanel: s.selectedId === vesselId ? panel : s.selectedPanel,
        };
      });
      if (get().items.find((it) => it.instance_id === vesselId)?.contents !== sentContents) {
        void solveContainer(vesselId);
      }
    } catch {
      // 热量结算失败不阻塞台面：把焦耳数记回去，下一轮再试
      set((s) => ({ pendingHeatJ: { ...s.pendingHeatJ, [vesselId]: (s.pendingHeatJ[vesselId] ?? 0) + q } }));
    }
  },

  takeSnapshot: async () => {
    const st = get();
    set({ snapshotBusy: true, error: null });
    try {
      const containers = st.items
        // 空器具（天平/温度计/空滴管）不是容器内容物，不进快照；
        // 滴管吸了液就是台面上真实存在的 1 mL 溶液，必须入账，否则总量对不上
        .filter((i) => i.kind !== "heater"
          && (i.kind !== "tool" || i.volume_mL > 1e-6 || i.solids.length > 0))
        .map((i) => ({
          instance_id: i.instance_id,
          apparatus_id: i.apparatus_id,
          label: i.label,
          volume_mL: i.volume_mL,
          // 快照的 mass_g 记**内容物**质量（溶液 + 未溶固体），器皿自重属器材规格不进快照；
          // 天平毛重才含器皿，两者口径不同，不能混用同一个数
          mass_g: itemLoadMassG(i, st.solids) - emptyMassOf(i),
          temperature_K: i.temperature_K,
          contents: i.contents,
          solids: i.solids,
          ...(st.speciationById[i.instance_id]
            ? { speciation: st.speciationById[i.instance_id] } : {}),
        }));
      const res = await fetch("/api/v1/bench/snapshot", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          timestamp_ms: Date.now(), operation_count: st.opCount, containers,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`快照 HTTP ${res.status}`);
      const snap = await res.json() as BenchSnapshot;
      set({ snapshot: snap, snapshotBusy: false });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : "快照生成失败", snapshotBusy: false });
    }
  },

  toggleHeat: async (heaterId, vesselId) => {
    // 019：电热浴/马弗炉「通电」是**设备持续态**，不是本生灯点火那种独占模态。
    // 通电后玩家仍必须能拖拽容器入浴、取热坩埚、称量与装炉；只有真正点火才锁输入。
    const isSelfPowered = (id: string) => {
      const it = get().items.find((i) => i.instance_id === id);
      const ap = get().apparatus.find((a) => a.apparatus_id === it?.apparatus_id);
      return Boolean(ap && (isBathApparatus(ap) || isMuffleFurnace(ap)));
    };
    const selfPowered = isSelfPowered(heaterId);
    const powerW = powerOf(heaterId);
    const cur = get().heatings.find((p) => p.heaterId === heaterId && p.vesselId === vesselId);
    if (cur) {
      const next = get().heatings.filter((p) => !(p.heaterId === heaterId && p.vesselId === vesselId));
      const activeFlame = next.find((p) => !isSelfPowered(p.heaterId));
      set((s) => ({
        heatings: next,
        heating: activeFlame ? { ...activeFlame } : null,
        mode: activeFlame ? "heating" : "idle",
        items: s.items.map((it) => it.instance_id === heaterId ? { ...it, lit: false } : it),
      }));
      get().refreshNearby();
      await get().reportOp("extinguish", {
        source_instance_id: heaterId, target_instance_id: vesselId,
        payload: { power_W: powerW, device_powered: selfPowered },
      });
      return;
    }
    const vessel = get().items.find((i) => i.instance_id === vesselId);
    if (isBroken(vessel)) { set({ error: "容器已经碎了：碎玻璃上加热没有意义" }); return; }
    const added = [...get().heatings.filter((p) => p.vesselId !== vesselId), { heaterId, vesselId }];
    set((s) => ({
      heatings: added,
      heating: selfPowered ? s.heating : { heaterId, vesselId },
      mode: selfPowered ? "idle" : "heating",
      nearby: selfPowered ? s.nearby : null,
      selectedId: selfPowered ? s.selectedId : vesselId,
      items: s.items.map((it) => it.instance_id === heaterId ? { ...it, lit: true } : it),
    }));
    if (!selfPowered) await get().reportFocus(vesselId, true);
    get().refreshNearby();
    await get().reportOp("ignite", {
      source_instance_id: heaterId, target_instance_id: vesselId,
      payload: { power_W: powerW, device_powered: selfPowered },
    });
  },

  tickHeat: async (dtS) => {
    // NaN 能穿过 `dtS <= 0`（比较恒为 false），再序列化成 null 发给网关 →
    // 502 → 弹一条假错误。非法步长直接当作「这一拍没有推进」（011 复审 P1-26）。
    if (!Number.isFinite(dtS) || dtS <= 0) return;
    // 需要推进热账的**不只是**点火那一对（016 返修）。
    //
    // 旧实现 `if (heatings.length === 0) return` 把热演化绑死在「有火」上，于是三件事
    // 同时不成立：撤火后杯子永不降温、冰浴不降温（它不是火）、结晶放热看不见（没有火
    // 就不结算 pendingHeatJ）。真实实验室里每个容器都在跟环境换热——撤火自然冷却、
    // 冰浴里被冷水带走、结晶放热让温度回升，这些都不需要火焰。
    //
    // 判据只三条：有内容物、未破、且「需要变温」（偏离环境 > 0.15 K，或欠着一笔热，
    // 或还有能在当前温度附近熔化的固相）。三条都不满足就不发请求，避免空转。
    const itemsNow = get().items;
    const pendingNow = get().pendingHeatJ;
    const appNow = get().apparatus;
    const constants = get().physicsConstants;
    // 固体卡的索引：相变清单与封顶都要按 compound_id 查熔点/潜热/相图。
    const specMap: Record<string, SolidSpec> = {};
    for (const s of get().solids) specMap[s.compound_id] = s;
    const pairs: { heaterId: string | null; vesselId: string }[] =
      get().heatings
        // 破损容器不再向求解器要热账：容器没了，热演化就结束（4.1 的防御性第二道闸）。
        .filter((p) => !isBroken(itemsNow.find((i) => i.instance_id === p.vesselId)))
        .map((p) => ({ heaterId: p.heaterId, vesselId: p.vesselId }));
    for (const it of itemsNow) {
      if (it.kind === "heater" || isBroken(it)) continue;
      // 019：浴自身与马弗炉炉膛走通用能量账（纯函数层），不混进化学求解器
      if (isBathApparatus(appNow.find((a) => a.apparatus_id === it.apparatus_id))) continue;
      if (it.contents.length === 0 && it.solids.length === 0 && !it.bath_of && !it.furnace_of) continue;
      if (pairs.some((p) => p.vesselId === it.instance_id)) continue;
      // 019：炉膛内载荷只要炉温高于室温就持续与炉膛换热（炉膛辐射+对流走纯函数账）
      const furnaceHost = it.furnace_of
        ? itemsNow.find((f) => f.instance_id === it.furnace_of!.furnace_id) : undefined;
      const inHotFurnace = Boolean(furnaceHost
        && (furnaceHost.furnace_temperature_K ?? ENV_TEMPERATURE_K) > ENV_TEMPERATURE_K + 1);
      const envK = envTemperatureKOf(it, itemsNow);
      const drift = Math.abs(it.temperature_K - envK) > 0.15 || inHotFurnace;
      const owed = Math.abs(pendingNow[it.instance_id] ?? 0) > 0.5;
      // 第三个条件：有「比当前温度冷、还等着被熔化」的固相。
      // 冰浴盆自己就是这种容器——它跟室温没有温差（都是 25 ℃），但盆里的冰在化，
      // 不推进这一拍，浴温就永远是 25 ℃，坐进去的烧杯也不会被降温。
      const melting = phaseListOf(it, specMap)
        .some((ph) => ph.temperature_K < it.temperature_K - 1e-9);
      if (!drift && !owed && !melting) continue;
      pairs.push({ heaterId: null, vesselId: it.instance_id });
    }
    const furnaceDrawJ: Record<string, number> = {};
    // 多盏灯：逐对推进。响应里各自的温度/体积/物种只写回自己的容器。
    for (const h of pairs) {
      const heater = h.heaterId ? get().items.find((i) => i.instance_id === h.heaterId) : undefined;
      const vessel = get().items.find((i) => i.instance_id === h.vesselId);
      // 016：只有干固体也能加热（否则「干熔三水合醋酸钠」在加热链路起点就被跳过）
      if (h.heaterId && !heater?.lit) continue;
      // 019：浴槽与马弗炉自身通电走纯函数能量账（下方 bathSelfStep / 炉膛账），
      // 它们不是化学容器、没有 contents/solids，不能在这里被「空容器」检查拦掉。
      const selfAp = appNow.find((a) => a.apparatus_id === h.heaterId);
      if (h.heaterId === h.vesselId && (isBathApparatus(selfAp) || isMuffleFurnace(selfAp))) continue;
      if (!vessel || isBroken(vessel)) continue;
      try {
      // 受热面积由容器几何派生（底面积 ∩ 加热网面积），不写死：
      // 烧杯 78 mm 外径 ≈ 4071 mm²；早期硬编码 0.01 m² 使升温速率虚高一倍以上。
      const shape = shapeOf(vessel);
      const baseR = shape.kind === "box" ? shape.width_mm / 2 - shape.wall_mm : shape.width_mm / 2 - 1.5;
      const contactMm2 = Math.min(Math.PI * baseR * baseR, Math.PI * 36 * 36);
      // 019：坐浴容器的换热面积与 h 都由浴—容器几何与 Nu(Ra,Pr) 派生；
      // 炉膛内载荷由 Stefan–Boltzmann 辐射 + 空气自然对流供热，两项进同一能量账。
      // 019 P0-2：空容器（空烧杯坐浴、空坩埚预热）同样必须参与热账。
      // 求解器需要液柱/物种，空器皿改走与求解器同源的 Nu(Ra,Pr) 换热 + 器皿热容纯函数。
      if (vessel.contents.length === 0 && vessel.solids.length === 0) {
        if (h.heaterId) continue; // 外部明火空烧由干烧器壁模型负责，不混进坐浴账
        const shape = shapeOf(vessel);
        const ap = appNow.find((a) => a.apparatus_id === vessel.apparatus_id);
        const cp = ap?.physics?.material === "stainless_steel"
          ? (constants?.stainless_steel_cp_J_per_gK?.value ?? 0.50)
          : ap?.physics?.material === "polypropylene"
            ? (constants?.polypropylene_cp_J_per_gK?.value ?? 1.90)
            : (constants?.porcelain_cp_J_per_gK?.value ?? 0.85);
        const C = Math.max(1e-6, emptyMassOf(vessel) * cp);
        const hostBath = vessel.bath_of
          ? itemsNow.find((b) => b.instance_id === vessel.bath_of!.bath_id) : undefined;
        const hostFurnace = vessel.furnace_of
          ? itemsNow.find((f) => f.instance_id === vessel.furnace_of!.furnace_id) : undefined;
        const envK = hostBath ? (hostBath.temperature_K ?? ENV_TEMPERATURE_K)
          : envTemperatureKOf(vessel, itemsNow);
        let qIn = 0;
        if (hostBath && constants) {
          const wet = wettedGeometryOf(hostBath, vessel, appNow);
          const bathH = bathExchangeHOf(hostBath, vessel, appNow, constants);
          qIn = bathH * wet.area_mm2 * 1e-6 * (envK - vessel.temperature_K) * dtS;
          const bathId = hostBath.instance_id;
          set((s) => ({ bathHeatJ: { ...s.bathHeatJ, [bathId]: (s.bathHeatJ[bathId] ?? 0) - qIn } }));
        } else if (hostFurnace && constants) {
          const r = furnaceLoadStep({
            furnace_temperature_K: hostFurnace.furnace_temperature_K ?? ENV_TEMPERATURE_K,
            load_temperature_K: vessel.temperature_K,
            load_mass_g: emptyMassOf(vessel),
            load_cp_J_per_gK: cp,
            load_area_m2: Math.PI * (shape.width_mm / 2000) ** 2,
            emissivity: 0.8, dt_s: dtS, constants,
          });
          qIn = r.q_J;
          furnaceDrawJ[hostFurnace.instance_id] = (furnaceDrawJ[hostFurnace.instance_id] ?? 0) + qIn;
        } else {
          const hAmb = constants ? airConvectionCoeff(Math.abs(envK - vessel.temperature_K), 0.08, constants) : 10;
          qIn = hAmb * Math.PI * (shape.width_mm / 2000) ** 2 * 1.4 * (envK - vessel.temperature_K) * dtS;
        }
        const owedJ = get().pendingHeatJ[vessel.instance_id] ?? 0;
        const nextT = Math.max(100, vessel.temperature_K + (qIn - owedJ) / C);
        set((s) => ({
          items: s.items.map((it) => it.instance_id === vessel.instance_id
            ? { ...it, temperature_K: nextT } : it),
          ...(owedJ ? { pendingHeatJ: { ...s.pendingHeatJ, [vessel.instance_id]: 0 } } : {}),
        }));
        continue;
      }
      const hostBath = vessel.bath_of
        ? itemsNow.find((b) => b.instance_id === vessel.bath_of!.bath_id) : undefined;
      const wet = hostBath && constants ? wettedGeometryOf(hostBath, vessel, appNow) : null;
      const bathH = hostBath && constants ? bathExchangeHOf(hostBath, vessel, appNow, constants) : 0;
      const hostFurnace = vessel.furnace_of
        ? itemsNow.find((f) => f.instance_id === vessel.furnace_of!.furnace_id) : undefined;
      // 019 炉膛内载荷走与炉膛账严格互反的纯函数能量账：
      // 求解器热演化单步上限 1 s，若把 30 s 的辐射热一次塞进 extra_heat_J，
      // 炉膛扣 30 s、载荷只积 1 s，能量不守恒（炉膛 1000 ℃ 而坩埚仍 25 ℃）。
      if (hostFurnace && constants) {
        const solidMass = vessel.solids.reduce((m, s) => m + s.mass_g, 0);
        const liquidMass = vessel.volume_mL;
        const shellMass = emptyMassOf(vessel);
        const massG = solidMass + liquidMass + shellMass;
        const capacity = solidMass * 0.8 + liquidMass * 4.184 + shellMass * 0.85;
        const r = furnaceLoadStep({
          furnace_temperature_K: hostFurnace.furnace_temperature_K ?? ENV_TEMPERATURE_K,
          load_temperature_K: vessel.temperature_K,
          load_mass_g: massG,
          load_cp_J_per_gK: capacity / Math.max(1e-6, massG),
          load_area_m2: Math.PI * (shapeOf(vessel).width_mm / 2000) ** 2,
          emissivity: 0.8, dt_s: dtS, constants,
        });
        furnaceDrawJ[hostFurnace.instance_id] = (furnaceDrawJ[hostFurnace.instance_id] ?? 0) + r.q_J;
        // 分解吸热也在同一能量账里扣减，不让产气只减质量不降温
        const owedJ = Math.max(0, get().pendingHeatJ[vessel.instance_id] ?? 0);
        const nextT = Math.max(ENV_TEMPERATURE_K,
          Math.min(hostFurnace.furnace_temperature_K ?? 1473.15, r.temperature_K - owedJ / Math.max(1e-6, capacity)));
        set((s) => ({
          items: s.items.map((it) => it.instance_id === vessel.instance_id
            ? { ...it, temperature_K: nextT } : it),
          ...(owedJ > 0 ? { pendingHeatJ: { ...s.pendingHeatJ, [vessel.instance_id]: 0 } } : {}),
        }));
        continue;
      }
      const res = await fetch("/api/v1/bench/thermal", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          container_id: vessel.instance_id, substances: vessel.contents,
          temperature_K: vessel.temperature_K, power_W: powerOf(heater?.instance_id),
          // 溶解/结晶热随热源一起结算（正=放热，故取 dissolveStep 焦耳数的相反数）；
          // 炉膛辐射/对流热作为额外输入进同一本能量账（炉膛侧等量扣减）。
          extra_heat_J: -(get().pendingHeatJ[vessel.instance_id] ?? 0),
          dt_s: dtS,
          // 换热面积：加热时是「底面积 ∩ 加热网」；坐进浴里时是**浸湿面积**
          // （底面 + 侧壁浸入段，按浴深与液高取较小者，与 thermal019 同源）。
          exposed_area_m2: (wet ? wet.area_mm2 : contactMm2) * 1e-6,
          // 环境温度：默认室温；坐进任意浴时是浴温（浴自身热账算出来的，不是常数）
          env_temperature_K: envTemperatureKOf(vessel, itemsNow),
          // 换热系数：由 Churchill–Chu Nu(Ra,Pr) 与浴介质物性派生，不写死介质常数
          ...(hostBath && bathH > 0 ? { heat_loss_W_per_m2K: bathH } : {}),
          // 标准大气压（760 mmHg）；站点/海拔气压接入后改为运行时输入
          pressure_mmHg: 760, timestamp_ms: Date.now(),
          // 015：沸腾蒸发会降低液层高度，颜色随之变浓——光程必须每拍上报
          path_mm: pathMmOf(vessel),
          // 016：未溶/待熔固体的质量与比热——干固体也要有热容，否则永远停在环境温度。
          // 比热取盐类晶体常见量级 0.8 J/(g·K)；卡上暂无逐物质 cp，量级差 < 2 倍，不影响相变顺序。
          solids_mass_g: vessel.solids.reduce((m, x) => m + x.mass_g, 0),
          solid_cp_J_per_gK: 0.8,
          // 016 返修：相变清单与液相线封顶都交给热账，不在前端拍 h·A·ΔT。
          // phases 是「当前会被加热熔化的固相」（跳过 modeled=false 的无水熔盐）；
          // max_temperature_K 是有晶体时的液相线（无晶体不封顶，过冷亚稳态要留着）。
          phases: phaseListOf(vessel, specMap),
          max_temperature_K: liquidusCapK(vessel, specMap),
          // 016 补章：连片凝固后自然对流被掐断，求解侧按 k_eff 降低表面换热。
          // φ 来自物理层 solidForm；k_s 缺省 1.0（卡上暂无逐物质热导，CREDITS 标注 estimated），
          // k_l 取水 0.6，L 取光程（与颜色同源的液柱高）。
          slurry: vessel.solidForm?.slurry.gelled
            ? {
              gelled: true,
              phi: vessel.solidForm.slurry.phi,
              k_s: 1.0,
              k_l: 0.6,
              depth_m: Math.max(0.001, pathMmOf(vessel) / 1000),
            }
            : undefined,
        }),
        // 客户端超时兜底：网关 10 s 会断，但浏览器不设上限时若服务端卡死，
        // 定时器会一直挂着 inflight，加热永久停摆且没有任何提示。
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) throw new Error(`热演化 HTTP ${res.status}`);
      const d = await res.json() as {
        temperature_K: number; volume_mL: number; boiling: boolean; boiling_point_C: number;
        concentrated_substances: BenchItem["contents"];
        speciation: SolutionSpeciation; directives: PhenomenonDirective[];
        /** 016：本拍熔掉的固相（求解器在相变点上钉温、灌满潜热后回传） */
        transforms?: { mass_g: number; compound_id?: string | null; temperature_K?: number }[];
        /** 016：被液相线截住的显热 J（要拿去把晶体按相平衡溶回去） */
        heat_capped_J?: number;
        /** 016：能量账出口。热量去哪儿了必须能对上（散热项用于冰浴耦合） */
        energy?: { heat_lost_J?: number; energy_balance_J?: number };
      };
      // 契约守卫：网关在并发/缓存竞态下曾把「上一次操作结算」当成热演化结果返回，
      // 缺少 temperature_K / volume_mL 时若照单写入 store，会让温度变成 undefined
      // 并让渲染层 toFixed 抛错。宁可报错可见，也不污染状态。
      if (!Number.isFinite(d.temperature_K) || !Number.isFinite(d.volume_mL)) {
        throw new Error("热演化返回缺少 temperature_K / volume_mL");
      }
      const panel = fromSpeciation(d.speciation);
      panel.phenomena = d.directives;
      syncEmulsionFromDirectives(vessel.instance_id, d.directives, false);

      // ── 相变落地（016 返修）──────────────────────────────────────────────
      // 求解器在相变点上把温度钉住、把本拍余能灌进潜热，然后回传「哪些固体熔了多少」。
      // 前端只负责把这份质量搬进液相——热已经算过了，这里**绝不**再按 h·A·ΔT 熔一次
      // （那会与潜热平台双重计数，且 h 是拍出来的）。
      const afterSolve: BenchItem = {
        ...vessel,
        contents: Array.isArray(d.concentrated_substances) ? d.concentrated_substances : vessel.contents,
        temperature_K: d.temperature_K,
      };
      const melt = applyMeltTransforms(afterSolve, specMap, d.transforms ?? []);
      // 被液相线截住的能量把晶体溶回去：温度停在液相线上不动，组成沿液相线走。
      // 这不是「限幅常数」——截住多少焦耳，就正好溶掉等量结晶潜热的晶体（相平衡路径）。
      const rebal = dissolveByHeat({ ...afterSolve, ...melt }, specMap, d.heat_capped_J ?? 0);

      // ── 暴沸飞溅（016 裁决 4：蒸发皿 + 搅拌防溅）────────────────────────
      // 沸腾时热量从底部进来、靠对流和搅拌散开。液层薄（蒸发皿）又不搅，局部过热到
      // 远高于沸点才成核，一冒就是一大泡，把液滴连同溶质一起带出去——这就是暴沸。
      // 判据只用两件可观测的事：**正在沸腾** 与 **搅拌速率**；损失按蒸发通量给比例，
      // 不是凭空扣质量（扣掉的那部分真的随液滴离开了容器）。
      const stirRate = get().stirring?.vesselId === h.vesselId ? get().stirring!.rateRadS : 0;
      const evaporatedMl = Math.max(0, vessel.volume_mL - d.volume_mL);
      const lostMl = boilOverLossMl(evaporatedMl, d.volume_mL, d.boiling, stirRate);
      set((s) => {
        const hist = s.temperatureHistory[h.vesselId] ?? [];
        const nextHist = [...hist, { t: Date.now(), T_K: d.temperature_K }].slice(-120);
        return {
          items: s.items.map((it) => it.instance_id === h.vesselId
            ? { ...it, temperature_K: d.temperature_K,
              volume_mL: Math.max(0, rebal.volume_mL - lostMl),
              solids: rebal.solids,
              contents: rebal.contents
                .map((c) => ({ ...c, volume_L: c.volume_L * (1 - (lostMl > 0 ? lostMl / Math.max(1e-9, rebal.volume_mL) : 0)) })),
              // 飞溅的落点在液面：场景层据此在液面炸开一小簇液滴（复用倾倒溅落池）
              ...(lostMl > 0 ? { splash_at_ms: Date.now(), splash_intensity: Math.min(1, lostMl / 1.6) } : {}),
            }
            : it),
          panelByContainer: { ...s.panelByContainer, [h.vesselId]: panel },
          speciationById: { ...s.speciationById, [h.vesselId]: d.speciation },
          selectedPanel: s.selectedId === h.vesselId ? panel : s.selectedPanel,
          temperatureHistory: { ...s.temperatureHistory, [h.vesselId]: nextHist },
          // 反应热已在本次请求里结算掉，清零避免重复计入
          pendingHeatJ: { ...s.pendingHeatJ, [h.vesselId]: 0 },
          // 019 浴耦合（能量不凭空消失）：容器侧 heat_lost_J 记到浴账，浴侧等量扣减
          bathHeatJ: (() => {
            const next = { ...s.bathHeatJ };
            const hostBath = vessel.bath_of?.bath_id;
            if (hostBath) {
              next[hostBath] = (next[hostBath] ?? 0) + (d.energy?.heat_lost_J ?? 0);
            }
            return next;
          })(),
          error: null,
        };
      });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : "热演化求解失败" });
    }
    }

    // ── 019 通用浴与马弗炉自身能量账（纯函数层，与容器侧严格互反）──────────────
    if (!constants) return;
    const latest = get().items;
    const heatings = get().heatings;
    const bathHeat = get().bathHeatJ;
    const iceLatent = specMap["ice"]?.melting?.enthalpy_J_per_g ?? 333.55;
    const patches = new Map<string, Partial<BenchItem>>();
    const clearBathIds: string[] = [];
    for (const b of latest) {
      const ap = appNow.find((a) => a.apparatus_id === b.apparatus_id);
      if (!ap) continue;
      if (isBathApparatus(ap)) {
        const selfHeating = heatings.some((p) => p.vesselId === b.instance_id && p.heaterId === b.instance_id);
        const powerW = selfHeating ? (ap.heating?.power_W ?? 0) : 0;
        // bathHeatJ 存的是容器侧 heat_lost_J（正=容器向浴放热），浴侧取反
        const heatToVesselsJ = -(bathHeat[b.instance_id] ?? 0);
        const r = bathSelfStep(b as ThermalItem & BenchItem, appNow, constants,
          powerW, heatToVesselsJ, dtS, iceLatent);
        const patch: Partial<BenchItem> = {
          temperature_K: r.temperature_K,
          boiling: r.boiling, smoking: r.smoking, burning: r.burning,
        };
        if (r.ice_melted_g > 0) {
          const rho = constants.water_density_g_ml?.value ?? 0.9982;
          patch.solids = b.solids.map((s) => s.compound_id === "ice"
            ? { ...s, mass_g: Math.max(0, s.mass_g - r.ice_melted_g) } : s);
          patch.volume_mL = (b.volume_mL ?? 0) + r.ice_melted_g / rho;
        } else if (r.vaporized_g > 0 || r.burned_g > 0) {
          const rho = bathPropsOf(ap, constants).density_g_ml;
          patch.volume_mL = Math.max(0, (b.volume_mL ?? 0) - (r.vaporized_g + r.burned_g) / rho);
        }
        patches.set(b.instance_id, patch);
        if (bathHeat[b.instance_id]) clearBathIds.push(b.instance_id);
      } else if (isMuffleFurnace(ap)) {
        const selfHeating = heatings.some((p) => p.vesselId === b.instance_id && p.heaterId === b.instance_id);
        const powerW = selfHeating ? (ap.heating?.power_W ?? 0) : 0;
        const T = b.furnace_temperature_K ?? ENV_TEMPERATURE_K;
        const dT = T - ENV_TEMPERATURE_K;
        const hAmb = airConvectionCoeff(Math.abs(dT), 0.26, constants);
        const area = Math.PI * ((ap.render?.width_mm ?? 260) / 2000) ** 2 * 2.4;
        const C = (ap.physics?.empty_mass_g ?? 18000) * (constants.cast_iron_cp_J_per_gK?.value ?? 0.46);
        // 铰链门敞开：炉口按空腔发射率辐射 + 空气对流额外散热，忘关门炉温自然上不去
        const doorW = b.furnace_door_open
          ? furnaceDoorOpenLossW(T, ENV_TEMPERATURE_K,
            ap.physics?.door?.opening_width_mm ?? 150,
            ap.physics?.door?.opening_height_mm ?? 130, constants)
          : 0;
        const net = powerW * dtS - hAmb * area * dT * dtS - doorW * dtS - (furnaceDrawJ[b.instance_id] ?? 0);
        const nextT = Math.min(ap.max_temp_K ?? 1473.15, Math.max(ENV_TEMPERATURE_K, T + net / C));
        patches.set(b.instance_id, { furnace_temperature_K: nextT, temperature_K: nextT });
      }
    }
    if (patches.size > 0 || clearBathIds.length > 0) {
      set((s) => ({
        items: s.items.map((it) => patches.has(it.instance_id)
          ? { ...it, ...patches.get(it.instance_id) } : it),
        bathHeatJ: clearBathIds.length
          ? Object.fromEntries(Object.entries(s.bathHeatJ)
            .filter(([id]) => !clearBathIds.includes(id)))
          : s.bathHeatJ,
      }));
    }
  },

  reportFocus: async (containerId, focused) => {
    try {
      await fetch("/api/v1/bench/attention", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ container_id: containerId, signals: { focused, inView: true } }),
      });
    } catch { /* 关注度上报非关键路径 */ }
  },

  closeItem: (instanceId) => set((s) => {
    const { [instanceId]: _panel, ...panelByContainer } = s.panelByContainer;
    const { [instanceId]: _hist, ...temperatureHistory } = s.temperatureHistory;
    const { [instanceId]: _heat, ...pendingHeatJ } = s.pendingHeatJ;
    const { [instanceId]: _bathHeat, ...bathHeatJ } = s.bathHeatJ;
    const heatings = s.heatings.filter((p) => p.heaterId !== instanceId && p.vesselId !== instanceId);
    return {
      items: s.items.filter((i) => i.instance_id !== instanceId),
      nearby: null,
      panelByContainer,
      speciationById: Object.fromEntries(
        Object.entries(s.speciationById).filter(([k]) => k !== instanceId)),
      temperatureHistory,
      pendingHeatJ,
      bathHeatJ,
      joints: s.joints.filter((j) => j.host_id !== instanceId && j.guest_id !== instanceId),
      selectedId: s.selectedId === instanceId ? null : s.selectedId,
      selectedPanel: s.selectedId === instanceId ? null : s.selectedPanel,
      heatings,
      heating: heatings[0] ?? null,
      stirring: s.stirring?.rodId === instanceId || s.stirring?.vesselId === instanceId ? null : s.stirring,
      mode: heatings.length > 0 ? "heating" : "idle",
      pourSourceId: s.pourSourceId === instanceId ? null : s.pourSourceId,
      pourTargetId: s.pourTargetId === instanceId ? null : s.pourTargetId,
    };
  }),

  clearBench: () => {
    pourStartVolumeMl = 0;
    // 碎片 / 接合 / 提示 / 装置态都是「台面状态」的一部分，清空台面必须一起抹掉：
    // 否则接合会指向已经不存在的器材，碎片会留在台面上（黄金截图里就串了场），
    // 装置态还会带着上一批容器的压强与损伤继续演化。
    deviceStore = null;
    bubbleRate.clear();
    bubbleRateAt.clear();
    jointAttempts.clear();
    reactionBubble.clear();
    reactionBubbleAt.clear();
    outletBubble.clear();
    outletRoutes.clear();
    acidBudget.clear();
    pendingGas.clear();
    metalFlame.clear();
    set({
      items: [], panelByContainer: {}, speciationById: {}, selectedPanel: null,
      temperatureHistory: {}, pendingHeatJ: {}, bathHeatJ: {}, emulsionById: {}, snapshot: null,
      nearby: null, error: null, heating: null, heatings: [], stirring: null, heldSolid: null, scoopHold: null,
      dropperHold: null,
      mode: "idle", drag: null,
      pourSourceId: null, pourTargetId: null, selectedId: null,
      debris: [], joints: [], notice: null,
    });
  },

  setClockPaused: (paused) => set({ clockPaused: paused }),

  reportOp: async (opType, detail) => {
    try {
      const res = await fetch("/api/v1/bench/operation", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          schema_version: "st.operation_event.v1",
          event_id: nextId("evt"), op_type: opType, timestamp_ms: Date.now(), ...detail,
        }),
      });
      if (res.ok) {
        const body = await res.json() as { count: number };
        set({ opCount: body.count });
      }
    } catch { /* 操作计数非关键路径 */ }
  },

  /* ------------------------- 接合与装配 ------------------------- */

  connectJoints: (hostId, guestId, kind) => {
    const { items, apparatus, joints } = get();
    const host = items.find((i) => i.instance_id === hostId);
    const guest = items.find((i) => i.instance_id === guestId);
    if (!host || !guest) return null;
    if (hostId === guestId) return null;
    // 破瓶没有口：塞不进去，也接不上任何东西（011 复审 P1-21）
    if (isBroken(host) || isBroken(guest)) {
      set({ error: "容器已经碎了：碎玻璃上没有能接的口，先用抹布清理干净" });
      return null;
    }
    // 同一件器材只能在一个位置：先把它与别处/同口的旧接合拆掉，再落这一条。
    // 连点接合曾经会堆出 10 条 joint，密封取最差值（minQ）——一条 0.39 把整瓶拖成漏的。
    // 现在连点＝「拔出来重塞」：旧接合被替换，attempt 递增，抽到新的手感（011 复审 P1-22）。
    const keptJoints = joints.filter((j) =>
      j.guest_id !== guestId
      && !(j.host_id === hostId && j.kind === kind));
    const hostAp = apparatus.find((a) => a.apparatus_id === host.apparatus_id);
    const guestAp = apparatus.find((a) => a.apparatus_id === guest.apparatus_id);
    // 名义插入深度：塞子全塞只露 6 mm（真实胶塞就是这么用的），其余接合按 8 mm；
    // 漏斗的锥柄长 40 mm，插进瓶口要坐住——8 mm 会让整个锥斗悬在瓶口上方
    const nominal = kind === "stopper_in_neck"
      ? Math.max(6, (guestAp?.physics?.stopper_height_mm ?? 28) - 6)
      : kind === "funnel_in_mouth" ? 34 : kind === "paper_in_funnel" ? 30 : 8;
    // 型号贴合度：塞子下径与瓶颈内径的差。差得多就封不住——这是**几何事实**，
    // 不是抽样给的随机（24/29 的塞子塞 19/26 的瓶口，怎么抽都漏）。
    const sizeFit = kind === "stopper_in_neck"
      ? stopperSizeFit(
        guestAp?.physics?.stopper_bottom_mm ?? 17.5,
        hostAp?.physics?.neck_inner_mm ?? 17.5,
        guestAp?.physics?.stopper_top_mm ?? 24,
      )
      : 1;
    // 抽样种子：**每对器材的第几次尝试**，而不是 opCount。
    // opCount 要等服务端回包才更新（异步），同步连点两下拿到的是同一个数，
    // 于是「拔出来重塞」永远抽到同一个结果——这会把重塞这个动作变成假的。
    const attemptKey = `${host.instance_id}|${guest.instance_id}|${kind}`;
    const attempt = (jointAttempts.get(attemptKey) ?? 0) + 1;
    jointAttempts.set(attemptKey, attempt);
    const seed = `${attemptKey}|${attempt}`;
    const sample = sampleJoint(seed, nominal, sizeFit, false, kind);
    const neckMm = hostAp?.physics?.neck_inner_mm ?? 29;
    // 缝长取实际接合处的周长：塞子入瓶口是瓶颈周长，导管穿塞孔是孔径周长
    const perimeterMm = kind === "stopper_in_neck"
      ? Math.PI * neckMm
      : kind === "tube_in_stopper"
        ? Math.PI * (guestAp?.physics?.tube_outer_mm ?? 7)
        : Math.PI * neckMm;
    const joint: JointRecord = {
      joint_id: `joint-${host.instance_id}-${guest.instance_id}-${attempt}`,
      kind,
      host_id: host.instance_id,
      guest_id: guest.instance_id,
      seal_quality: sample.seal_quality,
      leak_area_mm2: leakAreaMm2(perimeterMm, sample.seal_quality),
      perimeter_mm: perimeterMm,
      insert_depth_mm: sample.insert_depth_mm,
      coax_offset_mm: sample.coax_offset_mm,
      size_fit: sample.size_fit,
      wetted: false,
      tier: sample.tier,
    };
    set({
      joints: [...keptJoints, joint],
      items: items.map((it) => it.instance_id === guest.instance_id
        ? {
          ...it,
          x_mm: host.x_mm,
          z_mm: host.z_mm,
          mounted_on: host.instance_id,
          mount_point: kind === "plate_on_jar" ? "mouth" : undefined,
          mount_depth_mm: sample.insert_depth_mm,
          mount_coax_mm: sample.coax_offset_mm,
        }
        : it),
      nearby: null,
      selectedId: guest.instance_id,
    });
    void get().reportOp("connect", {
      source_instance_id: guest.instance_id,
      target_instance_id: host.instance_id,
      payload: {
        joint_type: kind,
        joint_id: joint.joint_id,
        insert_depth_mm: joint.insert_depth_mm,
        coax_offset_mm: joint.coax_offset_mm,
        seal_quality: joint.seal_quality,
      },
    });
    return joint;
  },

  disconnectJoint: (jointId) => {
    const { joints, items } = get();
    const j = joints.find((x) => x.joint_id === jointId);
    if (!j) return;
    set({
      joints: joints.filter((x) => x.joint_id !== jointId),
      items: items.map((it) => it.instance_id === j.guest_id
        ? {
          ...it,
          mounted_on: undefined,
          mount_depth_mm: undefined,
          mount_coax_mm: undefined,
          // 拔出来往右挪一点：否则下一帧立刻又被判成「可连接」，浮标闪个不停
          x_mm: it.x_mm + 90,
        }
        : it),
    });
    void get().reportOp("disconnect", {
      source_instance_id: j.guest_id,
      target_instance_id: j.host_id,
      payload: { joint_id: j.joint_id, joint_type: j.kind },
    });
  },

  /** 塞子落地静止：把刚体算出来的落点写回台面坐标（场景层调用，一次） */
  landEjected: (instanceId, x_mm, z_mm) => set((s) => ({
    items: s.items.map((it) => (it.instance_id === instanceId
      ? { ...it, eject: undefined, x_mm, z_mm } : it)),
  })),

  soapJoint: (jointId) => {
    const { joints } = get();
    const j = joints.find((x) => x.joint_id === jointId);
    if (!j) return { bubbles: false, ratePerS: 0 };
    set({ joints: joints.map((x) => x.joint_id === jointId ? { ...x, soaped: true } : x) });
    // 抹完立刻按当前状态算一次：有压差才冒泡。
    // 口径与 deviceTick 完全一致（vesselLeakFlowM3S），否则「抹上去的那一瞬」
    // 与「之后每帧」会用两套数算出不同的泡速，看着像气泡忽快忽慢。
    const v = ensureDeviceState().vessels[j.host_id];
    if (!v || v.gauge_kPa <= 0.05) return { bubbles: false, ratePerS: 0 };
    const rate = bubbleRatePerS(vesselLeakFlowM3S(v, v.gauge_kPa * 1000));
    if (rate > 0.2) { bubbleRate.set(j.host_id, rate); bubbleRateAt.set(j.host_id, performance.now()); }
    void get().reportOp("smear", {
      target_instance_id: j.host_id,
      payload: { joint_id: j.joint_id, wipe_target: "joint", purity: undefined },
    });
    return { bubbles: rate > 0.2, ratePerS: rate };
  },

  /* ------------------------- 集气与验满（011） ------------------------- */

  submergeJar: (jarId, troughId) => {
    const { items, joints } = get();
    const jar = items.find((i) => i.instance_id === jarId);
    const trough = items.find((i) => i.instance_id === troughId);
    if (!jar || !trough || jar.apparatus_id !== "gas_jar_250ml") return false;
    if (jar.submerged_in) return false;
    if (joints.some((j) => j.host_id === jarId && j.kind === "plate_on_jar")) {
      set({ error: "毛玻璃片还盖着，先揭开再入水" });
      return false;
    }
    if (jar.volume_mL > 0.5) {
      set({ error: "集气瓶里有液体，先倒空" });
      return false;
    }
    const cap = gasJarBrimOf(jar);
    const water = trough.water_mL ?? 0;
    if (water < cap * 0.98) {
      set({ error: `水槽里的水不够把集气瓶灌满（约需 ${Math.round(cap)} mL）` });
      return false;
    }
    const geo = troughGeometry(trough);
    // 落点限制在槽内：倒扣的瓶子要真的在水里，不能半挂在槽壁上
    const halfW = shapeOf(jar).width_mm / 2 + 2;
    const halfD = shapeOf(jar).width_mm / 2 + 2;
    const x = Math.max(trough.x_mm - geo.w / 2 + halfW,
      Math.min(trough.x_mm + geo.w / 2 - halfW, jar.x_mm));
    const z = Math.max(trough.z_mm - geo.d / 2 + halfD,
      Math.min(trough.z_mm + geo.d / 2 - halfD, jar.z_mm));
    // 水从槽里进了瓶：体积守恒，不能两边都记满
    set({
      items: items.map((it) => {
        if (it.instance_id === troughId) return { ...it, water_mL: water - cap };
        if (it.instance_id === jarId) {
          return {
            ...it, x_mm: x, z_mm: z, tilt_deg: 0,
            volume_mL: cap,
            contents: [{ compound_id: "water", concentration_mol_L: 1.0, volume_L: cap / 1000 }],
            submerged_in: { trough_id: troughId, at_ms: performance.now(), inverted: true },
            collected_gas: undefined,
          };
        }
        return it;
      }),
      selectedId: jarId,
      error: null,
    });
    void get().reportOp("submerge", {
      target_instance_id: jarId,
      payload: { trough_id: troughId, filled_mL: cap, inverted: true },
    });
    return true;
  },

  liftJar: (jarId) => {
    const { items, joints } = get();
    const jar = items.find((i) => i.instance_id === jarId);
    if (!jar?.submerged_in) return;
    const trough = items.find((i) => i.instance_id === jar.submerged_in!.trough_id);
    const capped = joints.some((j) => j.host_id === jarId && j.kind === "plate_on_jar");
    const shape = shapeOf(jar);
    // 出水后落在槽的右侧；槽右壁外再让 40 mm，尽量不压别的器材
    const free = findFreeSpot(
      items.filter((i) => i.instance_id !== jarId),
      shape.width_mm, shape.width_mm, trough?.z_mm ?? jar.z_mm,
    );
    const x = free?.x_mm ?? ((trough?.x_mm ?? jar.x_mm) + 150);
    const z = free?.z_mm ?? jar.z_mm;
    const waterMl = jar.volume_mL;
    set({
      items: items.map((it) => {
        if (it.instance_id === jarId) {
          return {
            ...it, x_mm: x, z_mm: z, tilt_deg: 0,
            // 没盖片：气跑了、水也流回去了——瓶里什么都不剩
            volume_mL: capped ? it.volume_mL : 0,
            contents: capped ? it.contents : [],
            collected_gas: capped ? it.collected_gas : undefined,
            submerged_in: undefined,
          };
        }
        if (it.instance_id === trough?.instance_id && !capped) {
          return { ...it, water_mL: (it.water_mL ?? 0) + waterMl };
        }
        return it;
      }),
      selectedId: jarId,
      notice: capped ? undefined : { text: "没盖毛玻璃片就把瓶子提出来——气跑了，水也流回去了", at: Date.now() },
      error: null,
    });
    void get().reportOp("lift_jar", {
      target_instance_id: jarId,
      payload: { capped, gas_lost: !capped, collected_mL: capped ? (jar.collected_gas?.volume_mL ?? 0) : 0 },
    });
  },

  igniteSplint: (splintId, burnerId) => {
    const { items } = get();
    const splint = items.find((i) => i.instance_id === splintId);
    const burner = items.find((i) => i.instance_id === burnerId);
    if (!splint || splint.apparatus_id !== "wooden_splint" || !burner?.lit) return false;
    set({ items: items.map((it) => (it.instance_id === splintId ? { ...it, lit: true } : it)) });
    void get().reportOp("ignite", {
      target_instance_id: splintId, payload: { source_instance_id: burnerId, splint: true },
    });
    return true;
  },

  testEmber: (splintId, jarId) => {
    const { items, joints } = get();
    const splint = items.find((i) => i.instance_id === splintId);
    const jar = items.find((i) => i.instance_id === jarId);
    if (!splint?.lit || !jar) return "none";
    // 瓶还倒扣在水里：火伸进去只有一种结果——滋一声灭了。这不是「验满」，是操作失误。
    if (jar.submerged_in) {
      set({
        items: items.map((it) => (it.instance_id === splintId
          ? { ...it, lit: false, flash_at_ms: performance.now() } : it)),
        notice: { text: "木条伸进水里，滋一声就灭了——瓶还倒扣在水槽里，先提出来", at: Date.now() },
      });
      void get().reportOp("ember_test", {
        target_instance_id: jarId,
        payload: { splint_id: splintId, result: "wet", purity: 0, gas: "air" },
      });
      return "none";
    }
    // 盖着毛玻璃片：木条伸不进去。真实实验室里这就是「盖着的东西没法验」。
    if (joints.some((j) => j.host_id === jarId && j.kind === "plate_on_jar")) {
      set({ error: "毛玻璃片盖着，木条伸不进去——先揭开" });
      return "none";
    }
    // 没集过气的瓶子就是一瓶空气：照测，结果是「没变化」。不给提示、不拦着，
    // 因为真实实验室里也没人拦你——空瓶本来就是一个有用的对照。
    const g = jar.collected_gas ?? { kind: "co2" as const, volume_mL: 0, purity: 0, purged_mL: 0 };
    const result = emberTest(g.purity, g.kind);
    set({
      items: items.map((it) => {
        if (it.instance_id === splintId) {
          // CO₂ 熄灭 / H₂ 爆鸣都会把火带走；O₂ 复燃（火更亮，仍着着）
          return result === "rekindle"
            ? { ...it, flash_at_ms: performance.now() }
            : { ...it, lit: false, flash_at_ms: performance.now() };
        }
        return it;
      }),
    });
    void get().reportOp("ember_test", {
      target_instance_id: jarId,
      payload: { splint_id: splintId, result, purity: g.purity, gas: g.kind },
    });
    return result;
  },

  /* ------------------------- 装置演化与损毁 ------------------------- */

  deviceTick: (dtS) => {
    if (!(dtS > 0)) return;
    // 019 干燥失水与热分解先走：产气进顶空账、吸热进能量账，再一起交给装置演化
    const devPre = ensureDeviceState();
    advance019(dtS, devPre);
    // 过滤先走：漏斗里排队的液体按 Ruth 往下漏（与装置演化互不干扰，但要在取快照前落账）
    get().filterTick(dtS);
    const st = get();
    const dev = ensureDeviceState();
    // 不做「每帧清空」：演化只有 4 Hz，渲染 60 Hz，清空会让气泡数少 15 倍。
    // 改为只清理过期条目（见 bubbleRateAt / BUBBLE_RATE_TTL_MS）。
    const nowMs = performance.now();
    for (const [id, at] of bubbleRateAt) {
      if (nowMs - at > BUBBLE_RATE_TTL_MS) { bubbleRateAt.delete(id); bubbleRate.delete(id); }
    }
    /* ---------- 1. 同步：容器、液体、端口 ---------- */
    const alive = new Set<string>();
    for (const item of st.items) {
      if (item.kind !== "vessel") continue;
      alive.add(item.instance_id);
      const broken = (item.status ?? "intact") === "broken";
      if (broken) { delete dev.vessels[item.instance_id]; continue; }
      const ap = st.apparatus.find((a) => a.apparatus_id === item.apparatus_id);
      const matName: "borosilicate_3_3" | "soda_lime" =
        ap?.physics?.material === "soda_lime" ? "soda_lime" : "borosilicate_3_3";
      let v = dev.vessels[item.instance_id];
      if (!v) {
        v = createVesselDevice({
          instance_id: item.instance_id,
          capacity_mL: shapeOf(item).capacity_mL,
          liquid_mL: item.volume_mL,
          temperature_K: item.temperature_K,
          material: matName,
          empty_mass_g: ap?.physics?.empty_mass_g ?? 95,
          strain_point_K: ap?.physics?.strain_point_K,
          thermal_shock_limit_K: ap?.physics?.thermal_shock_limit_K,
          stopper_hold_kPa: Number.POSITIVE_INFINITY,
          stopper_top_mm: ap?.physics?.stopper_top_mm ?? 24,
        });
        dev.vessels[item.instance_id] = v;
      }
      v.liquid_mL = item.volume_mL;
      v.temperature_K = item.temperature_K;
      // 每一对「灯-瓶」各自判热：画面里亮着几团火，就有几个 v.heating 为真
      const heatPair = st.heatings.find((p) => p.vesselId === item.instance_id);
      const heatSrc = heatPair
        ? st.items.find((i) => i.instance_id === heatPair.heaterId) : undefined;
      v.heating = Boolean(heatSrc?.lit);
      // 干烧功率必须跟着这盏灯走（卡上的 power_W），不能写死 300 W
      v.power_W = heatSrc?.power_W ?? 0;
      v.ports = portsForVessel(item, st.items, st.joints, st.apparatus);
      // 塞子的耐压阈值来自**塞子卡**（24/29 是 35 kPa、19/26 是 28 kPa），
      // 不是写死的常数：换一只塞子，顶飞的门槛就该跟着变。
      const firstJoint = st.joints.find((j) => j.host_id === item.instance_id);
      const stopperItem = firstJoint
        ? st.items.find((i) => i.instance_id === firstJoint.guest_id) : undefined;
      const stopperAp = stopperItem
        ? st.apparatus.find((a) => a.apparatus_id === stopperItem.apparatus_id) : undefined;
      v.stopper_hold_kPa = stopperAp?.physics?.stopper_hold_kPa ?? Number.POSITIVE_INFINITY;
    }
    for (const id of Object.keys(dev.vessels)) if (!alive.has(id)) delete dev.vessels[id];

    /* ---------- 1.5 导气出口：接了导管 → 气从管口走（集气/水封） ---------- */
    outletRoutes.clear();
    // 排气口气泡也有 TTL：装置演化 4 Hz，渲染 60 Hz，过期就停
    for (const [id, o] of outletBubble) {
      if (nowMs - o.at > BUBBLE_RATE_TTL_MS) outletBubble.delete(id);
    }
    for (const item of st.items) {
      if (item.kind !== "vessel") continue;
      const v = dev.vessels[item.instance_id];
      if (!v) continue;
      const o = outletOf(item, st.items, st.joints);
      if (!o) { delete v.outlet; continue; }
      // 出口在水槽里？水柱静压顶在管口上，得先顶开才冒泡
      let trough: BenchItem | null = null;
      let level = 0;
      for (const t of st.items) {
        if (t.apparatus_id !== "pneumatic_trough") continue;
        const geo = troughGeometry(t);
        if (o.x_mm < t.x_mm - geo.w / 2 || o.x_mm > t.x_mm + geo.w / 2) continue;
        if (o.z_mm < t.z_mm - geo.d / 2 || o.z_mm > t.z_mm + geo.d / 2) continue;
        trough = t; level = geo.level; break;
      }
      const submerged = Boolean(trough && o.y_mm < level - 1);
      // 被倒扣的集气瓶罩住？瓶口半径内 + 管口低于水面
      let jarId: string | undefined;
      for (const j of st.items) {
        if (!j.submerged_in || j.apparatus_id !== "gas_jar_250ml") continue;
        if (trough && j.submerged_in.trough_id !== trough.instance_id) continue;
        const r = shapeOf(j).mouthRadius_mm - 4;
        if (Math.hypot(o.x_mm - j.x_mm, o.z_mm - j.z_mm) > r) continue;
        if (!submerged) continue;
        jarId = j.instance_id; break;
      }
      // 盖了毛玻璃片的瓶子是个密闭容器：管口等于被封住，气无路可走（会憋压 → 可能顶飞塞子）
      const capped = jarId && st.joints.some((j) => j.host_id === jarId && j.kind === "plate_on_jar");
      if (capped) { delete v.outlet; continue; }
      v.outlet = {
        tubeDiaMm: o.tubeInnerMm,
        tubeLengthMm: o.tubeLengthMm,
        backPressurePa: submerged ? hydrostaticBackPressurePa(level - o.y_mm) : 0,
        x_mm: o.x_mm, y_mm: o.y_mm, z_mm: o.z_mm,
      };
      outletRoutes.set(item.instance_id, {
        tubeId: o.tubeId, jarId, troughId: trough?.instance_id,
        x_mm: o.x_mm, y_mm: o.y_mm, z_mm: o.z_mm,
      });
    }

    // 把这一拍生成的气并进顶空：压强上升 → 出口/泄漏把气排走。
    // CO₂ 与 H₂ 分开记账：把 H₂ 记成 CO₂ 会让「爆鸣」验成「余烬熄灭」，
    // 也会让集气瓶的纯度变成一个假的 100%。
    for (const [id, gas] of pendingGas) {
      const v = dev.vessels[id];
      if (!v) continue;
      v.gas.co2 += gas.co2;
      v.gas.h2 += gas.h2;
    }
    pendingGas.clear();

    /* ---------- 2. 演化一步 ---------- */
    stepDevice(dev, dtS);

    /* ---------- 3. 事件 → 后果 ---------- */
    const events = drainEvents(dev);
    if (events.length === 0) {
      // 没有事件也要把损伤写回：否则重开装置态时损伤从 0 起算，干烧永远烧不裂
      const patch: Record<string, number> = {};
      for (const [id, v] of Object.entries(dev.vessels)) patch[id] = v.damage;
      if (Object.keys(patch).length) {
        set((s0) => ({
          items: s0.items.map((it) => (it.instance_id in patch
            ? { ...it, damage: patch[it.instance_id]!, dry_wall_c: dev.vessels[it.instance_id]!.dry_wall_c }
            : it)),
        }));
      }
      return;
    }

    const patches = new Map<string, Partial<BenchItem>>();
    const born: DebrisPiece[] = [];
    const ejected: JointRecord[] = [];
    /** 每只被顶飞的塞子：起点 + 初速（轨迹交给场景层刚体，不在这里积分） */
    const ejectPlan = new Map<string, NonNullable<BenchItem["eject"]>>();
    /** 本步进入集气瓶的气量（mL 与其中目标气体 mL），最后一次性写回状态 */
    const gasToJar = new Map<string, { v: number; co2v: number; h2v: number; troughId?: string }>();
    /** 本步被倒吸进容器的水（mL）与水从哪来——水不会凭空出现，槽里得少掉一截 */
    const suckToVessel = new Map<string, { mL: number; troughId?: string }>();
    let seq = 0;

    for (const ev of events) {
      const item = st.items.find((i) => i.instance_id === ev.instance_id);
      if (!item) continue;
      const v = dev.vessels[ev.instance_id];

      if (ev.type === "stopper_eject") {
        // 塞子被顶飞：接合解除，塞子成了抛体。
        // 冲量给的是**速度**（benchDevice 按 v=(Δp·A·Δt)/m 算），这里只决定方向：
        // 竖直为主，略偏一侧——往哪边偏由 joint_id 的散列定，重放同一状态得到同一轨迹。
        const j = st.joints.find((jj) => jj.host_id === ev.instance_id);
        if (j) {
          ejected.push(j);
          const side = (hash32(j.joint_id) & 1) ? 1 : -1;
          const v = Math.max(400, Math.min(4200, ev.eject_mm_s ?? 900));
          ejectPlan.set(j.guest_id, {
            x_mm: item.x_mm, y_mm: shapeOf(item).height_mm - 4, z_mm: item.z_mm,
            vx_mm_s: side * v * 0.26,
            vy_mm_s: v * 0.94,
            omega_rad_s: side * (v / 260),
          });
        }
        patches.set(ev.instance_id, { ...(patches.get(ev.instance_id) ?? {}) });
        continue;
      }

      if (ev.type === "glass_crack") {
        patches.set(ev.instance_id, {
          ...(patches.get(ev.instance_id) ?? {}),
          status: "cracked",
          cracked_at_ms: performance.now(),
          damage: v?.damage ?? 1,
          dry_wall_c: v?.dry_wall_c,
        });
        void get().reportOp("crack", {
          target_instance_id: ev.instance_id,
          payload: { severity: ev.severity, at_x: ev.crack_at?.x, at_y: ev.crack_at?.y },
        });
        continue;
      }

      if (ev.type === "glass_burst") {
        // 贯穿：永久损毁。碎片在这里只生成**描述**，刚体交给场景层的 Physics2D。
        const shape = shapeOf(item);
        const ap = st.apparatus.find((a) => a.apparatus_id === item.apparatus_id);
        const w = Math.max(24, shape.width_mm);
        const h = Math.max(30, shape.height_mm);
        const severity = Math.max(0.35, Math.min(1, ev.severity ?? 1));
        const seed = `${item.instance_id}|${st.opCount}|${Math.round(severity * 1000)}`;
        const cells = shardLayout({ widthMm: w, heightMm: h, seed, count: denomShardCount(w, h) });
        const massG = ap?.physics?.empty_mass_g ?? 95;
        const rnd = seededRandom(hash32(seed));
        for (const c of cells) {
          const ctr = centroidOf(c.points);
          const imp = shardImpulse({
            shard: c, centerMm: { x: w / 2, y: h * 0.4 },
            severity, originMm: { x: w / 2, y: 0 }, rnd,
          });
          born.push({
            debris_id: `debris-${item.instance_id}-${seq++}`,
            vessel_id: item.instance_id,
            points: c.points.map((pt) => ({ x: pt.x - w / 2, y: pt.y })),
            area_fraction: c.areaFraction,
            mass_g: massG * c.areaFraction,
            x_mm: item.x_mm + ctr.x - w / 2,
            y_mm: ctr.y,
            z_mm: (seq % 10) * 1.2 - 6,
            vx_mm_s: imp.vxMmS, vy_mm_s: imp.vyMmS, omega_rad_s: imp.omegaRadS,
            material: ap?.physics?.material === "soda_lime" ? "soda_lime" : "borosilicate_3_3",
          });
        }
        patches.set(ev.instance_id, {
          status: "broken", damage: 1, volume_mL: 0, contents: [], solids: [],
          temperature_K: ENV_TEMPERATURE_K, dry_wall_c: 25,
        });
        continue;
      }

      // 气体经导管离开容器：接在集气瓶里就记进瓶的账，没接就从管口冒到水里
      if (ev.type === "gas_out" && ev.mol) {
        const route = outletRoutes.get(ev.instance_id);
        if (!route) continue;
        // 摩尔 → 体积（管口附近就是环境温度/常压，别拿瓶内高温去折算，
        // 那会把「冷下来以后还剩多少气」系统性高估）
        const V = (ev.mol * R_J_PER_MOL_K * ENV_TEMPERATURE_K) / P_ATM_PA * 1e6;
        const co2V = V * Math.max(0, Math.min(1, ev.fraction ?? 0));
        const h2V = V * Math.max(0, Math.min(1, ev.h2_fraction ?? 0));
        if (route.jarId) {
          const acc = gasToJar.get(route.jarId) ?? { v: 0, co2v: 0, h2v: 0, troughId: route.troughId };
          acc.v += V; acc.co2v += co2V; acc.h2v += h2V;
          gasToJar.set(route.jarId, acc);
          // 气进了倒扣的瓶里，但**看得见的是气泡**：从管口冒出来、穿过瓶口、升到瓶里水面才破。
          // 这是排水法最好看的那个瞬间，也是「正在集气」唯一的视觉证据（气本身是看不见的）。
          const jar = st.items.find((i) => i.instance_id === route.jarId);
          if (jar && ev.flow_mL_s) {
            const rate = bubbleRatePerS(Math.max(0, ev.flow_mL_s) / 1e6);
            if (rate > 0.5) {
              const shape = shapeOf(jar);
              // 瓶里的水面：倒扣时水从瓶口往上积，水位 = 瓶口高度 + 水占内腔的比例 × 瓶高
              const frac = Math.max(0, Math.min(1, jar.volume_mL / Math.max(1, shape.capacity_mL)));
              outletBubble.set(`jar:${route.jarId}`, {
                rate, x_mm: route.x_mm, y_mm: route.y_mm, z_mm: route.z_mm,
                top_mm: TROUGH_CLEARANCE_MM + shape.height_mm * frac,
                at: performance.now(),
              });
            }
          }
        } else if (route.troughId && ev.flow_mL_s) {
          const rate = bubbleRatePerS(Math.max(0, ev.flow_mL_s) / 1e6);
          if (rate > 0.5) {
            outletBubble.set(route.tubeId, {
              rate, x_mm: route.x_mm, y_mm: route.y_mm, z_mm: route.z_mm,
              // 水面高度：气泡升到这里就破（不是无限往上飘）
              top_mm: route.troughId
                ? troughGeometry(st.items.find((i) => i.instance_id === route.troughId)!).level
                : route.y_mm + 30,
              at: performance.now(),
            });
          }
        }
        continue;
      }

      // 倒吸：管口埋在水下、瓶里的负压超过水柱能顶住的压差 → 水顺着导管被压进瓶里。
      // 这不是「吸水动画」，是一笔账：水占掉顶空体积 → 负压自己回升 → 自己停。
      // 所以拔火后的热瓶会「咕嘟咕嘟」把水吸到刚好平衡，而不是无休止地吸下去。
      if (ev.type === "back_suck") {
        const route = outletRoutes.get(ev.instance_id);
        const tube = v?.outlet;
        const drive = Math.max(0, -(ev.gauge_kPa ?? 0) * 1000 - (ev.seal_pa ?? 0));
        if (route && tube && drive > 0) {
          // 锐边孔出流 v = Cd·√(2Δp/ρ)，Cd = 0.62（管里是水柱，不是气流，别拿 Poiseuille 硬套）
          const vMmS = 0.62 * Math.sqrt((2 * drive) / 1000) * 1000;
          const areaMm2 = Math.PI * (tube.tubeDiaMm / 2) ** 2;
          const step = (areaMm2 * vMmS * dtS) / 1000;            // mm³ → mL
          const room = Math.max(0, shapeOf(item).capacity_mL - item.volume_mL);
          const mL = Math.min(step, room);
          if (mL > 0) {
            const acc = suckToVessel.get(ev.instance_id) ?? { mL: 0, troughId: route.troughId };
            acc.mL += mL;
            suckToVessel.set(ev.instance_id, acc);
          }
          // 冷的水碰到热玻璃 = 热震（这一步交给 damageStep/thermalShockCrack 判，
          // 钠钙瓶 50 K 就炸：热瓶倒吸是会炸的，这不该被悄悄放过）
          if (v) v.contact_c = ENV_TEMPERATURE_K - 273.15;
        }
        continue;
      }

      // leak_bubble：只在「涂过肥皂水」时才有视觉；否则缝里漏的气看不见（真实如此）
      if (ev.type === "leak_bubble" && ev.rate_per_s) {
        const joint = st.joints.find((jj) => jj.host_id === ev.instance_id);
        if (joint?.soaped) {
          patches.set(ev.instance_id, patches.get(ev.instance_id) ?? {});
          bubbleRate.set(ev.instance_id, ev.rate_per_s);
          bubbleRateAt.set(ev.instance_id, performance.now());
        }
      }
    }

    const ejectIds = new Set(ejected.map((j) => j.guest_id));
    // 塞子飞了，插在它孔里的导管也跟着掉：导管是插在橡胶里的，
    // 没有塞子拖着它，它只能落回台面（否则会留一根悬在半空的管子）。
    const dropIds = new Set<string>();
    for (const j of ejected) {
      for (const k of st.joints) if (k.host_id === j.guest_id) dropIds.add(k.guest_id);
    }
    // 集气瓶的水位随进气下降、槽里的水跟着涨：体积从瓶里搬到槽里，不凭空消失
    const waterBack = new Map<string, number>();
    for (const acc of gasToJar.values()) {
      if (acc.troughId) waterBack.set(acc.troughId, (waterBack.get(acc.troughId) ?? 0) + acc.v);
    }
    // 倒吸的水从槽里来：水槽得少一截，否则「吸上来的水」是凭空造的
    const waterLoss = new Map<string, number>();
    for (const acc of suckToVessel.values()) {
      if (acc.troughId) waterLoss.set(acc.troughId, (waterLoss.get(acc.troughId) ?? 0) + acc.mL);
    }
    // 炸裂即断热（2026-12-13 测评 4.1）：容器都没了，火不能还烧着。
    // 旧实现只把 status 改成 broken，heatings 与 heater.lit 原样留着 → 本生灯继续冒火、
    // HUD 继续读「加热中 · 温度实时演化」，后果与反馈自相矛盾。
    // 热源对必须和 status 在**同一个 set** 里拆掉，不给「渲染比状态慢一拍」留窗口。
    const brokenIds = new Set(
      [...patches.entries()].filter(([, p]) => p.status === "broken").map(([id]) => id));
    // 与本拍写回同源：热源对从「这一拍开始时的 heatings」派生，再和 status 一次写完。
    const heatingsBefore = get().heatings;
    const deadHeaters = new Set(
      heatingsBefore.filter((p) => brokenIds.has(p.vesselId) || brokenIds.has(p.heaterId))
        .map((p) => p.heaterId));
    const survivingHeatings = heatingsBefore.filter(
      (p) => !brokenIds.has(p.vesselId) && !brokenIds.has(p.heaterId));
    set((s0) => ({
      items: s0.items.map((it) => {
        if (deadHeaters.has(it.instance_id)) return { ...it, lit: false };
        const suck = suckToVessel.get(it.instance_id);
        if (suck && suck.mL > 0) {
          const p = patches.get(it.instance_id) ?? {};
          const contents = (it.contents ?? []).map((c) => ({ ...c }));
          const w = contents.find((c) => c.compound_id === "water");
          if (w) w.volume_L += suck.mL / 1000;
          else contents.push({ compound_id: "water", concentration_mol_L: 0, volume_L: suck.mL / 1000 });
          return { ...it, ...p, volume_mL: (it.volume_mL ?? 0) + suck.mL, contents };
        }
        const acc = gasToJar.get(it.instance_id);
        if (acc) {
          // 气占据的是瓶口几何容积（brim），不是标称刻度 250 mL
          const cap = gasJarBrimOf(it);
          const prev = it.collected_gas ?? { kind: "co2" as const, volume_mL: 0, purity: 0, purged_mL: 0 };
          // 第一次进气时定「这瓶收的是什么」：进场的气以哪种为主就记哪种。
          // 定下来就不再改口——纯度是累计账，中途改 kind 等于把历史丢掉。
          const kind: "co2" | "h2" | "o2" = prev.purged_mL > 0
            ? prev.kind
            : (acc.h2v > acc.co2v ? "h2" : "co2");
          const targetMl = kind === "h2" ? acc.h2v : acc.co2v;
          const purged = prev.purged_mL + acc.v;
          const volume = Math.min(cap, prev.volume_mL + acc.v);
          const water = Math.max(0, cap - volume);
          return {
            ...it,
            volume_mL: water,
            contents: water > 0.5
              ? [{ compound_id: "water", concentration_mol_L: 1.0, volume_L: water / 1000 }]
              : [],
            collected_gas: {
              kind, volume_mL: volume,
              // 排水法只进不出：纯度 = 累计账，不是 1−exp 那种「冲久了就纯」
              purity: collectedGasPurity(prev, targetMl, acc.v),
              purged_mL: purged,
            },
          };
        }
        const back = waterBack.get(it.instance_id);
        if (back) return { ...it, water_mL: (it.water_mL ?? 0) + back };
        const loss = waterLoss.get(it.instance_id);
        if (loss) return { ...it, water_mL: Math.max(0, (it.water_mL ?? 0) - loss) };
        const p = patches.get(it.instance_id);
        if (dropIds.has(it.instance_id)) {
          return {
            ...it,
            mounted_on: undefined, mount_depth_mm: undefined, mount_coax_mm: undefined,
            x_mm: it.x_mm + 46, z_mm: it.z_mm + 26,
          };
        }
        if (ejectIds.has(it.instance_id)) {
          // 离开瓶口，挂在瓶口位置等场景层接手：x_mm/z_mm 暂时还是瓶的位置，
          // 落地后由 `landEjected` 写回真实落点（不再「瞬移到 +70」）。
          const plan = ejectPlan.get(it.instance_id);
          return {
            ...it, ...(p ?? {}),
            mounted_on: undefined, mount_depth_mm: undefined, mount_coax_mm: undefined,
            eject: plan,
          };
        }
        return p ? { ...it, ...p } : it;
      }),
      joints: s0.joints.filter((j) => !ejectIds.has(j.guest_id) && !dropIds.has(j.guest_id)),
      notice: brokenIds.size
        ? { text: "容器炸裂：热源已熄灭，碎片散落在台面（损坏的玻璃不能再加热）", at: Date.now() }
        : ejectIds.size
          ? { text: "塞子被顶飞了 —— 里面憋住的气把塞子顶开了（塞得越紧越容易发生）", at: Date.now() }
          : s0.notice,
      debris: born.length ? [...s0.debris, ...born] : s0.debris,
      selectedId: s0.items.some((it) => it.instance_id === s0.selectedId
        && patches.get(it.instance_id)?.status === "broken") ? null : s0.selectedId,
      heatings: survivingHeatings,
      heating: survivingHeatings[0] ?? null,
      mode: survivingHeatings.length > 0 ? "heating" : (s0.mode === "heating" ? "idle" : s0.mode),
      // 搅拌棒插在破杯子里同样是「状态挂着没清」：杯没了，搅拌也得停
      stirring: s0.stirring && brokenIds.has(s0.stirring.vesselId) ? null : s0.stirring,
    }));

    for (const j of ejected) {
      void get().reportOp("stopper_eject", {
        target_instance_id: j.host_id,
        payload: { joint_id: j.joint_id, joint_type: j.kind, seal_quality: j.seal_quality },
      });
    }
    if (born.length) {
      const first = born[0]!;
      void get().reportOp("burst", {
        target_instance_id: first.vessel_id,
        payload: { debris_count: born.length, shard_mass_g: Math.round(first.mass_g * 100) / 100 },
      });
    }
  },

  sweepDebris: (vesselId) => set((s) => ({
    debris: s.debris.filter((d) => d.vessel_id !== vesselId),
  })),

  connectWs: () => {
    stateWsRefs += 1;
    set({ wsStatus: stateWs ? "on" : "connecting" });
    openStateSocket();
    return () => {
      stateWsRefs = Math.max(0, stateWsRefs - 1);
      if (stateWsRefs === 0) {
        window.clearTimeout(reconnectTimer);
        // CONNECTING 时不要 close：浏览器会报 “WebSocket is closed before the connection
        // is established”（React 严格模式会挂载→卸载→再挂载）。让它连上；下一次挂载
        // 直接复用同一条连接，`openStateSocket` 的 stateWs 守卫会拦住重复建连。
        if (stateWs?.readyState === WebSocket.OPEN) {
          stateWs.close();
          stateWs = null;
        }
      }
    };
  },
}));

/**
 * 建立容器状态 WS（含断线退避重连）。
 * 断线不重连会让「求解器已推演、界面停在旧读数」且无任何提示——这是一个静默失效。
 */
function openStateSocket(): void {
  if (stateWs) return;
  const proto = location.protocol === "https:" ? "wss" : "ws";
  try {
    const socket = new WebSocket(`${proto}://${location.host}/ws`);
    stateWs = socket;
    socket.onopen = () => {
      reconnectDelay = 1500;
      for (const it of useLab.getState().items) {
        socket.send(JSON.stringify({ type: "subscribe", channel: "container_state", container_id: it.instance_id }));
      }
      useLab.setState({ wsStatus: "on" });
    };
    socket.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          type?: string; container_id?: string; speciation?: SolutionSpeciation; directives?: PhenomenonDirective[];
        };
        if (msg.type === "container_state" && msg.container_id && msg.speciation) {
          const panel = fromSpeciation(msg.speciation);
          panel.phenomena = msg.directives ?? [];
          syncEmulsionFromDirectives(msg.container_id, panel.phenomena, false);
          useLab.setState((s) => ({
            panelByContainer: { ...s.panelByContainer, [msg.container_id!]: panel },
            speciationById: { ...s.speciationById, [msg.container_id!]: msg.speciation! },
            selectedPanel: s.selectedId === msg.container_id ? panel : s.selectedPanel,
            items: s.items.map((it) => {
              if (it.instance_id !== msg.container_id) return it;
              // 后台推送：只同步固相**列表**（mol 以求解器为准），不动溶液体积——
              // 体积已在同步 HTTP 结算时按 delta 扣过，这里再扣一次就是双记。
              // 下一次操作求解会用 present_phases 把两者重新对齐。
              const applied = applyPrecipitates(
                it.volume_mL, msg.speciation!.precipitates ?? [], it.precipitates ?? []);
              return {
                ...it,
                precipitates: applied.precipitates,
                ...(panel.densityGml ? { solution_density_g_ml: panel.densityGml } : {}),
              };
            }),
          }));
        }
      } catch { /* 忽略心跳/回显 */ }
    };
    socket.onerror = () => useLab.setState({ wsStatus: "error" });
    socket.onclose = () => {
      stateWs = null;
      useLab.setState({ wsStatus: "off" });
      if (stateWsRefs > 0) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = window.setTimeout(openStateSocket, reconnectDelay);
        reconnectDelay = Math.min(10000, reconnectDelay * 1.6);
      }
    };
  } catch {
    useLab.setState({ wsStatus: "error" });
  }
}

/** 求解一个容器（倾倒结束/操作后调用）：只认 gateway，数值零加工。 */
export async function solveContainer(containerId: string): Promise<void> {
  const target = useLab.getState().items.find((i) => i.instance_id === containerId);
  if (!target || target.contents.length === 0) return;
  const stirring = useLab.getState().stirring;
  const stirringOn = (id: string) => stirring?.vesselId === id && Math.abs(stirring.rateRadS) > 0;
  const stirringRate = (id: string) => (stirringOn(id) ? stirring!.rateRadS : 0);
  const stirred = stirringOn(containerId);
  useLab.setState({ loading: true, error: null });
  // 容器里已有的固相随请求回传：求解器据此从元素总量里扣除已沉淀部分、并允许回溶。
  // 不回传 → 沉淀量会被重复计算；回传但不扣元素 → 析出量翻倍（两种都是静默的守恒破坏）。
  // age_s 让求解器能判断亚稳相是否该陈化（文石 → 方解石）：前端只有"生成了多久"，
  // 由每 250 ms 的时钟记，不交给求解器存状态。
  const present = (target.precipitates ?? []).map((p) => ({
    phase_name: p.phase_name, mol: p.mol, age_s: p.age_s ?? 0,
  }));
  try {
    const res = await fetch("/api/v1/bench/container-state", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        container_id: containerId, substances: target.contents,
        present_phases: present,
        // 用这个容器最近一次被倒入时的真实方向（缺省才是酸入水）
        addition_order: target.addition_order ?? "acid_into_water",
        // 015：溶液体色的光程 = 当前液层高度（半满与满杯颜色不同是物理必然）
        path_mm: pathMmOf(target),
        // 018：搅拌输入（真实手势转速 ω，非固定档位）供乳化带物理派生；无搅拌则清晰界面。
        // 搅拌半径 20 mm 是棒在杯内偏离轴心的距离（见 dragTo 搅拌分支），浸入 50 mm 为液柱量级。
        ...(stirred
          ? { stir: {
              omega_rad_s: Math.abs(stirringRate(target.instance_id)),
              radius_mm: 20, immersion_mm: 50, volume_mL: target.volume_mL,
            } } : {}),
        // 017：redox 走瞬时平衡，无时间轴参数；求解器由电对数据算条件电势与限度。
      }),
    });
    if (!res.ok) throw new Error(`求解 HTTP ${res.status}`);
    const state = await res.json() as { speciation: SolutionSpeciation; directives: PhenomenonDirective[] };
    const spec = state.speciation;
    const panel = fromSpeciation(spec);
    panel.phenomena = state.directives;
    syncEmulsionFromDirectives(containerId, state.directives, stirred);

    // 固相记账：溶液体积随析出/回溶变化，固相列表以求解器为准（前端不重算 mol）。
    const applied = applyPrecipitates(
      target.volume_mL, spec.precipitates ?? [], target.precipitates ?? []);
    // 固相溶解产气（014）：碳酸钙遇酸 → CO₂。摩尔数来自求解器卡计量，前端只搬运。
    const gasCo2 = (spec.gas_release ?? [])
      .filter((g) => g.compound_id === "co2")
      .reduce((m, g) => m + (g.mol ?? 0), 0);
    if (gasCo2 > 0) {
      addPendingGas(containerId, { co2: gasCo2 });
      // 气泡强度：摩尔 → 标准体积（24.5 L/mol @298K）→ 可数气泡频率（与检漏同一换算）
      const flowMlS = (gasCo2 * 24500) / 1.0;
      reactionBubble.set(containerId, Math.max(1, bubbleRatePerS(flowMlS / 1e6)));
      reactionBubbleAt.set(containerId, performance.now());
    }

    useLab.setState((s) => ({
      panelByContainer: { ...s.panelByContainer, [containerId]: panel },
      speciationById: { ...s.speciationById, [containerId]: spec },
      selectedPanel: s.selectedId === containerId ? panel : s.selectedPanel,
      // 溶液密度回写容器：天平载荷与体积核算都读它（不写死 1.0）
      items: s.items.map((it) => it.instance_id === containerId
        ? {
            ...it,
            volume_mL: applied.volume_mL,
            precipitates: applied.precipitates,
            ...(panel.densityGml ? { solution_density_g_ml: panel.densityGml } : {}),
          }
        : it),
      loading: false,
    }));
  } catch (err) {
    useLab.setState({ error: err instanceof Error ? err.message : "求解失败", loading: false });
  }
}

/** 当前流速（mL/s）：供水流柱视觉与 HUD 溯源。 */
export function currentFlow(item: BenchItem): number {
  return flowRate({ volume_mL: item.volume_mL, tilt_deg: item.tilt_deg }, physicsGeometryOf(item));
}

/** 开发期测试钩子（仅 DEV，生产构建 tree-shake）：供视觉基线脚本读取台面状态，不注入任何数值。 */
// `?.` 与 window 守卫：让 store 能在 Node（门禁用例）里 import，不因缺少 Vite 注入而炸。
if (import.meta.env?.DEV && typeof window !== "undefined") {
  (window as unknown as Record<string, unknown>).__stLab = useLab;
  // 纯函数出口：脚本若要复算天平读数/载荷，直接用页面这一份模块，
  // 不要 `import('/src/lab.ts')`——那会让 Vite 新建一个模块实例、
  // 重新执行 `window.__stLab = useLab`，把页面 store 换成空 store。
  (window as unknown as Record<string, unknown>).__stDev = () => deviceStore;
  (window as unknown as Record<string, unknown>).__stLib = {
    balanceReadingOf, itemLoadMassG, emptyMassOf, onPanOf, shapeOf, toolBaseYOf, solveContainer,
    // 门禁用：占地投影与自动落位是同一份实现，测试不另写一套矩形相交
    footprint,
    // 016 提纯读数：纯函数、只读台面数据。脚本用它复算收率/纯度/已析出分数，
    // 与玩家看到的 HUD 是**同一份实现**——不是另写一套公式来「验证」自己。
    chargeYieldOf, cakePurityOf, crystallizedFractionOf, molarMassAnhydrous,
    // 016 诊断出口：脚本要判断「为什么没起晶」时，用它复算 σ 与阈值，
    // 而不是在采集脚本里重写一份 CNT/溶解度（那样两边会各说各话）。
    crystallizationStep, saturationAnhydrousPer100g, dissolvedAnhydrousMassG, waterMassG,
  };
}
