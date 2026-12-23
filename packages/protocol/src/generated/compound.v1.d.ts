// GENERATED from schemas/compound.v1.schema.json — DO NOT EDIT. Run pnpm build:types.

/**
 * 外观表现（presentation 层），可夸张但必须标来源，不受零错红线约束
 */
export type Presentation = {
  /**
   * 溶液颜色从哪来（015 必填）：colorless=无色（零数据成本）；spectrum=有实测谱；band_model=有峰位/消光系数；from_color=由 solution_color 反推。后三者必须在 content/optics/species_spectra.json 有对应记录，并由 color_species 指明是哪个物种。
   */
  color_source: "colorless" | "spectrum" | "band_model" | "from_color";
  /**
   * 显色物种 id（color_source != colorless 时必填）：显色的是溶解后的物种（Cu+2 / FeOH+2 / MnO4- / 指示剂两态），不是化合物本身。
   *
   * @minItems 1
   */
  color_species?: [string, ...string[]];
  /**
   * 外观描述（如无色透明液体）
   */
  appearance?: string;
  /**
   * 溶液颜色（表现层显示值）。015 起降级为 color_source=from_color 的输入种子，不作为有色溶液的最终显示色。
   */
  solution_color?: string;
  /**
   * 固体粉末/晶体外观色（表现层：底部堆积、药匙内、瓶内试剂；010）
   */
  solid_color?: string;
  /**
   * 晶体习性（016 表现层）：长出来的晶体按此形状渲染，不是休止角粉末锥。cubic=立方（明矾近似八面体用 octahedral）、needle=针状（硝酸钾）、plate=片状、prismatic=柱状、powder=粉末（试剂投料默认）。
   */
  crystal_habit?: "cubic" | "needle" | "plate" | "octahedral" | "prismatic" | "powder";
  indicator?: Indicator;
  notes?: string;
};

/**
 * 可玩物质卡：凡入库必须可玩。数据分 fact（计量/物性，零错签核）/ presentation（颜色/外观，可标来源夸张）/ safety（GHS 危害，严谨签核）三层。护栏字段保证来源/置信度/对拍/签核完整，非 verified 不进可玩层。
 */
export interface Compound {
  schema_version: "st.compound.v1";
  /**
   * 物质唯一 ID，小写 snake_case（双平台硬约束，见 01 第六节）
   */
  compound_id: string;
  names: BilingualName;
  /**
   * 化学式（如 HCl / CH3COOH / NH3·H2O），唯一标识化学身份
   */
  formula: string;
  /**
   * CAS 登记号，可选但推荐（构建期从 PubChem 快照取）
   */
  cas_number?: string | null;
  /**
   * 该卡主数据类型：fact 零错 / presentation 可标来源夸张 / safety 严谨签核
   */
  data_class: "fact" | "presentation" | "safety";
  properties?: CompoundProperties;
  safety?: Safety;
  presentation: Presentation;
  reagent_solution?: ReagentSolution;
  thermal_decomposition?: ThermalDecomposition;
  source: Source1;
  confidence: Confidence;
  review: Review;
  /**
   * 参数变更版本号；变更须递增而非原地覆盖，支持回滚
   */
  rule_revision?: number;
  /**
   * 凡入库物质必须可玩（01 第二节）；非 verified 不得置 true
   */
  playable: true;
  /**
   * 同为沉淀产物、但实验室常备干燥固体试剂（如碳酸钙粉末），经签核后可出现在固体试剂架供舀取；缺省 false
   */
  solid_reagent?: boolean;
}
export interface BilingualName {
  /**
   * 中文名
   */
  zh: string;
  /**
   * 英文名
   */
  en: string;
  /**
   * 常用别名（如醋酸/乙酸）
   */
  common?: string;
}
/**
 * 物性事实（fact 层），须零错签核；字段按需要扩展，禁止凭记忆写数值
 */
