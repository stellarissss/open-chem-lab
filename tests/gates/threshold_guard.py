#!/usr/bin/env python3
"""阈值变更监控（F3，W1 反形式化）：防止「为绿而放宽门禁」。

为什么需要它
------------
AI 主导开发中最隐蔽的失守路径不是写坏代码，而是「测试红了就改阈值/加白名单/删用例
让它变绿」。这类改动在 diff 里看起来人畜无害，却能悄悄拆掉整个门禁体系。F3 把这些
「敏感文件/敏感模式」的改动强制高亮，要求理由（reason）与单独审批标记。

监控对象（用户裁决：CI 高亮 + 单独审批）
----------------------------------------
敏感文件：阈值配置、黄金截图指纹锁、注册表、MISF 用例池（关系生成器）、灰度阈值。
敏感模式：容差放大（0.01→0.1）、断言删除、白名单扩容、excluded 新增。

输入：git diff（默认 HEAD，可用 --base <ref> / --diff <file> 指定）。
输出：命中则打印 ::notice:: 高亮清单 + 要求 reason 文件；在 CI 中是「单独审批闸」，
      本地可跑；`--strict` 下无理由即红。

 rationale：改门禁自证通过是比写坏实现更难察觉的失守，必须让每一次放宽都留下痕迹。

可证伪自检（`--selfcheck`）
----------------------------
构造一段「把阈值 0.01 改成 0.5」的假 diff，断言门禁必须命中；再构造一段无关改动
（改 README 文案），断言不命中。两者皆成立才证明检测器有判定力（非恒真/非恒假）。

用法：
  python3 tests/gates/threshold_guard.py                 # 扫 git diff HEAD
  python3 tests/gates/threshold_guard.py --base main     # 扫相对 main 的改动
  python3 tests/gates/threshold_guard.py --diff <file>   # 扫指定 diff 文本
  python3 tests/gates/threshold_guard.py --strict        # 敏感改动无理由即红
  python3 tests/gates/threshold_guard.py --selfcheck     # 可证伪自检
"""
from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

# 敏感文件路径模式（相对仓库根）；命中即视为「改门禁」需审批
SENSITIVE_PATHS = [
    r"tests/ui/states\.config\.json$",           # 交互态像素阈值
    r"tests/visual-baseline/golden-sha256\.json$",  # 黄金截图指纹锁
    r"tests/gates/registry\.py$",                 # 门禁注册表
    r"tests/gates/misf\.py$",                     # MISF 用例池（关系生成器，改它=改判定规则）
    r"tests/gates/thresholds\.json$",             # 集中阈值表
    r"tests/gates/experiment/.*baseline.*\.json$",  # 外部基准集
]

# 敏感改动模式：容差/阈值放大、断言删除、白名单/excluded 扩容
SENSITIVE_CONTENT = [
    (r"^\+.*\b(tolerance|rtol|atol|threshold|max_diff|delta)\b.*[:=]\s*0?\.[0-9]+", "容差/阈值上调"),
    (r"^-\s*(assert|ok\(|expect\(|self\.assert)", "删除断言"),
    (r"^\+.*\b(WHITELIST|ALLOWLIST|EXEMPT|allowlist|whitelist)\b", "白名单新增"),
    (r"^\+.*\bexcluded\b.*[:=]", "新增 excluded"),
]

# 理由标记：改动行附近含此标记视为已给理由（人工审批留痕）
REASON_MARK = re.compile(r"REASON:|审批:|approved-by:", re.IGNORECASE)


def git_diff(base: str | None) -> str:
    cmd = ["git", "-C", str(ROOT), "diff"]
    cmd += [base] if base else []
    try:
        return subprocess.run(cmd, capture_output=True, text=True, check=True).stdout
    except subprocess.CalledProcessError as exc:
        print(f"[threshold-guard] git diff 失败：{exc.stderr.strip()}", file=sys.stderr)
        return ""


def scan(diff: str) -> list[str]:
    """返回命中清单。每一行命中带文件与原因。"""
    hits: list[str] = []
    current_file = ""
    for line in diff.splitlines():
        if line.startswith("+++ b/"):
            current_file = line[6:]
        if line.startswith("@@") or line.startswith("diff "):
            continue
        # 路径敏感
        for pat in SENSITIVE_PATHS:
            if re.search(pat, current_file) and (line.startswith("+") or line.startswith("-")):
                if not line.startswith(("+++", "---")):
                    hits.append(f"{current_file}: 敏感文件被改动（{pat}）")
                    break
        # 内容敏感（只看新增行与删除行）
        if line.startswith(("+", "-")) and not line.startswith(("+++", "---")):
            for pat, label in SENSITIVE_CONTENT:
                if re.search(pat, line):
                    hits.append(f"{current_file or '(unknown)'}: {label} — {line.strip()[:90]}")
                    break
    # 去重保序
    seen: set[str] = set()
    uniq = []
    for h in hits:
        if h not in seen:
            seen.add(h)
            uniq.append(h)
    return uniq


def has_reason(diff: str) -> bool:
    return bool(REASON_MARK.search(diff))


def main() -> int:
    args = sys.argv[1:]

    if "--selfcheck" in args:
        # 1) 阈值放大 diff 必须命中
        bad = ("--- a/tests/ui/states.config.json\n+++ b/tests/ui/states.config.json\n"
               "@@ -1,3 +1,3 @@\n-  \"tolerance\": 0.01,\n+  \"tolerance\": 0.5,\n")
        h1 = scan(bad)
        # 2) 无关改动不命中
        benign = ("--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-旧文案\n+新文案\n")
        h2 = scan(benign)
        ok1 = len(h1) > 0
        ok2 = len(h2) == 0
        if ok1 and ok2:
            print(f"[threshold-guard] 可证伪自检通过：敏感 diff 命中 {len(h1)} 项、无关 diff 命中 0 项（非恒真/非恒假）")
            return 0
        print(f"[threshold-guard] 可证伪自检 FAIL：敏感命中={len(h1)} 无关命中={len(h2)}", file=sys.stderr)
        return 1

    if "--diff" in args:
        idx = args.index("--diff")
        diff_path = Path(args[idx + 1])
        diff = diff_path.read_text(encoding="utf-8") if diff_path.is_file() else args[idx + 1]
    else:
        base = args[args.index("--base") + 1] if "--base" in args else None
        diff = git_diff(base)

    hits = scan(diff)
    if not hits:
        print("[threshold-guard] 通过：未发现门禁阈值/白名单/截图锁/断言的敏感改动")
        return 0

    print("::notice:: 检测到门禁敏感改动，须写明理由并单独审批（F3）：")
    for h in hits:
        print(f"  - {h}")
    reason = has_reason(diff)
    if reason:
        print("[threshold-guard] 已检测到 REASON/审批 标记；改动放行但留痕")
        return 0
    if "--strict" in args:
        print("[threshold-guard] FAIL：敏感改动未提供理由（需在改动行加 REASON: 或由审批人确认）", file=sys.stderr)
        return 1
    print("[threshold-guard] 提示（非 strict）：以上改动未附 REASON，CI 中须单独审批")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
