/**
 * world.ts — 2.5D 实验台的世界标尺（spec-013 / 04 §一）
 *
 * 单一标尺：1 world unit = 1 mm。台面上表面中心 = 原点；x 向右、y 向上、z 朝观察者。
 * 一切尺寸来自 04 §二 与 apparatus 卡，禁止 px 硬编码（04 §十一.12）。
 */
import { Vector3 } from "three";

/** 台面上表面 y（器材底部基线）。 */
export const BENCH_TOP_Y = 0;

export const BENCH = {
  top: { width: 1600, thickness: 30, depth: 700 },
  /** 柜体：上抽屉 160 + 柜门 640 + 踢脚 40 = 840（见 04 §二）。 */
  cabinet: {
    height: 840,
    depth: 650,
    groups: 4,
    groupWidth: 380,
    gap: 20,
    drawer: 160,
    door: 640,
    toe: 40,
    /** 柜体前沿相对台面前沿的后退量（台面出挑）。 */
    frontInset: 40,
  },
  upright: { height: 790, section: 24, inset: 50, z: -244 },
  // 常用架（04 §二/§3.2）：两层 280 深隔板，2 排 × 3 格；顶板抬到 +750 给上排留净空。
  shelf: {
    width: 1500,
    thickness: 15,
    depth: 280,
    lowerY: 360,
    upperY: 600,
    topY: 750,
  },
  back: { width: 1600, height: 780, thickness: 10, z: -348 },
  /** 台面板前沿倒角。 */
  topBevel: 2,
} as const;

/** 可放置范围（mm）：04 §二.3。 */
export const PLACE = {
  xMin: -760,
  xMax: 760,
  zMin: -300,
  zMax: 300,
} as const;

/** 相机：正交、俯角 7°（用户 2026-11-30 裁决）、可缩放 0.6–2.5、平移限界。 */
export const VIEW = {
  /** 正交视口高度（mm）；宽度随视口比例，基准 1800×1200。 */
  height: 1200,
  baselineWidth: 1800,
  elevationDeg: 7,
  center: new Vector3(0, 96, 0),
  distance: 7000,
  zoomMin: 0.6,
  zoomMax: 2.5,
  panX: 150,
  panY: 250,
  near: 1,
  far: 20000,
} as const;

/** 平移限界用的场景包围范围（mm）：台面左右沿 + 货架顶到柜体中段。 */
export const SCENE_EXTENT = {
  halfX: 840,
  topY: 800,
  bottomY: -320,
} as const;

/** 常用架两层的高度（瓶底落点）。 */
export const SHELF_LOWER_Y = BENCH.shelf.lowerY;
export const SHELF_UPPER_Y = BENCH.shelf.upperY;

/**
 * 常用架 6 个格心（2 排 × 3 列，04 §3.2）。
 * 列距 500、排距 240；瓶外径 60，任意两瓶净距 ≥ 60 mm。
 */
export const FAVORITE_SLOTS = [
  { x: -500, y: BENCH.shelf.lowerY, label: "01" },
  { x: 0, y: BENCH.shelf.lowerY, label: "02" },
  { x: 500, y: BENCH.shelf.lowerY, label: "03" },
  { x: -500, y: BENCH.shelf.upperY, label: "04" },
  { x: 0, y: BENCH.shelf.upperY, label: "05" },
  { x: 500, y: BENCH.shelf.upperY, label: "06" },
] as const;

/** 试剂分类（分格实物柜）：与 ruleset 试剂标签对应，无对应物质的分格诚实留空。 */
export const REAGENT_CATEGORIES = [
  { key: "acid", label: "酸", width: 380 },
  { key: "base", label: "碱", width: 300 },
  { key: "salt", label: "盐", width: 240 },
  { key: "indicator", label: "指示剂", width: 320 },
  { key: "solvent", label: "溶剂", width: 240 },
] as const;

export type ReagentCategoryKey = (typeof REAGENT_CATEGORIES)[number]["key"];

/** 由物化 ruleset 的试剂条目推断分类（按物质族与用途，非按颜色）。 */
export function categoryOfReagent(compoundId: string): ReagentCategoryKey {
  const id = compoundId.toLowerCase();
  if (id === "water" || id.includes("ethanol") || id.includes("acetone")) return "solvent";
  if (id.includes("phenolphthalein") || id.includes("methyl_orange") || id.includes("indicator")) return "indicator";
  if (id.startsWith("naoh") || id.startsWith("koh") || id.includes("ammonia") || id.includes("hydroxide")) return "base";
  if (id.includes("chloride") || id.includes("sulfate") || id.includes("nitrate") || id.includes("carbonate")) {
    // 钠/钾盐溶液归盐格；酸碱本身已在上面分流
    if (!id.startsWith("hcl") && !id.startsWith("hno3") && !id.startsWith("h2so4")) return "salt";
  }
  if (id.startsWith("hcl") || id.startsWith("hno3") || id.startsWith("h2so4") || id.includes("acid")) return "acid";
  return "salt";
}

/** 世界坐标 → 台面平面上的 (x, z) 供命中/放置使用。 */
export interface BenchPoint {
  x_mm: number;
  z_mm: number;
}
