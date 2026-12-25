# 美术资产转换管线 · Asset Pipeline

> 现行美术规范见 [01-Architecture.md](../../docs/01-Architecture.md) 第四节与 [04-Visual-Spec.md](../../docs/04-Visual-Spec.md) §三/§四/§六；逐资产署名见 [assets/attribution](../../assets/attribution/README.md)。
> 主场景为 Three.js 正交 2.5D 高精细写实：**程序化器材几何 + ambientCG CC0 PBR 微表面贴图 + SVG 派生局部细节贴图**；抽屉卡片缩略图由主场景同源离屏渲染产生；`tikz-chemlab` 编译输出物与自绘 SVG 作为柜卡线稿来源；3D 只做分子 / 晶体 / 球棍（3Dmol.js）。

## 用途

把上游资产转为产品可用资产：

| 上游 | 许可 | 转换 / 用途 |
|---|---|---|
| 主场景程序化几何（`packages/web-ui/src/scene/`） | CC0-1.0 | `LatheGeometry` / `ExtrudeGeometry` 按 `apparatus` 卡 `render` 参数生成；主场景与同源缩略图共用 `createToolObject` / `VesselObject` |
| ambientCG 1K-JPG PBR 材质包（`Metal009` / `Metal051A` / `Tiles010` / `Rubber004` / `Wood066`） | CC0-1.0 | 降采样至 512px，仅取 NormalGL / Roughness / AmbientOcclusion；令牌基色由 `materials.ts` / `pbr.ts` 锚定；入库 `packages/web-ui/public/pbr/` |
| `tools/detail-svg/*.svg` | CC0-1.0 | `tools/gen-detail-maps.py` 确定性生成局部高度图 → Sobel 切空间法线（OpenGL）+ 粗糙度：刻度、铭牌、滚花、砖缝、百叶、金属网；入库 `packages/web-ui/public/pbr/` |
| `tikz-chemlab`（LaTeX/TikZ，13 个器材宏） | LPPL-1.3c | `.tex` → `pdflatex` PDF → `pdftocairo -svg` → `svgo` → 分层 SVG（**只转译编译输出物**）；柜卡线稿来源，产物已入库 `assets/apparatus/` |
| `@itkdm/open-lab-components`（HTML fragment 库） | MIT | 异常兜底引用；正常缩略图路径不使用 |

**只转译编译产物、不 fork 源码**是不可绕过的第一原则（LPPL 1.3c Clause 1）。

## 转换链规范

`tikz-chemlab` 编译输出物统一使用 `pdflatex → PDF → pdftocairo -svg → svgo`。**引擎必须是 pdflatex**：tikz-chemlab 的 `\tkzGlassTypeLookup` 依赖 pdfTeX 原语 `\pdfstrcmp`，lualatex 实测触发 `Undefined control sequence`（glassType 相关宏全挂），故不走 lualatex。DVI / dvisvgm 路径同样不可用（TikZ/PGF 在 DVI 模式注入 PostScript specials；dvisvgm 不支持 Ghostscript 10.02.1）。

产物为纯 `<path>`、零 `<text>` / 零外部字体，保留 `<g>` 分组与 `clipPath`（液位可控）。宏包源码与 TeX 中间产物只在构建期存在，不入库。构建期需把宏包三文件（`tikz-chemlab.sty` / `.tex` / `Obj.tex`，v1.0.0）置于临时目录并通过 `TEXINPUTS` 指向；**产物已在 `assets/apparatus/`（13 个器材，320KB），日常开发直接用 SVG，无需 TeX Live**。

SVG 派生细节贴图统一由 `python3 tools/gen-detail-maps.py` 生成，确定性、无随机、无时间依赖；输出 `detail-<name>-normalgl.jpg` 与 `detail-<name>-roughness.jpg`，与 CC0 贴图同放 `packages/web-ui/public/pbr/`。

## 硬约束

1. **宏包源码不入库、不随产品分发**：`.sty/.tex/Obj.tex` 只在构建期存在；`.gitignore` 已排除构建目录与 TeX 中间产物（LPPL 1.3c Clause 1）。
2. **不修改宏包源码**：修改分发会触发 LPPL Clause 6（改名 + 变更日志 + 附完整原件），本管线不走该路径。
3. **每个入库资产**在 `assets/attribution/ASSETS.csv` 登记署名（含 PBR 贴图逐文件、`tools/detail-svg/*.svg` 派生贴图、tikz-chemlab 编译输出物与 pst-labo 四作者「仅使用编译输出物」说明）。
4. **字体**：产物为纯路径、零 `<text>`，无需 woff 嵌入或转曲；若上游产出 `<text>`，须转曲后入库。
5. **动态化**：主场景液位 / 颜色 / 倾斜由状态驱动；柜卡线稿的液位 / 颜色用 `clipPath` + CSS 变量 + `transform`，不为每个状态生成一张 SVG。
6. **写实一致性**：`apparatus` 参数表是单一事实源，同时驱动主场景几何、同源缩略图、柜卡线稿、容器容量与物理约束；不混入卡通风格资产；缩略图与主场景同一套 PBR 材质与光照。
7. **跨平台**：转换须在 Windows（WSL2 / Docker Desktop）与 Linux 均可跑；路径小写、换行符 LF（见 `.gitattributes`），部署见 [deploy/README-windows.md](../../deploy/README-windows.md)。

## 新增一件器材的步骤

1. 在 `content/rules/neutralization/apparatus/` 建卡，写明 `render` 尺寸、`asset` 线稿路径；主场景几何实现于 `packages/web-ui/src/scene/apparatus.ts` 或 `tools.ts`，缩略图自动走同源离屏渲染。
2. 柜卡线稿落 `assets/apparatus/<id>.svg` 并同步到 `packages/web-ui/public/apparatus/`（纯 `<path>`、无 `<text>`）。
3. `assets/attribution/ASSETS.csv` 增行署名；新增 PBR 或派生细节贴图时逐文件登记 `used_in=scene/pbr`。
4. 跑 `schema-validate`、`asset-attribution`、UI 门禁与黄金用例。
5. 写实一致性人工复核：与 §4.1.1 微表面管线及 §四 令牌基线不符者退回。
