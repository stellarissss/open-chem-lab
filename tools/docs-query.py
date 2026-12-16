#!/usr/bin/env python3
"""文档检索与校验：让 Agent「按需取用」而不是「通读一切」。

四条命令：
  find <词…>      按词检索文档与裁决，输出 `文件:行 [D-xxx] 标题` + 命中片段
  check           完整性门禁：孤儿文件 / 体积预算 / 相对链接与锚点 / 决策 ID / 幽灵章节引用 / 索引新鲜度
  coverage        覆盖门禁：改动路径 → 必读文档，核对活跃 spec 的「档案」节是否读到
  index           重新生成 docs/decisions/README.md（由各决策文件的 ### D-xxx 派生）

设计口径：
- 单一数据源：文档清单在 docs/docmap.json；裁决清单在 `### D-切片-序号` 标题里，不另存一份。
- 零第三方依赖（仅标准库），CI 与本机同一份实现。
- 只做**字面/结构级**判定；语义是否自洽仍靠人工审查（与 doc-hygiene 的能力边界一致）。

用法：
  python3 tools/docs-query.py find 文石 多晶
  python3 tools/docs-query.py check
  python3 tools/docs-query.py coverage --base origin/main
  python3 tools/docs-query.py index
"""
from __future__ import annotations

import fnmatch
import json
import re
import subprocess
import sys
from pathlib import Path

DID = re.compile(r"D-\d{3}-\d{2}")
ANCHOR = re.compile(r'<a id="(D-\d{3}-\d{2})"></a>')
HEADING_DID = re.compile(r"^### (D-\d{3}-\d{2})\s+(.+)$", re.MULTILINE)
MD_LINK = re.compile(r"\[([^\]]*)\]\(([^)\s]+)\)")
# 幽灵章节引用：01 的章节用中文数字（〇~八），从无阿拉伯子节；任何指向 01 的 §<数字> 都是重构前残留。
# 允许文件名与 § 之间有可选反引号/空格（如 `01-Architecture.md` §7.1 或 `01` §5.3）。
GHOST_REF_01 = re.compile(r"(?:01-Architecture(?:\.md)?|`01`|\b01)`?\s*§\s*[0-9]")
CODE_PATH = re.compile(r"^(packages/|schemas/|content/|tools/|tests/|scripts/)")
TAIL = 150


def find_root(start: Path) -> Path:
    for c in [start, *start.parents]:
        if (c / "AGENTS.md").is_file() and (c / "docs" / "docmap.json").is_file():
            return c
    raise SystemExit("找不到仓库根（需要 AGENTS.md 与 docs/docmap.json）")


def read(p: Path) -> str:
    try:
        return p.read_text(encoding="utf-8")
    except FileNotFoundError:
        return ""


def load_map(root: Path) -> dict:
    return json.loads((root / "docs" / "docmap.json").read_text(encoding="utf-8"))


def all_docs(m: dict, root: Path) -> list[dict]:
    """always 与 docs 合并成检索集合；always 里没有 summary 的补空。"""
    by_path = {d["path"]: d for d in m["docs"]}
    out = []
    for p in m["always"]:
        out.append(by_path.get(p, {"path": p, "title": p, "summary": "", "tags": []}))
    for d in m["docs"]:
        if d["path"] not in m["always"]:
            out.append(d)
    return out


def decision_lines(text: str) -> list[tuple[int, str, str]]:
    """返回 [(行号, ID, 标题)]，行号从 1 起。"""
    out = []
    for i, line in enumerate(text.split("\n"), 1):
        m = re.match(r"^### (D-\d{3}-\d{2})\s+(.+?)\s*$", line)
        if m:
            out.append((i, m.group(1), m.group(2)))
    return out


def trim(s: str, n: int = TAIL) -> str:
    s = re.sub(r"\s+", " ", s).strip()
    s = re.sub(r"^[-*>|\s]+", "", s)
    return s if len(s) <= n else s[:n] + "…"


