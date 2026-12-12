/**
 * 016 结晶：黄金截图采集（单独入口，不动 01–18/19–25 基线）。
 *
 * 用法：先起 gateway + web dev，然后
 *   xvfb-run -a node tests/visual-baseline/capture-crystal.mjs
 * 产物：31-copper-sulfate-crystals.png / 32-kno3-needles.png /
 *       33-alum-octahedron.png / 34-hot-ice.png
 *
 * 口径：截图取证的是**渲染与数据链**（晶习、颜色、有无），不是时间演化——
 * 每张图的组成都按事实层溶解度曲线预先算好并直接落到容器状态，
 * 再跑一次 solveContainer 让溶液色走真实物种浓度。晶体条目带 origin=crystal，
 * 与测试里 `crystallizationStep` 产出的条目同形。
 */
import { chromium } from '/root/.nvm/versions/node/v22.13.1/lib/node_modules/playwright/index.mjs';

const TARGET = process.env.ST_URL ?? 'http://localhost:5174/';
const OUT = new URL('.', import.meta.url).pathname;

const browser = await chromium.launch({
  headless: false,
  args: ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push('[pageerror] ' + e.message));
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('404')) errors.push('[err] ' + m.text().slice(0, 200)); });

await page.goto(TARGET, { waitUntil: 'networkidle' });
await page.waitForTimeout(2500);
// 黄金截图只留器材与贴标：底部操作提示条不进画面（它们随选中态出现，会压住主体）
await page.addStyleTag({ content: '.nearby-action,.hud-hint,.hud-tip{display:none!important}' });

