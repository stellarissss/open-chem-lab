# spec-018 · 滤饼两态与液-液分层

> **状态**：已完成（2026-12-21 全量交付，A→E 一次做完；7 条验收全绿，53–55 黄金截图真实链路产出并入双锁，完整门禁 14/14；**2026-12-22 返修补强** P1×3 + P2×8 全闭环，补 3 种真实不相溶液体与惰性非水液相出口，门禁注册 +2、`visual_gate` 并入可读性/刻度几何检查，53–55 及受影响基线重拍重锁；**2026-12-22 续跑审查第三轮** N1×1 + N2–N5×4 闭环，分层改按互不相溶等价类、连续相按体积分数判据、纯油相 pH=null、类别事实层化）。
> 上游：016 让固体**长出来、待得住、看得清**（晶体悬浮/沉降、mushy 凝固、晶面观察随 016 交付）；
> 本片只做**非晶体**的两件事：滤出来的饼，和不与水混的液。
>
> **核心精神**：现象由通用规则产生，不为某物质写死画法。油水界面靠折射率差（Fresnel 掠射反射）、界面张力（Antonow）、毛细长度（弯月面）自发可见——任何带物性的液体对都适用。乳化恢复由搅拌功率 → 耗散率 → Hinze 粒径 → Stokes 速度全链派生，无写死秒数。

## 范围

**做**：

1. **滤饼厚度**：`h = m_cake/(ρ_bulk·A_cone)`，`A_cone` 由漏斗口径与锥角算（贴滤纸的锥面面积，不是杯底圆面积）。
2. **湿干两态**：湿饼被母液染深、干饼回到晶体本色；颜色只读既有持液账 `filter.hold_up_mL`，不新开质量字段。
3. **液-液分层（通用液体对）**：液体石蜡 / 水为真实最小源；返修补入 3 种真实不相溶液体——苯甲酸苄酯（ρ=1.118 重有机相沉底特例）、煤油（ρ=0.80 低黏轻相）、大豆油（ρ=0.917 高黏轻相）。有机相入账、不进水相求解（`inert_liquids[]` 如实出口，水相体积不被油体积稀释）；按卡上密度排序分层；倾倒时上层先出。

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

### ③ 返修补强落点（2026-12-22，P1×3 + P2×8）

