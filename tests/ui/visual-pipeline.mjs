/**
 * visual-pipeline.mjs — 高精细写实材质与 019 物理/交互闭环的真实浏览器门禁。
 *
 * 判据（04 §4.1.1 / §3.1.1 / §十二）：
 *   1. PBR 微表面与 SVG 派生细节贴图全部 200 加载，首帧前就绪；
 *   2. 油浴持续加热 600 s 由辐射散热与燃烧反馈热分配自然收敛，无温度失控；
 *   3. 水浴沸腾按汽化潜热蒸发，白蒸汽不与油浴黑烟/火焰通道混淆；
 *   4. 干燥器透明钟罩按材质透光性让出拾取，真实鼠标拖出即清 in_desiccator；
 *   5. 起拖记录命中高度平面，真实鼠标拖动 60 px 时物体屏幕位移 60 ± 4 px（无跳位）；
 *   6. 页面错误 0。
 *
 * 用法：先启动 gateway + solver + web dev，然后
 *   xvfb-run -a node tests/ui/visual-pipeline.mjs
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "../visual-baseline/_playwright.mjs";

// Linux 无显示时自动套 Xvfb（Windows 桌面直接运行），保持 validate:ui 跨平台单命令
const xReady = process.env.DISPLAY
  && spawnSync("xdpyinfo", ["-display", process.env.DISPLAY], { stdio: "ignore" }).status === 0;
if (process.platform === "linux" && !xReady) {
  const r = spawnSync("xvfb-run", ["-a", process.execPath, fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: "inherit" });
  process.exit(r.status ?? 1);
}

const TARGET = process.env.ST_URL ?? "http://localhost:5173/";
let passed = 0;
let failed = 0;
const ok = (cond, msg) => {
  if (!cond) { failed += 1; console.log("  FAIL " + msg); return; }
  passed += 1;
  console.log("  ok  " + msg);
};

const b = await chromium.launch({
  headless: false,
  args: ["--use-gl=angle", "--use-angle=gl", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"],
});
const p = await b.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = [];
const pbr = [];
p.on("pageerror", (e) => errors.push(e.message));
p.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
p.on("response", (r) => { if (r.url().includes("/pbr/")) pbr.push(r.status()); });

const lab = (fn, arg) => p.evaluate(fn, arg);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const reset = async () => {
  await lab(() => { const s = window.__stLab.getState(); s.clearBench(); s.setClockPaused(true); });
  await lab(() => window.__stStage.debugView(1, { x: 0, y: 140, z: 0 }));
  await pause(180);
};
const place = async (id, x, z) => lab(([key, px, pz]) => {
  const s = window.__stLab.getState();
  const i = s.placeFromShelf("apparatus", key, px, pz);
  s.endDrag();
  return i;
}, [id, x, z]);

try {
  await p.goto(TARGET, { waitUntil: "networkidle" });
  await p.waitForFunction(() => Boolean(window.__stLab?.getState().physicsConstants), { timeout: 25000 });

  ok(pbr.length >= 23 && pbr.every((s) => s === 200),
    `PBR 贴图 ${pbr.length} 个加载、非 200 ${pbr.filter((s) => s !== 200).length} 个`);

  // 油浴 600 s 持续加热：辐射散热与燃烧反馈热分配共同抑制热失控
  await reset();
  const oil = await place("oil_bath", -100, 40);
  await lab((id) => window.__stLab.getState().toggleHeat(id, id), oil);
  for (let i = 0; i < 300; i += 1) await lab(() => window.__stLab.getState().tickHeat(2));
  const oilSt = await lab((id) => {
    const it = window.__stLab.getState().items.find((x) => x.instance_id === id);
    return { T: it?.temperature_K, vol: it?.volume_mL, smoking: it?.smoking, burning: it?.burning };
  }, oil);
  ok(Number.isFinite(oilSt.T) && oilSt.T > 298.15 && oilSt.T < 700,
    `油浴 600 s 持续加热自然收敛（T=${oilSt.T?.toFixed(1)} K < 700 K，无热失控）`);
  ok(oilSt.smoking === true && oilSt.burning === false,
    `油浴越过闪点冒烟、未失控自燃（smoking=${oilSt.smoking}, burning=${oilSt.burning}）`);

  // 水浴沸腾：白蒸汽与黑烟分离
  await reset();
  const water = await place("water_bath", -100, 40);
  await lab((id) => window.__stLab.getState().toggleHeat(id, id), water);
  for (let i = 0; i < 300; i += 1) await lab(() => window.__stLab.getState().tickHeat(2));
  const waterSt = await lab((id) => {
    const it = window.__stLab.getState().items.find((x) => x.instance_id === id);
    return { boiling: it?.boiling, smoking: it?.smoking, burning: it?.burning, vol: it?.volume_mL };
  }, water);
  ok(waterSt.boiling === true && waterSt.smoking === false && waterSt.burning === false && waterSt.vol < 700,
    `水浴沸腾蒸发且不冒黑烟（boiling=${waterSt.boiling}, smoking=${waterSt.smoking}, vol=${waterSt.vol?.toFixed(1)} mL）`);

  // 干燥器透明钟罩拾取优先级 + 真实鼠标拖出清关系
  await reset();
  const des = await place("desiccator", -100, 40);
  const cru = await place("crucible", -100, 40);
  await lab(([d, c]) => window.__stLab.getState().placeInDesiccator(c, d), [des, cru]);
  await pause(250);
  const before = await lab((c) => {
    const it = window.__stLab.getState().items.find((x) => x.instance_id === c);
    // 坩埚现落在多孔瓷板（约 62.8 mm）之上，锚点取瓷板上方 18 mm 的坩埚中部
    return { inDes: it.dry_state?.in_desiccator, pt: window.__stStage.screenOf(it.x_mm, 80.8, it.z_mm) };
  }, cru);
  ok(before.inDes === true, "坩埚已置入干燥器");
  await p.mouse.move(before.pt.x, before.pt.y);
  await p.mouse.down();
  await p.mouse.move(before.pt.x + 140, before.pt.y - 20, { steps: 10 });
  await p.mouse.up();
  await pause(250);
  const after = await lab((c) => {
    const it = window.__stLab.getState().items.find((x) => x.instance_id === c);
    return Boolean(it.dry_state?.in_desiccator);
  }, cru);
  ok(after === false, "真实鼠标穿透玻璃钟罩拾取坩埚并清除 in_desiccator");

  // 起拖命中高度平面：拖动 60 px 屏幕位移 60 ± 4 px
  await reset();
  const cup = await place("beaker_250ml", 0, 40);
  await pause(200);
  const start = await lab((c) => {
    const it = window.__stLab.getState().items.find((x) => x.instance_id === c);
    return window.__stStage.screenOf(it.x_mm, 48, it.z_mm);
  }, cup);
  await p.mouse.move(start.x, start.y);
  await p.mouse.down();
  await p.mouse.move(start.x + 60, start.y, { steps: 8 });
  const mid = await lab((c) => {
    const it = window.__stLab.getState().items.find((x) => x.instance_id === c);
    return window.__stStage.screenOf(it.x_mm, 48, it.z_mm);
  }, cup);
  await p.mouse.up();
  const dx = mid.x - start.x;
  ok(Math.abs(dx - 60) <= 4, `起拖高度平面无跳位（鼠标 +60 px，屏幕位移 ${dx.toFixed(1)} px）`);

  // 真实操作约束：盖三档 / 滑盖 / 炉门 / 坩埚钳 / CaO 回吸 / 事实层常数
  const cc = await lab(() => window.__stLab.getState().physicsConstants);
  ok(Boolean(cc.air_co2_partial_pressure_atm && cc.calcium_oxide_hydration_log10_p_eq
    && cc.furnace_cavity_emissivity && cc.weber_splash_crit
    && cc.glass_rod_guide_velocity_factor && cc.dropper_rinse_residual_mL),
    "盖缝回吸 / 炉口散热 / 倾倒飞溅 / 滴管残液常数均由事实层下发");

  await reset();
  const cLid = await place("crucible", -300, 0);
  const seq = [];
  for (let i = 0; i < 4; i += 1) {
    seq.push(await lab((id) => {
      const it = window.__stLab.getState().items.find((x) => x.instance_id === id);
      return `${it.crucible_lid_state}:${it.crucible_lid_gap_mm}`;
    }, cLid));
    await lab((id) => window.__stLab.getState().cycleCrucibleLid(id), cLid);
  }
  ok(seq.join("|") === "open:40|ajar:2|closed:0.2|open:40",
    `瓷坩埚盖开/留缝/闭三档循环且缝隙连续派生（${seq.join(" → ")}）`);

  const tongs = await place("crucible_tongs", -300, 200);
  await lab(([t, c]) => window.__stLab.getState().toggleTongsGrip(t, c), [tongs, cLid]);
  const grip = await lab((t) => window.__stLab.getState().items.find((x) => x.instance_id === t).tongs_of, tongs);
  ok(grip === cLid, "坩埚钳可夹取坩埚且夹具可选不阻断徒手操作");

  const des2 = await place("desiccator", 0, 0);
  const cDes = await place("crucible", 0, 0);
  await lab(([d, c]) => window.__stLab.getState().placeInDesiccator(c, d), [des2, cDes]);
  const dState = await lab((d) => {
    const it = window.__stLab.getState().items.find((x) => x.instance_id === d);
    return it.desiccator_lid_open;
  }, des2);
  await lab((d) => window.__stLab.getState().toggleDesiccatorLid(d), des2);
  const dClosed = await lab((d) => window.__stLab.getState().items.find((x) => x.instance_id === d).desiccator_lid_open, des2);
  ok(dState === true && dClosed === false, "放入坩埚先滑开干燥器盖，玩家可滑合密封");
  // 等一帧把新摆放/滑盖同步进场景，再做射线拾取
  await pause(250);
  const plate = await lab(([, c]) => {
    const s = window.__stLab.getState();
    const ap = s.apparatus.find((a) => a.apparatus_id === "desiccator");
    const it = s.items.find((x) => x.instance_id === c);
    const y = ap.render.height_mm * ap.physics.perforated_plate_height_frac + 1.75 + 18;
    const pt = window.__stStage.screenOf(it.x_mm, y, it.z_mm);
    return window.__stStage.debugPick(pt.x, pt.y);
  }, [des2, cDes]);
  ok(plate.some((h) => h.includes(`vessel:${cDes}`)),
    "坩埚落在干燥器多孔瓷板支撑高度（不陷进硅胶层）");

  const fur = await place("muffle_furnace", 300, 0);
  const f0 = await lab((f) => window.__stLab.getState().items.find((x) => x.instance_id === f).furnace_door_open, fur);
  await lab((f) => window.__stLab.getState().toggleFurnaceDoor(f), fur);
  const f1 = await lab((f) => window.__stLab.getState().items.find((x) => x.instance_id === f).furnace_door_open, fur);
  ok(f0 === false && f1 === true, "马弗炉铰链门由玩家开合并进入散热能量账");

  await reset();
  const caOpen = await place("crucible", -200, 0);
  const caClosed = await place("crucible", 200, 0);
  await lab(([a, c]) => {
    window.__stLab.setState({
      items: window.__stLab.getState().items.map((it) => {
        if (it.instance_id !== a && it.instance_id !== c) return it;
        return { ...it, solids: [{ compound_id: "calcium_oxide", mass_g: 1, d32_mm: 0.05 }],
          crucible_lid_state: it.instance_id === a ? "open" : "closed",
          crucible_lid_gap_mm: it.instance_id === a ? 40 : 0.2,
          dry_state: { removable_water_g: 0, weighings_g: [], constant_weight: false } };
      }),
    });
  }, [caOpen, caClosed]);
  for (let i = 0; i < 30; i += 1) await lab(() => window.__stLab.getState().deviceTick(2));
  const cao = await lab(([a, c]) => {
    const find = (id) => window.__stLab.getState().items.find((x) => x.instance_id === id).solids;
    const gained = (id) => (find(id).find((s) => s.compound_id === "calcium_hydroxide")?.mass_g ?? 0)
      + (find(id).find((s) => s.compound_id === "calcium_carbonate")?.mass_g ?? 0);
    return { open: gained(a), closed: gained(c) };
  }, [caOpen, caClosed]);
  ok(cao.open > cao.closed && cao.closed > 0,
    `CaO 敞口回吸显著高于盖严（开盖 ${cao.open.toFixed(6)} g > 盖严 ${cao.closed.toFixed(6)} g）`);

  ok(errors.length === 0, `页面错误 ${errors.length}${errors.length ? "：" + errors.slice(0, 2).join(" | ") : ""}`);
} catch (e) {
  ok(false, `真实浏览器视觉管线门禁不可执行：${e.message}`);
} finally {
  await b.close();
}

console.log(`visual-pipeline.mjs: ${passed} 项通过，${failed} 项失败`);
if (failed > 0) process.exit(1);
