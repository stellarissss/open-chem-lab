/**
 * 倾角倾倒操作物理单测（008 验收 3/4）。
 * 用 tsx 直接导入 web-ui 的纯函数模块，验证物理口径可判定、无硬编码。
 * 运行：packages/gateway/node_modules/.bin/tsx tests/bench-physics/test.mjs
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  G_M_S2, DISCHARGE_COEFF, tiltFromPointer, criticalAngleDeg, effectiveHeadMm,
  flowRate, integratePour, liquidCounterRotation, fillRatio,
  BEVERLOO_K, STIR_SLIP_RATIO, spoonFillFromHold, spoonMassG, beverlooMassFlowGPerS,
  tateDropVolumeMl, solubilityAt, dissolutionEnthalpyKJPerMol, massTransfer,
  dissolutionStepG, balanceReading, solidHeap,
} from "../../packages/web-ui/src/benchPhysics.ts";
import {
  addMoles, crystallizationStep, dissolveStep, molesOf, payloadMassG, solidMassG, splitAliquot,
  waterMassG,
} from "../../packages/web-ui/src/benchSolids.ts";
import {
  DROPPER_DISPLACEMENT_ML_PER_S, SURFACE_TENSION_WATER_N_M,
} from "../../packages/web-ui/src/benchPhysics.ts";

const beaker = { mouthWidth_mm: 78, height_mm: 95, capacity_mL: 250 };
const state = (volume_mL, tilt_deg) => ({ volume_mL, tilt_deg });

let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed += 1; };

// 1. 液面世界水平：容器转 θ，液面层 −θ 抵消
ok(liquidCounterRotation(30) === -30, "液面反向旋转 = −容器倾角");
ok(liquidCounterRotation(-45) === 45, "负倾角反向正确");
ok(liquidCounterRotation(0) === 0, "零倾角液面不变");

// 2. 方位角→倾角：正上 0°、右 +90°、左 −90°
ok(Math.abs(tiltFromPointer(100, 100, 100, 50)) < 1e-9, "正上方指针→0°");
ok(Math.abs(tiltFromPointer(100, 100, 150, 100) - 90) < 1e-9, "正右→+90°");
ok(Math.abs(tiltFromPointer(100, 100, 50, 100) + 90) < 1e-9, "正左→−90°");
ok(Math.abs(tiltFromPointer(100, 100, 150, 150) - 135) < 1e-9, "右下→+135°");
ok(tiltFromPointer(100, 100, 100, 100) === 0, "零位移→0°无 NaN");

// 3. 临界角：填充越满越小（越易流出），来自几何、无硬编码角度阈值
const half = state(125, 0);      // 半满
const full = state(250, 0);      // 满
const empty = state(1, 0);       // 近空
ok(criticalAngleDeg(full, beaker) < criticalAngleDeg(half, beaker),
   "满杯临界角 < 半杯临界角");
ok(criticalAngleDeg(half, beaker) < criticalAngleDeg(empty, beaker),
   "半杯临界角 < 近空临界角");
ok(criticalAngleDeg(full, beaker) < 1e-9, "满杯临界角≈0（一倾即流）");

// 4. 托里拆利流速：单调随倾角增长，未过临界角为 0
const thetaC = criticalAngleDeg(half, beaker);
ok(flowRate(state(125, 0), beaker) === 0, "未倾斜无流速");
ok(flowRate(state(125, thetaC - 5), beaker) === 0, "未过临界角无流速");
const f1 = flowRate(state(125, thetaC + 10), beaker);
const f2 = flowRate(state(125, thetaC + 30), beaker);
const f3 = flowRate(state(125, thetaC + 60), beaker);
// 倾角越大液柱越高 → 流速越大，但**有饱和上界**：一旦液面整体高过下唇，
// 有效液柱高就等于杯内液深（`min(level, overflow)`），再增大倾角也不会更快。
// 早期模型用 `halfMouth·(sinθ − sinθc)`，在 90° 反而趋零——那等于「越倒越慢、永远倒不空」。
ok(f1 > 0 && f2 > f1, "流速随倾角单调递增（未饱和段）");
ok(f3 >= f2 && f3 <= f2 * 1.001, "越过液深后流速饱和于 √(2g·level) 上界");
ok(effectiveHeadMm(state(125, 90), beaker) > 0.9 * effectiveHeadMm(state(125, thetaC + 30), beaker),
   "竖直（90°）仍保持接近满液柱的排液能力——否则永远倒不空");
ok(effectiveHeadMm(state(125, thetaC + 30), beaker) > 0, "过临界角液柱高>0");

// 5. 积分转移量：>0、随 dt 增长、不超过现有体积、物理常数带来源值
const flow = integratePour(state(125, thetaC + 30), beaker, 0.05);
ok(flow.pouring === true && flow.transferred_mL > 0, "过临界角积分出正转移量");
ok(flow.transferred_mL <= 125, "转移量不超过现有体积");
const smaller = integratePour(state(125, thetaC + 30), beaker, 0.01);
ok(flow.transferred_mL > smaller.transferred_mL, "转移量随积分时长增长");
ok(integratePour(state(125, 0), beaker, 1).transferred_mL === 0, "未倾倒零转移");
ok(Math.abs(G_M_S2 - 9.80665) < 1e-9, "重力加速度=NIST标准值");
ok(Math.abs(DISCHARGE_COEFF - 0.61) < 1e-9, "流量系数=工程近似值");

// 6. 体积归一：填充率 = 体积/容量，夹紧 0..1
ok(Math.abs(fillRatio(state(125, 0), beaker) - 0.5) < 1e-9, "半满填充率=0.5");
ok(fillRatio(state(500, 0), beaker) === 1, "超容量夹紧为1");
ok(fillRatio(state(-5, 0), beaker) === 0, "负体积夹紧为0");

/* ================= spec-010：称量 / 取样 / 溶解 / 逐滴 ================= */

