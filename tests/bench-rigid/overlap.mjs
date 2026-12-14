/**
 * 零穿模门禁（返修规格 T1 / V1–V8）
 *
 * 判据：任意两件台面实体的占地投影不相交（支撑/叠放关系除外）。
 * 随机 500 次「清空 → 随机取 2–10 件 → 自动落位」，统计违反数，必须为 0。
 *
 * 用页面里的真实实现（`placeFromShelf` + `footprint`），不另写一套落位算法，
 * 否则测的是测试自己的假设。
 *
 * 用法：先启动 gateway 与 web dev，然后
 *   xvfb-run -a node tests/bench-rigid/overlap.mjs
 */
import { chromium } from "../visual-baseline/_playwright.mjs";

const TARGET = process.env.ST_URL ?? "http://localhost:5173/";
const TRIALS = Number(process.env.ST_TRIALS ?? 500);

const browser = await chromium.launch({
  headless: false,
  args: ["--use-gl=angle", "--use-angle=gl", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
await page.goto(TARGET, { waitUntil: "networkidle" });
await page.waitForSelector("canvas", { timeout: 20000 });
await page.waitForTimeout(2200);

const report = await page.evaluate(async (trials) => {
  const S = window.__stLab;
  const L = window.__stLib;
  const ids = S.getState().apparatus
    .filter((a) => a.type !== "reagent_bottle" && a.type !== "reagent_jar")
    .map((a) => a.apparatus_id);
  if (!ids.length) return { error: "目录为空" };

  let violations = 0;
  let placed = 0;
  let maxN = 0;
  const worst = [];

  const shuffle = (arr) => {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };

  for (let t = 0; t < trials; t++) {
    S.getState().clearBench();
    const n = 2 + (t % 9);
    for (const id of shuffle(ids).slice(0, n)) S.getState().placeFromShelf("apparatus", id);
    const items = S.getState().items.filter((i) => i.kind !== "heater");
    maxN = Math.max(maxN, items.length);
    placed += items.length;
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = L.footprint(items[i]);
        const b = L.footprint(items[j]);
        const hit = a.x0 < b.x1 && a.x1 > b.x0 && a.z0 < b.z1 && a.z1 > b.z0;
        if (hit) {
          violations += 1;
          if (worst.length < 5) worst.push([items[i].apparatus_id, items[j].apparatus_id]);
        }
      }
    }
  }
  S.getState().clearBench();
  return { trials, violations, placed, maxN, worst };
}, TRIALS);

await browser.close();

if (report.error) {
  console.error("overlap: " + report.error);
  process.exit(1);
}
if (report.violations > 0) {
  console.error(`FAIL: ${report.trials} 次随机摆放出现 ${report.violations} 处穿模`);
  console.error("  例：" + report.worst.map((p) => p.join(" × ")).join("；"));
  process.exit(1);
}
console.log(`overlap: ${report.trials} 次随机摆放，0 处穿模（共放置 ${report.placed} 件次，最多同屏 ${report.maxN} 件）`);
