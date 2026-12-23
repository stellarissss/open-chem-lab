/**
 * benchDevice.ts — 装置的密封、压强与损毁演化（spec-011 第 5–11 步）
 *
 * 这一层是 011 的「后果引擎」：接口的密封质量、顶空里的气体与压强、器壁的干烧与热震，
 * 全都在这里按真实 dt 推进。它**不碰渲染**，也不碰求解——温度由求解/加热给出，
 * 颜色由求解给出，这一层只回答四个问题：
 *
 *   1. 这个口漏多少？（缝流/孔口流取小值，q=0 时是洞不是缝）
 *   2. 顶空里现在多大气压？（水蒸气 + 不凝气 + 热膨胀）
 *   3. 塞子什么时候被顶飞？（压强 × 塞子截面积 > 摩擦力）
 *   4. 玻璃什么时候裂？（干烧越过应变点累积损伤 / 有效温差越过热震极限）
 *
 * 与 `devicePhysics.ts` 的分工：那边是**无状态纯函数**（单点公式，可被任意调用），
 * 这边是**有状态积分器**（把公式串成时间演化并产生事件）。公式一律来自那边，不重写。
 */
import {
  BOROSILICATE_3_3, P_ATM_PA, R_J_PER_MOL_K, SODA_LIME, absolutePressurePa, bubbleRatePerS,
  damageStep, dryWallStepC, effectiveDeltaTK, gapHeightMm, headspaceMl, innerWallTempC,
  gasTransferStep, leakAreaMm2, leakFlowM3S, sampleJoint, saturationVaporPressureKPa, stopperEjection,
  thermalShockCrack,
  type GlassMaterial, type JointKind, type PortKind,
} from "./devicePhysics";

/** 一个口当前的密封状态。敞口（open_to_air）不是「q=0 的塞子」，而是根本没有塞子。 */
export interface PortSeal {
  port_id: string;
  kind: PortKind;
  /** 对端口（已连接时）；null = 空着 */
  joined_to: string | null;
  /** 密封质量 0..1。敞口时无意义（置 0）。 */
  seal_quality: number;
  /** 是否与大气直接连通（敞口/无塞） */
  open_to_air: boolean;
  /** 有效漏孔面积 mm²（由 q 与周长算出；敞口时为口径面积） */
  leak_area_mm2: number;
  /**
   * 缝长 mm（= 接口周长）。
   * 漏率对周长是**一次方**关系，对缝高是三次方：拿 `sqrt(面积)` 当周长会把漏率
   * 低估一个数量级（πd 与 4√(πd·h) 差 25 倍），表现就是「明明在漏，气泡却半天一个」。
   */
  perimeter_mm: number;
  /** 接合种类（决定是否橡胶塞、是否玻璃磨口） */
  joint: JointKind | null;
}

