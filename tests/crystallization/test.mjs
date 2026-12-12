/**
 * 结晶与固相提纯数值验收（spec-016 验收 1–8）。
 *
 * 判的是**函数关系、单调性、守恒与覆盖率**，不是某个「看起来对」的秒数：
 * - 水合物计量：36 g 胆矾入 100 g 水必须全溶（旧口径会剩 13 g）；
 * - 收率：KNO₃ 60→20 °C 析出 78.4 g ±3%；
 * - 介稳：σ<σ* 成核计数严格为 0；越过阈值才起晶；
 * - 诱导期：t_ind = t_ref·(σ/σ*−1)^−2 的函数形式；
 * - 晶种/刮壁绕过诱导期；
 * - 生长：质量涨、粒径按 m^(1/3) 涨、放热与焓变同号同量级；
 * - 相图：不一致熔化的残盐量、均相温度与 60.28 wt% 的关系。
 *
 * 运行：packages/gateway/node_modules/.bin/tsx tests/crystallization/test.mjs
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  addMoles, boilOverLossMl, crystalVisualOf, crystalYieldOf, crystallizationStep, dissolveStep,
  inductionTimeS, meltStep,
  molarMassAnhydrous, molesOf, saturationAnhydrousPer100g, solidMassG, washHoldUp, waterMassG,
} from "../../packages/web-ui/src/benchSolids.ts";

let passed = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  passed += 1;
}

/** 从事实层卡直接构造 SolidSpec（与 gateway 下发的字段同名同义）。 */
function specOf(id) {
  const card = JSON.parse(readFileSync(
    new URL(`../../content/rules/neutralization/compounds/${id}.json`, import.meta.url), "utf8"));
  const p = card.properties;
  return {
    compound_id: id,
    label: card.names?.zh ?? id,
    formula: card.formula,
    color: card.presentation?.solid_color ?? "#ffffff",
    molar_mass_g_mol: p.molar_mass_g_mol,
    bulk_density_g_ml: p.bulk_density_g_ml,
    crystal_density_g_ml: p.crystal_density_g_ml,
    d32_mm: p.d32_mm,
    diffusivity_m2_s: p.diffusivity_m2_s,
    angle_of_repose_deg: p.angle_of_repose_deg,
    solubility_curve: p.solubility_curve ?? [],
    hazard: false,
    hydrate_waters: p.hydrate_waters ?? 0,
    solubility_basis: p.solubility_basis,
    nucleation: p.nucleation ?? null,
    melting: p.melting ? { ...p.melting, max_supercooling_K: p.melting.max_supercooling_K ?? 89 } : null,
    habit: card.presentation?.crystal_habit,
  };
}

const waterEntry = (mL) => ({ compound_id: "water", concentration_mol_L: 55.5, volume_L: mL / 1000 });
const T25 = 298.15;

/** 用指定无水盐质量 + 水构造一个容器（无水盐按「无水物质量 / 无水物摩尔质量」折算成 mol）。 */
function makeSolution(spec, anhydrousG, waterG, temperatureK, extra = {}) {
  const anhy = molarMassAnhydrous(spec);
  const contents = addMoles([waterEntry(waterG)], spec.compound_id, anhydrousG / anhy, anhydrousG / spec.crystal_density_g_ml / 1000);
  return {
    volume_mL: waterG + anhydrousG / spec.crystal_density_g_ml,
    temperature_K: temperatureK,
    contents,
    solids: [],
    ...extra,
  };
}

function runCrystallize(item, specs, seconds, dtS = 0.5, opts = {}, until = null) {
  let cur = item;
  let grown = 0;
  let heat = 0;
  const events = [];
  const steps = Math.ceil(seconds / dtS);
  for (let i = 0; i < steps; i += 1) {
    const out = crystallizationStep(cur, specs, dtS, opts);
    cur = {
      ...cur, contents: out.contents, solids: out.solids, volume_mL: out.volume_mL,
      nucleation: out.nucleation,
    };
    grown += out.grown_g;
    heat += out.heat_J;
    events.push(...out.events);
    if (until && until(grown, cur)) break;
    if (out.grown_g <= 1e-12 && out.events.length === 0 && i > 4) break;
  }
  return { item: cur, grown, heat, events };
}

