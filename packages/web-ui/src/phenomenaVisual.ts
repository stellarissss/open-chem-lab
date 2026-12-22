/**
 * phenomenaVisual.ts — 台面容器本体的现象视觉状态（spec-012）。
 *
 * 职责：把 st.phenomenon.v1 指令（由求解状态派生）转成可直接绘制的视觉状态。
 * 一切颜色/强度来自指令（求解或带来源物理量），无硬编码物质色映射。
 * 视觉契约（04 §五）：
 *   - 溶液透明（可透见器壁）；指示剂按 HH 强度连续混色；稀释/扩散由体积分数驱动。
 *   - 胶体半透明丁达尔；沉淀/晶体不透明、沉降堆积；气泡上升破裂；不相溶分层。
 */
import type { PhenomenonDirective } from "@st/protocol";

export type RGBA = [number, number, number, number];

export interface VisualState {
  /** 溶液体色（alpha<1 透明）；由 color_change 的 acid↔base 连续插值。null=无色透明。 */
  liquid: RGBA | null;
  /** 峰值吸光度（求解侧同一指令里的物理量）：浓溶液不该透出后墙，靠它定透光率。 */
  absorbance: number;
  /** 体色叠加层（第二指示剂等），用于多指示剂叠加。 */
  overlays: RGBA[];
  /** 沉淀：不透明，强度 0..1，颜色来自指令 physics.color（固相卡色）。 */
  precipitate: { amount: number; color: RGBA; stokes_mm_s: number } | null;
  /** 胶体：半透明丁达尔乳光。 */
  colloid: { amount: number; color: RGBA } | null;
  /** 气泡上升破裂强度。 */
  bubbles: number;
  /** 沸腾（比气泡更强的翻滚 + 蒸汽）。 */
  boiling: number;
  /**
   * 不相溶分层：[上→下] 每层的颜色、体积分数与界面物理（018）。
   * 无色相 color 近透明，界面靠折射率差（Fresnel 反射）与表面张力（弯月面）自发可见——
   * 不为某物质写专用画法，任何带物性的液体对都适用。
   */
  layers: Array<{
    color: RGBA;
    fraction: number;
    kind: "aqueous" | "organic";
    refractive_index?: number;
    /** 本层与上相邻层界面的 Fresnel 反射率（0..1）：由求解挂在本层，界面高光强度的物理源 */
    fresnel_reflectance?: number;
    /** 本层与上相邻层的界面张力 mN/m（Antonow）：弯月面上翘驱动力 */
    interface_gamma_mN_m?: number;
    /** 毛细长度 mm：本层与上界面的弯月面上翘尺度 √(γ/Δρg) */
    capillary_length_mm?: number;
  }>;
  /** 乳化带界面厚度 mm（018）：搅拌输入派生，静置后按 Stokes 恢复 */
  emulsion_mm: number;
  /** 乳化恢复时间常数 s（018，求解派生 τ = 液柱高/v）：静置后乳化带按 exp(−t/τ) 渐隐 */
  recovery_s?: number;
  /** 结晶析出。 */
  crystals: number;
  /** 加热对流纹路强度。 */
  convection: number;
  /** 温热（热辉光）；hot=true 偏红、false 偏蓝。 */
  thermal: { intensity: number; hot: boolean } | null;
  /** 飞溅（表现层近似，短时动画）。 */
  splash: number;
  /** 稀释/扩散的局部色团强度（0=均匀，>0=有色团），表现层近似。 */
  diffusion: number;
}

export const EMPTY_VISUAL: VisualState = {
  liquid: null, absorbance: 0, overlays: [], precipitate: null, colloid: null,
  bubbles: 0, boiling: 0, layers: [], emulsion_mm: 0, crystals: 0, convection: 0,
  thermal: null, splash: 0, diffusion: 0,
};

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
const num = (v: unknown, d = 0.5): number =>
  typeof v === "number" && Number.isFinite(v) ? v : d;

