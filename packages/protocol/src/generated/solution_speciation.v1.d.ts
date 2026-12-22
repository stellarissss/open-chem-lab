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
   * pH 值（求解结果）；纯非水液相（无水相、如纯煤油/纯苯甲酸苄酯）不存在 pH，为 null——不伪造 7.0
   */
  ph: number | null;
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
   * 017：电对相遇的瞬时平衡记录（D-017-08…10）。由能斯特方程按溶液实际 pH 与活度算条件电势，方向（ΔE>0 自发）与限度（ΔE→0 或耗尽）由模型算出，非逐反应写死；电子守恒与质子收支同账（protons_exchanged 为按半反应结算的净质子 mmol/L，释放为正、消耗为负）。无时间轴、无 teaching 近似。
   */
  redox?: {
    /**
     * 按电势判定为氧化剂的电对 couple_id（高电势者被还原）
     */
    oxidant_couple: string;
    /**
     * 按电势判定为还原剂的电对 couple_id（低电势者被氧化）
     */
    reductant_couple: string;
    /**
     * 氧化剂电对在最终溶液 pH 与活度下的条件电势（V，vs SHE）
     */
    E_ox: number;
    /**
     * 还原剂电对在最终溶液 pH 与活度下的条件电势（V，vs SHE）
     */
    E_red: number;
    /**
     * E_ox − E_red（V）；>0 自发，≤0 不反应
     */
    delta_E: number;
    /**
     * oxidant_reduced = 氧化剂电对按半反应被还原、还原剂电对被氧化；none = ΔE ≤ 0（含 |ΔE| 在数值容差内、净转化低于报告阈值）——无显著自发净反应（诚实出口）
     */
    direction: "oxidant_reduced" | "none";
    /**
     * 限度：equilibrium = 推进到 ΔE→0；oxidant_depleted/reductant_depleted = 某一反应物耗尽；none = 未反应
     */
    limit: "equilibrium" | "oxidant_depleted" | "reductant_depleted" | "none";
    /**
     * 按 oxidant_couple 半反应式书写的反应进度 ξ（mmol/L）：该半反应式氧化态转化的物质的量
     */
    converted_mmol_per_L: number;
    /**
     * 半反应计量净质子转移量 mmol/L：按各半反应 m_H·ξ 结算（ξ_red·m_red − ξ_ox·m_ox），释放为正、消耗为负。它是化学计量账，不是溶液游离 H⁺ 浓度差（后者由 pH 给出；弱酸/水解放缓时两者量级可差数量级）
     */
    protons_exchanged: number;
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
  /**
   * 018 两相出口：在场但不进水相平衡的非水液相（与水不互溶、无元素计量、自成一层）。由卡 properties.phase=liquid + immiscible_with 含 water + 无 element_composition 判定；其体积不参与水相稀释归一，密度/折射率/界面张力由同一张卡的物性供现象层分层派生
   */
  inert_liquids?: {
    compound_id: string;
    /**
     * 该相体积 mL
     */
    volume_mL: number;
    /**
     * 密度 g/mL（决定浮于水面或沉于水下）
     */
    density_g_ml: number;
    /**
     * 卡上声明的互不相溶对象
     */
    immiscible_with?: string[];
    /**
     * 判据依据（数据驱动，不写死物质名）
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
