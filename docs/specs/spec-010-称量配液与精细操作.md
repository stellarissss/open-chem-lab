# spec-010 · 称量配液与精细操作

## 目标

把 008/009 的「倾倒 + 加热」扩展为真实实验室的**精细手动操作**：称固体、加固体、看它溶、滴液、读数。一切质量与浓度由操作与物理产生——玩家称 3.42 g、倒 78 mL 水，浓度就是算出来的，没有任何「目标浓度」输入框。

## 范围

**做**：

- **电子天平**：单盘、0.01 g 分辨率、500 g 量程、去皮归零；容器放上托盘即读数（含皮重），去皮后为净质量。读数来自载荷模型（皮重 + 溶液质量 + 未溶固体质量），非预设。
- **固体试剂（4 种）**：`sodium_chloride`、`sodium_carbonate`、`copper_sulfate_pentahydrate`、`calcium_sulfate_dihydrate`，各配一只广口试剂瓶置于试剂架。
- **两种取样**：药匙舀取（精确、小量）+ 固体瓶倾倒（大批量、颗粒流）。
- **溶解**：可见未溶固体（底部堆积）→ 按 Noyes–Whitney 传质动力学逐步溶解 → 饱和后不再溶、多余固体真实沉底；升温/搅拌加速，降温可析出（Gypsum 逆溶解度）。
- **搅拌**：玻璃棒插入容器后拖动旋转，搅拌强度由棒端圆周速度决定，提高传质系数。
- **逐滴加液**：按住胶头连续滴出，滴体积由 Tate 定律从尖端孔径与表面张力算出；松手即停。
- **数显测温/pH**：电子温度计、笔式 pH 计，探头插入容器后机身数显屏直接给读数（来自热演化与求解，含传感器一阶响应滞后）。
- **台面快照**：`st.bench_snapshot.v1` 上线，**彻底替换** spec-006 实验报告（solver 侧 `report.py`、`/solve/report`、gateway `/api/v1/report`、`report.v1` schema、`tests/report` 门禁全部移除）。

**不做**：

- 过滤/蒸馏/萃取等分离操作、铁架台与气液装置、爆炸燃烧后果（→ 011）。
- 研磨（改变粒径）、加热台、磁力搅拌器（→ 011 或长线）。
- 新增反应体系；改已签核化学数值。
- 目标浓度输入框、预设配比方案、任何「一键配制」——范式红线。

## 验收标准

1. **称量**：把空烧杯放上天平显示皮重，去皮后归零；药匙加入固体，读数随加入量上升；读数 = 皮重 + 溶液质量 + 未溶固体质量（与容器状态独立复算一致，误差 ≤ 0.02 g）。
2. **取样物理**：药匙入堆越深/拖动越远，取到的质量越大（单调）；同一手势重复三次，质量差异 ≤ 15%（可复现）；固体瓶倾倒流率随瓶口孔径与倾角单调，且 0 g 时不流。
3. **溶解**：加入 2 g NaCl 到 250 mL 水，静置约 40–80 s 溶完（实测落在此区间即可，不写死秒数）；搅拌后时间明显缩短；溶解过程中未溶固体质量单调下降、溶液浓度单调上升，**总物质的量守恒**（溶质 mol 数误差 ≤ 1e-6）。
4. **饱和**：向 100 mL 水加 40 g NaCl，最终有约 4 g 不溶（与溶解度表 359 g/kg 水一致，误差 ≤ 3%）；升温后剩余固体减少；向饱和 Gypsum 溶液升温，出现新固体析出（逆溶解度）。
5. **逐滴**：按住胶头 3 s 至少出 5 滴；单滴体积落在 0.02–0.06 mL（Tate 定律预测值 ±30%）；累计滴加体积与容器体积增量一致（误差 ≤ 2%）。
6. **测温/pH**：温度计插入后读数向容器真实温度收敛（一阶滞后，时间常数 2–5 s）；pH 计读数等于该容器求解 pH（±0.02）；探头离液即显示 `---`。
7. **台面快照**：`bench_snapshot` 经 gateway 走通，含容器状态与来源引用；`report` 全链路下线且无残留引用（`grep` 零命中）、`report.v1` schema 删除、`tests/report` 移除。
8. **契约**：`operation_event` 扩展 `weigh`/`add_solid`/`dose`/`stir` 四类与对应 payload；`container_state` 增加 `solids[]`、`activity_model`、`mass_g`；`bench_snapshot.v1` 发布并生成类型。
9. **视觉**：6 件新器材（天平/药匙/玻璃棒/温度计/pH 计/广口瓶）按 `04` §三 程序化生成，包围盒误差 ≤ 2%；新增黄金截图 `08-weighing`、`09-dissolving`、`10-dosing` 入库并通过 `04` §10.2 检查清单。
10. **门禁**：`typecheck`/`build`/`schema-validate`/`golden-cases`/`asset-attribution`/`content-consistency`/`paradigm-redline`/`bench-physics`/`thermal-physics`/`scheduler`/`e2e`/`visual-baseline` 全绿；`bench-physics` 新增称量/颗粒流/溶解/滴液断言；`paradigm-redline` 新增「禁目标浓度输入/禁预设配比/禁写死溶解度」。

