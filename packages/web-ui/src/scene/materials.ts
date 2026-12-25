/**
 * materials.ts — 玻璃/液体/台面材质基线与程序化贴图（04 §四）
 *
 * 一切材质参数取自 04 §4.1；颜色令牌见 04 §4.3。液体颜色不在此定义——只能来自求解指令。
 */
import {
  CanvasTexture, Color, DoubleSide, LinearFilter, MeshPhysicalMaterial, MeshStandardMaterial,
  RepeatWrapping, SRGBColorSpace, Texture, TextureLoader,
} from "three";

/** PBR 贴图缓存：CC0  micro-surface + SVG 派生局部细节，全部载于 /pbr（ASSETS.csv 逐项署名）。 */
const pbrLoader = new TextureLoader();
const pbrCache = new Map<string, Promise<Texture>>();
export function pbrTexture(name: string): Promise<Texture> {
  let p = pbrCache.get(name);
  if (!p) {
    p = new Promise<Texture>((resolve, reject) => {
      pbrLoader.load(`/pbr/${name}.jpg`, (t) => {
        t.wrapS = RepeatWrapping;
        t.wrapT = RepeatWrapping;
        t.minFilter = LinearFilter;
        t.magFilter = LinearFilter;
        t.anisotropy = 4;
        resolve(t);
      }, undefined, reject);
    });
    pbrCache.set(name, p);
  }
  return p;
}

/** 首帧前等待全部 PBR 贴图就绪，保证黄金截图可复现。 */
export async function preloadPbrTextures(): Promise<void> {
  const names = [
    "brushed-steel-normalgl", "brushed-steel-roughness",
    "turned-metal-normalgl", "turned-metal-roughness",
    "firebrick-normalgl", "firebrick-roughness", "firebrick-ambientocclusion",
    "rubber-normalgl", "rubber-roughness",
    "wood-normalgl", "wood-roughness",
    ...["graduations", "nameplate", "knurl", "firebrick", "vent", "mesh"].flatMap(
      (d) => [`detail-${d}-normalgl`, `detail-${d}-roughness`]),
  ];
  await Promise.all(names.map(pbrTexture));
}

/** 给材质挂 PBR 法线/粗糙度贴图（基色由令牌锚定，纹理只提供微表面）。 */
export function applySurfaceMaps(
  mat: MeshStandardMaterial,
  normalName: string,
  roughName: string,
  normalScale = 0.04,
  repeat: [number, number] = [1, 1],
): void {
  void Promise.all([pbrTexture(normalName), pbrTexture(roughName)]).then(([n, r]) => {
    mat.normalMap = n.clone();
    mat.roughnessMap = r.clone();
    for (const t of [mat.normalMap, mat.roughnessMap]) {
      t.repeat.set(repeat[0], repeat[1]);
      t.needsUpdate = true;
    }
    mat.normalScale.set(normalScale, normalScale);
    mat.needsUpdate = true;
  });
}

/** 色彩令牌（04 §4.3）。 */
export const TOKEN = {
  bgTop: "#eef0ea",
  bgBottom: "#e2e6df",
  bench: "#d9d2c4",
  cabinet: "#cfc8b8",
  shelfWood: "#b98d5e",
  metal: "#9aa0a4",
  ink: "#2a2a28",
  accent: "#2f6b4f",
  danger: "#c0392b",
} as const;

/**
 * 令牌的**可辨性派生色**（04 §4.3 没有、但 §七「四态可辨下限」要求）。
 *
 * `accentStrong`：`--accent` 同色相（H≈152°）压暗到相对亮度 0.087。
 * `--accent` 原值 #2f6b4f 压在同色系浅台面 #d9d2c4 上只有 4.19:1，过不了
 * B2/V27 的 4.5:1；#3aa87a（上一版的「提亮 20%」）只有 1.98:1，等于没画。
 * 实测对比度（WCAG 相对亮度）：对 #d9d2c4 = 6.04:1、对 #eef0ea = 7.91:1、
 * 对 #e2e6df = 7.19:1。见本轮回报「文档改动建议」。
 */
export const DERIVED = {
  accentStrong: "#1b5238",
  /** 选中态的浅色衬边（深色描边压在深色瓶身上时的对比底） */
  accentPaper: "#f4f8f3",
  /** 墙面：背景两支令牌之间的中性墙面（04 §二「背板提供接触阴影承接面」） */
  wallTop: "#e7e9e3",
  wallBottom: "#dde1da",
} as const;

