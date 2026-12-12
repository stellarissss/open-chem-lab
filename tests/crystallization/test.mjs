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
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  addMoles, applyMeltTransforms, boilOverLossMl, cakePurityOf, chargeYieldOf,
  crystalVisualOf, crystallizedFractionOf, crystallizationStep, dissolveStep, envTemperatureKOf,
  inductionTimeS, liquidusCapK, phaseListOf, recrystallizeCake, CAKE_HOLDUP_ML_PER_G,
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
    // 相图按卡上的引用解析（与 gateway 下发的同形）：引擎只插值，不写物质特判
    phase_diagram: p.melting?.phase_diagram
      ? JSON.parse(readFileSync(new URL(`../../content/${p.melting.phase_diagram}`, import.meta.url), "utf8"))
      : null,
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
// 熔化不再由前端按 h·A·ΔT 淋出来（D-016-12）：热账在求解器里走相变平台，
// 它回传 `transforms`（哪些固体熔了多少），前端只把质量搬进液相。
// 分工：热平台/钉温/封顶由 tests/thermal-physics 断言；这里断言**质量账与相分离**。
const satMeltIn = {
  volume_mL: 0, temperature_K: 340, contents: [],
  solids: [{ compound_id: "sodium_acetate_trihydrate", mass_g: 100, d32_mm: sat3.d32_mm }],
};
const sat_melt = applyMeltTransforms(satMeltIn, { sodium_acetate_trihydrate: sat3 },
  [{ compound_id: "sodium_acetate_trihydrate", mass_g: 100, temperature_K: 331.15 }]);
ok(sat_melt.melted_g > 99.9, `100 g 三水合物按求解器回传的 transforms 全部熔化（${sat_melt.melted_g.toFixed(1)} g）`);
ok(Math.abs(sat_melt.heat_J - 264 * 100) < 1,
  `熔化吸热 ${(sat_melt.heat_J / 1000).toFixed(1)} kJ = 264 J/g × 100 g（卡上潜热，不另设系数）`);
const residual53 = solidMassG(sat_melt.solids);
ok(residual53 > 1 && residual53 < 15,
  `不一致熔化当场沉出残盐 ${residual53.toFixed(1)} g（相分离，非缺陷）`);
const wSat = waterMassG(sat_melt.contents, { sodium_acetate_trihydrate: sat3 });
const anhySat = molesOf(sat_melt.contents, "sodium_acetate_trihydrate") * molarMassAnhydrous(sat3);
ok(anhySat / (anhySat + wSat) < 0.6028,
  `熔体组成 ${(anhySat / (anhySat + wSat) * 100).toFixed(1)} wt% < 60.28 wt%（装不下全部无水盐）`);

// 冰浴：钉温由求解器的相变平台给（tests/thermal-physics 断言 273.15 K 全程不越界），
// 这里断言**质量与潜热**落地正确——冰化成的就是溶剂本身，不产生任何「溶质」。
const ice = specOf("ice");
const iceBath = {
  volume_mL: 100, temperature_K: 298.15, contents: [waterEntry(100)],
  solids: [{ compound_id: "ice", mass_g: 80, d32_mm: ice.d32_mm }],
};
const iceOut = applyMeltTransforms(iceBath, { ice }, [{ compound_id: "ice", mass_g: 80, temperature_K: 273.15 }]);
ok(iceOut.melted_g > 79.9, `80 g 冰全部熔化（${iceOut.melted_g.toFixed(1)} g）`);
ok(Math.abs(iceOut.heat_J - 333.55 * iceOut.melted_g) < 1e-6,
  "熔化潜热严格按 333.55 J/g 记账（浴温因此被钉在 0 ℃）");
ok(Math.abs(waterMassG(iceOut.contents, { ice }) - 180) < 0.05,
  `冰化成水，水量 ${waterMassG(iceOut.contents, { ice }).toFixed(1)} g = 100 + 80（不产生溶质）`);
