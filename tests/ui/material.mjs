/**
 * material.mjs — V26 `ui/material-baseline`：材质基线与 04 §4.3 色彩令牌比对。
 *
 * 三条断言（规格 §五 V26 / B3）：
 *   1. 令牌表三处同源：docs/04-Visual-Spec.md §4.3 ↔ materials.ts TOKEN ↔ style.css CSS 变量，
 *      逐项相等（硬编码对齐；任何一处偷偷改色都红）。
 *   2. 玻璃材质是 MeshPhysicalMaterial 且 clearcoat > 0（至少主玻璃种类：烧杯 / 锥形瓶 / 滴管）。
 *   3. 场景主色锚定令牌：台面 / 柜体 / 隔板 / 背景上 / 背景下——从**默认视口真实截图**取
 *      9×9 均值（采样点由 screenOf 世界坐标确定性派生，不是手挑像素），与令牌比 CIE76 ΔE ≤ 阈值
 *      （阈值集中在 states.config.json: material.deltaE76Max）。
 *      口径说明：量的是「上屏颜色」，含光照、色调映射与 8% 暗角，所以不会等于 0；
 *      实测容差 12 是「配色锚定令牌」的工程下限，不是把渲染当反照率。
 *
 * 用法：先启动 gateway + solver + web dev，然后
 *   xvfb-run -a node tests/ui/material.mjs
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { chromium } from "../visual-baseline/_playwright.mjs";
import { readPng, meanColor, hexToRgb, rgbToHex, deltaE76 } from "./png.mjs";

const ROOT = new URL("../../", import.meta.url).pathname;
const TARGET = process.env.ST_URL ?? "http://localhost:5173/";
const HERE = new URL(".", import.meta.url).pathname;
const CFG = JSON.parse(readFileSync(`${HERE}states.config.json`, "utf8")).material ?? {};
const OUT = "/tmp/st-material";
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

/* ------------------------ 1. 令牌表三处同源 ------------------------ */

