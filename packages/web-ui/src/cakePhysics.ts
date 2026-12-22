/**
 * cakePhysics.ts — 滤饼厚度与湿干两态色（spec-018，D-017-04）。
 *
 * 纯函数、零副作用、可在 Node（tsx）下单测。守两条范式线：
 *  1. 厚度是派生量（h = m/(ρ_bulk·A_cone)），不独立记账——与 cake_g 同源；
 *  2. 湿饼色来自**持液里的溶质**（物理色），不是手工挑的「湿一点」色；
 *     干饼回固相本色。颜色只在表现层 lerp，不回写 purity（016 纯度账独立）。
 */

/** 漏斗贴滤纸锥面面积 mm²（φ60、60° 锥角，母线 60 mm：π·30·60≈5655）。来源：funnel_60mm 卡 physics.filter_cone_area_mm2。 */
export const FUNNEL_CONE_AREA_MM2 = 5654.9;

/**
 * 滤饼厚度 h = m_cake/(ρ_bulk·A_cone)（mm）。
 *
 * m_cake 单位 g，ρ_bulk 单位 g/mL（= g/cm³），A_cone 单位 mm²。
 * 1 mL = 1000 mm³，故体积 mm³ = m/ρ·1000，厚度 = 体积/A_cone。
 * ρ_bulk 缺省按 0.55·ρ_crystal（湿饼堆密度近似，CREDITS 标注待实测，D-017-04）。
 */
export function cakeThicknessMm(
  cakeG: number,
  rhoBulkGmL: number,
  coneAreaMm2: number = FUNNEL_CONE_AREA_MM2,
): number {
  if (!(cakeG > 0) || !(rhoBulkGmL > 0) || !(coneAreaMm2 > 0)) return 0;
  const volumeMm3 = (cakeG / rhoBulkGmL) * 1000;
  return volumeMm3 / coneAreaMm2;
}

/** 湿饼持液权重 w = V_holdup/(V_holdup + V_solid)。V_solid = m/ρ_bulk（mL）。 */
export function wetFraction(holdUpMl: number, cakeG: number, rhoBulkGmL: number): number {
  if (!(holdUpMl > 0)) return 0;
  const solidMl = cakeG > 0 && rhoBulkGmL > 0 ? cakeG / rhoBulkGmL : 0;
  const total = holdUpMl + solidMl;
  return total > 0 ? Math.min(1, Math.max(0, holdUpMl / total)) : 0;
}

/**
 * 重力排液动力学（018 返修 P2-6）：让滤饼持液量随**饼厚**变化。
 *
 * 物理链：达西流 + Kozeny–Carman 渗透率
 *   k = d32²·ε³ / (180·(1−ε)²)           （与 devicePhysics.kozenyCarmanAlpha 同源）
 *   重力驱动水头 Δp = ρ_l·g·H，跨厚度 H → 达西通量 u = k·ρ_l·g/μ_l
 *   特征排液时间 τ(H) = H/u = μ_l·H/(k·ρ_l·g)  （s，与饼厚成正比）
 *
 * 在装置物理拍（250 ms 观测窗）内，已排出的体积分数为 1 − exp(−t_obs/τ(H))；
 * 厚饼 τ 更大 → 排得更少 → 残余持液更多。残余持液因子
 *   f(H) = 1 + GAIN·exp(−t_obs/τ(H))   ∈ (1, 1+GAIN]
 * 以 1.2 mL/g 为薄饼基线，厚饼上限 1.8 mL/g（仍在工程典型值 1–2 mL/g 内）。
 *
 * 这是有来源的工程近似（达西/KC 标准式 + 观察窗取装置物理拍 250 ms），
 * 不是为某物质写死；数值须经实测签核（CREDITS 标注待实测）。
 */
