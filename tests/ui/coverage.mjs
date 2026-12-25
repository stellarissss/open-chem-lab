/**
 * 缩略图覆盖门禁（V23 / 04 §六）：每一个试剂 / 固体 / 器材卡都拿到 72 px 同源 3D 缩略图。
 *
 * 判据：
 *   - 不允许回落成 `.cab__glyph`（首字占位）或 `iframe.lab-thumb`（第二套风格）；
 *   - 每张卡片的 `img.cab__fallback` 必须是 `data:image/png` 且实测 72×72；
 *   - 无色溶液不得凭空上色：取 PNG 液柱区像素平均 B−R ≤ 5（V23）；
 *   - 页面错误 0。
 *
 * 用法：先启动 gateway + web dev，然后
 *   xvfb-run -a node tests/ui/coverage.mjs
 */
import { chromium } from "../visual-baseline/_playwright.mjs";

const TARGET = process.env.ST_URL ?? "http://localhost:5173/";

let passed = 0;
const ok = (cond, msg) => {
  if (!cond) throw new Error("FAIL: " + msg);
  passed += 1;
  console.log("  ok  " + msg);
};

const browser = await chromium.launch({
  headless: false,
  args: ["--use-gl=angle", "--use-angle=gl", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));

await page.goto(TARGET, { waitUntil: "networkidle" });
await page.waitForSelector("canvas", { timeout: 20000 });
await page.waitForTimeout(2000);

const openTab = async (tab) => {
  const expanded = await page.locator(".cab__handle").getAttribute("aria-expanded");
  if (expanded !== "true") await page.locator(".cab__handle").click();
  await page.waitForTimeout(400);
  if (tab) {
    await page.locator(".cab__tab", { hasText: tab }).click();
    await page.waitForTimeout(400);
  }
};

const cardAudit = () => page.evaluate(async () => {
  const cards = [...document.querySelectorAll(".cab__item")];
  const out = [];
  for (const card of cards) {
    const img = card.querySelector("img.cab__fallback");
    const frame = card.querySelector("iframe");
    const glyph = card.querySelector(".cab__glyph");
    const name = card.querySelector(".cab__name")?.textContent?.trim() ?? "";
    const spec = card.querySelector(".cab__spec")?.textContent?.trim() ?? "";
    let w = 0, h = 0, br = null;
    if (img) {
      const el = new Image();
      el.src = img.src;
      await new Promise((res) => { el.onload = res; el.onerror = res; });
      w = el.naturalWidth; h = el.naturalHeight;
      if (img.src.startsWith("data:image/png") && w === 72 && h === 72) {
        const c = document.createElement("canvas");
        c.width = 72; c.height = 72;
        const g = c.getContext("2d");
        g.drawImage(el, 0, 0);
        const d = g.getImageData(0, 0, 72, 72).data;
        let r = 0, b = 0, n = 0;
        for (let y = 40; y < 62; y += 1) {
          for (let x = 24; x < 48; x += 1) {
            const k = (y * 72 + x) * 4;
            if (d[k + 3] > 48) { r += d[k]; b += d[k + 2]; n += 1; }
          }
        }
        br = n ? (b - r) / n : null;
      }
    }
    out.push({
      name, spec,
      sameSource: Boolean(img && img.src.startsWith("data:image/png")),
      hasImg: Boolean(img), hasFrame: Boolean(frame), hasGlyph: Boolean(glyph),
      w, h, br,
    });
  }
  return out;
});

const sweep = async () => {
  const all = [];
  for (let guard = 0; guard < 12; guard += 1) {
    await page.waitForTimeout(260);
    all.push(...await cardAudit());
    const next = page.locator(".cab__pg").last();
    const disabled = await next.isDisabled().catch(() => true);
    if (disabled) break;
    await next.click();
  }
  return all;
};

/* ------------------------------ 器材页签 ------------------------------ */

await openTab("器材");
const groups = await page.evaluate(() => [...document.querySelectorAll(".cab__chip")].map((c) => c.textContent.trim()));
ok(groups.length >= 6, `器材分组数 ≥ 6（实际 ${groups.length}）`);

const apparatus = [];
for (const label of groups) {
  const chip = page.locator(".cab__chip", { hasText: label }).first();
  if (!(await chip.count())) continue;
  await chip.click();
  await page.waitForTimeout(300);
  apparatus.push(...await sweep());
  await page.locator(".cab__chip", { hasText: "全部" }).first().click().catch(() => {});
  await page.waitForTimeout(200);
}

const uniqApp = [...new Map(apparatus.map((c) => [c.name, c])).values()];
ok(uniqApp.length >= 40, `器材卡覆盖 ≥ 40 件（实际 ${uniqApp.length}）`);
ok(uniqApp.every((c) => !c.hasGlyph && !c.hasFrame), "器材无首字占位与 iframe 回落");
ok(uniqApp.every((c) => c.sameSource && c.w === 72 && c.h === 72),
  `器材 ${uniqApp.length} 件全部为 72×72 同源 3D 缩略图`);

/* ------------------------------ 试剂页签 ------------------------------ */

await page.locator(".cab__chip", { hasText: "全部" }).first().click().catch(() => {});
await openTab("试剂");
const regs = await sweep();
ok(regs.length >= 30, `试剂卡覆盖 ≥ 30 瓶（实际 ${regs.length}）`);
ok(regs.every((c) => c.sameSource && !c.hasGlyph && !c.hasFrame && c.w === 72 && c.h === 72),
  "每瓶试剂均为 72×72 同源 3D 缩略图（无占位/iframe 回落）");

const colorless = regs.filter((c) => /盐酸|氢氧化钠|硫酸|氨水|氯化钠/.test(c.name));
ok(colorless.length >= 3, `无色/近无色试剂样本 ≥ 3（实际 ${colorless.length}）`);
ok(colorless.every((c) => c.br !== null && Math.abs(c.br) <= 5),
  `无色试剂缩略图液柱 B−R ≤ 5（实测 ${colorless.map((c) => c.br).join("/")}，不伪造颜色）`);

/* ------------------------------ 固体页签 ------------------------------ */

const hasSolid = groups.some((g) => g.includes("固体"));
if (hasSolid) {
  await openTab("器材");
  await page.locator(".cab__chip", { hasText: "固体" }).first().click();
  await page.waitForTimeout(300);
  const solids = await sweep();
  ok(solids.length > 0, `固体试剂卡存在（${solids.length} 件）`);
  ok(solids.every((c) => c.sameSource && c.w === 72 && c.h === 72 && !c.hasGlyph),
    "固体缩略图 72 px 同源且无占位");
}

await browser.close();
if (errors.length) {
  console.error("\n页面错误：\n" + errors.slice(0, 5).join("\n"));
  process.exit(1);
}
console.log(`\ncoverage.mjs: ${passed} 项通过`);
