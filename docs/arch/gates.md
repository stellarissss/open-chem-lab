> 本文件是 `01-Architecture.md` 的专题分册：**只在需要时读**。索引与路由见 `01-Architecture.md`，文档地图见 `docs/docmap.json`。
> 内容与 01 同源、口径未变；改动按 `03-DocDD-Process.md` 第六节分级。

# 验证原则与门禁清单

## 一、验证原则（敏捷轻量）

- **任务内按需验证、产品级门禁由 CI 统一守门**：单个任务收尾只跑与该任务相关的最小充分证据，不要求每个任务跑全套；质量由「诚实计算红线 + CI 强制门禁 + 用户随时可打断」保障，验证结果由测试产物与 git log 承载。
- **已接入 CI 的强制门禁**：构建（`build`/`typecheck`）、内容 schema 与护栏（`schema-validate`）、美术资产署名与存在性（`asset-attribution`：逐 SVG 署名、许可白名单、纯 path、器材卡 asset 路径闭合）、试剂架-事实层一致性（`content-consistency`：瓶装试剂有浓度>0、来源锚定、全部可玩）、**范式红线**（`paradigm-redline`：禁预设配比/按钮/时间轴/报告/硬编码药品架复活、禁写死升温/预计算温度轴）、**操作物理单测**（`bench-physics`：倾角倾倒临界角/托里拆利/液面水平/体积守恒 + 热演化牛顿冷却收敛/沸点-气压/蒸发守恒/温度入求解）、**调度单测**（`scheduler`：关注度单调/帧预算/稳态缓存命中与失效/事件唤醒）、物化幂等、`golden-cases`（**工程质量对拍**：黄金用例继续承担数值正确性回归，数值错误按常规 bug 修复，不再作为阻塞玩法的绝对红线）、证据自证（`evidence-check`）、台面快照（`bench-snapshot`：schema 合规、数值零加工、逐条来源回指、内容寻址幂等、三态如实）、**数据库扩展层**（`db-overlay`：条目不与基线冲突、合并库可加载、基线体系解逐位不变、每条带来源）、文档纯净（`doc-hygiene-check`）、依赖许可证（`license-scan`）、文档结构与合规红线、部署可达（`e2e`：008 新范式全链路 + WS 定向不串扰）、**视觉基线**（`visual-baseline`：黄金截图 + `04-Visual-Spec.md` §10.2 检查清单 + 帧时间预算；视觉切片无截图不得合并）。随切片继续接入：`lgpl-link-check`、`rule-lint`、`dual-platform`。**016 新接入**：`crystallization`（水合物计量、冷却收率 ±3%、σ<σ* 零成核、诱导期函数形式、引晶/刮壁旁路、生长质量-粒径同账、不一致熔化残盐量）、`nucleation`（`tools/derive-nucleation.py --check`：γ 与 σ* 由既有溶解度+密度复算，存档值不得漂移）。
- **结晶可信链的两道门禁**：`crystallization`（数值与函数形式）与 `nucleation`（γ 复算）；内容层另有「有溶解度曲线的固体必须有 `nucleation.gamma_mJ_m2` 且 `level ∈ {measured, derived}`」的覆盖率护栏，以及「`sigma_star ≤ sigma_star_homogeneous`」的阈值不得放宽检查。
- **颜色可信链的三道门禁**：`flame-hash`（`tools/stamp-flame-lines.py --check`：焰色表逐元素内容指纹一致，原子线强度与 Boltzmann 复算一致）、`colour-fixture`（`tools/gen-colour-fixture.py --check`：`tests/fixtures/optics/colour.json` 与独立生成器一致；运行时对拍容差 `xyz_rel 2e-3` / `xy_abs 2e-3`）、`capability-ledger`（`tools/capability-check.py`：能力零丢失——implemented 的每条落点真实存在、scheduled 有下一步、excluded 有理由，C-01/C-02/C-03 三项颜色能力域必须 implemented）。
- **证据自证**：凡验收声称用某工具独立对拍，须在代码中真实调用、运行时打印版本与调用指纹、CI 校验一致；黄金用例期望标注来源（独立对拍/权威源快照/解析式）并锚定权威源哈希；关键量纲不变量（体积无关性、浓度十倍 pH 降一）固化为断言（流程见 `03-DocDD-Process.md` 第四节）。
- **视觉与物理返修的五道门禁**：
  - `rigid-bench`（**刚体世界**）：无头推进 `rapier2d`，断言随机 500 次摆放零重叠、y=200 松手 1 s 落地、撤支撑 0.5 s 下落、拖动碰撞位移 ≥ 20 mm、3 层堆叠静置 5 s 位移 < 2 mm、重心外移倾倒角 > 60° 且洒液量误差 ≤ 2 %、洒液前后物料守恒 ≤ 0.5 %、100 动态 + 60 静态 p95 ≤ 16.7 ms。**与既有 `bench-physics` 分工**：后者测"操作映射"（倾角临界角 / 托里拆利 / 液面水平 / 体积守恒），前者测"世界行为"（支撑 / 碰撞 / 倾覆 / 休眠）；两者互不替代。
  - `ui-states`（**交互态可辨**）：无头截图 + 像素采样；**默认视口（1600×1000、zoom=1、不放大）**下未选中 / 悬停 / 选中 / 非法落点四态两两像素差 ≥ 0.5 %，并保留最小视野（zoomMin=0.6，旧稿称 25 %）第二道；阈值写入 `tests/ui/states.config.json`。只改透明度或自发光的实现在此失败。
  - `ui-cabinet`（**取用层几何**）：收起态拉手 `x + w = innerWidth`（≤ 1 px）、展开面板宽 320 ± 1 且 `x ≥ innerWidth/2 + 100`、卡片 140 × 120 ± 1、缩略图区 72 ± 1、常用架 ≤ 6 瓶且格心 ≥ 120 mm、拉手中心与柜体中心误差 ≤ 2 px。
  - `thumb-coverage`（**缩略图覆盖**）：每个试剂与器材都有缩略图条目、渲染尺寸 ≥ 72 px、颜色来自事实层（无色试剂 B − R ≤ 5）；出现"每个瓶子都有颜色"即判定兜底染色。
  - `no-dev-info`（**开发信息不上屏**）：扫描 DOM 可见文本与 HUD 常量，不得出现 `HTTP \d{3}`、`vessel-\d`、`reagent-\d`、`ruleset `、WS 原始状态；主视图无版权行，`#about` 内可见 LGPL-3.0 与逐项资产署名。
  - **落点与运行方式**（`docs/arch/gates.md` 与 `package.json` 同源）：
    - `pnpm validate:rigid` → `tests/bench-rigid/rigid.test.mjs`：**已接入 CI**（build job）。纯 `tsx`，无浏览器。
    - `pnpm validate:ui-catalog` → `tests/ui/cabinet.test.mjs`：**已接入 CI**（build job）。从 `content/rules/**` 装配真实目录，断言六字段检索、拼音首字母、`H2SO4`/`H₂SO₄` 等价、分组排序、收藏置顶。
    - `pnpm validate:ui` → `tests/ui/{coverage.mjs,states.mjs,pixels.mjs,material.mjs,default-view.mjs,hud.mjs,detail-no-clip.mjs,shelf-variety.mjs,thumb-recognizable.mjs}` + `tests/bench-rigid/overlap.mjs`（`pixels.mjs` 默认视口比对四态，阈值 `states.config.json`）：**浏览器门禁，已接入 CI `ui-validate` job**：安装 Playwright 1.58.1 + Chromium + Xvfb，**起 solver-worker（8765）+ gateway + vite**，以 `ST_REQUIRE_NO_DEGRADED=1` 跑全套并 `tee /tmp/validate-ui.log`，随后 `node tests/ui/no-red.mjs --log` 审计日志；本地同样可跑（需 `xvfb-run`，无 solver 时 `states.mjs` 逐条打印 `[degraded]` 并允许退出码 0，但严格模式/CI 要求 `degraded=0`）。
    - `pnpm validate:ui-no-red` → `tests/ui/no-red.mjs`：分类器自检（降级/致命/忽略、聚合计数）+ `--log` 日志审计（503 行必须带 `[degraded]`、不得有 `[fatal]`、summary 计数与逐条记录一致）。
    - 截图基线由 `tests/visual-baseline/capture-return.mjs`（39–52）、`capture-cake-layer.mjs`（53–55，018）、`capture-redox.mjs`（56–59，017）、`capture-thermal-bath.mjs`（60–63，019）与 `capture.mjs` 等（01–38）产出；`repro-check.mjs` 守纯函数逐位可复现（含扰动自检）与**黄金截图 39–63 的 sha256 指纹锁**（`golden-sha256.json` 记录 sha256 + 字节数，逐张校验存在/字节数/哈希并内置篡改自检；刷新命令 `capture-return.mjs && capture-cake-layer.mjs && capture-redox.mjs && capture-thermal-bath.mjs && lock-golden.mjs --write && python3 tests/gates/visual_gate.py --write-baseline`，重拍须经人工审批后重新锁定；REASON: 2026-12-25 019 操作状态量补齐后 39–63 重拍重锁）。53/54 连跑逐位相同 `bitStable=true`，55 物理读数一致但截图字节有 1–2 px 取景抖动，诚实标 `bitStable=false` 并按 `visual_gate` 感知灰区判定为无害抖动（`D-018-06`）。01–38 为 2026-12-13 历史帧，其采集编排与现几何/口径脱节，待独立后续任务重排刷新（见续跑规格 §状态偏差 #2 与 `tests/visual-baseline/REPORT.md` 第十二章）。
