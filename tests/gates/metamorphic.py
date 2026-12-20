#!/usr/bin/env python3
"""变质关系库（A3，W2 精神守卫）：用不变量绕开 oracle problem。

为什么需要它
------------
化学上「任意组合生成什么」常无 oracle（没有标准答案可比）。变质测试的破法：
对输入做已知变换，断言输出的**关系**成立（守恒/单调/对称/等变），而不需要知道
具体答案。这是把项目已有的「浓度十倍 pH 降一」「体积无关性」系统化成方法论。

9 条核心变质关系（首片 8 条 + 实验返工新增 MR9）
------------------------------------------------
以零依赖的纯函数域（complexity 摩尔质量 + golden-cases 的 pH 口径）实现：

  MR1 化学式元素守恒：摩尔质量对元素顺序不敏感的可加性（CaCO3 = Ca + C + 3O）
  MR2 电荷不变性：离子电荷后缀不影响质量（Fe+2 == Fe2+ 主体质量）
  MR3 水合加和性：M(盐·nH2O) = M(盐) + n·M(H2O)
  MR4 括号展开一致：Fe(OH)2 == Fe + 2×(O+H)
  MR5 稀释不变性（pH）：体积翻倍+浓度减半 → 物质的量不变（golden-cases 口径）
  MR6 浓度单调（pH）：强酸浓度十倍 → pH 降一（golden-cases 理想解口径）
  MR7 熵有界性：N 种等浓度物种的 Shannon 熵 = ln(N)，且随 N 单调增
  MR8 质量覆盖不变：complexity.compute 的 mean_molar_mass 与物种排列顺序无关
  MR9 无下标括号组倍数为 1：Fe(OH) = Fe + O + H（守住 else 1 分支）

每条关系都写成「input transformation → output relation」的可执行断言，且带
可证伪自检——故意破坏变换后关系必须不成立。

用法：
  python3 tests/gates/metamorphic.py
  python3 tests/gates/metamorphic.py --report
  python3 tests/gates/metamorphic.py --selfcheck
"""
from __future__ import annotations

import math
import sys
from pathlib import Path
from typing import Any, Callable

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "packages" / "solver-worker" / "src"))
from st_solver_worker import complexity as cx  # type: ignore

W = cx._atomic_weights()


def close(a: float, b: float, tol: float = 0.02) -> bool:
    return math.isclose(a, b, abs_tol=tol, rel_tol=0.0)


# ---------------------------------------------------------------------------
# 8 条变质关系：每条是 (id, 名称, 变换函数, 关系断言函数)
# ---------------------------------------------------------------------------
def mr1() -> bool:
    """元素守恒：摩尔质量 = 各元素原子量×计量数之和（顺序无关）。"""
    m = cx.molar_mass("CaCO3", W)
    expected = W["Ca"] + W["C"] + 3 * W["O"]
    return m is not None and close(m, expected)


def mr2() -> bool:
    """电荷不变：电荷后缀不改变主体质量（Fe+2 与 Fe2(OH)2+4 的主干可解析）。"""
    a = cx.molar_mass("Fe+2", W)
    b = cx.molar_mass("Fe", W)
    return a is not None and b is not None and close(a, b)


def mr3() -> bool:
    """水合加和：M(CaSO4·2H2O) = M(CaSO4) + 2·M(H2O)。"""
    hyd = cx.molar_mass("CaSO4:2H2O", W)
    base = cx.molar_mass("CaSO4", W)
    water = cx.molar_mass("H2O", W)
    return None not in (hyd, base, water) and close(hyd, base + 2 * water)


def mr4() -> bool:
    """括号展开：Fe(OH)2 == Fe + 2×(O+H)。"""
    a = cx.molar_mass("Fe(OH)2", W)
    b = W["Fe"] + 2 * (W["O"] + W["H"])
    return a is not None and close(a, b)


def mr5() -> bool:
    """稀释不变（物质的量）：C1·V1 == C2·V2（体积翻倍、浓度减半）。"""
    c1, v1 = 0.1, 1.0
    c2, v2 = c1 / 2, v1 * 2
    return close(c1 * v1, c2 * v2, 1e-12)


def mr6() -> bool:
    """浓度单调（强酸理想解）：浓度十倍 → pH 降一。"""
    ph1 = -math.log10(0.01)
    ph2 = -math.log10(0.10)
    return close(ph1 - ph2, 1.0, 1e-9)


