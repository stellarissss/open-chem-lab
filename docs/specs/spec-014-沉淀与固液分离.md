# spec-014 · 沉淀与固液分离

## 目标

让溶液里的离子**变成看得见的固体**：过饱和就析出、析出就浑浊、静置会沉降、过滤能截留、加酸能再溶。

013 把「液体」画对了，011 把「装置」做真了；但到今天为止，台面上的一切化学仍然只发生在**一相**里——溶液只会变色、变浊一点、冒泡。真实实验室里最能一眼分辨「反应没反应」的，从来是**固相的出现与消失**。014 之后，杯子里的东西会有沉积、有上清液、有滤饼，倒进去的两种清液会变成一杯牛奶样的浑浊，再滤出一瓶清水。

## 范围

**做**：

- **事实层扩张（5 试剂 + 5 固相）**：硝酸银、氯化钡、硫酸钠、氯化铁、氯化钙五种瓶装试剂（0.1 mol/L）；氯化银、硫酸钡、氢氧化铜、氢氧化铁、碳酸钙五个固相（`properties.phase = "solid"` + `precipitate: true`，带 `phase_name`（PHREEQC 相名）、`log_k`、`phase_composition`、`crystal_density_g_ml`、`d50_mm`、`solid_color`，全部来源锚定）。固相卡**不进器材柜**（`precipitate: true` 由网关过滤），只作为产物与物种面板条目存在。
- **元素计量从代码迁到事实层**：`compound` 卡新增 `properties.element_composition`（PHREEQC 元素名 → 系数，如 `{"Na":1,"Cl":1}`），求解器只从物化 ruleset 读取，删除 `solver.py` 里的 `_ELEMENTS_OF` 硬编码表——「化学计量属于事实层」不再只是文档承诺。
- **数据库扩展层（Overlay）机制**：以权威 `.dat` 快照为**只读基线**，缺失的元素/物种/相写入 `content/db/overlay/<基线>/*.dat`，构建期按 PHREEQC 段边界合并为运行库，并产出 manifest（baseline/overlay 的 sha256、条目清单、冲突结论）。**既有黄金用例继续锚定原始基线**：同一体系在「基线」与「基线+扩展」下解必须逐位相同，由 `tests/db-overlay` 守门。
  - **首批真实条目 = 银氨络合物**（`Ag+ + NH3 = Ag(NH3)+`、`Ag+ + 2 NH3 = Ag(NH3)2+`）：主库 `minteq.dat.snapshot` 的 SOLUTION_SPECIES 里没有任何 Ag–NH₃ 物种，实测 AgCl 沉淀在 1 mol/L 氨水中仍「不溶」（Ag 溶解 0.018 mmol/10 mmol）；补入络合物后 Ag 全部溶解（10.0 mmol）——这是定性分析里「AgCl 溶于氨水、加硝酸又析出」的化学基础，也是本片最直观的再溶解玩法。
  - **实测修正（不是缺数据）**：无定形 Fe(OH)₃ 在主库中已以 `Ferrihydrite` 相存在（`Fe(OH)3 + 3 H+ = Fe+3 + 3 H2O`，log K 4.891，与 `phreeqc.dat` 的 `Fe(OH)3(a)` 同值），本片直接使用，不为它写 overlay；AgCl（`Cerargyrite`）、BaSO₄（`Barite`）、Cu(OH)₂（`Cu(OH)2`）、CaCO₃（`Calcite`）同样主库自带。