/** 类别色（04 §六）：酸 / 碱 / 盐 / 指示剂 / 溶剂——瓶塞环带与标签色带共用。 */
export const CATEGORY_COLOR = {
  acid: "#c0392b",
  base: "#2f6b7f",
  salt: "#8a8272",
  indicator: "#7a4f9e",
  solvent: "#2f6b4f",
} as const;

/** 标签/贴图用的确定性伪随机：04 §10.1 要求黄金截图可复现，贴图噪声不许用 Math.random。 */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * 玻璃（04 §4.1 默认档）：`MeshPhysicalMaterial` + clearcoat 高光 + 低不透明度。
 *
 * 参数逐项对齐 04 §4.1：`transmission 0`、`transparent true`、`opacity 0.17`、
 * `ior 1.5`、`roughness 0.06`、`clearcoat 1`、`clearcoatRoughness 0.03`、
 * `specularIntensity 1.25`、`envMapIntensity 1.5`、`attenuationColor #e3eeeb`、
 * `attenuationDistance 420`、`side DoubleSide`、`depthWrite false`。
 *
 * 上一版把 opacity 压到 0.10、roughness 0.03、`side FrontSide`（单面只画外壁），
 * 在浅色台面上玻璃整件「透明到辨不出」——玩家要看贴标才知道那是烧杯（返修规格 P1-2）。
 * 现在双面（内壁 + 外壁两层）叠出 1−(1−0.17)² ≈ 0.31 的有效不透明度：仍能透见后墙与刻度，
 * 但器壁自己成形；再叠环境贴图高光（`envMapIntensity 1.5`）与边缘线稿，器型一眼可辨。
 */
export function glassMaterial(opts: { tint?: string; thickness?: number; transmission?: boolean } = {}): MeshPhysicalMaterial {
  const useTransmission = opts.transmission ?? false;
  const mat = new MeshPhysicalMaterial({
    color: new Color(opts.tint ?? "#c6d2ce"),
    transmission: useTransmission ? 0.97 : 0,
    ior: 1.5,
    thickness: opts.thickness ?? 1.2,
    roughness: 0.06,
    metalness: 0,
    clearcoat: 1,
    clearcoatRoughness: 0.03,
    attenuationColor: new Color("#e3eeeb"),
    attenuationDistance: 420,
    side: DoubleSide,
    transparent: !useTransmission,
    opacity: useTransmission ? 1 : 0.17,
    // 玻璃不写深度：否则会把杯内液体/液面（透明队列、稍后渲染）整片挡掉
    depthWrite: false,
    envMapIntensity: 1.5,
    specularIntensity: 1.25,
  });
  mat.userData.isGlass = true;
  return mat;
}

/**
 * 溶液（04 §4.1）：**透光**体色 + 高光，不用不透明涂层、不用 transmission。
 *
 * 旧实现把有色液体的 opacity 一路钳到 0.92，看起来是「果冻/颜料柱」，
 * 既看不见器壁也没有玻璃透光感（011 复审 P1-11）。真实溶液是透明的：
 * 颜色来自**吸收**（attenuation / 求解色），不是表面遮盖。浑浊体系才走低透光。
 * 017 视觉返修（D-017-15）进一步改为：颜色直接取求解色不混白、`transmission 0`，
 * 液面以下的透光比例由 `vessel.applyState` 每帧按吸光度写 `opacity`（此处默认值仅作兜底）。
 */
