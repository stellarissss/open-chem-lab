/**
 * 019 通用热浴 / 干燥恒重 / 灼烧分解：黄金截图采集（60–63）。
 *
 * 用法：先起 solver(8765) + gateway(3001) + web dev(5173)，然后
 *   xvfb-run -a node tests/visual-baseline/capture-thermal-bath.mjs
 *
 * 产物：
 *   60-thermal-baths.png         水浴/油浴/沙浴同框，浴温与杯温按物性派生分化
 *   61-drying-constant-weight.png 泥三角灼烧坩埚 → 干燥器 → 0.5 mg 分析天平恒重
 *   62-muffle-decomposition.png  马弗炉膛内 CaCO₃ 热分解（失重 + CO₂ 进顶空）
 *   63-apparatus-suite.png       019 新增 9 件器材全家福
 *
 * 反注入纪律：全程不写 contents / solids / dry_state / decomposition / temperature_K
 * 等化学与热账字段。所有状态由 placeFromShelf / dragTo / endDrag / pourTo /
 * scoopSolid / depositHeldSolid / toggleHeat / weighSample / placeInDesiccator /
 * toggleDesiccatorLid / loadFurnace / toggleFurnaceDoor / cycleCrucibleLid /
 * tickHeat / deviceTick 真实链路产生；只写展示态（取景、时间定格、
 * 隐藏浮标、把辅助瓶移出画面）。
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
await page.waitForFunction(() => Boolean(window.__stLab?.getState().physicsConstants), { timeout: 20000 });
await page.addStyleTag({ content: '.nearby-action,.cab__handle,.hud-hint{display:none!important}' });

const lab = (fn, arg) => page.evaluate(fn, arg);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const drive = async (n = 6) => {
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
    window.__stLab.setState({ nearby: null, hoverId: null, notice: null, spillNotice: null, error: null });
  });
  await drive(3);
};
/** 纯展示摆位：把辅助器材移出取景，不改任何化学账。 */
const hideAux = async (ids) => lab((list) => {
  window.__stLab.setState((s) => ({
    items: s.items.map((it) => list.includes(it.instance_id) ? { ...it, x_mm: it.x_mm + 2500 } : it),
  }));
}, ids);

/** 出库后显式拖到指定坐标（placeFromShelf 的自动找位会覆盖入参）。 */
const place = async (type, id, x, z) => lab(([t, key, px, pz]) => {
  const st = () => window.__stLab.getState();
  const iid = st().placeFromShelf(t, key, px, pz);
  st().endDrag();
  if (iid) {
    st().startDrag(iid);
    st().dragTo(px, pz);
    st().endDrag();
  }
  return iid;
}, [type, id, x, z]);

/** 真实移动：起拖 → 落点 → 松手（坐浴/上托盘/入炉均由位置关系建立）。 */
const moveTo = async (itemId, x, z) => lab(([id, px, pz]) => {
  const st = () => window.__stLab.getState();
  st().startDrag(id);
  st().dragTo(px, pz);
  st().endDrag();
}, [itemId, x, z]);

const pourTo = async (src, dst, targetMl) => lab(([s, d, wantMl]) => {
  const st = () => window.__stLab.getState();
  st().beginPour(s, d);
  st().setPourTilt(75);
  for (let i = 0; i < 5000; i++) {
    st().pourTick(0.01);
    const cur = st().items.find((it) => it.instance_id === d);
    if ((cur?.volume_mL ?? 0) >= wantMl) break;
  }
  st().setPourTilt(0);
  return st().endPour();
}, [src, dst, targetMl]);

const scoopInto = async (jarIds, target, grams) => lab(async ([jars, dst, wantG]) => {
  const st = () => window.__stLab.getState();
  let total = 0;
  for (const jar of jars) {
    for (let k = 0; k < 1600 && total < wantG; k++) {
      const got = await st().scoopSolid(jar, 1.0);
      if (!got || got <= 0) break;
      await st().depositHeldSolid(dst);
      total += got;
    }
    if (total >= wantG) break;
  }
  return +total.toFixed(4);
}, [jarIds, target, grams]);

