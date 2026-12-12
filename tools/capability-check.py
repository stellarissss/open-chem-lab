#!/usr/bin/env python3
"""能力承接门禁（015 阶段 I · 规格四）。

校验 `content/optics/capabilities-015.json`：
1. 每条能力有 id / capability / criterion / status；
2. implemented 的落点路径**真实存在**（防「写了落点就算承接」）；
3. scheduled 必须写下一步；excluded 必须写理由（防「悄悄不做」）；
4. id 唯一，且覆盖规格四.3 的三项颜色能力域（吸收、发射、可信链）——缺一项即承接不完整。

用法：python3 tools/capability-check.py [repo_root]
依赖：仅标准库。
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

# 规格四.3 的三项能力域：清单里必须各有一条 implemented，否则「颜色能力域承接不完整」。
REQUIRED_DOMAINS = {
    "C-01": "吸收光谱 → 溶液色",
    "C-02": "发射谱线 → 焰色",
    "C-03": "色度可信链",
}


def main() -> int:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    root = Path(args[0]) if args else Path(__file__).resolve().parents[1]
    path = root / "content" / "optics" / "capabilities-015.json"
    if not path.exists():
        print(f"[capability] 缺少 {path}", file=sys.stderr)
        return 1
    data = json.loads(path.read_text(encoding="utf-8"))
    errors: list[str] = []
    seen: set[str] = set()
    counts: dict[str, int] = {}

    for item in data.get("items", []):
        cid = item.get("id", "?")
        if not re.fullmatch(r"C-\d{2}", str(cid)):
            errors.append(f"{cid}: id 须为 C-NN")
        if cid in seen:
            errors.append(f"{cid}: id 重复")
        seen.add(cid)
        status = item.get("status")
        counts[status] = counts.get(status, 0) + 1
        if status not in ("implemented", "scheduled", "excluded"):
            errors.append(f"{cid}: status={status!r} 非法")
            continue
        if not str(item.get("criterion", "")).strip():
            errors.append(f"{cid}: 缺可判定的 criterion")
        if status == "implemented":
            landing = item.get("landing") or []
            if not landing:
                errors.append(f"{cid}: implemented 但无落点")
            for rel in landing:
                if not (root / rel).exists():
                    errors.append(f"{cid}: 落点不存在 {rel}")
        elif status == "scheduled" and not str(item.get("next", "")).strip():
            errors.append(f"{cid}: scheduled 但没写 next（等于搁置）")
        elif status == "excluded" and not str(item.get("reason", "")).strip():
            errors.append(f"{cid}: excluded 但没写理由（等于悄悄缩减范围）")

    for cid, label in REQUIRED_DOMAINS.items():
        item = next((it for it in data.get("items", []) if it.get("id") == cid), None)
        if item is None:
            errors.append(f"颜色能力域缺少 {cid}（{label}）")
        elif item.get("status") != "implemented":
            errors.append(f"颜色能力域 {cid}（{label}）未实现：status={item.get('status')}")

    if errors:
        print(f"[capability] 失败 {len(errors)} 项：", file=sys.stderr)
        for e in errors:
            print(f"  X {e}", file=sys.stderr)
        return 1
    print(f"[capability] 通过：{len(seen)} 条能力，{counts}；"
          f"三项颜色能力域均有落点")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
