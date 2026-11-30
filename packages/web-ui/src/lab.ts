import { create } from "zustand";
import type { PhenomenonDirective, SolutionSpeciation } from "@st/protocol";
import {
  fillRatio, flowRate, integratePour, type VesselGeometry,
} from "./benchPhysics";
import { alphaOver, cssRgba, transformVisual } from "./phenomenaVisual";
import { shapeFor, type VesselShape } from "./scene/profiles";
import { BURNER_GRID_Y } from "./scene/burner";
import { PLACE } from "./scene/world";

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
    // 求解降级时可能没有 pH：此时不能冒充 solved，否则读数面板会对 undefined 调 toFixed
    outcome: spec.outcome ?? (typeof spec.ph === "number" && Number.isFinite(spec.ph) ? "solved" : "unresolved"),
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

export interface ApparatusOption {
  apparatus_id: string;
  names: { zh: string; en: string };
  type: string;
  capacity_mL?: number;
  asset?: string;
  graduations?: number[];
  render?: { height_mm: number; width_mm: number; baseline_frac: number; mouth_frac: number };
  heating?: { power_W: number; kind: string; applicability?: string };
}

/** 台面上一件器材实例（试剂瓶与容器统一，皆为可摆放容器）。 */
export interface BenchItem {
  instance_id: string;
  apparatus_id: string;
  kind: "vessel" | "reagent_bottle" | "heater";
  label: string;
  formula?: string;
  hazard?: boolean;
  /** 底座中心 x（mm，台面左右）。 */
  x_mm: number;
  /** 底座中心 z（mm，台面纵深，+ 朝向观察者）。 */
  z_mm: number;
  /** 倾角（度，正为向右倾倒）。 */
  tilt_deg: number;
  volume_mL: number;
  temperature_K: number;
  contents: Array<{ compound_id: string; concentration_mol_L: number; volume_L: number }>;
  reagent?: ReagentOption;
  power_W?: number;
  lit?: boolean;
}

export type BenchMode = "idle" | "dragging" | "pouring" | "heating";

export interface NearbyAction {
  sourceId: string;
  targetId: string;
  kind: "pour" | "heat";
  /** 场景世界坐标（mm），HUD 浮标定位用。 */
  x_mm: number;
  y_mm: number;
  z_mm: number;
}

export interface DragState {
  instanceId: string;
  /** 指针在台面平面上的落点（mm）。 */
  x_mm: number;
  z_mm: number;
  valid: boolean;
}

export interface LabState {
  reagents: ReagentOption[];
  apparatus: ApparatusOption[];
  rulesetVersion: string;
  catalogLoaded: boolean;
  loadCatalog: () => Promise<void>;

  items: BenchItem[];
  selectedId: string | null;
  hoverId: string | null;
  mode: BenchMode;
  nearby: NearbyAction | null;
  pourSourceId: string | null;
  pourTargetId: string | null;
  drag: DragState | null;
  /** 加热态：热源实例 → 被加热容器实例 */
  heating: { heaterId: string; vesselId: string } | null;

  panelByContainer: Record<string, PanelData>;
  selectedPanel: PanelData | null;
  temperatureHistory: Record<string, Array<{ t: number; T_K: number }>>;
  loading: boolean;
  error: string | null;
  opCount: number;

  placeFromShelf: (kind: "reagent" | "apparatus", id: string, x_mm?: number, z_mm?: number) => string | null;
  startDrag: (instanceId: string) => void;
  dragTo: (x_mm: number, z_mm: number) => void;
  endDrag: () => void;
  select: (instanceId: string | null) => void;
  setHover: (instanceId: string | null) => void;
  /** 重算临近交互锚点（倾倒在两容器之间、点火在热源与容器之间）。 */
  refreshNearby: () => void;
  beginPour: (sourceId: string, targetId: string) => void;
  setPourTilt: (deg: number) => void;
  /** 倾倒帧积分：转移量由托里拆利流速 × 真实 dt 产生（操作产生体积，非预设）。 */
  pourTick: (dtS: number) => void;
  endPour: () => Promise<void>;
  toggleHeat: (heaterId: string, vesselId: string) => Promise<void>;
  tickHeat: (dtS: number) => Promise<void>;
  reportFocus: (containerId: string, focused: boolean) => Promise<void>;
  closeItem: (instanceId: string) => void;
  clearBench: () => void;
  reportOp: (opType: string, detail: Record<string, unknown>) => Promise<void>;

