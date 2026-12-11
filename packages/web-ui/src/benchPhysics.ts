/**
 * benchPhysics.ts — 倾角倾倒的操作物理（008）
 *
 * 职责边界：本模块只做「玩家手势 → 容器倾角 → 流速 → 转移体积」的**操作层物理**，
 * 不碰任何化学数值（pH/浓度/产物一律由 gateway 求解，见 lab.ts）。倾倒体积是操作
 * 产生的物理量，不是预设配比——这是它与旧范式「体积滑条」的本质区别。
 *
 * 物理口径（已裁决，写入 04 §十二；012 正立面重力轴重定义）：
 * - 场景为正立面主视图：重力恒定竖直向下，容器立于台面基线。
 * - 倾角 = 指针相对容器中心的方位角（正上方为 0°，向右为正）——方位角定义与坐标系无关，正立面下依然成立。
 * - 液面世界水平：表现层容器 rotate(θ)、内容层 rotate(−θ) 抵消（本模块只给角度）；
 *   正立面下重力沿屏幕竖直轴，液面水平语义即"内容层不随容器倾斜"。
 * - 临界角：倾斜到液面触及瓶口才流出；填充越满临界角越小（来自容器几何）。
 * - 流速：托里拆利 v=√(2gh) × 开口有效面积 Cd·A，对时间积分得体积；单调、来源可追溯。
 * - 黏度为表现层近似，暂不引入（不虚构物性数值）。
 *
 * 参数 g（重力加速度）、Cd（流量系数）为物理常数、带来源，不进化学事实层、不冒充求解结果。
 */

/** 重力加速度 m/s²（NIST 标准值，物理常数非化学数值）。 */
export const G_M_S2 = 9.80665;
/** 孔口流量系数 Cd（薄壁孔口工程常用近似 0.61，表现层物理近似、标注来源）。 */
export const DISCHARGE_COEFF = 0.61;

/** 器材几何（mm）：来自 apparatus 卡容量与写实 SVG 比例，用于倾角物理。 */
export interface VesselGeometry {
  /** 容器口径（瓶口宽度）mm */
  mouthWidth_mm: number;
  /** 容器有效高度 mm */
  height_mm: number;
  /** 满容量 mL（= cm³），来自 apparatus 卡 capacity_mL */
  capacity_mL: number;
}

/** 容器操作态：填充体积 + 倾角。 */
export interface PourState {
  /** 当前体积 mL */
  volume_mL: number;
  /** 容器倾角（度，正为向右倾） */
  tilt_deg: number;
}

/** 单次倾倒积分结果。 */
export interface PourFlow {
  /** 是否已越过临界角、开始流出 */
  pouring: boolean;
  /** 临界角（度） */
  criticalAngle_deg: number;
  /** 瞬时流速 mL/s */
  flow_mL_s: number;
  /** 本次积分转移体积 mL */
  transferred_mL: number;
  /** 有效液柱高 mm（流速物理输入，供面板溯源） */
  head_mm: number;
}

const RAD = Math.PI / 180;

/**
 * 指针相对容器中心的方位角 → 容器倾角（度）。
 * 约定：指针在容器正上方 = 0°；向右 = 正值；向左 = 负值。
 * 用 atan2(dx, −dy)：正上方 (dx=0, −dy>0)→0°，正右 (dx>0,−dy=0)→+90°。
 */
export function tiltFromPointer(
  centerX: number, centerY: number, pointerX: number, pointerY: number,
  maxTilt_deg = 135,
): number {
  const dx = pointerX - centerX;
  const dy = pointerY - centerY;
  if (dx === 0 && dy === 0) return 0;
  const angle = Math.atan2(dx, -dy) / RAD; // [-180,180]，正上方为 0
  return Math.max(-maxTilt_deg, Math.min(maxTilt_deg, angle));
}

/** 填充率 0..1（体积/容量），夹紧防越界。 */
export function fillRatio(state: PourState, geo: VesselGeometry): number {
  if (geo.capacity_mL <= 0) return 0;
  return Math.max(0, Math.min(1, state.volume_mL / geo.capacity_mL));
}