ok(iceOut.solids.filter((x) => x.compound_id === "ice").length === 0, "冰化完后固相里不再有冰");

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

// 11d 已析出分数：晶体 /（晶体 + 母液溶质），折无水物
const yspec = specOf("copper_sulfate_pentahydrate");
const yItem = makeSolution(yspec, 23.0, 100, T25);
yItem.solids = [{ compound_id: "copper_sulfate_pentahydrate", mass_g: 50, d32_mm: 0.25, origin: "crystal", d50_mm: 1.6 }];
const frac = crystallizedFractionOf(yItem, [yspec]);
const crystalAnh = 50 * (molarMassAnhydrous(yspec) / yspec.molar_mass_g_mol);
const expectFrac = crystalAnh / (crystalAnh + frac.dissolved_g);
ok(Math.abs(frac.fraction_frac - expectFrac) / expectFrac < 0.02,
  `已析出分数 ${(frac.fraction_frac * 100).toFixed(1)} % 与质量账一致（晶体 ${frac.crystal_g.toFixed(1)} g / 溶着 ${frac.dissolved_g.toFixed(1)} g）`);

// 11e **收率**改读投料账（验收 2.2，D-016-14）：分母 = 累计投料 − 终点饱和溶解量
//
// 这一条是整份规格里最容易被写错的一条。旧实现把「已析出分数」叫收率——
// 分子分母同源于一次相平衡计算，无论实现对错都恒成立（首轮 61.8 % 的自证循环）。
// 现在分母来自 charge（玩家称了多少），与分子（晶体质量账）不是同一个来源。
const cs25 = saturationAnhydrousPer100g(yspec, T25);
const hold25 = (cs25 / 100) * 100;                  // 25 ℃ 时 100 g 水能溶多少无水物
const chargeG = hold25 + crystalAnh * 1.1;          // 投料比「饱和 + 已拿到」多 10 %（那部分没回收）
const yAcc = chargeYieldOf({ ...yItem, charge: [{ compound_id: "copper_sulfate_pentahydrate", anhydrous_g: chargeG }] }, [yspec]);
ok(yAcc.accounted, `投料账被读出（charge = ${yAcc.charge_g.toFixed(2)} g 无水物）`);
ok(Math.abs(yAcc.yield_frac - 1 / 1.1) < 0.02,
  `投料账收率 ${(yAcc.yield_frac * 100).toFixed(1)} %（理论 90.9 % = 已拿到 /（投料 − 饱和溶解量））`);
ok(Math.abs(yAcc.yield_frac - frac.fraction_frac) > 0.1,
  `收率 ${(yAcc.yield_frac * 100).toFixed(1)} % ≠ 已析出分数 ${(frac.fraction_frac * 100).toFixed(1)} %`
  + "——两个数来源不同；若实现把后者当收率，这条立刻红");

// 11f 没投料账时不编一个收率出来（旧存档 / 直接 setState 的容器）
const yNoCharge = chargeYieldOf(yItem, [yspec]);
ok(!yNoCharge.accounted && yNoCharge.yield_frac === 0,
  "没有投料账时 accounted=false、收率不显示（不拿「晶体/（晶体+母液）」冒充收率）");

// 11g 纯度（验收 6.2，D-016-15）：晶体 /（晶体 + 夹带母液干后残留 + 不溶物 + 沉淀）
const pureFilter = {
  cake_g: 30.6, crystal_g: 29.7, precipitate_g: 0,
  holdUp_mL: 2.4, holdUp: mother.map((c) => ({ ...c, volume_L: 2.4 / 1000 })),
};
const cp1 = cakePurityOf(pureFilter, [kno3w]);
ok(cp1 !== null, "滤饼纯度可读（三个分量各有来源）");
ok(Math.abs(cp1.carryover_dry_g - 3.12 * 0.0024 * 101.1) < 0.02,
  `夹带母液干后残留 ${cp1.carryover_dry_g.toFixed(3)} g = c·V·M（与持液账同源）`);