const NACL = [
  { temperature_K: 273.15, g_per_100g_water: 35.7 },
  { temperature_K: 298.15, g_per_100g_water: 35.9 },
  { temperature_K: 373.15, g_per_100g_water: 39.2 },
];
const GYPSUM = [
  { temperature_K: 273.15, g_per_100g_water: 0.223 },
  { temperature_K: 298.15, g_per_100g_water: 0.240 },
  { temperature_K: 373.15, g_per_100g_water: 0.161 },
];

// 7. 药匙：按压蓄积单调、满勺封顶、质量 = 勺容×堆密度×填充率
ok(spoonFillFromHold(0) === 0, "未按压不取料");
ok(spoonFillFromHold(0.6) > 0 && spoonFillFromHold(0.6) < 1, "半程按压得到中间填充率");
ok(spoonFillFromHold(0.6) > spoonFillFromHold(0.3), "按压越久填充率越高（单调）");
ok(spoonFillFromHold(99) === 1, "超时按压封顶为满勺");
const mFull = spoonMassG(1, 0.2, 1.28);
ok(Math.abs(mFull - 0.256) < 1e-9, "满勺 NaCl = 0.2 mL × 1.28 g/mL = 0.256 g");
ok(spoonMassG(0.5, 0.2, 1.28) < mFull, "半勺质量小于满勺");

// 8. Beverloo：随孔径单调、拱桥堵塞为 0、随堆密度线性
const flowA = beverlooMassFlowGPerS(10, 0.35, 1.28);
const flowB = beverlooMassFlowGPerS(20, 0.35, 1.28);
ok(flowA > 0 && flowB > flowA, "颗粒流率随孔径单调递增");
ok(beverlooMassFlowGPerS(BEVERLOO_K * 0.35, 0.35, 1.28) === 0, "孔径 ≤ k·d 时堵塞、流率为 0");
ok(beverlooMassFlowGPerS(20, 0.35, 2.56) > 1.9 * flowB, "流率随堆密度近似线性");

