# spec-015 · 化学内核与观感物理补齐

## 目标

把「一切都是算出来的」从**化学数值**扩展到**颜色、反应速率、氧化态、体系复杂度**四个维度，并把规模产能与合规门禁补成可复用的流水线。

完成标准不是「多了几个功能」，而是：**新增一个物质时，颜色、速率、氧化态、复杂度这四件事都有既定的数据入口与降级路径**，不需要开发者为它写一行特例代码。

## 范围

### 做

**A. 溶液颜色：由物种光谱推导**

- **颜色数据挂物种，不挂化合物卡**。显色的是水合离子/络离子/分子（`Cu+2`、`Fe+3`、`MnO4-`、指示剂酸碱两态），不是「硫酸铜」这张化合物卡。新增数据层 `content/optics/species_spectra.json`：每条记录 = `species_id` + `solvent` + 谱（`[[λ_nm, ε], …]`）+ `method` + `confidence` + `source`（`endpoint/license/sha256/snapshot_date`）。
- **三级数据质量，同一条引擎**（借鉴「通性 + 个性」：引擎统一，数据精度分级）：
  | 级别 | `method` | 数据量 | `confidence` | 用途 |
  |---|---|---|---|---|
  | 实测谱 | `measured` | 每物种约 80 点（1–5 nm 步长） | `verified` | 有权威谱图的有色物种 |
  | 带参数 | `band_model` | 每物种 1–3 组 `(λmax, εmax, FWHM)` | `approximate` | 只有文献峰位/消光系数时 |
  | 参考色反推 | `from_color` | 每物种 1 个 sRGB + 自动拟合 | `estimated` | 无任何谱数据时的兜底 |
- **无色物种零数据成本**：`ε ≡ 0` 不需要谱记录，求解侧按「无谱即无色」处理——这是 1000+ 规模下唯一可行的路径。
- **物理层**（求解侧 `colorimetry`）：
  ```
  A(λ) = Σ_species ε_s(λ) · c_s · l      # l = 实际液层高度（mm → cm），不是固定 1 cm
  T(λ) = 10^-A(λ)
  XYZ  = ∫ T(λ)·S_D65(λ)·x̄(λ) dλ / ∫ S_D65·ȳ dλ
  ```
  色度学换算**复用 `colour-science`（BSD-3-Clause）**，不自行实现 CIE 色匹配、sRGB 矩阵与白点处理。禁止逐通道除以白点（会改变色度，实验已证）。
- **表现层映射**（物理值与观感分离，参数进 `04`）：
  - 物理层只输出 `XYZ` 与 `A_max`；表现层做亮度/饱和度映射后转 sRGB。
  - 理由：纯物理透射在屏幕上偏淡偏青（实测：亚甲基蓝 20 µM/1 cm 得 `#9ef4ff`，真实观感为深蓝）；映射层让「好看」可调、可截图验证，且**不污染物理值**。
  - 映射参数（曝光区间、饱和度增益、死黑阈值）写入 `04-Visual-Spec.md`，作为视觉验收的一部分，不得散落在代码里。
- **光程来自容器几何**：`l` = 当前液层高度（由体积与器型截面积积分得出，与 `04` §5.1 同一口径）。同一杯溶液半满与满杯颜色不同，是物理必然，不是氛围效果。
- **指示剂在光谱域混色**：酸式/碱式两态各带吸收谱，按 Henderson–Hasselbalch 分率在**吸收谱上加权**，再走同一条管线。不在 sRGB 空间插值——蓝与黄在 sRGB 插值会发灰，真实混合是绿/棕。
- **边界**：固体的外观色（粉末/晶体/瓶内）保持 `solid_color`（漫反射色，非透射），不纳入本管线；只有**透射**的溶液体色走光谱。
- **首批数据覆盖**：`Cu+2`、`Fe+3`、`Fe+2`、`MnO4-` 四条 + 酚酞/甲基橙两种指示剂的酸碱两态（共 8 条记录）。其余物质按无色处理。
- **新增物质流程固化**：化合物卡新增必填项 `color_source`，取值 `colorless | spectrum | band_model | from_color`；`colorless` 免数据，其余三种必须在 `species_spectra.json` 有对应记录，由门禁校验。`presentation.solution_color` 从「显示值」降级为「`from_color` 的输入种子」，不得再作为有色溶液的最终显示色。
- **现象协议**：`liquid_change` 的 `physics` 增加 `rgb: [r,g,b]`（0–255）、`absorbance_max`、`path_mm`、`color_method`；渲染层只消费 RGB，不读物种、不读谱。
- **验收物**：`tests/optics` 光谱→颜色回归（含纯水=白、稀释变浅、混合叠加、光程单调）+ 4 张黄金截图（硫酸铜梯度、高锰酸钾、氯化铁、指示剂变色）。

