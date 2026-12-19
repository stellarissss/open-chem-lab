#!/usr/bin/env python3
"""构建期热力学库合并：只读基线 .dat + content/db/overlay/ 增量 → 运行库 + manifest。

背景（014，见 docs/01-Architecture.md §4）：
  权威 .dat 快照是数值真理源。缺物种/缺相时**不换库、不搁置**，而是把新增条目写进
  content/db/overlay/<基线目录>/*.dat，构建期按 PHREEQC 段边界插入基线，生成
  可在运行时直接加载的合并库。既有黄金用例继续锚定基线的解，合并库必须让它们逐位不变。

三条硬约束（实现依据，均来自实测）：
  1. 合并必须在 `END` 之前、按**段关键字**插入——把新段追加到文件末尾会被 PHREEQC
     静默忽略（输入里报 `Phase not found in database`）。
  2. 不能按「顶格大写」猜段边界：库里 `NH4VO3`、`V2O5` 这类相名同样顶格。只认白名单关键字。
  3. 只增不改：overlay 条目与基线同段条目求交，非空即失败。

输出：
  content/db/materialized/<baseline>.st-<overlay_version>.dat
  content/db/materialized/manifest.json   （baseline/overlay sha256、条目清单、db_ver）

用法：
  python3 tools/build-database.py [repo_root]      # 构建
  python3 tools/build-database.py --check [root]   # 只校验（不写文件），CI 用
"""
from __future__ import annotations

import hashlib
import json
import re
import sys
from pathlib import Path

# PHREEQC 数据库合法的段关键字（白名单）。只认这些，防「顶格相名」被误判成段。
SECTION_KEYWORDS = {
    "SOLUTION_MASTER_SPECIES",
    "SOLUTION_SPECIES",
    "PHASES",
    "EXCHANGE_MASTER_SPECIES",
    "EXCHANGE_SPECIES",
    "SURFACE_MASTER_SPECIES",
    "SURFACE_SPECIES",
    "RATES",
    "PITZER",
    "SIT",
    "ISOTOPES",
    "ISOTOPE_RATIOS",
    "ISOTOPE_ALPHAS",
    "NAMED_EXPRESSIONS",
    "END",
}

# 基线目录名 → 基线文件（相对仓库根）。新增基线在此登记，overlay 目录同名。
BASELINES = {
    "minteq": "content/ai-crosscheck/neutralization/minteq.dat.snapshot",
}

HEADER_FIELDS = ("baseline", "overlay_version")


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def split_sections(text: str) -> list[dict]:
    """把 .dat 切成 [(keyword, start_lineno, end_lineno)]（行号 0 基、end 不含）。

    END 之后的内容 PHREEQC 不解析，故 END 段直接截断到文件尾并标记 terminated。
    """
    lines = text.splitlines(keepends=True)
    sections: list[dict] = []
    current: dict | None = None
    for i, line in enumerate(lines):
        token = line.strip()
        if token in SECTION_KEYWORDS and not line[:1].isspace():
            if current is not None:
                current["end"] = i
                sections.append(current)
            current = {"keyword": token, "start": i, "end": len(lines)}
    if current is not None:
        current["end"] = len(lines)
        sections.append(current)
    return sections


def entries_of(lines: list[str]) -> list[str]:
    """段内条目键：顶格、非空、非注释行。

    对 PHASES 是相名（`Cerargyrite`），对 SOLUTION_SPECIES 是反应式
    （`Ag+ + NH3 = Ag(NH3)+`），对 SOLUTION_MASTER_SPECIES 是主物种行。
    缩进行是条目的属性（log_k / delta_h / -gamma），不算条目。
    """
    out = []
    for line in lines:
        if not line.strip() or line.startswith("#"):
            continue
        if line[:1].isspace():
            continue
        if line.strip() in SECTION_KEYWORDS:
            continue
        out.append(line.rstrip())
    return out