- **质量续跑返修的门禁（V25–V31，2026-12-14）**：
  - `ci/ui-no-red`（V25）：`ui-validate` 全流程退出码 0；`tests/ui/console-classify.mjs` 把 console error 分为 `ignore`(404) / `degraded`(solver 不可用 503 等外部降级) / `fatal`（其余页面错误），降级项**逐条打印** `[degraded] ×N …`，`states.mjs` 输出结构化 summary；严格模式 `ST_REQUIRE_NO_DEGRADED=1` 要求 `degraded=0`。禁止静默吞错。
  - `ui/material-baseline`（V26）：`tests/ui/material.mjs` —— 玻璃为 `MeshPhysicalMaterial` 且 `clearcoat > 0`、低粗糙（滴管细管 opacity 0.35、depthWrite true）；台面/柜体/隔板/背景上屏像素与 `04` §4.3 令牌 CIE76 ΔE ≤ 12；令牌三处同源（`04` §4.3 ↔ `materials.ts` TOKEN ↔ `style.css`）。
  - `ui/default-view`（V27）：`tests/ui/default-view.mjs` —— 默认视口不缩放下从真实像素取证：选中描边相对背景对比度 ≥ 4.5:1、四角句柄可见、接地光环可辨（阈值 `states.config.json#defaultView`）。

  > 017 返修起 `placeFromShelf` 带自动聚焦（`D-017-16`，放置后相机拉近）；`pixels.mjs` / `default-view.mjs` 考的是玩家手动缩回的默认视口基准，均在放置后显式复位到 zoom=1 再取证。

  > 可观察性类门禁不能只靠文本/属性断言：`capture-redox.mjs` 59 号（`D-017-17`）在落图前用 `getBoundingClientRect()` 断言电势尺三标签同一行/单行高度/nowrap/不溢出，防「单位 V 换行」这类排版缺陷被锁进基线；`tests/web-ui` 补 CSS nowrap/字号静态断言。观感回归由 `visual_gate`（W3 感知指纹）按阈值自动判定，截图锁改动须附 `REASON:` 留痕（F3）。
  - `ui/no-hud-noise`（V28）：`tests/ui/hud.mjs` —— 空闲态 `.hud-bottom` 子节点与 `.hud-tip` 均为 0；选中态无常驻底部操作条，操作浮标距选中件 ≤ 220 px 且不落底部中央；读数收起图标 `x + w = 视口宽 ± 1 px`（隐藏面板不占布局宽度）。
  - `ui/thumb-recognizable`（V29）：`tests/ui/thumb-recognizable.mjs` —— 22 件回落线稿缩略图在 72 px 渲染下描边 ≥ 1.0 px、墨迹 span、覆盖率、路径长度、图元数达标；表面皿 / 结晶皿 / 毛玻璃片另须 ≥ 2 连通墨迹分量（禁止单线/单弧）。
  - `ui/detail-no-clip`（V30）：`tests/ui/detail-no-clip.mjs` —— 试剂详情卡 `scrollWidth ≤ clientWidth`、底部动作按钮完整落在卡片与视口内。
  - `ui/shelf-variety`（V31）：`tests/ui/shelf-variety.mjs` —— 6 瓶收藏至少 3 种视觉签名（瓶型/类别色/色环），标签贴图可读（宽 ≥ 128 px、墨迹占比 ≥ 2%）。
  - **像素工具**：`tests/ui/{png.mjs,pixel-diff.py}` 为纯标准库 PNG 解码（zlib + 5 种行滤波），不引入 Pillow/新 npm 依赖。阈值集中在 `tests/ui/states.config.json`。
