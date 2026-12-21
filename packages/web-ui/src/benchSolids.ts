/**
 * benchSolids.ts — 溶液 + 未溶固体的内容模型（spec-010 地基）
 *
 * 为什么单独一层：008 的容器内容只有「已溶溶液」，装不下「加了 2 g，只溶了 1.2 g」。
 * 称量的本质就是两栏之间的搬运，所以内容模型扩成 contents（已溶）+ solids（未溶），
 * 质量与体积都由这两栏算出来——不新增任何独立计数器，避免第二个真理源。
 *
 * 口径（见 docs/decisions/measurement.md）：
 * - 体积 = 溶液体积。溶解时 ΔV = Δm / ρ_crystal（晶体真密度，表观体积近似，
 *   实际偏摩尔体积略小，误差 ≤3%，已实测标注）。**不写死 1.0**——NaCl 溶解后液面确实会涨。
 * - 每条 contents 携带 (n_i = c_i·V_i, V_i) 且 **Σ V_i = 溶液总体积**：求解器按 Σ volume_L
 *   归一，写成「每条都是总体积」会让总溶剂体积翻 N 倍、浓度静默稀释。
 * - 溶质摩尔守恒：溶解只搬运 mol，不创造不消灭；析出同理反向。
 * - 水用 `water` 条目表达其体积份额，质量 = V_water × ρ_water（事实层 1.0 g/mL）。
 *   溶解度按「每 100 g 水」判定，所以水量必须是显式的、可算的，且不随溶质体积上涨。
 */
import {
  dissolutionEnthalpyKJPerMol, dissolutionStepG, massTransfer, solubilityAt,
  STIR_SLIP_RATIO, type SolubilityPoint,
} from "./benchPhysics";
import { liquidusTempK, type PhaseDiagram } from "./phaseDiagram";

/** 固体物质的物理参数（来自 compound 卡，gateway catalog 下发）。 */
export interface SolidSpec {
  compound_id: string;
  label: string;
  formula: string;
  /** 固体外观色（表现层） */
  color: string;
  molar_mass_g_mol: number;
  bulk_density_g_ml: number;
  crystal_density_g_ml: number;
  d32_mm: number;
  diffusivity_m2_s: number;
  angle_of_repose_deg: number;
  solubility_curve: SolubilityPoint[];
  hazard: boolean;
  /** 结晶水数 n（016）：溶解时结晶水进母液、结晶时从母液带走 */
  hydrate_waters?: number;
  /** 溶解度曲线口径（016）：缺省 anhydrous_per_100g_water */
  solubility_basis?: "anhydrous_per_100g_water" | "hydrate_per_100g_water";
  /** 成核参数（016）：界面能、介稳阈值与诱导期标定，来自卡上的 derived 或 measured */
  nucleation?: NucleationSpec | null;
  /** 熔化/相变（016）：水合物在自身结晶水中熔化的相图身份 */
  melting?: MeltingSpec | null;
  /** 二元相图（016 返修）：引擎只读它，不在代码里写物质特判 */
  phase_diagram?: PhaseDiagram | null;
  /** 晶体习性（016 表现层）：长出来的晶体按此形状渲染 */
  habit?: string;
}

/** 成核参数（`compound.properties.nucleation`）。 */
export interface NucleationSpec {
  sigma_star: number;
  gamma_mJ_m2: number;
  induction_ref_s: number;
  level: "measured" | "derived" | "estimated";
  sigma_star_homogeneous?: number;
}

/** 熔化/相变（`compound.properties.melting`）。 */
export interface MeltingSpec {
  type: "congruent" | "incongruent";
  melting_temp_K: number;
  enthalpy_J_per_g: number;
  homogeneous_temp_K?: number;
  peritectic_composition_wt?: number;
  /** 熔体可达到的最大过冷度 K（实测值；把 ΔT 映射成无量纲驱动力） */
  max_supercooling_K?: number;
  /** 引擎是否建模熔化：false = 只登记热化学事实（无水盐熔体属非水体系，本片不建模） */
  modeled?: boolean;
}

/** 水的摩尔质量 g/mol（结晶水计量用）。 */
export const WATER_MOLAR_MASS_G_MOL = 18.0153;

/** 无水物摩尔质量 g/mol：水合物卡由 M_hyd − n·M_H2O 导出（不查表）。 */
export function molarMassAnhydrous(spec: Pick<SolidSpec, "molar_mass_g_mol" | "hydrate_waters">): number {
  const n = spec.hydrate_waters ?? 0;
  const m = spec.molar_mass_g_mol;
  return n > 0 ? Math.max(1e-6, m - n * WATER_MOLAR_MASS_G_MOL) : m;
}

/** 结晶水在固体质量中的分数（无水物为 0）。 */
export function hydrateWaterFraction(spec: Pick<SolidSpec, "molar_mass_g_mol" | "hydrate_waters">): number {
  const n = spec.hydrate_waters ?? 0;
  if (n <= 0) return 0;
  return (n * WATER_MOLAR_MASS_G_MOL) / spec.molar_mass_g_mol;
}

/**
 * 把曲线值统一到「g 无水物 / 100 g 水」。
 *
 * 库里契约是没水物口径（D-010-08），但允许卡上显式声明 `hydrate_per_100g_water`
 * （某些手册按水合物计）。换算只在这里做一次，避免每个调用点各写一遍而漏掉某一处。
 */
export function solubilityAnhydrousPer100g(
  gPer100g: number, spec: Pick<SolidSpec, "molar_mass_g_mol" | "hydrate_waters" | "solubility_basis">,
): number {
  if (spec.solubility_basis !== "hydrate_per_100g_water") return gPer100g;
  const anhy = molarMassAnhydrous(spec);
  return (gPer100g * anhy) / spec.molar_mass_g_mol;
}

/** 给定温度下的饱和浓度（g 无水物 / 100 g 水）。 */
export function saturationAnhydrousPer100g(spec: SolidSpec, temperatureK: number): number {
  if (!spec.solubility_curve?.length) return Number.POSITIVE_INFINITY;
  return solubilityAnhydrousPer100g(solubilityAt(spec.solubility_curve, temperatureK), spec);
}

export interface ContentsEntry {
  compound_id: string;
  concentration_mol_L: number;
  volume_L: number;
  /** 液相身份（018）：organic 相不进水相求解；缺省 aqueous。倒入不相溶液体时由物质卡派生。 */
  phase?: "aqueous" | "organic";
}

export interface SolidEntry {
  compound_id: string;
  mass_g: number;
  d32_mm: number;
  /** 固相来源（016）：reagent=投料粉末，crystal=从溶液长出来的晶体 */
  origin?: "reagent" | "crystal";
  /** 晶粒中位粒径 mm（origin=crystal 时由生长模型给出） */
  d50_mm?: number;
  /**
   * 该固相在本温度下不再熔化（016）：不一致熔化沉出的**无水盐**，其熔点远高于
   * 水合物（无水醋酸钠 324 ℃ vs 三水合物 58 ℃）。不标这一位，沉出的残盐会被
   * 当成水合物反复「熔化—再析出」，形成假的无限循环。
   */
  no_melt?: boolean;
  /** 该固相是**无水盐**（016）：溶解时不释放结晶水（与水合物是两种固相） */
  anhydrous?: boolean;
}

/** 参与质量/体积计算的最小容器接口（不依赖 zustand store）。 */
export interface SolidContainer {
  volume_mL: number;
  temperature_K: number;
  contents: ContentsEntry[];
  solids: SolidEntry[];
  /** 最近一次求解出口的溶液密度 g/mL（缺省按纯水 1.0，事实层值） */
  solution_density_g_ml?: number;
}

export const WATER_DENSITY_G_ML = 1.0;

/** 水的体积份额 L（无 water 条目时为 0：不能假设「有液体就有水」）。 */
export function waterVolumeL(contents: readonly ContentsEntry[]): number {
  return contents
    .filter((c) => c.compound_id === "water")
    .reduce((sum, c) => sum + c.volume_L, 0);
}

/**
 * 溶质的**表观体积** L：溶解后它从溶液里"排开"的体积。
 *
 * 固体用晶体真密度（与 `dissolveStep` 里 ΔV=Δm/ρ_crystal 同一口径，误差 ≤3%）；
 * 溶液态溶质（HCl/NaOH 等以浓度定义的试剂）没有晶体密度，按 1 g/mL 近似——
 * 0.1 M HCl 的溶质质量 0.91 g，用 1.0 与用 1.2 的差别是 0.15 mL，对 250 mL 无感。
 * 这一步的意义不是"精确的偏摩尔体积"，而是让**水量与溶液体积脱钩**：
 * 250 mL 0.1 M HCl 里有 249.1 g 水，这个数决定溶解度分母与天平载荷。
 */
export function soluteApparentVolumeL(
  contents: readonly ContentsEntry[], specs: Record<string, SolidSpec>,
): number {
  let v = 0;
  for (const c of contents) {
    if (c.compound_id === "water") continue;
    const spec = specs[c.compound_id];
    if (!spec) continue;
    // 016：水合物按**无水物**质量计表观体积——结晶水已经作为溶剂记在水量里，
    // 这里再按水合物摩尔质量算，会把同一份水同时记成「溶质体积」和「水质量」。
    const mass = c.concentration_mol_L * c.volume_L * molarMassAnhydrous(spec);
    v += mass / Math.max(1e-6, spec.crystal_density_g_ml) / 1000;
  }
  return v;
}

/**
 * 溶剂（水）质量 g：溶解度「每 100 g 水」判定的分母，也是天平载荷的守恒项。
 *
 * 口径 = **溶液体积 − 溶质表观体积**，不是「water 条目的体积」。
 * 原因：以浓度定义的试剂溶液（试剂瓶里的 0.1 M HCl）没有 water 条目，
 * 只有「0.25 L 溶液」；若按条目算水质量会得 0，天平把一整瓶酸读成 0 g。
 * 而按体积差算，同一套公式对「自己倒的水」与「倒进来的酸」给出一致的水量
 * （100 mL 水 + 250 mL 酸 → 349.1 g 水），溶解度与质量两条链才对得上。
 */
export function waterMassG(
  contents: readonly ContentsEntry[], specs: Record<string, SolidSpec> = {},
): number {
  const totalL = contents.reduce((sum, c) => sum + c.volume_L, 0);
  return Math.max(0, (totalL - soluteApparentVolumeL(contents, specs)) * 1000 * WATER_DENSITY_G_ML);
}

/** 某溶质的摩尔数 mol（= 浓度 × 体积）。 */
export function molesOf(contents: readonly ContentsEntry[], compoundId: string): number {
  return contents
    .filter((c) => c.compound_id === compoundId)
    .reduce((sum, c) => sum + c.concentration_mol_L * c.volume_L, 0);
}

/** 已溶溶质质量 g。 */
export function soluteMassG(contents: readonly ContentsEntry[], specs: Record<string, SolidSpec>): number {
  let m = 0;
  for (const c of contents) {
    if (c.compound_id === "water") continue;
    const spec = specs[c.compound_id];
    if (!spec) continue;
    // 同 soluteApparentVolumeL：水合物只把无水物计入溶质，结晶水计入水量
    m += c.concentration_mol_L * c.volume_L * molarMassAnhydrous(spec);
  }
  return m;
}

/** 未溶固体质量 g。 */
export function solidMassG(solids: readonly SolidEntry[]): number {
  return solids.reduce((sum, s) => sum + s.mass_g, 0);
}

/** 溶液质量 g：优先用求解出口的密度（NaCl 饱和 1.1976 g/mL），无解时按水质量 + 溶质质量。 */
export function solutionMassG(item: SolidContainer, specs: Record<string, SolidSpec>): number {
  if (Number.isFinite(item.solution_density_g_ml) && (item.solution_density_g_ml ?? 0) > 0) {
    return (item.solution_density_g_ml as number) * item.volume_mL;
  }
  // 未求解时（刚加水/刚倾倒/试剂瓶）：溶液质量 = 溶剂水 + 已溶溶质，
  // 溶剂由「体积 − 溶质表观体积」给出，倒进来的酸液自带水，不会被记成 0 g
  return waterMassG(item.contents, specs) + soluteMassG(item.contents, specs);
}