// 9. Tate 定律：水+1.2 mm 尖端 ≈ 0.028 mL；随孔径与表面张力单调
const dropWater = tateDropVolumeMl(1.2, 0.072, 1.0);
ok(Math.abs(dropWater - 0.0277) < 0.002, `单滴体积 ${dropWater.toFixed(5)} mL 落在 Tate 预测 0.028 mL 附近`);
ok(tateDropVolumeMl(2.0, 0.072, 1.0) > dropWater, "尖端越粗滴越大");
ok(tateDropVolumeMl(1.2, 0.05, 1.0) < dropWater, "表面张力越小滴越小");

// 10. 溶解度插值：端点、中点、逆溶解度方向
ok(Math.abs(solubilityAt(NACL, 298.15) - 35.9) < 1e-9, "NaCl 25 °C 溶解度 = 35.9 g/100g");
ok(Math.abs(solubilityAt(NACL, 335.65) - (35.9 + 39.2) / 2) < 1e-9, "段内线性插值");
ok(solubilityAt(GYPSUM, 373.15) < solubilityAt(GYPSUM, 298.15), "石膏逆溶解度：升温溶解度下降");
ok(solubilityAt(NACL, 200) === 35.7, "低于首点按钳制（不外推）");
ok(solubilityAt(GYPSUM, 500) === 0.161, "高于末点按钳制（不外推）");

// 11. 溶解焓由曲线斜率反算：NaCl 微吸热、石膏（高温段）放热
const dhNaCl = dissolutionEnthalpyKJPerMol(NACL, 298.15);
// 石膏在 25 °C 附近是溶解度极大点：取高温段（298→373 K）才有确定的逆溶解度斜率
const dhGypsum = dissolutionEnthalpyKJPerMol(GYPSUM, 350);
ok(dhNaCl > 0 && dhNaCl < 10, `NaCl 溶解焓 ${dhNaCl.toFixed(2)} kJ/mol（微吸热，量级正确）`);
ok(dhGypsum < 0, `石膏高温段溶解焓 ${dhGypsum.toFixed(2)} kJ/mol（逆溶解度 → 放热）`);

// 12. 传质：静止 Sh 下限 2；随温度升高 D 增大；滑移速度提高 Sh
const mtStill = massTransfer({ d32_mm: 0.35, diffusivity_m2_s: 1.61e-9, slipVelocity_m_s: 0, temperature_K: 298.15 });
ok(Math.abs(mtStill.sherwood - 2) < 1e-9, "静止颗粒 Sh = 2（纯扩散）");
ok(mtStill.kc_m_s > 1e-6 && mtStill.kc_m_s < 1e-4, `静止 k_c = ${mtStill.kc_m_s.toExponential(2)} m/s 量级正确`);
const mtHot = massTransfer({ d32_mm: 0.35, diffusivity_m2_s: 1.61e-9, slipVelocity_m_s: 0, temperature_K: 333.15 });
ok(mtHot.diffusivity_m2_s > mtStill.diffusivity_m2_s, "升温扩散系数增大");
const mtStir = massTransfer({ d32_mm: 0.35, diffusivity_m2_s: 1.61e-9, slipVelocity_m_s: 0.5 * STIR_SLIP_RATIO, temperature_K: 298.15 });
ok(mtStir.sherwood > mtStill.sherwood, "搅拌提高 Sherwood 数");

