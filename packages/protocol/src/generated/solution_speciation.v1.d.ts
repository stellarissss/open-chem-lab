// GENERATED from schemas/solution_speciation.v1.schema.json — DO NOT EDIT. Run pnpm build:types.

/**
 * 每容器隐藏化学态：不可见反应也真实发生。物种分布 + pH + 离子强度 + 平衡 + 隐藏反应。由求解层（spec-003+）产出，本切片只定义契约。
 */
export interface SolutionSpeciation {
  schema_version: "st.solution_speciation.v1";
  /**
   * 快照唯一 ID，供幂等与回放
   */
  speciation_id: string;
  /**
   * 对应实验台容器摆位 ID
   */
  container_id: string;
  /**
   * 物种分布（浓度/活度/摩尔分数）
   */
  species: SpeciesConcentration[];
  /**
   * pH 值（求解结果）
   */
  ph: number;
  /**
   * 求解出口语义：区分已求解、条件外无变化与诚实降级，避免把数值失败表述为科学结论
   */
  outcome?: "solved" | "no_significant_change" | "degraded";
  /**
   * 降级出口的置信度（outcome=degraded 时给出），表现层据此提示
   */
  confidence?: number;
  /**
   * 非 solved 出口的诚实原因（如覆盖外物质、活度越界、数值不收敛）；solved 时不给出。兑现 spec-003 降级附原因的承诺
   */
  reason?: string;
  /**
   * 离子强度 mol/L
   */
  ionic_strength: number;
  /**
   * 溶液密度 g/mL（求解出口原值，供天平质量读数与体积核算；010，禁止写死 1.0）
   */
  density_g_ml?: number;
  /**
   * 本次求解所用活度模型（D-003-06）：I≤0.5 用 Davies(minteq)，I>0.5 切 Pitzer(pitzer.dat)
   */
  activity_model?: "davies" | "pitzer";
  /**
   * 氧化还原电位 pe（可选）
   */
  pe?: number;
  temperature_K?: number;
  /**
   * 生效平衡引用（指向 reaction_rule ID）
   */
  equilibria?: string[];
  /**
   * 隐藏反应（不可见但真实发生，引用 reaction_rule ID）
   */
  hidden_reactions?: string[];
  /**
   * 本体系实际加入的指示剂 compound_id 列表；仅对这些指示剂派生变色现象（倒什么看什么）
   */
  indicators?: string[];
  /**
   * 析出/在场的固相（014）：由 EQUILIBRIUM_PHASES 相平衡给出，代码不手算 Ksp。纯加法字段，既有 solved 出口不变。
   */
  precipitates?: Precipitate[];
  /**
   * 固相溶解时按卡计量释放的气体（014，如碳酸钙遇酸放 CO₂）。mol 为本次求解的气相摩尔；碳/元素总计量由 carbon_mol 单列。
   */
  gas_release?: GasRelease[];
  database?: Database;
  /**
   * 错误操作后果的物理提示（如放热飞溅），供表现层与面板显示
   */
  physics_note?: string;
  /**
   * 求解所用规则集版本，保证可复现
   */
  ruleset_version: string;
  /**
   * 相对仿真起点毫秒（时间轴对齐）
   */
  timestamp_ms?: number;
  source?: Source;
  /**
   * 015：与本体系相关（反应物都在场）的规则的动力学状态。active=false 时必须给 reason——「为什么没反应」要能回答，而不是让玩家对着不动的杯子猜。
   */
  kinetics?: {
    rule_id: string;
    law: "instant" | "mass" | "surface" | "thermal" | "catalytic" | "none" | "unmodelled";
    active: boolean;
    reason: string;
  }[];
  /**
   * 015：体系复杂度（可选、纯加法、semi_quantitative）。三项各司其职——丰富度（计数）、香农熵（分布均匀度）、数均摩尔质量（质量尺度）。只作体系刻画，不作任务目标、不作引导层；缺失不影响 solved 出口。
   */
  complexity?: {
    /**
     * 浓度 > 1e-9 mol/L 的物种数
     */
    species_richness: number;
    /**
     * -Σ p_i ln p_i（物种摩尔分数分布）
     */
    shannon_entropy: number;
    semi_quantitative: true;
    /**
     * 数均摩尔质量 Σ w_i·M_i / Σ w_i（w_i 为物种摩尔分数，M_i 为物种摩尔质量），单位 g/mol。它刻画「这杯溶液的平均分子有多重」，不是「组织复杂度」——分布均匀度由 shannon_entropy 承担，两者不可互相替代
     */
    mean_molar_mass_g_mol?: number;
    /**
     * 能解析摩尔质量的物种占比（n/N）；不是全覆盖时 mean_molar_mass_g_mol 只代表可解析部分
     */
    molar_mass_coverage?: string;
  };
  /**
   * 015 阶段 C：显式电子转移的如实记录。氧化态由输入与规则决定，求解器不做 pe 全局平衡（D-015-06）。`fraction` 是一阶定律 f=1−exp(−k·t) 在 reaction_time_s 处的值；`capacity_mmol_per_L` 是氧化剂与还原剂当量取小后的上限——两者相乘才是实际转移量。
   */
  redox?: {
    rule_id: string;
    law: "instant" | "mass" | "surface" | "thermal" | "catalytic" | "none" | "unmodelled";
    /**
     * 被还原的物种 id
     */
    oxidant: string;
    /**
     * 还原产物物种 id
     */
    product: string;
    /**
     * 还原剂 compound_id
     */
    reductant: string;
    /**
     * 自加入还原剂起的真实秒数（前端时钟）
     */
    elapsed_s: number;
    /**
     * 该时刻的转化分数
     */
    fraction: number;
    /**
     * 受氧化剂/还原剂当量限制的最大可转移量
     */
    capacity_mmol_per_L: number;
    /**
     * 本时刻实际转移量
     */
    converted_mmol_per_L: number;
    /**
     * 速率是否教学量级/估算值
     */
    teaching?: boolean;
  }[];
  /**
   * 015 纯加法出口：在场但不溶解、不参与平衡的固体（如 MnO₂、SiO₂）。由卡的 insoluble=true + 无 element_composition + 非沉淀 + 非计量终态反应物判定；基准取自卡上的溶解度依据，不在代码里写死物质名
   */
  inert_solids?: {
    compound_id: string;
    formula?: string | null;
    /**
     * 投料摩尔数
     */
    mol: number;
    /**
     * 已溶解量（本类固相恒为 0，留字段以便未来接入溶解路径）
     */
    dissolved_mol?: number;
    /**
     * 固体外观色（漫反射，非溶液透射）
     */
    color?: string;
    /**
     * 不溶依据（卡上 solubility_note/solubility 原文）
     */
    basis?: string;
  }[];
}
export interface SpeciesConcentration {
  /**
   * 物种 ID（如 H+ / OH- / CH3COO-）
   */
  species_id: string;
  /**
   * 摩尔浓度 mol/L
   */
  concentration_mol_L: number;
  /**
   * 活度（可选，求解器给出）
   */
  activity?: number;
  /**
   * 摩尔分数（可选）
   */
  mole_fraction?: number;
}
export interface Precipitate {
  /**
   * PHREEQC 相名（Cerargyrite/Barite/…），来自固相卡 properties.phase_name
   */
  phase_name: string;
  /**
   * 对应事实层固相卡 id（映射来自卡，不硬编码）
   */
  compound_id: string;
  /**
   * 平衡后容器内该相的总摩尔数（不是浓度）
   */
  mol: number;
  /**
   * 本次求解相对请求中 present_phases 的变化：正=新析出，负=回溶（014 再溶解链）
   */
  delta_mol?: number;
  /**
   * 饱和指数 SI（平衡后应≈0；未达平衡或相量耗尽时可为负）
   */
  si: number;
  /**
   * 固相卡 d50（沉降/截留输入，原样透传）
   */
  d50_mm?: number;
  /**
   * 固相晶体密度（体积换算输入）
   */
  density_g_ml?: number;
  /**
   * 固相外观色（表现层，来自卡 presentation.solid_color）
   */
  color?: string;
  /**
   * 摩尔质量（质量换算）
   */
  molar_mass_g_mol?: number;
  /**
   * 固相体积分数 = mol·M/ρ / 溶液体积（浑浊度与沉降层厚度的输入）
   */
  volume_fraction?: number;
  /**
   * 固相质量浓度 g/L（浑浊强度归一化的输入，比体积分数更贴近散射观感）
   */
  mass_g_per_l?: number;
}
export interface GasRelease {
  compound_id: string;
  /**
   * 本次逸出到气相的摩尔数（亨利定律：液相过饱和部分）
   */
  mol: number;
  /**
   * 本次释放的元素碳总量（气相 + 液相溶解碳），用于 1:1 计量验收
   */
  carbon_mol?: number;
}
/**
 * 本次求解所用热力学库（014）：基线 + 扩展层版本与哈希。任一变动都换 db_ver，缓存与证据自动失效。
 */
export interface Database {
  /**
   * 只读基线文件名（如 minteq.dat.snapshot）
   */
  baseline: string;
  /**
   * 扩展层版本（无 overlay 时为 null）
   */
  overlay_version?: string | null;
  /**
   * 基线+扩展的合并库指纹，进求解缓存键
   */
  db_ver: string;
  /**
   * 运行库文件 sha256
   */
  sha256?: string | null;
}
export interface Source {
  kind: "solver" | "authoritative_db" | "computed";
  /**
   * 求解器/数据源标识
   */
  ref: string;
  version?: string | null;
  snapshot_date?: string | null;
}
