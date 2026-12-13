/**
 * 016 补章 · 固相形态数值验收（悬浮/沉降/凝胶）。
 *
 * 判的是**物理量之间的关系与守恒**，不是某个「看起来对」的秒数：
 * - Stokes 速度对拍独立公式（常数漂移即红）；
 * - 搅拌悬起、停搅按 d50 分开沉（1 mm 沉底、20 µm 仍悬）；
 * - suspended + settled 逐拍恒等于晶体质量；
 * - 同一固相体积分数下，立方晶不锁、针晶锁（按晶习分档，不是单常数）；
 * - 无晶体 → 不沉降、不凝胶（无源不画）；
 * - 可证伪：密度差为 0（v=0）→ 悬浮分数不随时间变。
 *
 * 运行：packages/gateway/node_modules/.bin/tsx tests/solid-form/test.mjs
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PHI_GEL_BY_HABIT, solidFormStep } from "../../packages/web-ui/src/benchSolids.ts";

let passed = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  passed += 1;
}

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
    melting: null,
    phase_diagram: null,
    habit: card.presentation?.crystal_habit,
  };
}

const SPECS = {
  copper_sulfate_pentahydrate: specOf("copper_sulfate_pentahydrate"),
  sodium_acetate_trihydrate: specOf("sodium_acetate_trihydrate"),
  sodium_chloride: specOf("sodium_chloride"),
};

/** 一个装水的容器（ρ_l 由水量/体积给出，与引擎同源）。 */
function vessel({ waterMl = 100, solids = [], density })
  {
  return {
    volume_mL: waterMl,
    temperature_K: 298.15,
    contents: [{ compound_id: "water", concentration_mol_L: 55.5, volume_L: waterMl / 1000 }],
    solids,
    ...(density ? { solution_density_g_ml: density } : {}),
  };
}

const crystal = (id, mass_g, d50_mm) => ({
  compound_id: id, mass_g, d32_mm: d50_mm, d50_mm, origin: "crystal",
});

/* ── 1. Stokes 速度对拍独立公式 ───────────────────────────────────────── */
{
  const c = vessel({ solids: [crystal("copper_sulfate_pentahydrate", 10, 1.0)] });
  const f = solidFormStep(c, SPECS, 0.1, { levelHeightMm: 50 });
  const e = f.settle[0];
  const expect = 9.81 * (1.0 / 1000) ** 2 * (2.286 - 1.0) * 1000 / (18 * 0.890e-3) * 1000;
  ok(Math.abs(e.v_mm_s - expect) / expect < 1e-6,
    `1 mm 胆矾 Stokes 速度对拍：${e.v_mm_s.toFixed(2)} vs ${expect.toFixed(2)} mm/s`);
  ok(e.v_mm_s > 700 && e.v_mm_s < 900, `1 mm 晶体沉降速度在物理量级（${e.v_mm_s.toFixed(0)} mm/s）`);
}

/* ── 2. 搅拌悬起；停搅后 1 mm 沉底、20 µm 仍悬 ───────────────────────── */
{
  // 20 µm 与 1 mm 各 10 g，同杯
  const c = vessel({ solids: [
    crystal("copper_sulfate_pentahydrate", 10, 0.02),
    crystal("sodium_chloride", 10, 1.0),
  ] });
  // 搅拌 3 s：两者都被搅起
  let f = solidFormStep(c, SPECS, 1, { stirRateRadS: 2, levelHeightMm: 50 });
  const frac = (ff, id) => {
    const e = ff.settle.find((s) => s.compound_id === id);
    return e.suspended_g / 10;
  };
  ok(frac(f, "copper_sulfate_pentahydrate") > 0.6, "搅拌时 20 µm 悬浮分数 > 0.6");
  ok(frac(f, "sodium_chloride") > 0.6, "搅拌时 1 mm 悬浮分数 > 0.6");

  // 停搅 60 s（60 拍 × 1 s）：1 mm 沉底、20 µm 仍悬
  let item = { ...c, solidForm: f };
  for (let i = 0; i < 60; i++) {
    f = solidFormStep(item, SPECS, 1, { stirRateRadS: 0, levelHeightMm: 50 });
    item = { ...item, solidForm: f };
  }
  ok(frac(f, "sodium_chloride") < 0.05, `停搅 60 s 后 1 mm 晶体悬浮 < 0.05（实测 ${frac(f, "sodium_chloride").toFixed(3)}）`);
  ok(frac(f, "copper_sulfate_pentahydrate") > 0.5, `停搅 60 s 后 20 µm 晶体仍悬 > 0.5（实测 ${frac(f, "copper_sulfate_pentahydrate").toFixed(3)}）`);
  ok(frac(f, "sodium_chloride") < frac(f, "copper_sulfate_pentahydrate"), "细晶比粗晶悬得更久（d50 决定，非 origin）");
}

/* ── 3. suspended + settled 逐拍恒等于晶体质量 ───────────────────────── */
{
  let item = vessel({ solids: [crystal("copper_sulfate_pentahydrate", 12.34, 0.3)] });
  for (let i = 0; i < 40; i++) {
    const f = solidFormStep(item, SPECS, 0.5, { stirRateRadS: i < 20 ? 1 : 0, levelHeightMm: 45 });
    const e = f.settle[0];
    ok(Math.abs(e.suspended_g + e.settled_g - 12.34) < 1e-9,
      `第 ${i} 拍 suspended+settled = 12.34 g`);
    item = { ...item, solidForm: f };
  }
}

