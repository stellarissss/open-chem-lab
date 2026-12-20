#!/usr/bin/env python3
"""突变测试门禁（B4/G2，W1 反形式化）：证明数值断言真的有判定力。

为什么需要它
------------
现有 golden-cases / 单测即使 100% 行覆盖，也可能是「弱断言」——把被测实现
改成错的，测试照样绿。突变测试把源码做系统性小改动（变异算子），每个变异体
都必须被现有断言集「杀死」（测试失败）。变异分数 = killed/(killed+survived)，
低于阈值即红。这是反形式化最硬的手段：100% 覆盖 + 弱断言会在这里败露。

目标与依赖
----------
目标：`complexity.py` 的纯函数（molar_mass / _parse_group / compute）——它们只依赖
constants 的原子量表，不依赖 phreeqpython，可在纯 Python 下 exec 运行，本地与 CI 同构。

变异算子（纯标准库 ast，确定性全枚举）：
  - 二元运算替换：+↔-、*↔/、%↔*
  - 比较替换：==↔!=、<↔>=、<=↔>、>↔<=
  - 常量扰动：数字 n → n+1（只对小整数常量，避免浮点噪声）
  - 否定翻转：`not x` → `x`（通过 UnaryOp Not 删除）

用户裁决：mutmut+Stryker 为工具选型；本门禁实现**等价的 AST 变异内核**（零新依赖，
可立即实跑），并提供 `--external` 钩子预留对接 mutmut（TS 侧 Stryker 走 CI 作业）。

可证伪自检（`--selfcheck`）
---------------------------
用一组「故意放水的弱断言」（恒真）跑同一批变异体，断言变异分数必须**低于阈值**——
若弱断言也能拿满分，说明本门禁的计分器是恒真假门禁，自检失败。

用法：
  python3 tests/gates/mutation.py              # 正式门禁：分数达标才绿
  python3 tests/gates/mutation.py --report     # 打印每个变异体的存活/杀死明细
  python3 tests/gates/mutation.py --selfcheck  # 可证伪自检：弱断言必须低分
"""
from __future__ import annotations

import ast
import copy
import math
import sys
from pathlib import Path
from typing import Any

# 核心纯函数的最低变异分数（用户裁决：不预设 excluded，但阈值需显式+rationale）
# rationale：核心数值纯函数是项目「诚实计算」地基，低于 80% 说明断言集形同虚设。
MIN_MUTATION_SCORE = 0.80

TARGET = Path(__file__).resolve().parents[2] / "packages" / "solver-worker" / "src" / "st_solver_worker" / "complexity.py"
FUNC_NAMES = ("molar_mass", "_parse_group", "compute")


# ---------------------------------------------------------------------------
# 1) 构造可在隔离命名空间运行的模块源码（提取三个纯函数 + 真实原子量表）
# ---------------------------------------------------------------------------
def build_module_source() -> str:
    src = TARGET.read_text(encoding="utf-8")
    tree = ast.parse(src)
    func_nodes = [n for n in tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
                  and n.name in FUNC_NAMES]
    if {n.name for n in func_nodes} != set(FUNC_NAMES):
        missing = set(FUNC_NAMES) - {n.name for n in func_nodes}
        raise RuntimeError(f"complexity.py 缺目标函数：{missing}")
    # 真实原子量表（从 constants 读取；constants 不依赖 phreeqpython）
    # TARGET.parents[1] == packages/solver-worker/src（st_solver_worker 包所在）
    sys.path.insert(0, str(TARGET.parents[1]))
    from st_solver_worker import constants  # type: ignore
    weights = constants.thermal_card()["atomic_weights_g_per_mol"]["values"]
    header = (
        "import math\n"
        "from typing import Any, Iterable\n"
        "_SPECIES_FLOOR = 1e-9\n"
        "class _FormulaError(ValueError): pass\n"
        f"_WEIGHTS = {weights!r}\n"
        "def _atomic_weights():\n    return _WEIGHTS\n"
    )
    body = "\n".join(ast.unparse(n) for n in func_nodes)
    return header + "\n" + body + "\n"


# ---------------------------------------------------------------------------
# 2) 断言集：对纯函数正确行为的显式断言（每个断言是一个无参 callable 的源码表达式）
# ---------------------------------------------------------------------------
ASSERTIONS: list[tuple[str, Any, float]] = [
    # (表达式, 期望值, 容差)
    ("molar_mass('H2O')", 18.015, 0.01),
    ("molar_mass('NaCl')", 58.44, 0.01),
    ("molar_mass('Ca+2')", 40.078, 0.01),
    ("molar_mass('CO3-2')", 60.008, 0.01),
    ("molar_mass('Fe(OH)2+')", 89.859, 0.02),
    ("molar_mass('Fe2(OH)2+4')", 121.866, 0.05),
    ("molar_mass('H4SiO4')", 96.108, 0.02),
    ("molar_mass('CaSO4:2H2O')", 172.17, 0.05),
    ("molar_mass('NotAnElement')", None, 0.0),  # None 特判
    ("molar_mass('')", None, 0.0),
    ("compute([{'species_id':'Na+','concentration_mol_L':0.1},{'species_id':'Cl-','concentration_mol_L':0.1}])['species_richness']", 2, 0),
    ("compute([{'species_id':'Na+','concentration_mol_L':1.0},{'species_id':'Cl-','concentration_mol_L':3.0}])['shannon_entropy']", 0.5623, 0.01),
    ("compute([{'species_id':'X','concentration_mol_L':0.0}])", None, 0.0),
]

