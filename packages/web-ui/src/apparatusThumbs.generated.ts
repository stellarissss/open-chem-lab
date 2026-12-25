/**
 * apparatusThumbs.generated.ts — 由 tools/sync-apparatus-thumbs.mjs 生成，勿手改。
 *
 * 只列**确实有图**的器材 id：没有图的件在抽屉里退化为首字方章，
 * 而不是显示一个 404 的空框（空框看起来像加载失败，不像「这件没画图」）。
 */
export const APPARATUS_THUMB_IDS: readonly string[] = [
  "analytical_balance",
  "beaker_250ml",
  "bunsen_burner",
  "clay_triangle",
  "cleaning_cloth",
  "cross_clamp",
  "crucible",
  "crucible_tongs",
  "crystallizing_dish_90mm",
  "desiccator",
  "digital_thermometer",
  "dropper",
  "electronic_balance",
  "evaporating_dish_90mm",
  "filter_paper_90mm",
  "flask_250ml",
  "funnel_60mm",
  "gas_jar_250ml",
  "glass_plate_80mm",
  "glass_tube_bent",
  "glass_tube_delivery",
  "glass_tube_straight",
  "graduated_cylinder_100ml",
  "ice_bath",
  "iron_ring",
  "magnifier_50mm",
  "muffle_furnace",
  "oil_bath",
  "ph_meter_pen",
  "pneumatic_trough",
  "reagent_bottle",
  "reagent_jar",
  "retort_stand",
  "rubber_stopper_19_26",
  "rubber_stopper_24_29",
  "rubber_tubing",
  "sand_bath",
  "soap_bottle",
  "spatula",
  "stirring_rod",
  "tripod_stand",
  "watch_glass_90mm",
  "water_bath",
  "wire_gauze",
  "wooden_splint"
];

const SET: ReadonlySet<string> = new Set(APPARATUS_THUMB_IDS);

export function apparatusThumbOf(apparatusId: string): string | null {
  return SET.has(apparatusId) ? `/apparatus/${apparatusId}.svg` : null;
}