  wsStatus: "off" | "connecting" | "on" | "error";
  connectWs: () => () => void;
}

/** 环境温度 K（25°C，物理层参考态；与 solver 参考态 298.15K 对齐）。 */
export const ENV_TEMPERATURE_K = 298.15;
const DEFAULT_BURNER_POWER_W = 300;

let instanceSeq = 0;
const nextId = (prefix: string) => `${prefix}-${++instanceSeq}`;

/** 器材几何（mm）：来自 apparatus 卡 / 内置标准器型。 */
export function shapeOf(item: BenchItem): VesselShape {
  const ap = useLab.getState().apparatus.find((a) => a.apparatus_id === item.apparatus_id);
  return shapeFor(item.apparatus_id, ap?.capacity_mL);
}

/** 倾角物理用的简化几何（口径来自卡，物理模型不依赖渲染细节）。 */
export function physicsGeometryOf(item: BenchItem): VesselGeometry {
  const shape = shapeOf(item);
  return {
    mouthWidth_mm: shape.mouthRadius_mm * 2,
    height_mm: shape.height_mm,
    capacity_mL: shape.capacity_mL,
  };
}

export function itemFill(item: BenchItem): number {
  return fillRatio({ volume_mL: item.volume_mL, tilt_deg: item.tilt_deg }, physicsGeometryOf(item));
}

/** 器材在台面上的占地矩形（mm，含 4 mm 安全边）。 */
export function footprint(item: BenchItem): { x0: number; x1: number; z0: number; z1: number } {
  if (item.kind === "heater") {
    return { x0: item.x_mm - 48, x1: item.x_mm + 48, z0: item.z_mm - 48, z1: item.z_mm + 48 };
  }
  const shape = shapeOf(item);
  const halfW = shape.width_mm / 2 + 2;
  const halfD = (shape.kind === "box" ? shape.depth_mm : shape.width_mm) / 2 + 2;
  return { x0: item.x_mm - halfW, x1: item.x_mm + halfW, z0: item.z_mm - halfD, z1: item.z_mm + halfD };
}

function overlaps(a: BenchItem, b: BenchItem): boolean {
  const fa = footprint(a);
  const fb = footprint(b);
  return fa.x0 < fb.x1 && fa.x1 > fb.x0 && fa.z0 < fb.z1 && fa.z1 > fb.z0;
}

/** 一个「候选位置」是否与已有器材冲突（不构造假实例，避免几何查错）。 */
function hitsExisting(x: number, z: number, halfW: number, halfD: number, items: BenchItem[], ignoreId?: string): boolean {
  for (const it of items) {
    if (it.instance_id === ignoreId) continue;
    if (it.kind === "heater") continue;
    const f = footprint(it);
    if (x - halfW < f.x1 && x + halfW > f.x0 && z - halfD < f.z1 && z + halfD > f.z0) return true;
  }
  return false;
}

/** 容器支撑面高度：置于点燃/未点燃本生灯正上方时抬到加热网（04 §二.2）。 */
export function supportYOf(item: BenchItem, items: BenchItem[]): number {
  if (item.kind !== "vessel" && item.kind !== "reagent_bottle") return 0;
  const f = footprint(item);
  const burner = items.find((it) => it.kind === "heater"
    && f.x0 < it.x_mm + 36 && f.x1 > it.x_mm - 36
    && f.z0 < it.z_mm + 36 && f.z1 > it.z_mm - 36);
  return burner ? BURNER_GRID_Y : 0;
}

