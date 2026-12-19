/**
 * 黄金截图「可复现」门禁（016 二次返修，脚本工程）。
 *
 * 首轮返修加了 clockPaused 闸门，声称「同一脚本连跑两次逐位相同」，但证据只是
 * REPORT 里的人工记录，CI 没有任何断言——闸门哪天退化成墙钟抢时间，没人会 red。
 *
 * 本门禁走**纯函数**路径（不起浏览器、不依赖 playwright），对同一输入跑两遍结晶
 * 生长链，断言每一拍的读数逐位相同（不是「差 < ε」而是 ===）。同时内置一条
 * 「故意扰动」自检：把扰动注入后断言必须失败——保证这不是一条恒真的假门禁。
 *
 * 续跑规格 §2.2 追加（2026-12-15）：**黄金截图指纹锁**。`golden-sha256.json` 记录
 * 39–52 与 56–58 共 17 张黄金截图的 sha256 与字节数，这里逐张校验「文件存在 + 字节数 + 哈希一致」；
 * 另带篡改自检（同一 Buffer 改 1 字节 / 追加 1 字节后必须判不匹配），证明这条门禁不是恒真。
 * 台账的重新锁定走 `node tests/visual-baseline/lock-golden.mjs --write`（人工审批后跑）。
 *
 * 用法：tsx tests/visual-baseline/repro-check.mjs
 */
import { readFileSync } from "node:fs";
import {
  molarMassAnhydrous, saturationAnhydrousPer100g, addMoles,
  crystallizationStep,
} from "../../packages/web-ui/src/benchSolids.ts";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { readManifest, sha256, verifyGoldens } from "./_golden.mjs";

let passed = 0;
function ok(cond, msg) {
  if (!cond) throw new Error(`[repro] FAIL: ${msg}`);
  passed += 1;
}

function specOf(id) {
  const card = JSON.parse(readFileSync(
    new URL(`../../content/rules/neutralization/compounds/${id}.json`, import.meta.url), "utf8"));
  const p = card.properties;
  return {
    compound_id: id, label: card.names?.zh ?? id, formula: card.formula,
    color: card.presentation?.solid_color ?? "#ffffff",
    molar_mass_g_mol: p.molar_mass_g_mol, bulk_density_g_ml: p.bulk_density_g_ml,
    crystal_density_g_ml: p.crystal_density_g_ml, d32_mm: p.d32_mm,
    diffusivity_m2_s: p.diffusivity_m2_s, angle_of_repose_deg: p.angle_of_repose_deg,
    solubility_curve: p.solubility_curve ?? [], hazard: false,
    hydrate_waters: p.hydrate_waters ?? 0, solubility_basis: p.solubility_basis,
    nucleation: p.nucleation ?? null, melting: p.melting ?? null,
    habit: card.presentation?.crystal_habit,
    phase_diagram: p.melting?.phase_diagram
      ? JSON.parse(readFileSync(new URL(`../../content/${p.melting.phase_diagram}`, import.meta.url), "utf8"))
      : null,
  };
}

/** 一条确定性的结晶链：从过饱和溶液出发跑 N 拍，返回逐拍读数数组。 */
function runChain(spec, { waterG, soluteG, temperatureK, ticks }) {
  const anhyM = molarMassAnhydrous(spec);
  const waterEntry = (mL) => ({ compound_id: "water", concentration_mol_L: 55.5, volume_L: mL / 1000 });
  let item = {
    volume_mL: waterG + soluteG / spec.crystal_density_g_ml,
    temperature_K: temperatureK,
    contents: addMoles([waterEntry(waterG)], spec.compound_id, soluteG / anhyM, soluteG / spec.crystal_density_g_ml / 1000),
    solids: [], nucleation: {},
  };
  const specs = { [spec.compound_id]: spec };
  const trace = [];
  for (let i = 0; i < ticks; i++) {
    const out = crystallizationStep(item, specs, 0.5, {});
    item = { ...item, contents: out.contents, solids: out.solids, volume_mL: out.volume_mL, nucleation: out.nucleation };
    const crystal = (item.solids ?? []).filter((s) => s.origin === "crystal");
    trace.push([
      +out.grown_g.toFixed(6),
      +crystal.reduce((n, s) => n + s.mass_g, 0).toFixed(6),
      +(crystal[0]?.d50_mm ?? 0).toFixed(6),
    ].join("|"));
  }
  return trace;
}

