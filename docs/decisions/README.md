# 决策索引（自动生成，勿手改）

> 由 `python3 tools/docs-query.py index` 从各决策文件的 `### D-切片-序号` 派生。
> 检索用 `pnpm docs:find <词>`；引用格式 `D-014-03`（门禁校验存在性）。

## docs/decisions/chemistry-kernel.md

| ID | 决定 |
|---|---|
| [`D-015-05`](chemistry-kernel.md#D-015-05) | 反应速率必须声明类型，`none` 是一等公民 |
| [`D-015-06`](chemistry-kernel.md#D-015-06) | 氧化态由数据给，求解器不猜 |
| [`D-015-07`](chemistry-kernel.md#D-015-07) | 复杂度指标只进诚实出口，不做引导层 |

## docs/decisions/device-gas.md

| ID | 决定 |
|---|---|
| [`D-011-14`](device-gas.md#D-011-14) | 接了导管的容器不是密闭容器，气从管口走 |
| [`D-011-15`](device-gas.md#D-011-15) | 水封的背压是 ρg·h，不是零 |
| [`D-011-16`](device-gas.md#D-011-16) | 同一条导管两个方向都通 |
| [`D-011-17`](device-gas.md#D-011-17) | 产气量由溶解速率驱动、由酸当量封顶 |
| [`D-011-18`](device-gas.md#D-011-18) | 活泼金属走「计量终态」的独立通道，不挤进溶解模型 |
| [`D-011-19`](device-gas.md#D-011-19) | 气体分种记账，纯度按种算 |
| [`D-011-20`](device-gas.md#D-011-20) | 酸按白名单识别，不能只查名字里有没有 `acid` |
| [`D-011-21`](device-gas.md#D-011-21) | 排水法的纯度是「累计通入气体的摩尔分数」，不是 1−exp |
| [`D-011-22`](device-gas.md#D-011-22) | 集气是体积账，两边必须守恒 |
| [`D-011-23`](device-gas.md#D-011-23) | 倒吸是笔账，不是一段动画 |

## docs/decisions/device-seal.md

| ID | 决定 |
|---|---|
| [`D-011-01`](device-seal.md#D-011-01) | 密封质量是乘法串联，不是加权和 |
| [`D-011-02`](device-seal.md#D-011-02) | 漏率两段式取小值 |
| [`D-011-03`](device-seal.md#D-011-03) | 玻璃热损的统一判据是「有效温差」，不是「烧了多久」 |
| [`D-011-04`](device-seal.md#D-011-04) | 顶空压强按分压相加，且水汽不按空气算 |
| [`D-011-05`](device-seal.md#D-011-05) | 碎屑用二维刚体，且碎屑之间不碰撞 |
| [`D-011-06`](device-seal.md#D-011-06) | 「没有接合」不是「q=0 的接合」 |
| [`D-011-07`](device-seal.md#D-011-07) | 接合方向由承接口决定，不由器材类型决定 |
| [`D-011-08`](device-seal.md#D-011-08) | 漏孔是双向的，且一步更新不许过冲 |
| [`D-011-09`](device-seal.md#D-011-09) | 敞口 = 顶空已换气到 1 atm |
| [`D-011-10`](device-seal.md#D-011-10) | 缝长取接口周长，多口漏率相加 |
| [`D-011-11`](device-seal.md#D-011-11) | 气泡频率是可数量，封顶 200 个/s |
| [`D-011-12`](device-seal.md#D-011-12) | 重塞要能抽到不同结果 |
| [`D-011-13`](device-seal.md#D-011-13) | 橡胶塞的尺寸贴合在「锥面区间内」应接近满值 |
| [`D-011-25`](device-seal.md#D-011-25) | 残骸上的容器倾角不写死 |

## docs/decisions/filtration.md

| ID | 决定 |
|---|---|
| [`D-011-24`](filtration.md#D-011-24) | 过滤里漏斗是通道不是容器 |
| [`D-014-07`](filtration.md#D-014-07) | 洗涤是母液置换，不是「用清水冲一冲」 |

## docs/decisions/measurement.md

| ID | 决定 |
|---|---|
| [`D-010-01`](measurement.md#D-010-01) | 溶解度上限走数据表、溶液内活度走模型 |
| [`D-010-02`](measurement.md#D-010-02) | 溶解焓用滑动窗口回归、并进热演化的能量账 |
| [`D-010-03`](measurement.md#D-010-03) | 溶解热与热源共用一本能量账 |
| [`D-010-04`](measurement.md#D-010-04) | 逐滴的体积守恒口径 |
| [`D-010-05`](measurement.md#D-010-05) | 天平读数是毛重、去皮是记皮、净重靠减 |
| [`D-010-06`](measurement.md#D-010-06) | 加入方向由倾倒内容判定、不由前端声明 |
| [`D-010-07`](measurement.md#D-010-07) | 插入型器材是竖直占位、探头尖端在杆底 |
| [`D-010-08`](measurement.md#D-010-08) | 水量按「每 100 g 水」的溶解度口径折算、不按 `water` 条目体积 |

## docs/decisions/optics.md

| ID | 决定 |
|---|---|
| [`D-015-01`](optics.md#D-015-01) | 颜色挂在物种上，不挂在化合物卡上 |
| [`D-015-02`](optics.md#D-015-02) | 谱数据分三级，物理值与观感映射分离 |
| [`D-015-03`](optics.md#D-015-03) | 光程取实际液层高度，不用固定 1 cm |
| [`D-015-04`](optics.md#D-015-04) | 色度学复用 colour-science，不自研色彩矩阵 |

## docs/decisions/precipitation.md

| ID | 决定 |
|---|---|
| [`D-014-01`](precipitation.md#D-014-01) | 缺定义补 overlay，不换库也不搁置 |
| [`D-014-02`](precipitation.md#D-014-02) | 「沉淀析出」与「易溶盐饱和」是两条判据，不是两套真理 |
| [`D-014-03`](precipitation.md#D-014-03) | 同质多晶必须互斥，不能一起丢给平衡 |
| [`D-014-04`](precipitation.md#D-014-04) | 晶型转变是陈化，不是平衡 |
| [`D-014-05`](precipitation.md#D-014-05) | 熟化只在有界面能数据时发生 |
| [`D-014-06`](precipitation.md#D-014-06) | 光敏只改显示色，不改化学 |
| [`D-014-08`](precipitation.md#D-014-08) | 两性氢氧化物走同一条平衡，不设 pH 判据 |
| [`D-014-09`](precipitation.md#D-014-09) | 浑浊的「动」由求解给的沉降速度驱动 |

## docs/decisions/solver.md

| ID | 决定 |
|---|---|
| [`D-003-01`](solver.md#D-003-01) | 水为溶剂特例（化学与物理层统一） |
| [`D-003-02`](solver.md#D-003-02) | 体积归一（pH 是强度量） |
| [`D-003-03`](solver.md#D-003-03) | 指示剂为痕量探针 |
| [`D-003-04`](solver.md#D-003-04) | 热效应按混合总质量 |
| [`D-003-05`](solver.md#D-003-05) | 浓硫酸稀释与飞溅分层 |
| [`D-003-06`](solver.md#D-003-06) | 活度域出口 |
| [`D-003-07`](solver.md#D-003-07) | 实例复用 + 读数快照（内存与正确性双约束） |

