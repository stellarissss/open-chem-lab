/**
 * benchSolids.ts — 溶液 + 未溶固体的内容模型（spec-010 地基）
 *
 * 为什么单独一层：008 的容器内容只有「已溶溶液」，装不下「加了 2 g，只溶了 1.2 g」。
 * 称量的本质就是两栏之间的搬运，所以内容模型扩成 contents（已溶）+ solids（未溶），
 * 质量与体积都由这两栏算出来——不新增任何独立计数器，避免第二个真理源。
 *
 * 口径（写入 01 §5.3）：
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
}

export interface ContentsEntry {
  compound_id: string;
  concentration_mol_L: number;
  volume_L: number;
}

export interface SolidEntry {
  compound_id: string;
  mass_g: number;
  d32_mm: number;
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
    const mass = c.concentration_mol_L * c.volume_L * spec.molar_mass_g_mol;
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
    m += c.concentration_mol_L * c.volume_L * spec.molar_mass_g_mol;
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
 * 溶解演化一步：Noyes–Whitney 传质 + 溶解度上限 + 过饱和析出。
 *
 * - 传质系数 k_c 由 Ranz–Marshall 给（搅拌提高颗粒-流体滑移速度 → Re ↑ → Sh ↑）；
 * - 溶解度上限 C_s 来自事实层曲线，**求解器不参与饱和判定**（01 §5.3 职责分离）；
 * - C_b > C_s（过饱和）时按差额析出，析出量受已溶量限制——石膏升温即走这条路径；
 * - 溶解吸热按 van't Hoff 斜率反算的 ΔH 计入（正为吸热，降温）。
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
  const water = waterMassG(item.contents, specs);
  if (item.volume_mL <= 0.05 || water <= 0 || item.solids.length === 0) return unchanged;

  let contents = item.contents;
  let solids = item.solids.map((s) => ({ ...s }));
  let volume = item.volume_mL;
  let dissolved = 0;
  let precipitated = 0;
  let heat = 0; // J，正为吸热（溶液降温），负为放热

  // 搅拌：棒端圆周速度 = ω × 回转半径（棒在杯内偏离轴心约 20 mm），
  // 再按 STIR_SLIP_RATIO 折算为颗粒-流体等效滑移速度（表现层近似，见 benchPhysics）
  const slip = stirRateRadS * 0.02 * STIR_SLIP_RATIO;

  for (const solid of solids) {
    if (solid.mass_g <= 1e-9) continue;
    const spec = specs[solid.compound_id];
    if (!spec) continue;
    const cs = solubilityAt(spec.solubility_curve, item.temperature_K); // g / 100 g 水
    const dissolvedG = molesOf(contents, solid.compound_id) * spec.molar_mass_g_mol;
    const cbPer100g = (dissolvedG / water) * 100;
    // 溶解焓：由溶解度曲线的 van't Hoff 斜率反算（不另签裸常数）。
    // 正 = 吸热（多数盐），负 = 放热（如石膏在低温段）。单点曲线斜率无从谈起 → 0。
    const dh_kJ_mol = dissolutionEnthalpyKJPerMol(spec.solubility_curve, item.temperature_K);

    if (cbPer100g < cs) {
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
      const dVFull = dmFull / spec.crystal_density_g_ml;
      const dm = roomMl <= 1e-6 || dVFull <= 0
        ? 0 : (dVFull > roomMl ? dmFull * (roomMl / dVFull) : dmFull);
      if (dm <= 1e-9) continue;
      const dVml = dm / spec.crystal_density_g_ml;
      solid.mass_g -= dm;
      volume += dVml;
      contents = addMoles(contents, solid.compound_id, dm / spec.molar_mass_g_mol, dVml / 1000);
      dissolved += dm;
      if (Number.isFinite(dh_kJ_mol)) heat += (dm / spec.molar_mass_g_mol) * dh_kJ_mol * 1000;
    } else if (cbPer100g > cs + 1e-9) {
      // 过饱和：超出溶解度的部分析出为固体（石膏升温的真实行为）
      const excessG = Math.min(dissolvedG, ((cbPer100g - cs) / 100) * water);
      if (excessG <= 1e-9) continue;
      const dVml = excessG / spec.crystal_density_g_ml;
      solid.mass_g += excessG;
      volume = Math.max(0.0, volume - dVml);
      contents = addMoles(contents, solid.compound_id, -excessG / spec.molar_mass_g_mol, -dVml / 1000);
      precipitated += excessG;
      // 结晶放热 = 溶解吸热的逆过程
      if (Number.isFinite(dh_kJ_mol)) heat -= (excessG / spec.molar_mass_g_mol) * dh_kJ_mol * 1000;
    }
  }

  solids = solids.filter((s) => s.mass_g > 1e-9);
  return {
    contents: dissolved > 0 || precipitated > 0 ? contents : item.contents,
    solids,
    volume_mL: volume,
    dissolved_g: dissolved,
    precipitated_g: precipitated,
    heat_J: heat,
  };
}

/** 液面是否够得着未溶固体（有液才溶；干粉堆在空瓶里不会自己消失）。 */
export function hasLiquid(item: SolidContainer): boolean {
  return item.volume_mL > 0.05;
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
): { volume_mL: number; precipitates: PrecipitateEntry[] } {
  let volume = volume_mL;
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

/* ───────────────────────── 活泼金属 + 水：计量终态 ───────────────────────── */

/**
 * 计量终态规则（reaction_rules 卡的 endpoint 原样传入，前端只消费不改数）。
 *
 * 为什么单独一条通道而不走 `dissolveStep`：金属钠在水里**不溶解**，它反应。
 * 溶解是「固 ⇌ 溶」的平衡（Noyes–Whitney + 溶解度曲线），反应是不可逆的计量终态，
 * 硬塞进溶解模型只会逼我们编一个假的溶解度曲线。
 *
 * 口径（写进 01 §5.3）：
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