/**
 * 液层高度 mm（= 溶液体色的光程，spec-015）。
 *
 * 与 04 §5.1「液面高度由体积与器型截面积积分得出」同一套口径：器型以
 * 体积/容量 × 有效高度给液面（直壁容器精确，锥形器型是已知近似）。
 * 这个值既驱动液体网格的裁剪，也随求解请求发给求解侧做 Beer–Lambert——
 * **同一个数**，否则「看到的液面」和「算出的颜色」会各说各话。
 */
export function liquidHeightMm(state: PourState, geo: VesselGeometry): number {
  if (geo.height_mm <= 0) return 0;
  return Math.max(0, Math.min(geo.height_mm, fillRatio(state, geo) * geo.height_mm));
}


/**
 * 临界角（度）：倾斜到液面触及瓶口才流出。
 * 世界坐标液面水平；容器倾斜 θ 后倾倒侧液面相对容器壁抬升 ≈ (mouthWidth/2)·tan(θ)。
 * 当抬升量 ≥ 液面到瓶口的余量 (1−fill)·height 时开始溢出：
 *   tan(θc) = (1−fill)·height / (mouthWidth/2)
 * 填充越满（fill→1）θc→0；空杯 θc→大。来自几何、无硬编码角度阈值。
 */
export function criticalAngleDeg(state: PourState, geo: VesselGeometry): number {
  const fill = fillRatio(state, geo);
  const halfMouth = Math.max(geo.mouthWidth_mm / 2, 1e-6);
  const headroom = (1 - fill) * geo.height_mm;
  return Math.atan(headroom / halfMouth) / RAD;
}

/**
 * 有效溢流高差 head（mm）：倾斜后**倾倒侧液面高出瓶口最低点**的垂直量。
 *
 * 几何：倾斜 θ 后，瓶口一侧的液面相对容器轴线抬升 `(mouthWidth/2)·tanθ`；
 * 抬升量超过液面到瓶口的余量 `(1−fill)·height` 时开始溢出，超出量即驱动力。
 *
 * 早期实现用 `halfMouth·(sinθ − sinθc)`，在 θ=90° 时恰好给出最大值，而物理上
 * 瓶轴水平时瓶口与液面等高、流速应趋零——结果是「倒到一半就停、永远倒不空」。
 * 现在 θ→90° 时溢流楔形达到液面高度本身，驱动力取上限即液柱高，可正常倒空。
 */
export function effectiveHeadMm(state: PourState, geo: VesselGeometry): number {
  const fill = fillRatio(state, geo);
  if (fill <= 0) return 0;
  const level = fill * geo.height_mm;
  const halfMouth = Math.max(geo.mouthWidth_mm / 2, 1e-6);
  // 90° 为几何上限：再倾斜不会增加溢流楔形（tan 在此发散，故夹到 89.99°）
  const theta = Math.min(Math.abs(state.tilt_deg) * RAD, Math.PI / 2 - 1e-4);
  const headroom = Math.max(0, (1 - fill) * geo.height_mm);
  const overflow = halfMouth * Math.tan(theta) - headroom;
  if (overflow <= 0) return 0;
  return Math.min(level, overflow);
}

/**
 * 托里拆利瞬时流速（mL/s）：v=√(2gh)，Q=Cd·A·v。
 * head_mm→m，开口面积取瓶口宽 × 等效缝宽（随倾角增大）mm²→m²，Q(m³/s)→mL/s。
 * 缝宽用 head 与口径的较小者近似（液面越高开口越充分），保证单调且不为负。
 */
export function flowRate(state: PourState, geo: VesselGeometry): number {
  const head_mm = effectiveHeadMm(state, geo);
  if (head_mm <= 0) return 0;
  const head_m = head_mm / 1000;
  const v = Math.sqrt(2 * G_M_S2 * head_m); // m/s
  const aperture_mm = Math.min(head_mm, geo.mouthWidth_mm);
  const area_m2 = (geo.mouthWidth_mm * aperture_mm) * 1e-6; // mm² → m²
  const q_m3_s = DISCHARGE_COEFF * area_m2 * v;
  return q_m3_s * 1e6; // m³/s → mL/s
}

/**
 * 对一次操作帧积分转移体积（mL）。dt 来自真实指针帧间隔，非预设。
 * 转移量不会超过源容器现有体积（物理约束）。
 */