export interface CompoundProperties {
  /**
   * 摩尔质量 g/mol
   */
  molar_mass_g_mol?: number;
  /**
   * 密度 g/mL（标注温度条件）
   */
  density_g_ml?: number;
  /**
   * 酸解离常数 pKa（25°C，仅弱酸填）
   */
  pka?: number;
  /**
   * 碱解离常数 pKb（25°C，仅弱碱填）
   */
  pkb?: number;
  /**
   * pKa 说明（强电解质为何不填有限值等）
   */
  pka_note?: string;
  /**
   * pKb 说明
   */
  pkb_note?: string;
  /**
   * pKa 来源追溯（权威数据库反应行）
   */
  pka_source?: string;
  /**
   * pKb 来源追溯
   */
  pkb_source?: string;
  /**
   * 是否弱酸
   */
  weak_acid?: boolean;
  /**
   * 是否弱碱
   */
  weak_base?: boolean;
  /**
   * 是否强电解质（完全解离，不设有限 pKa/Kb）
   */
  strong_electrolyte?: boolean;
  /**
   * 溶解性描述或定量值（带条件）
   */
  solubility?: string;
  /**
   * 物性参考温度 K，默认 298.15（25°C）
   */
  reference_temp_K?: number;
  /**
   * 常温室温下的相态（010：固体走称量/取样/溶解路径，液体走倾倒；相态决定操作原语，不虚构）
   */
  phase?: "solid" | "liquid" | "gas";
  /**
   * 散粒堆密度 g/mL（含颗粒间隙，颗粒流与药匙取样的换算输入；010）
   */
  bulk_density_g_ml?: number;
  /**
   * 晶体真密度 g/mL（不含空隙，溶解后表观体积增量与比表面积计算用；010）
   */
  crystal_density_g_ml?: number;
  /**
   * Sauter 平均粒径 mm（比表面积 6/(ρ·d32)；溶解速率与 Beverloo 堵塞判据输入；010）
   */
  d32_mm?: number;
  /**
   * 溶质在水中的分子扩散系数 m²/s（25 °C 文献值）。Noyes–Whitney 的传质系数锚点——Stokes–Einstein 只用于温度/黏度外推，因为对电解质 SE 的绝对预测会差数量级（010）
   */
  diffusivity_m2_s?: number;
  /**
   * 扩散系数与粒径的取值说明（筛分粒度、文献来源性质）
   */
  diffusivity_note?: string;
  /**
   * 散粒物料休止角（底部堆积锥半顶角；010）
   */
  angle_of_repose_deg?: number;
  /**
   * 溶解度曲线（g 无水物 / 100 g 水，温度升序）。010 起溶解度上限由本表给出、不由相平衡求解判定（D-010-01）；数值为直接测量值，来源见 solubility_source。
   *
   * @minItems 2
   */
  solubility_curve?: [
    {
      temperature_K: number;
      g_per_100g_water: number;
    },
    {
      temperature_K: number;
      g_per_100g_water: number;
    },
    ...{
      temperature_K: number;
      g_per_100g_water: number;
    }[]
  ];
  solubility_source?: Source;
  /**
   * 显式声明该固体在常温水中的溶解度低于可测阈值（金属/难溶氧化物/碳酸盐）。置 true 时 solubility_curve 可省略，但必须给 solubility_note 说明依据。
   */
  insoluble?: boolean;
  /**
   * 不溶/难溶的依据说明（为什么没有溶解度曲线）
   */
  solubility_note?: string;
  /**
   * 溶解度曲线的计量口径（016）：anhydrous_per_100g_water = 每 100 g 水能溶的无水物克数（全库既有口径，D-010-08）；hydrate_per_100g_water = 每 100 g 水能溶的水合物（含结晶水）克数。口径不混用：比较前由引擎按 hydrate_waters 换算，不允许拿水合物质量直接比无水物曲线。
   */
  solubility_basis?: "anhydrous_per_100g_water" | "hydrate_per_100g_water";
  /**
   * 固体水合物的结晶水数 n（CuSO4·5H2O → 5，CH3COONa·3H2O → 3）。溶解时结晶水进母液、结晶时从母液带走；化学计量组成由 n 与摩尔质量算出，不查表、不手填（016）。
   */
  hydrate_waters?: number;
  /**
   * 熔化/相变（016）：水合物在其自身结晶水中熔化的相图身份。不一致熔化（incongruent/peritectic，如三水合醋酸钠 58 ℃）时晶格崩溃放出结晶水，但无水盐在该水量里溶不完，多余固相沉降 = 相分离——是真实现象，不是数据缺陷。
   */
  melting?: {
    /**
     * 一致熔化 = 熔成同组成均匀液相；不一致熔化 = 熔化即相分离，需升温到液相线才回到单一液相。
     */
    type: "congruent" | "incongruent";
    /**
     * 熔化温度 K。不一致熔化时即 peritectic 温度（三水合醋酸钠 331.15 K）。
     */
    melting_temp_K: number;
    /**
     * peritectic 点无水盐质量分数（三水合醋酸钠 0.6028）。低于该组成的起始液在 58 ℃ 可无残盐熔化；高于则熔化即相分离。
     */
    peritectic_composition_wt?: number;
    /**
     * 使 peritectic 组成的熔体回到单一液相所需温度 K（三水合醋酸钠约 350.75 K / 77.6 ℃）。type=incongruent 时必填。
     */
    homogeneous_temp_K?: number;
    /**
     * 熔化潜热 J/g（水合物质量口径）。结晶放热走同一本能量账，符号相反。
     */
    enthalpy_J_per_g: number;
    /**
     * 二元相图数据文件相对 content/ 的路径（如 phase-diagrams/naoac-water.json），液相线分段与共晶点由文件驱动。
     */
    phase_diagram?: string;
    source?: Source1;
    /**
     * 引擎是否建模该熔化。true = 加热越过熔点即按潜热平台熔化（水合物熔成自身结晶水溶液、冰熔成水）；false = 只登记热化学事实供 Turnbull 等审计——无水盐熔体属非水体系，本片不建模（spec-016 §不做），不得假装能熔。
     */
    modeled?: boolean;
    /**
     * 口径说明（同元/不一致、为何 modeled=false 等）
     */
    note?: string;
  };
  /**
   * 成核参数（016/返修）：γ 是**「晶体—液相」这一对的性质**，不是物质常数——晶体与自身熔体的界面能（Turnbull，60–110 mJ/m²）和与稀溶液的界面能（Mersmann，2–18 mJ/m²）本就差一个量级，故用 gamma_domain 显式区分，禁止跨域混用。σ* 由 γ 经 CNT 成核率阈值算出（逐物质不同），有实测 MSZW 时以实测封顶。诱导期是过程量，只承诺函数形式。
   */
  nucleation?: {
    /**
     * 固-液界面能 mJ/m²。有溶解度曲线就必须有本字段（覆盖率门禁）。
     */
    gamma_mJ_m2: number;
    /**
     * γ 的取得方式：mersmann = 0.414·k_B·T·(N_A·ρ_c/M)^(2/3)·ln(c_sol/c_eq) 由既有数据算出；turnbull = k·ΔH_fus·h/V_m；measured = 实测。
     */
    gamma_method: "mersmann" | "turnbull" | "measured";
    gamma_source?: Source1;
    /**
     * 交叉校验快照（tools/derive-nucleation.py 输出）。**必须注明比较对象**——`rel_diff` 本身没有意义，只有「哪两个量之差」才有意义（旧实现把「实测 vs Mersmann」的比值记在 crosscheck 里，制造了「做过两式校验」的假象）。
     */
    gamma_crosscheck?: {
      method: "mersmann" | "turnbull";
      gamma_mJ_m2: number;
      rel_diff: number;
      /**
       * 比较对象：measured_vs_mersmann = 实测 γ 与 Mersmann 关联值之差（溶液域审计）；turnbull_vs_mersmann = 熔体域与溶液域两式之差（范畴不同，只作记录）；turnbull_vs_measured = 熔体域 Turnbull 与熔体实测之差（真正可判合格与否）。
       */
      compared: "measured_vs_mersmann" | "turnbull_vs_mersmann" | "turnbull_vs_measured";
    };
    /**
     * 介稳阈值 σ*（按 sigma_basis 的口径）。**定义**：均质成核率首次达到 1 cm⁻³·s⁻¹ 的过饱和度（MSZW 的操作定义），由 γ、分子体积与温度经 CNT 算出——逐物质不同、可复算。有实测 MSZW 时取实测值（measured），否则取 CNT 值（derived）。σ < σ* 永不自发成核。
     */
    sigma_star?: number;
    /**
     * 均质 CNT 上界：成核率 J = A·exp(−16πγ³v²/(3k³T³ln²S)) 达到 1 cm⁻³·s⁻¹ 的 σ（A = 1e33 m⁻³s⁻¹，经典 CNT 动力学前因子）。有效 σ* 只许 ≤ 本值（异质催化只会降低阈值），两个数都留档，便于审计「收紧而非放宽」。
     */
    sigma_star_homogeneous?: number;
    /**
     * 诱导期定标参数 t_ref：σ = 2σ* 时取该秒数（缺省 10 s）。t_ind = t_ref·(σ/σ* − 1)^(−2)，单一可测参数 + 固定函数形式。
     */
    induction_ref_s?: number;
    /**
     * 来源等级：measured 实测；derived 由权威数据经公认关联式算出（不是 estimated）；estimated 仅 L1/L2 皆无时的显式占位，不参与定量验收。
     */
    level: "measured" | "derived" | "estimated";
    /**
     * 取值说明与输入快照路径
     */
    note?: string;
    /**
     * γ 的适用域：solution = 晶体与**稀溶液**的界面（由 Mersmann 关联式或实测给出，引擎的溶液结晶走这条）；melt = 晶体与**自身熔体**的界面（Turnbull 或熔体过冷实测）。跨域不得混用：Turnbull 值写进 solution 域、或拿熔体 γ 去算溶液过饱和度，门禁一律判错。
     */
    gamma_domain: "solution" | "melt";
    /**
     * σ 的口径，**只有一种**：σ = c/c_sat(T) − 1（无量纲）。整条链（成核判据、诱导期、σ*、γ 对拍、HUD 读数）都用这一个量，不提供 ΔT 口径——熔体域的最大过冷度是 γ 的**取证依据**（由 ΔT_max 反推 γ），不是 σ 的另一个单位。两种口径并存时，同一杯液体会同时有 σ_c=0.08 与 σ_T=54，判据就会各说各话。
     */
    sigma_basis: "concentration_ratio";
    /**
     * 熔体域界面能（审计用）：同一晶体与自身熔体的界面。有熔化焓的卡必须落此值（Turnbull），有实测（如由最大过冷度反推）则优先实测。它与 gamma_mJ_m2（溶液域）不是同一个量，**不得**互相替代。
     */
    gamma_melt?: {
      gamma_mJ_m2: number;
      method: "turnbull" | "measured";
      source?: Source1;
      note?: string;
    };
    /**
     * 实测介稳区反推的 σ*（按 sigma_basis 口径）。有它才叫「实测封顶」：σ* 取本值，CNT 值另存 sigma_star_homogeneous 作对拍（比值须在 0.5–2，超出说明 γ 或 MSZW 至少有一个错）。没有实测 MSZW 的物质不填本字段。
     */
    sigma_star_measured?: number;
  };
  /**
   * 该物质完全解离后贡献的 PHREEQC 元素计量（元素名 → 每分子系数，如 AgNO3 → {Ag:1,N(5):1}）。求解器只从此字段读计量，不在代码里维护物质→元素表（014）。
   */
  element_composition?: {
    [k: string]: number;
  };
  /**
   * 是否为「沉淀产物」相卡（014）：true 时该卡只作为求解产物/物种面板条目存在，不进器材柜固体试剂栏；必须同时给 phase_name 与 phase_composition。
   */
  precipitate?: boolean;
  /**
   * PHREEQC 热力学相名（如 Cerargyrite / Barite / Calcite / Ferrihydrite）。求解器据此组装 EQUILIBRIUM_PHASES 并把相量映射回物质卡；代码不写死矿物名（014）。
   */
  phase_name?: string;
  /**
   * 相组成（PHREEQC 元素名 → 每摩尔相的元素摩尔数，取自 PHASES 段反应式）。用于从元素总量中扣除已沉淀部分并换算相量。
   */
  phase_composition?: {
    [k: string]: number;
  };
  /**
   * 相溶解反应的 log K（PHASES 段 `log_k` 原值，来源锚定）。仅作卡片记录与验收判据，不参与前端计算。
   */
  log_k?: number;
  /**
   * 沉淀颗粒中位粒径 mm（014）：Stokes 沉降速度与过滤截留的输入。与易溶盐的 d32_mm（比表面积口径）分开，避免两个口径互相冒充。
   */
  d50_mm?: number;
  /**
   * 固相溶解时释放的气体（014，如 CaCO3 + 2H+ → Ca2+ + CO2 + H2O）。求解器按卡计量把溶解摩尔换算为碳计量与气相摩尔。
   */
  dissolution_gas?: {
    compound_id: string;
    mol_per_mol: number;
  };
  /**
   * 同质多晶（014）：同组相在同一溶液中只能出现一个。稳定相常驻候选；亚稳相按温度窗口成核（nucleates_above_K / nucleates_below_K），并可按实测 t50 表向目标相转变。选择规则属定性动力学近似，卡上必须写明来源。
   */
  polymorph?: {
    /**
     * 多晶组名（如 caco3）。同组相不共存，求解器按此互斥。
     */
    group: string;
    role: "stable" | "metastable";
    /**
     * 低于该温度时该相成核（与同组相的 nucleates_above_K 互补）
     */
    nucleates_below_K?: number;
    /**
     * 高于该温度时该相成核
     */
    nucleates_above_K?: number;
    /**
     * 陈化后转变目标的 compound_id（亚稳相用）
     */
    transforms_to?: string;
    /**
     * 转变半衰期表（实测/文献值），按 1/T 线性插值；不给就不转变（缺数据不猜）。
     */
    transform?: {
      /**
       * @minItems 2
       */
      t50_table: [
        {
          temperature_K: number;
          t50_s: number;
        },
        {
          temperature_K: number;
          t50_s: number;
        },
        ...{
          temperature_K: number;
          t50_s: number;
        }[]
      ];
      source: string;
    };
  };
  /**
   * Ostwald 熟化（014）：LSW 理论 r³ = r0³ + Kt，K 由界面能、摩尔体积、单体扩散系数与平衡浓度给出。缺界面能的相不参与熟化（不猜常数）。
   */
  aging?: {
    /**
     * 固液界面能 J/m²（晶体生长文献汇编值，±20%）
     */
    interfacial_energy_j_m2: number;
    /**
     * 单体（离子）扩散系数；缺省按 1e-9 m²/s（水中离子量级）
     */
    monomer_diffusivity_m2_s?: number;
    source: string;
  };
  /**
   * 光敏变色（014，纯表现层定性现象）：仅改固相显示色，不改质量与化学出口。如 AgCl 见光析出银而变灰紫。
   */
  photochromic?: {
    dark_color: string;
    /**
     * 实验室光照下变到一半的时间（定性量级，非量子产率推算）
     */
    t50_s: number;
    note: string;
  };
  /**
   * 液体折射率 n（20 °C，钠 D 线 n20/D）。液-液界面菲涅尔反射的物理源：两相邻液相折射率不同即可见界面，不写死物质对。水 1.333、液体石蜡 1.467（20 °C lit.）。
   */
  refractive_index?: number;
  /**
   * 液体表面张力 mN/m（20 °C）。液-液界面张力按 Antonow 近似 γ_AB≈|γ_A−γ_B| 派生，进而给毛细长度 l_c=√(γ/(Δρ·g))（弯月面上翘尺度）。水 72.75、液体石蜡约 31 mN/m。
   */
  surface_tension_mN_m?: number;
  /**
   * 动力黏度 mPa·s（20 °C）。液滴 Stokes 速度 v=g·d²·Δρ/(18μ) 的分母；搅拌→Hinze 液滴粒径→乳化带恢复时间链的输入。
   */
  viscosity_mPa_s?: number;
  /**
   * 不互溶的化合物 ID 列表（如 ["water"]）。与 density_g_ml 共同决定液-液分层：两液相不相溶且密度差 >0.05 g/mL 即分层，不写物质特判。
   */
  immiscible_with?: string[];
  /**
   * 比热 J/(g·K)（定压）。仅在有权威源时填；液体石蜡无权威源 → 不填 → 不进热账（D-017-06：宁可不做，不做假数）。
   */
  cp_J_per_gK?: number;
}
/**
 * 溶解度曲线的来源（Lange's/CRC/NTP-HSDB 直接测量值；与 logK 快照分列，避免双真理源）
 */
