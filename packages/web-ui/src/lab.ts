import { create } from "zustand";
import type { PhenomenonDirective, SolutionSpeciation } from "@st/protocol";
import {
  fillRatio, integratePour, liquidCounterRotation, tiltFromPointer,
  type PourState, type VesselGeometry,
} from "./benchPhysics";
import { alphaOver, cssRgba, transformVisual } from "./phenomenaVisual";
// 写实 SVG 经 ?url 导入：Vite 在 dev 与 Docker build 都把资产拷入产物（旧范式已验证可行）。
import beakerSvg from "../../../assets/apparatus/beaker_250ml.svg?url";
import cylinderSvg from "../../../assets/apparatus/graduated-cylinder.svg?url";
import dropperSvg from "../../../assets/apparatus/dropper.svg?url";
import roundFlaskSvg from "../../../assets/apparatus/round-flask.svg?url";
import bunsenSvg from "../../../assets/apparatus/bunsen_burner.svg?url";

// 唯一取数口：/api/* 与 /ws 全部经 gateway；web-ui 不直连求解库（01 第六节依赖规则）。

export interface SpeciesRow {
  name: string;
  concentration: number;
  activity?: number;
  moleFraction?: number;
  phase?: string;
}

/** 物种面板统一视图模型（数值原样呈现不加工）。 */
export interface PanelData {
  containerId: string;
  ph: number;
  ionicStrength: number;
  temperatureK?: number;
  outcome: string;
  confidence?: number;
  reason?: string;
  species: SpeciesRow[];
  hiddenReactions: string[];
  phenomena: PhenomenonDirective[];
  timestampMs?: number;
  speciationId?: string;
  rulesetVersion?: string;
}

export function fromSpeciation(spec: SolutionSpeciation): PanelData {
  return {
    containerId: spec.container_id,
    ph: spec.ph,
    ionicStrength: spec.ionic_strength,
    temperatureK: spec.temperature_K,
    outcome: spec.outcome ?? "solved",
    confidence: spec.confidence,
    reason: spec.reason,
    species: spec.species.map((s) => ({
      name: s.species_id,
      concentration: s.concentration_mol_L,
      activity: s.activity,
      moleFraction: s.mole_fraction,
    })),
    hiddenReactions: spec.hidden_reactions ?? [],
    phenomena: [],
    timestampMs: spec.timestamp_ms,
    speciationId: spec.speciation_id,
    rulesetVersion: spec.ruleset_version,
  };
}

/** 试剂架条目：gateway /bench/catalog 从物化 ruleset 派生，前端零硬编码。 */
export interface ReagentOption {
  compound_id: string;
  label: string;
  formula: string;
  concentration_mol_L: number;
  hazard: boolean;
  solvent: boolean;
  applicability: string | null;
  solution_color: string | null;
}

/** 器材架条目：apparatus 卡派生。 */
/** 正立面渲染锚点（apparatus 卡 render 字段，单一事实源）。 */
export interface ApparatusRender {
  height_mm: number;
  width_mm: number;
  baseline_frac: number;
  mouth_frac: number;
  liquid_top_frac?: number;
}

export interface ApparatusOption {
  apparatus_id: string;
  names: { zh: string; en: string };
  type: string;
  capacity_mL?: number;
  asset?: string;
  graduations?: number[];
  render?: ApparatusRender;
  heating?: { power_W: number; kind: string; applicability?: string };
}

/**
 * 正立面实验台场景坐标（viewBox 1200×660，与 assets/scene/lab_bench.svg 对齐）。
 * x=台面左右位置；y=离台面高度（向上为正的语义，DOM top 向下），重力恒定竖直向下。
 * 器材底部对齐台面基线 GROUND_Y，不再浮于俯视 XY 平面。
 */
export const SCENE_W = 1200;
export const SCENE_H = 660;
export const GROUND_Y = 462;       // 台面上表面（器材底部基线）
export const BENCH_LEFT = 40;
export const BENCH_RIGHT = 1160;
/** 统一标尺：真实 mm → 场景 px。1mm ≈ 0.9px（250mL 烧杯 95mm→约 86px 高，写实可读）。 */
export const MM_TO_PX = 0.9;

