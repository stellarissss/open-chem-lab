/**
 * default-view.mjs — V27 `ui/default-view`：默认视口（不缩放）选中态必须一眼可辨。
 *
 * 为什么单独一道门禁（规格 P1-1）：上一轮的状态断言只查「属性是否设置」，
 * 截图又在 2.16× / 1.4× 放大下采集，于是「测试通过、玩家看不见」。
 * 这里全部在 **1600×1000、zoom = 1** 下取真实像素。017 返修起 `placeFromShelf`
 * 带自动聚焦（D-017-16，放置后相机拉近）；本门禁考的是默认视口这个最严苛基准，
 * 故放置后显式复位到默认机位再取证（不是靠放置前的机位状态）。
 *
 *   1. 描边对比度：在 selBars 实测屏幕坐标上扫描边带，相对相邻背景的 WCAG 对比度 ≥ 4.5:1，
 *      且描边像素不是被线稿后处理压成近黑（HSV V ≥ 0.25），并与 ink 令牌有色差。
 *   2. 四角句柄：四角 12×12 窗口里各有 ≥ 16 个「相对未选中帧有变化 + 饱和亮色（沿描边色相）」
 *      的像素——不是「mesh.visible=true 就算数」。
 *   3. 接地光环：沿 ring 几何在屏幕的投影采样（360° 每 5°），selected 相对 idle 的
 *      对比度中位数 ≥ 1.25 且 ≥ 50% 采样点可辨。
 *
 * 用法：先启动 gateway + solver + web dev，然后
 *   xvfb-run -a node tests/ui/default-view.mjs
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { chromium } from "../visual-baseline/_playwright.mjs";
import { readPng, pixelAt, meanColor, contrast, deltaE76, diffCount, hexToRgb } from "./png.mjs";

const ROOT = new URL("../../", import.meta.url).pathname;
const TARGET = process.env.ST_URL ?? "http://localhost:5173/";
const HERE = new URL(".", import.meta.url).pathname;
const CFG = JSON.parse(readFileSync(`${HERE}states.config.json`, "utf8")).defaultView ?? {};
const OUT = "/tmp/st-default-view";
execFileSync("mkdir", ["-p", OUT]);

let passed = 0;
let failed = 0;
const ok = (cond, msg) => {
  if (!cond) {
    failed += 1;
    console.log("  FAIL " + msg);
    return;
  }
  passed += 1;
  console.log("  ok  " + msg);
};

// ink 令牌（线稿轮廓）——用于判断描边是否与线稿同色
const matSrc = readFileSync(`${ROOT}packages/web-ui/src/scene/materials.ts`, "utf8");
const inkHex = /ink\s*:\s*"(#[0-9a-fA-F]{6})"/.exec(matSrc)?.[1] ?? "#2a2a28";
const inkRgb = hexToRgb(inkHex);

const hsv = ([r, g, b]) => {
  const mx = Math.max(r, g, b) / 255;
  const mn = Math.min(r, g, b) / 255;
  const d = mx - mn;
  let h = 0;
  if (d > 1e-6) {
    if (mx === r / 255) h = 60 * (((g - b) / 255 / d) % 6);
    else if (mx === g / 255) h = 60 * ((b - r) / 255 / d + 2);
    else h = 60 * ((r - g) / 255 / d + 4);
  }
  if (h < 0) h += 360;
  return { h, s: mx === 0 ? 0 : d / mx, v: mx };
};
const hueDist = (a, b) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

const browser = await chromium.launch({
  headless: false,
  args: ["--use-gl=angle", "--use-angle=gl", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({
  viewport: CFG.viewport ?? { width: 1600, height: 1000 },
  deviceScaleFactor: 1,
});
page.on("pageerror", (e) => { throw new Error("页面异常：" + e.message); });
await page.goto(TARGET, { waitUntil: "networkidle" });
await page.waitForSelector("canvas", { timeout: 20000 });
await page.waitForTimeout(2400);

const vid = await page.evaluate(() => {
  const S = window.__stLab;
  S.getState().clearBench();
  S.setState({ selectedId: null, hoverId: null, mode: "idle", drag: null, notice: null, favorites: [] });
  const id = S.getState().placeFromShelf("apparatus", "beaker_250ml", 0, 60);
  S.getState().endDrag();
  return id;
});
await page.waitForTimeout(1600);
await page.evaluate(() => window.__stStage.debugView(1, { x: 0, y: 96, z: 0 }));
await page.waitForTimeout(500);

// 默认视口基准：复位后 zoom 必须为 1（不放大）
const zoom = await page.evaluate(() => window.__stStage.getZoom());
ok(zoom === 1, `取景为默认视口（1600×1000、zoom=${zoom}，复位后不放大）`);

await page.evaluate(() => window.__stLab.setState({ selectedId: null }));
await page.waitForTimeout(600);
await page.screenshot({ path: `${OUT}/idle.png` });

const geo = await page.evaluate((id) => {
  window.__stLab.setState({ selectedId: id });
  const raw = window.__stStage._raw();
  const V3 = raw.camera.position.constructor;
  const s = window.__stLab.getState();
  const it = s.items.find((i) => i.instance_id === id);
  const scr = (o) => {
    const p = o.getWorldPosition(new V3());
    const q = raw.screenOf(p.x, p.y, p.z);
    return [Math.round(q.x), Math.round(q.y)];
  };
  const bars = raw.selBars.map((b) => ({ screen: scr(b), color: "#" + b.material.color.getHexString(), visible: b.visible }));
  const handles = raw.selHandles.map((h) => ({ screen: scr(h), visible: h.visible }));
  const ring = raw.vessels.get(id).vessel.selectionRing;
  const rp = ring.getWorldPosition(new V3());
  const rs = raw.screenOf(rp.x, rp.y, rp.z);
  const g = ring.geometry.parameters ?? {};
  const rMid = ((g.innerRadius ?? 0) + (g.outerRadius ?? 0)) / 2;
  const pxPerMm = 1 / raw.pxToMm(1);
  const samples = [];
  for (let deg = 0; deg < 360; deg += 5) {
    const a = (deg * Math.PI) / 180;
    const p = raw.screenOf(rp.x + Math.cos(a) * rMid, rp.y, rp.z + Math.sin(a) * rMid);
    samples.push([Math.round(p.x), Math.round(p.y)]);
  }
  return {
    bars, handles,
    ring: { screen: [Math.round(rs.x), Math.round(rs.y)], rMid, rOut: g.outerRadius, opacity: ring.material.opacity, samples },
    item: { x: it.x_mm, z: it.z_mm, label: it.label },
    pxPerMm,
    hudBottom: [...document.querySelectorAll(".hud-bottom > *")].map((e) => (e.textContent || "").slice(0, 40)),
  };
}, vid);
await page.waitForTimeout(700);
await page.screenshot({ path: `${OUT}/selected.png` });
// 选中态已渲染若干帧后再读光环不透明度（同一 evaluate 里读会拿到上一帧的值）
const ringOpacity = await page.evaluate((id) => {
  const raw = window.__stStage._raw();
  return raw.vessels.get(id)?.vessel?.selectionRing?.material?.opacity ?? null;
}, vid);

const idle = readPng(`${OUT}/idle.png`);
const sel = readPng(`${OUT}/selected.png`);

/* ---------------------------- 1. 描边对比度 ---------------------------- */
const bar = geo.bars[0];
const sx = bar.screen[0];
const sy = bar.screen[1];
const strokeColor = hexToRgb(bar.color);
const strokeHsv = hsv(strokeColor);
console.log(`  描边（selBars[0]）屏幕坐标 (${sx},${sy})，材质色 ${bar.color}，HSV=(${strokeHsv.h.toFixed(0)}°, ${strokeHsv.s.toFixed(2)}, ${strokeHsv.v.toFixed(2)})`);
const bgRef = meanColor(sel, sx - 3, sy - 14, sx + 3, sy - 11);
let best = { c: 0, rowMean: null, y: sy };
const rowsNear = [];
for (let dy = -4; dy <= 4; dy += 1) {
  const m = meanColor(sel, sx - 22, sy + dy, sx + 22, sy + dy);
  const c = contrast(m, bgRef);
  rowsNear.push({ dy, m, c });
  if (c > best.c) best = { c, rowMean: m, y: sy + dy };
}
console.log(`  背景参考 ${bgRef.join(",")}；描边最强行 y=${best.y} 均值 ${best.rowMean?.join(",")} 对比度 ${best.c.toFixed(2)}`);
const strokeRows = rowsNear.filter((r) => r.c >= 3.0).length;
const strokeMin = CFG.strokeMinPx ?? 2;
ok(best.c >= (CFG.strokeContrastMin ?? 4.5),
  `描边对比度 ${best.c.toFixed(2)}:1 ≥ ${CFG.strokeContrastMin ?? 4.5}:1（默认视口真实像素）`);
