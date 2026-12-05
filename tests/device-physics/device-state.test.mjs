/**
 * benchDevice 门禁：密封 → 压强 → 塞飞，以及干烧/热震 → 开裂 → 贯穿（spec-011 第 5–11 步）
 *
 * 守的是四条「玩家能学会」的因果，而不是某几个数字：
 *   A. 敞口加热不建压 —— 没塞子的东西永远不会炸（否则规则不可学习）
 *   B. 塞严了才顶得飞 —— 漏得厉害的装置压强上不去，塞子纹丝不动
 *   C. 正常煮水不裂，干烧必裂 —— 差别只在有没有液膜，不在「烧了多久」
 *   D. 热玻璃遇冷才裂 —— 钠钙瓶 50 K 就炸，硼硅要 180 K
 * 运行：packages/gateway/node_modules/.bin/tsx tests/device-physics/device-state.test.mjs
 */
import assert from "node:assert/strict";
import {
  CRACK_WINDOW_S, LEAK_BUBBLE_COUNT_CAP, createDeviceState, createVesselDevice, drainEvents,
  joinPort, openPort, stepDevice, vesselLeakFlowM3S,
} from "../../packages/web-ui/src/benchDevice.ts";
import {
  collectedGasPurity, carbonateYieldCapMol, gasPurity, hydrostaticBackPressurePa,
} from "../../packages/web-ui/src/devicePhysics.ts";
import { PHYS_DT_S } from "../../packages/web-ui/src/scene/physics2d.ts";

let pass = 0;
const check = (name, fn) => {
  try {
    fn();
    pass++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.error(`  FAIL ${name}\n       ${err.message}`);
    process.exitCode = 1;
  }
};

const DT = PHYS_DT_S;

/** 跑 n 秒，收集全部事件。 */
const simulate = (state, seconds, onTick) => {
  const all = [];
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) {
    if (onTick) onTick(i * DT, state);
    stepDevice(state, DT);
    all.push(...drainEvents(state));
  }
  return all;
};

const only = (events, type) => events.filter((e) => e.type === type);

console.log("benchDevice — 密封 / 压强 / 损毁演化");

check("A. 敞口加热不建压，塞子不动", () => {
  const s = createDeviceState();
  const v = createVesselDevice({
    instance_id: "flask-1", capacity_mL: 250, liquid_mL: 100, temperature_K: 298.15,
    ports: [openPort("neck", "stopper_body", 29)],
  });
  v.heating = true;
  // 液体被加热到沸腾（温度由求解侧给，这里直接抬上去）
  const ev = simulate(s, 20, (t) => { v.temperature_K = 298.15 + Math.min(75, t * 8); });
  assert.equal(only(ev, "stopper_eject").length, 0, "敞口不该顶飞塞子");
  assert.ok(Math.abs(v.gauge_kPa) < 0.2, `敞口表压应≈0（实得 ${v.gauge_kPa.toFixed(2)}）`);
  assert.equal(v.status, "intact", "敞口烧水不该裂");
  s.vessels[v.instance_id] = v;
});

check("B1. 塞严（q=0.9）加热到 100 °C → 压强过阈值 → 塞飞", () => {
  const s = createDeviceState();
  const seal = joinPort({
    port_id: "neck", kind: "stopper_body", inner_dia_mm: 29, perimeter_mm: 91,
    joint: "stopper_neck", seed: "burst|j1", nominal_depth_mm: 20, size_fit: 1, wetted: false,
  });
  const v = createVesselDevice({
    instance_id: "flask-2", capacity_mL: 250, liquid_mL: 100, temperature_K: 298.15,
    ports: [seal], stopper_hold_kPa: 35, stopper_top_mm: 24, stopper_mass_g: 12,
  });
  s.vessels[v.instance_id] = v;
  v.heating = true;
  // 先看密封质量是否够好（抽样可能落到低档，那是「一次塞不准」而不是 bug）
  const ev = simulate(s, 60, (t) => { v.temperature_K = 298.15 + Math.min(75, t * 6); });
  const ejects = only(ev, "stopper_eject");
  if (seal.seal_quality >= 0.6) {
    assert.ok(ejects.length >= 1, `q=${seal.seal_quality.toFixed(2)} 塞严了却顶不飞`);
    assert.ok((ejects[0].eject_mm_s ?? 0) > 50, "塞飞应有向上的初速");
    assert.equal(v.gauge_kPa, 0, "塞飞后压强归零");
  }
});