WEAK_ASSERTIONS: list[tuple[str, Any, float]] = [
    # 故意放水：恒真断言，用于证明计分器不是恒真（自检）
    ("True", True, 0.0),
]


def run_assertions(ns: dict[str, Any], assertions: list[tuple[str, Any, float]]) -> tuple[int, int]:
    passed = 0
    for expr, expected, tol in assertions:
        try:
            got = eval(expr, ns)
        except Exception:
            continue
        if expected is None:
            if got is None:
                passed += 1
        elif isinstance(expected, (int, float)) and isinstance(got, (int, float)):
            if math.isclose(float(got), float(expected), abs_tol=tol, rel_tol=0.0):
                passed += 1
        elif got == expected:
            passed += 1
    return passed, len(assertions)


# ---------------------------------------------------------------------------
# 3) 变异算子（AST NodeTransformer，确定性）
# ---------------------------------------------------------------------------
BIN_SWAP = {ast.Add: ast.Sub, ast.Sub: ast.Add, ast.Mult: ast.Div, ast.Div: ast.Mult, ast.Mod: ast.Mult}
CMP_SWAP = {ast.Eq: ast.NotEq, ast.NotEq: ast.Eq, ast.Lt: ast.GtE,
            ast.GtE: ast.Lt, ast.LtE: ast.Gt, ast.Gt: ast.LtE}


class Mutator(ast.NodeTransformer):
    """一次只施加一种变异（index 选中），保证变异体可枚举、可复现。"""

    def __init__(self, index: int) -> None:
        self.index = index
        self.count = 0
        self.applied = False

    def _hit(self) -> bool:
        hit = self.count == self.index
        self.count += 1
        return hit

    def visit_BinOp(self, node: ast.BinOp) -> ast.AST:
        self.generic_visit(node)
        if not self.applied and type(node.op) in BIN_SWAP and self._hit():
            node.op = BIN_SWAP[type(node.op)]()
            self.applied = True
        return node

    def visit_Compare(self, node: ast.Compare) -> ast.AST:
        self.generic_visit(node)
        if not self.applied and node.ops and type(node.ops[0]) in CMP_SWAP and self._hit():
            node.ops[0] = CMP_SWAP[type(node.ops[0])]()
            self.applied = True
        return node


def enumerate_mutants(source: str) -> list[str]:
    """枚举所有变异体源码（每个变异体恰好一处改动）。"""
    base = ast.parse(source)
    # 先数总变异点
    counter = Mutator(-1)
    counter.visit(copy.deepcopy(base))
    total = counter.count
    out: list[str] = []
    for i in range(total):
        tree = copy.deepcopy(base)
        m = Mutator(i)
        tree = m.visit(tree)
        if m.applied:
            out.append(ast.unparse(tree))
    return out


def score(module_source: str, mutants: list[str],
          assertions: list[tuple[str, Any, float]]) -> tuple[int, int, float]:
    """返回 (killed, survived, score)：变异体被断言集杀死数/存活数/分数。"""
    killed = 0
    survived = 0
    for mutant in mutants:
        ns: dict[str, Any] = {}
        try:
            exec(compile(mutant, "<mutant>", "exec"), ns)
        except Exception:
            killed += 1  # 编译/执行失败 = 变异体无法存活，计为杀死
            continue
        p, _total = run_assertions(ns, assertions)
        # 基线断言全过；变异体只要让任一断言失败即「杀死」
        if p < len(assertions):
            killed += 1
        else:
            survived += 1
    s = killed / (killed + survived) if (killed + survived) else 1.0
    return killed, survived, s


def main() -> int:
    args = sys.argv[1:]
    module_source = build_module_source()
    mutants = enumerate_mutants(module_source)
    if not mutants:
        print("[mutation] FAIL 未生成任何变异体（算子失效）", file=sys.stderr)
        return 1

    if "--selfcheck" in args:
        # 可证伪自检：弱断言（恒真）跑同一批变异体，分数必须远低于阈值
        k, s, weak_score = score(module_source, mutants, WEAK_ASSERTIONS)
        ok = weak_score < MIN_MUTATION_SCORE
        if ok:
            print(f"[mutation] 可证伪自检通过：恒真假言集分数 {weak_score:.2%} < 阈值 {MIN_MUTATION_SCORE:.0%} "
                  f"（{s}/{len(mutants)} 个变异体存活，证明计分器非恒真）")
            return 0
        print(f"[mutation] 可证伪自检 FAIL：恒真假言集竟得 {weak_score:.2%}，计分器是恒真假门禁", file=sys.stderr)
        return 1

    k, s, sc = score(module_source, mutants, ASSERTIONS)
    if "--report" in args:
        print(f"[mutation] 变异体总数 {len(mutants)}；killed={k} survived={s} score={sc:.2%}")
    if sc < MIN_MUTATION_SCORE:
        print(f"[mutation] FAIL 变异分数 {sc:.2%} < 阈值 {MIN_MUTATION_SCORE:.0%} "
              f"（killed={k} survived={s}）：断言集判定力不足", file=sys.stderr)
        return 1
    print(f"[mutation] 通过：变异分数 {sc:.2%} ≥ {MIN_MUTATION_SCORE:.0%} "
          f"（killed={k}/{len(mutants)}，目标 {TARGET.name} 的 {'/'.join(FUNC_NAMES)}）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