/** 显式推进热账 + 装置账（clockPaused 下时间只由脚本给，可复现）。 */
const heatSteps = async (_pairs, steps, dtS) => {
  for (let i = 0; i < steps; i++) {
    await lab((dt) => window.__stLab.getState().tickHeat(dt), dtS);
    await lab((dt) => window.__stLab.getState().deviceTick(dt), dtS);
  }
};
const tickOnly = (steps, dtS) => lab(([n, dt]) => {
  for (let i = 0; i < n; i++) window.__stLab.getState().deviceTick(dt);
}, [steps, dtS]);

const stateOf = (id) => lab((iid) => {
  const it = window.__stLab.getState().items.find((x) => x.instance_id === iid);
  if (!it) return null;
  return {
    id: it.instance_id, T: it.temperature_K, furnaceT: it.furnace_temperature_K,
    bath_of: it.bath_of?.bath_id, furnace_of: it.furnace_of?.furnace_id,
    dry: it.dry_state, decomposition: it.decomposition,
    solids: it.solids, volume_mL: it.volume_mL, status: it.status,
    reading_g: window.__stLab.getState().apparatus.length ? null : null,
  };
}, id);

/* ==================== 60 通用热浴：水浴 / 油浴 / 沙浴蜕变 ==================== */
if (want('60')) {
  await reset();
  const baths = [
    { id: 'water_bath', x: -370 },
    { id: 'oil_bath', x: 0 },
    { id: 'sand_bath', x: 370 },
  ];
  const aux = [];
  const vessels = [];
  for (const b of baths) {
    const bath = await place('apparatus', b.id, b.x, 40);
    const beaker = await place('apparatus', 'beaker_250ml', b.x, 40);
    // 倒水用的是真实试剂瓶，摆在浴的左后方
    const bottle = await place('reagent', 'water', b.x - 165, -110);
    await pourTo(bottle, beaker, 100);
    await moveTo(beaker, b.x, 40); // 坐进浴口并建立 bath_of
    await lab((id) => window.__stLab.getState().toggleHeat(id, id), bath);
    aux.push(bottle);
    vessels.push({ bath, beaker });
  }
  await heatSteps(vessels.map((v) => [v.bath, v.bath]), 30, 30);
  const snap = await lab((vs) => vs.map((v) => {
    const it = (id) => window.__stLab.getState().items.find((x) => x.instance_id === id);
    return { bath: +(it(v.bath).temperature_K - 273.15).toFixed(2),
      cup: +(it(v.beaker).temperature_K - 273.15).toFixed(2),
      bath_of: it(v.beaker).bath_of?.bath_id === v.bath };
  }), vessels);
  console.log('  60 三浴读数(°C)', JSON.stringify(snap));
  if (!snap.every((s) => s.bath_of)) throw new Error('60 坐浴关系未建立');
  if (!(snap[0].bath < snap[1].bath || snap[1].bath < snap[2].bath)) throw new Error('60 浴温未按物性分化');
  if (!(new Set(snap.map((s) => s.cup.toFixed(2))).size >= 2)) throw new Error('60 杯温未分化');
  await hideAux(aux);
  await freeze();
  await view(1.55, 0, 75);
  await shot('60-thermal-baths.png');
}

