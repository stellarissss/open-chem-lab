/**
 * 017 氧化还原电对：黄金截图采集（56–58）。
 *
 * 用法：先起 solver + gateway + web dev，然后
 *   xvfb-run -a node tests/visual-baseline/capture-redox.mjs
 * 产物：
 *   56-permanganate-fade.png  高锰酸钾紫褪色（KMnO₄ 稀释液 vs 加 FeCl₂ 后）
 *   57-iodine-brown.png       I₂ 棕黄（KI 空白 vs FeCl₃ + KI）
 *   58-fe-redox.png           Fe³⁺ 黄棕 ↔ Fe²⁺ 淡绿（FeCl₃ 稀释 vs +抗坏血酸）
 *   59-redox-panel.png        物种面板·氧化还原区块（选中反应杯 + 读数抽屉，电势尺/方向/限度）
 *
 * 017 起氧化还原是**瞬时平衡**（Nernst 条件电势 + 电子/质子守恒），没有实验时间轴：
 * 每杯只倒一次真实体积、触发一次真实求解，颜色全部由溶液物种浓度经谱表 × 光程算出。
 * 对照杯与反应杯同体积、同取景，只差最后加的那一瓶；脚本不注入任何终态读数。
 */
import { chromium } from './_playwright.mjs';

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
// 采集取景隐藏「柜 N 件」拉手（P2：不让 HUD 拉手入镜；不改状态）
await page.addStyleTag({ content: '.nearby-action{display:none!important}.cab__handle{display:none!important}' });

const lab = (fn, arg) => page.evaluate(fn, arg);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