def parse_overlay(path: Path) -> dict:
    """解析一个 overlay 文件：头部元数据 + 按段组织的条目。"""
    text = path.read_text(encoding="utf-8")
    meta: dict[str, str] = {}
    for line in text.splitlines():
        m = re.match(r"^#\s*([a-z_]+):\s*(.+)$", line)
        if m:
            meta[m.group(1)] = m.group(2).strip()
    sections: dict[str, list[str]] = {}
    lines = text.splitlines(keepends=True)
    for sec in split_sections(text):
        body = lines[sec["start"] + 1:sec["end"]]
        if sec["keyword"] == "END":
            continue
        sections.setdefault(sec["keyword"], []).extend(body)
    return {
        "path": str(path),
        "sha256": sha256_text(text),
        "meta": meta,
        "sections": sections,
        "entries": {kw: entries_of(body) for kw, body in sections.items()},
    }


def merge(baseline_text: str, overlays: list[dict]) -> tuple[str, dict]:
    """按段插入 overlay 内容；返回（合并文本, 冲突/条目记录）。

    同一关键字可能有多段（minteq 有两个 SOLUTION_SPECIES），插入点取**最后一个**同关键字段，
    这样新增物种排在该段末尾、仍在该段语义内。
    """
    lines = baseline_text.splitlines(keepends=True)
    base_sections = split_sections(baseline_text)
    by_kw: dict[str, list[dict]] = {}
    for sec in base_sections:
        by_kw.setdefault(sec["keyword"], []).append(sec)

    base_entries: dict[str, set[str]] = {}
    for sec in base_sections:
        if sec["keyword"] == "END":
            continue
        base_entries.setdefault(sec["keyword"], set()).update(
            entries_of(lines[sec["start"] + 1:sec["end"]])
        )

    inserts: dict[int, list[str]] = {}  # 插入行号 → 要插入的行
    # entries 是「全库合计」（只用于打印）；by_overlay 按 overlay 逐份记账，
    # manifest 里每条 overlay 只能记自己声明过的条目（共享累积列表会把 020 的条目串到 010 名下）。
    report: dict = {"entries": {}, "conflicts": [], "by_overlay": []}
    for ov in overlays:
        own: dict[str, list[dict]] = {}
        for kw, body in ov["sections"].items():
            ov_entries = ov["entries"].get(kw, [])
            clash = sorted(set(ov_entries) & base_entries.get(kw, set()))
            if clash:
                report["conflicts"].append(
                    {"overlay": ov["path"], "section": kw, "entries": clash}
                )
                continue
            own_entries = [{"entry": e, "from": Path(ov["path"]).name} for e in ov_entries]
            if own_entries:
                own[kw] = own_entries
                report["entries"].setdefault(kw, []).extend(own_entries)
            # 插入点：基线最后一个同关键字段的段尾；没有该段则插到 END 之前
            if kw in by_kw:
                at = by_kw[kw][-1]["end"]
            else:
                at = by_kw["END"][0]["start"] if "END" in by_kw else len(lines)
                body = [f"{kw}\n", *body]
            inserts.setdefault(at, []).extend(body)
        report["by_overlay"].append(own)

    if report["conflicts"]:
        return "", report

    # 按行号倒序插入，避免位移
    merged = list(lines)
    for at in sorted(inserts.keys(), reverse=True):
        chunk = inserts[at]
        if chunk and not chunk[0].startswith("\n"):
            # 段与段之间留一空行，便于 diff 与人工核对
            chunk = ["\n"] + chunk
        merged[at:at] = chunk
    return "".join(merged), report


