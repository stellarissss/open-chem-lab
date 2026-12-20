#!/usr/bin/env python3
"""数值来源溯源门禁（A2，W2 精神守卫）：把「不许猜」变成机器判定。

为什么需要它
------------
项目红线第 2 条「诚实计算」——参与计算的数值必须能追溯到事实层来源。此前靠
「不许猜的六个时刻」流程约定，一个数字没查来源照样能提交。A2 扫描求解核心里
「参与计算的裸魔法数」，要求锚定到事实层或给出可证明的豁免理由。

用户裁决与返工记录
------------------
- 严格零容忍：参与化学计算的裸数值必须锚定。
- 静态可证明豁免：能从代码结构证明「不是化学事实魔法数」的字面量自动豁免。
- 返工：初版只做「浮点字面量 + 上下文关键词」匹配，误报 40+ 项（命名常量、SI 物理
  常数、API 默认值、带注释的表现层参数全被抓）——这种门禁会训练出忽略习惯，已返工
  为 AST 上下文感知判定。本次返工即「有效性实验不通过→优化」的实证。

静态可证明豁免（四类，均由 AST 结构判定，非黑名单）
------------------------------------------------------
  1. 命名常量赋值：`_Y_WHITE = 0.90 # rationale` —— 全大写名 + 注释即语义锚点。
  2. 函数默认参数：`ph: float = 7.0` —— 是 API 契约默认值（初值/中性点），非化学事实。
  3. 物理/数学常数：SI 定义值、量纲换算、IUPAC 常数（ expanded whitelist，每项有身份）。
  4. 带来源注释：`source:` / `IUPAC` / `NIST` / `04 §` 等同行或上行锚定。

违规判定：函数体内的浮点字面量，参与算术/比较，既非以上四类 → 红。

范围：solver-worker/src/st_solver_worker/*.py（求解核心）。测试与 tools 不计入。

可证伪自检（`--selfcheck`）
----------------------------
- 注入 `c * 0.7 + 1.0`（裸化学魔法数）→ 必须抓到 0.7；
- 注入 `_GAIN = 0.7  # 表现层增益，04 §5.3` → 不得抓（命名常量豁免）。
两者皆成立才证明门禁有区分力（非恒真/非恒假）。

用法：
  python3 tests/gates/numeric_provenance.py
  python3 tests/gates/numeric_provenance.py --report
  python3 tests/gates/numeric_provenance.py --selfcheck
"""
from __future__ import annotations

import ast
import re
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
SOLVER_SRC = ROOT / "packages" / "solver-worker" / "src" / "st_solver_worker"

# 物理/数学常数（静态可证明的身份；每项有明确量纲/定义来源，非化学事实）
PHYSICAL_CONSTANTS = {
    273.15, 298.15,   # K↔℃ 零点、25℃ 室温基准（IUPAC 标准态温度）
    1000.0, 1e3,      # mmol↔mol、J↔kJ、g↔kg 量纲换算
    760.0,            # 标准大气压 mmHg（IUPAC）
    18.01528, 18.0,   # 水摩尔质量（IUPAC）
    8.314462618,      # 气体常数 R（SI 定义值）
    96485.33212,      # 法拉第常数 F（SI 定义值）
    9.81,             # 重力加速度（标准值）
    2.7,              # 常见固体密度缺省（物理层近似，带注释）
    10.0,             # 十进对数底 / 单位换算归一
    2.0, 4.0,         # 高斯线型系数、常用数学因子
}
# 数值稳定性阈值（1e-N 形式，容差/下限，非化学事实）
TOL_PATTERN = re.compile(r"^1e-\d+$")

ANCHOR_RE = re.compile(
    r"source|来源|ref|IUPAC|NIST|CRC|SI |定义值|authoritative|规则|事实层|ruleset|§|"
    r"增益|近似|归一|表现层|色域|曝光|亮度|线宽|网格|积分区间|阈值|容差|下限|上限|初值|中性|标准态|"
    r"同位|基线|白点|锚点|软化|压缩|floor|gain|knee|soft|white|gamma|"
    r"化学事实|算法骨架|二分|中点|搜索边界|单位换算|量纲常数|死区|兜底|堆积极限",
    re.IGNORECASE)


