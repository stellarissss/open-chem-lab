#!/usr/bin/env python3
"""可证伪自检强制运行器（G1，W1）：强制每条 key 门禁证明「注入缺陷会变红」。

为什么需要它
------------
「从未变红的门禁是冗余或失效的」。一条门禁如果恒真（无论代码对错都绿），它只是装饰。
G1 要求每条 key 门禁内置 `--selfcheck`：注入一个已知缺陷，断言门禁必须失败。本运行器
从注册表读出所有 key 门禁，逐一调度其自检，汇总结果——任何一条自检失败即整体红。

用户裁决
--------
- 自检覆盖 = 关键门禁优先（key 全覆盖，relevant 可选）。
- 四件套 = 判定逻辑 + 可证伪自检 + 五维标注 + rationale（registry 已校验元数据）。

运行方式
--------
对每个 key 门禁，读其 script 字段，执行 `python3 <script> --selfcheck`，要求退出码 0
（自检通过=门禁确实会因缺陷变红）。registry 自身的自检单独处理（结构校验）。

用法：
  python3 tests/gates/selfcheck.py              # 跑所有 key 门禁自检
  python3 tests/gates/selfcheck.py --all        # 含 relevant 门禁
  python3 tests/gates/selfcheck.py --json       # JSON 结果
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

from registry import GATES, key_gates, validate

ROOT = Path(__file__).resolve().parents[2]


def run_selfcheck(gate: dict, timeout: int = 30) -> tuple[bool, str]:
    """执行单条门禁的自检，返回 (通过, 输出摘要)。

    所有子进程必须带 timeout（G1 反形式化）：一条门禁若挂起，调度器必须显式判红，
    而不是无限等待——否则 CI 会永久卡住，等于门禁失效。历史上 gate-falsifiability
    的 script 指向本调度器自身，无 timeout 时形成无限递归，正说明此保护的必要性。
    """
    script = gate.get("script", "")
    path = ROOT / script
    if not path.is_file():
        return False, f"脚本不存在：{script}"
    # registry 的自检 = 结构校验（无 --selfcheck 参数）
    if gate["id"] == "gate-registry":
        cmd = [sys.executable, str(path)]
    else:
        cmd = [sys.executable, str(path), "--selfcheck"]
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return False, f"自检超时 >{timeout}s（疑似死循环/自指递归）"
    out = (r.stdout + r.stderr).strip().splitlines()
    summary = out[-1] if out else "(无输出)"
    return r.returncode == 0, summary


def dispatcher_selfcheck() -> int:
    """调度器自身的可证伪自检（gate-falsifiability 的判定力证明）。

    注入两个合成门禁：
      - 恒真门禁（script 指向一个存在但无自检概念的文件，退出码 0）→ 调度器应判「通过」
      - 失效门禁（script 指向不存在的文件）→ 调度器必须判「失败」
      - 挂起门禁（script 指向本文件且带 --selfcheck，历史递归陷阱）→ timeout 必须判「失败」
    若调度器无法区分这三者，说明汇总逻辑本身是装饰，自检 FAIL。
    """
    probe_ok = {"id": "probe-ok", "script": "tests/gates/registry.py", "selfcheck": "x"}
    probe_bad = {"id": "probe-bad", "script": "tests/gates/__does_not_exist__.py", "selfcheck": "x"}
    ok_ok, _ = run_selfcheck(probe_ok)
    ok_bad, _ = run_selfcheck(probe_bad)
    # 挂起探针：直接调用一个必然超时的小 timeout，验证超时保护生效
    hung = {"id": "probe-hung", "script": "tests/gates/selfcheck.py"}
    ok_hung, hung_msg = run_selfcheck(hung, timeout=2)

    if ok_ok and not ok_bad and not ok_hung and "超时" in hung_msg:
        print("[selfcheck] 可证伪自检通过：调度器能区分通过/失效/挂起三类门禁（含 timeout 保护）")
        return 0
    print(f"[selfcheck] 可证伪自检 FAIL：ok_ok={ok_ok} ok_bad={ok_bad} "
          f"ok_hung={ok_hung} msg={hung_msg!r}", file=sys.stderr)
    return 1


def main() -> int:
    args = sys.argv[1:]
    # 调度器自检：作为 gate-falsifiability 的判定力证明，必须是终止的（不递归调度自己）
    if "--selfcheck" in args:
        return dispatcher_selfcheck()

    probs = validate()
    if probs:
        for p in probs:
            print(f"[selfcheck] FAIL 注册表：{p}", file=sys.stderr)
        return 1

    gates = list(GATES) if "--all" in args else key_gates()
    # 只跑带自检标识的门禁；调度器自身（gate-falsifiability）走 dispatcher_selfcheck，
    # 不能再用 --selfcheck 递归调度自己，否则无限递归（历史 bug）。
    targets = [g for g in gates if g.get("selfcheck") and g["id"] != "gate-falsifiability"]
    # 调度器自检作为独立一项纳入汇总
    dispatcher_ok = dispatcher_selfcheck() == 0
    results = []
    failed = []
    for g in targets:
        ok, summary = run_selfcheck(g)
        results.append({"id": g["id"], "selfcheck": g["selfcheck"], "ok": ok, "summary": summary})
        if not ok:
            failed.append(g["id"])

    if "--json" in args:
        print(json.dumps({"results": results, "failed": failed}, ensure_ascii=False, indent=2))
        return 1 if failed else 0

    for r in results:
        mark = "OK" if r["ok"] else "FAIL"
        print(f"[selfcheck] {mark:<4} {r['id']:<28} {r['summary'][:70]}")
    mark = "OK" if dispatcher_ok else "FAIL"
    print(f"[selfcheck] {mark:<4} {'gate-falsifiability':<28} 调度器自检（区分通过/失效/挂起）")
    if not dispatcher_ok:
        failed.append("gate-falsifiability")
    total = len(targets) + 1
    if failed:
        print(f"[selfcheck] 失败 {len(failed)}/{total} 条门禁自检：{', '.join(failed)}", file=sys.stderr)
        return 1
    print(f"[selfcheck] 通过 {total}/{total} 条 key 门禁可证伪自检（注入缺陷均会变红）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
