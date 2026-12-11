# 物质批量入库（material intake）

> 适用：批量新增化合物卡（spec-015 阶段 G）。单个物质的手工动作见 [`visual-data.md`](visual-data.md) §五；本文只管「一次 20 个以上」时如何不降标准。
> 工具：`tools/batch-intake.py`。红线不变：**每个入库物种仍须权威源锚定 + 人工签核，AI 只做对拍与加速**。

## 一、五段流水线

```
plan → fetch → facts → extract → crosscheck → golden → report → promote
 准入    抓取    回填     抽取       对拍        黄金     签核      上架
```

| 段 | 命令 | 产物 | 绿的条件 |
|---|---|---|---|
| 准入 | `plan` | 终端报告 | 20/20 项字段齐、来源齐、元素/电荷/摩尔质量自洽 |
| 抓取 | `fetch` | `raw/<id>.json`（PubChem 快照，可离线复算） | 每个候选命中 CID，分子式一致 |
| 回填 | `facts` | 候选表里的 CAS / M / GHS | 只填空值，不覆盖人工叙述；抽错记录直接红 |
| 抽取 | `extract` | `cards/<id>.json` 草稿卡（`review.status=pending`） | 每张卡过 `compound.v1` |
| 对拍 | `crosscheck` | `crosscheck/<id>.json` | 独立复算全绿（见 §三） |
| 黄金 | `golden` | `golden.json` | 每条用例按独立推导的期望值通过（见 §四） |
| 签核 | `report` | `signoff.json` + `manifest.json`（逐文件 sha256） | 对拍全绿、用例全绿、覆盖无缺口 |
| 上架 | `promote` | `content/rules/**/compounds/<id>.json` | 全部 `decision=approved` 才放行 |

草稿卡留在 `content/proposals/<batch>/`，**不物化进 ruleset**；`promote` 是唯一写 `content/rules` 的出口。因此「入库即可玩」的 schema 约束（`playable: true`）与「尚未签核」并不矛盾：未签核由 `review.status` 表达。

## 二、准入判据（`plan` 实际检查的项）

1. **必填字段**：`compound_id / names / formula / phase / element_composition / purpose / evidence`；液体加 `reagent_solution`，固体加 `phase_name / phase_composition / solubility / solid_color / d50_mm`。
2. **来源齐备**：`evidence` 的 `molar_mass / cas / element_composition / safety` 四组都要有 `ref`——回答不了「从哪来」的卡不进池。
3. **元素存在**：元素必须在基线库 `SOLUTION_MASTER_SPECIES` 里（缺元素走 overlay，D-015-12）。
4. **价态显式且真实**：多价态元素必须写 `Fe(3)` 而非裸名；**显式价态必须是基线库真有的主物种**。PHREEQC 对未知元素键静默丢弃（实测 `Pb(2)` 让 Pb 总量变 0、沉淀「假成功」），这一条必须拦在入库前，不能等求解器给空结果。
5. **计量与分子式一致**：`element_composition` 的重元素集合 = 分子式重元素集合（O/H 由水提供，不列）。
6. **电中性**：Σ 电荷 = 0。价态来源优先级：卡上显式价态 → 基线库主物种电荷（`K+` → +1、`SO4-2` → −2）→ O/H 固定值；都没有就报「无法验证」，不猜。
7. **摩尔质量自洽**：声明值 vs 分子式×IUPAC 原子量，容差 0.5%。

## 三、对拍（`crosscheck`）的原则

对拍**不复述**抽取结果，而是用另一条路径重算：

| 项 | 独立来源 |
|---|---|
| 摩尔质量 | 分子式 × `thermal.json` 原子量表（29 元素，CIAAW） |
| CAS | PubChem PUG-View `CAS` 字段（主记录自述）；`xrefs/RN` 只作交叉，**不能取首项**——里面混着相关物质的号（实测 KI 首项是 18-冠-6） |
| 电中性 | 基线库主物种电荷，不用「常识价态」 |
| 固体相 | 相名在基线 `PHASES` 段存在、`log_k` 逐字一致、`phase_composition` 与卡一致 |
| 视觉 | 复用 `tools/visual-resolve.py` 的判定树，declared vs expected 必须同结论 |

水合物常有「主记录无 GHS / 无视色 / 无溶解度」的情况：缺就是缺，不编；确需安全信息时用 `safety_from` 指到同一物质的另一条权威记录，并在 `hazard_notes` 写明出处与理由（**不得默默换成别的物质**）。

## 四、黄金用例（`golden`）

- 用例写在批次候选表的 `golden_cases`，每条含 `setup / solve_input / expect / rule`。
- **期望值必须来自独立化学推导**：限量试剂计量、Ksp、弱酸弱碱公式。抄求解器输出等于把 bug 固化成基线。
- 溶解度显著的体系用 `min_mol/max_mol` 区间（如无定形 FeS 约 85% 析出），`rule` 里说明为什么不是定值。
- 固相卡必须被至少一条用例断言到；纯显色试剂（KMnO₄、K₂Cr₂O₇）在候选表写 `golden_exempt` 及理由（验收走 `tests/optics` 与 `04` §十 截图），`report` 与 `promote` 都认这条豁免。
- 草稿卡注入内存 ruleset 实跑，不依赖 `content/rules` 已经上架。

## 五、签核与上架

- `signoff.json` 的 `decision` **只能由人填写**：`approved / rejected / deferred`；`promote` 要求全 `approved` 且对拍全绿、用例全绿、覆盖无缺口。
- `manifest.json` 记录基线 `.dat` 与每张卡、每份对拍记录的 `sha256`，批次可追溯。
- 上架后按顺序跑：`python3 tools/materialize-rules.py` → `python3 tests/schema-validate/validate.py` → `python3 tools/visual-resolve.py` → `python3 tests/content-consistency/check.py`。

## 六、已知边界（不装作已解决）

- **气体只从固相溶解记账**：`dissolution_gas` 走「杯底固相减少 → 产气」通道（碳酸盐遇酸放 CO₂）；溶液内物种逸出（NH₃、CO₂ 从液相冒出）未建模，相关用例只锁 pH/计量，并在 `rule` 里注明。
- **相库缺相**：主库没有 NiS，Ni²⁺ + S²⁻ 会走 Ni(OH)₂；PbS 需乙酸铅路线（本批用 FeS 替代）。缺相要在下一批以 overlay 补，不能用「近似相」冒充。
- **两性氢氧化物**：Zn(OH)₂ 在 1 M NaOH 过量时全溶（已入黄金用例）；0.5 M 过量仍留部分固相——这是相平衡的真实结果，不是缺陷，但用例只锁「强过量 → 无固相」。
- **氧化性阴离子**：硝酸根在平衡模型里会氧化 S(−2)（实测 Cu(NO₃)₂ + Na₂S 生成 SO₄²⁻，CuS 做不出来）。选试剂时优先无氧化性阴离子（氯化物/硫酸盐），并在候选表 `source` 里写明理由。
- **官方 CAS API** 需授权；主 CAS 走 PubChem PUG-View。PUG-View 偶发 404（限流），抓取失败要重试而不是写空值。
