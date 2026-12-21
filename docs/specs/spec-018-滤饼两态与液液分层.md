# spec-018 · 滤饼两态与液-液分层

> **状态**：已完成（2026-12-21 全量交付，A→E 一次做完；7 条验收全绿，53–55 黄金截图真实链路产出并入双锁，完整门禁 14/14）。
> 上游：016 让固体**长出来、待得住、看得清**（晶体悬浮/沉降、mushy 凝固、晶面观察随 016 交付）；
> 本片只做**非晶体**的两件事：滤出来的饼，和不与水混的液。
>
> **核心精神**：现象由通用规则产生，不为某物质写死画法。油水界面靠折射率差（Fresnel 掠射反射）、界面张力（Antonow）、毛细长度（弯月面）自发可见——任何带物性的液体对都适用。乳化恢复由搅拌功率 → 耗散率 → Hinze 粒径 → Stokes 速度全链派生，无写死秒数。

## 范围

**做**：

1. **滤饼厚度**：`h = m_cake/(ρ_bulk·A_cone)`，`A_cone` 由漏斗口径与锥角算（贴滤纸的锥面面积，不是杯底圆面积）。
2. **湿干两态**：湿饼被母液染深、干饼回到晶体本色；颜色只读既有持液账 `filter.hold_up_mL`，不新开质量字段。
3. **液-液分层（最小真实源）**：液体石蜡 / 水。有机相入账、不进水相求解；按密度分层；倾倒时上层先出。

**不做**（显式记录，不藏）：

- **晶体的悬浮/沉降、mushy 凝固、表面皿与放大镜**：全部归 016（`specs/016-晶体补齐规格.md`）。本片不碰 `setCrystals`、不碰 `slurry`、不碰倾倒的凝胶限流。
- **干燥与灼烧**：坩埚/泥三角/干燥器/分析天平（现天平 0.01 g，恒重要 0.5 mg，差 20 倍）+ 分解规则 + 恒重循环，属热化学与称量域，单独立项。
- **油浴的容器-浴耦合**：石蜡油本片只作「不相溶相」与加热对象；把「容器坐在任意热浴里换热」做成通用机制要动 `bath_of` 与换热账，风险大，登记 019 候选。
- **分液漏斗与萃取分配**：本片只做「分层 + 上层先倒」；Nernst 分配、洗涤、放液留 020。
- **饼的龟裂与抽滤痕**：与烘干同源（收缩），随干燥一起。

## 实现与落点（逐条带证据）

### ① 滤饼的厚度与湿干两态

| 能力 | 落点 |
|---|---|
| 厚度 `h = m/(ρ_bulk·A_cone)`，`A_cone` 取漏斗卡 `filter_cone_area_mm2`（φ60 漏斗 π·r·l≈5654.9 mm²），`ρ_bulk` 取卡上 `bulk_density_g_ml`（SiO₂ 1.4）；与 `cake_g` 同源不独立记账 | `packages/web-ui/src/cakePhysics.ts` 纯函数；`lab.ts filterTick` 派生写回 `filter.cake_thickness_mm` |
| 湿饼 = 干饼色 ↔ 母液色按持液权重 `w = V_holdup/(V_holdup+V_solid)` 插值，母液色只读持液溶质的 `reagent.solution_color` 色值（描述性色名按无色不造色）；干饼回固相本色 | `cakePhysics.ts wetCakeColor`；`filterTick` 用 `cake_color_dry` 作干基准（**不**用已染色的 `cake_color` 累加，否则干湿同色） |
| 渲染层厚度/湿干两态都读派生账：不透明度随 `cake_thickness_mm` 单调、湿干色按 `wet_fraction` 切换 | `scene/apparatus.ts setFilterCake`；`scene/stage.ts` 传参；`item.cake_dry_view` 纯展示开关切同一饼两态 |

### ② 液-液分层

`04` §5.2 原先只写死「按密度分层；界面 0.5 mm」，`phenomenaVisual.ts` 有 `phase_separation` 画法但全库无产出方（死契约）。本片补上**真实最小源**并让界面靠物理自发可见：

- 求解侧 `st_solver_worker/immiscible.py` 从物质卡物性派生：`immiscible_with` 判不相溶、密度差 > 0.05 g/mL 判分层、密度升序排 `[上→下]`、Antonow 界面张力 + Fresnel 反射率 + 毛细长度挂在相邻下层。
- `phenomena.py phase_separation_directive` 接入求解链，`derive()` 产出真实指令；单相不产出（无源不画）。死契约门禁 `dead_contracts.py` 的 `phase_separation` 待办登记随产出自动解除。
- 渲染侧 `scene/vessel.ts` 在 `visual.layers.length ≥ 2` 时启用多层液体（每层独立上下裁剪面）：界面高光强度 = Schlick 掠射 Fresnel(正入射 R₀)、弯月面环带宽度/上翘由毛细长度派生、乳化带厚度取 `emulsion_mm`——**全程无物质特判**，换任意带物性的液体对同样成立。

