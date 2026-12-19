# spec-017 · 氧化还原电对世界模型

> **状态**：已完成（2026-12-19）。四问裁决已落盘，A–F 六段交付并实测；D 段四对 E° 已签核。
> 范式锚点：生成论 / 涌现主义（`AGENTS.md`、`01-Architecture.md` §一/§八）。仿真主体是**化学世界模型**，现象是涌现后果，不写死。

## 目标

以**电对（半反应 + 标准电极电势 E°）**为原语，建立电势驱动的 redox 世界模型：任意两电对相遇，由能斯特方程算条件电势、由电子守恒与质子收支自动配平，方向（谁氧化谁）与限度（反应到什么程度）从模型算出，而非逐反应写死；现象（褪色/变色）由求解出的物种浓度经既有 Beer–Lambert 管线派生。

## 裁决（四问，2026-12-19）

| 问题 | 裁决 | 落地 |
|---|---|---|
| 反应时间性 | **瞬时平衡**：Nernst 条件电势 + 电子/质子守恒直接求平衡转化量 | 删除 `teaching` 速率近似与前端每秒 redox 重解；`elapsed_s`/`fraction`/`reaction_time_s`/`redox_elapsed_s` 全链路退役；29 号时间轴截图删除（`D-017-13`） |
| 碘的数据缺口 | **物质数据可来自多个权威源，一个源缺就去其他源补**（不砍碘电对） | overlay `020-iodine-redox.dat` 只增不改补 `I(-1)`/`I(0)` 与 `2I⁻ = I₂ + 2e⁻`；谱表补 I₂ 记录；碘化物卡改显式 `I(-1)` |
| 首批 E° 与 pH 基准 | **全部签核**：Fe +0.771 V、MnO₄⁻/Mn²⁺ +1.507 V、I₂/I⁻ +0.535 V（pH 0）；脱氢抗坏血酸/抗坏血酸 E°′ +0.080 V（pH 7.0，2e⁻/2H⁺） | `content/electrochemistry/couples/*.json` 4 条 `signoff: signed`，reviewer `stellarisssa (user)`，date `2026-12-19` |
| 旧 017（滤饼/分层） | 顺延为 018 粗稿 | 见 `spec-018` |

## 契约（已发布）

### 1. `redox_couple`（`schemas/redox_couple.v1.schema.json`，`st.redox_couple.v1`）

线型：`ox_coeff·Ox + n_e·e⁻ + m_H·H⁺ → red_coeff·Red`（还原半反应写法）；E° 是在 `E0_ph_basis` 下的标准/形式电势（25 ℃）。

| 字段 | 说明 |
|---|---|
| `couple_id`、`oxidized_species`/`reduced_species` | 电对标识与物种 id（出口/面板/现象派生用） |
| `path` | `aqueous_network`（进 PHREEQC 元素账）或 `independent_organic`（独立电势路径，不进平衡网络） |
| `element`/`oxidized_element`/`reduced_element` | aqueous 必填：同元素且互异（如 `Fe` ↔ `Fe(3)`/`Fe(2)`）；independent 不得有元素键 |
| `oxidized_species_coeff`/`reduced_species_coeff`、`extent_element_mol` | 计量系数；每 mol 氧化剂半反应进度转移的元素摩尔（Fe 1、Mn 1、I₂ 2） |
| `n_electrons`、`n_protons`、`E0_V`、`E0_ph_basis` | 电子数、质子数、E°（−3..3 V）、pH 基准（酸性 0 / 有机形式电势 7） |
| `source` | `kind`/`ref`/`license`/`snapshot_date`/`sha256`（记录内容哈希，由 `tools/stamp-couples.py` 生成与校验） |
| `review`、`signoff`、`rule_revision`、`note`、`basis` | signed 必须带 `review{reviewer,date}`；independent 必填 `basis`（不建模项与代价） |

### 2. 能斯特纯函数（`packages/solver-worker/src/st_solver_worker/electrochem.py`）

`conditional_potential = E° − (RT·ln10/(nF))·log10(a_red^red_ct / a_ox^ox_ct) − (RT·ln10·m/(nF))·(pH − E0_ph_basis)`；25 ℃ 斜率 `RT·ln10/F = 0.05916 V`，活度下限 `1e-12`，ΔE 容差 `1e-4 V`。`extent_transfer` 按电子守恒 `ξ_ox·n_ox = ξ_red·n_red` 换算两电对元素增量；`protons_exchanged = ξ_red·m_red − ξ_ox·m_ox`（释放为正）；`solve_extent` 在 `[0, max_extent]` 二分求 `ΔE→0`（`equilibrium`/`depleted`/`none`）。

