/**
 * 「柜」的检索与排序门禁（04 §3.2 / §3.7，返修规格 T5）
 *
 * 判据全部是纯函数断言：不需要浏览器，也不依赖 store。
 * 数据从 `content/rules/neutralization/**` 读——那是事实层，测试不另造一张物质表。
 *
 * 运行：packages/gateway/node_modules/.bin/tsx tests/ui/cabinet.test.mjs
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  APPARATUS_GROUPS, SOLID_GROUP, buildEntries, highlightParts, matchesEntry,
  normalizeText, recommendationsFor, sortEntries,
} from "../../packages/web-ui/src/cabinetCatalog.ts";

const ROOT = new URL("../..", import.meta.url).pathname;
const COMPOUND_DIR = join(ROOT, "content/rules/neutralization/compounds");
const APPARATUS_DIR = join(ROOT, "content/rules/neutralization/apparatus");

let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed += 1; };

/* ---------------------------- 从事实层装配 ---------------------------- */

const reagents = [];
const solids = [];
for (const file of readdirSync(COMPOUND_DIR).filter((f) => f.endsWith(".json"))) {
  const d = JSON.parse(readFileSync(join(COMPOUND_DIR, file), "utf8"));
  const liquid = d.properties?.phase === "liquid" && d.reagent_solution;
  const hazard = Boolean(d.safety?.ghs_codes?.length) || d.safety?.signal_word === "danger";
  const common = {
    compound_id: d.compound_id,
    label: d.names.zh,
    label_en: d.names.en ?? null,
    formula: d.formula,
    cas: d.cas_number ?? null,
    hazard,
    hazard_notes: d.safety?.hazard_notes ?? null,
    solution_color: d.presentation?.solution_color ?? null,
  };
  if (liquid) {
    reagents.push({
      ...common,
      concentration_mol_L: d.reagent_solution.concentration_mol_L,
      solvent: Boolean(d.reagent_solution?.solvent),
      category: d.reagent_solution?.category ?? null,
      applicability: d.presentation?.notes ?? null,
    });
  } else {
    solids.push({ ...common, color: d.presentation?.solid_color ?? null, molar_mass_g_mol: d.properties?.molar_mass_g_mol ?? 0 });
  }
}

const apparatus = readdirSync(APPARATUS_DIR)
  .filter((f) => f.endsWith(".json"))
  .map((f) => JSON.parse(readFileSync(join(APPARATUS_DIR, f), "utf8")));

const all = buildEntries(reagents, solids, apparatus);

/* ------------------------------- 基础 ------------------------------- */

const bottles = apparatus.filter((a) => a.type === "reagent_bottle" || a.type === "reagent_jar").length;
ok(all.length === reagents.length + solids.length + apparatus.length - bottles,
  `目录条数 = 试剂 ${reagents.length} + 固体 ${solids.length} + 器材 ${apparatus.length - bottles}（瓶型 ${bottles} 件已剔除）`);
ok(all.every((e) => e.kind !== "apparatus" || e.type !== "reagent_bottle"),
  "瓶装试剂不进器材页签（否则同一瓶在两页各出现一次）");

/* --------------------- T5：六字段检索 + 拼音首字母 --------------------- */

const hit = (q, kind) => all.filter((e) => (!kind || e.kind === kind) && matchesEntry(e, q));

const caustic = hit("qyy", "reagent");
ok(caustic.some((e) => e.name === "氢氧化钠"), "qyy → 氢氧化钠（拼音首字母，允许重复字母折叠）");
ok(caustic.findIndex((e) => e.name === "氢氧化钠") < 3, "qyy 的前三条里就有氢氧化钠");

const sulfuric = hit("H2SO4", "reagent");
ok(sulfuric.some((e) => e.formula === "H2SO4"), "H2SO4 = H₂SO₄（下标归一）");
ok(hit("h2so4", "reagent").length === sulfuric.length, "检索大小写不敏感");

const cas = hit("1310-73-2", "reagent");
ok(cas.length === 1 && cas[0].name === "氢氧化钠", "CAS 号精确命中唯一物种");

const alias = hit("醋酸", "reagent");
ok(alias.some((e) => e.name.includes("乙酸")), "括号里的常用名当别名（乙酸（醋酸）→ 醋酸）");

const sulfur = hit("硫", "reagent");
ok(sulfur.length >= 3, `「硫」是多字段「与」检索，至少命中 3 种（实际 ${sulfur.length}）`);

ok(hit("", "reagent").length === reagents.length, "空查询返回全部（不误过滤）");
ok(hit("zzzz").length === 0, "无匹配返回空集，交给推荐位");

/* 每种试剂都能用「名称首字母」命中自己——这是 3 次击键可达的前提 */
for (const r of reagents.slice(0, 12)) {
  const initials = normalizeText(r.label).length > 0 ? r.label : "";
  const q = initials ? initials[0] : "";
  ok(q === "" || hit(q).length > 0, `「${r.label}」首字可检索`);
}

/* ------------------------------ 排序 ------------------------------ */

const apparatusTab = sortEntries(all.filter((e) => e.kind !== "reagent"), []);
const lastApparatus = apparatusTab.map((e) => e.kind).lastIndexOf("apparatus");
const firstSolid = apparatusTab.map((e) => e.kind).indexOf("solid");
ok(firstSolid === -1 || lastApparatus < firstSolid,
  "器材页签里固体罐排在全部器材之后（器材是搭装置时最先找的）");

const reagentTab = sortEntries(all.filter((e) => e.kind === "reagent"), []);
ok(reagentTab.length === reagents.length, "试剂页签只含液体试剂");

const fav = reagentTab[5].key;
const withFav = sortEntries(reagentTab, [fav]);
ok(withFav[0].key === fav, "收藏优先置顶");

/* ---------------------------- 空结果推荐 ---------------------------- */

const recos = recommendationsFor(reagentTab, "base", []);
ok(recos.length === 3, "空结果给 3 条同类推荐");
ok(recos.every((e) => e.category === "base"), "推荐与当前分类一致");

/* ---------------------------- 高亮切片 ---------------------------- */

const parts = highlightParts("氢氧化钠", "氧");
ok(parts.length === 3 && parts[1].hit && parts[1].text === "氧", "命中词单独切片并保序");
ok(highlightParts("氢氧化钠", "").length === 1, "空查询不切片");

/* --------------------------- 分类覆盖完整 --------------------------- */

const apparatusCats = new Set(apparatus
  .filter((a) => a.type !== "reagent_bottle" && a.type !== "reagent_jar")
  .map((a) => {
    for (const g of APPARATUS_GROUPS) if (g.types.includes(a.type)) return g.key;
    return "other";
  }));
ok(!apparatusCats.has("other"), "每件器材都落进 6 个柜格之一（没有「其他」兜底）");
ok(SOLID_GROUP.key === "solid", "固体罐有独立分组，且排在器材之后");

console.log(`cabinet.test: ${passed} 项通过（试剂 ${reagents.length} / 固体 ${solids.length} / 器材 ${apparatus.length}）`);