export function integratePour(
  state: PourState, geo: VesselGeometry, dt_s: number,
): PourFlow {
  const thetaC = criticalAngleDeg(state, geo);
  const flow = flowRate(state, geo);
  const dt = Math.max(0, Math.min(dt_s, 0.1)); // 单帧上限 100ms，防卡顿导致跳变
  const transferred = Math.min(state.volume_mL, flow * dt);
  return {
    pouring: flow > 0,
    criticalAngle_deg: thetaC,
    flow_mL_s: flow,
    transferred_mL: transferred,
    head_mm: effectiveHeadMm(state, geo),
  };
}

/**
 * 液面层抵消角度（度）：容器旋转 tilt 时液面层旋转 −tilt 保持世界水平。
 * 表现层据此设 CSS transform，液面相对容器壁呈真实倾斜。
 */
export function liquidCounterRotation(tilt_deg: number): number {
  return -tilt_deg;
}

/* ==================================================================== */
/* 精细操作物理（spec-010）：称量 / 取样 / 溶解 / 逐滴                     */
/*                                                                      */
/* 与 008 的倾倒物理同一层：只做「玩家手势 → 物理量」的换算，不碰化学平衡。   */
/* 平衡（pH/物种）由 gateway 求解；本模块产出的是**操作层的量与速率**。      */
/* ==================================================================== */

/** 玻尔兹曼常数 J/K（CODATA 2018）。 */
export const K_B = 1.380649e-23;

/** 水的动力黏度 Pa·s（Vogel 型关联，NIST 常用式，0–100 °C 误差 <2%）。 */
export function waterViscosityPaS(tempK: number): number {
  const t = Math.min(373.15, Math.max(273.15, tempK));
  return 2.414e-5 * Math.pow(10, 247.8 / (t - 140));
}

/**
 * 搅拌流场折算到颗粒-流体等效滑移速度的比例。
 *
 * 玻璃棒端线速度是**流体整体运动**的量级，颗粒基本随流体一起转，真正驱动传质的
 * 是微尺度滑移。直接拿棒端速度做 Re 会把传质系数高估一个量级（实测 Sh 会到 70+，
 * 而真实搅拌对溶解只加速 3–5 倍）。取 2% 折算并标注为表现层近似，标定目标是
 * 「搅拌相对静置加速 3–5 倍」——这是可观测、可断言的量。
 */
export const STIR_SLIP_RATIO = 0.02;

/** 药匙按压到满勺所需时长 s（手感参数，非物理常数；填充率随时间线性蓄积）。 */
export const SPOON_FULL_HOLD_S = 1.2;

/**
 * 25 °C 水的表面张力 N/m（CRC Handbook of Chemistry and Physics, 90th ed., 6-8）。
 * 稀溶液按水的值取：溶质对 σ 的影响在 1 % 量级，对滴体积是一阶小量，
 * 而 Tate 定律本身对滴管口湿润性的敏感度远大于此——不为此虚构逐物质 σ。
 */
export const SURFACE_TENSION_WATER_N_M = 0.072;

/**
 * 按住胶头时持续挤出的空气体积流率 mL/s（**手势映射常数，非物理量**）。
 *
 * 为什么用「排量」而不是「滴数/秒」：滴管出液的真实耦合是「挤出的空气体积 = 滴出的液体体积」，
 * 所以频率 = 排量 / V_drop。尖端粗 → 滴大而稀、尖端细 → 滴小而密，而**总流量不变**。
 * 写成「每秒 N 滴」会把这个物理关系拍平，换了滴管口径总量也跟着错。
 * 取值标定：0.06 mL/s ÷ 0.0277 mL/滴 ≈ 2.2 滴/s，3 s 约 6.5 滴（验收要求 ≥ 5 滴）。
 */
export const DROPPER_DISPLACEMENT_ML_PER_S = 0.06;

/** 吸液充盈时长 s（把手放开后液柱升满容量所需时间；手感参数，非物理常数）。 */
export const DROPPER_FILL_S = 1.2;

/** 溶解度曲线点（来自事实层 compound.properties.solubility_curve）。 */
export interface SolubilityPoint {
  temperature_K: number;
  g_per_100g_water: number;
}