/* ==================== 61 干燥与恒重：沙浴烘干 → 干燥器 → 0.5 mg 分析天平 ==================== */
if (want('61')) {
  await reset();
  const sand = await place('apparatus', 'sand_bath', -320, 70);
  const crucible = await place('apparatus', 'crucible', -320, 70);
  const triangle = await place('apparatus', 'clay_triangle', -510, -110);
  const balance = await place('apparatus', 'analytical_balance', 60, 70);
  const desiccator = await place('apparatus', 'desiccator', 360, 70);
  const jar = await place('solid', 'copper_sulfate_pentahydrate', -480, -230);
  const scooped = await scoopInto([jar], crucible, 3.0);
  const initWater = (await stateOf(crucible)).dry?.removable_water_g ?? 0;
  // 干燥时坩埚盖留缝（open → ajar），水汽才能排出
  await lab((c) => window.__stLab.getState().cycleCrucibleLid(c), crucible);
  // 沙浴温和烘干（瓷坩埚热震差，300 W 明火直烧会在 1 s 内跨过 120 K 上限开裂）
  await lab((s) => window.__stLab.getState().toggleHeat(s, s), sand);
  await heatSteps([[sand, sand]], 48, 20);
  const hot = await stateOf(crucible);
  console.log('  61 沙浴烘干', JSON.stringify({ scooped, T: hot.T, water0: initWater, water: hot.dry?.removable_water_g, status: hot.status }));
  if (!(scooped > 0.5 && hot.dry)) throw new Error('61 干燥账未建立（真实取固体失败）');
  if (!(hot.dry.removable_water_g < initWater - 0.05 && hot.T > 310)) throw new Error('61 沙浴未带来失水');
  // 断电冷却；盖合（ajar → closed），移入干燥器多孔瓷板上冷却并滑合磨口盖
  await lab((s) => window.__stLab.getState().toggleHeat(s, s), sand);
  await heatSteps([], 40, 20);
  await lab((c) => window.__stLab.getState().cycleCrucibleLid(c), crucible);
  await lab(([c, d]) => window.__stLab.getState().placeInDesiccator(c, d), [crucible, desiccator]);
  await lab((d) => window.__stLab.getState().toggleDesiccatorLid(d), desiccator);
  await tickOnly(4, 10);
  const inDes = await stateOf(crucible);
  const desLid = await lab((d) => {
    const it = window.__stLab.getState().items.find((x) => x.instance_id === d);
    return { lid_open: it?.desiccator_lid_open, gap: it?.crucible_lid_gap_mm };
  }, desiccator);
  console.log('  61 干燥器冷却', JSON.stringify({ in_desiccator: inDes.dry?.in_desiccator, lid_closed: desLid.lid_open === false }));
  if (!inDes.dry?.in_desiccator) throw new Error('61 坩埚未进入干燥器');
  if (desLid.lid_open !== false) throw new Error('61 干燥器滑盖未滑合');
  // 滑开盖取出，移上分析天平盘称量；取后把磨口盖滑合复原
  await lab((d) => window.__stLab.getState().toggleDesiccatorLid(d), desiccator);
  await moveTo(crucible, 60, 70);
  await lab((d) => window.__stLab.getState().toggleDesiccatorLid(d), desiccator);
  // 称量前关防风罩（真实操作：抑制热对流漂移，读数与屏幕一致）
  await lab((b) => {
    const st = window.__stLab.getState();
    if (st.items.find((i) => i.instance_id === b)?.draft_shield_open) st.toggleDraftShield(b);
  }, balance);
  const w1 = await lab(([c, b]) => window.__stLab.getState().weighSample(c, b), [crucible, balance]);
  await tickOnly(20, 10);
  const w2 = await lab(([c, b]) => window.__stLab.getState().weighSample(c, b), [crucible, balance]);
  const st61 = await stateOf(crucible);
  console.log('  61 称量', JSON.stringify({ w1, w2, weighings: st61.dry?.weighings_g, cw: st61.dry?.constant_weight }));
  if (!(w1 !== null && w2 !== null && st61.dry?.weighings_g.length >= 2)) throw new Error('61 分析天平称量未入账');
  await hideAux([jar]);
  await freeze();
  await view(1.42, 20, 145);
  await shot('61-drying-constant-weight.png');
  void triangle;
}