/** 装置里一个容器的可演化状态。 */
export interface VesselDevice {
  instance_id: string;
  capacity_mL: number;
  /** 液面以下体积 mL（求解侧给的） */
  liquid_mL: number;
  temperature_K: number;
  /** 器壁干烧温度 °C：有液时被液膜钳制在 100 °C 附近，无液时才真的升温 */
  dry_wall_c: number;
  /** 损伤累积 0..1，到 1 = 裂 */
  damage: number;
  status: "intact" | "cracked" | "broken";
  material: "borosilicate_3_3" | "soda_lime";
  ports: PortSeal[];
  /** 顶空气体摩尔数（`vapor` 由 Antoine 独立计算，账上记 0） */
  gas: { air: number; vapor: number; co2: number; h2: number };
  /** 表压 kPa（正 = 内压高） */
  gauge_kPa: number;
  /** 是否正在被加热 */
  heating: boolean;
  /** 正在作用的加热功率 W（来自热源卡；干烧器壁升温必须用它，不能写死 300 W） */
  power_W: number;
  /** 正在接触的冷表面温度 °C（热震判据的冷侧；撤灯后骤冷/冷水淋洗） */
  contact_c: number;
  /** 裂纹已存在的时长 s（0.15 s 后贯穿 → broken） */
  crack_age_s: number;
  /** 塞子被顶飞的阈值 kPa（由卡给；无塞 = Infinity） */
  stopper_hold_kPa: number;
  /** 塞子受力面积 mm²（塞子上径圆面积） */
  stopper_area_mm2: number;
  /** 塞子质量 g */
  stopper_mass_g: number;
  /** 器皿自重 g（干烧热容用；火焰只作用于底部受热区，见 dryWallStepC） */
  empty_mass_g: number;
  /** 器材卡签核的应变点/热震极限（瓷坩埚等耐热材质优先于玻璃表，避免套用玻璃应变点） */
  strain_point_K?: number;
  thermal_shock_limit_K?: number;
  /**
   * 导气出口（011 集气/水封）：接了导管的容器不是密封容器，气从管口走。
   * `backPressurePa` 是管口上方水柱的静压——插进水里就得先把水顶开才冒泡。
   * 没有这个字段 = 没接导管 = 只能从接合缝漏。
   */
  outlet?: {
    tubeDiaMm: number;
    tubeLengthMm: number;
    /** 管口以上的水柱压（Pa）：插在水里才有，越深越大 */
    backPressurePa: number;
    /** 管口的世界坐标（mm）：DEV 钩子与「气泡从这里冒」共用，不必各算一遍 */
    x_mm: number;
    y_mm: number;
    z_mm: number;
  };
}

export type DeviceEventType =
  | "leak_bubble" | "stopper_eject" | "glass_crack" | "glass_burst" | "relief"
  /** 气体经导管离开容器（集气/水封的「进气」来源） */
  | "gas_out"
  /** 冷却时顺导管把空气吸回来（同一根管子两个方向都通） */
  | "gas_in"
  /** 管口浸在水里、负压超过水柱能顶住的高度 → 水被吸上来（倒吸发生中） */
  | "back_suck";

export interface DeviceEvent {
  type: DeviceEventType;
  instance_id: string;
  /** 气泡速率 个/s 或 表压 kPa（不同事件取不同字段） */
  rate_per_s?: number;
  /** 实际漏气体积流率 mL/s（连续冒泡/嘶嘶用；比气泡个数更有物理意义） */
  flow_mL_s?: number;
  gauge_kPa?: number;
  /** 塞飞初速 mm/s（向上） */
  eject_mm_s?: number;
  /** 裂纹起点（器皿局部 mm，原点底部中心） */
  crack_at?: { x: number; y: number };
  /** 损伤值（裂纹/爆裂时给出，供视觉决定烈度） */
  severity?: number;
  /** gas_out：本步离开的摩尔数、其中 CO₂ 的摩尔分数、折算体积流率 mL/s */
  mol?: number;
  fraction?: number;
  /** gas_out：H₂ 的摩尔分数（与 fraction 同一把尺子，两者互不挤占） */
  h2_fraction?: number;
  /** back_suck：水柱能顶住的负压上限（Pa），超过就被吸上来 */
  seal_pa?: number;
  /** 由气腔体积与温度算出的「当前气相组成」快照（供集气纯度累计，不重复反算） */
  gas_mol?: { air: number; co2: number };
}

export interface DeviceState {
  vessels: Record<string, VesselDevice>;
  /** 本步产生的事件（调用方消费后清空） */
  events: DeviceEvent[];
  time_s: number;
}

const GLASS: Record<VesselDevice["material"], GlassMaterial> = {
  borosilicate_3_3: BOROSILICATE_3_3,
  soda_lime: SODA_LIME,
};

/** 裂纹到贯穿的窗口：0.15 s（04 §三「0.15 s 内从 3 mm 扩到贯穿」）。 */
export const CRACK_WINDOW_S = 0.15;

/** 可数气泡频率上限 个/s：再快就不是「一个泡一个泡地数」，而是连续泡沫/嘶嘶声。 */
export const LEAK_BUBBLE_COUNT_CAP = 200;