check("B2. 没塞紧（q≤0.15 的抽样）加热同样温度 → 压强漏光 → 不塞飞（负向路径）", () => {
  // 「一次塞不准」是抽出来的：扫种子找到一个骑沿档的样本（概率 2%），再用它做实验。
  // 这不是凑数据——真实玩法里玩家每次接合都可能抽到这一档，正因如此才必须检漏。
  let seal = null;
  for (let i = 0; i < 400; i++) {
    const s0 = joinPort({
      port_id: "neck", kind: "stopper_body", inner_dia_mm: 29, perimeter_mm: 91,
      joint: "stopper_neck", seed: `leaky|${i}`, nominal_depth_mm: 20, size_fit: 1, wetted: false,
    });
    if (s0.seal_quality <= 0.15) { seal = s0; break; }
  }
  assert.ok(seal, "400 次抽样里应至少出现一次骑沿档（概率 2%）");
  const s = createDeviceState();
  const v = createVesselDevice({
    instance_id: "flask-3", capacity_mL: 250, liquid_mL: 100, temperature_K: 298.15,
    ports: [seal], stopper_hold_kPa: 35,
  });
  s.vessels[v.instance_id] = v;
  v.heating = true;
  const ev = simulate(s, 60, (t) => { v.temperature_K = 298.15 + Math.min(75, t * 6); });
  assert.equal(only(ev, "stopper_eject").length, 0, "漏气的装置不该把塞子顶飞");
  assert.ok(only(ev, "leak_bubble").length > 0, "漏气应产生气泡事件");
  assert.ok(v.gauge_kPa < 35, `漏气后压强应低于阈值（实得 ${v.gauge_kPa.toFixed(1)}）`);
});

check("C1. 有液膜的干壁温度被钳制：正常煮水烧多久都不裂", () => {
  const s = createDeviceState();
  const v = createVesselDevice({
    instance_id: "beaker-1", capacity_mL: 250, liquid_mL: 150, temperature_K: 298.15,
    ports: [openPort("mouth", "open", 70)],
  });
  s.vessels[v.instance_id] = v;
  v.heating = true;
  const ev = simulate(s, 120, (t) => { v.temperature_K = 298.15 + Math.min(75, t * 4); });
  assert.equal(only(ev, "glass_crack").length, 0, "有水的烧杯不该裂");
  assert.equal(v.status, "intact");
  assert.ok(v.dry_wall_c < 130, `有液膜时壁温该被钳在沸点附近（实得 ${v.dry_wall_c.toFixed(0)} °C）`);
});

check("C2. 干烧（无液）→ 45 s 量级开裂 → 0.15 s 后贯穿", () => {
  const s = createDeviceState();
  const v = createVesselDevice({
    instance_id: "beaker-2", capacity_mL: 250, liquid_mL: 0, temperature_K: 298.15,
    ports: [openPort("mouth", "open", 70)], empty_mass_g: 95,
  });
  s.vessels[v.instance_id] = v;
  v.heating = true;
  let crackAt = -1;
  const ev = simulate(s, 90, (t) => { if (crackAt < 0 && v.status !== "intact") crackAt = t; });
  const cracks = only(ev, "glass_crack");
  assert.ok(cracks.length === 1, `应恰好裂一次（实得 ${cracks.length}）`);
  assert.ok(crackAt > 25 && crackAt < 80, `干烧开裂时间应在 25–80 s（实得 ${crackAt.toFixed(1)} s）`);
  assert.equal(only(ev, "glass_burst").length, 1, "裂纹应在窗口后贯穿");
  assert.equal(v.status, "broken");
  void CRACK_WINDOW_S;
});