- **求解器析出**：候选相 = 「本溶液实际相关相（PHREEQC `GetPhases`）」∩「事实层固相卡 `phase_name`」，不把全库塞进输入；对候选相组装 `EQUILIBRIUM_PHASES 相 初始量 0`（初始量 = 容器里已有该相的量，允许回溶；新相给 0 = 只析出不回溶），`SAVE EQUILIBRIUM_PHASES` 后用 `SELECTED_OUTPUT`/`USER_PUNCH` 的 `EQUI("相")` 读回相量。出口新增 `precipitates[]`（相名、物质 id、平衡摩尔、本次变化摩尔、SI、颜色、密度、d50），既有 `solved` 字段不变（纯加法）。相名与物质卡的映射进事实层（`properties.phase_name`），代码不写死矿物名。
- **再溶解链（同一套平衡，不写特例）**：容器里已有的固相作为 `EQUILIBRIUM_PHASES` 初始量随请求回传；加酸、加水稀释后平衡自动回溶（CaCO₃ + HCl → 澄清 + CO₂；Fe(OH)₃/Cu(OH)₂ + 酸 → 澄清；AgCl + 氨水 → 澄清；AgCl/BaSO₄ + 盐酸 → 质量不变）。CaCO₃ 的碳按「气相 + 液相溶解碳」计量守恒（1:1，误差 ≤ 2%）；气泡量按亨利定律从液相 CO₂ 过饱和部分给出，卡上标 `dissolution_gas`。
- **表现（台面容器本体）**：浑浊度随固相体积分数上升；静置后出现**沉降层**（平铺饼状，颜色取自固相卡），上清液逐渐变清（时间常数由 Stokes 沉降速度给，不写死秒数）；溶液颜色与固相颜色分开算——蓝色溶液里漂着蓝絮，不该糊成一块。
- **过滤接线**：011 的滤纸/滤饼/Ruth 方程全部就绪，014 把「滤饼」从"质量"变成"颜色的层"：沉淀按 `retentionFraction(d50, 孔径)` 截留，滤饼厚度随质量增长、颜色按固相卡混色；穿透的细颗粒随滤液进瓶（滤液不会绝对清澈）。
- **验收物**：黄金用例 18 条（银/钡/铜/铁/钙 + 铝两性 + 文石/方解石 + 氨水弱碱）、前端纯函数断言 36 条、黄金截图 7 张（19 浑浊、20 沉降、21 滤饼、22 铝胶、23 铝溶解、24/25 AgCl 光敏前后）、`db-overlay` 门禁 1 套。

**不做**（以下四条属**化学上不需要**，不是"暂时做不了"；凡属后者一律进「待开发项」，不得写成"不做"）：

- 胶体的丁达尔散射与布朗运动（留 M3 现象深化）。
- 共沉淀、固溶体、混晶（真实但需要固溶体模型，另开）。
- 絮凝剂、搅拌对絮体尺寸的影响（只做「静置会沉降」这一条可学习因果）。
- 沉淀的电荷/表面吸附（PHREEQC 的 surface 模型不进本片）。

**待开发项：已全部补齐**（原表六项逐条销项，均在本片内闭环，无残余、无跨片遗留）：

| 项 | 落地方式 | 证据 |
|---|---|---|
| 晶型转变（文石/方解石） | `compounds/aragonite.json` 声明 `polymorph {group:"caco3", role:"metastable", nucleates_above_K:313.15, transforms_to:"calcium_carbonate", transform.t50_table}`；求解器**同质多晶互斥**（同组只允许一个候选：已有相优先 → 温度窗口 → 缺省稳定相）+ **陈化迁移**（`present_phases[].age_s ≥ t50` 时按同量换相，元素计量相同故守恒不动） | 黄金用例 `aragonite_hot`（≥40 °C 出文石）、`aragonite_aged_to_calcite`（2×10⁶ s 后全部转方解石，文石以 `mol=0, delta<0` 退出）；实测 298.15 K → Calcite 0.497 mmol，313.15/333.15/363.15 K → Aragonite |
| `AgCl` 光敏分解 | 事实层 `silver_chloride.json` 的 `photochromic {dark_color:"#6f6577", t50_s:900}`；表现层**纯变色通道**（白 → 灰紫一阶趋近），**不改 mol、不改质量、不改 d50**——光化学产物（Ag 微粒）不进求解 | 截图 24/25（同一杯前后两态）；`visual.test.mjs`：变色不改 mol/d50、色相偏紫（蓝≥红）、三通道和 >250（不是纯黑） |
| 铝体系两性 | `aluminium_chloride`（0.1 M 试剂）+ `aluminium_hydroxide`（`Al(OH)3(a)`，log K 10.38）；酸侧成胶、碱侧以 `Al(OH)4-` 回溶，全部走同一条 PHREEQC 平衡，没有 pH 判据特例 | 黄金用例 `al_amphoteric_precipitate`（1:3 → 1.794 mmol 胶，pH 4.99）、`al_dissolved_by_acid`、`al_dissolved_by_excess_base`（1:5.7 → 无固相，pH 12.28）；截图 22/23 |
| Ostwald 熟化 | 事实层 `aging {interfacial_energy_j_m2, monomer_diffusivity_m2_s, source}`；`r³ = r₀³ + K·t`，`K = (8/9)·γ·V_m²·D·C∞/(R·T)`；**缺 γ 的相不参与熟化**（不猜） | `visual.test.mjs` 四条：K>0、C∞>0、一天后 r 变大、r³ 随时间线性；缺 γ → 原样返回同一引用 |
| 氨水完整弱碱平衡 | `ammonia` 卡按主库 `NH3/NH4+` 走平衡（不再按强碱近似），银氨络合仍由 overlay 提供 | 黄金用例 `ammonia_weak_base`（0.1 M 氨水 pH 与 NH₄⁺ 分率）；`tests/precipitation` 的 `agcl_nh3` 仍 0.5/0.5 mmol 全溶 |
| 滤饼洗涤与损失 | 滤饼持液 `HOLDUP_ML_PER_G = 1.2` mL/g；加清水时**先出母液（理想置换）、后出本体液**，滤液由浊变清；滤饼随质量长厚、颜色按截留相混色，并**出图** | `motherLiquorOutflow` + 4 条断言（母液先出、浓度=母液、置换后变清、体积守恒）；截图 21（滤饼 + 漏斗液面） |