/** 容器总载荷 g（溶液 + 未溶固体；皮重由天平侧另加）。 */
export function payloadMassG(item: SolidContainer, specs: Record<string, SolidSpec>): number {
  return solutionMassG(item, specs) + solidMassG(item.solids);
}

/**
 * 向 contents 搬运某物质的摩尔数，并同步它占的**份额体积**（addedMol 为负即析出）。
 *
 * 记账口径（关键）：每条 entry 携带 (n_i = c_i·V_i, V_i)，且 **Σ V_i = 溶液总体积**。
 * 求解器正是按 Σ volume_L 归一的，所以「所有条目都写总体积」会让 Σ 变成 N×V、
 * 浓度被稀释成 1/N —— 那是比数值误差更糟的静默错。
 * 溶解 1 g 盐 = n += dm/M 且 V += dm/ρ_crystal：份额体积随溶液体积一起涨，
 * 而水那一份的 V 不变（溶解度按「每 100 g 水」判定，水量不能跟着溶质涨）。
 */
export function addMoles(
  contents: readonly ContentsEntry[], compoundId: string, addedMol: number, deltaVolumeL: number,
): ContentsEntry[] {
  const out = contents.map((c) => ({
    compound_id: c.compound_id,
    v: c.volume_L,
    n: c.concentration_mol_L * c.volume_L,
  }));
  const found = out.find((c) => c.compound_id === compoundId);
  if (found) {
    found.n += addedMol;
    found.v += deltaVolumeL;
    // 份额体积被抽干（全量析出）时，剩下的只有 mol 记录，体积给个极小正值避免除以零
    if (found.v <= 1e-12) found.v = Math.max(0, found.v);
  } else if (Math.abs(addedMol) > 1e-12 || deltaVolumeL > 1e-12) {
    out.push({ compound_id: compoundId, n: addedMol, v: Math.max(deltaVolumeL, 1e-9) });
  }
  return out
    .filter((c) => c.v > 1e-9 || Math.abs(c.n) > 1e-12)
    .map((c) => ({
      compound_id: c.compound_id,
      volume_L: c.v,
      concentration_mol_L: c.v > 1e-12 ? c.n / c.v : 0,
    }));
}

/**
 * 等分取样：从一份溶液里取走给定体积，返回「剩下的」与「取走的」两栏。
 *
 * 份额体积与摩尔数按**同一比例**搬运。若只挪体积不挪溶质，剩下的溶液浓度会自己涨上去；
 * 只挪溶质不挪体积，浓度会自己掉——两种都是静默的守恒破坏。
 * 比例的分母取 ΣV_i（内容模型自己的总份额），搬完两边 ΣV 仍各自等于自己的体积。
 */
export function splitAliquot(
  contents: readonly ContentsEntry[], volume_mL: number, moveMl: number,
): { kept: ContentsEntry[]; moved: ContentsEntry[]; movedL: number } {
  const total = contents.reduce((s, c) => s + c.volume_L, 0);
  // 入参一律用 mL（台面全链路的口径），只有 contents 内部是 L——换算只在这里做一次，
  // 免得调用方各写一遍 /1000 而漏掉某一处（那会让一滴变成 27 mL）。
  const moveL = moveMl / 1000;
  if (volume_mL <= 0 || total <= 1e-12 || moveL <= 0) {
    return { kept: contents.map((c) => ({ ...c })), moved: [], movedL: 0 };
  }
  const f = Math.min(1, moveL / total);
  const scale = (k: number) => contents
    .map((c) => ({ ...c, volume_L: c.volume_L * k }))
    .filter((c) => c.volume_L > 1e-12);
  return { kept: scale(1 - f), moved: scale(f), movedL: volume_mL * f };
}

/** 溶解/析出一轮的结果。 */
export interface DissolveOutcome {
  contents: ContentsEntry[];
  solids: SolidEntry[];
  volume_mL: number;
  /** 本轮溶解总质量 g */
  dissolved_g: number;
  /** 本轮析出总质量 g（过饱和，如石膏升温） */
  precipitated_g: number;
  /** 本轮溶解吸/放热 J（正为吸热，用于热演化） */
  heat_J: number;
}

/**
 * 溶解演化一步：Noyes–Whitney 传质 + 溶解度上限（水合物计量在引擎内闭环）。
 *
 * - 传质系数 k_c 由 Ranz–Marshall 给（搅拌提高颗粒-流体滑移速度 → Re ↑ → Sh ↑）；
 * - 溶解度上限 C_s 来自事实层曲线，**求解器不参与饱和判定**（D-010-01 职责分离）；
 * - 水合物：溶解时结晶水按 `n·M_H2O/M` 进母液（水量分母随之变大），盐按无水物口径比较；
 *   结晶时反向带走——「拿水合物质量直接比无水物曲线」的旧错在结构上不可能再发生；
 * - **过饱和不再瞬时析出**：析出（生长）与成核由 `crystallizationStep` 按有限速率处理。
 *   溶解这一步只做「固体 → 溶液」，方向单一，账目清楚。
 */
export function dissolveStep(
  item: SolidContainer,
  specs: Record<string, SolidSpec>,
  dtS: number,
  stirRateRadS = 0,
  /** 容器标称容量 mL：溶解也要占体积，装满了就溶不进去（不是「读数可以超过刻度」） */
  capacityMl = Number.POSITIVE_INFINITY,
): DissolveOutcome {
  const unchanged: DissolveOutcome = {
    contents: item.contents, solids: item.solids, volume_mL: item.volume_mL,
    dissolved_g: 0, precipitated_g: 0, heat_J: 0,
  };
  let water = waterMassG(item.contents, specs);
  if (item.volume_mL <= 0.05 || water <= 0 || item.solids.length === 0) return unchanged;

  let contents = item.contents;
  let solids = item.solids.map((s) => ({ ...s }));
  let volume = item.volume_mL;
  let dissolved = 0;
  let heat = 0; // J，正为吸热（溶液降温），负为放热

  // 搅拌：棒端圆周速度 = ω × 回转半径（棒在杯内偏离轴心约 20 mm），
  // 再按 STIR_SLIP_RATIO 折算为颗粒-流体等效滑移速度（表现层近似，见 benchPhysics）
  const slip = stirRateRadS * 0.02 * STIR_SLIP_RATIO;

  for (const solid of solids) {
    if (solid.mass_g <= 1e-9) continue;
    const spec = specs[solid.compound_id];
    if (!spec) continue;
    const cs = saturationAnhydrousPer100g(spec, item.temperature_K); // g 无水物 / 100 g 水
    if (!Number.isFinite(cs)) continue;
    const dissolvedAnhy = dissolvedAnhydrousMassG(contents, spec);
    const cbPer100g = (dissolvedAnhy / water) * 100;
    // 溶解焓：由溶解度曲线的 van't Hoff 斜率反算（不另签裸常数）。
    // 正 = 吸热（多数盐），负 = 放热（如石膏在低温段）。单点曲线斜率无从谈起 → 0。
    const dh_kJ_mol = dissolutionEnthalpyKJPerMol(spec.solubility_curve, item.temperature_K);

    if (cbPer100g >= cs) continue; // 饱和/过饱和：不再溶，交给成核与生长

    const mt = massTransfer({
      d32_mm: solid.d32_mm,
      diffusivity_m2_s: spec.diffusivity_m2_s,
      slipVelocity_m_s: slip,
      temperature_K: item.temperature_K,
      density_g_ml: item.solution_density_g_ml ?? 1.0,
    });
    const dmFull = dissolutionStepG({
      solid_mass_g: solid.mass_g,
      d32_mm: solid.d32_mm,
      crystal_density_g_ml: spec.crystal_density_g_ml,
      solubility_g_per_100g: cs,
      bulk_conc_g_per_L: cbPer100g * 10,
      kc_m_s: mt.kc_m_s,
      dt_s: dtS,
    });
    // 溶解出来的固体也要占体积：液面已经到口，剩下的就只能待在杯底。
    // （011 复审 P1-12：曾出现 250 mL 烧杯读到 256.0 mL——读数超过了器皿能装的水。）
    const roomMl = capacityMl - volume;
    // 无水盐残渣（不一致熔化沉出的那部分）溶解时不放结晶水
    const waterFrac = solid.anhydrous ? 0 : hydrateWaterFraction(spec);
    const dVFull = (dmFull * waterFrac) / WATER_DENSITY_G_ML + (dmFull * (1 - waterFrac)) / spec.crystal_density_g_ml;
    const dm = roomMl <= 1e-6 || dVFull <= 0
      ? 0 : (dVFull > roomMl ? dmFull * (roomMl / dVFull) : dmFull);
    if (dm <= 1e-9) continue;

    // 溶解 1 g 水合物 = 结晶水进母液 + 无水盐进溶液；两者各自占体积
    const wMass = dm * waterFrac;
    const sMass = dm - wMass;
    const dVml = wMass / WATER_DENSITY_G_ML + sMass / spec.crystal_density_g_ml;
    solid.mass_g -= dm;
    volume += dVml;
    contents = addMoles(contents, solid.compound_id, dm / spec.molar_mass_g_mol, (sMass / spec.crystal_density_g_ml) / 1000);
    if (wMass > 1e-9) contents = addWaterMass(contents, wMass);
    water += wMass;
    dissolved += dm;
    if (Number.isFinite(dh_kJ_mol)) heat += (dm / spec.molar_mass_g_mol) * dh_kJ_mol * 1000;
  }

  solids = solids.filter((s) => s.mass_g > 1e-9);
  return {
    contents: dissolved > 0 ? contents : item.contents,
    solids,
    volume_mL: volume,
    dissolved_g: dissolved,
    precipitated_g: 0,
    heat_J: heat,
  };
}

/** 液面是否够得着未溶固体（有液才溶；干粉堆在空瓶里不会自己消失）。 */
export function hasLiquid(item: SolidContainer): boolean {
  return item.volume_mL > 0.05;
}

/** 已溶无水物质量 g（水合物按无水物口径折算，供溶解度比较）。 */
export function dissolvedAnhydrousMassG(
  contents: readonly ContentsEntry[], spec: SolidSpec,
): number {
  return molesOf(contents, spec.compound_id) * molarMassAnhydrous(spec);
}

/** 向 contents 加/去纯水（结晶水进母液、结晶带走、洗涤加水，同一条路径）。 */
export function addWaterMass(contents: readonly ContentsEntry[], grams: number): ContentsEntry[] {
  if (Math.abs(grams) <= 1e-9) return contents.map((c) => ({ ...c }));
  return addMoles(contents, "water", grams / WATER_MOLAR_MASS_G_MOL, grams / WATER_DENSITY_G_ML / 1000);
}

/* ───────────────────── 成核与生长（016）：过饱和液如何长出晶体 ───────────────────── */

/**
 * 单个溶质的成核状态（由前端逐 tick 记账，求解器不存状态）。
 *
 * `hot_s` 是「连续处于 σ ≥ σ* 的秒数」——一旦 σ 回落到介稳区以下就清零，
 * 因为诱导期是**连续驱动力**累积出来的，不是历史总和（冷一下又热回来不该继承进度）。
 */
export interface NucleationState {
  hot_s: number;
  nucleated: boolean;
  channel?: "homogeneous" | "seed" | "scratch";
  /** 起晶时刻的质量 g（用于表现层的「首批晶核」尺寸） */
  birth_mass_g?: number;
}

/** 一次成核事件（供表现层与验收断言消费，不参与积分）。 */
export interface CrystalEvent {
  compound_id: string;
  channel: "homogeneous" | "seed" | "scratch";
  /** 新生的晶体质量 g */
  mass_g: number;
  /** 起晶时的过饱和度 σ */
  sigma: number;
}

export interface CrystallizeOutcome {
  contents: ContentsEntry[];
  solids: SolidEntry[];
  volume_mL: number;
  /** 本轮晶体生长（含新核）总质量 g */
  grown_g: number;
  /** 结晶热 J（正为吸热，故放热为负） */
  heat_J: number;
  nucleation: Record<string, NucleationState>;
  events: CrystalEvent[];
}

/**
 * CNT 形式的诱导期：`t_ind = t_ref·(σ/σ* − 1)^(−2)`。
 *
 * 这是**函数形式 + 单一标定量**，不是某个物质的秒数：`t_ref` 取「σ = 2σ* 时 10 s」，
 * 由卡上的 `induction_ref_s` 给。σ ≤ σ* 时返回 +∞（永不自发成核）——介稳区是硬边界。
 */