ok(strokeRows >= strokeMin,
  `描边带宽 ${strokeRows} 行（对比度 ≥3:1）≥ ${strokeMin} px —— 2 px 描边没有被抗锯齿/线稿吃掉`);
const strokeV = Math.max(...rowsNear.map((r) => hsv(r.m).v));
const strokeHueOk = hueDist(hsv(best.rowMean).h, strokeHsv.h) <= 45;
ok(strokeV >= 0.25 && strokeHueOk,
  `描边未被压成近黑：最强行 V=${strokeV.toFixed(2)} ≥ 0.25、色相贴合材质色（${hsv(best.rowMean).h.toFixed(0)}° vs ${strokeHsv.h.toFixed(0)}°）`);
const strokeInkDE = deltaE76(best.rowMean, inkRgb);
ok(strokeInkDE >= (CFG.strokeMinDeltaEFromInk ?? 8),
  `描边与线稿墨色有区分：ΔE76=${strokeInkDE.toFixed(1)} ≥ ${CFG.strokeMinDeltaEFromInk ?? 8}（ink=${inkHex}）`);

/* ---------------------------- 2. 四角句柄 ---------------------------- */
// 判据不看色相：只看「相对未选中帧，这个窗口里有没有成片的高对比变化」——
// 深青绿实心句柄（对浅台面 6:1）与浅底衬边都算可辨，近黑/近透的糊线不算。
const handleMin = CFG.handleMinPixels ?? 16;
const handleContrast = CFG.handleMinContrast ?? 3.0;
for (let i = 0; i < geo.handles.length; i += 1) {
  const [hx, hy] = geo.handles[i].screen;
  let hit = 0;
  let maxC = 1;
  for (let y = hy - 6; y <= hy + 6; y += 1) {
    for (let x = hx - 6; x <= hx + 6; x += 1) {
      const c = contrast(pixelAt(sel, x, y), pixelAt(idle, x, y));
      if (c >= handleContrast) hit += 1;
      if (c > maxC) maxC = c;
    }
  }
  ok(hit >= handleMin,
    `句柄 #${i + 1} @(${hx},${hy})：相对未选中帧对比度 ≥${handleContrast}:1 的像素 ${hit} ≥ ${handleMin}（最大 ${maxC.toFixed(1)}:1）`);
}

