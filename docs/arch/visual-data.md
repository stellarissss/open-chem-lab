> 本文件是 `01-Architecture.md` 的专题分册：**只在需要时读**。索引与路由见 `01-Architecture.md`，文档地图见 `docs/docmap.json`。
> 内容与 01 同源、口径未变；改动按 `03-DocDD-Process.md` 第六节分级。

# 物质视觉数据与判定规程

**一句话**：溶液颜色是**算出来的**，不是问出来的。新增一个物质时，颜色归属由「元素 + 价态 + 谱表」三样数据确定，判定器给出唯一结论；人只在**数据本身有歧义**时介入，不对「该显什么颜色」做选择题。

## 一、三层数据，一个判定器

| 层 | 载体 | 谁写 | 变化频率 |
|---|---|---|---|
| 归属 | 化合物卡 `properties.element_composition`（元素 + 价态）与 `properties.insoluble` | 事实层签核 | 新增物质时 |
| 证据 | `content/optics/species_spectra.json` 每条谱的 `assignment{auto_match, elements, oxidation_states}` | 按来源核验后写入 | 有新谱数据时 |
| 判定 | `tools/visual-resolve.py`（纯函数，无网络、无模型、无随机） | 代码 | 极少 |

判定器不读 `species_id` 字符串来猜价态。`Fe+2`、`FeOH+2`、`Fe2(OH)2+4`、`Fe3(OH)4+5` 都含 Fe，靠 id 猜必然把 Fe(II) 与 Fe(III) 混为一谈——所以归属写进谱记录的 `assignment`，由数据给（与 D-015-06「氧化态由数据给、求解器不猜」同一精神）。

## 二、判定树（穷尽且互斥）

```
卡
├─ 无 element_composition（有机还原剂、指示剂）
│   └─ color_species 显式引用谱表？
│       ├─ 是 → explicit-reference（指示剂的酸/碱两态走这条路）
│       └─ 否 → colorless / orphan（引用了不存在的物种即红）
├─ insoluble = true（难溶固体）
│   └─ colorless（溶液里没有可观的该物种；固体外观走 solid_color）
│       若元素本可显色，记 note 供抽检——这是「难溶」而不是「无色」的化学事实
└─ 有元素计量
    ├─ 无匹配谱记录 → colorless（「无谱即无色」，谱表就是显色白名单）
    └─ 有匹配谱记录
        ├─ 可见区峰值 ε ≥ 1 → 按数据级别要求声明
        │     measured → spectrum；band_model → band_model；from_color → from_color
        ├─ 可见区峰值 ε < 1 → spectrum-weak（近无色，但弱吸收真实存在，不许抹成 colorless）
        └─ 显色物种未被 color_species 列全 → incomplete
```

**级别只降不升**：卡声明必须**恰好等于**数据支持的最高级别。声明偏低（有数据不用）与声明偏高（弱数据冒充强来源）都是红。理由：声明是给人看的来源承诺，偏低会让读者以为没有数据，偏高会让 estimated 数据被当成 verified。

**可见性与级别是两件事**：可见性由「可见区吸收最强的记录」决定，声明级别由「数据级别最高的记录」决定。Fe(III) 的 `Fe+3` 记录级别高但在可见区几乎不吸收，真正染色的是水解产物——用错记录会把黄棕判成近无色（已由回归锁住）。

## 三、什么情况才需要问人

判定器覆盖了绝大多数情形。只有下面三类进人工队列，且**一次问一批**，不逐物质问：

| 触发条件 | 为什么必须人看 | 谁定 |
|---|---|---|
| `confidence` 为 `estimated`（只有外观色反推的谱） | 反推谱的带宽与强度无实测锚点 | 用户签核 |
| 判定为 `spectrum-weak` 且该元素首次出现 | 与直觉冲突（如 Fe²⁺「淡绿」实为近无色），需确认教学口径 | 用户签核 |
| 同一物质在权威源间颜色描述冲突 | 数据自相矛盾，判定器不做仲裁 | 用户裁决 |

除此之外——无色离子、有实测/带参数谱的物种、难溶固体——**判定器直接出结论**，不再询问。

## 四、抽检比例与台账

- 同批新增视觉条目**抽检 ≥ 20%**；上述三类**全检**。
- 自动判定结果落 `content/visual-audit/auto-verdicts.json`（`--write-ledger` 生成，含谱表版本，可追溯）。
- 人工核对结果落 `content/visual-audit/ledger.json`：每条记 `compound_id`、`verdict`（agree/disagree）、`reviewer`、`date`、`note`。`disagree` 必须同时给出修正后的数据或判定，不允许「感觉不对」。
- 门禁只断言「台账存在且覆盖所有待抽检项」，不代替人判断。

## 五、新增一个物质的标准动作

1. 事实层：填 `element_composition`，多价态元素**必须带价态**（`Fe(3)` 而非 `Fe`，D-015-12）；难溶固体填 `insoluble: true`。
2. 谱数据：查权威谱（实测 > 峰位/ε + 带宽 > 外观色反推），按 `assignment` 写元素与价态；无可靠数据就**不写记录**，按无色处理——但若文献明确该离子有色而拿不到谱，进 `from_color` 并要求用户签核，不许留空。
3. 跑 `python3 tools/visual-resolve.py --explain <id>`，把判定结论写进卡上 `presentation.notes`（来源 + 级别 + 已知限制）。
4. 跑 `pnpm validate:visual`，绿了才算入库。

## 六、边界

- 固体外观（粉末、晶体、瓶内）走 `presentation.solid_color`，是漫反射色，不进本管线；本管线只管**透射**的溶液体色。
- 指示剂不按元素判定（有机分子，元素匹配会把任何含碳体系都判成有色），只认 `color_species` 显式引用。
- **焰色不属于本判定器**：焰色由元素发射谱线给出（`content/optics/flame_lines.json` → `colorimetry.emission_color`），与溶液透射色、固体外观是三条独立的数据出口；判定器只回答「这杯溶液/这个固体是什么颜色」。
- 谱表的 `confidence` 是数据置信，`presentation.color_source` 是使用级别；两者不得互相冒充。