export function inductionTimeS(sigma: number, sigmaStar: number, tRefS: number): number {
  if (!(sigmaStar > 0) || !(tRefS > 0)) return Number.POSITIVE_INFINITY;
  if (sigma <= sigmaStar) return Number.POSITIVE_INFINITY;
  const x = sigma / sigmaStar - 1;
  return tRefS / (x * x);
}

/** 晶体生长的比表面积 m²/g（球形近似，d 为晶粒直径 mm）。 */
function specificAreaM2PerG(dMm: number, densityG_ml: number): number {
  const dM = Math.max(1e-6, dMm * 1e-3);
  // 6/(ρ·d)：ρ g/cm³ → 6/(ρ·d_cm) 得 cm²/g，乘 1e-4 得 m²/g
  return (6 / (Math.max(1e-6, densityG_ml) * Math.max(1e-6, dMm * 0.1))) * 1e-4;
}

/** 首批晶核质量 g：足够小以致不改变主体过饱和度，又足够大以致粒径可渲染。 */
const NUCLEUS_MASS_G = 2e-3;
/** 首批晶核中位粒径 mm（20 µm，肉眼刚可见的细晶）。 */
const NUCLEUS_D50_MM = 0.02;

/**
 * 过饱和液 → 晶体：成核（均质/引晶/刮壁）+ 有限速率生长。
 *
 * 三条通道互斥且各有独立来源：
 * - **homogeneous**：σ ≥ σ* 并累计到诱导期，纯时间驱动；
 * - **seed**：容器里已有同种固体（投晶种、上次结晶残留），表面直接接管，跳过诱导期；
 * - **scratch**：本 tick 被玻璃棒刮壁（由调用方识别，见 lab.ts 的刮壁判据）。
 *
 * 生长用扩散限制式 `G = 2D/d·(c − c_sat)/ρ_c`，质量/粒径/面积同账：
 * 每轮按 Δm 更新晶粒粒径 `d ← d·(m/m₀)^(1/3)`，不出现「质量涨、粒径不涨」的假晶体。
 */
export function crystallizationStep(
  item: SolidContainer & { nucleation?: Record<string, NucleationState> },
  specs: Record<string, SolidSpec>,
  dtS: number,
  opts: { scratch?: boolean; stirRateRadS?: number } = {},
): CrystallizeOutcome {
  const prevState = item.nucleation ?? {};
  const nucleation: Record<string, NucleationState> = {};
  for (const [k, v] of Object.entries(prevState)) nucleation[k] = { ...v };

  const unchanged: CrystallizeOutcome = {
    contents: item.contents, solids: item.solids, volume_mL: item.volume_mL,
    grown_g: 0, heat_J: 0, nucleation, events: [],
  };
  const water = waterMassG(item.contents, specs);
  if (item.volume_mL <= 0.05 || water <= 0 || dtS <= 0) return unchanged;

  let contents = item.contents;
  let solids = item.solids.map((s) => ({ ...s }));
  let volume = item.volume_mL;
  let grown = 0;
  let heat = 0;
  const events: CrystalEvent[] = [];
  const scratched = opts.scratch === true;

  const ids = new Set<string>();
  for (const c of contents) ids.add(c.compound_id);
  for (const s of solids) ids.add(s.compound_id);

  for (const id of ids) {
    if (id === "water") continue;
    const spec = specs[id];
    if (!spec) continue;
    // 缺成核参数时只能靠晶种/刮壁起晶（均质通道数据不足就不假装能算）
    const nuc = spec.nucleation ?? null;
    const cs = saturationAnhydrousPer100g(spec, item.temperature_K);
    if (!Number.isFinite(cs) || cs <= 0) continue;
    const dissolvedAnhy = dissolvedAnhydrousMassG(contents, spec);
    if (dissolvedAnhy <= 1e-9) continue;
    const cb = (dissolvedAnhy / water) * 100;
    const sigma = cb / cs - 1;

    const state: NucleationState = nucleation[id] ?? { hot_s: 0, nucleated: false };
    const hasCrystal = solids.some((s) => s.compound_id === id && s.mass_g > 1e-9);

    // 晶种是会消失的：加热到全溶之后杯里一颗同种固体都没有，这一杯就回到了
    // 「没有晶核」的状态，冷却下来必须重新过 σ* 那一关。旧实现把 `nucleated`
    // 当成容器的永久属性，于是热冰「先溶再冷」永远直接生长——过冷态里凭空
    // 出现 6 g 晶体，34 号那张「无晶体」的反证当场作废（返修时实测踩到）。
    if (!hasCrystal && state.nucleated) {
      state.nucleated = false;
      state.hot_s = 0;
      state.channel = undefined;
      state.birth_mass_g = undefined;
    }

    // 引晶：容器里已有同种固体 → 表面接管，跳过诱导期（含投晶种与上次结晶残留）
    if (hasCrystal && !state.nucleated) {
      state.nucleated = true;
      state.channel = "seed";
      state.hot_s = 0;
      if (sigma > 0) {
        events.push({ compound_id: id, channel: "seed", mass_g: 0, sigma });
      }
    }
    // 刮壁：棒沿内壁移动，机械扰动把临界核「擦」出来
    if (scratched && sigma > 0 && !state.nucleated) {
      state.nucleated = true;
      state.channel = "scratch";
      state.hot_s = 0;
      events.push({ compound_id: id, channel: "scratch", mass_g: 0, sigma });
    }

    // 均质成核：σ ≥ σ* 且连续累计到诱导期
    if (!state.nucleated && nuc) {
      if (sigma >= nuc.sigma_star && sigma > 0) {
        state.hot_s += dtS;
        const tind = inductionTimeS(sigma, nuc.sigma_star, nuc.induction_ref_s || 10);
        if (state.hot_s >= tind) {
          state.nucleated = true;
          state.channel = "homogeneous";
          state.birth_mass_g = NUCLEUS_MASS_G;
          events.push({ compound_id: id, channel: "homogeneous", mass_g: NUCLEUS_MASS_G, sigma });
        }
      } else {
        state.hot_s = 0;
      }
    }

    nucleation[id] = state;

    // 生长（含刚生成的新核）：只在过饱和时进行，且速率有限
    if (!state.nucleated || sigma <= 0) continue;

    const waterFrac = hydrateWaterFraction(spec);
    // 可析出的最大质量（水合物口径）：过饱和的那部分无水盐 ÷ 无水物占比
    const excessAnhy = ((cb - cs) / 100) * water;
    const excessG = excessAnhy / Math.max(1e-6, 1 - waterFrac);
    if (excessG <= 1e-12) continue;

    let crystal = solids.find((s) => s.compound_id === id && s.mass_g > 1e-9);
    const isNew = !crystal;
    let d50 = crystal?.d50_mm ?? (crystal?.d32_mm ?? NUCLEUS_D50_MM);
    const areaPerG = specificAreaM2PerG(d50, spec.crystal_density_g_ml);
    // G = 2D/d·(c − c_sat)/ρ_c → dm/dt = G·A·ρ_c = 2D/d·(c − c_sat)·A
    // c 用 g/m³：(cb − cs) g/100g 水 → ×1e4 g/m³
    const dM = Math.max(1e-6, d50 * 1e-3);
    // dm/dt = 2D/d·(c − c_sat)·A，**A 是总表面积** = 比表面积 × 现有质量。
    // 旧实现漏了质量这一项，等于「一颗 0.2 g 晶种和一颗 20 g 晶体长得一样快」：
    // 生长速率与晶种量无关、产量永远上不去（20 min 只长到平衡量的 10 %），
    // 而且「接种多一点」在模型里完全不生效——真实结晶是自催化的，晶体越多长越快。
    const massNow = crystal?.mass_g ?? NUCLEUS_MASS_G;
    const growthGPerS = (2 * Math.max(1e-12, spec.diffusivity_m2_s) / dM)
      * ((cb - cs) * 1e4) * areaPerG * massNow;
    let dm = Math.min(excessG, Math.max(NUCLEUS_MASS_G * 0.05, growthGPerS * dtS));
    if (isNew) dm = Math.min(excessG, Math.max(NUCLEUS_MASS_G, dm));
    if (dm <= 1e-12) continue;

    const wMass = dm * waterFrac;
    const sMass = dm - wMass;
    const dVml = wMass / WATER_DENSITY_G_ML + sMass / spec.crystal_density_g_ml;
    contents = addMoles(contents, id, -dm / spec.molar_mass_g_mol, -(sMass / spec.crystal_density_g_ml) / 1000);
    if (wMass > 1e-9) {
      // 结晶把结晶水从母液带走
      contents = addWaterMass(contents, -wMass);
    }
    volume = Math.max(0, volume - dVml);

    if (crystal) {
      const m0 = crystal.mass_g;
      crystal.mass_g += dm;
      const d0 = crystal.d50_mm ?? crystal.d32_mm;
      crystal.d50_mm = Math.min(6, d0 * Math.cbrt(crystal.mass_g / Math.max(1e-9, m0)));
      // 一旦发生生长，这颗固体就是「长出来的晶体」：投料粉末的身份到此为止
      crystal.origin = "crystal";
    } else {
      crystal = {
        compound_id: id, mass_g: dm, d32_mm: d50, origin: "crystal", d50_mm: d50,
      };
      solids.push(crystal);
    }
    grown += dm;
    const dh = dissolutionEnthalpyKJPerMol(spec.solubility_curve, item.temperature_K);
    if (Number.isFinite(dh)) heat -= (dm / spec.molar_mass_g_mol) * dh * 1000; // 结晶放热
  }

  solids = solids.filter((s) => s.mass_g > 1e-9);
  return {
    contents: grown > 0 ? contents : item.contents,
    solids,
    volume_mL: volume,
    grown_g: grown,
    heat_J: heat,
    nucleation,
    events,
  };
}

/* ───────────────────── 熔化（016）：温度越过熔点，固体变成液体 ───────────────────── */

export interface MeltOutcome {
  contents: ContentsEntry[];
  solids: SolidEntry[];
  volume_mL: number;
  melted_g: number;
  /** 熔化吸收的热 J（正 = 吸热，体系降温） */
  heat_J: number;
}

/* ───────────────── 相变与相平衡（016 返修）：交给热账，不靠换热系数拍板 ───────────────── */

/**
 * 交给求解器的相变清单：容器里**会被加热熔化**的固体及其熔点、潜热。
 *
 * 只收 `modeled !== false` 的：无水盐熔体属非水体系（没有溶剂、活度模型不适用），
 * 本片明确不建模——把「无水硝酸钾 334 ℃ 熔化」写进热账只会造出一个假状态。
 */
export function phaseListOf(
  item: Pick<SolidContainer, "solids">,
  specs: Record<string, SolidSpec>,
): Array<{
  temperature_K: number; latent_J_per_g: number; mass_g: number; compound_id: string;
  /** 冷却方向能否把体系钉在该相变点（只有溶剂相，即水/冰） */
  pinnable: boolean;
}> {
  const out: Array<{
    temperature_K: number; latent_J_per_g: number; mass_g: number; compound_id: string;
    pinnable: boolean;
  }> = [];
  for (const s of item.solids) {
    if (s.mass_g <= 1e-9) continue;
    // `no_melt`：不一致熔化当场沉出的**无水盐**。它的熔化行为与母体水合物不同（相图上
    // 是另一条液相线），前端也不会把它搬回液相。交给求解器只会造成「求解器每拍熔掉它、
    // 前端每拍拒绝执行」的死循环——温度永远钉在 58 ℃（016 返修踩到的真坑）。
    if (s.no_melt) continue;
    const melt = specs[s.compound_id]?.melting;
    if (!melt || melt.modeled === false) continue;
    if (!(melt.enthalpy_J_per_g > 0) || !(melt.melting_temp_K > 0)) continue;
    out.push({
      temperature_K: melt.melting_temp_K,
      latent_J_per_g: melt.enthalpy_J_per_g,
      mass_g: s.mass_g,
      compound_id: s.compound_id,
      // 冷却方向上"钉在相变点"只对**溶剂**成立（水结冰/冰化水）。
      // 盐的熔点不是「过冷/凝固」的边界：冷却经过 58 ℃ 不会把烧杯钉住。
      pinnable: Math.abs((specs[s.compound_id]?.molar_mass_g_mol ?? 0) - 18.015) < 0.05,
    });
  }
  return out;
}