export interface Source {
  /**
   * 来源类别；cameo_fact 为隔离仓事实性结论，computed 为对拍推导
   */
  kind: "authoritative_db" | "official_doc" | "literature" | "cameo_fact" | "computed";
  /**
   * 来源标识（数据库名/文档/URL/DOI）
   */
  ref: string;
  /**
   * 取数 endpoint（构建期快照来源）
   */
  endpoint?: string | null;
  /**
   * 数据许可（CC-BY-SA 衍生须标）
   */
  license?: string | null;
  /**
   * 数据源版本
   */
  version?: string | null;
  /**
   * 快照日期 ISO-8601
   */
  snapshot_date?: string | null;
  /**
   * 快照 sha256，保证可追溯与可回滚
   */
  sha256?: string | null;
}
/**
 * 来源链：kind + ref 必填；权威衍生需带 version/snapshot_date/sha256
 */
export interface Source1 {
  /**
   * 来源类别；cameo_fact 为隔离仓事实性结论，computed 为对拍推导
   */
  kind: "authoritative_db" | "official_doc" | "literature" | "cameo_fact" | "computed";
  /**
   * 来源标识（数据库名/文档/URL/DOI）
   */
  ref: string;
  /**
   * 取数 endpoint（构建期快照来源）
   */
  endpoint?: string | null;
  /**
   * 数据许可（CC-BY-SA 衍生须标）
   */
  license?: string | null;
  /**
   * 数据源版本
   */
  version?: string | null;
  /**
   * 快照日期 ISO-8601
   */
  snapshot_date?: string | null;
  /**
   * 快照 sha256，保证可追溯与可回滚
   */
  sha256?: string | null;
}
/**
 * GHS 危害（safety 层），严谨签核，驱动错误操作后果
 */
