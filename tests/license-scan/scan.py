#!/usr/bin/env python3
"""依赖许可证白名单门禁。

红线（见 01-Architecture.md 第七节）：
- 白名单：MIT / BSD / Apache-2.0 / ISC / CC0 / CC-BY / LGPL-2.1 / LGPL-3.0 / Unlicense / 0BSD / Python-2.0 等宽松许可
- 禁止：AGPL / GPLv2-only / SSPL / BUSL 等传染性或源可用许可
- 复杂 SPDX 表达式（含 OR/AND、带异常）：人工复核，默认告警不阻断（避免误杀双许可）

用法：在仓库根执行 `python3 tests/license-scan/scan.py`。
数据源（015 起三侧）：JS = pnpm licenses list --json（失败则读 node_modules）；
Python = .venv 的 dist-info/METADATA；Rust = Cargo.lock（本仓暂无，有则提示接入）。
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from collections import defaultdict
from pathlib import Path

# 宽松 / 兼容 LGPL-3.0 主链的许可（规范化小写比较）
ALLOW = {
    "mit", "isc", "apache-2.0", "apache-2", "bsd-2-clause", "bsd-3-clause",
    "bsd-4-clause", "0bsd", "cc0-1.0", "cc0", "unlicense", "python-2.0",
    "psf-2.0", "zlib", "libpng", "mpl-2.0", "wtfpl", "lgpl-2.1", "lgpl-2.1-or-later",
    "lgpl-3.0", "lgpl-3.0-only", "lgpl-3.0-or-later", "cc-by-4.0", "cc-by-3.0",
}
# 严格禁止（传染性 / 源可用 / 商业限制）
DENY = {
    "agpl-3.0", "agpl-3.0-only", "agpl-3.0-or-later", "agpl-1.0", "agpl-1.0-only",
    "gpl-2.0", "gpl-2.0-only", "gplv2-only", "gpl-3.0-only", "sspl-1.0",
    "busl-1.1", "elastic-2.0", "cc-by-nc", "cc-by-nc-sa",
}
# 复杂表达式（OR/AND/WITH）先告警，不自动阻断
COMPLEX_RE = re.compile(r"\b(OR|AND|WITH)\b")



# 关键词判定：比逐字比对更接近实际 METADATA 的写法（"BSD 3-Clause License"、"BSD"、
# "Python Software Foundation License" 等都合法）。负向断言用 `(?<!l)gpl`：
# LGPL 里含 "GPL"，但它允许（动态链接 + 主链兼容），不能误杀。
_DENY_RE = re.compile(r"agpl|sspl|busl|elastic-2\.0|(?<!l)gplv?2|(?<!l)gpl-2")
_GPL3_ONLY_RE = re.compile(r"(?<!l)gpl-?3")  # 纯 GPL-3.0：不在主链白名单内
_ALLOW_RE = re.compile(r"mit|bsd|apache|isc|cc0|cc-by|lgpl|mpl|python|psf|unlicense|zlib|public domain|wtfpl|0bsd")


def classify(lic: str) -> str:
    """allow / deny / warn。deny 命中即失败；warn 只提示人工复核。"""
    norm = normalize(lic)
    if not norm or norm in {"unknown", "none"}:
        return "warn"
    if _DENY_RE.search(norm):
        return "deny"
    if _GPL3_ONLY_RE.search(norm) and "lgpl" not in norm:
        return "deny"
    if _ALLOW_RE.search(norm):
        return "allow"
    if COMPLEX_RE.search(lic):
        return "warn"
    return "warn"


def normalize(lic: str) -> str:
    s = str(lic).strip().lower()
    s = s.replace("license", "").strip()
    return s


def from_lockfile(root: Path) -> dict[str, list[str]]:
    """降级路径：从 node_modules 的 package.json 读取许可证。

    离线部署（setup.sh 用 bundle store 安装）会让默认 store 缺索引，
    `pnpm licenses list` 失败。node_modules 是实际安装结果，直接读其
    package.json 的 license 字段更贴近运行事实，且零网络依赖。
    """
    by_license: dict[str, list[str]] = defaultdict(list)
    nm = root / "node_modules"
    if not nm.is_dir():
        return by_license
    for pkg_json in nm.rglob("package.json"):
        # 跳过嵌套过深与 .pnpm 内部重复项由 rglob 去重语义处理
        try:
            obj = json.loads(pkg_json.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        name = obj.get("name") or pkg_json.parent.name
        lic = obj.get("license") or "unknown"
        if isinstance(lic, dict):
            lic = lic.get("type", "unknown")
        by_license[str(lic)].append({"name": str(name)})
    return by_license


def python_packages(root: Path) -> dict[str, list[str]]:
    """Python 侧：读 dist-info/METADATA（venv 已装即事实），不依赖 pip-licenses。"""
    by_license: dict[str, list[str]] = defaultdict(list)
    site_dirs = list((root / "packages" / "solver-worker" / ".venv" / "lib").glob("python3.*/site-packages"))
    for site in site_dirs:
        for di in site.glob("*.dist-info"):
            meta = di / "METADATA"
            if not meta.exists():
                continue
            name, lic = di.name.split("-")[0], None
            for line in meta.read_text(encoding="utf-8", errors="replace").splitlines():
                if line.startswith("Name: "):
                    name = line[6:].strip()
                elif line.startswith("License-Expression: "):
                    lic = line[19:].strip()
                elif line.startswith("License: ") and lic is None:
                    val = line[9:].strip()
                    if val and val != "UNKNOWN":
                        # METADATA 的 License 常把整份许可证贴进来：只取第一行做判定，
                        # 否则告警里会出现一串 "=====" 这种无用信息。
                        lic = val.splitlines()[0][:120]
                elif line.startswith("Classifier: License ::") and lic is None:
                    lic = line.split("::")[-1].strip()
                elif not line.strip():
                    break  # 头部结束
            if lic:
                by_license[lic].append({"name": f"py:{name}"})
    return by_license


def main() -> int:
    root = Path(__file__).resolve().parents[2]
    out = None
    try:
        out = subprocess.run(
            ["pnpm", "licenses", "list", "--json"],
            capture_output=True, text=True, check=True, cwd=root,
        ).stdout
    except (FileNotFoundError, subprocess.CalledProcessError) as exc:
        print(f"[license-scan] pnpm licenses 不可用（{exc}），降级从 node_modules 读取", file=sys.stderr)

    if out:
        data = json.loads(out)
    else:
        data = from_lockfile(root)
        if not data:
            print("[license-scan] 无法获取依赖许可证：pnpm licenses 失败且 node_modules 为空", file=sys.stderr)
            return 2
    by_license: dict[str, list[str]] = defaultdict(list)
    for lic, entries in data.items():
        for e in entries:
            by_license[str(lic)].append(e.get("name", "?"))
    # 三侧扫描（015 阶段 F）：Python 走 dist-info；Rust 本仓暂无 Cargo.lock，有则自动纳入
    py_data = python_packages(root)
    for lic, entries in py_data.items():
        for e in entries:
            by_license[str(lic)].append(e.get("name", "?"))
    if (root / "Cargo.lock").exists():
        print("[license-scan] 检测到 Cargo.lock：Rust 侧请接入 cargo-license（本构建未启用）", file=sys.stderr)

    denied: list[tuple[str, str]] = []
    warned: list[tuple[str, str]] = []
    for lic, names in by_license.items():
        verdict = classify(lic)
        if verdict == "allow":
            continue
        for n in names:
            (denied if verdict == "deny" else warned).append((lic, n))

    total = sum(len(v) for v in by_license.values())
    print(f"[license-scan] 扫描 {total} 个依赖，{len(by_license)} 种许可证声明")
    if warned:
        print(f"[license-scan] 告警 {len(warned)} 项（复杂/未知许可，需人工复核，不阻断）：")
        for lic, name in sorted(warned)[:30]:
            print(f"  ? {name}: {lic}")
    if denied:
        print(f"[license-scan] 失败 {len(denied)} 项（禁止许可）：", file=sys.stderr)
        for lic, name in sorted(denied):
            print(f"  X {name}: {lic}", file=sys.stderr)
        return 1
    print("[license-scan] 通过：无 AGPL / GPLv2-only / 源可用许可")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
