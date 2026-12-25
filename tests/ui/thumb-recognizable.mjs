/**
 * thumb-recognizable.mjs — 缩略图同源覆盖率、风格一致性与可辨性门禁
 * （04 §六；V29 兜底线稿 + 同源 3D 离屏渲染主路径）。
 *
 * 两条判定：
 *   A. 异常兜底线稿（/apparatus/*.svg）在 72 px 实渲染下逐件量测——图元数 ≥2、
 *      墨迹包围盒 ≥24×14 px、覆盖率 ≥3.5%、路径总长 ≥120 px、渲染线宽 ≥1.0 px；
 *      重点三件（表面皿/结晶皿/毛玻璃片）另须墨迹连通分量 ≥2。
 *      阈值集中在 states.config.json: thumb。
 *   B. 正常路径的抽屉卡片缩略图必须在真实浏览器里 100% 来自主场景同源离屏渲染
 *      （data:image/png），SVG/iframe/首字回落为 0；逐张量测 72×72 透明底、
 *      墨迹覆盖率、包围盒与亮度，并要求 ≥3 种不同视觉签名；PBR 资源全部 200；
 *      页面错误为 0。
 *
 * 用法（B 段需先启动 gateway + solver + web dev）：
 *   xvfb-run -a node tests/ui/thumb-recognizable.mjs
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "../visual-baseline/_playwright.mjs";

const xReady = process.env.DISPLAY
  && spawnSync("xdpyinfo", ["-display", process.env.DISPLAY], { stdio: "ignore" }).status === 0;
if (process.platform === "linux" && !xReady) {
  const r = spawnSync("xvfb-run", ["-a", process.execPath, fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: "inherit" });
  process.exit(r.status ?? 1);
}

const ROOT = new URL("../../", import.meta.url).pathname;
const HERE = new URL(".", import.meta.url).pathname;
const TARGET = process.env.ST_URL ?? "http://localhost:5173/";
const CFG = JSON.parse(readFileSync(`${HERE}states.config.json`, "utf8")).thumb ?? {};
const SIZE = CFG.renderSize ?? 72;

let passed = 0;
let failed = 0;
const ok = (cond, msg) => {
  if (!cond) { failed += 1; console.log("  FAIL " + msg); return; }
  passed += 1;
  console.log("  ok  " + msg);
};

/* ------------------------ A. 兜底线稿清单（单一来源：源码常量） ------------------------ */

const genSrc = readFileSync(`${ROOT}packages/web-ui/src/apparatusThumbs.generated.ts`, "utf8");
const idsBlock = genSrc.slice(genSrc.indexOf("APPARATUS_THUMB_IDS"), genSrc.indexOf("];", genSrc.indexOf("APPARATUS_THUMB_IDS")));
const thumbIds = [...idsBlock.matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]);
const thumbSrc = readFileSync(`${ROOT}packages/web-ui/src/labThumbs.ts`, "utf8");
const compBlock = thumbSrc.slice(thumbSrc.indexOf("APPARATUS_COMPONENTS"), thumbSrc.indexOf("};", thumbSrc.indexOf("APPARATUS_COMPONENTS")));
const compIds = [...compBlock.matchAll(/^\s{2}([a-z0-9_]+)\s*:/gm)].map((m) => m[1]);
const fallback = thumbIds.filter((id) => !compIds.includes(id));
console.log(`兜底线稿 ${fallback.length} 件（共 ${thumbIds.length} 件器材缩略图，历史组件 ${compIds.length} 件）`);

const svgs = {};
for (const id of fallback) {
  try { svgs[id] = readFileSync(`${ROOT}assets/apparatus/${id}.svg`, "utf8"); }
  catch { svgs[id] = null; }
}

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
    let dw = size, dh = size;
    if (ar > 1) dh = size / ar; else dw = size * ar;
    g.drawImage(img, (size - dw) / 2, (size - dh) / 2, dw, dh);
    const data = g.getImageData(0, 0, size, size).data;
    const mask = new Uint8Array(size * size);
    let ink = 0, minX = size, maxX = -1, minY = size, maxY = -1;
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
    const seen = new Uint8Array(size * size);
    let comps = 0;
    for (let i = 0; i < size * size; i += 1) {
      if (!mask[i] || seen[i]) continue;
      comps += 1;
      const st = [i];
      seen[i] = 1;
      while (st.length) {
        const cur = st.pop();
        const cx = cur % size, cy = (cur / size) | 0;
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            const nx = cx + dx, ny = cy + dy;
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
      pathLen: len, pathLenPx: len * scale, strokePx: sw * scale,
      ink, coverage: ink / (size * size),
      spanX: maxX >= 0 ? maxX - minX + 1 : 0,
      spanY: maxY >= 0 ? maxY - minY + 1 : 0,
      comps,
    };
  }
  return out;
}, { map: svgs, size: SIZE });

await browser.close();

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
  if (weak.length === 0) ok(true, `${id}${isCrit ? "（重点件）" : ""}: ${detail}`);
  else {
    failed += 1;
    weakList.push(`${id}${isCrit ? "（重点件）" : ""}: ${weak.join("；")} [${detail}]`);
    console.log(`  FAIL ${id}${isCrit ? "（重点件）" : ""}: ${weak.join("；")} [${detail}]`);
  }
}
console.log(`\n兜底线稿弱项（${weakList.length}/${fallback.length}）：`);
for (const w of weakList) console.log("  - " + w);

/* ------------------------ B. 同源 3D 缩略图真实浏览器门禁 ------------------------ */