/**
 * 把求解器回的相变质量真的落到容器里（熔化的唯一入口）。
 *
 * 为什么不让前端自己按 `dm/dt = h·A·ΔT/L` 熔：那个 h 是拍出来的，而且会和热账里的
 * 潜热平台**双重计数**。求解器已经把「跨熔点钉住、潜热吸完才继续升温」算进能量账，
 * 这里只负责把 `mass_g` 对应的固体搬进液体——质量、体积、组成同步，不重复算热。
 */
export function applyMeltTransforms(
  item: SolidContainer,
  specs: Record<string, SolidSpec>,
  transforms: readonly { mass_g: number; compound_id?: string | null; temperature_K?: number; direction?: string }[],
): MeltOutcome {
  const unchanged: MeltOutcome = {
    contents: item.contents, solids: item.solids, volume_mL: item.volume_mL,
    melted_g: 0, heat_J: 0,
  };
  if (!transforms.length) return unchanged;

  let contents = item.contents;
  let solids = item.solids.map((s) => ({ ...s }));
  let volume = item.volume_mL;
  let melted = 0;
  let heat = 0;

  for (const tr of transforms) {
    // 只认「熔化」。求解器在冷却方向会记一条 `freeze`（水结冰放潜热）用于闭合能量账，
    // 那条不搬质量——本片不建模结冰，冰的量不该因为失热而变。
    if (tr.direction && tr.direction !== "melt") continue;
    const dmWanted = Math.max(0, tr.mass_g);
    if (dmWanted <= 1e-9 || !tr.compound_id) continue;
    const spec = specs[tr.compound_id];
    const melt = spec?.melting;
    if (!spec || !melt) continue;
    // 找这块固体：优先非「已沉出的无水盐」（后者熔点不同，不该再熔）
    const solid = solids.find((x) => x.compound_id === tr.compound_id && !x.no_melt && x.mass_g > 1e-9);
    if (!solid) continue;
    const dm = Math.min(dmWanted, solid.mass_g);
    if (dm <= 1e-9) continue;

    solid.mass_g -= dm;
    melted += dm;
    heat += melt.enthalpy_J_per_g * dm;

    const isIce = Math.abs(spec.molar_mass_g_mol - WATER_MOLAR_MASS_G_MOL) < 0.05;
    if (isIce) {
      // 冰化成的就是溶剂本身：直接进水量，不产生任何「溶质」
      contents = addWaterMass(contents, dm);
      volume += dm / WATER_DENSITY_G_ML;
      continue;
    }

    const waterFrac = hydrateWaterFraction(spec);
    const wMass = dm * waterFrac;
    const sMass = dm - wMass;
    const rhoLiq = spec.crystal_density_g_ml;
    contents = addMoles(contents, tr.compound_id, dm / spec.molar_mass_g_mol, (sMass / rhoLiq) / 1000);
    if (wMass > 1e-9) contents = addWaterMass(contents, wMass);
    volume += wMass / WATER_DENSITY_G_ML + sMass / rhoLiq;

    // 不一致熔化：熔体里装不下的无水盐当场沉出（peritectic 相分离）。
    // 同元熔化不做这一步——同元熔化的定义就是「熔体恰好是饱和液」，再判一次只会
    // 因为溶解度曲线的拟合误差凭空沉出 3 % 的盐。
    if (melt.type === "incongruent") {
      const cs = saturationAnhydrousPer100g(spec, item.temperature_K);
      if (Number.isFinite(cs)) {
        const water = waterMassG(contents, specs);
        const dissolved = dissolvedAnhydrousMassG(contents, spec);
        const capAnhy = (cs / 100) * water;
        if (dissolved > capAnhy + 1e-9) {
          const exAnhy = dissolved - capAnhy;
          const exMol = exAnhy / Math.max(1e-6, molarMassAnhydrous(spec));
          contents = addMoles(contents, tr.compound_id, -exMol, -(exAnhy / rhoLiq) / 1000);
          volume = Math.max(0, volume - exAnhy / rhoLiq);
          const existing = solids.find((x) => x.compound_id === tr.compound_id && x.no_melt);
          if (existing) existing.mass_g += exAnhy;
          else {
            // 沉出的是无水盐：与水合物同一 compound_id，但熔点与结晶水行为都不同
            solids.push({
              compound_id: tr.compound_id, mass_g: exAnhy, d32_mm: solid.d50_mm ?? solid.d32_mm,
              origin: "crystal", d50_mm: solid.d50_mm ?? solid.d32_mm, no_melt: true, anhydrous: true,
            });
          }
        }
      }
    }
  }

  solids = solids.filter((x) => x.mass_g > 1e-9);
  return {
    contents: melted > 0 ? contents : item.contents,
    solids,
    volume_mL: volume,
    melted_g: melted,
    heat_J: heat,
  };
}

/** 溶液里该盐的无水物质量分数（液相线的横坐标）。 */
export function solutionWtSalt(item: SolidContainer, spec: SolidSpec): number {
  const water = waterMassG(item.contents, { [spec.compound_id]: spec });
  const anhydrous = dissolvedAnhydrousMassG(item.contents, spec);
  const total = water + anhydrous;
  return total > 1e-9 ? anhydrous / total : 0;
}

/**
 * 液相线封顶温度 K：容器里有该物质的晶体时，温度不得超过该组成的液相线。
 *
 * 没有晶体就不封顶——过冷/过饱和的亚稳态是真实存在的（热冰就靠这个）。
 * 相图缺失时返回 null：宁可没有约束，也不许代码里编一条液相线。
 */
export function liquidusCapK(item: SolidContainer, specs: Record<string, SolidSpec>): number | null {
  let best: number | null = null;
  for (const s of item.solids) {
    if (s.mass_g <= 1e-9 || s.no_melt) continue;
    const spec = specs[s.compound_id];
    if (!spec?.melting || spec.melting.modeled === false) continue;
    const t = liquidusTempK(spec.phase_diagram, solutionWtSalt(item, spec));
    if (t == null) continue;
    if (best == null || t < best) best = t;   // 多个固相并存时取最低的那条（最先被碰到）
  }
  return best;
}

/**
 * 被液相线截住的能量把晶体溶回去（相平衡）。
 *
 * 求解器在液相线处把温度钉住、把越界的显热记为 `capped_J`；这笔能量不会消失，
 * 它正好等于「把一部分晶体溶回溶液」所需的潜热。于是温度停在液相线上不动，
 * 组成沿液相线移动——这就是真实的相平衡路径，不是限幅常数。
 */
export function dissolveByHeat(
  item: SolidContainer,
  specs: Record<string, SolidSpec>,
  joules: number,
): MeltOutcome {
  const unchanged: MeltOutcome = {
    contents: item.contents, solids: item.solids, volume_mL: item.volume_mL,
    melted_g: 0, heat_J: 0,
  };
  if (!(joules > 1e-6)) return unchanged;

  let contents = item.contents;
  let solids = item.solids.map((s) => ({ ...s }));
  let volume = item.volume_mL;
  let consumed = 0;
  let dissolved = 0;

  for (const solid of [...solids].sort((a, b) => b.mass_g - a.mass_g)) {
    if (solid.mass_g <= 1e-9 || solid.no_melt) continue;
    const spec = specs[solid.compound_id];
    const L = spec?.melting?.enthalpy_J_per_g ?? 0;
    if (!spec || !(L > 0)) continue;
    const dm = Math.min(solid.mass_g, (joules - consumed) / L);
    if (dm <= 1e-9) break;
    solid.mass_g -= dm;
    consumed += dm * L;
    dissolved += dm;

    // 反向走熔化那条路：先把水合物整体溶掉，再让「不一致熔化」的残盐按新温度重新判断
    const waterFrac = hydrateWaterFraction(spec);
    const wMass = dm * waterFrac;
    const sMass = dm - wMass;
    const rho = spec.crystal_density_g_ml;
    contents = addMoles(contents, solid.compound_id, dm / spec.molar_mass_g_mol, (sMass / rho) / 1000);
    if (wMass > 1e-9) contents = addWaterMass(contents, wMass);
    volume += wMass / WATER_DENSITY_G_ML + sMass / rho;
    if (consumed >= joules - 1e-9) break;
  }

  solids = solids.filter((x) => x.mass_g > 1e-9);
  return {
    contents: dissolved > 0 ? contents : item.contents,
    solids,
    volume_mL: volume,
    melted_g: dissolved,
    heat_J: -consumed,        // 吸热：账上与熔化同号
  };
}

/* ───────────────────── 沉淀（014）：相平衡产物，独立于未溶固体 ───────────────────── */

/**
 * 容器里的一层固相（来自求解器 precipitates）。
 *
 * 为什么不塞进 `solids`：solids 是「投料后没溶掉的试剂」，走 Noyes–Whitney + 溶解度曲线；
 * 沉淀是**相平衡解出来的产物**，溶解度由 log K 给，不能走溶解度曲线（那会变成第二条真理源）。
 * 两栏分开，过滤时并列参与截留，但再溶解只认求解器。
 */
export interface PrecipitateEntry {
  compound_id: string;
  phase_name: string;
  /** 容器内该相的总摩尔数（求解器给，前端不重算） */
  mol: number;
  color: string;
  d50_mm: number;
  density_g_ml: number;
  molar_mass_g_mol: number;
  /** 饱和指数（面板显示；平衡时应≈0） */
  si?: number;
  /** 生成后经过的时间 s（熟化与光敏的时钟；求解器不存状态，由前端记账） */
  age_s?: number;
}

/**
 * 沉淀产物的表现层参数（来自 compound 卡，`/api/v1/bench/catalog` 下发）。
 *
 * 与 `SolidSpec` 分开：可取样固体要的是堆密度/休止角（药匙与 Beverloo），
 * 沉淀要的是界面能（熟化）与光敏色（AgCl），两套参数谁也不冒充谁。
 */
export interface PrecipitateSpec {
  compound_id: string;
  label: string;
  color: string;
  d50_mm: number;
  density_g_ml: number;
  molar_mass_g_mol: number;
  /** 溶解度曲线（易溶相才有；判断熟化的平衡浓度用） */
  solubility_curve?: SolubilityPoint[];
  log_k?: number | null;
  aging?: { interfacial_energy_j_m2: number; monomer_diffusivity_m2_s?: number } | null;
  photochromic?: { dark_color: string; t50_s: number } | null;
  metastable?: boolean;
}

/** 求解出口的一相（结构对齐 schemas/solution_speciation.v1）。 */
export interface SolvedPrecipitate {
  compound_id: string;
  phase_name: string;
  mol: number;
  delta_mol?: number;
  color?: string;
  d50_mm?: number;
  density_g_ml?: number;
  molar_mass_g_mol?: number;
  si?: number;
}

/**
 * 把一次求解的固相结果落到容器上：更新固相列表，并按体积守恒调整溶液体积。
 *
 * 析出 Δn 摩尔 → 溶液少 Δn·M/ρ 毫升；回溶反之。这是「投料 = 溶液 + 固相」唯一会动
 * 溶液体积的地方之一（另一个是溶解/倾倒）；漏掉它，杯子里的液面会凭空涨/跌。
 */