# ---------------------------------------------------------------- find
def cmd_find(root: Path, argv: list[str]) -> int:
    if not argv:
        print("用法: docs-query.py find <关键词…> [--limit N] [--json]", file=sys.stderr)
        return 2
    limit, as_json = 6, False
    kws = []
    i = 0
    while i < len(argv):
        if argv[i] == "--limit":
            limit = int(argv[i + 1]); i += 2
        elif argv[i] == "--json":
            as_json = True; i += 1
        else:
            kws.append(argv[i]); i += 1
    kws = [k.lower() for k in kws if k.strip()]
    if not kws:
        print("关键词为空", file=sys.stderr)
        return 2

    m = load_map(root)
    hits = []
    for d in all_docs(m, root):
        path = root / d["path"]
        text = read(path)
        if not text:
            continue
        low = text.lower()
        score = 0
        for k in kws:
            if k in [t.lower() for t in d.get("tags", [])]:
                score += 8
            if k in d.get("title", "").lower():
                score += 5
            if k in d.get("summary", "").lower():
                score += 3
            score += min(6, low.count(k))
        if score <= 0:
            continue
        # 找最相关的行：优先含决策 ID 的标题行与命中密度高的行
        dlines = decision_lines(text)
        best = []
        for ln, line in enumerate(text.split("\n"), 1):
            head = line.strip()
            # 标题与导语只说明「这文件是什么」，不说明「条文怎么说」——不选作片段
            if head.startswith("#") or head.startswith(">"):
                continue
            l = line.lower()
            c = sum(1 for k in kws if k in l)
            if c:
                best.append((c, ln, line))
        best.sort(key=lambda x: (-x[0], x[1]))
        picked = []
        for c, ln, line in best[:2]:
            did = ""
            for dl, di, _dt in dlines:
                if dl <= ln:
                    did = di
            picked.append({"line": ln, "id": did, "text": trim(line)})
        hits.append({"path": d["path"], "title": d.get("title", ""), "score": score, "snippets": picked})

    hits.sort(key=lambda h: (-h["score"], h["path"]))
    hits = hits[:limit]
    if as_json:
        print(json.dumps({"query": kws, "count": len(hits), "hits": hits}, ensure_ascii=False, indent=2))
        return 0
    if not hits:
        print(f"✗ 零命中：{(' ').join(kws)}")
        print("  → 该词在任何文档里都没有定义，即没有授权：写数值/字段前先询问用户或查权威源（不许猜）。")
        return 1
    for h in hits:
        print(f"\n▸ {h['path']}  （{h['title']}，score {h['score']}）")
        for s in h["snippets"]:
            tag = f"[{s['id']}] " if s["id"] else ""
            print(f"  {h['path']}:{s['line']}  {tag}{s['text']}")
    return 0


# ---------------------------------------------------------------- check
def slug(t: str) -> str:
    t = t.strip().lower()
    t = re.sub(r"[`*_\[\]()（）「」《》〈〉§、，。；：！？,.;:!?/\\|]", "", t)
    t = re.sub(r"\s+", "-", t)
    return t.strip("-")


def anchors_of(text: str) -> set[str]:
    out = {m.group(1) for m in ANCHOR.finditer(text)}
    for line in text.split("\n"):
        m = re.match(r"^(#{1,6})\s+(.+?)\s*$", line)
        if m:
            out.add(slug(m.group(2)))
            out.add(m.group(2).strip())
    return out