- **018 返修接入（2026-12-22）**：
  - `gate-immiscible-physics`（key，`tests/immiscible/test.py`）：液-液分层/乳化全链由通用物性派生——密度升序、Fresnel/Antonow/毛细长度、`log` 归一、Stokes 域、τ 随 ω/ρc 单调、连续相密度参数化；`--selfcheck` 注入相序反转/密度参数失效/写死秒数三类缺陷必判红。
  - `gate-cake-physics`（key，`tests/gates/cake_physics_gate.py`）：以 `tsx` 跑 `tests/web-ui/cake-physics.test.mts`（14 项）——厚度 `m/(ρ_bulk·A_cone)`、湿干色分离、Kozeny–Carman→达西 τ→厚度持液因子、有效输入边界；`--selfcheck` 注入固定权重/τ 非单调等缺陷必判红。
- **019 接入（2026-12-23；2026-12-25 返修扩充）**：
  - `gate-thermal-bath`（key，`tests/gates/thermal_bath_gate.py`）：以 `tsx` 跑 `tests/thermal-bath/test.mts`（46 项断言）——浴—容器 `Nu(Ra,Pr)` 与浸湿面积、浴自身能量账与冰潜热钉温、水沸腾汽化潜热与油浴燃烧放热、水合物步阶平衡压与干燥器硅胶吸附等温线、药典 0.3 mg 恒重、平衡分解压 + Arrhenius 动力学与 CO₂ 自抑制、瓷盖三档连续缝隙与 CaO 回吸（质量守恒）、滑盖湿气混合与硅胶环境吸湿、炉门开口散热、Weber 飞溅与玻璃棒引流抑制；`--selfcheck` 注入五处缺陷（CO₂ 自抑制、Nu(Ra) 物性依赖、Stefan–Boltzmann 辐射散热、盖缝气体交换面积、倾倒 Weber 飞溅判据）必判红。
  - `gate-thermal019-integration`（key，`tests/gates/thermal019_integration_gate.py`）：以 `tsx` 跑 `tests/thermal-bath/integration.test.mts`（19 项台面级断言）——空容器坐浴升温、自加热通电不进独占模态且事件 `power_W` 与器材卡同源、水浴沸腾介质下降且钉温、起拖 `grabOffset` 补偿、拖出后关系清空与热坩埚入干燥器热震、空分析天平不抢占装炉浮标、25 ℃/50% RH 五水硫酸铜不自发失水、干燥器湿气账与油浴自燃后果、坩埚盖三档循环、干燥器滑盖吸湿与密封、炉门开合散热对照、瓶塞敞口蒸发、Weber 飞溅与玻璃棒引流守恒、坩埚钳夹持双向随行、滴管残液交叉污染；`--selfcheck` 注入八处缺陷（空容器跳过、功率恒 0、grabOffset 置零、坩埚盖缝隙写死、炉门散热不计、玻璃棒引流失效、滴管不沾残液、滑盖敞开不吸湿）必判红。
