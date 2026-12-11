"""体系复杂度指标（spec-015 阶段 D）：半定量刻画，不做任务目标。

三个指标（全部 `semi_quantitative`）：
    species_richness  浓度 > 1e-9 mol/L 的物种数
    shannon_entropy   -Σ p_i·ln p_i，p_i 为物种摩尔分数（按浓度份额）
    mean_molar_mass_g_mol  Σ w_i·M_i / Σ w_i，w_i 为摩尔分数、M_i 为物种摩尔质量
                      （数均摩尔质量：这杯溶液的平均分子有多重，不是"组织复杂度"）

为什么不做成"复杂度分数"或可玩目标：
    指标一旦变成分数就会被玩家当 KPI 优化，而它只是「这杯东西有多复杂」的
    一种描述方式。缺失（物种名解析不出来）就不给值——不猜摩尔质量。
"""
from __future__ import annotations

import math
from typing import Any, Iterable

from . import constants

# 物种浓度低于这个值视为不存在（与求解器 species 输出口径一致）
_SPECIES_FLOOR = 1e-9


class _FormulaError(ValueError):
    pass


def _atomic_weights() -> dict[str, float]:
    return constants.thermal_card()["atomic_weights_g_per_mol"]["values"]


def molar_mass(formula: str, weights: dict[str, float] | None = None) -> float | None:
    """从物种名解析摩尔质量；解析不了返回 None（不猜）。

    能处理 PHREEQC 常见写法：
        Ca+2 / Cl- / Na+ / MnO4- / Fe(OH)2+ / Fe2(OH)2+4 / H4SiO4 / CO3-2 / H2O
    规则：去掉尾部电荷（+n/-n/+/--），按元素符号 + 可选数字累加，括号可带倍数。
    水合写法 `CaSO4:2H2O` 按「主式 + n·H2O」处理。
    """
    w = weights or _atomic_weights()
    if not formula:
        return None
    text = formula.strip()
    # 水合盐：主式:2H2O 或 主式·2H2O
    for sep in (":", "·", "*"):
        if sep in text:
            main, _, rest = text.partition(sep)
            mult = 1
            rest2 = rest
            digits = ""
            while rest2 and rest2[0].isdigit():
                digits += rest2[0]
                rest2 = rest2[1:]
            if digits:
                mult = int(digits)
            a = molar_mass(main, w)
            b = molar_mass(rest2, w)
            if a is None or b is None:
                return None
            return a + mult * b
    # 电荷后缀：+ / - / 2+ / +2 / 3- …
    body = text
    while body and body[-1] in "+-":
        body = body[:-1]
    while body and body[-1].isdigit():
        # 只有「数字紧跟在 +/- 之后」才是电荷；否则是元素计量数（如 H2O 的 2）
        if body[-1].isdigit() and len(body) >= 2 and body[-2] in "+-":
            body = body[:-2]
        else:
            break
    body = body.strip()
    if not body:
        return None
    try:
        return _parse_group(body, w)
    except _FormulaError:
        return None


def _parse_group(text: str, weights: dict[str, float]) -> float:
    total = 0.0
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if ch == "(":
            depth = 1
            j = i + 1
            while j < n and depth:
                if text[j] == "(":
                    depth += 1
                elif text[j] == ")":
                    depth -= 1
                j += 1
            if depth:
                raise _FormulaError("括号不闭合")
            inner = _parse_group(text[i + 1:j - 1], weights)
            k = j
            digits = ""
            while k < n and text[k].isdigit():
                digits += text[k]
                k += 1
            total += inner * (int(digits) if digits else 1)
            i = k
            continue
        if not ch.isupper():
            raise _FormulaError(f"意外字符 {ch!r}")
        symbol = ch
        i += 1
        while i < n and text[i].islower():
            symbol += text[i]
            i += 1
        if symbol not in weights:
            raise _FormulaError(f"未知元素 {symbol}")
        digits = ""
        while i < n and text[i].isdigit():
            digits += text[i]
            i += 1
        total += weights[symbol] * (int(digits) if digits else 1)
    return total


def compute(species: Iterable[dict[str, Any]]) -> dict[str, Any] | None:
    """从求解出口的 species 列表算三项指标；没有任何可用物种时返回 None。

    返回里带 `semi_quantitative: True` 与 `molar_mass_coverage`（参与计算的条数/
    总数），让读者知道数均摩尔质量是**部分覆盖**还是全覆盖。
    命名口径：字段名自带量纲（g/mol），不叫 mass_index——「index」会让人误以为它是
    复合评分，而它只是摩尔质量的一阶矩。
    """
    rows = [(s.get("species_id") or "", float(s.get("concentration_mol_L") or 0.0))
            for s in species or []]
    rows = [(sid, c) for sid, c in rows if c > _SPECIES_FLOOR and sid]
    if not rows:
        return None
    total = sum(c for _, c in rows)
    if total <= 0:
        return None
    fractions = [(sid, c / total) for sid, c in rows]
    entropy = -sum(p * math.log(p) for _, p in fractions if p > 0)
    weights = _atomic_weights()
    masses = [(sid, p, molar_mass(sid, weights)) for sid, p in fractions]
    known = [(p, m) for _, p, m in masses if m is not None]
    mean_m = (sum(p * m for p, m in known) / sum(p for p, _ in known)) if known else None
    out: dict[str, Any] = {
        "species_richness": len(rows),
        "shannon_entropy": round(entropy, 4),
        "semi_quantitative": True,
        "molar_mass_coverage": f"{len(known)}/{len(rows)}",
    }
    if mean_m is not None:
        out["mean_molar_mass_g_mol"] = round(mean_m, 3)
    return out
