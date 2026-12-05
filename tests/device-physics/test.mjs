/**
 * 装置物理单测（spec-011 验收 1/2/5/6/7/8/10/11 的物理侧）。
 * 运行：packages/gateway/node_modules/.bin/tsx tests/device-physics/test.mjs
 */
import assert from "node:assert/strict";
import {
  metalReactionStep, metalRateTauS,
} from "../../packages/web-ui/src/benchSolids.ts";
import {
  BOROSILICATE_3_3, SODA_LIME, P_ATM_PA,
  sealQuality, sampleJoint, stopperSizeFit, gapHeightMm, leakFlowM3S, leakAreaMm2,
  bubbleRatePerS, absolutePressurePa, ventStep, stopperEjection,
  dryWallStepC, damageStep, thermalShockCrack, innerWallTempC, effectiveDeltaTK,
  shardLayout, polygonArea, gasPurity, emberTest, ruthStep, kozenyCarmanAlpha,
  retentionFraction, tiltOnDebris, saturationVaporPressureKPa, waterDensityKgM3,
  jointKindFor, hash32, carbonateYieldCapMol, hydrostaticBackPressurePa,
} from "../../packages/web-ui/src/devicePhysics.ts";

let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed += 1; };

/* ------------------------- 1. 密封质量：乘法串联 ------------------------- */
const base = { nominalDepthMm: 12, coaxOffsetMm: 0, coaxialLimitMm: 1.6, sizeFit: 1, wetted: false };
const qDeep = sealQuality({ ...base, insertDepthMm: 12 });
const qShallow = sealQuality({ ...base, insertDepthMm: 4 });
const qRiding = sealQuality({ ...base, insertDepthMm: 0 });
ok(qDeep > 0.99, "完全插入 → q≈1");
ok(qShallow < 0.4, `插入 4/12 → q 应显著低（实际 ${qShallow.toFixed(3)}）`);
ok(qRiding === 0, "深度为 0（塞子搭在口上）→ q=0（乘法串联，不是加法）");

const qCoax0 = sealQuality({ ...base, insertDepthMm: 12, coaxOffsetMm: 0 });
const qCoax8 = sealQuality({ ...base, insertDepthMm: 12, coaxOffsetMm: 0.8 });
ok(qCoax8 < qCoax0 * 0.6, "同轴偏移 0.8 mm 使 q 掉到 0.5 以下（1−0.8/1.6=0.5）");

/* --------------------- 2. 漏率单调性（验收 1） --------------------- */
const leak = (q) => leakFlowM3S({
  sealQuality: q, perimeterMm: Math.PI * 29, gapDepthMm: 12, deltaPressurePa: 10_000,
});
const lDeep = leak(qDeep), lShallow = leak(qShallow);
ok(lShallow / lDeep > 5, `插入 12 vs 4 mm 漏率差 ≥5 倍（实际 ${(lShallow / lDeep).toFixed(1)}×）`);
const lCoax0 = leak(sealQuality({ ...base, insertDepthMm: 12, coaxOffsetMm: 0 }));
const lCoax8 = leak(sealQuality({ ...base, insertDepthMm: 12, coaxOffsetMm: 0.8 }));
ok(lCoax8 / lCoax0 > 2, `偏移 0→0.8 mm 漏率上升 ≥2 倍（实际 ${(lCoax8 / lCoax0).toFixed(1)}×）`);
ok(leak(0.9) < 1e-5, "q=0.90 在 10 kPa 下漏率 < 10 mL/s（慢漏，不是喷气）");
ok(gapHeightMm(0.9) < 0.01 && gapHeightMm(0.8) > gapHeightMm(0.9) * 3,
  "缝高随 q 下降单调且 q=0.8 明显大于 q=0.9");
ok(leakAreaMm2(Math.PI * 29, 0.9) < 1, `q=0.9 的缝面积 < 1 mm²（肉眼不可辨，实际 ${leakAreaMm2(Math.PI * 29, 0.9).toFixed(3)}）`);

// 气泡频率 ∝ 漏率
ok(bubbleRatePerS(leak(0.85)) > bubbleRatePerS(leak(0.95)),
  "肥皂水气泡频率随漏率单调（q 越低泡越多）");