**B. 反应速率定律分类**

- `reaction_rule.kinetics` 的自由字符串 `rate_law` 升级为枚举 `law`：
  `instant | mass | surface | thermal | catalytic | none | unmodelled`。
- 新增 `needs`（触发前置条件数组：`heat_above_K`、`light`、`catalyst`、`ph_range`、`oxygen`），求解器据此判定是否激活。
- `none` 与 `unmodelled` 是一等公民：让「没有明显变化」成为**可解释的结论**，而不是系统缺陷。
- `teaching: true` + `basis`：速率为教学量级/估算值时强制声明依据，隐藏不精确不可接受。
- 现有 7 条规则按新枚举迁移（中和/沉淀为 `instant`，钠入水为 `instant` + `endpoint`）。
- **验收**：schema 校验拒绝未知 `law`；`none` 规则能让「铁钉放进冷水」返回 `no_significant_change` 且带 reason；`needs` 未满足时不激活。

**C. 氧化还原解耦**

- 同一元素的不同氧化态拆为**独立组分**参与平衡（`Fe+2`/`Fe+3`、`NO3-`/`NO2-`、`S(-2)`/`S(6)`），电子转移写作**带速率定律的显式反应**，不让求解器一步跳到全局 redox 终态。
- 求解输入取消隐式 `pe` 推断：**总硫/总碳不得由求解器猜氧化态分配**；需要 redox 的体系必须显式给出氧化态组分。
- 首批可玩：`Fe+3 + e- ⇌ Fe+2`（抗坏血酸/铁屑还原，颜色由 C 的颜色管线直接体现——`Fe+3` 黄棕 → `Fe+2` 淡绿，是本切片颜色与 redox 的交汇验收）。
- **验收**：同一份 Fe(III) 溶液加入还原剂后，`Fe+2` 分率随时间上升（`mass` 型速率），颜色同步由黄棕转淡绿；无还原剂时 `Fe+2` 恒为 0，不被 redox 平衡「瞬移」。

**D. 体系复杂度指标（诚实出口）**

- `solution_speciation.complexity`（可选、纯加法）：
  | 字段 | 定义 |
  |---|---|
  | `species_richness` | 浓度超过阈值（1e-9 mol/L）的物种数 |
  | `shannon_entropy` | 物种摩尔分数分布的香农熵（分布均匀度由它承担） |
  | `mean_molar_mass_g_mol` | 数均摩尔质量（`Σ w_i·M_i / Σ w_i`，g/mol）：刻画质量尺度，不冒充「组织度」 |
- 三项均标 `semi_quantitative: true`，只作体系刻画，**不作任务目标、不作引导层**。
- **验收**：同一体系在稀释/浓缩/混合后，指标按定义单调变化；指标缺失不影响 `solved` 出口。

**E. 跨装置物理量口径统一**

- 审计前端 `devicePhysics.ts` 与求解侧 `thermal.py`/`solver.py` 的同名常数（气体常数、大气压、空气黏度、水汽 Antonie 系数、比热、蒸发潜热），**同名同值同来源**，不一致即修并记入决策。
- `device_graph.v1` 定位澄清：保留为**跨容器网络**的契约（多容器连通、串并联管路），本切片**不实现图求解**；011 的密封/漏气/压强仍由纯函数层负责，但所有物理常数与求解侧同源。
- **验收**：新增 `tests/device-physics` 的「常数一致性」断言（前端导出的常数与求解侧 `.json` 常量表逐项比对）；`docs/arch/entities.md` 明确 `device_graph` 为「已定义、未启用」。

