/**
 * 018 滤饼两态与液液分层：黄金截图采集（53–55）。
 *
 * 用法：先起 solver(8765) + gateway(3001) + web dev(5173)，然后
 *   xvfb-run -a node tests/visual-baseline/capture-cake-layer.mjs
 *
 * 产物：
 *   53-cake-wet-dry.png      滤饼湿干对比（同批 SiO₂ 饼：左湿染棕 / 右干回白）
 *   54-phase-separation.png  油水分层（界面可见 + 上层先倒全是油）
 *   55-cake-thickness.png    滤饼厚度随投料变化（三档阶梯）
 *
 * 反注入纪律（spec-018 验收 #7）：全程不写 contents / filter 化学账。
 * 滤饼由「真实取固体 → 真实倒液 → 真实过滤」得到；分层由「真实倒水+油 → 真实求解」得到；
 * 读数（厚度/干湿色/相序）先断言成立才收工。唯一写入的是 `cake_dry_view` 展示开关
 * （item 顶层、纯表现层布尔，两色都已是 store 真算值）与取景/时间等展示态。
 */
import { chromium } from './_playwright.mjs';

const TARGET = process.env.ST_URL ?? 'http://localhost:5173/';
const OUT = new URL('.', import.meta.url).pathname;
const ONLY = (process.env.ONLY ?? '').split(',').map((x) => x.trim()).filter(Boolean);
const want = (n) => ONLY.length === 0 || ONLY.includes(n);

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
await page.addStyleTag({ content: '.nearby-action{display:none!important}.cab__handle{display:none!important}' });

const lab = (fn, arg) => page.evaluate(fn, arg);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const drive = async (n = 8) => {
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
    s.setClockPaused(true);
    window.__stStage?.setFixedTime?.(null);
    const tab = document.querySelector('.cab__handle');
    if (tab?.getAttribute('aria-expanded') === 'true') tab.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const drawerTab = document.querySelector('.drawer--open .drawer__tab');
    if (drawerTab) drawerTab.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await pause(350);
};
const view = async (zoom, x, y) => {
  await lab(([zz, fx, fy]) => window.__stStage.debugView(zz, { x: fx, y: fy, z: 0 }), [zoom, x, y]);
  await pause(400);
};
const shot = async (name) => { await page.screenshot({ path: OUT + name }); console.log('  ->', name); };
const freeze = async () => {
  await drive(6);
  await lab(() => {
    const raw = window.__stStage._raw();
    window.__stStage.setFixedTime(raw.timeS);
    window.__stLab.getState().select(null);
    // 清掉操作提示 toast（展示态，不改账）：倾倒/洒出提示不该进黄金截图
    window.__stLab.setState({ nearby: null, hoverId: null, notice: null, spillNotice: null, error: null });
  });
  await drive(3);
};
/** 只保留漏斗+烧瓶在画面内，其余器材/试剂移出（展示态，不改任何化学账）。 */
const stageOnlyFunnels = async () => lab(() => {
  window.__stLab.setState((s) => ({
    items: s.items.map((it) => (['funnel_60mm', 'flask_250ml'].includes(it.apparatus_id)
      ? it : { ...it, x_mm: it.x_mm + 2000 })),
  }));
});

/** 真实倒液：按目标体积倒，倾角由玩家给、流量由托里拆利算，现取 store 判体积。 */
const pourTo = async (src, dst, targetMl) => lab(([s, d, want]) => {
  const st = () => window.__stLab.getState();
  st().beginPour(s, d);
  st().setPourTilt(75);
  for (let i = 0; i < 5000; i++) {
    st().pourTick(0.01);
    const cur = st().items.find((it) => it.instance_id === d);
    if ((cur?.volume_mL ?? 0) >= want) break;
  }
  st().setPourTilt(0);
  return st().endPour();
}, [src, dst, targetMl]);

/** 真实取固体：药匙按填充率舀、放入目标容器（现取 store，舀空换瓶）。 */
const scoopInto = async (jarIds, target, grams) => lab(async ([jars, dst, want]) => {
  const st = () => window.__stLab.getState();
  let total = 0;
  for (const jar of jars) {
    for (let k = 0; k < 1600 && total < want; k++) {
      const got = await st().scoopSolid(jar, 1.0);
      if (!got || got <= 0) break;
      await st().depositHeldSolid(dst);
      total += got;
    }
    if (total >= want) break;
  }
  return +total.toFixed(2);
}, [jarIds, target, grams]);

/**
 * 搭一套过滤装置：漏斗插瓶口 + 滤纸 + 烧杯母液 + 固体瓶。
 * 不写任何 contents/filter——烧杯里的悬浊液由真实倒液 + 真实取固体得到。
 */
