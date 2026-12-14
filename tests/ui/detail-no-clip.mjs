/**
 * detail-no-clip.mjs — V30 `ui/detail-no-clip`：试剂详情卡不裁切、动作按钮完整可见。
 *
 * 判据（续跑规格 P2-2 / B7 / §五 V30）：
 *   1. 试剂页签点卡片打开详情卡后，详情卡根 **及其任意后代滚动容器** 满足
 *      `scrollWidth <= clientWidth + 1`（无横向溢出/裁切）。
 *   2. 底部动作按钮（取出到台面 / 加入常用架）**无需滚动即可完整看见**：
 *      bounding rect 完全落在详情卡可见框内、且在视口内。
 *   3. 抽查前 3 张试剂卡（第一张可能内容最短），避免只测一条幸运路径。
 *
 * 用法：先启动 gateway + solver + web dev，然后
 *   xvfb-run -a node tests/ui/detail-no-clip.mjs
 */
import { readFileSync } from "node:fs";
import { chromium } from "../visual-baseline/_playwright.mjs";

const TARGET = process.env.ST_URL ?? "http://localhost:5173/";
const HERE = new URL(".", import.meta.url).pathname;
const CFG = JSON.parse(readFileSync(`${HERE}states.config.json`, "utf8")).detail ?? {};
const MAX_OVERFLOW = CFG.maxScrollOverflowPx ?? 1;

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
await page.waitForTimeout(2200);

const expanded = await page.locator(".cab__handle").getAttribute("aria-expanded");
if (expanded !== "true") await page.locator(".cab__handle").click();
await page.waitForTimeout(600);
await page.locator(".cab__tab", { hasText: "试剂" }).click();
await page.waitForTimeout(500);

const cards = page.locator(".cab__item");
const n = await cards.count();
ok(n > 0, `试剂页签有卡片（${n} 张）`);
const probeCount = Math.min(3, n);

for (let i = 0; i < probeCount; i += 1) {
  await cards.nth(i).click();
  await page.waitForTimeout(400);
  const audit = await page.evaluate((maxOverflow) => {
    const d = document.querySelector(".cab__detail");
    if (!d) return null;
    const dr = d.getBoundingClientRect();
    const overflow = [];
    // 详情卡根 + 任意可滚动后代（overflow-x/y 非 visible 的）
    const all = [d, ...d.querySelectorAll("*")];
    for (const el of all) {
      const cs = getComputedStyle(el);
      const scrollableX = /(auto|scroll)/.test(cs.overflowX) || el === d;
      if (!scrollableX) continue;
      if (el.clientWidth === 0) continue;
      const over = el.scrollWidth - el.clientWidth;
      if (over > maxOverflow) {
        overflow.push({
          tag: el.tagName.toLowerCase(),
          cls: String(el.className || "").slice(0, 40),
          scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, over,
        });
      }
    }
    const buttons = [...d.querySelectorAll(".cab__detail-actions button")].map((b) => {
      const r = b.getBoundingClientRect();
      return {
        text: (b.textContent || "").trim().slice(0, 20),
        rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
        inDetail: r.top >= dr.top - 0.5 && r.bottom <= dr.bottom + 0.5 && r.left >= dr.left - 0.5 && r.right <= dr.right + 0.5,
        inViewport: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth,
        visibleSize: r.width > 0 && r.height > 0,
      };
    });
    return {
      title: d.querySelector("h3")?.textContent?.trim() ?? "",
      detail: {
        rect: { x: Math.round(dr.x), y: Math.round(dr.y), w: Math.round(dr.width), h: Math.round(dr.height) },
        scrollWidth: d.scrollWidth, clientWidth: d.clientWidth,
        scrollHeight: d.scrollHeight, clientHeight: d.clientHeight,
      },
      overflow, buttons,
      iw: innerWidth, ih: innerHeight,
    };
  }, MAX_OVERFLOW);
  ok(audit !== null, `卡片 #${i + 1} 打开详情卡（${audit?.title ?? "?"}）`);
  if (!audit) continue;
  ok(audit.overflow.length === 0,
    `卡片 #${i + 1} 详情卡无横向溢出：scrollWidth ≤ clientWidth + ${MAX_OVERFLOW}`
    + `${audit.overflow.length ? "（" + audit.overflow.map((o) => `${o.tag}.${o.cls} ${o.scrollWidth}>${o.clientWidth}`).join("; ") + "）" : ""}`);
  ok(audit.buttons.length >= 2, `卡片 #${i + 1} 有底部动作按钮（${audit.buttons.length} 个）`);
  for (const b of audit.buttons) {
    ok(b.visibleSize && b.inDetail && b.inViewport,
      `卡片 #${i + 1} 按钮「${b.text}」完整可见：rect ${JSON.stringify(b.rect)} / 详情卡 ${JSON.stringify(audit.detail.rect)}`);
  }
  // 关闭详情，避免影响下一张
  await page.locator(".cab__detail-close").click().catch(() => {});
  await page.waitForTimeout(200);
}

await browser.close();
console.log(`\ndetail-no-clip.mjs: ${passed} 项通过，${failed} 项失败`);
if (failed > 0) process.exit(1);
