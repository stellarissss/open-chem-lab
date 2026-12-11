#!/usr/bin/env python3
"""给光谱记录盖内容哈希（spec-015 数据纪律）。

`source.sha256` 的语义是**记录内容哈希**，不是来源文件哈希：
    去掉记录里的 sha256 字段 → 按 key 排序 → 紧凑分隔符序列化 → SHA-256
任何人重算都能验证这条记录没有被静默改动。来源快照的哈希另见批次 manifest。

用法：
    python3 tools/stamp-spectra.py            # 计算并写入（改了谱就必须重盖）
    python3 tools/stamp-spectra.py --check    # 只校验，不写；不一致退出 1（tests/optics 用）

为什么要工具而不是手填：手填的哈希是装饰，改数据时会忘记同步；由工具计算并在门禁里
校验，才让「每批记 sha256、可复现」成为真约束。
"""
from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
PATH = REPO / "content" / "optics" / "species_spectra.json"


def digest(record: dict) -> str:
    """记录内容哈希（排除 sha256 自身，避免自指）。"""
    body = {k: v for k, v in record.items() if k != "source"}
    src = {k: v for k, v in (record.get("source") or {}).items() if k != "sha256"}
    body["source"] = src
    text = json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def main(argv: list[str]) -> int:
    check = "--check" in argv
    data = json.loads(PATH.read_text(encoding="utf-8"))
    bad: list[str] = []
    for rec in data.get("records", []):
        want = digest(rec)
        got = (rec.get("source") or {}).get("sha256")
        if check:
            if got != want:
                bad.append(f'{rec["species_id"]}: 登记 {str(got)[:12]} ≠ 实算 {want[:12]}')
        else:
            rec.setdefault("source", {})["sha256"] = want
    if check:
        if bad:
            print("[stamp-spectra] 哈希不一致（改了谱但没重盖）：", file=sys.stderr)
            for line in bad:
                print(f"  X {line}", file=sys.stderr)
            return 1
        print(f'[stamp-spectra] {len(data.get("records", []))} 条记录哈希一致')
        return 0
    PATH.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f'[stamp-spectra] 已盖 {len(data.get("records", []))} 条记录')
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
