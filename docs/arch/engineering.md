> 本文件是 `01-Architecture.md` 的专题分册：**只在需要时读**。索引与路由见 `01-Architecture.md`，文档地图见 `docs/docmap.json`。
> 内容与 01 同源、口径未变；改动按 `03-DocDD-Process.md` 第六节分级。

# 工程结构（pnpm Monorepo）

```
open-chem-lab/
├── AGENTS.md  README.md  CREDITS.md  CONTRIBUTING.md  SECURITY.md
├── LICENSE  LICENSE.GPL-3  LICENSE.LGPL-3  NOTICE
├── schemas/            # JSON Schema 单一事实源(各语言类型由此生成)
├── content/            # 人工精校真实反应库(核心自研资产)
│   ├── rules/          # 按体系分目录的 YAML 参数
│   ├── golden-cases/   # 黄金用例（数值正确性对拍回归）
│   ├── ai-crosscheck/  # AI 独立对拍记录 + 权威 .dat 只读快照（基线库）
│   └── db/             # overlay/ 人写增量段 → materialized/ 构建产物与 manifest（014 起）
├── packages/           # [已存在] = 当前在库；[规划] = 目标态、未建，勿 import
│   ├── protocol/       # [已存在] TS：现象/台面/操作/容器状态契约与类型(最底层，不依赖任何包)
│   ├── solver-worker/  # [已存在] Python 3.11 动态定量求解（常驻 worker 进程）
│   ├── reaktoro-service/ # [已存在] 独立微服务(conda + UDS/protobuf)
│   ├── wasm-view/      # [已存在] Rust→WASM 容器内现象
│   ├── web-ui/         # [已存在] React + Three.js 2.5D 实验台/HUD/图鉴（内部模块：scene/ · hud/ · lab/）
│   ├── gateway/        # [已存在] Fastify REST+WS + src/scheduler.ts（009 自适应调度，独立模块可替换）
│   ├── speciation/  reaction-library/  phenomenon/  apparatus/  # [规划] 按切片需要落地
│   └── save/  data-pipeline/  shared/  (teaching/ 长线)  # [规划] save 机制已废，勿按旧范式重建
├── tools/asset-pipeline/   # 美术资产转换
├── tools/materialize-rules.py      # 构建期物化 content/rules → content/materialized
├── tools/build-database.py         # 构建期合并 基线.dat + overlay → content/db/materialized（014 起）
├── tools/doc-hygiene-check.py      # 文档纯净门禁（单一状态 + 无过程痕迹 + 正向规格）
├── assets/                 # 资产产物 + attribution/
├── deploy/                 # docker-compose / Dockerfile / .env.example / README-windows.md
├── tests/                  # e2e(部署可达) / golden-cases / schema-validate / evidence-check / asset-attribution / content-consistency(UI-事实层闭合) / bench-physics / thermal-physics / scheduler / bench-snapshot / paradigm-redline / license-scan
└── docs/                   # 本真理源 + Roadmap + DocDD + specs/
```

**依赖规则**：`protocol` 最底层不依赖任何包；`solver-worker`(Python) 与 `wasm-view`(Rust) 经协议 JSON 通信、互不 import；`web-ui` 不直连求解库、一律经 gateway；任何包不得引入 AGPL/GPLv2-only 依赖；`content/` 是数据、由 reaction-library 运行时加载、不被代码 import。

**包名以本节为准**：本目录树是目标态蓝图与现行实现的总和。实现时若需偏差（改名/新增/省略/调整），先询问用户并同步本节，**不得擅自偏离**——真理源与仓库现实的一致性靠这条规则保证，无需事后核对。

**部署（单机自托管，Docker Compose）**：最小部署 = `web + gateway + solver-worker + postgres + 本地卷`；reaktoro-service 为可选占位服务（显式 `--profile reaktoro` 启用），经本机 UDS/回环通讯；前后端常驻。双平台硬约束：`.gitattributes` 强制 LF、路径统一小写 snake_case、卷挂载/端口可配、容器非 root、TeX 转换全程在 Docker 内。运行期可无外网，但本地服务器必须在线（**不提供断网可玩**）。

---
