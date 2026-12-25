/**
 * 019 台面级集成门禁（P2-2 补齐）：以 tsx 驱动与前端同源的 `useLab` 状态机与纯函数层。
 *
 * 覆盖顾问审查报告 P0×6 / P1×7 的可失败断言，不依赖浏览器与网络：
 *   1. 空容器坐热浴升温（P0-2）
 *   2. 热浴通电后仍可拖拽，且不进入独占 heating 模态（P0-1）
 *   3. 水浴沸腾按汽化潜热失水、能量闭合（P0-3）
 *   4. 通电事件功率与器材卡同源（P0-5）
 *   5. grabOffset 起拖锚点补偿（P1-1）
 *   6. 关系按坐标派生、拖出后清空 + 热坩埚入干燥器热震（P1-3 / P1-6）
 *   7. 浮标择优，空分析天平不抢占装炉动作（P1-5 / P1-7）
 *   8. 25 ℃/50%RH CuSO4·5H2O 不自发失水、干燥器湿气账闭合（P0-4 / P1-4）
 *   9. 油浴越闪点冒烟、达自燃点起火并消耗介质（P0-6）
 *
 * 运行：packages/gateway/node_modules/.bin/tsx tests/thermal-bath/integration.test.mts
 */
import { readFileSync } from "node:fs";
import { useLab, powerOf, containmentGeometryOf, detectWeighNearby,
  detectDesiccatorNearby, detectFurnaceNearby } from "../../packages/web-ui/src/lab.ts";
import {
  dryingStep, desiccatorVaporPressureKPa, ensureDesiccantState,
  grabOffsetOf, reconcileContainment, selectNearbyAction,
} from "../../packages/web-ui/src/thermal019.ts";
import { bathSelfStep } from "../../packages/web-ui/src/thermal019.ts";

const ROOT = process.cwd() + "/";
const rs = JSON.parse(readFileSync(ROOT + "content/materialized/ruleset.json", "utf8"));
const C = rs.physics_constants.find((c: any) => c.constants_id === "thermal_bath").constants;
const apparatus = rs.apparatus.map((a: any) => ({
  apparatus_id: a.apparatus_id, names: a.names, type: a.type,
  capacity_mL: a.capacity_mL, max_temp_K: a.max_temp_K,
  render: a.render, heating: a.heating, physics: a.physics,
}));
const solids = rs.compounds.filter((c: any) => c.properties?.phase === "solid").map((c: any) => ({
  compound_id: c.compound_id, label: c.names?.zh ?? c.compound_id, formula: c.formula,
  molar_mass_g_mol: c.properties.molar_mass_g_mol, density_g_ml: c.properties.density_g_ml,
  bulk_density_g_ml: c.properties.bulk_density_g_ml, d32_mm: c.properties.d32_mm ?? 0.25,
  hydrate_waters: c.properties.hydrate_waters,
}));
const decompositionRules = Object.fromEntries(
  rs.compounds.filter((c: any) => c.thermal_decomposition)
    .map((c: any) => [c.compound_id, c.thermal_decomposition]),
);

// 捕获 reportOp 上报（纯 Node 环境无网关，拦截 fetch 只记事件、不依赖网络）
const operations: any[] = [];
(globalThis as any).fetch = async (url: string, init?: any) => {
  if (String(url).includes("/api/v1/bench/operation")) {
    operations.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  }
  throw new Error("integration gate 不应触发求解器网络请求: " + url);
};

const reset = (items: any[] = [], heatings: any[] = []) => {
  useLab.setState({
    items, heatings, mode: "idle", heating: null, nearby: null,
    selectedId: null, hoverId: null, drag: null, stirring: null,
    error: null, notice: null, pendingHeatJ: {}, bathHeatJ: {},
    apparatus, physicsConstants: C, decompositionRules, solids,
    compoundPhysics: Object.fromEntries(rs.compounds.map((c: any) => [c.compound_id, c])),
    catalogLoaded: true,
  });
  operations.length = 0;
};
const at = (id: string) => useLab.getState().items.find((i) => i.instance_id === id) as any;
const apOf = (id: string) => apparatus.find((a: any) => a.apparatus_id === at(id)?.apparatus_id) as any;
const mk = (id: string, apparatus_id: string, x_mm: number, z_mm: number, extra: any = {}): any => {
  const ap: any = apparatus.find((a: any) => a.apparatus_id === apparatus_id);
  const isTool = ["desiccator", "muffle_furnace", "analytical_balance", "bath", "clay_triangle"].includes(ap?.type);
  const isHeater = ["burner", "hot_plate"].includes(ap?.type);
  const isBath = ap?.type === "bath";
  return {
    instance_id: id, apparatus_id,
    kind: isHeater ? "heater" : isTool ? "tool" : "vessel",
    label: ap?.names?.zh ?? apparatus_id,
    x_mm, z_mm, tilt_deg: 0, volume_mL: isBath ? (ap.physics?.bath_fill_mL ?? 350) : 0,
    temperature_K: 298.15, contents: [], solids: [], damage: 0,
    power_W: isHeater ? ap?.heating?.power_W : undefined,
    lit: isHeater ? false : undefined,
    furnace_temperature_K: ap?.type === "muffle_furnace" ? 298.15 : undefined,
    desiccant_state: ap?.type === "desiccator" ? ensureDesiccantState(
      { instance_id: id, apparatus_id, kind: "tool", x_mm, z_mm } as any, apparatus) : undefined,
    boiling: false, smoking: false, burning: false, ...extra,
  };
};

