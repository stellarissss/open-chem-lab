/**
 * 跨装置物理常数一致性（spec-015 阶段 E / 验收 8）。
 *
 * 守的是一条很朴素的纪律：**同名同值同来源**。
 * 同一批常数写在三处（前端 TS、求解器 python、物化 ruleset JSON），
 * 谁改了没同步，这里就红——而不是等集气量差了几毫升才回头查。
 *
 * 运行：packages/gateway/node_modules/.bin/tsx tests/device-physics/constants.test.mjs
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

import {
  R_J_PER_MOL_K, P_ATM_PA, AIR_VISCOSITY_PA_S, AIR_DENSITY_KG_M3, ANTOINE_WATER,
} from "../../packages/web-ui/src/devicePhysics.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../..");
const card = JSON.parse(readFileSync(
  resolve(REPO, "content/rules/neutralization/physics/thermal.json"), "utf8")).constants;

let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed += 1; };
const eq = (a, b, msg, eps = 0) => {
  const d = Math.abs(Number(a) - Number(b));
  ok(d <= eps, `${msg}：${a} vs ${b}（差 ${d}）`);
};

/* ------------------------------ 1. 前端 TS ↔ JSON ------------------------------ */
eq(R_J_PER_MOL_K, card.gas_constant_J_per_molK.value, "气体常数 R（TS vs JSON）", 1e-12);
eq(P_ATM_PA, card.standard_atmosphere_Pa.value, "标准大气压（TS vs JSON）", 1e-9);
eq(P_ATM_PA, card.standard_atmosphere_mmHg.value * 101325 / 760, "大气压 Pa 与 mmHg 定义不自洽", 1e-6);
eq(AIR_VISCOSITY_PA_S, card.air_viscosity_Pa_s.value, "空气黏度（TS vs JSON）", 1e-12);
eq(AIR_DENSITY_KG_M3, card.air_density_kg_per_m3.value, "空气密度（TS vs JSON）", 1e-12);
eq(ANTOINE_WATER.A, card.antoine_water.A, "Antoine A（TS vs JSON）", 1e-12);
eq(ANTOINE_WATER.B, card.antoine_water.B, "Antoine B（TS vs JSON）", 1e-12);
eq(ANTOINE_WATER.C, card.antoine_water.C, "Antoine C（TS vs JSON）", 1e-12);

/* ------------------------------ 2. 求解器 Python ↔ JSON ------------------------------ */
const py = `
import json, sys
sys.path.insert(0, "packages/solver-worker/src")
from st_solver_worker import constants, solver, thermal
print(json.dumps({
  "R": constants.GAS_CONSTANT_J_PER_MOL_K,
  "P_ATM": constants.STANDARD_ATMOSPHERE_PA,
  "AIR_MU": constants.AIR_VISCOSITY_PA_S,
  "AIR_RHO": constants.AIR_DENSITY_KG_PER_M3,
  "WATER_CP": solver._WATER_CP,
  "WATER_RHO_G_L": solver._WATER_DENSITY_G_PER_L,
  "VAP_J_PER_G": thermal.vaporization_J_per_g(consts=json.load(open(
      "content/rules/neutralization/physics/thermal.json"))["constants"]),
}))
`;
const out = JSON.parse(execFileSync(
  resolve(REPO, "packages/solver-worker/.venv/bin/python"), ["-c", py],
  { cwd: REPO, encoding: "utf8" }));

eq(out.R, card.gas_constant_J_per_molK.value, "气体常数 R（python vs JSON）", 1e-12);
eq(out.P_ATM, card.standard_atmosphere_Pa.value, "标准大气压（python vs JSON）", 1e-9);
eq(out.AIR_MU, card.air_viscosity_Pa_s.value, "空气黏度（python vs JSON）", 1e-15);
eq(out.AIR_RHO, card.air_density_kg_per_m3.value, "空气密度（python vs JSON）", 1e-12);
eq(out.WATER_CP, card.water_cp_J_per_gK.value, "水比热（python vs JSON）", 1e-12);
eq(out.WATER_RHO_G_L, card.water_density_g_per_L.value, "水密度（python vs JSON）", 1e-9);

// 蒸发潜热：JSON 给 kJ/mol，求解器换算 J/g —— 用摩尔质量独立复算一次
const vapExpected = card.water_enthalpy_vaporization_kJ_per_mol.value * 1000 / 18.01528;
eq(out.VAP_J_PER_G, vapExpected, "蒸发潜热换算 J/g（python vs JSON÷M）", 1e-6);

/* ------------------------------ 3. 前端与求解器的同名常数 ------------------------------ */
eq(R_J_PER_MOL_K, out.R, "R（TS vs python）", 1e-12);
eq(P_ATM_PA, out.P_ATM, "P_ATM（TS vs python）", 1e-9);
eq(AIR_VISCOSITY_PA_S, out.AIR_MU, "空气黏度（TS vs python）", 1e-15);
eq(AIR_DENSITY_KG_M3, out.AIR_RHO, "空气密度（TS vs python）", 1e-12);

/* ------------------------------ 4. 每条常数都要有来源与日期 ------------------------------ */
for (const [key, entry] of Object.entries(card)) {
  if (entry && typeof entry === "object" && "value" in entry) {
    ok(Boolean(entry.source?.ref), `${key} 缺 source.ref`);
    ok(Boolean(entry.source?.snapshot_date), `${key} 缺 source.snapshot_date`);
  }
}
// Antoine 是结构性条目（无 value 字段），单独查
ok(Boolean(card.antoine_water.source?.ref), "antoine_water 缺 source.ref");

console.log(`[constants] 通过：${passed} 条一致性/来源断言（TS·Python·JSON 三处同值同源）`);