// 13. Noyes–Whitney：溶解量单调正、不超过现有固体、饱和即止
const base = {
  solid_mass_g: 2, d32_mm: 0.35, crystal_density_g_ml: 2.165,
  solubility_g_per_100g: 35.9, bulk_conc_g_per_L: 0, kc_m_s: mtStill.kc_m_s,
};
const d1 = dissolutionStepG({ ...base, dt_s: 0.5 });
const d2 = dissolutionStepG({ ...base, dt_s: 1 });
ok(d1 > 0, "未饱和时有溶解");
ok(d2 > d1, "步长越长溶解越多（单调）");
ok(dissolutionStepG({ ...base, dt_s: 5 }) === d2, "单步上限 1 s（防卡顿跳变）");
ok(d1 <= base.solid_mass_g, "单步溶解不超过现有固体");
ok(dissolutionStepG({ ...base, bulk_conc_g_per_L: 359 }) === 0, "达饱和后不再溶解");
ok(dissolutionStepG({ ...base, solid_mass_g: 0 }) === 0, "无固体不溶解");

// 13b. 累计积分：2 g NaCl 于 250 g 水静置溶完时间落在 40–80 s（spec-010 验收 3）
// 参数从事实层读，不在测试里另写一套——否则卡改了、断言还在验旧值。
const ruleset = JSON.parse(readFileSync(
  new URL("../../content/materialized/ruleset.json", import.meta.url), "utf8"));
const naclCard = ruleset.compounds.find((c) => c.compound_id === "sodium_chloride");
const NACL_D32 = naclCard.properties.d32_mm;
const NACL_RHO = naclCard.properties.crystal_density_g_ml;
const NACL_D = naclCard.properties.diffusivity_m2_s;
const NACL_CURVE = naclCard.properties.solubility_curve;

let rest = 2, conc = 0, t = 0;
while (rest > 0.01 && t < 600) {
  const kc = massTransfer({
    d32_mm: NACL_D32, diffusivity_m2_s: NACL_D, slipVelocity_m_s: 0, temperature_K: 298.15,
  }).kc_m_s;
  const dm = dissolutionStepG({
    solid_mass_g: rest, d32_mm: NACL_D32, crystal_density_g_ml: NACL_RHO,
    solubility_g_per_100g: solubilityAt(NACL_CURVE, 298.15), bulk_conc_g_per_L: conc,
    kc_m_s: kc, dt_s: 0.5,
  });
  rest -= dm;
  conc += dm / 0.25; // 250 mL 溶液 → g/L
  t += 0.5;
}
ok(t >= 40 && t <= 80, `2 g NaCl 静置溶解耗时 ${t.toFixed(1)} s（验收区间 40–80 s）`);
ok(Math.abs(rest) < 0.05, "最终未溶固体归零（质量守恒）");

// 13c. 搅拌加速：同一份料，搅拌比静置快 2 倍以上（且不是离谱的百倍）
let restS = 2, concS = 0, tStir = 0;
while (restS > 0.01 && tStir < 600) {
  const kc = massTransfer({
    d32_mm: NACL_D32, diffusivity_m2_s: NACL_D,
    slipVelocity_m_s: 0.6 * STIR_SLIP_RATIO, temperature_K: 298.15,
  }).kc_m_s;
  const dm = dissolutionStepG({
    solid_mass_g: restS, d32_mm: NACL_D32, crystal_density_g_ml: NACL_RHO,
    solubility_g_per_100g: solubilityAt(NACL_CURVE, 298.15), bulk_conc_g_per_L: concS,
    kc_m_s: kc, dt_s: 0.5,
  });
  restS -= dm;
  concS += dm / 0.25;
  tStir += 0.5;
}
ok(tStir < t / 2, `搅拌耗时 ${tStir.toFixed(1)} s < 静置的一半（${t.toFixed(1)} s）`);
ok(tStir > 3, "搅拌不是瞬溶（避免传质系数被高估）");

// 14. 天平：量化到 0.01 g、负值归零、超量程返回 null（显示 EEEE）
ok(balanceReading(12.344, 0.01, 500) === 12.34, "读数按 0.01 g 量化");
ok(balanceReading(12.346, 0.01, 500) === 12.35, "读数四舍五入到量化步长");
ok(balanceReading(-1, 0.01, 500) === 0, "负读数归零");
ok(balanceReading(501, 0.01, 500) === null, "超量程返回 null（EEEE 而非静默截断）");

