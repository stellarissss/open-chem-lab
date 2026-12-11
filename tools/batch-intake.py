#!/usr/bin/env python3
"""物质入库批次流水线（015 阶段 G）：候选 → 抽取 → 对拍 → 签核 → 黄金用例。

为什么要有这个脚本：新增一个物质涉及「化学事实（CAS/M/溶解度/GHS）、
PHREEQC 元素与相、显色归属」三组字段，逐个人工填会漏、会凭记忆填、会随着批次变多而失控。
本脚本把「信息集齐」变成可机器核验的前置条件——**候选表里每个字段都必须带来源**，
抽取器只允许落表里有的值，对拍器独立复算而不是复述卡上的数。

五段（子命令）：
  plan      校验候选表结构：必填字段、来源齐备、元素在基线库里存在、多价态显式且别名真实存在
  fetch     从 PubChem PUG REST 抓属性/RN/GHS，落 content/proposals/<batch>/raw/ 快照（构建期离线固化）
  facts     只把快照里的硬事实回填进候选表（CAS/M/GHS），人工叙述字段不覆盖
  extract   候选 + 快照 → 草稿卡（content/proposals/<batch>/cards/）
  crosscheck 独立复算：摩尔质量×分子式、电荷守恒、相名与 log K 逐字取自基线、视觉判定
  golden    黄金用例：草稿卡注入内存 ruleset 实跑，期望值来自限量试剂/Ksp/弱酸弱碱的独立推导
  report    签核表 signoff.json + 批次 manifest（逐文件 sha256），含用例覆盖与豁免
  promote   仅当 signoff 全部 approved 且对拍/用例全绿，才写入 compounds/ 并更新签核字段

红线（与 docs/arch/material-intake.md 一致）：
- 抽取器不发明数据：卡上每个数值都能在候选表或快照里找到出处。
- 对拍器不复述：摩尔质量由分子式 × 原子量独立算，log K 由基线库 PHASES 段读。
- AI 不做最终判定：promote 需要人在 signoff.json 里逐条写 decision。

用法：
  python3 tools/batch-intake.py plan       015-batch-20
  python3 tools/batch-intake.py fetch      015-batch-20
  python3 tools/batch-intake.py extract    015-batch-20
  python3 tools/batch-intake.py crosscheck 015-batch-20
  python3 tools/batch-intake.py golden     015-batch-20
  python3 tools/batch-intake.py report     015-batch-20
  python3 tools/batch-intake.py promote    015-batch-20
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date
from pathlib import Path
from typing import Any

REPO = Path(__file__).resolve().parents[1]
BATCH_ROOT = REPO / "content" / "proposals"
COMPOUNDS = REPO / "content" / "rules" / "neutralization" / "compounds"
THERMAL = REPO / "content" / "rules" / "neutralization" / "physics" / "thermal.json"
SPECTRA = REPO / "content" / "optics" / "species_spectra.json"

# 表型常数（原子量）与元素价态推断用的固定项：水/氢氧根里的 O/H
_O_STATE = -2
_H_STATE = 1

ELEMENT_KEY_RE = re.compile(r"([A-Z][a-z]?)(?:\(([^)]+)\))?")


# ---------------------------------------------------------------- 基础工具


def load(p: Path) -> Any:
    return json.loads(p.read_text(encoding="utf-8"))


def dump(p: Path, obj: Any) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def sha256_of(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def atomic_weights() -> dict[str, float]:
    return load(THERMAL)["constants"]["atomic_weights_g_per_mol"]["values"]


# ---------------------------------------------------------------- 分子式解析

_FRAG_RE = re.compile(r"([A-Z][a-z]?|\(|\))(\d*)")


def parse_formula(formula: str) -> dict[str, int]:
    """化学式 → 元素计数。支持括号倍数、`·`/`.` 水合段与前导系数。

    `Cu(NO3)2·3H2O` → {Cu:1, N:2, O:9, H:6}
    `CuN2O6.3H2O`（PubChem 写法）→ 同一结果。
    解析失败抛 ValueError——不允许静默返回半截结果。
    """
    text = formula.strip()
    if not text:
        raise ValueError("空分子式")
    total: dict[str, int] = {}
    # 水合段：按 · 或 . 切分，每段可带前导系数（3H2O 里的 3）
    for part in re.split(r"[·.]", text):
        part = part.strip()
        if not part:
            continue
        lead = re.match(r"^(\d+)(.*)$", part)
        factor = 1
        if lead:
            factor = int(lead.group(1))
            part = lead.group(2)
        stack: list[dict[str, int]] = [{}]
        for sym, num in _FRAG_RE.findall(part):
            if sym == "(":
                stack.append({})
            elif sym == ")":
                if len(stack) < 2:
                    raise ValueError(f"括号不配对：{formula}")
                top = stack.pop()
                k = int(num) if num else 1
                for el, c in top.items():
                    stack[-1][el] = stack[-1].get(el, 0) + c * k
            else:
                k = int(num) if num else 1
                stack[-1][sym] = stack[-1].get(sym, 0) + k
        if len(stack) != 1:
            raise ValueError(f"括号不配对：{formula}")
        for el, c in stack[0].items():
            total[el] = total.get(el, 0) + c * factor
    if not total:
        raise ValueError(f"无法解析：{formula}")
    return total


def molar_mass(formula: str, weights: dict[str, float]) -> tuple[float, list[str]]:
    """分子式 → 摩尔质量。返回 (值, 缺原子量的元素)。缺元素时不猜，值按已覆盖部分算并如实报告。"""
    counts = parse_formula(formula)
    total, missing = 0.0, []
    for el, c in counts.items():
        w = weights.get(el)
        if w is None:
            missing.append(el)
            continue
        total += w * c
    return total, missing


def element_keys(comp: dict[str, Any]) -> dict[str, int | None]:
    """`{"Fe(3)":1,"Cl":2}` → `{"Fe": 3, "Cl": None}`。价态只认括号（D-015-12）。"""
    out: dict[str, int | None] = {}
    for key, coeff in comp.items():
        m = ELEMENT_KEY_RE.fullmatch(str(key))
        if not m:
            continue
        el, st = m.group(1), m.group(2)
        out[el] = int(st.replace("+", "")) if st else None
    return out


def charge_balance(formula: str, comp: dict[str, Any],
                   default_charges: dict[str, int] | None = None) -> tuple[int | None, str]:
    """化合物电中性校验：Σ(元素计数 × 价态) 应为 0。

    价态来源优先级：卡上显式价态 → 基线库主物种电荷（`K+`→+1、`Cl-`→-1）→ O/H 固定值。
    都没有就返回 None（不判、不猜）。
    """
    counts = parse_formula(formula)
    states = element_keys(comp)
    dc = default_charges or {}
    unknown = [el for el in counts
               if el not in ("O", "H") and states.get(el) is None and el not in dc]
    if unknown:
        return None, f"元素价态未声明且主库无默认电荷：{'、'.join(unknown)}"
    total = 0
    for el, c in counts.items():
        if el == "O":
            st = _O_STATE
        elif el == "H":
            st = _H_STATE
        elif states.get(el) is not None:
            st = states[el]
        else:
            st = dc[el]
        total += c * int(st)
    return total, "Σ(计数×价态)"


# ---------------------------------------------------------------- 基线库解析


def baseline_path() -> Path:
    man = REPO / "content" / "db" / "materialized" / "manifest.json"
    if man.exists():
        dbs = (load(man).get("databases") or {})
        for name, info in dbs.items():
            out = str(info.get("output") or "")
            p = REPO / out if out else None
            if p and p.exists():
                return p
        # 兜底：按约定文件名找
        for p in sorted((REPO / "content" / "db" / "materialized").glob("*.dat")):
            return p
    return REPO / "content" / "ai-crosscheck" / "neutralization" / "minteq.dat.snapshot"


_PHASE_TOOLS: Any = None


def _build_tools() -> Any:
    """复用 tools/build-database.py 的段切分（不重复造「按白名单认段边界」的轮子）。"""
    global _PHASE_TOOLS
    if _PHASE_TOOLS is None:
        import importlib.util

        spec = importlib.util.spec_from_file_location("build_database", REPO / "tools" / "build-database.py")
        assert spec and spec.loader
        _PHASE_TOOLS = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(_PHASE_TOOLS)
    return _PHASE_TOOLS


def _section_lines(path: Path, keyword: str) -> list[str]:
    text = path.read_text(encoding="utf-8", errors="replace")
    lines = text.splitlines()
    out: list[str] = []
    for sec in _build_tools().split_sections(text):
        if sec["keyword"] != keyword:
            continue
        out.extend(lines[sec["start"] + 1:sec["end"]])
    return out


def baseline_phases(path: Path) -> dict[str, dict[str, Any]]:
    """解析 PHASES 段：相名 → {reaction, log_k, delta_h}。

    段边界与段内条目都由 build-database.py 的同一套规则给出（顶格 = 条目，
    `O2(AM)` 这类全大写相名不会被误判成段关键字）。
    """
    out: dict[str, dict[str, Any]] = {}
    cur: str | None = None
    buf: list[str] = []
    log_k: float | None = None
    dh: float | None = None

    def flush() -> None:
        nonlocal cur, buf, log_k, dh
        if cur:
            out[cur] = {"reaction": " ".join(x.strip() for x in buf).strip(),
                        "log_k": log_k, "delta_h": dh}
        cur, buf, log_k, dh = None, [], None, None

    for raw in _section_lines(path, "PHASES"):
        if not raw.strip() or raw.lstrip().startswith("#"):
            continue
        if raw[:1].isspace():
            s = raw.strip()
            if s.startswith("log_k"):
                log_k = float(s.split()[1])
            elif s.startswith("delta_h"):
                m = re.search(r"(-?\d+(?:\.\d*)?(?:[eE][-+]?\d+)?)", s)
                dh = float(m.group(1)) if m else None
            elif cur and "=" in s:
                buf.append(s)
            continue
        flush()
        cur = raw.strip().split()[0]
    flush()
    return out


def master_species(path: Path) -> dict[str, set[str]]:
    """与求解器同源的价态表：元素 → 主物种的价态别名集合。"""
    groups: dict[str, set[str]] = {}
    for raw in _section_lines(path, "SOLUTION_MASTER_SPECIES"):
        s = raw.strip()
        if not s or s.startswith("#"):
            continue
        parts = s.split()
        if len(parts) < 2:
            continue
        m = ELEMENT_KEY_RE.fullmatch(parts[0])
        if not m:
            continue
        groups.setdefault(m.group(1), set()).add((m.group(2) or "").replace("+", ""))
    return groups


def master_default_charges(path: Path) -> dict[str, int]:
    """元素 → 主物种电荷（`K+` → +1，`Cl-` → -1，`SO4-2` → -2，`H3AsO4` → 0）。

    电荷校验需要「这个元素在溶液里默认几价」，这同样是数据（库文件第一列主物种），不是常识猜测。
    电荷只认物种名末尾的 `+`/`-` 后缀（PHREEQC 写法：`SO4-2`、`NH4+`、`MnO4-`）。
    """
    out: dict[str, int] = {}
    for raw in _section_lines(path, "SOLUTION_MASTER_SPECIES"):
        s = raw.strip()
        if not s or s.startswith("#"):
            continue
        parts = s.split()
        if len(parts) < 2:
            continue
        m = ELEMENT_KEY_RE.fullmatch(parts[0])
        if not m or m.group(1) in out:
            continue
        sp = parts[1]
        cm = re.search(r"([+-])(\d*)$", sp)
        out[m.group(1)] = 0 if not cm else (int(cm.group(2) or 1) * (1 if cm.group(1) == "+" else -1))
    return out


# ---------------------------------------------------------------- 候选表


def batch_dir(batch: str) -> Path:
    return BATCH_ROOT / batch


def load_candidates(batch: str) -> dict[str, Any]:
    p = batch_dir(batch) / "candidates.json"
    if not p.exists():
        raise SystemExit(f"候选表不存在：{p.relative_to(REPO)}")
    return load(p)


REQUIRED_COMMON = ("compound_id", "names", "formula", "phase", "element_composition",
                   "purpose", "evidence")
REQUIRED_LIQUID = ("reagent_solution", "appearance")
REQUIRED_SOLID = ("appearance", "solubility", "solubility_source", "phase_name")
REQUIRED_EVIDENCE = ("molar_mass", "cas", "element_composition", "safety")


def check_candidate(c: dict[str, Any], masters: dict[str, set[str]],
                    phases: dict[str, dict[str, Any]], weights: dict[str, float],
                    charges: dict[str, int] | None = None) -> list[str]:
    """候选转卡的准入判据。返回错误列表（空 = 可抽取）。"""
    errs: list[str] = []
    cid = c.get("compound_id", "?")
    for f in REQUIRED_COMMON:
        if not c.get(f):
            errs.append(f"{cid}: 缺字段 {f}")
    if errs:
        return errs

    phase = c["phase"]
    if phase == "liquid":
        for f in REQUIRED_LIQUID:
            if not c.get(f):
                errs.append(f"{cid}: 液体卡缺 {f}")
    elif phase == "solid":
        for f in REQUIRED_SOLID:
            if not c.get(f):
                errs.append(f"{cid}: 固体卡缺 {f}")

    # 来源齐备：每个关键事实都要能回答「从哪来」
    ev = c.get("evidence") or {}
    for k in REQUIRED_EVIDENCE:
        if k not in ev:
            errs.append(f"{cid}: evidence 缺 {k} 的来源")
        elif not (ev[k] or {}).get("ref"):
            errs.append(f"{cid}: evidence[{k}] 无 ref")

    # 元素必须在基线库存在；多价态元素必须显式给价态
    comp = c.get("element_composition") or {}
    states = element_keys(comp)
    for key in comp:
        m = ELEMENT_KEY_RE.fullmatch(str(key))
        if not m:
            errs.append(f"{cid}: 元素键写法非法 {key!r}")
            continue
        el, st = m.group(1), m.group(2)
        if el not in masters:
            errs.append(f"{cid}: 基��库没有元素 {el}（需先评估 overlay，D-015-12）")
            continue
        if masters[el] and len({x for x in masters[el] if x}) > 1 and not st:
            errs.append(f"{cid}: {el} 是多价态元素，必须写 {el}(价态) 而非裸名")
        # 显式价态必须是基线库真有的主物种：PHREEQC 对未知元素键静默丢弃（实测 Pb(2) 让 Pb 总量变 0），
        # 所以这里必须拦，不能等求解器给个「什么都没沉淀」的假成功。
        if st and st not in masters[el]:
            have = "、".join(sorted(x or "（裸名）" for x in masters[el])) or "无"
            errs.append(f"{cid}: 基线库 {el} 没有价态 {st} 的主物种（现有：{have}）")

    # 分子式与元素计量一致（价态不影响元素集合）
    try:
        f_counts = parse_formula(c["formula"])
        declared = set(states)
        # O/H 由水提供，不列入 element_composition；其余元素必须与分子式完全一致
        heavy = {el for el in f_counts if el not in ("O", "H")}
        if declared != heavy:
            errs.append(f"{cid}: element_composition 元素 {sorted(declared)} ≠ 分子式重元素 {sorted(heavy)}")
    except ValueError as e:
        errs.append(f"{cid}: 分子式解析失败（{e}）")

    # 电荷守恒
    try:
        q, why = charge_balance(c["formula"], comp, charges)
        if q is None:
            errs.append(f"{cid}: 无法验证电中性——{why}")
        elif q != 0:
            errs.append(f"{cid}: 电荷不守恒 Σ={q}（{c['formula']}：{why}）")
    except ValueError as e:
        errs.append(f"{cid}: 电荷校验失败（{e}）")

    # 摩尔质量与分子式自洽（容差 0.5%，覆盖 PubChem 与 CIAAW 原子量的舍入差）
    try:
        calc, missing = molar_mass(c["formula"], weights)
        if missing:
            errs.append(f"{cid}: 原子量表缺 {'、'.join(missing)}（先补 IUPAC 值）")
        stated = float(ev.get("molar_mass", {}).get("value") or 0)
        if stated and calc and abs(stated - calc) / calc > 0.005:
            errs.append(f"{cid}: 声明的 M={stated} 与分子式复算 {calc:.3f} 差 "
                        f"{abs(stated - calc) / calc:.2%}（>0.5%）")
    except ValueError as e:
        errs.append(f"{cid}: 摩尔质量复算失败（{e}）")

    # 固体相必须在基线库，且 phase_composition 与分子式元素集合一致
    if phase == "solid":
        pn = c["phase_name"]
        if pn not in phases:
            errs.append(f"{cid}: 基线库没有相 {pn}（需 overlay，不许换库）")
        else:
            comp_keys = set(element_keys(c.get("phase_composition") or {}))
            f_keys = {el for el in parse_formula(c["formula"]) if el not in ("O", "H")}
            if comp_keys != f_keys:
                errs.append(f"{cid}: phase_composition {sorted(comp_keys)} ≠ 分子式 {sorted(f_keys)}")

    return errs


def cmd_plan(batch: str) -> int:
    data = load_candidates(batch)
    path = baseline_path()
    masters, phases = master_species(path), baseline_phases(path)
    weights, charges = atomic_weights(), master_default_charges(path)
    cands = data.get("candidates") or []
    bad = 0
    print(f"[plan] 批次 {batch}：{len(cands)} 项候选；基线 {path.name}")
    for c in cands:
        errs = check_candidate(c, masters, phases, weights, charges)
        mark = "OK " if not errs else "!! "
        print(f"  {mark}{c.get('compound_id', '?'):34s} {c.get('formula', '')}")
        for e in errs:
            print(f"      - {e}")
        bad += bool(errs)
    target = data.get("target_count")
    if target and len(cands) != target:
        print(f"  !! 候选数 {len(cands)} ≠ target_count {target}")
        bad += 1
    print(f"[plan] {len(cands) - bad}/{len(cands)} 项通过")
    return 0 if bad == 0 else 1


# ---------------------------------------------------------------- PubChem 抓取

UA = "ST-Crucible-intake/1.0 (offline batch; contact: project maintainer)"
PUG = "https://pubchem.ncbi.nlm.nih.gov/rest"


def _get(url: str) -> dict[str, Any]:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode("utf-8"))


PUGVIEW_HEADINGS = ("GHS+Classification", "Color%2FForm", "Solubility", "CAS")


def fetch_one(query: str) -> dict[str, Any]:
    """抓一个物质的属性 / Registry Number / 外观 / 溶解度 / GHS。原始片段原样落盘，可追溯。"""
    q = urllib.parse.quote(query)
    props = _get(f"{PUG}/pug/compound/name/{q}/property/MolecularFormula,MolecularWeight,IUPACName/JSON")
    cid = props["PropertyTable"]["Properties"][0]["CID"]
    rn = _get(f"{PUG}/pug/compound/cid/{cid}/xrefs/RN/JSON")
    views: dict[str, Any] = {}
    for h in PUGVIEW_HEADINGS:
        key = urllib.parse.unquote(h).split("+")[0].lower().replace("/", "_")
        try:
            views[key] = _get(f"{PUG}/pug_view/data/compound/{cid}/JSON?heading={h}")
        except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError):
            views[key] = None  # 水合物常无 PUG-View 记录，缺就是缺，不编
    return {"query": query, "cid": cid, "properties": props, "registry_numbers": rn,
            "views": views, "ghs": views.get("ghs")}


def view_strings(view: dict[str, Any] | None, limit: int = 12) -> list[str]:
    """PUG-View 片段里的文本值（按出现顺序）。只做提取，不做归纳。"""
    out: list[str] = []

    def walk(node: Any) -> None:
        if isinstance(node, dict):
            for item in (node.get("Information") or []):
                for s in ((item.get("Value") or {}).get("StringWithMarkup") or []):
                    txt = str(s.get("String") or "").strip()
                    if txt and txt not in out:
                        out.append(txt)
            for v in node.values():
                walk(v)
        elif isinstance(node, list):
            for v in node:
                walk(v)

    if view:
        walk(view)
    return out[:limit]


def cmd_fetch(batch: str) -> int:
    data = load_candidates(batch)
    raw = batch_dir(batch) / "raw"
    ok = fail = 0
    for c in data["candidates"]:
        cid = c["compound_id"]
        out = raw / f"{cid}.json"
        if out.exists():
            print(f"  =  {cid}（已缓存）")
            ok += 1
            continue
        try:
            payload = fetch_one(c.get("query") or c["names"]["en"])
        except Exception as e:  # 网络/404 都要如实报，不静默跳过
            print(f"  !! {cid}: {e}")
            fail += 1
            continue
        payload["fetched_on"] = date.today().isoformat()
        payload["source"] = {"name": "PubChem", "endpoint": PUG,
                             "license": "public domain (US NIH)", "cid": payload["cid"]}
        dump(out, payload)
        print(f"  +  {cid} CID={payload['cid']}")
        time.sleep(0.25)  # PubChem 建议 ≤5 req/s；每项 5 个请求
        ok += 1
    print(f"[fetch] 新增/命中 {ok}，失败 {fail}")
    return 0 if fail == 0 else 1


def ghs_summary(raw: dict[str, Any]) -> dict[str, Any]:
    """从 PUG-View 记录里抽 H 码与信号词。抽不到就返回空——不猜。"""
    codes: list[str] = []
    signal: str | None = None

    def walk(node: Any) -> None:
        nonlocal signal
        if isinstance(node, dict):
            name = str(node.get("Name") or "")
            if "Hazard Statements" in name:
                for item in (node.get("Value") or {}).get("StringWithMarkup") or []:
                    s = str(item.get("String") or "")
                    for m in re.finditer(r"\b(H\d{3}[a-zA-Z]?)\b", s):
                        if m.group(1) not in codes:
                            codes.append(m.group(1))
            if name == "Signal":
                for item in (node.get("Value") or {}).get("StringWithMarkup") or []:
                    s = str(item.get("String") or "").strip().lower()
                    if s in ("danger", "warning"):
                        signal = s
            for v in node.values():
                walk(v)
        elif isinstance(node, list):
            for v in node:
                walk(v)

    if raw.get("ghs"):
        walk(raw["ghs"])
    word = "none" if not codes else ("danger" if signal == "danger" else "warning")
    return {"codes": sorted(codes), "signal_word": word}


def cas_from(raw: dict[str, Any]) -> tuple[str | None, list[str]]:
    """取该记录的主 CAS，并用 xrefs 里的 CAS 做交叉。返回 (主 CAS, 与主 CAS 不同的其余 CAS)。

    不能取 `xrefs/RN` 里的第一个 CAS 格式串：那里面混着「相关物质」的号——实测 KI 的 RN 列表
    首项是 18-冠-6 的 17455-13-9。主 CAS 只能读 PUG-View 的 `CAS` 字段（主记录自述）。
    """
    prim: str | None = None
    for v in view_strings((raw.get("views") or {}).get("cas"), limit=20):
        if re.fullmatch(r"\d{2,7}-\d{2}-\d", v):
            prim = v
            break
    others: list[str] = []
    for info in (raw.get("registry_numbers") or {}).get("InformationList", {}).get("Information", []):
        for rn in info.get("RN") or []:
            if re.fullmatch(r"\d{2,7}-\d{2}-\d", str(rn)) and str(rn) != prim:
                others.append(str(rn))
    if prim is None and others:
        prim = others[0]  # 无 CAS 字段时退回 xrefs，但调用方据此记 note
    return prim, others


def pubchem_props(raw: dict[str, Any]) -> dict[str, Any]:
    return ((raw.get("properties") or {}).get("PropertyTable", {}).get("Properties") or [{}])[0]


def cmd_facts(batch: str) -> int:
    """把快照里的硬事实回填进候选表（只填空值，不覆盖人工写的叙述字段）。

    回填项：PubChem 分子式/摩尔质量、主 CAS、GHS 码与信号词。
    分子式先与候选表的 expected_formula 对齐——对不上就是抽到了错的记录，直接报红。
    """
    data = load_candidates(batch)
    filled = changed = 0
    bad = 0
    for c in data["candidates"]:
        cid = c["compound_id"]
        rawp = batch_dir(batch) / "raw" / f"{cid}.json"
        if not rawp.exists():
            print(f"  !! {cid}: 缺快照")
            bad += 1
            continue
        raw = load(rawp)
        pr = pubchem_props(raw)
        formula = str(pr.get("MolecularFormula") or "")
        if c.get("expected_formula"):
            try:
                same = parse_formula(formula) == parse_formula(c["expected_formula"])
            except ValueError:
                same = False
            if not same:
                print(f"  !! {cid}: 快照分子式 {formula} ≠ expected {c['expected_formula']}（抽错记录）")
                bad += 1
                continue
        ev = c.setdefault("evidence", {})
        mw = pr.get("MolecularWeight")
        if mw and not (ev.get("molar_mass") or {}).get("value"):
            ev.setdefault("molar_mass", {})["value"] = float(mw)
            ev["molar_mass"]["ref"] = (f"PubChem CID {raw['cid']} property/MolecularWeight"
                                       f"（快照 raw/{cid}.json）+ 分子式×IUPAC 原子量复算")
            filled += 1
        cas, others = cas_from(raw)
        if cas and not c.get("cas_number"):
            c["cas_number"] = cas
            filled += 1
        if others:
            c["crosscheck_note"] = f"PubChem 该记录另列 {len(others)} 个 CAS：{'、'.join(others[:4])}"
        ghs = ghs_summary(raw)
        if ghs["codes"] and not c.get("ghs_codes"):
            c["ghs_codes"] = ghs["codes"]
            c["signal_word"] = ghs["signal_word"]
            filled += 1
        c["pubchem_facts"] = {
            "cid": raw["cid"],
            "molecular_formula": formula,
            "molecular_weight": mw,
            "color_form": view_strings((raw.get("views") or {}).get("color_form"), 4),
            "solubility_raw": view_strings((raw.get("views") or {}).get("solubility"), 4),
        }
        changed += 1
    dump(batch_dir(batch) / "candidates.json", data)
    print(f"[facts] 回填 {filled} 个字段，覆盖 {changed} 项；{bad} 项失败")
    return 0 if bad == 0 else 1


# ---------------------------------------------------------------- 抽取


def build_card(c: dict[str, Any], raw: dict[str, Any], phases: dict[str, dict[str, Any]],
               spectra_records: list[dict[str, Any]]) -> dict[str, Any]:
    """候选 + 快照 → 化合物卡草稿。所有值都有出处：PubChem 快照、基线库、候选表。"""
    props = pubchem_props(raw)
    ghs = ghs_summary(raw)
    cid = c["compound_id"]
    ev = c["evidence"]
    pchem_ref = f"PubChem CID {raw['cid']}（PUG-View，快照 {raw.get('fetched_on', '?')}）"
    comp = c["element_composition"]
    cas, other_cas = cas_from(raw)

    card: dict[str, Any] = {
        "schema_version": "st.compound.v1",
        "compound_id": cid,
        "names": c["names"],
        "formula": c["formula"],
        "cas_number": cas_from(raw)[0] or c.get("cas_number"),
        "data_class": "fact",
        "properties": {
            "molar_mass_g_mol": float(ev["molar_mass"]["value"]),
            "reference_temp_K": 298.15,
            "phase": c["phase"],
            "element_composition": comp,
        },
        "safety": {
            "ghs_codes": ghs["codes"] or list(c.get("ghs_codes") or []),
            "signal_word": ghs["signal_word"] if ghs["codes"] else (c.get("signal_word") or "none"),
            "hazard_notes": c.get("hazard_notes") or f"按 PubChem GHS 分类（{pchem_ref}）；试剂级操作按 SDS 执行。",
        },
        "presentation": {
            "appearance": c["appearance"],
            "color_source": c.get("color_source") or "colorless",
        },
        "source": {
            "kind": "authoritative_db",
            "ref": f"{pchem_ref}；PHREEQC minteq.dat.snapshot（元素计量与相）；{ev['molar_mass'].get('ref', '')}",
            "endpoint": None,
            "license": "public domain",
            "version": "PubChem 2026 / minteq 2016",
            "snapshot_date": raw.get("fetched_on") or date.today().isoformat(),
            "sha256": None,
        },
        "confidence": {
            "level": "verified",
            "note": (c.get("confidence_note")
                     or "分子式、摩尔质量、CAS 由 PubChem 主记录快照与分子式×原子量双向对拍；元素计量与相名取自基线库。")
                    + (f" 该记录另列 {len(other_cas)} 个 CAS（相关物质），主 CAS 取 PUG-View `CAS` 字段。" if other_cas else ""),
        },
        "review": {
            "status": "pending",
            "reviewer": None,
            "date": None,
            "ai_crosscheck": f"content/proposals/{c.get('_batch', '')}/crosscheck/{cid}.json",
        },
        "rule_revision": 1,
        # schema 规定「入库即必须可玩」（const true）；未签核由 review.status=pending 表达，
        # 且草稿留在 content/proposals 下、不物化进 ruleset，直到 promote。
        "playable": True,
    }

    if c["phase"] == "liquid":
        card["properties"]["strong_electrolyte"] = bool(c.get("strong_electrolyte", True))
        card["reagent_solution"] = {
            "concentration_mol_L": float(c["reagent_solution"]["concentration_mol_L"]),
            "source": c["reagent_solution"].get("source") or "实验室常规试剂浓度（批次签核）",
        }
        card["presentation"]["solution_color"] = c.get("solution_color") or "无色"
    else:
        pn = c["phase_name"]
        ph = phases[pn]
        card["properties"].update({
            "precipitate": bool(c.get("precipitate", True)),
            "phase_name": pn,
            "phase_composition": c.get("phase_composition") or dict(comp),
            "log_k": ph["log_k"],
            "d50_mm": c.get("d50_mm", 0.01),
            "insoluble": True,
            "solubility_note": c.get("solubility_note")
            or "难溶相：溶解度由相平衡 log K 给出，不以 g/100 g 水曲线判定（D-014-02 双判据）",
            "solubility": c["solubility"],
        })
        if ph.get("delta_h") is not None:
            card["confidence"]["note"] += f" 基线相 ΔH = {ph['delta_h']}（kcal/mol 原值，未换算，仅记录）。"
        # 晶体密度只影响「沉淀体积分数」的表现量；候选表给了才写，没给就沿用求解侧默认
        if c.get("crystal_density_g_ml"):
            card["properties"]["crystal_density_g_ml"] = float(c["crystal_density_g_ml"])
            if c.get("density_source"):
                card["confidence"]["note"] += f" 晶密度：{c['density_source']}。"
        # 溶解产气（碳酸盐遇酸放 CO₂）：引擎按卡声明记账，不在代码里写死物质
        if c.get("dissolution_gas"):
            card["properties"]["dissolution_gas"] = dict(c["dissolution_gas"])
        card["presentation"]["solid_color"] = c["solid_color"]

    # 显色物种：只用候选表显式给的，或由视觉判定器回填（绝不由 id 猜）
    if c.get("color_species"):
        card["presentation"]["color_species"] = list(c["color_species"])
    return card


def cmd_extract(batch: str) -> int:
    data = load_candidates(batch)
    path = baseline_path()
    phases = baseline_phases(path)
    records = load(SPECTRA)["records"]
    outdir = batch_dir(batch) / "cards"
    n = 0
    bad = 0
    for c in data["candidates"]:
        c = dict(c)
        c["_batch"] = batch
        rawp = batch_dir(batch) / "raw" / f"{c['compound_id']}.json"
        if not rawp.exists():
            print(f"  !! {c['compound_id']}: 缺快照（先跑 fetch）")
            bad += 1
            continue
        card = build_card(c, load(rawp), phases, records)
        dump(outdir / f"{c['compound_id']}.json", card)
        n += 1
    print(f"[extract] 生成 {n} 张草稿卡 → {outdir.relative_to(REPO)}；{bad} 项缺快照")
    return 0 if bad == 0 else 1


# ---------------------------------------------------------------- 对拍


_VR: Any = None


def visual_of(card: dict[str, Any], records: list[dict[str, Any]]) -> dict[str, Any]:
    """复用 tools/visual-resolve.py 的纯函数判定，不重写判定树（文件名带连字符，按路径加载）。"""
    global _VR
    if _VR is None:
        import importlib.util

        spec = importlib.util.spec_from_file_location("visual_resolve", REPO / "tools" / "visual-resolve.py")
        assert spec and spec.loader
        _VR = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(_VR)
    return _VR.resolve(card, records)


def crosscheck_one(card: dict[str, Any], c: dict[str, Any], raw: dict[str, Any],
                   phases: dict[str, dict[str, Any]], masters: dict[str, set[str]],
                   weights: dict[str, float], records: list[dict[str, Any]],
                   charges: dict[str, int] | None = None) -> dict[str, Any]:
    cid = card["compound_id"]
    checks: list[dict[str, Any]] = []

    def add(name: str, ok: bool, detail: str) -> None:
        checks.append({"name": name, "ok": bool(ok), "detail": detail})

    # 0 schema：草稿卡必须先过 compound.v1（与内容层同一套 schema，不另设标准）
    try:
        from jsonschema import Draft202012Validator
        schema = load(REPO / "schemas" / "compound.v1.schema.json")
        errs = sorted(Draft202012Validator(schema).iter_errors(card), key=lambda e: list(e.path))
        add("schema_compound", not errs,
            "通过" if not errs else "; ".join(f"{list(e.path)}: {e.message}" for e in errs[:3]))
    except ImportError:
        add("schema_compound", False, "缺 jsonschema（pip install jsonschema）")

    # 1 分子式：PubChem 与卡一致（元素计数逐个比对，不是字符串比对）
    pchem_formula = str(pubchem_props(raw).get("MolecularFormula") or "")
    try:
        same = parse_formula(pchem_formula) == parse_formula(card["formula"])
        add("formula_pubchem", same, f"PubChem {pchem_formula} vs 卡 {card['formula']}")
    except ValueError as e:
        add("formula_pubchem", False, f"分子式不可解析：{e}")

    # 2 摩尔质量：由卡上分子式 × 原子量独立复算
    calc, missing = molar_mass(card["formula"], weights)
    stated = float(card["properties"]["molar_mass_g_mol"])
    add("molar_mass", not missing and abs(calc - stated) <= max(0.05, 0.005 * calc),
        f"复算 {calc:.3f}（缺 {missing or '无'}）vs 卡 {stated}")

    # 3 摩尔质量与 PubChem 一致（第二权威锚）
    pmw = pubchem_props(raw).get("MolecularWeight")
    if pmw:
        add("molar_mass_pubchem", abs(float(pmw) - stated) <= max(0.05, 0.002 * float(pmw)),
            f"PubChem {pmw} vs 卡 {stated}")

    # 4 CAS 格式
    cas = card.get("cas_number") or ""
    add("cas_format", bool(re.fullmatch(r"\d{2,7}-\d{2}-\d", cas)), f"CAS {cas or '（缺）'}")

    # 5 电中性
    q, why = charge_balance(card["formula"], card["properties"]["element_composition"], charges)
    add("electroneutral", q == 0, f"Σ={q}（{why}）")

    # 6 元素都在基线库 + 多价态显式
    comp = card["properties"]["element_composition"]
    bad_el, bad_val = [], []
    for key in comp:
        m = ELEMENT_KEY_RE.fullmatch(str(key))
        if not m:
            bad_el.append(str(key))
            continue
        el, st = m.group(1), m.group(2)
        if el not in masters:
            bad_el.append(el)
        elif len({x for x in masters[el] if x}) > 1 and not st:
            bad_val.append(el)
    add("baseline_elements", not bad_el and not bad_val,
        f"缺元素 {bad_el or '无'}；裸多价态 {bad_val or '无'}")

    # 7 固相：相名、log K、元素计量逐字取自基线
    if card["properties"]["phase"] == "solid":
        pn = card["properties"]["phase_name"]
        ph = phases.get(pn)
        add("phase_in_baseline", ph is not None, f"相 {pn} {'存在' if ph else '缺失'}")
        if ph:
            add("log_k_from_baseline", abs(float(ph["log_k"] or 0) - float(card["properties"]["log_k"])) < 1e-9,
                f"基线 {ph['log_k']} vs 卡 {card['properties']['log_k']}")
            comp_keys = set(element_keys(card["properties"]["phase_composition"]))
            f_keys = {el for el in parse_formula(card["formula"]) if el not in ("O", "H")}
            add("phase_composition", comp_keys == f_keys, f"{sorted(comp_keys)} vs 分子式重元素 {sorted(f_keys)}")

    # 8 视觉判定
    vis = visual_of(card, records)
    add("visual_resolve", vis["status"] == "ok",
        f"declared={vis['declared']} expected={vis['expected']} status={vis['status']}")

    ok = all(x["ok"] for x in checks)
    return {
        "compound_id": cid,
        "generated_by": "tools/batch-intake.py crosscheck",
        "date": date.today().isoformat(),
        "ok": ok,
        "checks": checks,
        "visual": vis,
        "purpose": c.get("purpose"),
        "sources": {
            "pubchem": f"content/proposals/{c['_batch']}/raw/{cid}.json",
            "baseline": str(baseline_path().relative_to(REPO)),
        },
    }


def cmd_crosscheck(batch: str) -> int:
    data = load_candidates(batch)
    path = baseline_path()
    phases, masters = baseline_phases(path), master_species(path)
    weights, charges = atomic_weights(), master_default_charges(path)
    records = load(SPECTRA)["records"]
    outdir = batch_dir(batch) / "crosscheck"
    bad = 0
    for c in data["candidates"]:
        c = dict(c)
        c["_batch"] = batch
        cid = c["compound_id"]
        cardp = batch_dir(batch) / "cards" / f"{cid}.json"
        rawp = batch_dir(batch) / "raw" / f"{cid}.json"
        if not cardp.exists() or not rawp.exists():
            print(f"  !! {cid}: 缺草稿卡或快照")
            bad += 1
            continue
        res = crosscheck_one(load(cardp), c, load(rawp), phases, masters, weights, records, charges)
        dump(outdir / f"{cid}.json", res)
        mark = "OK " if res["ok"] else "!! "
        fails = [x["name"] for x in res["checks"] if not x["ok"]]
        print(f"  {mark}{cid:34s} {len(res['checks'])} 项" + (f"  失败：{fails}" if fails else ""))
        bad += not res["ok"]
    print(f"[crosscheck] {len(data['candidates']) - bad}/{len(data['candidates'])} 项全绿")
    return 0 if bad == 0 else 1


# ---------------------------------------------------------------- 黄金用例


def _solver_module() -> Any:
    """按需装载求解器（避免 plan/facts 这类纯数据步骤被 phreeqpython 拖慢）。"""
    global _SOLVER
    if _SOLVER is None:
        import sys

        src = str(REPO / "packages" / "solver-worker" / "src")
        if src not in sys.path:
            sys.path.insert(0, src)
        from st_solver_worker import solver  # noqa: PLC0415

        _SOLVER = solver
    return _SOLVER


_SOLVER: Any = None


def _ruleset_with_drafts(batch: str) -> dict[str, Any]:
    """物化 ruleset + 本批草稿卡。草稿不进 content/compounds，只在内存里参与求解。"""
    rs = _solver_module().load_ruleset(REPO)
    have = {c["compound_id"] for c in rs.get("compounds") or []}
    drafts = [load(p) for p in sorted((batch_dir(batch) / "cards").glob("*.json"))]
    rs["compounds"] = list(rs.get("compounds") or []) + [c for c in drafts if c["compound_id"] not in have]
    return rs


def cmd_golden(batch: str) -> int:
    """黄金用例（spec-015 阶段 G 第五段）：用本批草稿卡实跑代表性配方。

    期望值必须来自**独立的化学推导**（限量试剂计量、Ksp、弱碱/弱酸公式），
    不能抄求解器输出——否则只是把 bug 固化成基线。范围（min/max）用于
    「溶解度显著、只能锁大部分析出」的体系，note 里说明为什么不是定值。
    """
    data = load_candidates(batch)
    cases = data.get("golden_cases") or []
    if not cases:
        print("[golden] 候选表未声明 golden_cases（黄金用例是本段必产物）")
        return 1
    solver = _solver_module()
    rs = _ruleset_with_drafts(batch)
    # 相名 → 固相卡 id：黄金用例的「参与化合物」要落到卡上，报告才能按卡汇总
    owner = {c["phase_name"]: c["compound_id"] for c in data["candidates"]
             if c.get("phase") == "solid" and c.get("phase_name")}
    rel = float(data.get("golden_mol_tolerance_rel", 0.03))
    out, bad = [], 0
    for case in cases:
        cid = case["case_id"]
        try:
            res = solver.solve({"container_id": f"golden-{cid}", **case["solve_input"]}, rs, REPO)
        except Exception as exc:  # 求解炸了就是失败，不吞
            out.append({"case_id": cid, "ok": False, "reason": f"solve 抛错：{exc}"})
            print(f"  !! {cid}: solve 抛错 {exc}")
            bad += 1
            continue
        errs: list[str] = []
        if res.get("outcome") != "solved":
            errs.append(f"outcome={res.get('outcome')} ({res.get('reason')})")
        got = {p["phase_name"]: p for p in res.get("precipitates") or []}
        exp = case.get("expect") or {}
        phase_cids = {owner[w["phase_name"]] for w in (exp.get("precipitates") or [])
                      if w.get("phase_name") in owner}
        compounds = sorted({s["compound_id"] for s in case["solve_input"]["substances"]} | phase_cids)
        for want in exp.get("precipitates") or []:
            p = got.get(want["phase_name"])
            mol = float(p["mol"]) if p else 0.0
            if "mol" in want:
                target = float(want["mol"])
                if abs(mol - target) > max(1e-9, abs(target) * rel):
                    errs.append(f"{want['phase_name']} {mol * 1e3:.4f} mmol ≠ {target * 1e3:.4f}")
            if "min_mol" in want and mol < float(want["min_mol"]) - 1e-12:
                errs.append(f"{want['phase_name']} {mol * 1e3:.4f} mmol < 下限 {float(want['min_mol']) * 1e3:.4f}")
            if "max_mol" in want and mol > float(want["max_mol"]) + 1e-12:
                errs.append(f"{want['phase_name']} {mol * 1e3:.4f} mmol > 上限 {float(want['max_mol']) * 1e3:.4f}")
        if "ph" in exp:
            tol = float(exp.get("ph_tolerance", 0.15))
            got_ph = float(res.get("ph") or 0.0)
            if abs(got_ph - float(exp["ph"])) > tol:
                errs.append(f"pH {got_ph:.3f} ≠ {float(exp['ph']):.2f}±{tol}")
        if exp.get("absent_phases"):
            for name in exp["absent_phases"]:
                p = got.get(name)
                if p and float(p["mol"]) > 1e-9:
                    errs.append(f"{name} 应缺席，实际 {float(p['mol']) * 1e3:.4f} mmol")
        for want in exp.get("gas_release") or []:
            g = next((x for x in res.get("gas_release") or []
                      if x["compound_id"] == want["compound_id"]), None)
            if not g:
                errs.append(f"未产出 {want['compound_id']} gas_release")
            elif "mol" in want:
                target = float(want["mol"])
                if abs(float(g["mol"]) - target) > max(1e-9, target * rel):
                    errs.append(f"气体 {want['compound_id']} {float(g['mol']) * 1e3:.4f} mmol ≠ {target * 1e3:.4f}")
        rec = {
            "case_id": cid,
            "setup": case.get("setup"),
            "rule": case.get("rule"),
            "compounds": compounds,
            "ok": not errs,
            "outcome": res.get("outcome"),
            "ph": res.get("ph"),
            "precipitates": [{"phase_name": p["phase_name"], "mol": p["mol"]} for p in got.values()],
            "gas_release": [{"compound_id": g["compound_id"], "mol": g["mol"]}
                            for g in res.get("gas_release") or []],
            "failures": errs,
        }
        out.append(rec)
        bad += bool(errs)
        brief = "、".join(f"{p['phase_name']} {float(p['mol']) * 1e3:.3f} mmol" for p in got.values()) or "无固相"
        print(f"  {'OK ' if not errs else '!! '}{cid:30s} {brief}" + (f"  失败：{errs}" if errs else ""))

    dump(batch_dir(batch) / "golden.json", {
        "batch_id": batch,
        "generated_by": "tools/batch-intake.py golden",
        "generated_on": date.today().isoformat(),
        "method": "草稿卡注入内存 ruleset 后实跑；期望值来自限量试剂计量 / Ksp / 弱酸弱碱公式的独立推导",
        "mol_tolerance_rel": rel,
        "cases": out,
    })
    print(f"[golden] {len(cases) - bad}/{len(cases)} 条通过 → {batch_dir(batch).name}/golden.json")
    return 0 if bad == 0 else 1


# ---------------------------------------------------------------- 报告与上架


def cmd_report(batch: str) -> int:
    data = load_candidates(batch)
    bdir = batch_dir(batch)
    goldp = bdir / "golden.json"
    gold = load(goldp) if goldp.exists() else {"cases": []}
    # 化合物 → 它参与的黄金用例（用例记录里已展开 compounds，报告不再猜）
    touched: dict[str, list[dict[str, Any]]] = {}
    for case in gold.get("cases") or []:
        for cid in case.get("compounds") or []:
            touched.setdefault(cid, []).append(
                {"case_id": case["case_id"], "ok": bool(case.get("ok"))})
    rows, manifest, bad = [], {}, 0
    for c in data["candidates"]:
        cid = c["compound_id"]
        ccp = bdir / "crosscheck" / f"{cid}.json"
        cardp = bdir / "cards" / f"{cid}.json"
        if not ccp.exists():
            bad += 1
            continue
        cc = load(ccp)
        vis = cc["visual"]
        rows.append({
            "compound_id": cid,
            "formula": c.get("formula"),
            "phase": c.get("phase"),
            "purpose": c.get("purpose"),
            "crosscheck_ok": cc["ok"],
            "failed": [x["name"] for x in cc["checks"] if not x["ok"]],
            "visual": {"declared": vis["declared"], "expected": vis["expected"],
                       "status": vis["status"], "basis": vis["basis"]},
            "golden": {"cases": touched.get(cid, []),
                       "ok": all(x["ok"] for x in touched.get(cid, [])),
                       "covered": bool(touched.get(cid))},
            "decision": "pending",
            "reviewer": None,
            "date": None,
            "note": "",
        })
        if cardp.exists():
            manifest[f"cards/{cid}.json"] = sha256_of(cardp)
        manifest[f"crosscheck/{cid}.json"] = sha256_of(ccp)
        bad += not cc["ok"]

    signoff = {
        "batch_id": batch,
        "generated_by": "tools/batch-intake.py report",
        "generated_on": date.today().isoformat(),
        "rule": "decision 只能由人填写：approved / rejected / deferred；promote 要求全 approved 且对拍全绿",
        "golden": {
            "total": len(gold.get("cases") or []),
            "passed": sum(1 for x in gold.get("cases") or [] if x.get("ok")),
            "all_ok": bool(gold.get("cases")) and all(x.get("ok") for x in gold.get("cases") or []),
        },
        "items": rows,
    }
    # 黄金用例覆盖：每张卡要么被某条用例实跑过，要么在候选表里写明豁免理由（如纯显色试剂的验收走视觉）
    by_id = {c["compound_id"]: c for c in data["candidates"]}
    uncovered, exempt = [], []
    for r in rows:
        cid = r["compound_id"]
        if r["golden"]["covered"]:
            continue
        why = (by_id.get(cid) or {}).get("golden_exempt")
        (exempt if why else uncovered).append({"compound_id": cid, "reason": why})
    signoff["golden"]["uncovered"] = uncovered
    signoff["golden"]["exempt"] = exempt
    dump(bdir / "signoff.json", signoff)
    manifest["golden.json"] = sha256_of(goldp) if goldp.exists() else None
    dump(bdir / "manifest.json", {
        "batch_id": batch,
        "generated_on": date.today().isoformat(),
        "baseline": str(baseline_path().relative_to(REPO)),
        "baseline_sha256": sha256_of(baseline_path()),
        "files": manifest,
    })
    print(f"[report] {len(rows)} 项 → {bdir.relative_to(REPO)}/signoff.json")
    print(f"         对拍未过 {bad} 项；黄金用例 {signoff['golden']['passed']}/{signoff['golden']['total']}；待人工 decision")
    if uncovered:
        print(f"  !! 未被黄金用例覆盖且无豁免：{[x['compound_id'] for x in uncovered]}")
    for r in rows:
        if r["failed"]:
            print(f"  !! {r['compound_id']}: {r['failed']}")
    return 0 if bad == 0 and not uncovered else 1


def cmd_promote(batch: str) -> int:
    bdir = batch_dir(batch)
    signoff = load(bdir / "signoff.json")
    items = signoff.get("items") or []
    pending = [r["compound_id"] for r in items if r.get("decision") != "approved"]
    if pending:
        print(f"[promote] 拒绝上架：{len(pending)} 项未 approved（{', '.join(pending[:6])}…）")
        return 1
    bad = [r["compound_id"] for r in items if not r["crosscheck_ok"]]
    if bad:
        print(f"[promote] 拒绝上架：对拍未过 {bad}")
        return 1
    # 黄金用例是第五段产物：用例不绿或有关键物种没被覆盖，同样不许上架
    g = signoff.get("golden") or {}
    if not g.get("all_ok"):
        print(f"[promote] 拒绝上架：黄金用例未全绿（{g.get('passed')}/{g.get('total')}）")
        return 1
    if g.get("uncovered"):
        print(f"[promote] 拒绝上架：未被用例覆盖且无豁免 {[x['compound_id'] for x in g['uncovered']]}")
        return 1
    n = 0
    for r in items:
        cid = r["compound_id"]
        card = load(bdir / "cards" / f"{cid}.json")
        card["review"] = {
            "status": "signed_off",
            "reviewer": r.get("reviewer") or signoff.get("reviewer"),
            "date": r.get("date") or date.today().isoformat(),
            "ai_crosscheck": str((bdir / "crosscheck" / f"{cid}.json").relative_to(REPO)),
        }
        card["playable"] = True
        dump(COMPOUNDS / f"{cid}.json", card)
        n += 1
    print(f"[promote] 上架 {n} 张卡 → {COMPOUNDS.relative_to(REPO)}")
    print("          下一步：python3 tools/materialize-rules.py && python3 tests/schema-validate/validate.py")
    return 0


# ---------------------------------------------------------------- CLI


def main() -> int:
    ap = argparse.ArgumentParser(description="物质入库批次流水线（015 阶段 G）")
    ap.add_argument("stage", choices=["plan", "fetch", "facts", "extract", "crosscheck",
                                      "golden", "report", "promote"])
    ap.add_argument("batch")
    args = ap.parse_args()
    return {
        "plan": cmd_plan, "fetch": cmd_fetch, "facts": cmd_facts, "extract": cmd_extract,
        "crosscheck": cmd_crosscheck, "golden": cmd_golden,
        "report": cmd_report, "promote": cmd_promote,
    }[args.stage](args.batch)


if __name__ == "__main__":
    raise SystemExit(main())
