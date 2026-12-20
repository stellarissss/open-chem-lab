/**
 * 四态可辨门禁（返修规格 T6 / V16；续跑规格 P1-1 修订取景口径）
 *
 * 判据：未选中 / 悬停 / 选中 / 非法落点四态**两两**在器件邻域内的像素差 ≥ 0.5%。
 * 比的是同一件、同一机位、同一帧大小的裁剪图——不是「看起来不一样」。
 *
 * **取景口径（P1-1 返修）**：主判据必须在**玩家实际默认视口**下取证——
 * 1600×1000、zoom = 1、不放大、不调 debugView。旧版只在 debugView(0.25) 下取证，
 * 结果出现「25% 缩放下可辨、正常游玩视角不可辨」的自洽假绿。
 * 25% 缩放（玩家能拉到的最小视野，最小视野下仍须 2 px 描边）作为**第二道**保留。
 *
 * 用法：先启动 gateway + solver + web dev，然后
 *   xvfb-run -a node tests/ui/pixels.mjs
 * 依赖 Python3（纯标准库解码 PNG，见 pixel-diff.py），不需要 Pillow。
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { chromium } from "../visual-baseline/_playwright.mjs";

const TARGET = process.env.ST_URL ?? "http://localhost:5173/";
const HERE = new URL(".", import.meta.url).pathname;
const CFG = JSON.parse(readFileSync(`${HERE}states.config.json`, "utf8"));
const OUT = "/tmp/st-pixels";
execFileSync("mkdir", ["-p", OUT]);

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
page.on("pageerror", (e) => { throw new Error("页面异常：" + e.message); });
await page.goto(TARGET, { waitUntil: "networkidle" });
await page.waitForSelector("canvas", { timeout: 20000 });
await page.waitForTimeout(2200);

/**
 * 一件孤零零的烧杯：邻域里没有别的东西，像素差只能来自交互态本身。
 * `settle` 给够物理落定时间——刚落位时的微小位移会被误读成「状态差」。
 */
const placeIsolatedBeaker = async (resetView) => {
  const id = await page.evaluate(() => {
    const S = window.__stLab;
    S.getState().clearBench();
    S.setState({ selectedId: null, hoverId: null, mode: "idle", drag: null, notice: null });
    const vid = S.getState().placeFromShelf("apparatus", "beaker_250ml", 0, 60);
    S.getState().endDrag();
    return vid;
  });
  await page.waitForTimeout(1400);
  // 017 返修起 `placeFromShelf` 带自动聚焦（D-017-16，放置后相机拉近）；
  // 本门禁取证的是玩家手动缩回的「默认视口 / 最小视野」基准，故放置后显式复位机位。
  if (resetView) {
    await page.evaluate(([z, y]) => window.__stStage.debugView(z, { x: 0, y, z: 0 }), resetView);
    await page.waitForTimeout(400);
  }
  return id;
};

/** 按当前相机（不改变缩放/焦点）计算器件邻域的方形裁剪框。 */
const clipFor = (id, name) => page.evaluate(([vid, n]) => {
  const st = window.__stStage;
  const s = window.__stLab.getState();
  const it = s.items.find((i) => i.instance_id === vid);
  const size = st.measure(vid) ?? { width_mm: 90, height_mm: 110 };
  const pxPerMm = 1 / st._raw().pxToMm(1);
  const side = Math.ceil(Math.max(size.width_mm, size.height_mm) * pxPerMm * 1.8);
  const p = st.screenOf(it.x_mm, size.height_mm / 2, it.z_mm);
  return {
    x: Math.max(0, Math.round(p.x - side / 2)),
    y: Math.max(0, Math.round(p.y - side / 2)),
    width: side, height: side, pxPerMm, zoom: st.getZoom(), name: n,
  };
}, [id, name]);

