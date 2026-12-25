/**
 * cabinetCatalog.ts — 「柜」的条目模型与检索（04 §3.7）
 *
 * 纯函数，不依赖 React / store：门禁可以直接 import 断言「硫 → 硫酸铜」
 * 「H2SO4 = H₂SO₄」「qyy → 氢氧化钠」，不必起浏览器。
 *
 * 检索字段全部来自事实层：中文名、英文名、化学式、CAS、危险说明、类别；
 * 别名只从中文名括号里取（「乙酸（醋酸）」→ 醋酸），不在前端另造一张物质表。
 */
import { pinyin } from "pinyin-pro";
import type { ApparatusOption, ReagentOption } from "./lab";
import type { SolidSpec } from "./benchSolids";
import { categoryOfReagent, REAGENT_CATEGORIES } from "./scene/world";

export type CabinetKind = "reagent" | "solid" | "apparatus";

export interface CabinetEntry {
  kind: CabinetKind;
  key: string;
  /** 器材 type；试剂/固体用 kind（分类过滤用） */
  type: string;
  name: string;
  nameEn?: string | null;
  formula?: string | null;
  cas?: string | null;
  /** 分类 key（acid/base/salt/indicator/solvent 或器材分组） */
  category: string;
  categoryLabel: string;
  /** 卡片第二行 */
  spec: string;
  hazard: boolean;
  hazardNotes?: string | null;
  /** 试剂液色 / 固体粉末色（缩略图用；null = 无色，不伪造） */
  color?: string | null;
  concentration?: number;
  capacityMl?: number;
  apparatus?: ApparatusOption;
  solid?: SolidSpec;
  reagent?: ReagentOption;
}

export const APPARATUS_GROUPS = [
  { key: "glass", label: "玻璃器皿", types: ["beaker", "flask", "test_tube", "graduated_cylinder", "burette", "pipette", "gas_jar", "funnel", "pneumatic_trough", "crystallizing_dish", "evaporating_dish", "watch_glass", "glass_plate"] },
  { key: "support", label: "支架夹持", types: ["retort_stand", "stand", "clamp", "iron_ring", "tripod", "wire_gauze"] },
  { key: "seal", label: "连接密封", types: ["stopper", "glass_tube", "tube", "rubber_tubing"] },
  { key: "heat", label: "加热", types: ["burner", "hot_plate"] },
  { key: "bath", label: "热浴与灼烧", types: ["bath", "ice_bath", "muffle_furnace", "crucible", "clay_triangle", "desiccator", "crucible_tongs"] },
  { key: "measure", label: "测量读数", types: ["balance", "analytical_balance", "thermometer", "ph_meter"] },
  { key: "tool", label: "工具耗材", types: ["spatula", "stirrer", "dropper", "filter_paper", "soap_bottle", "cleaning_cloth", "splint", "magnifier"] },
] as const;

export function apparatusGroupOf(type: string): { key: string; label: string } {
  for (const g of APPARATUS_GROUPS) {
    if ((g.types as readonly string[]).includes(type)) return { key: g.key, label: g.label };
  }
  return { key: "other", label: "其他" };
}

/**
 * 排序权重：试剂分类 → 器材分组 → 固体试剂 → 其他。
 * 固体排在器材之后是硬约束（04 §3.2「器材页签承载全部器材与固体试剂罐」）：
 * 器材是玩家搭装置时最先找的东西，固体罐只是顺带入柜的耗材。
 */
const CATEGORY_ORDER = new Map<string, number>([
  ...REAGENT_CATEGORIES.map((c, i) => [c.key, i] as [string, number]),
  ...APPARATUS_GROUPS.map((g, i) => [g.key, 100 + i] as [string, number]),
  ["solid", 200],
  ["other", 999],
]);

/** 器材页签里固体罐那一组；与液体试剂分类互斥，避免两个页签重复计数。 */
export const SOLID_GROUP = { key: "solid", label: "固体试剂" } as const;

