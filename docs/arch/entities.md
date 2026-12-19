> 本文件是 `01-Architecture.md` 的专题分册：**只在需要时读**。索引与路由见 `01-Architecture.md`，文档地图见 `docs/docmap.json`。
> 内容与 01 同源、口径未变；改动按 `03-DocDD-Process.md` 第六节分级。

# 数据模型与实体契约

**事实源层级（权威链，逐层派生、不并列争夺"唯一"）**：

| 层 | 权威对象 | 谁派生谁 | 对齐机制 |
|---|---|---|---|
| 数值层 | 权威源 `.dat` 快照（热力学 logK/ΔH 唯一数值真理源） | 派生出精校卡 | `source.sha256` 锚定快照 |
| 结构层 | `schemas/*.v1.schema.json`（结构唯一事实源） | 约束精校卡与投影契约形状 | 各语言类型由 schema 生成 |
| 精校层 | `content/rules/` 物质卡/规则卡（条件、来源、置信度） | 物化出运行时 ruleset | `confidence`/`review` 签核、体系级黄金用例 |
| 运行层 | `content/materialized/ruleset.json`（运行时事实源） | 供求解器加载 | `ruleset_version` + `ruleset_sha256` |
| 投影层 | `st.bench_snapshot.v1` 等汇编投影 | 由容器状态出口派生，非事实层 | 每条数值带 `source_ref` 回指上游 |

> 各层的"唯一"只在本层成立：文档层以 `01` 为真理源、结构层以 schema 为准、数值层以 `.dat` 快照为准、运行层以物化 ruleset 为准。判定现状数字一律下沉到对应权威文件，不在上层文档复写。

### 5.1 核心实体（现行 = `schemas/` 已发布；规划另列）

**现行实体（事实源 `schemas/`，CI 核验均已发布）**：