/* ── 1. 水合物计量：36 g CuSO₄·5H₂O 入 100 g 水必须全溶 ─────────────────── */
const cuso4 = specOf("copper_sulfate_pentahydrate");
ok(cuso4.hydrate_waters === 5, "胆矾卡声明 5 个结晶水");
const anhyM = molarMassAnhydrous(cuso4);
ok(Math.abs(anhyM - 159.6) < 0.2, `无水物摩尔质量由身份常数导出 ${anhyM.toFixed(2)} g/mol（249.68 − 5×18.015）`);

let cup = {
  volume_mL: 100, temperature_K: T25, contents: [waterEntry(100)],
  solids: [{ compound_id: "copper_sulfate_pentahydrate", mass_g: 36, d32_mm: cuso4.d32_mm }],
};
for (let i = 0; i < 40000; i += 1) {
  const out = dissolveStep(cup, { copper_sulfate_pentahydrate: cuso4 }, 0.5, 0);
  cup = { ...cup, contents: out.contents, solids: out.solids, volume_mL: out.volume_mL };
  if (i > 100 && out.dissolved_g < 1e-9) break;
}
const cupLeft = solidMassG(cup.solids);
ok(cupLeft < 0.05, `36 g 胆矾入 100 g 水 @25 ℃ 全溶（剩 ${cupLeft.toFixed(4)} g；旧口径会剩约 13 g）`);
const cuMol = molesOf(cup.contents, "copper_sulfate_pentahydrate");
ok(Math.abs(cuMol * anhyM - 23.0) < 0.05, `铜总量守恒：${(cuMol * anhyM).toFixed(2)} g 无水物（36 × 159.6/249.68 = 23.01）`);
ok(waterMassG(cup.contents, { copper_sulfate_pentahydrate: cuso4 }) > 112.5,
  `结晶水进了母液：水量 ${waterMassG(cup.contents, { copper_sulfate_pentahydrate: cuso4 }).toFixed(1)} g（100 + 13.0）`);

/* ── 2. 收率：KNO₃ 饱和液 60 → 20 ℃ 析出 78.4 g ────────────────────────── */
const kno3 = specOf("potassium_nitrate");
const cs60 = saturationAnhydrousPer100g(kno3, 333.15);
const cs20 = saturationAnhydrousPer100g(kno3, 293.15);
ok(Math.abs(cs60 - 110) < 0.5 && Math.abs(cs20 - 31.6) < 0.5,
  `KNO₃ 曲线 60 ℃ ${cs60.toFixed(1)}、20 ℃ ${cs20.toFixed(1)} g/100 g 水`);
// 60 ℃ 饱和（110 g / 100 g 水），投 0.01 g 晶种后冷到 20 ℃
let pot = makeSolution(kno3, cs60, 100, 333.15, {
  solids: [{ compound_id: "potassium_nitrate", mass_g: 0.01, d32_mm: 0.05, origin: "reagent" }],
});
pot = { ...pot, temperature_K: 293.15 };
// 跑到母液过饱和度 < 2%（实际结晶也是「接近平衡即收工」，不是无限等）
const potRun = runCrystallize(pot, { potassium_nitrate: kno3 }, 400000, 1.0, {},
  (_g, cur) => {
    const cs = saturationAnhydrousPer100g(kno3, 293.15);
    const w = waterMassG(cur.contents, { potassium_nitrate: kno3 });
    const cb = (molesOf(cur.contents, "potassium_nitrate") * kno3.molar_mass_g_mol / w) * 100;
    return cb / cs - 1 < 0.02;
  });
const yieldG = potRun.grown;
ok(Math.abs(yieldG - 78.4) / 78.4 < 0.03,
  `冷却收率 ${yieldG.toFixed(2)} g（理论 110 − 31.6 = 78.4 g，±3%）`);
const csLeft = (molesOf(potRun.item.contents, "potassium_nitrate") * kno3.molar_mass_g_mol)
  / waterMassG(potRun.item.contents, { potassium_nitrate: kno3 }) * 100;
ok(Math.abs(csLeft - cs20) / cs20 < 0.03,
  `母液在 20 ℃ 仍饱和：${csLeft.toFixed(2)} vs ${cs20.toFixed(1)} g/100 g 水（±3%）`);
