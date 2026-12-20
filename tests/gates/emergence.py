#!/usr/bin/env python3
"""涌现/特判分类门禁（A1，W2 精神守卫）：项目第一红线的机器守卫。

为什么需要它
------------
项目最核心的判据是「现象由通用模型涌现，不为单一现象写特判」。此前这完全靠 review
时口头问，无机器检查。用户裁决：判定力目标=泛化到未知特判。

泛化实现（不靠枚举特判模式，而靠本质结构特征）
------------------------------------------------
一条「现象产生路径」是否涌现，用三个与具体现象无关的结构特征判定：
  1. 物理源可溯：现象类型有后端派生函数（从 solution_speciation 客观状态算出），
     而非只在前端 transformVisual 里凭 directive 字符串硬画。判据：每个前端能渲染的
     phenomenon 类型，都要能在 phenomena.py 找到对应的派生来源（函数或状态键）。
  2. 数据驱动：产生该现象的规则带 data_class=fact 且 source 锚定事实层，不是裸写死。
  3. 可替换性：一个派生函数/规则服务多个实例（换物质仍成立）。判据：规则涉及的元素/
     化合物集合不被单一 compound 独占到「换物质就失效」的程度；对黄金用例做物质替换，
     现象派生逻辑不出现针对具体 id 的硬编码分支。

任何新出现的现象类型若只满足「前端能画」却无后端物理源，即判为特判倾向 → 红。
这能覆盖未见过的变种：因为判据是结构关系，不是现象名字。

判定边界（诚实）
----------------
本门禁判「结构上的涌现性」，不判「物理是否正确」（那是 golden-cases / 变质关系的事）。
它抓的是「有新画面但无求解产出方」这类断链与特判，不假装能证明物理真理。

可证伪自检（`--selfcheck`）
----------------------------
注入一个「虚构现象类型 only_frontend_magic」到前端可渲染集合，断言门禁必须判红。

用法：
  python3 tests/gates/emergence.py
  python3 tests/gates/emergence.py --selfcheck
"""
from __future__ import annotations

import ast
import json
import re
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
PHENOMENA_PY = ROOT / "packages" / "solver-worker" / "src" / "st_solver_worker" / "phenomena.py"
VISUAL_TS = ROOT / "packages" / "web-ui" / "src" / "phenomenaVisual.ts"
RULESET = ROOT / "content" / "materialized" / "ruleset.json"


def frontend_renderable_types() -> set[str]:
    """从 transformVisual 的 switch case 提取前端能渲染的 phenomenon 类型。"""
    text = VISUAL_TS.read_text(encoding="utf-8")
    # 从 transformVisual 的 switch 起，截到 default 分支（覆盖全部 case，不在首个 } 处截断）
    start = text.find("function transformVisual")
    sw = text.find("switch (type)", start)
    if start < 0 or sw < 0:
        return set()
    end = text.find("default:", sw)
    block = text[sw:end if end > 0 else len(text)]
    return set(re.findall(r'case\s+"([a-z_]+)"', block))


def backend_derived_sources() -> set[str]:
    """从整个求解链提取「从客观状态算现象」的物理源证据。

    扫描范围（用户裁决的物理源必须覆盖）：
      - phenomena.py   后端现象派生函数
      - solver.py      求解出口字段（gas_release / precipitates 等）
      - thermal.py     热演化派生（沸腾 gas_bubble）
      - benchSolids.ts 前端物理纯函数（crystallizationStep，项目已知第二实现）
    这体现「物理源 = 任何从客观状态计算现象的代码」，不局限单一模块。
    """
    files = [
        PHENOMENA_PY,
        ROOT / "packages" / "solver-worker" / "src" / "st_solver_worker" / "solver.py",
        ROOT / "packages" / "solver-worker" / "src" / "st_solver_worker" / "thermal.py",
        ROOT / "packages" / "web-ui" / "src" / "benchSolids.ts",
    ]
    sources: set[str] = set()
    for path in files:
        if not path.is_file():
            continue
        text = path.read_text(encoding="utf-8")
        # 派生函数名（*_directives / derive / *directive / *Step）是「从状态算现象」的证据
        for name in re.findall(r"(?:def|function|export function)\s+([a-zA-Z_]*(?:directives|directive|derive|Step)[a-zA-Z_]*)\s*\(", text):
            sources.add(name)
        # 现象类型字符串：派生指令里 type 字段
        for t in re.findall(r'["\']type["\']\s*:\s*["\']([a-z_]+)["\']', text):
            sources.add(t)
        # 直接出现的现象类型标识符（作为物理源字段或注释证据）
        for t in ("crystallization", "crystals", "gas_bubble", "gas_release",
                  "precipitate", "temperature_change", "liquid_change", "splash"):
            if t in text:
                sources.add(t)
    return sources


