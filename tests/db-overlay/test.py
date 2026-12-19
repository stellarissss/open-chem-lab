#!/usr/bin/env python3
"""数据库扩展层门禁（spec-014 验收 6）。

守的是这条机制的本质：**扩了库 ≠ 改了化学**。

五条断言：
  1. 合并库可被 phreeqpython 加载且无错误串；
  2. overlay 条目与基线同段条目集合不相交（只增不改）——重算，不信构建器自报；
  3. 基线体系（中和体系代表用例）在「基线」与「基线+扩展」下解**逐位相同**
     （pH、离子强度、密度、全部物种 molality 严格相等）；
  4. manifest 的 baseline/output sha256 与实际文件一致，db_ver 可重算；
  5. 每条 overlay 带 source 与 signed_off，且「扩展真的生效」：
     AgCl 在 1 mol/L 氨水中基线不溶（<0.1/10 mmol）、合并库全溶（≥9.9/10 mmol）。

用法：python3 tests/db-overlay/test.py [repo_root]
"""
from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

REPO = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "tools"))
sys.path.insert(0, str(REPO / "packages" / "solver-worker" / "src"))

import importlib.util  # noqa: E402

spec = importlib.util.spec_from_file_location("build_database", REPO / "tools" / "build-database.py")
build_database = importlib.util.module_from_spec(spec)  # type: ignore[arg-type]
assert spec and spec.loader
spec.loader.exec_module(build_database)  # type: ignore[union-attr]

from phreeqpython import PhreeqPython  # noqa: E402

errors: list[str] = []


def fail(msg: str) -> None:
    errors.append(msg)
    print(f"[db-overlay] FAIL {msg}")


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_text(encoding="utf-8").encode("utf-8")).hexdigest()


def solve_with(database_dir: Path, database: str, totals: dict[str, float],
               phases: list[str] | None = None) -> dict:
    pp = PhreeqPython(database=database, database_directory=database_dir)
    lines = ["SOLUTION 1", "-temp 25", "units mmol/kgw", "pH 7 charge"]
    lines += [f"{k} {v}" for k, v in totals.items()]
    if phases:
        lines.append("EQUILIBRIUM_PHASES 1")
        lines += [f"{name} 0 0" for name in phases]
    lines += ["SAVE SOLUTION 1", "END"]
    pp.ip.run_string("\n".join(lines))
    err = pp.ip.get_error_string()
    if err:
        raise RuntimeError(f"{database}: {err}")
    lst = list(pp.ip.get_solution_list())
    sol = pp.get_solution(lst[-1])
    return {
        "ph": sol.pH,
        "I": sol.I,
        "density": sol.density,
        "molality": {sp: sol.molality(sp) for sp in sol.species},
    }


