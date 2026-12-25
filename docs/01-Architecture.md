# 01 · 架构索引（唯一技术与产品真理源）

> **这是索引，非全文。**定义、口径、裁决分布在 `docs/arch/`（专题）与 `docs/decisions/`（裁决），按 §七 路由表取用。
> 两份同等用力：**不查就写 = 未开工；查不到就猜 = 红线**。三者合起来才是真理源。
> 已完成的 spec 是**封存的历史证据**，不是现行口径——判断现状一律回到本索引与其指向的文件。

## 〇、开工流程（以 AGENTS.md 为唯一口径）

开工五步（定坐标 → 勾必读 → 查词 → 留痕 → 再动手）定义在 [`AGENTS.md`](../AGENTS.md) §开工五步，**唯一口径在那里，本索引不复述**。本节只补一句索引侧的提示：五步的「勾必读」落到 §七 路由表，「查词」落到 `pnpm docs:find <词>`；每步的展开作业要求见 [`03-DocDD-Process.md`](03-DocDD-Process.md) §0.3。

## 一、使命与优先级

> **打造一个专业、好玩的仿真化学实验室。** 对标对象是**现实里的化学实验室**：玩家像身处真实实验室一样，对一切器材与物质**手动操作、自由探索**——器材在正立面写实 2.5D 实验台上自由拖放、以真实实验的方式完成取放/倾倒/加热/称量等一切操作、容器状态由引擎实时求解演化、错误操作的后果如实发生且绝不阻止。开放性、自由度与还原度以现实实验室为标尺，规模上向全人类化学体系推进。教学属性后置长线。

冲突时按此顺序裁决（**裁决顺序，非开发顺序**）：

1. **玩法真实与自由**——自由台面、手动操作一切、物质为本体、后果如实发生；**玩法偏移是最大的错误**，预设按钮/写死参数/演示流程替代真实操作即范式级错误。
2. **诚实计算**——一切数值来自实时求解：**不虚构、不硬编码、来源锚定**；数值错误属常规 bug，发现即修；**绝对禁止因「怕错」把预设数值写死**（预设时间轴/写死 ΔT 是旧范式病根）。
3. **专业与真实**——实验室规格、真实物质与器材、溯源/置信度/适用条件、可自托管。
4. **规模**——1000+ 可验算物种为下限、长线不封顶；真实反应由物种网络联立涌现。
5. **性能与可维护性**——自适应调度、双平台、契约先行；是达成前四项的手段。

**「超自由」的定义**：写实 2.5D 台面上器材自由拖放、以真实实验室方式手动操作一切；物质按真实法则**实时**相互作用、后果如实发生；涌现来自物种网络组合与玩家的认知未知。**绝不**接受虚构物质/自定义规则/MOD；**绝不**预设「实验/反应单元/配比」让玩家按按钮。

**生成论 / 涌现主义（范式级红线，与「诚实计算」同源）**：仿真主体是**化学世界模型**——物种、相、平衡常数、电子转移与动力学、物理法则构成的底层规则舞台。玩家倒入任意物质、施加任意操作，复杂现象由这套规则**自己长出来**；不为某个特定现象写专用规则或特判，无论它多好玩、多直观。做法上先补底层模型（电对 / 常数 / 机理 / 物理），再让现象作为涌现后果被验证；判据是「这条现象是模型的涌现后果，还是一条只为它服务的规则？」——后者一律推倒。写死数值与写死现象是同一条红线的两面：前者伪造计算，后者伪造世界。

**操作原语口径**（倾角倾倒、逐滴、搅拌、称量）见 [`04-Visual-Spec.md`](04-Visual-Spec.md) §十二，与视觉同级。

## 二、产品定义（摘要；全文见 [`arch/product.md`](arch/product.md)）