export function applyPrecipitates(
  volume_mL: number,
  incoming: readonly SolvedPrecipitate[],
  /** 旧的固相列表：用来把 age_s（熟化/光敏时钟）与已变色的显示色接续过来 */
  prev: readonly PrecipitateEntry[] = [],
  /** 新生固相的 age_s 起点（ms 时间戳换算成 0 即可，这里只要秒） */
  carriedAgeS: Record<string, number> = {},
): { volume_mL: number; precipitates: PrecipitateEntry[] } {
  let volume = volume_mL;
  const prevByPhase = new Map(prev.map((p) => [p.phase_name, p]));
  const list: PrecipitateEntry[] = [];
  for (const p of incoming) {
    const M = p.molar_mass_g_mol ?? 0;
    const rho = p.density_g_ml ?? 0;
    const delta = p.delta_mol ?? 0;
    if (M > 0 && rho > 0 && Math.abs(delta) > 1e-12) {
      volume -= (delta * M) / rho; // mL：delta_mol>0 = 析出（溶液减），<0 = 回溶（溶液还回来）
    }
    if (p.mol > 1e-12) {
      list.push({
        compound_id: p.compound_id,
        phase_name: p.phase_name,
        mol: p.mol,
        color: p.color ?? "#f2f2f2",
        d50_mm: p.d50_mm ?? 0.001,
        density_g_ml: rho > 0 ? rho : 2.7,
        molar_mass_g_mol: M > 0 ? M : 1,
        si: p.si,
        age_s: prevByPhase.get(p.phase_name)?.age_s ?? carriedAgeS[p.phase_name] ?? 0,
      });
    }
  }
  return { volume_mL: Math.max(0, volume), precipitates: list };
}

/** 沉淀总质量 g（过滤截留、天平载荷用）。 */
export function precipitateMassG(precipitates: readonly PrecipitateEntry[] | undefined): number {
  if (!precipitates) return 0;
  return precipitates.reduce((m, p) => m + p.mol * p.molar_mass_g_mol, 0);
}

/**
 * 由固相体积与容器截面积算沉积层厚度 mm。
 *
 * 沉降层不是「按质量画一层颜色」——厚度得由体积除面积得到，否则 0.5 mmol 和 50 mmol
 * 看起来一样厚。`porosity` 是堆积空隙率（0.4 是球形颗粒随机堆积的常见值），
 * 沉淀絮体更松，默认 0.5。
 */
export function sedimentThicknessMm(
  precipitates: readonly PrecipitateEntry[] | undefined,
  areaMm2: number,
  settledFraction: number,
): number {
  if (!precipitates || areaMm2 <= 0 || settledFraction <= 0) return 0;
  let volumeMm3 = 0;
  for (const p of precipitates) {
    const mass = p.mol * p.molar_mass_g_mol;
    volumeMm3 += (mass / Math.max(1e-6, p.density_g_ml)) * 1000; // g / (g/mL) = mL = 1000 mm³
  }
  const porosity = 0.5;
  return (volumeMm3 * (1 + porosity) * Math.min(1, settledFraction)) / areaMm2;
}

/**
 * Stokes 终端沉降速度 mm/s（稀悬浮液、Re≪1）。
 *
 * 与求解器 `phenomena.py::stokes_settling_mm_s` **同一公式、同一常数**
 * （g = 9.81 m/s²，25 °C 水 μ = 0.890 mPa·s）。权威值在现象指令 `physics.stokes_mm_s` 里，
 * 这里只在指令尚未到达（首帧）时兜底——它只决定动画时间尺度，不产生任何化学结论。
 */
export function stokesSettlingMmS(d50_mm: number, solidDensityG_ml: number, fluidDensityG_ml = 1.0): number {
  const dM = Math.max(0, d50_mm) / 1000;
  const dRho = Math.max(0, solidDensityG_ml - fluidDensityG_ml) * 1000;
  return (9.81 * dM * dM * dRho) / (18 * 0.890e-3) * 1000;
}

/**
 * Stokes 沉降的特征时间常数 s（用于「上清液变清」的一阶演化）。
 *
 * τ = 液柱高 / 终端速度；速度由 d50 与固液密度差给（`phenomena.py` 同一公式），
 * 不写死「几秒沉完」。液柱高取容器当前液面高度。
 */
export function settleTauS(
  stokes_mm_s: number,
  level_mm: number,
): number {
  if (!(stokes_mm_s > 0) || !(level_mm > 0)) return Number.POSITIVE_INFINITY;
  return level_mm / stokes_mm_s;
}

/** 按质量加权混合若干固相颜色（滤饼颜色 = 各相颜色按截留质量的加权平均）。 */
export function blendSolidColors(
  parts: ReadonlyArray<{ color: string; mass_g: number }>,
): string | null {
  let r = 0, g = 0, b = 0, total = 0;
  for (const p of parts) {
    if (!(p.mass_g > 0)) continue;
    const hex = p.color.replace("#", "");
    if (hex.length !== 6) continue;
    const v = Number.parseInt(hex, 16);
    if (!Number.isFinite(v)) continue;
    r += ((v >> 16) & 0xff) * p.mass_g;
    g += ((v >> 8) & 0xff) * p.mass_g;
    b += (v & 0xff) * p.mass_g;
    total += p.mass_g;
  }
  if (total <= 0) return null;
  const to = (x: number) => Math.round(x / total).toString(16).padStart(2, "0");
  return `#${to(r)}${to(g)}${to(b)}`;
}

/* ───────────────────── 浓缩防溅（016） ───────────────────── */

/** 搅拌速率低于这个值算「没搅」（rad/s，约 0.3 转/秒，肉眼能看出在转）。 */
export const SPLASH_STIR_MIN_RAD_S = 2.0;
/** 暴沸随液滴带走的液体占本拍蒸发量的比例（不是凭空扣质量：带走的液体真离开容器）。 */
export const SPLASH_CARRY_FRAC = 0.35;

/**
 * 暴沸飞溅的液体损失 mL。
 *
 * 判据只用两件可观测的事：**正在沸腾** 与 **搅拌速率**。
 * 沸腾时热量从底部进来，靠对流与搅拌散开；液层薄（蒸发皿）又不搅，局部过热到
 * 远高于沸点才成核，一冒就是一大泡，把液滴连同溶质一起带出去——这就是暴沸。
 * 有搅拌就「按蒸发通量」正常浓缩，不扣额外损失。
 */
export function boilOverLossMl(
  evaporatedMl: number,
  volumeMl: number,
  boiling: boolean,
  stirRateRadS: number,
): number {
  if (!boiling || !(evaporatedMl > 1e-6) || !(volumeMl > 0)) return 0;
  if (stirRateRadS >= SPLASH_STIR_MIN_RAD_S) return 0;
  // 上限 2 % 体积/拍：暴沸是「溅出去一些」，不是「整杯喷光」
  return Math.min(evaporatedMl * SPLASH_CARRY_FRAC, volumeMl * 0.02);
}

/* ───────────────────── 过滤：母液持留与洗涤（014） ───────────────────── */

/* ───────────────────── 晶体视觉的源（016） ───────────────────── */

/** 最小的「画得出来」的晶体质量 g：低于这个数连一个像素都不值，但不代表没有晶体。 */
export const CRYSTAL_VISIBLE_MIN_G = 0.004;

export interface CrystalVisual {
  compound_id: string;
  mass_g: number;
  d50_mm: number;
  habit: string;
  color: string;
}

/**
 * 从固相账里取出「该画哪一簇晶体」——**有源才可画**的唯一入口（验收 7）。
 *
 * 只认 `origin === "crystal"`：投料粉末（`reagent`）永远是休止角锥，不是晶体；
 * 没有晶体条目时返回 `null`，渲染层必须让晶体网格不可见。这样「过饱和但没成核 →
 * 画面上一颗晶体都没有」由数据链保证，而不是靠渲染层记得关。
 */
export function crystalVisualOf(
  solids: readonly SolidEntry[],
  specs: readonly SolidSpec[],
): CrystalVisual | null {
  const grown = solids.filter((s) => s.origin === "crystal" && s.mass_g > CRYSTAL_VISIBLE_MIN_G);
  if (grown.length === 0) return null;
  const top = grown.reduce((a, b) => (b.mass_g > a.mass_g ? b : a));
  const spec = specs.find((s) => s.compound_id === top.compound_id);
  if (!spec) return null;
  return {
    compound_id: top.compound_id,
    mass_g: grown.reduce((n, s) => n + s.mass_g, 0),
    d50_mm: top.d50_mm ?? top.d32_mm,
    habit: spec.habit ?? "crystal",
    color: spec.color,
  };
}

/* ───────────────────── 结晶收率（016） ───────────────────── */

export interface CrystallizedFraction {
  /** 体系里晶体量最大的那种物质；没有晶体时为 null */
  compound_id: string | null;
  /** 晶体总质量 g（水合物口径，与天平读数一致） */
  crystal_g: number;
  /** 母液里还溶着的同种物质 g（**无水物**口径，与溶解度曲线同口径） */
  dissolved_g: number;
  /**
   * 已析出分数 = 晶体 /（晶体 + 仍溶在母液里的同种物质），折无水物。
   *
   * **这不是收率**。它只说明「这一刻体系里该物质有多少是固体」，是一个恒等式式的
   * 内部比例：实现错了它也照样成立。首轮把它当收率贴上面板，就是 `D-016-14` 记的
   * 自证循环。收率见 `chargeYieldOf()`——那个的分母来自玩家实际投了多少料。
   */
  fraction_frac: number;
}

export function crystallizedFractionOf(
  item: { solids: readonly SolidEntry[]; contents: readonly ContentsEntry[] },
  specs: readonly SolidSpec[],
): CrystallizedFraction {
  const crystals = item.solids.filter((s) => s.origin === "crystal" && s.mass_g > 1e-9);
  if (crystals.length === 0) {
    return { compound_id: null, crystal_g: 0, dissolved_g: 0, fraction_frac: 0 };
  }
  const top = crystals.reduce((a, b) => (b.mass_g > a.mass_g ? b : a));
  const spec = specs.find((s) => s.compound_id === top.compound_id);
  if (!spec) return { compound_id: top.compound_id, crystal_g: 0, dissolved_g: 0, fraction_frac: 0 };
  const mAnh = molarMassAnhydrous(spec);
  const mHyd = spec.molar_mass_g_mol;
  const crystal_g = crystals.reduce((n, s) => n + s.mass_g, 0);
  const crystalAnh = crystal_g * (mAnh / Math.max(1e-6, mHyd));
  const sol = item.contents.find((c) => c.compound_id === top.compound_id);
  const dissolved_g = sol ? Math.max(0, sol.concentration_mol_L * sol.volume_L * mAnh) : 0;
  const total = crystalAnh + dissolved_g;
  return {
    compound_id: top.compound_id,
    crystal_g,
    dissolved_g,
    fraction_frac: total > 1e-12 ? crystalAnh / total : 0,
  };
}

/** 一笔投料（016，`D-016-14`）：玩家实际放进了多少无水物。 */
export interface ChargeEntry {
  compound_id: string;
  anhydrous_g: number;
}

/** 投料账的累加：加固体、倾倒溶液、滴加都要记一笔，撤液按比例扣减。 */
export function accrueCharge(
  charge: readonly ChargeEntry[] | undefined,
  compoundId: string,
  anhydrousG: number,
): ChargeEntry[] {
  const out = (charge ?? []).map((c) => ({ ...c }));
  if (!Number.isFinite(anhydrousG) || Math.abs(anhydrousG) < 1e-12) return out;
  const hit = out.find((c) => c.compound_id === compoundId);
  if (hit) hit.anhydrous_g += anhydrousG;
  else out.push({ compound_id: compoundId, anhydrous_g: anhydrousG });
  return out.filter((c) => c.anhydrous_g > 1e-9);
}

/** 合并两本投料账（液体从 A 倒进 B 时，账也跟着走）。 */
export function mergeCharge(
  a: readonly ChargeEntry[] | undefined,
  b: readonly ChargeEntry[] | undefined,
): ChargeEntry[] {
  let out = (a ?? []).map((c) => ({ ...c }));
  for (const c of b ?? []) out = accrueCharge(out, c.compound_id, c.anhydrous_g);
  return out;
}

/** 按体积比例扣减投料账（倒出液体）：账随料走，容器里剩多少就记多少。 */
export function scaleCharge(
  charge: readonly ChargeEntry[] | undefined,
  keepFrac: number,
): ChargeEntry[] {
  const f = Math.max(0, Math.min(1, keepFrac));
  return (charge ?? [])
    .map((c) => ({ ...c, anhydrous_g: c.anhydrous_g * f }))
    .filter((c) => c.anhydrous_g > 1e-9);
}