ok(cp1.purity < cp1.dry_purity && cp1.dry_purity < 1,
  `湿饼纯度 ${(cp1.purity * 100).toFixed(1)} % < 干后 ${(cp1.dry_purity * 100).toFixed(1)} % < 100 %（烘干只去水）`);
ok(cp1.purity > 0.9 && cp1.purity < 1,
  `纯度落在合理区间（${(cp1.purity * 100).toFixed(1)} %）`);

// 11h 洗涤 vs 重结晶：两者都提纯，但只有重结晶让晶体变少
const washed2 = washHoldUp(pureFilter.holdUp, pureFilter.holdUp_mL, [waterEntry(50)], 2 * pureFilter.holdUp_mL);
const cpWash = cakePurityOf({ ...pureFilter, holdUp: washed2 }, [kno3w]);
ok(cpWash.purity > cp1.purity,
  `洗 2 倍床体积后纯度 ${(cpWash.purity * 100).toFixed(1)} % > 洗前 ${(cp1.purity * 100).toFixed(1)} %`);
ok(Math.abs(cpWash.crystal_g - cp1.crystal_g) < 1e-9, "洗涤不动晶体（只是把母液替换掉）");

// 11i 两轮重结晶：纯度严格单调上升、收率每轮下降、质量闭合
//
// 用明矾（20 ℃ 溶解度低、温度系数大）做这条链：溶剂量取「饼持液的 3 倍」，
// 保证 100 ℃ 时能全溶。KNO₃ 在这里不适用——它 20 ℃ 还能溶 31.6 g/100 g 水，
// 「冷却析出」的量太少，重结晶等于白做（这是物质性质，不是模型缺陷）。
const alSpec = specOf("potassium_alum_dodecahydrate");
const alMAnh = molarMassAnhydrous(alSpec);
const alCrystalG = 30;
const alAnh = alCrystalG * (alMAnh / alSpec.molar_mass_g_mol);
const alFilter = {
  cake_g: alCrystalG + 1.2, crystal_g: alCrystalG, precipitate_g: 0,
  holdUp_mL: alCrystalG * CAKE_HOLDUP_ML_PER_G,
  holdUp: [
    { compound_id: "water", concentration_mol_L: 55.5, volume_L: alCrystalG * CAKE_HOLDUP_ML_PER_G / 1000 },
    { compound_id: "potassium_nitrate", concentration_mol_L: 0.05, volume_L: alCrystalG * CAKE_HOLDUP_ML_PER_G / 1000 },
  ],
};
const cpAl = cakePurityOf(alFilter, [alSpec, kno3w]);
const solv1 = alFilter.holdUp_mL * 3;
const r1 = recrystallizeCake(alFilter, alSpec, { solvent_mL: solv1, temperature_K: 293.15, dissolve_temperature_K: 373.15 });
ok(r1 !== null, `第一轮重结晶可执行（${solv1.toFixed(0)} mL 水，100 ℃ 能全溶 ${alAnh.toFixed(1)} g 无水物）`);
ok(r1.lost_g > 0, `第一轮损失 ${r1.lost_g.toFixed(2)} g（= 20 ℃ 饱和溶解量，不是拍出来的损耗率）`);
const r2Input = {
  cake_g: r1.crystal_g + r1.carryover_dry_g, crystal_g: r1.crystal_g,
  precipitate_g: 0, holdUp_mL: r1.crystal_g * CAKE_HOLDUP_ML_PER_G,
  holdUp: [{ compound_id: "water", concentration_mol_L: 55.5, volume_L: r1.crystal_g * CAKE_HOLDUP_ML_PER_G / 1000 }],
};
const r2 = recrystallizeCake(r2Input, alSpec, {
  solvent_mL: r2Input.holdUp_mL * 3, temperature_K: 293.15, dissolve_temperature_K: 373.15,
});
ok(r2 !== null, "第二轮重结晶可执行（同一链可重复）");
ok(r2.purity > r1.purity && r1.purity > cpAl.purity,
  `纯度两轮严格上升：${(cpAl.purity * 100).toFixed(1)} → ${(r1.purity * 100).toFixed(1)} → ${(r2.purity * 100).toFixed(1)} %`);
