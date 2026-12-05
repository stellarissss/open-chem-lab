# AGENTS.md · AI 第一站

> 编码 Agent 天然优先读根目录 `AGENTS.md`。本文件只放**现场指针 + 当前焦点**，是上下文压缩后的恢复锚点。
> 保持极简——项目定义、技术、流程的正文一律不放在这里；一切历史归 git log，本文件不记任何日志。

## 必读顺序（每次开工）

1. 本文件（当前焦点）
2. `docs/02-Roadmap.md` —— 当前在哪、下一步
3. `docs/01-Architecture.md` —— 唯一技术与产品真理源（按需读相关节）
4. `docs/03-DocDD-Process.md` —— **先读第零节「Agent 作业规范」**（五条铁律 / 开工前必做 / 禁止清单 / 询问纪律 / 完成判定），再看第二节起的流程与 spec 写法
5. `docs/specs/` —— 当前切片的详细规格

## 一句话项目卡

**ST Crucible / 《ST实验室》**：以**物质为本体、手动操作一切、实时演化**的自由写实 2.5D 实验台（Three.js 正交场景 + DOM HUD）——器材自由拖放、玩家以真实实验室方式操作一切、容器状态实时求解演化、危险后果如实发生绝不阻止；开放性与自由度对标**现实里的化学实验室**；诚实计算（不虚构/不硬编码/来源锚定）红线内玩法优先；单人 + AI Agent、敏捷 + 文档驱动、不设时间预算。详见 `docs/01-Architecture.md`。

## 硬约束（违反前必读 `docs/01-Architecture.md` 第七节）

1. **玩法真实与自由**第一优先：自由台面、手动操作一切、物质为本体、后果如实发生；**玩法偏移是最大的错误**，预设按钮/预设配比/预设反应单元/写死数值冒充玩法均属范式级错误。
2. **诚实计算**：一切数值来自实时求解——不虚构、不硬编码、来源锚定；数值错误属常规 bug，发现即修；**绝对禁止因「怕错」而把预设数值硬写入代码**（预设时间轴/写死 ΔT 即旧范式病根）。
3. **不重复造轮子**：动手前先搜开源成品与官方文档。
4. **许可证**：主代码 LGPL-3.0；AGPL/GPLv2-only 严格隔离；CC-BY-SA 数据独立仓；LPPL 只取编译输出物。
5. **文档即事实、写好即对**：主要文档（本文件 + `docs/01/02/03`）由用户裁决后一次写对，**开发 Agent 不得在未经询问的情况下修改**；例外二类：①回写的三样产出物（见 `03-DocDD-Process.md` 2.3）；②查漏命中的 `01`/`02` 字段级同步（L0，见 `03` 2.3.1，如新增 schema 补实体表、数量改指针、状态对齐）。涉产品定义/技术栈/验收口径的变更仍须先询问。包/模块命名以 `01` 第六节为准，需要偏差先询问。
6. **重大变更**（产品定义/技术栈/许可证基线/验收口径）先与用户确认并同步真理源。
7. **缺数据不搁置、不短视**：权威库缺物种/缺相时，先评估正面补齐路径（数据库 overlay `content/db/overlay/` → 构建期合并；事实层扩条目；适配层），不把已列入路线的物质移出范围；「做不了」必须带实测证据（在主库上验，不是凭印象）与替代方案。详见 `03-DocDD-Process.md` 0.1 第 2 条与 `01` §4「数据库基线与扩展层」。

## 当前焦点

- **014 沉淀与固液分离 已完成（2026-12-05）**：规格见 `specs/spec-014-沉淀与固液分离.md`（状态与验收证据在文内）。溶液里的离子第一次变成**看得见的固体**——过饱和析出、浑浊、静置沉降、过滤截留、加酸/加氨再溶。
  - **跨切片资产一：数据库扩展层**。基线 `.dat` 只读，增量写 `content/db/overlay/<基线>/*.dat`，`pnpm build:db` 按 PHREEQC 段边界在 `END` 前插入，产出 `content/db/materialized/` + `manifest.json`（baseline/overlay sha256、条目清单、`db_ver`）。`db_ver` 进求解缓存键，solver `/health` 暴露 `database.{baseline,overlay_version,db_ver}`。**基线解逐位不变**由 `pnpm validate:db-overlay` 守门（5 条）。首批 overlay 条目 = 银氨络合物（主库无 Ag–NH₃ 物种，AgCl 在 1 M 氨水里仍不溶；补入后 10 mmol 全溶）。
  - **跨切片资产二：AgCl 银体系**。主库自带 `Cerargyrite` 相，9.9993/10 mmol 析出——**不是缺数据**，不需要 overlay。Cu(OH)₂ `Cu(OH)2`、Fe(OH)₃ `Ferrihydrite`、CaCO₃ `Calcite`、BaSO₄ `Barite` 同样主库自带。
  - **判据**：候选相 = `GetPhases()` 相关相 ∩ 固相卡 `phase_name`，交集为空就不进第二次求解（基线解逐位不变）；`EQUILIBRIUM_PHASES 相 SI靶 初始量` 的初始量 = 容器现有该相 mol（允许回溶），新相给 0。读回靠 `SELECTED_OUTPUT` + `USER_PUNCH` 的 `EQUI("相")`。**前端不手算 Ksp**（01 §5.3 双判据：难溶相走相平衡、易溶盐走 `C_s(T)` 曲线）。
  - **表现**：浑浊度按固相体积分数（`2 g/L` 视为完全浑浊，体色向固相色 lerp 上限 0.92）；沉降层用「锚点 + 基数」解析模型 `cov = 1 − (1−base)·e^{−Δ/τ}`，τ 由 Stokes `v = g·d²·Δρ/18μ` 与液柱高给出，**不逐帧累加、不写死秒数**；层厚 = 固相体积×(1+孔隙率 0.5)/杯底面积，视觉下限 1.5 mm，颜色 ×0.78 表示压实湿饼，`depthTest=false` + `renderOrder=4` 透过液体可见；上清液随覆盖率变清（`1−0.92·cov`）。倾倒时沉淀按比例转移（`splitPrecipitates`/`mergePrecipitates`），漏斗滤饼颜色取自固相卡。
  - **门禁**：`pnpm validate:db-overlay`、`pnpm validate:precip`（Python 数值 + `tsx tests/precipitation/visual.test.mjs` 20 条）。黄金用例 `content/golden-cases/precipitation/cases.json` 12 条；黄金截图 `19-precipitate-cloudy`/`20-precipitate-settled`（`tests/visual-baseline/REPORT.md` §六）。
  - **已知缺口**（不阻塞，已在 REPORT/spec 诚实记录）：滤饼颜色层待抽滤场景出图；沉降层最小可见厚度受镜头约 0.4 mm/px 限制取 1.5 mm。