export interface Safety {
  /**
   * GHS 危险公示码（如 H302）/ 象形图代码
   */
  ghs_codes?: string[];
  /**
   * 警示词
   */
  signal_word?: "danger" | "warning" | "none";
  /**
   * 危害说明（如腐蚀性、遇水放热）
   */
  hazard_notes?: string;
  source?: Source1;
}
/**
 * 指示剂响应：表现层按求解 pH 用 Henderson–Hasselbalch 连续混色，现象由状态派生而非逐反应手写
 */
export interface Indicator {
  /**
   * 指示剂酸解离常数 pKa（25°C），fact 层零错签核
   */
  pka: number;
  /**
   * 酸式色（pH < pKa−1 时的显示颜色，如 red / colorless）。015 起仅作人读描述与降级兜底，色值由 species_acid 的吸收谱推导。
   */
  acid_color: string;
  /**
   * 碱式色（pH > pKa+1 时的显示颜色，如 yellow / pink）。同上。
   */
  base_color: string;
  /**
   * 酸式的光谱物种 id（如 methyl_orange_acid）；无色态可留空——无谱即无色，不造色。
   */
  species_acid?: string;
  /**
   * 碱式的光谱物种 id（如 methyl_orange_base / phenolphthalein_base）
   */
  species_base?: string;
  /**
   * 痕量探针的标称浓度 mol/L（约 3 滴 0.1% 指示剂溶液 / 50 mL ≈ 1×10⁻⁵）。指示剂不参与平衡求解，但参与 Beer–Lambert——没有浓度就没有吸收强度。
   */
  probe_concentration_mol_L?: number;
  /**
   * 来源与观测说明
   */
  note?: string;
}
/**
 * 试剂瓶标签浓度（008）：玩家从试剂架取用的瓶装溶液初始条件，非求解结果——故不违反诚实计算红线，但须来源锚定并经用户签核。仅可瓶装可玩物质填写；纯水等溶剂型物质以 solvent 标记、浓度仅作参考。
 */