/** 试剂瓶几何（场景元素，非 apparatus 卡；容量/比例来自常规试剂瓶规格）。 */
const REAGENT_BOTTLE_GEOMETRY: VesselGeometry = { mouthWidth_mm: 22, height_mm: 110, capacity_mL: 250 };
/** 未带 render 卡的兜底几何（仅过渡，正常由卡驱动）。 */
const DEFAULT_GEOMETRY: VesselGeometry = { mouthWidth_mm: 40, height_mm: 90, capacity_mL: 100 };

/** 台面上一件器材实例（试剂瓶与容器统一，皆为可摆放容器）。 */
export interface BenchItem {
  instance_id: string;
  apparatus_id: string;
  kind: "vessel" | "reagent_bottle" | "heater";
  label: string;
  x: number; // px 左上角
  y: number;
  w: number;
  h: number;
  rotation: number; // 度，容器倾角
  volume_mL: number; // 操作产生
  temperature_K: number; // 实时演化（009 热模型），初值环境温度
  contents: Array<{ compound_id: string; concentration_mol_L: number; volume_L: number }>;
  reagent?: ReagentOption;
  asset?: string;
  /** 热源器材（本生灯）的标称功率 W，来自 apparatus 卡 heating 字段 */
  power_W?: number;
  /** 本生灯是否点燃 */
  lit?: boolean;
}

export type BenchMode = "idle" | "dragging" | "pouring" | "heating";
export interface NearbyAction {
  sourceId: string;
  targetId: string;
  x: number;
  y: number;
  /** 操作类型：倾倒 / 加热（临近范式通用） */
  kind?: "pour" | "heat";
}

interface DragOffset { dx: number; dy: number }

export interface LabState {
  // 目录（数据驱动）
  reagents: ReagentOption[];
  apparatus: ApparatusOption[];
  rulesetVersion: string;
  catalogLoaded: boolean;
  loadCatalog: () => Promise<void>;

  // 台面
  items: BenchItem[];
  benchW: number;
  benchH: number;
  selectedId: string | null;
  mode: BenchMode;
  nearby: NearbyAction | null;
  pourSourceId: string | null;
  pourTargetId: string | null;
  dragId: string | null;
  dragOffset: DragOffset | null;
  /** 加热态：热源实例 → 被加热容器实例（null 表示未加热） */
  heating: { heaterId: string; vesselId: string } | null;

  // 求解
  panelByContainer: Record<string, PanelData>;
  selectedPanel: PanelData | null;
  /** 温度演化历史（实时求解产生，非预计算回放）：容器 → [{t_ms, T_K}] */
  temperatureHistory: Record<string, Array<{ t: number; T_K: number }>>;
  loading: boolean;
  error: string | null;
  opCount: number;

  // 操作
  placeFromRack: (kind: "reagent" | "apparatus", id: string) => void;
  startDrag: (instanceId: string, px: number, py: number) => void;
  moveDrag: (px: number, py: number) => void;
  endDrag: () => void;
  select: (instanceId: string) => void;
  beginPour: (sourceId: string, targetId: string) => void;
  updatePourTilt: (pointerX: number, pointerY: number) => void;
  endPour: () => Promise<void>;
  /** 点火/熄火：热源靠近容器时切换持续加热态 */
  toggleHeat: (heaterId: string, vesselId: string) => Promise<void>;
  /** 加热帧 tick：按真实 dt 请求热演化求解（由 BenchView rAF 驱动） */
  tickHeat: (dtS: number) => Promise<void>;
  /** 上报关注度信号（视野/焦点）到调度器 */
  reportFocus: (containerId: string, focused: boolean) => Promise<void>;
  closeItem: (instanceId: string) => void;
  clearBench: () => void;
  reportOp: (opType: string, detail: Record<string, unknown>) => Promise<void>;

  // WS
  wsStatus: "off" | "connecting" | "on" | "error";
  connectWs: () => () => void;
}

const ASSET_URLS: Record<string, string> = {
  beaker_250ml: beakerSvg,
  graduated_cylinder_100ml: cylinderSvg,
  dropper: dropperSvg,
  reagent_bottle: roundFlaskSvg,
  bunsen_burner: bunsenSvg,
};