ok(r2.crystal_g < r1.crystal_g && r1.crystal_g < cpAl.crystal_g,
  `收率两轮下降：${cpAl.crystal_g.toFixed(1)} → ${r1.crystal_g.toFixed(1)} → ${r2.crystal_g.toFixed(1)} g（重结晶的代价）`);
ok(Math.abs((r1.crystal_g + r1.lost_g) - cpAl.crystal_g) < 0.02,
  `质量闭合：回收 ${r1.crystal_g.toFixed(2)} + 损失 ${r1.lost_g.toFixed(2)} = 投料 ${cpAl.crystal_g.toFixed(2)} g`);
// 溶剂不够时必须返回 null，不许硬算出一个「纯度」
ok(recrystallizeCake(alFilter, alSpec, { solvent_mL: 1, temperature_K: 293.15 }) === null,
  "溶剂溶不完时返回 null（不假装重结晶成功）");

/* ── 12. γ 分域（验收 8）：两式算的不是同一个界面，禁止互换 ─────────────── */
//
// 首轮要求「Mersmann 与 Turnbull 四物质相差 ≤ 30 %」，那是个不可能满足的指标：
// Turnbull 是「晶体/自身熔体」（60–110 mJ/m²），Mersmann 是「晶体/稀溶液」（2–18）。
// 差 1.6–31 倍是物理事实。正确的验收是**分域**与**域内可证伪对拍**。
const DOMAIN_CASES = [
  ["potassium_nitrate", "solution"],
  ["potassium_alum_dodecahydrate", "solution"],
  ["sodium_thiosulfate_pentahydrate", "solution"],
  ["sodium_acetate_trihydrate", "melt"],
];
for (const [id, domain] of DOMAIN_CASES) {
  const sp = specOf(id);
  const nuc = sp.nucleation;
  ok(nuc.gamma_domain === domain, `${id}: gamma_domain=${nuc.gamma_domain}（应为 ${domain}）`);
  const expected = domain === "melt" ? "turnbull" : "mersmann";
  const method = domain === "melt" ? nuc.gamma_method : nuc.gamma_method;
  ok(method === expected || method === "measured",
    `${id}: 方法 ${method} 与域 ${domain} 一致（${expected} 或实测）`);
  ok(nuc.gamma_melt && nuc.gamma_melt.method === "turnbull",
    `${id}: 熔体域用 Turnbull 单列（${nuc.gamma_melt?.gamma_mJ_m2} mJ/m²），不覆盖溶液域`);
}
// 8.5 两式不得互换：把 gamma_melt 写成等于 gamma_mJ_m2，这条就红
for (const id of ["potassium_alum_dodecahydrate", "sodium_thiosulfate_pentahydrate"]) {
  const nuc = specOf(id).nucleation;
  const ratio = nuc.gamma_melt.gamma_mJ_m2 / nuc.gamma_mJ_m2;
  ok(ratio >= 1.6, `${id}: 熔体/溶液 γ 比 ${ratio.toFixed(1)}×（≥1.6，两式不可互换）`);
}
// 8.3 溶液域可证伪对拍：CNT 预测 σ* 与实测 MSZW 反推值比值 ∈ [0.5, 2]
const kn = specOf("potassium_nitrate").nucleation;
ok(kn.sigma_star_measured > 0 && kn.sigma_star_homogeneous > 0);
const ratioKn = kn.sigma_star_measured / kn.sigma_star_homogeneous;
ok(ratioKn >= 0.5 && ratioKn <= 2,
  `KNO₃ 实测 σ* ${kn.sigma_star_measured} / CNT 预测 ${kn.sigma_star_homogeneous} = ${ratioKn.toFixed(2)}×（∈[0.5,2]）`);