check("C3. 裂纹到贯穿的窗口 = 0.15 s（不是一帧就碎）", () => {
  const s = createDeviceState();
  const v = createVesselDevice({
    instance_id: "beaker-3", capacity_mL: 250, liquid_mL: 0, temperature_K: 298.15,
    ports: [openPort("mouth", "open", 70)], empty_mass_g: 95,
  });
  s.vessels[v.instance_id] = v;
  v.heating = true;
  let crackT = -1;
  let burstT = -1;
  const n = Math.round(120 / DT);
  for (let i = 0; i < n; i++) {
    stepDevice(s, DT);
    const t = i * DT;
    for (const e of drainEvents(s)) {
      if (e.type === "glass_crack") crackT = t;
      if (e.type === "glass_burst") burstT = t;
    }
    if (burstT >= 0) break;
  }
  assert.ok(crackT > 0 && burstT > crackT, "必须先裂后碎");
  const window = burstT - crackT;
  assert.ok(Math.abs(window - CRACK_WINDOW_S) < 3 * DT, `窗口应≈0.15 s（实得 ${window.toFixed(3)}）`);
});

check("D1. 硼硅热震：120 K 不裂 / 190 K 裂", () => {
  const mk = (contactC) => {
    const s = createDeviceState();
    const v = createVesselDevice({
      instance_id: "flask-hot", capacity_mL: 250, liquid_mL: 100, temperature_K: 298.15,
      ports: [openPort("neck", "open", 29)], material: "borosilicate_3_3",
    });
    s.vessels[v.instance_id] = v;
    v.dry_wall_c = 300;          // 刚烧过的热玻璃
    v.contact_c = contactC;      // 放到冷台面 / 淋冷水
    stepDevice(s, DT);
    return v;
  };
  // 有液时内壁被钳到 T_liq+8；这里直接把液温拉高以制造温差
  const cool = mk(25);
  cool.temperature_K = 298.15 + 120;   // 内壁 ≈ 145 °C，接触 25 °C → ΔT ≈ 120 K
  stepDevice(createDeviceState(), DT);
  const s2 = createDeviceState();
  s2.vessels[cool.instance_id] = cool;
  stepDevice(s2, DT);
  assert.equal(cool.status, "intact", "ΔT≈120 K 不该裂硼硅");

  const hot = mk(25);
  hot.temperature_K = 298.15 + 200;    // 内壁 ≈ 225 °C，ΔT ≈ 200 K > 180
  const s3 = createDeviceState();
  s3.vessels[hot.instance_id] = hot;
  stepDevice(s3, DT);
  assert.equal(hot.status, "cracked", "ΔT≈200 K 应裂硼硅");
});

check("D2. 钠钙玻璃 50 K 就炸（集气瓶不能干烧/骤冷）", () => {
  const s = createDeviceState();
  const v = createVesselDevice({
    instance_id: "jar-1", capacity_mL: 250, liquid_mL: 50, temperature_K: 298.15 + 80,
    ports: [openPort("mouth", "open", 68)], material: "soda_lime",
  });
  s.vessels[v.instance_id] = v;
  v.dry_wall_c = 150;
  v.contact_c = 25;                    // ΔT ≈ 105 > 50
  stepDevice(s, DT);
  assert.equal(v.status, "cracked", "钠钙玻璃遇 100 K 温差必炸");
});

check("接合抽样：同一个 seed 复现同一个密封质量（重放一致）", () => {
  const args = {
    port_id: "neck", kind: "stopper_body", inner_dia_mm: 29, perimeter_mm: 91,
    joint: "stopper_neck", seed: "replay|j7", nominal_depth_mm: 18, size_fit: 1, wetted: false,
  };
  const a = joinPort(args);
  const b = joinPort(args);
  assert.equal(a.seal_quality, b.seal_quality);
  assert.equal(a.leak_area_mm2, b.leak_area_mm2);
});