ok(bubbleRatePerS(leak(0.85)) > 1, "q=0.85 时每秒至少 1 个泡（2 s 内可见）");

/* --------------------- 3. 接合抽样（验收 2） --------------------- */
const counts = { seated: 0, slight: 0, askew: 0, riding: 0 };
for (let i = 0; i < 500; i++) {
  counts[sampleJoint(`snap-1|joint-${i}`, 12).tier] += 1;
}
for (const [tier, expected] of [["seated", 0.70], ["slight", 0.20], ["askew", 0.08], ["riding", 0.02]]) {
  const freq = counts[tier] / 500;
  ok(Math.abs(freq - expected) <= expected * 0.3 + 0.01,
    `${tier} 频次 ${freq.toFixed(3)} 落在 ${expected}±30%`);
}
const a = sampleJoint("snap-42|j-7", 12);
const b = sampleJoint("snap-42|j-7", 12);
ok(JSON.stringify(a) === JSON.stringify(b), "同一 snapshot_id+joint_id 重放同一样本（可复现）");
ok(a.seal_quality >= 0 && a.seal_quality <= 1, "抽样 q 落在 [0,1]");
ok(Math.abs(stopperSizeFit(17.5, 29, 24) - 0) < 1e-9,
  "24/29 的塞子（下径 17.5 / 上径 24）配 29 mm 的口 → 0（整只掉进去）");
ok(stopperSizeFit(17.5, 18, 24) > 0.85,
  "同一只塞子配 18 mm 的口 → 紧配合（锥面压在瓶口上）");
ok(stopperSizeFit(17.5, 13.5, 24) === 0,
  "18 mm 的塞子配 13.5 mm 的口 → 0（瓶口太小，塞不进）");
ok(stopperSizeFit(17.5, 17.5, 24) < stopperSizeFit(17.5, 22, 24),
  "同一只塞子：瓶口越靠上径（越粗）压得越紧，不是越大越松");

/* --------------------- 4. 压强与塞飞（验收 5） --------------------- */
ok(Math.abs(saturationVaporPressureKPa(373.15) - 101.3) < 1.5, "Antoine：100 °C 水汽压 ≈ 101.3 kPa");
ok(Math.abs(waterDensityKgM3(298.15) - 997) < 3, "IAPWS：25 °C 水密度 ≈ 997 kg/m³");
ok(waterDensityKgM3(353.15) < waterDensityKgM3(298.15), "水随温度膨胀（密度下降）");

const gas = { air: 0.00614, vapor: 0, co2: 0, h2: 0 };
const pAt100 = absolutePressurePa({ gas, headspaceMl: 150, temperatureK: 373.15, hasLiquid: true });
ok(pAt100 > P_ATM_PA, "100 °C 密闭顶空绝对压 > 大气压（水汽贡献）");
const gauge100 = (pAt100 - P_ATM_PA) / 1000;
ok(gauge100 > 25, `100 °C 表压 ${gauge100.toFixed(1)} kPa > 24/29 塞保持力下限 25 kPa（会顶飞）`);

const ejection = stopperEjection({ gaugeKPa: 40, holdKPa: 30, stopperAreaMm2: 452, stopperMassG: 12 });
ok(ejection.ejected && ejection.velocityMmS > 100, "超压 10 kPa 的塞子被顶飞且有初速");
ok(!stopperEjection({ gaugeKPa: 20, holdKPa: 30, stopperAreaMm2: 452, stopperMassG: 12 }).ejected,
  "未超保持力不弹塞");

const vent = ventStep({
  gas, headspaceMl: 150, temperatureK: 373.15, sealQuality: 0.9,
  perimeterMm: Math.PI * 29, gapDepthMm: 12, dtS: 10, open: false,
});
ok(vent.leakedMol >= 0 && vent.leakedMol < 0.001, "慢漏 10 s 流失摩尔有限（不会瞬间泄光）");
const ventBad = ventStep({
  gas, headspaceMl: 150, temperatureK: 373.15, sealQuality: 0.3,
  perimeterMm: Math.PI * 29, gapDepthMm: 12, dtS: 10, open: false,
});
ok(ventBad.leakedMol > vent.leakedMol * 10, "坏密封 10 s 流失量远大于好密封（漏率单调）");
const openVent = ventStep({
  gas, headspaceMl: 150, temperatureK: 373.15, sealQuality: 1,
  perimeterMm: 0, gapDepthMm: 12, dtS: 1, open: true,
});
ok(openVent.gaugeKPa === 0, "塞子弹出后表压归零（气体通路打开）");