console.log("\n=== 同源 3D 缩略图（04 §六）===");
const live = await chromium.launch({
  headless: false,
  args: ["--use-gl=angle", "--use-angle=gl", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"],
});
const livePage = await live.newPage({ viewport: { width: 1600, height: 1000 } });
const pageErrors = [];
const pbrStatus = [];
livePage.on("pageerror", (e) => pageErrors.push(e.message));
livePage.on("console", (m) => { if (m.type() === "error") pageErrors.push(m.text().slice(0, 200)); });
livePage.on("response", (r) => { if (r.url().includes("/pbr/")) pbrStatus.push(r.status()); });

const measure = async (tabLabel) => {
  if (tabLabel) {
    await livePage.locator("button", { hasText: tabLabel }).first().click();
    await new Promise((r) => setTimeout(r, 350));
  }
  return livePage.evaluate(async () => {
    const imgs = [...document.querySelectorAll("span.cab__thumb img, .cab__detail-thumb img")];
    const out = [];
    for (const img of imgs) {
      if (!img.src.startsWith("data:image/png")) { out.push({ sameSource: false, src: img.src.slice(0, 80) }); continue; }
      const el = new Image();
      el.src = img.src;
      await new Promise((res) => { el.onload = res; el.onerror = res; });
      const c = document.createElement("canvas");
      c.width = el.naturalWidth; c.height = el.naturalHeight;
      const g = c.getContext("2d");
      g.drawImage(el, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      let ink = 0, minX = c.width, maxX = -1, minY = c.height, maxY = -1, sumL = 0;
      let chroma = 0, chR = 0, chG = 0, chB = 0;
      for (let y = 0; y < c.height; y += 1) {
        for (let x = 0; x < c.width; x += 1) {
          const k = (y * c.width + x) * 4;
          if (d[k + 3] > 32) {
            ink += 1;
            sumL += 0.2126 * d[k] + 0.7152 * d[k + 1] + 0.0722 * d[k + 2];
            const mx = Math.max(d[k], d[k + 1], d[k + 2]);
            const mn = Math.min(d[k], d[k + 1], d[k + 2]);
            if (mx - mn > 25) {
              chroma += 1; chR += d[k]; chG += d[k + 1]; chB += d[k + 2];
            }
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      out.push({
        sameSource: true,
        w: c.width, h: c.height,
        alphaTransparent: d[3] === 0,
        cov: ink / (c.width * c.height),
        spanX: maxX >= 0 ? maxX - minX + 1 : 0,
        spanY: maxY >= 0 ? maxY - minY + 1 : 0,
        lum: sumL / Math.max(1, ink),
        chroma,
        chromaRgb: chroma > 10 ? [chR / chroma, chG / chroma, chB / chroma] : null,
      });
    }
    return {
      imgs: out,
      iframes: document.querySelectorAll("iframe.lab-thumb").length,
      glyphs: document.querySelectorAll("span.cab__glyph").length,
    };
  });
};

try {
  await livePage.goto(TARGET, { waitUntil: "networkidle" });
  await livePage.waitForFunction(() => Boolean(window.__stLab?.getState().physicsConstants), { timeout: 25000 });
  await livePage.locator(".cab-open, .bench__drawer-handle, .cab__handle").first().click();
  await new Promise((r) => setTimeout(r, 400));

  for (const tab of ["器材", "试剂"]) {
    const { imgs, iframes, glyphs } = await measure(tab === "试剂" ? "试剂" : null);
    const same = imgs.filter((m) => m.sameSource);
    const notSame = imgs.length - same.length;
    ok(imgs.length >= 12, `${tab}页缩略图数量 ${imgs.length} ≥ 12`);
    ok(notSame === 0 && iframes === 0 && glyphs === 0,
      `${tab}页同源覆盖率 100%（非同源 ${notSame}、iframe ${iframes}、首字占位 ${glyphs}）`);

    const weak = [];
    const signatures = new Set();
    for (const m of same) {
      const c = m.chromaRgb;
      const hueSig = c
        ? `${Math.round(c[0] / 40)}-${Math.round(c[1] / 40)}-${Math.round(c[2] / 40)}`
        : "neutral";
      const sig = `${hueSig}-${Math.round(m.cov * 12)}`;
      signatures.add(sig);
      if (m.w !== SIZE || m.h !== SIZE) weak.push(`尺寸 ${m.w}×${m.h}`);
      if (!m.alphaTransparent) weak.push("透明底失效");
      if (m.cov < 0.015) weak.push(`覆盖率 ${(m.cov * 100).toFixed(1)}% < 1.5%`);
      if (m.spanX < 4 || m.spanY < 2) weak.push(`包围盒 ${m.spanX}×${m.spanY} 过小`);
      if (m.lum > 235) weak.push(`亮度 ${m.lum.toFixed(0)} > 235（过淡）`);
    }
    ok(weak.length === 0, `${tab}页 ${same.length} 张 PNG 可辨性全部达标${weak.length ? "：" + weak.slice(0, 3).join("；") : ""}`);
    ok(signatures.size >= 3, `${tab}页视觉签名 ${signatures.size} ≥ 3（非同一占位图）`);
  }

  ok(pbrStatus.length > 0 && pbrStatus.every((s) => s === 200),
    `PBR 微表面贴图加载 ${pbrStatus.length} 个、非 200 ${pbrStatus.filter((s) => s !== 200).length} 个`);
  ok(pageErrors.length === 0, `页面错误 ${pageErrors.length}${pageErrors.length ? "：" + pageErrors.slice(0, 2).join(" | ") : ""}`);
} catch (e) {
  ok(false, `真实浏览器同源缩略图门禁不可执行：${e.message}`);
} finally {
  await live.close();
}

console.log(`\nthumb-recognizable.mjs: ${passed} 项通过，${failed} 项失败`);
if (failed > 0) process.exit(1);