export function solutionMaterial(color: Color, opts: { attenuationDistance?: number; turbidity?: number; alpha?: number } = {}): MeshPhysicalMaterial {
  const turbid = Math.max(0, Math.min(1, opts.turbidity ?? 0));
  const alpha = Math.max(0.28, Math.min(0.92, opts.alpha ?? 0.62 + turbid * 0.3));
  return new MeshPhysicalMaterial({
    // 色相由求解指令给出：**不混白**。线性工作空间里 `lerp(WHITE, 0.1)` 会把纯色的
    // 零通道从 0 抬到 sRGB≈0.35（[187,0,146] → [194,89,161]），紫红被洗成淡粉紫。
    color: color.clone(),
    // **不用 transmission**（017 视觉返修，D-017-15）：Three.js 的 transmissive 管线
    // 在内腔体几何上把背景采样叠回体色（实测 56 左：求解 [187,0,146] → 渲染 (173,156,166)，
    // 饱和度 0.10，紫红洗成淡粉）。「看不见后墙」改成用 opacity 的透光比例表达
    // （1 − opacity = 0.62·10^(−0.15·A_max)，见 vessel.ts），色相保持解算值。
    transmission: 0,
    ior: 1.333,
    thickness: 7,
    attenuationColor: color.clone(),
    attenuationDistance: opts.attenuationDistance ?? (34 + (1 - alpha) * 180),
    roughness: 0.07 + turbid * 0.4,
    metalness: 0,
    transparent: true,
    // 默认兜底：vessel 每帧按 A_max 覆写 opacity（见 vessel.applyState）；浑浊体系才靠高 opacity 遮挡
    opacity: Math.max(0.45, Math.min(1, 0.68 + turbid * 0.32)),
    depthWrite: false,
    // 必须双面：内腔旋转体的法线朝内，FrontSide 会剔掉近侧壁、只剩远侧壁，
    // 水直接「消失」（只剩液面光圈）。
    side: DoubleSide,
    // 溶液是体吸收不是涂层：高光的镜面反射留给玻璃与液面，体色不被 clearcoat 洗白。
    envMapIntensity: 0.35,
    clearcoat: 0.18,
    clearcoatRoughness: 0.08,
    specularIntensity: 0.6,
    toneMapped: false,
  });
}

/**
 * 瓷（蒸发皿/结晶皿）：不透明的乳白釉面。
 *
 * 与玻璃的根本区别不是颜色，是**不透光**：瓷器里看不到侧后方，深度必须照常写入
 * （玻璃 `depthWrite:false` 是因为透明物会挡住液体的透明队列；瓷不会）。
 * 釉面高光靠 clearcoat，不靠 roughness——瓷是「亮而不镜」，粗糙度 0.34 正好。
 */
export function porcelainMaterial(): MeshPhysicalMaterial {
  const mat = new MeshPhysicalMaterial({
    color: new Color("#f4f2ec"),
    roughness: 0.34,
    metalness: 0,
    clearcoat: 0.7,
    clearcoatRoughness: 0.14,
    transmission: 0,
    transparent: false,
    opacity: 1,
    depthWrite: true,
    side: DoubleSide,
    envMapIntensity: 1.0,
  });
  applySurfaceMaps(mat, "detail-graduations-normalgl", "detail-graduations-roughness", 0.008, [2, 2]);
  return mat;
}

export function benchMaterial(): MeshStandardMaterial {
  // 04 §4.1：粗糙度 0.65、金属度 0、色 #d9d2c4。台面是哑光实心理化板，不是塑料亮面
  const mat = new MeshStandardMaterial({ color: new Color(TOKEN.bench), roughness: 0.65, metalness: 0, envMapIntensity: 0.35 });
  applySurfaceMaps(mat, "wood-normalgl", "wood-roughness", 0.012, [3, 1]);
  return mat;
}

export function cabinetMaterial(): MeshStandardMaterial {
  // 04 §4.1：粗糙度 0.7、金属度 0.1、色 #cfc8b8
  const mat = new MeshStandardMaterial({ color: new Color(TOKEN.cabinet), roughness: 0.7, metalness: 0.1, envMapIntensity: 0.55 });
  // 层压板（理化板）的竖向细纹：**均值 ≈ 1.0**，只给大面一点肌理，颜色仍只由 color 锚定令牌
  const map = cabinetGrainTexture();
  mat.map = map;
  applySurfaceMaps(mat, "wood-normalgl", "wood-roughness", 0.018, [2, 2]);
  return mat;
}

/**
 * 柜体层压板肌理：**近白**的竖向细纹 + 极低频明暗起伏（均值 ≈ 1.0）。
 *
 * 为什么需要它：柜体正面 1500 × 320 px 是一整块 uniform 色，07/39 这种正立面黄金截图里
 * 读成「贴了一张色纸」而不是一块板材（P2-7「仍偏干净矢量插画」）。颜色锚定令牌的规矩不变
 * （颜色只由 `cabinetMaterial().color` 给），这里只叠 ±3% 的肌理，mean 不变。
 */