| 编号 | 能力 | 落点 |
|---|---|---|
| P1-1 | 乳化静置恢复由前端按求解给的 `recovery_s` 指数衰减（停搅拌不瞬消）：`emulsionById{mm,h0,tauS}` 状态 + `emulsionTick(dt)`；搅拌中保持 `h0` 并节流求解（同容器 ≥1200 ms 一次，纯拖棒划圈也会出求解指令）；`visualOf` 读 `emulsion_mm`/`recovery_s`；`visStamp` 纳入 `emulsion_mm`；gateway `/solve` 透传 `stir` | `lab.ts`（`emulsionTick` / `syncEmulsionFromDirectives` / `solveContainer` / `visualOf`）、`phenomenaVisual.ts`（`VisualState.recovery_s`）、`BenchScene.tsx`（250 ms 节拍）、`scene/stage.ts`（`visStamp`）、`gateway/src/index.ts`（`stir` 载荷与 `scheduler.solveFn`） |
| P1-2 | 试剂瓶标签宽度自适应：名称/化学式/注记按标签宽度定字号，超宽名称在括号前折两行、化学式按空格/括号折两行；类别色环/类别名/注记全部由事实层派生（纯液体 → `纯液体`，溶液 → 浓度） | `scene/materials.ts labelTexture`、`scene/vessel.ts`（`categoryColor/categoryLabel/labelNote`）、`scene/stage.ts`、`scene/world.ts categoryOfReagent`、`cabinetCatalog.ts`、`scene/bench.ts` |
| P1-3 | 通用液体对扩充 + 惰性非水液相不进求解：求解侧 `inert_liquid_cards`（数据判据：卡 `phase=="liquid"` + `immiscible_with` 含 `water` + 无 `element_composition`）放行且不进 `_totals_for` 元素/体积归一，出口 `inert_liquids[]`；前端 `contents` 携带并按 `compound_id+phase` 合并 `phase` | `solver.py`、`schemas/solution_speciation.v1.schema.json`、`lab.ts`（`placeFromShelf` / `mergeContents` / `pourTick` / `filterTick` / `dropperTick`）、`content/rules/.../compounds/{benzyl_benzoate,kerosene,soybean_oil}.json` |
| P2-1 | 锥形瓶等器材刻度来自卡上 `graduations`（`flask_250ml` 补 `[50,100,150,200,250]`），去掉编造的 10 档兜底；`makeTickTexture` 按行距缩放字号并跳过会叠印的文字 | `apparatus/flask_250ml.json`、`scene/vessel.ts`、`scene/ticks.ts`、`tests/web-ui/ticks-layout.test.mts` |
| P2-2 | `rhoBulk` 兜底 `1.27` 注明来源（典型硅酸盐粉体堆密度 1.2–1.4 中值，仅厚度显示派生）；`coneArea` 兜底改用 `FUNNEL_CONE_AREA_MM2` 具名常量 | `lab.ts filterTick`、`cakePhysics.ts` |
| P2-3 | `immiscible.stokes_velocity_mm_s` 连续相密度参数化（`rho_continuous_g_ml=WATER_RHO_G_ML`），`emulsion_recovery_s` 透传；`phenomena.py` 黏度按连续相层 kind 体积加权、界面张力优先取连续相 `interface_gamma_mN_m` | `immiscible.py`、`phenomena.py`、`tests/immiscible/test.py` |
| P2-4 | `visual_gate.py` 并入文字可读性/刻度几何检查：对全部图（含 EXACT）扫标签白纸边缘 1px 中性墨迹（触边裁切 → 红）；`write_baseline()` 写前跑可读性 + 刻度几何检查，缺陷图拒绝写入台账；`--selfcheck` 新增「标签触边裁切」「刻度叠印」两类注入缺陷 | `tests/gates/visual_gate.py`、`tests/web-ui/ticks-layout.test.mts` |
| P2-5 | solver 冷启动预热（`warmup()` 后台线程：colorimetry / 焰色线表 / 元素谱 / 溶液谱）+ gateway `/flame-colors` 超时 3s→15s 且 `listen` 后主动预热 | `solver-worker/.../server.py`、`gateway/src/index.ts` |
| P2-6 | 湿饼持液改为厚度相关排液动力学：Kozeny–Carman 渗透率 `k=d32²ε³/(180(1−ε)²)` → 达西排液特征时间 `τ=μH/(kρg)` → 持液因子 `1+GAIN·exp(−t_obs/τ)`（随厚度增大 → 厚饼持液权重更高，不再三档同权重） | `cakePhysics.ts`（`cakePermeabilityM2` / `cakeDrainageTimeS` / `thicknessHoldUpFactor`）、`lab.ts filterTick`、`tests/web-ui/cake-physics.test.mts` |
| P2-7 | `tests/immiscible/test.py` 与 `tests/web-ui/cake-physics.test.mts` 注册进门禁矩阵：新增 `gate-immiscible-physics`（key）与 `gate-cake-physics`（key，经 `tests/gates/cake_physics_gate.py` 以 tsx 跑同源 TS），两者含 `--selfcheck` 可证伪自检 | `tests/gates/{registry.py,run_all.py,cake_physics_gate.py}`、`.github/workflows/ci.yml` |
| P2-8 | 性能口径诚实标注：30 件器材帧时 396 ms 为 Xvfb + SwiftShader 软件渲染，无 GPU 不能判定达标，待真机 GPU 复测 | `docs/04-Visual-Spec.md` §九、`docs/arch/gates.md` |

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

### 返修补入的不相溶液体（2026-12-22，签核）

| 物质 | 密度 g/mL（基准温度） | 折射率 | 表面张力 mN/m | 黏度 mPa·s | 与水 | 角色（由通用规则派生，无特判） | 来源 |
|---|---|---|---|---|---|---|---|
| 苯甲酸苄酯 `benzyl_benzoate` | 1.118（20 ℃） | 1.568 | 45.95 | 8.45 | 不溶 `immiscible_with:["water"]` | **重有机相**：倒入后沉在水相之下（上水下油，密度序特例） | ChemicalBook CB00134955；Merck Index 14,1127；CAS 120-51-4 |
| 煤油 `kerosene` | 0.80（25 ℃） | 1.436 | 27.5（文献 23–32 中值，仅界面派生） | 1.92 | 不溶 | 轻相低黏（浮于水上，界面扰动/液滴行为异于石蜡油） | ChemicalBook CB6854421；White《Fluid Mechanics》Table A.3；Nanomaterials 2020, 10(1), 86；CAS 8008-20-6 |
| 大豆油 `soybean_oil` | 0.917（25 ℃） | 1.4743 | 27.6（30 ℃ 上标） | 50.09 | 不溶 | 轻相高黏（介于煤油与液体石蜡之间） | ChemicalBook CB2703220；中国药典大豆油；化救通物性条目；CAS 8001-22-7 |

