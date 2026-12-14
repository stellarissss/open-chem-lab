/**
 * shelf-variety.mjs — V31 `ui/shelf-variety`：收藏架 6 瓶至少 3 种类别色/瓶型，标签可读。
 *
 * 判据（续跑规格 P2-1 / B6 / §五 V31，口径写死如下）：
 *   1. 收藏集合经真实入口 `toggleFavorite` 写入并持久化到 `localStorage["st.favorites.v1"]`（6 条）。
 *   2. 场景里的 6 瓶按格位聚合**视觉签名**（瓶型高宽比 + 非玻璃非白的主色集合：瓶塞环带 /
 *      液体 / 标签主色 / 类别色），签名去重后 ≥ 3 种——不再允许「统一灰色方肩罐」。
 *   3. 标签可读：
 *      - 若实现给 DOM 标签（`.shelf-label` / `.bottle-label` / `[data-shelf-label]`）：
 *        6 条文本非空、fontSize ≥ 12 px；
 *      - 若为 3D 瓶身贴图：贴图 canvas 宽 ≥ 128 px 且墨迹占比 ≥ 2 %（有字），
 *        并以「类别色/瓶型签名 ≥ 3」作为可读性代理（口径见 states.config.json: shelf）。
 *
 * 选取的 6 瓶覆盖 5 个类别：hcl(酸) / naoh(碱) / sodium_sulfate(盐) /
 * phenolphthalein(指示剂) / water(溶剂) / methyl_orange(指示剂) —— 类别差异是事实，不是颜色。
 *
 * 用法：先启动 gateway + solver + web dev，然后
 *   xvfb-run -a node tests/ui/shelf-variety.mjs
 */
import { readFileSync } from "node:fs";
import { chromium } from "../visual-baseline/_playwright.mjs";

const TARGET = process.env.ST_URL ?? "http://localhost:5173/";
const HERE = new URL(".", import.meta.url).pathname;
const CFG = JSON.parse(readFileSync(`${HERE}states.config.json`, "utf8")).shelf ?? {};
const MIN_DISTINCT = CFG.minDistinctSignatures ?? 3;
const MIN_FONT = CFG.minLabelFontPx ?? 12;
const MIN_INK = CFG.minLabelInkRatio ?? 0.02;
const IDS = ["hcl", "naoh", "sodium_sulfate", "phenolphthalein", "water", "methyl_orange"];

/**
 * 格位坐标不写死：直接读 `packages/web-ui/src/scene/world.ts` 的 `BENCH.shelf` 与
 * `FAVORITE_SLOTS`（P2-6 取景返修把上排 600 → 540，写死 600 会让归格全错、
 * 逐格签名退化成「合并网格 → 不归属」，门禁变成假绿）。
 * 解析失败就红，绝不回退到魔法数字。
 */
const WORLD_TS = new URL("../../packages/web-ui/src/scene/world.ts", import.meta.url);
const worldSrc = readFileSync(WORLD_TS, "utf8");
const shelfBlock = worldSrc.match(/^\s*shelf:\s*\{([\s\S]*?)^\s*\},/m)?.[1] ?? "";
const shelfY = (key) => {
  const m = shelfBlock.match(new RegExp(`${key}:\\s*(-?\\d+)`));
  if (!m) throw new Error(`world.ts BENCH.shelf 里找不到 ${key}`);
  return Number(m[1]);
};
const SHELF_Y = { lowerY: shelfY("lowerY"), upperY: shelfY("upperY") };
const SLOTS = [...worldSrc.matchAll(
  /\{\s*x:\s*(-?\d+),\s*y:\s*BENCH\.shelf\.(\w+),\s*label:\s*"([^"]*)"/g,
)].map((m) => ({ x: Number(m[1]), y: SHELF_Y[m[2]], label: m[3] }));
if (SLOTS.length !== 6 || SLOTS.some((s) => !Number.isFinite(s.y))) {
  throw new Error(`world.ts FAVORITE_SLOTS 解析失败：${JSON.stringify(SLOTS)}`);
}
console.log(`  格位取自 world.ts：${SLOTS.map((s) => `${s.label}(${s.x},${s.y})`).join(" ")}`);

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