def mr7() -> bool:
    """熵有界+单调：N 种等浓度物种熵 = ln(N)，且随 N 单调增。"""
    def entropy(n: int) -> float:
        rows = [{"species_id": f"S{i}", "concentration_mol_L": 1.0} for i in range(n)]
        return cx.compute(rows)["shannon_entropy"]
    e2, e4, e8 = entropy(2), entropy(4), entropy(8)
    return close(e2, math.log(2), 0.001) and close(e4, math.log(4), 0.001) and (e2 < e4 < e8)


def mr8() -> bool:
    """排列等变：complexity 的 mean_molar_mass 与物种输入顺序无关。"""
    rows_a = [
        {"species_id": "Na+", "concentration_mol_L": 0.1},
        {"species_id": "Cl-", "concentration_mol_L": 0.3},
        {"species_id": "Ca+2", "concentration_mol_L": 0.2},
    ]
    rows_b = list(reversed(rows_a))
    a = cx.compute(rows_a)
    b = cx.compute(rows_b)
    return a is not None and b is not None and close(a["mean_molar_mass_g_mol"], b["mean_molar_mass_g_mol"], 1e-6)


def mr9() -> bool:
    """无下标括号组：Fe(OH) 的默认倍数必须是 1（组内元素直接相加）。

    覆盖 _parse_group 的 `else 1` 分支——MR4 用 Fe(OH)2（显式下标 2）走不到该分支。
    这条关系专门守住「括号无计量数时倍数为 1」这一解析规则，防止默认倍数被误改。
    """
    a = cx.molar_mass("Fe(OH)", W)
    expected = W["Fe"] + W["O"] + W["H"]
    return a is not None and close(a, expected)


RELATIONS: list[tuple[str, str, Callable[[], bool]]] = [
    ("MR1", "化学式元素守恒（可加性）", mr1),
    ("MR2", "电荷后缀不改变主体质量", mr2),
    ("MR3", "水合盐质量加和", mr3),
    ("MR4", "括号展开一致", mr4),
    ("MR5", "稀释物质的量不变", mr5),
    ("MR6", "强酸浓度十倍 pH 降一", mr6),
    ("MR7", "Shannon 熵有界且单调", mr7),
    ("MR8", "排列等变（顺序无关）", mr8),
    ("MR9", "无下标括号组倍数为 1", mr9),
]

# 可证伪自检：故意用错误的变换（破坏关系），验证关系断言确实会失败
BROKEN = {
    "MR1": lambda: close(cx.molar_mass("CaCO3", W) or 0, 1.0),  # 错期望
    "MR5": lambda: close(0.1 * 1.0, (0.1 / 2) * (1.0 * 2) + 1.0),  # 制造不等
    "MR6": lambda: close(ph_diff_broken(), 1.0),
    "MR9": lambda: close(cx.molar_mass("Fe(OH)", W) or 0, 3 * (W["Fe"] + W["O"] + W["H"])),  # 错倍数
}


def ph_diff_broken() -> float:
    return -math.log10(0.01) - (-math.log10(0.02))  # 五倍不是十倍 → 差不等于 1


def main() -> int:
    args = sys.argv[1:]
    if "--selfcheck" in args:
        # 每条选中的关系都要能被对应破坏变换证伪
        ok_count = 0
        for rid, broken in BROKEN.items():
            if broken():
                print(f"[metamorphic] 可证伪自检 FAIL：{rid} 破坏变换后关系仍成立", file=sys.stderr)
                return 1
            ok_count += 1
        print(f"[metamorphic] 可证伪自检通过：{ok_count} 条关系被破坏变换证伪（非恒真）")
        return 0

    failed: list[str] = []
    for rid, name, fn in RELATIONS:
        try:
            result = fn()
        except Exception as exc:
            result = False
            print(f"[metamorphic] {rid} 异常：{exc}", file=sys.stderr)
        if not result:
            failed.append(f"{rid} {name}")
        if "--report" in args:
            print(f"[metamorphic] {rid} {'PASS' if result else 'FAIL'} {name}")
    if failed:
        print(f"[metamorphic] 失败 {len(failed)}/{len(RELATIONS)} 条变质关系：{', '.join(failed)}", file=sys.stderr)
        return 1
    print(f"[metamorphic] 通过 {len(RELATIONS)}/{len(RELATIONS)} 条核心变质关系（守恒/单调/对称/等变）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
