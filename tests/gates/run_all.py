#!/usr/bin/env python3
"""门禁系统统一运行器：CI 与本地的单一入口。

一次运行完成四件事（先快后慢，任一失败即整体失败）：
  1. 注册表校验（四件套元数据完整）
  2. 覆盖矩阵校验（5 条精神红线均有 key 门禁）
  3. 所有门禁的正式模式（证明当前代码库无违规）
  4. 所有 key 门禁的可证伪自检（证明门禁有判定力，非恒真）

不含 gate-effectiveness（非针对性盲测实验）——它需复制多份仓库，属慢检查，
走周期任务（见 .github/workflows/gates-weekly.yml），符合「慢检查走周期」决策。

用法：
  python3 tests/gates/run_all.py
  python3 tests/gates/run_all.py --json
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

from registry import GATES, key_gates, validate

ROOT = Path(__file__).resolve().parents[2]
# 正式模式要跑的门禁脚本（全部，含 relevant；它们都是纯标准库/零依赖）
FORMAL_SCRIPTS = [
    "tests/gates/registry.py",
    "tests/gates/coverage.py",
    "tests/gates/mutation.py",
    "tests/gates/threshold_guard.py",
    "tests/gates/misf.py",
    "tests/gates/emergence.py",
    "tests/gates/numeric_provenance.py",
    "tests/gates/metamorphic.py",
    "tests/gates/dead_contracts.py",
    "tests/gates/ast_paradigm.py",
    "tests/gates/semantic_contradiction.py",
    "tests/gates/visual_gate.py",  # W3 观感门禁（感知指纹，零人工）
    "tests/immiscible/test.py",  # 018 液-液分层/乳化通用物理
    "tests/gates/cake_physics_gate.py",  # 018 滤饼厚度/排液持液（tsx 跑同源 TS）
    "tests/gates/thermal_bath_gate.py",  # 019 通用热浴/干燥/分解（tsx 跑同源 TS）
    "tests/gates/thermal019_integration_gate.py",  # 019 台面级状态机与交互闭环（tsx 跑同源 TS）
]


def run(script: str, *args: str, timeout: int = 60) -> dict:
    path = ROOT / script
    try:
        r = subprocess.run([sys.executable, str(path), *args],
                           cwd=str(ROOT), capture_output=True, text=True, timeout=timeout)
        out = (r.stdout + r.stderr).strip()
        return {"script": script, "args": list(args), "exit": r.returncode,
                "tail": out.splitlines()[-1] if out else "(无输出)"}
    except subprocess.TimeoutExpired:
        return {"script": script, "args": list(args), "exit": -1, "tail": "TIMEOUT"}


def main() -> int:
    args = sys.argv[1:]
    results: list[dict] = []

    # 1+2: 注册表与覆盖矩阵（直接调用，避免子进程开销）
    probs = validate()
    results.append({"check": "registry-validate", "ok": not probs,
                    "tail": f"{len(GATES)} 条门禁元数据" if not probs else "; ".join(probs)})

    # 3: 所有门禁正式模式
    for script in FORMAL_SCRIPTS:
        r = run(script)
        results.append({"check": f"formal:{Path(script).stem}", "ok": r["exit"] == 0,
                        "tail": r["tail"]})

    # 4: key 门禁可证伪自检（统一调度器，含调度器自身自检）
    r = run("tests/gates/selfcheck.py")
    results.append({"check": "falsifiability:selfcheck", "ok": r["exit"] == 0,
                    "tail": r["tail"]})

    failed = [x for x in results if not x["ok"]]
    passed = not failed

    if "--json" in args:
        print(json.dumps({"verdict": "PASS" if passed else "FAIL",
                          "checks": results, "failed": len(failed)}, ensure_ascii=False, indent=2))
    else:
        print("=" * 64)
        print("门禁系统统一运行（正式判定 + 可证伪自检）")
        print("=" * 64)
        for x in results:
            print(f"[{'OK  ' if x['ok'] else 'FAIL'}] {x['check']:<34} {x['tail'][:60]}")
        print("=" * 64)
        if failed:
            print(f"门禁系统 FAIL：{len(failed)}/{len(results)} 项未通过", file=sys.stderr)
        else:
            print(f"门禁系统 PASS：{len(results)}/{len(results)} 项全绿")
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