## 验收标准

1. **计量与平衡**：`AgNO₃ + NaCl` 析出 AgCl，上清液 `[Ag⁺]·[Cl⁻]` 与 Ksp（10⁻⁹·⁷⁵）的相对误差 ≤ 5%，析出后 SI 落在 0 ± 0.05；`BaCl₂ + Na₂SO₄`（BaSO₄）、`CuSO₄ + NaOH`（Cu(OH)₂）、`FeCl₃ + NaOH`（Ferrihydrite）、`CaCl₂ + Na₂CO₃`（CaCO₃）同判据。
2. **酸碱行为**：AgCl 与 BaSO₄ 沉淀在 1 mol/L HCl 中质量保持 ≥ 99%（不溶），CaCO₃ 沉淀在过量 HCl 中全溶且碳计量 1:1（气相 + 液相溶解碳 = 溶解摩尔，误差 ≤ 2%）；Fe(OH)₃ / Cu(OH)₂ 在过量强酸中全溶（碱式沉淀的可逆性）；AgCl 在 1 mol/L 氨水中全溶（overlay 条目生效）。
3. **浑浊与沉降**：浑浊度随固相体积分数单调（2 g/L 归一为「完全浑浊」）；静置后出现沉降层，出现时间与 Stokes 特征时间 τ = 液柱高 / 终端速度同量级（浅液层 10 mL 时 τ ≈ 3 min、深液层 60 mm 时 τ ≈ 1 h，不写死秒数）；上清液透光率随覆盖率回升；沉降层颜色 = 固相卡颜色（不是溶液色）。
4. **过滤**：d50 > 滤纸孔径的沉淀截留率 ≥ 95%，滤饼颜色可辨、厚度随截留质量增长；滤液清澈度高于原浑浊液（不是「绝对清澈」）。
5. **无源不画**：沉淀视觉必须有 `trigger`（SI 或 `precipitated_mol`）做源，空体系/未过饱和不得出现任何固相视觉（诚实计算红线）。
6. **数据库扩展层**：合并库可被引擎加载且无告警；overlay 条目与基线条目集合不相交；**同一体系在基线与「基线+扩展」下解逐位相同**（pH、主要物种摩尔、析出相量三项全等）；`manifest.json` 的 baseline/overlay sha256 与实际文件一致；`db_ver` 进入求解缓存键与求解出口。
7. **门禁与证据**：`schema-validate` / `validate:physics` / `db-overlay` / `golden-cases` / `paradigm-redline` / `license-scan` 全绿；黄金截图 ≥ 2 张入库 `tests/visual-baseline/`；`01` §5.3 与 `04` 视觉规格同步回写。

## 技术要点

- **求解器**（`packages/solver-worker/src/st_solver_worker/solver.py`）：
  - **候选相**：先按现有路径求解一次；`pp.ip.get_phases(solution)` 返回该溶液**实际相关**的相列表（只含体系中出现的元素），与事实层固相卡的 `phase_name` 求交即候选。基线体系（中和、无沉淀卡元素）交集为空，**不会进入第二次求解**，解逐位不变。
  - **相量**：`EQUILIBRIUM_PHASES 1` 每行 `相名 初始量 0`；初始量来自请求的 `present_phases`（容器里已有固相，单位 mol，按总体积归一为 mol/kgw），新相为 0。相量 0 的语义是「不能溶解、过饱和则析出」。
  - **读回**：`SELECTED_OUTPUT 1 / -reset false` + `USER_PUNCH 1` 对每个候选相 `PUNCH EQUI("相名")`（平衡后相量 mol/kgw），`get_selected_output_array()` 取一行；`get_phases_si()` 给 SI。
  - **热力学库**：默认加载 `content/db/materialized/<baseline>.st-<ver>.dat`（构建期产物）；产物缺失时回退只读基线并在出口标注 `overlay_version: null`。出口新增 `database {baseline, overlay_version, db_ver, sha256}`。
  - **元素计量**：从 `ruleset.compounds[].properties.element_composition` 读取；缺失即 `degraded`（不猜）。指示剂与溶剂仍是特例（痕量探针 / 不贡献元素）。
  - **气相**：对声明 `dissolution_gas` 的相，若本次 `delta_mol < 0`（溶解），先按亨利定律判断液相 CO₂ 过饱和（`K_H(CO₂, 25 °C) = 0.0339 mol/(L·atm)`），过饱和部分计为气泡摩尔；碳计量（气相 + 液相溶解碳）恒等于溶解摩尔，由黄金用例断言。
