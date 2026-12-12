// GENERATED from schemas/reaction_rule.v1.schema.json — DO NOT EDIT. Run pnpm build:types.

/**
 * 动力学分类（可选）。015 起 `law` 是枚举而不是自由字符串：让「没有明显变化」成为可解释的结论（none / unmodelled），而不是求解器沉默。`needs` 是激活前置条件，求解器据此判定是否激活。
 */
export type Kinetics = {
  /**
   * instant=瞬时平衡/计量终态（中和、沉淀、金属入水）；mass=对浓度/物质量的速率律；surface=受界面面积控制（溶解、金属腐蚀）；thermal=受温度/传热控制（热分解、闪沸）；catalytic=需催化剂（过氧化氢分解）；none=明确「此条件下不发生」；unmodelled=会反应但本切片不建模速率（诚实出口，不是缺陷）
   */
  law?: "instant" | "mass" | "surface" | "thermal" | "catalytic" | "none" | "unmodelled";
  /**
   * 激活前置条件。全部满足才激活；空数组=无条件。参数化条件用对象（kind + 阈值），无参数条件只写 kind。
   */
  needs?: {
    kind: "heat_above_K" | "light" | "catalyst" | "ph_range" | "oxygen";
    /**
     * heat_above_K：激活温度下限
     */
    value_K?: number;
    /**
     * ph_range：下限（含）
     */
    min?: number;
    /**
     * ph_range：上限（含）
     */
    max?: number;
    /**
     * catalyst：催化剂 species_id 或 compound_id
     */
    species?: string;
  }[];
  /**
   * 速率为教学量级/估算值时必须为 true，并给出 basis（隐藏不精确不可接受）
   */
  teaching?: boolean;
  /**
   * teaching=true 时必填：这个速率/量级是从哪来的（教材、文献、或「仅保证方向」的说明）
   */
  basis?: string;
  /**
   * Arrhenius 指前因子（law=mass/surface/thermal 时可选）
   */
  a_arrhenius?: number;
  /**
   * 活化能 kJ/mol
   */
  ea_kj_mol?: number;
  /**
   * 25°C 速率常数（单位随 law 而定，注明在 note）
   */
  rate_constant_25C?: number;
  /**
   * 动力学说明
   */
  note?: string;
};

/**
 * 条件化真实反应（核心事实层）。定量 equilibrium/kinetics/thermo + 适用条件 applicability + 数值护栏 numerics + 现象 effects + 来源/置信度/对拍/签核 完整。计量守恒、条件互斥（同一反应物集合+条件不得有两条 verified）、applicability 必填、ml_guess 禁用。参数变更走 rule_revision 禁原地覆盖。
 */
export interface ReactionRule {
  schema_version: "st.reaction_rule.v1";
  /**
   * 规则唯一 ID，小写 snake_case
   */
  rule_id: string;
  /**
   * 所属化学体系（如 neutralization），对应 content/rules/ 子目录名
   */
  system?: string;
  reaction: Reaction;
  equilibrium?: Equilibrium;
  kinetics?: Kinetics;
  thermo?: Thermo;
  applicability: Applicability;
  numerics?: Numerics;
  /**
   * 关联现象 ID（指向 phenomenon 注册表，表现层按 ID 渲染，不进化学事实层）
   */
  effects?: string[];
  /**
   * 反应规则主数据类型；数值规则须为 fact
   */
  data_class: "fact" | "presentation" | "safety";
  source: Source;
  confidence: Confidence;
  ai_crosscheck: AiCrosscheck;
  review: Review;
  /**
   * 规则修订号，参数变更须递增而非原地覆盖，支持回滚
   */
  rule_revision: number;
  endpoint?: Endpoint;
  redox?: Redox;
}
/**
 * 反应计量。reactants/products 均为 species 计量映射，供计量守恒校验（RDKit/CI）
 */
export interface Reaction {
  /**
   * 人类可读反应式（如 H+ + OH- = H2O）
   */
  equation?: string;
  /**
   * 反应物 -> 计量系数（正数）
   */
  reactants: {
    [k: string]: number;
  };
  /**
   * 产物 -> 计量系数（正数）
   */
  products: {
    [k: string]: number;
  };
  /**
   * 反应物净电荷，供电荷守恒校验
   */
  net_charge_reactants?: number;
  /**
   * 产物净电荷，供电荷守恒校验
   */
  net_charge_products?: number;
}
/**
 * 平衡定量（至少提供 log_k 或 delta_g_kj 之一用于平衡求解）
 */
export interface Equilibrium {
  /**
   * 25°C 平衡常数 log10 K
   */
  log_k_25C?: number;
  /**
   * 标准吉布斯自由能变 kJ/mol
   */
  delta_g_kj_mol?: number;
  /**
   * 标准焓变 kJ/mol
   */
  delta_h_kj_mol?: number;
  /**
   * PHREEQC -analytic/-analytical 温度系数 A1..A6（如有）
   */
  analytic_expression?: number[];
  /**
   * 温度系数说明（随求解层接入）
   */
  analytic_note?: string;
  /**
   * 常数参考温度 K
   */
  temperature_K?: number;
}
/**
 * 热效应（驱动温度变化现象，数值进 fact 层）
 */
export interface Thermo {
  /**
   * 反应焓变 kJ/mol（放热为负）
   */
  delta_h_kj_mol?: number;
  /**
   * 是否放热
   */
  exothermic?: boolean;
  notes?: string;
}
/**
 * 适用条件（必填）。条件互斥护栏：同一反应物集合 + 条件组合不得有两条 verified 规则
 */