/* --------------------- 5. 玻璃热损（验收 6/7） --------------------- */
ok(thermalShockCrack(190, BOROSILICATE_3_3), "硼硅 3.3：ΔT=190 K 必裂");
ok(!thermalShockCrack(120, BOROSILICATE_3_3), "硼硅 3.3：ΔT=120 K 不裂");
ok(thermalShockCrack(60, SODA_LIME), "钠钙：ΔT=60 K 必裂（沸水倒进试剂瓶）");
ok(!thermalShockCrack(40, SODA_LIME), "钠钙：ΔT=40 K 不裂");

// 有液膜时内壁被钳制
ok(innerWallTempC({ liquidTempC: 100, dryWallTempC: 700, hasLiquid: true }) <= 108,
  "有液体时内壁恒 ≤108 °C（液膜钳制）");
ok(effectiveDeltaTK(innerWallTempC({ liquidTempC: 100, dryWallTempC: 700, hasLiquid: true }), 100) <= 8,
  "正常沸腾时玻璃内外温差 ≤8 K，远低于 180 K");
ok(innerWallTempC({ liquidTempC: 100, dryWallTempC: 700, hasLiquid: false }) === 700,
  "液体蒸干后钳制消失，内壁由火焰驱动");

// 干烧：95 g 烧杯 300 W，45–70 s 越过 515 °C
let t = 25, time = 0;
while (t < 515 && time < 120) { t = dryWallStepC({ tempC: t, powerW: 300, emptyMassG: 95, material: BOROSILICATE_3_3, ambientC: 25, dtS: 0.5 }); time += 0.5; }
ok(time >= 35 && time <= 75, `干烧越过 515 °C 用时 ${time.toFixed(1)} s（验收 40 s 量级）`);

// 损伤累积：略高于应变点约 10 s 内裂
let dmg = 0, sec = 0;
while (dmg < 1 && sec < 30) { dmg = damageStep({ damage: dmg, innerC: 600, strainPointC: 515, dtS: 0.5 }); sec += 0.5; }
ok(sec <= 10, `越过应变点 85 K 后 ${sec.toFixed(1)} s 内损伤到 1（验收 ≤10 s）`);
ok(damageStep({ damage: 0.5, innerC: 500, strainPointC: 515, dtS: 1 }) < 0.5, "低于应变点损伤缓慢恢复");

/* --------------------- 6. 碎片（验收 8） --------------------- */
const shards = shardLayout({ widthMm: 78, heightMm: 95, seed: "snap-7|beaker-3", count: 11 });
ok(shards.length >= 6 && shards.length <= 16, `碎片片数 ${shards.length} 落在 6–16`);
ok(Math.abs(shards.reduce((s, c) => s + c.areaFraction, 0) - 1) < 1e-6, "碎片面积分数归一（质量守恒）");
ok(shards.every((s) => polygonArea(s.points) > 0), "每片面积为正");
const shards2 = shardLayout({ widthMm: 78, heightMm: 95, seed: "snap-7|beaker-3", count: 11 });
ok(JSON.stringify(shards) === JSON.stringify(shards2), "同一 seed 重放同一碎片分布");
ok(hash32("a") !== hash32("b"), "哈希对不同键给出不同种子");

/* --------------------- 7. 集气与验满（验收 10） --------------------- */
ok(Math.abs(gasPurity(250, 250) - (1 - Math.exp(-1))) < 1e-9, "置换 1 个体积 → 纯度 1−e⁻¹");
ok(gasPurity(500, 250) > gasPurity(250, 250), "置换体积越多纯度越高");
ok(emberTest(0.9, "co2") === "extinguished", "纯度 ≥0.85 的 CO₂ 使木条熄灭");
ok(emberTest(0.5, "co2") === "none", "纯度不足时木条无明显变化（不冒充结论）");