### 3. 求解（`solver.py::_redox_equilibrium`）

- 只读 `signoff == "signed"` 的电对；在场只看显式价态总量（aqueous）或独立有机还原态物料（`indep_state`），不信 PHREEQC 尾迹。
- 每种无序对保留 ΔE 较大取向；每个试探 ξ **真实重跑 engine** 取实测活度与最终 pH（`snap_cache` 去重，预算 `_REDOX_SOLVE_BUDGET=120`，超限降级）；`max_extent` 由两反应物可取量按电子守恒取小；`ΔE(max)>容差` 判耗尽（`oxidant_depleted`/`reductant_depleted`）。
- 按 `extent_transfer`/`protons_exchanged` 改总量与质子账；独立有机电对只在本次 solve 的 `indep_state` 内扣减还原态、生成氧化态，不改输入；最多 8 轮逐对推进。
- 求解出口 `solution_speciation.redox[]`：`oxidant_couple`/`reductant_couple`/`E_ox`/`E_red`/`delta_E`/`direction`（`oxidant_reduced`|`none`）/`limit`（`equilibrium`/`oxidant_depleted`/`reductant_depleted`/`none`）/`converted_mmol_per_L`/`protons_exchanged`。`direction: none` 含 |ΔE| 在容差内或净转化低于报告阈值。无 `rule_id`/`law`/`elapsed_s`/`fraction`/`teaching`。
- `reaction_rule` 删 `redox` 块与 `kinetics.teaching`/`basis`；`compound` 删 `reducing_equivalents_per_mol`；旧规则卡 `fe3_reduction_by_ascorbic_acid.json` 删除。类型再生成（`redox_couple.v1.d.ts` 等）通过 `@st/protocol` 导出 `REDOX_COUPLE_SCHEMA_VERSION` 与 `RedoxCouple`。

## 数据（已签核，2026-12-19）

| 电对 | 半反应（还原写法） | n / m | E°（V） | pH 基准 | 路径 | 权威源 |
|---|---|---|---|---|---|---|
| `Fe3+/Fe2+` | Fe³⁺ + e⁻ ⇌ Fe²⁺ | 1 / 0 | +0.771 | 0 | aqueous | CRC Handbook 97th · Standard Reduction Potentials（25 ℃，vs SHE） |
| `MnO4-/Mn2+` | MnO₄⁻ + 8H⁺ + 5e⁻ ⇌ Mn²⁺ + 4H₂O | 5 / 8 | +1.507 | 0 | aqueous | CRC Handbook 97th |
| `I2/I-` | I₂ + 2e⁻ ⇌ 2I⁻ | 2 / 0 | +0.535 | 0 | aqueous | CRC Handbook 97th |
| `dehydroascorbate/ascorbate` | 脱氢抗坏血酸 + 2H⁺ + 2e⁻ ⇌ 抗坏血酸 | 2 / 2 | +0.080（E°′） | 7.0 | independent_organic | Merck Index 15th（形式电势 vs SHE，25 ℃） |

**碘缺口补齐（只增不改）**：`content/db/overlay/minteq/020-iodine-redox.dat`（`overlay_version: 2026-12-19.1`）加 `I(-1) I-`、`I(0) I2` 与 `2 I- = I2 + 2 e-`（`log_k −18.086 = −2×0.535/0.05916`，无 ΔH）。`tools/build-database.py` 改为取所有 overlay 的 `overlay_version` 最大值 → `minteq.dat.snapshot.st-2026-12-19.1.dat`、`db_ver=96ca057e74e0d94d`；`tests/db-overlay` 通过（基线 7 组逐位不变、银氨 overlay 仍生效、条目 5 条不相交、sha/db_ver 可重算）。
**碘的视觉数据**：`content/optics/species_spectra.json` 增 I₂ 记录（`method: band_model`，`confidence: approximate`，460 nm / ε 750 / FWHM 90 nm，literature 卤素吸收表；`spectra_version 2026-12-19.1`，14 条哈希一致）；`tests/fixtures/optics/colour.json` 重生成；`tools/visual-resolve.py` 58 卡 0 不一致；`visual-audit/auto-verdicts.json` 重写。
**旧卡同步**：`potassium_iodide`（`I`→`I(-1)`，r2）、`lead_iodide`（`I`→`I(-1)`，r2）、`ascorbic_acid`（删 `reducing_equivalents_per_mol`、note 改独立电势路径，r2）。

## 验收（实测，`tests/redox/test.py` 全绿）