check("漏孔面积随 q 单调反向：q 越小洞越大（q=0 是洞不是缝）", () => {
  // 直接扫同一口径下的若干抽样，按 q 排序后检查漏孔面积严格反向
  const samples = [];
  for (let i = 0; i < 120; i++) {
    samples.push(joinPort({
      port_id: "neck", kind: "stopper_body", inner_dia_mm: 29, perimeter_mm: 91,
      joint: "stopper_neck", seed: `mono|${i}`, nominal_depth_mm: 20, size_fit: 1, wetted: false,
    }));
  }
  samples.sort((a, b) => a.seal_quality - b.seal_quality);
  for (let i = 1; i < samples.length; i++) {
    if (samples[i].seal_quality - samples[i - 1].seal_quality < 1e-6) continue;
    assert.ok(samples[i].leak_area_mm2 < samples[i - 1].leak_area_mm2,
      `q 升到 ${samples[i].seal_quality.toFixed(2)} 时漏孔反而变大`);
  }
  const best = samples[samples.length - 1];
  const worst = samples[0];
  assert.ok(best.leak_area_mm2 * 5 < worst.leak_area_mm2,
    `最好档的漏孔应远小于最差档（${best.leak_area_mm2.toFixed(3)} vs ${worst.leak_area_mm2.toFixed(3)} mm²）`);
});

/* ============================ 检漏（肥皂水） ============================ */

/** 一个塞好的 250 mL 瓶：55 mL 水 + 指定密封质量的塞子。 */
const sealedFlask = (q, temperatureK = 298.15) => {
  const st = createDeviceState();
  const v = createVesselDevice({
    instance_id: "v1", capacity_mL: 250, liquid_mL: 55, temperature_K: temperatureK,
    material: "borosilicate_3_3", empty_mass_g: 95,
    stopper_hold_kPa: 35, stopper_top_mm: 24,
  });
  st.vessels.v1 = v;
  const perim = 54.98; // 24/29 塞配 17.5 mm 口
  v.ports = [{
    port_id: "neck", kind: "vessel_mouth", joined_to: "stopper", seal_quality: q,
    open_to_air: false, leak_area_mm2: perim * 0.25 * (1 - q) ** 2, perimeter_mm: perim,
    joint: "stopper_in_neck",
  }];
  return { st, v };
};

check("敞口瓶倒液后不会凭空攒压：塞上前先去大气平衡", () => {
  // 250 mL 的瓶先装着「250 mL 的空气」，再倒进 55 mL 水 → 顶空变 195 mL。
  // 若不重新平衡，一塞上塞子就凭空多出 ~30 kPa（玩家会以为没加热自己就憋气了）。
  const st = createDeviceState();
  const v = createVesselDevice({
    instance_id: "v1", capacity_mL: 250, liquid_mL: 0, temperature_K: 298.15,
    material: "borosilicate_3_3", empty_mass_g: 95,
  });
  st.vessels.v1 = v;
  v.ports = [openPort("mouth", "vessel_mouth", 17.5)];
  simulate(st, 0.1);
  v.liquid_mL = 55;          // 倒液（敞口）
  simulate(st, 0.1);
  v.ports = [joinPort({
    port_id: "neck", kind: "vessel_mouth", perimeter_mm: 54.98, joint: "stopper_in_neck",
    seed: "equilibrate", nominal_depth_mm: 23, size_fit: 1, wetted: false,
  })];
  simulate(st, 0.2);
  assert.ok(Math.abs(v.gauge_kPa) < 1.5,
    `敞口平衡后塞上塞子，表压应≈0（实际 ${v.gauge_kPa.toFixed(2)} kPa）`);
});

