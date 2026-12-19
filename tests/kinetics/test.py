#!/usr/bin/env python3
"""速率定律分类门禁（spec-015 阶段 B）。

守的是这条线：**「没有明显变化」必须是一个带原因的结论，而不是求解器的沉默**。

六条断言组：
  1. schema 拒绝未知 law（`law` 是枚举，不是自由字符串）；
  2. 017 起 `teaching` 近似退役：`kinetics.teaching` / `kinetics.basis` 不得再出现（schema 关闭扩展字段）；
  3. 现有 7 条规则的 law 合法、needs 是数组，且没有残留 `fast_equilibrium`；
  4. `needs` 判据：heat_above_K / ph_range / catalyst / light / oxygen 各自能拦住与放行；
  5. 未知 needs 类型一律不激活（宁可不动，不可凭空反应）；
  6. `none` 走合法出口：注入一条 reactants 全在场的 none 规则 → solve 返回
     `no_significant_change` 且带 reason；一旦有 work 型规则激活，结论不被 none 覆盖。
     另外验证**数据驱动的不反应**：MnO₂ + 水没有可激活的规则，结论由
     `inert_solids`（在场、不溶、有溶解度依据）给出，而不是手写一条 none 规则。

用法：packages/solver-worker/.venv/bin/python tests/kinetics/test.py [repo_root]
"""
from __future__ import annotations

import copy
import json
import sys
from pathlib import Path

import jsonschema

REPO = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "packages" / "solver-worker" / "src"))

from st_solver_worker import kinetics, solver  # noqa: E402

errors: list[str] = []


def check(cond: bool, msg: str) -> None:
    if not cond:
        errors.append(msg)
        print(f"[kinetics] FAIL {msg}")


def validate_rule(rule: dict) -> tuple[bool, str]:
    schema = json.loads((REPO / "schemas" / "reaction_rule.v1.schema.json").read_text(encoding="utf-8"))
    try:
        jsonschema.validate(rule, schema)
        return True, ""
    except jsonschema.ValidationError as exc:  # noqa: PERF203
        return False, str(exc.message)