## 技术要点

### 1. 内容模型：溶液 + 未溶固体（地基）

`BenchItem` 从「纯溶液」扩为「溶液 + 固体」两分量，质量与体积都从这两个分量算：

```ts
interface BenchItem {
  volume_mL: number;                                  // 溶液体积（由质量与密度算，非累加）
  contents: Array<{ compound_id; concentration_mol_L; volume_L }>;  // 已溶组分
  solids: Array<{ compound_id; mass_g; d32_mm }>;     // 未溶固体（新增）
}
```

- **质量守恒**：`m_total = m_tare + ρ_sol·V_sol + Σm_solid`；溶解时 `m_solid` 减少量与 `contents` 增加量按同一 mol 数搬运，任一时刻 `Σmol` 恒定。
- **体积**：`V_sol = m_sol / ρ_sol`，`ρ_sol` 取求解器返回的溶液密度（phreeqpython `Solution.density`，已验证可读，Halite 饱和给出 1.1976 g/mL）。**不得写死 1.0**——NaCl 溶解后体积确实会涨。
- 未溶固体在容器底部按休止角堆积（休止角来自事实层 `angle_of_repose_deg`），非平面铺开。

### 2. 电子天平

- 载荷 `m = m_tare + ρ_sol·V_sol + Σm_solid`，读数 `round(m / 0.01) * 0.01`（分辨率即量化，不加随机噪声——数字天平不抖）。
- 容器必须**落在托盘上**才读数：`supportYOf` 增加「天平托盘」支撑类型，容器 y 由托盘高度决定（008 落点系统的扩展点）。
- 去皮：记录当前载荷为 `m_tare`，此后读数减之；换容器自动清皮。
- 器材卡 `physics` 增 `resolution_g`、`capacity_g`；超量程显示 `EEEE`（真实天平行为，不静默截断）。

### 3. 药匙舀取

- 勺容 `V_spoon`（几何决定，约 0.2 mL）；堆密度 `ρ_bulk` 来自事实层（见 §7）。
- 填充率 `f = min(1, h_enter / H_spoon)`，`h_enter` 为勺头入堆深度（由指针与试剂堆的相对位置算）。
- `m = ρ_bulk · V_spoon · f`，连续可调、单调、可复现。
- 舀起后药匙靠近容器 → 临近交互浮标出现「加入」→ 点按后固体转移（复用 008 邻近交互范式，不新增菜单）。

### 4. 固体瓶倾倒（颗粒流）

- Beverloo 定律：`W = C·ρ_bulk·√g·(D − k·d)^2.5`，`C = 0.58`、`k = 1.4`（Beverloo et al. 1961，颗粒流经典常数，标来源）；`D` 为有效孔径（随倾角投影），`d` 为粒径。
- 与液体倾倒共用 `pour` 模式与倾角手势，但介质为颗粒：无「液面水平」，改用「颗粒面休止角」；流速由 Beverloo 而非托里拆利。
- `D ≤ k·d` 时流率为 0（拱桥堵塞），真实且可玩。

### 5. 溶解：数据定上限，模型算速率

**溶解度上限走权威数据表，不走相平衡求解。** 理由（写入 `01` §5.3）：两库对同一固相的 logK 不一致（Na₂CO₃·10H₂O：pitzer −0.825 / minteq −1.311），且 Pitzer 缺铜参数、minteq 的 Davies 在 I>0.5 时失效（CuSO₄ 饱和给出 5.26 mol/kg，实测仅 0.92）。**相平衡模型在浓区不可信，而溶解度是直接测量量、有权威表可依**。