const shotFourStates = async (id, clip, prefix) => {
  const shot = async (state) => {
    await page.waitForTimeout(320);
    await page.screenshot({ path: `${OUT}/${prefix}-${state}.png`, clip });
  };
  await page.evaluate(() => window.__stLab.setState({ selectedId: null, hoverId: null, mode: "idle", drag: null }));
  await shot("idle");
  await page.evaluate((vid) => window.__stLab.setState({ hoverId: vid }), id);
  await shot("hover");
  await page.evaluate((vid) => window.__stLab.setState({ hoverId: null, selectedId: vid }), id);
  await shot("selected");
  await page.evaluate(([vid, z]) => window.__stLab.setState({
    selectedId: vid, hoverId: null, mode: "dragging",
    drag: { instanceId: vid, x_mm: 0, z_mm: z, valid: false },
  }), [id, 60]);
  await shot("invalid");
};

const states = ["idle", "hover", "selected", "invalid"];
const pairs = [];
for (let i = 0; i < states.length; i += 1) {
  for (let j = i + 1; j < states.length; j += 1) pairs.push([states[i], states[j]]);
}
const threshold = CFG.fourStateDiffMin ?? 0.005;

/* ------------------------- 取景 A：默认视口（主判据） ------------------------- */

let id = await placeIsolatedBeaker([CFG.defaultViewZoom ?? 1, 96]);
ok(await page.evaluate(() => window.__stStage.getZoom()) === (CFG.defaultViewZoom ?? 1),
  `取景 A 为默认视口缩放（zoom=${CFG.defaultViewZoom ?? 1}，不放大）`);
const clipDefault = await clipFor(id, "default");
ok(clipDefault.width >= 40 && clipDefault.x + clipDefault.width <= 1600 && clipDefault.y + clipDefault.height <= 1000,
  `取景 A 落在视口内（${clipDefault.width}×${clipDefault.height} @ ${clipDefault.pxPerMm.toFixed(3)} px/mm）`);
await page.waitForTimeout(400);
await shotFourStates(id, clipDefault, "default");

/* ------------------------- 取景 B：25% 最小视野（既有判据） ------------------------- */

await page.evaluate((z) => window.__stStage.debugView(z, { x: 0, y: 60, z: 0 }), CFG.minZoom ?? 0.6);
await page.waitForTimeout(400);
id = await placeIsolatedBeaker([CFG.minZoom ?? 0.6, 60]);
const clipZoom = await clipFor(id, "zoom25");
// 旧稿写的 "25%" 实为 debugView 被 VIEW.zoomMin=0.6 钳制后的值；口径改为「最小视野」写实
ok(Math.abs(clipZoom.zoom - (CFG.minZoom ?? 0.6)) < 1e-6,
  `取景 B 为最小视野缩放（zoomMin=${CFG.minZoom ?? 0.6}，实际 zoom=${clipZoom.zoom}）`);
console.log(`  取景 A（默认视口）${clipDefault.width}×${clipDefault.height}；取景 B（最小视野）${clipZoom.width}×${clipZoom.height}`);
await page.waitForTimeout(400);
await shotFourStates(id, clipZoom, "zoom25");

await browser.close();

const runDiff = (prefix) => {
  const dir = `${OUT}/${prefix}`;
  execFileSync("mkdir", ["-p", dir]);
  for (const s of states) execFileSync("cp", [`${OUT}/${prefix}-${s}.png`, `${dir}/${s}.png`]);
  return JSON.parse(execFileSync("python3", [
    `${HERE}pixel-diff.py`,
    dir,
    ...pairs.map(([a, b]) => `${a}:${b}`),
  ], { encoding: "utf8" }));
};

for (const [prefix, label] of [["default", "默认视口"], ["zoom25", "最小视野(zoomMin)"]]) {
  const report = runDiff(prefix);
  console.log(`\n  ${label}（阈值 ${(threshold * 100).toFixed(1)}%，states.config.json）`);
  for (const [pair, ratio] of Object.entries(report)) {
    ok(ratio >= threshold, `${label} ${pair} 像素差 ${(ratio * 100).toFixed(2)}% ≥ ${(threshold * 100).toFixed(1)}%`);
  }
}
console.log(`\npixels.mjs: ${passed} 项通过`);
