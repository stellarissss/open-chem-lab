#!/usr/bin/env node
/**
 * 前端状态机回归（2026-12-13 玩家视角测评修复）。
 *
 * 这些断言直接驱动真实的 `useLab` store 与真实装置演化（`deviceTick`），不注入终态：
 *   1. 干烧炸裂后热源必须同时熄灭（测评 4.1：炸了还在「加热中」）；
 *   2. 痕量试剂的提示来自事实层 applicability，不是前端名单（测评 4.3）。
 *
 * 运行：packages/gateway/node_modules/.bin/tsx tests/web-ui/test.mjs
 */
import { readFileSync } from "node:fs";
import { fromSpeciation, usageHintOf, useLab } from "../../packages/web-ui/src/lab.ts";

let pass = 0;
const failures = [];

function check(name, cond, detail = "") {
  if (cond) {
    pass += 1;
    console.log(`PASS ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    failures.push(name);
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

/* ---------------- 1. 干烧炸裂 → 热源同步熄灭 ---------------- */

const VESSEL = {
  instance_id: "v1", apparatus_id: "beaker_250ml", kind: "vessel", label: "烧杯 250 mL",
  x_mm: 0, z_mm: 60, tilt_deg: 0, volume_mL: 0, temperature_K: 298.15,
  contents: [], solids: [], damage: 0, dry_wall_c: 25,
};
const BURNER = {
  instance_id: "b1", apparatus_id: "bunsen_burner", kind: "heater", label: "本生灯",
  x_mm: 0, z_mm: -40, tilt_deg: 0, volume_mL: 0, temperature_K: 298.15,
  contents: [], solids: [], lit: true, power_W: 300,
};

useLab.setState({
  items: [{ ...VESSEL }, { ...BURNER }],
  heatings: [{ heaterId: "b1", vesselId: "v1" }],
  heating: { heaterId: "b1", vesselId: "v1" },
  mode: "heating",
  selectedId: "v1",
  apparatus: [
    { apparatus_id: "beaker_250ml", names: { zh: "烧杯 250 mL", en: "beaker" }, type: "beaker",
      physics: { material: "borosilicate_3_3", empty_mass_g: 95 } },
    { apparatus_id: "bunsen_burner", names: { zh: "本生灯", en: "bunsen burner" }, type: "burner",
      heating: { power_W: 300, kind: "flame" } },
  ],
  joints: [],
  notice: null,
});

// 干烧：每拍 1 s，最多 600 s。炸裂是 damage 累积到 1 后再过 0.15 s 贯穿窗口。
let brokenAt = -1;
for (let t = 1; t <= 600; t += 1) {
  useLab.getState().deviceTick(1);
  if (useLab.getState().items.find((i) => i.instance_id === "v1")?.status === "broken") {
    brokenAt = t;
    break;
  }
}
check("干烧能把烧杯烧到炸裂（前置条件）", brokenAt > 0, brokenAt > 0 ? `${brokenAt} s` : "600 s 未炸");

const after = useLab.getState();
check("炸裂后 heatings 清空", after.heatings.length === 0, `heatings=${after.heatings.length}`);
check("炸裂后 heating 主对清空", after.heating === null, JSON.stringify(after.heating));
check("炸裂后 HUD 退出加热态", after.mode !== "heating", `mode=${after.mode}`);
check("炸裂后热源熄灭", after.items.find((i) => i.instance_id === "b1")?.lit === false,
  `lit=${after.items.find((i) => i.instance_id === "b1")?.lit}`);
check("炸裂后给出一句后果说明", /炸裂/.test(after.notice?.text ?? ""), after.notice?.text ?? "无");

// 继续跑不应把破损容器重新拉回加热账（防御性第二道闸）
for (let t = 0; t < 5; t += 1) useLab.getState().deviceTick(1);
check("破损容器不再进入热演化（继续 tick 仍为空）", useLab.getState().heatings.length === 0);

/* ---------------- 2. 痕量试剂提示来自事实层 ---------------- */

const indicator = {
  ...VESSEL, instance_id: "r1", kind: "reagent_bottle", apparatus_id: "reagent_bottle",
  reagent: { compound_id: "phenolphthalein", label: "酚酞", formula: "C20H14O4",
    concentration_mol_L: 0.001, hazard: false, solvent: false,
    applicability: "酸碱指示剂，痕量滴加，不参与稀区平衡求解", solution_color: "无色（酸式）" },
};
const bulk = {
  ...VESSEL, instance_id: "r2", kind: "reagent_bottle", apparatus_id: "reagent_bottle",
  reagent: { compound_id: "water", label: "蒸馏水", formula: "H2O",
    concentration_mol_L: 55.5, hazard: false, solvent: true,
    applicability: null, solution_color: null },
};

check("指示剂给出「用滴管逐滴」提示", /滴管/.test(usageHintOf(indicator) ?? ""), usageHintOf(indicator) ?? "null");
check("普通试剂不出现该提示", usageHintOf(bulk) === null, String(usageHintOf(bulk)));
check("空/无 reagent 的器材不报错", usageHintOf(null) === null && usageHintOf({ ...VESSEL }) === null);

/* ---------------- 3. 017 氧化还原：求解出口 → 面板视图模型 → 渲染消费 ---------------- */

const specWithRedox = {
  schema_version: "st.solution_speciation.v1",
  speciation_id: "sp-redox-1",
  container_id: "v1",
  species: [],
  ph: 1.31,
  ionic_strength: 0.12,
  outcome: "solved",
  redox: [{
    oxidant_couple: "Fe3+/Fe2+", reductant_couple: "dehydroascorbate/ascorbate",
    E_ox: 0.72, E_red: 0.31, delta_E: 0.41, direction: "oxidant_reduced",
    limit: "equilibrium", converted_mmol_per_L: 62.495, protons_exchanged: 62.495,
  }, {
    oxidant_couple: "MnO4-/Mn2+", reductant_couple: "I2/I-",
    E_ox: 1.22, E_red: 1.22, delta_E: -0.0001, direction: "none",
    limit: "none", converted_mmol_per_L: 0, protons_exchanged: 0,
  }],
};
const redoxPanel = fromSpeciation(specWithRedox);
check("redox[] 全量映射进 PanelData（条数一致）", redoxPanel.redox.length === 2, `n=${redoxPanel.redox.length}`);
const r0 = redoxPanel.redox[0];
check("redox 字段原值直传：电对/电势/方向/限度/转化量/质子",
  r0.oxidantCouple === "Fe3+/Fe2+" && r0.reductantCouple === "dehydroascorbate/ascorbate"
  && r0.eOx === 0.72 && r0.eRed === 0.31 && r0.deltaE === 0.41
  && r0.direction === "oxidant_reduced" && r0.limit === "equilibrium"
  && r0.convertedMmolPerL === 62.495 && r0.protonsExchanged === 62.495,
  JSON.stringify(r0));
check("无 redox 字段的旧出口安全退化为空数组",
  Array.isArray(fromSpeciation({ ...specWithRedox, redox: undefined }).redox)
  && fromSpeciation({ ...specWithRedox, redox: undefined }).redox.length === 0);

const panelSrc = readFileSync(new URL("../../packages/web-ui/src/SpeciesPanel.tsx", import.meta.url), "utf8");
for (const [name, needle] of [
  ["区块容器（.redox-list）", "redox-list"],
  ["两条条件电势读数（E_ox / E_red）", "E_ox "],
  ["电势差（ΔE）", "ΔE "],
  ["方向中文标签（氧化剂被还原 / 不反应）", "氧化剂被还原"],
  ["限度中文标签（耗尽）", "oxidant_depleted"],
  ["转化量（ξ, mmol/L）", "转化量 ξ"],
  ["质子交换语义（释放/消耗）", "净质子交换"],
  ["数据属性供门禁核对（方向/限度）", "data-direction"],
  ["电势尺无障碍标签", "条件电势尺"],
]) {
  check(`SpeciesPanel 渲染消费：${name}`, panelSrc.includes(needle));
}

// 续跑质量审查 P1（D-017-17）：电势尺三标签曾在窄抽屉里换行，静态文本断言测不出。
// 这条样式断言 + capture-redox 59 的真实布局几何断言共同守住「可观察性」。
const cssSrc = readFileSync(new URL("../../packages/web-ui/src/style.css", import.meta.url), "utf8");
const scaleLabelRule = cssSrc.match(/\.redox-scale__labels \.mono\s*\{([^}]*)\}/)?.[1] ?? "";
check("电势尺标签防换行（nowrap）", scaleLabelRule.includes("white-space: nowrap"));
check("电势尺标签显式字号（覆盖 .mono 12px）", /font-size:\s*10\.5px/.test(scaleLabelRule));

/* ---------------- 汇总 ---------------- */

console.log("");
if (failures.length) {
  console.log(`[web-ui] FAIL：${failures.length} 项未通过 — ${failures.join("; ")}`);
  process.exit(1);
}
console.log(`[web-ui] 通过：${pass} 项`);