- **018 返修扩检**：
  - `visual_gate` 扩展（P2-4）：新增标签触边裁切与刻度文字几何两道独立检查，对**全部**截图（含 EXACT）执行；`write_baseline` 写前检查拒绝缺陷图；`--selfcheck` 五类注入缺陷（色偏/翻转/空白帧/标签触边/刻度叠印）全红。刻度几何检查实跑 `tests/web-ui/ticks-layout.test.mts`（同源 `makeTickTexture`）。
  - 性能口径：30 件器材在 Xvfb + SwiftShader 下约 396 ms 为软件渲染结果，无 GPU 不能判定达标，待真机复测（诚实标注，不进预算结论）。
- **起 gateway 的作业必须先构建协议包**：`@st/protocol` 的 `main` 指向 `dist/index.js`，而 `dist` 不入库；任何 `pnpm install` 后直接起 gateway/tsx 的作业（CI 或本地）都要先跑 `pnpm --filter @st/protocol build`，否则表现为 `ERR_MODULE_NOT_FOUND`、再被误读成「服务起不来」。全链路 e2e 另要求子进程日志落盘（`/tmp/st-e2e-logs/`），失败时打印尾部，不把 stdout/stderr 丢进 `DEVNULL`。
- **docs:check 幽灵引用检查**：登记文档（现行文档 + 活跃 spec）中任何指向 `01` 的 `§<阿拉伯数字>` 引用一律报错——`01` 章节用中文数字（〇~八），阿拉伯子节号是重构前残留。封存 spec 内的历史编号不在此列（按 `03`「封存 spec 不必读」）。此检查可机器核验，拦住了锚点检查（只覆盖 Markdown 文件路径加 #锚点 形式的链接）漏过的纯文本幽灵引用。
- **doc-hygiene 门禁能力边界**：该门禁只做**字面/结构级**检查（过程痕迹词、spec 状态单一、「状态：X」四态词、§5.1 现行实体 ↔ `schemas/` 对应、`AGENTS.md` 焦点不得指向已封存切片、`04` §10.1 引用的黄金截图必须存在）；**语义级矛盾**（目标冒充现状、跨文档状态语气不一致、承诺与实现脱节）不在其能力内，门禁绿 ≠ 文档语义自洽——后者靠 `03-DocDD-Process.md` 2.3 回写前查漏与人工审查守门（候选清单由 `gate-semantic-contradiction` 结构化产出，判定权在仓库外的独立 agent）。