| 实体 | 作用 | 关键字段 |
|---|---|---|
| `compound` | 可玩物质卡（凡入库必须可玩） | `names`、`formula`、`properties`、`safety`、`playable`、`source`、`confidence`、`review`；固相另带 `precipitate`、`phase_name`（与 `EQUILIBRIUM_PHASES` 逐字对齐）、`phase_composition`、`log_k`、`crystal_density_g_ml`、`d50_mm`、`element_composition`、`dissolution_gas`、`insoluble`；**016** 增 `hydrate_waters`、`solubility_basis`（缺省 `anhydrous_per_100g_water`）、`melting`（`type` `congruent|incongruent`、`melting_temp_K`、`peritectic_temp_K`、`peritectic_composition_wt`、`homogeneous_temp_K`、`enthalpy_J_per_g`、`phase_diagram`、`modeled=false` 只登记热化学、不建模熔化）、`nucleation`（**溶液域** `gamma_mJ_m2`/`gamma_method`/`gamma_domain=solution`/`sigma_basis`/`sigma_star`/`sigma_star_homogeneous`/`sigma_star_measured`/`induction_ref_s`/`level`/`gamma_crosscheck`；**熔体域** `gamma_melt{gamma_mJ_m2, method=turnbull, source}`，两域互不替代（`D-016-11`））、`presentation.crystal_habit` |
| `apparatus` | 实验台器材（参数单一事实源，驱动 2.5D 程序化几何/容量/物理约束） | `capacity_mL`、`graduations`、`max_temp_K`、`sealable`、`asset`、`physics`（含 `empty_mass_g` 器皿自重，天平毛重项）；加热器材加 `heating`（`power_W` 标称功率带来源、`kind` 热源类型）；`type` 枚举含 `reagent_bottle`（细颈试剂瓶，装以浓度定义的瓶装溶液） |
| `reaction_rule` | 条件化真实反应（核心） | `equilibrium`/`kinetics`/`thermo`(定量)、`applicability`、`numerics`、`effects`、`endpoint`（计量终态通道：`emission.elements` 焰色元素引用、`qualitative` 文案词、`gas_product`、`heat_kJ_per_extent`）、`source`/`confidence`/`ai_crosscheck`、`data_class`；**017 去写死块**：无 `redox` 属性、无 `kinetics.teaching`/`basis`（电子与质子计量归 `redox_couple` + 求解器） |
| `thermal_constants` | 热演化与相变物理常数（`st.thermal_constants.v1`，物理层，与化学事实层分列、来源锚定） | `constants`（`antoine_water` A/B/C+convention、`water_cp`、`water_enthalpy_vaporization`、`heat_loss_coeff` 等，auth 源 NIST/IAPWS；标为近似者明确标注） |
| `species_spectra` | 溶液颜色的数据层（`st.species_spectra.v1`，015）：**颜色挂物种，不挂化合物卡** | `spectra_version`、`solvent`、`records[]`（`species_id`、`method` 四档 `measured`/`computed`（TD-DFT 折带）/`band_model`（λmax/εmax/FWHM）/`from_color`、`confidence`、`points[]` 或 `bands[]`、`assignment`（`auto_match`/`elements`/`oxidation_states`：显色归属写进数据，不从 `species_id` 猜价态）、`source`（`ref`/`endpoint`/`license`/`snapshot_date`/`sha256` 全必填，哈希由 `tools/stamp-spectra.py` 生成并校验））。无色物种不建记录（ε≡0）；化合物卡用 `presentation.color_source` + `color_species` 指向本表，门禁校验指向存在，并由 `tools/visual-resolve.py` 判定「声明级别 = 数据支持级别」 |
| `flame_lines` | 焰色的数据层（`st.flame_lines.v1`，015 阶段 I）：**焰色挂元素与发光体，不挂化合物卡** | `flame_lines_version`、`reference_temperature_K`（`nist_intensity` 的标定条件：电弧/火花 5000 K）、`flame_temperature_K`（本引擎采用的火焰激发温度 2000 K）、`elements[]`（`element`、`name_zh`、`source`、`lines[]`：`kind` `atomic|molecular_band`、`emitter`（`Na I`/`CuCl`）、`wavelength_nm`、`fwhm_nm`、`upper_energy_ev`（原子线必填）、`nist_intensity`（原子线必填）、`relative_intensity`（换算到 `flame_temperature_K` 后元素内归一，最强 = 1000，分子带可更高）、`note`）；`source` 逐元素 `kind`/`ref`/`endpoint`/`license`/`snapshot_date`/`sha256`（指纹由 `tools/stamp-flame-lines.py` 生成并在门禁校验）。反应规则以 `endpoint.emission.elements` 引用元素符号，卡内不内联谱线；无谱线元素不出焰色 |
| `visual_audit` | 物质视觉的抽检台账（015，`st.visual_audit.v1`，`content/visual-audit/`）：**同一契约两份文件**——`ledger.json`（`kind=ledger`，人的裁决，只追加）与 `auto-verdicts.json`（`kind=verdicts`，`tools/visual-resolve.py` 的派生物，每次运行重建） | `entries[]`（`compound_id`/`reason` `estimated-spectrum|spectrum-weak|source-conflict|sampling-20pct`/`status` `agreed|pending|disagreed`/`verdict`/`reviewer`/`date`/`agent_note`/`resolution`；`agreed` 必带 reviewer+date，签核不可匿名）/ `verdicts[]`（`declared`/`expected`/`status`/`basis`/`matched_species[]`）。触发全检的三类见 `docs/arch/visual-data.md` §三 |
| `capability_ledger` | 能力承接清单（`st.capability_ledger.v1`，015 阶段 I，`content/optics/capabilities-015.json`）：**一条能力一行，零落点不得静默丢弃** | `slice`、`items[]`（`id` `C-nn`、`capability`、`why`、`criterion`（可判定的判据：测试名/断言/门禁命令）、`status` `implemented|scheduled|excluded`、`landing[]`（implemented 必填，每条须真实存在）、`next`（scheduled 必填）、`reason`（excluded 必填））。`tools/capability-check.py` 校验 id 唯一、落点存在、三项颜色能力域（C-01/C-02/C-03）均为 implemented |
| `redox_couple` | 氧化还原电对原语（`st.redox_couple.v1`，017）：半反应 + 标准电势；加一个反应 = 加一条数据，不改求解器 | `couple_id`、`oxidized_species`/`reduced_species`、`path`（`aqueous_network`\|`independent_organic`）、`element`/`oxidized_element`/`reduced_element`（aqueous 必填同元素且互异；independent 不得有）、`oxidized_species_coeff`/`reduced_species_coeff`、`extent_element_mol`（每 mol 氧化剂半反应进度转移的元素摩尔，I₂=2）、`n_electrons`、`n_protons`、`E0_V`、`E0_ph_basis`（酸性基准 0 / 有机形式电势 7）、`source{kind,ref,license,snapshot_date,sha256}`（内容哈希由 `tools/stamp-couples.py` 盖）、`review{reviewer,date}`、`signoff`（`pending`\|`signed`，signed 必带 review）、`rule_revision`、`note`、`basis`（independent 必填：独立路径代价） |
| `solution_speciation` | 每容器隐藏化学态（不可见反应也真实发生） | `species[]`（只含本次输入元素相关的物种、浓度 ≥1e-9 mol/L，D-015-15）、`ph`、`ionic_strength`、`temperature_K`、`equilibria`、`hidden_reactions`、`outcome`（三态出口）、`confidence`、`indicators`（实际加入的指示剂，供现象派生）、`physics_note`；**014 加法出口**（`solved` 逐位不变）：`precipitates[]`（`compound_id`/`phase_name`/`mol`/`delta_mol`/`saturation_index`/`color`/`d50_mm`/`crystal_density_g_ml`，由 `EQUILIBRIUM_PHASES` 读出，不手算 Ksp）、`gas_release[]`（按卡计量释气，`carbon_mol` 单列）、`database`（`baseline`/`overlay_version`/`db_ver`/`source_sha256`，进缓存键）；**015 纯加法出口**：`timestamp_ms`（原样回传，判面板版本）、`kinetics[]`（`rule_id`/`law`/`active`/`reason`：速率类型与激活状态，`none`/`unmodelled` 也给理由）、`complexity`（`species_richness`/`shannon_entropy`/`mean_molar_mass_g_mol`/`molar_mass_coverage`/`semi_quantitative`，只作刻画，缺失不影响 `solved`）；**017 重写出口**：`redox[]`（`oxidant_couple`/`reductant_couple`/`E_ox`/`E_red`/`delta_E`/`direction`（`oxidant_reduced`\|`none`）/`limit`（`equilibrium`/`oxidant_depleted`/`reductant_depleted`/`none`）/`converted_mmol_per_L`/`protons_exchanged`：能斯特条件电势 + 电子守恒 + 质子收支的瞬时平衡结果；无 `elapsed_s`/`fraction`/`rule_id`/`teaching`，D-017-13） |
| `phenomenon` | 现象类别注册表（`st.phenomenon.v1` 指令）：协议预留 12 类，当前实装 5 类（`color_change`/`precipitate`/`gas_bubble`/`temperature_change`/`splash`）（见第一节能力现状表） | `type`、`trigger`（可观测状态触发器）、`关联物理量` |
| `bench_world` | 自由台面世界状态（`st.bench_world.v1`）：器材/试剂瓶统一实例、位置/倾角/内容，前端权威 | `apparatus_instances[]`、`bench_bounds`、`ruleset_version`；**016 提纯账**：`charge[]`（`compound_id`/`anhydrous_g`，`D-016-14`）、`filter{cake_g, crystal_g, hold_up_mL}`、派生 `purity`、`yield`（`D-016-15`）；**016 补章派生 `solidForm`**（每拍）：`settle[]`（`compound_id`/`habit`/`d50_mm`/`v_mm_s`/`suspended_g`/`settled_g`）、`slurry{phi, phi_gel, gelled, habit}`；速度由物理层给（`D-017-01`/`D-017-02`），渲染只读 |
| `operation_event` | 操作原语事件（`st.operation_event.v1`）：取放/倾倒/倾角/称量/加固体/逐滴/搅拌/点火/灭火，物理量由操作产生无预设配比 | `event_id`、`op_type`、`source/target_instance_id`、`payload`（含 `mass_g`/`tare_g`/`drop_count`/`stir_rate_rad_s`/`power_W`）、`timestamp_ms`；坐标 `position_mm` 为正立面 `{x, z}`（台面左右 + 纵深），`y` 由支撑面派生 |
| `container_state` | 容器实时状态 WS 定向推送（`st.container_state.v1`）：按 `container_id` 定向、替换旧全局广播 | `container_id`、`speciation`、`directives[]`、`solve_latency_ms`、`solver_version` |
| `device_graph` | 装置连接图（`st.device_graph.v1`，011 定义契约）：**摆放与连接正交**——`bench_world` 管 x/z 位置，本实体管图拓扑与逐口物理 | `ports[]`（`port_id`/`instance_id`/`kind`/`inner_dia_mm`）、`joints[]`（`type`/`seal_quality`/`leak_area_mm2`/`insert_depth_mm`/`coax_offset_mm`/`size_fit`/`wetted`/`clamped`）、`vessels[]`（`headspace_mL`/`pressure_gauge_kPa`/`gas{air,co2,h2}`/`open`/`damage`）、`timestamp_ms`。承载「漏气 / 塞飞 / 炸裂」的物理状态；密封质量是随时间演化的量，需独立推送与内容寻址键，故不塞进 `bench_world` |
| `bench_snapshot` | 台面快照（`st.bench_snapshot.v1`，010 起取代旧实验报告）：**汇编投影，非事实层**，只记「此刻台面是什么」 | `snapshot_id`（内容寻址）、`containers[]`（含 `speciation` 与 `solids[]`；`solids[]` 带 `origin`、`d32_mm`/`d50_mm`、`no_melt`/`anhydrous`）、`items[]`、`source_refs[]`；数值零加工、逐条回指上游 |
| `phase_diagram` | 二元盐–水相图（`st.phase_diagram.v1`，016）：把溶解度、水合物身份与熔化路径连成显式关系，引擎只插值 | `diagram_id`/`system`/`salt`、`hydrate`（`waters`/`composition_wt`）、`liquidus[]`（`branch`+`w_salt`/`temperature_K`）、`special_points`（共晶/peritectic）、`source`；与卡上 `melting.phase_diagram` 双向引用 |

**规划中实体（schemas/ 尚无对应文件）**：暂无。`device_graph` 的 schema 已发布，但当前没有生产端：011 的密封/漏气/压强由前端 `joints` 与 `devicePhysics` 纯函数层承担，图结构（多容器连通、串并联管路）尚未启用（见 spec-015 阶段 E）。

**三类数据分层**：`fact`（计量/热力学/动力学，零错签核）、`presentation`（颜色/焰色/外观，可夸张但标来源，不受零错红线）、`safety`（GHS/危害，严谨签核，驱动错误操作后果）。

**正确性护栏（CI 必跑）**：计量守恒（原子数 + 电荷双核算，构建期轻量解析简式）、条件互斥（同一反应物集合+条件不得有两条 verified 规则，仅限表现/安全层，不约束平衡网络）、置信度闸门（非 verified 不进沙盒、禁 ml_guess）、来源/对拍/签核完整性、黄金用例集（中和/制氧/置换/沉淀/电解/弱酸/水解/缓冲/络合逐条断言）、`applicability` 必填、ORD 衍生带 CC-BY-SA 溯源。参数变更走 `rule_revision`，禁原地覆盖，可回滚。