| # | 断言 | 实测结果 |
|---|---|---|
| 0 | 电对数据契约与签核 | 4 条通过 jsonschema、signed、source/ref/sha256、reviewer |
| 1 | Fe³⁺/Fe²⁺ 单独：E=E°、无反应、无质子交换 | E=0.771 V（±1e-12）；无 redox 记录；Fe²⁺ ≤1e-9；关电对对照组 pH 差 <1e-9 |
| 2 | Fe³⁺ + I⁻：ΔE°=+0.236 → Fe³⁺ 氧化 I⁻，方向由电势推出 | `direction=oxidant_reduced`，\|ΔE\|≤5e-4；ξ=33.14 mM，Fe²⁺ 33.05 mM、I₂ 16.52 mM、I⁻ 0.19 mM；换料序结果一致；电子守恒 ξ/2、ξ |
| 3 | MnO₄⁻ + Fe²⁺：紫褪色经 Beer–Lambert 派生；无写死规则 | A540 358.9→4.01，rgb [67,9,51]→[255,187,105]；MnO₄⁻ 耗尽、`limit=oxidant_depleted`、ξ=3.331 mM；反应规则文本无 MnO4/permanganate、无 `"redox"` |
| 4 | MnO₄⁻ 还原耗 8H⁺，pH 上升；关质子账断言红 | KMnO₄+KI：pH 6.98→10.86（Δ>1.0），ξ=0.1265 mM，protons=−1.012 mM ≈ −8ξ；I₂ 电子守恒 5ξ/2 |
| 5 | 出口无 `teaching`、无写死 redox 块 | 四体系出口 schema 合规、JSON 无 `teaching`；`solution_speciation.redox` 契约、`reaction_rule`/`Kinetics` 无 teaching；全库规则卡无 `teaching` |
| 6 | 抗坏血酸独立路径：供电子 + 质子，不进 PHREEQC 元素账 | 卡无 `element_composition`；couple `independent_organic` 无元素键；ξ=62.50 mM，protons +62.50 mM ≈ ξ；出口无含 C 物种；pH 1.86→1.31（低于单独 FeCl₃） |
| 7 | 无写死现象：银镜/斐林扫描可证伪 | 104 份文件 0 命中；注入假规则扫描 2/2 命中 |
| 8 | 黄金截图 56–58 真实链路 + 指纹锁 + 29 退役 | `capture-redox.mjs`：无 `setState`、走 `solveContainer`、无时间轴字段；56–58 入 `golden-sha256.json`（共 17 张，字节/哈希一致）；`29-redox-ascorbic.png` 已删 |

**黄金截图（2026-12-19 实拍，`tests/visual-baseline/capture-redox.mjs`，xvfb + SwiftShader）**：

- `56-permanganate-fade.png`：左 KMnO₄ 0.686 mM（A540 7.51，rgb [187,0,146]）vs 右 +FeCl₂ 耗尽 MnO₄⁻（ξ 0.686 mM，protons −5.49 mM，A 2.51，rgb [245,237,215]）。
- `57-iodine-brown.png`：左 KI 稀释液无色（无颜色指令）vs 右 FeCl₃+KI（I₂ 3.69 mM，A 29.7，rgb [247,132,45]）。
- `58-fe-redox.png`：左 FeCl₃ 稀释液（Fe³⁺ 18.45 mM，A 40.7，rgb [232,148,78]）vs 右 +抗坏血酸（Fe²⁺ 62.31 mM，ξ 62.50 mM，H⁺ +62.50 mM，A 0.19，rgb [238,243,244]）。
- 三张均由真实链路（`placeFromShelf` → `pourTo` 按体积 → `solveContainer`）产出；连拍有 1–2 px 级边缘抖动，`bitStable=false`，哈希以台账为准。

**其他门禁**：`validate:content`（112 文件含 redox_couple 4）、`validate:db-overlay`、`validate:optics`、`validate:spectra-hash`（14 条）、`validate:fixture`、`validate:golden`、`validate:visual`（58 卡 0 不一致）、`validate:complexity`、`validate:kinetics`（teaching 退役断言改 schema 拒绝）、`paradigm-redline`、`typecheck`、`docs:check`。

## 任务拆解（A–F 全部完成）

| 段 | 内容 | 复杂度 | 状态 |
|---|---|---|---|
| A | 契约：`redox_couple` schema + `redox[]` 出口重写 + 去 `reaction_rule.redox`/`teaching` + 类型再生成 | 中 | 完成 |
| B | 能斯特纯函数 + 方向/限度判定（`electrochem.py`） | 中 | 完成 |
| C | 电对平衡求解 + 质子收支 + 元素/独立有机账 + 预算降级 | 高 | 完成 |
| D | 四对电对签核（人工闸）+ 碘 overlay/光谱/旧卡同步 | 高 | 完成 |
| E | 有机独立路径接入 + 去 teaching/时间轴（前端、网关、旧规则卡） | 高 | 完成 |
| F | 验收 8 组断言 + 56–58 真实链路截图 + 指纹锁 + 文档回写 | 中 | 完成 |