- 事实层每固体存 `solubility_curve: [{t_K, g_per_100g_water}]`，来源为 Lange's Handbook / CRC / NTP-HSDB（见 §7）；`C_s(T)` 由分段线性或 van't Hoff 拟合给出。
- **溶解焓从曲线斜率反算**，不单独签核：`d ln C_s / d(1/T) = −ΔH_diss / R`，相邻数据点差商即得。溶解吸/放热据此进 009 的热演化，无需额外常数。
- **速率** Noyes–Whitney：`dm/dt = −k_c·A·(C_s − C_bulk)`
  - `A = 6m/(ρ_p·d32)`（球形颗粒比表面积，Sauter 直径）
  - `k_c` 由 Sherwood 数：`Sh = 2 + 0.6·Re^0.5·Sc^(1/3)`（Ranz–Marshall）；静止时 `Sh→2` 即纯扩散
  - `D = k_B·T/(6π·μ·r)`（Stokes–Einstein），`μ` 取水的动力黏度（温度依赖，NIST）
  - 搅拌提高 `Re`：`Re = ρ·u·d/μ`，`u` 为玻璃棒端圆周速度（玩家拖动产生）
- 数值积分与加热 tick 同源（复用 009 的 900 ms 驱动与真实 dt），单步上限防跳变。
- `C_bulk` 由求解器给（已溶部分），`C_s` 由数据表给，两者相减即驱动势——**求解器不参与饱和判定**，职责清晰。

### 6. 搅拌

- 玻璃棒插入容器 → 拖动产生圆周运动 → 角速度 `ω` 由指针轨迹算 → 棒端线速度 `u = ω·r`。
- 只影响 `Re`（进而 `k_c`），不改平衡；停止搅拌后回落。
- 搅拌不改变溶解度上限，只改达到上限的速度——与真实一致。

### 7. 逐滴（Tate 定律）

- 滴体积 `V_drop = π·d_tip·σ/(ρ·g)`（Tate 定律，`σ` 为表面张力、`d_tip` 为尖端外径）。
  以水 `σ=0.072 N/m`、`d_tip=1.2 mm` 计，`V_drop ≈ 0.028 mL`——与真实胶头滴管同量级，全程无写死体积。
- 按住时长 → 挤压量 → 连续滴出；松手即停。滴落频率由挤压速率决定，不由定时器决定。
- 每滴经 `dose` 事件入账，累计体积进容器，与倾倒共用体积守恒路径。

### 8. 数显测温/pH

- 器材本体带数显屏（Canvas 纹理贴图 + 自发光），读数在**器材上**显示，不是 HUD 浮标。
- 一阶响应滞后：`dT_disp/dt = (T_vessel − T_disp)/τ`，`τ` 取传感器规格（事实层 `response_tau_s`）；pH 同理。
- 探头未入液显示 `---`；温度计超量程显示 `OR`（真实仪表行为）。

### 9. bench_snapshot 与 report 下线

- `st.bench_snapshot.v1`：`snapshot_id`（内容寻址）、`containers[]`（含 `speciation` 引用与 `solids[]`）、`items[]`、`source_refs[]`。**汇编投影，非事实层，数值零加工**（沿用 006 的边界纪律）。
- 彻底删除：`packages/solver-worker/src/st_solver_worker/report.py`、`/solve/report` 路由、gateway `/api/v1/report`、`schemas/report.v1.schema.json`、`tests/report/`、README/01/03 中的 report 门禁条目。删除后 `grep -ri report` 不得有功能性残留引用。

### 10. 契约扩展

| 契约 | 变更 |
|---|---|
| `operation_event` | `op_type` += `weigh` / `add_solid` / `dose` / `stir`；`payload` += `mass_g`、`spoon_fill_ratio`、`drop_count`、`drop_volume_L`、`stir_rate_rad_s`、`tare_g` |
| `container_state` | += `solids[]`、`mass_g`、`activity_model`（`davies` / `pitzer`） |
| `apparatus` | `type` 枚举 += `balance` / `spatula` / `thermometer` / `ph_meter` / `reagent_jar`；`physics` += `resolution_g`、`capacity_g`、`response_tau_s`、`angle_of_repose_deg` |
| `compound` | `properties` += `phase`（`solid`/`liquid`）、`bulk_density_g_ml`、`crystal_density_g_ml`、`d32_mm`、`solubility_curve[]`、`angle_of_repose_deg` |
| `bench_snapshot` | 新建 |

### 11. 事实层新增

- **4 张固体卡**（带 `source`/`confidence`/`review`/`playable`）+ 6 张器材卡 + 4 张 `solubility_curve` 快照（`content/ai-crosscheck/solubility/`，逐条记 `endpoint/license/snapshot_date/sha256`）。
- 溶解度候选数据（`g/100 g 水`，来源已核，开工时脚本抓取并签核）：