/**
 * 溶解度插值（分段线性）：g 无水物 / 100 g 水。
 * 超出曲线范围按端点钳制（不外推——外推溶解度是伪科学）。
 */
export function solubilityAt(curve: readonly SolubilityPoint[], tempK: number): number {
  if (curve.length === 0) return 0; // 无曲线 = 不溶（金属/惰性固体，011）
  const first = curve[0]!;
  const last = curve[curve.length - 1]!;
  if (tempK <= first.temperature_K) return first.g_per_100g_water;
  if (tempK >= last.temperature_K) return last.g_per_100g_water;
  for (let i = 1; i < curve.length; i++) {
    const a = curve[i - 1]!;
    const b = curve[i]!;
    if (tempK >= a.temperature_K && tempK <= b.temperature_K) {
      const span = b.temperature_K - a.temperature_K;
      if (span <= 0) return b.g_per_100g_water;
      const t = (tempK - a.temperature_K) / span;
      return a.g_per_100g_water + (b.g_per_100g_water - a.g_per_100g_water) * t;
    }
  }
  return last.g_per_100g_water;
}

/**
 * 溶解焓 kJ/mol：由溶解度曲线的 van't Hoff 斜率反算。
 *   d ln C / d(1/T) = −ΔH/R  →  ΔH = −R · d ln C / d(1/T)
 * 正值为吸热（升温更溶），负值为放热（如石膏高温段）。
 *
 * 为什么用**滑动窗口最小二乘**而不是相邻两点差商：事实层的溶解度表是分段实测点，
 * 相邻两点在天平精度内可能同值（NaCl 在 293.15 与 298.15 都是 35.9 g/100 g），
 * 差商在那一段直接给出 ΔH = 0——室温下溶解 1 g 食盐一点都不吸热，这与物理不符。
 * 窗口内多点回归把这种量化噪声摊平，仍然只依赖已签核的曲线本身，不引入新常数。
 *
 * 已知偏差：溶解度斜率法给的是**微分**溶解焓，且被活度项污染，对溶解度几乎不随
 * 温度变的盐（NaCl）会低估到 1–2 kJ/mol（积分量热值约 3.9）。方向正确、量级偏小，
 * 已在 D-010-02 标注；不为此虚构逐物质 ΔH 常数（那需要独立的量热一手源）。
 */
export function dissolutionEnthalpyKJPerMol(
  curve: readonly SolubilityPoint[], tempK: number, R = 8.314462618, windowK = 12,
): number {
  const valid = curve.filter((p) => p.g_per_100g_water > 0);
  if (valid.length < 2) return 0;
  let pts = valid.filter((p) => Math.abs(p.temperature_K - tempK) <= windowK);
  if (pts.length < 3) {
    pts = [...valid]
      .sort((a, b) => Math.abs(a.temperature_K - tempK) - Math.abs(b.temperature_K - tempK))
      .slice(0, 3);
  }
  // 最小二乘：y = ln C 对 x = 1/T 回归，斜率即 −ΔH/R
  const n = pts.length;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const p of pts) {
    const x = 1 / p.temperature_K;
    const y = Math.log(p.g_per_100g_water);
    sx += x; sy += y; sxx += x * x; sxy += x * y;
  }
  const denom = n * sxx - sx * sx;
  if (Math.abs(denom) < 1e-18 * Math.max(1, n * sxx)) return 0;
  const slope = (n * sxy - sx * sy) / denom;
  return (-R * slope) / 1000;
}

/**
 * 药匙填充率 0..1：按压蓄积（按住时长线性上升，到 SPOON_FULL_HOLD_S 满勺）。
 * 松手即定——一次手势得到一份量，量由手的动作产生，不是按钮给定的数。
 */
export function spoonFillFromHold(holdS: number, fullHoldS = SPOON_FULL_HOLD_S): number {
  if (fullHoldS <= 0) return 1;
  return Math.max(0, Math.min(1, holdS / fullHoldS));
}

/** 勺内质量 g = 勺容 mL × 堆密度 g/mL × 填充率。 */
export function spoonMassG(fillRatio: number, spoonVolume_mL: number, bulkDensity_g_ml: number): number {
  return Math.max(0, Math.min(1, fillRatio)) * spoonVolume_mL * bulkDensity_g_ml;
}