def main(argv: list[str]) -> int:
    check_only = "--check" in argv
    args = [a for a in argv if not a.startswith("--")]
    root = Path(args[0]).resolve() if args else Path(__file__).resolve().parents[1]
    overlay_root = root / "content" / "db" / "overlay"
    out_dir = root / "content" / "db" / "materialized"

    manifest_path = out_dir / "manifest.json"
    manifest: dict = {"schema_version": 1, "generated_by": "tools/build-database.py", "databases": {}}
    if check_only and manifest_path.exists():
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    failures: list[str] = []
    for dirname, rel in BASELINES.items():
        baseline_path = root / rel
        if not baseline_path.exists():
            failures.append(f"基线不存在: {rel}")
            continue
        baseline_text = baseline_path.read_text(encoding="utf-8")
        baseline_sha = sha256_text(baseline_text)

        ov_dir = overlay_root / dirname
        ov_files = sorted(ov_dir.glob("*.dat")) if ov_dir.is_dir() else []
        overlays = [parse_overlay(p) for p in ov_files]

        # 每条 overlay 必须交代来源与签核（缺任何一项视为无主条目，拒绝合并）
        for ov in overlays:
            meta = ov["meta"]
            if not meta.get("source"):
                failures.append(f"{ov['path']}: 缺 source")
            if not meta.get("signed_off"):
                failures.append(f"{ov['path']}: 缺 signed_off")
            if meta.get("baseline") and meta["baseline"] != baseline_path.name:
                failures.append(f"{ov['path']}: baseline={meta['baseline']} 与目录 {dirname} 不符")

        merged_text, report = merge(baseline_text, overlays)
        if report["conflicts"]:
            for c in report["conflicts"]:
                failures.append(
                    f"条目冲突（只增不改）: {c['overlay']} {c['section']} {c['entries']}"
                )
            continue

        # 多份 overlay 同属一份合并库：库版本取各文件声明的**最新**版本（ISO 日期式，
        # 字典序即时间序）。只取第一份会让后加的 overlay 沿用旧版本名，manifest 与
        # 输出文件名都对不上「库确实变了」。
        versions = [ov["meta"]["overlay_version"] for ov in overlays
                    if ov["meta"].get("overlay_version")]
        overlay_version = max(versions) if versions else None
        db_ver = sha256_text(
            baseline_sha + "|" + "|".join(ov["sha256"] for ov in overlays)
        )[:16]
        suffix = f"st-{overlay_version}" if overlay_version else "st-none"
        out_name = f"{baseline_path.name}.{suffix}.dat"
        out_path = out_dir / out_name
        merged_sha = sha256_text(merged_text)

        record = {
            "baseline": rel,
            "baseline_sha256": baseline_sha,
            "overlay_version": overlay_version,
            "overlays": [
                {
                    "path": str(Path(ov["path"]).relative_to(root)),
                    "sha256": ov["sha256"],
                    "entries": report["by_overlay"][i],
                }
                for i, ov in enumerate(overlays)
            ],
            "output": str(out_path.relative_to(root)),
            "output_sha256": merged_sha,
            "db_ver": db_ver,
        }
        manifest["databases"][baseline_path.name] = record

        if check_only:
            if not out_path.exists():
                failures.append(f"缺构建产物 {out_name}（先运行 tools/build-database.py）")
            elif sha256_text(out_path.read_text(encoding="utf-8")) != merged_sha:
                failures.append(f"{out_name} 与当前基线/overlay 不一致（重新构建）")
            else:
                print(f"[db] OK {out_name} db_ver={db_ver} overlays={len(overlays)}")
        else:
            out_dir.mkdir(parents=True, exist_ok=True)
            out_path.write_text(merged_text, encoding="utf-8")
            print(f"[db] {baseline_path.name} + {len(overlays)} overlay → {out_name} db_ver={db_ver}")
            for kw, items in report["entries"].items():
                for it in items:
                    print(f"[db]   + {kw}: {it['entry']}  ({it['from']})")

    if not check_only:
        out_dir.mkdir(parents=True, exist_ok=True)
        manifest_path.write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        print(f"[db] manifest → {manifest_path.relative_to(root)}")

    if failures:
        for f in failures:
            print(f"[db] FAIL {f}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