const browser = await chromium.launch({
  headless: false,
  args: ["--use-gl=angle", "--use-angle=gl", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
page.on("pageerror", (e) => { throw new Error("页面异常：" + e.message); });
await page.goto(TARGET, { waitUntil: "networkidle" });
await page.waitForSelector("canvas", { timeout: 20000 });
await page.waitForTimeout(2400);

// 清空旧收藏 → 经真实入口逐个加入（会写 localStorage）
const stored = await page.evaluate((ids) => {
  localStorage.removeItem("st.favorites.v1");
  const S = window.__stLab;
  S.setState({ favorites: [], selectedId: null, hoverId: null, mode: "idle" });
  for (const id of ids) S.getState().toggleFavorite(id);
  return JSON.parse(localStorage.getItem("st.favorites.v1") ?? "null");
}, IDS);
ok(Array.isArray(stored) && stored.length === 6 && IDS.every((id) => stored.includes(id)),
  `收藏经 localStorage["st.favorites.v1"] 持久化 6 条：${JSON.stringify(stored)}`);
await page.waitForTimeout(1300);

const audit = await page.evaluate((slots) => {
  const raw = window.__stStage._raw();
  const nearWhite = (r, g, b) => r > 235 && g > 235 && b > 235;
  const canvases = [];
  const perSlot = slots.map(() => ({ colors: new Set(), maps: [], geos: new Set(), meta: [], shapes: new Set(), heights: [] }));
  const group = raw.bench.favoriteGroup;
  group.updateWorldMatrix(true, true);
  const V3 = raw.camera.position.constructor;
  group.traverse((o) => {
    if (!o.isMesh) return;
    const m = o.material;
    if (!m) return;
    const geo = o.geometry;
    if (!geo) return;
    if (!geo.boundingBox) geo.computeBoundingBox?.();
    const bb = geo.boundingBox;
    if (!bb) return;
    // 几何可能已把格心坐标烘进顶点（object.position 全为 0），所以取**世界包围盒中心**归属格位
    const wp = o.getWorldPosition(new V3());
    const minx = bb.min.x + wp.x, maxx = bb.max.x + wp.x;
    const miny = bb.min.y + wp.y, maxy = bb.max.y + wp.y;
    const cx = (minx + maxx) / 2;
    const bw = maxx - minx;
    const bh = maxy - miny;
    // 跨多格的合并网格（玻璃/液体整排合并）无法逐瓶归属：只记一条全局说明，不喂签名
    const merged = bw > 200;
    let targets = [];
    if (!merged) {
      let best = -1;
      let bd = 1e9;
      slots.forEach((s2, i) => {
        const dx = Math.abs(cx - s2.x);
        if (dx > 140) return;
        const d = dx + Math.abs(miny - s2.y) * 0.5;
        if (d < bd) { bd = d; best = i; }
      });
      if (best >= 0) targets = [best];
    }
    if (!targets.length) {
      // 合并网格只提供「整体存在玻璃/液体」信息，不参与逐瓶签名
      return;
    }
    for (const i of targets) {
      const cell = perSlot[i];
      if (m.color?.isColor) {
        const hex = "#" + m.color.getHexString();
        if (!nearWhite(m.color.r * 255, m.color.g * 255, m.color.b * 255)) cell.colors.add(hex);
      }
      cell.geos.add(geo.type);
      cell.shapes.add(`${geo.type}:${(bh / Math.max(1, bw)).toFixed(1)}`);
      cell.heights.push(Math.round(bh));
      const img = m.map?.image;
      if (img && img.getContext) {
        try {
          const ctx = img.getContext("2d");
          const w = img.width;
          const h = img.height;
          const data = ctx.getImageData(0, 0, w, h).data;
          let ink = 0;
          let n = 0;
          const colorCount = new Map();
          for (let k = 0; k < data.length; k += 4 * 37) {
            const r = data[k];
            const g = data[k + 1];
            const b = data[k + 2];
            const a = data[k + 3];
            if (a < 16) continue;
            n += 1;
            if (0.2126 * r + 0.7152 * g + 0.0722 * b < 110) ink += 1;
            if (!nearWhite(r, g, b)) {
              const key = `${Math.round(r / 32) * 32},${Math.round(g / 32) * 32},${Math.round(b / 32) * 32}`;
              colorCount.set(key, (colorCount.get(key) ?? 0) + 1);
            }
          }
          const top = [...colorCount.entries()].sort((a, b) => b[1] - a[1])[0];
          cell.maps.push({ w, h, inkRatio: n ? ink / n : 0, topColor: top ? top[0] : null });
          canvases.push({ slot: i, w, h, inkRatio: n ? +(ink / n).toFixed(3) : 0, topColor: top ? top[0] : null });
        } catch { /* 跨域画布：跳过 */ }
      }
      const ud = o.userData ?? {};
      if (ud.category || ud.categoryColor || ud.labelText || ud.bottleKind) {
        cell.meta.push(String(ud.category ?? ud.labelText ?? ud.bottleKind ?? ud.categoryColor));
      }
    }
  });
  const domLabels = [...document.querySelectorAll(".shelf-label, .bottle-label, [data-shelf-label]")].map((e) => {
    const cs = getComputedStyle(e);
    const r = e.getBoundingClientRect();
    return { text: (e.textContent || "").trim(), fontSize: parseFloat(cs.fontSize), visible: r.width > 0 && r.height > 0 };
  });
  const signatures = perSlot.map((c, i) => {
    const colorSig = [...c.colors].sort().join(",");
    const mapSig = c.maps.map((m) => m.topColor).filter(Boolean).sort().join(",");
    return {
      slot: i + 1,
      colors: [...c.colors],
      maps: c.maps,
      geos: [...c.geos],
      shapes: [...c.shapes].sort(),
      meta: c.meta,
      sig: `${colorSig}|${mapSig}|${[...c.shapes].sort().join(",")}|${c.meta.join(",")}`,
    };
  });
  return { signatures, domLabels, canvases };
}, SLOTS);

const distinct = new Set(audit.signatures.map((s) => s.sig));
console.log("  逐格签名：");
for (const s of audit.signatures) {
  console.log(`   0${s.slot}: colors=${JSON.stringify(s.colors)} shapes=${s.shapes.join("/")} maps=${s.maps.map((m) => m.topColor + ":" + m.inkRatio).join(",")}`);
}
ok(distinct.size >= MIN_DISTINCT,
  `6 瓶视觉签名去重 = ${distinct.size} ≥ ${MIN_DISTINCT}（瓶型高宽比 / 非白主色 / 标签主色 / 类别元数据）`);

// 标签可读
if (audit.domLabels.length > 0) {
  ok(audit.domLabels.length === 6 && audit.domLabels.every((d) => d.text.length > 0 && d.fontSize >= MIN_FONT && d.visible),
    `DOM 标签 6 条可读：${JSON.stringify(audit.domLabels.map((d) => ({ t: d.text, px: d.fontSize })))}`);
} else {
  ok(audit.canvases.length >= 6, `未提供 DOM 标签 → 走 3D 瓶身贴图口径（贴图 ${audit.canvases.length} 张）`);
  const minW = Math.min(...audit.canvases.map((c) => c.w));
  ok(minW >= 128, `瓶身标签贴图宽度 ≥ 128 px（最小 ${minW}）`);
  const minInk = Math.min(...audit.canvases.map((c) => c.inkRatio));
  ok(minInk >= MIN_INK, `标签贴图墨迹占比 ≥ ${(MIN_INK * 100).toFixed(0)}%（最小 ${(minInk * 100).toFixed(1)}% —— 有字，不是空白贴图）`);
}

await browser.close();
console.log(`\nshelf-variety.mjs: ${passed} 项通过，${failed} 项失败`);
if (failed > 0) process.exit(1);