/** 一个塞子口径对应的受力面积（mm²）。 */
export function stopperAreaMm2(topDiameterMm: number): number {
  return Math.PI * (topDiameterMm / 2) ** 2;
}

/**
 * 建一个容器装置态。
 * 顶空气体按「装入时就有的空气」初值给出：不是 0——空瓶子里本来就有空气，
 * 否则第一次加热时压强从 0 开始算，塞子永远不会飞。
 */
export function createVesselDevice(params: {
  instance_id: string;
  capacity_mL: number;
  liquid_mL: number;
  temperature_K: number;
  material?: "borosilicate_3_3" | "soda_lime";
  ports?: PortSeal[];
  stopper_hold_kPa?: number;
  stopper_top_mm?: number;
  stopper_mass_g?: number;
  /** 器皿自重 g（缺省按 95 g / 250 mL 硼硅烧杯） */
  empty_mass_g?: number;
  /** 加热功率 W（缺省 0；干烧时由热源卡给） */
  power_W?: number;
  strain_point_K?: number;
  thermal_shock_limit_K?: number;
}): VesselDevice {
  const head = headspaceMl(params.capacity_mL, params.liquid_mL, params.temperature_K);
  // n = pV/RT，用 101.325 kPa、298.15 K 的空气
  const nAir = (101325 * (head / 1e6)) / (8.314462618 * params.temperature_K);
  return {
    instance_id: params.instance_id,
    capacity_mL: params.capacity_mL,
    liquid_mL: params.liquid_mL,
    temperature_K: params.temperature_K,
    dry_wall_c: params.temperature_K - 273.15,
    damage: 0,
    status: "intact",
    material: params.material ?? "borosilicate_3_3",
    ports: params.ports ?? [],
    gas: { air: nAir, vapor: 0, co2: 0, h2: 0 },
    gauge_kPa: 0,
    heating: false,
    power_W: params.power_W ?? 0,
    contact_c: 25,
    crack_age_s: 0,
    stopper_hold_kPa: params.stopper_hold_kPa ?? Number.POSITIVE_INFINITY,
    stopper_area_mm2: stopperAreaMm2(params.stopper_top_mm ?? 24),
    stopper_mass_g: params.stopper_mass_g ?? 12,
    empty_mass_g: params.empty_mass_g ?? 95,
    strain_point_K: params.strain_point_K,
    thermal_shock_limit_K: params.thermal_shock_limit_K,
  };
}

/** 敞口：与大气连通，不建压。 */
export function openPort(port_id: string, kind: PortKind, innerDiaMm: number): PortSeal {
  return {
    port_id, kind, joined_to: null, seal_quality: 0, open_to_air: true,
    leak_area_mm2: Math.PI * (innerDiaMm / 2) ** 2,
    perimeter_mm: Math.PI * innerDiaMm, joint: null,
  };
}

/**
 * 接合（一次塞不准就在这里发生）。
 *
 * `seed` 决定抽到哪一档（0.70/0.20/0.08/0.02），并把**同一次抽样**派生为
 * 插入深度与轴偏——所以玩家看到的「塞子歪了」和实际的密封质量是同一件事，
 * 不存在「看着很正其实漏气」这种不可学习的随机。
 */
export function joinPort(params: {
  port_id: string;
  kind: PortKind;
  inner_dia_mm: number;
  /** 器口周长 mm（算漏孔面积） */
  perimeter_mm: number;
  joint: JointKind;
  /** 接合抽样的种子：一般用 `${snapshot_id}|${joint_id}` */
  seed: string;
  /** 名义插入深度 mm（玩家拖多深；抽样会在此基础上打折） */
  nominal_depth_mm: number;
  /** 塞子下径与颈内径的匹配度 */
  size_fit: number;
  /** 是否润湿（肥皂水/水膜，能显著提高密封） */
  wetted: boolean;
}): PortSeal {
  const s = sampleJoint(
    params.seed, params.nominal_depth_mm, params.size_fit, params.wetted, params.joint,
  );
  const q = s.seal_quality;
  return {
    port_id: params.port_id,
    kind: params.kind,
    joined_to: null,
    seal_quality: q,
    open_to_air: false,
    leak_area_mm2: leakAreaMm2(params.perimeter_mm, q),
    perimeter_mm: params.perimeter_mm,
    joint: params.joint,
  };
}