| 维度 | 一句话 |
|---|---|
| 名称 | 《ST实验室》/ `ST Crucible`；仓库 `open-chem-lab`（仓库名 ≠ 产品名） |
| 形态 | 前后端常驻的本地服务器，浏览器访问；**Windows + Linux 双平台**硬约束 |
| 主视图 | **正立面 2.5D 实验台**：下部柜体（唯一取用层）+ 中部台面（实体一律刚体）+ 上部常用架 6 位；x 左右、y 高度、重力竖直向下；无侧栏 UI |
| 视觉 | Three.js 正交 2.5D（1 unit = 1 mm、程序化旋转体与结构件、PBR 玻璃/液体与 CC0 微表面贴图、SVG 派生局部细节、稳定线稿、同源离屏缩略图）；禁俯视沙盒平面、纯 DOM 主视图、落沙网格 |
| 核心玩法 | **手动操作一切**：取放/倾倒/逐滴/加热/搅拌/称量/测温；后果写实发生、绝不弹窗阻止 |
| 化学库 | 真实库；1000+ 可验算物种起步、长线不封顶；难实时求解的反应走**终态半定量 + 定性现象**诚实出口 |
| 内容组织 | 以**物质**为本体（物质卡 → 性质与典型反应）；不设「实验/关卡/课题」会话单位 |
| 底线 | LGPL-3.0、可自托管、无会员墙；**不支持断网可玩**（本地服务器必须在线） |

**科学边界**：「任意两种物质混合生成什么」化学上不可判定。`solution_speciation.outcome` 如实给三态：`solved` / `no_significant_change`（合法结论）/ `degraded`（超适用域，带置信度），不掩盖为定量结论。

## 三、系统形状（全文见 [`arch/overview.md`](arch/overview.md)）

```mermaid
flowchart LR
  subgraph B[浏览器 · 60fps]
    W[Three.js 2.5D 场景<br/>程序化器材·PBR]
    U[React DOM HUD<br/>贴标·物种面板·快照]
  end
  subgraph S[本地服务端 · 唯一事实源]
    G[Fastify REST/WS] --> C[调度器<br/>关注度·帧预算·缓存]
    C --> V[求解 worker<br/>phreeqpython 主引擎]
    V --> K[(容器状态缓存)]
  end
  D[content/<br/>schema→规则卡→ruleset] --> V
  W <-->|操作事件 / 状态| G
  U <--> W
```

**三条关键解耦**（违反即返工）：

1. **求解器只认数值、不认渲染；渲染器只认现象 ID、不认分子**——二者经 `st.phenomenon.v1` 通信，可独立替换。
2. **现象由状态派生**：一切现象来自求解的客观状态（pH、温度、过饱和度），事实层只提供物性参数；**无状态源不得凭空绘制**。
3. **现象画在台面容器本体上**，不存在与台面割裂的独立现象面板。

**明确不采用**（勿留死代码）：Service Worker、IndexedDB、PWA 离线、落沙像素网格、俯视沙盒、双视图、「实验」会话单位、Yjs 多人协作、自定义物质编辑器、可自由旋转的 3D 场景。

## 四、技术栈（全文与理由见 [`arch/stack.md`](arch/stack.md)）

| 层 | 选型 |
|---|---|
| 语言 | TypeScript（前端/网关）、Rust→WASM（现象指令变换）、Python 3.11 + 固定 lockfile（求解） |
| 前端 | React + Vite + Zustand + **Three.js 0.187**（正交 2.5D）+ **`@dimforge/rapier2d`**（台面刚体，XY 平面、Apache-2.0） |
| 定量求解 | **phreeqpython**（水溶液主引擎）+ SciPy LSODA + chempy 对拍 + Cantera（瞬态）+ reaktoro-service（多相，可选微服务） |
| 网关 / 数据 | **Fastify**（REST+WS）；PostgreSQL / Redis（可选） |
| 资产 | Three.js 正交 2.5D 程序化器材几何（主）+ ambientCG CC0 PBR 微表面贴图 + SVG 派生局部细节贴图；抽屉卡片缩略图由主场景同源离屏渲染；tikz-chemlab 编译输出物与自绘 SVG 用于柜卡线稿；`assets/attribution/` 逐项署名 |

**全链许可须兼容 LGPL-3.0**；数据库按「只读基线 + 增量 overlay」组织（见 [`arch/database.md`](arch/database.md)）——缺物种靠扩展层补齐，**不换库、不搁置**。

## 五、数据模型（全文见 [`arch/entities.md`](arch/entities.md)）

