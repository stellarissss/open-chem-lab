# spec-014 · 沉淀与固液分离

## 目标

让溶液里的离子**变成看得见的固体**：过饱和就析出、析出就浑浊、静置会沉降、过滤能截留、加酸能再溶。

013 把「液体」画对了，011 把「装置」做真了；但到今天为止，台面上的一切化学仍然只发生在**一相**里——溶液只会变色、变浊一点、冒泡。真实实验室里最能一眼分辨「反应没反应」的，从来是**固相的出现与消失**。014 之后，杯子里的东西会有沉积、有上清液、有滤饼，倒进去的两种清液会变成一杯牛奶样的浑浊，再滤出一瓶清水。

## 范围

**做**：

- **事实层扩张（5 试剂 + 5 固相）**：硝酸银、氯化钡、硫酸钠、氯化铁、氯化钙五种试剂（铜体系复用已有五水硫酸铜，碱复用已有 NaOH，氯化钠与碳酸钠已在库）；氯化银、硫酸钡、氢氧化铜、氢氧化铁（无定形）、碳酸钙五个固相（`properties.phase = "solid"`，带 log K / 颜色 / 晶体密度 / 粒径 d50，全部来源锚定）。
- **数据库扩展层（Overlay）机制**：以权威 `.dat` 快照为**只读基线**，缺失的元素/物种/相写入 `content/db/overlay/*.dat`，构建期按 PHREEQC 段边界合并为运行库，并产出 manifest（baseline/overlay 的 sha256、条目清单、冲突结论）。**既有黄金用例继续锚定原始基线**：同一体系在「基线」与「基线+扩展」下解必须逐位相同，由 `tests/db-overlay` 守门。本片首批 overlay 条目为无定形 `Fe(OH)3(a)`（主库只有晶态 `Fe(OH)3`，而新鲜沉淀就是无定形的）。
- **求解器析出**：`phreeqc` 的 `EQUILIBRIUM_PHASES`（相量给 0 = 只析出不回溶），把过饱和的离子按真实平衡移出液相；出口新增 `precipitates[]`（相 id、析出摩尔、饱和指数 SI），既有 `solved` 字段不变（纯加法）。相名与物质卡的映射进事实层（如 `Cerargyrite` ↔ AgCl），不在代码里写死。
- **协议**：`solution_speciation` 增 `precipitates`；现象仍走 `st.phenomenon.v1` 既有的 `precipitate` / `phase_separation` 两类（不升版本）。
- **表现（台面容器本体）**：浑浊度随固相体积分数上升；静置后出现**沉降层**（休止角堆，颜色取自固相卡）；上清液逐渐变清（时间常数由 Stokes 沉降速度给）；溶液颜色与固相颜色分开算——蓝色溶液里漂着蓝絮，不该糊成一块。
- **过滤接线**：011 的滤纸/滤饼/Ruth 方程全部就绪，014 把「滤饼」从"质量"变成"颜色的层"：截留率仍用 `retentionFraction(d50, 孔径)`，滤饼厚度与颜色由真实固相给。
- **再溶解链**：沉淀遇酸按平衡溶解（碳酸钙 + 盐酸 → 澄清 + CO₂ 气泡）；加水稀释导致的溶解同样走求解器，不写特例。
- **验收物**：黄金用例 5 条（银/钡/铜/铁/钙体系数值）、黄金截图 2 张（浑浊与沉降、滤饼）、`db-overlay` 门禁 1 套。

**不做**（以下四条属**化学上不需要**，不是"暂时做不了"；凡属后者一律进「待开发项」，不得写成"不做"）：

- 胶体的丁达尔散射与布朗运动（留 M3 现象深化）。
- 共沉淀、固溶体、混晶（真实但需要固溶体模型，另开）。
- 絮凝剂、搅拌对絮体尺寸的影响（只做「静置会沉降」这一条可学习因果）。
- 沉淀的电荷/表面吸附（PHREEQC 的 surface 模型不进本片）。

**待开发项**（本片不做完，但**必须留路径**，不得从路线中删除。注：AgCl 曾疑似"缺数据"，实测主库自带 `Cerargyrite` 相，故进「做」而不在此表；overlay 机制同样进「做」，它是补齐工具本身）：