/* ------------------- 7.5 产气与水下出口（011 集气的物理前提） ------------------- */
// 0.1 mol 硫酸（二元）给出 0.2 mol 质子 → 最多 0.1 mol CO₂；
// 同样 0.1 mol 盐酸只有 0.05 mol CO₂——酸当量封顶，不是碳酸盐说了算
ok(Math.abs(carbonateYieldCapMol(0.2) - 0.1) < 1e-12, "0.2 mol 质子 → 0.1 mol CO₂（每 mol CO₂ 耗 2 质子）");
ok(carbonateYieldCapMol(0.1) < carbonateYieldCapMol(0.2), "酸越多产气上限越高（单调）");
ok(carbonateYieldCapMol(-1) === 0, "负质子量不产气（边界）");
ok(Math.abs(hydrostaticBackPressurePa(100) - 981) < 1e-9, "水下 100 mm 的管口背压 ≈ 981 Pa（ρgh）");
ok(hydrostaticBackPressurePa(0) === 0, "管口正好在水面 → 无背压");
ok(hydrostaticBackPressurePa(-5) === 0, "管口高于水面 → 不产生负背压（否则会凭空吸气）");
ok(hydrostaticBackPressurePa(200) === 2 * hydrostaticBackPressurePa(100), "背压与水深成正比");

/* --------------------- 8. 过滤（验收 11） --------------------- */
const alpha = kozenyCarmanAlpha(0.05);
ok(alpha > 1e9, "Kozeny–Carman 比阻量级合理（>1e9 1/m²）");
const A = Math.PI * (26e-3) ** 2;
let V = 0;
const rates = [];
for (let i = 0; i < 160; i++) {
  const dV = ruthStep({ V_m3: V, A_m2: A, deltaPPa: 1000, viscosityPaS: 1e-3, alpha_m2: alpha, cKgM3: 50, Rm_m1: 5e9, dtS: 1 });
  V += dV;
  rates.push(dV);
}
ok(rates[0] > rates[rates.length - 1] * 3, "滤液速率随滤饼增厚显著下降（越滤越慢）");
ok(V > 0 && Number.isFinite(V), "Ruth 积分给出有限滤液体积");
ok(retentionFraction(0.1, 0.02) === 0.99, "粒径大于孔径 → 99% 截留");
ok(retentionFraction(0.01, 0.02) < 0.8, "粒径小于孔径 → 部分穿透");

/* --------------------- 9. 碎片上的容器倾斜 --------------------- */
const tilt = tiltOnDebris([2, 0.5, 0], 39);
ok(Math.abs(tilt - (Math.atan(2 / 39) * 180) / Math.PI) < 1e-6, "倾角 = atan(碎片高度/底半径)");
ok(tiltOnDebris([], 39) === 0, "无碎片 → 倾角 0");

/* --------------------- 10. 端口兼容矩阵 --------------------- */
ok(jointKindFor("stopper_body", "vessel_mouth") === "stopper_in_neck", "塞子 × 瓶口 → stopper_in_neck");
ok(jointKindFor("tube_end", "stopper_hole") === "tube_in_stopper", "导管 × 塞孔 → tube_in_stopper");
ok(jointKindFor("jar_mouth", "plate") === "plate_on_jar", "毛玻璃片 × 集气瓶 → plate_on_jar");
ok(jointKindFor("funnel_spout", "vessel_mouth") === "funnel_in_mouth", "漏斗锥柄 × 瓶口 → funnel_in_mouth（常压过滤的摆法）");
ok(jointKindFor("funnel_mouth", "paper") === "paper_in_funnel", "滤纸 × 漏斗口 → paper_in_funnel");
ok(jointKindFor("vessel_mouth", "vessel_mouth") === null, "两个瓶口不能直接接合");