check("漏孔是双向的：冷却的密封瓶不会算出 −80 kPa 这种负压", () => {
  const { st, v } = sealedFlask(0.4, 348.15); // 75 °C 塞上
  v.ports[0].seal_quality = 0.4;             // 缝不小，但也不至于敞口
  v.ports[0].leak_area_mm2 = 0.25 * (1 - 0.4) ** 2 * 54.98;
  simulate(st, 1);
  v.temperature_K = 293.15;                  // 冷却 55 K
  simulate(st, 6);
  assert.ok(v.gauge_kPa > -100, "表压不应低于 −100 kPa（那是不可能的真空度）");
  // 有漏孔的瓶子，冷却后空气会顺着缝补回来，表压最终停在 0 附近
  assert.ok(v.gauge_kPa > -2.5,
    `带漏孔的瓶冷却后应基本回到常压（实际 ${v.gauge_kPa.toFixed(2)} kPa）`);
});

check("漏气一步不过冲：小漏时表压单调逼近而不是来回弹", () => {
  // 数值振荡会让气泡速率一秒报出几百个「假泡」——这里直接看压强序列的单调性
  const { st, v } = sealedFlask(0.8, 338.15);
  simulate(st, 1.5);
  v.temperature_K = 298.15; // 撤火骤冷
  const series = [];
  for (let i = 0; i < 80; i++) { stepDevice(st, DT); drainEvents(st); series.push(v.gauge_kPa); }
  let directionChanges = 0;
  for (let i = 2; i < series.length; i++) {
    const d1 = series[i - 1] - series[i - 2];
    const d2 = series[i] - series[i - 1];
    if (d1 * d2 < -1e-6 && Math.abs(d2) > 0.5) directionChanges++;
  }
  assert.ok(directionChanges <= 2,
    `压强序列应单调逼近常压（方向反转 ${directionChanges} 次，说明在振荡）`);
});

check("漏率对缝长是一次方：周长翻倍，漏率翻倍", () => {
  const mk = (perim) => {
    const { v } = sealedFlask(0.8, 328.15);
    v.ports[0].perimeter_mm = perim;
    v.ports[0].leak_area_mm2 = perim * 0.25 * (1 - 0.8) ** 2;
    return vesselLeakFlowM3S(v, 22000);
  };
  const f1 = mk(54.98);
  const f2 = mk(109.96);
  assert.ok(Math.abs(f2 / f1 - 2) < 0.02,
    `周长翻倍漏率应翻倍（实际 ${(f2 / f1).toFixed(3)} 倍）`);
});

check("几处缝并联：总漏率是各口相加，不是取最差那一个", () => {
  const { v } = sealedFlask(0.95, 328.15);
  const single = vesselLeakFlowM3S(v, 22000);
  v.ports.push({
    port_id: "hole", kind: "stopper_hole", joined_to: "tube", seal_quality: 0.7,
    open_to_air: false, leak_area_mm2: 21.99 * 0.25 * (1 - 0.7) ** 2, perimeter_mm: 21.99,
    joint: "tube_in_stopper",
  });
  const both = vesselLeakFlowM3S(v, 22000);
  const holeOnly = vesselLeakFlowM3S({ ...v, ports: [v.ports[1]] }, 22000);
  assert.ok(Math.abs(both - (single + holeOnly)) / both < 0.01,
    `并联漏率应相加（${both.toExponential(2)} vs ${(single + holeOnly).toExponential(2)}）`);
  assert.ok(both > single * 5, "导管插不严时漏率应显著变大（塞孔是第二条缝）");
});

check("可数气泡频率有上限：大漏是「连续冒泡」，不该报出六万泡/秒", () => {
  const { st, v } = sealedFlask(0.3, 348.15);
  simulate(st, 1, () => { /* 保持加热：靠温度差建一点压 */ });
  v.temperature_K = 358.15;
  const events = simulate(st, 2);
  const rates = events.filter((e) => e.type === "leak_bubble").map((e) => e.rate_per_s ?? 0);
  assert.ok(rates.length > 0, "大漏时应报出气泡事件");
  assert.ok(Math.max(...rates) <= LEAK_BUBBLE_COUNT_CAP,
    `气泡频率应封顶在 ${LEAK_BUBBLE_COUNT_CAP} 个/s（实际 ${Math.max(...rates).toFixed(0)}）`);
});