/** 环境温度 K（25°C，物理层参考态；与 solver 参考态 298.15K 对齐）。 */
export const ENV_TEMPERATURE_K = 298.15;
/** 本生灯标称功率默认 W（apparatus 卡未带字段时的兜底；正常由卡驱动）。 */
const DEFAULT_BURNER_POWER_W = 300;

let instanceSeq = 0;
const nextId = (prefix: string) => `${prefix}-${++instanceSeq}`;

/** 轴对齐矩形重叠（含 2px 间隙），保证器材不可重叠。 */
export function rectsOverlap(
  ax: number, ay: number, aw: number, ah: number, bx: number, by: number, bw: number, bh: number,
): boolean {
  const gap = 2;
  return ax < bx + bw + gap && ax + aw + gap > bx && ay < by + bh + gap && ay + ah + gap > by;
}

/** 在台面基线（GROUND_Y）上自左向右找不重叠空位；器材底部永远对齐台面。 */
function findFreeSpot(items: BenchItem[], w: number, h: number): { x: number; y: number } {
  const y = GROUND_Y - h;
  let x = BENCH_LEFT + 12;
  for (let tries = 0; tries < 80; tries++) {
    const clash = items.some((it) => rectsOverlap(x, y, w, h, it.x, it.y, it.w, it.h));
    if (!clash) return { x, y };
    x += w + 14;
    // 台面排满也不叠放：继续向右延伸（玩家可拖回紧凑排列），容器永不压在另一容器上。
  }
  return { x, y };
}

function centerDist(a: BenchItem, b: BenchItem): number {
  return Math.hypot((a.x + a.w / 2) - (b.x + b.w / 2), (a.y + a.h / 2) - (b.y + b.h / 2));
}

/** 从 apparatus 卡 render 字段取容器几何（mm）：口径来自 width_mm，高度来自 height_mm，容量来自卡。 */
export function geometryOf(item: BenchItem): VesselGeometry {
  if (item.apparatus_id === "reagent_bottle") return REAGENT_BOTTLE_GEOMETRY;
  const ap = useLab.getState().apparatus.find((a) => a.apparatus_id === item.apparatus_id);
  if (ap?.render) {
    return {
      mouthWidth_mm: ap.render.width_mm,
      height_mm: ap.render.height_mm,
      capacity_mL: ap.capacity_mL ?? DEFAULT_GEOMETRY.capacity_mL,
    };
  }
  return DEFAULT_GEOMETRY;
}

/**
 * 器材显示尺寸（场景 px）：由 apparatus 卡真实尺寸 mm × 统一标尺换算，
 * 高宽比来自卡（卡已按 SVG 比例校准），杜绝统一 96×118 框失真。
 */
export function sizeFromCard(ap: ApparatusOption | undefined): { w: number; h: number } {
  if (ap?.render) {
    const h = Math.round(ap.render.height_mm * MM_TO_PX);
    const w = Math.round(ap.render.width_mm * MM_TO_PX);
    return { w, h };
  }
  return { w: 86, h: 96 }; // 兜底仅过渡
}

/**
 * 容器液体表现色：优先用求解现象指令派生的连续混色（st.phenomenon.v1 color_change），
 * 无求解结果时诚实降级为无色透明（不再硬编码物质色映射——那是 012 要清除的病根）。
 */
export function liquidColorOf(item: BenchItem): string | null {
  const panel = useLab.getState().panelByContainer[item.instance_id];
  if (panel?.phenomena?.length) {
    const v = transformVisual(panel.phenomena);
    if (v.liquid && v.liquid[3] > 0.01) {
      const acc = v.overlays.reduce((a, o) => alphaOver(a, o), v.liquid);
      return cssRgba(acc, 0.62); // 溶液透明
    }
  }
  return null; // 无色溶液透明，不虚构颜色
}

/** 就近检测：两容器足够近 → 返回倾倒操作锚点（临近交互范式）。
 *  源 = 有内容可倒出的一方（优先试剂瓶），目标 = 另一方——从有液体处倒向空/接收处。 */
