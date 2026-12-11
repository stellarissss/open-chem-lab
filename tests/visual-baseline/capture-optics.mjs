/**
 * 015 溶液颜色：黄金截图采集（26–28）。
 *
 * 用法：先起 solver + gateway + web dev，然后
 *   xvfb-run -a node tests/visual-baseline/capture-optics.mjs
 * 产物：26-copper-sulfate-gradient.png / 27-ferric-chloride.png / 28-indicator-pink.png
 *
 * 与 capture.mjs 的约定一致：固定视口 1600×1000、DPR 1、固定相机。
 * 每张图同时打印**求解侧下发的 RGB 与物理量**——截图不是唯一证据，
 * 「屏上看到的颜色 = 指令里的 rgb」才是这条管线要证的事。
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
const view = async (zoom, x, y, z = 0) => {
  await lab(([zz, fx, fy, fz]) => window.__stStage.debugView(zz, { x: fx, y: fy, z: fz }), [zoom, x, y, z]);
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
/** 按体积倒到目标量（体积可复现；tick 数受液位与倾角影响，不可复用）。 */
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
  await new Promise((r) => setTimeout(r, 450));
};
/** 触发求解（溶解/静置后必须显式重解，否则读数与颜色都停在投料那一刻）。 */
const solve = async (id) => {
  await lab((cid) => window.__stLib.solveContainer(cid), id);
  await new Promise((r) => setTimeout(r, 1200));
};
const evidence = async (id) => lab((cid) => {
  const st = window.__stLab.getState();
  const panel = st.panelByContainer[cid];
  const rc = panel?.phenomena?.find?.((d) => d.type === 'liquid_change')?.physics ?? null;
  const sp = st.speciationById[cid];
  const item = st.items.find((i) => i.instance_id === cid);
  return {
    volume_mL: +(item?.volume_mL ?? 0).toFixed(1),
    ph: sp?.ph === undefined ? null : +sp.ph.toFixed(2),
    outcome: sp?.outcome ?? null,
    cu_species: (sp?.species ?? []).filter((s) => /Cu|Fe|Mn/.test(s.species_id))
      .map((s) => `${s.species_id} ${(s.concentration_mol_L * 1000).toFixed(2)} mM`),
    color: rc ? {
      rgb: rc.rgb, absorbance_max: rc.absorbance_max, path_mm: rc.path_mm,
      method: rc.color_method, species: rc.color_species,
    } : null,
  };
}, id);

/* ---------------- 26 硫酸铜浓度梯度：同体积、同光程，只改溶质 ---------------- */
await reset();
const cu = await lab(async () => {
  const g = () => window.__stLab.getState();
  const jar = g().placeFromShelf('solid', 'copper_sulfate_pentahydrate', -620, -180);
  const ids = [];
  for (const x of [-420, -220, -20]) ids.push(g().placeFromShelf('apparatus', 'beaker_250ml', x, 60));
  const waters = [];
  for (const x of [-520, -160, 260]) waters.push(g().placeFromShelf('reagent', 'water', x, -240));
  await new Promise((r) => setTimeout(r, 400));
  return { ids, waters, jar };
});
for (let i = 0; i < cu.ids.length; i++) await pourTo(cu.waters[i], cu.ids[i], 120);
const scooped = await lab(async ([ids, jar]) => {
  const g = () => window.__stLab.getState();
  const out = [];
  for (const [idx, n] of [[0, 3], [1, 8], [2, 16]]) {
    let mass = 0;
    for (let k = 0; k < n; k++) {
      mass += await g().scoopSolid(jar, 1.0);
      await g().depositHeldSolid(ids[idx]);
    }
    out.push(+mass.toFixed(2));
  }
  // 溶解是真实速率（Noyes–Whitney）：快进的是**模拟时间**，不是直接改浓度
  for (let i = 0; i < 6000; i++) g().dissolveTick(0.25);
  return out;
}, [cu.ids, cu.jar]);
console.log('  26-scooped(g)', JSON.stringify(scooped));
for (const id of cu.ids) await solve(id);
const cues = [];
for (const id of cu.ids) {
  const ev = await evidence(id);
  cues.push(ev);
  console.log('  26-cu', JSON.stringify(ev));
}
// 这一枪证明的是「浓度↑⇒更深」，若某杯因溶解没走完而几乎无色，图就失去意义——
// 与其悄悄存下一张读不出规律的图，不如当场失败让人重拍。
const cuConc = cues.map((e) => {
  const m = (e.cu_species || []).find((s) => s.startsWith('Cu+2'));
  return m ? parseFloat(m.split(' ')[1]) : 0;
});
if (!(cuConc[0] > 10 && cuConc[0] < cuConc[1] && cuConc[1] < cuConc[2])) {
  throw new Error(`26 的 Cu²⁺ 序列不成梯度（${cuConc.join(' / ')} mM）：溶解未走完，重拍`);
}
// 试剂瓶挪出画面：取证的是杯里的颜色，不是货架
await lab(([waters, jar]) => {
  window.__stLab.setState((s) => ({
    items: s.items.map((it) => waters.includes(it.instance_id) || it.instance_id === jar
      ? { ...it, x_mm: it.x_mm + 900 } : it),
  }));
}, [cu.waters, cu.jar]);
await view(2.6, -220, 110);
await lab(() => window.__stLab.setState({ nearby: null, hoverId: null, selectedId: null }));
await drive(4);
await shot('26-copper-sulfate-gradient.png');