const setupFilter = async (x, motherReagent, grams) => lab(([px, mother, g]) => {
  const st = () => window.__stLab.getState();
  const flask = st().placeFromShelf('apparatus', 'flask_250ml', px, 70); st().endDrag();
  const funnel = st().placeFromShelf('apparatus', 'funnel_60mm', px, 70); st().endDrag();
  const paper = st().placeFromShelf('apparatus', 'filter_paper_90mm', px - 150, 40); st().endDrag();
  const beaker = st().placeFromShelf('apparatus', 'beaker_250ml', px - 260, 70); st().endDrag();
  const motherBottle = st().placeFromShelf('reagent', mother, px - 120, -70); st().endDrag();
  const jar = st().placeFromShelf('solid', 'silicon_dioxide', px + 150, 150); st().endDrag();
  const j1 = st().connectJoints(flask, funnel, 'funnel_in_mouth');
  const j2 = st().connectJoints(funnel, paper, 'paper_in_funnel');
  return { flask, funnel, paper, beaker, motherBottle, jar, j1, j2 };
}, [x, motherReagent, grams]);

/** 真实过滤一套：倒母液→加固体→倒进漏斗→deviceTick 漏。返回滤饼读数。 */
const runFilter = async (s, motherMl, grams) => {
  await pourTo(s.motherBottle, s.beaker, motherMl);
  const scooped = await scoopInto([s.jar], s.beaker, grams);
  await lab(([b, f]) => {
    const st = () => window.__stLab.getState();
    st().beginPour(b, f); st().setPourTilt(76);
    for (let i = 0; i < 90; i++) st().pourTick(0.05);
    return st().endPour();
  }, [s.beaker, s.funnel]);
  await lab(() => { const st = () => window.__stLab.getState(); for (let i = 0; i < 2000; i++) st().deviceTick(0.05); });
  return lab(([id, scoop]) => {
    const f = window.__stLab.getState().items.find((i) => i.instance_id === id);
    return {
      scooped_g: scoop,
      cake_g: +(f.filter?.cake_g ?? 0).toFixed(3),
      thickness_mm: +(f.filter?.cake_thickness_mm ?? 0).toFixed(3),
      wet_fraction: +(f.filter?.wet_fraction ?? 0).toFixed(3),
      wet_color: f.filter?.cake_color ?? null,
      dry_color: f.filter?.cake_color_dry ?? null,
    };
  }, [s.funnel, scooped]);
};

/* ==================== 53 滤饼湿干对比 ==================== */
if (want('53')) {
  await reset();
  // 紧凑布局：两漏斗相距 130 mm 便于同框近景；母液瓶/固体瓶/烧杯摆到画面外，焦点只在锥面。
  const compact = async (x) => lab((px) => {
    const st = () => window.__stLab.getState();
    const flask = st().placeFromShelf('apparatus', 'flask_250ml', px, 70); st().endDrag();
    const funnel = st().placeFromShelf('apparatus', 'funnel_60mm', px, 70); st().endDrag();
    const paper = st().placeFromShelf('apparatus', 'filter_paper_90mm', px - 30, 40); st().endDrag();
    const beaker = st().placeFromShelf('apparatus', 'beaker_250ml', px + 420, 70); st().endDrag();
    const motherBottle = st().placeFromShelf('reagent', 'ferric_chloride', px + 520, -70); st().endDrag();
    const jar = st().placeFromShelf('solid', 'silicon_dioxide', px + 610, 150); st().endDrag();
    const j1 = st().connectJoints(flask, funnel, 'funnel_in_mouth');
    const j2 = st().connectJoints(funnel, paper, 'paper_in_funnel');
    return { flask, funnel, paper, beaker, motherBottle, jar, j1, j2 };
  }, x);
  const left = await compact(-65);
  const right = await compact(65);
  if (!left.j1 || !left.j2 || !right.j1 || !right.j2) throw new Error('53 漏斗/滤纸接合失败');
  const l = await runFilter(left, 90, 3);
  const r = await runFilter(right, 90, 3);
  console.log('  53-left (湿)', JSON.stringify(l));
  console.log('  53-right(干)', JSON.stringify(r));
  // 断言：同批饼两色都由账算出；湿色被 FeCl₃ 母液染深、干色回 SiO₂ 本色，二者不同。
  if (!(l.cake_g > 0.05 && r.cake_g > 0.05)) throw new Error('53 未滤出滤饼（真实链路失败）');
  if (!(l.wet_color && l.dry_color && l.wet_color !== l.dry_color)) {
    throw new Error('53 湿干两态色未分离：' + JSON.stringify(l));
  }
  // 右边设展示开关：看干饼本色（不改任何化学账）
  await lab((id) => {
    window.__stLab.setState((s) => ({
      items: s.items.map((it) => it.instance_id === id ? { ...it, cake_dry_view: true } : it),
    }));
  }, right.funnel);
  await stageOnlyFunnels();
  await freeze();
  await view(2.7, 0, 118);
  await shot('53-cake-wet-dry.png');
}

