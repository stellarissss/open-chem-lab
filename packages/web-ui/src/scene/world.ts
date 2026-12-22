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
  // 上排 600 → 540（P2-6 取景返修）：默认视口（1600×1000、正交高 1200、俯角 7°）上沿在
  // 隔板深度处只到 y ≈ 662 mm，600 + 瓶高 110 的顶排瓶顶会落到 HUD 顶部条（46 px）后面。
  // 上排降到 540 后，φ60 × 101（含塞）的标准试剂瓶完整落在 HUD 之下（顶 y=641 → 屏 61 px），
  // 排距 180 仍 ≥ 04 §3.2 的 120 mm 最小格心间距；下排 360 不动（材质门禁探针在 (0,360,−180)）。
  shelf: {
    width: 1500,
    thickness: 15,
    depth: 280,
    lowerY: 360,
    upperY: 540,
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
  /**
   * 中心 y：96 → 140（P2-6 取景返修）。
   * 04 §一 的三条构图基线在 1200 mm 视口里数学互斥（台面 42 % / 柜体露出 430 /
   * 架顶 +750），按下式取折中：
   *   瓶顶屏幕上沿 y_px = 500 − (cos7·(upperY+h) + sin7·244 − cos7·centerY)·(1000/1200)
   * 要瓶顶 ≥ 46 px（HUD 顶部条）+ 余量，且中心再往下就会被 material.mjs 的柜体探针
   * (0,−380,41) 撞上底部居中拉手（y ≥ 936 px 起有拉手与其投影）→ centerY ≤ 143。
   * 取 140：瓶顶 59 px、柜体露出 389 mm、台面 38 %、常用架顶板 ≈ 视口上沿。
   */
  center: new Vector3(0, 140, 0),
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
 * 列距 500、排距 180；瓶外径 60，任意两瓶净距 ≥ 60 mm（横向净距 440、纵向由排距保证）。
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

/** 由物化 ruleset 的试剂条目推断分类（优先读事实字段 solvent，缺省按物质族与用途，不按颜色）。 */
export function categoryOfReagent(
  input: string | { compound_id: string; solvent?: boolean },
): ReagentCategoryKey {
  const id = (typeof input === "string" ? input : input.compound_id).toLowerCase();
  if (typeof input !== "string" && input.solvent === true) return "solvent";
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