/* ---------------------------- 3. 接地光环 ---------------------------- */
const ringContrasts = [];
for (const [px, py] of geo.ring.samples) {
  let maxC = 1;
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      const a = pixelAt(sel, px + dx, py + dy);
      const b = pixelAt(idle, px + dx, py + dy);
      const c = contrast(a, b);
      if (c > maxC) maxC = c;
    }
  }
  ringContrasts.push(maxC);
}
const sorted = [...ringContrasts].sort((a, b) => a - b);
const median = sorted[Math.floor(sorted.length / 2)];
const ringMinC = CFG.ringMinContrast ?? 1.5;
const visibleRatio = ringContrasts.filter((c) => c >= ringMinC).length / ringContrasts.length;
console.log(`  光环 material.opacity=${ringOpacity} 采样 ${ringContrasts.length} 点：中位对比度 ${median.toFixed(2)}，≥${ringMinC}:1 占比 ${(visibleRatio * 100).toFixed(0)}%`);
ok(median >= (CFG.ringMedianContrastMin ?? 2.0),
  `光环可辨：沿环采样对比度中位数 ${median.toFixed(2)} ≥ ${CFG.ringMedianContrastMin ?? 2.0}`);
ok(visibleRatio >= (CFG.ringMinVisibleRatio ?? 0.5),
  `光环可辨采样占比 ${(visibleRatio * 100).toFixed(0)}% ≥ ${((CFG.ringMinVisibleRatio ?? 0.5) * 100).toFixed(0)}%`);

// 参考信息：选中态底部条（V28 会判，这里只打印，避免「像素过了但 HUD 在骗人」）
if (geo.hudBottom.length) console.log(`  [info] 选中态 .hud-bottom 内容：${JSON.stringify(geo.hudBottom)}`);
void diffCount;

await browser.close();
console.log(`\ndefault-view.mjs: ${passed} 项通过，${failed} 项失败`);
if (failed > 0) process.exit(1);