export const CAKE_KC_COEFF = 180;              // Kozeny–Carman 常数（标准式）
export const CAKE_POROSITY = 0.4;              // 堆空隙率（与 kozenyCarmanAlpha 缺省一致）
export const CAKE_WATER_VISCOSITY_PA_S = 1.002e-3; // 水 20℃ 黏度（CRC Handbook / water 卡）
export const CAKE_WATER_DENSITY_KG_M3 = 1000;  // 水密度 kg/m³（water 卡 density_g_ml=1.0）
export const CAKE_GRAVITY_M_S2 = 9.81;         // 标准重力加速度
export const CAKE_DRAIN_OBS_S = 0.25;          // 排液观察窗 s（装置物理拍 250 ms，BenchScene 驱动）
export const CAKE_RETENTION_GAIN = 0.5;        // 厚饼相对薄饼的附加持液上限（1.2→1.8 mL/g，工程典型 1–2）

/** Kozeny–Carman 渗透率 k（m²），由颗粒 d32 与空隙率给出。无效输入返回 0。 */
export function cakePermeabilityM2(d32Mm: number, porosity: number = CAKE_POROSITY): number {
  if (!(d32Mm > 0) || !(porosity > 0 && porosity < 1)) return 0;
  const d = d32Mm / 1000;
  const e = Math.min(0.95, Math.max(0.05, porosity));
  return (d * d * e ** 3) / (CAKE_KC_COEFF * (1 - e) ** 2);
}

/** 重力排液特征时间 τ(H) = μ_l·H/(k·ρ_l·g)（s）；随饼厚线性增大。无效输入返回 0。 */
export function cakeDrainageTimeS(
  thicknessMm: number,
  d32Mm: number,
  porosity: number = CAKE_POROSITY,
  viscosityPaS: number = CAKE_WATER_VISCOSITY_PA_S,
  densityKgM3: number = CAKE_WATER_DENSITY_KG_M3,
): number {
  if (!(thicknessMm > 0)) return 0;
  const k = cakePermeabilityM2(d32Mm, porosity);
  if (!(k > 0)) return 0;
  return (viscosityPaS * (thicknessMm / 1000)) / (k * densityKgM3 * CAKE_GRAVITY_M_S2);
}

/** 厚度相关持液因子 f(H) ∈ [1, 1+GAIN]：τ 越大（饼越厚）残余越多；输入无效退化为 1。 */
export function thicknessHoldUpFactor(thicknessMm: number, d32Mm: number): number {
  const tau = cakeDrainageTimeS(thicknessMm, d32Mm);
  if (!(tau > 0)) return 1;
  return 1 + CAKE_RETENTION_GAIN * Math.exp(-CAKE_DRAIN_OBS_S / tau);
}

/** 只接受真正的 CSS 颜色字面量；描述性文字（「无色」「蓝绿色」）按无色处理（04 §5.3 无色不造色）。 */
export function colorLiteral(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  return /^(#[0-9a-f]{3,8}|rgba?\(|hsla?\()/i.test(s) ? s : null;
}

function parseHex(hex: string): [number, number, number] | null {
  let h = hex.replace("#", "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  if (h.length !== 6) return null;
  const v = Number.parseInt(h, 16);
  if (!Number.isFinite(v)) return null;
  return [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
}

/**
 * 湿饼色 = 干饼色 ↔ 母液色，按持液权重 w 在 sRGB 通道线性插值（表现层近似）。
 * 母液色缺省（无色）→ 返回干饼色（干湿同色，符合「无色母液不染饼」）。
 * 换一种有色母液（如蓝染料）→ 湿饼色随之改变，干饼色不变——验收 #2。
 */
export function wetCakeColor(dryHex: string | null, motherHex: string | null, w: number): string | null {
  const dry = dryHex ? parseHex(dryHex) : null;
  const mother = motherHex ? parseHex(motherHex) : null;
  if (!dry) return motherHex ?? null;
  if (!mother || w <= 0) return dryHex;
  const ww = Math.min(1, Math.max(0, w));
  const mix = dry.map((d, i) => Math.round(d * (1 - ww) + (mother[i] ?? 0) * ww));
  return `#${mix.map((x) => x.toString(16).padStart(2, "0")).join("")}`;
}