> 三卡均为 `reagent_solution.solvent:true`（纯液体，按 `categoryOfReagent` 归「溶剂」类），`presentation.color_source:"colorless"`（守 `D-015-20`）；混合物平均摩尔质量仅目录展示、不进化学账；`cp` 缺权威源不填。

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
| 8 | 乳化停搅拌后按 `recovery_s` 指数衰减（不瞬消），搅拌中维持并节流求解 | 前端 `emulsionTick` 消费 `recovery_s`；停搅拌 `mm·exp(−dt/τ)`、<0.01 删除；纯拖棒划圈 ≥1200 ms 出 `stir` 求解 | 去掉 `emulsionTick` / 不消费 `recovery_s` → 乳化带冻结或瞬消 |
| 9 | 试剂瓶标签不裁切、类别/注记来自事实层 | `labelTexture` 宽度自适应折行；类别色环/名（酸/碱/盐/指示剂/溶剂）与「纯液体 / x mol/L」全部数据派生 | 恢复固定字号单行 → 长名（「液体石蜡（白油）」）被裁 |
| 10 | 非水液相不进求解且不稀释水相：带油的水溶液 pH 与不带油一致；纯油杯不出 `out-of-coverage` | `solver.py` 惰性非水液相出口 `inert_liquids[]`；`tests/immiscible/liquid_solve.py` 断言 pH 不变、inert 列出、`phase` 保留；`_totals_for` 不计油体积 | 把油体积算进水相总体积 → pH 被稀释偏移；不列惰性液相 → `out-of-coverage` |
| 11 | 换液体对仍分层：苯甲酸苄酯 ρ>1 沉底（上水下油）、煤油/大豆油浮上；三液体两两密度序正确 | 密度升序排层由卡上 `density_g_ml` 派生（`immiscible/test.py` 7 组 + `liquid_solve.py`） | 写死「油在上水在下」 → 苯甲酸苄酯顺序错 |
| 12 | 刻度文字不叠印、字号有下限、不出画布；器材刻度只来自卡上 `graduations` | `makeTickTexture` 按行距缩放并跳过叠印行；`ticks-layout.test.mts` 断言（含 5 档锥形瓶/烧杯/量筒）；`visual_gate.geometry_test` 每次实跑 | 恢复 10 档兜底或跳过逻辑 → 恒等断言红 |
| 13 | 湿饼持液随厚度增大（厚饼更重湿色权重），排液时间 τ∝H 且随渗透率降 | `cakeDrainageTimeS` / `thicknessHoldUpFactor` 断言（τ∝H、因子随厚度单调 ≤1.5+1、无效输入 1、厚饼 w>薄饼）；三档投料不再同权重 | 去掉厚度因子 → 三档 w 相同（P2-6 真实缺陷） |
| 14 | 视觉门禁能识别基线自带缺陷：标签触边裁切 / 刻度叠印注入必红；缺陷图拒绝写入基线 | `visual_gate.py --selfcheck` 五类注入缺陷全判红；`write_baseline` 写前检查 | 只在基线变更时检查 → 缺陷基线永远绿 |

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
4. **有机相不进求解**：石蜡油若出现在 `contents` 里又被传给 solver，会污染水相活度。入账时就打 `phase: "organic"` 标记，求解侧按数据判据（`phase=="liquid"` + `immiscible_with` 含 `water` + 无 `element_composition`）把非水液相排除出 `_totals_for` 元素/体积归一、出口 `inert_liquids[]` 如实列出（**2026-12-22 已实现并测试**；不写物质名）。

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

### 返修记录（2026-12-22 第二轮：专业测评 P1×3 / P2×8 闭环 + 门禁改造）

> 测评结论「工程质量较好但未通过」；以下逐条落码，全部有断言或门禁守护。决策见 D-018-07 ~ D-018-12。

