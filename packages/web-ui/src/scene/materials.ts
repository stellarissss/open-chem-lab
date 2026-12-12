/**
 * materials.ts — 玻璃/液体/台面材质基线与程序化贴图（04 §四）
 *
 * 一切材质参数取自 04 §4.1；颜色令牌见 04 §4.3。液体颜色不在此定义——只能来自求解指令。
 */
import {
  CanvasTexture, Color, DoubleSide, FrontSide, MeshPhysicalMaterial, MeshStandardMaterial,
  LinearFilter, SRGBColorSpace, RepeatWrapping,
} from "three";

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
 * 玻璃（04 §4.1）：**高光 + 极低不透明度**的透明玻璃，默认不走 transmission。
 *
 * 实测（软渲染与集成显卡同口径）：`transmission 0.97` 采样场景 RT 时会把背景压到约
 * 0.67 亮度并偏绿，整只烧杯像墨绿塑料；关掉 transmission、改用 0.10 不透明度 +
 * clearcoat 高光后，无色玻璃透亮、背景可透见、刻度可读，且省掉一次全场景 RT。
 * 双面玻璃叠两层的有效不透明度约 0.19——再高就看不到背后的柜架与墙壁，像奶白塑料杯。
 * `transmission: true` 保留为高质量档，参数与 04 对齐后可逐档开启。
 */
export function glassMaterial(opts: { tint?: string; thickness?: number; transmission?: boolean } = {}): MeshPhysicalMaterial {
  const useTransmission = opts.transmission ?? false;
  return new MeshPhysicalMaterial({
    color: new Color(opts.tint ?? "#f4faf8"),
    transmission: useTransmission ? 0.97 : 0,
    ior: 1.5,
    thickness: opts.thickness ?? 1.2,
    roughness: 0.03,
    metalness: 0,
    clearcoat: 1,
    clearcoatRoughness: 0.02,
    attenuationColor: new Color("#f2f8f6"),
    attenuationDistance: 420,
    // 单面：双面时玻璃前后壁 + 口沿四层叠加，7° 俯视下杯口变成一圈深灰「胶圈」
    side: useTransmission ? DoubleSide : FrontSide,
    transparent: !useTransmission,
    opacity: useTransmission ? 1 : 0.1,
    // 玻璃不写深度：否则会把杯内液体/液面（透明队列、稍后渲染）整片挡掉
    depthWrite: false,
    envMapIntensity: 1.5,
    specularIntensity: 1.25,
  });
}

/**
 * 溶液（04 §4.1）：半透明体色 + 高光，不用 transmission。
 *
 * 玻璃本身是透射材质；若液体也走透射，二者会进入同一条透射队列并互相采样，
 * 出现"液体被玻璃遮住/整杯染色"的排序失真。溶液改用带 alpha 的体色后，
 * 颜色可读性、刻度透视与集成显卡帧率都更好，也符合 04 §十一.5「液体裁剪到器型」。
 */
/**
 * 溶液（04 §4.1）：**透光**体色 + 高光，不用不透明涂层。
 *
 * 旧实现把有色液体的 opacity 一路钳到 0.92，看起来是「果冻/颜料柱」，
 * 既看不见器壁也没有玻璃透光感（011 复审 P1-11）。真实溶液是透明的：
 * 颜色来自**吸收**（attenuation），不是表面遮盖。浑浊体系才走低透光。
 */
