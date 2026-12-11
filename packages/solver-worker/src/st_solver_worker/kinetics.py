"""反应速率定律分类与激活判定（spec-015 阶段 B）。

为什么要有这一层：
    旧数据里 `kinetics` 只有自由字符串 `rate_law` 与布尔 `fast_equilibrium`，
    没有任何代码读它——于是「反应快 / 慢 / 不发生」全靠求解器沉默。
    015 把它改成枚举 `law` + 前置条件 `needs`，让下面四种结论都能被解释：

        instant    瞬时（中和、沉淀、金属入水）——平衡即终态，不做时间积分
        mass       受物质量/浓度控制（氧化还原、络合）
        surface    受界面面积控制（溶解、腐蚀）
        thermal    受温度/传热控制（热分解、闪沸）
        catalytic  需催化剂
        none       此条件下不发生（一等公民：不是缺陷）
        unmodelled 会反应，但本切片不建模速率（诚实出口）

判据只做「能不能激活」，不冒充速率积分——积分由各体系的求解路径负责
（溶解走 Noyes–Whitney，金属入水走计量终态，redox 走 mass 律）。
"""
from __future__ import annotations

from typing import Any

LAWS = ("instant", "mass", "surface", "thermal", "catalytic", "none", "unmodelled")

# 不需要时间积分、直接按平衡/计量给终态的两类：instant 是快速平衡，none 是明确不发生。
NO_INTEGRATION = ("instant", "none")


def _num(value: Any) -> float | None:
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    return out if out == out else None  # NaN 不参与判定


def needs_met(needs: list[dict[str, Any]] | None, context: dict[str, Any]) -> tuple[bool, str]:
    """全部满足才算激活。返回 (是否满足, 失败原因)。

    context 里可给的键：temperature_K、ph、species（set）、catalysts（set）、light（bool）、
    oxygen（bool）。缺哪个键，就以「该条件不成立」处理——不猜、不默认满足。
    """
    for need in needs or []:
        kind = need.get("kind")
        if kind == "heat_above_K":
            limit = _num(need.get("value_K"))
            temp = _num(context.get("temperature_K"))
            if limit is None:
                return False, "needs.heat_above_K 缺 value_K"
            if temp is None:
                return False, f"温度未知，无法判定是否高于 {limit:g} K"
            if temp < limit:
                return False, f"{temp:.1f} K 低于激活温度 {limit:g} K"
        elif kind == "ph_range":
            lo, hi = _num(need.get("min")), _num(need.get("max"))
            ph = _num(context.get("ph"))
            if ph is None:
                return False, "pH 未知，无法判定 pH 窗口"
            if lo is not None and ph < lo:
                return False, f"pH {ph:.2f} 低于窗口下限 {lo:g}"
            if hi is not None and ph > hi:
                return False, f"pH {ph:.2f} 高于窗口上限 {hi:g}"
        elif kind == "catalyst":
            want = need.get("species")
            have = set(context.get("catalysts") or ())
            if not want or want not in have:
                return False, f"缺催化剂 {want or '(未指定)'}"
        elif kind == "light":
            if not context.get("light"):
                return False, "需要光照"
        elif kind == "oxygen":
            if not context.get("oxygen"):
                return False, "需要氧气"
        else:
            # 未知条件一律视为不满足：新的 needs 类型必须先实现判据，
            # 否则「悄悄激活」比「不激活」危险得多（会凭空产生反应）。
            return False, f"未知前置条件 {kind!r}"
    return True, ""


def rule_state(rule: dict[str, Any], context: dict[str, Any]) -> dict[str, Any]:
    """单条规则的动力学状态：law / active / reason。

    `none` 与 `unmodelled` 不是错误：它们描述的正是「没有可观测变化」与
    「变化存在但本切片不算速率」，两者都必须能说清理由。
    """
    kin = rule.get("kinetics") or {}
    law = kin.get("law") or "unmodelled"
    if law not in LAWS:
        return {"rule_id": rule.get("rule_id"), "law": law, "active": False,
                "reason": f"未知 law {law!r}（应在 {', '.join(LAWS)} 内）"}
    ok, why = needs_met(kin.get("needs"), context)
    if not ok:
        return {"rule_id": rule.get("rule_id"), "law": law, "active": False, "reason": why}
    if law == "none":
        reason = kin.get("note") or "这些物质在此条件下不发生可观测反应"
        return {"rule_id": rule.get("rule_id"), "law": law, "active": True, "reason": reason}
    if law == "unmodelled":
        reason = kin.get("note") or "反应存在，但本切片不建模其速率"
        return {"rule_id": rule.get("rule_id"), "law": law, "active": True, "reason": reason}
    return {"rule_id": rule.get("rule_id"), "law": law, "active": True,
            "reason": kin.get("note") or ""}


def classify(rules: list[dict[str, Any]], context: dict[str, Any]) -> list[dict[str, Any]]:
    """对整个规则集分类（顺序与源数据一致，便于 diff）。"""
    return [rule_state(r, context) for r in rules or []]


def no_reaction_verdict(states: list[dict[str, Any]]) -> str | None:
    """若「有 none 规则被激活，且没有任何 work 型规则被激活」→ 返回原因。

    work 型 = instant / mass / surface / thermal / catalytic：
    只要有一条在工作，体系就不是「没有变化」，`none` 只是对某个特定反应的排除。
    """
    working = [s for s in states if s["active"] and s["law"] in ("instant", "mass", "surface", "thermal", "catalytic")]
    if working:
        return None
    for s in states:
        if s["active"] and s["law"] == "none":
            return s["reason"]
    return None