/** Beverloo 颗粒流常数（Beverloo et al., 1961, Chem. Eng. Sci. 15:260）。 */
export const BEVERLOO_C = 0.58;
export const BEVERLOO_K = 1.4;

/**
 * 固体颗粒流质量流率 g/s（Beverloo 定律）：
 *   W = C · ρ_bulk · √g · (D − k·d)^2.5
 * D 为有效孔径（随倾角投影），d 为粒径；D ≤ k·d 时拱桥堵塞、流率为 0（真实且可玩）。
 */
export function beverlooMassFlowGPerS(
  orifice_mm: number, particle_mm: number, bulkDensity_g_ml: number,
): number {
  const d = Math.max(0, orifice_mm) / 1000;
  const p = Math.max(1e-6, particle_mm) / 1000;
  const eff = d - BEVERLOO_K * p;
  if (eff <= 0) return 0;
  const rho = bulkDensity_g_ml * 1000; // g/mL → kg/m³
  const w_kg_s = BEVERLOO_C * rho * Math.sqrt(G_M_S2) * Math.pow(eff, 2.5);
  return w_kg_s * 1000; // kg/s → g/s
}

/**
 * 单滴体积 mL（Tate 定律）：V = π · d_tip · σ / (ρ · g)
 * d_tip 为尖端外径 mm、σ 表面张力 N/m、ρ 密度 g/mL。
 * 水 σ=0.072 N/m、d_tip=1.2 mm → 0.0277 mL，与真实胶头滴管同量级。
 */
export function tateDropVolumeMl(
  tipOuter_mm: number, sigma_N_m: number, density_g_ml: number,
): number {
  const d = Math.max(1e-6, tipOuter_mm) / 1000;
  const rho = Math.max(1e-6, density_g_ml) * 1000; // g/mL → kg/m³
  const v_m3 = (Math.PI * d * sigma_N_m) / (rho * G_M_S2);
  return v_m3 * 1e6; // m³ → mL
}

/** 传质系数计算结果（全部无量纲/国际单位，供面板与断言溯源）。 */
export interface MassTransfer {
  /** 分子扩散系数 m²/s（随温度按 SE 温度标定外推） */
  diffusivity_m2_s: number;
  /** 颗粒雷诺数 */
  reynolds: number;
  /** 施密特数 */
  schmidt: number;
  /** 舍伍德数（Ranz–Marshall，静止时下限 2） */
  sherwood: number;
  /** 传质系数 m/s */
  kc_m_s: number;
}

/**
 * 传质系数：Ranz–Marshall 关联 + Stokes–Einstein 温度标定。
 *
 * 关键修正：D_AB **不能**用 SE 从颗粒半径算——SE 里的是溶质分子/离子半径（~0.2 nm），
 * 用 Sauter 粒径（0.35 mm）当 r 会把 D 算小 6 个数量级。所以取事实层的实测
 * `diffusivity_m2_s`（25 °C 文献值）作锚，SE 只用来做温度/黏度外推：
 *   D(T) = D_298 · (T/298.15) · (μ_298/μ_T)
 * 这与 SE 的物理含义一致（D ∝ T/μ），又不会丢掉实测值。
 */
export function massTransfer(params: {
  d32_mm: number;
  diffusivity_m2_s: number;
  /** 颗粒-流体等效滑移速度 m/s（静止为 0） */
  slipVelocity_m_s: number;
  temperature_K: number;
  /** 溶液密度 g/mL（默认 1.0，稀溶液） */
  density_g_ml?: number;
}): MassTransfer {
  const d = Math.max(1e-7, params.d32_mm) / 1000;
  const T = Math.max(273.15, Math.min(373.15, params.temperature_K));
  const mu = waterViscosityPaS(T);
  const rho = (params.density_g_ml ?? 1.0) * 1000;
  const d298 = Math.max(1e-12, params.diffusivity_m2_s);
  const dT = d298 * (T / 298.15) * (waterViscosityPaS(298.15) / mu);
  const re = (rho * Math.max(0, params.slipVelocity_m_s) * d) / mu;
  const sc = mu / (rho * dT);
  const sh = 2 + 0.6 * Math.sqrt(Math.max(0, re)) * Math.cbrt(sc);
  const kc = (sh * dT) / d;
  return { diffusivity_m2_s: dT, reynolds: re, schmidt: sc, sherwood: sh, kc_m_s: kc };
}