export function solutionMaterial(color: Color, opts: { attenuationDistance?: number; turbidity?: number; alpha?: number } = {}): MeshPhysicalMaterial {
  const turbid = Math.max(0, Math.min(1, opts.turbidity ?? 0));
  const alpha = Math.max(0.28, Math.min(0.92, opts.alpha ?? 0.62 + turbid * 0.3));
  const transmission = Math.max(0.06, (1 - turbid) * 0.72);
  return new MeshPhysicalMaterial({
    color: color.clone().lerp(new Color("#ffffff"), 0.1),
    transmission,
    ior: 1.333,
    thickness: 7,
    attenuationColor: color.clone(),
    attenuationDistance: opts.attenuationDistance ?? (34 + (1 - alpha) * 180),
    roughness: 0.07 + turbid * 0.4,
    metalness: 0,
    transparent: true,
    // 浑浊（胶体/悬浊）才靠不透明度遮挡；清液几乎完全透光
    opacity: Math.max(0.45, Math.min(1, 0.68 + turbid * 0.32)),
    depthWrite: false,
    // 必须双面：内腔旋转体的法线朝内，FrontSide 会剔掉近侧壁、只剩远侧壁，
    // 水直接「消失」（只剩液面光圈）。
    side: DoubleSide,
    envMapIntensity: 0.9,
    clearcoat: 0.7,
    clearcoatRoughness: 0.08,
    specularIntensity: 1,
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
  return new MeshPhysicalMaterial({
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
}

export function benchMaterial(): MeshStandardMaterial {
  return new MeshStandardMaterial({ color: new Color(TOKEN.bench), roughness: 0.62, metalness: 0.03 });
}

export function cabinetMaterial(): MeshStandardMaterial {
  return new MeshStandardMaterial({ color: new Color(TOKEN.cabinet), roughness: 0.72, metalness: 0.06 });
}

export function shelfWoodMaterial(): MeshStandardMaterial {
  return new MeshStandardMaterial({ color: new Color(TOKEN.shelfWood), roughness: 0.56, metalness: 0.02 });
}

export function metalMaterial(color: string = TOKEN.metal, roughness = 0.3): MeshStandardMaterial {
  return new MeshStandardMaterial({ color: new Color(color), roughness, metalness: 0.85 });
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
 * 护墙瓷砖贴图（04 §二「背板」）：实验室常见釉面方砖 + 细灰缝。
 * 引入横向节奏与轻微釉光，避免大面积空白墙压垮画面，并为玻璃器皿提供背景对比。
 */
export function backsplashTexture(): CanvasTexture {
  const w = 256;
  const h = 128;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const grout = 5;
  // 釉面砖：上亮下沉的微渐变
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, "#f2eee4");
  grad.addColorStop(0.55, "#e9e4d8");
  grad.addColorStop(1, "#ddd7c9");
  ctx.fillStyle = "#cfc8ba";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = grad;
  ctx.fillRect(grout, grout, w - grout * 2, h - grout * 2);
  // 釉面高光（左上角微亮）
  const sheen = ctx.createLinearGradient(0, 0, w, h);
  sheen.addColorStop(0, "rgba(255,255,255,0.36)");
  sheen.addColorStop(0.5, "rgba(255,255,255,0.04)");
  sheen.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = sheen;
  ctx.fillRect(grout, grout, w - grout * 2, h - grout * 2);
  // 釉面细微不均匀
  for (let i = 0; i < 900; i++) {
    const a = 0.012 + Math.random() * 0.022;
    ctx.fillStyle = Math.random() > 0.5 ? `rgba(120,112,96,${a})` : `rgba(255,255,255,${a})`;
    ctx.beginPath();
    ctx.arc(Math.random() * w, Math.random() * h, 0.5 + Math.random() * 1.6, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new CanvasTexture(canvas);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** 接触阴影贴图：径向渐变（中心深、边缘透明），贴地渲染为 blob shadow。 */
export function contactShadowTexture(): CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
  grad.addColorStop(0, "rgba(0,0,0,0.55)");
  grad.addColorStop(0.45, "rgba(0,0,0,0.30)");
  grad.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

/** 台面细微纹理：细砂质感，避免大面积纯色塑料感。 */
export function benchSpeckleTexture(): CanvasTexture {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#d9d2c4";
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 5200; i++) {
    const a = 0.03 + Math.random() * 0.05;
    ctx.fillStyle = Math.random() > 0.5 ? `rgba(80,70,55,${a})` : `rgba(255,255,255,${a})`;
    const r = 0.4 + Math.random() * 1.1;
    ctx.beginPath();
    ctx.arc(Math.random() * size, Math.random() * size, r, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new CanvasTexture(canvas);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.repeat.set(6, 3);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

/** 试剂瓶标签：白底 + 名称 + 分子式 + 危险色带（04 §六「瓶身 + 标签色块」）。 */
export function labelTexture(title: string, formula: string, hazard: boolean): CanvasTexture {
  const w = 256;
  const h = 320;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fbfaf4";
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = "#c9c4b4";
  ctx.lineWidth = 6;
  ctx.strokeRect(3, 3, w - 6, h - 6);
  if (hazard) {
    ctx.fillStyle = "#c0392b";
    ctx.fillRect(0, 0, w, 18);
  }
  ctx.fillStyle = "#23201b";
  ctx.textAlign = "center";
  ctx.font = "600 44px 'Noto Sans CJK SC', 'PingFang SC', 'Microsoft YaHei', sans-serif";
  const lines = title.split("\n");
  lines.forEach((line, i) => ctx.fillText(line, w / 2, 116 + i * 50));
  ctx.font = "500 38px ui-monospace, 'DejaVu Sans Mono', monospace";
  ctx.fillText(formula, w / 2, 236);
  ctx.fillStyle = "#6f6a5c";
  ctx.font = "500 30px 'Noto Sans CJK SC', 'PingFang SC', sans-serif";
  ctx.fillText("0.1 mol/L", w / 2, 288);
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