/* ── 4. 同一 φ 下按晶习分档：立方不锁、针状锁 ───────────────────────── */
{
  // φ = 0.13：V_crystal/(V_crystal+100) = 0.13 → V_crystal = 14.94 mL
  const vC = 100 * 0.13 / 0.87;
  const cubicMass = vC * SPECS.sodium_chloride.crystal_density_g_ml;
  const needleMass = vC * SPECS.sodium_acetate_trihydrate.crystal_density_g_ml;

  const fc = solidFormStep(vessel({ solids: [crystal("sodium_chloride", cubicMass, 0.2)] }), SPECS, 0.1, { levelHeightMm: 50 });
  ok(Math.abs(fc.slurry.phi - 0.13) < 0.005, `立方晶 φ=0.13（实测 ${fc.slurry.phi.toFixed(3)}）`);
  ok(fc.slurry.gelled === false, `φ=0.13 的立方晶不锁杯（φ_gel=${fc.slurry.phi_gel}）`);

  const fn = solidFormStep(vessel({ solids: [crystal("sodium_acetate_trihydrate", needleMass, 0.2)] }), SPECS, 0.1, { levelHeightMm: 50 });
  ok(Math.abs(fn.slurry.phi - 0.13) < 0.005, `针晶 φ=0.13（实测 ${fn.slurry.phi.toFixed(3)}）`);
  ok(fn.slurry.gelled === true, `φ=0.13 的针晶锁杯（φ_gel=${fn.slurry.phi_gel}）`);

  ok(PHI_GEL_BY_HABIT.needle < PHI_GEL_BY_HABIT.cubic, "针状阈值严格低于等轴阈值（分档非常数）");
}

/* ── 5. 无晶体 → 不沉降、不凝胶 ─────────────────────────────────────── */
{
  const f = solidFormStep(vessel({ solids: [] }), SPECS, 1, { levelHeightMm: 50 });
  ok(f.settle.length === 0 && f.slurry.phi === 0 && f.slurry.gelled === false,
    "无晶体时 settle 为空、φ=0、不凝胶（无源不画）");
}

/* ── 6. 可证伪：密度差为 0 → v=0 → 悬浮分数不随时间变 ───────────────── */
{
  // 把液体密度设成与晶体相同（1.0 vs 1.0）→ Stokes v = 0
  const base = vessel({ waterMl: 100, solids: [crystal("copper_sulfate_pentahydrate", 5, 0.02)], density: 2.286 });
  let item = { ...base, solidForm: solidFormStep(base, SPECS, 0.1, { stirRateRadS: 0, levelHeightMm: 50 }) };
  const before = item.solidForm.settle[0].suspended_g;
  for (let i = 0; i < 60; i++) {
    const f = solidFormStep(item, SPECS, 1, { stirRateRadS: 0, levelHeightMm: 50 });
    item = { ...item, solidForm: f };
  }
  ok(Math.abs(item.solidForm.settle[0].v_mm_s) < 1e-9, "密度差为 0 时 v=0");
  ok(Math.abs(item.solidForm.settle[0].suspended_g - before) < 1e-9, "v=0 时 60 s 后悬浮分数不变（没给速度就不动）");
}

/* ── 7. 干堆（无液体）：不是浆料，不悬浮、不判凝胶 ───────────────────── */
{
  // 药匙把晶体舀到表面皿上：只剩晶体、没有母液。φ 的分母是浆料体积，
  // 没有液体就没有浆料——若按 φ=1 计，表面上会被判成凝胶并锁死倾倒。
  const dry = {
    volume_mL: 0,
    temperature_K: 298.15,
    contents: [],
    solids: [crystal("copper_sulfate_pentahydrate", 6, 1.0)],
  };
  const f = solidFormStep(dry, SPECS, 1, { stirRateRadS: 6, levelHeightMm: 0 });
  ok(f.slurry.phi === 0, `干堆 φ=0（实测 ${f.slurry.phi}）`);
  ok(f.slurry.gelled === false, "干堆不判凝胶（没有浆料可锁）");
  ok(f.settle[0].suspended_g === 0, "干堆全部落底，没有悬浮");
  ok(f.settle[0].settled_g === 6, `干堆沉降量 = 全部晶体 6 g（实测 ${f.settle[0].settled_g}）`);
  // 搅拌也不该把干堆「搅起」——没有液体就没有再悬浮的介质
  let item = { ...dry, solidForm: f };
  for (let i = 0; i < 10; i++) {
    item = { ...item, solidForm: solidFormStep(item, SPECS, 0.5, { stirRateRadS: 20, levelHeightMm: 0 }) };
  }
  ok(item.solidForm.settle[0].suspended_g === 0, "干堆持续强搅 5 s 仍无悬浮（无介质不搬运）");
  ok(item.solidForm.settle[0].suspended_g + item.solidForm.settle[0].settled_g === 6,
    "干堆 5 s 后质量账仍恒等 6 g");
}

console.log(`[solid-form] 通过 ${passed} 项断言`);