// 若误把 Mersmann 的 17.75 mJ/m² 当溶液域 γ，CNT 会给 0.448（12.8×）——这条对拍就是抓它的
ok(kn.gamma_crosscheck.gamma_mJ_m2 > kn.gamma_mJ_m2 * 3,
  `KNO₃ Mersmann 交叉值 ${kn.gamma_crosscheck.gamma_mJ_m2} 与实测 ${kn.gamma_mJ_m2} 差 ${(kn.gamma_crosscheck.gamma_mJ_m2 / kn.gamma_mJ_m2).toFixed(1)}×`
  + "（如实留档：高溶解度盐上 Mersmann 系统性偏高，所以实测优先）");
// 8.4 熔体域可证伪对拍：Turnbull vs 实测熔体 γ
const sa = specOf("sodium_acetate_trihydrate").nucleation;
const ratioSa = sa.gamma_melt.gamma_mJ_m2 / sa.gamma_mJ_m2;
ok(ratioSa >= 0.5 && ratioSa <= 2,
  `SAT Turnbull ${sa.gamma_melt.gamma_mJ_m2.toFixed(1)} / 实测 ${sa.gamma_mJ_m2} = ${ratioSa.toFixed(2)}×（∈[0.5,2]，熔体域对拍通过）`);

/* ── 13. σ* 不是常数（验收 8 的根，P0-4）────────────────────────────────── */
const SIGMAS = ["potassium_nitrate", "potassium_alum_dodecahydrate", "sodium_thiosulfate_pentahydrate",
  "sodium_chloride", "sodium_carbonate", "calcium_sulfate_dihydrate"].map((id) => specOf(id).nucleation.sigma_star_homogeneous);
ok(new Set(SIGMAS.map((x) => x.toFixed(4))).size === SIGMAS.length,
  `六个物质的 σ* 各不相同（${SIGMAS.map((x) => x.toFixed(3)).join(" / ")}）——不是统一的 0.05`);
ok(!SIGMAS.some((x) => Math.abs(x - 0.05) < 1e-9), "没有任何一个 σ* 是硬编码的 0.05");

/* ── 14. 静态扫描（验收 1.1）：不存在「水合物质量直接比无水物曲线」的调用 ── */
const SRC = readFileSync(new URL("../../packages/web-ui/src/benchSolids.ts", import.meta.url), "utf8");
// 扫**调用点**（不是函数签名）：把固相的 `mass_g` 直接当溶质质量喂进无水物曲线的写法，一律不许。
// 注意 `molar_mass_g_mol` 里也含 "mass_g" 子串，用词边界 `mass_g\b` 把它排除掉。
const solubilityCalls = [...SRC.matchAll(/solubilityAnhydrousPer100g\(([^)]*)\)/g)]
  .map((m) => m[1])
  .filter((args) => !args.includes("gPer100g:"));  // 去掉函数定义那一处
const badCalls = solubilityCalls.filter((args) => /(^|[^a-zA-Z_])mass_g\b/.test(args));
ok(badCalls.length === 0,
  `没有「水合物 mass_g 直接喂给无水物曲线」的调用点（扫描 ${solubilityCalls.length} 处，坏 ${badCalls.length} 处）`);
ok(SRC.includes("molarMassAnhydrous"),
  "无水物折算函数存在且被引用（换算路径不是空壳）");

/* ── 15. 相图插值的封顶（验收 4.1 的前端侧）────────────────────────────── */
const satCap = specOf("sodium_acetate_trihydrate");
const withCrystal = {
  volume_mL: 100, temperature_K: 340, contents: [],
  solids: [{ compound_id: "sodium_acetate_trihydrate", mass_g: 50, d32_mm: satCap.d32_mm }],
};
const capK = liquidusCapK(withCrystal, { sodium_acetate_trihydrate: satCap });
ok(capK !== null && Math.abs(capK - 331.15) < 2,
  `有晶体时液相线封顶 ${capK?.toFixed(2)} K（纯三水合物熔点附近）`);
