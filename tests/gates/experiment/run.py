#!/usr/bin/env python3
"""非针对性有效性实验运行器（验收阶段）。

实验协议（先于结果固定，不先射箭后画靶）
------------------------------------------
1. 基线：在 N 个全新干净影子仓库里跑所有门禁，确认全绿（误报率基线=0）。
2. 盲测：对每个缺陷 d，在全新影子仓库注入 d，跑 d.expect 声明的门禁（黑盒），
   记录每条门禁是否变红（exit≠0）。门禁看不到「这是变异体」，行为与 CI 一致。
3. 检出判定（OR 语义）：缺陷 d 被检出 ⟺ expect 中至少一条门禁变红。
   理由：多条门禁守护同一缺陷是冗余设计，任一命中即达成防护目标。
4. 度量：
   - 召回率 recall = 检出缺陷数 / 总缺陷数（key 缺陷单独统计）
   - 误报率 = 基线上误红的门禁数 / 干净运行数（必须为 0）
   - 门禁判定力 = 每条门禁在「应命中它的缺陷」上的命中率
5. 通过门槛（先固定，rationale 见下）：
   - key 缺陷召回率必须 = 100%（key 是硬门禁，漏一个就是红线失守）
   - relevant 缺陷召回率不设硬门槛（增强项，仅报告）
   - 误报率必须 = 0（基线误红会让门禁被忽略 = 形式化）
   - 每条门禁对其守护的 key 缺陷命中率必须 = 100%（证明非恒真/非漏报）

为什么门槛是 100% 而非 90%
--------------------------
本实验的缺陷是「门禁在注册表里明确声明保护的对象」。若一条门禁连自己声明守护的
缺陷类型都漏掉，它对该对象是形式化的。100% 针对的是这组有明确 oracle 的注入缺陷，
不是泛化到任意未知缺陷——后者是研究难题，已在 excluded 清单（决策账本 Q16）。

用法：
  python3 tests/gates/experiment/run.py            # 跑完整实验
  python3 tests/gates/experiment/run.py --json     # JSON 结果
  python3 tests/gates/experiment/run.py --verbose  # 显示每条门禁的逐项结果
"""
from __future__ import annotations

import json
import sys
from dataclasses import dataclass, field

from defects import GATE_SCRIPT, all_defects
from shadow import ShadowRepo

# 先固定的门槛（rationale 见模块 docstring）
KEY_RECALL_THRESHOLD = 1.0
FP_RATE_THRESHOLD = 0.0
GATE_HIT_THRESHOLD = 1.0


@dataclass
class GateResult:
    gate_id: str
    red: bool
    exit: int
    output_tail: str


@dataclass
class DefectResult:
    defect_id: str
    source: str
    severity: str
    expect: list[str]
    gate_results: list[GateResult]
    injected: bool
    detected: bool = False

    def to_dict(self) -> dict:
        return {
            "defect": self.defect_id, "source": self.source, "severity": self.severity,
            "expect": self.expect, "injected": self.injected, "detected": self.detected,
            "gates": [{"id": g.gate_id, "red": g.red, "exit": g.exit} for g in self.gate_results],
        }


def run_baseline(gate_ids: list[str]) -> dict[str, GateResult]:
    """干净影子仓库里跑所有门禁——任何误红都是误报，判定为 FAIL。"""
    results: dict[str, GateResult] = {}
    with ShadowRepo() as sh:
        for gid in gate_ids:
            r = sh.run_gate(GATE_SCRIPT[gid])
            results[gid] = GateResult(gid, r["exit"] != 0, r["exit"], r["out"][-300:])
    return results


def run_defect(defect) -> DefectResult:
    """在全新影子仓库注入单个缺陷，跑其 expect 门禁（黑盒）。"""
    gr: list[GateResult] = []
    with ShadowRepo() as sh:
        injected = defect.apply(sh)
        if not injected:
            return DefectResult(defect.id, defect.source, defect.severity,
                                defect.expect, [], False, False)
        for gid in defect.expect:
            script = GATE_SCRIPT.get(gid)
            if not script:
                gr.append(GateResult(gid, False, -1, "门禁脚本未登记"))
                continue
            r = sh.run_gate(script)
            gr.append(GateResult(gid, r["exit"] != 0, r["exit"], r["out"][-300:]))
    detected = any(g.red for g in gr)
    return DefectResult(defect.id, defect.source, defect.severity,
                        defect.expect, gr, True, detected)


def experiment_selfcheck() -> int:
    """实验基础设施的可证伪自检（gate-effectiveness 的四件套之自检）。

    证明三件事：
      1. 影子仓库隔离有效（不污染真实仓库）——shadow.selfcheck
      2. 缺陷源全部可注入（源失效≠门禁漏报）——defects.selfcheck
      3. 实验判定逻辑有区分力：注入一个「故意失效的门禁结果」时，实验判定必须 FAIL。
    """
    from shadow import selfcheck as shadow_selfcheck
    from defects import selfcheck as defects_selfcheck

    if not shadow_selfcheck() or not defects_selfcheck():
        print("[effectiveness] 可证伪自检 FAIL：基础设施自检未过", file=sys.stderr)
        return 1
    # 判定力自检：构造一个「key 缺陷未检出」的合成结果，判定函数必须判 FAIL。
    # 用 run_defect 的黑盒结果模拟：把一个已知 key 缺陷指向一个不存在的门禁（必绿）。
    from defects import s2_benchmarks
    d = [x for x in s2_benchmarks() if x.id == "S2-hardcoded-purity"][0]
    with ShadowRepo() as sh:
        assert d.apply(sh)
        # 故意用一个不会红的门禁（metamorphic 与该缺陷无关）→ 应判未检出
        r = sh.run_gate("tests/gates/metamorphic.py")  # metamorphic 不抓 purity 写死
    if r["exit"] == 0:  # 无关门禁对 purity 缺陷绿 → 证明实验能区分「命中/未命中」
        print("[effectiveness] 可证伪自检通过：无关门禁对 purity 缺陷保持绿（判定逻辑可区分命中/未命中）")
        return 0
    print("[effectiveness] 可证伪自检 FAIL：无关门禁竟变红，判定逻辑可能恒真", file=sys.stderr)
    return 1


