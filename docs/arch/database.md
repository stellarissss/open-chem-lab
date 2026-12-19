> 本文件是 `01-Architecture.md` 的专题分册：**只在需要时读**。索引与路由见 `01-Architecture.md`，文档地图见 `docs/docmap.json`。
> 内容与 01 同源、口径未变；改动按 `03-DocDD-Process.md` 第六节分级。

# 数据库基线与扩展层

**数据库基线与扩展层（Overlay，014 起为硬机制）**：热力学数据库按「**只读基线 + 增量扩展**」两层组织，缺失物种/固相一律靠扩展层补齐，不换库、不搁置。

| 层 | 载体 | 规则 |
|---|---|---|
| 基线 | `content/ai-crosscheck/neutralization/{minteq,wateq4f}.dat.snapshot`（当前主库 minteq）与引擎自带的 `phreeqc.dat`，各自独立成一份基线 | **只读、sha256 锚定**；既有黄金用例锚定主库，任何扩展都不得改变它的结果 |
| 扩展层 | `content/db/overlay/*.dat`（人写增量，按 PHREEQC 段组织） | 只写**新增**条目（`SOLUTION_MASTER_SPECIES` / `SOLUTION_SPECIES` / `PHASES`）；每条带 log K、ΔH、来源与签核，进 §5.1 精校层 |
| 运行库 | `content/db/materialized/<baseline>.st-<overlay_version>.dat` + `manifest.json` | 构建期由 `tools/build-database.py` 按段合并生成；`manifest` 记 baseline/overlay 的 sha256、条目清单与冲突结论 |

- **只增不改**：构建期对「基线条目集合 ∩ 扩展条目集合」求交，非空即失败；确需重定义时只能在 overlay 里显式标 `# override: <理由与来源>` 并单独签核。由此保证一条可机器核验的性质——**同一体系在「基线库」与「基线+扩展库」下的解必须逐位相同**（`tests/db-overlay` 断言，实测 BaSO₄ 体系 pH 与相量完全一致）。
- **基线不限于一份**：`minteq.dat.snapshot`（项目主库）与引擎自带的 `phreeqc.dat` 各自是独立基线，overlay 按基线分别合并、互不干扰；某条缺失定义只补到需要它的那份基线上，不搞「一份万能库」。判定「缺不缺」也必须在**实际使用的那份基线**上验。
- **不换库**：缺定义解决的是「这张卡没有条目」，不是「这个模型不适用」。换 `pitzer.dat`/整库会牵动全部既有黄金用例与活度模型口径，属 L1 变更；活度域越界仍走 `degraded` 出口，不用 overlay 假装解决。
- **合并必须在 `END` 之前、按段边界插入**：PHREEQC 数据库文件以 `END` 终止解析，实测把新段追加到文件末尾会被**静默忽略**（输入里报 `Phase not found in database`）。故构建器按段关键字（`SOLUTION_MASTER_SPECIES` / `SOLUTION_SPECIES` / `PHASES` / `END` / …白名单）定位段尾插入，不按「顶格大写」猜边界——库里 `NH4VO3`、`V2O5` 这类相名同样顶格大写。
- **版本进缓存键与出口**：求解出口的 `solver_version` 之外增 `database {baseline, overlay_version, sha256}`；内容寻址键改为 `sha256(canonical(system) + canonical(conditions) + solver_ver + ruleset_ver + db_ver)`。缺这一项，改了 overlay 仍会命中旧缓存，表现为「卡改了、结果不变」。
- **`overlay_version` 取全部 overlay 声明的最大值**（不是第一个非空值）：每个 overlay 必须以 `# overlay_version:` 声明版本，构建器按 max 定合并产物文件名，新 overlay 不升版就会撞旧文件名。当前两组实例：`010-silver-ammine.dat`（银氨络合物，AgCl 溶解）+ `020-iodine-redox.dat`（`I(-1) I-` / `I(0) I2` 与 `2 I- = I2 + 2 e-`，log K −18.086，017 碘电对缺口补齐）→ `minteq.dat.snapshot.st-2026-12-19.1.dat`、`db_ver=96ca057e74e0d94d`；`tests/db-overlay` 断言条目不相交、基线 7 组体系逐位不变。