// 15. 堆积锥：质量越大越宽越高、休止角越大越陡、容量不足时按底半径钳制
const heap1 = solidHeap(2, 1.28, 32, 36);
const heap2 = solidHeap(4, 1.28, 32, 36);
ok(heap2.height_mm > heap1.height_mm && heap2.radius_mm > heap1.radius_mm, "固体越多堆得越高越宽");
const heapSteep = solidHeap(2, 1.28, 45, 36);
ok(heapSteep.height_mm / heapSteep.radius_mm > heap1.height_mm / heap1.radius_mm, "休止角越大越陡");
ok(solidHeap(2, 1.28, 32, 2).radius_mm === 2, "容量不足以摊开时按容器底半径钳制");

// 16. 内容模型（spec-010 地基）：份额体积守恒、饱和上限、逆溶解度析出、质量守恒
const specOf = (id) => {
  const c = ruleset.compounds.find((x) => x.compound_id === id).properties;
  return {
    compound_id: id, label: id, formula: id, color: "#ffffff",
    molar_mass_g_mol: c.molar_mass_g_mol, bulk_density_g_ml: c.bulk_density_g_ml,
    crystal_density_g_ml: c.crystal_density_g_ml, d32_mm: c.d32_mm,
    diffusivity_m2_s: c.diffusivity_m2_s, angle_of_repose_deg: c.angle_of_repose_deg,
    solubility_curve: c.solubility_curve, hazard: false,
  };
};
const SPECS = {
  sodium_chloride: specOf("sodium_chloride"),
  calcium_sulfate_dihydrate: specOf("calcium_sulfate_dihydrate"),
};
const waterEntry = (mL) => ({ compound_id: "water", concentration_mol_L: 55.5, volume_L: mL / 1000 });
const sumV = (contents) => contents.reduce((s, c) => s + c.volume_L, 0);

const mixed = [
  { compound_id: "hcl", concentration_mol_L: 0.1, volume_L: 0.1 },
  waterEntry(250),
];
ok(Math.abs(sumV(mixed) - 0.35) < 1e-12, "混合后 Σvolume_L = 溶液总体积（求解器按它归一）");

const grown = addMoles(mixed, "sodium_chloride", 0.0342, 0.001);
ok(Math.abs(sumV(grown) - 0.351) < 1e-12, "溶解把溶质份额体积一并计入总体积");
ok(Math.abs(molesOf(grown, "sodium_chloride") - 0.0342) < 1e-12, "搬运 mol 不重复计数");
// 水量口径：ΣV − 溶质表观体积（水条目只是「加进去的水」的记录，不是全部分母）。
// 100 mL 0.1 M 盐酸溶液里 ~99.6 g 水，加上 250 mL 水 → 约 350 g；旧口径只认 water 条目，
// 把倒进来的酸液里的水整块丢掉，溶解度分母因此系统性偏小。
ok(Math.abs(waterMassG(grown, SPECS) - waterMassG(mixed, SPECS)) < 0.1,
  `溶解 0.0342 mol NaCl 不改变水量（${waterMassG(mixed, SPECS).toFixed(1)} → ${waterMassG(grown, SPECS).toFixed(1)} g）`);
ok(waterMassG(mixed, SPECS) > 340,
  `混合液的水量包含倒入的酸液溶剂（${waterMassG(mixed, SPECS).toFixed(1)} g > 340）`);
// 试剂瓶口径：整瓶 250 mL 0.1 M 酸没有 water 条目，水量仍须被算出来（否则天平读 0 g）
const bottleOnly = [{ compound_id: "hcl", concentration_mol_L: 0.1, volume_L: 0.25 }];
ok(Math.abs(waterMassG(bottleOnly, SPECS) - 250) < 1,
  `无 water 条目的 250 mL 试剂溶液水量 ${waterMassG(bottleOnly, SPECS).toFixed(1)} g（整瓶按溶液体积计）`);

