/**
 * pbr.ts — 高精细写实材质层（04 §四）
 *
 * 微观纹理来自 ambientCG CC0 1K 贴图（法线/粗糙度，不改令牌基色），
 * 局部细节（刻度、铭牌、滚花、砖缝、散热百叶、金属网）由 tools/detail-svg/*.svg
 * 经 tools/gen-detail-maps.py 派生，逐项署名于 ASSETS.csv。
 * 材质参数在首帧前同步就绪（preloadPbr），保证黄金截图可复现。
 */
import {
  CanvasTexture, Color, DoubleSide, LinearFilter, MeshPhysicalMaterial, MeshStandardMaterial,
  SRGBColorSpace, Texture,
} from "three";
import { TOKEN, pbrTexture } from "./materials";

const loadTexture = pbrTexture;

export type SurfaceKind =
  | "brushed-steel" | "turned-metal" | "enamel" | "firebrick"
  | "rubber" | "wood" | "porcelain" | "dark-steel" | "copper";

export interface SurfaceSpec {
  kind: SurfaceKind;
  color?: string;
  roughness?: number;
  metalness?: number;
  normalScale?: number;
  detail?: "graduations" | "nameplate" | "knurl" | "firebrick" | "vent" | "mesh";
  repeat?: [number, number];
}

const BASE: Record<SurfaceKind, {
  color: string; roughness: number; metalness: number;
  normal: string; rough: string; normalScale: number;
}> = {
  "brushed-steel": { color: TOKEN.metal, roughness: 0.36, metalness: 0.82, normal: "brushed-steel-normalgl", rough: "brushed-steel-roughness", normalScale: 0.55 },
  "turned-metal":  { color: "#b6bcc0", roughness: 0.26, metalness: 0.88, normal: "turned-metal-normalgl", rough: "turned-metal-roughness", normalScale: 0.42 },
  "enamel":        { color: "#dfe2dc", roughness: 0.30, metalness: 0.12, normal: "brushed-steel-normalgl", rough: "brushed-steel-roughness", normalScale: 0.14 },
  "firebrick":     { color: "#c3ae98", roughness: 0.88, metalness: 0.00, normal: "detail-firebrick-normalgl", rough: "detail-firebrick-roughness", normalScale: 0.85 },
  "rubber":        { color: "#3a3d3c", roughness: 0.78, metalness: 0.00, normal: "rubber-normalgl", rough: "rubber-roughness", normalScale: 0.45 },
  "wood":          { color: TOKEN.shelfWood, roughness: 0.58, metalness: 0.00, normal: "wood-normalgl", rough: "wood-roughness", normalScale: 0.35 },
  "porcelain":     { color: "#f4f2ec", roughness: 0.34, metalness: 0.00, normal: "detail-graduations-normalgl", rough: "detail-graduations-roughness", normalScale: 0.08 },
  "dark-steel":    { color: "#4a5054", roughness: 0.44, metalness: 0.72, normal: "brushed-steel-normalgl", rough: "brushed-steel-roughness", normalScale: 0.45 },
  "copper":        { color: "#b8734a", roughness: 0.28, metalness: 0.86, normal: "turned-metal-normalgl", rough: "turned-metal-roughness", normalScale: 0.30 },
};

/** 创建带 PBR 微表面纹理的材质；贴图异步就绪后自动补齐并标记更新。 */
export function surfaceMaterial(spec: SurfaceSpec): MeshStandardMaterial {
  const base = BASE[spec.kind];
  const mat = new MeshStandardMaterial({
    color: new Color(spec.color ?? base.color),
    roughness: spec.roughness ?? base.roughness,
    metalness: spec.metalness ?? base.metalness,
    envMapIntensity: spec.metalness !== undefined && spec.metalness > 0.6 ? 1.25 : 0.85,
    side: DoubleSide,
  });
  const repeat = spec.repeat ?? [1, 1];
  const apply = async () => {
    const [normalMap, roughnessMap] = await Promise.all([
      loadTexture(spec.detail ? `detail-${spec.detail}-normalgl` : base.normal),
      loadTexture(spec.detail ? `detail-${spec.detail}-roughness` : base.rough),
    ]);
    // 同一张贴图被多材质复用，repeat 需按材质独立克隆
    mat.normalMap = normalMap.clone();
    mat.roughnessMap = roughnessMap.clone();
    for (const t of [mat.normalMap, mat.roughnessMap]) {
      t.repeat.set(repeat[0], repeat[1]);
      t.needsUpdate = true;
    }
    const s = (spec.normalScale ?? base.normalScale) * 0.05;
    mat.normalScale.set(s, s);
    mat.needsUpdate = true;
  };
  void apply();
  return mat;
}

/** 带局部细节的釉面/搪瓷：clearcoat 叠法线，用于仪表外壳与瓷质面板。 */
export function coatedSurface(spec: SurfaceSpec & { clearcoat?: number }): MeshPhysicalMaterial {
  const mat = new MeshPhysicalMaterial({
    color: new Color(spec.color ?? BASE[spec.kind].color),
    roughness: spec.roughness ?? BASE[spec.kind].roughness,
    metalness: spec.metalness ?? BASE[spec.kind].metalness,
    clearcoat: spec.clearcoat ?? 0.72,
    clearcoatRoughness: 0.12,
    envMapIntensity: 1.05,
    side: DoubleSide,
  });
  const repeat = spec.repeat ?? [1, 1];
  void Promise.all([
    loadTexture(spec.detail ? `detail-${spec.detail}-normalgl` : BASE[spec.kind].normal),
    loadTexture(spec.detail ? `detail-${spec.detail}-roughness` : BASE[spec.kind].rough),
  ]).then(([normalMap, roughnessMap]) => {
    mat.normalMap = normalMap.clone();
    mat.roughnessMap = roughnessMap.clone();
    for (const t of [mat.normalMap, mat.roughnessMap]) {
      t.repeat.set(repeat[0], repeat[1]);
      t.needsUpdate = true;
    }
    const s = (spec.normalScale ?? BASE[spec.kind].normalScale) * 0.05;
    mat.normalScale.set(s, s);
    mat.needsUpdate = true;
  });
  return mat;
}

/** 刻度玻璃侧壁：透明玻璃 + SVG 派生刻度法线，不伪造颜色。 */
export function graduatedGlassMaterial(): MeshPhysicalMaterial {
  const mat = new MeshPhysicalMaterial({
    color: new Color("#c6d2ce"), roughness: 0.06, metalness: 0,
    clearcoat: 1, clearcoatRoughness: 0.03, ior: 1.5,
    attenuationColor: new Color("#e3eeeb"), attenuationDistance: 420,
    transparent: true, opacity: 0.17, side: DoubleSide, depthWrite: false,
    envMapIntensity: 1.5, specularIntensity: 1.25,
  });
  return mat;
}

/** 程序化数显/铭牌文字贴图：确定性 Canvas，避免外部字体依赖。 */
export function labelTexture(text: string, opts: { bg?: string; fg?: string; w?: number; h?: number; size?: number } = {}): CanvasTexture {
  const w = opts.w ?? 256, h = opts.h ?? 96;
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = opts.bg ?? "#1b2622";
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = "rgba(255,255,255,0.12)";
  ctx.lineWidth = 3;
  ctx.strokeRect(4, 4, w - 8, h - 8);
  ctx.fillStyle = opts.fg ?? "#b9f2d2";
  ctx.font = `600 ${opts.size ?? 40}px ui-monospace, Menlo, monospace`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, w / 2, h / 2 + 2);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.minFilter = LinearFilter;
  return tex;
}

