#!/usr/bin/env python3
"""UI-事实层一致性门禁：把「试剂架上每个瓶装试剂都在事实层可玩且有浓度」变成机器判定。

008 起试剂架由物化 ruleset 的 `reagent_solution` 字段驱动——玩家实际能取用的瓶装试剂
集合 = ruleset 中带 reagent_solution 的可玩物质。每个都必须：可玩(playable=true)、
浓度>0、来源锚定（非硬编码冒充、非求解结果）。同时反向保证前端不再硬编码 REAGENTS
浓度表（旧范式病根）。

判定规则（正向即通过）：
1. ruleset 中每个带 reagent_solution 的 compound：playable=true、concentration_mol_L>0、
   source 非空；hazard/solvent 标记合法。
2. 前端 web-ui 源码不得再硬编码 `REAGENTS` 浓度表（正则扫描 `compound_id.*concentration_mol_L.*0.` 旧表模式）；
   试剂架须由 /api 从 ruleset 派生。
3. 至少 1 个瓶装试剂（防门禁空跑）。

用法：python3 tests/content-consistency/check.py [repo_root]
依赖：仅标准库。
"""
from __future__ import annotations

import json
import hashlib
import re
import sys
from pathlib import Path

errors: list[str] = []
notes: list[str] = []

# 溶解度曲线允许「非单调」的固体：逆溶解度（升温析出）与有温度极大值的真实行为。
# 不在白名单里的固体必须单调不减——否则多半是抄错了行。
SOLUBILITY_NONMONOTONIC_ALLOWED = {"calcium_sulfate_dihydrate", "sodium_carbonate", "calcium_carbonate"}


def fail(msg: str) -> None:
    errors.append(msg)
    print(f"[content-consistency] FAIL {msg}", file=sys.stderr)


def find_root(start: Path) -> Path:
    for candidate in [start, *start.parents]:
        if (candidate / "AGENTS.md").is_file() and (candidate / "content").is_dir():
            return candidate
    return start


