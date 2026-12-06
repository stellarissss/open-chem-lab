/**
 * 沉淀表现层纯函数断言（spec-014 验收 3/5）。
 *
 * 只测「可观测量与几何口径」：Stokes 沉降速度/时间常数、沉降层厚度与固相体积的对应、
 * 析出对溶液体积的扣减、滤饼混色。3D 观感由黄金截图守（tests/visual-baseline），
 * 化学量由 tests/precipitation/test.py 与 content/golden-cases/precipitation 守——三层不互相冒充。
 *
 * 运行：packages/gateway/node_modules/.bin/tsx tests/precipitation/visual.test.mjs
 */
import assert from "node:assert/strict";
import {
  agePrecipitates, applyPrecipitates, blendSolidColors, equilibriumConcentrationMolM3,
  lswRateConstantM3S, motherLiquorOutflow, precipitateMassG, scaleContents,
  sedimentThicknessMm, settleTauS, stokesSettlingMmS,
} from "../../packages/web-ui/src/benchSolids.ts";

let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed += 1; };
const near = (a, b, tol, msg) => ok(Math.abs(a - b) <= tol, `${msg}（${a} vs ${b}）`);

// AgCl：d50 6 µm、密度 5.56 g/mL（固相卡）；25 °C 水 μ=0.890 mPa·s
const vAgCl = stokesSettlingMmS(0.006, 5.56);
near(vAgCl, 0.1006, 0.001, "AgCl 终端沉降速度 ≈ 0.1006 mm/s（Stokes，d=6 µm，Δρ=4.56）");
// 粒径翻倍 → 速度 ×4（Stokes 的 d² 依赖，不是线性）
near(stokesSettlingMmS(0.012, 5.56), vAgCl * 4, 1e-3, "d 翻倍 → 沉降速度 ×4");
// 与液体等密度 → 不沉（絮体在 matches 密度时悬浮，不许「凭空下沉」）
ok(stokesSettlingMmS(0.006, 1.0) === 0, "固液等密度 → 沉降速度 0");

// 时间常数：τ = 液柱高 / 速度。10 mL 在 250 mL 烧杯里液柱约 3.3 mm
const tauSmall = settleTauS(vAgCl, 3.3);
near(tauSmall, 32.8, 0.5, "10 mL 液柱（3.3 mm）τ ≈ 33 s");
const cov30 = 1 - Math.exp(-30 / tauSmall);
ok(cov30 > 0.5, `静置 30 s 覆盖率 ${(cov30 * 100).toFixed(0)}% > 50%（验收 3：30 s 内可见沉降层）`);
// 液柱越高沉得越久（同一固相）
ok(settleTauS(vAgCl, 33) > tauSmall * 9, "液柱高 ×10 → τ 长一个数量级（不写死秒数）");
// 细絮体（Fe(OH)₃ d50 3 µm）明显更慢：这正是「氢氧化铁久置仍浑浊」的来源
ok(settleTauS(stokesSettlingMmS(0.003, 2.9), 3.3) > tauSmall * 3,
  "Fe(OH)₃ 絮体（3 µm）沉降时间常数远大于 AgCl");

// 沉降层厚度：体积/面积，含 0.5 空隙率
const pAgCl = [{
  compound_id: "silver_chloride", phase_name: "Cerargyrite", mol: 0.0005, color: "#f5f6f3",
  d50_mm: 0.006, density_g_ml: 5.56, molar_mass_g_mol: 143.32,
}];
const area = Math.PI * 30 * 30; // 杯底 ~φ60
const full = sedimentThicknessMm(pAgCl, area, 1);
const solidVolMm3 = (0.0005 * 143.32 / 5.56) * 1000;
near(full * area / 1.5, solidVolMm3, 1e-6, "层厚 × 面积 /(1+孔隙率) = 固相体积（几何自洽）");
ok(sedimentThicknessMm(pAgCl, area, 0.5) < full, "覆盖率减半 → 层更薄");
ok(sedimentThicknessMm(pAgCl, area, 0) === 0, "覆盖率 0 → 不画层");
ok(sedimentThicknessMm([], area, 1) === 0, "无固相 → 不画层");
ok(sedimentThicknessMm([{ ...pAgCl[0], mol: 0.001 }], area, 1) > full, "析出量翻倍 → 层更厚（单调）");