const reset = async () => {
  await lab(() => {
    const s = window.__stLab.getState();
    if (s.mode === 'pouring') s.endPour();
    s.clearBench();
    window.__stStage?.setFixedTime?.(null);
    const tab = document.querySelector('.cab__handle');
    if (tab?.getAttribute('aria-expanded') === 'true') tab.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    // 读数抽屉也要收（59 打开过）：否则下一枪的取景会带上面板
    const drawerTab = document.querySelector('.drawer--open .drawer__tab');
    if (drawerTab) drawerTab.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await pause(400);
};

const view = async (zoom, x, y) => {
  await lab(([zz, fx, fy]) => window.__stStage.debugView(zz, { x: fx, y: fy, z: 0 }), [zoom, x, y]);
  await pause(400);
};
const shot = async (name) => { await page.screenshot({ path: OUT + name }); console.log('  ->', name); };
const drive = async (n = 8) => {
  await page.evaluate((k) => new Promise((res) => {
    let i = 0;
    const tick = () => { if (++i >= k) res(); else requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }), n);
};

/** 按体积倒到目标量（体积可复现；倾角 70° 收住最后一滴，不一次冲过配比）。 */
const pourTo = async (src, dst, targetMl, tilt0 = 70) => {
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
  await pause(420);
};

/** 触发求解（配比完成后必须显式重解，否则读数与颜色停在投料那一刻）。 */
const solve = async (id) => {
  await lab((cid) => window.__stLib.solveContainer(cid), id);
  await pause(1100);
};

const evidence = async (id) => lab((cid) => {
  const st = window.__stLab.getState();
  const rc = st.panelByContainer[cid]?.phenomena?.find?.((d) => d.type === 'liquid_change')?.physics ?? null;
  const sp = st.speciationById[cid];
  const conc = (sid) => {
    const s = (sp?.species ?? []).find((x) => x.species_id === sid);
    return s ? +(s.concentration_mol_L * 1000).toFixed(3) : 0;
  };
  return {
    volume_mL: +(st.items.find((i) => i.instance_id === cid)?.volume_mL ?? 0).toFixed(1),
    ph: typeof sp?.ph === "number" ? +sp.ph.toFixed(3) : null,
    mn_mM: conc('MnO4-'), mn2_mM: conc('Mn+2'),
    i2_mM: conc('I2'), i_mM: conc('I-'),
    fe3_mM: conc('Fe+3'), fe2_mM: conc('Fe+2'),
    redox: (sp?.redox ?? []).map((r) => ({
      ox: r.oxidant_couple, red: r.reductant_couple,
      dE: +r.delta_E.toFixed(5), dir: r.direction, limit: r.limit,
      conv: +r.converted_mmol_per_L.toFixed(3), h: +r.protons_exchanged.toFixed(3),
    })),
    color: rc ? { rgb: rc.rgb, absorbance_max: rc.absorbance_max, path_mm: rc.path_mm } : null,
  };
}, id);

/**
 * 摆两个烧杯（左对照、右反应）+ 各试剂瓶（瓶放在画面外右侧；状态里仍可取用倒液）。
 * 返回 { left, right, bottles }：id 由 placeFromShelf 分配。
 */
const place = async (reagentIds) => lab((ids) => {
  const g = () => window.__stLab.getState();
  const left = g().placeFromShelf('apparatus', 'beaker_250ml', -110, 60);
  const right = g().placeFromShelf('apparatus', 'beaker_250ml', 110, 60);
  const bottles = {};
  for (let i = 0; i < ids.length; i++) {
    bottles[ids[i]] = g().placeFromShelf('reagent', ids[i], 920 + i * 90, -80);
  }
  return { left, right, bottles };
}, reagentIds);

const pourPlan = async (beaker, plan, bottles) => {
  let total = 0;
  for (const [reagent, ml] of plan) {
    total += ml;
    await pourTo(bottles[reagent], beaker, total);
  }
};

const finish = async () => {
  // 取消选中（状态动作，不注入读数）：取景里不留选中环与侧栏
  await lab(() => window.__stLab.getState().select?.(null));
};

/* ---------------- 56 高锰酸钾紫褪色 ----------------
 * 左：4 mL 0.02 M KMnO₄ + 116 mL 水 → 0.67 mM MnO₄⁻（A540≈7，肉眼读得出紫红；原液 3.3 mM 的
 *     A540≈36 会被高吸收压缩成近灰黑，见 04 §5.3「高吸收压缩」，浓到读不出色相不是好证据）；
 * 右：4 mL 0.02 M KMnO₄ + 16 mL 水 + 100 mL 0.1 M FeCl₂ → MnO₄⁻ 被 Fe²⁺ 瞬时还原耗尽，紫褪成淡黄/近无色。
 * 两侧同体积（120 mL）、同取景。 */
await reset();
{
  const p = await place(['potassium_permanganate', 'water', 'ferrous_chloride']);
  await pourPlan(p.left, [['potassium_permanganate', 4], ['water', 116]], p.bottles);
  await pourPlan(p.right, [['potassium_permanganate', 4], ['water', 16], ['ferrous_chloride', 100]], p.bottles);
  await solve(p.left);
  await solve(p.right);
  const evL = await evidence(p.left);
  const evR = await evidence(p.right);
  console.log('  56-control', JSON.stringify(evL));
  console.log('  56-reacted', JSON.stringify(evR));
  if (!(evL.mn_mM > 0.5 && evR.mn_mM < 0.005)) {
    throw new Error(`56 高锰酸根未被还原耗尽：对照 ${evL.mn_mM} mM → 反应 ${evR.mn_mM} mM`);
  }
  if (!(evL.color && evR.color && evR.fe2_mM > 10)) {
    throw new Error('56 颜色或 Fe²⁺ 剩余量不成立，拒拍');
  }
  await finish();
  await view(2.4, 0, 105);
  await drive(8);
  await shot('56-permanganate-fade.png');
}

/* ---------------- 57 碘的棕黄 ----------------
 * 左：8 mL 0.1 M KI + 100 mL 水（无色对照）；
 * 右：100 mL 0.1 M FeCl₃ + 8 mL 0.1 M KI → Fe³⁺ 氧化 I⁻ 生成 I₂（约 3.7 mM，460 nm 处 A≈14），
 *     按 I₂ 460 nm 谱带算出棕黄；I⁻ 投 50 mL 时 I₂ 约 16.5 mM、A≈72，高吸收压缩会把棕色压灰。
 * 两侧同体积（108 mL）、同取景。 */
await reset();
{
  const p = await place(['ferric_chloride', 'potassium_iodide', 'water']);
  await pourPlan(p.left, [['potassium_iodide', 8], ['water', 100]], p.bottles);
  await pourPlan(p.right, [['ferric_chloride', 100], ['potassium_iodide', 8]], p.bottles);
  await solve(p.left);
  await solve(p.right);
  const evL = await evidence(p.left);
  const evR = await evidence(p.right);
  console.log('  57-control', JSON.stringify(evL));
  console.log('  57-reacted', JSON.stringify(evR));
  const rec = evR.redox.find((r) => r.ox === 'Fe3+/Fe2+' && r.red === 'I2/I-');
  if (!rec || !(evR.i2_mM > 2)) {
    throw new Error(`57 未生成 I₂ 或电对方向不对：${JSON.stringify(evR.redox)} / I₂=${evR.i2_mM} mM`);
  }
  // 对照杯 KI 无色（无颜色指令 = 无色零数据），反应杯必须有由 I₂ 谱算出的颜色指令
  if (!evR.color) throw new Error('57 反应杯应有颜色指令');
  await finish();
  await view(2.4, 0, 105);
  await drive(8);
  await shot('57-iodine-brown.png');

  // 59：物种面板的氧化还原区块（P0-1 可观察性）——走真实 UI：选中反应杯 → 开读数抽屉，
  // 从 DOM 读区块并核对与求解出口一致，再滚动到该区块截图。
  await lab((cid) => window.__stLab.getState().select?.(cid), p.right);
  await page.waitForTimeout(400);
  await page.locator('.drawer__tab').click();
  await page.waitForTimeout(700);
  const dom = await page.evaluate(() => {
    const items = [...document.querySelectorAll('.redox-item')].map((el) => ({
      ox: el.getAttribute('data-oxidant'), red: el.getAttribute('data-reductant'),
      dir: el.getAttribute('data-direction'), limit: el.getAttribute('data-limit'),
      text: (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
    }));
    // 布局几何断言（续跑质量审查 P1）：文本断言测不出「单位 V 换行/重叠」。
    // 三标签必须同一行、单行高度、nowrap、容器不溢出，否则缺陷会被截图锁进基线。
    const labelsWrap = document.querySelector('.redox-scale__labels');
    const labels = labelsWrap ? [...labelsWrap.querySelectorAll('.mono')] : [];
    const rects = labels.map((s) => s.getBoundingClientRect());
    const scaleLayout = labelsWrap ? {
      count: labels.length,
      sameRow: rects.length > 0 && rects.every((r) => Math.abs(r.y - rects[0].y) < 1),
      singleLine: rects.length > 0 && rects.every((r) => r.height < 20),
      nowrap: labels.every((s) => getComputedStyle(s).whiteSpace === 'nowrap'),
      overflow: labelsWrap.scrollWidth > labelsWrap.clientWidth + 1,
    } : null;
    return {
      items,
      open: document.querySelector('.drawer')?.classList.contains('drawer--open') ?? false,
      scale: document.querySelector('.redox-scale')?.getAttribute('aria-label') ?? null,
      scaleLayout,
    };
  });
  if (!dom.open) throw new Error('59 读数抽屉未打开');
  const uiRec = dom.items.find((x) => x.ox === 'Fe3+/Fe2+' && x.red === 'I2/I-');
  if (!uiRec) throw new Error('59 面板未渲染氧化还原区块：' + JSON.stringify(dom.items));
  for (const kw of ['氧化剂被还原', '达平衡限度', rec.conv.toFixed(3), ' mmol/L', '净质子交换', '氧化剂 → 还原剂']) {
    if (!uiRec.text.includes(kw)) throw new Error(`59 面板区块缺少「${kw}」：${uiRec.text.slice(0, 200)}`);
  }
  if (uiRec.dir !== 'oxidant_reduced' || uiRec.limit !== 'equilibrium') {
    throw new Error('59 data 属性与求解出口不一致');
  }
  if (!dom.scale || !dom.scale.includes('条件电势尺')) throw new Error('59 电势尺未渲染');
  const lay = dom.scaleLayout;
  if (!lay || lay.count !== 3 || !lay.sameRow || !lay.singleLine || !lay.nowrap || lay.overflow) {
    throw new Error('59 电势尺标签换行/重叠（D-017-17）:' + JSON.stringify(lay));
  }
  console.log('  59-panel', JSON.stringify({ ...uiRec, scale: dom.scale, scaleLayout: lay }));
  await page.evaluate(() => {
    const h = [...document.querySelectorAll('.drawer__panel h3')]
      .find((e) => (e.textContent ?? '').startsWith('氧化还原'));
    h?.scrollIntoView({ block: 'start' });
  });
  await view(2.0, 200, 105);
  await drive(8);
  await page.waitForTimeout(300);
  await shot('59-redox-panel.png');
}

/* ---------------- 58 铁价态联动 ----------------
 * 左：100 mL 0.1 M FeCl₃ + 60 mL 水 → Fe³⁺ 黄棕；
 * 右：100 mL 0.1 M FeCl₃ + 60 mL 0.1 M 抗坏血酸 → Fe³⁺ 被还原为 Fe²⁺（2H⁺/分子），黄色褪成 Fe²⁺ 的淡绿/近无色。
 * 两侧同体积（160 mL）、同取景。 */
await reset();
{
  const p = await place(['ferric_chloride', 'water', 'ascorbic_acid']);
  await pourPlan(p.left, [['ferric_chloride', 100], ['water', 60]], p.bottles);
  await pourPlan(p.right, [['ferric_chloride', 100], ['ascorbic_acid', 60]], p.bottles);
  await solve(p.left);
  await solve(p.right);
  const evL = await evidence(p.left);
  const evR = await evidence(p.right);
  console.log('  58-ironIII', JSON.stringify(evL));
  console.log('  58-reduced', JSON.stringify(evR));
  const rec = evR.redox.find((r) => r.ox === 'Fe3+/Fe2+' && r.red === 'dehydroascorbate/ascorbate');
  if (!rec || rec.dir !== 'oxidant_reduced' || !(evR.fe2_mM > 10)) {
    throw new Error(`58 Fe³⁺ 未被抗坏血酸还原：${JSON.stringify(evR.redox)} / Fe²⁺=${evR.fe2_mM} mM`);
  }
  if (!(evL.color && evR.color)) throw new Error('58 两侧都应有颜色指令');
  await finish();
  await view(2.4, 0, 105);
  await drive(8);
  await shot('58-fe-redox.png');
}

if (errors.length) {
  console.log('\n[errors]');
  for (const e of errors.slice(0, 10)) console.log('  ' + e);
}
await browser.close();
