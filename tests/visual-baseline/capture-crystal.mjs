/**
 * 016 结晶：黄金截图采集（真实玩法链路，`D-016-13`）。
 *
 * 用法：先起 gateway + web dev，然后
 *   xvfb-run -a node tests/visual-baseline/capture-crystal.mjs
 * 产物：31-copper-sulfate-crystals / 32-kno3-needles / 33-alum-octahedron /
 *       34-hot-ice-supercooled / 34-hot-ice / 35-filter-cake-yield
 *
 * ── 口径（2026-12-12 返修，这一条比脚本本身重要）────────────────────────
 * 首版脚本用 `setState({solids:[{origin:'crystal'}]})` 直接把终态写进容器再截屏，
 * 于是「无源不画」被拍成了一张有源的照片——源是脚本给的、画也是脚本给的，
 * 两者天然一致，什么也没证明。34 号「热冰」的「过冷无晶体」反证更是无从谈起：
 * 脚本从没让它过冷过。
 *
 * 现在每一张都走玩家能走的路：
 *   上架 → 倒水 → 取粉 → 加固体 → 溶解 → 点火升温 → 熄火冷却 → 成核 → 生长 → 截屏
 * 脚本里**不允许**出现 `setState` 写 `solids` / `origin:'crystal'` / `contents`；
 * 唯一允许的 `setState` 是清场。时间可以快进（批量调 tick），但快进的是时间，
 * 不是结果——每一拍仍然过 `dissolveStep` / `crystallizationStep` / `thermal`。
 */
import { chromium } from './_playwright.mjs';
import { createChain, NEAR, NEAR_TIGHT } from './_chain.mjs';

const TARGET = process.env.ST_URL ?? 'http://localhost:5174/';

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
await page.addStyleTag({ content: '.nearby-action,.hud-hint,.hud-tip{display:none!important}' });

const { lab, drive, reset, view, shot, runCrystallization } = createChain(page);
/* 链路驱动见 `_chain.mjs`（016 抽出、017 共用）：上架→倒水→取粉→溶解→升温→冷却→成核。 */
// 只拍某几张（调试用）：ONLY=33,34 跳过其余案例。缺省全拍。
const ONLY = (process.env.ONLY ?? '').split(',').map((x) => x.trim()).filter(Boolean);
const want = (k) => ONLY.length === 0 || ONLY.includes(k);
/* ── 31 胆矾蓝晶体（prismatic）────────────────────────────────────────── */
if (want('31')) { await reset();
{
  // 36 g 五水合物只折 23 g 无水物，100 mL 水在 22 ℃ 本就能溶 21 g——过饱和只有 1.07，
  // 成核阈值根本够不着（首版拍不出晶体就栽在这）。80 ℃ 溶 40 g 无水物（62 g 五水合物），
  // 冷到 22 ℃ 才真正过饱和：析出 ~18 g 无水物 / ~28 g 五水合物。
  const r = await runCrystallization({ solidId: 'copper_sulfate_pentahydrate', waterMl: 100, solidG: 62, heatToK: 353.15, coolToK: 278, seedG: 1.0, settleTicks: 4800 });
  console.log('  31', JSON.stringify(r.grown));
  if (!(r.grown.crystal_g > 1)) throw new Error('31：真实链路没有长出晶体，拒绝出图');
  await view(4.2, 0, 30);
  await shot('31-copper-sulfate-crystals.png', NEAR);
} }

/* ── 32 硝酸钾针状（needle）───────────────────────────────────────────── */
if (want('32')) { await reset();
{
  // 硝酸钾的介稳区宽：成核要等诱导期（σ* = 0.35），一过诱导期就成片长出来。
  // 所以这里的 settleTicks 给足（900 s 的模拟时间），快进的是时间、不是结果。
  const r = await runCrystallization({ solidId: 'potassium_nitrate', waterMl: 100, solidG: 105, heatToK: 353.15, settleTicks: 6000, coolToK: 278 });
  console.log('  32', JSON.stringify(r.grown), 'dissolved', JSON.stringify(r.dissolved));
  if (!(r.grown.crystal_g > 1)) throw new Error('32：真实链路没有长出晶体，拒绝出图');
  await view(4.2, 0, 30);
  await shot('32-kno3-needles.png', NEAR);
} }

