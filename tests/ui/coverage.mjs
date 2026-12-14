/**
 * 缩略图覆盖门禁（返修规格 §七 `thumb-coverage`、V23）
 *
 * 判据不是「有张图」，而是**每一个**试剂 / 固体 / 器材卡都拿到 72 px 的实物缩略图：
 *   - 不允许回落成 `.cab__glyph`（首字占位）——那是「没有图」的遮羞布；
 *   - iframe 必须是 72 px 且带 `data-props`（组件参数化，不是截图贴图）；
 *   - 无色溶液不得被凭空上色：`--cmp-liquid` 只能是透明/中性（V23：B−R ≤ 5）。
 *
 * 为什么在浏览器里做：`labThumbs` 以 `?raw` 方式 import 组件 HTML，Node 直接 import 会
 * 在 .html 上报 ERR_UNKNOWN_FILE_EXTENSION。要测「玩家看到的柜」，就开真页面。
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

/** 打开柜并切到指定页签。 */
const openTab = async (tab) => {
  const expanded = await page.locator(".cab__handle").getAttribute("aria-expanded");
  if (expanded !== "true") await page.locator(".cab__handle").click();
  await page.waitForTimeout(400);
  if (tab) {
    await page.locator(".cab__tab", { hasText: tab }).click();
    await page.waitForTimeout(400);
  }
};

/** 当前页每张卡的取证结果。 */
const cardAudit = () => page.evaluate(() => {
  const cards = [...document.querySelectorAll(".cab__item")];
  return cards.map((card) => {
    const frame = card.querySelector("iframe");
    const img = card.querySelector("img.cab__fallback");
    const glyph = card.querySelector(".cab__glyph");
    const src = frame?.getAttribute("srcdoc") ?? "";
    const size = /--cmp-size:(\d+)px/.exec(src)?.[1];
    const liquid = /--cmp-liquid:([^;"]+)/.exec(src)?.[1] ?? null;
    const name = card.querySelector(".cab__name")?.textContent?.trim() ?? "";
    const spec = card.querySelector(".cab__spec")?.textContent?.trim() ?? "";
    return {
      name, spec,
      hasFrame: Boolean(frame), hasImg: Boolean(img), hasGlyph: Boolean(glyph),
      size: size ? Number(size) : null,
      liquid,
      props: src.includes("data-props"),
    };
  });
});

/** 逐页翻完一个页签，返回全部卡片。 */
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

// 逐组扫：分组是「全部」之外的第二层，漏扫就会漏掉整类器材
const apparatus = [];
for (const label of groups) {
  const chip = page.locator(".cab__chip", { hasText: label }).first();
  if (!(await chip.count())) continue;
  await chip.click();
  await page.waitForTimeout(300);
  const cards = await sweep();
  apparatus.push(...cards);
  await page.locator(".cab__chip", { hasText: "全部" }).first().click().catch(() => {});
  await page.waitForTimeout(200);
}

const uniqApp = [...new Map(apparatus.map((c) => [c.name, c])).values()];
ok(uniqApp.length >= 40, `器材卡覆盖 ≥ 40 件（实际 ${uniqApp.length}）`);
ok(uniqApp.every((c) => !c.hasGlyph), "器材无「首字占位」回落（每件都有缩略图）");
ok(uniqApp.every((c) => c.hasFrame || c.hasImg), "器材卡都有 iframe 组件或线稿图");
const framed = uniqApp.filter((c) => c.hasFrame);
ok(framed.every((c) => c.size === 72), `组件缩略图尺寸 = 72 px（${framed.length} 张）`);
ok(framed.every((c) => c.props), "组件缩略图带 data-props（参数化渲染，非贴图）");

/* ------------------------------ 试剂页签 ------------------------------ */

await page.locator(".cab__chip", { hasText: "全部" }).first().click().catch(() => {});
await openTab("试剂");
const regs = await sweep();
ok(regs.length >= 30, `试剂卡覆盖 ≥ 30 瓶（实际 ${regs.length}）`);
ok(regs.every((c) => c.hasFrame && !c.hasGlyph), "每瓶试剂都有组件缩略图（无占位字）");
ok(regs.every((c) => c.size === 72), "试剂缩略图尺寸 = 72 px");
ok(regs.every((c) => c.props), "试剂缩略图带 data-props");

// V23：无色溶液不得被上色。中性水痕 #e4e8e7 → B−R = 3
const colorless = regs.filter((c) => /盐酸|氢氧化钠|硫酸|氨水|氯化钠/.test(c.name));
ok(colorless.length >= 3, `无色/近无色试剂样本 ≥ 3（实际 ${colorless.length}）`);
const brOf = (hex) => {
  const m = /^#([0-9a-f]{6})$/i.exec(hex ?? "");
  if (!m) return 0;
  const n = parseInt(m[1], 16);
  return ((n & 0xff) - ((n >> 16) & 0xff));
};
ok(colorless.every((c) => Math.abs(brOf(c.liquid ?? "")) <= 5), "无色试剂缩略图液体色 B−R ≤ 5（不伪造颜色）");

/* ------------------------------ 固体页签 ------------------------------ */

const hasSolid = groups.some((g) => g.includes("固体"));
if (hasSolid) {
  await openTab("器材");
  await page.locator(".cab__chip", { hasText: "固体" }).first().click();
  await page.waitForTimeout(300);
  const solids = await sweep();
  ok(solids.length > 0, `固体试剂卡存在（${solids.length} 件）`);
  ok(solids.every((c) => c.hasFrame && c.size === 72), "固体缩略图 72 px 且无占位");
}

await browser.close();
if (errors.length) {
  console.error("\n页面错误：\n" + errors.slice(0, 5).join("\n"));
  process.exit(1);
}
console.log(`\ncoverage.mjs: ${passed} 项通过`);