/* ---------------- 27 氯化铁：Fe³⁺ 水解产物（FeOH²⁺ + 多核簇）的 LMCT ---------------- */
await reset();
const fe = await lab(async () => {
  const g = () => window.__stLab.getState();
  const beaker = g().placeFromShelf('apparatus', 'beaker_250ml', -40, 60);
  const bottle = g().placeFromShelf('reagent', 'ferric_chloride', 260, -160);
  await new Promise((r) => setTimeout(r, 400));
  return { beaker, bottle };
});
await pourTo(fe.bottle, fe.beaker, 60, 93);
await solve(fe.beaker);
console.log('  27-fe', JSON.stringify(await evidence(fe.beaker)));
await lab((bottle) => {
  window.__stLab.setState((s) => ({
    items: s.items.map((it) => it.instance_id === bottle ? { ...it, x_mm: it.x_mm + 900 } : it),
  }));
}, fe.bottle);
await view(3.0, -40, 100);
await lab(() => window.__stLab.setState({ nearby: null, hoverId: null, selectedId: null }));
await drive(4);
await shot('27-ferric-chloride.png');

/* ---------------- 28 指示剂：NaOH + 酚酞（HH 分率在光谱域混色） ---------------- */
await reset();
const ind = await lab(async () => {
  const g = () => window.__stLab.getState();
  const beaker = g().placeFromShelf('apparatus', 'beaker_250ml', -40, 60);
  const naoh = g().placeFromShelf('reagent', 'naoh', 240, -160);
  const phe = g().placeFromShelf('reagent', 'phenolphthalein', 420, 60);
  await new Promise((r) => setTimeout(r, 400));
  return { beaker, naoh, phe };
});
await pourTo(ind.naoh, ind.beaker, 120, 93);
// 指示剂：低倾角小流量倒 ~0.15 mL（真实操作是「滴几滴」，瓶口侧着出液）
const dosed = await lab(async ([src, dst]) => {
  const g = () => window.__stLab.getState();
  const vol = () => g().items.find((i) => i.instance_id === dst)?.volume_mL ?? 0;
  const v0 = vol();
  g().beginPour(src, dst); g().setPourTilt(45);
  let ticks = 0;
  for (let i = 0; i < 4000; i++) {
    g().pourTick(0.004); ticks++;
    if (vol() - v0 >= 0.15) break;
  }
  await g().endPour();
  return { ticks, dosed_mL: +(vol() - v0).toFixed(3) };
}, [ind.phe, ind.beaker]);
console.log('  28-dose', JSON.stringify(dosed));
await solve(ind.beaker);
console.log('  28-ind', JSON.stringify(await evidence(ind.beaker)));
await lab(([naoh, phe]) => {
  window.__stLab.setState((s) => ({
    items: s.items.map((it) => (it.instance_id === naoh || it.instance_id === phe)
      ? { ...it, x_mm: it.x_mm + 900 } : it),
  }));
}, [ind.naoh, ind.phe]);
await view(3.0, -40, 100);
await lab(() => window.__stLab.setState({ nearby: null, hoverId: null, selectedId: null }));
await drive(6);
await shot('28-indicator-pink.png');

/* ---------------- 30 高锰酸钾：稀释后才看得见的紫红 ---------------- */
// 0.02 M 原液在 45 mm 光程下 A(540)≈216，是近黑深紫——真实但拍不出「紫红」的教学观感。
// 取 5 mL 原液进 120 mL 水（≈0.80 mmol/L，A≈8.7），屏上的颜色才是课本里那杯紫红。
await reset();
const mn = await lab(async () => {
  const g = () => window.__stLab.getState();
  const beaker = g().placeFromShelf('apparatus', 'beaker_250ml', -40, 60);
  const water = g().placeFromShelf('reagent', 'water', -260, -160);
  const stock = g().placeFromShelf('reagent', 'potassium_permanganate', 240, -160);
  await new Promise((r) => setTimeout(r, 400));
  return { beaker, water, stock };
});
await pourTo(mn.water, mn.beaker, 120);
// pourTo 的目标是「杯里的绝对体积」，不是增量：先把当前液面读出来再加 3 mL。
const mnV0 = await lab((id) => window.__stLab.getState().items.find((i) => i.instance_id === id)?.volume_mL ?? 0, mn.beaker);
await pourTo(mn.stock, mn.beaker, mnV0 + 5, 60);
await solve(mn.beaker);
console.log('  30-mn', JSON.stringify(await evidence(mn.beaker)));
await lab(([water, stock]) => {
  window.__stLab.setState((s) => ({
    items: s.items.map((it) => (it.instance_id === water || it.instance_id === stock)
      ? { ...it, x_mm: it.x_mm + 900 } : it),
  }));
}, [mn.water, mn.stock]);
await view(3.0, -40, 100);
await lab(() => window.__stLab.setState({ nearby: null, hoverId: null, selectedId: null }));
await drive(6);
await shot('30-permanganate.png');

if (errors.length) {
  console.log('\n[errors]');
  for (const e of errors.slice(0, 10)) console.log('  ' + e);
}
await browser.close();