/** 在台面上找一个不重叠空位（mm）；两维栅格扫描，找不到返回 null，绝不叠放。 */
function findFreeSpot(items: BenchItem[], widthMm: number, depthMm: number, z: number): { x_mm: number; z_mm: number } | null {
  const halfW = widthMm / 2 + 4;
  const halfD = depthMm / 2 + 4;
  const stepX = widthMm + 12;
  const stepZ = depthMm + 14;
  const zRows: number[] = [];
  for (let k = 0; k < 6; k++) {
    const zz = z + (k % 2 === 0 ? 1 : -1) * Math.ceil(k / 2) * stepZ;
    if (zz >= PLACE.zMin + halfD && zz <= PLACE.zMax - halfD) zRows.push(zz);
  }
  for (const zz of zRows) {
    for (let x = PLACE.xMin + halfW; x <= PLACE.xMax - halfW; x += stepX) {
      if (!hitsExisting(x, zz, halfW, halfD, items)) return { x_mm: x, z_mm: zz };
    }
  }
  return null;
}

export function detectNearby(a: BenchItem, b: BenchItem, threshold = 150): NearbyAction | null {
  if (a.instance_id === b.instance_id) return null;
  if (a.kind === "heater" || b.kind === "heater") return null;
  const dx = a.x_mm - b.x_mm;
  const dz = a.z_mm - b.z_mm;
  if (Math.hypot(dx, dz) > threshold) return null;
  const aHas = a.volume_mL > 0.2 && a.contents.length > 0;
  const bHas = b.volume_mL > 0.2 && b.contents.length > 0;
  let source: BenchItem, target: BenchItem;
  if (aHas && !bHas) { source = a; target = b; }
  else if (!aHas && bHas) { source = b; target = a; }
  else if (a.kind === "reagent_bottle") { source = a; target = b; }
  else if (b.kind === "reagent_bottle") { source = b; target = a; }
  else { source = a; target = b; }
  return {
    sourceId: source.instance_id, targetId: target.instance_id, kind: "pour",
    x_mm: (a.x_mm + b.x_mm) / 2,
    // 浮标高度随容器高度：固定 120 mm 会压在量筒（250 mm）瓶身上（04 §八 不得遮挡器材）
    y_mm: Math.max(shapeOf(a).height_mm, shapeOf(b).height_mm) + 44,
    z_mm: (a.z_mm + b.z_mm) / 2,
  };
}

/** 加热临近检测：热源 + 容器足够近 → 返回加热操作锚点。 */
export function detectHeatingNearby(items: BenchItem[], threshold = 130): NearbyAction | null {
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i]!, b = items[j]!;
      const heater = a.kind === "heater" ? a : b.kind === "heater" ? b : null;
      const vessel = a.kind !== "heater" ? a : b.kind !== "heater" ? b : null;
      if (!heater || !vessel) continue;
      if (Math.hypot(heater.x_mm - vessel.x_mm, heater.z_mm - vessel.z_mm) > threshold) continue;
      return {
        sourceId: heater.instance_id, targetId: vessel.instance_id, kind: "heat",
        x_mm: (heater.x_mm + vessel.x_mm) / 2,
        y_mm: BURNER_GRID_Y + shapeOf(vessel).height_mm + 30,
        z_mm: (heater.z_mm + vessel.z_mm) / 2,
      };
    }
  }
  return null;
}

function mergeContents(base: BenchItem["contents"], moved: BenchItem["contents"]): BenchItem["contents"] {
  const out = base.map((c) => ({ ...c }));
  for (const m of moved) {
    const found = out.find((c) => c.compound_id === m.compound_id);
    if (found) {
      const n1 = found.concentration_mol_L * found.volume_L;
      const n2 = m.concentration_mol_L * m.volume_L;
      const total = found.volume_L + m.volume_L;
      found.concentration_mol_L = total > 0 ? (n1 + n2) / total : found.concentration_mol_L;
      found.volume_L = total;
    } else {
      out.push({ ...m });
    }
  }
  return out;
}