| 编号 | 测评问题 | 根因 | 修复 |
|---|---|---|---|
| P1-1 | 乳化「静置恢复」未兑现：求解算了 `recovery_s`，全仓无消费方，停搅拌乳化带冻结到下次求解瞬间消失 | 前端无衰减状态、纯搅拌无求解触发 | `lab.ts` 新增 `emulsionById` + `emulsionTick(dt)` 指数衰减，`visualOf` 读 `recovery_s`，`BenchScene` 250 ms 节拍驱动并节流求解，gateway 透传 `stir` |
| P1-2 | 试剂瓶标签文字被水平裁切（「水（溶剂）」「石蜡（白…」残字） | `labelTexture` 固定字号单行绘制；类别/浓度写死在前端 | 名称/化学式/注记按宽度定字号并折行；类别色环/类别名/注记全部由事实层派生 |
| P1-3 | 「通用规则」在内容侧落空：全库仅 water 与 liquid_paraffin 带完整液体物性，可分层液体对只有一对 | 仅一对样本，缺密度序特例与黏度谱 | 补 3 张真实液体卡（苯甲酸苄酯/煤油/大豆油，详见数据需求表）；求解 `inert_liquids[]` 出口让非水液相合法在场 |
| P2-1 | 锥形瓶刻度数字重叠/倒置/镜像 | `vessel.ts` 编造 10 档刻度；`ticks.ts` 无行距判断 | `flask_250ml` 卡补 `[50,100,150,200,250]`、去掉 10 档兜底；`makeTickTexture` 行距缩放 + 叠印跳过；`ticks-layout.test.mts` + `visual_gate.geometry_test` 双守 |
| P2-2 | `rhoBulk` 兜底 `1.27` 无来源注释 | 裸浮点 | 注明来源（典型硅酸盐粉体堆密度 1.2–1.4 中值，仅厚度显示派生）；`coneArea` 兜底换具名常量 |
| P2-3 | `stokes_velocity_mm_s` 内 `rho_c = 1000.0` 硬编码未外露 | 连续相密度写死水 | 参数化 `rho_continuous_g_ml=WATER_RHO_G_ML` 并在 `emulsion_recovery_s` 透传；黏度按连续相层 kind 体积加权、界面张力取连续相；`immiscible/test.py` 增 2 断言（ρc 2.0 → v 67.0<87.2、τ 0.158→0.275） |
| P2-4 | 视觉门禁只做「当前 vs 基线」感知比对，基线自带缺陷不被发现 | 无独立可读性/几何判据；`write_baseline` 不拒缺陷 | `visual_gate.py` 并入标签触边裁切检查（对含 EXACT 的全部图都跑）+ 刻度几何检查（实跑 tsx 测试）；`write_baseline` 写前检查拒绝缺陷；`--selfcheck` 增两类注入缺陷（共 5 类） |
| P2-5 | solver 冷启动首次 `flame-colors` >3 s 超时 → 503 | 冷启动未预热；超时过短 | `server.py warmup()` 后台线程预热 colorimetry/焰色线/元素谱/溶液谱；gateway 超时 15 s 且 `listen` 后主动预热 |
| P2-6 | 湿饼染色权重 `w` 恒 0.627（三档相同） | 持液上限 `0.6·volume` 未触顶，与厚度无关 | 厚度相关排液动力学：Kozeny–Carman → 达西 τ → 持液因子 `1+0.5·exp(−t_obs/τ)`；`cake-physics.test.mts` 增 5 断言（14 项全绿） |
| P2-7 | `tests/immiscible/test.py` 与 `tests/web-ui/cake-physics.test.mts` 未注册进门禁矩阵 | 测试存在但无 registry / run_all 条目、无 `--selfcheck` | 新增 `gate-immiscible-physics` / `gate-cake-physics`（均 key，均带可证伪自检）+ wrapper `tests/gates/cake_physics_gate.py`；`run_all.py` 与 CI 同步 |
| P2-8 | 30 件器材帧时 396 ms 为 Xvfb+SwiftShader 软渲染，无 GPU 无法判定达标 | 环境限制未诚实标注 | `04` §九与 `docs/arch/gates.md` 标注软渲染口径与待真机复测 |

### 决策（2026-12-22 追加）

