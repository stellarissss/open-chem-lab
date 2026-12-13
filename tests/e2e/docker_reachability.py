#!/usr/bin/env python3
"""容器部署可达验收（spec-007 验收标准 4）：对已 docker compose up 的服务做健康检查与全链路抽样。

前置：`docker compose -f deploy/docker-compose.minimal.yml up -d`（CI deploy-build job 已执行）。
验收：web 静态页可达、gateway/solver/postgres 健康、经网关的求解/报告/错误操作一致，
且报告来源锚点闭合（覆盖 solver-worker 容器内 golden-cases COPY 闭合）。纯标准库。
"""
from __future__ import annotations

import json
import os
import urllib.request
from typing import Any

GATEWAY = os.environ.get("GATEWAY_URL", "http://127.0.0.1:3001")
WEB = os.environ.get("WEB_URL", "http://127.0.0.1:8080")


def request(method: str, url: str, body: dict[str, Any] | None = None) -> tuple[Any, int]:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(
        url, data=data, method=method,
        headers={"content-type": "application/json"} if data else {},
    )
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.loads(r.read()) if r.headers.get("content-type", "").startswith("application/json") else r.read(), r.status


def main() -> int:
    try:
        # web 静态页
        _, code = request("GET", WEB + "/")
        assert code == 200, f"web 静态页 HTTP {code}"
        print("[docker] OK web 静态页 HTTP 200")

        # 网关健康
        health, code = request("GET", GATEWAY + "/api/v1/health")
        assert code == 200 and health["status"] == "ok", f"gateway health 异常: {health}"
        print(f"[docker] OK gateway health v{health['version']}")

        # 台面目录（P0-3 回归）：这是 web-ui 首屏唯一的数据源。
        # 镜像缺 content/materialized 时这里 500，前端整台实验台空白；
        # 缺 content/phase-diagrams 时目录能出，但固体的相图全为 null（016 熔化会退化成常数）。
        # 只打 /health 与 /speciation 的旧门禁放过了这个缺口，故必须在此断言「有货」。
        catalog, code = request("GET", GATEWAY + "/api/v1/bench/catalog")
        assert code == 200, f"bench/catalog HTTP {code}"
        reagents, apparatus, solids = catalog["reagents"], catalog["apparatus"], catalog["solids"]
        assert len(reagents) >= 20, f"试剂架为空或过少: {len(reagents)}"
        assert len(apparatus) >= 30, f"器材柜为空或过少: {len(apparatus)}"
        assert len(solids) >= 5, f"固体试剂为空或过少: {len(solids)}"
        assert all(r.get("label") and r.get("compound_id") for r in reagents), "试剂缺可读名/ID"
        assert all(a.get("names", {}).get("zh") for a in apparatus), "器材缺中文名"
        phased = [s["compound_id"] for s in solids if s.get("phase_diagram")]
        assert phased, "没有任何固体带相图：content/phase-diagrams 未进镜像（P0-3 同类缺口）"
        print(f"[docker] OK 台面目录 试剂 {len(reagents)} / 器材 {len(apparatus)} / 固体 {len(solids)}"
              f" / 相图 {len(phased)}（{', '.join(phased[:3])}…）")

        # 求解
        acid = {"container_id": "b1", "substances": [
            {"compound_id": "hcl", "concentration_mol_L": 0.1, "volume_L": 1.0}]}
        spec, _ = request("POST", GATEWAY + "/api/v1/speciation", acid)
        assert spec["outcome"] == "solved" and 1.0 < spec["ph"] < 1.2, f"求解异常: {spec}"
        print(f"[docker] OK 求解 ph={spec['ph']:.4f}")

        # 台面快照（取代旧实验报告：数值零加工、逐条来源回指）
        snap, _ = request("POST", GATEWAY + "/api/v1/bench/snapshot", {
            "timestamp_ms": 1234, "operation_count": 1,
            "containers": [{
                "instance_id": "b1", "apparatus_id": "beaker_250ml", "label": "烧杯 250 mL",
                "volume_mL": 250.0, "mass_g": 250.0, "temperature_K": 298.15,
                "contents": [{
                    "compound_id": "hcl",
                    "concentration_mol_L": acid["substances"][0]["concentration_mol_L"],
                    "volume_L": acid["substances"][0]["volume_L"],
                }],
                "solids": [], "speciation": spec,
            }],
        })
        c0 = snap["containers"][0]
        assert c0["speciation"]["ph"] == spec["ph"], "快照 pH 与求解不一致（数值被加工）"
        refs = {(r["kind"], r["ref"]) for r in snap["source_refs"]}
        assert ("solver_exit", spec["speciation_id"]) in refs, "快照未回指求解出口"
        assert ("apparatus_card", "apparatus:beaker_250ml") in refs, "快照未回指器材卡"
        assert ("fact_card", "compound:hcl") in refs, "快照未回指物质卡"
        print(f"[docker] OK 台面快照 id={snap['snapshot_id']} 数值零加工 / 来源闭合 {len(refs)} 条")

        # 错误操作后果
        hazard = [
            {"compound_id": "sulfuric_acid_conc", "concentration_mol_L": 18.4, "volume_L": 0.0544},
            {"compound_id": "water", "concentration_mol_L": 1.0, "volume_L": 1.0},
        ]
        wa, _ = request("POST", GATEWAY + "/api/v1/heat",
                        {"container_id": "h", "addition_order": "water_into_acid", "substances": hazard})
        aw, _ = request("POST", GATEWAY + "/api/v1/heat",
                        {"container_id": "h", "addition_order": "acid_into_water", "substances": hazard})
        assert wa["delta_T_K"] == aw["delta_T_K"] and wa["splash_risk"] and not aw["splash_risk"], \
            f"错误操作后果差异不成立: {wa['delta_T_K']}/{wa['splash_risk']} vs {aw['delta_T_K']}/{aw['splash_risk']}"
        print(f"[docker] OK 错误操作 ΔT={wa['delta_T_K']:.4f}K 同值 / splash 仅水入酸")

        print("[docker] 通过：容器起服 + 健康检查 + 网关全链路可达")
        return 0
    except Exception as e:
        print(f"[docker] FAIL {type(e).__name__}: {e}")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
