/**
 * 玩家视角实测（主理人验收用，非门禁）：走一遍真实操作链并截图。
 * 用法：xvfb-run -a node tests/_probe/player-walkthrough.mjs
 */
import { chromium } from "../visual-baseline/_playwright.mjs";
import fs from "node:fs";

const OUT = "/tmp/player-probe";
fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({
  headless: false,
  args: ["--use-gl=angle", "--use-angle=gl", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
const errs = [];
page.on("pageerror", e => errs.push("pageerror: " + e.message));
page.on("console", m => { if (m.type() === "error") errs.push("console: " + m.text().slice(0, 200)); });
page.on("requestfailed", r => errs.push("reqfail: " + r.url().slice(0, 120) + " " + (r.failure()?.errorText ?? "")));

const shot = async (name) => { await page.waitForTimeout(400); await page.screenshot({ path: `${OUT}/${name}.png` }); console.log("SHOT", name); };
const info = async (tag) => {
  const s = await page.evaluate(() => {
    const S = window.__stLab?.getState?.();
    if (!S) return { noStore: true };
    return {
      items: S.items?.length ?? 0,
      apparatus: S.apparatus?.length ?? 0,
      firstItems: (S.items ?? []).slice(0, 3).map(i => ({ t: i.type, x: Math.round(i.x_mm), y: Math.round(i.y_mm), s: i.status })),
    };
  });
  console.log("STATE", tag, JSON.stringify(s));
};

await page.goto("http://localhost:5173/", { waitUntil: "networkidle" });
await page.waitForSelector("canvas", { timeout: 20000 });
await page.waitForTimeout(2500);
await info("boot");
await shot("01-boot");

// 1. 开柜
const handle = await page.$(".cab__handle");
if (handle) { await handle.click(); await page.waitForTimeout(500); }
console.log("cabinet open class:", await page.evaluate(() => document.querySelector(".cab")?.className));
await shot("02-cab-open");

// 2. 搜索烧杯
const search = await page.$(".cab__search input");
if (search) { await search.fill("烧杯"); await page.waitForTimeout(500); }
const cardCount = await page.evaluate(() => document.querySelectorAll(".cab__item").length);
console.log("search 烧杯 -> cards:", cardCount);
await shot("03-search-beaker");

// 3. 点第一张卡片看详情
const firstCard = await page.$(".cab__item");
if (firstCard) { await firstCard.click(); await page.waitForTimeout(400); }
console.log("detail visible:", await page.evaluate(() => !!document.querySelector(".cab__detail")?.offsetParent));
await shot("04-detail");

// 4. 取出
const take = await page.$(".cab__take");
if (take) { await take.click(); await page.waitForTimeout(1200); }
await info("after-take");
await shot("05-after-take");

// 5. 收藏一个试剂：切到试剂页签，点卡片星标
const reagentTab = await page.$(".cab__tab:nth-child(2)");
if (reagentTab) { await reagentTab.click(); await page.waitForTimeout(400); }
const star = await page.$(".cab__star");
if (star) { await star.click(); await page.waitForTimeout(400); }
console.log("fav msg:", await page.evaluate(() => document.querySelector(".cab__favmsg")?.textContent ?? ""));
await shot("06-favorite");

// 6. 关柜、尝试拖拽台面物体
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
await info("after-close");
await shot("07-bench");

// 7. 观察选中：点台面中央（画布坐标）
await page.mouse.click(800, 560);
await page.waitForTimeout(400);
console.log("selected via canvas:", await page.evaluate(() => document.querySelector(".hud-selbar, .selbar, [class*=select]")?.textContent?.slice(0, 60) ?? "none"));
await shot("08-canvas-click");

console.log("\n=== 错误汇总 ===");
console.log(errs.length ? errs.join("\n") : "无");
await browser.close();