/* ── 33 明矾八面体（octahedral）───────────────────────────────────────── */
if (want('33')) { await reset();
{
  const r = await runCrystallization({ solidId: 'potassium_alum_dodecahydrate', waterMl: 100, solidG: 40, heatToK: 353.15, settleTicks: 4800, coolToK: 278, seedG: 0.5 });
  console.log('  33', JSON.stringify(r.grown));
  if (!(r.grown.crystal_g > 1)) throw new Error('33：真实链路没有长出晶体，拒绝出图');
  await view(4.2, 0, 30);
  await shot('33-alum-octahedron.png', NEAR_TIGHT);
} }

/* ── 34 热冰：同一编号两态（过冷 / 投晶种后）──────────────────────────── */
if (want('34')) { await reset();
{
  // 热冰的配方只有一条：**浓度要贴着 58 ℃ 那条线**。
  // 72 g 三水合物自带 28.6 g 结晶水（72 × 0.397），再兑约 4 mL 水 → 无水物 43.4 g / 水 32.5 g
  // ≈ 134 g/100 g 水：比 20 ℃ 的溶解度 123.5 高出一截（真过饱和），又正好落在 58 ℃ 的
  // 溶解度 136.5 之下（所以一加热就全溶、一冷就又过饱和）。这就是「热冰」二字的全部含义。
  // 兑 30 mL 水会把它稀释到 112（不饱和，永远析不出）；一点水都不加则越过 peritectic
  // 0.6028，58 ℃ 处会沉出无水盐，那几克晶体会当晶种，过冷态里就带着晶体——
  // 这张「无晶体」的反证当场作废（返修时就撞到了：1.18 g，d50 0.06 mm）。
  // 兑 4 mL（w_salt 0.571 < 0.58）才停在 hydrate 支上：58 ℃ 全溶、冷下来过饱和、且一个晶核都没有。
  // σ* = 54.5（89 K 最大过冷度反推）意味着不投晶种它就一直过冷——这正是要拍的那一态。
  const r = await runCrystallization({
    solidId: 'sodium_acetate_trihydrate', waterMl: 4, solidG: 80, heatToK: 358.15, settleTicks: 600, jars: 2, coolToK: 288,
  });
  console.log('  34', JSON.stringify(r.grown));
  // 过冷态：屏上**一个晶体都没有**——这是「无源不画」唯一能证伪的一枪。
  // 016 二次返修：这里必须**抛错**，不是「打一行警告仍然出图」。若过冷态真长出晶体，
  // 说明成核状态没归零 / σ* 判据失效 / 引晶源泄漏——那是要修的 bug，绝不能盖一张
  // 名为「无晶体」的图过去（否则验证的是「看起来对」而不是「真的没发生」）。
  if (r.grown.crystal_g !== 0) {
    throw new Error(`34 过冷态出现 ${r.grown.crystal_g} g 晶体（σ<σ* 却自发成核，或成核状态未归零），拒绝出图`);
  }
  await view(4.2, 0, 26);
  await shot('34-hot-ice-supercooled.png', NEAR_TIGHT);

  // 投同种固体（引晶）：药匙从同一瓶里舀一点撒进去，晶体从此处开始长
  const seeded = await page.evaluate(async ([jar, b]) => {
    const st = () => window.__stLab.getState();
    const got = await st().scoopSolid(jar, 0.6);
    await st().depositHeldSolid(b);
    // 引晶后的蔓延要给足时间：热冰在真实烧杯里几十秒整杯发白，但那是枝晶铺开，
    // 模型走的是扩散控制生长（G = 2D/d·(c−c_sat)），慢得多。给它 20 min 模拟时间，
    // 读数仍由物理给，不调生长系数。
    for (let i = 0; i < 6000; i++) st().dissolveTick(0.5);
    const it = st().items.find((x) => x.instance_id === b);
    const crystals = it?.solids?.filter((s) => s.origin === 'crystal') ?? [];
    return { seeded_g: got, crystal_g: +crystals.reduce((n, s) => n + s.mass_g, 0).toFixed(2) };
  }, [r.ids.jars[r.ids.jars.length - 1], r.ids.beaker]);
  console.log('  34-seeded', JSON.stringify(seeded));
  if (!(seeded.crystal_g > 1)) throw new Error('34：投晶种后仍未结晶，拒绝出图');
  await view(4.2, 0, 26);
  await shot('34-hot-ice.png', NEAR_TIGHT);
} }