| 固体 | 0 °C | 10 °C | 20 °C | 25 °C | 30 °C | 40 °C | 50 °C | 60 °C | 100 °C | 来源 |
|---|---|---|---|---|---|---|---|---|---|---|
| NaCl | 35.7 | 35.8 | 35.9 | 35.9 | 36.1 | 36.4 | 36.7 | 37.0 | 39.2 | Lange's / CRC |
| Na₂CO₃ | 7.0 | 12.2 | 21.8 | 29.4 | 39.7 | 48.8 | 47.3 | 46.4 | 44.7 | Lange's（35.4 °C 处最大） |
| CuSO₄·5H₂O | 14.8 | 17.4 | 20.7 | 23.0 | 25.0 | 29.0 | 33.5 | 40.0 | 75.4 | NTP/HSDB（148/230.5/335/736 g/kg） |
| CaSO₄·2H₂O | 0.223 | — | — | 0.240 | — | 0.210 | — | — | 0.161 | CRC（逆溶解度） |

- 交叉校验：用 pitzer 相平衡做**独立对拍**（不是主路径）——NaCl 6.129 vs 表 6.14（0.2%）、Na₂CO₃@25 °C 5.48 vs 表 5.55（1.3%）、Gypsum 0.0151 vs 0.0139（8%）。差异 >10% 的条目进 `contested` 并在卡上标 `confidence: conflicting`，**不带入运行时**。

### 12. 视觉（回写 `04` §三）

6 件新器材的程序化几何，轮廓按真实器型：

| 器材 | 外形（mm） | 关键特征 |
|---|---|---|
| 电子天平 | 盘面 180×160、高 60 | 不锈钢盘、数显窗 60×22、去皮键 |
| 药匙 | 勺头 12×8×4、柄长 120 | 一端勺、一端扁铲（真实药匙双头） |
| 玻璃棒 | φ6 × 长 200 | 两端圆头、透明玻璃 |
| 电子温度计 | 探头 φ4×120、机身 40×18×12 | 数显窗 28×10、导线 |
| 笔式 pH 计 | φ30×180 | 数显窗 22×12、电极护套 |
| 广口试剂瓶 | φ60×90、瓶口 φ45 | 磨砂广口、螺旋盖、标签区 36×40 |

材质：不锈钢 `metalness 0.9 / roughness 0.25`；ABS 外壳 `roughness 0.6 / color #3f4448`；数显屏自发光 `emissiveIntensity 0.9`。

### 13. 门禁扩展

- `bench-physics`：药匙填充率单调、Beverloo 流率单调与堵塞阈值、Noyes–Whitney 质量守恒、Tate 滴体积、天平读数复算。
- `paradigm-redline`：扫「目标浓度 / 预设配比 / 一键配制 / 硬编码溶解度」。
- `content-consistency`：固体卡溶解度曲线单调性合理（除 Gypsum 逆溶解度白名单）、堆密度与晶密度关系（`ρ_bulk < ρ_crystal`）。
- `golden-cases`：4 种固体的饱和浓度按表锚定；溶解焓由曲线斜率反算并与热力学值对拍。

## 任务拆解

1. **内容模型**：`BenchItem.solids` + 质量/体积守恒 + 求解器返回密度；单测先行。
2. **事实层**：4 张固体卡 + 溶解度快照 + 6 张器材卡 + schema 扩展；`schema-validate`/`content-consistency` 转绿。
3. **器材几何**：6 件程序化器材 + 材质 + 缩略图；`04` §三 回写；黄金截图 `08-weighing`。
4. **天平**：托盘支撑、载荷模型、去皮、超量程；读数与独立复算一致。
5. **取样**：药匙填充率 + 固体瓶 Beverloo + 邻近浮标「加入」；`bench-physics` 断言。
6. **溶解**：溶解度表 + van't Hoff 拟合 + Noyes–Whitney 积分 + 未溶固体堆积渲染；黄金截图 `09-dissolving`。
7. **搅拌**：玻璃棒交互 + Re → k_c；对照未搅拌的加速比。
8. **逐滴**：Tate 定律 + 按压手势 + 逐滴入账；黄金截图 `10-dosing`。
9. **测温/pH**：数显器材 + 一阶滞后 + 探头状态机。
10. **快照与下线**：`bench_snapshot` 上线；report 全链删除；`grep` 零残留。
11. **收尾**：门禁全跑、黄金截图补齐、`04`/`01` 回写、三样产出物。

## 状态

**已完成**（按 013 后现状实现：内容模型 contents+solids 双分量与份额体积记账、事实层 4 固体卡 + 6 器材卡 + 溶解度/溶解焓数据链、pitzer 双库切换、6 件器材程序化几何、`bench_snapshot` 替代旧报告、门禁扩展与三张黄金截图。验收以门禁与截图为准，过程记录不入库）
