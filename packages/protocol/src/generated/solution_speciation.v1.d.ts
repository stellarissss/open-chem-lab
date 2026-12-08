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
