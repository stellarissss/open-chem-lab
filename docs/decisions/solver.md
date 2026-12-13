> 本文件是 `01-Architecture.md` 的专题分册：**只在需要时读**。索引与路由见 `01-Architecture.md`，文档地图见 `docs/docmap.json`。
> 内容与 01 同源、口径未变；改动按 `03-DocDD-Process.md` 第六节分级。

# 决策 · 求解口径（基础）（D-003-xx）

> 一条一个决定，**只追加不改写**：口径变了就新增一条并注明取代关系，旧条目标「已被取代」。
> 引用格式 `D-003-01`；每个 ID 都被 `pnpm docs:check` 校验存在性。

<a id="D-003-01"></a>
### D-003-01 水为溶剂特例（化学与物理层统一）

水（`water`）在事实层是溶剂型物质，不贡献溶质元素、只贡献体积/质量参与归一：加水稀释使溶质浓度按总体积下降、pH 按强度量变化（0.1 M HCl 稀释一倍 pH 1.08→1.37），固化为黄金用例。纯水（无溶质）走 PHREEQC 原生 `SOLUTION -temp` 路径求中性点——`add_solution_simple({})` 空组成路径恒返回 pH 7.0，在 25°C 外是科学错误（100°C 中性点应约 6.02）；权威 `.dat` 水解离带 `delta_h 13.345 kcal`，原生路径实测与 IAPWS 中性点序列吻合（0°C 7.45 / 25°C 7.00 / 100°C 6.02），固化为三端点黄金用例。试剂架瓶装试剂（事实层 `reagent_solution`）必须全部可玩、浓度>0、来源锚定，由 `tests/content-consistency` 门禁锁定。

<a id="D-003-02"></a>
### D-003-02 体积归一（pH 是强度量）

溶液 pH 只取决于浓度（总物质的量 ÷ 总体积），与绝对体积无关。求解按各物质体积折算实际摩尔数后归一到 phreeqpython 的固定 1 kg 水基准；缺此归一会把「0.1 M × 2 L」错算成 0.2 M。固化为不变量断言（体积无关性、浓度十倍 pH 降一）。

<a id="D-003-03"></a>
### D-003-03 指示剂为痕量探针

指示剂（酚酞/甲基橙）是被动探针，不参与稀区平衡求解（权威源 `.dat` 未定义其平衡）；求解输出 `indicators` 记录实际加入的指示剂，现象层只对其派生变色——倒什么看什么，且不以伪元素破坏求解收敛。变色按 Henderson–Hasselbalch 随 pH 连续混色，不设阈值跳变。

<a id="D-003-04"></a>
### D-003-04 热效应按混合总质量

绝热温升 `ΔT = Q /(m_total · cp)` 按混合后总质量折算（固定 1000 g 会把 1 L+1 L 的温升高估一倍）。

<a id="D-003-05"></a>
### D-003-05 浓硫酸稀释与飞溅分层

稀释焓 ΔH = -95.28 kJ/mol（液相生成焓差 `-909.27 - (-813.99)`，工程通用值 -95 交叉印证），签核入 `sulfuric_acid_dilution` 规则。**事实层**：ΔH 是状态函数、与加入方向无关，故浓硫酸入水与水入浓酸的整体温升相同；**安全层**：飞溅由可观测的加入顺序派生——水入浓酸时水密度小浮于酸面、界面薄层闪沸裹挟酸液飞溅，酸入水时酸沉底、热量分散不飞溅；飞溅强度是表现层近似，不进化学事实层。浓硫酸属浓区体系，不进稀区平衡求解，长线由 `pitzer.dat` 承担。

<a id="D-003-06"></a>
### D-003-06 活度域出口

稀区（I < 0.5 mol/L）用 Davies/延展 Debye–Hückel 给出定量解；越界或不收敛走 `outcome: degraded` 附置信度；覆盖范围外走 `no_significant_change`（合法结论）。浓区数值由长线 `pitzer.dat` 承担。

<a id="D-003-07"></a>
### D-003-07 实例复用 + 读数快照（内存与正确性双约束）

`PhreeqPython` 在求解进程内**单实例复用**（每实例重载 minteq.dat，实测 200 次调用常驻内存 49 MB → 673 MB，加热数分钟后 OOM 表现为「实验室失联」），每次求解前 `DELETE; -all` 清场、`RLock` 串行（IPhreeqc 非线程安全）。**代价是 `Solution` 是活引用**——只持实例 + 溶液编号，`pH`/`I`/`molality`/`species` 全是 property、每次访问回当前状态现读；清场后编号又从 1 开始，故第二次求解会覆写同一编号的读数，先取到的对象会「跟着变」（实测 1°C 与 99°C 两次调用返回同一 pH）。因此**读数必须在锁内取完、只把 float 带出**，对外返回 `SolutionSnapshot` 而非 `Solution`（`solve_pure_water` 已按此固化，纯水温度依赖断言即该缺陷的回归测试）。

<a id="D-003-08"></a>
### D-003-08 事实层路径只有单一口径（禁止 parents[N]）

求解器要读的所有事实层都在仓库根的 `content/` 下，但「仓库根在哪」随打包方式变化：本地是 `packages/solver-worker/src/st_solver_worker/` 上溯四层，容器是 `/app/src/st_solver_worker/` 上溯两层。历史上 `constants.py` / `colorimetry.py` 各自写死 `parents[4]`、只有 `solver.py` 认 `ST_REPO_ROOT`——本地全绿，`docker compose up` 起服时 `constants.py:19` 直接 `IndexError: 4`，整个求解器启动即崩（2026-12-13 玩家测评 P0-1）。

现行口径：只有 `paths.repo_root()` 能回答这个问题——`ST_REPO_ROOT` 优先；否则从本文件上溯，**按事实层标记文件**（`content/rules/neutralization/physics/thermal.json`）认定根，不数层数；都找不到抛 `RuntimeError` 并打印已搜索路径，不许带着猜的路径继续跑。门禁 `tests/solver-paths/test_paths.py` 在两种布局下各 import 一次，并静态禁止其它模块出现 `parents[` 或自行读环境变量。