| 项 | 为什么现在不做 | 补齐路径 | 代价 |
|---|---|---|---|
| 结晶水合物相变、晶型转变（文石/方解石之争） | 需要固相转变动力学，与本片「析出即终态」的口径冲突 | 相转变规则卡 + Cantera/PHREEQC `KINETICS`；先用稳定相、后加亚稳相 | 中：要新增动力学通道，且现象层要表达「同色不同晶形」 |
| `AgCl` 的光敏分解（2AgCl → 2Ag + Cl₂） | 光化学需光照模型，当前无辐照场 | 事实层 `reaction_rule` + 光照强度作为条件量；先做定性变色（白 → 灰紫） | 小-中：现象层只需一条变色通道，但「光」目前不是求解输入 |
| 铝体系（Gibbsite / 两性氢氧化铝） | 与本片五个体系无耦合，单独开一条线更省 | `Gibbsite` 主库自带，接 `EQUILIBRIUM_PHASES` 即可；难点在两性溶解的酸/碱两侧判据 | 小：一条相 + 两向 pH 判据 |

## 验收标准

1. **计量与平衡**：`AgNO₃ + NaCl` 析出 AgCl，上清液 `[Ag⁺]·[Cl⁻]` 与 Ksp（10⁻⁹·⁷⁵）的相对误差 ≤ 5%，析出后 SI 落在 0 ± 0.05；`BaCl₂ + Na₂SO₄`（BaSO₄）、`CuSO₄ + NaOH`（Cu(OH)₂）、`FeCl₃ + NaOH`（Fe(OH)₃ 无定形）、`CaCl₂ + Na₂CO₃`（CaCO₃）同判据。
2. **酸碱行为**：AgCl 与 BaSO₄ 沉淀在 1 mol/L HCl 中质量保持 ≥ 99%（不溶），CaCO₃ 沉淀在过量 HCl 中全溶且 CO₂ 摩尔数 = 溶解摩尔数（1:1，误差 ≤ 2%）；Fe(OH)₃ / Cu(OH)₂ 在过量强酸中全溶（碱式沉淀的可逆性）。
3. **浑浊与沉降**：浑浊度随固相体积分数单调；静置后 30 s 内出现可见沉降层，上清液透光率回升；沉降层颜色 = 固相卡颜色（不是溶液色）。
4. **过滤**：d50 > 滤纸孔径的沉淀截留率 ≥ 95%，滤饼颜色可辨、厚度随截留质量增长；滤液清澈度高于原浑浊液（不是「绝对清澈」）。
5. **无源不画**：沉淀视觉必须有 `trigger`（SI 或 `precipitated_mol`）做源，空体系/未过饱和不得出现任何固相视觉（诚实计算红线）。
6. **数据库扩展层**：合并库可被引擎加载且无告警；overlay 条目与基线条目集合不相交；**同一体系在基线与「基线+扩展」下解逐位相同**（pH、主要物种摩尔、析出相量三项全等）；`manifest.json` 的 baseline/overlay sha256 与实际文件一致；`db_ver` 进入求解缓存键。
7. **门禁与证据**：`schema-validate` / `validate:physics` / `db-overlay` / `golden-cases` / `paradigm-redline` / `license-scan` 全绿；黄金截图 ≥ 2 张入库 `tests/visual-baseline/`；`01` §5.3 与 `04` 视觉规格同步回写。

## 技术要点

- **求解器**（`packages/solver-worker/src/st_solver_worker/solver.py`）：在 SOLUTION 组装处追加 `EQUILIBRIUM_PHASES`，只列**本体系候选相**（不是全库），相量给 `0`——PHREEQC 语义是「不能溶解、过饱和则析出」，正好是「沉淀只进不出」；再 `SAVE EQUILIBRIUM_PHASES`，用 `get_equilibrium_phase_components_moles()` 读回析出摩尔。已实测（主库 `minteq.dat.snapshot`）：
  - `Barite`：10 mmol Ba + 10 mmol SO₄ → 9.9817 mmol 析出，残液 Ba 1.83×10⁻⁵ mol/kgw，pH 6.9937；
  - `Cerargyrite`（= AgCl）：10 mmol Ag + 20 mmol Cl → 9.9993 mmol 析出，pH 6.9959；
  - `Cu(OH)2`、`Calcite` 主库自带；无定形 `Fe(OH)3(a)` 主库**没有**（只有晶态 `Fe(OH)3`），由 overlay 补，实测 10 mmol Fe(III) → 9.99998 mmol 析出，pH 7.0253。
  - **相名 ↔ 物质卡映射进事实层**：PHREEQC 用的是矿物相名（`Cerargyrite` 而非 `AgCl`、`Barite` 而非 `BaSO4`），映射写在固相卡上（`properties.phase_name`），代码只按卡取用——把矿物名硬编码进求解器等于把化学事实埋进代码。
