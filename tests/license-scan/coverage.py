#!/usr/bin/env python3
"""单向包含断言 U ⊆ D（spec-015 阶段 F / 验收 9）。

U = 从 lock 文件派生的**直接依赖集**（不是传递依赖：传递依赖由许可证白名单扫描覆盖）：
    JS      pnpm-lock.yaml 各 importer 的 dependencies / devDependencies / optionalDependencies
    Python  uv.lock 根包（st-solver-worker）的 dependencies
    Rust    Cargo.lock（本仓库暂无；有则自动纳入）

D = CREDITS.md 里出现过的项目名（链接文字、代码名、URL 里的仓库名都算）。

规则：只断言 U ⊆ D，**不反向强制**——CREDITS 允许超前声明蓝图（尚未接入的项目）。
违反时打印缺失清单并退出 1。

用法：
    python3 tests/license-scan/coverage.py            # 正常校验
    python3 tests/license-scan/coverage.py --self-test # 注入一个假依赖，断言会变红
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]


def normalize(name: str) -> str:
    """归一：小写、去 scope 前缀、下划线转连字符、去版本范围。"""
    s = name.strip().lower()
    s = s.split("@")[-1] if s.startswith("@") and "/" in s else s
    s = s.split("[")[0]
    return s.replace("_", "-")


def js_direct_deps(lock: Path) -> set[str]:
    """从 pnpm-lock.yaml 的 importers 段读直接依赖（不引 yaml 依赖，手写状态机足够）。"""
    if not lock.exists():
        return set()
    names: set[str] = set()
    in_importers = False
    dep_section_indent: int | None = None
    for raw in lock.read_text(encoding="utf-8").splitlines():
        line = raw.rstrip()
        if not line.strip():
            continue
        indent = len(line) - len(line.lstrip())
        if line.startswith("importers:"):
            in_importers = True
            continue
        if in_importers and indent == 0 and not line.startswith("importers:"):
            break  # importers 段结束
        if not in_importers:
            continue
        key = line.strip()
        if indent == 4 and key.endswith(":"):
            # dependencies: / devDependencies: / optionalDependencies:
            sec = key[:-1]
            dep_section_indent = 6 if sec in ("dependencies", "devDependencies", "optionalDependencies") else None
            continue
        if dep_section_indent is not None and indent == dep_section_indent and key.endswith(":"):
            name = key[:-1].strip("'\"")
            if not name.startswith("@st/"):
                names.add(name)
    return names


def py_direct_deps(lock: Path) -> set[str]:
    if not lock.exists():
        return set()
    text = lock.read_text(encoding="utf-8")
    m = re.search(r'\[\[package\]\]\nname = "st-solver-worker".*?(?=\n\[\[package\]\])', text, re.S)
    if not m:
        return set()
    block = m.group(0)
    deps = re.search(r"^dependencies = \[(.*?)\]", block, re.M | re.S)
    if not deps:
        return set()
    return {n.lower() for n in re.findall(r'\{ name = "([^"]+)" \}', deps.group(1))}


def rust_direct_deps(lock: Path) -> set[str]:
    if not lock.exists():
        return set()
    text = lock.read_text(encoding="utf-8")
    names = set()
    for block in re.split(r"\[\[package\]\]", text)[1:]:
        name = re.search(r'^name = "([^"]+)"', block, re.M)
        # 只取本仓库自己的包（无 source 行）的直接依赖
        if name and "source =" not in block:
            deps = re.search(r"^dependencies = \[(.*?)\]", block, re.M | re.S)
            if deps:
                names.update(re.findall(r'"([A-Za-z0-9_\-]+)"', deps.group(1)))
    return {n.lower() for n in names}


def credits_index(path: Path) -> str:
    return path.read_text(encoding="utf-8").lower().replace("_", "-")


def main(argv: list[str]) -> int:
    self_test = "--self-test" in argv
    js = js_direct_deps(REPO / "pnpm-lock.yaml")
    py = py_direct_deps(REPO / "packages/solver-worker/uv.lock")
    rs = rust_direct_deps(REPO / "Cargo.lock")
    credits = credits_index(REPO / "CREDITS.md")

    universe = {normalize(n) for n in js | py | rs}
    if self_test:
        universe.add("definitely-not-in-credits-pkg")

    missing = sorted(u for u in universe if u not in credits)
    print(f"[credits-coverage] U = JS {len(js)} + Py {len(py)} + Rust {len(rs)} = {len(universe)} 个直接依赖"
          f"{'（含自测注入）' if self_test else ''}")
    if missing:
        print("[credits-coverage] CREDITS.md 缺条目：")
        for m in missing:
            print(f"  - {m}")
        if self_test:
            print("[credits-coverage] 自测通过：注入的未登记依赖让门禁变红（退出码 1 是预期）")
        return 1
    if self_test:
        print("[credits-coverage] 自测失败：注入的假依赖没有触发红灯")
        return 2
    print("[credits-coverage] 通过：每个直接依赖在 CREDITS.md 都有条目（不反向强制）")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