export function selectedDirectives(panel: PanelData | null): PhenomenonDirective[] {
  return panel?.phenomena ?? [];
}

/** 液体体色（求解派生）；无指令返回 null（无色透明，不虚构）。 */
export function liquidColorOf(item: BenchItem): string | null {
  const panel = useLab.getState().panelByContainer[item.instance_id];
  if (panel?.phenomena?.length) {
    const v = transformVisual(panel.phenomena);
    if (v.liquid && v.liquid[3] > 0.01) {
      const acc = v.overlays.reduce((a, o) => alphaOver(a, o), v.liquid);
      return cssRgba(acc, 0.62);
    }
  }
  return null;
}

export function visualOf(item: BenchItem) {
  const panel = useLab.getState().panelByContainer[item.instance_id];
  return panel?.phenomena?.length ? transformVisual(panel.phenomena) : null;
}

/** WS 单例（StrictMode 双挂载防护）。 */
let stateWs: WebSocket | null = null;
let stateWsRefs = 0;
let reconnectTimer = 0;
let reconnectDelay = 1500;

/** 向已连接的 gateway 订阅容器状态（新放置的容器必须补订，否则收不到后续推送）。 */
function subscribeContainer(id: string): void {
  if (stateWs?.readyState === WebSocket.OPEN) {
    stateWs.send(JSON.stringify({ type: "subscribe", channel: "container_state", container_id: id }));
  }
}