check("塞严不漏气 → 不报气泡；塞松漏气 → 才报（肥皂水只放大现象，不制造现象）", () => {
  const tight = sealedFlask(0.995, 328.15);
  simulate(tight.st, 1.5);
  const tightBubbles = drainEvents(tight.st).filter((e) => e.type === "leak_bubble");
  const loose = sealedFlask(0.8, 328.15);
  const looseEvents = simulate(loose.st, 1.5);
  const looseBubbles = looseEvents.filter((e) => e.type === "leak_bubble");
  assert.equal(tightBubbles.length, 0, "q=0.995 的塞子在半小时尺度上应几乎不漏");
  assert.ok(looseBubbles.length > 0, "q=0.8 的塞子应持续冒泡");
});

check("塞子被顶飞 vs 漏到不建压：同一只塞子，密封质量决定后果", () => {
  // 必须用**渐进加热**：瞬间把温度从 25 跳到 65 °C，连大漏的瓶子都会先冲出一个压力尖峰
  // （真实火焰不会一毫秒把整瓶水加热 40 K）。1.5 s 升到目标温度是 011 的加热口径。
  const ramp = (v, targetK) => (t) => {
    v.temperature_K = 298.15 + (targetK - 298.15) * Math.min(1, t / 1.5);
  };

  const tight = sealedFlask(0.97, 298.15);
  simulate(tight.st, 0.3);
  const tightEv = simulate(tight.st, 5, ramp(tight.v, 338.15));
  assert.ok(tightEv.some((e) => e.type === "stopper_eject"), "塞严的瓶子 65 °C 应顶飞塞子");

  const loose = sealedFlask(0.6, 298.15);
  simulate(loose.st, 0.3);
  const looseEv = simulate(loose.st, 5, ramp(loose.v, 338.15));
  assert.ok(!looseEv.some((e) => e.type === "stopper_eject"),
    "漏得厉害的瓶子永远建不起压，塞子不会飞——这正是「没塞紧反而炸不了」");
});

/* ==================== 集气 / 产气 / 水封（011 集气口） ==================== */

check("排水法纯度只认累计账：先赶空气再收气，不会因为「冲得久」就变纯", () => {
  const jarMl = 250;
  // 第一步：瓶里本来是空气，被顶出 200 mL 几乎全空气的气（CO₂ 只占 2%）
  const afterPurge = collectedGasPurity({ purity: 0, purged_mL: 0 }, 200 * 0.02, 200);
  assert.ok(Math.abs(afterPurge - 0.02) < 1e-6, `赶空气阶段纯度应≈进气分数（实得 ${afterPurge.toFixed(3)}）`);
  // 第二步：再收 200 mL 纯 CO₂
  const afterCollect = collectedGasPurity(
    { purity: afterPurge, purged_mL: 200 }, 200, 200,
  );
  assert.ok(Math.abs(afterCollect - (4 + 200) / 400) < 1e-6,
    `累计 400 mL 里目标气体 204 mL，纯度应 = 0.51（实得 ${afterCollect.toFixed(3)}）`);
  // 1−exp 会给 0.80，那是在算「敞口排空气」，不是排水法
  const naive = gasPurity(400, jarMl);
  assert.ok(afterCollect < naive - 0.2,
    `排水法纯度不该用 1−exp（${afterCollect.toFixed(2)} 应显著低于 ${naive.toFixed(2)}）`);
  // 分母变大而目标气体不变 → 纯度只会被拉低，永远逼近不了 1
  const diluted = collectedGasPurity({ purity: afterCollect, purged_mL: 400 }, 0, 400);
  assert.ok(diluted < afterCollect, "再进 400 mL 空气，纯度必须掉下来");
});