def cmd_check(root: Path, argv: list[str]) -> int:
    verbose = "--verbose" in argv
    errors: list[str] = []
    warns: list[str] = []

    try:
        m = load_map(root)
    except json.JSONDecodeError as e:
        print(f"[docs:check] FAIL docmap.json 不是合法 JSON: {e}", file=sys.stderr)
        return 1

    registered = [d["path"] for d in m["docs"]] + list(m["always"])

    # 1) 登记的文件必须存在
    for p in registered:
        if not (root / p).is_file():
            errors.append(f"docmap 登记的文件不存在：{p}")

    # 2) 孤儿文件（docs/ 下除 specs / README 外都必须登记）
    on_disk = {
        str(p.relative_to(root))
        for p in (root / "docs").rglob("*.md")
        if "specs" not in p.relative_to(root).parts
        and p.name not in {"README.md"}
    }
    for p in sorted(on_disk - set(registered)):
        errors.append(f"孤儿文档（未登记进 docmap，Agent 检索不到）：{p}")

    # 2.5) 路由表指针必须存在且已登记（否则 Agent 按路由去读会扑空）
    for i, r in enumerate(m.get("routes", []), 1):
        if not r.get("paths") or not r.get("docs"):
            errors.append(f"docmap routes[{i}] 缺 paths 或 docs")
        for d in r.get("docs", []):
            if d not in registered:
                errors.append(f"docmap routes[{i}] 指向未登记文档：{d}")
            elif not (root / d).is_file():
                errors.append(f"docmap routes[{i}] 指向不存在的文件：{d}")

    # 3) 体积预算
    for p, budget in m.get("budgets", {}).items():
        f = root / p
        if f.is_file() and f.stat().st_size > budget:
            errors.append(f"超出体积预算：{p} 为 {f.stat().st_size} B > {budget} B")

    # 4) 相对链接与锚点
    link_count = 0
    for p in registered:
        f = root / p
        if not f.is_file():
            continue
        base = f.parent
        for text, target in MD_LINK.findall(read(f)):
            if target.startswith(("http://", "https://", "mailto:", "#")):
                continue
            link_count += 1
            path_part, _, anchor = target.partition("#")
            tgt = (base / path_part).resolve() if path_part else f.resolve()
            if not tgt.is_file():
                errors.append(f"{p}: 链接指向不存在的文件 «{target}»（{text}）")
                continue
            if anchor:
                ttext = read(tgt)
                if anchor not in anchors_of(ttext):
                    errors.append(f"{p}: 锚点不存在 «{target}»（{text}）")

    # 5) 决策 ID：定义唯一、锚点与标题成对
    decisions: dict[str, tuple[str, str]] = {}
    dec_files = [d["path"] for d in m["docs"] if d["path"].startswith("docs/decisions/")]
    for p in dec_files:
        f = root / p
        if not f.is_file():
            continue
        text = read(f)
        anchors = set(ANCHOR.findall(text))
        headings = HEADING_DID.findall(text)
        for did, title in headings:
            if did in decisions:
                errors.append(f"决策 ID 重复：{did}（{decisions[did][1]} 与 {p}）")
            decisions[did] = (title, p)
            if did not in anchors:
                errors.append(f"{p}: 决策 {did} 缺 <a id=\"{did}\"></a> 锚点")
        for a in sorted(anchors):
            if a not in {h[0] for h in headings}:
                errors.append(f"{p}: 锚点 {a} 没有对应的 ### 标题")
    if not decisions:
        errors.append("未发现任何决策记录（docs/decisions/*.md）")

    # 6) 全仓引用有效（代码注释、spec、文档都算）
    ref_scan = [root / "AGENTS.md", root / "README.md", root / "CONTRIBUTING.md"]
    for sub in ("docs", "packages", "tests", "tools"):
        ref_scan += [p for p in (root / sub).rglob("*") if p.suffix in {".md", ".ts", ".tsx", ".mjs", ".mts", ".py", ".json"}]
    bad_refs = 0
    for f in ref_scan:
        if not f.is_file() or "node_modules" in f.parts or "site-packages" in f.parts:
            continue
        try:
            text = f.read_text(encoding="utf-8")
        except (UnicodeDecodeError, OSError):
            continue
        for did in set(DID.findall(text)):
            if did not in decisions:
                errors.append(f"{f.relative_to(root)}: 引用了不存在的决策 {did}")
                bad_refs += 1
    refs_total = 0
    for f in ref_scan:
        if f.is_file() and "node_modules" not in f.parts:
            try:
                refs_total += len(set(DID.findall(f.read_text(encoding="utf-8"))))
            except (UnicodeDecodeError, OSError):
                pass

    # 7) 决策索引新鲜度
    idx = root / "docs" / "decisions" / "README.md"
    if not idx.is_file():
        errors.append("缺 docs/decisions/README.md（运行 python3 tools/docs-query.py index 生成）")
    else:
        expect = render_index(root, decisions)
        if idx.read_text(encoding="utf-8").strip() != expect.strip():
            errors.append("docs/decisions/README.md 与决策文件不一致（运行 docs-query.py index 重新生成）")

    # 8) 幽灵章节引用：现行文档不得指向 01 不存在的阿拉伯子节（01 只有〇~八）
    #    只扫登记文档（封存 spec 内的历史编号不在此列，按 03「封存 spec 不必读」处理）。
    ghost = 0
    for p in registered:
        f = root / p
        if not f.is_file():
            continue
        for n, line in enumerate(read(f).splitlines(), 1):
            if GHOST_REF_01.search(line):
                errors.append(f"{p}:{n}: 幽灵章节引用（01 无阿拉伯子节，应为中文数字节或改指现行文件）：{line.strip()[:100]}")
                ghost += 1

    for w in warns:
        print(f"[docs:check] WARN {w}", file=sys.stderr)
    if errors:
        for e in errors:
            print(f"[docs:check] FAIL {e}", file=sys.stderr)
        print(f"[docs:check] 失败 {len(errors)} 项", file=sys.stderr)
        return 1
    print(f"[docs:check] 通过：{len(registered)} 份文档 / {len(decisions)} 条决策 / {link_count} 条相对链接 / {refs_total} 处决策引用")
    if verbose:
        for did, (title, p) in sorted(decisions.items()):
            print(f"  {did}  {title}  ({p})")
    return 0


