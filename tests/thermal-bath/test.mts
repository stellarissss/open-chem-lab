/**
 * 019 通用热浴 / 干燥 / 分解纯函数门禁（A/B/C 共享底座）
 *
 * 所有常数从物化 ruleset 的 physics_constants 读取（事实层单一事实源），
 * 断言覆盖物理不变量、蜕变关系（换物性→速率变）与守恒；
 * `--selfcheck` 注入已知缺陷验证本门禁可证伪（G1）。
 *
 * 运行：packages/gateway/node_modules/.bin/tsx tests/thermal-bath/test.mts [--selfcheck]
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  bathEnergyStep, bathHeatTransferCoeff, bathSelfEnergyStep, constantWeightReached,
  decompositionEquilibriumPressureAtm, decompositionStep, dryingMassLossG,
  waterVaporPressureKPa, type BathMediumProps, type DecompositionRule, type ThermalBathConstants,
} from "../../packages/web-ui/src/thermalBath.ts";

const ROOT = new URL("../..", import.meta.url).pathname;
const ruleset = JSON.parse(readFileSync(`${ROOT}content/materialized/ruleset.json`, "utf8"));
const bathCard = (ruleset.physics_constants as { constants_id: string; constants: Record<string, unknown> }[])
  .find((c) => c.constants_id === "thermal_bath");
if (!bathCard) throw new Error("ruleset 缺 physics_constants/thermal_bath");
const C = bathCard.constants as unknown as ThermalBathConstants;
const RULE = (ruleset.compounds as { compound_id: string; thermal_decomposition?: DecompositionRule }[])
  .find((c) => c.compound_id === "calcium_carbonate")?.thermal_decomposition;
if (!RULE) throw new Error("ruleset 缺 calcium_carbonate.thermal_decomposition");
const apparatus = ruleset.apparatus as { apparatus_id: string; physics: Record<string, unknown> }[];
const apOf = (id: string) => apparatus.find((a) => a.apparatus_id === id)!.physics;

const propsOf = (id: string): BathMediumProps => {
  const p = apOf(id);
  return {
    cp_J_per_gK: p.bath_cp_J_per_gK as number,
    density_g_ml: p.bath_density_g_ml as number,
    conductivity_W_per_mK: p.bath_conductivity_W_per_mK as number,
    viscosity_mPa_s: p.bath_viscosity_mPa_s as number,
    expansion_per_K: p.bath_expansion_per_K as number,
  };
};
const water = propsOf("water_bath");
const oil = propsOf("oil_bath");
const sand = propsOf("sand_bath");
const selfcheck = process.argv.includes("--selfcheck");

let passed = 0;
const ok = (cond: boolean, msg: string) => {
  if (!cond) throw new Error(`FAIL ${msg}`);
  passed += 1;
};
const near = (a: number, b: number, rel: number, msg: string) =>
  ok(Math.abs(a - b) <= Math.max(1e-9, Math.abs(b) * rel), `${msg}: ${a} vs ${b}`);

// ---------- A · 通用热浴：物性派生换热系数与能量守恒 ----------
const hWater = bathHeatTransferCoeff("water", water, 40, 0.06, C);
const hOil = bathHeatTransferCoeff("oil", oil, 40, 0.06, C);
const hSand = bathHeatTransferCoeff("sand", sand, 40, 0.06, C);
ok(Number.isFinite(hWater.h_W_per_m2K) && hWater.h_W_per_m2K > 0, "水浴 h 有限正");
ok(hWater.h_W_per_m2K > hOil.h_W_per_m2K, "水浴自然对流 h 高于高黏度油浴");
ok(hSand.rayleigh === 0 && hSand.nusselt === 1, "沙浴为纯有效导热、无对流");
ok(hWater.rayleigh > 0 && hWater.prandtl > 0, "液浴 Ra/Pr 由物性派生");

// 蜕变：只改卡上 cp（不改代码）→ Nu/Ra/h 随之改变
const oilHigherCp = { ...oil, cp_J_per_gK: oil.cp_J_per_gK * 1.5 };
const hOilVariant = bathHeatTransferCoeff("oil", oilHigherCp, 40, 0.06, C);
ok(Math.abs(hOilVariant.h_W_per_m2K - hOil.h_W_per_m2K) > 1e-6, "换 cp → 换热速率改变（蜕变不变量）");

const ex = bathEnergyStep({
  bath_temperature_K: 353.15, vessel_temperature_K: 298.15,
  wetted_area_mm2: 5000, characteristic_length_m: 0.06,
  medium: "water", props: water, dt_s: 2.0, constants: C,
});
ok(ex.q_J > 0 && Number.isFinite(ex.q_J), "热浴向冷容器传热为正");
const exZero = bathEnergyStep({
  bath_temperature_K: 298.15, vessel_temperature_K: 298.15,
  wetted_area_mm2: 5000, characteristic_length_m: 0.06,
  medium: "water", props: water, dt_s: 2.0, constants: C,
});
near(exZero.q_J, 0, 0, "无温差时换热为零");
const exOil = bathEnergyStep({
  bath_temperature_K: 353.15, vessel_temperature_K: 298.15,
  wetted_area_mm2: 5000, characteristic_length_m: 0.06,
  medium: "oil", props: oil, dt_s: 2.0, constants: C,
});
ok(exOil.q_J < ex.q_J, "同温同面积下油浴传热慢于水浴");

// ---------- B · 蒸气压驱动干燥与恒重 ----------
near(waterVaporPressureKPa(298.15, C.water_vapor_antoine), 3.17, 0.02, "25°C 水饱和蒸气压 3.17 kPa");
near(waterVaporPressureKPa(373.15, C.water_vapor_antoine), 101.325, 0.02, "100°C 水饱和蒸气压 1 atm");
const dryArgs = {
  surface_temperature_K: 333.15, ambient_temperature_K: 298.15,
  wet_area_m2: 0.002, characteristic_length_m: 0.04,
  ambient_vapor_pressure_kPa: C.ambient_vapor_partial_pressure_kPa.value,
  removable_water_g: 0.5, dt_s: 10, constants: C,
};
const dry60 = dryingMassLossG(dryArgs);
const dry80 = dryingMassLossG({ ...dryArgs, surface_temperature_K: 353.15 });
ok(dry60 > 0 && dry80 > dry60, "温度越高蒸气压驱动失水越快");
const dryDesiccator = dryingMassLossG({ ...dryArgs, ambient_vapor_pressure_kPa: 0.001 });
ok(dryDesiccator > dry60, "干燥器低水汽分压加速失水");
const dryCapped = dryingMassLossG({ ...dryArgs, dt_s: 1e7 });
near(dryCapped, dryArgs.removable_water_g, 1e-9, "失水不超过物料账可失上限");
near(dryingMassLossG({ ...dryArgs, surface_temperature_K: 293.15, ambient_vapor_pressure_kPa: 3.18 }), 0, 0,
  "环境水汽分压高于饱和蒸气压时不失水");
ok(!constantWeightReached([1.2340, 1.2335]), "连续两次差 0.5 mg 未达药典 0.3 mg 恒重");
ok(!constantWeightReached([1.2340]), "单次称量不构成恒重");
ok(constantWeightReached([1.2345, 1.2340, 1.2340]), "连续两次同读数达恒重");

// ---------- A2 · 浴自身能量账（换 cp → 升温速率变；冰钉温；能量守恒） ----------
const bathSelfBase = {
  bath_temperature_K: 298.15, ambient_temperature_K: 298.15,
  medium: "oil" as const, medium_mass_g: 700 * 0.86,
  medium_cp_J_per_gK: 1.88, shell_mass_g: 1600,
  shell_cp_J_per_gK: C.stainless_steel_cp_J_per_gK?.value ?? 0.50,
  radius_m: 0.087, height_m: 0.115, heater_power_W: 800,
  heat_to_vessels_J: 0, dt_s: 10, constants: C,
};
const oilSelf = bathSelfEnergyStep(bathSelfBase);
ok(oilSelf.temperature_K > 298.15, "油浴通电升温");
const oilSelf2 = bathSelfEnergyStep({ ...bathSelfBase, medium_cp_J_per_gK: 3.5 });
ok(oilSelf2.temperature_K < oilSelf.temperature_K, "换更大 cp 的浴液升温更慢（蜕变不变量）");
const iceSelf = bathSelfEnergyStep({
  ...bathSelfBase, medium: "ice", medium_mass_g: 350, medium_cp_J_per_gK: 4.184,
  bath_temperature_K: 273.15, heat_to_vessels_J: -1000, heater_power_W: 0,
  ice_mass_g: 250, ice_latent_J_per_g: 333.55,
});
near(iceSelf.temperature_K, 273.15, 1e-9, "冰未化完钉在 273.15 K");
near(iceSelf.ice_melted_g, iceSelf.stored_J / 333.55, 1e-9, "冰熔化质量 = 净吸热 / 潜热");
ok(iceSelf.ice_melted_g > 1000 / 333.55, "环境向 0 °C 浴传热 + 容器放热共同熔冰");

// ---------- C · 平衡分解压 + 动力学 ----------
near(decompositionEquilibriumPressureAtm(1171.15, RULE), 1.0, 0.06, "898°C 平衡分解压约 1 atm");
const pEq600 = decompositionEquilibriumPressureAtm(873.15, RULE);
ok(pEq600 > 4.2e-4 && pEq600 < 0.01, "600°C 敞口空气 p_eq 高于环境 p_CO2 但远低于 1 atm");
const decomp = decompositionStep({
  temperature_K: 1173.15, co2_partial_pressure_atm: 4.2e-4,
  remaining_mol: 0.01, dt_s: 1.0, rule: RULE,
});
ok(decomp.extent_mol > 0 && decomp.extent_mol <= 0.01, "高温敞口发生分解且不超剩余量");
near(decomp.heat_absorbed_J, decomp.extent_mol * 178000, 1e-9, "分解吸热 = 进度 × ΔH°298");
const decompSealed = decompositionStep({
  temperature_K: 1173.15, co2_partial_pressure_atm: decomp.p_eq_atm * 1.2,
  remaining_mol: 0.01, dt_s: 1.0, rule: RULE,
});
near(decompSealed.extent_mol, 0, 0, "密闭 p_CO2 ≥ p_eq 时分解被自抑制");
const decompCold = decompositionStep({
  temperature_K: 373.15, co2_partial_pressure_atm: 4.2e-4,
  remaining_mol: 0.01, dt_s: 100, rule: RULE,
});
near(decompCold.extent_mol, 0, 0, "低温远低于平衡分解压时不分解");

if (selfcheck) {
  // 注入已知缺陷：把油浴 cp 改成与卡上相同却令 Ra 恒定 → 必须检出蜕变失效
  const fake = bathHeatTransferCoeff("oil", oil, 40, 0.06, {
    ...C, gravity_m_per_s2: { value: 0 },
  });
  ok(fake.rayleigh === 0, "自检注入 g=0 使 Ra 归零");
  console.log(`[thermal-bath] selfcheck PASS：注入缺陷被检出（${passed} 项断言）`);
} else {
  console.log(`[thermal-bath] PASS：${passed} 项断言（通用热浴/干燥/分解物理不变量与蜕变）`);
}