/** 本次倾倒开始前目标容器的体积（mL）：用于记录**实际转移量**而非目标总量。 */
let pourStartVolumeMl = 0;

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

  items: [], selectedId: null, hoverId: null, mode: "idle", nearby: null,
  pourSourceId: null, pourTargetId: null, drag: null, heating: null,
  panelByContainer: {}, selectedPanel: null, temperatureHistory: {}, loading: false, error: null, opCount: 0,
  wsStatus: "off",

  placeFromShelf: (kind, id, xMm, zMm) => {
    const items = get().items;
    let item: BenchItem;
    // 落位：指定坐标若已占用则就近安置；无空位则拒绝（04 §二.2 禁叠放）
    const resolveSpot = (widthMm: number, depthMm: number, fallbackZ: number) => {
      const halfW = widthMm / 2 + 2;
      const halfD = depthMm / 2 + 2;
      if (xMm != null) {
        const want = { x_mm: xMm, z_mm: zMm ?? fallbackZ };
        if (!hitsExisting(want.x_mm, want.z_mm, halfW, halfD, items)) return want;
      }
      return findFreeSpot(items, widthMm, depthMm, zMm ?? fallbackZ);
    };
    if (kind === "reagent") {
      const reagent = get().reagents.find((r) => r.compound_id === id);
      if (!reagent) return null;
      const shape = shapeFor("reagent_bottle");
      const spot = resolveSpot(shape.width_mm, shape.kind === "box" ? shape.depth_mm : shape.width_mm, 60);
      if (!spot) { set({ error: "台面已无空位：先移走或移除器材" }); return null; }
      item = {
        instance_id: nextId("reagent"), apparatus_id: "reagent_bottle", kind: "reagent_bottle",
        label: reagent.label, formula: reagent.formula, hazard: reagent.hazard,
        x_mm: spot.x_mm, z_mm: spot.z_mm, tilt_deg: 0, volume_mL: shape.capacity_mL,
        temperature_K: ENV_TEMPERATURE_K,
        contents: [{ compound_id: reagent.compound_id, concentration_mol_L: reagent.concentration_mol_L, volume_L: shape.capacity_mL / 1000 }],
        reagent,
      };
    } else {
      const ap = get().apparatus.find((a) => a.apparatus_id === id);
      if (!ap) return null;
      const isHeater = ap.type === "burner" || ap.type === "hot_plate";
      const shape = shapeFor(ap.apparatus_id, ap.capacity_mL);
      const size = isHeater ? 96 : shape.width_mm;
      const spot = resolveSpot(size, size, isHeater ? -40 : 60);
      if (!spot) { set({ error: "台面已无空位：先移走或移除器材" }); return null; }
      item = {
        instance_id: nextId(isHeater ? "burner" : "vessel"), apparatus_id: ap.apparatus_id,
        kind: isHeater ? "heater" : "vessel", label: ap.names.zh,
        x_mm: spot.x_mm, z_mm: spot.z_mm, tilt_deg: 0, volume_mL: 0,
        temperature_K: ENV_TEMPERATURE_K, contents: [],
        power_W: isHeater ? (ap.heating?.power_W ?? DEFAULT_BURNER_POWER_W) : undefined,
        lit: isHeater ? false : undefined,
      };
    }
    set({ items: [...items, item], selectedId: item.instance_id, mode: "dragging",
      drag: { instanceId: item.instance_id, x_mm: item.x_mm, z_mm: item.z_mm, valid: true } });
    subscribeContainer(item.instance_id);
    void get().reportOp("place", { target_instance_id: item.instance_id, payload: { position_mm: { x: item.x_mm, z: item.z_mm } } });
    return item.instance_id;
  },

  startDrag: (instanceId) => {
    const item = get().items.find((i) => i.instance_id === instanceId);
    if (!item) return;
    set({ mode: "dragging", selectedId: instanceId, nearby: null,
      drag: { instanceId, x_mm: item.x_mm, z_mm: item.z_mm, valid: true } });
  },

  dragTo: (xMm, zMm) => {
    const { drag, items } = get();
    if (!drag) return;
    const item = items.find((i) => i.instance_id === drag.instanceId);
    if (!item) return;
    const halfW = item.kind === "heater" ? 48 : shapeOf(item).width_mm / 2;
    const x = Math.max(PLACE.xMin + halfW, Math.min(PLACE.xMax - halfW, xMm));
    const z = Math.max(PLACE.zMin + 20, Math.min(PLACE.zMax - 20, zMm));
    const moved = { ...item, x_mm: x, z_mm: z };
    const clash = items.some((it) => {
      if (it.instance_id === item.instance_id) return false;
      const heaterVessel = (item.kind === "heater" && it.kind !== "heater")
        || (item.kind !== "heater" && it.kind === "heater");
      if (heaterVessel) return false; // 容器与本生灯允许上下关系（灯在下、容器在上）
      return overlaps(moved, it);
    });
    if (clash) {
      set({ drag: { ...drag, x_mm: x, z_mm: z, valid: false } });
      return;
    }
    set({
      drag: { ...drag, x_mm: x, z_mm: z, valid: true },
      items: items.map((it) => it.instance_id === item.instance_id ? { ...it, x_mm: x, z_mm: z } : it),
    });
  },

  endDrag: () => set({ mode: "idle", drag: null }),

  select: (instanceId) => set((s) => ({
    selectedId: instanceId,
    selectedPanel: instanceId ? (s.panelByContainer[instanceId] ?? null) : null,
  })),

  setHover: (instanceId) => set({ hoverId: instanceId }),

  refreshNearby: () => {
    const { items, mode, nearby, heating } = get();
    let next: NearbyAction | null = null;
    if (mode === "idle" && !heating) {
      outer: for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
          const a = detectNearby(items[i]!, items[j]!);
          if (a) { next = a; break outer; }
        }
      }
      if (!next) next = detectHeatingNearby(items);
    }
    const same = (!next && !nearby)
      || Boolean(next && nearby && next.kind === nearby.kind
        && next.sourceId === nearby.sourceId && next.targetId === nearby.targetId);
    if (!same) set({ nearby: next });
  },

  beginPour: (sourceId, targetId) => {
    const target = get().items.find((i) => i.instance_id === targetId);
    pourStartVolumeMl = target?.volume_mL ?? 0;
    set({
      mode: "pouring", pourSourceId: sourceId, pourTargetId: targetId,
      nearby: null, selectedId: sourceId, error: null,
    });
  },

  setPourTilt: (deg) => {
    const { pourSourceId, items } = get();
    if (!pourSourceId) return;
    set({ items: items.map((it) => it.instance_id === pourSourceId ? { ...it, tilt_deg: deg } : it) });
  },

  pourTick: (dtS) => {
    const { pourSourceId, pourTargetId, items } = get();
    if (!pourSourceId || !pourTargetId) return;
    const src = items.find((i) => i.instance_id === pourSourceId);
    const dst = items.find((i) => i.instance_id === pourTargetId);
    if (!src || !dst || src.contents.length === 0 || src.volume_mL <= 0) return;
    const dstCapacity = dst.kind === "heater" ? 0 : shapeOf(dst).capacity_mL;
    const room = Math.max(0, dstCapacity - dst.volume_mL);
    if (room <= 0.01) {
      if (get().error !== "目标容器已满") set({ error: "目标容器已满：无法继续倒入" });
      return;
    }
    const flow = integratePour({ volume_mL: src.volume_mL, tilt_deg: src.tilt_deg }, physicsGeometryOf(src), dtS);
    // 体积守恒：转移量同时受流速、源余量、目标剩余容量三者约束。
    // 只对 volume 做 min(capacity) 而 contents 全量合并，会让「体积」与「组成」脱钩
    // （物质凭空消失/凭空浓缩），这是状态自洽的硬约束。
    const transferred = Math.min(flow.transferred_mL, src.volume_mL, room);
    if (transferred <= 1e-4) return;
    const ratio = transferred / src.volume_mL;
    const moved = src.contents.map((c) => ({ ...c, volume_L: c.volume_L * ratio }));
    const remaining = src.contents.map((c) => ({ ...c, volume_L: c.volume_L * (1 - ratio) }));
    const srcVolume = Math.max(0, src.volume_mL - transferred);
    set({
      items: items.map((it) => {
        if (it.instance_id === src.instance_id) {
          return { ...it, volume_mL: srcVolume, contents: srcVolume > 1e-3 ? remaining : [] };
        }
        if (it.instance_id === dst.instance_id) {
          return { ...it, volume_mL: it.volume_mL + transferred, contents: mergeContents(it.contents, moved) };
        }
        return it;
      }),
      error: null,
    });
  },

  endPour: async () => {
    const { pourSourceId, pourTargetId, items } = get();
    set({
      mode: "idle", pourSourceId: null, pourTargetId: null,
      items: items.map((it) => (it.tilt_deg ? { ...it, tilt_deg: 0 } : it)),
    });
    if (!pourSourceId || !pourTargetId) return;
    const target = get().items.find((i) => i.instance_id === pourTargetId);
    if (!target || target.contents.length === 0) return;
    const transferredMl = Math.max(0, target.volume_mL - pourStartVolumeMl);
    await solveContainer(pourTargetId);
    set({ selectedId: pourTargetId });
    await get().reportOp("pour", {
      source_instance_id: pourSourceId, target_instance_id: pourTargetId,
      // 记录实际转移量（目标当前体积 − 倾倒前体积），不是目标总量
      payload: { transferred_volume_L: transferredMl / 1000 },
    });
  },

  toggleHeat: async (heaterId, vesselId) => {
    const cur = get().heating;
    if (cur && cur.heaterId === heaterId && cur.vesselId === vesselId) {
      set((s) => ({
        heating: null, mode: "idle",
        items: s.items.map((it) => it.instance_id === heaterId ? { ...it, lit: false } : it),
      }));
      await get().reportOp("extinguish", { source_instance_id: heaterId, target_instance_id: vesselId });
      return;
    }
    set((s) => ({
      heating: { heaterId, vesselId }, mode: "heating", nearby: null, selectedId: vesselId,
      items: s.items.map((it) => it.instance_id === heaterId ? { ...it, lit: true } : it),
    }));
    await get().reportFocus(vesselId, true);
    await get().reportOp("ignite", {
      source_instance_id: heaterId, target_instance_id: vesselId,
      payload: { power_W: get().items.find((i) => i.instance_id === heaterId)?.power_W ?? 0 },
    });
  },

  tickHeat: async (dtS) => {
    const h = get().heating;
    if (!h || dtS <= 0) return;
    const heater = get().items.find((i) => i.instance_id === h.heaterId);
    const vessel = get().items.find((i) => i.instance_id === h.vesselId);
    if (!heater?.lit || !vessel || vessel.contents.length === 0) return;
    try {
      // 受热面积由容器几何派生（底面积 ∩ 加热网面积），不写死：
      // 烧杯 78 mm 外径 ≈ 4071 mm²；早期硬编码 0.01 m² 使升温速率虚高一倍以上。
      const shape = shapeOf(vessel);
      const baseR = shape.kind === "box" ? shape.width_mm / 2 - shape.wall_mm : shape.width_mm / 2 - 1.5;
      const contactMm2 = Math.min(Math.PI * baseR * baseR, Math.PI * 36 * 36);
      const res = await fetch("/api/v1/bench/thermal", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          container_id: vessel.instance_id, substances: vessel.contents,
          temperature_K: vessel.temperature_K, power_W: heater.power_W ?? 0,
          dt_s: dtS, exposed_area_m2: contactMm2 * 1e-6, env_temperature_K: ENV_TEMPERATURE_K,
          // 标准大气压（760 mmHg）；站点/海拔气压接入后改为运行时输入
          pressure_mmHg: 760, timestamp_ms: Date.now(),
        }),
        // 客户端超时兜底：网关 10 s 会断，但浏览器不设上限时若服务端卡死，
        // 定时器会一直挂着 inflight，加热永久停摆且没有任何提示。
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) throw new Error(`热演化 HTTP ${res.status}`);
      const d = await res.json() as {
        temperature_K: number; volume_mL: number; boiling: boolean; boiling_point_C: number;
        concentrated_substances: BenchItem["contents"];
        speciation: SolutionSpeciation; directives: PhenomenonDirective[];
      };
      // 契约守卫：网关在并发/缓存竞态下曾把「上一次操作结算」当成热演化结果返回，
      // 缺少 temperature_K / volume_mL 时若照单写入 store，会让温度变成 undefined
      // 并让渲染层 toFixed 抛错。宁可报错可见，也不污染状态。
      if (!Number.isFinite(d.temperature_K) || !Number.isFinite(d.volume_mL)) {
        throw new Error("热演化返回缺少 temperature_K / volume_mL");
      }
      const panel = fromSpeciation(d.speciation);
      panel.phenomena = d.directives;
      set((s) => {
        const hist = s.temperatureHistory[h.vesselId] ?? [];
        const nextHist = [...hist, { t: Date.now(), T_K: d.temperature_K }].slice(-120);
        return {
          items: s.items.map((it) => it.instance_id === h.vesselId
            ? { ...it, temperature_K: d.temperature_K, volume_mL: d.volume_mL,
              contents: Array.isArray(d.concentrated_substances) ? d.concentrated_substances : it.contents }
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

  closeItem: (instanceId) => set((s) => {
    const { [instanceId]: _panel, ...panelByContainer } = s.panelByContainer;
    const { [instanceId]: _hist, ...temperatureHistory } = s.temperatureHistory;
    return {
      items: s.items.filter((i) => i.instance_id !== instanceId),
      nearby: null,
      panelByContainer,
      temperatureHistory,
      selectedId: s.selectedId === instanceId ? null : s.selectedId,
      selectedPanel: s.selectedId === instanceId ? null : s.selectedPanel,
      heating: s.heating?.heaterId === instanceId || s.heating?.vesselId === instanceId ? null : s.heating,
      mode: s.heating?.heaterId === instanceId || s.heating?.vesselId === instanceId ? "idle" : s.mode,
      pourSourceId: s.pourSourceId === instanceId ? null : s.pourSourceId,
      pourTargetId: s.pourTargetId === instanceId ? null : s.pourTargetId,
    };
  }),

  clearBench: () => {
    pourStartVolumeMl = 0;
    set({
      items: [], panelByContainer: {}, selectedPanel: null, temperatureHistory: {},
      nearby: null, error: null, heating: null, mode: "idle", drag: null,
      pourSourceId: null, pourTargetId: null, selectedId: null,
    });
  },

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
    openStateSocket();
    return () => {
      stateWsRefs = Math.max(0, stateWsRefs - 1);
      if (stateWsRefs === 0) {
        window.clearTimeout(reconnectTimer);
        if (stateWs) { stateWs.close(); stateWs = null; }
      }
    };
  },
}));