export interface ChargeYield {
  compound_id: string | null;
  /** 晶体质量 g（水合物口径，与天平一致） */
  crystal_g: number;
  /** 晶体折无水物 g（与投料账、溶解度曲线同口径） */
  crystal_anhydrous_g: number;
  /** 累计投料无水物 g（读 `charge`，不是读当前溶液浓度） */
  charge_g: number;
  /** 终点温度下的饱和溶解量无水物 g（理论留存在母液里的那部分） */
  saturated_hold_g: number;
  /** 收率分母 = 投料 − 饱和溶解量 = 理论最大可结晶量 g */
  theoretical_g: number;
  /**
   * **收率** = 已拿到晶体 /（累计投料 − 当前温度饱和溶解量），全部折无水物。
   *
   * 分母来自投料账，与分子（晶体质量账）**不是同一个来源**，所以两个数能互相抓错：
   * 投料记少了、体积估错了、有未溶残渣没算进去，都会让收率越界或与析出量打架。
   * 这正是首轮「析出量 78.4 g 冠名收率 61.8%」做不到的（`D-016-14`）。
   */
  yield_frac: number;
  /** 投料账是否足以算收率：缺账（旧存档/直接 setState）时为 false，面板显示「—」而不是 0 % */
  accounted: boolean;
}

export function chargeYieldOf(
  item: {
    solids: readonly SolidEntry[];
    contents: readonly ContentsEntry[];
    charge?: readonly ChargeEntry[];
    temperature_K?: number;
  },
  specs: readonly SolidSpec[],
): ChargeYield {
  const empty: ChargeYield = {
    compound_id: null, crystal_g: 0, crystal_anhydrous_g: 0, charge_g: 0,
    saturated_hold_g: 0, theoretical_g: 0, yield_frac: 0, accounted: false,
  };
  const crystals = item.solids.filter((s) => s.origin === "crystal" && s.mass_g > 1e-9);
  const charge = item.charge ?? [];
  if (crystals.length === 0 && charge.length === 0) return empty;
  // 取「晶体最多」的那种；没有晶体时取投料账里最多的那种（还没结晶，收率就是 0）
  const topCrystal = crystals.length
    ? crystals.reduce((a, b) => (b.mass_g > a.mass_g ? b : a))
    : null;
  const topCharge = charge.length
    ? charge.reduce((a, b) => (b.anhydrous_g > a.anhydrous_g ? b : a))
    : null;
  const id = topCrystal?.compound_id ?? topCharge?.compound_id ?? null;
  if (!id) return empty;
  const spec = specs.find((s) => s.compound_id === id);
  if (!spec) return empty;

  const mAnh = molarMassAnhydrous(spec);
  const crystal_g = crystals.filter((s) => s.compound_id === id).reduce((n, s) => n + s.mass_g, 0);
  const crystalAnhydrous = crystal_g * (mAnh / Math.max(1e-6, spec.molar_mass_g_mol));
  const charge_g = charge.find((c) => c.compound_id === id)?.anhydrous_g ?? 0;
  const water = waterMassG(item.contents, { [id]: spec });
  const cs = saturationAnhydrousPer100g(spec, item.temperature_K ?? 298.15);
  const hold = Number.isFinite(cs) ? (cs / 100) * water : 0;
  const theoretical = charge_g - hold;
  return {
    compound_id: id,
    crystal_g,
    crystal_anhydrous_g: crystalAnhydrous,
    charge_g,
    saturated_hold_g: hold,
    theoretical_g: theoretical,
    yield_frac: theoretical > 1e-9 ? crystalAnhydrous / theoretical : 0,
    accounted: charge_g > 1e-9,
  };
}

/**
 * 滤液流出的组成：滤饼持留的母液先被顶出，之后才是本体液（理想置换近似）。
 *
 * 真实过滤里，滤饼夹带一层母液；加清水洗涤时先出来的是这层母液（含未反应的盐、
 * 指示剂、有色离子），所以第一批滤液是浊的/有色的，洗到后面才清。把这条写成
 * 「先出母液、后出本体」的置换模型，比「所有滤液同组成」多出来的正是可观察的洗涤。
 */
export function motherLiquorOutflow(
  bulk: readonly ContentsEntry[],
  bulkMl: number,
  holdUp: readonly ContentsEntry[],
  holdUpMl: number,
  passMl: number,
): ContentsEntry[] {
  if (!(passMl > 0)) return [];
  const hold = Math.max(0, holdUpMl);
  const displaced = Math.min(passMl, hold);
  if (hold > 1e-9 && holdUp.length > 0) {
    const out = holdUp.map((c) => ({ ...c, volume_L: c.volume_L * (displaced / hold) }));
    const straight = passMl - displaced;
    if (straight > 1e-9 && bulkMl > 1e-9) {
      const extra = bulk.map((c) => ({ ...c, volume_L: c.volume_L * (straight / bulkMl) }));
      const map = new Map<string, { n: number; v: number }>();
      for (const c of [...out, ...extra]) {
        const e = map.get(c.compound_id) ?? { n: 0, v: 0 };
        e.n += c.concentration_mol_L * c.volume_L;
        e.v += c.volume_L;
        map.set(c.compound_id, e);
      }
      return [...map].map(([compound_id, e]) => ({
        compound_id, volume_L: e.v, concentration_mol_L: e.v > 1e-12 ? e.n / e.v : 0,
      }));
    }
    return out;
  }
  return bulk.map((c) => ({ ...c, volume_L: c.volume_L * (passMl / Math.max(1e-9, bulkMl)) }));
}

/** 取一份液体的体积份额（持液量变化时用；浓度不变，体积按比例缩放）。 */
export function scaleContents(contents: readonly ContentsEntry[], factor: number): ContentsEntry[] {
  const k = Math.max(0, Math.min(1, factor));
  return contents.map((c) => ({ ...c, volume_L: c.volume_L * k })).filter((c) => c.volume_L > 1e-12);
}

/**
 * 滤饼持液在「通过 passMl 液体」之后的新组成（混合池模型，014 置换 / 016 验收 6）。
 *
 * `C_new = C_old + (C_bulk − C_old)·(1 − e^{−pass/V_hold})`
 *
 * 为什么不是「按体积顶走」的活塞流：滤饼空隙里的液体和流过的液体是相互扩散的，
 * 真实洗涤曲线是指数型（2 倍床体积洗掉 ~86 %，4 倍 ~98 %），不是阶梯。
 * 这个式子在两种情形下都自洽——本体液仍是母液时浓度不变（没在洗），
 * 本体液是清水时按床体积指数变清。
 */
export function washHoldUp(
  hold: readonly ContentsEntry[],
  holdMl: number,
  bulk: readonly ContentsEntry[],
  passMl: number,
): ContentsEntry[] {
  const holdV = Math.max(0, holdMl);
  if (holdV <= 1e-9) return [];
  const mixFrac = passMl > 0 ? 1 - Math.exp(-passMl / holdV) : 0;
  const holdMol = new Map<string, number>();
  for (const c of hold) {
    holdMol.set(c.compound_id, (holdMol.get(c.compound_id) ?? 0) + c.concentration_mol_L * c.volume_L);
  }
  const bulkC = new Map<string, number>();
  for (const c of bulk) bulkC.set(c.compound_id, c.concentration_mol_L);
  const out: ContentsEntry[] = [];
  for (const id of new Set([...holdMol.keys(), ...bulkC.keys()])) {
    const oldC = (holdMol.get(id) ?? 0) / (holdV / 1000);
    const newC = oldC + ((bulkC.get(id) ?? 0) - oldC) * mixFrac;
    if (newC > 1e-12) out.push({ compound_id: id, concentration_mol_L: newC, volume_L: holdV / 1000 });
  }
  return out;
}

/* ───────────────────── 陈化：Ostwald 熟化与光敏（014） ───────────────────── */

/** sRGB 十六进制按比例插值（表现层混色；不参与任何化学量）。 */
function lerpHex(from: string, to: string, t: number): string {
  const parse = (hex: string): [number, number, number] | null => {
    const h = hex.replace("#", "");
    if (h.length !== 6) return null;
    const v = Number.parseInt(h, 16);
    return Number.isFinite(v) ? [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff] : null;
  };
  const a = parse(from);
  const b = parse(to);
  if (!a || !b) return from;
  const k = Math.max(0, Math.min(1, t));
  const mix = (i: number) => Math.round(a[i]! + (b[i]! - a[i]!) * k).toString(16).padStart(2, "0");
  return `#${mix(0)}${mix(1)}${mix(2)}`;
}

/**
 * 与本体固相平衡的单体浓度 mol/m³（LSW 的 C∞）。
 *
 * 优先用事实层的溶解度曲线（g/100 g 水 → g/L → mol/L）；难溶相没有曲线时用卡上的
 * log K 反算 1:1 盐的溶解度（s = √Ksp），两条都缺就返回 null —— 缺数据不猜。
 */
export function equilibriumConcentrationMolM3(spec: PrecipitateSpec, tempK: number): number | null {
  const M = spec.molar_mass_g_mol;
  if (!(M > 0)) return null;
  const curve = spec.solubility_curve ?? [];
  if (curve.length >= 2) {
    const gPer100g = solubilityAt(curve, tempK); // g / 100 g 水 ≈ g / 100 mL（稀溶液）
    if (gPer100g > 0) return (gPer100g * 10 / M) * 1000;
  }
  if (typeof spec.log_k === "number" && Number.isFinite(spec.log_k)) {
    const ksp = Math.pow(10, spec.log_k);
    if (ksp > 0) return Math.sqrt(ksp) * 1000;
  }
  return null;
}

/**
 * LSW 熟化速率常数 K（m³/s）：r³ = r₀³ + K·t。
 *
 * K = (8/9)·γ·V_m²·D·C∞ / (R·T)（Lifshitz–Slyozov–Wagner，扩散控制）。
 * γ 来自事实层的晶体生长文献汇编值；缺 γ 的相**不参与熟化**（不猜界面能）。
 */
export function lswRateConstantM3S(spec: PrecipitateSpec, tempK: number): number | null {
  const gamma = spec.aging?.interfacial_energy_j_m2;
  if (!(typeof gamma === "number" && gamma > 0)) return null;
  const M = spec.molar_mass_g_mol;
  const rho = spec.density_g_ml;
  if (!(M > 0) || !(rho > 0)) return null;
  const vm = M / rho / 1e6; // cm³/mol → m³/mol
  const d = spec.aging?.monomer_diffusivity_m2_s ?? 1e-9;
  const cs = equilibriumConcentrationMolM3(spec, tempK);
  if (cs === null || !(cs > 0) || !(d > 0)) return null;
  return (8 / 9) * gamma * vm * vm * d * cs / (8.314 * Math.max(1, tempK));
}

/**
 * 陈化一拍：粒径按 LSW 粗化、AgCl 类光敏相按一阶变暗。
 *
 * 只改 `d50_mm` 与显示 `color`，**不改 mol/质量**——熟化是"小颗粒溶解、大颗粒长大"的
 * 净效果，总质量守恒；光敏只改显示色（D-014-06）。
 * 返回同一引用表示本拍无变化，避免每帧重建数组。
 */
export function agePrecipitates(
  list: readonly PrecipitateEntry[] | undefined,
  dtS: number,
  tempK: number,
  specs: Record<string, PrecipitateSpec>,
): PrecipitateEntry[] | undefined {
  if (!list || list.length === 0 || !(dtS > 0)) return list as PrecipitateEntry[] | undefined;
  let changed = false;
  const out = list.map((p) => {
    const spec = specs[p.compound_id];
    if (!spec) return p;
    let next = p;
    const age = (p.age_s ?? 0) + dtS;
    if (age !== p.age_s) { next = { ...next, age_s: age }; changed = true; }
    // Ostwald 熟化：r³ 线性增长，粒径只增不减
    const K = lswRateConstantM3S(spec, tempK);
    if (K && K > 0 && p.d50_mm > 0) {
      const r0 = p.d50_mm / 2000; // d50 mm → 半径 m
      const r = Math.cbrt(r0 * r0 * r0 + K * dtS);
      const d50 = r * 2000;
      if (d50 > p.d50_mm * 1.0005) { next = { ...next, d50_mm: d50 }; changed = true; }
    }
    // 光敏：从卡上的本色向暗色一阶趋近（AgCl 见光析银）
    const photo = spec.photochromic;
    if (photo && photo.t50_s > 0) {
      const f = 1 - Math.exp(-age / photo.t50_s);
      const color = lerpHex(spec.color, photo.dark_color, f);
      if (color !== next.color) { next = { ...next, color }; changed = true; }
    }
    return next;
  });
  return changed ? out : (list as PrecipitateEntry[]);
}