const kno3 = specOf("potassium_nitrate");
const T = 278;
const cs = saturationAnhydrousPer100g(kno3, T);
const soluteG = Math.round((cs / 100) * 100 * 1.3); // 30% 过饱和
const cfg = { waterG: 100, soluteG, temperatureK: T, ticks: 400 };

// 1) 同一输入跑两遍，逐位相同
const a = runChain(kno3, cfg);
const b = runChain(kno3, cfg);
ok(a.length === cfg.ticks, `链长 = ${cfg.ticks} 拍`);
let firstDiff = -1;
for (let i = 0; i < a.length; i++) {
  if (a[i] !== b[i]) { firstDiff = i; break; }
}
ok(firstDiff === -1, `两遍逐位相同（首个差异拍 = ${firstDiff}）`);

// 2) 可证伪自检：改一个物理输入（投料量 +10%）后必须与基准不同，
//    否则说明 trace 根本没跟着输入走，这条「逐位相同」门禁是恒真的摆设。
const c = runChain(kno3, { ...cfg, soluteG: soluteG * 1.1 });
const differs = c.some((v, i) => v !== a[i]);
ok(differs, "投料量 +10% 后读数与基准不同（门禁可被证伪，非恒真）");

/* ---------------- 3) 黄金截图指纹锁（39–52、56–58，续跑规格 §2.2 + 017） ---------------- */

const HERE = dirname(fileURLToPath(import.meta.url)) + "/";
const manifest = readManifest(HERE);
const { issues, checked, total } = verifyGoldens(HERE, manifest);
ok(total >= 17, `台账条数 ${total} ≥ 17（39–52、56–58 逐张锁定）`);
ok(issues.length === 0, `黄金截图与台账逐张一致（通过 ${checked.length}/${total}）${issues.length ? "：" + issues.join("；") : ""}`);

// 3a) 篡改自检 A：同一张图改 1 个字节 → 必须判不匹配（证伪「恒真比较器」）
const victim = Object.keys(manifest.artifacts)[0];
const goldenBuf = readFileSync(`${HERE}${victim}`);
ok(sha256(goldenBuf) === manifest.artifacts[victim].sha256, `${victim} 原始字节与台账一致（自检基线）`);
const oneByte = Buffer.from(goldenBuf);
oneByte[oneByte.length - 1] ^= 0xff;
ok(sha256(oneByte) !== manifest.artifacts[victim].sha256, "篡改自检：末字节翻转 → 哈希必不匹配");
// 3b) 篡改自检 B：追加 1 字节（长度变了但前面全同）→ 也必须红
const appended = Buffer.concat([goldenBuf, Buffer.from([0])]);
ok(sha256(appended) !== manifest.artifacts[victim].sha256, "篡改自检：追加 1 字节 → 哈希必不匹配");
// 3c) 台账自检：把台账里一条哈希改掉后 verify 必须报 issue（证明校验走的是台账，不是自证）
const forged = { ...manifest, artifacts: { ...manifest.artifacts, [victim]: { ...manifest.artifacts[victim], sha256: "0".repeat(64) } } };
ok(verifyGoldens(HERE, forged).issues.length === 1, "篡改自检：台账哈希被改成 0×64 → verify 必须报 1 条 issue");

console.log(`[repro-check] 通过 ${passed} 项：同输入逐位相同 + 扰动可证伪（${cfg.ticks} 拍 × 3 链，${soluteG} g KNO₃ @ ${T} K）`
  + ` + 黄金截图指纹 ${checked.length}/${total} 张（篡改自检 4 条）`);