let salt = {
  volume_mL: 100, temperature_K: 298.15, contents: [waterEntry(100)],
  solids: [{ compound_id: "sodium_chloride", mass_g: 40, d32_mm: NACL_D32 }],
};
for (let i = 0; i < 4000; i++) {
  const out = dissolveStep(salt, SPECS, 0.5, 0);
  salt = { ...salt, contents: out.contents, solids: out.solids, volume_mL: out.volume_mL };
  if (i > 10 && out.dissolved_g < 1e-7) break;
}
const saltLeft = solidMassG(salt.solids);
const saltMol = molesOf(salt.contents, "sodium_chloride");
ok(saltLeft > 3.6 && saltLeft < 4.6,
  `40 g NaCl 入 100 g 水后剩 ${saltLeft.toFixed(2)} g（溶解度表 35.9 g/100 g 水，验收 ≤3%）`);
ok(Math.abs(saltMol * 58.44 + saltLeft - 40) < 1e-6, "溶解前后总质量守恒（mol×M + 未溶 = 加入量）");
ok(salt.volume_mL > 100, "溶解后溶液体积上涨（不写死 1.0 g/mL）");

// 逆溶解度：直接按曲线造一份 298 K 的饱和石膏溶液，再升温——析出由「溶解度上限」决定，
// 与溶解速率无关（速率是渐近的，等它自己爬到饱和要跑很久，不该拿来当饱和度证据）。
const gypSpec = SPECS.calcium_sulfate_dihydrate;
const cs298 = solubilityAt(gypSpec.solubility_curve, 298.15);
const satG = (cs298 / 100) * 100;
const satContents = addMoles(
  [waterEntry(100)], "calcium_sulfate_dihydrate", satG / gypSpec.molar_mass_g_mol, satG / gypSpec.crystal_density_g_ml / 1000,
);
const gypSat = {
  volume_mL: 100 + satG / gypSpec.crystal_density_g_ml, temperature_K: 298.15,
  contents: satContents,
  solids: [{ compound_id: "calcium_sulfate_dihydrate", mass_g: 0.5, d32_mm: 0.15 }],
};
const gypMolSat = molesOf(gypSat.contents, "calcium_sulfate_dihydrate");
// 016 起「过饱和 → 析出」不再瞬时完成：有晶面（这里的 0.5 g 石膏即晶种）→ 有限速率生长；
// 没有晶面 → 先成核（crystallizationStep 的均质通道）。这里验证有晶种时的生长总量。
let gypHot = { ...gypSat, temperature_K: 353.15 };
let gypGrown = 0;
for (let i = 0; i < 4000; i += 1) {
  const c = crystallizationStep(gypHot, SPECS, 0.5, {});
  gypHot = {
    ...gypHot, contents: c.contents, solids: c.solids, volume_mL: c.volume_mL, nucleation: c.nucleation,
  };
  gypGrown += c.grown_g;
  if (gypGrown > 0.03) break;
}
ok(gypGrown > 0.03,
  `石膏饱和液 298→353 K 生长析出 ${gypGrown.toFixed(4)} g（逆溶解度，按曲线 0.240→0.177）`);
ok(molesOf(gypHot.contents, "calcium_sulfate_dihydrate") < gypMolSat, "析出使溶液内溶质减少");

const load = payloadMassG({
  volume_mL: 100, temperature_K: 298.15, contents: [waterEntry(100)], solids: [],
  solution_density_g_ml: 1.1976,
}, SPECS);
ok(Math.abs(load - 119.76) < 0.01, "有求解密度时载荷按 ρ·V 算（Halite 饱和 1.1976 g/mL）");