// 析出对溶液体积的扣减：ΔV = Δn·M/ρ（delta_mol>0 = 析出）
const applied = applyPrecipitates(10, [{
  compound_id: "silver_chloride", phase_name: "Cerargyrite", mol: 0.0005,
  delta_mol: 0.0005, color: "#f5f6f3", d50_mm: 0.006, density_g_ml: 5.56,
  molar_mass_g_mol: 143.32, si: 0.001,
}]);
near(10 - applied.volume_mL, 0.0129, 2e-4, "0.5 mmol AgCl 析出扣减 0.0129 mL 溶液体积");
ok(applied.precipitates.length === 1 && applied.precipitates[0].mol === 0.0005,
  "析出相进入杯底固相清单");
// 回溶：delta_mol<0 → 体积还回来；mol 归零的相不再留在清单里
const back = applyPrecipitates(applied.volume_mL, [{
  compound_id: "silver_chloride", phase_name: "Cerargyrite", mol: 0,
  delta_mol: -0.0005, color: "#f5f6f3", d50_mm: 0.006, density_g_ml: 5.56,
  molar_mass_g_mol: 143.32, si: 0,
}]);
near(back.volume_mL, 10, 1e-9, "全部回溶 → 溶液体积复原（质量守恒）");
ok(back.precipitates.length === 0, "相量归零 → 杯底清单清空（不留看不见的固相）");

// 滤饼混色：白（AgCl）+ 深褐（Fe(OH)₃）按质量加权，不是取「最多的那个」
const white = { color: "#f5f6f3", mass_g: 0.072 };
const brown = { color: "#8b3a1a", mass_g: 0.072 };
const mix = blendSolidColors([white, brown]);
ok(mix !== null && mix !== white.color && mix !== brown.color, "两相滤饼颜色是混色而非取其一");
const onlyWhite = blendSolidColors([white, { color: "#8b3a1a", mass_g: 0 }]);
ok(onlyWhite === white.color, "质量为 0 的相不参与混色");
ok(blendSolidColors([]) === null, "空滤饼 → 无色（调用方保留原色）");
near(precipitateMassG(pAgCl), 0.0717, 1e-4, "固相质量 = Σ n·M（不按颜色/体积猜）");

// ── Ostwald 熟化（LSW）：r³ = r0³ + K·t ─────────────────────────────────────
const calciteSpec = {
  compound_id: "calcium_carbonate", label: "碳酸钙", color: "#f3f2ec",
  d50_mm: 0.008, density_g_ml: 2.71, molar_mass_g_mol: 100.09, log_k: -8.475,
  aging: { interfacial_energy_j_m2: 0.1, monomer_diffusivity_m2_s: 1e-9 },
};
const kCalc = lswRateConstantM3S(calciteSpec, 298.15);
ok(typeof kCalc === "number" && kCalc > 0, "方解石有界面能 → LSW 速率常数 > 0");
const csCalc = equilibriumConcentrationMolM3(calciteSpec, 298.15);
ok(typeof csCalc === "number" && csCalc > 0, "C∞ 由 log K 反算（s=√Ksp）> 0");

const base = { compound_id: "calcium_carbonate", phase_name: "Calcite", mol: 0.0005,
  color: "#f3f2ec", d50_mm: 0.008, density_g_ml: 2.71, molar_mass_g_mol: 100.09, age_s: 0 };
const day1 = agePrecipitates([base], 86400, 298.15, { calcium_carbonate: calciteSpec })[0];
const day2 = agePrecipitates([{ ...day1, age_s: 86400 }], 86400, 298.15,
  { calcium_carbonate: calciteSpec })[0];
