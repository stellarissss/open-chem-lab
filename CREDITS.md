# 致谢 · Credits & Acknowledgments

> **ST Crucible / 《ST实验室》** 坚决不重复造轮子。它的能力几乎全部建立在下面这些开源项目与开放数据之上。
> 条目均经 GitHub REST API / npm registry / 官方 README 与 LICENSE 原文核实（核实日期 **2026-11-14**）；现行口径见 [01-Architecture.md](docs/01-Architecture.md)。
> **star 数均为 2026-11-14 动态快照**，会随时间变化，文档引用须带快照日期。
> **如果它们帮到了你，请去给每个仓库点一个 ⭐** —— 开源生态靠这个运转。

本项目采用「先复用、后创造」原则。下表按用途分组，`许可证` 列是集成时的合规依据；`角色` 列说明是**直接集成**（链接进产品）、**动态链接**（LGPL 库，运行时可替换）、**参考借鉴**（只读设计/源码，不并入构建产物）、**隔离/不纳入**（存在许可或选型约束，不并入构建产物）还是**数据**（需独立仓与署名）。

**主项目许可证：LGPL-3.0**（见 `LICENSE` / `LICENSE.GPL-3` / `LICENSE.LGPL-3` / `NOTICE`）。

---

## 1. 定量求解与调度（服务端主链 · 核心复用）

> 内核为「静态已验算参数 + 动态定量求解」，全部复用现成求解器，不造轮子。