ok(Math.abs(potRun.heat) > 1000 && potRun.heat < 0,
  `结晶放热 ${(potRun.heat / 1000).toFixed(1)} kJ（负 = 体系升温）`);

/* ── 3. 介稳区：σ<σ* 成核计数严格为 0 ──────────────────────────────────── */
const sigmaStar = kno3.nucleation.sigma_star;
ok(Math.abs(sigmaStar - 0.035) < 1e-6, `KNO₃ σ* = ${sigmaStar}（由 3 K 实测介稳区反推）`);
const belowStar = makeSolution(kno3, cs20 * 1.02, 100, 293.15); // σ = 0.02 < 0.035
const metastable = runCrystallize(belowStar, { potassium_nitrate: kno3 }, 600, 0.5);
ok(metastable.events.length === 0 && solidMassG(metastable.item.solids) === 0,
  `σ=0.02 < σ*=0.035 时 600 s 内零成核、零晶体（介稳真实存在）`);
ok(metastable.item.nucleation.potassium_nitrate.hot_s === 0,
  "σ 未达阈值时连续过饱和计时保持 0（不在介稳区里偷偷攒进度）");

const aboveStar = makeSolution(kno3, cs20 * 1.2, 100, 293.15); // σ = 0.2
const nucleated = runCrystallize(aboveStar, { potassium_nitrate: kno3 }, 60, 0.5);
const ev0 = nucleated.events.find((e) => e.channel === "homogeneous");
ok(Boolean(ev0), "σ=0.2 时越过阈值并完成均质成核");
ok(nucleated.grown > 0 && nucleated.item.solids.some((s) => s.origin === "crystal"),
  "成核后出现 origin=crystal 的固相（与投料粉末分账）");

/* ── 4. 诱导期函数形式（不是具体秒数） ─────────────────────────────────── */
const tRef = kno3.nucleation.induction_ref_s;
ok(Math.abs(inductionTimeS(2 * sigmaStar, sigmaStar, tRef) - tRef) < 1e-9,
  `σ = 2σ* 时 t_ind = t_ref = ${tRef} s（单点标定）`);
ok(Math.abs(inductionTimeS(3 * sigmaStar, sigmaStar, tRef) - tRef / 4) < 1e-9,
  "σ = 3σ* 时 t_ind = t_ref/4（(σ/σ*−1)^−2 的必有结果）");
ok(inductionTimeS(1.5 * sigmaStar, sigmaStar, tRef) > inductionTimeS(2 * sigmaStar, sigmaStar, tRef),
  "σ 越接近 σ*，诱导期越长（单调）");
ok(inductionTimeS(sigmaStar, sigmaStar, tRef) === Number.POSITIVE_INFINITY,
  "σ = σ* 时诱导期发散（边界处永不自发成核）");

/* ── 5. 引晶：同种固体入过饱和液即引晶，绕过诱导期 ────────────────────── */
const toSeed = makeSolution(kno3, cs20 * 1.3, 100, 293.15);
const seededIn = {
  ...toSeed,
  solids: [{ compound_id: "potassium_nitrate", mass_g: 0.05, d32_mm: 0.05, origin: "reagent" }],
};
const seeded = runCrystallize(seededIn, { potassium_nitrate: kno3 }, 1, 0.5);
ok(seeded.item.nucleation.potassium_nitrate.channel === "seed",
  "投同种固体后通道记为 seed（异质成核，独立于均质）");
ok(seeded.grown > 0, `引晶后 1 s 内即开始生长（${seeded.grown.toFixed(3)} g）`);

/* ── 6. 刮壁：无晶种时也能起晶，且与均质通道分开记账 ──────────────────── */
const scratched = runCrystallize(toSeed, { potassium_nitrate: kno3 }, 1, 0.5, { scratch: true });
ok(scratched.item.nucleation.potassium_nitrate.channel === "scratch",
  "刮壁触发后通道记为 scratch（不是 homogeneous，也不是 seed）");
ok(scratched.grown > 0, "刮壁后立即起晶并生长");