/** 汇总一个容器的「对外通道」：敞口 / 各密封口的漏。 */
export function vesselLeakMm2(v: VesselDevice): {
  open: boolean; leak_mm2: number; min_q: number; perimeter_mm: number;
} {
  let leak = 0;
  let open = false;
  let minQ = 1;
  let perim = 0;
  for (const p of v.ports) {
    if (p.open_to_air) { open = true; continue; }
    leak += p.leak_area_mm2;
    perim += p.perimeter_mm;
    minQ = Math.min(minQ, p.seal_quality);
  }
  return { open, leak_mm2: leak, min_q: v.ports.length ? minQ : 1, perimeter_mm: perim };
}

/**
 * 一个容器对外的总漏率 m³/s。
 *
 * 多口并联 = 各口流量相加（这是电导并联，不是电阻串联）。
 * 之前的实现只取 min_q 一个口算一遍，塞子+导管两条缝会少算一半漏量。
 */
export function vesselLeakFlowM3S(v: VesselDevice, deltaPressurePa: number): number {
  let flow = 0;
  for (const p of v.ports) {
    if (p.open_to_air) continue;
    flow += leakFlowM3S({
      sealQuality: p.seal_quality,
      perimeterMm: Math.max(1, p.perimeter_mm),
      gapDepthMm: 8, // 缝深 ≈ 塞子与颈的接触长度
      deltaPressurePa,
    });
  }
  return flow;
}

/**
 * 敞口容器的顶空换气：干气摩尔按「1 atm − 饱和水汽」重新对齐当前顶空体积。
 * 干气各组分按原比例缩放（倒液、升温都会被换掉一部分顶空，这是真实发生的）。
 */
function equilibrateOpenPort(v: VesselDevice, headMl: number, hasLiquid: boolean): void {
  const vM3 = Math.max(1e-9, headMl / 1e6);
  const pH2O = hasLiquid ? saturationVaporPressureKPa(v.temperature_K) * 1000 : 0;
  const pDryTarget = Math.max(0, P_ATM_PA - pH2O);
  const nDryTarget = (pDryTarget * vM3) / (R_J_PER_MOL_K * v.temperature_K);
  const nDryNow = v.gas.air + v.gas.co2 + v.gas.h2;
  if (nDryNow > 1e-12) {
    const k = nDryTarget / nDryNow;
    v.gas.air *= k;
    v.gas.co2 *= k;
    v.gas.h2 *= k;
  } else {
    v.gas.air = nDryTarget;
  }
}

/**
 * 一步演化。返回的事件已追加进 `state.events`，调用方消费后自行清空。
 *
 * 顺序很重要，且是有物理理由的：
 *   1. 温度（器壁）—— 决定压强与热震，是后面一切的前提
 *   2. 压强（水蒸气 + 不凝气 + 热膨胀）—— 泄漏之前的状态
 *   3. 泄漏/敞口泄压 —— 压强被削掉多少
 *   4. 塞飞 —— 用**泄漏之后**的压强判；漏得厉害就永远顶不飞（这正是「没塞紧炸不了」）
 *   5. 损伤/热震 —— 与压强无关，只看温度历史
 */