权威链（逐层派生，不并列争夺「唯一」）：`.dat` 快照 → `schemas/` → `content/rules/`（化学）与 `content/optics/`（光谱） → `content/materialized/ruleset.json` → `st.bench_snapshot.v1`。数字一律下沉到权威文件，不在文档复写。

现行实体 16 个（字段与说明见 [`arch/entities.md`](arch/entities.md) §5.1）：`compound`、`apparatus`、`reaction_rule`、`thermal_constants`、`species_spectra`、`flame_lines`、`visual_audit`、`capability_ledger`、`solution_speciation`、`phenomenon`、`bench_world`、`operation_event`、`container_state`、`device_graph`、`bench_snapshot`、`phase_diagram`。

**契约先行**：改字段先改 `schemas/` → 生成类型 → 再改实现。反向修改必然产生双真理源。

## 六、工程结构（全文见 [`arch/engineering.md`](arch/engineering.md)）

pnpm Monorepo：`packages/{protocol, solver-worker, reaktoro-service, wasm-view, web-ui, gateway}` + `content/`（数据，不被 import）+ `schemas/`（结构事实源）+ `tools/` + `tests/` + `docs/`。

依赖规则：`protocol` 最底层；solver/wasm 经协议 JSON 通信、互不 import；`web-ui` 不直连求解库、经 gateway；包名以 [`arch/engineering.md`](arch/engineering.md) 为准。

## 七、路由表（本文件最该被用的一节）

> 按「**你要改什么**」查，不按「这是什么」查。命中后把路径写进 spec 的「档案」节。

| 你要做的事 | 必读 | 常配 |
|---|---|---|
| 新增/修改 schema、契约字段、枚举 | [`arch/entities.md`](arch/entities.md) | [`arch/gates.md`](arch/gates.md)、[`arch/engineering.md`](arch/engineering.md) |
| 新增物质/器材 | [`arch/entities.md`](arch/entities.md)；物质加 [`decisions/precipitation.md`](decisions/precipitation.md)，器材加 [`04-Visual-Spec.md`](04-Visual-Spec.md) §三 | [`decisions/measurement.md`](decisions/measurement.md)、[`arch/overview.md`](arch/overview.md) |
| 批量入库物质（≥20 个/批） | [`arch/material-intake.md`](arch/material-intake.md) | [`arch/visual-data.md`](arch/visual-data.md) §五、[`arch/database.md`](arch/database.md) |
| 改求解数值、常数、平衡口径 | [`arch/stack.md`](arch/stack.md)、[`decisions/solver.md`](decisions/solver.md) | [`arch/entities.md`](arch/entities.md)、[`arch/database.md`](arch/database.md) |
| 改沉淀/相平衡/晶型/熟化 | [`decisions/precipitation.md`](decisions/precipitation.md)、[`arch/stack.md`](arch/stack.md) | [`arch/entities.md`](arch/entities.md)、[`arch/database.md`](arch/database.md)、[`decisions/filtration.md`](decisions/filtration.md) |
| 改溶液颜色/加物质颜色/调光谱 | [`decisions/optics.md`](decisions/optics.md)、[`04-Visual-Spec.md`](04-Visual-Spec.md) §5.3 | [`arch/entities.md`](arch/entities.md) |
| 改反应速率/动力学/氧化还原 | [`decisions/chemistry-kernel.md`](decisions/chemistry-kernel.md) | [`arch/stack.md`](arch/stack.md)、[`decisions/solver.md`](decisions/solver.md) |
| 改称量/溶解/逐滴/天平/探头 | [`decisions/measurement.md`](decisions/measurement.md) | [`arch/entities.md`](arch/entities.md) |
| 改装置/密封/漏气/塞飞/热震 | [`decisions/device-seal.md`](decisions/device-seal.md) | [`arch/physics.md`](arch/physics.md)、[`decisions/device-gas.md`](decisions/device-gas.md) |
| 改集气/水封/倒吸/产气 | [`decisions/device-gas.md`](decisions/device-gas.md) | [`arch/physics.md`](arch/physics.md) |
| 改过滤/洗涤/结晶/成核/相图/收率 | [`decisions/filtration.md`](decisions/filtration.md)、[`decisions/crystallization.md`](decisions/crystallization.md) | [`arch/physics.md`](arch/physics.md)、[`decisions/precipitation.md`](decisions/precipitation.md) |
| 改热演化/沸腾/蒸发/气压 | [`arch/physics.md`](arch/physics.md) §二 | [`arch/stack.md`](arch/stack.md) |
| 改刚体/掉落/碰撞/倾覆/取用层（柜·抽屉·常用架·缩略图） | [`arch/physics.md`](arch/physics.md) §一、[`04-Visual-Spec.md`](04-Visual-Spec.md) §3.2/§六 | [`04-Visual-Spec.md`](04-Visual-Spec.md) §七/§十二、[`arch/stack.md`](arch/stack.md) |
| 改场景/器材几何/材质/液体/现象渲染 | [`04-Visual-Spec.md`](04-Visual-Spec.md) §一–§五 | [`arch/overview.md`](arch/overview.md)、[`arch/stack.md`](arch/stack.md) |
| 改 HUD/交互/操作手感/反馈 | [`04-Visual-Spec.md`](04-Visual-Spec.md) §七–§十二 | [`arch/product.md`](arch/product.md) |
| 出视觉验收/黄金截图 | [`04-Visual-Spec.md`](04-Visual-Spec.md) §十 | `tests/visual-baseline/REPORT.md` |
| 改调度/性能/缓存 | [`arch/scheduler.md`](arch/scheduler.md) | [`arch/stack.md`](arch/stack.md) |
| 加门禁/改 CI/改测试 | [`arch/gates.md`](arch/gates.md) | [`03-DocDD-Process.md`](03-DocDD-Process.md) §四 |
| 写/改 spec、开工收尾 | [`03-DocDD-Process.md`](03-DocDD-Process.md) §零/§二/§五 | [`02-Roadmap.md`](02-Roadmap.md) |
| 改文档本身 | [`03-DocDD-Process.md`](03-DocDD-Process.md) §2.3 | [`docmap.json`](docmap.json) |