## 契约（先行，实现前先改 schema）

### 1. 容器新增派生字段（`bench_world`）

| 字段 | 类型 | 来源 | 说明 |
|---|---|---|---|
| `liquid_phases[]` | `{kind: "aqueous"\|"organic", volume_mL, density_g_ml, color}[]` | 由 `contents[]` 分组派生，不落库 | 按密度降序（重在下）；单相时长度为 1 |
| `filter.cake_thickness_mm` | number | `m/(ρ_bulk·A_cone)` | 与 `cake_g` 同源，不独立记账 |

`contents[]` 增加可选 `phase: "aqueous" | "organic"`（缺省 aqueous）。有机相不进水相求解、不参与 pH/活度；体积与质量照常入总账。

### 2. 滤饼

- `h = m_cake/(ρ_bulk·A_cone)`；`A_cone` 由漏斗卡的口径与锥角算（贴滤纸的锥面面积，不是杯底圆面积）。
- `ρ_bulk`：优先取卡上 `bulk_density_g_ml`；没有则 `0.55·ρ_crystal`，并在 CREDITS 标注为「湿饼堆密度近似，待实测」。
- 湿饼色 = 晶体色 ↔ 母液色，权重 `w = V_holdup/(V_holdup + V_solid)`；干饼 `w = 0`。`V_holdup` 读 `filter.hold_up_mL`。
- 不新增质量字段：厚度是 `cake_g` 的派生量，纯度仍走 `cakePurityOf`（`D-016-15`）。

### 3. 液-液分层（`D-017-06`）

- 物质卡新增 `liquid: {density_g_ml, viscosity_mPa_s, immiscible_with: ["water"], cp_J_per_gK}`；液体石蜡的取值见 §数据需求。
- 入账：倒入石蜡油即新增一个 `organic` 相，体积照常占用容器容量；水相体积被压缩（液面按两相总体积算，界面由密度排序定）。
- 现象：容器内存在 ≥2 个液相且密度差 > 0.05 g/mL 时，产出 `phase_separation{layers[]}`；界面厚度 0.5 mm 按 04 §5.2。
- 搅拌/摇匀：两相被分散成乳化带（界面厚度临时增大到 8–15 mm，按输入功率），静置后按 `τ = 液柱高/v` 恢复（v 取油滴 Stokes 速度）——不写死秒数。

### 4. 倾倒顺序

上层先出（真实倾倒就是先倒上层）。倾角从 0 到 120° 时，上层体积先减少；上层倒空后下层才开始出——这条让「不小心把两层摇匀再倒」变成玩家要避免的操作。

## 数据需求（已签核）

| 项 | 取值 | 来源 | 状态 |
|---|---|---|---|
| 液体石蜡 密度 | 0.827–0.890 g/mL（20 ℃），取 0.86 | Merck Ph. Eur. 1.07160；Merck Index 14, 7023 | signed_off |
| 液体石蜡 黏度 | 110–230 mPa·s（20 ℃），取 170 | 同上（Ph. Eur. spec） | signed_off |
| 液体石蜡 折射率 | n20/D 1.467 | ChemicalBook CB00128922；Merck Index 14 | signed_off |
| 液体石蜡 表面张力 | ≈31 mN/m | 矿物油量级近似（仅界面物理派生，不进化学账） | signed_off（近似） |
| 液体石蜡 水中溶解 | practically insoluble，`immiscible_with:["water"]` | Merck「practically insoluble in water」 | signed_off |
| 液体石蜡 比热 | — | 查 CRC / 供应商 DSC 无权威源 | **不填：缺源不做油浴加热，只做分层** |

> 数据纪律已守：`cp` 缺源就不填、不做油浴加热，只做分层——**宁可不做，不做假数**。水卡补光学物性（n=1.333、γ=72.75 mN/m、μ=1.002 mPa·s，CRC）作为界面物理源；漏斗卡补锥面几何（`cone_half_angle_deg=30`、`filter_cone_area_mm2=5654.9`），schema 已登记。

## 验收（每条都能失败）