| 项目 | 许可证 | 指标（2026-11-14 快照） | 角色 | 用途 |
|---|---|---|---|---|
| [**phreeqpython / PHREEQC (USGS)**](https://github.com/Vitens/phreeqpython) | **Apache-2.0** | ★94 · 2026-11-14 快照 | **电解质 / 水溶液平衡主引擎** | pH、物种分布、活度、离子强度、**SI 饱和度指数**、沉淀 / 溶解（`desaturate`）、加料重算（`add`）、溶液混合运算（`s1*0.5+s2*0.5`）；直接依赖 **3 个**，官方用例 **9/9 PASS**、单次 <1ms |
| [**SUNDIALS CVODE/CVODES**](https://github.com/LLNL/sundials) — LLNL | **BSD-3-Clause** | ★707 · 活跃 | 可选加速 | SciPy LSODA 已内置 Adams/BDF 自动刚性切换（262 次 / 1.48ms vs RK45 42500 次 / 259ms），主链采用 SciPy 以免编译成本；CVODES 保留为可选加速 |
| [**SciPy**](https://github.com/scipy/scipy) | **BSD-3-Clause** | ★15,217 | **刚性积分主力** | `solve_ivp` 的 **LSODA / BDF**：内置 Adams↔BDF 自动刚性切换（262 次 / 1.48ms vs RK45 42500 次 / 259ms，约 175 倍）；不硬编码时间阈值；免编译，CVODES 为可选加速 |
| [**Cantera**](https://github.com/Cantera/cantera) | **BSD-3-Clause**（`License.txt` 原文核实：标准三条款，含 Caltech / Sandia 政府权利声明） | ★885 | 直接集成 | 化学动力学、热力学与输运；原文确认可并入 LGPL-3.0 主链 |
| [**ChemPy**](https://github.com/bjodah/chempy) — Björn Dahlgren | **BSD-2-Clause** | ★660 | 辅助 / 对拍 | 动力学 ODE 辅助与 **AI 独立对拍复算** |
| [**pyequion2**](https://github.com/pyequion/pyequion2) | **BSD-3-Clause** | ★35 | 辅助 | 物种分布 / 活度 / 离子强度求解；**真实仓库为 `pyequion/pyequion2`** |
| [**Reaktoro**](https://github.com/reaktoro/reaktoro) | **LGPL-2.1-only**（LICENSE 原文 + anaconda API 元数据核实） | ★224 | **独立微服务（conda 镜像）** | 多相 / 固相 / 气相、高温高压、燃烧爆炸平衡终态与复杂体系；不在 PyPI，仅 conda-forge；与主进程经 UDS/protobuf 通讯；动态链接、运行时可替换；须随附 LGPL-2.1 全文、允许逆向调试、修改版源码可得（见 `NOTICE`） |
| **Significance Manager / simulation LOD** | **借鉴的调度范式（概念，非现成仓库）** | — | 设计范式 | 按「观察者关注度」分配更新预算的游戏引擎成熟范式 |

> **全链许可证**：phreeqpython（Apache-2.0）+ SciPy / Cantera / pyequion2（BSD-3）+ ChemPy（BSD-2）+ reaktoro-service（LGPL-2.1）均与 LGPL-3.0 主项目兼容；不引入 AGPL / GPLv2-only，GPL-3.0 组件不纳入主链。

## 2. 物性数据

| 项目 | 许可证 | 指标 | 角色 | 用途 |
|---|---|---|---|---|
| [chemicals](https://github.com/CalebBell/chemicals) — Caleb Bell | **MIT** | ★315 | 直接集成 | 化学品物性数据库（临界常数、蒸气压、溶解度等） |
| [thermo](https://github.com/CalebBell/thermo) — Caleb Bell | **MIT** | ★799 | 直接集成 | 热力学与相平衡，纯 Python |
| [CoolProp](https://github.com/CoolProp/CoolProp) | **MIT** | ★1,122 | 直接集成 | 流体热物性（密度、比热、相变） |
| [PyBaMM](https://github.com/pybamm-team/PyBaMM) | **BSD-3-Clause** | ★1,732 | 可选（长线） | 电化学 / 电池模型，电解与原电池实验扩展 |

## 3. 化学信息学（Cheminformatics）

> 服务于**真实结构解析、结构式绘制与 SMARTS 辅助**。

| 项目 | 许可证 | 指标 | 角色 | 用途 |
|---|---|---|---|---|
| [**RDKit**](https://github.com/rdkit/rdkit) | **BSD-3-Clause** | ★3,687 | 直接集成（服务端） | SMILES 解析、SMARTS 模板、子结构匹配、描述符、2D 绘制；辅助工具 |
| [@rdkit/rdkit (MinimalLib)](https://github.com/rdkit/rdkit/tree/master/Code/MinimalLib) | **BSD-3-Clause** | npm v2026.9.2 · 零依赖 WASM | 直接集成（按需懒加载） | 浏览器端结构式解析与绘制；不进主 bundle |
| [**Kekule.js**](https://github.com/partridgejiang/Kekule.js) — Jiang Partridge | **MIT** | ★280 | 直接集成 | 结构式编辑 / 绘制、SMILES / Molfile / CML IO、子结构搜索；自带 Web Component 与 React 封装 |
| [**SmilesDrawer**](https://github.com/reymond-group/smilesDrawer) — Reymond Group | **MIT** | ★621 | 直接集成 | 轻量 SMILES → 2D 结构式 SVG |
| [openchemlib-js](https://github.com/cheminfo/openchemlib-js) | **BSD-3-Clause** | ★94 | 备选集成 | JS 化学信息学库 |
| [EPAM Indigo](https://github.com/epam/Indigo) | **Apache-2.0** | ★416 | 备选集成 | RDKit 的宽松许可备选 |
| [reactio-draw](https://github.com/Paivel/reactio-draw) | MPL-2.0 | ★36 | 参考借鉴 | 开源化学结构编辑器交互设计 |
| [butlerov](https://github.com/eizemazal/butlerov) | MIT | ★13 | 参考借鉴 | TypeScript + Konva 结构编辑器实现参考 |

## 4. 开放数据

| 数据源 | 许可/性质 | 角色 | 用途与约束 |
|---|---|---|---|
| [**PubChem / PUG-REST**](https://pubchem.ncbi.nlm.nih.gov/docs/pug-rest) — NIH/NLM | 免费公开、无需 API Key | **离线候选池** | 人工精校时的结构与物性候选来源；限流 ≤ 5 req/s，批量走官方下载通道 |
| [**Open Reaction Database (ord-data)**](https://github.com/open-reaction-database/ord-data) | **CC-BY-SA-4.0**（数据）/ Apache-2.0（脚本） | 数据（**独立仓 + 署名 + SA 隔离**） | `data-thirdparty/ord/` 为统一独立仓子目录，主仓仅 submodule；只抽事实性反应式与条件；衍生规则单独署名并保留 SA 声明；不整段复制描述文本。Parquet + Protobuf，最大文件约 40.9 万条 / 105 MB，`DatasetView` 流式读取 |
| [ord-schema](https://github.com/open-reaction-database/ord-schema) | **Apache-2.0** | 设计参考 | 反应数据 schema，作为内部规则表设计参考 |
| [**ORDerly**](https://github.com/sustainable-processes/ORDerly) | **MIT** | ★127 | 离线管线（可选） | ORD 数据抽取与清洗；仅作有机反应事实性候选池，使用范围受限 |
| [Wikidata 化学条目 / ChEBI](https://www.wikidata.org/) | 开放数据 | 数据 | 中文名、别名、分类补充 |

## 5. 分子 / 晶体 3D 可视化（唯一 3D 用途）

| 项目 | 许可证 | 指标 | 角色 | 用途 |
|---|---|---|---|---|
| [**3Dmol.js**](https://github.com/3dmol/3Dmol.js) — David Koes / Univ. of Pittsburgh | **BSD-3-Clause**（仓库 LICENSE + npm 2.5.5） | ★1,038 | 直接集成 | WebGL 分子 / 晶体 / 球棍模型 3D；支持 pdb / sdf / mol2 / xyz / cif。官方要求引用其 Bioinformatics 论文 DOI `10.1093/bioinformatics/btu829` |
| [Mol* (molstar)](https://github.com/molstar/molstar) | **MIT** | ★1,043 | 备选 | 大分子 / 晶体可视化 |
| [NGL Viewer](https://github.com/nglviewer/ngl) | **MIT** | ★736 | 备选 | WebGL 分子查看器 |

> 3D 只做分子 / 晶体 / 球棍模型；不采用程序化 3D 器材方案。

## 6. 前端与渲染（2D 写实实验台）

| 项目 | 许可证 | 用途 |
|---|---|---|
| [React](https://github.com/facebook/react) / [Vite](https://github.com/vitejs/vite) | MIT | UI 框架与构建 |
| [PixiJS](https://github.com/pixijs/pixijs) | MIT | 容器内粒子 / 现象 2D WebGL 渲染（WASM 表现层伴侣） |
| [Zustand](https://github.com/pmndrs/zustand) | MIT | 客户端状态 |
| [Lucide](https://github.com/lucide-icons/lucide) | ISC | UI 图标 |
| [Tabler Icons](https://github.com/tabler/tabler-icons) / [Iconify](https://github.com/iconify/iconify) | MIT | UI 图标备选 |
| [Three.js](https://github.com/mrdoob/three.js) / [React Three Fiber](https://github.com/pmndrs/react-three-fiber) | MIT | 仅分子级 3D；不进主链 |

## 7. 美术资产（重点 · 出版级写实）

| 资产 | 许可证 | 指标 | 角色 | 用途与关键约束 |
|---|---|---|---|---|
| [**tikz-chemlab**](https://github.com/aihua/tikz-chemlab) / [CTAN](https://ctan.org/pkg/tikz-chemlab) — Aihua Wang | **LPPL-1.3c** | v1.0.0 · ★3 · 已入 TeX Live / MiKTeX | **主资产（输出转译）** | 13 个参数化器材宏（试管 / 烧杯 / 锥形瓶 / 圆底烧瓶 / 量筒 / 滴定 / 蒸馏 / 分液漏斗 / 铁架台…），带液位、倾斜角、颜色、塞子、pH 计、搅拌器等选项，出版级写实线条。**它是 [pst-labo](https://ctan.org/pkg/pst-labo) 的 TikZ 移植**，原作者 Denis Girou / Christophe Jorssen / Manuel Luque / Herbert Voß，一并致谢。**LPPL 第 1 条：运行 Work 不受限制 → 编译出的 PDF/SVG 是输出物，可用于产品；但修改 `.sty/.tex` 源码再分发触发第 6 条（改名 + 变更日志 + 附原始副本）**。策略：「只把编译产物转成 SVG/组件，不改宏包源码」 |
| [**@itkdm/open-lab-components**](https://github.com/itkdm/open-lab-components) — itkdm | **MIT** | ★10 · npm v0.1.1 | **仅 UI / 缩略图** | 零依赖 **HTML fragment 库**（非 React），210 组件 / 化学相关 35 个，SVG + `--cmp-*` CSS 变量、简笔示意风（无渐变 / 高光）；仅作 UI 元素与缩略图，不进实验台写实主视图 |
| [LabIcons](https://github.com/Center-for-Proteomics-and-Metabolomics/LabIcons) — CPM / 插画师 Manon Zuurmond | **CC-BY-4.0** | ★24 | 资产（**需署名**） | 专业科研器材插画；CC-BY 要求在图注 / 致谢中署名并说明改动 |
| [bioicons](https://github.com/duerrsimon/bioicons) — Simon Dürr | 平台 **MIT**；**单个图标各自 CC0/MIT/CC-BY** | ★1,795 | 资产（**逐个核验许可**） | **平台 MIT 不等于每个图标 MIT**；来源含 Servier（CC-BY 3.0）、DBCLS / TogoTV。必须建逐图标署名清单 |
| [Kenney Assets](https://kenney.nl/assets) — Kenney | **CC0 1.0**（官网 particle-pack 页标注 + 包内 `LICENSE.txt` 原文 + CC0 1.0 官方法典三级核实） | — | 资产（可入库） | 通用 UI / 音效 / 粒子贴图；CC0 可商用、署名非强制，与 LGPL-3.0 主链无冲突。**卡通风格不与出版级写实主调混用**，仅取通用音效与粒子贴图 |

## 8. 教学标准与集成（**整体后置长线**）

> 教学功能由使用方教师承担，教学层后置长线，不纳入前期阶段验收（见 `docs/01-Architecture.md`）。

| 项目 | 许可证 | 角色 | 说明 |
|---|---|---|---|
| [ltijs](https://github.com/Cvmcosta/ltijs) | Apache-2.0 | 长线备选 | LTI 1.3 Advantage Tool |
| [xAPI Spec](https://github.com/adlnet/xAPI-Spec) — ADL / 1EdTech | Apache-2.0 | 长线备选 | 学习行为数据格式 |
| [h5p-standalone](https://github.com/tunapanda/h5p-standalone) | MIT | 长线备选 | H5P 内容离线嵌入 |
| [VChemLab](https://github.com/sdeepak-dev/vchemlab) | MIT · ★0 | 参考借鉴 | 纯静态虚拟化学实验室的教学层数据结构参考 |
| [H5P core](https://github.com/h5p/h5p-php-library) | **GPL-3.0** | **参考（隔离）** | 不纳入主链 |
| [PhET](https://github.com/phetsims) — 科罗拉多大学 | **GPL** | **参考（隔离）** | 不纳入主链；官方明确「定制现有 sim 须遵守 GPL」 |

## 9. 隔离 / 不纳入（不链接、不并入构建产物）

| 项目 | 许可 | 状态与理由 |
|---|---|---|
| [**Sandspiel**](https://github.com/MaxBittker/sandspiel) | MIT · ★3,227 | 不纳入产品链路。其内部 [PavelDoGreat/WebGL-Fluid-Simulation](https://github.com/PavelDoGreat/WebGL-Fluid-Simulation)（MIT）流体代码一并致谢 |
| [The Powder Toy](https://github.com/The-Powder-Toy/The-Powder-Toy) | GPL-3.0 · ★5,411 | 许可证层面兼容，但依选型决策不纳入主链，仅只读设计参考 |
| [tptmp](https://github.com/The-Powder-Toy/tptmp) | **AGPL-3.0** | **严格隔离**，完全不碰 |
| [Chemistry Development Kit (CDK)](https://github.com/cdk/cdk) | LGPL-2.1 · ★614 | 仅作参考，未纳入选型 |
| [Jmol / JSmol](https://github.com/BobHanson/Jmol-SwingJS) | LGPL-2.1 · ★63 | 仅作参考，未纳入选型 |

## 10. 数据/方法来源（对标与调研）

- NB实验室功能对标资料来自其 [官网](https://www.nobook.com/index.html)、[价格页](https://www.nobook.com/price.html)、[NB化学实验资源页](https://hx.nobook.com/index.html)、应用商店官方描述与百科词条。**只采信一级来源**，推广稿中的「几万种物质」「免费版 20%」等未证实表述一律不采信。**本项目不复用其任何代码、素材、商标或界面设计**。

### 10.4 固相形态与传热的常数来源（016 补章）

| 常数 | 取值 | 出处与适用域 |
|---|---|---|
| 水动力黏度 `μ` | 0.890 mPa·s（25 ℃） | NIST Chemistry WebBook（Water, liquid viscosity）。Stokes 式与 014 沉淀沉降同式同常数，全库只有这一份 μ |
| `phi_gel` 针状/枝晶 | 0.12 | 悬浮体屈服应力起始区间 φ ≥ 0.2–0.3（Castruccio et al. 2010；Del Gaudio et al. 2013）与临界固相分数 Φc ≈ 0.33–0.40（Liu et al., *J. Non-Cryst. Solids* 493:65, 2018）之间的**枝晶骨架**下限：长径比 > 10 的针晶在更低固相分数就搭成网 |
| `phi_gel` 片状 | 0.18 | 同上，长径比 3–10 |
| `phi_gel` 等轴（立方/八面体/柱状） | 0.30 | 同上，等轴悬浮体在 Φc ≈ 0.3 附近失去流动性 |
| 水热导 `k_l` | 0.6 W/(m·K) | CRC Handbook of Chemistry and Physics（water, 25 ℃） |
| 晶体热导 `k_s` | 卡上 `thermal_coefficient_W_mK`，缺省 1.0 | 缺省值标 `estimated`（多数离子晶体 0.6–2 W/(m·K)），有实测的卡直接给实测值 |
| 混合相热导 | Maxwell–Eucken（球形夹杂） | Maxwell, *A Treatise on Electricity and Magnetism*（1873）的体积分数有效介质式；Eucken 1932 推广到热导。适用域： dilute–moderate φ（< 0.5）、无对流 |

> **Stokes 的适用域**：本片用全区间 Stokes 式（未做 Re 修正），1 mm 晶体的终端速度算出 905 mm/s 明显高于真实值（Re ≈ 900，拖曳已进入 Newton 区）。这不影响「细晶悬、粗晶沉」的**排序**与「没给速度就不动」的约束，但会让 1 mm 晶体的沉降时间偏短约一个数量级。Re 修正（Schiller–Naumann）已在 018 的液-液乳化链 `immiscible.py` 落地（粗液滴改用连续阻力关联，避免超音速）；014 沉淀的沉降出口仍用全区间 Stokes，两处口径差异各有适用域，改动任一处须单独核对其 Re 区间。

### 10.6 液-液界面物理与滤饼常数（018）

| 常数 / 物性 | 取值 | 出处与适用域 |
|---|---|---|
| 液体石蜡 密度 | 0.86 g/mL（20 ℃） | Merck Ph. Eur. 1.07160；Merck Index 14, 7023（规格范围 0.827–0.890） |
| 液体石蜡 动力黏度 | 170 mPa·s（20 ℃） | Ph. Eur. 规格范围 110–230 mPa·s |
| 液体石蜡 折射率 | n20/D 1.467 | ChemicalBook CB00128922；Merck Index 14 |
| 液体石蜡 表面张力 | ≈31 mN/m | 矿物油量级近似，仅用于界面物理派生，不进化学账 |
| 液体石蜡 比热 | — | 查 CRC / 供应商 DSC 无权威源 → 不填、不做油浴加热（只做分层） |
| 水 光学物性 | n=1.333、γ=72.75 mN/m、μ=1.002 mPa·s | CRC Handbook（water, 20 ℃），液-液界面物理源 |
| Fresnel 正入射反射率 | `R₀=((n_a−n_b)/(n_a+n_b))²` | 菲涅耳方程（Born & Wolf, *Principles of Optics*）；渲染用 Schlick 近似从掠射角放大 |
| Antonow 界面张力 | `γ_AB ≈ |γ_A−γ_B|` | Antonow 规则（1907），不相溶液体界面张力近似 |
| 毛细长度 | `l_c=√(γ/(Δρ·g))` | 毛细静力学标准式；给弯月面上翘尺度 |
| Schiller–Naumann 阻力 | `Cd=24/Re·(1+0.15·Re^0.687)`（Re<1000）、牛顿区 Cd=0.44 | Schiller & Naumann 1935；Clift, Gauvin & Grace《Bubbles, Drops and Particles》1978 |
| Hinze 最大稳定液滴 | `d_max=0.725·(γ/ρ_c)^(3/5)·ε^(−2/5)`，d32≈0.5·d_max | Hinze 1955；Van & Mason 1984（C_h≈0.725±0.05） |
| 搅拌功率数 | Np≈1.8（湍流平板桨）、层流 Np=60/Re | Hall《Rules of Thumb for Chemical Engineers》2018 p.104–105 |
| 漏斗锥面面积 | `A_cone=π·r·l`，φ60 漏斗≈5654.9 mm² | 器型几何（口径 φ60、60° 锥角 → 母线 60 mm）；滤饼厚度 `h=m/(ρ_bulk·A_cone)` 的分母 |
| 湿饼堆密度 | 优先卡上 `bulk_density_g_ml`（SiO₂ 1.4）；无则 `0.55·ρ_crystal` | 湿饼堆密度近似，待实测（D-017-04） |
| 苯甲酸苄酯 物性 | ρ=1.118 g/mL @20 ℃、n20/D=1.568、γ=45.95 mN/m、μ=8.45 mPa·s、practically insoluble in water、熔点 17–20 ℃ | ChemicalBook CB00134955；Merck Index 14,1127；CAS 120-51-4（密度 > 1 → 重有机相沉底，物理后果由通用规则派生） |
| 煤油 物性 | ρ=0.80 g/mL @25 ℃、n20/D=1.436、μ=1.92 mPa·s @20 ℃、γ 取文献 23–32 mN/m 中值 27.5、平均摩尔质量 ≈170 g/mol（混合物量级估算） | ChemicalBook CB6854421；F. M. White, *Fluid Mechanics*, Table A.3（黏度）；Nanomaterials 2020, 10(1), 86 Table 1（表面张力区间）；CAS 8008-20-6 |
| 大豆油 物性 | ρ=0.917 g/mL @25 ℃、n20/D=1.4743、μ=50.09 mPa·s @25 ℃、γ=27.6 mN/m @30 ℃、平均摩尔质量 ≈880 g/mol（三油酸甘油酯量级估算） | ChemicalBook CB2703220；中国药典大豆油（相对密度 0.916–0.922、折光率 1.472–1.476）；化救通物性条目（黏度/表面张力）；CAS 8001-22-7 |
| 滤饼排液常数（018 返修） | `CAKE_KC_COEFF=180`、`CAKE_POROSITY=0.4`、`CAKE_WATER_VISCOSITY_PA_S=1.002e-3`、`CAKE_WATER_DENSITY_KG_M3=1000`、`CAKE_GRAVITY_M_S2=9.81`、`CAKE_DRAIN_OBS_S=0.25`、`CAKE_RETENTION_GAIN=0.5` | Kozeny–Carman 标准常数 180（Carman 1937）；孔隙率 0.4 为细滤饼典型值；水黏度/密度 CRC Handbook（20 ℃）；`t_obs=0.25 s` 为装置物理拍（与 `BenchScene` 驱动同源）；`GAIN=0.5` 为模型取值（持液随厚度增幅上界 1.5×，只进表现层权重 `w`，不进化学账） |
| 粉体堆密度兜底 `1.27` | 1.27 g/mL（仅当 `cake_g` 无法给出厚度时，`lab.ts filterTick` 显示派生兜底） | 典型硅酸盐粉体堆密度 1.2–1.4 g/mL 中值（工程经验区间），只影响厚度显示，不进任何化学断言 |
| 互溶族与连续相判据（018 第三轮返修 N1/N2） | `ORG_VOLUME_MAJORITY=0.5`（族内有机体积占比过半标 organic）；互不相溶等价类按 `immiscible_with` 建族；连续相取体积分数最大层 | 苯甲酸苄酯「与油类混溶 / Miscible with ... oils」（ChemicalBook CB00134955；Merck Index 14,1127）→ 煤油与苯甲酸苄酯合成一有机相（体积加权 ρ≈0.959），故三液体同杯真实为两相而非三层；Ostwald 乳状液法则（体积占优相成连续相）；`0.5` 为几何多数判据，非化学事实 |

## 10.5 运行时与构建直接依赖（spec-015 阶段 F 补登）

> 本节是「U ⊆ D」门禁（`tests/license-scan/coverage.py`）的登记面：U 由 `pnpm-lock.yaml`
> 与 `uv.lock` 的**直接依赖**派生，逐个必须在本文件有条目。传递依赖不进本节——它们由
> `tests/license-scan/scan.py` 的许可证白名单覆盖。核实日期 **2026-12-06**。

| 依赖 | 许可证 | 角色 | 用途 |
|---|---|---|---|
| [colour-science](https://github.com/colour-science/colour) | **BSD-3-Clause** | 直接集成（Python） | CIE 1931 2° 观察者、D65、XYZ↔sRGB、Lab 色域裁剪；溶液颜色管线（015）。**不自研色度学** |
| [fastify](https://github.com/fastify/fastify) | **MIT** | 直接集成 | gateway HTTP 服务 |
| [@fastify/websocket](https://github.com/fastify/fastify-websocket) | **MIT** | 直接集成 | 容器状态订阅通道 |
| [tsx](https://github.com/privatenumber/tsx) | **MIT** | 构建/测试工具 | 直接运行 TS（CI 单测与开发脚本） |
| [json-schema-to-typescript](https://github.com/bcherny/json-schema-to-typescript) | **MIT** | 构建时生成 | schema → `packages/protocol/src/generated/*.d.ts`（单一契约源） |
| [Vite](https://github.com/vitejs/vite) / [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react) | **MIT** | 构建工具 | 前端开发服务器与产物构建 |
| [React](https://github.com/facebook/react) / [react-dom](https://github.com/facebook/react) | **MIT** | 直接集成 | UI 渲染层 |
| [three.js](https://github.com/mrdoob/three.js) / [@types/three](https://github.com/DefinitelyTyped/DefinitelyTyped) | **MIT** | 直接集成 | 2.5D 台面渲染；类型定义随 `@types`（MIT） |
| [zustand](https://github.com/pmndrs/zustand) | **MIT** | 直接集成 | 台面状态容器 |
| [pinyin-pro](https://github.com/zh-lx/pinyin-pro) | **MIT** | 直接集成 | 柜内试剂/器材检索：中文名取拼音首字母（`cyan` 等缩写检索） |
| [@dimforge/rapier2d-compat](https://github.com/dimforge/rapier) | **Apache-2.0**（兼容 LGPL-3.0） | 直接集成 | 2D 台面刚体（1/120 s 固定步；WASM 随包，可自托管离线）。取代 cannon-es：2D 专用、确定性、休眠与堆叠稳定（2026-12-13 返修） |
| [TypeScript](https://github.com/microsoft/TypeScript) / [@types/node](https://github.com/DefinitelyTyped/DefinitelyTyped) / [@types/react](https://github.com/DefinitelyTyped/DefinitelyTyped) / [@types/react-dom](https://github.com/DefinitelyTyped/DefinitelyTyped) | **Apache-2.0** / **MIT** | 构建时 | 类型检查与 Node 类型定义 |

### 光谱数据（015）

| 资产 | 许可 / 性质 | 取证方式 |
|---|---|---|
| `content/optics/species_spectra.json`（记录数与物种见该文件；**不在文档复写数量**） | 逐条 `source.ref + endpoint + license + snapshot_date + sha256`。数值属**事实性数据**，不复制图表；`license` 记录的是「以什么身份引用」（reference values / public domain / vendor specification / CC 系） | 每条记录带 `method` 四级（measured / computed / band_model / from_color）与 `confidence`（verified/approximate/estimated）；`sha256` 是记录内容哈希，由 `tools/stamp-spectra.py` 生成，`tests/optics` 校验一致 |
| `content/optics/flame_lines.json`（元素与条目见该文件；**不在文档复写数量**） | 逐元素 `source.kind + ref + endpoint + license + snapshot_date + sha256`。原子线波长与电弧强度取自 [NIST Atomic Spectra Database / Handbook of Basic Atomic Spectroscopic Data](https://physics.nist.gov/PhysRefData/Handbook/)（US Government work，**public domain**）；分子带位置与发光体归属取参考书事实值——Pearse & Gaydon, *The Identification of Molecular Spectra*；Conkling & Mocella, *Chemistry of Pyrotechnics*（只引数值，不复制图表） | `relative_intensity` 由 `tools/stamp-flame-lines.py` 按 Boltzmann 因子从 `reference_temperature_K` 换算到 `flame_temperature_K` 后复算；`sha256` 是元素记录内容哈希，`tests/optics` 与 `validate:flame-hash` 校验一致 |

> `colour-science` 与光谱数据均只用于「算颜色」，不影响任何平衡计算；`colour-science` 缺失时颜色链路降级为「无颜色指令」，杯子保持透明而不是发一条假色。

### 结晶与成核参数（016）

| 资产 | 许可 / 性质 | 取证方式 |
|---|---|---|
| `content/rules/neutralization/compounds/*.json` 的 `properties.nucleation`（溶液域 `gamma_mJ_m2` / `sigma_star`；熔体域 `gamma_melt`） | 逐条 `gamma_source` + `level ∈ {measured, derived}`；**没有 estimated 参与定量验收** | **分域取证**（`D-016-11`）：溶液域用 **Mersmann 关联式** `γ = 0.414·k_B·T·(N_A·ρ_c/M)^(2/3)·ln(c_sol/c_eq)`（Mersmann, *Crystallization Technology Handbook*, 2nd ed., 2001），从溶解度曲线与晶体密度算出；熔体域用 **Turnbull 关系** `γ = k·ΔH_fus/(N_A^{1/3}·V_m^{2/3})`（k=0.32；Turnbull & Fisher, *J. Chem. Phys.* 17, 71, 1949），读卡上 `melting.enthalpy_J_per_g` 与晶体密度。**两式算的不是同一个界面**——Turnbull 是「晶体/自身熔体」（60–110 mJ/m²），Mersmann 是「晶体/稀溶液」（2–18 mJ/m²），实测比值 1.19–10.2 倍，因此**不作交叉校验、不要求相等、不互相替代**，只各自与所属域的实测值对拍（溶液域 vs 实测 MSZW 反推 σ\*：KNO₃ 0.026 vs 0.035 = 1.35×；熔体域 vs 实测 γ：SAT 65.9 vs 55.6 = 1.19×）。`measured` 值取自 Wei & Ohsasa, *J. Cryst. Growth* 312, 2010（SAT 55.6 mJ/m²，由 89 K 最大过冷度反推）与晶体成核标准数据表（KNO₃ 3.0 mJ/m²，同表 AgNO₃ 2.5、NaNO₃ 1.5） |
| σ\* 的 CNT 成核率常数（016） | 常数取经典成核理论的标准量级，逐条在 `tools/derive-nucleation.py` 里带注释 | `A = 1e33 m⁻³·s⁻¹`（均质成核前因子，稀溶液典型值 1e30–1e35，取中位）；`J_thr = 1e6 m⁻³·s⁻¹` = 1 cm⁻³·s⁻¹（「每秒每立方厘米出现一个核」正是 MSZW 实验的判据）；`T_ref = 298.15 K`（σ\* 的参考温度，与溶解度曲线同基准）。σ\* 由 `B = 16πγ³v²/(3k³T³)`、`ln S* = sqrt(B/ln(A/J_thr))` 现场复算（`v = M/(ρ_c·N_A)` 是**每分子体积**，不是摩尔体积——差一个 `N_A²`），**不是卡上填的常数**——八张卡的 σ\* 分别为 0.026/0.35/0.48/0.63/1.24/1.61/20.94/54.48，任何一个都能用对应 γ 与 v 重算出同一数字 |
| 结晶与提纯里的工程常数（016） | 无外部数据可引，属**模型取值**；逐条在定义处写量级依据，不写成「拍出来的数」 | `NUCLEUS_MASS_G = 2e-3 g`（0.02 mm 晶核实际只有 ~4e-9 g；取 2 mg 是**渲染下限**——再小屏上不可见，再大则一次成核就吃掉可观的过饱和度。这是可视化的下限，不是物理成核质量）；`solid_cp_J_per_gK = 0.8`（盐类晶体比热常见 0.7–1.0 J/(g·K)，卡上暂无逐物质 cp；只影响干固体的升温快慢，量级差 < 2 倍，不改变相变顺序）；`BATH_HEAT_LOSS_W_PER_M2K = 400`（水自然对流 200–1000，Incropera *Fundamentals of Heat and Mass Transfer* 表 1.1；烧杯外壁在水浴中常取 300–600。取 400 → 80→20 ℃ 约 3 min，与真实冰浴同尺度；用空气的 12 会变成等三小时）；`SPLASH_CARRY_FRAC = 0.35`（暴沸带液比，上限 2 % 体积/拍；见 `D-016-09`）；`SPLASH_STIR_MIN_RAD_S = 2.0 rad/s`（≈0.3 r/s，肉眼能看出在转的下限）；`HOLDUP_ML_PER_G = CAKE_HOLDUP_ML_PER_G = 1.2 mL/g`（细滤饼持液 1–2 mL/g 的工程典型值，絮体取中位；只进洗涤与滤饼质量，不进化学） |
| 三物质的熔化温度与潜热（016，供 Turnbull 与相变平台） | 事实性热化学数据，逐条 `melting.source.ref` | KNO₃：334 ℃ / 9.80 kJ·mol⁻¹ = 96.9 J/g（CRC Handbook 97th；Ullmann 另给 11.9 kJ/mol，取 CRC。`modeled=false`——无水熔盐属非水体系，本片只登记数据供审计）；明矾 KAl(SO₄)₂·12H₂O：92.5 ℃ / 250 J/g（PCM 文献 DSC 区间 232.4–261.3 J/g，同元熔化，熔体即 54.4 wt% 浓溶液）；Na₂S₂O₃·5H₂O：48 ℃ / 209.3 J/g（Gu et al. 2024；Liu et al. 2019 给 48.5 ℃ / 209.0 J/g）；冰：0 ℃ / 333.55 J/g（IAPWS-95 / CRC） |
| `content/phase-diagrams/naoac-water.json` | 相图数值属**事实性数据**（液相线、共晶点 −18 ℃ @ 23.3 wt%、peritectic 58 ℃ @ 58.0 wt%），逐段带 `branch` 与来源 | 液相线按 `branch ∈ {ice, hydrate, anhydrous}` 分段；三水合物化学计量 60.28 wt% 与 58 ℃ 饱和溶解度 58.0 wt% **本就不同**（不一致熔化），两组数据都保留、各带口径标签，由相图连接而非人工对齐（D-016-02） |
| 溶解度为 `g 无水物 / 100 g 水` 还是 `g 水合物` | 逐卡 `solubility_basis` 枚举 + `hydrate_waters`；门禁断言「水合物质量 ÷ 摩尔质量 → 无水物质量」的换算路径存在 | 旧实现拿「g 水合物」直接比无水物曲线，36 g 胆矾本应全溶却剩 13.36 g（37 % 系统性错误）。字段化 + 门禁后，同一错误无法再引入 |

## 11. 构建与诊断工具（不并入产品构建产物）

| 工具 / 成品 | 许可证 | 用途 |
|---|---|---|
| Rust `wasm32-unknown-unknown` target（[rsproxy.cn 镜像](https://rsproxy.cn)） | Rust 工具链（MIT/Apache-2.0 双许可） | 编译 Rust→WASM 现象内核 |
| Node.js 原生 `WebAssembly` API | Node（MIT） | 实例化 WASM、帧预算测量 |
| [Xvfb](https://www.x.org/releases/) + Chrome SwiftShader | X.Org / MIT 系 | 无头环境真实 WebGL |
| [anaconda.org API](https://api.anaconda.org) + `zstd` | 服务 / BSD | 绕开 repodata 直取 conda 单包 |
| `readelf` / `ldd`（binutils / glibc） | GPL / LGPL（**仅作诊断工具，不链接进产品**） | ELF 动态链接核验 |
| [CC0 1.0 官方法典](https://creativecommons.org/publicdomain/zero/1.0/legalcode.txt) | CC0 | Kenney 许可证核实一手依据 |
| [Microsoft Learn · WSL 跨文件系统](https://learn.microsoft.com/en-us/windows/wsl/filesystems) | 文档 | Windows 部署清单依据 |
| REUSE / scancode-toolkit / pip-licenses / licensecheck | Apache-2.0 组合 / MIT | 许可证门禁候选（复用现成工具） |
| [ts-morph](https://github.com/dsherret/ts-morph) | **MIT** | 开发期门禁：TypeScript 真实 AST 精确识别「拆拼写死结论量」（`tests/gates/ast_paradigm_tsmorph.mjs`），补 Python 文本基线盲点；不并入产品构建产物 |

> 诊断类 GPL 工具（`readelf` / `ldd`）仅用于核验，不随产品分发、不进入主链，不触发 LGPL/GPL 组件选型问题；所有事实取自官方 API / LICENSE 原文。

---

## 合规义务速查

| 义务 | 涉及资产 | 落地方式 |
|---|---|---|
| **LGPL-3.0 双文本 + 显著声明** | 主项目 | `LICENSE` + `LICENSE.GPL-3` + `LICENSE.LGPL-3` + `NOTICE` |
| **动态链接 / 库可替换 / 允许逆向调试 / 附 LGPL 全文** | **reaktoro-service (LGPL-2.1)** | 独立微服务；进程隔离不免除义务，运行时可替换、不静态编入主二进制；CI `lgpl-link-check` 校验服务镜像内的动态链接与可替换性；conda 单包不含 LGPL 全文，服务镜像须随附 `LICENSE.LGPL-2.1` |
| 保留版权声明 + 引用论文 | RDKit (BSD-3)、3Dmol.js (BSD-3) | About 页 + `assets/attribution/`；3Dmol.js 引用其 Bioinformatics 论文 |
| **署名 + 声明改动** | LabIcons (CC-BY-4.0)、bioicons 中 CC-BY 图标、tikz-chemlab / pst-labo (LPPL) | 逐资产署名清单；图注 / 致谢页注明 |
| **相同方式共享（SA）** | ord-data (CC-BY-SA-4.0) | **统一独立仓 `data-thirdparty/ord/` 物理分离**，主仓仅 submodule；衍生规则表单独署名并保留 SA 声明；只抽取事实性反应式与条件 |
| **改源码需改名 + 变更日志 + 附原件** | tikz-chemlab 宏包源码 (LPPL-1.3c Clause 6) | 不 fork 源码，只转译编译输出物 |
| **不纳入（选型决策）** | The Powder Toy / PhET / H5P core (GPL-3.0) | 只读参考，不并入主链 |
| **严格隔离** | tptmp (AGPL-3.0)、GPLv2-only | 完全不碰；CI 白名单禁止 |
| 限流与礼貌抓取 | PubChem PUG-REST | ≤ 5 req/s，批量走官方下载通道 |
| star 标快照 | 全部指标 | 统一标注「2026-11-14 动态快照」，不把动态数当固定事实 |

> 以上为工程判断，**非法律意见**。商业化前建议就 ① CC-BY-SA 数据衍生规则表边界、② LPPL 输出物商用、③ CC-BY 署名充分性、④ 公开点名对标的比较广告合规 四项做一次法务确认。

---

**再次感谢所有维护者与贡献者。** 如果本项目或这份清单对你有用，请给上面这些仓库点 ⭐，并在自己的产品 About 页保留它们的名字。
