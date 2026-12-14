/**
 * thumb-recognizable.mjs — V29 `ui/thumb-recognizable`：回落线稿缩略图必须一眼可辨器型。
 *
 * 范围：没有 `@itkdm/open-lab-components` 组件、回落到 `/apparatus/<id>.svg` 的器材
 * （`apparatusThumbs.generated.ts` 的 id 集合 − `labThumbs.ts` 的 APPARATUS_COMPONENTS）。
 *
 * 判据（阈值集中在 states.config.json: thumb）——在 **72 px 渲染色**下量，不看源码长度：
 *   - 图元数 ≥ 2（不是单条线）；
 *   - 墨迹包围盒高度 ≥ 14 px、宽度 ≥ 24 px（器型有可辨形体，不是一条横线）；
 *   - 墨迹覆盖率 ≥ 3.5%；路径总长（DOM getTotalLength 求和 × 缩放）≥ 120 px；
 *   - 描边宽度 = stroke-width × 72/max(w,h) ≥ 1.0 px（04 §六要求渲染后 ≥ 1.5 px）；
 *   - 三件重点件（表面皿 watch_glass_90mm / 结晶皿 crystallizing_dish_90mm /
 *     毛玻璃片 glass_plate_80mm）另须墨迹连通分量 ≥ 2（有内腔/双轮廓，不是单弧）。
 *
 * 扫描全部回落 SVG 并**列出弱项**；任何一项弱即 FAIL（如实标红，不靠人工眼替门禁放行）。
 *
 * 用法（无需 gateway/web，只需 playwright chromium 用于取真实渲染像素）：
 *   node tests/ui/thumb-recognizable.mjs
 */
import { readFileSync } from "node:fs";
import { chromium } from "../visual-baseline/_playwright.mjs";

const ROOT = new URL("../../", import.meta.url).pathname;
const HERE = new URL(".", import.meta.url).pathname;
const CFG = JSON.parse(readFileSync(`${HERE}states.config.json`, "utf8")).thumb ?? {};
const SIZE = CFG.renderSize ?? 72;

let passed = 0;
let failed = 0;
const ok = (cond, msg) => {
  if (!cond) { failed += 1; console.log("  FAIL " + msg); return; }
  passed += 1;
  console.log("  ok  " + msg);
};

/* ------------------------ 回落清单（单一来源：源码常量） ------------------------ */

const genSrc = readFileSync(`${ROOT}packages/web-ui/src/apparatusThumbs.generated.ts`, "utf8");
const idsBlock = genSrc.slice(genSrc.indexOf("APPARATUS_THUMB_IDS"), genSrc.indexOf("];", genSrc.indexOf("APPARATUS_THUMB_IDS")));
const thumbIds = [...idsBlock.matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]);
const thumbSrc = readFileSync(`${ROOT}packages/web-ui/src/labThumbs.ts`, "utf8");
const compBlock = thumbSrc.slice(thumbSrc.indexOf("APPARATUS_COMPONENTS"), thumbSrc.indexOf("};", thumbSrc.indexOf("APPARATUS_COMPONENTS")));
const compIds = [...compBlock.matchAll(/^\s{2}([a-z0-9_]+)\s*:/gm)].map((m) => m[1]);
const fallback = thumbIds.filter((id) => !compIds.includes(id));
console.log(`回落线稿 ${fallback.length} 件（共 ${thumbIds.length} 件器材缩略图，组件 ${compIds.length} 件）`);

const svgs = {};
for (const id of fallback) {
  try {
    svgs[id] = readFileSync(`${ROOT}assets/apparatus/${id}.svg`, "utf8");
  } catch {
    svgs[id] = null;
  }
}

/* ------------------------ 浏览器量测（DOM 长度 + 72 px 渲染） ------------------------ */

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE } });
await page.setContent(`<html><body style="margin:0;background:#fff"></body></html>`);

