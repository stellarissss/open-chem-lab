/**
 * 塞飞抛体的一次性验证（不进黄金截图）：塞子被顶飞后应当有抛物线飞行、
 * 落台弹跳、然后停在台面上（store 里的 x_mm 变成落点、eject 清空）。
 */
import { chromium } from '/root/.nvm/versions/node/v22.13.1/lib/node_modules/playwright/index.mjs';

const browser = await chromium.launch({
  headless: false,
  args: ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push('[pageerror] ' + e.message));
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('404')) errors.push('[err] ' + m.text().slice(0, 200)); });
await page.goto('http://127.0.0.1:5173/', { waitUntil: 'networkidle' });
await page.waitForTimeout(3000);

const drive = async (n = 8) => page.evaluate((k) => new Promise((res) => {
  let i = 0;
  const tick = () => { if (++i >= k) res(); else requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
}), n);

const setup = await page.evaluate(async () => {
  const g = window.__stLab.getState;
  g().clearBench();
  const flask = g().placeFromShelf('apparatus', 'flask_250ml', -140, 40); g().endDrag();
  const stopper = g().placeFromShelf('apparatus', 'rubber_stopper_24_29', -420, 40); g().endDrag();
  const burner = g().placeFromShelf('apparatus', 'bunsen_burner', -140, -40); g().endDrag();
  const tube = g().placeFromShelf('apparatus', 'glass_tube_straight', -560, 40); g().endDrag();
  window.__stLab.setState((s) => ({ items: s.items.map((it) => (it.instance_id === flask
    ? { ...it, volume_mL: 100, temperature_K: 298.15,
        contents: [{ compound_id: 'water', concentration_mol_L: 0, volume_L: 0.1 }] } : it)) }));
  // 塞得极严：q 越高，越憋得住压力，越容易被顶飞
  let j = null;
  let best = 0;
  for (let i = 0; i < 40; i++) {
    const t = window.__stLab.getState().connectJoints(flask, stopper, 'stopper_in_neck');
    if (!t) break;
    if (t.seal_quality > best) { best = t.seal_quality; j = t; }
    if (t.seal_quality >= 0.9) { j = t; break; }
    window.__stLab.getState().disconnectJoint(t.joint_id);
  }
  // 单孔塞不插管 = 塞孔敞着 = 装置通大气，永远建不起压（真实如此）。
  // 要看塞飞，必须把孔也堵上：插一根导管并塞严。
  for (let i = 0; i < 40; i++) {
    const t = window.__stLab.getState().connectJoints(stopper, tube, 'tube_in_stopper');
    if (!t) break;
    if (t.seal_quality >= 0.9) break;
    window.__stLab.getState().disconnectJoint(t.joint_id);
  }
  const bestQ = best;
  // 升温不靠「等真实时间」：deviceTick 只管装置演化，温度的实时演化是另一个 900 ms 轮询。
  // 这里直接把瓶温推到 112 °C（水已沸腾，饱和蒸汽压 ≈ 150 kPa），装置下一拍就会算表压。
  window.__stLab.setState((s) => ({ items: s.items.map((it) => (it.instance_id === flask
    ? { ...it, temperature_K: 385.15 } : it)) }));
  let ejected = null;
  let peak = 0;
  const trace = [];
  for (let i = 0; i < 40; i++) {
    window.__stLab.getState().deviceTick(0.05);
    const st = window.__stLab.getState();
    const v = window.__stDev && window.__stDev().vessels[flask];
    if (v) peak = Math.max(peak, v.gauge_kPa ?? 0);
    const sp = st.items.find((x) => x.instance_id === stopper);
    trace.push([i, +(v?.gauge_kPa ?? 0).toFixed(2), Boolean(sp?.eject)]);
    if (sp?.eject) { ejected = sp.eject; break; }
  }
  window.__peak = peak;
  window.__trace = trace;
  return { flask, stopper, tube, q: j?.seal_quality, bestQ, peak: window.__peak, trace: window.__trace, ejected };
});
console.log('setup', JSON.stringify(setup));

if (!setup.ejected) {
  console.log('!! 没有出现塞飞：检查 stopper_hold_kPa 与加热时长');
} else {
  await page.evaluate(() => window.__stStage.debugView(2.2, { x: -120, y: 160, z: 0 }));
  const traj = [];
  for (let k = 0; k < 12; k++) {
    await drive(2);
    const p = await page.evaluate((id) => {
      const st = window.__stLab.getState();
      const it = st.items.find((x) => x.instance_id === id);
      return it ? { x: +it.x_mm.toFixed(1), z: +it.z_mm.toFixed(1), eject: Boolean(it.eject) } : null;
    }, setup.stopper);
    traj.push(p);
    if (k === 2) await page.screenshot({ path: '/tmp/eject-air.png' });
    await page.waitForTimeout(120);
  }
  console.log('trajectory', JSON.stringify(traj));
  await page.waitForTimeout(1200);
  await drive(4);
  const rest = await page.evaluate((id) => {
    const st = window.__stLab.getState();
    const it = st.items.find((x) => x.instance_id === id);
    return it ? { x: +it.x_mm.toFixed(1), z: +it.z_mm.toFixed(1), eject: Boolean(it.eject) } : null;
  }, setup.stopper);
  console.log('rest', JSON.stringify(rest));
  await page.screenshot({ path: '/tmp/eject-rest.png' });
}
console.log('errors', errors.length ? errors.join(' | ') : 'none');
await browser.close();
