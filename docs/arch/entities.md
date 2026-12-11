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

**现行实体（单一事实源：`schemas/`，CI 核验表内实体均已发布）**：

| 实体 | 作用 | 关键字段 |
|---|---|---|
| `compound` | 可玩物质卡（凡入库必须可玩） | `names`(中英双语)、`formula`、`properties`、`safety`、`playable:true`、`source`、`confidence`、`review`；固相另带 `properties.precipitate`、`phase_name`（PHREEQC 相名，与 `EQUILIBRIUM_PHASES` 逐字对齐）、`phase_composition`（元素计量，用于把相量回算为化合物 mol）、`log_k`（log K，来源锚定主库 `PHASES`）、`crystal_density_g_ml`、`d50_mm`（沉降/过滤输入，表现层参数）、`element_composition`、`dissolution_gas`（溶解时释放的气体与 mol 比）、`insoluble` |
| `apparatus` | 实验台器材（参数单一事实源，驱动 2.5D 程序化几何/容量/物理约束） | `capacity_mL`、`graduations`、`max_temp_K`、`sealable`、`asset`、`physics`（含 `empty_mass_g` 器皿自重，天平毛重项）；加热器材加 `heating`（`power_W` 标称功率带来源、`kind` 热源类型）；`type` 枚举含 `reagent_bottle`（细颈试剂瓶，装以浓度定义的瓶装溶液） |
| `reaction_rule` | 条件化真实反应（核心） | `equilibrium`/`kinetics`/`thermo`(定量)、`applicability`、`numerics`、`effects`、`source`/`confidence`/`ai_crosscheck`、`data_class` |
| `thermal_constants` | 热演化与相变物理常数（`st.thermal_constants.v1`，物理层，与化学事实层分列、来源锚定） | `constants`（`antoine_water` A/B/C+convention、`water_cp`、`water_enthalpy_vaporization`、`heat_loss_coeff` 等，auth 源 NIST/IAPWS；标为近似者明确标注） |
| `solution_speciation` | 每容器隐藏化学态（不可见反应也真实发生） | `species[]`、`ph`、`ionic_strength`、`temperature_K`、`equilibria`、`hidden_reactions`、`outcome`（三态出口）、`confidence`、`indicators`（实际加入的指示剂，供现象派生）、`physics_note`；**014 纯加法出口**（既有 `solved` 出口逐位不变）：`precipitates[]`（在场固相：`compound_id`/`phase_name`/`mol`/`delta_mol`/`saturation_index`/`color`/`d50_mm`/`crystal_density_g_ml`，由 `EQUILIBRIUM_PHASES` 相量读出，代码不手算 Ksp）、`gas_release[]`（固相溶解按卡计量释放的气体，`carbon_mol` 单列元素总量）、`database`（本次求解所用基线+扩展层 `baseline`/`overlay_version`/`db_ver`/`source_sha256`，进缓存键） |
| `phenomenon` | 现象类别注册表（`st.phenomenon.v1` 指令）：协议预留 12 类，当前实装 5 类（`color_change`/`precipitate`/`gas_bubble`/`temperature_change`/`splash`）（见第一节能力现状表） | `type`、`trigger`（可观测状态触发器）、`关联物理量` |
| `bench_world` | 自由台面世界状态（`st.bench_world.v1`）：器材/试剂瓶统一实例、位置/倾角/内容，前端权威 | `apparatus_instances[]`、`bench_bounds`、`ruleset_version` |
| `operation_event` | 操作原语事件（`st.operation_event.v1`）：取放/倾倒/倾角/称量/加固体/逐滴/搅拌/点火/灭火，物理量由操作产生无预设配比 | `event_id`、`op_type`、`source/target_instance_id`、`payload`（含 `mass_g`/`tare_g`/`drop_count`/`stir_rate_rad_s`/`power_W`）、`timestamp_ms`；坐标 `position_mm` 为正立面 `{x, z}`（台面左右 + 纵深），`y` 由支撑面派生 |
| `container_state` | 容器实时状态 WS 定向推送（`st.container_state.v1`）：按 `container_id` 定向、替换旧全局广播 | `container_id`、`speciation`、`directives[]`、`solve_latency_ms`、`solver_version` |
| `device_graph` | 装置连接图（`st.device_graph.v1`，011 定义契约）：**摆放与连接正交**——`bench_world` 管 x/z 位置，本实体管图拓扑与逐口物理 | `ports[]`（`port_id`/`instance_id`/`kind`/`inner_dia_mm`）、`joints[]`（`type`/`seal_quality`/`leak_area_mm2`/`insert_depth_mm`/`coax_offset_mm`/`size_fit`/`wetted`/`clamped`）、`vessels[]`（`headspace_mL`/`pressure_gauge_kPa`/`gas{air,co2,h2}`/`open`/`damage`）、`timestamp_ms`。承载「漏气 / 塞飞 / 炸裂」的物理状态；密封质量是随时间演化的量，需独立推送与内容寻址键，故不塞进 `bench_world` |
| `bench_snapshot` | 台面快照（`st.bench_snapshot.v1`，010 起取代旧实验报告）：**汇编投影，非事实层**，只记「此刻台面是什么」 | `snapshot_id`（内容寻址）、`containers[]`（含 `speciation` 引用与 `solids[]`）、`items[]`、`source_refs[]`；数值零加工、逐条回指上游 |

**规划中实体（schemas/ 尚无对应文件）**：暂无。`device_graph` 的 schema 已发布，但当前没有生产端：011 的密封/漏气/压强由前端 `joints` 与 `devicePhysics` 纯函数层承担，图结构（多容器连通、串并联管路）尚未启用（见 spec-015 阶段 E）。011 把 `device_graph` 从规划移入现行（见上表），此前列出的其余实体均已发布。

**三类数据分层**：`fact`（计量/热力学/动力学，零错签核）、`presentation`（颜色/焰色/外观，可夸张但标来源，不受零错红线）、`safety`（GHS/危害，严谨签核，驱动错误操作后果）。

**正确性护栏（CI 必跑）**：计量守恒（元素原子数 + 电荷双核算，构建期轻量解析简式）、条件互斥（同一反应物集合+条件不得有两条 verified 规则，作用域限于表现/安全效果层条目，不约束平衡网络的重叠物种反应）、置信度闸门（非 verified 不进沙盒、ml_guess 禁）、来源/对拍/签核完整性、黄金用例集（中和/制氧/置换/沉淀/电解/弱酸电离/水解/缓冲/络合等逐条断言）、`applicability` 必填、ORD 衍生规则带 CC-BY-SA 溯源。参数变更走 `rule_revision`、禁原地覆盖、可回滚。