**F. 许可证与可复用资产**

- `license-scan` 扩到三侧：JS（`pnpm licenses list`）、Python（`pip-licenses` 或 `dist-info/METADATA`）、Rust（`cargo-license`）。
- **单向包含断言 U ⊆ D**：从 lock 文件派生实际依赖集 U，断言每个依赖在 `CREDITS.md` 有条目；缺失即失败。**不反向强制**（CREDITS 可超前声明蓝图）。
- `NOASSERTION` 一律追 LICENSE 原文判定，结论记入 CREDITS 并标核实日期。
- 新增资产登记：`colour-science`（BSD-3，色度学）、光谱数据源（逐条标注许可与获取日期）。
- **验收**：故意在 lock 里加一个未登记的依赖，门禁变红；登记后变绿。

**G. 规模化产能流水线（31 → 1000+）**

- 五段流水线：`权威源批量候选 → 结构化抽取 → AI 独立对拍复算 → 人工批量筛选（抽检 + 高风险全检）→ 黄金用例`。
- 准入判据（数据完整性、来源权威度、量纲一致）与抽检比例写入流程文档；低质候选直接剔除，不进入签核队列。
- 红线不变：每个入库物种仍须权威源锚定 + 人工签核；AI 只做对拍与加速，不做最终判定。
- 每批产物记 `sha256`，候选池、对拍记录、签核状态可追溯；新物种进 overlay 增量层，基线体系解逐位不变。
- **验收**：以一个 20 物种批次跑通全流程，产出物齐全（候选表、对拍记录、签核表、黄金用例），基线 `db-overlay` 门禁保持绿。

**H. 清理与漂移修正**

- 删除死代码 `liquidColorOf`（无调用者）。
- 修正内容数据中残留的失效章节指针（已完成部分，剩余同类一并清）。
- `04` §4.3「液体颜色不得出现在令牌表」与 §5.2 现行口径对齐。

**I. 焰色：由发射谱线推导（阶段 I 主线）**

- **焰色数据挂元素与发光体**。新增 `content/optics/flame_lines.json`（`st.flame_lines.v1`）：原子线记波长、半高宽、上能级、NIST 电弧强度；分子带（CuCl 445 / CuOH 520 / CaOH 622+554 / SrOH 660 / BaOH 520 nm）与原子线同等登记——铜蓝绿、钙橙红、锶猩红、钡绿的真正发光体是分子带，只登记原子线会算错色相。
- **强度换算到火焰温度**：`I_flame = I_NIST·exp(−(E_k−E_ref)/k·(1/T_flame−1/T_NIST))`，`k=8.617333262e-5 eV/K`，`T_NIST=5000 K`、`T_flame=2000 K`，再元素内归一到 1000。`tools/stamp-flame-lines.py` 逐元素复算并校验内容指纹。
- **发射积分不乘光源谱**：`XYZ = Σ[Σ_i I_i·g(λ;λ_i)]·x̄ dλ`，按 Y=1 归一，色域外向 D65 白点收敛；D65 只作 sRGB 参考白点。积分网格 0.01 nm（原子线半高宽 0.02 nm）。
- **契约层**：`reaction_rule.v1` 的 `endpoint.emission.elements` 引用元素符号（卡内不内联谱线）；schema 校验 + 生成类型；内容门禁拒绝引用 `flame_lines.json` 未登记的元素。
- **下发层**：求解侧 `GET /optics/flame-colors` → 网关 `GET /api/v1/optics/flame-colors` → 前端 `flameColors`；渲染层 `flameColorOf(elements, table)` 只查表，求解侧不可达时不点焰。FlameJet 顶点色改灰阶明度梯度，色相由材质乘焰色得到。
- **可信链**：`tests/fixtures/optics/colour.json` 由独立于运行时的 `tools/gen-colour-fixture.py` 生成（不 import `colorimetry`），覆盖 8 条吸收 + 7 条发射；容差 `xyz_rel 2e-3`、`xy_abs 2e-3`。
- **防丢失**：`content/optics/capabilities-015.json` 逐条登记能力（能力/理由/判据/落点），`tools/capability-check.py` 校验 implemented 有落点、scheduled 有下一步、excluded 有理由，三项颜色能力域必须 implemented。

