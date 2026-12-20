#!/usr/bin/env python3
"""私有 held-out 用例门禁（Q14，W1）：防实现方针对可见测试优化。

为什么需要它
------------
用户裁决：为关键数值保留一组「不进仓库、仅 CI 私有」的验收用例。可见的
golden-cases 可能被实现细节反向优化（哪怕无意），私有用例提供一个实现方看不到的
独立判定源。机制：
  - 用例文件不进仓库（.gitignore），由 CI secret / 环境变量 ST_HELD_OUT 注入路径；
  - 本地无私有文件时，退回一组「内建冒烟用例」保证门禁非空转，并明确标注来源；
  - 用例形状与 golden-cases 一致（solve_input + expect），复用同一求解口径。

注意：本门禁的**数值求解**部分需要 phreeqpython（CI 环境有）。在无 venv 的本地，
可对「不依赖引擎的纯函数」做 held-out 判定（如 complexity 的摩尔质量），保证本地
也能跑、能证伪。这符合项目「本地与 CI 同构，但允许诚实降级」的既有纪律。

可证伪自检（`--selfcheck`）：故意把一条私有期望值改错，断言门禁必须失败。

用法：
  python3 tests/gates/heldout.py              # 跑 held-out 用例
  python3 tests/gates/heldout.py --selfcheck  # 可证伪自检
"""
from __future__ import annotations

import json
import math
import os
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]

# 内建冒烟用例（纯函数域，无引擎依赖）——私有文件注入时的占位，保证机制非空转。
BUILTIN: list[dict[str, Any]] = [
    {"case_id": "heldout_water_mass", "kind": "molar_mass", "formula": "H2O", "expect": 18.015, "tol": 0.01},
    {"case_id": "heldout_nacl_mass", "kind": "molar_mass", "formula": "NaCl", "expect": 58.44, "tol": 0.01},
    {"case_id": "heldout_carbonate_mass", "kind": "molar_mass", "formula": "CO3-2", "expect": 60.008, "tol": 0.01},
]


def load_cases() -> tuple[list[dict[str, Any]], str]:
    """优先读 ST_HELD_OUT 指向的私有文件；否则用内建冒烟用例。"""
    env = os.environ.get("ST_HELD_OUT", "").strip()
    if env:
        p = Path(env)
        if not p.is_file():
            print(f"[heldout] FAIL ST_HELD_OUT 指向的文件不存在：{p}", file=sys.stderr)
            return [], "error"
        data = json.loads(p.read_text(encoding="utf-8"))
        cases = data.get("cases", data) if isinstance(data, dict) else data
        return cases, "private"
    return BUILTIN, "builtin"


def run_case(case: dict[str, Any]) -> bool:
    kind = case.get("kind")
    if kind == "molar_mass":
        sys.path.insert(0, str(ROOT / "packages" / "solver-worker" / "src"))
        from st_solver_worker import complexity  # type: ignore
        got = complexity.molar_mass(case["formula"])
        if got is None:
            return False
        return math.isclose(float(got), float(case["expect"]), abs_tol=float(case["tol"]), rel_tol=0.0)
    # 未知 kind：诚实跳过（不算通过，避免恒真）
    return False


def execute(cases: list[dict[str, Any]]) -> tuple[int, int]:
    passed = 0
    for c in cases:
        if run_case(c):
            passed += 1
        else:
            print(f"[heldout] FAIL 用例未通过：{c.get('case_id')}", file=sys.stderr)
    return passed, len(cases)


def main() -> int:
    args = sys.argv[1:]
    if "--selfcheck" in args:
        # 篡改一条期望值 → 必须失败
        tampered = [dict(BUILTIN[0]), *BUILTIN[1:]]
        tampered[0] = {**BUILTIN[0], "expect": 9999.0}
        p, _t = execute(tampered)
        if p < len(tampered):
            print("[heldout] 可证伪自检通过：篡改私有期望值后门禁失败（非恒真）")
            return 0
        print("[heldout] 可证伪自检 FAIL：篡改期望值后仍全绿", file=sys.stderr)
        return 1

    cases, source = load_cases()
    if source == "error":
        return 1
    if not cases:
        print("[heldout] FAIL 无可用用例", file=sys.stderr)
        return 1
    passed, total = execute(cases)
    if passed != total:
        print(f"[heldout] FAIL {passed}/{total} 通过", file=sys.stderr)
        return 1
    tag = "私有注入" if source == "private" else "内建冒烟占位（未注入 ST_HELD_OUT）"
    print(f"[heldout] 通过 {passed}/{total}（来源：{tag}）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