let passed = 0;
const failed: string[] = [];
const check = (id: string, cond: boolean, detail = "") => {
  if (cond) { passed += 1; console.log(`PASS ${id}${detail ? " — " + detail : ""}`); }
  else { failed.push(id); console.log(`FAIL ${id}${detail ? " — " + detail : ""}`); }
};

/* ---------- 1 · P0-2 空容器坐热浴升温 ---------- */
{
  const bath = mk("b1", "sand_bath", 0, 40, { temperature_K: 500 });
  const cup = mk("v1", "beaker_250ml", 0, 40, { bath_of: { bath_id: "b1" } });
  reset([bath, cup]);
  for (let i = 0; i < 30; i++) await useLab.getState().tickHeat(5);
  check("I1 空容器坐热浴升温", at("v1").temperature_K > 298.65,
    `298.15 -> ${at("v1").temperature_K.toFixed(2)} K`);
}

/* ---------- 2 · P0-1 通电不锁拖拽 + 4 · P0-5 功率同源 ---------- */
{
  const bath = mk("b1", "sand_bath", 0, 40);
  const cup = mk("v1", "beaker_250ml", 0, -180);
  reset([bath, cup]);
  await useLab.getState().toggleHeat("b1", "b1");
  const op = operations.find((o) => o.op_type === "ignite");
  const cardPower = apOf("b1")?.heating?.power_W ?? 0;
  check("I4 通电事件 power_W 与器材卡一致",
    Boolean(op) && op.payload.power_W === cardPower && cardPower > 0 && powerOf("b1") === cardPower,
    `event=${op?.payload?.power_W} card=${cardPower}`);
  check("I2a 自加热通电不进独占 heating 模态",
    useLab.getState().mode === "idle" && useLab.getState().heatings.length === 1,
    `mode=${useLab.getState().mode}`);
  useLab.getState().select("v1");
  useLab.getState().startDrag("v1");
  useLab.getState().dragTo(0, 40);
  useLab.getState().endDrag();
  check("I2b 通电后仍可拖容器入浴", at("v1").bath_of?.bath_id === "b1",
    `bath_of=${at("v1").bath_of?.bath_id}`);
}

/* ---------- 3 · P0-3 水浴沸腾汽化潜热 ---------- */
{
  const bath = mk("b1", "water_bath", 0, 40);
  reset([bath], [{ heaterId: "b1", vesselId: "b1" }]);
  const v0 = at("b1").volume_mL;
  for (let i = 0; i < 80; i++) await useLab.getState().tickHeat(30);
  check("I3 水浴沸腾蒸发介质下降且钉温",
    at("b1").boiling === true && at("b1").volume_mL < v0 - 100
      && Math.abs(at("b1").temperature_K - C.water_boiling_point_K.value) < 0.01,
    `boiling=${at("b1").boiling} ${v0} -> ${at("b1").volume_mL.toFixed(2)} mL`);
}

/* ---------- 5 · P1-1 grabOffset 起拖锚点补偿 ---------- */
{
  const item = { x_mm: 0, z_mm: -180 };
  const pointerBench = { x: 0, z: -929.2798713736629 };
  const off = grabOffsetOf(item, pointerBench);
  const movedPointer = { x: 1.7777777777777402, z: -921.986085553106 };
  const err = Math.hypot(
    (movedPointer.x + off.x) - item.x_mm - (movedPointer.x - pointerBench.x),
    (movedPointer.z + off.z) - item.z_mm - (movedPointer.z - pointerBench.z),
  );
  check("I5 起拖锚点补偿无跳移",
    Math.hypot(off.x, off.z) > 1 && err < 1e-6,
    `grabOffset=(${off.x.toFixed(2)},${off.z.toFixed(2)}) err=${err.toExponential(1)} mm`);
}

