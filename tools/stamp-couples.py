#!/usr/bin/env python3
"""给电对记录（content/electrochemistry/couples/*.json）盖内容哈希（spec-017 数据纪律）。

`source.sha256` 的语义与 `tools/stamp-spectra.py` 同口径：**记录内容哈希**，不是来源文件哈希。
去掉 `source.sha256` → 按 key 排序 → 紧凑分隔符序列化 → SHA-256。
任何人重算都能验证这条电对数据没有被静默改动；来源锚点与取数日期另见 `source`。

用法：
    python3 tools/stamp-couples.py            # 计算并写入（改了电对就必须重盖）
    python3 tools/stamp-couples.py --check    # 只校验，不写；不一致退出 1（validate:content 用）
"""
from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
COUPLES_DIR = REPO / "content" / "electrochemistry" / "couples"


def digest(record: dict) -> str:
    """记录内容哈希（排除 source.sha256 自身，避免自指）。"""
    body = {k: v for k, v in record.items() if k != "source"}
    src = {k: v for k, v in (record.get("source") or {}).items() if k != "sha256"}
    body["source"] = src
    text = json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def main(argv: list[str]) -> int:
    check = "--check" in argv
    files = sorted(COUPLES_DIR.glob("*.json"))
    if not files:
        print(f"[stamp-couples] 缺少电对数据：{COUPLES_DIR}", file=sys.stderr)
        return 1
    bad: list[str] = []
    for path in files:
        rec = json.loads(path.read_text(encoding="utf-8"))
        want = digest(rec)
        got = (rec.get("source") or {}).get("sha256")
        if check:
            if got != want:
                bad.append(f"{path.name}: 登记 {str(got)[:12]} ≠ 实算 {want[:12]}")
        else:
            rec.setdefault("source", {})["sha256"] = want
            path.write_text(json.dumps(rec, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    if check:
        if bad:
            print("[stamp-couples] 哈希不一致（改了电对但没重盖）：", file=sys.stderr)
            for line in bad:
                print(f"  X {line}", file=sys.stderr)
            return 1
        print(f"[stamp-couples] {len(files)} 条电对记录哈希一致")
        return 0
    print(f"[stamp-couples] 已盖 {len(files)} 条电对记录")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