见 `docs/decisions/immiscible.md`：D-018-07 非水液相不进求解、D-018-08 乳化衰减表现层消费、D-018-09 滤饼厚度相关排液动力学、D-018-10 标签宽度自适应与类别数据化、D-018-11 刻度只来自卡上 graduations、D-018-12 视觉门禁并入可读性/几何检查并拒写缺陷基线。

### 返修记录（2026-12-22 第三轮：续跑审查 N1–N5 闭环）

> 输入：`018-续跑质量审查报告.md`（结论「返修质量高，但一轻一重两种有机相暴露二元相模型缺陷」）。裁决：N1 按真实互溶关系建族（主理人「根据实际来，符合真实、涌现主义」）；N3 纯油相不留 pH 占位。

| 编号 | 级别 | 审查问题 | 根因 | 修复 |
|---|---|---|---|---|
| N1 | P1 | 三液体同杯（煤油 30 + 水 60 + 苯甲酸苄酯 30 mL）塌缩为单层 `aqueous 0.9795`；审查报告期望三层，但权威源明确苯甲酸苄酯与油类混溶，真实不是三层 | `separate_phases` 按二值 `phase`（aqueous/organic）分组，把互溶的两有机相按体积加权平均成一层，且 Δρ<0.05 合并回单相 | 改按**互不相溶等价类**建族：事实层 `immiscible_with` 声明不互溶关系，彼此未声明者视为互溶并按体积加权合成一相，按 cid 排序贪心分族（顺序无关）；声明不互溶的族间不做密度差合并——不互溶是热力学判据，密度差只管沉降速度（Stokes 恢复时间）。三液体同杯产出有机混合相(ρ=0.959)+水(ρ=1.0) 两层、界面物理齐全；若事实层声明两油彼此也不互溶则涌现三层（不写死层数）。`immiscible/test.py` 增第 8 组 + 自检缺陷 D，`liquid_solve.py` 增第 6 组；无 `immiscible_with` 声明的旧蜕变用例保留 phase+Δρ 兼容分支 |
| N2 | P2 | 连续相取「密度最大层」，5 mL 重相沉 100 mL 水底时误取 5% 有机相，τ 偏高 1.94 倍 | `cont = max(layers, key=density)` 违反 Ostwald 乳状液法则 | 改按体积分数最大层判定；γ 与密度差取与连续相相邻的界面；`liquid_solve.py` 第 7 组断言 τ≈0.2759 s（非 0.5349 s） |
| N3 | P2 | 纯煤油/纯苯甲酸苄酯无水相，`_empty_outcome` 占位 `ph=7.0` 泄漏到快照表与 pH 计读数 | `ph` schema 非 nullable，展示层只判 `Number.isFinite` | schema `ph` 改 `["number","null"]` + `build:types`；纯油出口 `ph=None`；前端 `fromSpeciation` 把 null 映射为 `NaN`，快照表/pH 计/物种面板/选择条自动隐藏；采集脚本 `capture-optics/redox.mjs` 兼容 null |
| N4 | P2 | `phenomena.py` 注释声称「不信任前端标记」，代码却 `c.get("phase") or phase` 优先信任前端 | 相来源优先级与事实层唯一真理源相反 | 改 `item["phase"] = phase` 始终从卡上 `immiscible_with` 派生（N1 后 `separate_phases` 进一步不再依赖二值 phase） |
| N5 | P2 | 类别色环声称全部事实层派生，实际仅「溶剂」由 `solvent` 决定，酸/碱/盐/指示剂仍靠 `compound_id` 字符串猜测 | `ReagentSolution` 无结构化 `category` 字段 | schema `ReagentSolution` 增 `category` 枚举（acid/base/salt/indicator/solvent）并列入 required；34 张卡签核；gateway→`ReagentOption`→`ShelfReagent`→`categoryOfReagent` 全链路只读事实层，移除字符串猜测；`bench.ts` 类别标签改读 `REAGENT_CATEGORIES` |

N6（P3，性能证据缺口）按既有约定保持诚实标注：30 件器材 396 ms 为 Xvfb+SwiftShader 软渲染，无 GPU，待真机复测。

### 决策（2026-12-22 第三轮追加）

见 `docs/decisions/immiscible.md`：D-018-13 互不相溶等价类建族、D-018-14 连续相按体积分数最大层、D-018-15 无水相不伪造 pH、D-018-16 试剂类别结构化事实字段。