def main() -> int:
    manifest_path = REPO / "content" / "db" / "materialized" / "manifest.json"
    if not manifest_path.exists():
        fail("缺 content/db/materialized/manifest.json（先运行 tools/build-database.py）")
        return 1
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    db_record = manifest["databases"].get("minteq.dat.snapshot")
    if not db_record:
        fail("manifest 无 minteq.dat.snapshot 记录")
        return 1

    baseline_path = REPO / db_record["baseline"]
    output_path = REPO / db_record["output"]
    if not output_path.exists():
        fail(f"缺合并库 {db_record['output']}")
        return 1

    # 1) 合并库可加载
    merged_dir = output_path.parent
    try:
        loaded = solve_with(merged_dir, output_path.name, {"Na": 100, "Cl": 100})
        print(f"[db-overlay] OK 合并库可加载：NaCl 0.1 M pH={loaded['ph']:.4f}")
    except Exception as exc:
        fail(f"合并库加载失败: {exc}")
        return 1

    # 2) 条目集合不相交（重算，独立于构建器）
    baseline_text = baseline_path.read_text(encoding="utf-8")
    base_sections = build_database.split_sections(baseline_text)
    base_lines = baseline_text.splitlines(keepends=True)
    base_entries: dict[str, set[str]] = {}
    for sec in base_sections:
        if sec["keyword"] == "END":
            continue
        base_entries.setdefault(sec["keyword"], set()).update(
            build_database.entries_of(base_lines[sec["start"] + 1:sec["end"]])
        )
    overlay_files = sorted((REPO / "content" / "db" / "overlay" / "minteq").glob("*.dat"))
    if not overlay_files:
        fail("overlay 目录为空——机制没有真实条目，等于没落地")
    total_entries = 0
    for path in overlay_files:
        ov = build_database.parse_overlay(path)
        for kw, entries in ov["entries"].items():
            total_entries += len(entries)
            clash = set(entries) & base_entries.get(kw, set())
            if clash:
                fail(f"{path.name} {kw} 与基线冲突: {sorted(clash)}")
        # 5a) 来源与签核
        if not ov["meta"].get("source"):
            fail(f"{path.name} 缺 source")
        if not ov["meta"].get("signed_off"):
            fail(f"{path.name} 缺 signed_off")
    print(f"[db-overlay] OK overlay 条目 {total_entries} 条，与基线集合不相交，均带来源与签核")

    # 2b) manifest 条目归属：每条 overlay 只记自己声明的条目（防多 overlay 共享累积串账）
    rec_by_name = {Path(o["path"]).name: o for o in db_record["overlays"]}
    for path in overlay_files:
        ov = build_database.parse_overlay(path)
        rec = rec_by_name.get(path.name)
        if not rec:
            fail(f"manifest 未登记 overlay {path.name}")
            continue
        want = {kw: [{"entry": e, "from": path.name} for e in entries]
                for kw, entries in ov["entries"].items() if entries}
        got = {kw: items for kw, items in (rec.get("entries") or {}).items() if items}
        if got != want:
            fail(f"{path.name}: manifest entries 归属不符（应只含本文件声明的条目）："
                 f"manifest={sorted((kw, [x['entry'] for x in v]) for kw, v in got.items())} "
                 f"文件={sorted((kw, [x['entry'] for x in v]) for kw, v in want.items())}")
    print("[db-overlay] OK manifest 条目按 overlay 各自归属（无串账）")

    # 4) sha256 与 db_ver
    if sha256_file(baseline_path) != db_record["baseline_sha256"]:
        fail("baseline sha256 与 manifest 不一致")
    if sha256_file(output_path) != db_record["output_sha256"]:
        fail("output sha256 与 manifest 不一致（合并库过期，重新构建）")
    recomputed = build_database.sha256_text(
        db_record["baseline_sha256"] + "|" + "|".join(ov["sha256"] for ov in db_record["overlays"])
    )[:16]
    if recomputed != db_record["db_ver"]:
        fail(f"db_ver 不可重算: manifest={db_record['db_ver']} 重算={recomputed}")
    print(f"[db-overlay] OK sha256/db_ver 一致（db_ver={db_record['db_ver']}）")

    # 3) 基线体系逐位不变
    cases = {
        "hcl_0.1M": {"Cl": 100},
        "naoh_0.1M": {"Na": 100},
        "nacl_0.1M": {"Na": 100, "Cl": 100},
        "na2co3_0.1M": {"Na": 200, "C(4)": 100},
        "cuso4_0.1M": {"Cu": 100, "S(6)": 100},
        "acetate_0.1M": {"Acetate": 100},
        "ammonia_0.1M": {"N(-3)": 100},
    }
    baseline_dir = baseline_path.parent
    for name, totals in cases.items():
        a = solve_with(baseline_dir, baseline_path.name, totals)
        b = solve_with(merged_dir, output_path.name, totals)
        if a["ph"] != b["ph"] or a["I"] != b["I"] or a["density"] != b["density"]:
            fail(f"{name}: 基线体系被扩展牵动 pH {a['ph']!r}→{b['ph']!r} "
                 f"I {a['I']!r}→{b['I']!r} rho {a['density']!r}→{b['density']!r}")
            continue
        diff = [sp for sp in a["molality"] if a["molality"][sp] != b["molality"].get(sp)]
        if diff:
            fail(f"{name}: {len(diff)} 个物种 molality 逐位不同（{diff[:4]}）")
    print(f"[db-overlay] OK 基线体系 {len(cases)} 条在基线与合并库下逐位相同")

    # 5b) 扩展真的生效：AgCl 沉淀 + 1 M NH3（不列沉淀相就只是「银全在溶液里」，看不出来）
    ag_totals = {"Ag": 10, "N(5)": 10, "Na": 10, "Cl": 10, "N(-3)": 1000}
    try:
        base_ag = solve_with(baseline_dir, baseline_path.name, ag_totals, ["Cerargyrite"])
        merged_ag = solve_with(merged_dir, output_path.name, ag_totals, ["Cerargyrite"])
        # 液相 Ag = 各 Ag 物种 molality 之和（mmol/kgw）；沉淀的那部分不在液相
        def dissolved_ag(res: dict) -> float:
            return sum(v for sp, v in res["molality"].items() if sp.startswith("Ag"))

        a = dissolved_ag(base_ag)
        b = dissolved_ag(merged_ag)
        if not (a < 0.1 and b > 9.9):
            fail(f"银氨 overlay 未生效或越界：基线 Ag≈{a:.4f} mmol，合并库 Ag≈{b:.4f} mmol"
                 f"（期望 <0.1 与 >9.9）")
        else:
            print(f"[db-overlay] OK 扩展生效：AgCl 在 1 M NH3 中基线 Ag≈{a:.4f} mmol → 合并库≈{b:.4f} mmol")
    except Exception as exc:
        fail(f"银氨用例求解失败: {exc}")

    if errors:
        print(f"[db-overlay] 失败 {len(errors)} 项", file=sys.stderr)
        return 1
    print("[db-overlay] 通过：扩展层可用、基线不受牵动、条目可溯源")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
