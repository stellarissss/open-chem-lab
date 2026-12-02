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
  BOROSILICATE_3_3, SODA_LIME, absolutePressurePa, bubbleRatePerS, damageStep,
  dryWallStepC, effectiveDeltaTK, gapHeightMm, headspaceMl, innerWallTempC, leakAreaMm2,
  leakFlowM3S, sampleJoint, stopperEjection, thermalShockCrack,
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
}

export type DeviceEventType =
  | "leak_bubble" | "stopper_eject" | "glass_crack" | "glass_burst" | "relief";

export interface DeviceEvent {
  type: DeviceEventType;
  instance_id: string;
  /** 气泡速率 个/s 或 表压 kPa（不同事件取不同字段） */
  rate_per_s?: number;
  gauge_kPa?: number;
  /** 塞飞初速 mm/s（向上） */
  eject_mm_s?: number;
  /** 裂纹起点（器皿局部 mm，原点底部中心） */
  crack_at?: { x: number; y: number };
  /** 损伤值（裂纹/爆裂时给出，供视觉决定烈度） */
  severity?: number;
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
    contact_c: 25,
    crack_age_s: 0,
    stopper_hold_kPa: params.stopper_hold_kPa ?? Number.POSITIVE_INFINITY,
    stopper_area_mm2: stopperAreaMm2(params.stopper_top_mm ?? 24),
    stopper_mass_g: params.stopper_mass_g ?? 12,
    empty_mass_g: params.empty_mass_g ?? 95,
  };
}

/** 敞口：与大气连通，不建压。 */
export function openPort(port_id: string, kind: PortKind, innerDiaMm: number): PortSeal {
  return {
    port_id, kind, joined_to: null, seal_quality: 0, open_to_air: true,
    leak_area_mm2: Math.PI * (innerDiaMm / 2) ** 2, joint: null,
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
    joint: params.joint,
  };
}

/** 汇总一个容器的「对外通道」：敞口 / 各密封口的漏。 */
export function vesselLeakMm2(v: VesselDevice): { open: boolean; leak_mm2: number; min_q: number } {
  let leak = 0;
  let open = false;
  let minQ = 1;
  for (const p of v.ports) {
    if (p.open_to_air) { open = true; continue; }
    leak += p.leak_area_mm2;
    minQ = Math.min(minQ, p.seal_quality);
  }
  return { open, leak_mm2: leak, min_q: v.ports.length ? minQ : 1 };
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
          powerW: 300,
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
    const pAbs = absolutePressurePa({
      gas: v.gas, headspaceMl: head, temperatureK: v.temperature_K, hasLiquid,
    });
    const channel = vesselLeakMm2(v);
    // 敞口容器：与大气直通，表压恒为 0（不建压，也就谈不上塞飞/炸裂）
    v.gauge_kPa = channel.open ? 0 : (pAbs - 101325) / 1000;

    /* 3. 泄漏 / 泄压 */
    if (!channel.open && v.gauge_kPa > 0.05) {
      const q = (pAbs - 101325);
      // 缝流/孔口流在 devicePhysics 内部取小值，这里的 q 与周长都来自接合抽样
      const flow = leakFlowM3S({
        sealQuality: channel.min_q,
        perimeterMm: Math.max(1, Math.sqrt(channel.leak_mm2) * 4),
        gapDepthMm: 8,            // 缝深 ≈ 塞子与颈的接触长度
        deltaPressurePa: q,
      });
      if (flow > 0) {
        // 泄掉的摩尔数：按顶空内的平均压强折算
        const leakedMol = (flow * dtS * ((pAbs + 101325) / 2)) / (8.314462618 * v.temperature_K);
        const totalMol = v.gas.air + v.gas.co2 + v.gas.h2;
        if (totalMol > 1e-12) {
          const frac = Math.min(1, leakedMol / totalMol);
          v.gas.air *= 1 - frac;
          v.gas.co2 *= 1 - frac;
          v.gas.h2 *= 1 - frac;
        }
        const rate = bubbleRatePerS(flow);
        if (rate > 0.2) {
          state.events.push({
            type: "leak_bubble", instance_id: v.instance_id, rate_per_s: rate,
            gauge_kPa: v.gauge_kPa,
          });
        }
        // 漏完这一步的压强再算一次（顶空体积不变、摩尔少了，压强就低了）
        const p2 = absolutePressurePa({
          gas: v.gas, headspaceMl: head, temperatureK: v.temperature_K, hasLiquid,
        });
        v.gauge_kPa = (p2 - 101325) / 1000;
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
    v.damage = damageStep({
      damage: v.damage, innerC, strainPointC: mat.strainPointC, dtS,
    });
    const dT = effectiveDeltaTK(innerC, v.contact_c);
    const shocked = hasLiquid && thermalShockCrack(dT, mat);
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