/* ==================== 62 马弗炉灼烧分解：CaCO₃ → CaO + CO₂ ==================== */
if (want('62')) {
  await reset();
  const furnace = await place('apparatus', 'muffle_furnace', 0, 70);
  const crucible = await place('apparatus', 'crucible', 0, -160);
  const jar = await place('solid', 'calcium_carbonate', -380, -100);
  const scooped = await scoopInto([jar], crucible, 4.0);
  // 冷炉装样（真实顺序：先装炉，再通电升温，避免冷坩埚骤入红热炉膛热震）
  await lab(([c, f]) => window.__stLab.getState().loadFurnace(c, f), [crucible, furnace]);
  // 装样自动开炉门；灼烧必须关门保温（炉门散热进能量账），盖留缝排 CO₂
  await lab((f) => window.__stLab.getState().toggleFurnaceDoor(f), furnace);
  await lab((c) => window.__stLab.getState().cycleCrucibleLid(c), crucible);
  await lab((f) => window.__stLab.getState().toggleHeat(f, f), furnace);
  // 程序升温 10 s/拍：瓷坩埚热震上限 120 K，单拍辐射升温须低于该上限
  await heatSteps([[furnace, furnace]], 900, 10);
  // 出炉：开铰链门可见炉膛、硅碳棒与炉内坩埚
  await lab((f) => window.__stLab.getState().toggleFurnaceDoor(f), furnace);
  const st62 = await stateOf(crucible);
  const fn62 = await stateOf(furnace);
  console.log('  62 分解', JSON.stringify({ scooped, crucible_C: +(st62.T - 273.15).toFixed(1), furnace_C: +(fn62.furnaceT - 273.15).toFixed(1),
    extent_mol: st62.decomposition?.extent_mol, gas_co2_mol: st62.decomposition?.gas_co2_mol,
    solids: st62.solids, status: st62.status }));
  if (!(scooped > 0.5 && st62.decomposition)) throw new Error('62 热分解账未建立（CaCO₃ 未进固体架或舀取失败）');
  if (!(st62.decomposition.extent_mol > 1e-5 && st62.decomposition.gas_co2_mol > 1e-5)) {
    throw new Error('62 高温灼烧未发生分解');
  }
  if (!(fn62.furnaceT > 1173.15)) throw new Error('62 炉温未达到灼烧区间');
  await hideAux([jar]);
  await freeze();
  await view(1.6, 0, 135);
  await shot('62-muffle-decomposition.png');
}

/* ==================== 63 019 新增器材全家福 ==================== */
if (want('63')) {
  await reset();
  // 一字排开（总宽 1486 mm < 台面 1520 mm），2.5D 正立面无任何前后遮挡
  const layout = [
    ['clay_triangle', -698, 40], ['crucible', -615, 40],
    ['water_bath', -487, 40], ['oil_bath', -289, 40], ['sand_bath', -86, 40],
    ['desiccator', 127, 40], ['analytical_balance', 355, 40], ['muffle_furnace', 613, 40],
  ];
  const ids = [];
  for (const [id, x, z] of layout) {
    const iid = await place('apparatus', id, x, z);
    if (!iid) throw new Error('63 出库失败：' + id);
    ids.push(iid);
  }
  // 坩埚钳 280 mm 长，横卧在前排（正立面不遮后排器身），9 件全入画
  const tongsId = await place('apparatus', 'crucible_tongs', -300, 280);
  if (!tongsId) throw new Error('63 出库失败：crucible_tongs');
  ids.push(tongsId);
  const detail = await lab((list) => list.map((id) => {
    const it = window.__stLab.getState().items.find((x) => x.instance_id === id);
    return { id, ap: it?.apparatus_id, x: it?.x_mm, z: it?.z_mm, status: it?.status };
  }), ids);
  console.log('  63 落位', JSON.stringify(detail));
  const intact = detail.every((d) => d.status !== 'broken');
  if (!intact) throw new Error('63 新增器材未全部完好落位');
  await freeze();
  await view(1.02, 0, 155);
  await shot('63-apparatus-suite.png');
}

if (errors.length) throw new Error('页面报错：\n' + errors.join('\n'));
console.log('[capture-thermal-bath] 完成');
await browser.close();