| # | 断言 | 实测结果 | 怎么让它红 |
|---|---|---|---|
| 1 | 厚度由 `m/(ρ_bulk·A_cone)` 算得，与几何实测差 < 15 % | `tests/web-ui/cake-physics.test.mts` 9 项全绿：锥面 vs 杯底面积 2× 差、厚度公式边界；真实链路 55 三档 0.054/0.083/0.110 mm 随投料单调 | 把 `A_cone` 换成杯底圆面积 → 差 2 倍以上 |
| 2 | 同一饼湿/干两态色差 ΔE > 3；换染料母液湿色变、干色不变 | FeCl₃ 母液湿饼 `#c5986e` vs 干饼 `#e8e5dc`，ΔE 显著；换无色母液则湿干同色（53/55 已验证） | 把湿饼权重 `w` 置 0 → 两态同色；或用已染色的 `cake_color` 累加干基准 → 干湿同色（本轮真实 bug，已修） |
| 3 | 水 + 石蜡油：`liquid_phases` 长度 2、上相密度更小 | 端到端求解：organic ρ=0.86 在上、aqueous ρ=1.0 在下；`tests/immiscible/test.py` 7 组全绿 | 按 `contents` 顺序而非密度排序 → 顺序错 |
| 4 | 倾角 120° 先出上层；上层体积归零后下层才出 | 54 真实倾倒前 27.6 mL 全是 `liquid_paraffin`（水相不出）；`selectPourSlice` 按相聚合、密度升序轻先出 | 不分相、按总体积倒 → 顺序错 |
| 5 | 摇匀后界面厚度 8–15 mm，静置按 Stokes 恢复，无写死秒数 | 搅拌功率→ε→Hinze d32→Stokes v→τ 全链派生；ω=4/8/16/32 → τ=0.16/0.24/0.40/0.83 s 单调增（更快搅拌→更细液滴→更稳定乳化）；`immiscible.py` 单测守护 | 写死恢复时间 → 与粒径无关；分段插值 → 非单调（本轮真实 bug，已修为 Schiller–Naumann 连续关联） |
| 6 | 无源不画：单一液相不产出 `phase_separation` | 端到端单相产出 0 条；`separate_phases` 单相返回长度 1、无界面字段；死契约门禁 produced 集合含 `phase_separation`、待办自动解除 | 恒发两层事件 → 单相被画成两层 |
| 7 | 53–55 真实链路产出，脚本无 `setState` 写 `contents`/`filter` | `capture-cake-layer.mjs` 走真实取粉/倒液/过滤/求解/倾倒；仅写 `cake_dry_view` 展示开关与取景；读数断言全过；静态扫描见脚本 | 注入终态 → 静态扫描红 |

黄金截图（`tests/visual-baseline/capture-cake-layer.mjs`，已交付）：**53 滤饼湿干对比**（同批 SiO₂ 饼：左湿被 FeCl₃ 染棕、右干回本色）、**54 油水分层**（界面 Fresnel 高光 + 毛细弯月面自发可见，上层先倒全是油）、**55 饼厚随投料变化**（三档 0.054/0.083/0.110 mm 阶梯）。编号顺延自 39–52（已被视觉返修占满），已同步 `04` §10.1。三张已纳入 `golden-sha256.json` 与 `visual-fingerprints.json` 双锁（共 21 张）：53/54 连跑逐位相同 `bitStable=true`，55 物理读数连跑一致但截图字节有 1–2 px 取景抖动，诚实标 `bitStable=false`，按视觉门禁灰区判定为无害抖动。

## 任务拆解

| 段 | 内容 | 复杂度 | 依赖 |
|---|---|---|---|
| A | 契约：`liquid_phases` / `cake_thickness_mm` 字段与 schema、类型再生成 | 中 | 无 |
| B | 滤饼：厚度、湿干两态颜色 | 低 | A、016 持液账 |
| C | 液-液：石蜡油卡、有机相入账、密度分层、`phase_separation` 产出 | 中 | A |
| D | 倾倒：上层先出、乳化带 | 高 | C |
| E | 验收：7 条断言 + 3 张黄金截图 + 文档回写（04/entities/decisions/Roadmap） | 中 | A–D |

顺序建议：A → B（先拿低风险的滤饼把链路跑通）→ C → D → E。

## 风险

1. **倾倒改上层先出，撞 016 刚稳的晶浆链路**：`pourTick` 现在同时管「凝胶限流」「悬浮固相按比例带走」「沉淀随液走」三条，再叠一条「上层先出」会让分支互相影响。要求：先读 `pourTick` 现有三个分支，把「相序」做成**选液**的前置步骤，而不是在每条分支里重复判一次。
2. **石蜡油黏度高（110–230 mPa·s）**：油滴 Stokes 速度很慢，乳化带恢复要几分钟——这是真实后果，不是 bug；但截图脚本的等待时长要按 `τ` 算，不能写死 10 s。
3. **湿饼色的 `w` 是比例，不是化学量**：它只影响表现层，不许回写 `purity`（016 的纯度账独立）。若哪天发现饼色读数被当纯度用，优先修读数来源而不是调色。
4. **有机相不进求解**：石蜡油若出现在 `contents` 里又被传给 solver，会污染水相活度。入账时就打 `phase: "organic"` 标记，并在发求解前过滤——这条要在契约层就定死。

