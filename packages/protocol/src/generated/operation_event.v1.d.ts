// GENERATED from schemas/operation_event.v1.schema.json — DO NOT EDIT. Run pnpm build:types.

/**
 * 操作原语：place/remove=取放；pour=倾倒；tilt=倾角；take_reagent=取试剂；weigh=称量；add_solid=加固体；dose=逐滴；stir=搅拌；ignite/extinguish=点火/熄火；connect/disconnect=接合/拆开（011）；clamp=夹紧；smear=涂肥皂水检漏（011）；wipe=抹布清理（011）；filter=过滤；collect_gas=集气；ignite_gas=点燃气体（011）
 */
export type OpType =
  | "place"
  | "remove"
  | "pour"
  | "tilt"
  | "take_reagent"
  | "weigh"
  | "add_solid"
  | "dose"
  | "stir"
  | "ignite"
  | "extinguish"
  | "connect"
  | "disconnect"
  | "clamp"
  | "smear"
  | "wipe"
  | "filter"
  | "collect_gas"
  | "ignite_gas";

/**
 * st.operation_event.v1 — 操作原语事件（008）：取放/倾倒/倾角等一切玩家操作。物理量按操作类型承载，一切数值由操作与求解产生、绝无预设配比。事件幂等由 event_id 保证，供台面状态重建与现象溯源。
 */
export interface OperationEvent {
  schema_version: "st.operation_event.v1";
  /**
   * 事件唯一 ID（内容寻址或递增序列，保证幂等）
   */
  event_id: string;
  op_type: OpType;
  /**
   * 事件时间戳 ms（相对台面会话）
   */
  timestamp_ms: number;
  /**
   * 操作源器材实例（取放/倾倒时必填）
   */
  source_instance_id?: string;
  /**
   * 操作目标器材实例（倾倒时必填）
   */
  target_instance_id?: string;
  payload?: OpPayload;
}
/**
 * 按操作类型承载的物理量；倾倒的 transferred_volume_L 由流速对时间积分产生、滴加体积由 Tate 定律给出、固体质量由勺容×堆密度×填充率给出——一律非预设。
 */
export interface OpPayload {
  /**
   * 取用/倾倒涉及的物质 ID
   */
  compound_id?: string;
  /**
   * 台面落位坐标 mm（x=左右、z=纵深；高度由支撑面决定，不在此记录）
   */
  position_mm?: {
    x: number;
    /**
     * 离台面高度 mm（可选，一般由支撑派生）
     */
    y?: number;
    z: number;
  };
  /**
   * 倾角（度）
   */
  rotation_deg?: number;
  /**
   * 倾倒触发时的容器倾角（度）
   */
  tilt_angle_deg?: number;
  /**
   * 本次倾倒转移体积 L（托里拆利积分结果，非预设）
   */
  transferred_volume_L?: number;
  /**
   * 倾倒时液面到瓶口的有效液柱高 mm（流速物理输入）
   */
  head_height_mm?: number;
  /**
   * 操作持续时间 ms
   */
  duration_ms?: number;
  /**
   * 本次称量/加入的固体质量 g（载荷模型或勺容×堆密度×填充率，非预设）
   */
  mass_g?: number;
  /**
   * 药匙填充率（按压蓄积量，0–1）
   */
  spoon_fill_ratio?: number;
  /**
   * 本次滴加滴数
   */
  drop_count?: number;
  /**
   * 单滴体积 L（Tate 定律由尖端孔径与表面张力算出）
   */
  drop_volume_L?: number;
  /**
   * 搅拌角速度 rad/s（由玻璃棒拖动轨迹算出，驱动 Re）
   */
  stir_rate_rad_s?: number;
  /**
   * 热源标称功率 W（点火事件的功率输入，来自 apparatus 卡 heating.power_W）
   */
  power_W?: number;
  /**
   * 去皮基准质量 g（称量前载荷）
   */
  tare_g?: number;
  /**
   * 接合类型（stopper_in_neck / tube_in_stopper / …，011）
   */
  joint_type?: string;
  /**
   * 接合 ID（同一次抽样的复现键，011）
   */
  joint_id?: string;
  /**
   * 实际插入深度 mm（抽样派生，011）
   */
  insert_depth_mm?: number;
  /**
   * 同轴偏移 mm（抽样派生，011）
   */
  coax_offset_mm?: number;
  /**
   * 接合密封质量（乘法串联派生，011）
   */
  seal_quality?: number;
  /**
   * 集气/点燃涉及的气体（011）
   */
  gas?: "co2" | "h2" | "o2";
  /**
   * 集气纯度（完全混合模型派生，011）
   */
  purity?: number;
  /**
   * 本次 tick 漏气摩尔数（011）
   */
  leaked_mol?: number;
  /**
   * 抹布清理的对象（fragment / debris / spill，011）
   */
  wipe_target?: string;
}