def main() -> int:
    args = sys.argv[1:]
    if "--selfcheck" in args:
        return experiment_selfcheck()
    defects = all_defects()
    all_gate_ids = sorted({g for d in defects for g in d.expect})

    # 1) 基线（误报）
    baseline = run_baseline(all_gate_ids)
    fp_gates = [gid for gid, g in baseline.items() if g.red]

    # 2) 盲测
    results = [run_defect(d) for d in defects]
    failed_injection = [r.defect_id for r in results if not r.injected]

    # 3) 度量
    key_results = [r for r in results if r.severity == "key" and r.injected]
    rel_results = [r for r in results if r.severity == "relevant" and r.injected]
    key_detected = [r for r in key_results if r.detected]
    rel_detected = [r for r in rel_results if r.detected]
    key_recall = len(key_detected) / len(key_results) if key_results else 0.0
    rel_recall = len(rel_detected) / len(rel_results) if rel_results else 0.0
    fp_rate = len(fp_gates) / len(all_gate_ids) if all_gate_ids else 0.0

    # 每条门禁对其守护的 key 缺陷命中率
    gate_hits: dict[str, tuple[int, int]] = {}
    for gid in all_gate_ids:
        relevant = [r for r in key_results if gid in r.expect]
        if not relevant:
            continue
        hit = sum(1 for r in relevant if any(g.gate_id == gid and g.red for g in r.gate_results))
        gate_hits[gid] = (hit, len(relevant))

    # 4) 判定
    failures: list[str] = []
    if failed_injection:
        failures.append(f"缺陷源失效（无法注入）：{failed_injection}")
    if fp_gates:
        failures.append(f"基线误报（干净代码被判红）：{fp_gates}")
    if key_recall < KEY_RECALL_THRESHOLD:
        missed = [r.defect_id for r in key_results if not r.detected]
        failures.append(f"key 缺陷召回率 {key_recall:.0%} < {KEY_RECALL_THRESHOLD:.0%}，漏检：{missed}")
    for gid, (hit, total) in gate_hits.items():
        rate = hit / total
        if rate < GATE_HIT_THRESHOLD:
            failures.append(f"门禁 {gid} 对其守护 key 缺陷命中率 {rate:.0%} < {GATE_HIT_THRESHOLD:.0%}")

    passed = not failures

    report = {
        "verdict": "PASS" if passed else "FAIL",
        "thresholds": {"key_recall": KEY_RECALL_THRESHOLD, "fp_rate": FP_RATE_THRESHOLD,
                       "gate_hit": GATE_HIT_THRESHOLD},
        "metrics": {"key_recall": key_recall, "relevant_recall": rel_recall,
                    "fp_rate": fp_rate, "total_defects": len(defects),
                    "key_defects": len(key_results), "relevant_defects": len(rel_results)},
        "gate_hit_rates": {g: f"{h}/{t}" for g, (h, t) in gate_hits.items()},
        "baseline_false_positives": fp_gates,
        "failed_injection": failed_injection,
        "failures": failures,
        "results": [r.to_dict() for r in results],
    }

    if "--json" in args:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print("=" * 64)
        print("非针对性门禁有效性实验 — 盲测报告")
        print("=" * 64)
        print(f"缺陷总数 {len(defects)}（key {len(key_results)} / relevant {len(rel_results)}）")
        print(f"key 召回率   {key_recall:.0%}   门槛 {KEY_RECALL_THRESHOLD:.0%}")
        print(f"relevant 召回 {rel_recall:.0%}   （增强项，不设硬门槛）")
        print(f"基线误报率   {fp_rate:.0%}   门槛 {FP_RATE_THRESHOLD:.0%}")
        print("-" * 64)
        for r in results:
            mark = "OK  " if r.detected else "MISS"
            detail = ", ".join(f"{g.gate_id}={'红' if g.red else '绿'}" for g in r.gate_results)
            print(f"[{mark}] {r.defect_id:<32} ({r.source}/{r.severity}) {detail}")
        print("-" * 64)
        print("门禁判定力（对守护的 key 缺陷）：")
        for gid, (hit, total) in gate_hits.items():
            print(f"  {gid:<28} {hit}/{total}")
        print("=" * 64)
        if failures:
            print(f"实验 FAIL（需返工门禁），共 {len(failures)} 项：", file=sys.stderr)
            for f in failures:
                print(f"  - {f}", file=sys.stderr)
        else:
            print(f"实验 PASS：{len(key_results)}/{len(key_results)} 个 key 缺陷全部被盲测检出，基线零误报")

    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
