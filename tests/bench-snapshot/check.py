#!/usr/bin/env python3
"""台面快照汇编门禁（spec-010 验收 7）。

把「快照是投影、不是事实层」变成机器判定：
1. 契约合规：产物通过 st.bench_snapshot.v1 schema 校验；
2. 数值零加工：快照里的 pH / 离子强度 / 浓度 / 质量逐字段等于输入的上游原值（无圆整、无换算）；
3. 来源闭合：容器条目的每条 source_ref 都出现在顶层 source_refs，且物质/器材引用指向真实卡片；
4. 幂等：同状态两次汇编 → 同一 snapshot_id；
5. 三态如实：degraded 出口保留 confidence 与 reason，不冒充定量结论；
6. 空台面合法：没有容器时快照仍合规（sandbox 初始态）。

用法：PYTHONPATH=packages/solver-worker/src python3 tests/bench-snapshot/check.py [repo_root]
依赖：jsonschema（已在 venv/系统，无新增依赖）。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

try:
    from jsonschema import Draft202012Validator
except ImportError as exc:
    print(f"[bench-snapshot] 缺少 jsonschema: {exc}", file=sys.stderr)
    raise SystemExit(2)

from st_solver_worker import bench_snapshot, solver

errors: list[str] = []


def check(cond: bool, msg: str) -> None:
    if not cond:
        errors.append(msg)


BENCH = {
    "timestamp_ms": 1_700_000_000_000,
    "operation_count": 9,
    "containers": [
        {
            "instance_id": "beaker-1",
            "apparatus_id": "beaker_250ml",
            "label": "烧杯 250 mL",
            "volume_mL": 100.0,
            "mass_g": 101.234567,
            "temperature_K": 298.15,
            "contents": [
                {"compound_id": "hcl", "concentration_mol_L": 0.1, "volume_L": 0.1},
            ],
            "solids": [
                {"compound_id": "sodium_chloride", "mass_g": 2.0, "d32_mm": 0.35},
            ],
            "speciation": {
                "speciation_id": "abc123",
                "ph": 1.0843,
                "ionic_strength": 0.1002,
                "activity_model": "davies",
                "outcome": "solved",
            },
        },
        {
            "instance_id": "beaker-2",
            "apparatus_id": "beaker_250ml",
            "volume_mL": 0.0,
            "temperature_K": 298.15,
            "contents": [],
            "solids": [],
            "speciation": {
                "speciation_id": "def456",
                "ph": 7.0,
                "ionic_strength": 0.0,
                "activity_model": "davies",
                "outcome": "degraded",
                "confidence": 0.4,
                "reason": "ionic strength 6.13 >= 0.5 (Davies domain)",
            },
        },
    ],
}


def run(root: Path) -> None:
    ruleset = solver.load_ruleset(root)
    built = bench_snapshot.build_bench_snapshot(BENCH, ruleset, root)

    # 1. 契约合规
    schema = json.loads((root / "schemas" / "bench_snapshot.v1.schema.json").read_text(encoding="utf-8"))
    Draft202012Validator.check_schema(schema)
    verrs = sorted(Draft202012Validator(schema).iter_errors(built), key=lambda e: list(e.path))
    for e in verrs[:5]:
        errors.append(f"schema 校验失败 @{list(e.path)}: {e.message}")

    # 2. 数值零加工
    c0 = built["containers"][0]
    src0 = BENCH["containers"][0]
    check(c0["speciation"]["ph"] == src0["speciation"]["ph"], "pH 被加工（出现圆整或换算）")
    check(c0["speciation"]["ionic_strength"] == src0["speciation"]["ionic_strength"], "离子强度被加工")
    check(c0["mass_g"] == src0["mass_g"], "质量被加工")
    check(c0["volume_mL"] == src0["volume_mL"], "体积被加工")
    check(c0["contents"][0]["concentration_mol_L"] == 0.1, "浓度被加工")
    check(c0["solids"][0]["mass_g"] == 2.0, "未溶固体质量被加工")

    # 3. 来源闭合
    top = {(r["kind"], r["ref"]) for r in built["source_refs"]}
    for c in built["containers"]:
        for r in c["source_refs"]:
            check((r["kind"], r["ref"]) in top, f"悬空来源引用 {r['kind']}:{r['ref']}")
    check(("fact_card", "compound:sodium_chloride") in top, "未溶固体未生成物质卡来源引用")
    check(("apparatus_card", "apparatus:beaker_250ml") in top, "器材卡来源引用缺失")
    check(("physics_constant", "water_thermal") in top, "热演化常数卡来源引用缺失")

    # 4. 幂等
    again = bench_snapshot.build_bench_snapshot(BENCH, ruleset, root)
    check(again["snapshot_id"] == built["snapshot_id"],
          f"同状态 snapshot_id 不一致：{built['snapshot_id']} vs {again['snapshot_id']}")
    mutated = json.loads(json.dumps(BENCH))
    mutated["containers"][0]["solids"][0]["mass_g"] = 2.5
    diff = bench_snapshot.build_bench_snapshot(mutated, ruleset, root)
    check(diff["snapshot_id"] != built["snapshot_id"], "状态改变后 snapshot_id 未变（内容寻址失效）")

    # 5. 三态如实
    c1 = built["containers"][1]
    check(c1["speciation"]["outcome"] == "degraded", "降级出口被改写")
    check(c1["speciation"].get("confidence") == 0.4, "降级置信度丢失")
    check(bool(c1["speciation"].get("reason")), "降级原因丢失")

    # 6. 空台面
    empty = bench_snapshot.build_bench_snapshot({"timestamp_ms": 0, "containers": []}, ruleset, root)
    eerrs = list(Draft202012Validator(schema).iter_errors(empty))
    check(not eerrs, f"空台面快照不合规：{eerrs[:1]}")

    print(f"[bench-snapshot] snapshot_id={built['snapshot_id']} 容器={len(built['containers'])} "
          f"来源={len(built['source_refs'])} 幂等={'同' if again['snapshot_id'] == built['snapshot_id'] else '不同'}")


if __name__ == "__main__":
    root = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[2]
    print(f"[bench-snapshot] root: {root}")
    run(root)
    if errors:
        print(f"[bench-snapshot] 失败 {len(errors)} 项：", file=sys.stderr)
        for e in errors:
            print(f"  X {e}", file=sys.stderr)
        raise SystemExit(1)
    print("[bench-snapshot] 通过：schema 合规、数值零加工、来源闭合、内容寻址幂等、三态如实、空台面合法")