/* ── 35 滤饼与收率：结晶液倒进漏斗 → Ruth 过滤 → 滤饼 ──────────────────── */
if (want('35')) { await reset();
{
  const r = await runCrystallization({ solidId: 'copper_sulfate_pentahydrate', waterMl: 100, solidG: 62, heatToK: 353.15, coolToK: 278, seedG: 1.0, settleTicks: 4800 });
  console.log('  35-crystal', JSON.stringify(r.grown));
  if (!(r.grown.crystal_g > 1)) throw new Error('35：没有晶体可滤，拒绝出图');

  const setup = await lab(() => {
    const g = window.__stLab.getState();
    const flask = g.placeFromShelf('apparatus', 'flask_250ml', 40, 60); g.endDrag();
    const funnel = g.placeFromShelf('apparatus', 'funnel_60mm', 40, 60); g.endDrag();
    const paper = g.placeFromShelf('apparatus', 'filter_paper_90mm', -330, 40); g.endDrag();
    const j1 = g.connectJoints(flask, funnel, 'funnel_in_mouth');
    const j2 = g.connectJoints(funnel, paper, 'paper_in_funnel');
    return { flask, funnel, paper, j1, j2 };
  });
  if (!setup.j1 || !setup.j2) throw new Error('35：漏斗装配失败');

  // 倒进漏斗：真实倾倒 → 锥斗里排队 → Ruth 按滤饼厚度限速。
  // 漏斗只有 60 mL，一杯 110 mL 的晶浆要分几次倒、边倒边滤（真实操作也是这样，
  // 一次倒满只会溢出来）。每一轮都读**现取**的 store，不拿快照判体积。
  const pourTrace = await lab(([b, f]) => {
    const st = () => window.__stLab.getState();
    const trace = [];
    for (let round = 0; round < 20; round++) {
      const src0 = st().items.find((it) => it.instance_id === b);
      if (!src0 || src0.volume_mL < 2) break;
      st().beginPour(b, f);
      st().setPourTilt(95);
      for (let i = 0; i < 400; i++) {
        st().pourTick(0.01);
        const fu = st().items.find((it) => it.instance_id === f);
        if ((fu?.volume_mL ?? 0) > 50) break;
      }
      st().setPourTilt(0);
      void st().endPour();
      // 边倒边滤：不滤下去就倒不进第二轮（漏斗不是无底洞）
      for (let i = 0; i < 3000; i++) st().filterTick(0.25);
      const src1 = st().items.find((it) => it.instance_id === b);
      trace.push(+(src1?.volume_mL ?? 0).toFixed(1));
    }
    return trace;
  }, [r.ids.beaker, setup.funnel]);
  console.log('  35-pour', JSON.stringify(pourTrace));
  // 收尾：把锥斗和滤纸上的母液滤干。分块推进——一次性跑几万拍会把渲染线程占死，
  // Playwright 那边先超时、页面被回收（首版就崩在这）。
  for (let k = 0; k < 8; k++) {
    await lab((f) => {
      const g = window.__stLab.getState();
      for (let i = 0; i < 500; i++) g.filterTick(0.25);
    }, setup.funnel);
    await page.waitForTimeout(10);
  }
  const cake = await lab((f) => {
    const g = window.__stLab.getState();
    const it = window.__stLab.getState().items.find((x) => x.instance_id === f);
    return {
      cake_g: +(it?.filter?.cake_g ?? 0).toFixed(2),
      crystal_g: +(it?.filter?.crystal_g ?? 0).toFixed(2),
      cake_color: it?.filter?.cake_color ?? null,
      filtrate_mL: Math.round(it?.filter?.filtrate_mL ?? 0),
    };
  }, setup.funnel);
  console.log('  35-cake', JSON.stringify(cake));
  if (!(cake.crystal_g > 0.5)) throw new Error('35：滤饼里没有晶体，拒绝出图');
  await lab((f) => window.__stLab.getState().select(f), setup.funnel);
  await view(2.5, 10, 162);
  await page.waitForTimeout(500);
  await drive(4);
  await shot('35-filter-cake-yield.png', { x: 150, y: 140, width: 660, height: 560 });
} }

console.log(errors.length
  ? `[capture-crystal] 页面错误 ${errors.length} 条：\n${errors.slice(0, 5).join('\n')}`
  : '[capture-crystal] 无页面错误');
await browser.close();