- **数据库扩展层**（`content/db/overlay/<基线>/*.dat` + `tools/build-database.py` + `tests/db-overlay`）：机制见 `01` §4「数据库基线与扩展层」。三条实现约束：① 合并必须在 `END` **之前**按段关键字插入（实测追加到文件末尾会被静默忽略，报 `Phase not found in database`）；② 条目集合与基线求交，非空即失败（只增不改）；③ 构建产物落 `content/db/materialized/` 并写 manifest，`db_ver` 进求解缓存键与 `solver_version` 出口。**基线体系解逐位不变**是这条机制的验收本质：它证明「扩了库」不等于「改了化学」。
  - **碱度不用另建模**：`naoh` 在求解器里只进 `Na`（强碱的 OH⁻ 由电中性条件自动给出）。加了 `EQUILIBRIUM_PHASES` 之后，Cu²⁺ 被沉淀带走时释放的 H⁺ 会**自动**吃掉碱度、把 pH 拉回 Ksp 决定的水平——这就是真实实验里「加碱先起絮、再多加才显著变碱」的由来，不需要写特例。
- **固相卡片**：沿用 `compound.v1`，`properties.phase = "solid"` + `precipitate: true` + `phase_name`（PHREEQC 相名，如 `Cerargyrite`）+ `phase_composition`（元素系数，来自 PHASES 段反应式）+ `log_k` + `crystal_density_g_ml` + `d50_mm` + `presentation.solid_color`；与 `apparatus` 无关、不进器材柜，但要在物种面板里能被看见。
- **前端记账（体积与质量守恒）**：容器状态新增 `precipitates[]`（`compound_id`、`phase_name`、`mol`、`si`、`d50_mm`、`density_g_ml`、`color`）；析出时溶液体积按 `ΔV = Δn·M/ρ_crystal` 扣减、回溶时加回；`contents` 仍记「投料/已溶」，求解请求附带 `present_phases`（当前固相 mol），求解器按相组成从元素总量中扣除已沉淀部分，保证「投料 = 溶液 + 固相」。
- **表现**：`scene/vessel.ts` 已有 `turbidity` 通道与 `attenuationDistance`；沉降层新增平铺饼状网格（体积/截面积 → 厚度），上清液清亮的时间常数用 Stokes 沉降速度 `v = g·d²·Δρ / 18μ`（d 取 d50，Δρ 取固相密度 − 溶液密度），**不写死秒数**；沉降推进用一阶 `1−exp(−t/τ)`，τ = 液柱高 / v。
- **过滤**：`devicePhysics.retentionFraction(d50, pore_um)` 与 `filter.cake_g` 已存在；014 把 `precipitates[]` 与未溶固体一起参与截留，滤饼颜色按各相质量加权（颜色来自固相卡），穿透部分随滤液进瓶。
- **现象派生**（`phenomena.py`）：新增 `precipitate_directives`，输入 `precipitates[]` + 固相卡，输出 `precipitate` 指令：`intensity` = 固相体积分数归一化，`physics` 带相名、SI、摩尔、颜色、d50、`settle_tau_s`（Stokes），`trigger.observable = "saturation_index"`。
- **不新增引擎**：全部平衡由 PHREEQC 解，前端不做「Ksp 手算沉淀」——那会变成第二条真理源。**与 010 的分工**：易溶盐的饱和上限仍按 `C_s(T)` 溶解度曲线判（NaCl/CuSO₄ 类，饱和区 I 常 > 0.5），本片的难溶相（AgCl/BaSO₄ 10⁻¹⁰ 量级）由相平衡判；两者判据不同、不互相替代（辨析见 `01` §5.3）。

## 任务拆解

