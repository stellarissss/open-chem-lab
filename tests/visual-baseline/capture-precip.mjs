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
// 就近交互浮标（倾倒/接合/点火）是**按器材距离**出现的，不是按指针：
// 漏斗插在锥形瓶上时它必然挂着，挡住锥斗与饼。取证的是器材与环境，不是 HUD，故隐藏。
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

/**
 * 按体积倒（体积才是可复现的量；tick 数受瓶内液面/倾角影响，不可复用）。
 *
 * 每拍先小步试探当前流量（mL/s），再按剩余量反解步长——这是「手收着倒」的操作模型，
 * 不是给化学预设配比：倒多少仍由托里拆利流速积分产生，只是把最后一滴收住。
 * 倾角取 70°（玻璃瓶实际手感），93° 那种猛倒在一拍内会冲过 3–4 mL，配比就飘了。
 */
const pourTo = async (src, dst, targetMl, tilt0 = 70) => {
  await lab(async ([sId, dId, tgt, tl]) => {
    const g = () => window.__stLab.getState();
    const vol = () => g().items.find((i) => i.instance_id === dId)?.volume_mL ?? 0;
    g().beginPour(sId, dId);
    let tilt = tl;
    g().setPourTilt(tilt);
    let flow = 0; // mL/s，上一拍实测回标；每拍用实际转移量更新，自动跟住液位下降
    let guard = 0;
    while (guard++ < 3000) {
      const remain = tgt - vol();
      if (remain <= 0.02) break;
      const before = vol();
      // 未知流量时先探 10 ms；已知则按剩余量反解，单拍上限 100 ms（integratePour 的硬上限）
      const dt = flow > 0 ? Math.min(0.1, Math.max(0.001, (remain - 0.005) / flow)) : 0.01;
      g().pourTick(dt);
      const moved = vol() - before;
      if (moved <= 1e-4) {
        // 液位降下去后同样倾角倒不出来了——真实操作是把瓶口再抬一点，不是摇一摇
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
  await new Promise((r) => setTimeout(r, 500));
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
await page.mouse.move(1520, 230);
await page.waitForTimeout(200);
await lab(() => window.__stLab.setState({ nearby: null, hoverId: null }));
await drive(3);
await shot('20-precipitate-settled.png');
await lab(() => window.__stStage.setFixedTime(null));

/* ---------------- 21 滤饼：真实重力过滤，按模拟时间快进（不调慢、不造假） ---------------- */
await reset();
const cakeSetup = await lab(async () => {
  const g = window.__stLab.getState;
  const flask = g().placeFromShelf('apparatus', 'flask_250ml', 30, 60); g().endDrag();
  const funnel = g().placeFromShelf('apparatus', 'funnel_60mm', 30, 60); g().endDrag();
  const paper = g().placeFromShelf('apparatus', 'filter_paper_90mm', -320, 40); g().endDrag();
  const beaker = g().placeFromShelf('apparatus', 'beaker_250ml', -430, 60); g().endDrag();
  const ag = g().placeFromShelf('reagent', 'ferric_chloride', -430, 240); g().endDrag();
  const na = g().placeFromShelf('reagent', 'naoh', -240, 240); g().endDrag();
  const j1 = g().connectJoints(flask, funnel, 'funnel_in_mouth');
  const j2 = g().connectJoints(funnel, paper, 'paper_in_funnel');
  return { flask, funnel, paper, beaker, ag, na, j1, j2 };
});
// 真实配液：FeCl3 + 过量 NaOH → 红褐色 Fe(OH)3 悬浊液（与 19/20 同一反应）
const cakeMix = await lab(async ([beaker, ag, na]) => {
  const g = () => window.__stLab.getState();
  if (!ag || !na) return { error: 'reagents missing' };
  // 45 mL 0.1 M FeCl3（4.5 mmol）+ 135 mL 0.1 M NaOH（13.5 mmol，3 当量）
  g().beginPour(ag, beaker); g().setPourTilt(93);
  for (let i = 0; i < 600 && (g().items.find((x) => x.instance_id === beaker)?.volume_mL ?? 0) < 45; i++) g().pourTick(0.05);
  await g().endPour(); await new Promise((r) => setTimeout(r, 700));
  g().beginPour(na, beaker); g().setPourTilt(93);
  for (let i = 0; i < 900 && (g().items.find((x) => x.instance_id === beaker)?.volume_mL ?? 0) < 180; i++) g().pourTick(0.05);
  await g().endPour(); await new Promise((r) => setTimeout(r, 1200));
  const b = g().items.find((i) => i.instance_id === beaker);
  return { volume_mL: +(b?.volume_mL ?? 0).toFixed(1),
    precip_mmol: +((b?.precipitates ?? []).reduce((s, p) => s + p.mol, 0) * 1000).toFixed(2) };
}, [cakeSetup.beaker, cakeSetup.ag, cakeSetup.na]);
console.log('  21-mix', JSON.stringify(cakeMix));

// 分三轮倒：漏斗一次只装 60 mL；每轮倒满后快进 3 h（Ruth 按真实比阻积分）。
// 漏斗一次只装 ~54 mL：先倒 12 mL 悬浊液（液面只到锥斗一半），快进 6 h 让它滤下去。
// 留一半锥壁露出液面——滤饼是贴在滤纸上的锥面薄膜，液面以上才看得见它。
await pourTo(cakeSetup.beaker, cakeSetup.funnel, 12);
const cakeRun = await lab(async ([funnel]) => {
  const g = () => window.__stLab.getState();
  // 6 h / 0.25 s = 86400 拍；快进的是**模拟时间**，不是过滤速度
  for (let i = 0; i < 86400; i++) g().filterTick(0.25);
  const f = g().items.find((i) => i.instance_id === funnel);
  return {
    cake_g: +(f.filter?.cake_g ?? 0).toFixed(3),
    cake_color: f.filter?.cake_color ?? null,
    precipitate_g: +(f.filter?.precipitate_g ?? 0).toFixed(3),
    filtrate_mL: Math.round(f.filter?.filtrate_mL ?? 0),
    holdUp_mL: +(f.filter?.holdUp_mL ?? 0).toFixed(2),
    left_in_funnel_mL: +f.volume_mL.toFixed(1),
  };
}, [cakeSetup.funnel]);
console.log('  21-cake', JSON.stringify(cakeRun));
await lab(([beaker, funnel]) => {
  const g = () => window.__stLab.getState();
  const f = g().items.find((i) => i.instance_id === funnel);
  window.__stLab.setState((s) => ({ items: s.items.map((it) => it.instance_id === beaker
    ? { ...it, x_mm: f.x_mm - 240, z_mm: f.z_mm + 40 } : it) }));
}, [cakeSetup.beaker, cakeSetup.funnel]);
await drive(6);
await lab(() => {
  const raw = window.__stStage._raw();
  window.__stStage.setFixedTime(raw.timeS);
  window.__stLab.getState().select(null);
});
await view(3.0, 30, 150);
await page.mouse.move(1520, 230);
await page.waitForTimeout(280);
await lab(() => { window.__stLab.setState({ nearby: null, hoverId: null }); });
await drive(3);
await shot('21-filter-cake.png');
await lab(() => window.__stStage.setFixedTime(null));

/* ---------------- 22/23 铝的两性：酸侧成胶、碱侧全溶 ---------------- */
await reset();
const alRun = await lab(async () => {
  const g = () => window.__stLab.getState();
  const beaker = g().placeFromShelf('apparatus', 'beaker_250ml', -40, 40);
  const al = g().placeFromShelf('reagent', 'aluminium_chloride', 150, -80);
  const na = g().placeFromShelf('reagent', 'naoh', 220, 40);
  await new Promise((r) => setTimeout(r, 400));
  return { beaker, al, na };
});
// 18 mL 0.1 M AlCl3（1.8 mmol）+ 54 mL NaOH（5.4 mmol，恰好 1:3）
await pourTo(alRun.al, alRun.beaker, 18);
await pourTo(alRun.na, alRun.beaker, 72);
await page.waitForTimeout(1400);
const alMix = await lab(([beaker]) => {
  const g = () => window.__stLab.getState();
  const b = g().items.find((i) => i.instance_id === beaker);
  return { beaker, volume_mL: +(b?.volume_mL ?? 0).toFixed(1),
    contents: (b?.contents ?? []).map((c) => `${c.compound_id} ${(c.concentration_mol_L * c.volume_L * 1000).toFixed(2)} mmol`),
    precipitates: (b?.precipitates ?? []).map((p) => `${p.phase_name} ${(p.mol * 1000).toFixed(3)} mmol`),
    ph: +(g().panelByContainer[beaker]?.ph ?? -1).toFixed(2) };
}, [alRun.beaker]);
console.log('  22-al-gel', JSON.stringify(alMix));
await lab(() => window.__stLab.getState().select(null));
await page.mouse.move(1520, 230);
await page.waitForTimeout(240);
await lab(() => window.__stLab.setState({ nearby: null, hoverId: null }));
await drive(4);
await view(2.35, -40, 100);
await shot('22-aluminium-gel.png');

// 再加过量碱：Al(OH)3 + OH- = Al(OH)4-，胶体全溶（同一只杯子，同一条平衡）
await pourTo(alRun.na, alRun.beaker, 120);
await page.waitForTimeout(1600);
const alClear = await lab(([beaker]) => {
  const g = () => window.__stLab.getState();
  const b = g().items.find((i) => i.instance_id === beaker);
  return { volume_mL: +(b?.volume_mL ?? 0).toFixed(1),
    contents: (b?.contents ?? []).map((c) => `${c.compound_id} ${(c.concentration_mol_L * c.volume_L * 1000).toFixed(2)} mmol`),
    precipitates: (b?.precipitates ?? []).map((p) => `${p.phase_name} ${(p.mol * 1000).toFixed(3)} mmol`),
    ph: +(g().panelByContainer[beaker]?.ph ?? -1).toFixed(2) };
}, [alRun.beaker]);
console.log('  23-al-clear', JSON.stringify(alClear));
await drive(4);
await lab(() => window.__stLab.getState().select(null));
await page.mouse.move(1520, 230);
await page.waitForTimeout(200);
await lab(() => window.__stLab.setState({ nearby: null, hoverId: null }));
await drive(3);
await shot('23-aluminium-dissolved.png');

/* ---------------- 24/25 AgCl 光敏：同一杯，新鲜 vs 见光 30 min ---------------- */
await reset();
const agRun = await lab(async () => {
  const g = () => window.__stLab.getState();
  const beaker = g().placeFromShelf('apparatus', 'beaker_250ml', -40, 40);
  const agno3 = g().placeFromShelf('reagent', 'silver_nitrate', 160, -90);
  // 氯源用 0.1 M HCl：NaCl 是固体试剂、不在试剂架上（placeFromShelf 会静默返回 null）
  const hcl = g().placeFromShelf('reagent', 'hcl', 230, 60);
  await new Promise((r) => setTimeout(r, 400));
  return { beaker, agno3, hcl };
});
// 20 mL AgNO3（2 mmol）+ 20 mL HCl（2 mmol）→ 2 mmol AgCl 乳白
await pourTo(agRun.agno3, agRun.beaker, 20);
await pourTo(agRun.hcl, agRun.beaker, 40);
await page.waitForTimeout(1400);
const agMix = await lab(([beaker]) => {
  const g = () => window.__stLab.getState();
  const b = g().items.find((i) => i.instance_id === beaker);
  return { beaker, volume_mL: +(b?.volume_mL ?? 0).toFixed(1),
    precipitates: (b?.precipitates ?? []).map((p) => `${p.phase_name} ${(p.mol * 1000).toFixed(3)} mmol ${p.color}`) };
}, [agRun.beaker]);
console.log('  24-agcl-fresh', JSON.stringify(agMix));
await drive(6);
await lab(() => window.__stLab.getState().select(null));
await view(2.35, -40, 100);
await page.mouse.move(1520, 230);
await page.waitForTimeout(240);
await lab(() => window.__stLab.setState({ nearby: null, hoverId: null }));
await drive(4);
await shot('24-silver-chloride-fresh.png');

// 见光 30 min：只改陈化时钟，颜色由卡上的光敏参数（t50 = 900 s）一阶趋近灰紫
await lab((id) => {
  window.__stLab.setState((s) => ({ items: s.items.map((it) => it.instance_id === id
    ? { ...it, precipitates: (it.precipitates ?? []).map((p) => ({ ...p, age_s: 1800 })) } : it) }));
}, agRun.beaker);
await page.waitForTimeout(700);
await drive(4);
await lab(() => window.__stLab.getState().select(null));
await page.mouse.move(1520, 230);
await page.waitForTimeout(200);
await lab(() => window.__stLab.setState({ nearby: null, hoverId: null }));
await drive(3);
const aged = await lab((id) => {
  const b = window.__stLab.getState().items.find((i) => i.instance_id === id);
  return (b?.precipitates ?? []).map((p) => `${p.phase_name} ${(p.mol * 1000).toFixed(3)} mmol ${p.color}`);
}, agRun.beaker);
console.log('  25-agcl-aged', JSON.stringify(aged));
await shot('25-silver-chloride-aged.png');

console.log('errors', errors.length ? errors.slice(0, 8).join(' | ') : 'none');
await browser.close();