/* ------------- 11. 活泼金属 + 水：计量终态（011 P1-14） ------------- */
// 卡上的数：2Na + 2H2O = 2NaOH + H2，ΔH = −368 kJ/反应式（= −184 kJ/mol Na，CRC）
const NA_ENDPOINT = {
  reactants_compounds: { sodium_metal: 2, water: 2 },
  solvent_compound: "water",
  products_compounds: { naoh: 2 },
  gas_product: { compound_id: "h2", mol_per_extent: 1 },
  heat_kJ_per_extent: -368.0,
  qualitative: { rate: "violent", flame: "golden_yellow" },
};
const M = { sodium_metal: 22.98977, potassium_metal: 39.0983, water: 18.015, naoh: 40.0, koh: 56.11 };
const molarMassOf = (id) => M[id] ?? null;
const densityOf = () => 1.0;
const mkMetal = (massG, waterMl) => ({
  contents: [{ compound_id: "water", concentration_mol_L: 1, volume_L: waterMl / 1000 }],
  solids: [{ compound_id: "sodium_metal", mass_g: massG, d32_mm: 3 }],
  volume_mL: waterMl,
});
const runMetal = (item, seconds, dt = 1 / 60) => {
  let cur = item;
  let totalGas = 0, totalHeat = 0;
  for (let i = 0; i < Math.round(seconds / dt); i++) {
    const r = metalReactionStep({
      contents: cur.contents, solids: cur.solids, volume_mL: cur.volume_mL,
      endpoint: NA_ENDPOINT, molarMassOf, apparentDensityOf: densityOf,
      waterG: cur.contents.filter((c) => c.compound_id === "water")
        .reduce((a, c) => a + c.volume_L, 0) * 1000,
      dtS: dt,
    });
    if (!r) break;
    cur = { contents: r.contents, solids: r.solids, volume_mL: r.volume_mL };
    totalGas += r.gasMol;
    totalHeat += r.heat_J;
  }
  return { ...cur, gas: totalGas, heat: totalHeat };
};
{
  const oneG = runMetal(mkMetal(1, 250), 20);
  const extent = 1 / M.sodium_metal / 2;
  ok(Math.abs(oneG.gas - extent) < extent * 0.01, `1 g 钠完全反应 → H₂ ≈ ${extent.toFixed(5)} mol（实际 ${oneG.gas.toFixed(5)}）`);
  ok(Math.abs(oneG.heat - (-368000 * extent)) < 500, "放热 = heat_kJ_per_extent × extent（不另设常数）");
  const naoh = oneG.contents.find((c) => c.compound_id === "naoh");
  ok(Math.abs(naoh.concentration_mol_L * naoh.volume_L - 2 * extent) < 2 * extent * 0.02,
    "NaOH 摩尔 = 2 × extent（计量守恒）");
  ok(oneG.solids.length === 0, "金属被吃干净，瓶底不留固块");
  ok(Math.abs(oneG.volume_mL - (250 - 2 * extent * M.water + 2 * extent * 40 / densityOf())) < 0.5,
    `体积账：+产物 − 反应掉的水（实际 ${oneG.volume_mL.toFixed(2)} mL）`);
  ok(Math.abs(oneG.contents.reduce((a, c) => a + c.volume_L, 0) - oneG.volume_mL / 1000) < 2e-3,
    "Σ 组分体积 = 溶液体积（求解器按它归一，不能翻倍）");

  // 速率是定性的，但必须「先猛后停」，且 2.5 s 量级里基本走完
  const t1 = runMetal(mkMetal(1, 250), 0.5);
  const t2 = runMetal(mkMetal(1, 250), 5);
  ok(t1.gas > 0.1 * extent && t1.gas < 0.6 * extent, "violent 档：0.5 s 内已放出可观气量（不是慢慢泡）");
  ok(t2.gas > 0.8 * extent, "5 s 内反应基本完成（τ≈2.5 s）");

  // 水不够时金属必须剩下——限量试剂是水
  const dry = runMetal(mkMetal(1, 0.5), 20);
  // 0.5 mL 水 = 0.0278 mol → 最多吃掉 0.0278 mol 钠（0.64 g），剩下 0.36 g 留在瓶底
  ok(dry.solids.length === 1 && dry.solids[0].mass_g > 0.3, "水只有 0.5 mL → 钠剩在瓶底（水是限量试剂）");
  ok(dry.gas <= 0.0278 / 2 * 1.02, "水不够 → 产气被水封顶，不会凭空造氢");
  ok(metalRateTauS("violent") < metalRateTauS("moderate"), "剧烈程度 → 时间常数单调");
}

console.log(`[device-physics] 通过 ${passed} 项断言：密封乘法串联/漏率两段/抽样分布/压强与塞飞/热震与干烧/碎片 Voronoi/集气与产气封顶/水下出口背压/过滤/碎片倾斜/端口矩阵/金属计量终态`);
