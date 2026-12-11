/**
 * 015 阶段 C：氧化还原的黄金截图（29）。
 *
 * 三只烧杯同样组成：100 mL 0.1 M FeCl₃ + 60 mL 0.1 M 抗坏血酸（10 mmol Fe(III) / 6 mmol VC，
 * 2 e⁻/分子 → 12 mmol 电子，足够把 10 mmol Fe(III) 全部还原）。三杯只在**实验时间轴**上不同：
 * 刚混合、120 s、300 s。
 *
 * 「快进」快进的是 elapsed（实验时间），不是颜色：每杯都重新走一遍 solver，
 * 颜色仍由 Fe(III)/Fe(II) 物种浓度 × 谱 × 光程算出。屏上颜色与指令 rgb 必须一致。
 *
 * 用法（先起 pnpm dev）：
 *   xvfb-run -a node tests/visual-baseline/capture-redox.mjs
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
await page.addStyleTag({ content: '.nearby-action{display:none!important}' });

const lab = (fn, arg) => page.evaluate(fn, arg);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

await lab(() => {
  const s = window.__stLab.getState();
  if (s.mode === 'pouring') s.endPour();
  s.clearBench();
  window.__stStage?.setFixedTime?.(null);
  const tab = document.querySelector('.cab__handle');
  if (tab?.getAttribute('aria-expanded') === 'true') tab.dispatchEvent(new MouseEvent('click', { bubbles: true }));
});
await pause(400);

const view = async (zoom, x, y, z = 0) => {
  await lab(([zz, fx, fy, fz]) => window.__stStage.debugView(zz, { x: fx, y: fy, z: fz }), [zoom, x, y, z]);
  await pause(400);
};
const drive = async (n = 8) => page.evaluate((k) => new Promise((res) => {
  let i = 0;
  const tick = () => { if (++i >= k) res(); else requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
}), n);

const pourTo = async (src, dst, targetMl, tilt0 = 95) => {
  await lab(async ([sId, dId, tgt, tl]) => {
    const g = () => window.__stLab.getState();
    const vol = () => g().items.find((i) => i.instance_id === dId)?.volume_mL ?? 0;
    g().beginPour(sId, dId);
    let tilt = tl;
    g().setPourTilt(tilt);
    let flow = 0;
    let guard = 0;
    while (guard++ < 4000) {
      if (tgt - vol() <= 0.02) break;
      const before = vol();
      const dt = flow > 0 ? Math.min(0.1, Math.max(0.001, (tgt - vol() - 0.005) / flow)) : 0.01;
      g().pourTick(dt);
      const moved = vol() - before;
      if (moved <= 1e-4) {
        if (tilt >= 118) break;
        tilt = Math.min(118, tilt + 6);
        g().setPourTilt(tilt);
        flow = 0;
        continue;
      }
      flow = moved / dt;
    }
    await g().endPour();
  }, [src, dst, targetMl, tilt0]);
  await pause(450);
};

const solve = async (id) => {
  await lab((cid) => window.__stLib.solveContainer(cid), id);
  await pause(1200);
};

const evidence = async (id) => lab((cid) => {
  const st = window.__stLab.getState();
  const rc = st.panelByContainer[cid]?.phenomena?.find?.((d) => d.type === 'liquid_change')?.physics ?? null;
  const sp = st.speciationById[cid];
  const conc = (sid) => {
    const s = (sp?.species ?? []).find((x) => x.species_id === sid);
    return s ? +(s.concentration_mol_L * 1000).toFixed(2) : 0;
  };
  return {
    volume_mL: +(st.items.find((i) => i.instance_id === cid)?.volume_mL ?? 0).toFixed(1),
    ph: sp?.ph === undefined ? null : +sp.ph.toFixed(2),
    fe3_mM: conc('Fe+3'), fe2_mM: conc('Fe+2'),
    redox: sp?.redox?.[0] ? {
      law: sp.redox[0].law, elapsed_s: sp.redox[0].elapsed_s,
      fraction: +sp.redox[0].fraction.toFixed(3),
      converted: +sp.redox[0].converted_mmol_per_L.toFixed(2),
      capacity: +sp.redox[0].capacity_mmol_per_L.toFixed(2),
    } : null,
    color: rc ? { rgb: rc.rgb, absorbance_max: rc.absorbance_max, path_mm: rc.path_mm } : null,
  };
}, id);

/* 摆台：三杯 + 三瓶 FeCl₃ + 三瓶抗坏血酸 */
const setup = await lab(async () => {
  const g = () => window.__stLab.getState();
  const beakers = [];
  for (const x of [-420, -220, -20]) beakers.push(g().placeFromShelf('apparatus', 'beaker_250ml', x, 60));
  const fe = [], vc = [];
  for (const x of [-620, -420, -220]) fe.push(g().placeFromShelf('reagent', 'ferric_chloride', x, -260));
  // 倾倒有作用距离（beginPour 只对相邻器皿生效），VC 瓶必须放在各自杯子的近处
  for (const x of [-390, -190, 10]) vc.push(g().placeFromShelf('reagent', 'ascorbic_acid', x, -110));
  await new Promise((r) => setTimeout(r, 500));
  return { beakers, fe, vc };
});
console.log('  beakers', JSON.stringify(setup.beakers));

for (let i = 0; i < 3; i++) await pourTo(setup.fe[i], setup.beakers[i], 100, 93);
// pourTo 的目标是「杯中最终体积」：已有 100 mL FeCl₃，再加 60 mL VC → 160
for (let i = 0; i < 3; i++) await pourTo(setup.vc[i], setup.beakers[i], 160, 93);
await pause(800);

/* 实验时间轴：0 / 120 / 300 s。elapsed 是「反应开始后多久」，颜色仍由 solver 算。 */
const marks = [0, 45, 300];
for (let i = 0; i < 3; i++) {
  await lab(([cid, t]) => {
    window.__stLab.setState((s) => ({
      items: s.items.map((it) => it.instance_id === cid ? { ...it, redox_elapsed_s: t } : it),
    }));
  }, [setup.beakers[i], marks[i]]);
  await solve(setup.beakers[i]);
  console.log(`  29-t=${marks[i]}s`, JSON.stringify(await evidence(setup.beakers[i])));
}

/* 试剂瓶移出画面 */
await lab((ids) => {
  window.__stLab.setState((s) => ({
    items: s.items.map((it) => ids.includes(it.instance_id) ? { ...it, x_mm: it.x_mm + 1200 } : it),
  }));
}, [...setup.fe, ...setup.vc]);
await view(2.5, -220, 120);
await lab(() => window.__stLab.setState({ nearby: null, hoverId: null, selectedId: null }));
await drive(6);
await page.screenshot({ path: OUT + '29-redox-ascorbic.png' });
console.log('  -> 29-redox-ascorbic.png');

if (errors.length) {
  console.log('\n[errors]');
  for (const e of errors.slice(0, 10)) console.log('  ' + e);
}
await browser.close();
