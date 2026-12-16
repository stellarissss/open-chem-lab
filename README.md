# ST Crucible · 《ST实验室》

> **一个专业、好玩的开源仿真化学实验室。** 只做实验台，一切按实验室规格来；对标闭源产品「NB实验室」，以超越为长期目标（当前维度与状态见 [docs/arch/positioning.md](docs/arch/positioning.md)）。
> 仓库名 `open-chem-lab` ≠ 产品名。

[![License](https://img.shields.io/badge/License-LGPL%203.0-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%2B%20Linux-green.svg)](docs/01-Architecture.md)

---

## 这是什么

一个**开源、可自建服务器部署**的交互式仿真化学实验室：**以物质为本体的自由写实 2.5D 实验台**——器材自由拖放摆放，像在真实实验室里一样手动完成取放、倾倒转移、加热、称量配液等一切操作；容器状态由真实化学法则**实时求解演化**，涌现与探索来自海量物种网络与你的未知；**错误操作的后果如实发生，绝不阻止你**。当前能力进度见 [docs/02-Roadmap.md](docs/02-Roadmap.md) 与各切片 spec。

它不是像素落沙游戏，也不提供虚构物质、自制规则或 MOD 工坊。「超自由」的精确含义：

> **写实台面上器材自由拖放、玩家手动操作一切，物质按真实物理化学法则实时相互作用、后果如实发生**——引擎是确定性物理化学，惊喜来自你不知道混合会发生什么。

产品定义、技术栈、能力清单、红线与对标口径的权威表述自 **[docs/01-Architecture.md](docs/01-Architecture.md)** 索引起，正文见 [docs/arch/](docs/arch/) 与 [docs/decisions/](docs/decisions/)；进度见 **[docs/02-Roadmap.md](docs/02-Roadmap.md)**；开发流程见 **[docs/03-DocDD-Process.md](docs/03-DocDD-Process.md)**。

## 快速开始

仓库提供单机自托管的仿真化学实验室（前后端常驻 + Docker Compose）：

```bash
cp deploy/.env.example deploy/.env        # 按需修改端口与本地开发口令
docker compose -f deploy/docker-compose.minimal.yml up -d --build
# 浏览器打开 http://localhost:8080 进入实验台；停止用 ... down
```

具体环境要求、运行命令、开发构建与部署细节见 [deploy/README-windows.md](deploy/README-windows.md) 与 [docs/01-Architecture.md](docs/01-Architecture.md)。

> **当前进度、已实现能力、下一步**一律以 [docs/02-Roadmap.md](docs/02-Roadmap.md) 为准；技术栈与数据模型见 [docs/01-Architecture.md](docs/01-Architecture.md)；开发流程见 [docs/03-DocDD-Process.md](docs/03-DocDD-Process.md)。本 README 不复述这些易变内容。AI/开发者入口：`AGENTS.md`（开工五步）→ `docs/01-Architecture.md` §七 路由表（按任务勾必读）→ 当前 spec；定义分散在 `docs/arch/`（专题）与 `docs/decisions/`（裁决），用 `pnpm docs:find <词>` 定点检索，不必通读。

## 文档导航

| 文档 | 内容 |
|---|---|
| [AGENTS.md](AGENTS.md) | AI 第一站：现场指针、当前焦点、硬约束 |
| [docs/01-Architecture.md](docs/01-Architecture.md) | **真理源索引**：使命与优先级、红线摘要、路由表；正文在 [docs/arch/](docs/arch/) 与 [docs/decisions/](docs/decisions/) |
| [docs/02-Roadmap.md](docs/02-Roadmap.md) | 当前进度、阶段、薄切片清单、下一步 |
| [docs/03-DocDD-Process.md](docs/03-DocDD-Process.md) | 开发流程：作业规范、六步闭环、spec 写法（含「档案」节）、变更分级 |
| [docs/04-Visual-Spec.md](docs/04-Visual-Spec.md) | **视觉与操作规格**：标尺、材质、现象参数、HUD、操作手感、视觉验收基线 |
| [docs/specs/](docs/specs/) | 切片规格：已完成 spec + 下一切片粗稿 |
| [CREDITS.md](CREDITS.md) / [NOTICE](NOTICE) | 开源依赖致谢、逐项许可证、LGPL 显著声明 |
| [deploy/README-windows.md](deploy/README-windows.md) | Windows / WSL2 部署指南 |

## 许可证与免责

- **本项目代码**：[LGPL-3.0](LICENSE)（`LICENSE` + `LICENSE.GPL-3` + `LICENSE.LGPL-3` 三份构成完整交付）。第三方组件与数据各保留原许可证，见 [CREDITS.md](CREDITS.md)、[NOTICE](NOTICE)、`assets/attribution/`。
- **库可替换**：LGPL 库以动态链接、运行时可替换形态接入，允许自用修改、替换与逆向调试。
- **科学准确性**：事实层恪守诚实计算（实时求解、不虚构、不硬编码、来源锚定）；本产品是以娱乐与自由探索为主、兼有学习价值的科学仿真软件，**不是实验级数据源**；界面常驻「现实操作勿模仿」。教学功能为长线附加内容，由使用方教师承担。
- **商标与对标**：NB实验室/NOBOOK 为北京乐步教育科技有限公司产品与商标。本项目为独立开源实现，**与其无关联无背书**，不使用其代码/素材/界面/文案/商标；对标措辞与合规口径见 [docs/arch/positioning.md](docs/arch/positioning.md)。
- 合规分析为工程判断、非法律意见；商业化前法务确认事项见 [CREDITS.md](CREDITS.md)。

如果这些开源项目帮到了你，**请去给它们点个 ⭐** —— 开源生态靠这个运转。