def main() -> int:
    root = Path(sys.argv[1]) if len(sys.argv) > 1 else find_root(Path(__file__).resolve().parent)
    ruleset_path = root / "content" / "materialized" / "ruleset.json"
    ui_src = root / "packages" / "web-ui" / "src"

    for path in (ruleset_path, ui_src):
        if not path.exists():
            fail(f"缺失 {path.relative_to(root)}")
    if errors:
        return 1

    ruleset = json.loads(ruleset_path.read_text(encoding="utf-8"))
    compounds = {c["compound_id"]: c for c in ruleset.get("compounds", [])}

    reagents = {cid: c for cid, c in compounds.items() if "reagent_solution" in c}
    if not reagents:
        fail("ruleset 无任何 reagent_solution 瓶装试剂（试剂架会空）")
        return 1

    for cid, c in sorted(reagents.items()):
        rs = c["reagent_solution"]
        if not c.get("playable"):
            fail(f"瓶装试剂「{cid}」playable=false（玩家取用会得到空结果）")
        conc = rs.get("concentration_mol_L")
        if not isinstance(conc, (int, float)) or conc <= 0:
            fail(f"瓶装试剂「{cid}」浓度非法（{conc}），须 >0")
        if not isinstance(rs.get("source"), str) or not rs["source"].strip():
            fail(f"瓶装试剂「{cid}」浓度无来源锚定")
        for flag in ("hazard", "solvent"):
            if flag in rs and not isinstance(rs[flag], bool):
                fail(f"瓶装试剂「{cid}」{flag} 标记非布尔值")

    # 反向：playable 但无可瓶装浓度的物质只备案（可经求解但不上架）
    for cid in sorted(set(compounds) - set(reagents)):
        if compounds[cid].get("playable"):
            notes.append(cid)

    # 固体试剂（010）：称量/取样/溶解的每一个输入都必须有事实来源与物理自洽。
    # 缺任一字段，运行时只能靠猜——那正是"硬编码冒充物理"。
    solids = {cid: c for cid, c in compounds.items() if c.get("properties", {}).get("phase") == "solid"}
    if not solids:
        fail("事实层无任何 phase=solid 的可玩固体（010 称量链路无输入）")
    for cid, c in sorted(solids.items()):
        props = c["properties"]

        # 沉淀产物（014）：只作为析出结果与物种面板条目存在，从不进药匙、从不称量。
        # 它需要的是「相」的物理量（相名/计量/log K/晶密度/沉降粒径），不是取样量
        # （堆密度/休止角是为 Beverloo 颗粒流准备的，对 5 µm 絮体没有意义）。
        if props.get("precipitate") is True:
            for key in ("molar_mass_g_mol", "crystal_density_g_ml", "d50_mm"):
                if not isinstance(props.get(key), (int, float)) or props[key] <= 0:
                    fail(f"固相「{cid}」缺合法 {key}（沉降与体积换算的物理输入）")
            for key in ("phase_name", "phase_composition", "element_composition"):
                if not props.get(key):
                    fail(f"固相「{cid}」缺 {key}（相名/计量必须来自事实层，代码不写死矿物名）")
            if not isinstance(props.get("log_k"), (int, float)):
                fail(f"固相「{cid}」缺 log_k（相平衡的唯一数值来源）")
            if not str(props.get("solubility_note") or "").strip():
                fail(f"固相「{cid}」缺 solubility_note（难溶相的双判据依据）")
            if not c.get("playable"):
                fail(f"固相「{cid}」playable=false（物种面板条目会取不到）")
            cake = props.get("dissolution_gas")
            if cake is not None and not isinstance(cake, dict):
                fail(f"固相「{cid}」dissolution_gas 非对象")
            continue

        for key in ("molar_mass_g_mol", "crystal_density_g_ml", "bulk_density_g_ml", "d32_mm", "angle_of_repose_deg"):
            if not isinstance(props.get(key), (int, float)) or props[key] <= 0:
                fail(f"固体「{cid}」缺合法 {key}（堆密度/晶密度/粒径/休止角是取样的物理输入）")
        bulk, crystal = props.get("bulk_density_g_ml"), props.get("crystal_density_g_ml")
        if isinstance(bulk, (int, float)) and isinstance(crystal, (int, float)) and not bulk < crystal:
            fail(f"固体「{cid}」堆密度 {bulk} 不小于晶密度 {crystal}（违反颗粒堆积常识）")
        if not c.get("playable"):
            fail(f"固体「{cid}」playable=false（取用会得到空结果）")

        # 显式声明不溶的固体（金属/难溶氧化物）没有溶解平衡可写：
        # 强行给一条曲线等于伪造数据。要求它给出**依据说明**，然后跳过曲线检查。
        if props.get("insoluble") is True:
            if not str(props.get("solubility_note") or "").strip():
                fail(f"固体「{cid}」声明 insoluble 但缺 solubility_note（不溶也要有依据）")
            continue

        curve = props.get("solubility_curve") or []
        if len(curve) < 2:
            fail(f"固体「{cid}」溶解度曲线少于 2 点（无法插值）")
            continue
        temps = [p.get("temperature_K") for p in curve]
        if temps != sorted(temps) or len(set(temps)) != len(temps):
            fail(f"固体「{cid}」溶解度曲线温度未严格升序：{temps}")
        vals = [p.get("g_per_100g_water") for p in curve]
        if any(not isinstance(v, (int, float)) or v < 0 for v in vals):
            fail(f"固体「{cid}」溶解度出现负值或非数值：{vals}")
        if cid not in SOLUBILITY_NONMONOTONIC_ALLOWED:
            if any(b < a for a, b in zip(vals, vals[1:])):
                fail(f"固体「{cid}」溶解度非单调递减但不在白名单：{vals}")
        if not isinstance(props.get("solubility_source"), dict):
            fail(f"固体「{cid}」溶解度曲线缺来源锚定（solubility_source）")

        # 交叉快照必须与卡一致：快照是"当时抓到什么"的证据，卡是"运行时用什么"的事实，
        # 两者漂移说明有人改了卡没留证据（或反之）。
        snap_path = root / "content" / "ai-crosscheck" / "solubility" / f"{cid}.json"
        if not snap_path.is_file():
            fail(f"固体「{cid}」缺溶解度交叉快照 {snap_path.relative_to(root)}")
            continue
        snap = json.loads(snap_path.read_text(encoding="utf-8"))
        if snap.get("points") != curve:
            fail(f"固体「{cid}」卡内曲线与交叉快照不一致（双真理源）")
        digest = hashlib.sha256(
            json.dumps(f"{cid}:{snap.get('points')}", sort_keys=True, ensure_ascii=False,
                       separators=(",", ":")).encode()
        ).hexdigest()
        if snap.get("sha256_of_points") != digest:
            fail(f"固体「{cid}」交叉快照 sha256 不匹配（快照被改动过）")

    # 前端不得硬编码旧 REAGENTS 浓度表（008 起由 /api 从 ruleset 派生）
    for p in ui_src.rglob("*"):
        if p.is_file() and p.suffix in {".ts", ".tsx"}:
            text = p.read_text(encoding="utf-8", errors="ignore")
            if re.search(r"export\s+const\s+REAGENTS\b", text):
                fail(f"{p.relative_to(root)} 仍硬编码 REAGENTS 浓度表（应由 ruleset 派生）")
            if re.search(r"compound_id\s*:\s*[\"'][a-z_]+\[""].{0,80}concentration_mol_L\s*:\s*0\.", text):
                fail(f"{p.relative_to(root)} 疑似硬编码瓶装浓度（范式红线）")

    if errors:
        print(f"[content-consistency] 失败 {len(errors)} 项", file=sys.stderr)
        return 1
    print(f"[content-consistency] 通过：试剂架 {len(reagents)} 种瓶装试剂全部可玩+浓度>0+来源锚定：{sorted(reagents)}")
    precipitates = {cid for cid, c in solids.items() if c["properties"].get("precipitate") is True}
    scoopable = sorted(set(solids) - precipitates)
    if scoopable:
        print(f"[content-consistency] 通过：{len(scoopable)} 种可取样固体密度/粒径/休止角/溶解度曲线自洽且与交叉快照一致：{scoopable}")
    if precipitates:
        print(f"[content-consistency] 通过：{len(precipitates)} 种沉淀产物相名/计量/log K/晶密度/粒径齐备（不进药匙、不称量）：{sorted(precipitates)}")
    if notes:
        print(f"[content-consistency] NOTE 事实层可玩但非瓶装上架（可经求解）：{notes}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