### 不做

- **不做**颜色管线的「相机级」物理渲染（BRDF、多次散射、荧光）；液体仍按体吸收 + 表现层映射。
- **不做**焰色的自吸收、焰心/外焰温度分层与暗视觉响应：焰色只承诺主发光体与色相，能力清单以 `excluded` 登记。
- **不做** `device_graph` 的图求解（保留契约，见 E）。
- **不做** redox 的全元素覆盖：首批只做 Fe(II)/Fe(III) 一对，其余按需增量。
- **不做**复杂度的可视化面板（指标进诚实出口即可，UI 留 M3）。
- **不做**光谱数据的自动爬取入库：数据必须人工核验后落盘。

## 验收标准

| # | 判定 | 证据 |
|---|---|---|
| 1 | 颜色由物种浓度与光程推导，无手工定值 | `tests/optics` 断言：同一物种不同浓度/光程 → 颜色按 Beer–Lambert 变化；改浓度不改谱表 → 颜色变 |
| 2 | 无色物种零数据成本 | 31 个化合物中未登记谱的物种，颜色恒为无色，`color_source=colorless` 门禁通过 |
| 3 | 稀释变浅、混合叠加、纯水为白 | 三条纯函数断言 + 对应黄金截图 |
| 4 | 新增物质必填颜色来源 | schema 校验：缺 `color_source` 即失败；`spectrum` 但无谱记录即失败 |
| 5 | 速率定律可枚举、`none` 合法 | schema 拒绝未知 `law`；`none` 案例返回 `no_significant_change` 带 reason |
| 6 | 氧化态不被求解器猜 | 无还原剂时 `Fe+2` 恒 0；加还原剂后分率随时间上升 |
| 7 | 复杂度指标半定量且不阻塞求解 | 指标缺失时 `solved` 正常；有指标时随稀释/混合单调变化 |
| 8 | 装置物理常数前后端同源 | `tests/device-physics` 常数一致性断言 |
| 9 | 许可证 U⊆D | 未登记依赖 → 红；登记 → 绿；三侧扫描均执行 |
| 10 | 规模批次可追溯 | 20 物种批次产物齐全，基线解逐位不变 |
| 11 | 视觉验收 | 4 张黄金截图 + `04` §10.2 检查清单勾选 + 帧时间在预算内 |
| 12 | 焰色由发射谱线推导，渲染层无「词 → hex」表 | `tests/optics` 观感断言（Na 金黄 / Li 红 / Cu 蓝绿 / K 紫）；`GET /optics/flame-colors` 的 rgb 与 `emission_color` 逐元素一致；谱表外元素返回空 |
| 13 | 原子线强度换算可复算 | `tools/stamp-flame-lines.py --check` 对 7 个元素逐条 Boltzmann 复算一致，指纹一致；入内容门禁 |
| 14 | 吸收与发射两条积分路径各有独立对拍 | `tests/fixtures/optics/colour.json` 由独立生成器产出并入库可复现；对拍最大相对误差 < 2e-3；细网格与 1 nm 表同源 |
| 15 | 能力零丢失 | `capability-check` 通过：8 条能力、implemented 落点均存在、C-01/C-02/C-03 均 implemented |

## 技术要点

- **颜色链路位置**：`solution_speciation.species[].concentration_mol_L`（已存在）→ 求解侧 `colorimetry` → `st.phenomenon.v1` 的 `liquid_change.physics.rgb` → 渲染层。渲染层不认分子（`01` §三 三条解耦之一）。
- **色度学**：`colour-science`（BSD-3-Clause，Python ≥3.11）提供 `MSDS_CMFS["CIE 1931 2 Degree Standard Observer"]`、`SDS_ILLUMINANTS["D65"]`、`sd_to_XYZ`、`XYZ_to_sRGB`。Beer–Lambert 与谱叠加是十行胶水，不构成「自研求解器」。
- **光程**：与 `04` §5.1 液面高度同源（体积 / 器型截面积积分），单位 mm → cm。
- **速率定律**：`schemas/reaction_rule.v1.schema.json` → `content/rules/**/rules/*.json` → `materialize` → 求解器分派。契约先行，先改 schema 再改实现。
- **氧化还原**：氧化态组分进 `species`；电子转移规则带 `law` 与 `needs`；不使用求解器的隐式 `pe`。
- **复杂度**：`schemas/solution_speciation.v1.schema.json` 加可选 `complexity`；求解后处理计算，不改平衡。
- **许可证**：`tests/license-scan/scan.py` 三侧扫描 + `CREDITS.md` 解析；U 从 lock 派生，不写死。
- **规模**：新物种走 `content/db/overlay`（014 已建）+ `content/rules`；批量脚本与抽检记录进 `tools/`。