const metrics = await page.evaluate(async ({ map, size }) => {
  const out = {};
  const SHAPES = "path,circle,ellipse,line,polyline,polygon,rect";
  for (const [id, svg] of Object.entries(map)) {
    if (!svg) { out[id] = { missing: true }; continue; }
    const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
    const root = doc.documentElement;
    const w = parseFloat(root.getAttribute("width") ?? root.getAttribute("viewBox")?.split(/[\s,]+/)[2] ?? "0");
    const h = parseFloat(root.getAttribute("height") ?? root.getAttribute("viewBox")?.split(/[\s,]+/)[3] ?? "0");
    const sw = parseFloat(root.getAttribute("stroke-width") ?? root.querySelector("[stroke-width]")?.getAttribute("stroke-width") ?? "1");
    const shapes = [...root.querySelectorAll(SHAPES)];
    // getTotalLength 需要节点在文档里：挂一份到 body，量完移除
    const host = document.createElement("div");
    host.style.cssText = "position:absolute;left:-9999px;top:0";
    document.body.appendChild(host);
    let len = 0;
    const counted = [];
    for (const el of shapes) {
      const clone = document.importNode(el, true);
      host.appendChild(clone);
      try {
        if (typeof clone.getTotalLength === "function") len += clone.getTotalLength();
        else if (clone.tagName.toLowerCase() === "rect") {
          len += 2 * (Number(clone.getAttribute("width") ?? 0) + Number(clone.getAttribute("height") ?? 0));
        }
      } catch { /* 忽略单元素长度异常 */ }
      counted.push(clone.tagName.toLowerCase());
    }
    host.remove();

    // 72 px 真实渲染
    const img = new Image();
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    await new Promise((res) => { img.onload = res; img.onerror = res; });
    const c = document.createElement("canvas");
    c.width = size; c.height = size;
    const g = c.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, size, size);
    const nw = img.naturalWidth || w || 1;
    const nh = img.naturalHeight || h || 1;
    const ar = nw / nh;
    let dw = size;
    let dh = size;
    if (ar > 1) dh = size / ar; else dw = size * ar;
    g.drawImage(img, (size - dw) / 2, (size - dh) / 2, dw, dh);
    const data = g.getImageData(0, 0, size, size).data;
    const mask = new Uint8Array(size * size);
    let ink = 0;
    let minX = size, maxX = -1, minY = size, maxY = -1;
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const k = (y * size + x) * 4;
        const lum = 0.2126 * data[k] + 0.7152 * data[k + 1] + 0.0722 * data[k + 2];
        if (lum < 240) {
          ink += 1;
          mask[y * size + x] = 1;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    // 连通分量（8 邻域）
    const seen = new Uint8Array(size * size);
    let comps = 0;
    for (let i = 0; i < size * size; i += 1) {
      if (!mask[i] || seen[i]) continue;
      comps += 1;
      const st = [i];
      seen[i] = 1;
      while (st.length) {
        const cur = st.pop();
        const cx = cur % size;
        const cy = (cur / size) | 0;
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
            const nk = ny * size + nx;
            if (mask[nk] && !seen[nk]) { seen[nk] = 1; st.push(nk); }
          }
        }
      }
    }
    const scale = size / Math.max(nw, nh, 1);
    out[id] = {
      w: nw, h: nh, strokeWidth: sw,
      elements: shapes.length, shapeTypes: [...new Set(counted)],
      pathLen: len, pathLenPx: len * scale,
      strokePx: sw * scale,
      ink, coverage: ink / (size * size),
      spanX: maxX >= 0 ? maxX - minX + 1 : 0,
      spanY: maxY >= 0 ? maxY - minY + 1 : 0,
      comps,
    };
  }
  return out;
}, { map: svgs, size: SIZE });

await browser.close();

/* ------------------------------ 逐件断言 ------------------------------ */

const critical = new Set(CFG.critical ?? []);
const minElements = CFG.minElements ?? 2;
const minSpanY = CFG.minSpanY ?? 14;
const minSpanX = CFG.minSpanX ?? 24;
const minCoverage = CFG.minCoverage ?? 0.035;
const minStrokePx = CFG.minStrokePx ?? 1.0;
const minPathLenPx = CFG.minPathLengthPx ?? 120;
const critComps = CFG.criticalMinComponents ?? 2;

const weakList = [];
for (const id of fallback) {
  const m = metrics[id];
  if (!m || m.missing) {
    ok(false, `${id}: SVG 不存在（assets/apparatus/${id}.svg）`);
    weakList.push(`${id}（缺文件）`);
    continue;
  }
  const weak = [];
  if (m.elements < minElements) weak.push(`图元 ${m.elements} < ${minElements}`);
  if (m.spanY < minSpanY) weak.push(`墨迹高 ${m.spanY}px < ${minSpanY}`);
  if (m.spanX < minSpanX) weak.push(`墨迹宽 ${m.spanX}px < ${minSpanX}`);
  if (m.coverage < minCoverage) weak.push(`覆盖率 ${(m.coverage * 100).toFixed(1)}% < ${(minCoverage * 100).toFixed(1)}%`);
  if (m.strokePx < minStrokePx) weak.push(`描边 ${m.strokePx.toFixed(2)}px < ${minStrokePx}`);
  if (m.pathLenPx < minPathLenPx) weak.push(`路径总长 ${m.pathLenPx.toFixed(0)}px < ${minPathLenPx}`);
  if (critical.has(id) && m.comps < critComps) weak.push(`连通分量 ${m.comps} < ${critComps}（单线/单弧）`);
  const isCrit = critical.has(id);
  const detail = `图元${m.elements} 墨迹高${m.spanY}/宽${m.spanX} 覆盖${(m.coverage * 100).toFixed(1)}% 描边${m.strokePx.toFixed(2)}px 路径${m.pathLenPx.toFixed(0)}px 分量${m.comps}`;
  if (weak.length === 0) {
    ok(true, `${id}${isCrit ? "（重点件）" : ""}: ${detail}`);
  } else {
    failed += 1;
    weakList.push(`${id}${isCrit ? "（重点件）" : ""}: ${weak.join("；")} [${detail}]`);
    console.log(`  FAIL ${id}${isCrit ? "（重点件）" : ""}: ${weak.join("；")} [${detail}]`);
  }
}

console.log(`\n回落线稿弱项（${weakList.length}/${fallback.length}）：`);
for (const w of weakList) console.log("  - " + w);

console.log(`\nthumb-recognizable.mjs: ${passed} 项通过，${failed} 项失败`);
if (failed > 0) process.exit(1);