1. **数据库扩展层机制**：`content/db/overlay/minteq/010-silver-ammine.dat`；`tools/build-database.py`（段边界插入、条目冲突检测、manifest/sha256/db_ver）；`tests/db-overlay` 五条断言（可加载、不冲突、条目带来源、sha256 一致、基线体系逐位不变）；`solver.py` 指向合并库并在出口带 `database`。
2. **事实层**：5 试剂卡 + 5 固相卡 + `element_composition` 全量补卡（含既有 11 物质），`schema-validate` 通过。
3. **求解器**：元素计量改读卡；候选相 → `EQUILIBRIUM_PHASES` → `precipitates[]` / `gas_release` / `database` 出口；黄金用例 5 条对拍（Ag/Ba/Cu/Fe/Ca）。
4. **协议与网关**：`solution_speciation` 增 `precipitates` / `gas_release` / `database`；`db_ver` 进调度缓存键；catalog 过滤沉淀卡。
5. **现象派生**：`precipitate` 指令 + `trigger` + Stokes 时间常数。
6. **表现**：浑浊（固相体积分数）、沉降层（饼状 + 颜色）、上清液清亮、固相色与溶液色分离。
7. **过滤接线**：沉淀截留 → 滤饼质量/颜色/厚度；滤液清澈度作对比读数。
8. **再溶解链**：酸溶碳酸钙（气泡 + 澄清）、酸溶氢氧化铁/氢氧化铜、氨溶氯化银、水稀释溶沉淀。
9. **证据与回写**：黄金截图 2 张、`01` §5.3、`04` §四/§五、`02` 路线图；「待开发项」按实际推进情况更新。

## 状态

**已完成（2026-12-05，第二轮补齐待开发项后收尾）**

验收逐条落地情况：

| # | 验收 | 证据 |
|---|---|---|
| 1 | 五体系析出 + Ksp/SI | `tests/precipitation/test.py`（各 0.4998–0.5 mmol，SI 0±0.05，活度积/Ksp 偏差 0.00–1.39%）；`content/golden-cases/precipitation/cases.json` **18 条**（新增铝两性 3 条、氨水弱碱 1 条、文石 2 条） |
| 2 | 酸碱行为 | 同上：AgCl/BaSO₄ 在 1 M HCl 保留 99.92%/99.58%；CaCO₃ 全溶且碳 1:1；Fe(OH)₃/Cu(OH)₂ 全溶；AgCl 在氨水中 0.5/0.5 mmol 全溶（overlay 生效）；Al(OH)₃ 酸侧/碱侧两向全溶 |
| 3 | 浑浊与沉降 | `tests/precipitation/visual.test.mjs` **36 条**断言（Stokes 速度、τ、层厚几何、体积扣减、滤饼混色、熟化、光敏、洗涤）；黄金截图 `19/20`；画面里另有**悬浮颗粒云**（数量/透明度跟浑浊度、下沉速度用求解给的 Stokes 终端速度） |
| 4 | 过滤 | `filterTick` 的 `retentionFraction(d50, pore)` + 滤饼质量/颜色 + **锥面薄膜出图**（`setFilterCake`，颜色/遮盖力由截留质量给）；黄金截图 `21`（饼 0.038 g、#8b3a1a，漏斗液面 21.9 mL） |
| 5 | 无源不画 | `tests/precipitation` 的「0.1 M NaCl 无 precipitates」「空体系 no_significant_change」；黄金用例 `no_source_no_precipitate` |
| 6 | 数据库扩展层 | `tests/db-overlay/test.py` 五条（合并库可加载、条目不相交、7 条基线体系逐位相同、sha256/db_ver 可重算、扩展真生效 0.0181→9.9992 mmol）；`db_ver=e548e8d1ad35c745` 进缓存键 |
| 7 | 门禁与证据 | `schema-validate`(70 文件) / `golden-cases`(10+18) / `db-overlay` / `validate:precip`(Python + 前端 36 条) / `validate:physics` / `content-consistency` / `paradigm-redline` / `license-scan` / `doc-hygiene` / `typecheck` / `build` 全绿；黄金截图 `19–25` 共 7 张；`REPORT.md` §六 |

**本轮新增门禁**：`pnpm validate:db-overlay`、`pnpm validate:precip`（Python 数值 + 前端纯函数）、`pnpm build:db`。

**表现层口径（04 §五 允许的近似，逐条可查）**：

- 沉降层最小可见厚度 1.5 mm（真实 0.05 mm，镜头 0.4 mm/px）；颜色仍严格取自固相卡，压暗 0.88 表示压实湿饼；**整片铺满杯底**，覆盖率只改厚度与不透明度，不缩成中心一小块。
- 滤饼是贴滤纸的**锥面薄膜**（真实形态），遮盖力随截留质量增长（0.42 + 0.9·m），薄饼不假装成厚块。
- 光敏变色与熟化只改**显示色与 d50 表现**，`mol`、质量、求解出口一律不动。

**仍未做、且不属于本片**：减压抽滤（属 015 装置线）、丁达尔散射与布朗运动（M3 现象深化）、固溶体/共沉淀（另开）。
