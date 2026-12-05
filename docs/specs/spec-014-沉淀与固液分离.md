# spec-014 · 沉淀与固液分离

## 目标

让溶液里的离子**变成看得见的固体**：过饱和就析出、析出就浑浊、静置会沉降、过滤能截留、加酸能再溶。

013 把「液体」画对了，011 把「装置」做真了；但到今天为止，台面上的一切化学仍然只发生在**一相**里——溶液只会变色、变浊一点、冒泡。真实实验室里最能一眼分辨「反应没反应」的，从来是**固相的出现与消失**。014 之后，杯子里的东西会有沉积、有上清液、有滤饼，倒进去的两种清液会变成一杯牛奶样的浑浊，再滤出一瓶清水。

## 范围

**做**：

- **事实层扩张（4 试剂 + 4 固相）**：氯化钡、氯化铁、氯化钙、硫酸钠四种试剂；硫酸钡、氢氧化铜、氢氧化铁、碳酸钙四个固相（`phase: solid`，带 log K / 颜色 / 晶体密度 / 粒径 d50，全部来源锚定）。铝体系（Gibbsite）作为可选第五相，视收尾余量决定。
- **求解器析出**：`phreeqc` 的 `EQUILIBRIUM_PHASES`（相量给 0 = 只析出不回溶），把过饱和的离子按真实平衡移出液相；出口新增 `precipitates[]`（相 id、析出摩尔、饱和指数 SI），既有 `solved` 字段不变（纯加法）。
- **协议**：`solution_speciation` 增 `precipitates`；现象仍走 `st.phenomenon.v1` 既有的 `precipitate` / `phase_separation` 两类（不升版本）。
- **表现（台面容器本体）**：浑浊度随固相体积分数上升；静置后出现**沉降层**（休止角堆，颜色取自固相卡）；上清液逐渐变清（时间常数由 Stokes 沉降速度给）；溶液颜色与固相颜色分开算——蓝色溶液里漂着蓝絮，不该糊成一块。
- **过滤接线**：011 的滤纸/滤饼/Ruth 方程全部就绪，014 把「滤饼」从"质量"变成"颜色的层"：截留率仍用 `retentionFraction(d50, 孔径)`，滤饼厚度与颜色由真实固相给。
- **再溶解链**：沉淀遇酸按平衡溶解（碳酸钙 + 盐酸 → 澄清 + CO₂ 气泡）；加水稀释导致的溶解同样走求解器，不写特例。
- **验收物**：黄金用例 3 条（银/钡/铜体系数值）、黄金截图 2 张（浑浊与沉降、滤饼）。

**不做**：

- 胶体的丁达尔散射与布朗运动（留 M3 现象深化）。
- 共沉淀、固溶体、混晶（真实但需要固溶体模型，另开）。
- 絮凝剂、搅拌对絮体尺寸的影响（只做「静置会沉降」这一条可学习因果）。
- 结晶水合物相变、晶型转变（文石/方解石之争不进沙盒）。
- 沉淀的电荷/表面吸附（PHREEQC 的 surface 模型不进本片）。

## 验收标准

1. **计量与平衡**：`BaCl₂ + Na₂SO₄` 析出 BaSO₄，上清液 `[Ba²⁺]·[SO₄²⁻]` 与 Ksp（10⁻⁹·⁹⁷）的相对误差 ≤ 5%；析出后 SI 落在 0 ± 0.05；`CuSO₄ + NaOH`（Cu(OH)₂）、`FeCl₃ + NaOH`（Fe(OH)₃）同判据。
2. **酸碱行为**：BaSO₄ 沉淀在 1 mol/L HCl 中质量保持 ≥ 99%（不溶），CaCO₃ 沉淀在过量 HCl 中全溶且 CO₂ 摩尔数 = 溶解摩尔数（1:1，误差 ≤ 2%）。
3. **浑浊与沉降**：浑浊度随固相体积分数单调；静置后 30 s 内出现可见沉降层，上清液透光率回升；沉降层颜色 = 固相卡颜色（不是溶液色）。
4. **过滤**：d50 > 滤纸孔径的沉淀截留率 ≥ 95%，滤饼颜色可辨、厚度随截留质量增长；滤液清澈度高于原浑浊液（不是「绝对清澈」）。
5. **无源不画**：沉淀视觉必须有 `trigger`（SI 或 `precipitated_mol`）做源，空体系/未过饱和不得出现任何固相视觉（诚实计算红线）。
6. **门禁与证据**：`schema-validate` / `validate:physics` / `golden-cases` / `paradigm-redline` / `license-scan` 全绿；黄金截图 ≥ 2 张入库 `tests/visual-baseline/`；`01` §5.3 与 `04` 视觉规格同步回写。

