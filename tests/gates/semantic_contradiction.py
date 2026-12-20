#!/usr/bin/env python3
"""语义矛盾候选清单（E2，W2）：输出给独立 agent 复核，不在仓库引入 LLM。

为什么需要它
------------
`doc-hygiene` 明确只做字面/结构级检查，语义矛盾（目标冒充现状、跨文档状态语气不一致、
承诺与实现脱节）不在其能力内。用户裁决：不引入仓库内 LLM，改用独立 agent 在仓库外复核。

本门禁的定位不是「判定矛盾」（那是 agent 的事），而是**确定性地产出候选清单**：
用可字面检测的强信号，找出「值得 agent 复核的具体情境」，每条带：
  - 涉及的两份文档 + 位置
  - 冲突的具体命题（原文摘录）
  - 为什么可疑（信号类型）
输出 JSON/Markdown 清单，供独立 agent 逐条确认。它在 CI 中是 relevant 门禁：
产出清单即通过（不阻塞），清单为空也通过；它的价值是「不漏掉候选」，不是「判对错」。

检测的强信号（确定性、低误报）
------------------------------
  1. 同一 spec 状态词冲突：一段里同时出现「已完成/现行」与「待办/未完成」语气。
  2. 目标冒充现状：现状章节（架构/状态）里出现「将/计划/目标/应该」等将来时承诺词。
  3. 能力清单矛盾：capability-check 的 implemented 与 excluded 中同一能力 id 重复。

可证伪自检（`--selfcheck`）：注入一段「目标冒充现状」的文本，断言必须产出候选。

用法：
  python3 tests/gates/semantic_contradiction.py              # 输出候选清单
  python3 tests/gates/semantic_contradiction.py --json       # JSON 格式
  python3 tests/gates/semantic_contradiction.py --selfcheck  # 可证伪自检
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
DOCS = ROOT / "docs"

# 现状文档的章节标记（这些章节应陈述「是什么」，不该出现将来时承诺）
STATUS_SECTIONS = ("现状", "架构", "状态", "已实现", "能力边界")
# 「目标」只在将来时句式（目标是/目标为/目标状态）才算承诺；「目标位置/目标区域/目标容器」
# 是交互设计术语（落点），不是目标冒充现状——排除它们以免候选清单被噪声淹没。
FUTURE_MARKERS = re.compile(
    r"目标(是|为|状态)|计划(在|于)?|将(要|在|支持|实现)|应该|待实现|拟",
    re.IGNORECASE)
DONE_MARKERS = re.compile(r"已完成|已实现|现行|现状是|当前", re.IGNORECASE)
TODO_MARKERS = re.compile(r"未完成|待办|TODO|将实现|尚未|未接入", re.IGNORECASE)


def candidates_in_text(text: str, source: str) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    lines = text.splitlines()
    in_status = False
    status_header = ""
    for i, line in enumerate(lines, 1):
        # 章节标题（# 开头）
        if re.match(r"^#{1,4}\s", line):
            in_status = any(s in line for s in STATUS_SECTIONS)
            status_header = line.strip().lstrip("# ")
            continue
        # 信号 1：目标冒充现状——现状章节里出现将来时承诺
        if in_status and FUTURE_MARKERS.search(line):
            out.append({
                "source": source, "line": i, "section": status_header,
                "signal": "目标冒充现状",
                "quote": line.strip()[:100],
                "why": "「现状/架构」章节应陈述已成立的事实，此处出现将来时承诺词，需 agent 核实是现状还是目标",
            })
        # 信号 2：同段状态词冲突（同一行既说完成又说未完成）
        if DONE_MARKERS.search(line) and TODO_MARKERS.search(line):
            out.append({
                "source": source, "line": i, "section": status_header,
                "signal": "同段状态语气冲突",
                "quote": line.strip()[:100],
                "why": "同一句同时出现「已完成」与「未完成」语气，需 agent 核实真实状态",
            })
    return out


def scan_docs() -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    registry = DOCS / "docmap.json"
    # 扫描现行文档（docmap 登记 + 顶层核心文档）
    files = list(DOCS.glob("*.md")) + list((DOCS / "arch").glob("*.md"))
    for p in files:
        if not p.is_file():
            continue
        out += candidates_in_text(p.read_text(encoding="utf-8", errors="ignore"),
                                  str(p.relative_to(ROOT)))
    return out


def capability_conflicts() -> list[dict[str, Any]]:
    """能力清单：capability-check.py 的 implemented/scheduled/excluded 里 id 重复。"""
    path = ROOT / "tools" / "capability-check.py"
    if not path.is_file():
        return []
    text = path.read_text(encoding="utf-8")
    ids = re.findall(r'"(C-\d+|[A-Z]-\d+)"', text)
    dup = {x for x in ids if ids.count(x) > 1}
    out = []
    for d in sorted(dup):
        out.append({
            "source": "tools/capability-check.py", "line": 0, "section": "能力清单",
            "signal": "能力 id 重复出现",
            "quote": d,
            "why": "同一能力 id 在多处出现，需 agent 核实 implemented/scheduled/excluded 归类是否一致",
        })
    return out


def main() -> int:
    args = sys.argv[1:]
    if "--selfcheck" in args:
        bad = ("# 架构\n\n当前系统已实现核心求解。\n"
               "温度演化目标是在下一版本支持。\n")
        c = candidates_in_text(bad, "<injected>")
        if any(x["signal"] == "目标冒充现状" for x in c):
            print(f"[semantic-contradiction] 可证伪自检通过：注入「目标冒充现状」产出 {len(c)} 条候选（非恒真）")
            return 0
        print("[semantic-contradiction] 可证伪自检 FAIL：注入的语义矛盾未产出候选", file=sys.stderr)
        return 1

    candidates = scan_docs() + capability_conflicts()
    if "--json" in args:
        print(json.dumps({"candidates": candidates, "count": len(candidates)}, ensure_ascii=False, indent=2))
        return 0
    # 本来就是 relevant 门禁：产出清单即通过，不阻塞
    print(f"[semantic-contradiction] 候选清单 {len(candidates)} 条（供独立 agent 仓库外复核，不阻塞）：")
    for c in candidates[:15]:
        print(f"  - [{c['signal']}] {c['source']}:{c['line']} — {c['quote'][:60]}")
    if len(candidates) > 15:
        print(f"  ... 另有 {len(candidates)-15} 条（--json 查看全部）")
    print("[semantic-contradiction] 通过：候选清单已产出（本门禁只发现候选，判定权在独立 agent）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