## 档案（本稿读过的文档与代码）

| 参考 | 用途 |
|---|---|
| `docs/01-Architecture.md` | §一（自由/真实/诚实计算优先级）、§五（数据模型与实体契约） |
| `docs/02-Roadmap.md` | §六（下一步与当前焦点） |
| `docs/04-Visual-Spec.md` | §4.1 液体材质、§5.1/§5.2 液体几何与现象参数、§5.3 无色物种不造色、§九 性能预算、§十 黄金截图、§十二 操作规格、§八 禁止上屏开发信息（`D-015-20`） |
| `docs/arch/engineering.md` | 镜像构建上下文与事实层闭合（部署阻断的工程口径） |
| `docs/arch/gates.md` | 「真实起服 + catalog 断言」为何必须进部署门禁 |
| `docs/arch/overview.md` | web / gateway / solver 的分层职责与只读事实层 |
| `docs/arch/stack.md` | 求解链、容器内路径与物化产物 |
| `docs/arch/entities.md` | §5.1 `bench_world` 的 `filter`/`charge` 出口字段 |
| `docs/decisions/measurement.md` | 溶解与热账口径（`D-010-01`/`D-010-02`/`D-010-03`） |
| `docs/decisions/optics.md` | 无色不造色（`D-015-20`）、色相归谱 |
| `docs/decisions/solver.md` | 事实层路径单一口径（`D-003-08`） |
| `docs/decisions/precipitation.md` | `D-014-07` 持液、`D-014-09` 沉降速度由求解给 |
| `docs/decisions/crystallization.md` | `D-016-15` 纯度 |
| `packages/web-ui/src/lab.ts` | `pourTick` / `filterTick` 现状（上层先出与滤饼链路的落点） |
| `packages/web-ui/src/phenomenaVisual.ts:166` | `phase_separation` 画法 |
| `content/rules/neutralization/apparatus/*.json` | 漏斗/滤纸装置卡参数 |

## 状态

**已完成（2026-12-21）**。A→E 全量交付，7 条验收全绿，完整门禁 `run_all.py` 14/14，专项门禁 content / visual / web-ui / ui（22 项）/ rigid / golden / repro 全通过。石蜡油 `cp` 缺权威源，按数据纪律不填、不做油浴加热（只做分层），已登记。

### 交付物

| 段 | 落点 |
|---|---|
| A 契约 | `schemas/{bench_world,compound,phenomenon,apparatus}.v1.schema.json` + 类型再生成 + `materialize`；石蜡油卡、水卡光学物性、漏斗锥面几何 |
| B 滤饼 | `cakePhysics.ts`（厚度/湿干色纯函数）、`lab.ts filterTick`、`scene/apparatus.ts setFilterCake`、`cake_dry_view` 展示开关 |
| C 液-液 | `immiscible.py`（通用物理）、`phenomena.py phase_separation_directive`、`server.py` / gateway 透传、`phenomenaVisual.ts` 消费；死契约自动解除 |
| D 倾倒/乳化 | `lab.ts selectPourSlice` 上层先出、搅拌功率派生乳化全链、界面物理可见性 |
| E 验收 | `tests/immiscible/test.py`（7 组）、`tests/web-ui/cake-physics.test.mts`（9 项）、`capture-cake-layer.mjs`（53–55）、双锁 21 张、文档回写 |

### 返修记录（本轮实测发现并修复的真实缺陷）

1. **厚度读数恒为 0**：`filterTick` 的 plan 内部字段 `cakeThicknessMm/wetFraction`（camelCase）与写入/写回的 `cake_thickness_mm/wet_fraction`（snake_case）不一致——统一命名后读数为真。
2. **干饼被母液染成同色**：干色基准 `cakeColor` 累加时用了已染色的 `cake_color` 而非 `cake_color_dry`，第二拍起干湿同色——改用干基准累加，湿干分离。
3. **界面永远不可见**：`applyLayers` 从上层读 Fresnel，但求解把界面物理挂在下层——对齐读取层，掠射 Fresnel 映射后界面自发可见。
4. **τ 非单调**：分段插值使高搅拌档恢复时间反降——改 Schiller–Naumann 连续阻力关联，τ 随搅拌强度单调增。
5. **裸数值门禁红**：物理关联式系数散落函数体——提取为具名常量并锚定文献来源；同时移除 `drho` 里写死的 0.86 物质密度（涌现主义红线），改从相邻层实际密度派生。

### 决策

见 `docs/decisions/` 的 D-018 系列：通用界面物理（折射率/张力/毛细，无物质特判）、搅拌功率派生粒径、死契约门禁、滤饼湿干色账分离。