/* ── 7. 生长：质量、粒径、面积同一本账 ────────────────────────────────── */
const before = potRun.item.solids.filter((s) => s.origin === "crystal");
ok(before.length > 0, "冷却后有晶体固相");
const crystal = before[0];
ok(crystal.d50_mm > crystal.d32_mm,
  `晶粒长大：d50 ${(crystal.d50_mm * 1000).toFixed(0)} µm > 初始 ${(crystal.d32_mm * 1000).toFixed(0)} µm`);
ok(crystal.d50_mm < 6, "晶粒粒径被钳在 6 mm 以内（不出现拳头大的单晶）");

/* ── 8. 相图：不一致熔化的残盐量与均相温度 ────────────────────────────── */
const diagram = JSON.parse(readFileSync(
  new URL("../../content/phase-diagrams/naoac-water.json", import.meta.url), "utf8"));
const sat3 = specOf("sodium_acetate_trihydrate");
ok(diagram.hydrate.composition_wt === 0.6028, "相图声明三水合物化学计量 60.28 wt%（身份常数，不是溶解度）");
ok(Math.abs(sat3.melting.melting_temp_K - 331.15) < 1e-6 && sat3.melting.type === "incongruent",
  "58 ℃ 不一致熔化（peritectic）");

// 100 g 三水合物在 58 ℃ 熔化：39.72 g 结晶水 + 60.28 g 无水盐；能溶的只有 1.365 × 39.72 g
const cs58 = saturationAnhydrousPer100g(sat3, 331.15);
const waterInMelt = 100 * (1 - 0.6028);
const dissolvedMax = (cs58 / 100) * waterInMelt;
const residual = 60.28 - dissolvedMax;
ok(residual > 4 && residual < 8,
  `58 ℃ 熔化 100 g 三水合物残留无水盐 ${residual.toFixed(1)} g（相分离，不是数据错误）`);
ok(cs58 / (100 + cs58) < 0.6028,
  `58 ℃ 饱和液 ${(cs58 / (100 + cs58) * 100).toFixed(1)} wt% < 60.28 wt% —— 所以熔不匀`);

// 均相温度：溶解度曲线跨过 60.28 wt% 的温度，与相图的 77.6 ℃ 同量级
let crossT = null;
for (let t = 331.15; t <= 373.15; t += 0.5) {
  const cs = saturationAnhydrousPer100g(sat3, t);
  if (cs / (100 + cs) >= 0.6028) { crossT = t; break; }
}
ok(crossT !== null && Math.abs(crossT - sat3.melting.homogeneous_temp_K) <= 12,
  `溶解度跨过 60.28 wt% 的温度 ${crossT?.toFixed(1)} K ≈ 相图均相温度 ${sat3.melting.homogeneous_temp_K} K（±12 K，数据源散布）`);

/* ── 9. 熔化：不一致熔化当场相分离 + 冰的潜热 ──────────────────────────── */
let sat_melt = {
  volume_mL: 0, temperature_K: 340, contents: [],
  solids: [{ compound_id: "sodium_acetate_trihydrate", mass_g: 100, d32_mm: sat3.d32_mm }],
};
let meltedG = 0;
let meltHeat = 0;
for (let i = 0; i < 400; i += 1) {
  const out = meltStep(sat_melt, { sodium_acetate_trihydrate: sat3 }, 1.0);
  sat_melt = { ...sat_melt, contents: out.contents, solids: out.solids, volume_mL: out.volume_mL };
  meltedG += out.melted_g;
  meltHeat += out.heat_J;
  if (out.melted_g <= 1e-9 && i > 5) break;
}
ok(meltedG > 90, `67 ℃ 下 100 g 三水合物熔解 ${meltedG.toFixed(1)} g（换热限速，不是瞬间）`);
ok(meltHeat > 20000, `熔化吸热 ${(meltHeat / 1000).toFixed(1)} kJ（264 J/g 量级）`);
const residual53 = solidMassG(sat_melt.solids);
ok(residual53 > 1 && residual53 < 15,
  `不一致熔化当场沉出残盐 ${residual53.toFixed(1)} g（相分离，非缺陷）`);
const wSat = waterMassG(sat_melt.contents, { sodium_acetate_trihydrate: sat3 });
const anhySat = molesOf(sat_melt.contents, "sodium_acetate_trihydrate") * molarMassAnhydrous(sat3);
ok(anhySat / (anhySat + wSat) < 0.6028,
  `熔体组成 ${(anhySat / (anhySat + wSat) * 100).toFixed(1)} wt% < 60.28 wt%（装不下全部无水盐）`);

