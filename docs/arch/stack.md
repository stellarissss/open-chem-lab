> 本文件是 `01-Architecture.md` 的专题分册：**只在需要时读**。索引与路由见 `01-Architecture.md`，文档地图见 `docs/docmap.json`。
> 内容与 01 同源、口径未变；改动按 `03-DocDD-Process.md` 第六节分级。

# 技术栈与求解链

| 层 | 选型 | 许可 |
|---|---|---|
| 语言 | TypeScript 5.x（前端/网关）、Rust（WASM）、**Python 3.11 + 固定 lockfile**（求解） | — |
| 包管理 | pnpm workspace / Cargo / uv·Poetry，lockfile 入库 | — |
| 前端 | React + Vite + Zustand + **Three.js 0.187**（正交 2.5D 场景、程序化几何、PBR 材质、后处理）+ **`@dimforge/rapier2d-compat`** 0.21（台面刚体，WASM 随包） | MIT / ISC / Apache-2.0 |
| **定量求解** | **phreeqpython（水溶液平衡主引擎，Apache-2.0）**、SciPy LSODA/BDF（刚性积分，BSD-3）、chempy（对拍，BSD-2）、Cantera（燃烧/爆炸瞬态动力学，BSD-3）、pyequion2（BSD-3）、**reaktoro-service 独立微服务**（多相/高温高压/燃烧爆炸平衡终态，LGPL-2.1） | 全链兼容 LGPL-3.0 |
| 化学结构 | RDKit / Kekule.js / SmilesDrawer / RDKit.js | BSD-3 / MIT |
| 物性 | chemicals / thermo / CoolProp | MIT |
| 分子 3D | 3Dmol.js（唯一 3D 用途） | BSD-3 |
| WASM | wasm-pack + wasm-bindgen（现象指令→表现参数的确定性变换；**不承担渲染**） | — |
| 网关 | **Fastify (Node/TS)**（REST + WS + 鉴权） | MIT |
| 数据库 / 缓存 | PostgreSQL（可选 RDKit Cartridge）/ Redis | — |
| 美术资产 | Three.js 正交 2.5D 程序化器材几何（主）、ambientCG CC0 1K PBR 微表面贴图（降采样 512px）、SVG 派生局部高度/法线/粗糙度贴图、主场景同源离屏缩略图；tikz-chemlab 编译输出物与自绘 SVG 供柜卡线稿 | CC0-1.0 / LPPL-1.3c（仅编译输出物） |

**求解职责二分**：phreeqpython 承担一般水溶液/电解质体系（绝大多数反应）；reaktoro-service 承担多相/固相/气相、高温高压、复杂体系平衡终态；燃烧/爆炸的**瞬态动力学**由 Cantera 负责。**主链是唯一事实源入口**，两服务不并行重复求解同一体系。数值步长由 SciPy LSODA/BDF 的局部误差 + `rtol`/`atol` 决定、内置刚性检测自动切 BDF↔Adams，**无硬编码时间阈值**（CVODES 为可选加速）。

**渲染架构（2.5D，013 落地，高精细写实）**：浏览器表现层 = **Three.js 正交场景 + React DOM HUD**。世界单位 **1 unit = 1 mm**，器材由 `apparatus` 卡参数经 `LatheGeometry` / `ExtrudeGeometry` 生成（比例天然真实，杜绝统一尺寸框与 SVG 拉伸失真），表面叠加 ambientCG CC0 PBR 法线/粗糙度贴图与 SVG 派生局部细节贴图（刻度、铭牌、滚花、耐火砖、百叶、网格），玻璃与液体用 `MeshPhysicalMaterial`（默认档：低不透明度 + clearcoat 高光；transmission 为可选高质量档，见 `04` §4.1），气泡/溅落/沉淀用 GPU 实例化粒子，边缘线稿由深度+法线后处理生成；抽屉卡片缩略图由主场景同源离屏渲染产出（72 px PNG dataURL）。渲染循环与求解解耦：`container_state` 到达只更新视觉状态，按 rAF 渲染。可缩放/平移但不旋转，保持正立面 2D 布局语义。**视觉参数、材质基线、性能预算与视觉验收基线一律以 `04-Visual-Spec.md` 为准**，不在本文件复写。

**刚体（2.5D，独立于求解）**：台面实体由 `@dimforge/rapier2d-compat` 在 **XY 平面**推进（1/120 s 固定步、单帧 ≤ 4 子步），位形写回 `pose{x_mm, y_mm, rot_rad}`，与 `stage.ts` 的 body→mesh 同步层对接、不改渲染管线。刚体层只报告两件事：`spillFrom(id, mL)` 与 `breakVessel(id, cause)`；溶质按当前浓度由容器状态层扣减，刚体不碰求解。**不做**台面流体、不做 z 向自由度、不做 3D 刚体（理由见 `arch/physics.md` §1.7）。

**刻意不引入**：Neo4j、Kafka、Elasticsearch、Kubernetes、独立 ML 服务、Nx/Turbo、Yjs、Service Worker/IndexedDB —— 单机自托管是硬门槛，每多一个组件都增加部署与运维成本。

---
