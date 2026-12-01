// GENERATED from schemas/apparatus.v1.schema.json — DO NOT EDIT. Run pnpm build:types.

/**
 * 实验台器材：参数单一事实源，驱动 2D SVG/容量/物理约束。路径与 ID 小写 snake_case（01 第六节双平台硬约束）。
 */
export interface Apparatus {
  schema_version: "st.apparatus.v1";
  /**
   * 器材唯一 ID，小写 snake_case
   */
  apparatus_id: string;
  names: BilingualName;
  /**
   * 器材类别（010 扩：balance 天平 / spatula 药匙 / thermometer 温度计 / ph_meter pH 计 / reagent_jar 广口瓶 / reagent_bottle 细颈试剂瓶）
   */
  type:
    | "beaker"
    | "flask"
    | "test_tube"
    | "burette"
    | "pipette"
    | "graduated_cylinder"
    | "dropper"
    | "stirrer"
    | "hot_plate"
    | "burner"
    | "stand"
    | "tube"
    | "balance"
    | "spatula"
    | "thermometer"
    | "ph_meter"
    | "reagent_jar"
    | "reagent_bottle"
    | "other";
  /**
   * 容量 mL，驱动物理容量约束
   */
  capacity_mL?: number;
  /**
   * 刻度线（mL 值，升序）
   */
  graduations?: number[];
  /**
   * 耐受最高温度 K
   */
  max_temp_K?: number;
  /**
   * 是否可密封（密闭加热后果的前提）
   */
  sealable?: boolean;
  /**
   * 写实 2D 资产引用（tikz-chemlab 输出物路径，见 01 第四节）
   */
  asset?: string;
  physics?: Physics;
  render?: Render;
  heating?: Heating;
  source: Source1;
  confidence: Confidence;
  review: Review;
  /**
   * 参数变更版本号，变更须递增
   */
  rule_revision?: number;
}
export interface BilingualName {
  zh: string;
  en: string;
}
/**
 * 物理约束（驱动错误操作后果与现象，近似只作用于表现/时间尺度，不进化学事实层）
 */
export interface Physics {
  wall_thickness_mm?: number;
  /**
   * 是否耐热骤变（炸裂后果前提）
   */
  thermal_shock_sensitive?: boolean;
  /**
   * 最大耐压（密闭后果）
   */
  max_pressure_kPa?: number;
  /**
   * 称量分辨率 g（天平读数量化步长，010）
   */
  resolution_g?: number;
  /**
   * 称量量程 g（超量程按真实天平行为显示 EEEE）
   */
  capacity_g?: number;
  /**
   * 传感器一阶响应时间常数 s（温度计/pH 计，010）
   */
  response_tau_s?: number;
  /**
   * 散粒物料休止角（固体堆积形态，010）
   */
  angle_of_repose_deg?: number;
  /**
   * 器皿自重 g（天平毛重的皮重项；常规产品规格，010）
   */
  empty_mass_g?: number;
  /**
   * 药匙勺容 mL（几何决定，010）
   */
  spoon_volume_mL?: number;
  /**
   * 出液口外径 mm（Tate 定律 d_tip 输入，决定单滴体积；010）
   */
  tip_outer_mm?: number;
  notes?: string;
}
/**
 * 正立面渲染尺寸锚点：真实外形尺寸 mm（容量/SVG 比例联合校准）+ SVG 液位锚点，驱动台面真实比例与液面/倾倒物理
 */
export interface Render {
  /**
   * 器材真实高度 mm（规格值）
   */
  height_mm: number;
  /**
   * 器材真实最大宽度 mm（规格值）
   */
  width_mm: number;
  /**
   * SVG viewBox 内器材底部所在高度比例（0=顶 1=底），用于对齐台面基线
   */
  baseline_frac: number;
  /**
   * SVG viewBox 内瓶口所在高度比例，倾角临界角物理锚点
   */
  mouth_frac: number;
  /**
   * SVG 内资产示意液位比例（若资产内嵌写死液体层，表现层据此遮罩）
   */
  liquid_top_frac?: number;
  source?: Source;
}
/**
 * 尺寸来源（器材规格或资产实测）
 */
export interface Source {
  kind: "authoritative_db" | "official_doc" | "literature" | "cameo_fact" | "computed" | "asset_spec";
  ref: string;
  endpoint?: string | null;
  license?: string | null;
  version?: string | null;
  snapshot_date?: string | null;
  sha256?: string | null;
}
/**
 * 加热器材的热源参数（物理层、带来源；驱动热演化 dT/dt，不进化学事实层、不冒充求解结果）
 */
export interface Heating {
  /**
   * 标称热功率 W（标称值、来源锚定；非精确输出功率）
   */
  power_W: number;
  /**
   * 热源类型：明火/电热/水浴/油浴
   */
  kind?: "flame" | "electric" | "water_bath" | "oil_bath";
  /**
   * 适用范围与限制（如明火禁用于易燃物）
   */
  applicability?: string;
  source: Source1;
}
export interface Source1 {
  kind: "authoritative_db" | "official_doc" | "literature" | "cameo_fact" | "computed" | "asset_spec";
  ref: string;
  endpoint?: string | null;
  license?: string | null;
  version?: string | null;
  snapshot_date?: string | null;
  sha256?: string | null;
}
export interface Confidence {
  level: "verified" | "extracted" | "crosschecked" | "ml_guess";
  note?: string;
}
export interface Review {
  status: "signed_off" | "pending" | "rejected";
  reviewer?: string | null;
  date?: string | null;
  ai_crosscheck?: string | null;
}
