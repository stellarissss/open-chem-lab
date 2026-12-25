/**
 * factory.ts — 器材对象的唯一创建入口（04 §六缩略图同源）
 *
 * 主场景与离屏缩略图共用本工厂：同一张器材卡、同一套几何与 PBR 材质，
 * 因此柜中缩略图与台面实物不存在风格漂移。
 */
import { RIG_TYPES, TOOL_TYPES, bathLiquidColorOf, useLab } from "../lab";
import type { ToolBase, ToolCard } from "./tools";
import { ApparatusObject, isApparatusType, type ApparatusCard } from "./apparatus";
import {
  BalanceObject, DropperObject, JarObject, MagnifierObject,
  PhMeterObject, RodObject, SpatulaObject, SplintObject, ThermometerObject,
} from "./tools";
import { shapeFor } from "./profiles";

export function apparatusCardOf(apparatusId: string): ApparatusCard | null {
  const ap = useLab.getState().apparatus.find((a) => a.apparatus_id === apparatusId);
  if (!ap) return null;
  return {
    type: ap.type,
    width_mm: ap.render?.width_mm,
    height_mm: ap.render?.height_mm,
    capacity_mL: ap.capacity_mL,
    wall_thickness_mm: ap.physics?.wall_thickness_mm,
    empty_mass_g: ap.physics?.empty_mass_g,
    port_kinds: ap.physics?.port_kinds,
    stopper_bottom_mm: ap.physics?.stopper_bottom_mm,
    stopper_height_mm: ap.physics?.stopper_height_mm,
    stopper_holes: ap.physics?.stopper_holes,
    neck_inner_mm: ap.physics?.neck_inner_mm,
    tube_length_mm: ap.physics?.tube_length_mm,
    tube_inner_mm: ap.physics?.tube_inner_mm,
    filter_pore_um: ap.physics?.filter_pore_um,
    filter_area_mm2: ap.physics?.filter_area_mm2,
    cloth_area_mm2: ap.physics?.cloth_area_mm2,
    stopper_hold_kPa: ap.physics?.stopper_hold_kPa,
    bath_medium: ap.physics?.bath_medium,
    bath_color: ap.physics?.bath_medium ? bathLiquidColorOf(String(ap.physics.bath_medium)) : undefined,
    liquid_top_frac: (ap.render as { liquid_top_frac?: number } | undefined)?.liquid_top_frac,
  };
}

function toolCardOf(apparatusId: string): ToolCard | undefined {
  const ap = useLab.getState().apparatus.find((a) => a.apparatus_id === apparatusId);
  if (!ap) return undefined;
  return {
    width_mm: ap.render?.width_mm,
    height_mm: ap.render?.height_mm,
    wall_thickness_mm: ap.physics?.wall_thickness_mm,
    resolution_g: ap.physics?.resolution_g,
    capacity_g: ap.physics?.capacity_g,
    pan_height_mm: ap.physics?.pan_height_mm,
    capacity_mL: ap.capacity_mL,
    spoon_volume_mL: ap.physics?.spoon_volume_mL,
    tip_outer_mm: ap.physics?.tip_outer_mm,
    response_tau_s: ap.physics?.response_tau_s,
  };
}

export function createToolObject(apparatusId: string, id: string): ToolBase | null {
  const ap = useLab.getState().apparatus.find((a) => a.apparatus_id === apparatusId);
  // 与主场景 placeFromShelf 严格同一判据：只有 TOOL/RIG 类走 ApparatusObject，
  // 其余（含坩埚等需盛装固相的容器）走 VesselObject，保证缩略图与实物同源。
  if (isApparatusType(ap?.type) && (TOOL_TYPES.has(ap?.type ?? "") || RIG_TYPES.has(ap?.type ?? ""))) {
    const card = apparatusCardOf(apparatusId);
    return card ? new ApparatusObject(id, apparatusId, card) : null;
  }
  const card = toolCardOf(apparatusId);
  switch (apparatusId) {
    case "electronic_balance": return new BalanceObject(id, card);
    case "spatula": return new SpatulaObject(id, card);
    case "stirring_rod": return new RodObject(id, card);
    case "digital_thermometer": return new ThermometerObject(id, card);
    case "ph_meter_pen": return new PhMeterObject(id, card);
    case "dropper": return new DropperObject(id, card);
    case "wooden_splint": return new SplintObject(id, card);
    case "magnifier_50mm": return new MagnifierObject(id, card);
    case "reagent_jar": return new JarObject(id, card, shapeFor("reagent_jar", 250));
    default: return null;
  }
}

