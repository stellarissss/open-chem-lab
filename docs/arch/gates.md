> 本文件是 `01-Architecture.md` 的专题分册：**只在需要时读**。索引与路由见 `01-Architecture.md`，文档地图见 `docs/docmap.json`。
> 内容与 01 同源、口径未变；改动按 `03-DocDD-Process.md` 第六节分级。

# 验证原则与门禁清单

### 7.2 验证原则（敏捷轻量）

- **任务内按需验证、产品级门禁由 CI 统一守门**：单个任务收尾只跑与该任务相关的最小充分证据，不要求每个任务跑全套；质量由「诚实计算红线 + CI 强制门禁 + 用户随时可打断」保障，验证结果由测试产物与 git log 承载。
- **已接入 CI 的强制门禁**：构建（`build`/`typecheck`）、内容 schema 与护栏（`schema-validate`）、美术资产署名与存在性（`asset-attribution`：逐 SVG 署名、许可白名单、纯 path、器材卡 asset 路径闭合）、试剂架-事实层一致性（`content-consistency`：瓶装试剂有浓度>0、来源锚定、全部可玩）、**范式红线**（`paradigm-redline`：禁预设配比/按钮/时间轴/报告/硬编码药品架复活、禁写死升温/预计算温度轴）、**操作物理单测**（`bench-physics`：倾角倾倒临界角/托里拆利/液面水平/体积守恒 + 热演化牛顿冷却收敛/沸点-气压/蒸发守恒/温度入求解）、**调度单测**（`scheduler`：关注度单调/帧预算/稳态缓存命中与失效/事件唤醒）、物化幂等、`golden-cases`（**工程质量对拍**：黄金用例继续承担数值正确性回归，数值错误按常规 bug 修复，不再作为阻塞玩法的绝对红线）、证据自证（`evidence-check`）、台面快照（`bench-snapshot`：schema 合规、数值零加工、逐条来源回指、内容寻址幂等、三态如实）、**数据库扩展层**（`db-overlay`：条目不与基线冲突、合并库可加载、基线体系解逐位不变、每条带来源）、文档纯净（`doc-hygiene-check`）、依赖许可证（`license-scan`）、文档结构与合规红线、部署可达（`e2e`：008 新范式全链路 + WS 定向不串扰）、**视觉基线**（`visual-baseline`：黄金截图 + `04-Visual-Spec.md` §10.2 检查清单 + 帧时间预算；视觉切片无截图不得合并）。随切片继续接入：`lgpl-link-check`、`rule-lint`、`dual-platform`。**016 新接入**：`crystallization`（水合物计量、冷却收率 ±3%、σ<σ* 零成核、诱导期函数形式、引晶/刮壁旁路、生长质量-粒径同账、不一致熔化残盐量）、`nucleation`（`tools/derive-nucleation.py --check`：γ 与 σ* 由既有溶解度+密度复算，存档值不得漂移）。
- **结晶可信链的两道门禁**：`crystallization`（数值与函数形式）与 `nucleation`（γ 复算）；内容层另有「有溶解度曲线的固体必须有 `nucleation.gamma_mJ_m2` 且 `level ∈ {measured, derived}`」的覆盖率护栏，以及「`sigma_star ≤ sigma_star_homogeneous`」的阈值不得放宽检查。
- **颜色可信链的三道门禁**：`flame-hash`（`tools/stamp-flame-lines.py --check`：焰色表逐元素内容指纹一致，原子线强度与 Boltzmann 复算一致）、`colour-fixture`（`tools/gen-colour-fixture.py --check`：`tests/fixtures/optics/colour.json` 与独立生成器一致；运行时对拍容差 `xyz_rel 2e-3` / `xy_abs 2e-3`）、`capability-ledger`（`tools/capability-check.py`：能力零丢失——implemented 的每条落点真实存在、scheduled 有下一步、excluded 有理由，C-01/C-02/C-03 三项颜色能力域必须 implemented）。
- **证据自证**：凡验收声称用某工具独立对拍，须在代码中真实调用、运行时打印版本与调用指纹、CI 校验一致；黄金用例期望标注来源（独立对拍/权威源快照/解析式）并锚定权威源哈希；关键量纲不变量（体积无关性、浓度十倍 pH 降一）固化为断言（流程见 `03-DocDD-Process.md` 第四节）。
- **视觉与物理返修的五道门禁**：
  - `rigid-bench`（**刚体世界**）：无头推进 `rapier2d`，断言随机 500 次摆放零重叠、y=200 松手 1 s 落地、撤支撑 0.5 s 下落、拖动碰撞位移 ≥ 20 mm、3 层堆叠静置 5 s 位移 < 2 mm、重心外移倾倒角 > 60° 且洒液量误差 ≤ 2 %、洒液前后物料守恒 ≤ 0.5 %、100 动态 + 60 静态 p95 ≤ 16.7 ms。**与既有 `bench-physics` 分工**：后者测"操作映射"（倾角临界角 / 托里拆利 / 液面水平 / 体积守恒），前者测"世界行为"（支撑 / 碰撞 / 倾覆 / 休眠）；两者互不替代。
  - `ui-states`（**交互态可辨**）：无头截图 + 像素采样；25 % 缩放下选中 / 悬停 / 非法落点三态两两像素差 ≥ 0.5 %，阈值写入 `tests/ui/states.config.json`。只改透明度或自发光的实现在此失败。
  - `ui-cabinet`（**取用层几何**）：收起态拉手 `x + w = innerWidth`（≤ 1 px）、展开面板宽 320 ± 1 且 `x ≥ innerWidth/2 + 100`、卡片 140 × 120 ± 1、缩略图区 72 ± 1、常用架 ≤ 6 瓶且格心 ≥ 120 mm、拉手中心与柜体中心误差 ≤ 2 px。
  - `thumb-coverage`（**缩略图覆盖**）：每个试剂与器材都有缩略图条目、渲染尺寸 ≥ 72 px、颜色来自事实层（无色试剂 B − R ≤ 5）；出现"每个瓶子都有颜色"即判定兜底染色。
  - `no-dev-info`（**开发信息不上屏**）：扫描 DOM 可见文本与 HUD 常量，不得出现 `HTTP \d{3}`、`vessel-\d`、`reagent-\d`、`ruleset `、WS 原始状态；主视图无版权行，`#about` 内可见 LGPL-3.0 与逐项资产署名。
  - **落点与运行方式**（`docs/arch/gates.md` 与 `package.json` 同源）：
    - `pnpm validate:rigid` → `tests/bench-rigid/rigid.test.mjs`：**已接入 CI**（build job）。纯 `tsx`，无浏览器。
    - `pnpm validate:ui-catalog` → `tests/ui/cabinet.test.mjs`：**已接入 CI**（build job）。从 `content/rules/**` 装配真实目录，断言六字段检索、拼音首字母、`H2SO4`/`H₂SO₄` 等价、分组排序、收藏置顶。
    - `pnpm validate:ui` → `tests/ui/{coverage.mjs,states.mjs,pixels.mjs}` + `tests/bench-rigid/overlap.mjs`（`pixels.mjs` 在 25% 缩放下比对四态，阈值 `states.config.json`）：**浏览器门禁，已接入 CI `ui-validate` job**：安装 Playwright 1.58.1 + Chromium + Xvfb，起 gateway 与 vite 后跑全套；本地同样可跑（需 `xvfb-run`）。
    - 截图基线由 `tests/visual-baseline/capture-return.mjs`（39–46）与 `capture.mjs`（01–38）产出，`repro-check.mjs` 守可复现性。
- **起 gateway 的作业必须先构建协议包**：`@st/protocol` 的 `main` 指向 `dist/index.js`，而 `dist` 不入库；任何 `pnpm install` 后直接起 gateway/tsx 的作业（CI 或本地）都要先跑 `pnpm --filter @st/protocol build`，否则表现为 `ERR_MODULE_NOT_FOUND`、再被误读成「服务起不来」。全链路 e2e 另要求子进程日志落盘（`/tmp/st-e2e-logs/`），失败时打印尾部，不把 stdout/stderr 丢进 `DEVNULL`。
- **doc-hygiene 门禁能力边界**：该门禁只做**字面/结构级**检查（过程痕迹词、spec 状态单一、「状态：X」四态词、§5.1 现行实体 ↔ `schemas/` 对应、`AGENTS.md` 焦点不得指向已封存切片、`04` §10.1 引用的黄金截图必须存在）；**语义级矛盾**（目标冒充现状、跨文档状态语气不一致、承诺与实现脱节）不在其能力内，门禁绿 ≠ 文档语义自洽——后者靠 `03-DocDD-Process.md` 2.3 回写前查漏与人工审查守门。