export interface Applicability {
  /**
   * 适用条件列表（如 aqueous_25C、ph_range）
   *
   * @minItems 1
   */
  conditions: [string, ...string[]];
  /**
   * 适用 pH 区间 [min, max]
   *
   * @minItems 2
   * @maxItems 2
   */
  ph_range?: [number, number];
  /**
   * 适用温度区间 [min, max] K
   *
   * @minItems 2
   * @maxItems 2
   */
  temp_range_K?: [number, number];
  /**
   * 排除条件
   */
  excludes?: string[];
}
/**
 * 数值护栏：rtol/atol 由求解器决定，此处只标注数值稳定性约束，禁硬编码时间阈值（01 第四节）
 */
export interface Numerics {
  /**
   * 相对容差
   */
  rtol?: number;
  /**
   * 绝对容差
   */
  atol?: number;
  /**
   * 是否刚性（提示 LSODA/BDF 切换）
   */
  stiff?: boolean;
  /**
   * 数值护栏说明
   */
  note?: string;
  notes?: string;
}
export interface Source {
  kind: "authoritative_db" | "official_doc" | "literature" | "cameo_fact" | "computed" | "ord_derived";
  ref: string;
  endpoint?: string | null;
  /**
   * ord_derived 须标 CC-BY-SA 溯源
   */
  license?: string | null;
  version?: string | null;
  snapshot_date?: string | null;
  sha256?: string | null;
}
export interface Confidence {
  /**
   * ml_guess 门禁拒绝
   */
  level: "verified" | "extracted" | "crosschecked" | "ml_guess";
  note?: string;
}
/**
 * AI 独立对拍记录（权威源→对拍→签核链的一环）
 */
export interface AiCrosscheck {
  /**
   * 对拍方法（如 analytic_25C / chempy / phreeqpython）
   */
  method: string;
  /**
   * 对拍记录文件路径
   */
  record_path?: string | null;
  /**
   * 对拍期望值（如 pH、浓度），键由体系定义
   */
  expected_values?: {
    [k: string]: unknown;
  };
  note?: string;
}
export interface Review {
  status: "signed_off" | "pending" | "rejected";
  reviewer?: string | null;
  date?: string | null;
  note?: string;
}
/**
 * 快速不可逆反应的**计量终态**（011）：活泼金属入水等无法用平衡网络实时求解的反应，按规则卡的元素计量取限量试剂算终态，产物溶液仍交求解器算 pH/物种；气相摩尔与定性现象分列，绝不把定性伪装成定量。
 */
export interface Endpoint {
  /**
   * 化合物 ID → 计量系数（可玩固体，限量试剂）
   */
  reactants_compounds: {
    [k: string]: number;
  };
  /**
   * 过量溶剂（如 water）：不参与限量判定，只要求存在
   */
  solvent_compound?: string;
  /**
   * 产物化合物 ID → 计量系数（须为已签核物质）
   */
  products_compounds: {
    [k: string]: number;
  };
  gas_product: {
    compound_id: string;
    mol_per_extent: number;
  };
  /**
   * 每 1 个反应进度（extent）的焓变 kJ（负为放热）
   */
  heat_kJ_per_extent: number;
  qualitative: {
    rate: "violent" | "fast" | "moderate" | "slow";
    /**
     * 可能出现的焰色（表现层，非定量）
     */
    flame?: string;
    note: string;
  };
  /**
   * 气体在水中的溶解口径；H2 视为可忽略
   */
  gas_solubility?: "negligible" | "henry";
  /**
   * 结构化发射出口（015 阶段 I）：把「谁在发光」写成元素引用，谱线与强度在 content/optics/flame_lines.json 按元素登记。渲染层据此经色度管线取色；qualitative.flame 只保留为文案词，不再驱动颜色。
   */
  emission?: {
    /**
     * 发射体元素符号（Na/K/Li/Cu/Ca/Sr/Ba）。须在 flame_lines.json 有记录，否则门禁红——不许出现「卡上写了焰色、数据层没有」的空指针。
     *
     * @minItems 1
     */
    elements: [string, ...string[]];
  };
}
/**
 * 电子转移的显式声明（015 阶段 C）。求解器据此把氧化剂的元素总量按速率定律转移给还原产物，再交给平衡网络分别求解两个价态——不让 PHREEQC 用隐式 pe 一步跳到全局 redox 终态（D-015-06）。只在 oxidant 与 reductant 同时存在于体系中时生效。
 */
export interface Redox {
  /**
   * 被还原的物种 id（species_id，如 Fe+3）；用于面板与现象派生
   */
  oxidant: string;
  /**
   * 氧化剂在 PHREEQC 元素总量中的键（如 Fe(3)）。求解器从该键扣减、从 product_element 增加，保证同一元素守恒
   */
  oxidant_element: string;
  /**
   * 还原剂 compound_id（如 ascorbic_acid）。该物质必须在卡上给 reducing_equivalents_per_mol，且不给 element_composition
   */
  reductant: string;
  /**
   * 还原产物物种 id（如 Fe+2）
   */
  product: string;
  /**
   * 产物在 PHREEQC 元素总量中的键（如 Fe(2)）
   */
  product_element: string;
  /**
   * 每摩尔还原剂转移的电子数（抗坏血酸 → 脱氢抗坏血酸为 2）
   */
  electrons_per_reductant: number;
  /**
   * 每摩尔氧化剂被还原所需电子数（Fe(III)→Fe(II) 为 1）
   */
  electrons_per_oxidant?: number;
  /**
   * 计量与建模边界说明
   */
  note?: string;
}