/** 溶解一步的输入/输出（质量口径 g，时间口径 s）。 */
export interface DissolutionInput {
  /** 未溶固体质量 g */
  solid_mass_g: number;
  /** Sauter 粒径 mm */
  d32_mm: number;
  /** 晶体真密度 g/mL（比表面积 = 6m/(ρ·d)） */
  crystal_density_g_ml: number;
  /** 当前温度下的溶解度 g 无水物 / 100 g 水 */
  solubility_g_per_100g: number;
  /** 溶液中该溶质的当量浓度 g/L（= mol/L × M） */
  bulk_conc_g_per_L: number;
  /** 传质系数 m/s */
  kc_m_s: number;
  /** 时间步 s */
  dt_s: number;
}

/**
 * Noyes–Whitney 单步溶解量（g）：
 *   dm/dt = −k_c · A · (C_s − C_b)，A = 6m/(ρ_p·d32)
 * 返回**本次可溶解的质量**（≥0）。饱和（C_b ≥ C_s）时返回 0——不溶。
 * 饱和时若 C_b > C_s（过饱和），调用方按析出处理（Gypsum 升温），本函数不负责。
 */
export function dissolutionStepG(input: DissolutionInput): number {
  const m = Math.max(0, input.solid_mass_g);
  if (m <= 0) return 0;
  const cs = Math.max(0, input.solubility_g_per_100g) * 10; // g/100g 水 → g/L（稀溶液近似 ρ=1）
  const cb = Math.max(0, input.bulk_conc_g_per_L);
  const driving = cs - cb;
  if (driving <= 0) return 0;
  const rhoP = Math.max(1e-6, input.crystal_density_g_ml) * 1000; // kg/m³
  const d = Math.max(1e-7, input.d32_mm) / 1000;
  const area = (6 * (m / 1000)) / (rhoP * d); // m²（m 由 g 换 kg）
  // 量纲：kc[m/s]·A[m²]·driving[kg/m³（1 g/L ≡ 1 kg/m³）]·dt[s] = kg
  const dm_kg = input.kc_m_s * area * driving * Math.max(0, Math.min(input.dt_s, 1));
  return Math.max(0, Math.min(m, dm_kg * 1000)); // kg → g
}

/** 天平读数：量化到分辨率；超量程返回 null（表现层显示 EEEE，不静默截断）。 */
export function balanceReading(mass_g: number, resolution_g: number, capacity_g: number): number | null {
  if (!Number.isFinite(mass_g) || mass_g > capacity_g) return null;
  const r = Math.max(1e-6, resolution_g);
  return Math.round(Math.max(0, mass_g) / r) * r;
}

/**
 * 未溶固体的堆积锥（休止角）：给定质量与堆密度求锥半径/高。
 * 圆锥体积 V = π r² h / 3，h = r·tan(θ) → r = (3V/(π tanθ))^(1/3)
 * 返回 mm；容量不足以盛下时按容器底半径钳制（剩余部分不画，但质量仍在——不虚构损失）。
 */
export function solidHeap(
  mass_g: number, bulkDensity_g_ml: number, angleOfRepose_deg: number, baseRadius_mm: number,
): { radius_mm: number; height_mm: number; volume_mL: number } {
  const v = mass_g / Math.max(1e-6, bulkDensity_g_ml); // mL = cm³
  if (v <= 0) return { radius_mm: 0, height_mm: 0, volume_mL: 0 };
  const theta = (Math.max(5, Math.min(85, angleOfRepose_deg)) * Math.PI) / 180;
  const vMm3 = v * 1000;
  const rFree = Math.cbrt((3 * vMm3) / (Math.PI * Math.tan(theta)));
  const r = Math.min(rFree, Math.max(1, baseRadius_mm));
  const h = Math.min(r * Math.tan(theta), rFree * Math.tan(theta));
  return { radius_mm: r, height_mm: h, volume_mL: v };
}

