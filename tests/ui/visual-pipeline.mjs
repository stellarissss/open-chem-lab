/**
 * visual-pipeline.mjs — 高精细写实材质与 019 物理/交互闭环的真实浏览器门禁。
 *
 * 判据（04 §4.1.1 / §3.1.1 / §十二）：
 *   1. PBR 微表面与 SVG 派生细节贴图全部 200 加载，首帧前就绪；
 *   2. 油浴持续加热 600 s 由辐射散热与燃烧反馈热分配自然收敛，无温度失控；
 *   3. 水浴沸腾按汽化潜热蒸发，白蒸汽不与油浴黑烟/火焰通道混淆；
 *   4. 干燥器透明钟罩按材质透光性让出拾取，真实鼠标拖出即清 in_desiccator；
 *   5. 起拖记录命中高度平面，真实鼠标拖动 60 px 时物体屏幕位移 60 ± 4 px（无跳位）；
 *   6. 页面错误 0。
 *
 * 用法：先启动 gateway + solver + web dev，然后
 *   xvfb-run -a node tests/ui/visual-pipeline.mjs
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "../visual-baseline/_playwright.mjs";

// Linux 无显示时自动套 Xvfb（Windows 桌面直接运行），保持 validate:ui 跨平台单命令
const xReady = process.env.DISPLAY
  && spawnSync("xdpyinfo", ["-display", process.env.DISPLAY], { stdio: "ignore" }).status === 0;
if (process.platform === "linux" && !xReady) {
  const r = spawnSync("xvfb-run", ["-a", process.execPath, fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: "inherit" });
  process.exit(r.status ?? 1);
}

const TARGET = process.env.ST_URL ?? "http://localhost:5173/";
let passed = 0;
let failed = 0;
const ok = (cond, msg) => {
  if (!cond) { failed += 1; console.log("  FAIL " + msg); return; }
  passed += 1;
  console.log("  ok  " + msg);
};

const b = await chromium.launch({
  headless: false,
  args: ["--use-gl=angle", "--use-angle=gl", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"],
});
const p = await b.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = [];
const pbr = [];
p.on("pageerror", (e) => errors.push(e.message));
p.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
p.on("response", (r) => { if (r.url().includes("/pbr/")) pbr.push(r.status()); });

const lab = (fn, arg) => p.evaluate(fn, arg);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const reset = async () => {
  await lab(() => { const s = window.__stLab.getState(); s.clearBench(); s.setClockPaused(true); });
  await lab(() => window.__stStage.debugView(1, { x: 0, y: 140, z: 0 }));
  await pause(180);
};
const place = async (id, x, z) => lab(([key, px, pz]) => {
  const s = window.__stLab.getState();
  const i = s.placeFromShelf("apparatus", key, px, pz);
  s.endDrag();
  return i;
}, [id, x, z]);

try {
  await p.goto(TARGET, { waitUntil: "networkidle" });
  await p.waitForFunction(() => Boolean(window.__stLab?.getState().physicsConstants), { timeout: 25000 });

  ok(pbr.length >= 23 && pbr.every((s) => s === 200),
    `PBR 贴图 ${pbr.length} 个加载、非 200 ${pbr.filter((s) => s !== 200).length} 个`);

  // 油浴 600 s 持续加热：辐射散热与燃烧反馈热分配共同抑制热失控
  await reset();
  const oil = await place("oil_bath", -100, 40);
  await lab((id) => window.__stLab.getState().toggleHeat(id, id), oil);
  for (let i = 0; i < 300; i += 1) await lab(() => window.__stLab.getState().tickHeat(2));
  const oilSt = await lab((id) => {
    const it = window.__stLab.getState().items.find((x) => x.instance_id === id);
    return { T: it?.temperature_K, vol: it?.volume_mL, smoking: it?.smoking, burning: it?.burning };
  }, oil);
  ok(Number.isFinite(oilSt.T) && oilSt.T > 298.15 && oilSt.T < 700,
    `油浴 600 s 持续加热自然收敛（T=${oilSt.T?.toFixed(1)} K < 700 K，无热失控）`);
  ok(oilSt.smoking === true && oilSt.burning === false,
    `油浴越过闪点冒烟、未失控自燃（smoking=${oilSt.smoking}, burning=${oilSt.burning}）`);

  // 水浴沸腾：白蒸汽与黑烟分离
  await reset();
  const water = await place("water_bath", -100, 40);
  await lab((id) => window.__stLab.getState().toggleHeat(id, id), water);
  for (let i = 0; i < 300; i += 1) await lab(() => window.__stLab.getState().tickHeat(2));
  const waterSt = await lab((id) => {
    const it = window.__stLab.getState().items.find((x) => x.instance_id === id);
    return { boiling: it?.boiling, smoking: it?.smoking, burning: it?.burning, vol: it?.volume_mL };
  }, water);
  ok(waterSt.boiling === true && waterSt.smoking === false && waterSt.burning === false && waterSt.vol < 700,
    `水浴沸腾蒸发且不冒黑烟（boiling=${waterSt.boiling}, smoking=${waterSt.smoking}, vol=${waterSt.vol?.toFixed(1)} mL）`);

  // 干燥器透明钟罩拾取优先级 + 真实鼠标拖出清关系
  await reset();
  const des = await place("desiccator", -100, 40);
  const cru = await place("crucible", -100, 40);
  await lab(([d, c]) => window.__stLab.getState().placeInDesiccator(c, d), [des, cru]);
  await pause(250);
  const before = await lab((c) => {
    const it = window.__stLab.getState().items.find((x) => x.instance_id === c);
    return { inDes: it.dry_state?.in_desiccator, pt: window.__stStage.screenOf(it.x_mm, 75, it.z_mm) };
  }, cru);
  ok(before.inDes === true, "坩埚已置入干燥器");
  await p.mouse.move(before.pt.x, before.pt.y);
  await p.mouse.down();
  await p.mouse.move(before.pt.x + 140, before.pt.y - 20, { steps: 10 });
  await p.mouse.up();
  await pause(250);
  const after = await lab((c) => {
    const it = window.__stLab.getState().items.find((x) => x.instance_id === c);
    return Boolean(it.dry_state?.in_desiccator);
  }, cru);
  ok(after === false, "真实鼠标穿透玻璃钟罩拾取坩埚并清除 in_desiccator");

  // 起拖命中高度平面：拖动 60 px 屏幕位移 60 ± 4 px
  await reset();
  const cup = await place("beaker_250ml", 0, 40);
  await pause(200);
  const start = await lab((c) => {
    const it = window.__stLab.getState().items.find((x) => x.instance_id === c);
    return window.__stStage.screenOf(it.x_mm, 48, it.z_mm);
  }, cup);
  await p.mouse.move(start.x, start.y);
  await p.mouse.down();
  await p.mouse.move(start.x + 60, start.y, { steps: 8 });
  const mid = await lab((c) => {
    const it = window.__stLab.getState().items.find((x) => x.instance_id === c);
    return window.__stStage.screenOf(it.x_mm, 48, it.z_mm);
  }, cup);
  await p.mouse.up();
  const dx = mid.x - start.x;
  ok(Math.abs(dx - 60) <= 4, `起拖高度平面无跳位（鼠标 +60 px，屏幕位移 ${dx.toFixed(1)} px）`);

  ok(errors.length === 0, `页面错误 ${errors.length}${errors.length ? "：" + errors.slice(0, 2).join(" | ") : ""}`);
} catch (e) {
  ok(false, `真实浏览器视觉管线门禁不可执行：${e.message}`);
} finally {
  await b.close();
}

console.log(`visual-pipeline.mjs: ${passed} 项通过，${failed} 项失败`);
if (failed > 0) process.exit(1);