def render_index(root: Path, decisions: dict[str, tuple[str, str]]) -> str:
    by_file: dict[str, list[tuple[str, str]]] = {}
    for did, (title, p) in decisions.items():
        by_file.setdefault(p, []).append((did, title))
    lines = [
        "# 决策索引（自动生成，勿手改）",
        "",
        "> 由 `python3 tools/docs-query.py index` 从各决策文件的 `### D-切片-序号` 派生。",
        "> 检索用 `pnpm docs:find <词>`；引用格式 `D-014-03`（门禁校验存在性）。",
        "",
    ]
    for p in sorted(by_file):
        rows = sorted(by_file[p])
        lines.append(f"## {p}")
        lines.append("")
        lines.append("| ID | 决定 |")
        lines.append("|---|---|")
        for did, title in rows:
            lines.append(f"| [`{did}`]({Path(p).name}#{did}) | {title} |")
        lines.append("")
    return "\n".join(lines)


def cmd_index(root: Path, argv: list[str]) -> int:
    m = load_map(root)
    decisions: dict[str, tuple[str, str]] = {}
    for d in m["docs"]:
        if not d["path"].startswith("docs/decisions/"):
            continue
        for did, title in HEADING_DID.findall(read(root / d["path"])):
            decisions[did] = (title, d["path"])
    out = root / "docs" / "decisions" / "README.md"
    out.write_text(render_index(root, decisions) + "\n", encoding="utf-8")
    print(f"[docs:index] 已生成 {out.relative_to(root)}：{len(decisions)} 条决策")
    return 0


# ---------------------------------------------------------------- coverage
def active_specs(root: Path) -> list[Path]:
    out = []
    for p in sorted((root / "docs" / "specs").glob("*.md")):
        text = read(p)
        m = re.search(r"^## 状态\s*$\n+(.+?)(?:\n\n|\Z)", text, re.MULTILINE | re.DOTALL)
        status = m.group(1) if m else ""
        if any(w in status for w in ("粗稿", "待开始", "进行中")):
            out.append(p)
    return out


def archive_entries(text: str) -> tuple[set[str], set[str]]:
    """解析「## 档案」节：返回（被引用的文档路径, 被引用的决策 ID）。"""
    m = re.search(r"^##\s*档案.*?$([\s\S]*?)(?=^##\s|\Z)", text, re.MULTILINE)
    if not m:
        return set(), set()
    body = m.group(1)
    paths = set(re.findall(r"`(docs/[\w./-]+\.md|AGENTS\.md)`", body))
    ids = set(DID.findall(body))
    return paths, ids



def required_docs(changed: list[str], routes: list[dict]) -> dict[str, str]:
    """改动路径 → 必读文档。返回 {文档路径: 命中理由}。"""
    required: dict[str, str] = {}
    for r in routes:
        hit = [c for c in changed if any(fnmatch.fnmatch(c, g) for g in r["paths"])]
        if hit:
            for d in r["docs"]:
                required.setdefault(d, f"{hit[0]} 命中 {r['paths']}")
    return required


def rel(p: Path, root: Path) -> str:
    """仓库内路径显示为相对路径；仓库外的（--spec 传绝对路径）原样显示。"""
    try:
        return str(p.relative_to(root))
    except ValueError:
        return str(p)


def git_changed(root: Path, base: str) -> list[str]:
    """相对 base 的改动文件（含工作区未提交改动）；git 不可用时返回空列表。"""
    out: set[str] = set()
    try:
        d = subprocess.run(
            ["git", "-C", str(root), "diff", "--name-only", f"{base}...HEAD"],
            capture_output=True, text=True, check=True,
        )
        out.update(l for l in d.stdout.split("\n") if l.strip())
        # 本地验收时改动往往还没提交，HEAD 未前进——一并算进来（CI 工作区干净，结果不变）
        s = subprocess.run(
            ["git", "-C", str(root), "-c", "core.quotepath=false", "status", "--porcelain"],
            capture_output=True, text=True, check=True,
        )
        for line in s.stdout.splitlines():
            p = line[3:].strip()
            if " -> " in p:
                p = p.split(" -> ", 1)[1]
            if p:
                out.add(p)
    except subprocess.CalledProcessError:
        return []
    return sorted(out)