/** 命名色 → RGBA（表现层色表，标注来源为常见化学表现约定，不进化学事实层）。 */
export function namedColor(name: string): RGBA {
  const raw = name.trim().toLowerCase();
  // 固相卡给的是 hex（#f5f6f3），命名色表只兜底常见词——两种都要认，
  // 否则沉淀指令的颜色会全部落到 default 的「无色」，杯底永远不显色。
  if (raw.startsWith("#")) {
    const hex = raw.slice(1);
    if (hex.length === 6) {
      const v = Number.parseInt(hex, 16);
      if (Number.isFinite(v)) return [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff, 1];
    }
    if (hex.length === 3) {
      const v = Number.parseInt(hex, 16);
      if (Number.isFinite(v)) {
        return [((v >> 8) & 0xf) * 17, ((v >> 4) & 0xf) * 17, (v & 0xf) * 17, 1];
      }
    }
  }
  switch (raw) {
    case "red": case "红": return [220, 60, 60, 1];
    case "pink": case "粉": return [240, 150, 185, 1];
    case "yellow": case "黄": return [235, 205, 90, 1];
    case "orange": case "橙": return [235, 160, 70, 1];
    case "blue": case "蓝": return [70, 140, 215, 1];
    case "green": case "绿": return [80, 165, 110, 1];
    case "purple": case "紫": return [155, 90, 175, 1];
    case "brown": case "棕": return [150, 100, 70, 1];
    case "white": case "白": return [245, 245, 240, 1];
    case "black": case "黑": return [40, 40, 40, 1];
    case "colorless": case "无色": case "transparent": case "none": return [255, 255, 255, 0];
    default: return [255, 255, 255, 0];
  }
}

/** acid↔base 线性插值（HH fraction_base 作为 t）。 */
export function lerp(a: RGBA, b: RGBA, t: number): RGBA {
  const k = clamp01(t);
  return [
    a[0] + (b[0] - a[0]) * k,
    a[1] + (b[1] - a[1]) * k,
    a[2] + (b[2] - a[2]) * k,
    a[3] + (b[3] - a[3]) * k,
  ];
}

/** source-over 合成（多指示剂叠加）。 */
export function alphaOver(dst: RGBA, src: RGBA): RGBA {
  const sa = clamp01(src[3]), da = clamp01(dst[3]);
  const oa = sa + da * (1 - sa);
  if (oa <= 0) return [255, 255, 255, 0];
  const mix = (s: number, d: number) => (s * sa + d * da * (1 - sa)) / oa;
  return [mix(src[0], dst[0]), mix(src[1], dst[1]), mix(src[2], dst[2]), oa];
}