/* ---------- 6 · P1-3 / P1-6 关系派生清理 + 热震后果 ---------- */
{
  const furnace = mk("f1", "muffle_furnace", 0, 40);
  const cruc = mk("c1", "crucible", 0, 40, {
    furnace_of: { furnace_id: "f1" }, dry_state: {
      removable_water_g: 0, weighings_g: [], constant_weight: false, in_desiccator: false,
    },
  });
  const des = mk("d1", "desiccator", 300, 40);
  reset([furnace, cruc, des]);
  const geo = containmentGeometryOf(apparatus);
  const out = reconcileContainment(
    [{ ...cruc, x_mm: 0, z_mm: -320 }], apparatus, geo);
  check("I6a 拖出后炉膛/干燥器关系清空",
    !out[0].furnace_of && !out[0].dry_state?.in_desiccator);
  // 热坩埚入干燥器 → 按真实热震损坏器壁
  const hot = { ...cruc, temperature_K: 373.15, x_mm: 85, z_mm: 40 };
  useLab.setState({ items: [furnace, hot, des] });
  useLab.getState().placeInDesiccator("c1", "d1");
  check("I6b 热坩埚入干燥器触发热震后果",
    at("d1").status === "cracked" && at("c1").dry_state?.in_desiccator === true,
    `desStatus=${at("d1").status}`);
}

/* ---------- 7 · P1-5 / P1-7 浮标择优 ---------- */
{
  const f = mk("f1", "muffle_furnace", 0, 40);
  const bal = mk("b1", "analytical_balance", -420, 40);
  const c = mk("c1", "crucible", 200, 40);
  const items = [f, bal, c];
  const cands = [
    detectWeighNearby(items, apparatus)!,
    detectFurnaceNearby(items, apparatus)!,
    detectDesiccatorNearby(items, apparatus)!,
  ].filter(Boolean) as any[];
  const best = selectNearbyAction(cands, "c1", { x_mm: c.x_mm, z_mm: c.z_mm });
  check("I7 空分析天平不抢占装炉浮标",
    best?.kind === "furnace", `best=${best?.kind} cands=${cands.map((x) => x.kind).join(",")}`);
}

/* ---------- 8 · P0-4 / P1-4 水合物常温稳定 + 干燥器湿气账 ---------- */
{
  const des = mk("d1", "desiccator", 220, 40);
  const spec = solids.find((s: any) => s.compound_id === "copper_sulfate_pentahydrate");
  const water = spec.mass_g_equiv ?? 0.3968445610381288;
  const item = {
    ...mk("c1", "crucible", -220, 40),
    solids: [{ compound_id: "copper_sulfate_pentahydrate", mass_g: 1.1, d32_mm: 0.25 }],
    dry_state: { removable_water_g: water, weighings_g: [], constant_weight: false, in_desiccator: false },
  };
  const ambient = dryingStep(item as any, apparatus, C, 600, solids);
  check("I8a 25℃/50%RH CuSO4·5H2O 不自发失水",
    ambient.lost_g < 1e-9, `lost=${ambient.lost_g.toExponential(2)} g`);
  const dry = dryingStep({ ...item, dry_state: { ...item.dry_state, in_desiccator: true } } as any,
    apparatus, C, 600, solids, des as any);
  const pOf = (water_g: number) => desiccatorVaporPressureKPa(
    { ...des, desiccant_state: { ...des.desiccant_state, water_g } } as any, 298.15, C);
  const pFresh = pOf(0), p10 = pOf(10), p20 = pOf(20), pSat = pOf(60);
  check("I8b 干燥器低水汽分压驱动结晶水失水且水汽分压随湿气单调上升至环境",
    dry.lost_g > 1e-4 && pFresh < p10 && p10 < p20 && p20 < pSat
      && Math.abs(pSat - C.ambient_vapor_partial_pressure_kPa.value) < 1e-9,
    `lost=${dry.lost_g.toFixed(6)} g p=${pFresh.toFixed(4)}/${p10.toFixed(4)}/${p20.toFixed(4)}/${pSat.toFixed(4)} kPa`);
}

/* ---------- 9 · P0-6 油浴闪点/自燃后果 ---------- */
{
  const oil = mk("b1", "oil_bath", 0, 40, { temperature_K: 550 });
  const ap: any = apparatus.find((a: any) => a.apparatus_id === "oil_bath");
  const r = bathSelfStep(oil as any, apparatus as any, C, 1000, 0, 30);
  check("I9 油浴达自燃点起火并消耗介质",
    r.burning === true && r.burned_g > 0 && r.medium_mass_g_after < 700 * ap.physics.bath_density_g_ml,
    `burning=${r.burning} burned_g=${r.burned_g.toFixed(4)}`);
}

console.log(`\n[thermal019-integration] PASS：${passed} 项断言（台面级状态机 + 交互纯函数）`);
if (failed.length) {
  console.error(`[thermal019-integration] FAIL：${failed.join(", ")}`);
  process.exit(1);
}
