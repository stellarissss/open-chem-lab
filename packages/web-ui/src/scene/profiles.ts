/**
 * profiles.ts — 程序化器材几何（04 §三）
 *
 * 器材轮廓按 apparatus 卡 mm 参数生成：玻璃为真实壁厚的旋转体/盒体，液体为内腔轮廓。
 * 比例天然真实——不存在统一尺寸框或图片拉伸（04 §十一.2）。
 */
import {
  BufferGeometry, Float32BufferAttribute, LatheGeometry, TorusGeometry, Vector2,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

export interface LatheShape {
  kind: "lathe";
  /** 玻璃壁剖面（r,y），r=0 为轴心；闭合壳体（内底→内壁→口沿→外壁→外底）。 */
  shell: Array<[number, number]>;
  /** 内腔轮廓（底中心→内壁→口），用于液体裁剪。 */
  cavity: Array<[number, number]>;
  height_mm: number;
  /** 外形最大宽度（外径，mm）。 */
  width_mm: number;
  mouthRadius_mm: number;
  capacity_mL: number;
  /** 底部玻璃厚度（液面 0 点）。 */
  baseThickness_mm: number;
}

export interface BoxShape {
  kind: "box";
  /** 瓶身外宽 / 外深 / 总高。 */
  width_mm: number;
  depth_mm: number;
  height_mm: number;
  wall_mm: number;
  baseThickness_mm: number;
  /** 瓶身直线段顶端（肩部起点）。 */
  bodyTop_mm: number;
  mouthRadius_mm: number;
  capacity_mL: number;
}

export type VesselShape = LatheShape | BoxShape;

const EPS = 1e-6;

/**
 * 刻度/高光带：贴着器壁的一圈**曲面**（不是圆柱面）。
 *
 * 之前这条带子是固定半径的 `CylinderGeometry(width/2 + 0.5, 高度)`：
 * 烧杯、量筒这类圆柱件看不出来，但锥形瓶的器壁是斜的，一条等半径的带子在
 * 屏幕上就是两条竖线 + 上下两条横线——整只锥形瓶外面套了个「方框」。
 * 这里按内腔轮廓逐层取半径、朝外偏 0.45 mm，于是带子自己就是锥面，
 * 刻度与瓶身贴合（04 §三「刻度可透见、比例与卡参数一致」）。
 */
export function wallBand(
  shape: VesselShape,
  opts: {
    /** 朝外偏移 mm（压在外壁之外，避免与玻璃 z-fighting） */
    offsetMm?: number;
    phiStart?: number;
    phiLength?: number;
    radialSegs?: number;
    rows?: number;
    /** 带的顶端高度 mm（默认到器口） */
    topMm?: number;
  } = {},
): BufferGeometry {
  const offset = opts.offsetMm ?? 0.45;
  const phiStart = opts.phiStart ?? -1.3;
  const phiLength = opts.phiLength ?? 2.6;
  const radial = Math.max(2, opts.radialSegs ?? 48);
  const rows = Math.max(2, opts.rows ?? 48);
  const top = Math.min(shape.height_mm, opts.topMm ?? shape.height_mm);
  // 壁厚由「外形最大宽度 − 内腔最大半径」反推，不写死（各瓶卡壁厚本来就不同）
  let maxInner = 0;
  for (let i = 0; i <= 40; i++) {
    maxInner = Math.max(maxInner, innerRadiusAt(shape, (top * i) / 40));
  }
  const wall = Math.max(0.4, shape.width_mm / 2 - maxInner);
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const radiusAt = (y: number): number => {
    const inner = innerRadiusAt(shape, y);
    // 内腔顶端以上（颈口段）内径会掉到 0，这里沿用例颈半径收口
    const r = inner > 0.05 ? inner + wall : shape.mouthRadius_mm + wall * 0.5;
    return r + offset;
  };
  for (let j = 0; j <= rows; j++) {
    const v = j / rows;
    const y = v * top;
    const r = radiusAt(y);
    for (let i = 0; i <= radial; i++) {
      const u = i / radial;
      const a = phiStart + u * phiLength;
      pos.push(Math.cos(a) * r, y, Math.sin(a) * r);
      uv.push(u, v); // v 按**高度**线性，刻度间距才与液面读数一致（不是按弧长）
    }
  }
  const stride = radial + 1;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < radial; i++) {
      const a = j * stride + i;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/**
 * 玻璃高光条（04 §4.1「玻璃高光条 / 边缘亮边」）：器壁右前侧的一条窄弧带。
 *
 * 主光在右前上（DirectionalLight 240,1700,640），真实玻璃的反射亮条就该落在
 * 器壁的右前侧（a≈1.0 rad：x=cos>0 偏右、z=sin>0 朝玩家）——放到正中会读成
 * 「白纸条贴在瓶子中间」，放到左侧则与主光方向打架。
 *
 * 只做几何，淡入淡出交给 `glassHighlightTexture()`：横向高斯 + 纵向两段收边，
 * 亮条才不会在器口/瓶底被切出一条硬边。**不写深度**（depthWrite false），
 * 也不进轮廓 pass（调用方设 layer 1）——否则这条亮带会被描成两道竖线。
 */
export function glassHighlightBand(
  shape: VesselShape,
  opts: { topMm?: number; widthRad?: number } = {},
): BufferGeometry {
  const top = Math.min(shape.height_mm, opts.topMm ?? shape.height_mm * 0.94);
  const width = opts.widthRad ?? 0.34;
  const center = 1.02; // 右前侧（主光方向）
  return wallBand(shape, {
    offsetMm: 0.55,
    phiStart: center - width / 2,
    phiLength: width,
    radialSegs: 8,
    rows: 24,
    topMm: top,
  });
}

/** 内腔半径（mm）随液面高度变化——液体体积↔高度积分的被积函数。 */
export function innerRadiusAt(shape: VesselShape, y: number): number {
  if (shape.kind === "box") {
    if (y < shape.baseThickness_mm || y > shape.bodyTop_mm) return 0;
    return (shape.width_mm - shape.wall_mm * 2) / 2;
  }
  const cav = shape.cavity;
  if (y <= cav[0]![1] || y >= cav[cav.length - 1]![1]) return 0;
  for (let i = 1; i < cav.length; i++) {
    const [r0, y0] = cav[i - 1]!;
    const [r1, y1] = cav[i]!;
    if (y >= y0 && y <= y1) {
      if (Math.abs(y1 - y0) < EPS) return Math.min(r0, r1);
      const t = (y - y0) / (y1 - y0);
      return r0 + (r1 - r0) * t;
    }
  }
  return 0;
}

/**
 * 液面在 y 处的**水平截面积**（mm²）——体积↔高度积分的被积函数。
 *
 * 方瓶必须用矩形面积：早期实现统一走 πr² 把方瓶当圆柱，导致 250 mL 试剂瓶
 * 只积出 195.6 mL、液面被系统性低估 22%。形状不同，截面就不同。
 */
export function areaAt(shape: VesselShape, y: number): number {
  if (shape.kind === "box") {
    if (y < shape.baseThickness_mm || y > shape.bodyTop_mm) return 0;
    const w = shape.width_mm - shape.wall_mm * 2;
    const d = shape.depth_mm - shape.wall_mm * 2;
    return w * d;
  }
  const r = innerRadiusAt(shape, y);
  return Math.PI * r * r;
}

/** 液面高度 → 体积（mL）。数值积分，无写死比例。 */
export function volumeAtLevel(shape: VesselShape, levelMm: number): number {  const steps = 160;
  const y0 = shape.baseThickness_mm;
  const y1 = Math.min(levelMm, shape.height_mm);
  if (y1 <= y0) return 0;
  const dy = (y1 - y0) / steps;
  let v = 0;
  for (let i = 0; i < steps; i++) {
    const y = y0 + (i + 0.5) * dy;
    v += areaAt(shape, y) * dy; // mm³
  }
  return v / 1000; // mL = cm³
}

/**
 * 瓶口几何容量（brim，mL）：真正能装到瓶口的水量。
 * 标称容量是刻度口径（250 mL 瓶能装 300+ mL 水），倒扣集气必须按 brim 灌满，
 * 否则「灌满水」只灌到半瓶，倒扣后瓶里还留着一大截空气。
 */
export function brimVolumeMl(shape: VesselShape): number {
  return Math.max(0, volumeAtLevel(shape, shape.height_mm - 0.6));
}

/** 体积 → 液面高度（mm）：二分求解，来自器型截面积积分。 */
export function levelForVolume(shape: VesselShape, volumeMl: number): number {  const cap = shape.capacity_mL;
  if (volumeMl <= 0) return shape.baseThickness_mm;
  const target = Math.min(volumeMl, cap);
  let lo = shape.baseThickness_mm;
  let hi = shape.height_mm;
  for (let i = 0; i < 32; i++) {
    const mid = (lo + hi) / 2;
    if (volumeAtLevel(shape, mid) < target) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * 体积 → 液面高度，**从瓶口往下量**（倒扣的集气瓶用）。
 * 倒扣时水在瓶口这一侧、气在瓶底那一侧：按原来的「从底往上」算，
 * 水面会跑到瓶子顶端，看着像瓶里只有一层水膜。
 */
export function levelForVolumeFromMouth(shape: VesselShape, volumeMl: number): number {
  const cap = shape.capacity_mL;
  if (volumeMl <= 0) return shape.height_mm;
  const target = Math.min(volumeMl, cap);
  const steps = 160;
  let acc = 0;
  const y0 = shape.baseThickness_mm;
  const h = shape.height_mm;
  const dy = (h - y0) / steps;
  for (let i = 0; i < steps; i++) {
    const y = h - (i + 0.5) * dy;   // 从瓶口向下扫
    const dv = areaAt(shape, y) * dy;
    if (acc + dv >= target * 1000) {
      const need = target * 1000 - acc;
      const frac = dv > 1e-9 ? need / dv : 0;
      return h - (i + frac) * dy;   // 局部坐标（自瓶底）
    }
    acc += dv;
  }
  return y0;
}

/** 玻璃壳体几何：LatheGeometry 按剖面旋转，64 段足以在正视图看不出棱。 */
export function latheShell(shape: LatheShape, segments = 72): BufferGeometry {
  const pts = shape.shell.map(([r, y]) => new Vector2(Math.max(0, r), y));
  return new LatheGeometry(pts, segments);
}

/** 内腔几何：液体主体（按世界水平面裁剪，不重建几何）。 */
export function cavityGeometry(shape: VesselShape, segments = 64): BufferGeometry {
  if (shape.kind === "box") {
    // 瓶身内腔：方形，略微内缩（避免与玻璃共面闪烁）。
    const w = shape.width_mm - shape.wall_mm * 2 - 0.4;
    const d = shape.depth_mm - shape.wall_mm * 2 - 0.4;
    const h = shape.bodyTop_mm - shape.baseThickness_mm;
    const geo = new BufferGeometry();
    const hx = w / 2, hz = d / 2, y0 = shape.baseThickness_mm, y1 = shape.bodyTop_mm;
    const v = [
      -hx, y0, -hz, hx, y0, -hz, hx, y0, hz, -hx, y0, hz,
      -hx, y1, -hz, hx, y1, -hz, hx, y1, hz, -hx, y1, hz,
    ];
    const idx = [
      0, 1, 2, 0, 2, 3, // bottom
      4, 6, 5, 4, 7, 6, // top
      0, 4, 5, 0, 5, 1,
      1, 5, 6, 1, 6, 2,
      2, 6, 7, 2, 7, 3,
      3, 7, 4, 3, 4, 0,
    ];
    geo.setAttribute("position", new Float32BufferAttribute(v, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    void h;
    return geo;
  }
  const pts = shape.cavity.map(([r, y]) => new Vector2(Math.max(0.001, r), y));
  return new LatheGeometry(pts, segments);
}

/**
 * 液面盘：真实弯月面（边缘上翘 0.9 mm，中心平坦），叠加在世界水平面上。
 * 圆形（旋转体）或方形（试剂瓶）两种。
 */
export function surfaceDisc(shape: VesselShape, radiusMm: number, segments = 64): BufferGeometry {
  if (shape.kind === "box") {
    const w = shape.width_mm - shape.wall_mm * 2 - 0.4;
    const d = shape.depth_mm - shape.wall_mm * 2 - 0.4;
    const geo = new BufferGeometry();
    const hx = w / 2, hz = d / 2;
    const pos: number[] = [];
    // 边缘一圈 + 中心点；边缘抬高 0.9 mm 形成弯月面
    const N = 4;
    const ring: Array<[number, number]> = [
      [-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz],
    ];
    pos.push(0, 0.9 * 0.15, 0);
    for (const [x, z] of ring) pos.push(x, 0.9, z);
    const idx: number[] = [];
    for (let i = 0; i < N; i++) idx.push(0, 1 + i, 1 + ((i + 1) % N));
    geo.setAttribute("position", new Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    return geo;
  }
  const geo = new BufferGeometry();
  const pos: number[] = [0, 0.1, 0];
  const rings = 6;
  for (let ring = 1; ring <= rings; ring++) {
    const t = ring / rings;
    const r = radiusMm * t;
    // 弯月面上翘集中在最外 15%
    const lift = 0.9 * Math.pow(Math.max(0, (t - 0.82) / 0.18), 2);
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      pos.push(Math.cos(a) * r, lift, Math.sin(a) * r);
    }
  }
  const idx: number[] = [];
  for (let i = 0; i < segments; i++) {
    idx.push(0, 1 + i, 1 + ((i + 1) % segments));
  }
  for (let ring = 1; ring < rings; ring++) {
    const a0 = 1 + (ring - 1) * segments;
    const b0 = 1 + ring * segments;
    for (let i = 0; i < segments; i++) {
      const i1 = (i + 1) % segments;
      idx.push(a0 + i, b0 + i, b0 + i1);
      idx.push(a0 + i, b0 + i1, a0 + i1);
    }
  }
  geo.setAttribute("position", new Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/**
 * 液-液界面弯月面环带（018）：一圈紧贴器壁的窄环，外缘按毛细长度上翘。
 *
 * 界面「可见」靠两件事，都不是为某物质写死的画法：
 *   1. Fresnel 掠射反射（渲染层 grazingReflectance 算强度）——由折射率差决定；
 *   2. 这里的弯月面上翘几何——上翘尺度由物理毛细长度 √(γ/Δρg) 给。
 * 本函数只负责第 2 件事的几何形态；bandMm/liftMm 全部由调用方从物性派生。
 */
export function meniscusRingGeometry(
  radiusMm: number, bandMm: number, liftMm: number, segments = 64,
): BufferGeometry {
  const geo = new BufferGeometry();
  const pos: number[] = [];
  const idx: number[] = [];
  const rOuter = Math.max(0.5, radiusMm);
  const rInner = Math.max(0.1, rOuter - Math.max(0.3, bandMm));
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pos.push(Math.cos(a) * rInner, 0, Math.sin(a) * rInner);
  }
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pos.push(Math.cos(a) * rOuter, Math.max(0, liftMm), Math.sin(a) * rOuter);
  }
  for (let i = 0; i < segments; i++) {
    const i1 = (i + 1) % segments;
    idx.push(i, segments + i, segments + i1);
    idx.push(i, segments + i1, i1);
  }
  geo.setAttribute("position", new Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** 方瓶瓶身：四面墙 + 底，壁厚真实，合并为单一几何（一次 draw call）。 */
function squareBottleBody(w: number, h: number, d: number, wall: number, base: number): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const wallBox = (sx: number, sy: number, sz: number, x: number, y: number, z: number) => {
    const g = new BufferGeometry();
    const hx = sx / 2, hy = sy / 2, hz = sz / 2;
    const v = [
      -hx, -hy, -hz, hx, -hy, -hz, hx, hy, -hz, -hx, hy, -hz,
      -hx, -hy, hz, hx, -hy, hz, hx, hy, hz, -hx, hy, hz,
    ];
    const idx = [
      0, 2, 1, 0, 3, 2,
      4, 5, 6, 4, 6, 7,
      0, 1, 5, 0, 5, 4,
      1, 2, 6, 1, 6, 5,
      2, 3, 7, 2, 7, 6,
      3, 0, 4, 3, 4, 7,
    ];
    const pos = new Float32Array(v.length);
    for (let i = 0; i < v.length; i += 3) {
      pos[i] = v[i]! + x;
      pos[i + 1] = v[i + 1]! + y;
      pos[i + 2] = v[i + 2]! + z;
    }
    g.setAttribute("position", new Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  };
  parts.push(wallBox(w, base, d, 0, base / 2, 0)); // 底
  parts.push(wallBox(w, h - base, wall, 0, base + (h - base) / 2, -d / 2 + wall / 2));
  parts.push(wallBox(w, h - base, wall, 0, base + (h - base) / 2, d / 2 - wall / 2));
  parts.push(wallBox(wall, h - base, d - wall * 2, -w / 2 + wall / 2, base + (h - base) / 2, 0));
  parts.push(wallBox(wall, h - base, d - wall * 2, w / 2 - wall / 2, base + (h - base) / 2, 0));
  // 玻璃不需要 uv：统一剔除，保证 merge 时属性一致（否则 mergeGeometries 拒绝）
  parts.forEach((p) => p.deleteAttribute("uv"));
  const merged = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  return merged ?? new BufferGeometry();
}

/** 方瓶肩部：四棱台（由 4 段旋转体旋转 45° 得到真正的方形肩部）。 */
function squareShoulder(w: number, h: number, topW: number, d: number): BufferGeometry {
  const pts = [
    new Vector2(w / Math.SQRT2 / 2, 0),
    new Vector2(topW / Math.SQRT2 / 2, h),
  ];
  const g = new LatheGeometry(pts, 4, Math.PI / 4);
  g.scale(1, 1, d / w);
  return g;
}

/** 组装玻璃：旋转体壳体 / 方形瓶（瓶身 + 肩部 + 颈 + 塞）。 */
export function buildGlass(shape: VesselShape): BufferGeometry {
  if (shape.kind === "lathe") return latheShell(shape);
  const parts: BufferGeometry[] = [];
  parts.push(squareBottleBody(shape.width_mm, shape.bodyTop_mm, shape.depth_mm, shape.wall_mm, shape.baseThickness_mm));
  const shoulderH = 10;
  parts.push(squareShoulder(shape.width_mm, shoulderH, shape.mouthRadius_mm * 2.4, shape.depth_mm)
    .translate(0, shape.bodyTop_mm, 0));
  const neckH = 12;
  parts.push(new LatheGeometry([
    new Vector2(shape.mouthRadius_mm * 1.2, 0),
    new Vector2(shape.mouthRadius_mm, 3),
    new Vector2(shape.mouthRadius_mm, neckH - 3),
    new Vector2(shape.mouthRadius_mm * 1.12, neckH),
  ], 32).translate(0, shape.bodyTop_mm + shoulderH, 0));
  parts.forEach((p) => p.deleteAttribute("uv"));
  const merged = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  return merged ?? new BufferGeometry();
}

/** 烧杯倾倒嘴：口沿处一段加厚唇缘，仅作识别特征（+x 侧）。 */
export function beakerLip(radius: number, y: number): BufferGeometry {
  const g = new TorusGeometry(radius - 0.4, 0.7, 6, 24, Math.PI * 0.42);
  g.rotateX(Math.PI / 2);
  g.rotateY(-Math.PI * 0.21);
  g.translate(0, y, 0);
  return g;
}

/** 量筒六角底座。 */
export function cylinderBase(across: number, h: number): BufferGeometry {
  const g = new LatheGeometry([
    new Vector2(0, 0),
    new Vector2(across / 2 / Math.cos(Math.PI / 6) * 0.98, 0),
    new Vector2(across / 2 / Math.cos(Math.PI / 6), 1.2),
    new Vector2(across / 2 / Math.cos(Math.PI / 6) * 0.97, h - 1.5),
    new Vector2(across / 2 / Math.cos(Math.PI / 6) * 0.88, h),
    new Vector2(0, h),
  ], 6, Math.PI / 6);
  return g;
}

/* ------------------------------------------------------------------ */
/* 三件器材的现行轮廓（尺寸来自 apparatus 卡，04 §三）                    */
/* ------------------------------------------------------------------ */

/** 烧杯 250 mL：78 × 95，直壁圆角底 + 口沿外翻。 */
export function beaker250(): LatheShape {
  const R = 39, H = 95, base = 2.2, wall = 1.5;
  const shell: Array<[number, number]> = [];
  // 内腔：底部中心 → 内壁 → 口沿
  shell.push([0, base]);
  shell.push([R - wall - 4, base]);
  for (let i = 0; i <= 6; i++) {
    const a = -Math.PI / 2 + (i / 6) * (Math.PI / 2);
    shell.push([R - wall - 4 + Math.cos(a) * 4, base + 4 + Math.sin(a) * 4]);
  }
  shell.push([R - wall, 90]);
  shell.push([R - wall + 0.4, 93.4]);
  shell.push([R + 0.7, 95]);
  // 外壁：口沿 → 外壁 → 外底
  shell.push([R + 0.9, 92]);
  shell.push([R + 0.2, 88]);
  shell.push([R, 86]);
  shell.push([R, 5]);
  for (let i = 0; i <= 6; i++) {
    const a = (i / 6) * (Math.PI / 2);
    shell.push([R - 5 + Math.cos(a) * 5, 5 - Math.sin(a) * 5]);
  }
  shell.push([0, 0]);

  const cavity: Array<[number, number]> = [
    [0, base],
    [R - wall - 4, base],
    [R - wall - 1.2, base + 2.6],
    [R - wall, base + 4.4],
    [R - wall, 92],
    [R - wall + 0.5, 95],
  ];
  return { kind: "lathe", shell, cavity, height_mm: H, width_mm: R * 2, mouthRadius_mm: R - wall, capacity_mL: 250, baseThickness_mm: base };
}

/** 量筒 100 mL：外径 32 × 高 250，六角底座 60×8，喇叭口。 */
export function cylinder100(): LatheShape {
  const R = 16, H = 250, base = 8, wall = 1.3;
  const shell: Array<[number, number]> = [
    [0, base + 1.4],
    [R - wall - 3, base + 1.4],
    [R - wall, base + 4.4],
    [R - wall, 240],
    [R - wall + 0.8, 247],
    [R - wall + 1.4, 250],
    [R + 1.2, 250],
    [R + 0.3, 246],
    [R, 240],
    [R, base + 4],
    [R - 2, base + 0.6],
    [R - 4, base],
    [0, base],
  ];
  const cavity: Array<[number, number]> = [
    [0, base + 1.4],
    [R - wall - 3, base + 1.4],
    [R - wall, base + 4.4],
    [R - wall, 240],
    [R - wall + 1.4, 250],
  ];
  return { kind: "lathe", shell, cavity, height_mm: H, width_mm: R * 2, mouthRadius_mm: R - wall, capacity_mL: 100, baseThickness_mm: base + 1.4 };
}

/**
 * 常用架收藏瓶：**按试剂类别取的瓶型**（04 §六 类别色 + §3.2「6 瓶按类别区分」）。
 *
 * 按实验室的**真实惯例**分：
 *   酸  → 细口瓶 + 磨口玻璃塞（酸不会咬玻璃塞，而碱会把手在磨口的玻璃塞黏死）
 *   碱  → 细口瓶 + 橡胶塞（真实实验室就是这么装的）
 *   指示剂 → 滴瓶（酚酞/甲基橙本来就是滴瓶，细颈 + 胶头滴管帽）
 *   盐 / 溶剂 → 标准细口瓶
 *
 * **尺寸回到真实 250 mL 试剂瓶**：φ60 × 总高 ≤ 101.2（含瓶塞）——04 §3.2「瓶外径 60」。
 * 上一轮为迁就默认视口（上排 y=600、相机中心 y=96）把瓶压到 φ46×66：高宽比 1.25 的
 * 「小样瓶」，标签只剩 38 mm 高，1600×1000 下字掉到 7 px。那是取景的问题，不是瓶的问题。
 * 本轮把上排降到 540、相机中心抬到 140（见 world.ts），φ60 锥形细口瓶的瓶顶在屏幕上
 * 落在 y≈59 px（HUD 顶条 46 px 之下、留 13 px 余量），瓶身因此能按真实比例来：
 *   酸 94 + 磨口塞 7.2 = 101.2 ／ 碱 92 + 橡胶塞 9.1 = 101.1
 *   指示剂 84 + 胶头 14.6 = 98.6 ／ 盐·溶剂 94 + 磨口塞 7.2 = 101.2
 *   （瓶顶 y=641.2 → 屏幕 y≈61 px，离 HUD 顶条下沿 15 px）
 * 四只瓶仍是同一套差别：肩高 / 颈粗 / 瓶塞 / 瓶颈色环——器型差异是真的，不是换色。
 * 瓶塞与色环由 bench.ts 按同一份轮廓装上去。
 */
export interface ReagentBottleShape extends LatheShape {
  /** 瓶塞/瓶帽类型：玻璃磨口塞 / 橡胶塞 / 滴管胶头 */
  closure: "ground-glass" | "rubber" | "dropper";
  /** 瓶塞从哪个高度起（mm），也是瓶身轮廓的顶 */
  closureY: number;
  /** 瓶颈外半径（色环与瓶塞按它定位） */
  neckOuterR: number;
  /** 曲面标签的上沿（mm）：压在肩下 2 mm，随各瓶肩高走 */
  labelTopMm: number;
  /** 曲面标签的下沿（mm） */
  labelBottomMm: number;
}

function bottleBase(R: number, H: number, neckR: number, shoulderY: number, wall: number, base: number): LatheShape {
  const shell: Array<[number, number]> = [
    [0, base],
    [R - wall - 4, base],
    [R - wall, base + 3],
    [R - wall, shoulderY - 2],
    [R - wall - (R - wall - neckR) * 0.72, shoulderY + (H - shoulderY) * 0.55],
    [neckR, H - 4],
    [neckR + 0.6, H - 1.2],
    [neckR + 1.4, H],
    [neckR + 2.0, H],
    [neckR + 1.2, H - 3],
    [neckR + 0.2, H - 6],
    [neckR + 0.2, shoulderY + (H - shoulderY) * 0.55],
    [R, shoulderY],
    [R, 4],
    [R - 3, 0.8],
    [0, 0],
  ];
  const cavity: Array<[number, number]> = [
    [0, base],
    [R - wall - 4, base],
    [R - wall, base + 3],
    [R - wall, shoulderY - 2],
    [R - wall - (R - wall - neckR) * 0.72, shoulderY + (H - shoulderY) * 0.55],
    [neckR - 1.4, H - 4],
    [neckR - 1.4, H],
  ];
  return {
    kind: "lathe", shell, cavity, height_mm: H, width_mm: R * 2,
    mouthRadius_mm: neckR - 1.4, capacity_mL: 250, baseThickness_mm: base,
  };
}

export function reagentBottleAcid(): ReagentBottleShape {
  // 细口平肩瓶：φ60 × 94、肩高 80、颈 φ22；瓶塞另画（磨口玻璃塞，总高 101.2）
  const s = bottleBase(30, 94, 11, 80, 2.0, 2.6);
  return { ...s, closure: "ground-glass", closureY: 94, neckOuterR: 12.9, labelTopMm: 66, labelBottomMm: 10 };
}

export function reagentBottleBase(): ReagentBottleShape {
  // 细口圆肩瓶：φ60 × 92、肩高 76、颈略粗 φ24（橡胶塞要压得住），总高 101.1
  const s = bottleBase(30, 92, 12, 76, 2.0, 2.6);
  return { ...s, closure: "rubber", closureY: 92, neckOuterR: 13.8, labelTopMm: 62, labelBottomMm: 10 };
}

export function reagentBottleDropper(): ReagentBottleShape {
  // 滴瓶：φ60 × 84、矮肩 68 + φ18 细颈 + 胶头滴管帽（酚酞/甲基橙这类指示剂就是滴瓶），总高 98.6
  const s = bottleBase(30, 84, 9, 68, 2.0, 2.6);
  return { ...s, closure: "dropper", closureY: 84, neckOuterR: 10.7, labelTopMm: 54, labelBottomMm: 10 };
}

export function reagentBottleSalt(): ReagentBottleShape {
  // 盐/溶剂：标准细口瓶（与 §三 的 reagentBottle250 同族：φ60 × 94，总高 101.2）
  const s = bottleBase(30, 94, 11, 78, 2.0, 2.6);
  return { ...s, closure: "ground-glass", closureY: 94, neckOuterR: 12.7, labelTopMm: 64, labelBottomMm: 10 };
}

/** 试剂瓶 250 mL：φ60 × 110，圆肩 + 细颈 + 磨口塞（真实试剂瓶是旋转体，不是方柱）。 */
export function reagentBottle250(): LatheShape {
  const R = 30, H = 110, base = 2.6, wall = 2.0;
  const shoulderY = 100, neckR = 11;
  const shell: Array<[number, number]> = [
    [0, base],
    [R - wall - 4, base],
    [R - wall, base + 3],
    [R - wall, shoulderY],
    [neckR + 0.8, H - 8],
    [neckR + 0.8, H - 2],
    [neckR + 1.6, H],
    [R + 0.4, H],
    [R + 0.2, H - 4],
    [neckR + 0.2, H - 9],
    [R, shoulderY],
    [R, 4],
    [R - 3, 0.8],
    [0, 0],
  ];
  const cavity: Array<[number, number]> = [
    [0, base],
    [R - wall - 4, base],
    [R - wall, base + 3],
    [R - wall, shoulderY],
    [neckR - 1.2, H - 8],
    [neckR - 1.2, H],
  ];
  return {
    kind: "lathe", shell, cavity, height_mm: H, width_mm: R * 2,
    mouthRadius_mm: neckR - 1.2, capacity_mL: 250, baseThickness_mm: base,
  };
}

/**
 * 广口试剂瓶 250 mL：φ60 × 90，瓶壁 2.2，瓶口 φ45（卡：磨砂广口）。
 * 直筒身 + 短颈 + 外翻唇，与细颈试剂瓶区分开——固体药匙要能伸进去。
 */
export function reagentJar250(): LatheShape {
  const R = 30, H = 90, base = 3.4, wall = 2.2;
  const mouthR = 22.5;
  const shoulderY = 78;
  const shell: Array<[number, number]> = [
    [0, base],
    [R - wall - 3, base],
    [R - wall, base + 3.4],
    [R - wall, shoulderY],
    [mouthR + 0.6, H - 6],
    [mouthR + 0.9, H - 2],
    [mouthR + 1.6, H],
    [R + 0.3, H],
    [R + 0.1, H - 4],
    [mouthR + 0.2, H - 7],
    [R, shoulderY],
    [R, 4],
    [R - 3, 0.9],
    [0, 0],
  ];
  const cavity: Array<[number, number]> = [
    [0, base],
    [R - wall - 3, base],
    [R - wall, base + 3.4],
    [R - wall, shoulderY],
    [mouthR, H],
  ];
  return {
    kind: "lathe", shell, cavity, height_mm: H, width_mm: R * 2,
    mouthRadius_mm: mouthR, capacity_mL: 250, baseThickness_mm: base,
  };
}

/** 锥形瓶 250 mL：φ85 × 145，锥体 + 24/29 瓶颈（011 产气装置的标准反应瓶）。 */
export function flask250(): LatheShape {
  const R = 42.5, H = 145, base = 2.4, wall = 1.5;
  const shoulderY = 92, neckR = 14.5;
  const shell: Array<[number, number]> = [
    [0, base],
    [R - wall - 4, base],
    [R - wall, base + 3.2],
    [neckR, shoulderY],
    [neckR, H - 6],
    [neckR + 0.5, H - 2],
    [neckR + 1.4, H],
    [neckR + 2.0, H],
    [neckR + 1.4, H - 5],
    [neckR + 0.2, H - 8],
    [neckR + 0.2, shoulderY],
    [R + 0.2, 5],
    [R - 3, 1],
    [0, 0],
  ];
  const cavity: Array<[number, number]> = [
    [0, base],
    [R - wall - 4, base],
    [R - wall, base + 3.2],
    [neckR - wall, shoulderY],
    [neckR - wall, H - 8],
  ];
  return { kind: "lathe", shell, cavity, height_mm: H, width_mm: R * 2, mouthRadius_mm: neckR - wall, capacity_mL: 250, baseThickness_mm: base };
}

/**
 * 集气瓶 250 mL：φ65 × 120，直筒广口 + 卷边（011 排水/排空气集气）。
 *
 * 曾经是方柱：倒扣时从上方看进去是「开口朝上的玻璃罩」，与水槽里的水融成一片，
 * 「瓶里还剩多少水」这个唯一读数在画面上消失。真实集气瓶是旋转体，改成 lathe。
 * 标称 250 mL 是刻度口径；瓶口几何容量（brim）由截面积分给出，倒扣入水要灌满到瓶口。
 */
export function gasJar250(): LatheShape {
  const R = 32.5, H = 120, base = 3.0, wall = 2.2;
  const innerR = R - wall;
  const mouthY = H - 4;
  const shell: Array<[number, number]> = [
    [0, base],
    [innerR - 4, base],
    [innerR, base + 3.4],
    [innerR, mouthY],
    [innerR + 0.8, H - 1.5],
    [R + 0.7, H],
    [R + 0.9, H - 3],
    [R, mouthY - 1],
    [R, 4],
    [R - 3, 0.8],
    [0, 0],
  ];
  const cavity: Array<[number, number]> = [
    [0, base],
    [innerR - 4, base],
    [innerR, base + 3.4],
    [innerR, mouthY],
    [innerR + 0.6, H],
  ];
  return {
    kind: "lathe", shell, cavity, height_mm: H, width_mm: R * 2,
    mouthRadius_mm: innerR, capacity_mL: 250, baseThickness_mm: base,
  };
}

/**
 * 瓷蒸发皿 90 mm：浅碗 + 外翻唇，口径 90、高 40、容量 70 mL。
 *
 * 剖面用 y ∝ r^1.7 的浅碗（真实蒸发皿是浅球冠，不是圆锥——锥形会让液体在中心堆成尖，
 * 液面高度与体积的关系完全错）。壁厚 2.6 mm：瓷壁比玻璃厚，厚壁才配得上「局部过热会暴沸」。
 */
/**
 * 冰浴盆：口径 140 mm、深 75 mm 的大口盆（近直筒、略带锥度、口沿外翻）。
 *
 * 为什么单独一层剖面而不是复用蒸发皿：蒸发皿是 90 mm 浅皿（h/R ≈ 0.44），
 * 冰浴要装得下整只 250 mL 烧杯并让液面淹到杯身（h/R ≈ 1.07）。
 * 形状错了，玩家看到的是「杯底泡在一只浅碟里」，冰浴这件事就读不出来。
 */
/** 019 通用热浴盆剖面：口径/高度/壁厚/容量由器材卡派生，冰浴只是其中一组规格。 */
export function bathProfile(
  widthMm = 140, heightMm = 75, capacityMl = 1000, wallMm = 3.0,
): LatheShape {
  const R = widthMm / 2, H = heightMm, base = Math.max(2.5, wallMm + 1), wall = wallMm;
  const Ri = R - wall;
  // 盆不是漏斗：底要平、壁要接近竖直。早先指数取 1.15，剖面几乎是直线，
  // 渲染出来像一只马天尼杯（而不是"能坐进烧杯的盆"）。
  const innerY = (t: number) => base + (H - 6 - base) * Math.pow(t, 2.6);
  const shell: Array<[number, number]> = [];
  shell.push([0, base]);
  for (let i = 1; i <= 16; i++) {
    const t = i / 16;
    shell.push([Ri * t, innerY(t)]);
  }
  // 口沿外翻：冰浴盆的唇边要能挂住滴落的水
  shell.push([R + 1.6, H - 0.8]);
  shell.push([R + 0.6, H]);
  for (let i = 16; i >= 0; i--) {
    const t = i / 16;
    shell.push([R * t, (H - 2.2) * Math.pow(t, 2.8)]);
  }
  const cavity: Array<[number, number]> = [[0, base]];
  for (let i = 1; i <= 16; i++) {
    const t = i / 16;
    cavity.push([Ri * t, innerY(t)]);
  }
  const outer: Array<[number, number]> = [[0, 0]];
  for (let i = 1; i <= 16; i++) {
    const t = i / 16;
    outer.push([R * t, (H - 2.2) * Math.pow(t, 2.8)]);
  }
  return {
    kind: "lathe",
    shell,
    cavity,
    outer,
    height_mm: H,
    width_mm: R * 2,
    wall_mm: wall,
    baseThickness_mm: base,
    capacity_mL: capacityMl,
    mouthRadius_mm: Ri,
  } as LatheShape;
}

/** 冰浴盆（016）：φ140×75 mm、1 L，通用浴剖面的一个规格。 */
export function iceBath(): LatheShape {
  return bathProfile(140, 75, 1000, 3.0);
}

/** 019 瓷坩埚：φ40×35 mm、30 mL，壁厚 2 mm，外壁略外扩便于夹取。 */
export function crucibleProfile(): LatheShape {
  const R = 20, H = 35, base = 3.0, wall = 2.0;
  const Ri = R - wall;
  const shell: Array<[number, number]> = [[0, base]];
  for (let i = 1; i <= 10; i++) {
    const t = i / 10;
    shell.push([Ri * t, base + (H - 6 - base) * t ** 1.4]);
  }
  shell.push([R + 1.0, H - 1.2], [R + 0.4, H]);
  const outer: Array<[number, number]> = [[0, 0]];
  for (let i = 1; i <= 10; i++) {
    const t = i / 10;
    outer.push([R * t, (H - 2) * t ** 1.2]);
  }
  const cavity: Array<[number, number]> = [[0, base]];
  for (let i = 1; i <= 10; i++) {
    const t = i / 10;
    cavity.push([Ri * t, base + (H - 6 - base) * t ** 1.4]);
  }
  cavity.push([Ri + 0.3, H]);
  return {
    kind: "lathe", shell, cavity, outer,
    height_mm: H, width_mm: R * 2, wall_mm: wall,
    baseThickness_mm: base, capacity_mL: 30, mouthRadius_mm: Ri,
  } as LatheShape;
}

export function evaporatingDish(): LatheShape {
  const R = 45, H = 40, base = 3.4, wall = 2.6;
  const Ri = R - wall;
  const innerY = (t: number) => base + (H - 5 - base) * Math.pow(t, 1.7);
  const shell: Array<[number, number]> = [];
  // 内壁：底心 → 口沿（自内向外）
  shell.push([0, base]);
  for (let i = 1; i <= 14; i++) {
    const t = i / 14;
    shell.push([Ri * t, innerY(t)]);
  }
  // 口沿外翻（真实蒸发皿有一圈导流唇）
  shell.push([R + 0.8, H - 0.6]);
  shell.push([R + 0.2, H]);
  // 外壁：口沿 → 外底（自外向内）
  for (let i = 14; i >= 0; i--) {
    const t = i / 14;
    shell.push([R * t, (H - 2.4) * Math.pow(t, 1.8)]);
  }
  const cavity: Array<[number, number]> = [[0, base]];
  for (let i = 1; i <= 14; i++) {
    const t = i / 14;
    cavity.push([Ri * t, innerY(t)]);
  }
  cavity.push([Ri + 0.6, H]);
  return {
    kind: "lathe", shell, cavity, height_mm: H, width_mm: R * 2,
    mouthRadius_mm: Ri, capacity_mL: 70, baseThickness_mm: base,
  };
}

/** 水槽（011 集气）：200×150×80 的方槽，内腔约 2.0 L；水位由体积积分。 */
export function troughShape(): BoxShape {
  return {
    kind: "box", width_mm: 200, depth_mm: 150, height_mm: 80,
    wall_mm: 4, baseThickness_mm: 4, bodyTop_mm: 76, mouthRadius_mm: 92, capacity_mL: 2000,
  };
}

/**
 * 表面皿（016 补章）：φ90 的**浅碟**，外缘微微上翘。
 *
 * 与蒸发皿同为回转体，但只有 14 mm 深（蒸发皿 40 mm）：它是「把少量晶体捞出来看」
 * 的载体，不是容器。浅是功能性的——深了就是皿，晶体掉进底下看不到晶面。
 */
export function watchGlass(): LatheShape {
  const R = 45, H = 14, base = 2.2, wall = 1.8;
  const Ri = R - wall;
  const innerY = (t: number) => base + (H - 4 - base) * Math.pow(t, 2.2);
  const shell: Array<[number, number]> = [];
  shell.push([0, base]);
  for (let i = 1; i <= 12; i++) {
    const t = i / 12;
    shell.push([Ri * t, innerY(t)]);
  }
  shell.push([R + 1.2, H - 0.8]);
  shell.push([R + 1.0, H]);
  for (let i = 12; i >= 0; i--) {
    const t = i / 12;
    shell.push([R * t, (H - 1.6) * Math.pow(t, 2.4)]);
  }
  const cavity: Array<[number, number]> = [[0, base]];
  for (let i = 1; i <= 12; i++) {
    const t = i / 12;
    cavity.push([Ri * t, innerY(t)]);
  }
  cavity.push([Ri + 0.9, H]);
  return {
    kind: "lathe", shell, cavity, height_mm: H, width_mm: R * 2,
    mouthRadius_mm: Ri, capacity_mL: 20, baseThickness_mm: base,
  };
}

/** 试剂卡 → 形状（唯一入口；未知器材按容量回退到最接近的器型）。 */
export function shapeFor(
  apparatusId: string, capacityMl?: number,
  card?: { render?: { width_mm?: number; height_mm?: number }; physics?: { wall_thickness_mm?: number } },
): VesselShape {
  switch (apparatusId) {
    case "water_bath":
    case "oil_bath":
    case "sand_bath":
      return bathProfile(
        card?.render?.width_mm ?? 180, card?.render?.height_mm ?? 110,
        capacityMl ?? 1000, card?.physics?.wall_thickness_mm ?? 2.0,
      );
    case "crucible": return crucibleProfile();
    case "beaker_250ml": return beaker250();
    case "graduated_cylinder_100ml": return cylinder100();
    case "reagent_bottle": return reagentBottle250();
    case "reagent_jar": return reagentJar250();
    case "flask_250ml": return flask250();
    case "gas_jar_250ml": return gasJar250();
    case "evaporating_dish_90mm": return evaporatingDish();
    // 结晶皿与蒸发皿同为浅皿，只是更矮更宽（口径 90 / 高 30）；共用剖面，口径与高度由卡决定
    case "crystallizing_dish_90mm": return evaporatingDish();
    // 表面皿是更浅的碟（14 mm），晶体捞出来后要能在放大镜下看晶面
    case "watch_glass_90mm": return watchGlass();
    case "ice_bath": return iceBath();
    case "pneumatic_trough": return troughShape();
    default:
      if ((capacityMl ?? 0) >= 200) return beaker250();
      return reagentBottle250();
  }
}