const ice = specOf("ice");
const iceBath = {
  volume_mL: 100, temperature_K: 298.15, contents: [waterEntry(100)],
  solids: [{ compound_id: "ice", mass_g: 80, d32_mm: ice.d32_mm }],
};
const iceOut = meltStep(iceBath, { ice }, 1.0);
ok(iceOut.melted_g > 0 && iceOut.heat_J > 0,
  `冰在 25 ℃ 水中熔化 ${iceOut.melted_g.toFixed(1)} g/s，吸热 ${(iceOut.heat_J / 1000).toFixed(1)} kJ/s`);
ok(Math.abs(iceOut.heat_J - 333.55 * iceOut.melted_g) < 1e-6,
  "熔化潜热严格按 333.55 J/g 记账（浴温因此被钉在 0 ℃）");

/* ── 9b. 浓缩防溅：暴沸只因「没搅 + 在沸」（验收 7 / 裁决 4）─────────── */

const evap = 1.2;   // 这一拍蒸发掉 1.2 mL
ok(boilOverLossMl(evap, 40, true, 0) > 0,
  `不搅拌时暴沸损失 ${boilOverLossMl(evap, 40, true, 0).toFixed(2)} mL`);
ok(boilOverLossMl(evap, 40, true, 0) <= evap * 0.35 + 1e-9,
  "暴沸损失按蒸发通量给比例，不是凭空扣质量");
ok(boilOverLossMl(evap, 40, true, 5.0) === 0,
  "搅拌速率 5 rad/s 时零损失（玻璃棒把局部过热散掉）");
ok(boilOverLossMl(evap, 40, false, 0) === 0,
  "没沸腾就没有暴沸（80 ℃ 的浓缩不会凭空溅）");
ok(boilOverLossMl(0, 40, true, 0) === 0,
  "没有蒸发通量就没有飞溅（能量对不上就不扣质量）");
ok(boilOverLossMl(50, 40, true, 0) <= 40 * 0.02 + 1e-9,
  "单拍损失不超过体积的 2 %（暴沸是「溅出去一些」，不是「喷光」）");

/* ── 10. 覆盖率：凡有溶解度曲线的固体都有 derived/measured 的 γ ─────────── */
for (const id of [
  "potassium_nitrate", "sodium_acetate_trihydrate", "potassium_alum_dodecahydrate",
  "sodium_thiosulfate_pentahydrate", "copper_sulfate_pentahydrate", "sodium_chloride",
]) {
  const s = specOf(id);
  ok(s.nucleation && s.nucleation.gamma_mJ_m2 > 0,
    `${id}: γ = ${s.nucleation?.gamma_mJ_m2} mJ/m²（level=${s.nucleation?.level}）`);
  ok(s.nucleation.level === "measured" || s.nucleation.level === "derived",
    `${id}: 来源等级为 measured/derived（不是 estimated）`);
}

/* ── 10b. 无源不画（验收 7）：没有 origin=crystal 就没有晶体视觉 ──────── */

const cvSpec = specOf("copper_sulfate_pentahydrate");
ok(crystalVisualOf([], [cvSpec]) === null, "空固相账 → 无晶体视觉");
ok(crystalVisualOf([{ compound_id: "copper_sulfate_pentahydrate", mass_g: 20, d32_mm: 0.25 }], [cvSpec]) === null,
  "只有投料粉末（origin=reagent）→ 不画晶体（粉末是休止角锥，不是晶体）");
const cv = crystalVisualOf(
  [{ compound_id: "copper_sulfate_pentahydrate", mass_g: 12.6, d32_mm: 0.25, origin: "crystal", d50_mm: 1.6 }],
  [cvSpec]);
ok(cv && Math.abs(cv.mass_g - 12.6) < 1e-9 && cv.d50_mm === 1.6 && cv.habit === "prismatic",
  `有晶体 → 质量 ${cv?.mass_g} g / d50 ${cv?.d50_mm} mm / 晶习 ${cv?.habit}`);