// 04 §4.3：| `--token` | `#hex` | 用途 |
const spec = readFileSync(`${ROOT}docs/04-Visual-Spec.md`, "utf8");
const secStart = spec.indexOf("### 4.3");
const section = spec.slice(secStart, spec.indexOf("\n---\n", secStart));
const docTokens = {};
for (const m of section.matchAll(/\|\s*`(--[a-z-]+)`\s*\|\s*`([^`]+)`\s*\|/g)) docTokens[m[1]] = m[2].trim();

// materials.ts TOKEN
const matSrc = readFileSync(`${ROOT}packages/web-ui/src/scene/materials.ts`, "utf8");
const tokenBlock = matSrc.slice(matSrc.indexOf("export const TOKEN"), matSrc.indexOf("} as const", matSrc.indexOf("export const TOKEN")));
const tsTokens = {};
for (const m of tokenBlock.matchAll(/(\w+)\s*:\s*"(#[0-9a-fA-F]{6})"/g)) tsTokens[m[1]] = m[2].toLowerCase();

const MAP = [
  ["--scene-bg-top", "bgTop"],
  ["--scene-bg-bottom", "bgBottom"],
  ["--bench-top", "bench"],
  ["--cabinet", "cabinet"],
  ["--shelf-wood", "shelfWood"],
  ["--metal", "metal"],
  ["--ink-line", "ink"],
  ["--accent", "accent"],
  ["--danger", "danger"],
];
ok(MAP.length >= 9 && Object.keys(docTokens).length >= 9,
  `04 §4.3 令牌表解析到 ${Object.keys(docTokens).length} 项（--hud-bg 亦计入）`);
for (const [css, key] of MAP) {
  ok(docTokens[css]?.toLowerCase() === tsTokens[key],
    `令牌 ${css} = ${docTokens[css]} ↔ materials.ts TOKEN.${key} = ${tsTokens[key]}`);
}
// style.css 里同名 CSS 变量不得与令牌表分叉
const css = readFileSync(`${ROOT}packages/web-ui/src/style.css`, "utf8");
for (const [name, key] of [["--accent", "accent"], ["--danger", "danger"]]) {
  const m = new RegExp(`${name}\\s*:\\s*([^;]+);`).exec(css);
  ok(m && m[1].trim().toLowerCase() === tsTokens[key],
    `style.css ${name} = ${m?.[1]?.trim()} 与 TOKEN.${key} 一致`);
}
const hudBgDoc = docTokens["--hud-bg"]?.replace(/\s+/g, "");
const hudBgCss = new RegExp("--hud-bg\\s*:\\s*([^;]+);").exec(css)?.[1]?.trim().replace(/\s+/g, "");
ok(hudBgDoc && hudBgCss === hudBgDoc, `--hud-bg 一致（04=${hudBgDoc} css=${hudBgCss}）`);

/* ------------------------ 2. 场景材质内省 ------------------------ */

const browser = await chromium.launch({
  headless: false,
  args: ["--use-gl=angle", "--use-angle=gl", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
page.on("pageerror", (e) => { throw new Error("页面异常：" + e.message); });
await page.goto(TARGET, { waitUntil: "networkidle" });
await page.waitForSelector("canvas", { timeout: 20000 });
await page.waitForTimeout(2400);

// 空台面、无收藏：截图里只有台面/柜体/隔板/背景
await page.evaluate(() => {
  const S = window.__stLab;
  S.getState().clearBench();
  S.setState({ selectedId: null, hoverId: null, mode: "idle", drag: null, notice: null, favorites: [] });
});
await page.waitForTimeout(900);
const pts = await page.evaluate(() => {
  const st = window.__stStage;
  const p = (name, x, y, z) => { const s = st.screenOf(x, y, z); return { name, x: Math.round(s.x), y: Math.round(s.y) }; };
  return [
    p("bench", 0, 0, 150),
    p("cabinet", 0, -380, 41),
    p("shelfWood", 0, 360, -180),
    p("bgTop", -900, 500, -348),
    p("bgBottom", -900, -300, -348),
  ];
});
await page.screenshot({ path: `${OUT}/empty.png` });
const img = readPng(`${OUT}/empty.png`);
const tokenOf = { bench: "bench", cabinet: "cabinet", shelfWood: "shelfWood", bgTop: "bgTop", bgBottom: "bgBottom" };
const dEMax = CFG.deltaE76Max ?? 12;
for (const pt of pts) {
  const measured = meanColor(img, pt.x - 4, pt.y - 4, pt.x + 4, pt.y + 4);
  const token = hexToRgb(tsTokens[tokenOf[pt.name]]);
  const dE = deltaE76(measured, token);
  ok(dE <= dEMax,
    `${pt.name} 上屏色 ${rgbToHex(measured)} vs 令牌 ${tsTokens[tokenOf[pt.name]]} ΔE76=${dE.toFixed(1)} ≤ ${dEMax}`);
}

// 玻璃类：放烧杯 / 锥形瓶 / 滴管，检查器皿树上的玻璃材质
const placed = await page.evaluate(() => {
  const S = window.__stLab;
  const out = [];
  for (const [id, x] of [["beaker_250ml", -250], ["flask_250ml", 0], ["dropper", 250]]) {
    const iid = S.getState().placeFromShelf("apparatus", id, x, 60);
    out.push({ apparatus: id, instance: iid });
  }
  S.getState().endDrag();
  return out;
});
await page.waitForTimeout(1200);
const audit = await page.evaluate((list) => {
  const raw = window.__stStage._raw();
  const S = window.__stLab.getState();
  const vessels = {};
  for (const p of list) {
    // 容器走 vessels（VesselObject），工具/器材走 tools（ToolObjectLike，同样有 root）
    const rt = raw.vessels.get(p.instance);
    const root = rt ? rt.vessel.root : raw.tools?.get?.(p.instance)?.root;
    const mats = [];
    const seen = new Set();
    if (root) {
      root.traverse((o) => {
        if (!o.isMesh) return;
        const m = o.material;
        if (!m || seen.has(m.uuid)) return;
        seen.add(m.uuid);
        mats.push({
          type: m.type,
          color: m.color ? "#" + m.color.getHexString() : null,
          clearcoat: m.clearcoat ?? 0,
          roughness: m.roughness ?? 1,
          metalness: m.metalness ?? 0,
          ior: m.ior ?? 1,
          transparent: Boolean(m.transparent),
          opacity: m.opacity ?? 1,
          transmission: m.transmission ?? 0,
        });
      });
    }
    vessels[p.apparatus] = mats;
  }
  // 家具材质
  const std = [];
  raw.scene.traverse((o) => {
    if (!o.isMesh) return;
    const m = o.material;
    if (!m || m.type !== "MeshStandardMaterial") return;
    std.push({
      color: m.color ? "#" + m.color.getHexString() : null,
      map: Boolean(m.map),
      roughness: m.roughness,
      metalness: m.metalness,
    });
  });
  void S;
  return { vessels, std };
}, placed);

const isGlass = (m) => m.type === "MeshPhysicalMaterial"
  && m.clearcoat > (CFG.glassMinClearcoat ?? 0.5)
  && m.metalness === 0
  && m.roughness <= (CFG.glassMaxRoughness ?? 0.12)
  && m.ior >= (CFG.glassMinIor ?? 1.3)
  && ((m.transparent && m.opacity <= 0.5) || m.transmission > 0.05);

for (const { apparatus } of placed) {
  const mats = audit.vessels[apparatus] ?? [];
  const glasses = mats.filter(isGlass);
  ok(glasses.length >= 1,
    `${apparatus} 玻璃材质：MeshPhysicalMaterial + clearcoat>0 + 低粗糙 + 透明（命中 ${glasses.length}/${mats.length} 个材质）`);
  if (glasses.length) {
    const g = glasses[0];
    console.log(`      实测 ${apparatus}: clearcoat=${g.clearcoat} roughness=${g.roughness} opacity=${g.opacity} transmission=${g.transmission}`);
  }
}

// 家具材质参数对照 04 §4.1：台面 roughness 0.65 / 柜体 0.7 / 隔板 0.55
const tol = CFG.maxRoughnessDeviation ?? 0.15;
const near = (m, target, metalMax) => Math.abs(m.roughness - target) <= tol && (metalMax === undefined || m.metalness <= metalMax);
ok(audit.std.some((m) => m.color === tsTokens.cabinet && near(m, 0.7, 0.15)),
  `柜体材质：色 = ${tsTokens.cabinet}，roughness≈0.7（±${tol}）、metalness ≤ 0.15`);
ok(audit.std.some((m) => m.color === tsTokens.shelfWood && near(m, 0.55, 0.12)),
  `隔板材质：色 = ${tsTokens.shelfWood}，roughness≈0.55（±${tol}）`);
ok(audit.std.some((m) => near(m, 0.65, 0.1) && (m.color === tsTokens.bench || m.map)),
  `台面材质：roughness≈0.65（±${tol}）、metalness ≤ 0.1，色/贴图锚定令牌 ${tsTokens.bench}`);

await browser.close();
console.log(`\nmaterial.mjs: ${passed} 项通过，${failed} 项失败`);
if (failed > 0) process.exit(1);