export function cabinetGrainTexture(): CanvasTexture {
  const w = 256;
  const h = 256;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const rnd = seeded(0x4c1d7);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  // 竖向顺纹：细、长、低对比（层压板的印刷木纹就是这样）
  for (let i = 0; i < 170; i++) {
    const x = rnd() * w;
    const th = 0.5 + rnd() * 1.4;
    const a = 0.004 + rnd() * 0.016;
    ctx.fillStyle = rnd() > 0.5 ? `rgba(96,86,68,${a})` : `rgba(255,252,244,${a})`;
    ctx.fillRect(x, 0, th, h);
  }
  // 低频斑驳（同一张板的不同区域深浅不一）
  for (let i = 0; i < 26; i++) {
    const x = rnd() * w;
    const y = rnd() * h;
    const r = 40 + rnd() * 90;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, rnd() > 0.5 ? "rgba(110,98,78,0.020)" : "rgba(255,255,255,0.026)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  const tex = new CanvasTexture(canvas);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.repeat.set(1.6, 1.2);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * 柜门/抽屉面板的**边缘接触阴影**（内缘 AO）：中间透明、四边内收 3–14% 处渐暗到 0。
 *
 * 面板是一块 BoxGeometry，光照打上去是一个常数色——真实柜门在四周因为有 8–12 mm 的
 * 凹缝，边缘总比中间暗一档。这一层透明贴图贴在每个面板正前方 0.6 mm，把「缝」的
 * 明暗层次补出来，面板之间才不是「一块平板上画了几条线」。
 */
export function panelEdgeTexture(): CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, size, size);
  const d = 8; // 内收 8/128 ≈ 6%
  const edges: Array<[number, number, number, number, number, number, number]> = [
    // x0,y0,x1,y1, 渐变起, 渐变止, 垂直/水平
    [0, 0, size, d, 0, d, 0],
    [0, size - d, size, size, size, size - d, 0],
    [0, 0, d, size, 0, d, 1],
    [size - d, 0, size, size, size, size - d, 1],
  ];
  for (const [x0, y0, x1, y1, g0, g1, horiz] of edges) {
    const g = horiz
      ? ctx.createLinearGradient(g0, 0, g1, 0)
      : ctx.createLinearGradient(0, g0, 0, g1);
    g.addColorStop(0, "rgba(38,34,26,0.20)");
    g.addColorStop(0.55, "rgba(38,34,26,0.06)");
    g.addColorStop(1, "rgba(38,34,26,0)");
    ctx.fillStyle = g;
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
  }
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

/**
 * 面板**凹缝**的接触阴影：中间深、两端透明（用于 14–32 mm 宽的柜门/抽屉缝）。
 *
 * 缝里透出的是 11 mm 之后的柜体正面，正面朝光时它和门板一样亮——于是「缝」在屏上
 * 反而比门板更亮，读成「贴了一条亮胶带」。这层透明暗带按缝宽铺在柜体面前 0.6 mm，
 * 只加 0.2–0.3 的接触暗，缝就回到底下去。
 */
export function seamShadowTexture(): CanvasTexture {
  const w = 64;
  const h = 4;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, w, h);
  const grad = ctx.createLinearGradient(0, 0, w, 0);
  grad.addColorStop(0, "rgba(34,30,22,0)");
  grad.addColorStop(0.28, "rgba(34,30,22,0.30)");
  grad.addColorStop(0.5, "rgba(34,30,22,0.42)");
  grad.addColorStop(0.72, "rgba(34,30,22,0.30)");
  grad.addColorStop(1, "rgba(34,30,22,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

/**
 * 台面自后向前的柔和压暗：靠背墙那一带被架体与墙挡光，通常比前沿暗一档。
 * 只给**大面层次**，中段以下回到 0（材质门禁的台面探针在 z=+150，不吃这层）。
 */
export function benchDepthTexture(): CanvasTexture {
  const w = 4;
  const h = 64;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  // 画布 v=0（贴图底）对应平面 -y（台面前沿）；这里 v=0 暗在「后沿」侧，故从 h 到 0 画
  const grad = ctx.createLinearGradient(0, h, 0, 0);
  grad.addColorStop(0, "rgba(52,46,34,0)");
  grad.addColorStop(0.55, "rgba(52,46,34,0)");
  grad.addColorStop(1, "rgba(52,46,34,0.16)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

export function shelfWoodMaterial(): MeshStandardMaterial {
  // 04 §4.1：粗糙度 0.55、色 #b98d5e；木纹贴图均值 = 令牌色，只加纹理不加色偏
  const mat = new MeshStandardMaterial({ color: new Color(TOKEN.shelfWood), roughness: 0.55, metalness: 0.02, envMapIntensity: 0.5 });
  const map = woodGrainTexture();
  map.repeat.set(3, 1);
  mat.map = map;
  applySurfaceMaps(mat, "wood-normalgl", "wood-roughness", 0.025, [3, 1]);
  return mat;
}

export function metalMaterial(color: string = TOKEN.metal, roughness = 0.3): MeshStandardMaterial {
  // 04 §4.1：metalness 0.85、roughness 0.3、color #9aa0a4。
  // envMapIntensity 压到 0.55：金属的颜色 = 基色 × 反射环境，环境一满就发白
  // （实测立柱成 #b8bfc4，ΔE 11 偏离令牌）；压住环境后回到 #9aa0a4 附近，
  // 高光仍由主光/补光给。CC0 拉丝法线/粗糙度提供微表面，不覆盖令牌基色。
  const mat = new MeshStandardMaterial({
    color: new Color(color), roughness, metalness: 0.85, envMapIntensity: 0.55,
  });
  applySurfaceMaps(mat, "brushed-steel-normalgl", "brushed-steel-roughness", 0.045, [2, 2]);
  return mat;
}

/** 背景：柔和垂直渐变（04 §4.2），交给场景背景贴图，随视口拉伸。 */
export function backgroundTexture(): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 8;
  canvas.height = 256;
  const ctx = canvas.getContext("2d")!;
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, TOKEN.bgTop);
  grad.addColorStop(1, TOKEN.bgBottom);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 8, 256);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.magFilter = LinearFilter;
  tex.minFilter = LinearFilter;
  return tex;
}

/**
 * 背板墙面贴图（04 §二「背板 1600×780×10，提供接触阴影承接面」）。
 *
 * 上一版是暖米色釉面砖（#f2eee4→#ddd7c9 + 重灰缝）：04 §4.3 的令牌表里**没有**瓷砖暖色，
 * 大面积的方砖网格把整幅画面推成「平涂卡通风」（返修规格 P0-2）。背板在 04 里只是
 * 「接触阴影的承接面」——这里改成中性浅灰绿的实验台背墙：底色取背景令牌两端之间
 * （#e9ebe5 → #dfe3dc），只留极淡的竖向拼缝与细腻涂装质感，不与器材抢对比。
 */
export function wallTexture(): CanvasTexture {
  const w = 256;
  const h = 256;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const rnd = seeded(0x51ab3);
  // 自上而下的轻微明暗（墙不是一块死色）
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, DERIVED.wallTop);
  grad.addColorStop(1, DERIVED.wallBottom);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
  // 一条竖向拼缝（每 500 mm 一道）：给墙面一个尺度感，线本身比底色深 6%
  ctx.fillStyle = "rgba(70,78,70,0.10)";
  ctx.fillRect(0, 0, 2, h);
  ctx.fillStyle = "rgba(255,255,255,0.30)";
  ctx.fillRect(2, 0, 1, h);
  // 涂装肌理：极低对比的斑驳（不含高频网格，避免又变成「砖」）
  for (let i = 0; i < 1800; i++) {
    const a = 0.003 + rnd() * 0.004;
    ctx.fillStyle = rnd() > 0.5 ? `rgba(104,108,102,${a})` : `rgba(255,255,255,${a})`;
    const r = 1 + rnd() * 5;
    ctx.beginPath();
    ctx.arc(rnd() * w, rnd() * h, r, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new CanvasTexture(canvas);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/**
 * 墙脚接触阴影带：背板与台面相交处的柔和暗压（0→18 mm 内衰减到 0）。
 * 没有它，背板与台面就是两块贴在一起的色块；有它，墙「落」在台面后面。
 */
export function wallShadowTexture(opts: { fromTop?: boolean } = {}): CanvasTexture {
  const w = 4;
  const h = 64;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  // fromTop=false：暗在底部（墙脚阴影带，压在台面与背板交界）
  // fromTop=true ：暗在顶部（隔板投在背板上的接触阴影，紧贴隔板底面向下衰减）
  const grad = opts.fromTop ? ctx.createLinearGradient(0, 0, 0, h) : ctx.createLinearGradient(0, h, 0, 0);
  grad.addColorStop(0, "rgba(46,44,36,0.46)");
  grad.addColorStop(0.35, "rgba(46,44,36,0.18)");
  grad.addColorStop(1, "rgba(46,44,36,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

/** 隔板木纹：均值 = 令牌色 #b98d5e，只加纹理不加色偏（04 §4.1 颜色锚定令牌）。 */
export function woodGrainTexture(): CanvasTexture {
  const w = 256;
  const h = 64;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const rnd = seeded(0x9c3a1);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  // 顺纹暗条：细长、低频，越靠边越淡
  for (let i = 0; i < 36; i++) {
    const y = rnd() * h;
    const th = 0.6 + rnd() * 1.8;
    const a = 0.02 + rnd() * 0.05;
    ctx.fillStyle = `rgba(64,40,18,${a})`;
    ctx.beginPath();
    ctx.moveTo(0, y);
    for (let x = 0; x <= w; x += 16) {
      ctx.lineTo(x, y + Math.sin((x / w) * Math.PI * 2 + i) * 1.6);
    }
    ctx.lineTo(w, y + th);
    for (let x = w; x >= 0; x -= 16) {
      ctx.lineTo(x, y + th + Math.sin((x / w) * Math.PI * 2 + i) * 1.6);
    }
    ctx.closePath();
    ctx.fill();
  }
  // 少量亮纹
  for (let i = 0; i < 18; i++) {
    const y = rnd() * h;
    ctx.fillStyle = `rgba(255,240,214,${0.06 + rnd() * 0.07})`;
    ctx.fillRect(0, y, w, 0.8 + rnd() * 1.2);
  }
  const tex = new CanvasTexture(canvas);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** 接触阴影贴图：径向渐变（中心深、边缘透明），贴地渲染为 blob shadow。
 *  04 §4.2：阴影透明度 0.18–0.25、模糊半径 6–12 mm。贴图中心 0.85 × 材质 opacity 0.24
 *  = 落台有效 0.20（在区间内）；抬高时材质 opacity 降到 0.13 → 有效 0.11，读作「离台」。 */
export function contactShadowTexture(): CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
  grad.addColorStop(0, "rgba(0,0,0,0.85)");
  grad.addColorStop(0.38, "rgba(0,0,0,0.46)");
  grad.addColorStop(0.7, "rgba(0,0,0,0.16)");
  grad.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

/**
 * 玻璃高光条贴图（04 §4.1「玻璃高光条 / 边缘亮边」）。
 *
 * 横向高斯（中心最亮、两侧收到 0）+ 纵向两段收边（底部 14% 淡入、顶部 28% 淡出），
 * 贴在 `glassHighlightBand()` 的窄弧带上，读作「主光在器壁上的一条反射」。
 * 纯解析、无随机：黄金截图可复现。亮色取略偏冷的近白（#f4fbfa），
 * 压在 #c6d2ce ×0.17 的玻璃本体上才看得出「亮」，又不会比背景墙（#eef0ea）更刺眼。
 * 模块级缓存：每件器皿都要一条，逐件建 canvas 会在几十件器皿时白烧内存。
 */
let _glassHighlightTex: CanvasTexture | null = null;
export function glassHighlightTexture(): CanvasTexture {
  if (_glassHighlightTex) return _glassHighlightTex;
  const w = 48;
  const h = 192;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(w, h);
  const smooth = (a: number, b: number, x: number): number => {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  for (let y = 0; y < h; y++) {
    // 画布 y=0 是贴图顶部（uv v=1），故 t 自底向上为 1 − (y+0.5)/h
    const t = 1 - (y + 0.5) / h;
    const vFade = smooth(0, 0.14, t) * (1 - smooth(0.72, 1, t));
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w;
      const g = Math.exp(-(((u - 0.5) / 0.19) ** 2));
      const a = 0.55 * g * vFade;
      const i = (y * w + x) * 4;
      img.data[i] = 244;
      img.data[i + 1] = 251;
      img.data[i + 2] = 250;
      img.data[i + 3] = Math.round(a * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  _glassHighlightTex = tex;
  return tex;
}

/**
 * 台面细微纹理：**近白**的细砂颗粒（均值 ≈ 1.0），只给粗糙度一点肌理。
 *
 * 上一版贴图底色写死 #d9d2c4 且材质 color 被设成 #ffffff——台面颜色就跑到贴图里去了，
 * 材质 color 与 04 §4.3 令牌脱钩（V26 比对的是「场景主色 vs 令牌」，一旦贴图或光照变了
 * 就对不上账）。现在颜色只由 `benchMaterial().color = #d9d2c4` 给，贴图只做 ±5% 的明度噪声。
 */
export function benchSpeckleTexture(): CanvasTexture {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const rnd = seeded(0x2b7f1);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 5200; i++) {
    const a = 0.02 + rnd() * 0.05;
    ctx.fillStyle = rnd() > 0.5 ? `rgba(88,88,86,${a})` : `rgba(255,255,255,${a})`;
    const r = 0.4 + rnd() * 1.1;
    ctx.beginPath();
    ctx.arc(rnd() * size, rnd() * size, r, 0, Math.PI * 2);
    ctx.fill();
  }
  // 大尺度微弱斑驳（避免台面在 1600 px 宽度上读成一块平色）
  for (let i = 0; i < 40; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const r = 30 + rnd() * 60;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const dark = rnd() > 0.5;
    g.addColorStop(0, dark ? "rgba(104,104,100,0.026)" : "rgba(255,255,255,0.040)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  const tex = new CanvasTexture(canvas);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.repeat.set(4, 2);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

export interface LabelOptions {
  /** 类别色（04 §六 类别色：酸/碱/盐/指示剂/溶剂）——标签顶部色带 */
  categoryColor?: string;
  /** 类别字（酸 / 碱 / 指示剂 …），画在色带里 */
  categoryLabel?: string;
  /** 第三行小字：浓度 / 说明 */
  note?: string;
  /**
   * 紧凑版式（常用架小瓶专用）：画布按 `aspect` 定比例，省掉浓度行，把字号让给名称与化学式。
   * 收藏瓶受默认视口净高压到 50–58 mm，标签面只剩 ~38 mm 高；沿用默认版式的
   * 0.185·h 字号在 1600×1000 默认视口下会掉到 5 px 以下（读不出），所以对小标签换版式，
   * 而不是把字缩小。默认标签（台面试剂瓶、广口瓶…）不走这条分支，版式不变。
   */
  compact?: boolean;
  /** 标签面物理宽高比（宽/高）：紧凑版式据此定画布，避免字被横向拉扁 */
  aspect?: number;
}

/**
 * 试剂瓶标签（04 §六「瓶身 + 标签色块」、「名称 + 化学式 + 类别色三重区分」）。
 *
 * 版式按**可读性**定：顶部类别色带（类别字 12 px 等效）、中部名称（最大字号）、
 * 下部化学式与浓度。名称 4 个汉字要占满一行（240/256 px），字号只能给到 0.19·h——
 * 货架瓶的标签面要足够大（52 mm 宽 × 68 mm 高）才能在 1600×1000 默认视口下
 * 仍读得出「氢氧化钠」，这就是 §三「标签区 36×40」必须上调的原因（见回报）。
 */
export function labelTexture(title: string, formula: string, hazard: boolean, opts: LabelOptions = {}): CanvasTexture {
  const compact = opts.compact === true;
  // 紧凑版式：画布宽固定 352，高按标签面物理比例反算（aspect = 宽/高），字不被拉扁
  const w = compact ? 352 : 256;
  const h = compact ? Math.max(120, Math.round(352 / (opts.aspect ?? 1.7))) : 320;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fbfaf5";
  ctx.fillRect(0, 0, w, h);
  // 纸边
  ctx.strokeStyle = "#b9b3a3";
  ctx.lineWidth = compact ? 4 : 5;
  const border = ctx.lineWidth;
  ctx.strokeRect(border / 2, border / 2, w - border, h - border);

  // 顶部类别色带（04 §六 类别色）；无类别（场景里非试剂容器）时退回中性墨带
  const bandH = Math.round(h * (compact ? 0.25 : 0.17));
  const band = opts.categoryColor ?? "#5c6156";
  ctx.fillStyle = band;
  ctx.fillRect(0, 0, w, bandH);
  if (hazard) {
    // 危险品：色带下缘加一道 --danger 细线（不改变类别色，只多一重提示）
    ctx.fillStyle = TOKEN.danger;
    ctx.fillRect(0, bandH, w, compact ? 5 : 8);
  }
  if (opts.categoryLabel) {
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const catSize = compact ? Math.round(bandH * 0.7) : 44;
    ctx.font = `700 ${catSize}px 'Noto Sans CJK SC', 'PingFang SC', 'Microsoft YaHei', sans-serif`;
    ctx.fillText(opts.categoryLabel, w / 2, bandH / 2 + (compact ? 1 : 2));
  }

  // 名称：按标签宽度自适应字号（原先只按行数定字号，「水（溶剂）」5 字 295 px 直接
  // 冲出 256 px 画布被裁成残字）。长名在括号前折成两行，两行合计仍比硬缩字号更可读。
  ctx.fillStyle = "#1c1a16";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  let lines = title.split("\n");
  if (!compact && lines.length === 1 && [...title].length > 5) {
    const m = title.match(/^(.+?)([（(].*)$/);
    if (m && m[1] && m[2]) lines = [m[1], m[2]];
  }
  const maxChars = Math.max(1, ...lines.map((l) => [...l].length));
  const fitW = w * 0.9;
  const nameSize = compact
    ? Math.round(Math.min(h * 0.34, fitW / maxChars))
    : Math.round(Math.min(
      lines.length > 1 ? h * 0.125 : h * 0.185,
      fitW / maxChars,
    ));
  ctx.font = `750 ${nameSize}px 'Noto Sans CJK SC', 'PingFang SC', 'Microsoft YaHei', sans-serif`;
  const nameTop = bandH + (h - bandH) * (compact ? 0.42 : 0.28);
  lines.forEach((line, i) => ctx.fillText(line, w / 2, nameTop + i * nameSize * 1.12));

  // 化学式：按标签宽度收字号。原先默认版式恒 46px，长式（CnH2n+2 (n≈14–18 混合物)）
  // 横向溢出画布被切掉两端；超宽且含空格/括号时折成两行，字号按最长行反算。
  ctx.fillStyle = "#2a2a28";
  let formulaLines = formula ? [formula] : [];
  if (!compact && formulaLines.length === 1 && [...formula].length * 46 > w * 0.88) {
    const sp = formula.search(/\s/);
    const par = formula.search(/[（(]/);
    const cut = sp > 0 ? sp : par > 0 ? par : -1;
    if (cut > 0) formulaLines = [formula.slice(0, cut).trim(), formula.slice(cut).trim()].filter(Boolean);
  }
  const maxFChars = Math.max(1, ...formulaLines.map((l) => [...l].length));
  const formulaSize = compact
    ? Math.round(Math.min(h * 0.24, (w * 0.86) / maxFChars))
    : Math.round(Math.min(46, (w * 0.88) / maxFChars));
  ctx.font = `600 ${formulaSize}px ui-monospace, 'DejaVu Sans Mono', monospace`;
  const formulaMid = bandH + (h - bandH) * (compact ? 0.8 : 0.66);
  formulaLines.forEach((line, i) => {
    const y = formulaLines.length === 1
      ? formulaMid
      : formulaMid + (i - (formulaLines.length - 1) / 2) * formulaSize * 1.18;
    ctx.fillText(line, w / 2, y);
  });

  // 浓度/说明（紧凑版式不放：34–40 mm 的标签面上第三行会掉到 3 px，等于糊字）
  if (opts.note && !compact) {
    ctx.fillStyle = "#5a564b";
    const noteSize = Math.round(Math.min(34, (w * 0.88) / Math.max(1, [...opts.note].length)));
    ctx.font = `500 ${noteSize}px 'Noto Sans CJK SC', 'PingFang SC', sans-serif`;
    ctx.fillText(opts.note, w / 2, bandH + (h - bandH) * 0.87);
  }
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** 场景内文字标牌（试剂架分类、器材名），透明底、深墨色。 */
export function plaqueTexture(text: string, opts: { width?: number; height?: number; size?: number; color?: string } = {}): CanvasTexture {
  const w = opts.width ?? 256;
  const h = opts.height ?? 64;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = opts.color ?? TOKEN.ink;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `600 ${opts.size ?? 40}px 'Noto Sans CJK SC', 'PingFang SC', 'Microsoft YaHei', sans-serif`;
  ctx.fillText(text, w / 2, h / 2 + 2);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}
