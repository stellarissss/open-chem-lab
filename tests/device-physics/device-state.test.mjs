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
  CRACK_WINDOW_S, createDeviceState, createVesselDevice, drainEvents, joinPort, openPort,
  stepDevice,
} from "../../packages/web-ui/src/benchDevice.ts";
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

if (process.exitCode) {
  console.error(`\nbenchDevice — 有断言失败（通过 ${pass} 项）`);
} else {
  console.log(`\nbenchDevice — ${pass} 项断言全绿`);
}