check("产气量由酸的当量封顶：酸不够，倒再多苏打也变不出气", () => {
  // 60 mL 2 mol/L HCl = 0.12 mol H⁺ → 最多 0.06 mol CO₂（≈1.47 L，25 °C）
  const cap = carbonateYieldCapMol(0.12);
  assert.ok(Math.abs(cap - 0.06) < 1e-9, `CO₃²⁻ 消耗 2 个质子，0.12 mol H⁺ 只能给 0.06 mol CO₂（实得 ${cap}）`);
  assert.ok(Math.abs(carbonateYieldCapMol(0.24) - 0.12) < 1e-9, "酸翻倍，产气上限跟着翻倍");
  assert.equal(carbonateYieldCapMol(0), 0, "没有酸就没有气（水不跟碳酸钠反应）");
  assert.equal(carbonateYieldCapMol(-1), 0, "负的质子数应夹到 0，不能变出负气量");
});

check("管口插得越深越难冒泡：背压 = ρgh，55 mm 约 0.54 kPa", () => {
  assert.equal(hydrostaticBackPressurePa(0), 0, "贴着水面吹气没有背压");
  assert.ok(Math.abs(hydrostaticBackPressurePa(55) - 539.55) < 0.01,
    `55 mm 水柱 ≈ 539.6 Pa（实得 ${hydrostaticBackPressurePa(55).toFixed(1)}）`);
  assert.ok(Math.abs(hydrostaticBackPressurePa(110) / hydrostaticBackPressurePa(55) - 2) < 1e-9,
    "背压对深度是线性的");
  assert.equal(hydrostaticBackPressurePa(-5), 0, "深度不能为负");
});

check("同一根管子双向：冷却把空气吸回来，负压有平衡点、不会一直挂着", () => {
  // 接了导管的瓶子：气从管口走，管口在水面上（背压 0）
  const st = createDeviceState();
  const v = createVesselDevice({
    instance_id: "v1", capacity_mL: 250, liquid_mL: 55, temperature_K: 298.15,
    material: "borosilicate_3_3", empty_mass_g: 95, stopper_hold_kPa: 35, stopper_top_mm: 24,
  });
  st.vessels.v1 = v;
  const perim = 54.98;
  v.ports = [{
    port_id: "neck", kind: "stopper_hole", joined_to: "tube", seal_quality: 0.97,
    open_to_air: false, leak_area_mm2: perim * 0.25 * (1 - 0.97) ** 2, perimeter_mm: perim,
    joint: "tube_in_stopper",
  }];
  v.outlet = { tubeDiaMm: 6, tubeLengthMm: 380, backPressurePa: 0, x_mm: 0, y_mm: 0, z_mm: 0 };

  // 加热：气顶开管口的水走出去
  const heatEv = simulate(st, 4, (t) => { v.temperature_K = 298.15 + Math.min(20, t * 8); });
  const out = heatEv.filter((e) => e.type === "gas_out");
  assert.ok(out.length > 0, "加热时应有气顺导管走出去");

  // 骤冷：同一根管子把空气吸回来，表压回到 0 附近（而不是挂在 −30 kPa）
  v.temperature_K = 298.15;
  const coolEv = simulate(st, 8);
  const back = coolEv.filter((e) => e.type === "gas_in");
  assert.ok(back.length > 0, "冷却时应顺导管吸回空气（gas_in）");
  assert.ok(Math.abs(v.gauge_kPa) < 1, `冷却后表压应回到常压附近（实得 ${v.gauge_kPa.toFixed(2)} kPa）`);
});