## 档案

| 参考 | 用途 |
|---|---|
| `docs/decisions/optics.md` | 颜色挂物种（D-015-01）、分层谱与映射分离（D-015-02）、光程取液层（D-015-03）、色相归谱明度归浓度（D-015-18）、色度口径与焰色（D-015-19） |
| `docs/decisions/solver.md` | 三态出口（D-003-01…07）、活度模型适用域（D-003-06） |
| `docs/decisions/precipitation.md` | 固相颜色与析出（D-014-01/02）、候选相筛选 |
| `docs/arch/entities.md` §5.1 | `species`、`precipitates`、`presentation` 字段口径 |
| `docs/arch/physics.md` | 热/压/物质守恒，跨装置口径 |
| `docs/04-Visual-Spec.md` §5.2 / §5.3 | 液体着色、浑浊、表现层映射参数 |
| `docs/arch/gates.md` | 门禁清单与 `license-scan` 口径 |
| `docs/03-DocDD-Process.md` §零/§二/§五 | 作业规范、六步闭环、spec 写法 |

## 任务拆解

> 顺序即依赖顺序；每阶段独立可验收，前阶段绿再进下一阶段。

**阶段 A · 颜色地基（主线）**
1. `schemas/compound.v1.schema.json` 加 `presentation.color_source` 枚举；`solution_color` 描述降级为种子值。
2. 新建 `content/optics/species_spectra.json` + schema 校验 + 首条真实谱（亚甲基蓝仅作管线验证，不纳入可玩物质）。
3. 求解侧 `colorimetry`：谱叠加 → Beer–Lambert → `colour-science` → XYZ；输出 `liquid_change` 指令（RGB + A_max + path）。
4. 现象协议加 `rgb/absorbance_max/path_mm/color_method`；渲染层改消费 RGB。
5. 首批 8 条谱数据（4 离子 + 2 指示剂 × 酸碱两态），逐条来源签核。
6. 表现层映射参数落 `04`，出 4 张黄金截图。
7. `tests/optics` + CI 接入。

**阶段 B · 速率定律**
1. schema 枚举 + `needs` + `teaching`；7 条规则迁移。
2. 求解器按 `law` 分派；`none` 走合法出口。
3. 校验器拒绝未知 `law`；补 `none` 案例断言。

**阶段 C · 氧化还原**
1. 氧化态组分进 `species` 与事实层（Fe 卡补 `iron_ii`）。
2. 电子转移规则（`mass` + `needs`）；关闭隐式 `pe`。
3. Fe(III)→Fe(II) 可玩链路 + 颜色联动验收。

**阶段 D · 复杂度**
1. schema 可选 `complexity`；求解后处理。
2. 三条指标定义与边界（阈値、零体系）。
3. 断言：稀释/混合后单调。

**阶段 E · 装置口径**
1. 常数表单一来源（求解侧 JSON → 前端 import）。
2. `tests/device-physics` 一致性断言。
3. `entities.md` 标注 `device_graph` 未启用。

**阶段 F · 合规**
1. 三侧扫描。
2. U⊆D 断言 + CREDITS 条目结构。
3. 故意违规的自测。

**阶段 G · 规模**
1. 流水线脚本与抽检模板。
2. 20 物种批次实跑。
3. 追溯产物与 `db-overlay` 回归。

**阶段 H · 收尾**
1. 死代码与失效指针清理。
2. `01`/`entities`/`04`/`decisions`/`02` 回写。
3. 黄金截图与检查清单归档。