function specOf(ap: ApparatusOption): string {
  if (ap.capacity_mL) return `${ap.capacity_mL} mL`;
  const w = ap.render?.width_mm;
  const h = ap.render?.height_mm;
  if (w && h) return `${Math.round(w)}×${Math.round(h)} mm`;
  if (ap.physics?.neck_inner_mm) return `颈内径 ${ap.physics.neck_inner_mm} mm`;
  if (ap.heating?.power_W) return `${ap.heating.power_W} W`;
  return ap.names.en;
}

/** 中文名括号里的常用名当作别名（事实层有就用，没有就为空）。 */
export function aliasesOf(name: string): string[] {
  const out: string[] = [];
  const m = name.match(/[（(]([^）)]+)[）)]/g);
  if (m) for (const s of m) out.push(s.slice(1, -1));
  return out;
}

export function buildEntries(
  reagents: ReagentOption[], solids: SolidSpec[], apparatus: ApparatusOption[],
): CabinetEntry[] {
  const rs: CabinetEntry[] = reagents.map((r) => {
    const category = categoryOfReagent({ compound_id: r.compound_id, solvent: r.solvent, category: r.category });
    const catLabel = REAGENT_CATEGORIES.find((c) => c.key === category)?.label ?? "其他";
    return {
      kind: "reagent", key: r.compound_id, type: "reagent", name: r.label,
      nameEn: r.label_en ?? null, formula: r.formula, cas: r.cas ?? null,
      category, categoryLabel: catLabel,
      spec: `${r.concentration_mol_L} mol/L · 250 mL`,
      hazard: r.hazard, hazardNotes: r.hazard_notes ?? null,
      color: r.solution_color, concentration: r.concentration_mol_L, capacityMl: 250,
      reagent: r,
    };
  });
  const ss: CabinetEntry[] = solids.map((s) => ({
    kind: "solid", key: s.compound_id, type: "solid", name: s.label,
    nameEn: (s as { label_en?: string | null }).label_en ?? null,
    formula: s.formula, cas: (s as { cas?: string | null }).cas ?? null,
    category: "solid", categoryLabel: "固体试剂",
    spec: `${s.formula} · 瓶装`, hazard: s.hazard,
    color: s.color, solid: s,
  }));
  const as: CabinetEntry[] = apparatus
    .filter((a) => a.type !== "reagent_bottle" && a.type !== "reagent_jar")
    .map((a) => {
      const g = apparatusGroupOf(a.type);
      return {
        kind: "apparatus" as const, key: a.apparatus_id, type: a.type,
        name: a.names.zh, nameEn: a.names.en, formula: null, cas: null,
        category: g.key, categoryLabel: g.label, spec: specOf(a),
        hazard: a.physics?.thermal_shock_limit_K != null && a.physics.thermal_shock_limit_K < 80,
        apparatus: a,
      };
    });
  return [...rs, ...ss, ...as];
}

/* ------------------------------- 检索 ------------------------------- */

const SUB_DIGITS = "₀₁₂₃₄₅₆₇₈₉";
const FULLWIDTH_START = 0xff01;

/** 全角→半角、下标数字→普通数字、去空白、小写（04 §3.7 的归一规则）。 */
export function normalizeText(s: string): string {
  let out = "";
  for (const ch of s) {
    const code = ch.codePointAt(0)!;
    if (code >= FULLWIDTH_START && code <= 0xff5e) {
      out += String.fromCharCode(code - 0xfee0);
      continue;
    }
    const sub = SUB_DIGITS.indexOf(ch);
    if (sub >= 0) { out += String(sub); continue; }
    if (/\s/.test(ch)) continue;
    out += ch.toLowerCase();
  }
  return out;
}