/** 纯变换：现象指令数组 → 视觉状态。非法指令跳过、不抛。 */
export function transformVisual(directives: PhenomenonDirective[]): VisualState {
  const out: VisualState = { ...EMPTY_VISUAL, overlays: [], layers: [] };
  let firstColor = true;
  for (const d of directives ?? []) {
    const type = typeof d?.type === "string" ? d.type : "";
    const intensity = clamp01(num(d?.intensity, 0.5));
    const p = (d?.physics ?? {}) as Record<string, unknown>;
    switch (type) {
      case "color_change": {
        const acid = namedColor(String(p.acid_color ?? "colorless"));
        const base = namedColor(String(p.base_color ?? "colorless"));
        const mixed = lerp(acid, base, intensity); // intensity=HH fraction_base
        if (firstColor) { out.liquid = mixed; firstColor = false; }
        else out.overlays.push(mixed);
        // 扩散：加入初期（timestamp 新）有色团，随指令被新解替代自然收敛——表现层近似。
        if (num(p.diffusion, 0) > 0) out.diffusion = Math.max(out.diffusion, clamp01(num(p.diffusion)));
        break;
      }
      case "liquid_change": {
        // 015：溶液体色由求解侧推导（物种谱 × 浓度 × 光程）后以 sRGB 下发。
        // 渲染层只消费这三个数，不认物种、不读谱——这是「三条解耦」的第一条。
        // 旧协议只有 color 色名；两者都在时以 rgb 为准。
        const rgb = Array.isArray(p.rgb) ? (p.rgb as unknown[]).map((v) => num(v, 0)) : [];
        const [cr, cg, cb] = rgb;
        const c: RGBA = cr !== undefined && cg !== undefined && cb !== undefined
          ? [clamp01(cr / 255) * 255, clamp01(cg / 255) * 255, clamp01(cb / 255) * 255, 1]
          : namedColor(String(p.color ?? "colorless"));
        // 体色是主色：必须覆盖指示剂的旧色名插值（那条只作 HUD 与旧客户端兜底）。
        out.liquid = c;
        // 同一条指令里的 A_max 决定「能看多深」：渲染层不重算，只消费。
        out.absorbance = Math.max(0, num(p.absorbance_max, 0));
        firstColor = false;
        if (num(p.turbidity, 0) > 0) out.colloid = { amount: clamp01(num(p.turbidity)), color: c };
        break;
      }
      case "precipitate": {
        const color = namedColor(String(p.color ?? "white"));
        out.precipitate = {
          amount: intensity,
          color,
          stokes_mm_s: Math.max(0, num(p.stokes_mm_s, 0)),
        };
        // 固相悬浮 = 浑浊：溶液体色要被固相色「散射」掉一部分（不是整杯变成固相色）。
        // 浑浊度与沉淀强度同一来源（mass_g_per_l 归一），所以二者天然同步。
        if (intensity > (out.colloid?.amount ?? 0)) {
          out.colloid = { amount: intensity, color };
        }
        break;
      }
      case "crystallization": {
        out.crystals = Math.max(out.crystals, intensity);
        break;
      }
      case "gas_bubble": {
        out.bubbles = Math.max(out.bubbles, intensity);
        if (p.boiling === true) out.boiling = Math.max(out.boiling, intensity);
        break;
      }
      case "phase_separation": {
        const layers = p.layers;
        if (Array.isArray(layers) && layers.length >= 2) {
          // 体积分数：优先用 volume_mL（018 求解下发），兼容旧 fraction 字段。
          const vols = layers.map((l) => num((l as Record<string, unknown>).volume_mL, 0));
          const total = vols.reduce((a, b) => a + b, 0);
          out.layers = layers.map((l, i) => {
            const o = l as Record<string, unknown>;
            const frac = total > 0 ? (vols[i] ?? 0) / total : clamp01(num(o.fraction, 1 / layers.length));
            // 无色相：近透明白（不是造色）——界面靠 Fresnel/弯月面可见（04 §5.3 无色不造色）。
            const col = o.color != null
              ? namedColor(String(o.color))
              : ([255, 255, 255, 0.12] as RGBA);
            return {
              color: col,
              fraction: frac,
              kind: (o.kind === "organic" ? "organic" : "aqueous") as "aqueous" | "organic",
              refractive_index: typeof o.refractive_index === "number" ? o.refractive_index : undefined,
              fresnel_reflectance: typeof o.fresnel_reflectance === "number" ? o.fresnel_reflectance : undefined,
              interface_gamma_mN_m: typeof o.interface_gamma_mN_m === "number" ? o.interface_gamma_mN_m : undefined,
              capillary_length_mm: typeof o.capillary_length_mm === "number" ? o.capillary_length_mm : undefined,
            };
          });
          out.emulsion_mm = Math.max(0, num(p.emulsion_mm, 0));
          out.recovery_s = typeof p.recovery_s === "number" && p.recovery_s > 0 ? p.recovery_s : undefined;
        }
        break;
      }
      case "temperature_change": {
        const delta = num(p.delta_K, 0);
        out.thermal = { intensity: clamp01(Math.abs(delta) / 40), hot: delta >= 0 };
        if (delta > 8) out.convection = Math.max(out.convection, clamp01(Math.abs(delta) / 60));
        break;
      }
      case "splash": {
        out.splash = Math.max(out.splash, intensity);
        break;
      }
      default:
        break;
    }
  }
  return out;
}

/** RGBA → CSS rgba() 字符串。 */
export function cssRgba(c: RGBA, alphaScale = 1): string {
  return `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${(clamp01(c[3]) * alphaScale).toFixed(3)})`;
}
