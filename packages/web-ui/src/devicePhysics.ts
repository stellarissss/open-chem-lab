/**
 * devicePhysics.ts — 装置连接、密封、漏气、压强、玻璃损毁与碎片的**纯函数层**（spec-011）
 *
 * 职责边界：本模块只做物理量换算（几何 → 密封质量 → 漏率 → 压强 → 后果），
 * 不碰化学平衡（pH/物种仍由 gateway 求解），也不依赖 Three.js / zustand，
 * 因此可被 tests/device-physics 直接 import 断言。
 *
 * 诚实计算口径：
 * - 密封质量是**乘法串联**（深度 × 同轴 × 尺寸 × 润湿），任一项归零即不密封；
 * - 漏率取黏性缝流与孔口流的较小值（串联阻力），不是写死的「每秒漏多少」；
 * - 压强由理想气体 + Antoine 水汽分压算出，漏气按摩尔数扣减；
 * - 玻璃热损判据统一到「有效温差」，有液膜钳制时正常加热永远炸不了；
 * - 碎片几何由确定性 Voronoi 预切（同状态重放同一分布），质量 = 玻璃体积 × 2.23 g/cm³。
 */

/* ============================ 物理常数（带来源） ============================ */

/** 通用气体常数 J/(mol·K)（CODATA 2018 精确值 8.314462618）。 */
export const R_J_PER_MOL_K = 8.314462618;

/** 标准大气压 Pa（NIST 定义 101325 Pa）。 */
export const P_ATM_PA = 101325;

/** 空气的动力黏度 Pa·s（NIST，20 °C）。 */
export const AIR_VISCOSITY_PA_S = 1.81e-5;
/** 空气密度 kg/m³（1 atm 20 °C，NIST）。 */
export const AIR_DENSITY_KG_M3 = 1.204;
/** 孔口流量系数（薄壁孔口工程常用 0.61）。 */
export const ORIFICE_CD = 0.61;
/** 硼硅玻璃密度 g/cm³（ISO 3585 / 厂商数据 2.23）。 */
export const BOROSILICATE_DENSITY_G_CM3 = 2.23;

/**
 * Antoine 水汽压常数（NIST WebBook，mmHg/°C，1–100 °C）：
 * log10(P_mmHg) = A − B/(C + T_C)。与 solver 侧 `thermal_constants` 同源，
 * 这里作为纯函数参数注入，避免本模块自带第二份「真理」。
 */
export interface AntoineConstants { A: number; B: number; C: number }
export const ANTOINE_WATER: AntoineConstants = { A: 8.07131, B: 1730.63, C: 233.426 };

/** 饱和水汽压 kPa（Antoine）。 */
export function saturationVaporPressureKPa(tempK: number, a: AntoineConstants = ANTOINE_WATER): number {
  const tC = Math.min(100, Math.max(1, tempK - 273.15));
  const pMmHg = Math.pow(10, a.A - a.B / (a.C + tC));
  return (pMmHg * 101.325) / 760;
}

/**
 * 液态水密度 kg/m³（IAPWS 2001 推荐式，Tanaka et al., Metrologia 38 (2001) 301）：
 * ρ = a5·(1 − (t+a1)²(t+a2) / (a3(t+a4)))，**t 为摄氏温度**（该式的约定，不是开尔文）。
 * 用于密闭容器的液体热膨胀（顶空体积随温度缩小），不是把水当不可压缩。
 */
export function waterDensityKgM3(tempK: number): number {
  const a1 = -3.983035, a2 = 301.797, a3 = 522528.9, a4 = 69.34881, a5 = 999.97495;
  const t = Math.max(-20, Math.min(100, tempK - 273.15));
  const rho = a5 * (1 - ((t + a1) ** 2 * (t + a2)) / (a3 * (t + a4)));
  return Math.max(900, Math.min(1000, rho));
}

/* ============================ 确定性抽样 ============================ */