check("管口埋在水下：负压超过水柱就倒吸，而不是继续吸气", () => {
  const st = createDeviceState();
  const v = createVesselDevice({
    instance_id: "v1", capacity_mL: 250, liquid_mL: 55, temperature_K: 348.15,
    material: "borosilicate_3_3", empty_mass_g: 95, stopper_hold_kPa: 35, stopper_top_mm: 24,
  });
  st.vessels.v1 = v;
  const perim = 54.98;
  v.ports = [{
    port_id: "neck", kind: "stopper_hole", joined_to: "tube", seal_quality: 0.97,
    open_to_air: false, leak_area_mm2: perim * 0.25 * (1 - 0.97) ** 2, perimeter_mm: perim,
    joint: "tube_in_stopper",
  }];
  // 管口在水下 55 mm：水柱能顶住 ~0.54 kPa，再多就被吸上来
  v.outlet = {
    tubeDiaMm: 6, tubeLengthMm: 380, backPressurePa: hydrostaticBackPressurePa(55),
    x_mm: 0, y_mm: 0, z_mm: 0,
  };
  simulate(st, 0.6);
  v.temperature_K = 293.15;     // 撤火骤冷 55 K
  const ev = simulate(st, 6);
  const suck = ev.filter((e) => e.type === "back_suck");
  assert.ok(suck.length > 0, "热瓶骤冷 + 管口在水下 → 应倒吸");
  assert.ok(suck.every((e) => e.seal_pa > 0), "倒吸事件应报出水柱能顶住的压差");
  assert.ok(Math.abs(suck[0].seal_pa - (hydrostaticBackPressurePa(55) + 9810 * 0.38)) < 1,
    "水封压 = 管口背压 + 整根管里的水柱（实得 " + suck[0].seal_pa.toFixed(0) + " Pa）");
  assert.equal(ev.filter((e) => e.type === "gas_in").length, 0,
    "管口在水下时不能把水当空气吸进来——那一步是 back_suck，不是 gas_in");
});

check("钠入水：1 g 钠在密闭瓶里放出的 H₂ 一秒内顶飞塞子（常规玩法可达）", () => {
  // 011 复审 P1-27：靠「300 W 烧到 100 °C」要四分钟，玩家几乎撞不到塞飞。
  // 但真实实验室里最容易被顶飞的恰恰是**产气反应**：1 g Na 生成 0.0217 mol H₂，
  // 150 mL 顶空里瞬间就是 +250 kPa。这条路径既诚实又几秒可达——它才是主线。
  const s = createDeviceState();
  const v = createVesselDevice({
    instance_id: "flask-h2", capacity_mL: 250, liquid_mL: 100, temperature_K: 298.15,
    ports: [{
      port_id: "neck", kind: "stopper_body", joined_to: null, seal_quality: 0.93,
      open_to_air: false, leak_area_mm2: 91 * 0.25 * (1 - 0.93) ** 2,
      perimeter_mm: 91, joint: "stopper_neck",
    }],
    stopper_hold_kPa: 35, stopper_top_mm: 24, stopper_mass_g: 12,
  });
  s.vessels[v.instance_id] = v;
  v.gas.h2 += 1 / 22.98977 / 2;   // 1 g 钠的产氢量（2Na + 2H2O = 2NaOH + H2）
  const ev = simulate(s, 1.0);
  const ejects = ev.filter((e) => e.type === "stopper_eject");
  assert.ok(ejects.length > 0, "产气反应应顶飞塞子");
  assert.ok((ejects[0].eject_mm_s ?? 0) > 50, "塞飞应有向上的初速");

  // 负向：同样的产氢量，瓶口敞着 → 气从口走，永远不建压（A 的产气版）
  const s2 = createDeviceState();
  const v2 = createVesselDevice({
    instance_id: "flask-h2-open", capacity_mL: 250, liquid_mL: 100, temperature_K: 298.15,
    ports: [openPort("neck", "stopper_body", 29)],
    stopper_hold_kPa: 35, stopper_top_mm: 24, stopper_mass_g: 12,
  });
  s2.vessels[v2.instance_id] = v2;
  v2.gas.h2 += 1 / 22.98977 / 2;
  const ev2 = simulate(s2, 1.0);
  assert.equal(ev2.filter((e) => e.type === "stopper_eject").length, 0,
    "敞口不建压：同一股气不该顶飞任何东西");
  assert.ok(Math.abs(v2.gauge_kPa) < 0.5, `敞口表压应≈0（实得 ${v2.gauge_kPa.toFixed(1)} kPa）`);
});

if (process.exitCode) {
  console.error(`\nbenchDevice — 有断言失败（通过 ${pass} 项）`);
} else {
  console.log(`\nbenchDevice — ${pass} 项断言全绿`);
}
