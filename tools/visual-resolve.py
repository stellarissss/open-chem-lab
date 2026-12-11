#!/usr/bin/env python3
"""物质视觉确定器（015）：把「这个物质溶液是什么颜色」从口头裁决变成确定性判定。

判定不靠模型、不靠联网、不靠人工逐个拍板，只靠三样已有数据：
  1. 化合物卡的 `element_composition`（显色元素与价态）
  2. `species_spectra.json` 每条谱的 `assignment`（元素 + 氧化态归属）
  3. 卡上的 `insoluble`（难溶固体的溶液不显色，外观走 solid_color）

判定树（穷尽且互斥）：
  A 无元素计量（有机还原剂/指示剂） → 看 color_species 是否显式引用谱表
  B 难溶固体 → 溶液无色（固体色另管）；若元素本可显色，记 note 供抽检
  C 匹配到谱记录
      visible_peak ≥ 1 L·mol⁻¹·cm⁻¹ → 按数据级别要求声明（measured→spectrum / band_model / from_color）
      visible_peak < 1               → 要求 `spectrum`（可见区近无色，但弱吸收真实存在，不得抹掉）
  D 无匹配 → colorless（「无谱即无色」是既定口径，谱表就是显色白名单）

级别只降不升：卡声明必须恰好等于数据支持的最高级别。
  声明偏低 = 有数据不用（underdeclared）；声明偏高 = 用弱数据冒充（overstated）。两者都红。

用法：
  python3 tools/visual-resolve.py                 # 审计全库，遇不一致退出 1
  python3 tools/visual-resolve.py --explain Cu+2  # 打印某张卡的判定树
  python3 tools/visual-resolve.py --json          # 机器可读
  python3 tools/visual-resolve.py --write-ledger  # 写 content/visual-audit/auto-verdicts.json
"""
from __future__ import annotations

import argparse
import json
import math
import re
import sys
from pathlib import Path
from typing import Any

VISIBLE_RANGE_NM = (380.0, 780.0)
# 0.1 mol/L × 1 cm 下 A≈0.1，肉眼可辨的下限；低于此在常规浓度下看不出来
VISIBLE_EPS_FLOOR = 1.0
LEVEL_RANK = {"from_color": 0, "band_model": 1, "spectrum": 2}
METHOD_TO_REQUIRED = {"measured": "spectrum", "band_model": "band_model", "from_color": "from_color"}


def load_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def parse_element_keys(comp: dict[str, Any]) -> dict[str, set[str]]:
    """`{"Fe(2)": 1, "Cl": 2}` → `{"Fe": {"2"}, "Cl": {""}}`。

    价态只认圆括号里的写法（D-015-12 的显式口径）；裸名表示「该元素未声明价态」。
    """
    out: dict[str, set[str]] = {}
    for key in comp:
        m = re.fullmatch(r"([A-Z][a-z]?)(?:\(([^)]+)\))?", str(key))
        if not m:
            continue
        out.setdefault(m.group(1), set()).add((m.group(2) or "").strip().replace("+", ""))
    return out


def eps_at(record: dict[str, Any], lam: float) -> float:
    """谱记录在给定波长的摩尔吸光系数。谱带为波长域高斯（015 决策 D-015-08）。"""
    points = record.get("points")
    if points:
        xs = [float(p[0]) for p in points]
        ys = [float(p[1]) for p in points]
        if lam <= xs[0]:
            return ys[0]
        if lam >= xs[-1]:
            return ys[-1]
        for i in range(1, len(xs)):
            if lam <= xs[i]:
                t = (lam - xs[i - 1]) / (xs[i] - xs[i - 1])
                return ys[i - 1] + t * (ys[i] - ys[i - 1])
        return ys[-1]
    total = 0.0
    for b in record.get("bands") or []:
        c = float(b["lambda_max_nm"])
        e = float(b["epsilon_max"])
        f = float(b["fwhm_nm"])
        total += e * math.exp(-4.0 * math.log(2.0) * ((lam - c) / f) ** 2)
    return total


def visible_peak(record: dict[str, Any]) -> tuple[float, float]:
    """可见区（380–780 nm）的峰值吸收与所在波长。"""
    best, at = 0.0, VISIBLE_RANGE_NM[0]
    lam = VISIBLE_RANGE_NM[0]
    while lam <= VISIBLE_RANGE_NM[1] + 1e-9:
        v = eps_at(record, lam)
        if v > best:
            best, at = v, lam
        lam += 2.0
    return best, at


