/**
 * 黄金截图采集（04 §10.1）。固定视口 1600×1000、DPR 1、固定动画时间与相机。
 *
 * 用法：先启动 gateway/solver 与 web dev，然后
 *   xvfb-run -a node tests/visual-baseline/capture.mjs
 * 产物落在 tests/visual-baseline/*.png。
 */
import { chromium } from '/root/.nvm/versions/node/v22.13.1/lib/node_modules/playwright/index.mjs';

const TARGET = process.env.ST_URL ?? 'http://127.0.0.1:5173/';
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
await page.waitForTimeout(3000);

const lab = (fn, arg) => page.evaluate(fn, arg);
const reset = async () => {
  await lab(() => {
    const s = window.__stLab.getState();
    if (s.mode === 'pouring') s.endPour();
    s.clearBench();
    // 上一场可能定格过（setFixedTime）：不定格就不进帧，新场景的粒子/焰永远停在初始态
    window.__stStage?.setFixedTime?.(null);
    // 抽屉只留给 07：它挡住右侧 1/3 画面，会让后续构图偏
    const tab = document.querySelector('.cab__handle');
    if (tab?.getAttribute('aria-expanded') === 'true') tab.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await page.waitForTimeout(400);
};
const view = async (zoom, x, y) => {
  await lab(([z, fx, fy]) => window.__stStage.debugView(z, { x: fx, y: fy, z: 0 }), [zoom, x, y]);
  await page.waitForTimeout(500);
};
const shot = async (name) => {
  await page.screenshot({ path: OUT + name });
  console.log('  ->', name);
};
const stats = () => page.evaluate(() => window.__stStats);
/**
 * Xvfb 下 rAF 只在页面被「触碰」时才出帧（窗口被判遮挡 → 合成器不送帧），
 * 于是 waitForTimeout 等不到画面推进。凡是依赖动画的现象都靠这个显式驱动。
 */
const drive = async (n = 8) => {
  await page.evaluate((k) => new Promise((res) => {
    let i = 0;
    const tick = () => { if (++i >= k) res(); else requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }), n);
};

// ---------------------------------------------------------------- 01 空场景
await reset();
await view(1, 0, 96);
await shot('01-empty-scene.png');

// ------------------------------------------------------- 02 三件器材并排
await reset();
await lab(() => {
  const s = window.__stLab.getState();
  s.placeFromShelf('apparatus', 'beaker_250ml', -120, 60);
  s.placeFromShelf('apparatus', 'graduated_cylinder_100ml', 40, 60);
  s.placeFromShelf('reagent', 'naoh', 190, 60);
});
await page.waitForTimeout(600);
await view(2.15, 40, 130);
await shot('02-three-vessels.png');

// ------------------------------------------------------------- 03 倾倒瞬间
await reset();
await lab(() => {
  const s = window.__stLab.getState();
  const dst = s.placeFromShelf('apparatus', 'beaker_250ml', -40, 60);
  const src = s.placeFromShelf('reagent', 'naoh', 120, 60);
  if (src && dst) s.beginPour(src, dst);
});
await page.waitForTimeout(400);
await lab(() => window.__stLab.getState().setPourTilt(88));
for (let i = 0; i < 8; i++) { await lab(() => window.__stLab.getState().pourTick(0.2)); await page.waitForTimeout(70); }
await page.waitForTimeout(300);
await view(1.9, 60, 170);
await shot('03-pouring.png');

// ------------------------------------------------- 04 酚酞 + NaOH 显粉红
await reset();
await lab(async () => {
  const s = window.__stLab.getState();
  const dst = s.placeFromShelf('apparatus', 'beaker_250ml', -60, 40);
  const ind = s.placeFromShelf('reagent', 'phenolphthalein', 80, 40);
  if (!dst || !ind) return;
  s.beginPour(ind, dst);
  s.setPourTilt(92);
  for (let i = 0; i < 10; i++) s.pourTick(0.3);
  await s.endPour();
  const base = s.placeFromShelf('reagent', 'naoh', 200, 40);
  if (!base) return;
  const st2 = window.__stLab.getState();
  st2.beginPour(base, dst);
  st2.setPourTilt(92);
  for (let i = 0; i < 30; i++) st2.pourTick(0.5);
  await window.__stLab.getState().endPour();
});
await page.waitForTimeout(1500);
await view(1.9, -20, 170);
await shot('04-mixed-pink.png');

// ------------------------------------------------------------- 05 加热沸腾
await reset();
await lab(async () => {
  const s = window.__stLab.getState();
  const heater = s.placeFromShelf('apparatus', 'bunsen_burner', -80, 40);
  const dst = s.placeFromShelf('apparatus', 'beaker_250ml', -80, 40);
  const src = s.placeFromShelf('reagent', 'water', 120, 40);
  if (!heater || !dst || !src) return;
  s.beginPour(src, dst);
  s.setPourTilt(96);
  for (let i = 0; i < 64; i++) s.pourTick(0.6);
  await window.__stLab.getState().endPour();
  const st2 = window.__stLab.getState();
  await st2.toggleHeat(heater, dst);
});
// 加热到沸腾即停：既保证 shot 落在沸腾态，又尽量保留液量（蒸发会带走体积）。
// dt 必须 ≤ 1 s（solver 单步钳制），300 W 对 250 mL 水约 0.28 K/s——从 25°C 烧到沸点
// 需要 ~270 步，所以这里按 1 s 步进并批量轮询温度，而不是每步都截图等待。
let lastT = 0;
let stalls = 0;
for (let round = 0; round < 40; round++) {
  await lab(async () => { for (let i = 0; i < 10; i++) await window.__stLab.getState().tickHeat(1); });
  const t = await lab(() => {
    const s = window.__stLab.getState();
    const v = s.items.find((i) => i.apparatus_id === 'beaker_250ml');
    return v ? v.temperature_K : 0;
  });
  // 760 mmHg 的水沸点是 100.00 °C = 373.1468 K，用 373.15 做阈值永远不成立（浮点比较）
  if (t >= 373.1) break;
  // 求解器掉线时温度会原地不动：连续两轮不涨就报错退出，别让采集挂 40 轮 × 10 s 超时
  stalls = t > lastT + 1e-6 ? 0 : stalls + 1;
  lastT = t;
  if (stalls >= 2) throw new Error(`加热无进展（T=${t.toFixed(2)} K），检查 solver/gateway 是否在线`);
  await page.waitForTimeout(20);
}
// 沸腾后再走几步，让气泡/蒸汽进入稳态，并保证读数是「正在沸腾」
await lab(async () => { for (let i = 0; i < 6; i++) await window.__stLab.getState().tickHeat(1); });
await page.waitForTimeout(1200);
console.log('  thermal', JSON.stringify(await lab(() => {
  const s = window.__stLab.getState();
  const v = s.items.find((i) => i.apparatus_id === 'beaker_250ml');
  return { T: v?.temperature_K, vol: v?.volume_mL, hist: (s.temperatureHistory[v?.instance_id] ?? []).length };
})));
await view(1.9, -60, 170);
await shot('05-boiling.png');

// ----------------------------------------------------------- 06 非法落点
await reset();
await lab(() => {
  const s = window.__stLab.getState();
  s.placeFromShelf('apparatus', 'beaker_250ml', -40, 40);
  const bottle = s.placeFromShelf('reagent', 'hcl', 160, 40);
  if (bottle) { window.__stLab.getState().startDrag(bottle); window.__stLab.getState().dragTo(-40, 40); }
});
await page.waitForTimeout(500);
await view(2.3, -30, 110);
await shot('06-invalid-drop.png');

// ------------------------------------------------------------ 07 抽屉展开
await reset();
await lab(() => {
  const s = window.__stLab.getState();
  s.placeFromShelf('apparatus', 'beaker_250ml', -60, 40);
  s.placeFromShelf('reagent', 'naoh', 90, 40);
});
await page.waitForTimeout(400);
await view(1.15, -20, 130);
// 抽屉的开关是 .cab__handle（旧的 .drawer__tab 早已不存在，选择器失效会让这张图变成「关着的柜子」）
await page.evaluate(() => document.querySelector('.cab__handle')?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
await page.waitForTimeout(900);
await shot('07-drawer-open.png');

// ------------------------------------------------------- 08 称量（010）
await reset();
await lab(async () => {
  const s = window.__stLab.getState();
  const beaker = s.placeFromShelf('apparatus', 'beaker_250ml', -520, 40);
  const bal = s.placeFromShelf('apparatus', 'electronic_balance', -260, 40);
  const jar = s.placeFromShelf('solid', 'sodium_chloride', 0, 40);
  const water = s.placeFromShelf('reagent', 'water', 220, -60);
  await new Promise((r) => setTimeout(r, 300));
  const st = window.__stLab.getState();
  // 先倒水、再舀两勺盐，最后整体上秤
  st.beginPour(water, beaker); st.setPourTilt(95);
  for (let i = 0; i < 4; i++) window.__stLab.getState().pourTick(0.3);
  await window.__stLab.getState().endPour();
  for (let k = 0; k < 2; k++) {
    await window.__stLab.getState().scoopSolid(jar, 0.8);
    await window.__stLab.getState().depositHeldSolid(beaker);
  }
  await new Promise((r) => setTimeout(r, 600));
  const st2 = window.__stLab.getState();
  const b = st2.items.find((i) => i.instance_id === beaker);
  const balItem = st2.items.find((i) => i.instance_id === bal);
  st2.startDrag(beaker); st2.dragTo(balItem.x_mm, balItem.z_mm); st2.endDrag();
  await new Promise((r) => setTimeout(r, 700));
  window.__stLab.getState().select(bal);
});
await page.waitForTimeout(900);
await view(2.2, -300, 100);
await shot('08-weighing.png');

// ------------------------------------------------------- 09 溶解（010）
await reset();
await lab(async () => {
  const s = window.__stLab.getState();
  const beaker = s.placeFromShelf('apparatus', 'beaker_250ml', -420, 40);
  // 石膏溶解度 0.24 g/100 g 水：倒进去基本不溶，杯底会留下真实的未溶堆
  const jar = s.placeFromShelf('solid', 'calcium_sulfate_dihydrate', -100, 40);
  const water = s.placeFromShelf('reagent', 'water', 120, -60);
  await new Promise((r) => setTimeout(r, 300));
  const st = window.__stLab.getState();
  st.beginPour(water, beaker); st.setPourTilt(95);
  for (let i = 0; i < 4; i++) window.__stLab.getState().pourTick(0.3);
  await window.__stLab.getState().endPour();
  for (let k = 0; k < 12; k++) {
    await window.__stLab.getState().scoopSolid(jar, 1.0);
    await window.__stLab.getState().depositHeldSolid(beaker);
  }
  window.__stLab.getState().select(beaker);
});
// 让溶解走 2.5 s：杯底留下明显的一堆未溶盐，液面已涨
await page.waitForTimeout(2500);
await view(3.2, -420, 105);
await shot('09-dissolving.png');

// ------------------------------------------------------- 10 逐滴（010）
await reset();
const doseSetup = await lab(async () => {
  const s = window.__stLab.getState();
  const beaker = s.placeFromShelf('apparatus', 'beaker_250ml', -420, 40);
  const drop = s.placeFromShelf('apparatus', 'dropper', -120, 140);
  const water = s.placeFromShelf('reagent', 'water', 120, -60);
  await new Promise((r) => setTimeout(r, 300));
  const st = window.__stLab.getState();
  st.beginPour(water, beaker); st.setPourTilt(95);
  for (let i = 0; i < 3; i++) window.__stLab.getState().pourTick(0.3);
  await window.__stLab.getState().endPour();
  await new Promise((r) => setTimeout(r, 400));
  const st2 = window.__stLab.getState();
  const b = st2.items.find((i) => i.instance_id === beaker);
  st2.startDrag(drop); st2.dragTo(b.x_mm, b.z_mm); st2.endDrag();
  await new Promise((r) => setTimeout(r, 300));
  window.__stLab.getState().dropperStart(drop);          // 第一步：吸
  for (let i = 0; i < 14; i++) window.__stLab.getState().dropperTick(0.1);
  await window.__stLab.getState().dropperEnd();
  window.__stLab.getState().dropperStart(drop);          // 第二步：滴
  for (let i = 0; i < 12; i++) window.__stLab.getState().dropperTick(0.05);
  const hold = window.__stLab.getState().dropperHold;
  return { beaker, drop, drops: hold?.drops, vDrop: hold?.dropVolumeMl };
});
console.log('  dose', JSON.stringify(doseSetup));
// 抓一帧「液珠已离开管口、还没落进液面」的画面，然后定格——黄金截图要能看见"一滴"
await lab((dropId) => new Promise((res) => {
  const raw = window.__stStage._raw();
  const tool = raw.tools.get(dropId);
  let guard = 0;
  const iv = setInterval(() => {
    if (guard++ > 400) { clearInterval(iv); res(); return; }
    window.__stLab.getState().dropperTick(0.02);
    const bead = tool.drops.find((m) => m.visible && m.position.y < -25 && m.position.y > -40);
    if (bead) {
      clearInterval(iv);
      window.__stStage.setFixedTime(raw.timeS);
      res();
    }
  }, 16);
}), doseSetup.drop);
await page.evaluate(() => { window.__stLab.getState().select(null); });
await page.waitForTimeout(300);
await view(4.2, -420, 110);
await shot('10-dosing.png');
await lab(() => window.__stStage.setFixedTime(null));
await lab(() => { void window.__stLab.getState().dropperEnd(); });

// ------------------------------------------------ 11 装配完成（011）
await reset();
const asm = await lab(() => {
  const g = window.__stLab.getState;
  const flask = g().placeFromShelf('apparatus', 'flask_250ml', -160, 40); g().endDrag();
  const stopper = g().placeFromShelf('apparatus', 'rubber_stopper_24_29', -420, 40); g().endDrag();
  const tube = g().placeFromShelf('apparatus', 'glass_tube_bent', -560, 40); g().endDrag();
  const jar = g().placeFromShelf('apparatus', 'gas_jar_250ml', -20, 40); g().endDrag();
  window.__stLab.setState((s) => ({ items: s.items.map((it) => it.instance_id === flask
    ? { ...it, volume_mL: 90, temperature_K: 298.15,
        contents: [{ compound_id: 'water', concentration_mol_L: 0, volume_L: 0.09 }] } : it) }));
  // 重塞到「塞严」（q≥0.85：乘上深度与轴偏之后，这就是「塞得很正」的档）
  let j = null;
  for (let i = 0; i < 16; i++) {
    const t = window.__stLab.getState().connectJoints(flask, stopper, 'stopper_in_neck');
    if (!t) break;
    j = t;
    if (t.seal_quality >= 0.85) break;
    if (i < 15) window.__stLab.getState().disconnectJoint(t.joint_id);
  }
  let tj = null;
  for (let i = 0; i < 16; i++) {
    const t = window.__stLab.getState().connectJoints(stopper, tube, 'tube_in_stopper');
    if (!t) break;
    tj = t;
    if (t.seal_quality >= 0.85) break;
    if (i < 15) window.__stLab.getState().disconnectJoint(t.joint_id);
  }
  // 集气瓶要正对导管出口：出口在导管局部坐标 x = bendR + straight = 26 + 77 = 103 mm
  // （buildGlassTube：straight = tube_length_mm·0.35）
  const tubeX = window.__stLab.getState().items.find((it) => it.instance_id === tube)?.x_mm ?? -20;
  const jarX = tubeX + 103;
  window.__stLab.setState((s) => ({
    items: s.items.map((it) => (it.instance_id === jar ? { ...it, x_mm: jarX } : it)),
  }));
  // 悬停/浮标会画出一个「倾倒」按钮贴在导管上——黄金截图里不能带这类交互态
  // 注意：select 是 action，不能塞进 setState 的 patch 里（会被 null 覆盖掉）
  window.__stLab.getState().select(null);
  // 就近交互浮标是「玩家站在台边」才有的东西，悬在装置上会挡住塞子与导管。
  // 采集期间把 120 ms 的轮询置空（末尾恢复），这样构图里只剩器材本身。
  window.__stRefresh = window.__stLab.getState().refreshNearby;
  window.__stLab.setState({ refreshNearby: () => {}, nearby: null, hoverId: null, mode: 'idle' });
  return { flask, q: j?.seal_quality, tubeQ: tj?.seal_quality, jar, jarX };
});
console.log('  assembly', JSON.stringify(asm));
await drive(8);
await view(2.1, -120, 110);
// nearby 是 120 ms 轮询刷新的（BenchScene），清一次会被下一轮按「上一个指针位置」写回来，
// 所以必须把指针真的挪到空白处，再等过一轮轮询。
await page.mouse.move(150, 160);
await page.waitForTimeout(280);
await lab(() => { window.__stLab.setState({ nearby: null, hoverId: null }); });
await drive(3);
await shot('11-assembly.png');

// ---------------------------------------- 12 炸裂瞬间（011，碎片在空中）
await reset();
const burst = await lab(async () => {
  const g = window.__stLab.getState;
  const flask = g().placeFromShelf('apparatus', 'flask_250ml', -160, 40); g().endDrag();
  const burner = g().placeFromShelf('apparatus', 'bunsen_burner', -160, -40); g().endDrag();
  // 空瓶上灯：干烧 → 器壁温度越过应变点 → 裂纹 → 0.15 s 贯穿。
  // 不靠真实等待：直接按 0.2 s 的步长推 deviceTick，60 s 的干烧在几十毫秒里算完。
  await window.__stLab.getState().toggleHeat(burner, flask);
  for (let i = 0; i < 400; i++) {
    window.__stLab.getState().deviceTick(0.2);
    const it = window.__stLab.getState().items.find((x) => x.instance_id === flask);
    if (it && (it.status === 'broken' || it.status === 'cracked')) break;
  }
  const it = window.__stLab.getState().items.find((x) => x.instance_id === flask);
  const debris = window.__stLab.getState().debris.length;
  window.__stLab.getState().select(null);
  return { flask, burner, status: it?.status, debris };
});
console.log('  burst', JSON.stringify(burst));
if (burst.debris > 0) {
  // 炸裂瞬间：只推进两帧。0.3 s 之后碎片就落地躺平，拍到的会是「扫完地」；
  // 初速 3–9 m/s，两帧就已经飞出去半个台面，所以机位要贴住爆点，
  // 让空中的碎片吃满画面，而不是让观众看一张空台面。
  // 机位要退到能装下「一次爆炸」的尺度：碎片 33 ms 就飞出 100–300 mm，
  // 3× 的近距离只会拍到一两片擦身而过。
  // 机位退到能装下「一次爆炸」的尺度，但不能退到把货架也带进画面：
  // 碎片 33 ms 就飞出 100–300 mm，2.1× 是能看见多片碎片与空台面的上限。
  await view(2.1, -140, 104);
  await drive(2);
  await shot('12-burst.png');
} else {
  console.log('  skip 12-burst：本次未产生碎片（status=' + burst.status + '）');
}

/**
 * 装配辅助：接合要「塞得正」才封得住——重塞到 q≥0.85 为止（与 11 同一套口径）。
 * 11/13/14/15 四枪共用，所以提到第一次用到之前定义。
 */
const connectBest = async (a, b, kind, minQ = 0.85) => lab(async ([h, gst, k, need]) => {
  const g = () => window.__stLab.getState();
  let last = null;
  for (let i = 0; i < 20; i++) {
    const t = g().connectJoints(h, gst, k);
    if (!t) break;
    last = t;
    if (t.seal_quality >= need) break;
    g().disconnectJoint(t.joint_id);
  }
  return last;
}, [a, b, kind, minQ]);

// --------------------------- 13 水封检漏：导管口在水里冒泡才叫「气密」（011）
// 为什么不是肥皂水：接了导管的容器不是密闭容器，气顺着管子走了，接口上根本不建压差，
// 肥皂水当然不冒泡。能看见「气在往外走」的地方只有一处——管口没进水里。
await reset();
const leak = await lab(() => {
  const g = window.__stLab.getState;
  const trough = g().placeFromShelf('apparatus', 'pneumatic_trough', 0, 40); g().endDrag();
  const flask = g().placeFromShelf('apparatus', 'flask_250ml', -160, 40); g().endDrag();
  const stopper = g().placeFromShelf('apparatus', 'rubber_stopper_24_29', -460, 240); g().endDrag();
  const tube = g().placeFromShelf('apparatus', 'glass_tube_delivery', -620, 240); g().endDrag();
  const burner = g().placeFromShelf('apparatus', 'bunsen_burner', -160, -120); g().endDrag();
  window.__stLab.setState((s) => ({ items: s.items.map((it) => it.instance_id === flask
    ? { ...it, volume_mL: 60, temperature_K: 298.15,
        contents: [{ compound_id: 'water', concentration_mol_L: 0, volume_L: 0.06 }] } : it) }));
  return { trough, flask, stopper, tube, burner };
});
const qS13 = await connectBest(leak.flask, leak.stopper, 'stopper_in_neck');
const qT13 = await connectBest(leak.stopper, leak.tube, 'tube_in_stopper');
await page.waitForTimeout(400);
// 加热：气被温度顶出来，从管口冒到水里——冒泡 = 气在走；不冒 = 要么堵了，要么没建压
await lab(([burner, flask]) => window.__stLab.getState().toggleHeat(burner, flask), [leak.burner, leak.flask]);
await page.waitForTimeout(900);
await drive(20);
const sealInfo = await lab((flask) => {
  const v = window.__stDev().vessels[flask];
  return {
    gauge_kPa: +(v.gauge_kPa * 1000).toFixed(0) / 1000,
    back_pa: Math.round(v.outlet?.backPressurePa ?? 0),
    outlet_y: Math.round(v.outlet?.y_mm ?? -1),
  };
}, leak.flask);
console.log('  13-seal', JSON.stringify({ qStop: qS13?.seal_quality, qTube: qT13?.seal_quality, ...sealInfo }));
await drive(30);                  // 冒够 30 帧：让气泡串从管口升到水面
console.log('  bubbles live =', await lab(() => (window.__stBubbles ? window.__stBubbles().live : 0)));
await lab(() => {
  const raw = window.__stStage._raw();
  window.__stStage.setFixedTime(raw.timeS);   // 定格：气泡不再上浮/破掉，画面可复现
  window.__stLab.getState().select(null);
});
await view(2.4, -40, 74);
await page.mouse.move(150, 160);
await page.waitForTimeout(280);
await lab(() => { window.__stLab.setState({ nearby: null, hoverId: null }); });
await drive(3);
console.log('  bubbles@shot =', await lab(() => (window.__stBubbles ? window.__stBubbles().live : 0)));
await shot('13-leak-test.png');
await lab(() => window.__stStage.setFixedTime(null));

/* ------------------------- 16/17 过滤与倒吸（011 收尾） ------------------------- */
// ----------------------------------- 16 过滤：滤纸上留下滤饼，滤液滴进下面的瓶子
await reset();
const filt = await lab(async () => {
  const g = window.__stLab.getState;
  const flask = g().placeFromShelf('apparatus', 'flask_250ml', 40, 60); g().endDrag();
  const funnel = g().placeFromShelf('apparatus', 'funnel_60mm', 40, 60); g().endDrag();
  const paper = g().placeFromShelf('apparatus', 'filter_paper_90mm', -300, 40); g().endDrag();
  const beaker = g().placeFromShelf('apparatus', 'beaker_250ml', -420, 60); g().endDrag();
  // 浑浊液：150 mL 水 + 2.4 g 碳酸钙（不溶于水，正是要被滤掉的那部分）
  window.__stLab.setState((s) => ({ items: s.items.map((it) => it.instance_id === beaker
    ? {
      ...it, volume_mL: 90,
      contents: [{ compound_id: 'water', concentration_mol_L: 0, volume_L: 0.09 }],
      solids: [{ compound_id: 'calcium_carbonate', mass_g: 1.5, d32_mm: 0.05 }],
    } : it) }));
  // 漏斗插瓶口、滤纸垫漏斗：两件都是端口接合，接口对了才叠得上
  const j1 = g().connectJoints(flask, funnel, 'funnel_in_mouth');
  const j2 = g().connectJoints(funnel, paper, 'paper_in_funnel');
  return { flask, funnel, paper, beaker, j1, j2 };
});
// 倒：液体先落进锥斗（60 mL 就满），再由 filterTick 按 Ruth 一滴滴漏下去
const filtRun = await lab(async ([beaker, funnel]) => {
  const g = () => window.__stLab.getState();
  g().beginPour(beaker, funnel);
  for (let i = 0; i < 90; i++) { g().setPourTilt(76); g().pourTick(0.05); }
  await g().endPour();
  // 倒完不用守着：漏斗里排队的液体继续漏（滤饼越厚越慢）。
  // 80 s 模拟时间——常压过滤本来就慢，这个速度是算出来的，不是调出来的。
  for (let i = 0; i < 1600; i++) g().deviceTick(0.05);
  const f = g().items.find((i) => i.instance_id === funnel);
  const b = g().items.find((i) => i.instance_id === beaker);
  return {
    cake_g: +(f.filter?.cake_g ?? 0).toFixed(3),
    filtrate_mL: Math.round(f.filter?.filtrate_mL ?? 0),
    hold_mL: +f.volume_mL.toFixed(1),
    left_in_beaker_mL: +b.volume_mL.toFixed(1),
    pore_um: 2.5,
  };
}, [filt.beaker, filt.funnel]);
console.log('  16-filter', JSON.stringify({
  join_mouth: filt.j1?.seal_quality === undefined ? 'n/a' : filt.j1?.joint_id ?? 'none',
  paper: filt.j2 ? 'seated' : 'none',
  ...filtRun,
}));
// 把烧杯挪开、滤纸角露出来：静帧要看清「漏斗里有纸、纸上有滤饼」
await lab(([beaker, funnel]) => {
  const g = () => window.__stLab.getState();
  const f = g().items.find((i) => i.instance_id === funnel);
  window.__stLab.setState((s) => ({ items: s.items.map((it) => it.instance_id === beaker
    ? { ...it, x_mm: f.x_mm - 240, z_mm: f.z_mm + 40 } : it) }));
}, [filt.beaker, filt.funnel]);
await drive(6);
await lab(() => {
  const raw = window.__stStage._raw();
  window.__stStage.setFixedTime(raw.timeS);
  window.__stLab.getState().select(null);
});
await view(2.2, 20, 130);
await page.mouse.move(150, 160);
await page.waitForTimeout(280);
await lab(() => { window.__stLab.setState({ nearby: null, hoverId: null }); });
await drive(3);
await shot('16-filtration.png');



await lab(() => window.__stStage.setFixedTime(null));
// ------------------------------------------- 14 排水集气：气把瓶里的水顶出去
await reset();
const gasSetup = await lab(async () => {
  const g = window.__stLab.getState;
  // 水槽在右、锥形瓶在左：导气出口在锥形瓶右侧 100 mm（卡上的 tube_outlet_dx_mm），
  // 瓶与水槽的最小间距由此决定——摆不下就没有水封，这是几何事实，不是提示。
  const trough = g().placeFromShelf('apparatus', 'pneumatic_trough', 0, 40); g().endDrag();
  const flask = g().placeFromShelf('apparatus', 'flask_250ml', -160, 40); g().endDrag();
  const stopper = g().placeFromShelf('apparatus', 'rubber_stopper_24_29', -460, 240); g().endDrag();
  const tube = g().placeFromShelf('apparatus', 'glass_tube_delivery', -620, 240); g().endDrag();
  const soda = g().placeFromShelf('solid', 'sodium_carbonate', -560, 40);
  window.__stLab.setState((s) => ({ items: s.items.map((it) => it.instance_id === flask
    ? { ...it, volume_mL: 60, temperature_K: 298.15,
        contents: [{ compound_id: 'hcl', concentration_mol_L: 2, volume_L: 0.06 }] } : it) }));
  return { trough, flask, stopper, tube, soda };
});
const qStop = await connectBest(gasSetup.flask, gasSetup.stopper, 'stopper_in_neck');
const qTube = await connectBest(gasSetup.stopper, gasSetup.tube, 'tube_in_stopper');
await page.waitForTimeout(400);
// 一勺 0.19 g 碳酸钠 ≈ 44 mL CO₂。先加 8 勺、**先把装置里的空气赶走**（管口在水里冒掉），
// 再把集气瓶倒扣上去——这是真实做法，也是「纯度」这个读数唯一的来路。
const fed = await lab(async ([jarSoda, flask]) => {
  const g = () => window.__stLab.getState();
  const scoops = [];
  // 24 勺 ≈ 4.6 g ≈ 43 mmol CO₂：酸当量允许 60 mmol，够把顶空从空气捯成 90% CO₂
  for (let k = 0; k < 24; k++) {
    scoops.push(await g().scoopSolid(jarSoda, 1.0));
    await g().depositHeldSolid(flask);
  }
  return scoops;
}, [gasSetup.soda, gasSetup.flask]);
const flush = await lab(([flask]) => {
  const g = () => window.__stLab.getState();
  for (let i = 0; i < 48; i++) { g().dissolveTick(0.25); g().deviceTick(0.25); }
  const dev = window.__stDev();
  const v = dev.vessels[flask];
  const frac = v.gas.co2 / Math.max(1e-12, v.gas.air + v.gas.co2 + v.gas.h2);
  return { headspace_co2: +frac.toFixed(3), gauge_kPa: +v.gauge_kPa.toFixed(2) };
}, [gasSetup.flask]);
// 集气瓶拖到导管出口正上方，松手 → **自动倒扣入水**（翻转与水柱由场景层演 640 ms）
const autoSub = await lab(([tube, tubeDx]) => {
  const g = () => window.__stLab.getState();
  const jar = g().placeFromShelf('apparatus', 'gas_jar_250ml', 220, 200); g().endDrag();
  const tubeX = g().items.find((i) => i.instance_id === tube).x_mm;
  g().startDrag(jar);
  g().dragTo(tubeX + tubeDx, 40);
  g().endDrag();
  const ja = g().items.find((i) => i.instance_id === jar);
  return { jar, submerged: Boolean(ja.submerged_in), x: ja.x_mm, z: ja.z_mm, water: ja.volume_mL };
}, [gasSetup.tube, 100]);
// 收气：气体从管口进入倒扣的瓶里，把水一毫升一毫升顶出去（进气体积 = 瓶里少掉的水）
const collected = await lab(([flask, jar, trough]) => {
  const g = () => window.__stLab.getState();
  for (let i = 0; i < 90; i++) { g().dissolveTick(0.25); g().deviceTick(0.25); }
  const ja = g().items.find((i) => i.instance_id === jar);
  const tr = g().items.find((i) => i.instance_id === trough);
  const dev = window.__stDev();
  return {
    gas_mL: +(ja.collected_gas?.volume_mL ?? 0).toFixed(1),
    purity: +(ja.collected_gas?.purity ?? 0).toFixed(3),
    jar_water_mL: +ja.volume_mL.toFixed(1),
    trough_water_mL: Math.round(tr.water_mL),
    gauge_kPa: +(dev.vessels[flask]?.gauge_kPa ?? 0).toFixed(2),
    back_pa: Math.round(dev.vessels[flask]?.outlet?.backPressurePa ?? 0),
  };
}, [gasSetup.flask, autoSub.jar, gasSetup.trough]);
console.log('  14-gas', JSON.stringify({
  qStop: qStop?.seal_quality, qTube: qTube?.seal_quality,
  scoops: fed.length, flush, autoSub, collected,
}));
await drive(8);
await lab(() => {
  const raw = window.__stStage._raw();
  window.__stStage.setFixedTime(raw.timeS);   // 定格：水面不再走，画面可复现
  window.__stLab.getState().select(null);
});
await view(2.6, -30, 88);
await page.mouse.move(150, 160);
await page.waitForTimeout(280);
await lab(() => { window.__stLab.setState({ nearby: null, hoverId: null }); });
await drive(3);
await shot('14-gas-collection.png');

// ---------------------------------------- 15 验满：木条的火是唯一的读数
const ember = await lab(async ([jar]) => {
  const g = () => window.__stLab.getState();
  window.__stStage.setFixedTime(null);
  // 1) 水下盖毛玻璃片（排水法的收尾动作，也是唯一能把气提出来的办法）
  const plate = g().placeFromShelf('apparatus', 'glass_plate_80mm', 200, 240); g().endDrag();
  const jp = g().connectJoints(jar, plate, 'plate_on_jar');
  // 2) 提出水面 → 水回流，气留在瓶里
  g().liftJar(jar);
  const afterLift = g().items.find((i) => i.instance_id === jar);
  // 3) 摆回台面（验满要在敞口处做）。这一枪用直接落点而不是拖拽：
  //    拖拽落点会走「就近安置」，把摆好的构图推开，静帧要的是确定的构图。
  window.__stLab.setState((s) => ({ items: s.items.map((it) => it.instance_id === jar
    ? { ...it, x_mm: 120, z_mm: 250, tilt_deg: 0 } : it) }));
  // 4) 本生灯点着（顺手热一杯水），木条借火点着——火只能从有火的地方来
  const beaker = g().placeFromShelf('apparatus', 'beaker_250ml', 320, 40); g().endDrag();
  const burner = g().placeFromShelf('apparatus', 'bunsen_burner', 340, -70); g().endDrag();
  window.__stLab.setState((s) => ({ items: s.items.map((it) => it.instance_id === beaker
    ? { ...it, volume_mL: 120, contents: [{ compound_id: 'water', concentration_mol_L: 0, volume_L: 0.12 }] } : it) }));
  await g().toggleHeat(burner, beaker);
  const splint = g().placeFromShelf('apparatus', 'wooden_splint', -320, 250); g().endDrag();
  const lit = g().igniteSplint(splint, burner);
  // 5) 揭片、把木条伸到瓶口
  if (jp) g().disconnectJoint(jp.joint_id);
  // 木条摆到瓶右侧 105 mm：杆身横着、尖端朝左指回瓶口（尖端就是火焰所在）
  const ja = g().items.find((i) => i.instance_id === jar);
  window.__stLab.setState((s) => ({ items: s.items.map((it) => it.instance_id === splint
    ? { ...it, x_mm: ja.x_mm + 66, z_mm: ja.z_mm - 8, tilt_deg: 0 } : it) }));
  // 揭下来的毛玻璃片放到一边，别压在瓶口上
  if (plate) window.__stLab.setState((s) => ({ items: s.items.map((it) => it.instance_id === plate
    ? { ...it, x_mm: ja.x_mm - 150, z_mm: ja.z_mm + 30 } : it) }));
  return {
    plate_q: jp?.seal_quality,
    gas_mL: +(afterLift.collected_gas?.volume_mL ?? 0).toFixed(1),
    jar_water_mL: +afterLift.volume_mL.toFixed(1),
    splint_lit: lit,
    splint_at: { x: ja.x_mm, z: ja.z_mm },
  };
}, [autoSub.jar]);
console.log('  15-ember', JSON.stringify(ember));
await drive(10);
await lab(() => {
  const raw = window.__stStage._raw();
  window.__stStage.setFixedTime(raw.timeS);
  window.__stLab.getState().select(null);
});
await view(3.1, 130, 92);
await page.mouse.move(150, 160);
await page.waitForTimeout(280);
await lab(() => { window.__stLab.setState({ nearby: null, hoverId: null }); });
await drive(3);
await shot('15-ember-test.png');
// 截图之后再落判据：这一枪是「满」还是「没满」，只由纯度与气体种类决定
const emberResult = await lab((jarId) => {
  const g = window.__stLab.getState;
  const s = g().items.find((i) => i.apparatus_id === 'wooden_splint');
  const j = g().items.find((i) => i.instance_id === jarId);
  const r = g().testEmber(s.instance_id, jarId);
  // 判据落下去之后重新读一次：CO₂ 会把火带走，O₂ 复燃后仍然着着
  const after = g().items.find((i) => i.apparatus_id === 'wooden_splint');
  return { result: r, purity: +(j.collected_gas?.purity ?? 0).toFixed(3), still_lit: Boolean(after.lit) };
}, autoSub.jar);
console.log('  15-result', JSON.stringify(emberResult));

await lab(() => window.__stStage.setFixedTime(null));
await lab(() => { if (window.__stRefresh) window.__stLab.setState({ refreshNearby: window.__stRefresh }); });

// ----------------------------------- 17 倒吸：撤火后的热瓶把水从管口吸回来
await reset();
const suck = await lab(() => {
  const g = window.__stLab.getState;
  // 16 定格过（setFixedTime），这里必须解除，否则新场景不进帧
  window.__stStage.setFixedTime(null);
  // 瓶在左、槽在右、同一深度：管口（瓶右 100 mm）落进槽的左内侧，
  // 两件沿 x 拉开 170 mm 不重叠——机位对准瓶子，槽就退到画面右侧当背景。
  const trough = g().placeFromShelf('apparatus', 'pneumatic_trough', -90, 40); g().endDrag();
  const flask = g().placeFromShelf('apparatus', 'flask_250ml', -260, 40); g().endDrag();
  const stopper = g().placeFromShelf('apparatus', 'rubber_stopper_24_29', -520, 250); g().endDrag();
  const tube = g().placeFromShelf('apparatus', 'glass_tube_delivery', -680, 250); g().endDrag();
  const burner = g().placeFromShelf('apparatus', 'bunsen_burner', -260, -120); g().endDrag();
  // 落点直接给（拖拽会走就近安置，把摆好的间距推开）
  window.__stLab.setState((s) => ({ items: s.items.map((it) => it.instance_id === flask
    ? { ...it, x_mm: -260, z_mm: 40, volume_mL: 55, temperature_K: 298.15,
        contents: [{ compound_id: 'water', concentration_mol_L: 0, volume_L: 0.055 }] } : it) }));
  const at = g().items.map((i) => [i.apparatus_id, Math.round(i.x_mm), Math.round(i.z_mm)]);
  console.log('  17-place', JSON.stringify({ trough, flask, stopper, tube, at, err: g().error }));
  return { trough, flask, stopper, tube, burner };
});
const qS17 = await connectBest(suck.flask, suck.stopper, 'stopper_in_neck');
const qT17 = await connectBest(suck.stopper, suck.tube, 'tube_in_stopper');
await page.waitForTimeout(400);
await lab(([burner, flask]) => window.__stLab.getState().toggleHeat(burner, flask), [suck.burner, suck.flask]);
await page.waitForTimeout(600);
// 热瓶：温度直接给到 80 °C。求解器烧 60 mL 水要一分多钟，静帧等不起；
// 这里只借「已经烧热」这个事实，后面撤火降温的账仍走真实物理。
const suckRun = await lab(([flask, trough, burner]) => {
  const g = () => window.__stLab.getState();
  window.__stLab.setState((s) => ({ items: s.items.map((it) => it.instance_id === flask
    ? { ...it, temperature_K: 353.15 } : it) }));
  // 先把 80 °C 顶出来的气从管口排进水里（管口在水下 55 mm，背压 ~0.54 kPa）
  for (let i = 0; i < 60; i++) g().deviceTick(0.05);
  const before = g().items.find((i) => i.instance_id === flask);
  const trBefore = g().items.find((i) => i.instance_id === trough);
  const devBefore = window.__stDev();
  const gaugeHot = +(devBefore.vessels[flask]?.gauge_kPa ?? 0).toFixed(2);
  // 撤火 + 骤冷：瓶里负压，管口又埋在水下 —— 水只能被吸回来
  window.__stLab.setState((s) => ({ items: s.items.map((it) => it.instance_id === flask
    ? { ...it, temperature_K: 293.15 } : it) }));
  for (let i = 0; i < 200; i++) g().deviceTick(0.05);
  const after = g().items.find((i) => i.instance_id === flask);
  const trAfter = g().items.find((i) => i.instance_id === trough);
  const dev = window.__stDev();
  return {
    gauge_hot_kPa: gaugeHot,
    water_before_mL: +before.volume_mL.toFixed(1),
    water_after_mL: +after.volume_mL.toFixed(1),
    trough_before_mL: Math.round(trBefore.water_mL),
    trough_after_mL: Math.round(trAfter.water_mL),
    gauge_kPa: +(dev.vessels[flask]?.gauge_kPa ?? 0).toFixed(2),
    status: after.status ?? 'intact',
  };
}, [suck.flask, suck.trough, suck.burner]);
console.log('  17-backsuck', JSON.stringify({ qStop: qS17?.seal_quality, qTube: qT17?.seal_quality, ...suckRun }));
await drive(10);
await lab(() => {
  const raw = window.__stStage._raw();
  window.__stStage.setFixedTime(raw.timeS);
  window.__stLab.getState().select(null);
});
await view(2.4, -220, 84);
await page.mouse.move(150, 160);
await page.waitForTimeout(280);
await lab(() => { window.__stLab.setState({ nearby: null, hoverId: null }); });
await drive(3);
await shot('17-back-suck.png');

// ------------------------------------------- 18 钠入水（011 复审 P1-14）
// 金属钠在水里不是「溶解」：计量终态吃掉金属、放出 H₂、把水烧热，
// 液面剧烈冒泡 + 金黄焰色（焰色取自卡上的 qualitative.flame）。
await reset();
const naRun = await lab(async () => {
  const s = window.__stLab.getState();
  const beaker = s.placeFromShelf('apparatus', 'beaker_250ml', -80, 40);
  const jar = s.placeFromShelf('solid', 'sodium_metal', 230, 40);
  const water = s.placeFromShelf('reagent', 'water', 60, -130);
  await new Promise((r) => setTimeout(r, 300));
  const st = window.__stLab.getState();
  st.beginPour(water, beaker); st.setPourTilt(95);
  for (let i = 0; i < 3; i++) window.__stLab.getState().pourTick(0.3);
  await window.__stLab.getState().endPour();
  // 钠很轻（堆密度 0.9 g/mL），一勺不到 0.2 g：取三勺才是一块「豌豆大」的钠
  for (let k = 0; k < 3; k++) {
    await window.__stLab.getState().scoopSolid(jar, 1.0);
    await window.__stLab.getState().depositHeldSolid(beaker);
  }
  window.__stLab.getState().select(beaker);
  return { beaker, jar };
});
await page.waitForTimeout(450);
const naStats = await lab(() => {
  const st = window.__stLab.getState();
  const b = st.items.find((i) => i.apparatus_id === "beaker_250ml" && i.solids !== undefined);
  const naoh = b?.contents.find((c) => c.compound_id === "naoh");
  const dev = window.__stDev();
  return {
    beaker_T_K: +(b?.temperature_K ?? 0).toFixed(2),
    naoh_mol: +((naoh?.concentration_mol_L ?? 0) * (naoh?.volume_L ?? 0)).toFixed(4),
    h2_in_headspace: +(dev.vessels[b.instance_id]?.gas.h2 ?? 0).toFixed(4),
    solids_left_g: +(b?.solids.reduce((a, x) => a + x.mass_g, 0) ?? 0).toFixed(3),
  };
});
console.log('  18-sodium', JSON.stringify({ ...naStats, beaker: naRun.beaker }));
await drive(6);
await view(2.6, -80, 100);
await shot('18-sodium-water.png');

/* -------------------- 19/20 沉淀（014）：先浑浊，再沉降出清液 -------------------- */
// 19 反沉淀瞬间：AgNO3 + NaCl → 乳白 AgCl 悬浮液，整杯浑浊、杯底还没有层
await reset();
const precRun = await lab(async () => {
  const g = () => window.__stLab.getState();
  const beaker = g().placeFromShelf('apparatus', 'beaker_250ml', -40, 40);
  const ag = g().placeFromShelf('reagent', 'silver_nitrate', 140, -70);
  const nacl = g().placeFromShelf('reagent', 'sodium_chloride', 210, 40);
  await new Promise((r) => setTimeout(r, 350));
  for (const src of [ag, nacl]) {
    const s = () => window.__stLab.getState();
    s().beginPour(src, beaker); s().setPourTilt(93);
    for (let i = 0; i < 12; i++) s().pourTick(0.4);
    await s().endPour();
    await new Promise((r) => setTimeout(r, 400));
  }
  await new Promise((r) => setTimeout(r, 900));
  const b = window.__stLab.getState().items.find((i) => i.instance_id === beaker);
  return {
    beaker,
    volume_mL: +(b?.volume_mL ?? 0).toFixed(1),
    precipitates: (b?.precipitates ?? []).map(
      (p) => `${p.phase_name} ${(p.mol * 1000).toFixed(3)} mmol ${p.color}`),
    visual: window.__stLab.getState().panelByContainer[beaker]?.phenomena
      ?.map((d) => d.type) ?? [],
  };
});
console.log('  19-precipitate', JSON.stringify(precRun));
await drive(8);
await view(2.35, -40, 100);
await shot('19-precipitate-cloudy.png');

// 20 静置 90 s：固相沉到杯底形成沉降层（颜色 = 固相卡色），上清液透光率回升。
// 覆盖率是时间的解析函数 cov = 1−e^{−Δ/τ}，所以把舞台时钟推到 90 s 后即可复现，
// 不需要真的等一分半——τ 本身仍由 Stokes 速度与液柱高算（不是假装「几秒沉完」）。
await lab(() => window.__stStage.setFixedTime(performance.now() + 90_000));
await drive(6);
const settleStats = await lab((id) => {
  const st = window.__stLab.getState();
  const b = st.items.find((i) => i.instance_id === id);
  const dev = window.__stDev?.();
  return {
    volume_mL: +(b?.volume_mL ?? 0).toFixed(1),
    precip_mmol: +((b?.precipitates ?? []).reduce((s, p) => s + p.mol, 0) * 1000).toFixed(3),
    colloid: +(dev?.vessels?.[id]?.visual?.colloid?.amount ?? 0).toFixed(3),
  };
}, precRun.beaker);
console.log('  20-settled', JSON.stringify(settleStats));
await lab(() => { window.__stLab.getState().select(null); });
await page.mouse.move(150, 160);
await page.waitForTimeout(200);
await lab(() => window.__stLab.setState({ nearby: null, hoverId: null }));
await drive(3);
await shot('20-precipitate-settled.png');
await lab(() => window.__stStage.setFixedTime(null));

console.log('stats', JSON.stringify(await stats()));
console.log('errors', errors.length ? errors.slice(0, 8).join(' | ') : 'none');
await browser.close();