/**
 * 建立容器状态 WS（含断线退避重连）。
 * 断线不重连会让「求解器已推演、界面停在旧读数」且无任何提示——这是一个静默失效。
 */
function openStateSocket(): void {
  if (stateWs) return;
  const proto = location.protocol === "https:" ? "wss" : "ws";
  try {
    const socket = new WebSocket(`${proto}://${location.host}/ws`);
    stateWs = socket;
    socket.onopen = () => {
      reconnectDelay = 1500;
      for (const it of useLab.getState().items) {
        socket.send(JSON.stringify({ type: "subscribe", channel: "container_state", container_id: it.instance_id }));
      }
      useLab.setState({ wsStatus: "on" });
    };
    socket.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          type?: string; container_id?: string; speciation?: SolutionSpeciation; directives?: PhenomenonDirective[];
        };
        if (msg.type === "container_state" && msg.container_id && msg.speciation) {
          const panel = fromSpeciation(msg.speciation);
          panel.phenomena = msg.directives ?? [];
          useLab.setState((s) => ({
            panelByContainer: { ...s.panelByContainer, [msg.container_id!]: panel },
            selectedPanel: s.selectedId === msg.container_id ? panel : s.selectedPanel,
          }));
        }
      } catch { /* 忽略心跳/回显 */ }
    };
    socket.onerror = () => useLab.setState({ wsStatus: "error" });
    socket.onclose = () => {
      stateWs = null;
      useLab.setState({ wsStatus: "off" });
      if (stateWsRefs > 0) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = window.setTimeout(openStateSocket, reconnectDelay);
        reconnectDelay = Math.min(10000, reconnectDelay * 1.6);
      }
    };
  } catch {
    useLab.setState({ wsStatus: "error" });
  }
}