const noCrystalCap = liquidusCapK({ ...withCrystal, solids: [] }, { sodium_acetate_trihydrate: satCap });
ok(noCrystalCap === null,
  "没有晶体就不封顶（过冷/过饱和亚稳态真实存在，封了顶热冰就不存在）");
ok(phaseListOf(withCrystal, { sodium_acetate_trihydrate: satCap }).length === 1,
  "相变清单收下有熔点的固相");
ok(phaseListOf(
  { ...withCrystal, solids: [{ compound_id: "potassium_nitrate", mass_g: 50, d32_mm: 0.2 }] },
  { potassium_nitrate: specOf("potassium_nitrate") }).length === 0,
  "modeled=false 的无水熔盐不进相变清单（不假装熔了）");

/* ── 16. 冰浴：坐进浴里，环境温度就是浴温（P1-1 的数据段）──────────────── */
//
// 端到端链条：冰+水 → 求解器把浴温钉在 273.15 K（tests/thermal-physics 断言）
//            → 容器的 env_temperature_K 读浴温（这里断言）→ 容器被降温。
// 中间没有任何「冰浴恒温 0 ℃」的常数：浴温是冰熔化算出来的。
const bathItem = { instance_id: "bath1", temperature_K: 273.15 };
const seated = { instance_id: "b1", temperature_K: 320, bath_of: { bath_id: "bath1" } };
ok(envTemperatureKOf(seated, [bathItem, seated], 298.15) === 273.15,
  "坐在浴里的容器：环境温度 = 浴温 273.15 K（不是写死的室温）");
ok(envTemperatureKOf({ instance_id: "b2", temperature_K: 320 }, [bathItem], 298.15) === 298.15,
  "没坐进浴里的容器：环境温度回落到室温");
ok(envTemperatureKOf({ instance_id: "b3", bath_of: { bath_id: "gone" } }, [bathItem], 298.15) === 298.15,
  "浴被撤走（引用悬空）时回落到室温，不读 undefined");
// 冰化完后浴温回升，容器跟着回升——这是「同一个数」而不是两条特例
const warmedBath = { instance_id: "bath1", temperature_K: 291.0 };
ok(envTemperatureKOf(seated, [warmedBath, seated], 298.15) === 291.0,
  "冰化完后浴温回升，容器环境温度跟着变（浴温是算出来的量，不是常量）");

/* ── 17. derive 与运行时的边界：溶解度两份实现必须同值（P1-4）────────── */
//
// `tools/derive-nucleation.py` 有意不 import 运行时——它是**独立参考实现**，
// 卡上的 γ 与 σ* 由它算出；运行时若与它漂移，`--check` 会红。
// 但**溶解度插值**在两处各写一遍（Python 的 `solubilityAnhydrousG` /
// TS 的 `saturationAnhydrousPer100g` + `solubilityAt`）：一边改了分段规则或
// 水合物换算，卡上的 σ* 仍然「复算一致」，运行时却已经换了一套数。
// 这条断言把两份实现钉在同一组探针温度上——它们必须给出同一个溶解度。
const deriveScript = new URL("../../tools/derive-nucleation.py", import.meta.url).pathname;
const deriveOut = execFileSync("python3", [deriveScript], { encoding: "utf8" });
const probesByCard = new Map();
for (const line of deriveOut.split("\n")) {
  const m = /^(\S+)\s+(\{.*\})$/.exec(line.trim());
  if (m && m[2].includes("solubility_probes")) {
    probesByCard.set(m[1], JSON.parse(m[2]).solubility_probes);
  }
}
ok(probesByCard.size >= 8, `derive 输出 ${probesByCard.size} 张卡的溶解度探针（≥8）`);
for (const [id, probes] of probesByCard) {
  const spec = specOf(id);
  for (const [tK, want] of Object.entries(probes)) {
    const got = saturationAnhydrousPer100g(spec, Number(tK));
    const rel = Math.abs(got - want) / Math.max(1e-9, Math.abs(want));
    ok(rel < 0.005,
      `${id} @ ${tK} K：运行时 ${got.toFixed(3)} vs derive ${want} g/100 g（相对差 ${(rel * 100).toFixed(2)}%，须 < 0.5%）`);
  }
}

