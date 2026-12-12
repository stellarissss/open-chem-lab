> 本文件是 `01-Architecture.md` 的专题分册：**只在需要时读**。索引与路由见 `01-Architecture.md`，文档地图见 `docs/docmap.json`。
> 内容与 01 同源、口径未变；改动按 `03-DocDD-Process.md` 第六节分级。

# 验证原则与门禁清单

### 7.2 验证原则（敏捷轻量）

- **任务内按需验证、产品级门禁由 CI 统一守门**：单个任务收尾只跑与该任务相关的最小充分证据，不要求每个任务跑全套；质量由「诚实计算红线 + CI 强制门禁 + 用户随时可打断」保障，验证结果由测试产物与 git log 承载。
- **已接入 CI 的强制门禁**：构建（`build`/`typecheck`）、内容 schema 与护栏（`schema-validate`）、美术资产署名与存在性（`asset-attribution`：逐 SVG 署名、许可白名单、纯 path、器材卡 asset 路径闭合）、试剂架-事实层一致性（`content-consistency`：瓶装试剂有浓度>0、来源锚定、全部可玩）、**范式红线**（`paradigm-redline`：禁预设配比/按钮/时间轴/报告/硬编码药品架复活、禁写死升温/预计算温度轴）、**操作物理单测**（`bench-physics`：倾角倾倒临界角/托里拆利/液面水平/体积守恒 + 热演化牛顿冷却收敛/沸点-气压/蒸发守恒/温度入求解）、**调度单测**（`scheduler`：关注度单调/帧预算/稳态缓存命中与失效/事件唤醒）、物化幂等、`golden-cases`（**工程质量对拍**：黄金用例继续承担数值正确性回归，数值错误按常规 bug 修复，不再作为阻塞玩法的绝对红线）、证据自证（`evidence-check`）、台面快照（`bench-snapshot`：schema 合规、数值零加工、逐条来源回指、内容寻址幂等、三态如实）、**数据库扩展层**（`db-overlay`：条目不与基线冲突、合并库可加载、基线体系解逐位不变、每条带来源）、文档纯净（`doc-hygiene-check`）、依赖许可证（`license-scan`）、文档结构与合规红线、部署可达（`e2e`：008 新范式全链路 + WS 定向不串扰）、**视觉基线**（`visual-baseline`：黄金截图 + `04-Visual-Spec.md` §10.2 检查清单 + 帧时间预算；视觉切片无截图不得合并）。随切片继续接入：`lgpl-link-check`、`rule-lint`、`dual-platform`。**016 新接入**：`crystallization`（水合物计量、冷却收率 ±3%、σ<σ* 零成核、诱导期函数形式、引晶/刮壁旁路、生长质量-粒径同账、不一致熔化残盐量）、`nucleation`（`tools/derive-nucleation.py --check`：γ 与 σ* 由既有溶解度+密度复算，存档值不得漂移）。
- **结晶可信链的两道门禁**：`crystallization`（数值与函数形式）与 `nucleation`（γ 复算）；内容层另有「有溶解度曲线的固体必须有 `nucleation.gamma_mJ_m2` 且 `level ∈ {measured, derived}`」的覆盖率护栏，以及「`sigma_star ≤ sigma_star_homogeneous`」的阈值不得放宽检查。
- **颜色可信链的三道门禁**：`flame-hash`（`tools/stamp-flame-lines.py --check`：焰色表逐元素内容指纹一致，原子线强度与 Boltzmann 复算一致）、`colour-fixture`（`tools/gen-colour-fixture.py --check`：`tests/fixtures/optics/colour.json` 与独立生成器一致；运行时对拍容差 `xyz_rel 2e-3` / `xy_abs 2e-3`）、`capability-ledger`（`tools/capability-check.py`：能力零丢失——implemented 的每条落点真实存在、scheduled 有下一步、excluded 有理由，C-01/C-02/C-03 三项颜色能力域必须 implemented）。
- **证据自证**：凡验收声称用某工具独立对拍，须在代码中真实调用、运行时打印版本与调用指纹、CI 校验一致；黄金用例期望标注来源（独立对拍/权威源快照/解析式）并锚定权威源哈希；关键量纲不变量（体积无关性、浓度十倍 pH 降一）固化为断言（流程见 `03-DocDD-Process.md` 第四节）。
- **起 gateway 的作业必须先构建协议包**：`@st/protocol` 的 `main` 指向 `dist/index.js`，而 `dist` 不入库；任何 `pnpm install` 后直接起 gateway/tsx 的作业（CI 或本地）都要先跑 `pnpm --filter @st/protocol build`，否则表现为 `ERR_MODULE_NOT_FOUND`、再被误读成「服务起不来」。全链路 e2e 另要求子进程日志落盘（`/tmp/st-e2e-logs/`），失败时打印尾部，不把 stdout/stderr 丢进 `DEVNULL`。
- **doc-hygiene 门禁能力边界**：该门禁只做**字面/结构级**检查（过程痕迹词、spec 状态单一、「状态：X」四态词、§5.1 现行实体 ↔ `schemas/` 对应、`AGENTS.md` 焦点不得指向已封存切片、`04` §10.1 引用的黄金截图必须存在）；**语义级矛盾**（目标冒充现状、跨文档状态语气不一致、承诺与实现脱节）不在其能力内，门禁绿 ≠ 文档语义自洽——后者靠 `03-DocDD-Process.md` 2.3 回写前查漏与人工审查守门。