const lab = (fn, arg) => page.evaluate(fn, arg);
const drive = async (n = 10) => {
  await page.evaluate((k) => new Promise((res) => {
    let i = 0;
    const tick = () => { if (++i >= k) res(); else requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }), n);
};
const reset = async () => {
  await lab(() => {
    const s = window.__stLab.getState();
    if (s.mode === 'pouring') s.endPour();
    s.clearBench();
    window.__stStage?.setFixedTime?.(null);
    const tab = document.querySelector('.cab__handle');
    if (tab?.getAttribute('aria-expanded') === 'true') tab.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await page.waitForTimeout(300);
};
const view = async (zoom, x, y) => {
  await lab(([z, fx, fy]) => window.__stStage.debugView(z, { x: fx, y: fy, z: 0 }), [zoom, x, y]);
  await page.waitForTimeout(400);
};
const shot = async (name) => { await page.screenshot({ path: OUT + name }); console.log('  ->', name); };

/** 放一只 250 mL 烧杯，并把组成直接落到容器状态（组成已在 Node 侧按曲线算好）。 */
const beaker = async (state) => {
  const id = await lab((s) => window.__stLab.getState().placeFromShelf('apparatus', 'beaker_250ml', 0, 0), null);
  await page.waitForTimeout(250);
  await lab(([vid, st]) => {
    window.__stLab.setState((prev) => ({
      items: prev.items.map((it) => it.instance_id === vid ? { ...it, ...st } : it),
    }));
  }, [id, state]);
  await lab((vid) => window.__stLib.solveContainer(vid), id);
  await drive(12);
  return id;
};

const water = (g) => ({ compound_id: 'water', concentration_mol_L: 55.5, volume_L: g / 1000 });

/* ── 31 胆矾蓝晶体（prismatic）────────────────────────────────────────── */
await reset();
await beaker({
  temperature_K: 293.15,
  volume_mL: 112,
  solution_density_g_ml: 1.12,
  contents: [water(100), { compound_id: 'copper_sulfate_pentahydrate', concentration_mol_L: 0.81, volume_L: 0.0105 }],
  solids: [
    { compound_id: 'copper_sulfate_pentahydrate', mass_g: 12.6, d32_mm: 0.25, origin: 'crystal', d50_mm: 1.6 },
  ],
});
await view(2.5, 0, 30);
await shot('31-copper-sulfate-crystals.png');

/* ── 32 硝酸钾针状（needle）───────────────────────────────────────────── */
await reset();
await beaker({
  temperature_K: 293.15,
  volume_mL: 142,
  solution_density_g_ml: 1.16,
  contents: [water(100), { compound_id: 'potassium_nitrate', concentration_mol_L: 3.12, volume_L: 0.015 }],
  solids: [
    { compound_id: 'potassium_nitrate', mass_g: 78.4, d32_mm: 0.25, origin: 'crystal', d50_mm: 0.9 },
  ],
});
await view(2.5, 0, 30);
await shot('32-kno3-needles.png');

/* ── 33 明矾八面体（octahedral）───────────────────────────────────────── */
await reset();
await beaker({
  temperature_K: 303.15,
  volume_mL: 118,
  solution_density_g_ml: 1.12,
  contents: [water(100), { compound_id: 'potassium_alum_dodecahydrate', concentration_mol_L: 0.53, volume_L: 0.0142 }],
  solids: [
    { compound_id: 'potassium_alum_dodecahydrate', mass_g: 30, d32_mm: 0.3, origin: 'crystal', d50_mm: 2.6 },
  ],
});
await view(2.5, 0, 32);
await shot('33-alum-octahedron.png');

/* ── 34 热冰（熔体结晶，58 ℃）────────────────────────────────────────── */
await reset();
await beaker({
  temperature_K: 331.15,
  volume_mL: 96,
  solution_density_g_ml: 1.28,
  contents: [water(39.7), { compound_id: 'sodium_acetate_trihydrate', concentration_mol_L: 7.66, volume_L: 0.055 }],
  solids: [
    { compound_id: 'sodium_acetate_trihydrate', mass_g: 55, d32_mm: 0.3, origin: 'crystal', d50_mm: 2.2 },
    { compound_id: 'sodium_acetate_trihydrate', mass_g: 4.3, d32_mm: 0.3, origin: 'crystal', d50_mm: 0.5, no_melt: true, anhydrous: true },
  ],
});
await view(2.5, 0, 30);
await shot('34-hot-ice.png');

/* ── 35 滤饼与收率（prismatic 晶体，过滤后蓝色滤饼）────────────────────── */
await reset();
const setup35 = await lab(() => {
  const g = () => window.__stLab.getState();
  const flask = g().placeFromShelf('apparatus', 'flask_250ml', 30, 60); g().endDrag();
  const funnel = g().placeFromShelf('apparatus', 'funnel_60mm', 30, 60); g().endDrag();
  const paper = g().placeFromShelf('apparatus', 'filter_paper_90mm', -320, 40); g().endDrag();
  const j1 = g().connectJoints(flask, funnel, 'funnel_in_mouth');
  const j2 = g().connectJoints(funnel, paper, 'paper_in_funnel');
  return { flask, funnel, paper, j1, j2 };
});
const cake35 = await lab(([funnel]) => {
  const g = () => window.__stLab.getState();
  const csph = { compound_id: 'copper_sulfate_pentahydrate', concentration_mol_L: 0.81, volume_L: 0.045 };
  window.__stLab.setState((s) => ({ items: s.items.map((it) => it.instance_id === funnel ? {
    ...it,
    volume_mL: 46,
    contents: [{ compound_id: 'water', concentration_mol_L: 55.5, volume_L: 0.046 }, csph],
    solids: [{ compound_id: 'copper_sulfate_pentahydrate', mass_g: 30, d32_mm: 0.25, origin: 'crystal', d50_mm: 1.6 }],
  } : it) }));
  for (let i = 0; i < 86400; i++) g().filterTick(0.25);
  const f = g().items.find((i) => i.instance_id === funnel);
  return {
    cake_g: +(f.filter?.cake_g ?? 0).toFixed(2),
    crystal_g: +(f.filter?.crystal_g ?? 0).toFixed(2),
    cake_color: f.filter?.cake_color ?? null,
    filtrate_mL: Math.round(f.filter?.filtrate_mL ?? 0),
  };
}, [setup35.funnel]);
console.log('  35-cake', JSON.stringify(cake35));
await lab(([funnel]) => { window.__stLab.getState().select(funnel); }, [setup35.funnel]);
await view(2.5, 10, 162);
await page.waitForTimeout(500);
await drive(4);
await shot('35-filter-cake-yield.png');

console.log(errors.length ? `[capture-crystal] 页面错误 ${errors.length} 条：\n${errors.slice(0, 5).join('\n')}` : '[capture-crystal] 无页面错误');
await browser.close();