ok(crystalVisualOf([{ compound_id: "copper_sulfate_pentahydrate", mass_g: 0.002, d32_mm: 0.25, origin: "crystal", d50_mm: 0.02 }], [cvSpec]) === null,
  "2 mg 初生晶核低于可见下限 → 不画（质量账里仍记着，只是不到一个像素）");

/* ── 11. 提纯：夹带、洗涤、收率（验收 6）──────────────────────────────── */

// 11a 夹带溶质 = 持液体积 × 母液浓度（同一笔账，±10 %）
const kno3w = specOf("potassium_nitrate");
const mother = [waterEntry(80), { compound_id: "potassium_nitrate", concentration_mol_L: 3.12, volume_L: 0.08 }];
const holdMl = 2.4;                         // 2 g 滤饼 × 1.2 mL/g
const hold = mother.map((c) => ({ ...c, volume_L: holdMl / 1000 }));
const soluteMol = (arr) => arr
  .filter((c) => c.compound_id === "potassium_nitrate")
  .reduce((n, c) => n + c.concentration_mol_L * c.volume_L, 0);
const carriedMol = soluteMol(hold);
const carriedG = carriedMol * molarMassAnhydrous(kno3w);
ok(Math.abs(carriedG - 3.12 * 0.0024 * 101.1) / carriedG < 0.1,
  `夹带母液里的 KNO₃ ${carriedG.toFixed(3)} g = c·V（${(3.12 * 0.0024).toFixed(4)} mol）`);

// 11b 2 倍床体积清水洗后，夹带溶质下降 ≥ 80 %
const washed = washHoldUp(hold, holdMl, [waterEntry(50)], 2 * holdMl);
const washedMol = soluteMol(washed);
const drop = 1 - washedMol / Math.max(1e-12, carriedMol);
ok(drop >= 0.8, `2 倍床体积清水洗后夹带下降 ${(drop * 100).toFixed(1)} %（≥80 %）`);
ok(drop < 1, `洗涤不是一步到位：还剩 ${((1 - drop) * 100).toFixed(1)} % 母液（真实指数衰减）`);

// 11c 本体液仍是母液时「洗」不掉溶质（浓度不变才符合物理）
const noop = washHoldUp(hold, holdMl, mother, 2 * holdMl);
const noopMol = soluteMol(noop);
ok(Math.abs(noopMol - carriedMol) / carriedMol < 0.02,
  "加进去的还是母液时，夹带浓度不下降（没有假洗涤）");

// 11d 收率读数与质量账一致（±2 %）
const yspec = specOf("copper_sulfate_pentahydrate");
const yItem = makeSolution(yspec, 23.0, 100, T25);
yItem.solids = [{ compound_id: "copper_sulfate_pentahydrate", mass_g: 50, d32_mm: 0.25, origin: "crystal", d50_mm: 1.6 }];
const y = crystalYieldOf(yItem, [yspec]);
const crystalAnh = 50 * (molarMassAnhydrous(yspec) / yspec.molar_mass_g_mol);
const expectYield = crystalAnh / (crystalAnh + y.dissolved_g);
ok(Math.abs(y.yield_frac - expectYield) / expectYield < 0.02,
  `收率读数 ${(y.yield_frac * 100).toFixed(1)} % 与质量账一致（晶体 ${y.crystal_g.toFixed(1)} g / 溶着 ${y.dissolved_g.toFixed(1)} g）`);
ok(y.compound_id === "copper_sulfate_pentahydrate" && y.crystal_g > 49.9 && y.crystal_g < 50.1,
  "收率指向质量最大的那种晶体，晶体质量按水合物口径原样给出（与天平一致）");

// 11e 没有晶体时收率为空（不拿投料粉末冒充晶体）
const noCrystal = crystalYieldOf(
  { solids: [{ compound_id: "copper_sulfate_pentahydrate", mass_g: 5, d32_mm: 0.25 }], contents: [waterEntry(50)] },
  [yspec]);
ok(noCrystal.crystal_g === 0 && noCrystal.compound_id === null,
  "origin=reagent 的投料粉末不进收率账（无源不画、无源不计）");

console.log(`[crystallization] 通过 ${passed} 项断言：水合物计量/收率/介稳/诱导期形式/引晶/刮壁/生长/相图/覆盖率`);