- **数据库扩展层**（`content/db/overlay/*.dat` + `tools/build-database.py` + `tests/db-overlay`）：机制见 `01` §4「数据库基线与扩展层」。三条实现约束：① 合并必须在 `END` **之前**按段关键字插入（实测追加到文件末尾会被静默忽略，报 `Phase not found in database`）；② 条目集合与基线求交，非空即失败（只增不改）；③ 构建产物落 `content/db/materialized/` 并写 manifest，`db_ver` 进求解缓存键与 `solver_version` 出口。**基线体系解逐位不变**是这条机制的验收本质：它证明「扩了库」不等于「改了化学」。
  - **碱度不用另建模**：`naoh` 在求解器里只进 `Na`（强碱的 OH⁻ 由电中性条件自动给出）。加了 `EQUILIBRIUM_PHASES` 之后，Cu²⁺ 被沉淀带走时释放的 H⁺ 会**自动**吃掉碱度、把 pH 拉回 Ksp 决定的水平——这就是真实实验里「加碱先起絮、再多加才显著变碱」的由来，不需要写特例。
- **固相卡片**：沿用 `compound.v1`，`properties.phase = "solid"` + `phase_name`（PHREEQC 相名，如 `Cerargyrite`）+ log K（或 `ksp`）+ `presentation.solid_color` + `crystal_density_g_ml` + `d50_um`；与 `apparatus` 无关、不进器材柜，但要在物种面板里能被看见。
- **表现**：`scene/vessel.ts` 已有 `turbidity` 通道与 `attenuationDistance`；沉降层复用 `benchPhysics.solidHeap`（休止角）；上清液清亮的时间常数用 Stokes 沉降速度 `v = g·d²·Δρ / 18μ`（d 取 d50，Δρ 取固相密度 − 溶液密度），**不写死秒数**。
- **过滤**：`devicePhysics.retentionFraction(d50, pore_um)` 与 `filter.cake_g` 已存在，只需把 `precipitates` 的摩尔换成质量喂进去，并把滤饼颜色接到固相卡。
- **现象派生**（`phenomena.py`）：新增 `precipitate` 派生函数，输入 `precipitates[]` + 固相卡，输出强度 = 固相体积分数（归一化），`physics` 带相 id 与 SI；`trigger.observable = "saturation_index"`。
- **不新增引擎**：全部平衡由 PHREEQC 解，前端不做「Ksp 手算沉淀」——那会变成第二条真理源。**与 010 的分工**：易溶盐的饱和上限仍按 `C_s(T)` 溶解度曲线判（NaCl/CuSO₄ 类，饱和区 I 常 > 0.5），本片的难溶相（AgCl/BaSO₄ 10⁻¹⁰ 量级）由相平衡判；两者判据不同、不互相替代（辨析见 `01` §5.3）。

## 任务拆解

1. **数据库扩展层机制**：`content/db/overlay/` 目录与首批条目（无定形 `Fe(OH)3(a)`）；`tools/build-database.py` 按段边界合并（含 `END` 前插入、条目冲突检测、manifest/sha256）；`tests/db-overlay` 三条断言（可加载、不冲突、基线体系逐位不变）；`solver.py` 指向合并库并把 `db_ver` 带进出口与缓存键。
2. 事实层：5 试剂 + 5 固相卡（含 `phase_name`、log K、颜色、密度、d50），`schema-validate` 通过。
3. 求解器：`EQUILIBRIUM_PHASES` 组装 + `precipitates[]` 出口；黄金用例 5 条对拍（Ag/Ba/Cu/Fe/Ca）。
4. 协议与网关：`solution_speciation.precipitates` 透传（gateway 不改数）。
5. 现象派生：`precipitate` / `phase_separation` 指令 + `trigger`。
6. 表现：浑浊、沉降层、上清液清亮、固相色与溶液色分离。
7. 过滤接线：截留 → 滤饼质量/颜色/厚度；滤液清澈度作对比读数。
8. 再溶解链：酸溶碳酸钙（气泡 + 澄清）、酸溶氢氧化铁/氢氧化铜、水稀释溶沉淀。
9. 证据与回写：黄金截图 2 张、`01` §5.3、`04` §四/§五、`02` 路线图；「待开发项」三条按实际推进情况更新（完成即删、未动即留）。

## 状态

**粗稿**（方向与边界已定；求解与扩展层口径均已实测：`EQUILIBRIUM_PHASES` 相量 0 + `SAVE` 可读回析出量，AgCl/BaSO₄/Cu(OH)₂ 主库直用、无定形 Fe(OH)₃ 走 overlay；基线体系在「基线+扩展」下解逐位不变）。