## 技术要点

- **求解器**（`packages/solver-worker/src/st_solver_worker/solver.py`）：在 SOLUTION 组装处追加 `EQUILIBRIUM_PHASES`，只列**本体系候选相**（不是全库），相量给 `0`——PHREEQC 语义是「不能溶解、过饱和则析出」，正好是「沉淀只进不出」；再 `SAVE EQUILIBRIUM_PHASES`，用 `get_equilibrium_phase_components_moles()` 读回析出摩尔（已实测：10 mmol Ba + 10 mmol SO₄ → 9.98 mmol Barite，残液 Ba 1.8×10⁻⁵ mol/kgw）。
  - 数据库已带 `Barite` / `Calcite` / `Fe(OH)3(a)` / `Gibbsite` / `Gypsum`，零新增依赖；`Cu(OH)2` 需在输入里补 `PHASES` 段（`Cu(OH)2 + 2H⁺ = Cu²⁺ + 2H₂O`，log_k 8.68，NIST），log K 进事实层并标来源。
  - **碱度不用另建模**：`naoh` 在求解器里只进 `Na`（强碱的 OH⁻ 由电中性条件自动给出）。加了 `EQUILIBRIUM_PHASES` 之后，Cu²⁺ 被沉淀带走时释放的 H⁺ 会**自动**吃掉碱度、把 pH 拉回 Ksp 决定的水平——这就是真实实验里「加碱先起絮、再多加才显著变碱」的由来，不需要写特例。
  - 银体系不可用：`phreeqc.dat` 不含 Ag 的元素/物种定义（实测报 `Elements in species have not been tabulated, Ag+`），故本片不选 AgCl；换数据库会牵动全部既有黄金用例，收益不抵风险。
- **固相卡片**：沿用 `compound.v1`，`properties.phase = "solid"` + `ksp`（或 log K）+ `presentation.solid_color` + `crystal_density_g_ml` + `d50_um`；`apparatus` 无关，不进器材柜，但要在物种面板里能被看见。
- **表现**：`scene/vessel.ts` 已有 `turbidity` 通道与 `attenuationDistance`；沉降层复用 `benchPhysics.solidHeap`（休止角）；上清液清亮的时间常数用 Stokes 沉降速度 `v = g·d²·Δρ / 18μ`（d 取 d50，Δρ 取固相密度 − 溶液密度），**不写死秒数**。
- **过滤**：`devicePhysics.retentionFraction(d50, pore_um)` 与 `filter.cake_g` 已存在，只需把 `precipitates` 的摩尔换成质量喂进去，并把滤饼颜色接到固相卡。
- **现象派生**（`phenomena.py`）：新增 `precipitate` 派生函数，输入 `precipitates[]` + 固相卡，输出强度 = 固相体积分数（归一化），`physics` 带相 id 与 SI；`trigger.observable = "saturation_index"`。
- **不新增引擎**：全部平衡由 PHREEQC 解，前端不做「Ksp 手算沉淀」——那会变成第二条真理源。

## 任务拆解

1. 事实层：3 试剂 + 5 固相卡（含 Ksp/log K、颜色、密度、d50），`schema-validate` 通过。
2. 求解器：`EQUILIBRIUM_PHASES` 组装 + `precipitates[]` 出口；黄金用例 3 条对拍。
3. 协议与网关：`solution_speciation.precipitates` 透传（gateway 不改数）。
4. 现象派生：`precipitate` / `phase_separation` 指令 + `trigger`。
5. 表现：浑浊、沉降层、上清液清亮、固相色与溶液色分离。
6. 过滤接线：截留 → 滤饼质量/颜色/厚度；滤液清澈度作对比读数。
7. 再溶解链：酸溶碳酸钙（气泡 + 澄清）、水稀释溶沉淀。
8. 证据与回写：黄金截图 2 张、`01` §5.3、`04` §四/§五、`02` 路线图。

## 状态

**粗稿**（方向与边界已定；求解口径已实测：PHREEQC `EQUILIBRIUM_PHASES` 相量 0 + `SAVE`，四种固相全部可析出、相量可读回）。