ok(day1.d50_mm > base.d50_mm, "静置一天粒径变大（熟化，不是不变）");
const r3 = (d) => Math.pow(d / 2000, 3);
near(r3(day2.d50_mm) - r3(base.d50_mm), 2 * (r3(day1.d50_mm) - r3(base.d50_mm)), 1e-20,
  "r³ 随时间线性（LSW 指纹：第二个一天的增量 = 第一个一天的两倍）");

// 缺界面能的相不参与熟化（不猜常数）：AgCl 卡没有 aging 字段
const agclNoGamma = { ...calciteSpec, compound_id: "silver_chloride", aging: null };
ok(lswRateConstantM3S(agclNoGamma, 298.15) === null, "缺界面能 → 不熟化（拒绝编常数）");
const agclEntry = { ...base, compound_id: "silver_chloride", d50_mm: 0.006 };
const agedAgCl = agePrecipitates([agclEntry], 86400, 298.15, { silver_chloride: agclNoGamma })[0];
ok(agedAgCl.d50_mm === agclEntry.d50_mm, "无界面能的相粒径不动");

// ── AgCl 光敏：一阶变暗，只改显示色 ─────────────────────────────────────────
const photoSpec = { ...calciteSpec, compound_id: "silver_chloride", color: "#f5f6f3",
  aging: null, photochromic: { dark_color: "#6f6577", t50_s: 900 } };
const white0 = { compound_id: "silver_chloride", phase_name: "Cerargyrite", mol: 0.0005,
  color: "#f5f6f3", d50_mm: 0.006, density_g_ml: 5.56, molar_mass_g_mol: 143.32, age_s: 0 };
const half = agePrecipitates([white0], 900, 298.15, { silver_chloride: photoSpec })[0];
ok(half.color !== white0.color, "见光 t50 后颜色开始变（白 → 灰紫）");
ok(half.mol === white0.mol && half.d50_mm === white0.d50_mm, "光敏只改显示色，不改质量与粒径");
const chan = (hex, i) => Number.parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
ok(chan(half.color, 2) >= chan(half.color, 0), "白 → 灰紫：偏紫而非纯灰（蓝通道不低于红）");
ok(chan(half.color, 0) + chan(half.color, 1) + chan(half.color, 2) > 250, "变暗后仍不是纯黑（析出的是银，不是把固相吃掉）");

// ── 洗涤：母液先被顶出，之后才是本体液 ─────────────────────────────────────
const bulkWater = [{ compound_id: "water", concentration_mol_L: 0, volume_L: 0.01 }];
const brine = [{ compound_id: "sodium_chloride", concentration_mol_L: 0.1, volume_L: 0.001 }];
const first = motherLiquorOutflow(bulkWater, 10, brine, 1, 1);
ok(first.some((c) => c.compound_id === "sodium_chloride"), "先出来的是母液（含盐），不是清水");
const saltFirst = first.find((c) => c.compound_id === "sodium_chloride");
near(saltFirst.concentration_mol_L, 0.1, 1e-9, "第一批滤液浓度 = 母液浓度");
const second = motherLiquorOutflow(bulkWater, 10, [], 0, 1);
ok(!second.some((c) => c.compound_id === "sodium_chloride"), "母液置换完后滤液变清（洗涤曲线）");
const washVol = first.reduce((v, c) => v + c.volume_L, 0);
near(washVol, 1 / 1000, 1e-9, "流出的体积 = 通过的体积（不多不少）");

// 持液量随滤饼质量增加，且不超过本体液
const halfScaled = scaleContents(bulkWater, 0.5);
near(halfScaled[0].volume_L, 0.005, 1e-12, "份额缩放按比例（持液量占本体一半）");
near(scaleContents(bulkWater, 2)[0].volume_L, 0.01, 1e-12, "系数 >1 被夹到 1（持液量不超过本体液）");

console.log(`[precip-visual] 通过 ${passed} 项断言：Stokes 速度/时间常数/层厚几何/体积扣减/滤饼混色/熟化/光敏/洗涤`);