export function detectNearby(a: BenchItem, b: BenchItem, threshold = 130): NearbyAction | null {
  if (a.instance_id === b.instance_id) return null;
  if (a.kind !== "vessel" && b.kind !== "vessel") return null;
  // 热源（本生灯）不参与倾倒——它与容器的临近关系走 detectHeatingNearby（点火）。
  if (a.kind === "heater" || b.kind === "heater") return null;
  if (centerDist(a, b) > threshold) return null;
  const aHas = a.volume_mL > 0 && a.contents.length > 0;
  const bHas = b.volume_mL > 0 && b.contents.length > 0;
  let source: BenchItem, target: BenchItem;
  if (aHas && !bHas) { source = a; target = b; }
  else if (!aHas && bHas) { source = b; target = a; }
  else if (a.kind === "reagent_bottle") { source = a; target = b; }
  else if (b.kind === "reagent_bottle") { source = b; target = a; }
  else { source = a; target = b; }
  return {
    sourceId: source.instance_id, targetId: target.instance_id,
    x: (a.x + a.w / 2 + b.x + b.w / 2) / 2,
    y: Math.min(a.y, b.y) + 8,
  };
}

/** 加热临近检测：热源器材（本生灯）+ 容器足够近 → 返回加热操作锚点（临近交互范式）。 */
export function detectHeatingNearby(items: BenchItem[], threshold = 120): NearbyAction | null {
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i]!, b = items[j]!;
      const heater = a.kind === "heater" ? a : b.kind === "heater" ? b : null;
      const vessel = a.kind === "vessel" ? a : b.kind === "vessel" ? b : null;
      if (!heater || !vessel) continue;
      if (centerDist(heater, vessel) > threshold) continue;
      return {
        sourceId: heater.instance_id, targetId: vessel.instance_id, kind: "heat",
        x: (heater.x + heater.w / 2 + vessel.x + vessel.w / 2) / 2,
        y: Math.min(heater.y, vessel.y) + 8,
      };
    }
  }
  return null;
}

/** WS 单例（StrictMode 双挂载防护）。 */
let stateWs: WebSocket | null = null;
let stateWsRefs = 0;

