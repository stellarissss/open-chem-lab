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
  const mix = dry.map((d, i) => Math.round(d * (1 - ww) + mother[i] * ww));
  return `#${mix.map((x) => x.toString(16).padStart(2, "0")).join("")}`;
}