def main() -> int:
    # ---------------------------------------------------------------- 1/2 schema
    base = json.loads((REPO / "content/rules/neutralization/rules/strong_acid_strong_base.json")
                      .read_text(encoding="utf-8"))
    ok, _ = validate_rule(base)
    check(ok, "基线规则本身未通过 schema 校验")

    bad = copy.deepcopy(base)
    bad["kinetics"]["law"] = "very_fast"
    ok, msg = validate_rule(bad)
    check(not ok, "未知 law 未被 schema 拒绝")
    print(f"[kinetics] 未知 law 拒绝原因：{msg.splitlines()[0][:80]}")

    teaching = copy.deepcopy(base)
    teaching["kinetics"]["teaching"] = True
    ok, msg = validate_rule(teaching)
    check(not ok, "teaching 字段已退役，schema 必须拒绝（additionalProperties=false）")
    with_basis = copy.deepcopy(base)
    with_basis["kinetics"]["basis"] = "教材量级，仅保证方向"
    ok2, _ = validate_rule(with_basis)
    check(not ok2, "kinetics.basis 随 teaching 一并退役，schema 必须拒绝")
    print(f"[kinetics] teaching 退役拒绝原因：{msg.splitlines()[0][:80]}")

    # ---------------------------------------------------------------- 3 现有规则
    files = sorted((REPO / "content/rules").glob("*/rules/*.json"))
    for f in files:
        rule = json.loads(f.read_text(encoding="utf-8"))
        law = (rule.get("kinetics") or {}).get("law")
        check(law in kinetics.LAWS, f"{f.name}: law={law!r} 非法")
        check(isinstance((rule.get("kinetics") or {}).get("needs"), list),
              f"{f.name}: needs 必须是数组")
        check("fast_equilibrium" not in (rule.get("kinetics") or {}),
              f"{f.name}: 残留 fast_equilibrium（应已迁移为 law）")
    print(f"[kinetics] 规则 {len(files)} 条，law 全部合法")

    # ---------------------------------------------------------------- 4 needs 判据
    ctx0 = {"temperature_K": 298.15, "ph": 7.0, "catalysts": set(), "light": False, "oxygen": False}
    hot = {"kind": "heat_above_K", "value_K": 373.15}
    check(not kinetics.needs_met([hot], ctx0)[0], "heat_above_K 在 298 K 仍判满足")
    check(kinetics.needs_met([hot], {**ctx0, "temperature_K": 400.0})[0], "heat_above_K 在 400 K 未放行")
    check(not kinetics.needs_met([{"kind": "ph_range", "min": 2, "max": 4}], ctx0)[0], "ph_range 未拦住 pH 7")
    check(kinetics.needs_met([{"kind": "ph_range", "min": 6, "max": 8}], ctx0)[0], "ph_range 未放行 pH 7")
    check(not kinetics.needs_met([{"kind": "catalyst", "species": "MnO2"}], ctx0)[0], "缺催化剂仍激活")
    check(kinetics.needs_met([{"kind": "catalyst", "species": "MnO2"}], {**ctx0, "catalysts": {"MnO2"}})[0],
          "给了催化剂仍未激活")
    check(not kinetics.needs_met([{"kind": "light"}], ctx0)[0], "无光照仍激活")
    check(not kinetics.needs_met([{"kind": "oxygen"}], ctx0)[0], "无氧仍激活")

    # ---------------------------------------------------------------- 5 未知 needs
    check(not kinetics.needs_met([{"kind": "moon_phase"}], ctx0)[0], "未知 needs 被当成满足（危险）")
    state = kinetics.rule_state({"rule_id": "x", "kinetics": {"law": "mass", "needs": [{"kind": "moon_phase"}]}}, ctx0)
    check(state["active"] is False and "moon_phase" in state["reason"],
          "未知 needs 的 reason 未说明")

    # ---------------------------------------------------------------- 6 none 出口
    ruleset = solver.load_ruleset(REPO)
    system = {
        "container_id": "kin-none",
        "timestamp_ms": 0,
        "substances": [
            {"compound_id": "sodium_chloride", "concentration_mol_L": 0.1, "volume_L": 0.05},
            {"compound_id": "water", "concentration_mol_L": 1.0, "volume_L": 0.05},
        ],
    }
    plain = solver.solve(system, ruleset=ruleset, root=REPO)
    check(plain["outcome"] == "solved", f"基线体系未解出：{plain['outcome']} {plain.get('reason')}")
    names = {s["species_id"] for s in plain["species"] if (s.get("concentration_mol_L") or 0) > 1e-6}
    check("Na+" in names and "Cl-" in names, f"基线体系缺 Na+/Cl-：{sorted(names)[:8]}")

    # 真实的「不反应」场景（015 返修）：MnO₂ 加纯水，没有任何 work 规则可激活，
    # 也没有可溶元素进入平衡——结论必须由数据给出（inert_solids + 卡上溶解度依据），
    # 而不是靠一条手写的 none 规则。这是「原理规则」与「经验规则」的分界。
    inert_sys = {
        "container_id": "kin-inert",
        "timestamp_ms": 0,
        "substances": [
            {"compound_id": "manganese_dioxide", "mass_g": 0.435, "volume_L": 0.001,
             "concentration_mol_L": 5.0},
            {"compound_id": "water", "concentration_mol_L": 1.0, "volume_L": 0.02},
        ],
    }
    inert = solver.solve(inert_sys, ruleset=ruleset, root=REPO)
    check(inert["outcome"] == "no_significant_change",
          f"MnO₂ + 水 应判无显著变化，实际 {inert['outcome']}")
    check("inert solids only" in (inert.get("reason") or ""),
          f"MnO₂ + 水 的 reason 未说明惰性固相：{inert.get('reason')}")
    rows = inert.get("inert_solids") or []
    check(len(rows) == 1 and rows[0]["compound_id"] == "manganese_dioxide"
          and abs(float(rows[0]["mol"]) - 0.005) < 1e-5,
          f"inert_solids 未如实列出 5 mmol MnO₂：{rows}")
    check(not [s for s in inert.get("species", []) if "Mn" in s["species_id"]],
          "MnO₂ 未溶解却在溶液里给出了 Mn 物种")

    patched = copy.deepcopy(ruleset)
    patched["reaction_rules"].append({
        "rule_id": "salt_water_no_reaction",
        "kinetics": {"law": "none", "needs": [],
                     "note": "NaCl 只是溶解为自由离子，没有可观测的化学变化"},
        "reaction": {"reactants": {"Na+": 1}, "products": {"Na+": 1}},
    })
    quiet = solver.solve(system, ruleset=patched, root=REPO)
    check(quiet["outcome"] == "no_significant_change",
          f"none 规则未让体系走合法出口：{quiet['outcome']}")
    check("NaCl" in (quiet.get("reason") or ""), f"none 出口缺原因：{quiet.get('reason')!r}")
    print(f"[kinetics] none 出口：{quiet['outcome']} / {quiet.get('reason')}")

    # 有 work 型规则激活时，none 不得把结论吞掉
    states = [
        {"rule_id": "a", "law": "none", "active": True, "reason": "没有变化"},
        {"rule_id": "b", "law": "instant", "active": True, "reason": ""},
    ]
    check(kinetics.no_reaction_verdict(states) is None, "work 型规则激活时 none 仍覆盖了结论")
    check(kinetics.no_reaction_verdict([{"rule_id": "a", "law": "none", "active": False, "reason": "温度不够"}]) is None,
          "未激活的 none 规则产生了结论")

    # 真实体系不该被误判成「无变化」
    real = solver.solve({"container_id": "kin-hcl", "timestamp_ms": 0,
                         "substances": [{"compound_id": "hcl", "concentration_mol_L": 0.1, "volume_L": 0.05}]},
                        ruleset=ruleset, root=REPO)
    check(real["outcome"] == "solved", f"真实体系被误判：{real['outcome']} {real.get('reason')}")
    check(all(not k["active"] or k["law"] != "none" for k in real.get("kinetics", [])),
          "真实体系里出现了激活的 none 规则")

    if errors:
        print(f"\n[kinetics] {len(errors)} 条断言失败")
        return 1
    print("\n[kinetics] 通过：law 枚举、needs 判据、未知条件不激活、none 走合法出口")
    return 0


if __name__ == "__main__":
    sys.exit(main())