/** FNV-1a 32 位哈希：把字符串变成稳定的种子（同状态重放同一结果）。 */
export function hash32(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** 由种子派生的 mulberry32 PRNG：序列稳定、无隐藏全局状态。 */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ============================ 密封质量 ============================ */

export type JointKind =
  | "stopper_in_neck"
  | "tube_in_stopper"
  | "tubing_over_tube"
  | "funnel_in_ring"
  | "funnel_in_mouth"
  | "paper_in_funnel"
  | "plate_on_jar"
  | "clamp_on_rod"
  | "vessel_on_gauze";

/** 接合抽样的一档（概率 + 质量区间 + 几何表现）。 */
export interface SealTier {
  /** 档位名（渲染/日志用） */
  key: "seated" | "slight" | "askew" | "riding";
  /** 抽样概率 */
  probability: number;
  /** seal_quality 区间 */
  q: [number, number];
  /** 插入深度占标称值的比例区间 */
  depth_ratio: [number, number];
  /** 同轴偏移 mm 区间（24/29 塞的尺度） */
  coax_mm: [number, number];
}

/**
 * 四档手工装配结果。概率来自常规橡胶塞装配的一次成功率量级：
 * 大多数能塞好，少数微偏（慢漏，肉眼几乎不可辨），更少明显歪，极少数骑在口沿。
 * 这不是化学数值，是**操作手感分布**，故放在物理层并标注为工程估计。
 */
export const SEAL_TIERS: readonly SealTier[] = [
  { key: "seated", probability: 0.70, q: [0.90, 1.0], depth_ratio: [0.88, 1.0], coax_mm: [0.0, 0.25] },
  { key: "slight", probability: 0.20, q: [0.55, 0.90], depth_ratio: [0.55, 0.88], coax_mm: [0.30, 1.0] },
  { key: "askew", probability: 0.08, q: [0.15, 0.55], depth_ratio: [0.30, 0.55], coax_mm: [1.0, 1.6] },
  { key: "riding", probability: 0.02, q: [0.0, 0.15], depth_ratio: [0.0, 0.12], coax_mm: [1.6, 2.2] },
];

/** 一次接合的抽样结果（质量与几何由同一次抽样派生，不各自掷骰）。 */
export interface JointSample {
  tier: SealTier["key"];
  seal_quality: number;
  insert_depth_mm: number;
  coax_offset_mm: number;
  size_fit: number;
}

/**
 * 接合抽样：种子由调用方给（现为 `${宿主}|${客件}|${种类}|${第几次尝试}`）。
 *
 * 两条手感约定：
 *  1) 同一个 seed 必得同一个样本——重放/回看时不会「换个结果」；
 *  2) 种子带**尝试次数**，所以「拔出来重塞」确实能抽到不同的档——真实手感就是这样，
 *     重塞是新手艺，不是把同一个倒霉结果再看一遍。
 * 注意：**不提供「按住时长决定质量」**——那是伪手法，会把整套检漏玩法关掉。
 */
export function sampleJoint(
  seed: string, nominalDepthMm: number, sizeFit = 1.0, wetted = false, type: JointKind = "stopper_in_neck",
): JointSample {
  void type;
  const rnd = seededRandom(hash32(seed));
  const r = rnd();
  let acc = 0;
  let tier = SEAL_TIERS[SEAL_TIERS.length - 1]!;
  for (const t of SEAL_TIERS) {
    acc += t.probability;
    if (r <= acc) { tier = t; break; }
  }
  const pick = (range: [number, number]): number => range[0] + (range[1] - range[0]) * rnd();
  const coaxLimitMm = 1.6;

  /**
   * **q 是权威，几何从 q 反解**（011 复审 P0-1）。
   *
   * 旧写法抽完档位后又独立抽深度与轴偏，再乘出 q——乘法链把四档的 q 整体
   * 下移（seated 均值 0.85，半数低于声明的 0.90）。玩家看到「塞得很正」却
   * 永远在慢漏，于是「一次塞不准」从可学习的真实退化成不可学习的随机。
   *
   * 现在先在档位声明的 q 区间里抽 q，再取档位的深度，最后**解出**轴偏：
   *   q = f_depth · f_coax · f_size · f_wet   ⇒   f_coax = q / (f_depth · f_size · f_wet)
   * 这样 sealQuality(返回的几何) 恰好等于抽到的 q，声明与行为同源。
   * 型号不合（sizeFit 低）时上限就是 sizeFit——这是几何事实，不装成手感。
   */
  const wetCap = wetted ? 1.08 : 1.0;
  const qCeil = Math.max(1e-4, Math.min(1, Math.max(0, sizeFit) * wetCap));
  const qLo = Math.min(tier.q[0], qCeil);
  const qHi = Math.min(tier.q[1], qCeil);
  const qTarget = qLo + (qHi - qLo) * rnd();

  let depthRatio = pick(tier.depth_ratio);
  let fDepth = Math.max(0, Math.min(1, depthRatio));
  let denom = fDepth * Math.max(1e-4, sizeFit) * wetCap;
  // 深度不够撑起这个 q 时，把塞子压得更深（seated 档尤其如此：q 高就是压得实）
  if (denom < qTarget) {
    fDepth = Math.min(1, qTarget / (Math.max(1e-4, sizeFit) * wetCap));
    depthRatio = fDepth;
    denom = fDepth * Math.max(1e-4, sizeFit) * wetCap;
  }
  const fCoax = Math.max(0, Math.min(1, qTarget / Math.max(1e-6, denom)));
  const coax = (1 - fCoax) * coaxLimitMm;
  const depth = nominalDepthMm * depthRatio;
  const q = sealQuality({
    insertDepthMm: depth, nominalDepthMm, coaxOffsetMm: coax,
    coaxialLimitMm: coaxLimitMm, sizeFit, wetted,
  });
  return {
    tier: tier.key,
    // 浮点反解可能差 1e-9，仍以档位区间兜底（不把误差漏给下游）
    seal_quality: Math.max(Math.min(q, qHi), qLo),
    insert_depth_mm: depth,
    coax_offset_mm: coax,
    size_fit: sizeFit,
  };
}

/**
 * 密封质量（乘法串联）：
 *   q = f_depth · f_coax · f_size · f_wet
 * 为什么必须乘：加法模型下「深度为 0 但很正」的塞子仍有一半密封度，
 * 玩家会把塞子轻轻搭在口上就以为封好了——真实橡胶塞是压进去才封。
 */
export function sealQuality(input: {
  insertDepthMm: number;
  nominalDepthMm: number;
  coaxOffsetMm: number;
  coaxialLimitMm: number;
  /** 过盈匹配度 0–1（1 = 塞号正好，0 = 完全不合） */
  sizeFit: number;
  wetted?: boolean;
}): number {
  const fDepth = Math.max(0, Math.min(1, input.insertDepthMm / Math.max(0.1, input.nominalDepthMm)));
  const fCoax = Math.max(0, Math.min(1, 1 - input.coaxOffsetMm / Math.max(0.1, input.coaxialLimitMm)));
  const fSize = Math.max(0, Math.min(1, input.sizeFit));
  // 润湿让橡胶更贴合（真实做法：塞子蘸水更好塞），封顶 1.0
  const fWet = input.wetted ? 1.08 : 1.0;
  return Math.max(0, Math.min(1, fDepth * fCoax * fSize * fWet));
}

/**
 * 尺寸匹配度：塞子锥面能否压在瓶口上。
 *
 * 24/29 橡胶塞是**锥形**的（上径 24 / 下径 17.5）：瓶口内径落在 [下径, 上径]
 * 这个区间里，塞子就压得住（橡胶有弹性，会顺着锥面挤紧），越靠上径压得越实；
 * 出区间才真的封不住——口比下径还小是塞不进，比上径还粗是整只掉进去/骑在口沿。
 *
 * 曾经把区间内的值封在 0.88，结果「塞得最正」也只能到 q≈0.88，
 * 于是 q>0.9 在数值上不可达：玩家把塞子塞到完美也永远在慢慢漏气。
 * 这是模型错，不是玩家手笨——橡胶塞压紧后是可以基本不漏的。
 */
export function stopperSizeFit(
  stopperBottomMm: number, neckInnerMm: number, stopperTopMm = stopperBottomMm + 6,
): number {
  // 橡胶塞是**锥形**的：下径小于瓶口才插得进，上径大于瓶口才卡得住。
  // 判据因此不是「两个直径相等」，而是「瓶口内径落在塞子的锥面区间里」——
  // 落在下径附近偏松（能塞到底但接触面短），越靠上径越紧（压在锥面上）。
  const top = Math.max(stopperBottomMm + 0.5, stopperTopMm);
  if (neckInnerMm < stopperBottomMm - 0.4) return 0;      // 瓶口比塞子下径小：塞不进
  if (neckInnerMm <= top) {
    const t = (neckInnerMm - stopperBottomMm) / (top - stopperBottomMm);
    return 0.95 + 0.05 * Math.max(0, Math.min(1, t));
  }
  // 瓶口比上径还粗：整只掉进去或骑在口上，基本封不住
  return Math.max(0, 0.55 - (neckInnerMm - top) / 6);
}

/* ============================ 漏气 ============================ */

/**
 * 等效缝高 mm：橡胶压缩后残余缝隙。
 *
 * h = h0 · (1 − q)²，h0 = 0.25 mm（未压缩模压公差量级）。
 * 为什么平方：q=0.9 时 h≈2.5 µm（慢漏，能检出不碍事），q=0.8 时 h≈10 µm
 * （明显漏，集气集不满），q→0 时缝高趋 0.25 mm（塞子骑沿，几乎全开）。
 * 线性 h=2.5mm·(1−q) 会让 q=0.95 的「良好密封」也漏掉半瓶气——那不符合橡胶密封。
 */
export function gapHeightMm(q: number): number {
  const clamped = Math.max(0, Math.min(1, q));
  return 0.25 * (1 - clamped) ** 2;
}

/**
 * 漏气体积流率 m³/s（标况近似）：黏性缝流与孔口流取较小值。
 *
 * Q_visc = w·h³·Δp / (12·μ·L)        矩形缝 Hagen–Poiseuille
 * Q_orif = Cd·(h·w)·√(2Δp/ρ)         孔口流
 * 小缝由黏性主导、大缝由孔口流主导，过渡自然（串联阻力取小值）。
 */
export function leakFlowM3S(params: {
  sealQuality: number;
  /** 缝长 = 瓶口周长 mm */
  perimeterMm: number;
  /** 缝深 mm（≈ 塞子插入深度或壁厚，至少 2 mm） */
  gapDepthMm: number;
  /** 压差 Pa（容器内 − 环境） */
  deltaPressurePa: number;
}): number {
  const dp = Math.max(0, params.deltaPressurePa);
  if (dp <= 0) return 0;
  const h = gapHeightMm(params.sealQuality) / 1000; // m
  const w = params.perimeterMm / 1000; // m
  const L = Math.max(2, params.gapDepthMm) / 1000; // m
  if (h <= 0) return 0;
  const qVisc = (w * h ** 3 * dp) / (12 * AIR_VISCOSITY_PA_S * L);
  const qOrif = ORIFICE_CD * (h * w) * Math.sqrt((2 * dp) / AIR_DENSITY_KG_M3);
  return Math.min(qVisc, qOrif);
}

/** 缝面积 mm²（设备图里记录的 leak_area_mm2，供 UI 与溯源）。 */
export function leakAreaMm2(perimeterMm: number, q: number): number {
  return perimeterMm * gapHeightMm(q);
}

/** 每秒气泡数：漏率 ÷ 单泡体积（气泡直径 2.6 mm → 9.2 mm³ = 9.2e-9 m³）。 */
export function bubbleRatePerS(leakM3S: number, bubbleDiameterMm = 2.6): number {
  const vBubbleM3 = ((Math.PI / 6) * bubbleDiameterMm ** 3) * 1e-9; // mm³ → m³
  return Math.max(0, leakM3S / Math.max(1e-15, vBubbleM3));
}

/* ============================ 顶空压强 ============================ */

/** 顶空气体摩尔账（按组分分开，集气纯度需要）。 */
export interface HeadspaceGas {
  /** 封入的空气 mol */
  air: number;
  /** 水汽 mol（由 Antoine 计算，不独立记账时为 0） */
  vapor: number;
  /** 反应产生的 CO₂ mol */
  co2: number;
  /** 反应产生的 H₂ mol */
  h2: number;
}

/** 顶空体积 mL：容器容量 − 液体体积（温度修正按 IAPWS 密度）。 */
export function headspaceMl(vesselCapacityMl: number, liquidMl: number, liquidTempK: number): number {
  const expansion = 1000 / waterDensityKgM3(liquidTempK); // 25 °C ≈ 1.0
  return Math.max(0, vesselCapacityMl - liquidMl * expansion);
}

/**
 * 绝对压强 Pa：P = (n_air + n_co2 + n_h2)·R·T / V_head + p_sat(T)。
 * 水汽由液面饱和给出（有液体时），不是「水汽也按空气算」。
 */
export function absolutePressurePa(params: {
  gas: HeadspaceGas;
  headspaceMl: number;
  temperatureK: number;
  /** 容器里是否有液体（无液体则没有饱和水汽源） */
  hasLiquid: boolean;
}): number {
  const vM3 = Math.max(1e-9, params.headspaceMl / 1e6);
  const nDry = params.gas.air + params.gas.co2 + params.gas.h2;
  const pDry = (nDry * R_J_PER_MOL_K * params.temperatureK) / vM3;
  const pH2O = params.hasLiquid ? saturationVaporPressureKPa(params.temperatureK) * 1000 : 0;
  return pDry + pH2O;
}

/**
 * 漏气一步：按当前压差扣减气体摩尔（组成按比例流失）。
 * 返回新的气体账与流失摩尔数。压力为表压 ≤ 0 时不再漏（空气会倒灌，简化为不漏）。
 */
export function ventStep(params: {
  gas: HeadspaceGas;
  headspaceMl: number;
  temperatureK: number;
  sealQuality: number;
  perimeterMm: number;
  gapDepthMm: number;
  dtS: number;
  /** 是否已经开口（塞子弹出/敞口）：true 时压力立即等于大气 */
  open: boolean;
}): { gas: HeadspaceGas; leakedMol: number; leakM3S: number; gaugeKPa: number } {
  const pAbs = absolutePressurePa({
    gas: params.gas, headspaceMl: params.headspaceMl,
    temperatureK: params.temperatureK, hasLiquid: true,
  });
  const gauge = pAbs - P_ATM_PA;
  if (params.open || gauge <= 0) {
    return { gas: params.gas, leakedMol: 0, leakM3S: 0, gaugeKPa: params.open ? 0 : gauge / 1000 };
  }
  const q = leakFlowM3S({
    sealQuality: params.sealQuality, perimeterMm: params.perimeterMm,
    gapDepthMm: params.gapDepthMm, deltaPressurePa: gauge,
  });
  const dmol = Math.min(
    params.gas.air + params.gas.co2 + params.gas.h2,
    (q * pAbs * params.dtS) / (R_J_PER_MOL_K * params.temperatureK),
  );
  const total = params.gas.air + params.gas.co2 + params.gas.h2;
  const f = total > 1e-12 ? dmol / total : 0;
  const gas: HeadspaceGas = {
    air: Math.max(0, params.gas.air * (1 - f)),
    vapor: params.gas.vapor,
    co2: Math.max(0, params.gas.co2 * (1 - f)),
    h2: Math.max(0, params.gas.h2 * (1 - f)),
  };
  return { gas, leakedMol: dmol, leakM3S: q, gaugeKPa: gauge / 1000 };
}

/**
 * 塞子弹出判据与初速。
 * v = (P_gauge − P_hold)·A / m（冲量按一帧 Δt 折算后除以质量，等效为压差做功的初速近似）。
 * 真实过程是压力冲量，这里用一阶近似并标注为表现层物理；判据本身（阈值）来自器材卡。
 */
export function stopperEjection(params: {
  gaugeKPa: number;
  holdKPa: number;
  stopperAreaMm2: number;
  stopperMassG: number;
}): { ejected: boolean; velocityMmS: number } {
  const excess = params.gaugeKPa - params.holdKPa;
  if (excess <= 0) return { ejected: false, velocityMmS: 0 };
  const areaM2 = params.stopperAreaMm2 * 1e-6;
  const forceN = excess * 1000 * areaM2;
  // v = F·Δt/m，Δt 取 10 ms（一个物理子步），把冲量换成初速；不写死「每秒几米」
  const v = (forceN * 0.01) / Math.max(1e-6, params.stopperMassG / 1000);
  return { ejected: true, velocityMmS: Math.max(50, Math.min(9000, v * 1000)) };
}

/* ============================ 玻璃热损 ============================ */

/** 材料热物性（来自 apparatus 卡；此处只做类型）。 */
export interface GlassMaterial {
  /** 线膨胀系数 1/K */
  cte: number;
  /** 应变点 °C */
  strainPointC: number;
  /** 热震极限 ΔT K */
  shockLimitK: number;
  /** 密度 g/cm³ */
  densityGcm3: number;
  /** 比热 J/(g·K)（硼硅 3.3 ≈ 0.75） */
  cpJgK: number;
}

export const BOROSILICATE_3_3: GlassMaterial = {
  cte: 3.3e-6, strainPointC: 515, shockLimitK: 180, densityGcm3: 2.23, cpJgK: 0.75,
};
export const SODA_LIME: GlassMaterial = {
  cte: 9.0e-6, strainPointC: 470, shockLimitK: 50, densityGcm3: 2.5, cpJgK: 0.84,
};

/**
 * 内壁温度（°C）：有液膜时被沸腾核化过热度钳制（T_liq + 15 K），
 * 没有液体时由火焰直接驱动的干壁温度给出。
 * 一个公式同时解释「正常煮水永远炸不了」与「干烧必炸」。
 */
export function innerWallTempC(params: {
  liquidTempC: number;
  dryWallTempC: number;
  hasLiquid: boolean;
  superheatK?: number;
}): number {
  if (!params.hasLiquid) return params.dryWallTempC;
  return Math.min(params.dryWallTempC, params.liquidTempC + (params.superheatK ?? 8));
}

/** 有效温差 K：内壁与最冷接触介质（液体/湿台面/空气）之差。 */
export function effectiveDeltaTK(innerC: number, contactC: number): number {
  return Math.abs(innerC - contactC);
}

/**
 * 干烧壁温一步：火焰直接加热底部玻璃。
 * dT/dt = η·P / (m_eff·cp) − k·(T − T_env)
 * m_eff 取器皿自重的 22%（火焰只作用于底部受热区），η = 0.70（火焰直冲底部，
 * 其余被烟气/对流带走），散热系数 0.15 W/K（小玻璃件自然对流）。
 * 标定目标：250 mL 硼硅烧杯（95 g）在 300 W 上约 45 s 越过 515 °C 应变点（实测 46 s）。
 * 这些是**表现层工程近似**，不冒充热传导求解；来源锚定在「量级合理 + 标定可复现」。
 */
export function dryWallStepC(params: {
  tempC: number;
  powerW: number;
  emptyMassG: number;
  material: GlassMaterial;
  ambientC: number;
  dtS: number;
  /** 火焰效率 */
  eta?: number;
  /** 自然对流散热系数 W/K（小玻璃件量级） */
  lossWPerK?: number;
}): number {
  const mEff = Math.max(1, params.emptyMassG * 0.22);
  const heatCapacity = mEff * params.material.cpJgK;
  const input = (params.eta ?? 0.70) * params.powerW;
  const loss = (params.lossWPerK ?? 0.15) * (params.tempC - params.ambientC);
  const dT = ((input - loss) / heatCapacity) * params.dtS;
  return Math.max(params.ambientC, params.tempC + dT);
}

/** 干烧损伤累积：超过应变点后按 (T−strain)/60 每秒累积，1.0 即裂。 */
export function damageStep(params: {
  damage: number;
  innerC: number;
  strainPointC: number;
  dtS: number;
}): number {
  if (params.innerC <= params.strainPointC) return Math.max(0, params.damage - params.dtS * 0.02);
  return params.damage + (params.dtS * (params.innerC - params.strainPointC)) / 60;
}

/** 热震判据：ΔT_eff 超过材料极限即瞬时开裂（确定性，不掷骰）。 */
export function thermalShockCrack(deltaTK: number, material: GlassMaterial): boolean {
  return deltaTK > material.shockLimitK;
}

/* ============================ 碎片（确定性 Voronoi） ============================ */

export interface Point2 { x: number; y: number }
export interface ShardPolygon {
  /** 多边形顶点（器皿局部坐标 mm，原点在底部中心） */
  points: Point2[];
  /** 面积占比（质量分配用） */
  areaFraction: number;
}

/** 多边形面积（鞋带公式，取绝对值）。 */
export function polygonArea(pts: readonly Point2[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
}

/** 用半平面（直线 ax+by+c ≤ 0 一侧）裁剪凸多边形（Sutherland–Hodgman）。 */
function clipHalfPlane(pts: Point2[], a: number, b: number, c: number): Point2[] {
  const out: Point2[] = [];
  const inside = (p: Point2): boolean => a * p.x + b * p.y + c <= 1e-9;
  for (let i = 0; i < pts.length; i++) {
    const cur = pts[i]!;
    const nxt = pts[(i + 1) % pts.length]!;
    const ci = inside(cur);
    const ni = inside(nxt);
    if (ci) out.push(cur);
    if (ci !== ni) {
      const d1 = a * cur.x + b * cur.y + c;
      const d2 = a * nxt.x + b * nxt.y + c;
      const t = d1 / (d1 - d2);
      out.push({ x: cur.x + (nxt.x - cur.x) * t, y: cur.y + (nxt.y - cur.y) * t });
    }
  }
  return out;
}

/**
 * 玻璃碎片预切：在器皿正立面轮廓矩形内撒种子，做 Voronoi 划分（半平面裁剪）。
 * 为什么在 2.5D 里用 Voronoi：正视图中玻璃壁是一片薄面，Voronoi 单元的形状
 * 与真实玻璃的「径向 + 同心」裂纹在视觉上同构，且质量按面积分配天然守恒。
 * 种子由内容寻址随机数给出（snapshot_id + vessel_id），同一状态重放同一分布。
 */
export function shardLayout(params: {
  widthMm: number;
  heightMm: number;
  seed: string;
  /** 期望片数（碰撞/质量约束下会夹到 6–16） */
  count?: number;
}): ShardPolygon[] {
  const rnd = seededRandom(hash32(params.seed));
  const target = Math.max(6, Math.min(16, params.count ?? 10));
  const w = Math.max(10, params.widthMm);
  const h = Math.max(10, params.heightMm);
  const margin = 1.5;
  // 种子：略去边缘，避免出现面积趋零的碎片
  const seeds: Point2[] = [];
  for (let i = 0; i < target; i++) {
    seeds.push({ x: margin + rnd() * (w - margin * 2), y: margin + rnd() * (h - margin * 2) });
  }
  const rect: Point2[] = [
    { x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h },
  ];
  const cells: ShardPolygon[] = [];
  const totalArea = w * h;
  for (let i = 0; i < seeds.length; i++) {
    const s = seeds[i]!;
    let poly = rect.map((p) => ({ ...p }));
    for (let j = 0; j < seeds.length; j++) {
      if (i === j) continue;
      const o = seeds[j]!;
      // 垂直平分线：2(o−s)·p ≤ |o|²−|s|²
      const a = 2 * (o.x - s.x);
      const b = 2 * (o.y - s.y);
      const c = s.x * s.x + s.y * s.y - o.x * o.x - o.y * o.y;
      poly = clipHalfPlane(poly, a, b, c);
      if (poly.length < 3) break;
    }
    if (poly.length < 3) continue;
    const area = polygonArea(poly);
    if (area < totalArea * 0.01) continue;
    cells.push({ points: poly, areaFraction: area / totalArea });
  }
  // 面积归一（裁剪数值误差）
  const sum = cells.reduce((s, c) => s + c.areaFraction, 0);
  if (sum > 0) for (const c of cells) c.areaFraction /= sum;
  return cells;
}

/**
 * 碎片初速 mm/s：径向（从爆心向外）+ 平面内角速度。
 * 速度区间由「超压/超温差」归一化到 1200–4200 mm/s（3–9 m/s 的物理量级），
 * 物理量越大飞得越远；不是随机喷一个固定速度。
 */
export function shardImpulse(params: {
  shard: ShardPolygon;
  centerMm: Point2;
  severity: number;
  /** 器皿中心（局部坐标） */
  originMm: Point2;
  rnd: () => number;
}): { vxMmS: number; vyMmS: number; omegaRadS: number } {
  const cx = params.shard.points.reduce((s, p) => s + p.x, 0) / params.shard.points.length;
  const cy = params.shard.points.reduce((s, p) => s + p.y, 0) / params.shard.points.length;
  const dx = cx - params.centerMm.x;
  const dy = cy - params.centerMm.y;
  const len = Math.max(1e-6, Math.hypot(dx, dy));
  const speed = 1200 + 3000 * Math.max(0, Math.min(1, params.severity));
  const jitter = 0.75 + 0.5 * params.rnd();
  return {
    vxMmS: (dx / len) * speed * jitter,
    vyMmS: (dy / len) * speed * jitter + 300,
    omegaRadS: (params.rnd() - 0.5) * 14,
  };
}

/* ============================ 气体与集气 ============================ */

/**
 * 集气纯度（完全混合模型）：C(t) = 1 − exp(−V_purged / V_jar)。
 * 排空气法乘 0.6（空气不完全混合，工程近似，标注在 UI）。
 */
export function gasPurity(purgedMl: number, jarMl: number, displacement = 1.0): number {
  if (jarMl <= 0) return 0;
  return Math.max(0, Math.min(1, 1 - Math.exp(-(purgedMl * displacement) / jarMl)));
}

/** 验满木条状态：纯度 ≥ 0.85 才给出确定结论，否则「无明显变化」。 */
export function emberTest(purity: number, gas: "co2" | "h2" | "o2"): "extinguished" | "pop" | "rekindle" | "none" {
  if (purity < 0.85) return "none";
  if (gas === "co2") return "extinguished";
  if (gas === "h2") return "pop";
  return "rekindle";
}

/**
 * 集气瓶的**累计纯度**：进出气了这么多，其中目标气体占多少（摩尔分数）。
 *
 * 为什么不用上面的 `gasPurity`（1−exp）：那个式子描述的是「排空气法」——瓶口一直
 * 敞着，进气边进边混边溢出，是单向稀释的工程近似。排水法不是这样：瓶里只有进气、
 * 没有出气（水被压出去，气留下），所以纯度只跟**累计进账**有关，不会因为「冲得久」
 * 就自动逼近 1。用 1−exp 算排水法会高估——瓶子收满时它会给出 0.99，而真实瓶子
 * 里那半分空气根本出不去。
 *
 * `prev` 是上一次的账（purity × purged 还原成「目标气体累计摩尔」），
 * `co2Ml` / `totalMl` 是这一步进账的目标气体与总体积。返回 0..1。
 */
export function collectedGasPurity(
  prev: { purity: number; purged_mL: number },
  co2Ml: number,
  totalMl: number,
): number {
  const prevPurged = Math.max(0, prev.purged_mL);
  const purged = prevPurged + Math.max(0, totalMl);
  if (!(purged > 0)) return 0;
  const prevCo2 = Math.max(0, Math.min(1, prev.purity)) * prevPurged;
  return Math.max(0, Math.min(1, (prevCo2 + Math.max(0, co2Ml)) / purged));
}

/**
 * 碳酸盐能放出多少 CO₂：CO₃²⁻ + 2H⁺ → CO₂ + H₂O，**每 mol CO₂ 要 2 mol 质子**。
 * 传进来的是「可用质子摩尔数」（各酸按元数加权求和），产气量由它封顶——
 * 酸不够时倒再多苏打也变不出气来。台面上看得见：泡沫先猛后停，停的时候瓶底还有白粉。
 */
export function carbonateYieldCapMol(protonMol: number): number {
  return Math.max(0, protonMol) / 2;
}

/**
 * 水下排气口的背压：ρg·h（h = 管口以上的水深）。
 * 单位换算后 = 9.81 · h[mm]（ρ=1000 kg/m³、g=9.81 与 mm→m 的 1/1000 正好抵掉）。
 * 管口插得越深，气越顶不动水——水封检漏和排水集气都要先付这笔「开阀费」。
 */
export function hydrostaticBackPressurePa(depthMm: number): number {
  return Math.max(0, depthMm) * 9.81;
}

/**
 * 两容器间气体转移（经导管）：Q = π·d⁴·Δp / (128·μ·L)（Hagen–Poiseuille，层流）。
 * 返回转移摩尔数（正 = 从 a 流向 b），受源侧现有摩尔限制。
 */
export function gasTransferStep(params: {
  pAMPa: number;
  pBMPa: number;
  tubeDiaMm: number;
  tubeLengthMm: number;
  dtS: number;
}): number {
  const dp = params.pAMPa - params.pBMPa;
  if (Math.abs(dp) <= 1) return 0;
  const d = Math.max(0.5, params.tubeDiaMm) / 1000;
  const L = Math.max(10, params.tubeLengthMm) / 1000;
  const q = (Math.PI * d ** 4 * dp) / (128 * AIR_VISCOSITY_PA_S * L); // m³/s
  // 标况摩尔：n = pQ/RT，取 101325 Pa / 298 K
  const mol = (q * params.dtS * P_ATM_PA) / (R_J_PER_MOL_K * 298.15);
  return mol;
}

/* ============================ 过滤（Ruth 方程） ============================ */

/**
 * Ruth 过滤一步：dV/dt = A²·ΔP / (μ·(α·c·V + R_m·A))。
 * V 为累计滤液体积 m³；返回本步滤液体积 m³。
 * 参数来自滤纸/悬浮液（α 由 Kozeny–Carman 从粒径反算，缺省按 Stokes 粒径）。
 */
export function ruthStep(params: {
  V_m3: number;
  A_m2: number;
  deltaPPa: number;
  viscosityPaS: number;
  /** 滤饼比阻 1/m² */
  alpha_m2: number;
  /** 悬浮固体浓度 kg/m³ */
  cKgM3: number;
  /** 滤纸阻力 1/m */
  Rm_m1: number;
  dtS: number;
}): number {
  const denom = params.viscosityPaS * (params.alpha_m2 * params.cKgM3 * params.V_m3 + params.Rm_m1 * params.A_m2);
  if (denom <= 0) return 0;
  const rate = (params.A_m2 ** 2 * params.deltaPPa) / denom; // m³/s
  return rate * params.dtS;
}

/** Kozeny–Carman 比阻（1/m²）：α = 180(1−ε)²/(d²ε³)，ε 取堆空隙率 0.4。 */
export function kozenyCarmanAlpha(d32Mm: number, porosity = 0.4): number {
  const d = Math.max(1e-7, d32Mm / 1000);
  const e = Math.min(0.95, Math.max(0.05, porosity));
  return (180 * (1 - e) ** 2) / (d * d * e ** 3);
}

/**
 * 截留率：粒径 > 孔径的颗粒 99% 截留；更小的按 1 − (d/d_pore)² 部分穿透。
 * 这是工程近似（真实滤纸是深层过滤），标注在 physics_note。
 */
export function retentionFraction(particleMm: number, poreMm: number): number {
  if (particleMm >= poreMm) return 0.99;
  const r = particleMm / Math.max(1e-6, poreMm);
  return Math.max(0, Math.min(0.99, 1 - r * r));
}

/* ============================ 碎片上的容器倾斜 ============================ */

/**
 * 容器压在碎片上的倾角（°）：倾角 = atan(接触点最大高度 / 容器底半径)。
 * 真实几何，不写死角度；没有碎片时为 0。
 */
export function tiltOnDebris(debrisHeightsMm: readonly number[], baseRadiusMm: number): number {
  if (debrisHeightsMm.length === 0 || baseRadiusMm <= 0) return 0;
  const maxH = Math.max(...debrisHeightsMm);
  if (maxH <= 0.05) return 0;
  return Math.min(35, (Math.atan(maxH / baseRadiusMm) * 180) / Math.PI);
}

/* ============================ 端口与接合兼容性 ============================ */

export type PortKind =
  | "vessel_mouth" | "jar_mouth" | "stopper_body" | "stopper_hole"
  | "tube_end" | "tubing_end" | "plate" | "funnel_spout" | "funnel_mouth"
  | "paper" | "ring" | "rod" | "clamp" | "gauze" | "open";

/** 可接合的类型矩阵：[a, b] → joint kind（对称）。 */
export function jointKindFor(a: PortKind, b: PortKind): JointKind | null {
  const key = [a, b].sort().join("|");
  switch (key) {
    case "stopper_body|vessel_mouth":
    case "jar_mouth|stopper_body":
      return "stopper_in_neck";
    case "stopper_hole|tube_end":
      return "tube_in_stopper";
    case "tube_end|tubing_end":
    case "tube_end|tube_end":
      return "tubing_over_tube";
    case "funnel_spout|ring":
      return "funnel_in_ring";
    // 60 mm 漏斗的锥柄本来就插得进锥形瓶/试管口——常压过滤最常见的摆法，
    // 比「必须上铁架台铁圈」更贴近台面上的真实操作。
    case "funnel_spout|vessel_mouth":
      return "funnel_in_mouth";
    case "funnel_mouth|paper":
      return "paper_in_funnel";
    case "jar_mouth|plate":
      return "plate_on_jar";
    case "clamp|rod":
      return "clamp_on_rod";
    case "gauze|vessel_mouth":
      return "vessel_on_gauze";
    default:
      return null;
  }
}