const initialCache = new Map<string, string>();
/** 拼音首字母（`氢氧化钠` → `qyhn`）。缓存是因为 30 张卡片每次按键都会问同一批名字。 */
export function initialsOf(name: string): string {
  const hit = initialCache.get(name);
  if (hit !== undefined) return hit;
  const arr = pinyin(name, { pattern: "first", toneType: "none", type: "array" });
  const s = arr.join("").toLowerCase().replace(/[^a-z]/g, "");
  initialCache.set(name, s);
  return s;
}

function collapseRepeats(s: string): string {
  return s.replace(/(.)\1+/g, "$1");
}

function haystackOf(e: CabinetEntry): string {
  return normalizeText([
    e.name, e.nameEn ?? "", e.formula ?? "", e.cas ?? "",
    e.categoryLabel, e.type, e.key, e.hazardNotes ?? "",
    ...aliasesOf(e.name),
  ].join(" "));
}

/**
 * 一条查询是否命中。规则：
 * - 多词「与」：空格分隔，每个词都要命中；
 * - 中文/数字：子串；
 * - 纯字母：拼音首字母（允许重复字母折叠，`qyy` 与 `qyhn` 等价）或英文名子串；
 * - 化学式：下标已归一（`H2SO4` = `H₂SO₄`）。
 */
export function matchesEntry(e: CabinetEntry, query: string): boolean {
  const q = normalizeText(query);
  if (!q) return true;
  const hay = haystackOf(e);
  const initials = initialsOf(e.name);
  for (const token of q.split(/\s+/).filter(Boolean)) {
    // 重复字母折叠只对 ≥ 2 个字母的输入生效：`qyy → qy` 是玩家把「氢氧」敲成两个 y，
    // 但 `zzzz → z` 会把「含 z 的全部」都算命中，等于没有过滤
    const folded = token.length >= 2 ? collapseRepeats(token) : token;
    const ok = hay.includes(token)
      || (initials.length > 0 && (initials.startsWith(token) || initials.includes(token)))
      || (folded.length >= 2 && /^[a-z]+$/.test(token)
        && (initials.includes(folded) || collapseRepeats(initials).includes(folded)));
    if (!ok) return false;
  }
  return true;
}

export function sortEntries(entries: CabinetEntry[], favorites: readonly string[]): CabinetEntry[] {
  const fav = new Set(favorites);
  return [...entries].sort((a, b) => {
    const fa = fav.has(a.key) ? 0 : 1;
    const fb = fav.has(b.key) ? 0 : 1;
    if (fa !== fb) return fa - fb;
    const oa = CATEGORY_ORDER.get(a.category) ?? 999;
    const ob = CATEGORY_ORDER.get(b.category) ?? 999;
    if (oa !== ob) return oa - ob;
    return a.name.localeCompare(b.name, "zh");
  });
}

/** 空结果的推荐：同类别前 3（类别也空时给全目录前 3）。 */
export function recommendationsFor(
  entries: CabinetEntry[], category: string, favorites: readonly string[],
): CabinetEntry[] {
  const same = sortEntries(entries.filter((e) => e.category === category), favorites);
  return (same.length ? same : sortEntries(entries, favorites)).slice(0, 3);
}

/** 卡片名称里命中词的高亮切片（保持原文大小写）。 */
export function highlightParts(text: string, query: string): Array<{ text: string; hit: boolean }> {
  const q = normalizeText(query);
  if (!q) return [{ text, hit: false }];
  const token = q.split(/\s+/).filter(Boolean).sort((a, b) => b.length - a.length)[0];
  if (!token) return [{ text, hit: false }];
  const norm = normalizeText(text);
  const at = norm.indexOf(token);
  if (at < 0) return [{ text, hit: false }];
  // normalizeText 不改变字符数（全角/下标都是一对一），可直接用索引切原文
  return [
    { text: text.slice(0, at), hit: false },
    { text: text.slice(at, at + token.length), hit: true },
    { text: text.slice(at + token.length), hit: false },
  ].filter((p) => p.text.length > 0);
}