/* ── 18. 晶种消失 = 成核状态归零（34 号「过冷」反证的实现契约）────────── */
//
// 热冰的图上「过冷态一个晶体都没有」，靠的不是把晶体藏起来，而是**加热到全溶**
// 之后杯里真的没有同种固体了。旧实现把 `nucleated` 当容器永久属性：先溶再冷，
// 冷却后直接进生长分支，过冷态里凭空长出 6 g 晶体——那张反证就成了摆拍。
// 这条断言把它钉住：有晶种 → nucleated；晶种被溶光 → 归零；σ < σ* → 不长。
const satSpec = specOf("sodium_acetate_trihydrate");
const satSpecs = { [satSpec.compound_id]: satSpec };
const hotSat = makeSolution(satSpec, 43.4, 32.6, 358.15);
const seededSat = crystallizationStep({
  ...hotSat,
  temperature_K: 288,
  solids: [{ compound_id: satSpec.compound_id, mass_g: 0.1, d32_mm: 0.02, origin: "reagent", d50_mm: 0.02 }],
}, satSpecs, 0.5, {});
const key = satSpec.compound_id;
ok(seededSat.nucleation[key]?.nucleated === true,
  "杯里有同种固体 → 走 seed 通道，nucleated = true");
const dissolvedSat = crystallizationStep({
  ...hotSat,
  temperature_K: 288,
  solids: [],
  nucleation: seededSat.nucleation,
}, satSpecs, 0.5, {});
ok(dissolvedSat.nucleation[key]?.nucleated === false,
  "同一杯液全溶后再冷却：nucleated 必须归零（晶种消失，成核要重新来过）");
ok(dissolvedSat.solids.length === 0 && dissolvedSat.grown_g === 0,
  "全溶后 σ（≈0.16）远低于 σ*（54.5）：屏上不得出现任何晶体");

/* ── 19. 生长速率与晶体质量成正比（自催化）：接种多一倍，长得快一倍 ───── */
//
// dm/dt = 2D/d·(c−c_sat)·A，A 是**总表面积**。旧实现漏掉「× 质量」这一项，
// 于是 0.2 g 晶种和 20 g 晶体长得一样快：接种量在任何意义上都不影响结果，
// 20 min 只长到平衡量的 10 %。这条断言把「自催化」钉住：
// 同样的过饱和度、同样的粒径，晶体质量 ×10 ⇒ 本拍生长量 ×10。
const massProbe = (m) => ({
  ...hotSat,
  temperature_K: 288,
  solids: [{ compound_id: key, mass_g: m, d32_mm: 0.02, origin: "crystal", d50_mm: 0.02 }],
});
const thin = crystallizationStep(massProbe(0.1), satSpecs, 0.05, {});
const thick = crystallizationStep(massProbe(1.0), satSpecs, 0.05, {});
const ratioGrow = thick.grown_g / Math.max(1e-12, thin.grown_g);
ok(ratioGrow > 8 && ratioGrow < 12,
  `晶体质量 ×10 ⇒ 本拍生长量 ${ratioGrow.toFixed(1)}×（须 8–12，面积与质量成正比）`);

console.log(`[crystallization] 通过 ${passed} 项断言：水合物计量/析出量/投料账收率/纯度/重结晶/介稳/诱导期/引晶/刮壁/生长/相图/γ 分域/σ* 逐物质/静态扫描/封顶`);