/* ───────────────────────── 活泼金属 + 水：计量终态 ───────────────────────── */

/**
 * 计量终态规则（reaction_rules 卡的 endpoint 原样传入，前端只消费不改数）。
 *
 * 为什么单独一条通道而不走 `dissolveStep`：金属钠在水里**不溶解**，它反应。
 * 溶解是「固 ⇌ 溶」的平衡（Noyes–Whitney + 溶解度曲线），反应是不可逆的计量终态，
 * 硬塞进溶解模型只会逼我们编一个假的溶解度曲线。
 *
 * 口径（见 decisions/device-gas.md，D-011-18）：
 * - 计量由 `reactants_compounds` / `products_compounds` / `gas_product` 精确给出；
 * - 限量试剂 = 金属与水各自算一遍，取小的那个（水不够时金属会剩在瓶底）；
 * - 放热 = `heat_kJ_per_extent × extent`，交给求解器记温升（前端不算比热）；
 * - **速率是定性的**：卡上写 `violent`，就按特征时间 τ≈2.5 s 一阶趋近终态。
 *   这不是拟合出来的动力学常数，而是「现象级」的时间尺度，卡里已注明。
 */
export interface MetalEndpoint {
  reactants_compounds: Record<string, number>;
  solvent_compound: string;
  products_compounds: Record<string, number>;
  gas_product?: { compound_id: string; mol_per_extent: number };
  heat_kJ_per_extent: number;
  qualitative?: { rate?: string; flame?: string; note?: string };
}

export interface MetalStepOutcome {
  contents: ContentsEntry[];
  solids: SolidEntry[];
  volume_mL: number;
  /** 本步反应进度 mol（= 每单位反应式的「一锅」数） */
  extent: number;
  /** 本步消耗的金属摩尔数（HUD/报告用） */
  metalMol: number;
  /** 本步生成的气体摩尔数 */
  gasMol: number;
  /** 本步放热 J（负 = 放热，与 pendingHeatJ 的口径一致：正为吸热） */
  heat_J: number;
}

/** 现象级时间常数：卡上的 rate 是定性词，映射到「多久反应完」的量级，不假装是 k。 */
export function metalRateTauS(rate: string | undefined): number {
  switch (rate) {
    case "violent": return 2.5;
    case "fast": return 8;
    case "moderate": return 25;
    case "slow": return 90;
    default: return 10;
  }
}

export interface MetalStepArgs {
  contents: ContentsEntry[];
  solids: SolidEntry[];
  volume_mL: number;
  endpoint: MetalEndpoint;
  /** 摩尔质量 g/mol（来自 compound 卡；缺失返回 null → 无法计量，本步不动） */
  molarMassOf: (compoundId: string) => number | null;
  /** 已溶产物的表观密度 g/mL（晶体密度优先；缺失按 1.0，误差 ≤3%） */
  apparentDensityOf: (compoundId: string) => number;
  /** 瓶里的水质量 g（= 溶液体积 − 溶质表观体积，与溶解度口径同一来源） */
  waterG: number;
  dtS: number;
  /** 特征时间 s；缺省按 endpoint.qualitative.rate 取 */
  tauS?: number;
}

/**
 * 活泼金属入水一步：按化学计量消耗金属与水、生成碱与氢气、放热。
 *
 * 返回 null 表示「瓶里没有可反应的金属」或「没有水」——调用方据此不改状态。
 * 有金属但这一拍只反应了极小一截时也返回结果（extent 可能为 0），
 * 便于调用方统一处理气泡/焰色的衰减。
 */
export function metalReactionStep(args: MetalStepArgs): MetalStepOutcome | null {
  const { contents, solids, endpoint, dtS } = args;
  if (!(dtS > 0) || solids.length === 0) return null;
  if (!(args.volume_mL > 0.05)) return null;

  const mWater = args.molarMassOf(endpoint.solvent_compound);
  if (!mWater || !(mWater > 0)) return null;
  // 水量由调用方按「总体积 − 溶质表观体积」给出（与溶解度/天平同一口径）。
  // 没有显式 water 条目的稀酸也照样有水——「找不到 water 条目就不反应」是错的。
  const nWater = Math.max(0, args.waterG) / mWater;
  const nuWater = endpoint.reactants_compounds[endpoint.solvent_compound] ?? 0;

  // 逐个反应物算「按它自己算能走多远」，取最小 —— 限量试剂
  let extentMax = Number.POSITIVE_INFINITY;
  const metalTerms: Array<{ id: string; nu: number; mass: number; M: number; idx: number }> = [];
  for (const [id, nu] of Object.entries(endpoint.reactants_compounds)) {
    if (!(nu > 0) || id === endpoint.solvent_compound) continue;
    const idx = solids.findIndex((s) => s.compound_id === id && s.mass_g > 1e-9);
    if (idx < 0) continue;
    const M = args.molarMassOf(id);
    if (!M || !(M > 0)) continue;
    const mass = solids[idx]!.mass_g;
    metalTerms.push({ id, nu, mass, M, idx });
    extentMax = Math.min(extentMax, mass / (nu * M));
  }
  if (metalTerms.length === 0) return null;
  if (nuWater > 0) extentMax = Math.min(extentMax, nWater / nuWater);
  if (!Number.isFinite(extentMax) || extentMax <= 0) return null;

  // 一阶趋近终态：τ 由「剧烈程度」定性给出；小步长下 dExtent ≈ extentMax·dt/τ，
  // 反应物快耗尽时自然变慢（剩得越少、能走的越少）——不另设「反应速率常数」。
  const tau = Math.max(0.2, args.tauS ?? metalRateTauS(endpoint.qualitative?.rate));
  let extent = extentMax * (1 - Math.exp(-dtS / tau));
  // 不可逆反应没有「残余平衡浓度」：这一拍过后金属剩不到 1 mg（天平分辨力以下）
  // 就直接走到头。不这么做，指数尾巴会让瓶底永远剩几微克钠——真实里那块钠早就没了。
  const leftAfter = metalTerms.reduce(
    (m, t) => Math.min(m, t.mass - extent * t.nu * t.M), Number.POSITIVE_INFINITY,
  );
  if (leftAfter < 0.001) extent = extentMax;
  if (!(extent > 0)) {
    return {
      contents, solids, volume_mL: args.volume_mL,
      extent: 0, metalMol: 0, gasMol: 0, heat_J: 0,
    };
  }

  const outSolids = solids.map((s) => ({ ...s }));
  let metalMol = 0;
  for (const t of metalTerms) {
    const dm = extent * t.nu * t.M;
    outSolids[t.idx]!.mass_g = Math.max(0, outSolids[t.idx]!.mass_g - dm);
    metalMol += extent * t.nu;
  }

  let out = contents;
  let volume = args.volume_mL;
  // 水被消耗：体积按质量/密度扣（水 ρ=1.0 g/mL，即 1 g = 1 mL）
  if (nuWater > 0) {
    const dmWater = extent * nuWater * mWater;
    out = addMoles(out, endpoint.solvent_compound, -extent * nuWater, -dmWater / 1000);
    volume = Math.max(0, volume - dmWater);
  }
  // 产物溶进溶液：mol 进账 + 表观体积进账（NaOH 2.13 g/mL、KOH 2.04 g/mL）
  for (const [id, nu] of Object.entries(endpoint.products_compounds)) {
    if (!(nu > 0)) continue;
    const M = args.molarMassOf(id);
    if (!M || !(M > 0)) continue;
    const dm = extent * nu * M;
    const dVml = dm / Math.max(0.05, args.apparentDensityOf(id));
    out = addMoles(out, id, extent * nu, dVml / 1000);
    volume += dVml;
  }

  const gasMol = extent * Math.max(0, endpoint.gas_product?.mol_per_extent ?? 0);
  const heat_J = endpoint.heat_kJ_per_extent * 1000 * extent;

  return {
    contents: out,
    solids: outSolids.filter((s) => s.mass_g > 1e-9),
    volume_mL: volume,
    extent,
    metalMol,
    gasMol,
    heat_J,
  };
}

/* ───────────────── 滤饼纯度（016，D-016-15）───────────────────────────────── */

export interface CakePurity {
  /** 晶体质量 g（origin=crystal，水合物口径） */
  crystal_g: number;
  /** 夹带母液干后残留 g（无水物口径）：持液体积 × 母液浓度 */
  carryover_dry_g: number;
  /** 不溶固体 g（未溶的试剂粉末，不是晶体也不是沉淀） */
  insoluble_g: number;
  /** 沉淀 g（014 的固相，单独列，不从分母里偷偷拿掉） */
  precipitate_g: number;
  /** 持液体积 mL */
  hold_up_mL: number;
  /**
   * 纯度 = 晶体 /（晶体 + 夹带母液干后残留 + 不溶固体 + 沉淀）。
   *
   * 三个分量各有独立来源：晶体来自生长质量账，夹带来自洗涤后的持液账，
   * 不溶物来自固相分账。因此它不是「1 减去某个猜的数」——
   * 洗得干不干净、滤纸上的渣有没有刮进去，都会让这个数动。
   */
  purity: number;
  /** 干后（持液蒸发完）的纯度：重结晶的对照项，湿饼与干饼不是同一个数 */
  dry_purity: number;
}

export function cakePurityOf(
  filter: {
    cake_g?: number; crystal_g?: number; precipitate_g?: number;
    holdUp?: readonly ContentsEntry[]; holdUp_mL?: number;
  } | undefined,
  specs: readonly SolidSpec[],
): CakePurity | null {
  if (!filter) return null;
  const cake = filter.cake_g ?? 0;
  if (cake <= 1e-9 && (filter.crystal_g ?? 0) <= 1e-9) return null;
  const crystal = Math.max(0, filter.crystal_g ?? 0);
  const precip = Math.max(0, filter.precipitate_g ?? 0);
  const insoluble = Math.max(0, cake - crystal - precip);

  // 夹带母液里的溶质：按每条的非水组分的摩尔量折无水物。
  // 水不算杂质——烘干就没了；把它算进去会让「湿饼」永远不纯。
  let carry = 0;
  for (const c of filter.holdUp ?? []) {
    if (c.compound_id === "water") continue;
    const spec = specs.find((s) => s.compound_id === c.compound_id);
    const mAnh = spec ? molarMassAnhydrous(spec) : 0;
    if (!(mAnh > 0)) continue;
    carry += Math.max(0, c.concentration_mol_L * c.volume_L) * mAnh;
  }

  const solids = crystal + carry + insoluble + precip;
  const drySolids = crystal + insoluble + precip;
  return {
    crystal_g: crystal,
    carryover_dry_g: carry,
    insoluble_g: insoluble,
    precipitate_g: precip,
    hold_up_mL: filter.holdUp_mL ?? 0,
    purity: solids > 1e-12 ? crystal / solids : 0,
    dry_purity: drySolids > 1e-12 ? crystal / drySolids : 0,
  };
}

/* ───────────────── 重结晶（016，D-016-15）──────────────────────────────────── */

/** 滤饼持液率 mL/g（与 `HOLDUP_ML_PER_G` 同一口径：1 g 湿饼带 1.2 mL 母液）。 */
export const CAKE_HOLDUP_ML_PER_G = 1.2;

export interface RecrystallizeResult {
  /** 重结晶后回收的晶体 g（水合物口径） */
  crystal_g: number;
  /** 随持液带走的杂质 g（夹带母液干后残留 + 不溶物） */
  carryover_dry_g: number;
  insolubles_g: number;
  /** 损失在母液里的晶体 g（该温度下的饱和溶解量，不是随便设的损耗率） */
  lost_g: number;
  purity: number;
  dry_purity: number;
}

