// GENERATED from schemas/device_graph.v1.schema.json — DO NOT EDIT. Run pnpm build:types.

/**
 * st.device_graph.v1 — 台面装置的连接图（spec-011）：接口槽 ports、接合 joints（逐口密封质量与泄漏面积）、容器物理状态 vessels（顶空气体、表压、损伤）。摆放（x/z 位置）与连接（图拓扑）正交；密封与压强随时间演化，故独立于 bench_world。数值由操作与物理产生，密封质量是接合抽样与几何的派生量，不是写死值。
 */
export interface DeviceGraph {
  schema_version: "st.device_graph.v1";
  /**
   * 装置图 ID（单台面单图，按内容寻址可复现）
   */
  graph_id: string;
  /**
   * 接口槽：每件器材暴露的可接合点（瓶口、塞孔、导管端、铁圈…），由器材卡几何派生
   */
  ports: Port[];
  /**
   * 接合边：两端口之间的连接。密封质量与几何由同一次抽样派生（不各自掷骰）
   */
  joints: Joint[];
  /**
   * 容器的物理状态（顶空气体、表压、损伤、是否开口）
   */
  vessels: VesselState[];
  /**
   * 图状态时间戳 ms
   */
  timestamp_ms: number;
}
export interface Port {
  /**
   * 端口唯一 ID（如 flask-1:mouth）
   */
  port_id: string;
  /**
   * 所属器材实例
   */
  instance_id: string;
  /**
   * 接口类型（决定可接合矩阵与密封机理）
   */
  kind:
    | "vessel_mouth"
    | "jar_mouth"
    | "stopper_body"
    | "stopper_hole"
    | "tube_end"
    | "tubing_end"
    | "plate"
    | "funnel_spout"
    | "funnel_mouth"
    | "paper"
    | "ring"
    | "rod"
    | "clamp"
    | "gauze"
    | "open";
  /**
   * 接口内径 mm（缝流周长与塞号匹配的输入）
   */
  inner_dia_mm?: number;
  position_mm?: Position;
}
export interface Position {
  x: number;
  y: number;
  z: number;
}
export interface Joint {
  /**
   * 接合唯一 ID（种子 = hash(snapshot_id + joint_id)）
   */
  joint_id: string;
  /**
   * 端口 A
   */
  a: string;
  /**
   * 端口 B
   */
  b: string;
  type:
    | "stopper_in_neck"
    | "tube_in_stopper"
    | "tubing_over_tube"
    | "funnel_in_ring"
    | "paper_in_funnel"
    | "plate_on_jar"
    | "clamp_on_rod"
    | "vessel_on_gauze";
  /**
   * 密封质量（深度×同轴×尺寸×润湿 的乘积）
   */
  seal_quality: number;
  /**
   * 等效泄漏面积 mm²（= 缝高 × 周长）
   */
  leak_area_mm2: number;
  /**
   * 实际插入深度 mm（抽样派生，渲染按它摆放塞子）
   */
  insert_depth_mm: number;
  /**
   * 同轴偏移 mm（抽样派生，渲染成轴倾）
   */
  coax_offset_mm: number;
  /**
   * 塞号与瓶口的过盈匹配度
   */
  size_fit?: number;
  /**
   * 是否已涂肥皂水（检漏操作事实）
   */
  wetted: boolean;
  /**
   * 十字夹是否拧紧
   */
  clamped?: boolean;
  connected_at_ms: number;
}
export interface VesselState {
  instance_id: string;
  /**
   * 顶空体积 mL（容量 − 液体体积×热膨胀）
   */
  headspace_mL: number;
  /**
   * 表压 kPa（绝对压 − 大气压，可为负＝负压/倒吸）
   */
  pressure_gauge_kPa: number;
  /**
   * 顶空气体摩尔账（集气纯度与压强共用）
   */
  gas?: {
    air?: number;
    co2?: number;
    h2?: number;
  };
  /**
   * 是否与大气连通（敞口或塞子已弹出）
   */
  open: boolean;
  /**
   * 干烧损伤累积 0–1，≥1 开裂
   */
  damage: number;
}