/** 求解一个容器（倾倒结束/操作后调用）：只认 gateway，数值零加工。 */
export async function solveContainer(containerId: string): Promise<void> {
  const target = useLab.getState().items.find((i) => i.instance_id === containerId);
  if (!target || target.contents.length === 0) return;
  useLab.setState({ loading: true, error: null });
  try {
    const res = await fetch("/api/v1/bench/container-state", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        container_id: containerId, substances: target.contents,
        addition_order: "acid_into_water",
      }),
    });
    if (!res.ok) throw new Error(`求解 HTTP ${res.status}`);
    const state = await res.json() as { speciation: SolutionSpeciation; directives: PhenomenonDirective[] };
    const panel = fromSpeciation(state.speciation);
    panel.phenomena = state.directives;
    useLab.setState((s) => ({
      panelByContainer: { ...s.panelByContainer, [containerId]: panel },
      selectedPanel: s.selectedId === containerId ? panel : s.selectedPanel,
      loading: false,
    }));
  } catch (err) {
    useLab.setState({ error: err instanceof Error ? err.message : "求解失败", loading: false });
  }
}

/** 当前流速（mL/s）：供水流柱视觉与 HUD 溯源。 */
export function currentFlow(item: BenchItem): number {
  return flowRate({ volume_mL: item.volume_mL, tilt_deg: item.tilt_deg }, physicsGeometryOf(item));
}

/** 开发期测试钩子（仅 DEV，生产构建 tree-shake）：供视觉基线脚本读取台面状态，不注入任何数值。 */
if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__stLab = useLab;
}