/**
 * 一轮重结晶：滤饼 → 加溶剂加热全溶 → 冷却到 `temperature_K` 析出 → 再过滤。
 *
 * 三件事都是物理给的，不是拟合参数：
 * ① 溶多少：投进去的晶体全部进液（热溶剂的作用就是这个）；
 * ② 损失多少：冷却到终点温度时母液**必然**还饱和溶解 `c_sat(T)·水/100` 那么多，
 *    这部分拿不回来——收率因此每轮下降，这是重结晶的代价，不是 bug；
 * ③ 杂质去哪：不溶物与新母液里的可溶杂质都留在液相，过滤后只随持液带走
 *    `持液体积/溶剂体积` 那一份。所以每轮纯度上升、杂质总量下降。
 *
 * 与洗涤（`washHoldUp`）的区别：洗涤只置换持液、晶体一点不少；重结晶要溶解再析出，
 * 晶体必然损失一部分。两者都能提纯，但只有后者能改晶习、去包藏。
 */
export function recrystallizeCake(
  filter: {
    crystal_g?: number; cake_g?: number; precipitate_g?: number;
    holdUp?: readonly ContentsEntry[]; holdUp_mL?: number;
  },
  spec: SolidSpec,
  opts: { solvent_mL: number; temperature_K: number; dissolve_temperature_K?: number },
): RecrystallizeResult | null {
  const crystal = Math.max(0, filter.crystal_g ?? 0);
  if (crystal <= 1e-9) return null;
  const solvent = Math.max(1e-6, opts.solvent_mL);
  const mAnh = molarMassAnhydrous(spec);
  const mHyd = Math.max(1e-6, spec.molar_mass_g_mol);

  // ① 全溶：晶体折无水物。热溶剂能不能溶完是**硬条件**——
  //    溶不完就不叫重结晶（那是「洗了洗」），返回 null 让调用方如实处理。
  const anhydrous = crystal * (mAnh / mHyd);
  const tHot = opts.dissolve_temperature_K ?? 373.15;
  const csHot = saturationAnhydrousPer100g(spec, tHot);
  if (!Number.isFinite(csHot) || (csHot / 100) * solvent < anhydrous) return null;
  // ② 终点温度下留在母液里的那一份（饱和溶解量，按溶剂质量计）
  const cs = saturationAnhydrousPer100g(spec, opts.temperature_K);
  const lostAnhydrous = Number.isFinite(cs) ? Math.min(anhydrous, (cs / 100) * solvent) : 0;
  const recoveredAnhydrous = Math.max(0, anhydrous - lostAnhydrous);
  const recoveredHyd = recoveredAnhydrous * (mHyd / mAnh);

  // ③ 杂质：原持液里的 + 不溶物，全部进了新母液，只按持液比例被带走
  let impurity = Math.max(0, filter.cake_g ?? 0) - crystal - Math.max(0, filter.precipitate_g ?? 0);
  for (const c of filter.holdUp ?? []) {
    if (c.compound_id === "water") continue;
    const s = c.compound_id === spec.compound_id ? spec : undefined;
    const m = s ? molarMassAnhydrous(s) : 0;
    if (m > 0) impurity += Math.max(0, c.concentration_mol_L * c.volume_L) * m;
  }
  impurity = Math.max(0, impurity);
  const holdMl = recoveredHyd * CAKE_HOLDUP_ML_PER_G;
  const carry = impurity * Math.min(1, holdMl / solvent);

  const total = recoveredHyd + carry;
  return {
    crystal_g: recoveredHyd,
    carryover_dry_g: carry,
    insolubles_g: 0,
    lost_g: lostAnhydrous * (mHyd / mAnh),
    purity: total > 1e-12 ? recoveredHyd / total : 0,
    dry_purity: recoveredHyd > 1e-12 ? 1 : 0,
  };
}

/* ───────────────── 冰浴：环境温度来自浴温（016，D-016-12）──────────────────── */

/**
 * 容器所处的环境温度：默认室温；坐在浴里时是**浴温**。
 *
 * 浴温不是常数：冰浴自己也在走同一本热账（冰熔化吸 333.55 J/g，未化完就钉在
 * 273.15 K）。所以「冰浴让容器降温」不是一条特判，而是「容器跟一个正在被冰
 * 钉住的浴换热」——浴温是算出来的，这里只负责读它。
 */
export function envTemperatureKOf(
  item: { bath_of?: { bath_id: string } | undefined },
  items: readonly { instance_id: string; temperature_K?: number }[],
  fallbackK: number,
): number {
  const bathId = item.bath_of?.bath_id;
  if (!bathId) return fallbackK;
  const bath = items.find((i) => i.instance_id === bathId);
  const t = bath?.temperature_K;
  return typeof t === "number" && Number.isFinite(t) ? t : fallbackK;
}

/* ───────────────── 固相形态：悬浮/沉降与凝胶（016 补章 · 晶体）──────────────────── */

/**
 * 凝胶阈值按**晶习**分档，不用一个常数。
 *
 * 一根针的长径比 10 以上，搭桥锁住母液所需的固相分数远低于等轴颗粒——同一杯
 * 8 % 固相的胆矾立方晶是「一堆沙」，10 % 的醋酸钠针晶却已经倒不出来。
 *
 * 来源（写进 CREDITS）：
 * - 等轴档 0.30：悬浮体屈服应力起始 φ≥0.2–0.3（Castruccio et al. 2010; Del Gaudio
 *   et al. 2013），临界固相分数 Φc≈0.33–0.40（Liu et al. 2018, J. Non-Cryst. Solids
 *   493:65，BOF 渣流变实测）；
 * - 针状/枝晶档 0.12：枝晶 entanglement 形成 coherent mush 的固相分数显著低于等轴
 *   （Ludwig et al. 2005, Al-Cu 合金流变）；
 * - 片状档 0.18：长径比介于两者之间，按档插值。
 */
export const PHI_GEL_BY_HABIT: Record<string, number> = {
  needle: 0.12, dendrite: 0.12,
  plate: 0.18,
  cubic: 0.30, octahedral: 0.30, prismatic: 0.30, powder: 0.30,
};

/** 某个晶体相的悬浮/沉降分布（派生量，不进质量账）。 */
export interface SolidFormSettleEntry {
  compound_id: string;
  habit: string;
  d50_mm: number;
  /** Stokes 终端速度 mm/s：物理层给，渲染只读（D-017-01） */
  v_mm_s: number;
  /** 仍悬浮的质量 g（时间积分状态） */
  suspended_g: number;
  /** 已沉底的质量 g = 晶体总质量 − suspended_g */
  settled_g: number;
}

/** 容器级固相分数与凝胶判据。 */
export interface SolidFormSlurry {
  phi: number;
  phi_gel: number;
  gelled: boolean;
  /** 质量最大的晶体相晶习；无晶体时 null */
  habit: string | null;
}

/** `solidFormStep` 的出口：全部为派生量，不改变任何质量/收率/溶解度读数。 */
export interface SolidForm {
  settle: SolidFormSettleEntry[];
  slurry: SolidFormSlurry;
}

const EMPTY_SOLID_FORM: SolidForm = {
  settle: [],
  slurry: { phi: 0, phi_gel: 0, gelled: false, habit: null },
};

/**
 * 推进一拍的固相形态：Stokes 沉降 + 搅拌再悬浮 + 固相分数。
 *
 * 时间积分用解析解而不是逐帧累乘，保证与帧率无关：
 * 静置时 `sup ← sup·e^(−v·dt/H)`（Stokes 沉降的指数解，τ = H/v）；
 * 搅拌时 `sup ← sup + (m−sup)·(1−e^(−dt/τ_s))`，`τ_s` 随转速缩短。
 *
 * `levelHeightMm` 是液柱高（几何量，由调用方按容器形状给）；缺省 50 mm 并在注释
 * 说明——没有几何时按典型烧杯液柱，调用方应从 `liquidHeightMm` 传入真值。
 */
export function solidFormStep(
  item: SolidContainer & { solidForm?: SolidForm },
  specs: Record<string, SolidSpec>,
  dtS: number,
  opts: { stirRateRadS?: number; levelHeightMm?: number } = {},
): SolidForm {
  // 聚合晶体相（同一物质可能有多条 solids 记录）：质量求和、d50 质量加权。
  const byId = new Map<string, { mass: number; d50w: number }>();
  for (const s of item.solids) {
    if (s.origin !== "crystal" || s.mass_g <= 1e-9) continue;
    const d50 = s.d50_mm ?? s.d32_mm ?? 0.5;
    const e = byId.get(s.compound_id) ?? { mass: 0, d50w: 0 };
    e.mass += s.mass_g;
    e.d50w += s.mass_g * d50;
    byId.set(s.compound_id, e);
  }
  if (byId.size === 0) return EMPTY_SOLID_FORM;

  const rhoL = item.volume_mL > 1e-6
    ? Math.max(0.5, solutionMassG(item, specs) / item.volume_mL)
    : WATER_DENSITY_G_ML;
  const levelMm = Math.max(1, opts.levelHeightMm ?? 50);
  const rate = Math.max(0, opts.stirRateRadS ?? 0);
  // 无液体 = 干堆：没有浆料，没有悬浮，没有凝胶（表面皿上的晶体就属于这一档）
  const vLiquid = Math.max(0, item.volume_mL);
  const dry = vLiquid <= 1e-6;
  // 搅拌时间常数：强搅 0.35 s 就把杯底搅浑；**不搅就没有这一项**——
  // 静止时本该按 Stokes 沉下去，若把「搅起」留一个非零底数，粗晶永远沉不到底。
  const tauStir = 1 / (0.8 + 2 * rate);
  const stirF = rate > 0 && dtS > 0 ? 1 - Math.exp(-dtS / tauStir) : 0;

  const prev = item.solidForm;
  const settle: SolidFormSettleEntry[] = [];
  let vCrystal = 0;
  let heaviest: { mass: number; habit: string } | null = null;

  for (const [id, agg] of byId) {
    const spec = specs[id];
    const rhoC = spec?.crystal_density_g_ml ?? 2.0;
    const habit = spec?.habit ?? "powder";
    const d50 = agg.mass > 1e-12 ? agg.d50w / agg.mass : (spec?.d32_mm ?? 0.5);
    const v = stokesSettlingMmS(d50, rhoC, rhoL);
    const prevEntry = prev?.settle.find((s) => s.compound_id === id);
    const prevSup = prevEntry?.suspended_g ?? 0;
    // 上一拍的晶体总量：只有**这一拍新长出来的**才算「刚析出、先悬着」。
    // 用 prevSup 反推会把「已经沉底的」误当成新晶体，每拍重新悬起，永远不会沉降。
    const prevMass = prevEntry ? prevEntry.suspended_g + prevEntry.settled_g : 0;
    let sup: number;
    if (dry) {
      // 没有液体就没有「悬浮」这回事：全部落底。表面皿上那一堆晶体就是这种状态，
      // 若沿用液柱积分，会按 τ=H/v 慢慢往下「沉」，读起来像杯子在渗水。
      sup = 0;
    } else {
      // 静置：指数沉降，到 τ=H/v 时间尺度沉掉约 63 %
      const settleF = dtS > 0 && v > 0 ? Math.exp(-(v * dtS) / levelMm) : 1;
      sup = Math.min(agg.mass, Math.max(0, prevSup)) * settleF;
      // 新析出的晶体先悬着（刚成核的晶粒最细），搅拌把它彻底搅匀
      const fresh = Math.max(0, agg.mass - prevMass);
      if (fresh > 0) sup += fresh;
      sup += (agg.mass - sup) * stirF;
      sup = Math.min(agg.mass, Math.max(0, sup));
    }
    settle.push({
      compound_id: id, habit, d50_mm: d50, v_mm_s: v,
      suspended_g: sup, settled_g: Math.max(0, agg.mass - sup),
    });
    vCrystal += agg.mass / rhoC;
    if (!heaviest || agg.mass > heaviest.mass) heaviest = { mass: agg.mass, habit };
  }

  // φ 是**浆料**的固相体积分数，分母必须是浆料体积（晶体 + 液体）。
  // 没有液体就不存在浆料——表面皿上那一堆干晶体若按 φ=1 计，会被判成凝胶：
  // 渲染成「整杯连片凝固」，倾倒也被误锁。干堆的正确描述是「全部落底」，不是「凝胶」。
  const phi = dry ? 0 : vCrystal / (vCrystal + vLiquid);
  const habit = heaviest?.habit ?? null;
  const phiGel = habit ? (PHI_GEL_BY_HABIT[habit] ?? 0.30) : 0;
  return {
    settle,
    slurry: { phi, phi_gel: phiGel, gelled: habit !== null && phi >= phiGel, habit },
  };
}
