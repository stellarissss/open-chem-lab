"""台面快照汇编（spec-010）：st.bench_snapshot.v1。

职责边界（沿用 spec-006 的投影纪律，arch/entities.md「投影层」）：
- 本模块是**汇编投影，不是事实层**：把前端上传的台面状态（容器/体积/温度/contents/solids）
  与各容器最近一次求解出口原样搬运，补 snapshot_id 与 source_refs，**不对任何数值做
  四舍五入、换算、补全或推断**。快照里出现什么数，就是上游给出什么数。
- 取代旧实验报告：台面是持续沙盘、没有「实验」会话，因此不记录过程叙事、不生成
  操作序列时间轴、不做结论摘要；只回答「此刻台面上有什么，每个数从哪来」。

幂等：snapshot_id = sha256(canonical(除 id 外的全部内容))[:16]，同状态同 ID。
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

from .solver import load_ruleset

SNAPSHOT_SCHEMA_VERSION = "st.bench_snapshot.v1"


def _canonical(obj: Any) -> str:
    return json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def _refs_for_container(container: dict[str, Any]) -> list[dict[str, str]]:
    """容器条目的上游来源：求解出口 + 器材卡 + 涉及的物质卡。"""
    refs: list[dict[str, str]] = []
    spec = container.get("speciation") or {}
    sid = spec.get("speciation_id")
    if sid:
        refs.append({"kind": "solver_exit", "ref": str(sid)})
    aid = container.get("apparatus_id")
    if aid:
        refs.append({"kind": "apparatus_card", "ref": f"apparatus:{aid}"})
    seen: set[str] = set()
    for item in list(container.get("contents") or []) + list(container.get("solids") or []):
        cid = item.get("compound_id")
        if cid and cid not in seen:
            seen.add(cid)
            refs.append({"kind": "fact_card", "ref": f"compound:{cid}"})
    return refs


def build_bench_snapshot(
    bench: dict[str, Any],
    ruleset: dict[str, Any] | None = None,
    root: Path | None = None,
) -> dict[str, Any]:
    """把一份台面状态汇编为 st.bench_snapshot.v1。

    bench 形状（内部 JSON 契约，由 gateway 转发前端状态）：
        {
          "timestamp_ms": 123,
          "operation_count": 12,
          "containers": [
            {"instance_id","apparatus_id","label"?, "volume_mL","mass_g"?,
             "temperature_K","contents":[...],"solids":[...],"speciation"?:{...}}
          ]
        }
    """
    ruleset = ruleset or load_ruleset(root)
    containers_in = bench.get("containers") or []
    if not isinstance(containers_in, list):
        raise ValueError("containers 必须是数组")

    containers: list[dict[str, Any]] = []
    all_refs: list[dict[str, str]] = []
    ref_seen: set[tuple[str, str]] = set()

    for raw in containers_in:
        c = dict(raw)
        # 只保留契约字段，多余字段丢弃（避免把前端内部状态泄进快照）
        out: dict[str, Any] = {
            "instance_id": str(c.get("instance_id", "")),
            "apparatus_id": str(c.get("apparatus_id", "")),
            "volume_mL": float(c.get("volume_mL", 0.0)),
            "temperature_K": float(c.get("temperature_K", 298.15)),
            "contents": [
                {
                    "compound_id": str(x.get("compound_id", "")),
                    "concentration_mol_L": float(x.get("concentration_mol_L", 0.0)),
                    "volume_L": float(x.get("volume_L", 0.0)),
                }
                for x in (c.get("contents") or [])
            ],
            "solids": [
                {
                    "compound_id": str(x.get("compound_id", "")),
                    "mass_g": float(x.get("mass_g", 0.0)),
                    **({"d32_mm": float(x["d32_mm"])} if x.get("d32_mm") is not None else {}),
                }
                for x in (c.get("solids") or [])
            ],
        }
        if c.get("label"):
            out["label"] = str(c["label"])
        if c.get("mass_g") is not None:
            out["mass_g"] = float(c["mass_g"])
        if isinstance(c.get("speciation"), dict):
            # 求解出口原样摘要：只挑契约字段，值不做任何加工
            s = c["speciation"]
            out["speciation"] = {
                k: s[k] for k in
                ("speciation_id", "ph", "ionic_strength", "activity_model", "outcome", "confidence", "reason")
                if s.get(k) is not None
            }
        refs = _refs_for_container(out)
        out["source_refs"] = refs
        for r in refs:
            key = (r["kind"], r["ref"])
            if key not in ref_seen:
                ref_seen.add(key)
                all_refs.append(r)
        containers.append(out)

    # 物理层常数：只要有容器带温度，就引用热演化常数卡（来源闭合、可回指）
    if containers:
        key = ("physics_constant", "water_thermal")
        if key not in ref_seen:
            ref_seen.add(key)
            all_refs.append({"kind": key[0], "ref": key[1]})

    body = {
        "schema_version": SNAPSHOT_SCHEMA_VERSION,
        "created_at_ms": int(bench.get("timestamp_ms", 0) or 0),
        "ruleset_version": str(ruleset.get("ruleset_version", "unknown")),
        "operation_count": int(bench.get("operation_count", 0) or 0),
        "containers": containers,
        "source_refs": all_refs,
    }
    digest = hashlib.sha256(_canonical(body).encode("utf-8")).hexdigest()[:16]
    return {"snapshot_id": digest, **body}
