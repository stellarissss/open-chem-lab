#!/usr/bin/env python3
"""物质视觉确定器回归（015）：判定必须确定性、可解释，且对错误声明真的会红。

这组测试守的不是「颜色好不好看」，而是「颜色从哪来」：
- 同一张卡判两次结果逐字相同（无随机/无模型）；
- Fe(II) 不会匹配到 Fe(III) 的谱（价态隔离）；
- 有色物质被标 colorless、弱数据冒充强来源、显色物种漏列——三种错都必须被抓；
- 难溶固体的无色例外有明确依据，拿掉依据就变红。
"""
from __future__ import annotations

import copy
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))

import importlib.util

spec = importlib.util.spec_from_file_location("visual_resolve", ROOT / "tools/visual-resolve.py")
vr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(vr)  # type: ignore[union-attr]

FAILS: list[str] = []


def check(cond: bool, msg: str) -> None:
    if not cond:
        FAILS.append(msg)


def load_cards() -> tuple[dict[str, dict], list[dict]]:
    cards = {}
    for p in sorted((ROOT / "content/rules/neutralization/compounds").glob("*.json")):
        d = json.loads(p.read_text(encoding="utf-8"))
        cards[d["compound_id"]] = d
    records = json.loads((ROOT / "content/optics/species_spectra.json").read_text(encoding="utf-8"))["records"]
    return cards, records


def main() -> int:
    cards, records = load_cards()
    verdicts = {c: vr.resolve(cards[c], records) for c in cards}

    # 1 全库一致
    bad = {k: v for k, v in verdicts.items() if v["status"] != "ok"}
    check(not bad, f"全库应无不一致，实际 {[(k, v['status']) for k, v in bad.items()]}")
    check(len(cards) >= 33, f"卡数异常：{len(cards)}")

    # 2 确定性
    again = {c: vr.resolve(cards[c], records) for c in cards}
    check(json.dumps(verdicts, sort_keys=True, ensure_ascii=False)
          == json.dumps(again, sort_keys=True, ensure_ascii=False), "两次判定结果不一致（存在非确定性）")

    # 3 价态隔离：Fe(II) 卡只能匹配 Fe+2 的谱
    fe2 = verdicts["ferrous_chloride"]
    ids = {m["species_id"] for m in fe2["matched_species"]}
    check(ids == {"Fe+2"}, f"Fe(II) 卡的匹配应只有 Fe+2，实际 {ids}")
    fe3 = verdicts["ferric_chloride"]
    ids3 = {m["species_id"] for m in fe3["matched_species"]}
    check("Fe+2" not in ids3, f"Fe(III) 卡不应匹配 Fe+2，实际 {ids3}")
    check({"Fe+3", "FeOH+2", "Fe2(OH)2+4", "Fe3(OH)4+5"} <= ids3, f"Fe(III) 显色物种不全：{ids3}")

    # 4 弱吸收：Fe²⁺ 可见峰低于可辨阈值，判定为 spectrum-weak（近无色但不许抹成 colorless）
    check(fe2["expected"] == "spectrum-weak", f"Fe(II) 应判 spectrum-weak，实际 {fe2['expected']}")
    check(fe2["visible_epsilon_max"] < vr.VISIBLE_EPS_FLOOR,
          f"Fe(II) 可见峰应 < {vr.VISIBLE_EPS_FLOOR}，实际 {fe2['visible_epsilon_max']}")

    # 5 注入：把硫酸铜标成无色 → 必须 underdeclared
    cu = copy.deepcopy(cards["copper_sulfate_pentahydrate"])
    cu["presentation"]["color_source"] = "colorless"
    v = vr.resolve(cu, records)
    check(v["status"] == "underdeclared", f"有色标无色应 underdeclared，实际 {v['status']}")

    # 6 注入：把硫酸铜声明抬到 spectrum（只有 band_model 数据）→ 必须 overstated
    cu2 = copy.deepcopy(cards["copper_sulfate_pentahydrate"])
    cu2["presentation"]["color_source"] = "spectrum"
    v = vr.resolve(cu2, records)
    check(v["status"] == "overstated", f"弱数据冒充强来源应 overstated，实际 {v['status']}")

    # 7 注入：拿掉氢氧化铁难溶依据 → 含 Fe(III) 谱却标无色，必须红
    feoh = copy.deepcopy(cards["iron_hydroxide"])
    feoh["properties"].pop("insoluble", None)
    v = vr.resolve(feoh, records)
    check(v["status"] == "underdeclared", f"可溶 Fe(III) 标无色应 underdeclared，实际 {v['status']}")

    # 8 注入：显色物种漏列 → incomplete
    fe = copy.deepcopy(cards["ferric_chloride"])
    fe["presentation"]["color_species"] = ["Fe+3", "FeOH+2"]
    v = vr.resolve(fe, records)
    check(v["status"] == "incomplete", f"漏列显色物种应 incomplete，实际 {v['status']}")

    # 9 指示剂走显式引用，不靠元素推断
    ph = verdicts["phenolphthalein"]
    check(ph["status"] == "ok" and ph["basis"] == "explicit-reference",
          f"指示剂应走 explicit-reference，实际 {ph['status']}/{ph['basis']}")

    # 10 注入：引用不存在的物种 → orphan
    ph2 = copy.deepcopy(cards["phenolphthalein"])
    ph2["presentation"]["color_species"] = ["phenolphthalein_acid", "unobtainium_blue"]
    v = vr.resolve(ph2, records)
    check(v["status"] == "orphan", f"引用未登记物种应 orphan，实际 {v['status']}")

    # 11 抽检台账覆盖：estimated 谱与 spectrum-weak 全检，agreed 必须有签核人与日期
    ledger_path = ROOT / "content/visual-audit/ledger.json"
    check(ledger_path.exists(), "缺少 content/visual-audit/ledger.json（人工抽检台账）")
    if ledger_path.exists():
        ledger = json.loads(ledger_path.read_text(encoding="utf-8"))
        entries = {e["compound_id"]: e for e in ledger.get("entries", [])}
        must = {cid for cid, v in verdicts.items()
                if v["expected"] == "spectrum-weak"
                or any(m.get("confidence") == "estimated" for m in v["matched_species"])}
        missing = sorted(must - entries.keys())
        check(not missing, f"待全检项未进台账：{missing}")
        for cid in must & entries.keys():
            e = entries[cid]
            check(e.get("status") in {"agreed", "pending", "disagreed"},
                  f"{cid} 台账状态非法：{e.get('status')}")
            if e.get("status") == "agreed":
                check(bool(e.get("reviewer")) and bool(e.get("date")),
                      f"{cid} 已同意但缺签核人或日期")

    if FAILS:
        print(f"[visual-pipeline] 失败 {len(FAILS)} 项：", file=sys.stderr)
        for f in FAILS:
            print(f"  X {f}", file=sys.stderr)
        return 1
    print(f"[visual-pipeline] 通过：{len(cards)} 张卡判定一致；价态隔离、弱吸收、三类注入错误均被拦截")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