## 风险与边界（现状）

1. **隐式 pe 仍关闭**：氧化态由数据给；PHREEQC 尾迹在出口按「无显式输入 = 零」阈值剔除（`D-015-06/12` 仍有效）。实测 FeCl₃ 单独 Fe²⁺=0。
2. **E° 基准**：跨 pH 基准不比较原始 E°；质子项按 `(pH − E0_ph_basis)` 归一化（`D-017-13`）。抗坏血酸 pH 7 之外为形式外推，不建模 pKa 4.17 解离/脱氢抗坏血酸水解（记录在 `basis`）。
3. **高吸收压缩**：A_max>4 后去饱和；0.02 M KMnO₄ 原液在 45 mm 光程 A≈216 会读成近灰黑——截图取 0.67 mM 才读出紫红（04 §5.3 口径）。
4. **未做**：银镜/斐林/醛类显色（登记为机制就绪后的涌现验收候选，`D-017-12`）；Cu/Zn 固液置换登记 019；完整电化学序列/腐蚀/电解属 M3。
5. **数值预算**：每个试探 ξ 重跑 engine，预算 120 次；超限走 `degraded`（reason 前缀 `redox budget:`），不静默。

## 档案

| 参考 | 用途 |
|---|---|
| `docs/01-Architecture.md` §一/§八 | 生成论 / 涌现主义范式红线、诚实计算 |
| `AGENTS.md` | 仿真哲学、开工五步、不许猜的六个时刻 |
| `docs/decisions/chemistry-kernel.md` | `D-015-06/12`（氧化态不猜）、`D-015-15/17`（出口元素决定/不反应判据）；`D-015-05/13` 的 teaching/写死 redox 部分已被取代 |
| `docs/decisions/electrochemistry.md` | `D-017-08~13`：电对原语、能斯特判向、质子收支、有机路径、现象涌现、瞬时平衡与跨基准归一化 |
| `docs/arch/entities.md` §5.1 | `redox_couple` 与 `solution_speciation.redox[]` 出口字段 |
| `docs/arch/database.md` | 基线 + overlay 扩展层、`overlay_version` 取 max、`db_ver` 缓存键 |
| `docs/04-Visual-Spec.md` | 颜色由物种谱派生、56–58 黄金截图口径、29 退役 |
| `docs/arch/stack.md` | 求解链、协议类型再生成与渲染架构 |
| `docs/arch/engineering.md` | gateway 透传边界与 HTTP 契约（去 `reaction_time_s`） |
| `docs/arch/overview.md` | 分层职责与「渲染层只认指令」解耦 |
| `docs/arch/gates.md` | 门禁清单、证据与可证伪自检口径 |
| `docs/decisions/solver.md` | 求解职责、确定性/缓存/降级出口 |
| `docs/decisions/optics.md` | 谱表契约、颜色推导与 fixture 对拍 |
| `docs/decisions/measurement.md` | 试剂规格与投料/称量口径（ascorbic_acid 等卡） |
| `docs/decisions/precipitation.md` | 化合物卡与固相/沉淀出口口径 |
| `schemas/redox_couple.v1.schema.json` | 电对契约 |
| `content/electrochemistry/couples/` | 四对已签核电对数据 |
| `content/db/overlay/minteq/020-iodine-redox.dat` | 碘电对 overlay |
| `content/optics/species_spectra.json` | I₂ 光谱记录 |
| `packages/solver-worker/src/st_solver_worker/electrochem.py` | 能斯特纯函数层 |
| `packages/solver-worker/src/st_solver_worker/solver.py` | `_redox_equilibrium` 瞬时平衡求解 |
| `tests/redox/test.py` | 验收断言（8 组） |
| `tests/visual-baseline/capture-redox.mjs` | 56–58 真实链路采集脚本 |
| `tests/visual-baseline/golden-sha256.json` | 黄金截图指纹锁（39–52、56–58） |

## 状态

**已完成（2026-12-19）**。A–F 全部交付：`redox_couple` 原语与 4 条签核数据、能斯特纯函数、电对瞬时平衡求解与质子收支、有机独立路径、teaching/时间轴全链路退役、碘 overlay 与光谱补齐、56–58 黄金截图入指纹锁、文档回写。`tests/redox` 8 组断言全绿；相关门禁见上。后续候选：银镜/斐林等机制就绪后的涌现验收；固液置换 019；完整电化学序列属 M3。