def cmd_coverage(root: Path, argv: list[str]) -> int:
    base = None
    spec = None
    i = 0
    while i < len(argv):
        if argv[i] == "--base":
            base = argv[i + 1]; i += 2
        elif argv[i] == "--spec":
            spec = argv[i + 1]; i += 2
        else:
            i += 1

    specs = [root / spec] if spec else active_specs(root)
    if not specs:
        print("[docs:coverage] 无活跃 spec（全部封存），覆盖检查跳过")
        if base:
            code = [c for c in git_changed(root, base) if CODE_PATH.match(c)]
            if code:
                print(
                    f"[docs:coverage] 警告：相对 {base} 改了 {len(code)} 个代码/数据文件，"
                    f"却没有活跃 spec 承载它们（首个：{code[0]}）。"
                    "文档/注释类改动可忽略；真实功能改动应先开 spec。",
                    file=sys.stderr,
                )
        return 0
    if len(specs) > 1:
        print(f"[docs:coverage] 活跃 spec 多于一份：{[rel(s, root) for s in specs]}", file=sys.stderr)
        print("[docs:coverage] 用 --spec 指定本次验收的那一份", file=sys.stderr)
        return 2
    sp = specs[0]
    if not sp.exists():
        print(f"[docs:coverage] 指定的 spec 不存在：{rel(sp, root)}", file=sys.stderr)
        return 2

    if not base:
        print("[docs:coverage] 需给 --base <git ref>（如 origin/main 或 HEAD~1）", file=sys.stderr)
        return 2
    changed = git_changed(root, base)
    if not changed:
        print("[docs:coverage] 相对 base 无改动，跳过")
        return 0

    m = load_map(root)
    required = required_docs(changed, m.get("routes", []))
    if not required:
        print(f"[docs:coverage] 改动 {len(changed)} 个文件，未命中任何「路径 → 必读」映射，跳过")
        return 0

    cited_paths, cited_ids = archive_entries(read(sp))
    if not cited_paths and not cited_ids:
        print(f"[docs:coverage] FAIL {rel(sp, root)} 缺「## 档案」节或为空", file=sys.stderr)
        print("[docs:coverage] 档案节格式见 03-DocDD-Process.md §五", file=sys.stderr)
        return 1

    # 决策 ID → 所属文件，用于「引用了某文件里的任一条裁决」即算读到该文件
    dec_owner: dict[str, str] = {}
    for d in m["docs"]:
        if d["path"].startswith("docs/decisions/"):
            for did, _t in HEADING_DID.findall(read(root / d["path"])):
                dec_owner[did] = d["path"]
    cited_via_id = {dec_owner[i] for i in cited_ids if i in dec_owner}

    # 必读了裁决文件却一条 ID 都没引用 → 只抄了路径，没真读条文
    if any(d.startswith("docs/decisions/") for d in required) and not cited_ids:
        print(f"[docs:coverage] FAIL {rel(sp, root)} 的档案节只写了路径、没有任何 D-ID", file=sys.stderr)
        print("  裁决要读到「条」，不是读到「文件」：把采用的条号（如 D-014-03）写进档案。", file=sys.stderr)
        return 1

    missing = []
    for d, why in sorted(required.items()):
        if d in cited_paths or d in cited_via_id:
            continue
        missing.append(f"{d}（因为 {why}）")

    if missing:
        print(f"[docs:coverage] FAIL {rel(sp, root)} 的档案节未覆盖本次改动的必读文档：", file=sys.stderr)
        for x in missing:
            print(f"  - {x}", file=sys.stderr)
        print("  补：先读该文档，再把路径或它里面的 D-ID 写进「## 档案」。", file=sys.stderr)
        return 1
    print(f"[docs:coverage] 通过：{len(changed)} 个改动文件 → {len(required)} 份必读文档，档案节均已覆盖")
    for d, why in sorted(required.items()):
        print(f"  ✓ {d}  ← {why}")
    return 0


def main() -> int:
    argv = sys.argv[1:]
    root = find_root(Path(__file__).resolve().parent)
    if not argv:
        print(__doc__)
        return 2
    cmd, rest = argv[0], argv[1:]
    return {
        "find": cmd_find,
        "check": cmd_check,
        "coverage": cmd_coverage,
        "index": cmd_index,
    }.get(cmd, lambda r, a: (print(__doc__), 2)[1])(root, rest)


if __name__ == "__main__":
    raise SystemExit(main())