**阶段 I · 颜色与焰色机制完善**
1. `schemas/flame_lines.v1` 与 `schemas/capability_ledger.v1`；`reaction_rule.v1` 加 `endpoint.emission`。
2. `content/optics/flame_lines.json` 七元素（原子线 + 分子带）+ `tools/stamp-flame-lines.py` 指纹与复算。
3. `colorimetry` 发射层：0.01 nm 网格、Boltzmann 换算、不乘光源谱、色域外向白点收敛。
4. 规则卡声明 `emission.elements`、生成类型、内容门禁拒绝未登记元素。
5. 求解侧 `/optics/flame-colors`、网关代理、前端 `flameColors` 与 `flameColorOf` 查表、FlameJet 灰阶顶点色。
6. `tools/gen-colour-fixture.py` + `tests/fixtures/optics/colour.json` 对拍；焰色观感与数据契约断言。
7. 能力清单与 `tools/capability-check.py` 门禁，三项新门禁入 CI。

## 状态

**进行中**（阶段 I · 颜色与焰色机制完善，2026-12-12）

| 阶段 | 状态 | 证据 |
|---|---|---|
| A · 颜色地基 | ✅ 完成 | `tests/optics` 通过（含 MnO₄⁻ 谱形两条断言）；黄金截图 26/27/28/30 已采并登记 04 §10.1；光谱记录逐条 `license/snapshot_date/sha256`，`stamp-spectra --check` 入 CI |
| B · 速率定律 | ✅ 完成 | `tests/kinetics` 通过；8 条规则；「不反应」由数据属性判定（惰性在场固相 `inert_solids[]`，D-015-17），MnO₂/稀盐酸与 MnO₂/水两条用例在 `golden-cases` |
| C · 氧化还原 | ✅ 完成 | `tests/redox` 通过；两卡 2026-12-11 签核上架（货架 18 种）；黄金截图 29（三杯 0/45/300 s，f=0.02→0.60→0.998，橙红→浅米→近无色） |
| D · 复杂度 | ✅ 完成 | `tests/complexity` 通过 |
| E · 装置口径 | ✅ 完成 | `tests/device-physics/constants.test.mjs` 38 条断言通过 |
| F · 合规 | ✅ 完成 | 266 依赖扫描通过；U⊆D 19 条 + 自测变红 |
| G · 规模 | ✅ 完成（2026-12-11） | `tools/batch-intake.py` 八段流水线跑通 20 物种批次：准入 20/20、对拍 20/20（液体 8 项/固体 11 项）、黄金用例 13/13；用户批量签核后 promote，货架 30 种瓶装试剂、15 种沉淀产物；`content/proposals/015-batch-20/` 留候选表、草稿卡、对拍记录、黄金用例、签核表与逐文件 sha256；基线 `db-overlay` 与 28 条既有黄金用例保持绿。流程文档 `arch/material-intake.md` |
| H · 收尾 | ✅ 完成 | 死代码已删；01/02/entities/decisions/04 已回写；新增 `arch/visual-data.md`（D-015-14）与 `arch/material-intake.md`；`docs:check` 全绿；`doc-hygiene`（单一状态 / 无过程痕迹 / §5.1 实体↔schema / AGENTS 焦点不回指已封存 spec / 04 引用截图必须存在）已入 `docs.yml` CI |
| I · 颜色与焰色 | ✅ 实现 | `content/optics/flame_lines.json` 7 元素 20 条（原子线 + 分子带），`flame_lines_version 2026-12-12.1`；`stamp-flame-lines` 指纹与 Boltzmann 复算通过；`emission_color` 实测 Na `[181,95,0]` / Li `[234,0,76]` / Cu `[0,128,161]` / K `[200,0,230]`；`/optics/flame-colors` 与网关代理返回同值；独立 fixture 对拍 15 条、最大相对误差 6.84e-05（容差 2e-3）；能力清单 8 条（5 implemented / 3 excluded）；三项新门禁入 CI；18 号截图按新焰色重采（`capture.mjs` 不再覆盖 `capture-precip.mjs` 的 19/20） |