// ── 17. 逐滴（Tate 定律 + 挤压排量 → 滴数 + 体积守恒） ──────────────────────
const vDropWater = tateDropVolumeMl(1.2, SURFACE_TENSION_WATER_N_M, 1.0);
ok(Math.abs(vDropWater - 0.0277) / 0.0277 < 0.02,
  `水在 φ1.2 mm 滴管上的单滴 ${vDropWater.toFixed(4)} mL（π·d·σ/(ρg) = 0.0277）`);
ok(vDropWater >= 0.02 && vDropWater <= 0.06, "单滴体积落在 0.02–0.06 mL 的真实胶头滴管区间（验收口径）");
// 与解析式独立复算：±30% 之外说明公式被写歪
const vDropAnalytic = (Math.PI * 0.0012 * SURFACE_TENSION_WATER_N_M) / (1000 * G_M_S2) * 1e6;
ok(Math.abs(vDropWater - vDropAnalytic) / vDropAnalytic < 0.3, "滴体积与 Tate 解析式一致（±30%）");

// 按压 3 s 的排量 → 滴数：频率由排量÷单滴体积决定，不是定时器拍数
const squeeze3s = DROPPER_DISPLACEMENT_ML_PER_S * 3;
const drops3s = Math.floor(squeeze3s / vDropWater);
ok(drops3s >= 5, `按住 3 s 出 ${drops3s} 滴（验收要求 ≥5）`);

// 尖端越粗滴越大（同一排量下滴数变少、总流量不变）
const vDropWide = tateDropVolumeMl(1.6, SURFACE_TENSION_WATER_N_M, 1.0);
ok(vDropWide > vDropWater, "尖端孔径 ↑ → 单滴体积 ↑");
ok(Math.floor(squeeze3s / vDropWide) < drops3s, "同排量下滴数随滴体积增大而减少（总流量守恒）");
// 密度进分母：饱和盐水（1.1976 g/mL）的滴比水小
ok(tateDropVolumeMl(1.2, SURFACE_TENSION_WATER_N_M, 1.1976) < vDropWater, "溶液密度 ↑ → 单滴体积 ↓");

// 逐滴累计：管内等分取走 n 滴，进容器的体积与摩尔都必须对得上
// 管内 1.8 mL 水 + 溶质份额 1.0 mL → 溶液体积 2.8 mL（ΣV 与 volume_mL 必须自洽）
let source = { volume_mL: 2.8, contents: addMoles([waterEntry(1.8)], "sodium_chloride", 0.027, 0.001) };
let target = { volume_mL: 50, contents: [waterEntry(50)] };
const molBefore = { src: molesOf(source.contents, "sodium_chloride"), dst: molesOf(target.contents, "sodium_chloride") };
let dropped = 0;
for (let i = 0; i < drops3s; i++) {
  const split = splitAliquot(source.contents, source.volume_mL, vDropWater);
  source = { volume_mL: Math.max(0, source.volume_mL - split.movedL), contents: split.kept };
  target = { volume_mL: target.volume_mL + split.movedL, contents: addMoles(target.contents, "sodium_chloride",
    molesOf(split.moved, "sodium_chloride"), split.moved.reduce((a, c) => a + c.volume_L, 0)) };
  dropped += split.movedL;
}
ok(Math.abs(dropped - drops3s * vDropWater) < 1e-9,
  `累计滴加 ${dropped.toFixed(4)} mL = 滴数 × 单滴体积（与容器体积增量一致）`);
ok(Math.abs(target.volume_mL - (50 + dropped)) < 1e-9, "目标容器体积增量 = 累计滴加体积（≤2% 验收）");
ok(Math.abs((molBefore.src + molBefore.dst)
  - (molesOf(source.contents, "sodium_chloride") + molesOf(target.contents, "sodium_chloride"))) < 1e-12,
  "逐滴前后溶质摩尔守恒（等分取样不创造也不消灭物质）");

console.log(`[bench-physics] 通过 ${passed} 项断言：液面水平/方位角/临界角/托里拆利/积分守恒/无预设值 + 药匙/Beverloo/Tate/溶解/天平/堆积 + 内容模型守恒`);