export function stepDevice(state: DeviceState, dtS: number): void {
  if (!(dtS > 0)) return;
  state.time_s += dtS;
  for (const v of Object.values(state.vessels)) {
    if (v.status === "broken") continue;

    /* 1. 器壁温度 */
    const hasLiquid = v.liquid_mL > 0.5;
    if (v.heating) {
      // 有液膜时不走干烧公式：液膜把壁温钳在沸点附近，热量都进了汽化潜热
      if (!hasLiquid) {
        v.dry_wall_c = dryWallStepC({
          tempC: v.dry_wall_c,
          // 功率来自器材卡（本生灯/电热板各不相同），换热源或调火力就该变
          powerW: v.power_W > 0 ? v.power_W : 300,
          emptyMassG: v.empty_mass_g,
          material: GLASS[v.material],
          ambientC: 25,
          dtS,
        });
      }
    } else {
      // 撤火后器壁向环境散热：玻璃热容小，降温比液体快得多（这条就是「热瓶骤冷」的来源）
      const target = v.temperature_K - 273.15;
      v.dry_wall_c += (target - v.dry_wall_c) * Math.min(1, dtS / 1.8);
    }
    const innerC = innerWallTempC({
      liquidTempC: v.temperature_K - 273.15,
      dryWallTempC: v.dry_wall_c,
      hasLiquid,
    });

    /* 2. 压强 */
    const head = headspaceMl(v.capacity_mL, v.liquid_mL, v.temperature_K);
    const channel = vesselLeakMm2(v);
    // 敞口 = 顶空与大气连通 → 干气按当前顶空体积重新对齐到 1 atm。
    // 不这么做，往敞口瓶里倒 60 mL 水就把「250 mL 的空气」压进 190 mL 顶空，
    // 一塞上塞子凭空多出 30 kPa——玩家会以为「没加热自己就憋上气了」。
    if (channel.open) equilibrateOpenPort(v, head, hasLiquid);
    let pAbs = absolutePressurePa({
      gas: v.gas, headspaceMl: head, temperatureK: v.temperature_K, hasLiquid,
    });
    // 敞口容器：与大气直通，表压恒为 0（不建压，也就谈不上塞飞/炸裂）
    v.gauge_kPa = channel.open ? 0 : (pAbs - 101325) / 1000;

    /* 3a. 导气出口：接了导管就不是密封容器，气从管口走 */
    // 这一步必须排在「泄漏」之前：开口的导管流导比一条缝大几个数量级，
    // 先算漏再算管口，会让「明明插着管子」的瓶子先憋出一个虚假的表压。
    if (v.outlet) {
      const pOut = P_ATM_PA + Math.max(0, v.outlet.backPressurePa);
      const total = v.gas.air + v.gas.co2 + v.gas.h2;
      const vM3 = Math.max(1e-9, head / 1e6);
      const dp = pAbs - pOut;
      // 水封：管口浸在水里时，水柱能顶住的负压最多是 ρg·管长。
      // 超过这个数，水就被吸到管子里去了（倒吸的物理前提）——这里只把它记成事件，
      // 液柱上升到瓶里的表现留给下一步做，别用一个假压强糊过去。
      const sealPa = v.outlet.backPressurePa > 0
        ? v.outlet.backPressurePa + 9810 * (v.outlet.tubeLengthMm / 1000) : 0;
      const canInflow = sealPa === 0 || -dp < sealPa;
      if (Math.abs(dp) > 2 && total > 1e-14) {
        const molRaw = gasTransferStep({
          pAMPa: pAbs, pBMPa: pOut,
          tubeDiaMm: v.outlet.tubeDiaMm, tubeLengthMm: v.outlet.tubeLengthMm, dtS,
        });
        // 搬运量受三重限制：Poiseuille 给出的流率、单步 40%（防止一步抽空，见下）、
        // 以及**刚好抹平压差所需的摩尔数**（不设这一条，压差大时一步会把气抽到大气压以下，
        // 出现「插着敞口导管却在负压」这种不可能的读数）。
        const nToReach = (Math.abs(dp) * vM3) / (R_J_PER_MOL_K * v.temperature_K);
        const mol = Math.max(0, Math.min(Math.abs(molRaw), total * 0.4, nToReach));
        if (mol > 1e-12) {
          if (dp > 0) {
            // 出口气流里有什么，取决于顶空里有什么：CO₂ 与 H₂ 各算各的摩尔分数。
            // 只报 co2/total 的话，一瓶纯氢气会被记成「0% CO₂」，集气瓶读到的
            // 就永远是「空气」，爆鸣实验直接失去意义。
            const fraction = v.gas.co2 / total;
            const h2_fraction = v.gas.h2 / total;
            const k = (total - mol) / total;
            v.gas.air *= k;
            v.gas.co2 *= k;
            v.gas.h2 *= k;
            const flowM3S = (mol * R_J_PER_MOL_K * v.temperature_K) / ((pAbs + pOut) / 2) / dtS;
            state.events.push({
              type: "gas_out", instance_id: v.instance_id,
              mol, fraction, h2_fraction, flow_mL_s: flowM3S * 1e6,
              gauge_kPa: v.gauge_kPa,
            });
          } else if (canInflow) {
            // 冷却的瓶子会顺导管把空气吸回来——同一根管子，两个方向都通。
            // 没有这一条，冷却的装置会一直挂在 −30 kPa 上，等谁来救它。
            v.gas.air += mol;
            state.events.push({
              type: "gas_in", instance_id: v.instance_id, mol,
              gauge_kPa: v.gauge_kPa,
            });
          } else {
            // 管口在水下、压差又超过水柱能顶的高度：水被吸上来。
            // 记事件、压强照实报负——这不是「错误数值」，这就是倒吸正在发生。
            state.events.push({
              type: "back_suck", instance_id: v.instance_id, mol,
              gauge_kPa: v.gauge_kPa, seal_pa: sealPa,
            });
          }
          pAbs = absolutePressurePa({
            gas: v.gas, headspaceMl: head, temperatureK: v.temperature_K, hasLiquid,
          });
          v.gauge_kPa = (pAbs - P_ATM_PA) / 1000;
        }
      }
    }

    /* 3. 泄漏 / 泄压 / 回吸 */
    // 漏孔是**双向**的：既漏出去，也会漏回来。只做「往外漏」会让密封瓶冷却后
    // 算出 −80 kPa 这种不可能的负压——现实里空气顺着同一条缝补进来，表压停在 0 附近。
    //
    // 关键是**不许过冲**：按「本步最多能搬运多少摩尔」限幅，朝 1 atm 的平衡点单调逼近。
    // 早期的写法两边各自乘一个增益，大漏时会在「抽空」和「补到 4 倍」之间来回弹，
    // 一秒钟能报出几百个气泡——那不是物理，那是数值振荡。
    if (!channel.open && channel.leak_mm2 > 0 && Math.abs(v.gauge_kPa) > 0.05) {
      const dp = Math.abs(pAbs - P_ATM_PA);
      const flow = vesselLeakFlowM3S(v, dp);
      const totalMol = v.gas.air + v.gas.co2 + v.gas.h2;
      const vM3 = Math.max(1e-9, head / 1e6);
      const pH2O = hasLiquid ? saturationVaporPressureKPa(v.temperature_K) * 1000 : 0;
      const nTarget = (Math.max(0, P_ATM_PA - pH2O) * vM3) / (R_J_PER_MOL_K * v.temperature_K);
      const dn = nTarget - totalMol;                  // >0 要补气，<0 要漏气
      if (flow > 0 && totalMol > 1e-14) {
        // 本步最多搬运的摩尔（按平均压强折算体积流率）
        const maxStep = (flow * dtS * ((pAbs + P_ATM_PA) / 2)) / (R_J_PER_MOL_K * v.temperature_K);
        const step = Math.sign(dn) * Math.min(Math.abs(dn), maxStep);
        const next = Math.max(1e-14, totalMol + step);
        const k = next / totalMol;
        v.gas.air *= k;
        v.gas.co2 *= k;
        v.gas.h2 *= k;
        // 只有「气往外走」才吹得动肥皂泡（外面抹了肥皂水才看得见）
        if (step < 0) {
          const outFlow = (-step * R_J_PER_MOL_K * v.temperature_K)
            / (((pAbs + P_ATM_PA) / 2) * dtS);
          // rate_per_s 是**数得清的气泡频率**：缝小的时候一比一对应；
          // 缝大时气是一股涌出来的（几万泡/秒），数不出个数，只当「连续冒泡/嘶嘶」看，
          // 所以这里封顶，别让上游拿到一个没有物理意义的 6 万。
          const rate = Math.min(LEAK_BUBBLE_COUNT_CAP, bubbleRatePerS(outFlow));
          if (rate > 0.2) {
            state.events.push({
              type: "leak_bubble", instance_id: v.instance_id, rate_per_s: rate,
              gauge_kPa: v.gauge_kPa, flow_mL_s: outFlow * 1e6,
            });
          }
        }
        // 搬运完这一步的压强再算一次（顶空体积不变、摩尔变了，压强就变了）
        const p2 = absolutePressurePa({
          gas: v.gas, headspaceMl: head, temperatureK: v.temperature_K, hasLiquid,
        });
        v.gauge_kPa = (p2 - P_ATM_PA) / 1000;
      }
    }

    /* 4. 塞飞 */
    if (v.gauge_kPa > v.stopper_hold_kPa) {
      const ej = stopperEjection({
        gaugeKPa: v.gauge_kPa,
        holdKPa: v.stopper_hold_kPa,
        stopperAreaMm2: v.stopper_area_mm2,
        stopperMassG: v.stopper_mass_g,
      });
      if (ej.ejected) {
        state.events.push({
          type: "stopper_eject", instance_id: v.instance_id,
          gauge_kPa: v.gauge_kPa, eject_mm_s: ej.velocityMmS, severity: 1,
        });
        // 塞子飞了 = 口敞开了：压强归零，后续不再建压（直到再塞上）
        for (const p of v.ports) if (!p.open_to_air) { p.open_to_air = true; p.seal_quality = 0; }
        v.gauge_kPa = 0;
        v.stopper_hold_kPa = Number.POSITIVE_INFINITY;
      }
    }

    /* 5. 损伤与热震 */
    const mat = GLASS[v.material];
    const strainPointC = v.strain_point_K !== undefined
      ? v.strain_point_K - 273.15 : mat.strainPointC;
    v.damage = damageStep({
      damage: v.damage, innerC, strainPointC, dtS,
    });
    const dT = effectiveDeltaTK(innerC, v.contact_c);
    const shocked = hasLiquid && thermalShockCrack(dT, {
      ...mat, shockLimitK: v.thermal_shock_limit_K ?? mat.shockLimitK,
    });
    if (v.status === "intact" && (v.damage >= 1 || shocked)) {
      v.status = "cracked";
      v.crack_age_s = 0;
      state.events.push({
        type: "glass_crack", instance_id: v.instance_id,
        severity: Math.max(0.35, Math.min(1, v.damage)),
        // 裂纹起点：热震从接触面（外壁下部）起，干烧从受热底部起
        crack_at: shocked ? { x: 0, y: 4 } : { x: 0, y: 2 },
      });
    }
    if (v.status === "cracked") {
      v.crack_age_s += dtS;
      if (v.crack_age_s >= CRACK_WINDOW_S) {
        v.status = "broken";
        state.events.push({
          type: "glass_burst", instance_id: v.instance_id,
          severity: Math.max(0.4, Math.min(1, v.damage)),
        });
      }
    }
  }
}

/** 消费事件（调用方取走后清空，避免同一事件被两帧重复播放）。 */
export function drainEvents(state: DeviceState): DeviceEvent[] {
  const out = state.events.slice();
  state.events.length = 0;
  return out;
}

export function createDeviceState(): DeviceState {
  return { vessels: {}, events: [], time_s: 0 };
}

/**
 * 撤灯倒吸判据：塞着口的装置撤火后，容器内压降为负 → 水/空气被吸回来。
 * 返回 true 表示「这一步发生了倒吸」，调用方据此把液体体积往回搬并触发骤冷。
 */
export function backSuck(v: VesselDevice, wasHeating: boolean): boolean {
  return wasHeating && !v.heating && v.gauge_kPa < -1.2 && v.liquid_mL > 0;
}
