#!/usr/bin/env python3
"""红线-门禁覆盖矩阵（W0 元基建）：把「项目精神维度 × 门禁」做成热力矩阵。

为什么需要它
------------
门禁「多不等于好」。578 处断言里大量是同一口径的快照复述，而项目第一红线
（涌现 vs 特判）此前完全没有机器门禁。覆盖矩阵把每个门禁声明的 protects
（守护的精神维度）聚合成一张表，让「哪里空白、哪里堆积」一眼可见。

精神维度取自项目定位（AGENTS.md / 01-Architecture.md / 04-Visual-Spec.md）：
  涌现 / 诚实计算 / 自由 / 数值正确 / 观感 / 元门禁

输出：文本矩阵（CI 日志可读）+ JSON（可选，供仪表盘消费）。

用法：
  python3 tests/gates/coverage.py            # 文本矩阵
  python3 tests/gates/coverage.py --json     # JSON
  python3 tests/gates/coverage.py --check    # 门禁模式：核心精神维度必须有 key 门禁覆盖
"""
from __future__ import annotations

import json
import sys
from collections import defaultdict

from registry import GATES, validate

# 项目精神维度（必须与 registry 的 protects 取值一致）
SPIRIT = ["涌现", "诚实计算", "自由", "数值正确", "观感", "元门禁"]
# 全部精神维度都必须有 key 门禁（观感已在 W3 升级为 key）
CORE = SPIRIT


def matrix() -> dict[str, dict[str, list[str]]]:
    """返回 {精神维度: {wave: [门禁 id...]}}。"""
    out: dict[str, dict[str, list[str]]] = {s: defaultdict(list) for s in SPIRIT}
    for g in GATES:
        for s in g.get("protects", []):
            if s in out:
                out[s][g["wave"]].append(g["id"])
    return out


def render_text(m: dict[str, dict[str, list[str]]]) -> str:
    waves = ["W0", "W1", "W2", "W3"]
    lines = ["[coverage] 精神红线 × 门禁覆盖矩阵", ""]
    header = f"{'精神维度':<10} | " + " | ".join(f"{w:<22}" for w in waves) + " | 合计"
    lines.append(header)
    lines.append("-" * len(header))
    for s in SPIRIT:
        cells = []
        for w in waves:
            ids = m[s].get(w, [])
            cells.append(", ".join(ids) if ids else "—")
        total = sum(len(m[s].get(w, [])) for w in waves)
        lines.append(f"{s:<10} | " + " | ".join(f"{c:<22}" for c in cells) + f" | {total}")
    return "\n".join(lines)


def check() -> list[str]:
    """全部精神维度（含观感）必须有至少一条 key 门禁覆盖。"""
    m = matrix()
    problems: list[str] = []
    for s in CORE:
        key_ids = [g["id"] for g in GATES
                   if g["grade"] == "key" and s in g.get("protects", [])]
        if not key_ids:
            problems.append(f"精神红线「{s}」无 key 门禁覆盖")
    return problems


def main() -> int:
    args = sys.argv[1:]
    probs = validate()
    if probs:
        for p in probs:
            print(f"[coverage] FAIL 注册表：{p}", file=sys.stderr)
        return 1
    m = matrix()
    if "--json" in args:
        print(json.dumps({"spirit": SPIRIT, "matrix": m}, ensure_ascii=False, indent=2))
        return 0
    print(render_text(m))
    if "--check" in args:
        cp = check()
        if cp:
            for p in cp:
                print(f"[coverage] FAIL {p}", file=sys.stderr)
            return 1
        print(f"\n[coverage] 通过：{len(CORE)} 条精神红线均有 key 门禁覆盖")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