export interface ReagentSolution {
  /**
   * 瓶装溶液标称浓度 mol/L（操作初始条件，非计算值）
   */
  concentration_mol_L: number;
  /**
   * 是否溶剂型（如蒸馏水）；浓度仅参考，求解按溶剂特例处理
   */
  solvent?: boolean;
  /**
   * 是否危险试剂（如浓硫酸）；走热效应/后果写实路径，不进稀区主求解
   */
  hazard?: boolean;
  /**
   * 适用范围/注意事项（如浓区体系、仅供滴加）
   */
  applicability?: string;
  /**
   * 浓度来源：实验室常规试剂规格 + 用户签核日期
   */
  source: string;
  /**
   * 试剂分格类别（事实层唯一真理源：酸/碱/盐/指示剂/溶剂）；前端 categoryOfReagent 只读本字段，不再按 compound_id 字符串猜测
   */
  category: "acid" | "base" | "salt" | "indicator" | "solvent";
}
/**
 * 019 热分解事实层：平衡分解压 + Arrhenius 表面反应动力学，气体产物进顶空账并反作用于平衡压；无此字段的物质不参与热分解（未签核不进热账）
 */
export interface ThermalDecomposition {
  /**
   * 分解固相产物 compound_id
   */
  product_solid: string;
  /**
   * 分解气相产物 compound_id
   */
  gas_product: string;
  /**
   * 每 mol 反应物放出的气体摩尔数
   */
  gas_mol_per_mol: number;
  log10_p_eq: {
    A: number;
    B: number;
    C: number;
    convention: string;
    /**
     * @minItems 2
     * @maxItems 2
     */
    valid_T_C?: [number, number];
    self_check?: string;
  };
  /**
   * 标准分解反应焓 kJ/mol（吸热进同一能量账）
   */
  enthalpy_kJ_per_mol: number;
  activation_energy_kJ_per_mol: number;
  rate_prefactor_per_s: number;
  source: Source1;
  confidence?: Confidence;
}
export interface Confidence {
  /**
   * verified=用户签核进可玩层；extracted=候选池；crosschecked=AI 对拍；ml_guess=禁用（门禁拒绝）
   */
  level: "verified" | "extracted" | "crosschecked" | "ml_guess";
  /**
   * 置信度说明
   */
  note?: string;
}
export interface Review {
  /**
   * 签核状态；仅 signed_off 允许 playable=true
   */
  status: "signed_off" | "pending" | "rejected";
  /**
   * 签核人（用户）
   */
  reviewer?: string | null;
  /**
   * 签核日期 ISO-8601
   */
  date?: string | null;
  /**
   * AI 独立对拍记录路径（指向 content/ai-crosscheck/）
   */
  ai_crosscheck?: string | null;
}