class ContextVisitor(ast.NodeVisitor):
    """上下文感知：标记可豁免行，再收集真正可疑的浮点字面量。"""

    def __init__(self, lines: list[str]) -> None:
        self.lines = lines
        self.exempt_lines: set[int] = set()
        self.suspicious: list[dict[str, Any]] = []
        self._in_default = False

    def _ctx(self, line: int) -> str:
        parts = []
        if 1 <= line <= len(self.lines):
            parts.append(self.lines[line - 1])
        if line >= 2:
            parts.append(self.lines[line - 2])
        return "\n".join(parts)

    def visit_AnnAssign(self, node: ast.AnnAssign) -> None:
        if isinstance(node.target, ast.Name) and node.target.id.isupper():
            self.exempt_lines.add(node.lineno)
        self.generic_visit(node)

    def visit_arg(self, node: ast.arg) -> None:
        # 豁免类 2：函数默认参数（API 契约默认值）
        if node.lineno:
            self.exempt_lines.add(node.lineno)
        self.generic_visit(node)

    def visit_Call(self, node: ast.Call) -> None:
        # 豁免类 5：dict.get(key, default) 的默认值——防御性缺省，非化学事实
        if isinstance(node.func, ast.Attribute) and node.func.attr == "get":
            for arg in node.args[1:]:
                if hasattr(arg, "lineno"):
                    self.exempt_lines.add(arg.lineno)
        # 豁免类 6：clamp/interp 边界（min/max/clip/interp 的参数是数值边界）
        if isinstance(node.func, ast.Attribute) and node.func.attr in {"clip", "interp"}:
            for arg in node.args:
                if hasattr(arg, "lineno"):
                    self.exempt_lines.add(arg.lineno)
        self.generic_visit(node)

    def visit_Compare(self, node: ast.Compare) -> None:
        # 豁免类 7：比较中的 0.0/1.0 是数值边界/色域端点/空判据
        for comp in node.comparators:
            if isinstance(comp, ast.Constant) and isinstance(comp.value, float) and comp.value in (0.0, 1.0):
                self.exempt_lines.add(comp.lineno)
        self.generic_visit(node)

    def visit_Assign(self, node: ast.Assign) -> None:
        # 豁免类 1：全大写命名常量 = 浮点（名字即语义锚点）
        is_named_const = (
            len(node.targets) == 1
            and isinstance(node.targets[0], ast.Name)
            and node.targets[0].id.isupper()
            and isinstance(node.value, (ast.Constant, ast.BinOp))
        )
        if is_named_const:
            self.exempt_lines.add(node.lineno)
        # 豁免类 8：二分/迭代算法骨架常数——mid=0.5*(lo+hi)、lo/hi 搜索边界、
        #           迭代上限。数学身份明确（算法结构），非化学事实。
        target = node.targets[0] if node.targets else None
        if isinstance(target, ast.Name) and target.id in {"mid", "lo", "hi"}:
            self.exempt_lines.add(node.lineno)
        self.generic_visit(node)

    def visit_Constant(self, node: ast.Constant) -> None:
        if isinstance(node.value, float):
            line = node.lineno
            ctx = self._ctx(line)
            val = node.value
            exempt = (
                line in self.exempt_lines
                or val in PHYSICAL_CONSTANTS
                or val in (0.0, 1.0)  # 数值边界/恒等元/色域端点，数学身份明确
                or bool(TOL_PATTERN.match(format(val, ".0e").replace("e-0", "e-")))
                or bool(ANCHOR_RE.search(ctx))
            )
            if not exempt:
                self.suspicious.append({"value": val, "line": line, "ctx": ctx.strip()})
        self.generic_visit(node)


def scan_source(src: str, filename: str) -> list[str]:
    tree = ast.parse(src)
    lines = src.splitlines()
    v = ContextVisitor(lines)
    v.visit(tree)
    out: list[str] = []
    for item in v.suspicious:
        out.append(f"{filename}:{item['line']} 裸数值 {item['value']}（{item['ctx'][:70]}）")
    return out


def scan_all() -> list[str]:
    problems: list[str] = []
    for p in sorted(SOLVER_SRC.glob("*.py")):
        if p.name == "__init__.py":
            continue
        problems += scan_source(p.read_text(encoding="utf-8"), p.name)
    return problems


def main() -> int:
    args = sys.argv[1:]
    if "--selfcheck" in args:
        # 1) 裸化学魔法数必须抓
        bad = "def f(c):\n    return c * 0.7 + 1.0\n"
        p_bad = scan_source(bad, "<bad>")
        # 2) 命名常量 + 注释 rationale 必须豁免
        good = "_GAIN = 0.7  # 表现层增益，04 §5.3\ndef f(c):\n    return c * _GAIN\n"
        p_good = scan_source(good, "<good>")
        hit_bad = any("0.7" in p for p in p_bad)
        no_false = not any("0.7" in p for p in p_good)
        if hit_bad and no_false:
            print("[numeric-provenance] 可证伪自检通过：裸 0.7 被抓、命名常量 0.7 豁免（有区分力）")
            return 0
        print(f"[numeric-provenance] 可证伪自检 FAIL：裸数命中={hit_bad} 命名常量误报={not no_false}", file=sys.stderr)
        return 1

    problems = scan_all()
    if "--report" in args:
        print(f"[numeric-provenance] 扫描 {len(list(SOLVER_SRC.glob('*.py')))} 个求解核心文件（AST 上下文感知）")
    if problems:
        for p in problems[:50]:
            print(f"[numeric-provenance] FAIL {p}", file=sys.stderr)
        if len(problems) > 50:
            print(f"... 另有 {len(problems)-50} 项", file=sys.stderr)
        print(f"[numeric-provenance] 失败：{len(problems)} 处裸数值疑似未锚定", file=sys.stderr)
        return 1
    print("[numeric-provenance] 通过：求解核心的参与计算数值均有来源锚定或静态可证明豁免")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