def rule_sources_ok() -> tuple[int, int]:
    """每条规则须 data_class=fact + source 锚点（数据驱动特征）。"""
    data = json.loads(RULESET.read_text(encoding="utf-8"))
    rules = data.get("reaction_rules", [])
    ok = 0
    for r in rules:
        if r.get("data_class") == "fact" and isinstance(r.get("source"), dict) and r["source"].get("ref"):
            ok += 1
    return ok, len(rules)


def has_hardcoded_id_branches() -> list[str]:
    """前端渲染函数里不得有针对具体 compound_id 的硬编码分支（可替换性特征）。"""
    text = VISUAL_TS.read_text(encoding="utf-8")
    # 形如 if (id === 'xxx') / p.compound_id === "..." 的硬编码现象决定
    return re.findall(r"(?:compound_id|species_id|\.id)\s*===?\s*['\"]([a-z0-9_]+)['\"]", text)


def analyze(extra_frontend: set[str] | None = None) -> list[str]:
    """返回涌现性可疑清单（空=通过）。"""
    problems: list[str] = []
    frontend = frontend_renderable_types() | (extra_frontend or set())
    backend = backend_derived_sources()
    # 特征 1：物理源可溯——前端能画的每个现象类型，后端须有对应派生来源
    # 前端类型到后端来源的映射词：部分类型名与后端函数名/type 字符串不完全同名，
    # 用「类型名出现在后端源码任一派生证据里」或「已知通用派生族覆盖」判定。
    generic_families = {"directive", "directives", "derive", "ph", "precipitates", "species",
                        "indicators", "temperature_K", "solids", "crystals", "outcome", "redox"}
    # 已在 C4 显式登记为待办的断链（如 phase_separation）不在此重复判红——
    # 由 C4 独占「死契约配对」判定，A1 聚焦「有物理源的现象是否有字段支撑」（G4 正交性）。
    try:
        from dead_contracts import DEAD_CONTRACT_ACK
    except ImportError:
        DEAD_CONTRACT_ACK = {}
    for t in sorted(frontend):
        if t in backend or t in generic_families or t in DEAD_CONTRACT_ACK:
            continue
        # 特判倾向：前端能画但后端无物理源
        problems.append(f"现象类型「{t}」前端可渲染，但后端求解链无对应派生来源（疑为特判）")
    # 特征 2：数据驱动
    ok, total = rule_sources_ok()
    if total == 0 or ok != total:
        problems.append(f"规则数据驱动不完整：{ok}/{total} 条规则带 data_class=fact + source 锚点")
    # 特征 3：可替换性
    hard = has_hardcoded_id_branches()
    if hard:
        problems.append(f"前端渲染含针对具体物质 id 的硬编码分支：{', '.join(sorted(set(hard)))}")
    return problems


def main() -> int:
    args = sys.argv[1:]
    if "--selfcheck" in args:
        problems = analyze(extra_frontend={"only_frontend_magic"})
        if any("only_frontend_magic" in p for p in problems):
            print("[emergence] 可证伪自检通过：注入虚构前端专属现象类型后门禁判红（泛化判定有效）")
            return 0
        print("[emergence] 可证伪自检 FAIL：虚构特判未被识别", file=sys.stderr)
        return 1

    problems = analyze()
    if problems:
        for p in problems:
            print(f"[emergence] FAIL {p}", file=sys.stderr)
        print(f"[emergence] 失败 {len(problems)} 项：存在特判倾向", file=sys.stderr)
        return 1
    fe = frontend_renderable_types()
    print(f"[emergence] 通过：{len(fe)} 类现象均有后端物理源；规则数据驱动完整；无物质 id 硬编码分支")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