- 011 已完成（装置固定与危险后果，M2 第四片）：规格 `specs/spec-011-装置固定与危险后果.md`（27 条操作与验收标准以那里为准）。已过门禁的：`device_graph.v1` 契约与类型生成；18 件装置卡 + 计量终态规则；装置物理纯函数层（`device-physics` 81 断言）、二维刚体世界（13）、装置状态机（24）；**器材柜抽屉**（分类/检索/翻页 + **固体试剂栏**）；接合玩法；压强链路（分压 → 漏气失压 → 塞飞）；检漏（肥皂水/水封）；集气与验满（CO₂/H₂ 分种记账）；过滤（Ruth + 截留）；倒吸；干烧/热震开裂与碎片。黄金截图 18 张（`11`–`18`）。
  - **改物理/后果前先跑 `pnpm validate:physics`**（四套断言串跑），它守的是「规则可学习」的四条因果，不是几个数字。
  - 器材缩略图由 `node tools/sync-apparatus-thumbs.mjs` 同步到 `packages/web-ui/public/apparatus/` 并生成清单；新增器材卡后要重跑，否则抽屉里是首字方章。
  - 黄金截图：`ST_URL=http://localhost:5174/ xvfb-run -a node tests/visual-baseline/capture.mjs`（gateway/solver/vite 三个服务先起；脚本自带 `setFixedTime` 定格与复位）。
- 010 已完成（称量配液与精细操作）：电子天平（0.01 g 量化 / EEEE 超量程 / 去皮绑容器）、4 种固体试剂与溶解度曲线、药匙「按住蓄积」取粉 + Beverloo 颗粒流、未溶固体休止角堆 + Noyes–Whitney 溶解动力学、玻璃棒搅拌（手势圆周速度 → Re → k_c）、逐滴（Tate 定律 + 挤压排量 → 滴数，两步先吸后滴）、数显温度计/pH 计、溶解热经 `extra_heat_J` 进热演化能量账、`bench_snapshot` 替代旧报告。规格 `specs/spec-010-称量配液与精细操作.md`；黄金截图 `08-weighing`/`09-dissolving`/`10-dosing` 见 `tests/visual-baseline/`。
- 013 已完成（2.5D 渲染地基）：Three.js 正交 2.5D 表现层、程序化器材按 `apparatus` 卡生成、倒液全链、液体基础现象、贴标与抽屉 HUD；视觉基线见 `docs/04-Visual-Spec.md` 与 `tests/visual-baseline/REPORT.md`。
- 012 已完成（场景骨架）：正立面实验台骨架、场景内柜架取用、`apparatus` 卡 `render` 尺寸、连续混色链路、`boiling` 类型修正；表现层视觉品质与全组现象由 013 重做。
- 009 已完成（实时求解调度已落地）：gateway 内 `scheduler.ts`（事件唤醒 + 关注度评分 + 帧预算队列 + 稳态内容寻址缓存 + 定向推送）；本生灯加热（tikz-chemlab 资产管线编译、器材卡功率带来源）；热演化物理（牛顿冷却解析解验证、Antoine 沸点随气压、沸腾蒸发失水、温度入求解、能量守恒）；温度轴实时演化曲线；前端 60fps 与求解解耦。
- 008 已完成（自由台面核心循环）：写实台面 + 器材架、器材/试剂瓶统一可摆放、临近浮动按钮、倾角倾倒（临界角 + 托里拆利积分、液面世界水平）、三新契约、试剂架 ruleset 驱动、旧演示层全删。
- 范式重构背景（2026-11-28 用户裁决）：M1 演示器被评测判定为范式级偏移；优先级重排为「玩法真实与自由 > 诚实计算 > 专业真实 > 规模 > 性能」；可复用底座（求解引擎/事实层签核/schema/门禁/写实资产/现象渲染管线）保留。

## 现行事实指针

- **已完成 spec 记录切片当时的边界，不代表现行数量**。现行可玩物质/规则以 `content/materialized/ruleset.json` 为准；现行求解出口/字段以 `schemas/` 与 `docs/01-Architecture.md` §5 为准；现行交互范式以 `01` §一/§二与 `specs/spec-008` 为准。切勿据已完成 spec 的旧数字或旧范式判断现状。

> 构建与运行命令见 `README.md`「快速开始」；进度与切片状态见 `docs/02-Roadmap.md`。
