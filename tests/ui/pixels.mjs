/**
 * 四态可辨门禁（返修规格 T6 / V16）
 *
 * 判据：**25% 缩放**下，未选中 / 悬停 / 选中 / 非法落点四态**两两**在器件邻域内的
 * 像素差 ≥ 0.5%。比的是同一件、同一机位、同一帧大小的裁剪图——不是「看起来不一样」。
 *
 * 为什么必须 25%：这是玩家能拉到的最小视野。描边按屏幕像素反算毫米，缩到 25% 仍应是
 * 2 px；如果实现成「按世界尺寸画 2 mm」，25% 时只剩 0.5 px，四态就糊成一样。
 *
 * 用法：先启动 gateway + web dev，然后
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
await page.goto(TARGET, { waitUntil: "networkidle" });
await page.waitForSelector("canvas", { timeout: 20000 });
await page.waitForTimeout(2200);

// 一件孤零零的烧杯：邻域里没有别的东西，像素差只能来自交互态本身
const id = await page.evaluate(() => {
  const S = window.__stLab;
  S.getState().clearBench();
  S.setState({ selectedId: null, hoverId: null, mode: "idle", drag: null, notice: null });
  const vid = S.getState().placeFromShelf("apparatus", "beaker_250ml", 0, 60);
  S.getState().endDrag();
  return vid;
});
await page.waitForTimeout(700);

// 固定机位：25% 缩放，器件居中；裁剪区域按器件包围盒的 1.8 倍取方
const clip = await page.evaluate((vid) => {
  const st = window.__stStage;
  st.debugView(0.25, { x: 0, y: 60, z: 0 });
  const s = window.__stLab.getState();
  const it = s.items.find((i) => i.instance_id === vid);
  const size = st.measure(vid) ?? { width_mm: 90, height_mm: 110 };
  const pxPerMm = 1 / st._raw().pxToMm(1);
  const side = Math.ceil(Math.max(size.width_mm, size.height_mm) * pxPerMm * 1.8);
  const p = st.screenOf(it.x_mm, size.height_mm / 2, it.z_mm);
  return {
    x: Math.max(0, Math.round(p.x - side / 2)),
    y: Math.max(0, Math.round(p.y - side / 2)),
    width: side, height: side, pxPerMm,
  };
}, id);
console.log(`  裁剪 ${clip.width}×${clip.height} @ ${clip.pxPerMm.toFixed(3)} px/mm（25% 缩放）`);
await page.waitForTimeout(400);

const shot = async (name) => {
  await page.waitForTimeout(320);
  await page.screenshot({ path: `${OUT}/${name}.png`, clip });
};

/* 1 未选中 */
await page.evaluate(() => window.__stLab.setState({ selectedId: null, hoverId: null, mode: "idle", drag: null }));
await shot("idle");

/* 2 悬停 */
await page.evaluate((vid) => window.__stLab.setState({ hoverId: vid }), id);
await shot("hover");

/* 3 选中 */
await page.evaluate((vid) => window.__stLab.setState({ hoverId: null, selectedId: vid }), id);
await shot("selected");

/* 4 非法落点（选中 + 拖拽 + valid:false） */
await page.evaluate(([vid, z]) => window.__stLab.setState({
  selectedId: vid, hoverId: null, mode: "dragging",
  drag: { instanceId: vid, x_mm: 0, z_mm: z, valid: false },
}), [id, 60]);
await shot("invalid");

await browser.close();

const states = ["idle", "hover", "selected", "invalid"];
const pairs = [];
for (let i = 0; i < states.length; i += 1) {
  for (let j = i + 1; j < states.length; j += 1) pairs.push([states[i], states[j]]);
}

const report = JSON.parse(execFileSync("python3", [
  `${HERE}pixel-diff.py`,
  OUT,
  ...pairs.map(([a, b]) => `${a}:${b}`),
], { encoding: "utf8" }));

const threshold = CFG.fourStateDiffMin ?? 0.005;
console.log(`  阈值 ${(threshold * 100).toFixed(1)}%（states.config.json）`);
for (const [pair, ratio] of Object.entries(report)) {
  ok(ratio >= threshold, `${pair} 像素差 ${(ratio * 100).toFixed(2)}% ≥ ${(threshold * 100).toFixed(1)}%`);
}
console.log(`\npixels.mjs: ${passed} 项通过`);
