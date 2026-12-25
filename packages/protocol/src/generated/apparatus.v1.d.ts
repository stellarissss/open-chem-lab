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
   * 器材类别（010 扩：天平/药匙/温度计/pH 计/广口瓶/细颈瓶；011 扩：铁架台/十字夹/铁圈/三脚架/石棉网/漏斗/滤纸/胶塞/玻璃导管/橡胶管/集气瓶/水槽/毛玻璃片/肥皂水瓶/抹布；019 扩：通用浴/坩埚/泥三角/干燥器/分析天平/马弗炉/坩埚钳）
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
    | "retort_stand"
    | "clamp"
    | "iron_ring"
    | "tripod"
    | "wire_gauze"
    | "evaporating_dish"
    | "crystallizing_dish"
    | "ice_bath"
    | "funnel"
    | "filter_paper"
    | "stopper"
    | "glass_tube"
    | "rubber_tubing"
    | "gas_jar"
    | "pneumatic_trough"
    | "glass_plate"
    | "soap_bottle"
    | "cleaning_cloth"
    | "splint"
    | "other"
    | "watch_glass"
    | "magnifier"
    | "bath"
    | "crucible"
    | "clay_triangle"
    | "desiccator"
    | "analytical_balance"
    | "muffle_furnace"
    | "crucible_tongs";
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
  /**
   * 漏斗锥半角 deg（φ60、60° 锥角 → 30°；滤纸锥面几何，018 滤饼厚度）
   */
  cone_half_angle_deg?: number;
  /**
   * 贴滤纸锥面面积 mm²（= π·r·l，φ60 漏斗约 5654.9；滤饼厚度 h=m/(ρ_bulk·A_cone) 的分母，018）
   */
  filter_cone_area_mm2?: number;
  /**
   * 锥面几何来源说明（口径/锥角/母线/面积推导，018 D-017-04）
   */
  cone_geometry_note?: string;
  notes?: string;
  /**
   * 材质（热震极限/应变点/密度的选择依据，011）
   */
  material?:
    | "borosilicate_3_3"
    | "soda_lime"
    | "porcelain"
    | "polypropylene"
    | "stainless_steel"
    | "cast_iron"
    | "rubber"
    | "glass_fiber"
    | "acrylic"
    | "cotton"
    | "other";
  /**
   * 耐热震极限 ΔT K（超过即裂；硼硅 3.3 = 180 K / 钠钙 = 50 K，011）
   */
  thermal_shock_limit_K?: number;
  /**
   * 应变点 K（超过后干烧损伤累积；硼硅 3.3 = 788 K，011）
   */
  strain_point_K?: number;
  /**
   * 胶塞在瓶口的静摩擦保持表压 kPa（超过即顶飞；24/29 硅胶塞 25–45 kPa，011）
   */
  stopper_hold_kPa?: number;
  /**
   * 瓶体耐压表压 kPa（超过即炸裂；敞口容器不适用，011）
   */
  burst_pressure_kPa?: number;
  /**
   * 瓶口内径 mm（胶塞尺寸匹配与缝流周长的输入，011）
   */
  neck_inner_mm?: number;
  /**
   * 胶塞规格（如 24/29；塞号与瓶颈的锥度配合，011）
   */
  stopper_size?: string;
  /**
   * 胶塞下径 mm（尺寸匹配判定，011）
   */
  stopper_bottom_mm?: number;
  /**
   * 胶塞高度 mm（标称插入深度取 0.7×高度，011）
   */
  stopper_height_mm?: number;
  /**
   * 胶塞孔数（0 实心 / 1 单孔 / 2 双孔，011）
   */
  stopper_holes?: number;
  /**
   * 该器材暴露的接口类型（连接矩阵由它派生，011）
   */
  port_kinds?: string[];
  /**
   * 滤纸孔径 µm（截留率与 Ruth 阻力输入，011）
   */
  filter_pore_um?: number;
  /**
   * 滤纸有效面积 mm²（Ruth 方程 A 输入，011）
   */
  filter_area_mm2?: number;
  /**
   * 导管长度 mm（气体转移 Hagen–Poiseuille 的 L，011）
   */
  tube_length_mm?: number;
  /**
   * 导管/橡胶管内径 mm（气体流导输入，011）
   */
  tube_inner_mm?: number;
  /**
   * 导管/橡胶管外径 mm（穿过塞孔时的贴合周长与缝长输入，011）
   */
  tube_outer_mm?: number;
  /**
   * 抹布有效擦拭面积 mm²（清理范围，011）
   */
  cloth_area_mm2?: number;
  /**
   * 胶塞上径 mm（锥形塞的大头）；与 stopper_bottom_mm 一起定义锥面配合区间
   */
  stopper_top_mm?: number;
  /**
   * 导气管出口相对管座的 x 偏移 mm（下弯导气管的交互落点与几何共用，011）
   */
  tube_outlet_dx_mm?: number;
  /**
   * 导气管出口相对管座的 y 偏移 mm（负值为向下垂入水中，011）
   */
  tube_outlet_dy_mm?: number;
  /**
   * 放大镜通光口径 mm（016 补章·晶面观察）
   */
  lens_diameter_mm?: number;
  /**
   * 放大镜焦距 mm；明视距离 250 mm → 倍率 250/f（016 补章）
   */
  focal_length_mm?: number;
  /**
   * 放大镜倍率（=250/f，几何光学，非 UI 缩放）
   */
  magnification?: number;
  /**
   * 通用浴的换热介质（019：坐浴换热系数由该介质物性与温差派生，不写死介质 h）
   */
  bath_medium?: "ice" | "water" | "oil" | "sand";
  /**
   * 浴介质比热容 J/(g·K)（多权威源交叉签核，019）
   */
  bath_cp_J_per_gK?: number;
  /**
   * 浴介质密度 g/mL（019 自然对流 Ra 与浴热容输入）
   */
  bath_density_g_ml?: number;
  /**
   * 浴介质导热系数 W/(m·K)（019 自然对流 Nu 与沙浴有效导热输入）
   */
  bath_conductivity_W_per_mK?: number;
  /**
   * 浴介质动力黏度 mPa·s（019 自然对流 Pr 输入）
   */
  bath_viscosity_mPa_s?: number;
  /**
   * 浴介质体膨胀系数 1/K（019 自然对流 Ra 输入）
   */
  bath_expansion_per_K?: number;
  /**
   * 常备浴介质的装填体积 mL（操作起点、非绕过求解的结论）
   */
  bath_fill_mL?: number;
  /**
   * 分析天平防风罩（019：未关防风罩产生可观察读数漂移与热对流误差）
   */
  draft_shield?: boolean;
  /**
   * 天平托盘盘面离台面高度 mm（容器落位与读数几何同源）
   */
  pan_height_mm?: number;
  /**
   * 干燥器干燥剂（019：维持低水汽分压，驱动冷却期继续失水）
   */
  desiccant?: string;
  /**
   * 干燥剂装填质量 g（湿气账的硅胶基体质量）
   */
  desiccant_mass_g?: number;
  /**
   * 干燥剂饱和吸水比 g H2O/g（由事实层吸附等温线 100 %RH 端点签核）
   */
  desiccant_capacity_g_per_g?: number;
  /**
   * 油浴介质闪点 K（达到即冒烟，不阻止操作）
   */
  flash_point_K?: number;
  /**
   * 油浴介质自燃温度 K（达到即起火，燃烧放热进同一能量账）
   */
  autoignition_K?: number;
  /**
   * 干燥器多孔瓷板支撑高度占器材总高比例（容器落位与几何同源）
   */
  perforated_plate_height_frac?: number;
  /**
   * 坩埚钳钳口最大开度 mm（夹具几何）
   */
  jaw_opening_mm?: number;
  /**
   * 可开合盖/滑盖几何与姿态参数；气体交换由连续缝隙量派生，不写死现象速率
   */
  lid?: {
    enabled: boolean;
    lid_mass_g?: number;
    lid_height_mm?: number;
    closed_gap_mm?: number;
    ajar_gap_mm?: number;
    open_gap_mm?: number;
    ref_gap_mm?: number;
    slide_mm?: number;
  };
  /**
   * 马弗炉铰链门开口几何（开门散热进能量账）
   */
  door?: {
    enabled: boolean;
    opening_width_mm?: number;
    opening_height_mm?: number;
    closed_leak_frac?: number;
  };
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
   * 热源类型：明火/电热/水浴/油浴/沙浴/马弗炉
   */
  kind?: "flame" | "electric" | "water_bath" | "oil_bath" | "sand_bath" | "muffle_furnace";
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