## 二、门禁系统元体系（`tests/gates/`）

门禁自身也须被审视：一条「从未变红的门禁」是装饰而非守卫。元体系把每条门禁的四件套（判定逻辑 + 可证伪自检 + 五维标注 + rationale）注册进 `tests/gates/registry.py`，由 `coverage.py` 产出「精神红线 × 门禁」覆盖矩阵，确保「涌现 / 诚实计算 / 自由 / 数值正确 / 元门禁」五条红线都有 key 门禁守护。

- **统一入口**：`python3 tests/gates/run_all.py` 一次完成注册表校验、覆盖矩阵校验、全部门禁正式模式、全部 key 门禁可证伪自检；已接入 CI `content-validate` job。本地与 CI 同源。
- **可证伪自检（G1）**：`selfcheck.py` 调度每条 key 门禁的 `--selfcheck`（注入已知缺陷→必须判红），并自带调度器自检（区分通过/失效/挂起三类门禁，含子进程 timeout 保护）；调度器对自身的调用是终止的，杜绝自指递归。
- **阈值变更监控（F3）**：`threshold_guard.py` 扫描 PR 相对 base 的 diff，命中阈值 / 白名单 / 截图锁 / 断言改动时以 `::notice::` 高亮，要求改动行附 `REASON:` / `审批:` 留痕；CI 中对比 `origin/main`，`--strict` 可升级为硬阻断。
- **突变测试判定力（B4）**：`mutation.py` 对 `complexity.py` 的纯函数做 AST 变异（运算符/比较符/常量交换），要求断言集杀死 ≥ 80% 变异体——100% 行覆盖 + 弱断言在此败露。
- **MISF 防背题（Q14 迭代）**：`misf.py` 替代已删除的私有 held-out。判定源是不变量关系（O2）而非固定答案；用例池是参数化生成器（元素守恒 / 电荷不变 / 括号展开 / 水合加和 / 排列等变 / 熵有界 / 计量数线性 / 熵单调），每次从系统熵源取全随机 seed 随机组合生成，逐条写日志（seed + 参数 + 判定）。批内任一红则整批红，实现方须从根部修通用逻辑后重抽，针对单次失败输入打补丁会在下次重抽失效。关键实证：旧 `metamorphic.py` 的 9 条固定用例被背题实现（背下固定化学式、其余返回常数）完全蒙蔽（漏检），MISF 全随机输入检出 19/32 变红。双层域：`--domain pure` 每次 CI（零依赖）；`--domain full` 周期任务（solver 稀释不变量，需 solver venv，缺依赖时诚实 skip 不假装通过）。
- **涌现守卫（A1/A3）**：`emergence.py` 用本质结构特征（物理源可溯 / 数据驱动 / 可替换性）判定现象非特判，泛化到未知特判；`metamorphic.py` 用 9 条守恒 / 单调 / 对称 / 等变关系绕开 oracle problem。
- **数值溯源（A2）**：`numeric_provenance.py` 要求参与计算的浮点字面量有来源锚定或静态可证明豁免（命名常量 / 物理常数定义值 / 算法骨架 / 设备初始状态），零容忍裸魔法数。
- **范式与死契约（D1/C4）**：`ast_paradigm.py` 用结构级判据抓写死结论量与预设配方（换名也逃不过结构形状）；`dead_contracts.py` 配对「协议声明 ∩ 前端渲染 − 求解产出」，未登记断链硬失败、已登记待办显式暴露。已登记的 `phase_separation` 待办在 018 交付后由求解链真正产出（`phenomena.py` 的 `type: "phase_separation"`），produced 集合识别到后待办自动失效、显式暴露清零（`D-018-06`）——登记只用于交付前的临时挂账，不得永久豁免断链。
- **非针对性有效性实验（G2/元门禁）**：`tests/gates/experiment/run.py` 用四类独立缺陷源（S1 通用变异算子 / S2 外部基准反例 / S3 独立红队盲测 / S4 背题实现——背下固定用例、其余返回常数，验 MISF 随机化价值）在影子仓库里注入缺陷，门禁以黑盒运行，混淆矩阵度量（key 缺陷召回率、基线误报率、逐门禁判定力）；门槛先于结果固定（key 召回 = 100%、误报 = 0），不通过即返工门禁。影子仓库逐字节复制门禁脚本、隔离真实仓库，缺陷源不读取门禁正则。该实验耗时长，走周期任务 `.github/workflows/gates-weekly.yml`（每周 + 手动），不进 PR 门。