export const useLab = create<LabState>((set, get) => ({
  reagents: [], apparatus: [], rulesetVersion: "—", catalogLoaded: false,
  loadCatalog: async () => {
    if (get().catalogLoaded) return;
    try {
      const res = await fetch("/api/v1/bench/catalog");
      if (!res.ok) throw new Error(`catalog HTTP ${res.status}`);
      const data = await res.json() as {
        ruleset_version: string; reagents: ReagentOption[]; apparatus: ApparatusOption[];
      };
      set({ reagents: data.reagents, apparatus: data.apparatus,
            rulesetVersion: data.ruleset_version, catalogLoaded: true });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : "目录读取失败" });
    }
  },

  items: [], benchW: SCENE_W, benchH: SCENE_H,
  selectedId: null, mode: "idle", nearby: null,
  pourSourceId: null, pourTargetId: null, dragId: null, dragOffset: null, heating: null,
  panelByContainer: {}, selectedPanel: null, temperatureHistory: {}, loading: false, error: null, opCount: 0,
  wsStatus: "off",

  placeFromRack: (kind, id) => {
    const items = get().items;
    let item: BenchItem;
    if (kind === "reagent") {
      const reagent = get().reagents.find((r) => r.compound_id === id);
      if (!reagent) return;
      const w = Math.round(REAGENT_BOTTLE_GEOMETRY.mouthWidth_mm * MM_TO_PX);
      const h = Math.round(REAGENT_BOTTLE_GEOMETRY.height_mm * MM_TO_PX);
      const pos = findFreeSpot(items, w, h);
      item = {
        instance_id: nextId("reagent"), apparatus_id: "reagent_bottle", kind: "reagent_bottle",
        label: reagent.label, x: pos.x, y: pos.y, w, h, rotation: 0, volume_mL: 250, temperature_K: ENV_TEMPERATURE_K,
        contents: [{ compound_id: reagent.compound_id, concentration_mol_L: reagent.concentration_mol_L, volume_L: 0.25 }],
        reagent, asset: ASSET_URLS.reagent_bottle,
      };
    } else {
      const ap = get().apparatus.find((a) => a.apparatus_id === id);
      if (!ap) return;
      const isHeater = ap.type === "burner" || ap.type === "hot_plate";
      const { w, h } = sizeFromCard(ap);
      const pos = findFreeSpot(items, w, h);
      item = {
        instance_id: nextId(isHeater ? "burner" : "vessel"), apparatus_id: ap.apparatus_id,
        kind: isHeater ? "heater" : "vessel",
        label: ap.names.zh, x: pos.x, y: pos.y, w, h, rotation: 0, volume_mL: 0, temperature_K: ENV_TEMPERATURE_K,
        contents: [],
        asset: ASSET_URLS[ap.apparatus_id] ?? beakerSvg,
        power_W: isHeater ? (ap.heating?.power_W ?? DEFAULT_BURNER_POWER_W) : undefined,
        lit: isHeater ? false : undefined,
      };
    }
    set({ items: [...items, item], selectedId: item.instance_id });
    void get().reportOp("place", { target_instance_id: item.instance_id, payload: { position_mm: { x: item.x, y: GROUND_Y - item.y } } });
  },

  startDrag: (instanceId, px, py) => {
    const item = get().items.find((i) => i.instance_id === instanceId);
    if (!item) return;
    set({ mode: "dragging", dragId: instanceId, selectedId: instanceId, nearby: null,
          dragOffset: { dx: px - item.x, dy: py - item.y } });
  },

  moveDrag: (px, py) => {
    const { dragId, items, dragOffset } = get();
    if (!dragId || !dragOffset) return;
    const item = items.find((i) => i.instance_id === dragId);
    if (!item) return;
    // 正立面：x 为台面左右位置；重力竖直向下。容器之间禁止叠放（同一台面基线水平相邻）。
    // 唯一的垂直例外：容器置于本生灯正上方（由加热网/容器架支撑）——此时 y 抬到热源顶部。
    const x = Math.max(BENCH_LEFT, Math.min(BENCH_RIGHT - item.w, px - dragOffset.dx));
    let y = GROUND_Y - item.h;
    const supportHeater = items.find((it) =>
      it.kind === "heater" && item.kind === "vessel" && x < it.x + it.w && x + item.w > it.x);
    if (supportHeater) y = GROUND_Y - Math.round(supportHeater.h * 0.55) - item.h; // 容器底置于本生灯加热网高度
    const clash = items.some((it) => {
      if (it.instance_id === dragId) return false;
      const heaterVessel = (item.kind === "heater" && it.kind === "vessel")
        || (item.kind === "vessel" && it.kind === "heater");
      if (heaterVessel) return false; // 热源-容器对允许垂直叠放（容器在上、热源在下）
      // 容器之间禁止叠放：水平投影重叠即拒绝（含被架高的容器）
      return x < it.x + it.w + 2 && x + item.w + 2 > it.x;
    });
    if (clash) return;
    set({ items: items.map((it) => it.instance_id === dragId ? { ...it, x, y } : it) });
  },

  endDrag: () => set({ mode: "idle", dragId: null, dragOffset: null }),

  select: (instanceId) => set({
    selectedId: instanceId,
    selectedPanel: get().panelByContainer[instanceId] ?? null,
  }),

  beginPour: (sourceId, targetId) => set({
    mode: "pouring", pourSourceId: sourceId, pourTargetId: targetId,
    nearby: null, selectedId: sourceId,
  }),

  updatePourTilt: (pointerX, pointerY) => {
    const { pourSourceId, items } = get();
    if (!pourSourceId) return;
    const src = items.find((i) => i.instance_id === pourSourceId);
    if (!src) return;
    const tilt = tiltFromPointer(src.x + src.w / 2, src.y + src.h / 2, pointerX, pointerY);
    set({ items: items.map((it) => it.instance_id === pourSourceId ? { ...it, rotation: tilt } : it) });
  },

  endPour: async () => {
    const { pourSourceId, pourTargetId } = get();
    // 倾倒积分已在 UI 帧循环写入目标 contents（见 BenchView）；此处只回正 + 结算求解
    set({ mode: "idle", pourSourceId: null, pourTargetId: null,
          items: get().items.map((it) => it.rotation ? { ...it, rotation: 0 } : it) });
    if (!pourSourceId || !pourTargetId) return;
    const target = get().items.find((i) => i.instance_id === pourTargetId);
    if (!target || target.contents.length === 0) return;
    set({ loading: true, error: null });
    try {
      const res = await fetch("/api/v1/bench/container-state", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ container_id: pourTargetId, substances: target.contents, addition_order: "acid_into_water" }),
      });
      if (!res.ok) throw new Error(`求解 HTTP ${res.status}`);
      const state = await res.json() as { speciation: SolutionSpeciation; directives: PhenomenonDirective[] };
      const panel = fromSpeciation(state.speciation);
      panel.phenomena = state.directives;
      set((s) => ({
        panelByContainer: { ...s.panelByContainer, [pourTargetId]: panel },
        selectedId: pourTargetId, // 倾倒结束切到接收容器查看结果（符合玩家预期）
        selectedPanel: panel,
        loading: false,
      }));
      await get().reportOp("pour", {
        source_instance_id: pourSourceId, target_instance_id: pourTargetId,
        payload: { transferred_volume_L: target.volume_mL / 1000 },
      });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : "倾倒求解失败", loading: false });
    }
  },

  toggleHeat: async (heaterId, vesselId) => {
    const cur = get().heating;
    if (cur && cur.heaterId === heaterId && cur.vesselId === vesselId) {
      // 熄火：清加热态、灭灯
      set((s) => ({
        heating: null, mode: "idle",
        items: s.items.map((it) => it.instance_id === heaterId ? { ...it, lit: false } : it),
      }));
      await get().reportOp("extinguish", { source_instance_id: heaterId, target_instance_id: vesselId });
      return;
    }
    // 点火：进入持续加热态、亮灯、上报焦点（加热器是热源，被加热容器为求解对象）
    set((s) => ({
      heating: { heaterId, vesselId }, mode: "heating", nearby: null, selectedId: vesselId,
      items: s.items.map((it) => it.instance_id === heaterId ? { ...it, lit: true } : it),
    }));
    await get().reportFocus(vesselId, true);
    await get().reportOp("ignite", { source_instance_id: heaterId, target_instance_id: vesselId,
      payload: { power_W: get().items.find((i) => i.instance_id === heaterId)?.power_W ?? 0 } });
  },

  tickHeat: async (dtS) => {
    const h = get().heating;
    if (!h || dtS <= 0) return;
    const heater = get().items.find((i) => i.instance_id === h.heaterId);
    const vessel = get().items.find((i) => i.instance_id === h.vesselId);
    if (!heater?.lit || !vessel || vessel.contents.length === 0) return;
    try {
      const res = await fetch("/api/v1/bench/thermal", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          container_id: vessel.instance_id, substances: vessel.contents,
          temperature_K: vessel.temperature_K, power_W: heater.power_W ?? 0,
          dt_s: dtS, exposed_area_m2: 0.01, env_temperature_K: ENV_TEMPERATURE_K,
          pressure_mmHg: 760, timestamp_ms: Date.now(),
        }),
      });
      if (!res.ok) throw new Error(`热演化 HTTP ${res.status}`);
      const d = await res.json() as {
        temperature_K: number; volume_mL: number; boiling: boolean; boiling_point_C: number;
        concentrated_substances: BenchItem["contents"];
        speciation: SolutionSpeciation; directives: PhenomenonDirective[];
      };
      const panel = fromSpeciation(d.speciation);
      panel.phenomena = d.directives;
      set((s) => {
        const hist = s.temperatureHistory[h.vesselId] ?? [];
        const nextHist = [...hist, { t: Date.now(), T_K: d.temperature_K }].slice(-120); // 滑动窗口，防无限增长
        return {
          items: s.items.map((it) => it.instance_id === h.vesselId
            ? { ...it, temperature_K: d.temperature_K, volume_mL: d.volume_mL, contents: d.concentrated_substances }
            : it),
          panelByContainer: { ...s.panelByContainer, [h.vesselId]: panel },
          selectedPanel: s.selectedId === h.vesselId ? panel : s.selectedPanel,
          temperatureHistory: { ...s.temperatureHistory, [h.vesselId]: nextHist },
          error: null,
        };
      });
    } catch (err) {
      set({ error: err instanceof Error ? err.message : "热演化求解失败" });
    }
  },

  reportFocus: async (containerId, focused) => {
    try {
      await fetch("/api/v1/bench/attention", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ container_id: containerId, signals: { focused, inView: true } }),
      });
    } catch { /* 关注度上报非关键路径 */ }
  },

  closeItem: (instanceId) => set((s) => ({
    items: s.items.filter((i) => i.instance_id !== instanceId),
    nearby: null,
    selectedId: s.selectedId === instanceId ? null : s.selectedId,
  })),

  clearBench: () => set({ items: [], panelByContainer: {}, selectedPanel: null, temperatureHistory: {}, nearby: null, error: null, heating: null, mode: "idle" }),

  reportOp: async (opType, detail) => {
    try {
      const res = await fetch("/api/v1/bench/operation", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          schema_version: "st.operation_event.v1",
          event_id: nextId("evt"), op_type: opType, timestamp_ms: Date.now(), ...detail,
        }),
      });
      if (res.ok) {
        const body = await res.json() as { count: number };
        set({ opCount: body.count });
      }
    } catch { /* 操作计数非关键路径 */ }
  },

  connectWs: () => {
    stateWsRefs += 1;
    set({ wsStatus: stateWs ? "on" : "connecting" });
    if (!stateWs) {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      try {
        const socket = new WebSocket(`${proto}://${location.host}/ws`);
        stateWs = socket;
        socket.onopen = () => {
          for (const it of get().items) {
            socket.send(JSON.stringify({ type: "subscribe", channel: "container_state", container_id: it.instance_id }));
          }
          set({ wsStatus: "on" });
        };
        socket.onmessage = (ev) => {
          try {
            const msg = JSON.parse(String(ev.data)) as {
              type?: string; container_id?: string; speciation?: SolutionSpeciation; directives?: PhenomenonDirective[];
            };
            if (msg.type === "container_state" && msg.container_id && msg.speciation) {
              const panel = fromSpeciation(msg.speciation);
              panel.phenomena = msg.directives ?? [];
              set((s) => ({
                panelByContainer: { ...s.panelByContainer, [msg.container_id!]: panel },
                selectedPanel: s.selectedId === msg.container_id ? panel : s.selectedPanel,
              }));
            }
          } catch { /* 忽略心跳/回显 */ }
        };
        socket.onerror = () => set({ wsStatus: "error" });
        socket.onclose = () => { stateWs = null; set({ wsStatus: "off" }); };
      } catch {
        set({ wsStatus: "error" });
      }
    }
    return () => {
      stateWsRefs = Math.max(0, stateWsRefs - 1);
      if (stateWsRefs === 0 && stateWs) { stateWs.close(); stateWs = null; }
    };
  },
}));

/** 液面层反向旋转角（容器转 θ、液面 −θ 世界水平）。 */
export function liquidRotation(item: BenchItem): number {
  return liquidCounterRotation(item.rotation);
}

/** 填充率。 */
export function itemFill(item: BenchItem): number {
  return fillRatio({ volume_mL: item.volume_mL, tilt_deg: item.rotation }, geometryOf(item));
}

/** 容器本体的完整视觉状态（由求解现象指令派生，无指令=空）。 */
export function visualOf(item: BenchItem) {
  const panel = useLab.getState().panelByContainer[item.instance_id];
  return panel?.phenomena?.length ? transformVisual(panel.phenomena) : null;
}

/** 单帧倾倒积分（纯函数出口，供组件帧循环与测试）。 */
export const pourTick = integratePour;

/** 开发期测试钩子（import.meta.env.DEV，生产构建 tree-shake 掉）：供 e2e 注入求解状态验证现象渲染。 */
if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__stLab = useLab;
}