def match_records(comp: dict[str, Any], records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """卡的（元素, 价态）→ 谱记录。价态不一致的记录直接排除（Fe(II) 不会匹配到 Fe(III) 的谱）。"""
    elems = parse_element_keys(comp)
    if not elems:
        return []
    hits: list[dict[str, Any]] = []
    for rec in records:
        a = rec.get("assignment") or {}
        if not a.get("auto_match"):
            continue
        want = set(a.get("elements") or [])
        if not want or not want.issubset(elems.keys()):
            continue
        states = a.get("oxidation_states") or {}
        ok = True
        for el, st in states.items():
            declared = {s for s in elems.get(el, set()) if s}
            if declared and str(st) not in declared:
                ok = False
                break
        if ok:
            hits.append(rec)
    return hits


def resolve(card: dict[str, Any], records: list[dict[str, Any]]) -> dict[str, Any]:
    """纯函数：卡 + 谱表 → 判定。同输入必同输出（无随机、无 IO、无模型）。"""
    cid = card.get("compound_id")
    props = card.get("properties") or {}
    pres = card.get("presentation") or {}
    declared = pres.get("color_source")
    comp = props.get("element_composition") or {}
    cited = list(pres.get("color_species") or [])
    by_id = {r["species_id"]: r for r in records}
    out: dict[str, Any] = {
        "compound_id": cid,
        "declared": declared,
        "cited_species": cited,
        "matched_species": [],
        "visible_epsilon_max": 0.0,
        "visible_lambda_nm": None,
        "expected": None,
        "status": "ok",
        "basis": "",
        "notes": [],
    }

    # A 无元素计量：有机还原剂、指示剂。只认显式引用，不做元素推断。
    if not comp:
        missing = [s for s in cited if s not in by_id]
        if cited and missing:
            out.update(expected="colorless", status="orphan",
                       basis=f"color_species 未在谱表登记：{missing}")
        elif cited:
            out.update(expected=str(declared), basis="explicit-reference")
        else:
            out.update(expected="colorless", basis="no-element-composition")
        return _finish(out)

    # B 难溶固体：溶液里没有可观的该物种，体色不成立（外观走 solid_color）。
    if props.get("insoluble") is True:
        hits = match_records(comp, records)
        if hits:
            out["notes"].append(
                "元素本身有显色谱（" + "、".join(r["species_id"] for r in hits)
                + "），但固相难溶，溶液体色按无色处理；固体外观走 solid_color")
        out.update(expected="colorless", basis="insoluble-solid")
        return _finish(out)

    # C/D 匹配谱记录
    hits = match_records(comp, records)
    if not hits:
        out.update(expected="colorless", basis="no-spectrum-for-elements")
        return _finish(out)

    ranked = sorted(hits, key=lambda r: LEVEL_RANK[METHOD_TO_REQUIRED[r["method"]]], reverse=True)
    # 可见性由「可见区吸收最强的记录」决定，声明要求由「数据级别最高的记录」决定。
    # 二者不是同一条：Fe(III) 的 Fe+3 记录级别高（band_model）但在可见区几乎不吸收，
    # 真正染色的是水解产物 Fe2(OH)2+4/Fe3(OH)4+5——用 best 的 peak 会把黄棕判成近无色。
    peaks = [(r, *visible_peak(r)) for r in ranked]
    top, peak, at = max(peaks, key=lambda t: t[1])
    out["matched_species"] = [
        {"species_id": r["species_id"], "method": r["method"], "confidence": r.get("confidence"),
         "visible_peak": round(pk, 3), "at_nm": round(lam, 0), "cited": r["species_id"] in cited}
        for r, pk, lam in peaks
    ]
    out["visible_epsilon_max"] = round(peak, 3)
    out["visible_lambda_nm"] = at
    out["basis"] = f"matched:{top['species_id']}({top['method']})"

    if peak < VISIBLE_EPS_FLOOR:
        # 弱吸收：可见区近无色，但谱记录真实存在——要求 spectrum 声明，不许抹成 colorless
        out["expected"] = "spectrum-weak"
        out["notes"].append(
            f"可见区峰值 ε={peak:.2f} L·mol⁻¹·cm⁻¹（{at:.0f} nm），低于可辨阈值 "
            f"{VISIBLE_EPS_FLOOR:g}；按物理近无色，但弱吸收真实存在，声明须为 spectrum")
        return _finish(out)

    out["expected"] = METHOD_TO_REQUIRED[ranked[0]["method"]]
    if len(ranked) > 1:
        out["notes"].append("多物种共同显色：" + "、".join(r["species_id"] for r in ranked))
    _finish(out)
    # 级别/无色比对优先；只有在声明级别本身站得住时，才谈「列全没列全」
    uncited = [r["species_id"] for r, pk, _ in peaks
               if pk >= VISIBLE_EPS_FLOOR and r["species_id"] not in cited]
    if uncited and out["status"] == "ok":
        out["status"] = "incomplete"
        out["notes"].append("可见区吸收 ≥ 阈值的物种未在 color_species 列出：" + "、".join(uncited)
                            + "（卡的颜色来源须列全，否则文档与渲染依据不一致）")
    return out


def _finish(v: dict[str, Any]) -> dict[str, Any]:
    if v["status"] != "ok":
        # 分支里已定性的问题（orphan/incomplete）不再被级别比对覆盖
        return v
    declared = v["declared"]
    expected = v["expected"]
    if expected == "colorless":
        if declared != "colorless":
            v["status"] = "mismatch"
            v["notes"].append("判定为无色，卡却声明 " + str(declared))
        return v
    if expected == "spectrum-weak":
        if declared != "spectrum":
            v["status"] = "underdeclared"
            v["notes"].append("有弱吸收谱记录，应按 spectrum 声明（可注明近无色），实际 " + str(declared))
        return v
    if declared == "colorless":
        v["status"] = "underdeclared"
        v["notes"].append(f"数据支持 {expected}，卡却声明 colorless")
        return v
    if declared not in LEVEL_RANK:
        v["status"] = "mismatch"
        v["notes"].append(f"未知 color_source={declared!r}")
        return v
    if LEVEL_RANK[declared] < LEVEL_RANK[expected]:
        v["status"] = "underdeclared"
        v["notes"].append(f"数据级别 {expected} 高于声明 {declared}")
    elif LEVEL_RANK[declared] > LEVEL_RANK[expected]:
        v["status"] = "overstated"
        v["notes"].append(f"声明 {declared} 高于数据级别 {expected}（用弱数据冒充强来源）")
    return v


def collect(root: Path) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    records = load_json(root / "content/optics/species_spectra.json")["records"]
    cards = [load_json(p) for p in sorted((root / "content/rules/neutralization/compounds").glob("*.json"))]
    return cards, records


def main() -> int:
    ap = argparse.ArgumentParser(description="物质视觉确定器（015）")
    ap.add_argument("--root", default=str(Path(__file__).resolve().parents[1]))
    ap.add_argument("--explain", help="打印指定 compound_id 的判定树")
    ap.add_argument("--json", action="store_true", help="输出 JSON")
    ap.add_argument("--write-ledger", action="store_true",
                    help="写 content/visual-audit/auto-verdicts.json（供人工抽检）")
    args = ap.parse_args()

    root = Path(args.root)
    cards, records = collect(root)
    verdicts = [resolve(c, records) for c in cards]

    if args.explain:
        v = next((x for x in verdicts if x["compound_id"] == args.explain), None)
        if v is None:
            print(f"没有这张卡：{args.explain}", file=sys.stderr)
            return 2
        print(json.dumps(v, ensure_ascii=False, indent=2))
        return 0 if v["status"] == "ok" else 1

    if args.json:
        print(json.dumps(verdicts, ensure_ascii=False, indent=2))
    else:
        print(f"{'compound':32s} {'declared':12s} {'expected':14s} status")
        for v in verdicts:
            mark = "OK " if v["status"] == "ok" else "!! "
            print(f"{v['compound_id']:32s} {str(v['declared']):12s} {str(v['expected']):14s} {mark}{v['status']}")
            for n in v["notes"]:
                print(f"    - {n}")
        bad = [v for v in verdicts if v["status"] != "ok"]
        print(f"\n[visual-resolve] {len(verdicts)} 张卡，{len(bad)} 处不一致")

    if args.write_ledger:
        out = root / "content/visual-audit/auto-verdicts.json"
        out.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "schema_version": "st.visual_audit.v1",
            "kind": "verdicts",
            "generated_by": "tools/visual-resolve.py",
            "note": "自动判定台账：供人工抽检。判定输入只有卡的元素计量、卡上 insoluble、谱表 assignment——无网络、无模型。",
            "spectra_version": load_json(root / "content/optics/species_spectra.json").get("spectra_version"),
            "verdicts": verdicts,
        }
        out.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"[visual-resolve] 台账 -> {out.relative_to(root)}")

    return 0 if all(v["status"] == "ok" for v in verdicts) else 1


if __name__ == "__main__":
    raise SystemExit(main())