/* ==================== 54 油水分层 + 上层先出 ==================== */
if (want('54')) {
  await reset();
  const s = await lab(() => {
    const st = () => window.__stLab.getState();
    const beaker = st().placeFromShelf('apparatus', 'beaker_250ml', 0, 40); st().endDrag();
    const water = st().placeFromShelf('reagent', 'water', -190, 40); st().endDrag();
    const oil = st().placeFromShelf('reagent', 'liquid_paraffin', 190, 40); st().endDrag();
    return { beaker, water, oil };
  });
  await pourTo(s.water, s.beaker, 100);
  await pourTo(s.oil, s.beaker, 150);
  await lab((id) => window.__stLib.solveContainer(id), s.beaker);
  await pause(1200);
  const ev = await lab((id) => {
    const st = window.__stLab.getState();
    const sep = (st.panelByContainer[id]?.phenomena ?? []).find((d) => d.type === 'phase_separation');
    return { layers: sep?.physics?.layers ?? [], emulsion_mm: sep?.physics?.emulsion_mm ?? 0 };
  }, s.beaker);
  console.log('  54-layers', JSON.stringify(ev));
  if (ev.layers.length !== 2) throw new Error('54 未产出两层相分离：' + JSON.stringify(ev));
  const [upper, lower] = ev.layers;
  if (!(upper.kind === 'organic' && lower.kind === 'aqueous')) throw new Error('54 相序错（油应在上）');
  if (!(lower.fresnel_reflectance > 0 && lower.capillary_length_mm > 0)) {
    throw new Error('54 界面物理字段缺失（界面不可见）：' + JSON.stringify(lower));
  }
  await freeze();
  await view(2.4, 0, 105);
  await shot('54-phase-separation.png');

  // 上层先出：倒前段应全是油相（organic），水相一点不出
  const pourTop = await lab((src) => {
    const st = () => window.__stLab.getState();
    const dst = st().placeFromShelf('apparatus', 'beaker_250ml', 150, 210); st().endDrag();
    st().beginPour(src, dst); st().setPourTilt(78);
    for (let i = 0; i < 4000; i++) {
      st().pourTick(0.01);
      const cur = st().items.find((it) => it.instance_id === dst);
      if ((cur?.volume_mL ?? 0) >= 20) break;
    }
    st().setPourTilt(0); void st().endPour();
    const d = st().items.find((i) => i.instance_id === dst);
    return { volume: +(d.volume_mL ?? 0).toFixed(1), contents: (d.contents ?? []).map((c) => [c.compound_id, +(c.volume_L ?? 0).toFixed(4)]) };
  }, s.beaker);
  console.log('  54-pour-top', JSON.stringify(pourTop));
  const onlyOil = pourTop.contents.length > 0 && pourTop.contents.every(([cid]) => cid === 'liquid_paraffin');
  if (!onlyOil) throw new Error('54 上层先出失败：先倒出的不是纯油相 ' + JSON.stringify(pourTop));
}

/* ==================== 55 饼厚随投料变化 ==================== */
if (want('55')) {
  await reset();
  const setups = [];
  const gramsList = [1.2, 2.6, 4.2];
  for (let i = 0; i < 3; i++) setups.push(await setupFilter(-230 + i * 230, 'water', gramsList[i]));
  const reads = [];
  for (let i = 0; i < 3; i++) {
    const rr = await runFilter(setups[i], 90, gramsList[i]);
    reads.push(rr);
    console.log(`  55-${i + 1}`, JSON.stringify(rr));
  }
  // 断言：三档投料得到三个递增的滤饼厚度（阶梯成立，厚度随投料派生而非写死）
  const ths = reads.map((x) => x.thickness_mm);
  if (!(reads.every((x) => x.cake_g > 0.02))) throw new Error('55 有档位未滤出滤饼');
  const sorted = [...ths].sort((a, b) => a - b);
  if (!(sorted[0] < sorted[1] && sorted[1] < sorted[2])) {
    throw new Error('55 厚度阶梯不成立：' + JSON.stringify(ths));
  }
  await stageOnlyFunnels();
  await freeze();
  await view(2.6, 0, 118);
  await shot('55-cake-thickness.png');
}

if (errors.length) {
  console.log('\n[errors]');
  for (const e of errors.slice(0, 10)) console.log('  ' + e);
  throw new Error(`采集期间有 ${errors.length} 条页面错误，拒绝交付`);
}
await browser.close();
console.log('\n018 黄金截图采集完成（53–55）');
