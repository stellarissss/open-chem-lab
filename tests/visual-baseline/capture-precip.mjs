/**
 * 014 沉淀与固液分离：黄金截图采集（单独入口，不动 01–18 基线）。
 *
 * 用法：先起 solver + gateway + web dev，然后
 *   xvfb-run -a node tests/visual-baseline/capture-precip.mjs
 * 产物：19-precipitate-cloudy.png / 20-precipitate-settled.png
 * （滤饼图不拍：未做抽滤，重力过滤要数小时才积出可见蛋糕，造假不如不拍——见 REPORT §六）
 *
 * 与 capture.mjs 的约定一致：固定视口 1600×1000、DPR 1、固定相机，动画靠 drive() 显式推帧。
 */
import { chromium } from '/root/.nvm/versions/node/v22.13.1/lib/node_modules/playwright/index.mjs';

const TARGET = process.env.ST_URL ?? 'http://localhost:5173/';
const OUT = new URL('.', import.meta.url).pathname;

const browser = await chromium.launch({
  headless: false,
  args: ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push('[pageerror] ' + e.message));
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('404')) errors.push('[err] ' + m.text().slice(0, 160)); });

await page.goto(TARGET, { waitUntil: 'networkidle' });
await page.waitForTimeout(2500);

const lab = (fn, arg) => page.evaluate(fn, arg);
const reset = async () => {
  await lab(() => {
    const s = window.__stLab.getState();
    if (s.mode === 'pouring') s.endPour();
    s.clearBench();
    window.__stStage?.setFixedTime?.(null);
    const tab = document.querySelector('.cab__handle');
    if (tab?.getAttribute('aria-expanded') === 'true') tab.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await page.waitForTimeout(400);
};
const view = async (zoom, x, y) => {
  await lab(([z, fx, fy]) => window.__stStage.debugView(z, { x: fx, y: fy, z: 0 }), [zoom, x, y]);
  await page.waitForTimeout(400);
};
const shot = async (name) => { await page.screenshot({ path: OUT + name }); console.log('  ->', name); };
const drive = async (n = 8) => {
  await page.evaluate((k) => new Promise((res) => {
    let i = 0;
    const tick = () => { if (++i >= k) res(); else requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }), n);
};

/* ---------------- 19 浑浊：FeCl3 + NaOH → 红褐色 Fe(OH)3 絮体 ---------------- */
await reset();
const run = await lab(async () => {
  const g = () => window.__stLab.getState();
  const beaker = g().placeFromShelf('apparatus', 'beaker_250ml', -40, 40);
  // 两瓶都是溶液：FeCl3 + NaOH → 红褐色 Fe(OH)3 絮体。
  // 选它是因为「沉降层的颜色 = 固相卡颜色」必须一眼能看出来——白色沉淀沉在白色乳浊液里
  // 天然看不见（真实实验里也看不见），换成红褐色才谈得上「观感」验收。
  const ag = g().placeFromShelf('reagent', 'ferric_chloride', 150, -80);
  const nacl = g().placeFromShelf('reagent', 'naoh', 220, 40);
  await new Promise((r) => setTimeout(r, 350));
  // 配比要够：FeCl3 + 3NaOH → Fe(OH)3。氯离子与 Fe³⁺ 形成强络合物，OH⁻ 不足时几乎不析出
  //（这是真实化学，不是 bug——0.05 M FeCl3 只加 1 当量碱只会变深褐色溶胶）。
  // 试剂瓶口宽 30 mm，93° 时流量 ~185 mL/s，0.05 s 一 tick ≈ 9 mL：Fe 5 tick、NaOH 16 tick。
  for (const [src, ticks] of [[ag, 5], [nacl, 16]]) {
    const s = () => window.__stLab.getState();
    s().beginPour(src, beaker); s().setPourTilt(93);
    for (let i = 0; i < ticks; i++) s().pourTick(0.05);
    await s().endPour();
    await new Promise((r) => setTimeout(r, 600));
  }
  await new Promise((r) => setTimeout(r, 900));
  const b = window.__stLab.getState().items.find((i) => i.instance_id === beaker);
  return {
    beaker,
    volume_mL: +(b?.volume_mL ?? 0).toFixed(1),
    precipitates: (b?.precipitates ?? []).map((p) => `${p.phase_name} ${(p.mol * 1000).toFixed(3)} mmol`),
  };
});
console.log('  19-precipitate', JSON.stringify(run));
await drive(8);
await view(2.35, -40, 100);
await shot('19-precipitate-cloudy.png');

/* ---------------- 20 沉降：时针推到 90 s，固相落底、上清液变清 ---------------- */
await lab(() => window.__stStage.setFixedTime(performance.now() + 6 * 3600 * 1000));
await drive(6);
const settled = await lab((id) => {
  const st = window.__stLab.getState();
  const b = st.items.find((i) => i.instance_id === id);
  const rt = window.__stStage._raw().vessels.get(id);
  return {
    volume_mL: +(b?.volume_mL ?? 0).toFixed(1),
    precip_mmol: +((b?.precipitates ?? []).reduce((s, p) => s + p.mol, 0) * 1000).toFixed(3),
    settle_cov: +(rt?.settleCov ?? -1).toFixed(3),
  };
}, run.beaker);
console.log('  20-settled', JSON.stringify(settled));
await lab(() => window.__stLab.getState().select(null));
await page.mouse.move(150, 160);
await page.waitForTimeout(200);
await lab(() => window.__stLab.setState({ nearby: null, hoverId: null }));
await drive(3);
await shot('20-precipitate-settled.png');
await lab(() => window.__stStage.setFixedTime(null));

/*
 * 21 滤饼：本次不出图。
 *
 * 试过四轮「倒满 60 mL → 漏 200 s」：Fe(OH)₃（3 µm）在 φ60 漏斗上按 Ruth 方程
 * 每 200 s 只过 10 mL，重力过滤要数小时才积出可见滤饼——真实实验里这种情况必须抽滤。
 * 把漏斗改成「几秒滤干」才是造假，所以这一张宁可不拍：滤饼几何（`setFilterCake`）
 * 与 16-filtration 的 CaCO₃ 粗颗粒滤饼共用同一条通道，那条基线更接近真实。
 */

console.log('errors', errors.length ? errors.slice(0, 8).join(' | ') : 'none');
await browser.close();