## 八、红线（违反即推倒重来；细则见 [`arch/gates.md`](arch/gates.md)）

1. **诚实计算 / 生成论**：数值来自实时求解，不虚构、不硬编码、来源锚定；定性近似只用于「不可实时求解」的诚实出口，标置信度、区分速率与现象。现象由化学世界模型的底层规则涌现，**禁止为特定现象写专用规则或特判**（无论好玩与否）——写死数值与写死现象同属范式级错误。
2. **玩法真实与自由**：自由台面、手动操作一切、物质为本体、后果如实发生；禁预设配比/反应单元/「实验」会话/按钮化操作。
3. **真实库、无工坊**：不虚构物质、不做自定义规则/MOD。
4. **许可证边界**：主代码 LGPL-3.0；AGPL/GPLv2-only 严格隔离；CC-BY-SA 数据独立仓；LPPL 只取编译输出物。
5. **Reaktoro LGPL-2.1 §6/§4 义务**：独立微服务、动态链接、可替换、显著声明、附全文；进程隔离不免除义务。
6. **前后端常驻、双平台兼容**；不支持断网可玩（本地服务器必须在线）。
7. **颜色由物理推导**：溶液颜色来自「物种 × 浓度 × 光程」，不手工定值、不按 pH 插值；无色物种不造色。
8. **不重复造轮子**：动手前先搜开源成品与官方文档；困难/法律/坐标类问题先查证再给方案。
9. **台面实体是刚体**：有质量、受重力、需支撑、可推可倒（[`arch/physics.md`](arch/physics.md) §一）；禁放置即锁定/瞬移回台面/动画冒充倾覆；洒液计入物料账。

> 验证与门禁清单、对外口径、已知限制分别见 [`arch/gates.md`](arch/gates.md)、[`arch/positioning.md`](arch/positioning.md)。
>
> **门禁纪律**：本项目有 15 条注册门禁，覆盖上述全部红线（含观感）。改动后跑 `python3 tests/gates/run_all.py`、看 `python3 tests/gates/coverage.py --check`；新增玩法/现象/口径若现有门禁不覆盖，按四件套补门禁并注册到 `tests/gates/registry.py`。门禁是纠错工具，不是交付装饰——禁绕过、禁改阈值放行（见 `AGENTS.md`「门禁纪律」与 `arch/gates.md` §二）。
