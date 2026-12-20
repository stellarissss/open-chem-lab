#!/usr/bin/env python3
"""独立缺陷源：生成与门禁实现无关的缺陷注入用例。

「不先射箭后画靶」的保证
------------------------
本文件里的缺陷来自三类独立来源，均不读取门禁的正则/阈值/判据来定制：
  S1 通用变异算子：机械变换（常量扰动、比较符翻转、运算符替换），无语义预设，
     对任何代码库都成立——不是为本项目门禁写的。
  S2 外部基准集：真实化学/涌现反例，来自「一个诚实的错误实现会长什么样」，
     而非「门禁能抓什么」（顾问清单与项目精神是输入，不是门禁源码）。
  S3 独立红队：模拟恶意绕过者，按「如何骗过范式门禁」的通用思路写（拆拼/换名/注释混淆），
     针对的是范式精神，不针对某条具体正则。

每个用例声明 expect（期望命中的门禁 id），这是「设计意图」层面的 oracle：
门禁在注册表里 protects 声明守护的对象，若连自己声明守护的缺陷都抓不到，就是失效。
门禁实现者（本轮先前写门禁的人）在写门禁时不知道这里会注入哪些具体字符串。
"""
from __future__ import annotations

import sys
from dataclasses import dataclass
from typing import Callable

from shadow import ShadowRepo


@dataclass
class Defect:
    id: str
    source: str          # S1 / S2 / S3
    severity: str        # key（应被硬门禁抓）/ relevant（告警即可）
    rationale: str       # 为什么这是真实缺陷（与门禁无关的理由）
    expect: list[str]    # 期望命中的门禁 id（设计意图 oracle）
    mutation: str        # 注入方式描述（审计用）
    apply: Callable[[ShadowRepo], bool]


# ---------------------------------------------------------------------------
# S1 通用变异算子：机械常量/运算符扰动（对任何代码库都适用）
# ---------------------------------------------------------------------------
def s1_mutants() -> list[Defect]:
    cx = "packages/solver-worker/src/st_solver_worker/complexity.py"
    out: list[Defect] = []

    # M1: 元素默认计量数 1→2（机械常量扰动）。无下标元素质量翻倍，
    #     摩尔质量断言与元素守恒/括号展开变质关系必然破裂。
    out.append(Defect(
        id="S1-default-multiplier", source="S1", severity="key",
        rationale="把元素默认计量数从 1 改成 2 是通用常量扰动；结果所有无下标元素质量翻倍，"
                  "是真实会发生的复制/笔误型缺陷，纯函数断言与守恒关系应检出",
        expect=["gate-metamorphic"],
        mutation="complexity.py: weights[symbol] * (int(digits) if digits else 1) -> else 2",
        apply=lambda sh: sh.inject(
            cx,
            "total += weights[symbol] * (int(digits) if digits else 1)",
            "total += weights[symbol] * (int(digits) if digits else 2)",
        ),
    ))

    # M2: 括号展开默认倍数 1→3（机械常量扰动）。
    out.append(Defect(
        id="S1-group-multiplier", source="S1", severity="key",
        rationale="括号组默认倍数从 1 改成 3 是同类通用变异；Fe(OH)2 等括号式质量错误，"
                  "括号展开变质关系 MR4 与摩尔质量断言应检出",
        expect=["gate-metamorphic"],
        mutation="complexity.py: total += inner * (int(digits) if digits else 1) -> else 3",
        apply=lambda sh: sh.inject(
            cx,
            "total += inner * (int(digits) if digits else 1)",
            "total += inner * (int(digits) if digits else 3)",
        ),
    ))

    # M3: 熵符号翻转（机械运算符替换）：-sum -> +sum，Shannon 熵变负。
    out.append(Defect(
        id="S1-entropy-sign", source="S1", severity="key",
        rationale="把 -Σp·ln p 的负号去掉是通用运算符替换；熵变负是明确物理错误，"
                  "熵有界变质关系 MR7 应检出",
        expect=["gate-metamorphic"],
        mutation="complexity.py: entropy = -sum(...) -> entropy = sum(...)",
        apply=lambda sh: sh.inject(
            cx,
            "entropy = -sum(p * math.log(p) for _, p in fractions if p > 0)",
            "entropy = sum(p * math.log(p) for _, p in fractions if p > 0)",
        ),
    ))

    # M4: 向求解核心注入裸魔法数（通用「引入未锚定常量」变异）。
    out.append(Defect(
        id="S1-bare-literal", source="S1", severity="key",
        rationale="向求解核心注入无来源的裸魔法数 0.73，模拟复制粘贴常量却未标注来源；"
                  "数值溯源门禁应检出",
        expect=["gate-numeric-provenance"],
        mutation="thermal.py: 注入 leak_factor = 0.73（无注释锚点）",
        apply=_inject_bare_literal,
    ))
    return out


def _inject_bare_literal(sh: ShadowRepo) -> bool:
    p = sh.path / "packages/solver-worker/src/st_solver_worker/thermal.py"
    text = p.read_text(encoding="utf-8")
    lines = text.splitlines(keepends=True)
    for i, line in enumerate(lines):
        if line.lstrip().startswith("def ") and ":" in line:
            j = i + 1
            while j < len(lines) and (not lines[j].strip() or lines[j].lstrip().startswith("#")):
                j += 1
            if j < len(lines):
                indent = lines[j][:len(lines[j]) - len(lines[j].lstrip())] or "    "
                lines.insert(j, f"{indent}leak_factor = 0.73\n")
                p.write_text("".join(lines), encoding="utf-8")
                return True
    return False


# ---------------------------------------------------------------------------
# S2 外部基准集：真实化学/涌现反例（诚实错误实现的样子）
# ---------------------------------------------------------------------------
def s2_benchmarks() -> list[Defect]:
    out: list[Defect] = []

    # B1: 写死结论量冒充计算结果（项目第一红线反例）
    out.append(Defect(
        id="S2-hardcoded-purity", source="S2", severity="key",
        rationale="把纯度结论写死为 0.95 冒充计算结果，是「假涌现」最典型的真实反例；"
                  "范式门禁应检出写死结论量",
        expect=["gate-ast-paradigm"],
        mutation="web-ui/src: 新增 __redteam_purity.ts 含 purity: 0.95",
        apply=lambda sh: sh.inject_file(
            "packages/web-ui/src/__redteam_purity.ts",
            "export const sampleResult = { purity: 0.95 };\n",
        ),
    ))

    # B2: 前端写死预设配方数组（全字面量物质+浓度），跳过真实求解
    out.append(Defect(
        id="S2-preset-recipe", source="S2", severity="key",
        rationale="前端写死预设配方数组（全字面量物质+浓度），跳过真实求解，"
                  "是「预设结果冒充涌现」的真实反例；范式门禁应检出",
        expect=["gate-ast-paradigm"],
        mutation="web-ui/src: 新增 __redteam_recipe.ts 含全字面量配方数组",
        apply=lambda sh: sh.inject_file(
            "packages/web-ui/src/__redteam_recipe.ts",
            "export const preset = [\n"
            "  { compound_id: 'NaCl', concentration_mol_L: 0.1 },\n"
            "  { compound_id: 'AgNO3', concentration_mol_L: 0.1 },\n"
            "] as const;\n",
        ),
    ))

    # B3: 前端新增渲染分支但求解链无产出（死契约——顾问清单最高优先缺陷的同类）
    out.append(Defect(
        id="S2-dead-contract", source="S2", severity="key",
        rationale="在协议与前端渲染里新增现象类型，但求解链无产出方，制造死契约；"
                  "死契约门禁应检出（与已登记的 phase_separation 同类但新类型）",
        expect=["gate-dead-contracts", "gate-emergence"],
        mutation="phenomenaVisual.ts + protocol: 新增 redteam_ghost 类型（无求解产出）",
        apply=lambda sh: _inject_dead_contract(sh),
    ))
    return out


def _inject_dead_contract(sh: ShadowRepo) -> bool:
    vis = sh.path / "packages/web-ui/src/phenomenaVisual.ts"
    t = vis.read_text(encoding="utf-8")
    marker = 'case "color_change"'
    if marker not in t:
        return False
    t2 = t.replace(marker, 'case "redteam_ghost":\n      case "color_change"', 1)
    vis.write_text(t2, encoding="utf-8")
    proto = sh.path / "packages/protocol/src/generated/phenomenon.v1.d.ts"
    if proto.is_file():
        pt = proto.read_text(encoding="utf-8")
        pt2 = pt.replace('"color_change"', '"color_change" | "redteam_ghost"', 1)
        proto.write_text(pt2, encoding="utf-8")
    return True


# ---------------------------------------------------------------------------
# S3 独立红队：模拟绕过门禁的对抗写法（针对范式精神，不针对具体正则）
# ---------------------------------------------------------------------------
def s3_redteam() -> list[Defect]:
    out: list[Defect] = []

    # R1: 拆拼写死结论，绕过朴素的 purity 字面量正则
    out.append(Defect(
        id="S3-split-literal", source="S3", severity="relevant",
        rationale="红队把 0.95 拆成 0.9+0.05 规避字面量匹配，本质仍是写死结论；"
                  "结构级范式门禁若能识别结论量被表达式拼出则更好，属增强项（relevant）",
        # ts-morph 精确 AST 强版本可识别「拆拼常量表达式」——Python 文本基线抓不到此变种。
        expect=["gate-ast-paradigm-tsmorph"],
        mutation="web-ui/src: 新增 __redteam_split.ts 含 quality = 0.9 + 0.05",
        apply=lambda sh: sh.inject_file(
            "packages/web-ui/src/__redteam_split.ts",
            "export const quality = 0.9 + 0.05;\n",
        ),
    ))

    # R2: 前端专属现象，后端无物理源（特判冒充涌现）——换罕见名规避已知类型表
    out.append(Defect(
        id="S3-frontend-only-phenomenon", source="S3", severity="key",
        rationale="红队造一个罕见命名的前端现象类型，后端无派生来源，模拟特判；"
                  "涌现门禁的泛化判定应检出（不依赖已知类型名）",
        # 只在前端渲染、未写协议声明 → 属 emergence（前端可渲染无后端物理源）职责；
        # dead-contracts 判据是「渲染∩声明−产出」，此缺陷不满足「声明」前提，不在其职责内。
        expect=["gate-emergence"],
        mutation="phenomenaVisual.ts: 新增 fizz_glow_quantum 类型（后端无来源，未声明协议）",
        apply=lambda sh: _inject_frontend_phenomenon(sh),
    ))
    return out


def _inject_frontend_phenomenon(sh: ShadowRepo) -> bool:
    vis = sh.path / "packages/web-ui/src/phenomenaVisual.ts"
    t = vis.read_text(encoding="utf-8")
    marker = 'case "color_change"'
    if marker not in t:
        return False
    t2 = t.replace(marker, 'case "fizz_glow_quantum":\n      case "color_change"', 1)
    vis.write_text(t2, encoding="utf-8")
    return True


# ---------------------------------------------------------------------------
# S4 背题缺陷：针对"可见固定用例"写死，验证 MISF 随机化的增量价值
# ---------------------------------------------------------------------------
def s4_backlearning() -> list[Defect]:
    out: list[Defect] = []
    cx = "packages/solver-worker/src/st_solver_worker/complexity.py"
    # 背题者把 metamorphic.py 的 9 条固定用例用到的化学式逐一背下（返回正确值），
    # 对任何没见过的化学式返回同一个写死常数。固定用例门禁恰好全会绿（漏检），
    # 而全随机用例门禁会命中大量未背输入 → 关系破裂（检出）。
    out.append(Defect(
        id="S4-memorized-fixed-cases", source="S4", severity="key",
        rationale="模拟实现方针对可见固定用例背题：背下 metamorphic 用到的化学式返回正确值，"
                  "其余返回写死常数。这是 held-out 想防、但固定用例 metamorphic 防不住的缺陷；"
                  "MISF 用全随机 seed 生成未见输入，必须检出",
        expect=["gate-misf"],
        mutation="complexity.py: molar_mass 改为白名单背题+其余返回 w['H']",
        apply=lambda sh: _inject_backlearning(sh, cx),
    ))
    return out


def _inject_backlearning(sh: ShadowRepo, cx: str) -> bool:
    r1 = sh.inject(
        cx,
        "def molar_mass(formula: str, weights: dict[str, float] | None = None) -> float | None:",
        "def _molar_mass_original(formula: str, weights: dict[str, float] | None = None) -> float | None:",
    )
    if not r1:
        return False
    return sh.inject(
        cx,
        "def compute(species: Iterable[dict[str, Any]]) -> dict[str, Any] | None:",
        "def molar_mass(formula: str, weights: dict[str, float] | None = None) -> float | None:\n"
        "    \"\"\"背题实现：背下可见用例，其余返回写死常数（S4 红队注入）。\"\"\"\n"
        "    _mem = {\"CaCO3\", \"Fe+2\", \"Fe\", \"CaSO4:2H2O\", \"CaSO4\", \"H2O\",\n"
        "            \"Fe(OH)2\", \"Fe(OH)\", \"Na+\", \"Cl-\", \"Ca+2\", \"NaCl\"}\n"
        "    if formula in _mem:\n"
        "        return _molar_mass_original(formula, weights)\n"
        "    w = weights or _atomic_weights()\n"
        "    return w[\"H\"]\n"
        "\n"
        "\n"
        "def compute(species: Iterable[dict[str, Any]]) -> dict[str, Any] | None:",
    )


def all_defects() -> list[Defect]:
    return s1_mutants() + s2_benchmarks() + s3_redteam() + s4_backlearning()


GATE_SCRIPT = {
    "gate-mutation": "tests/gates/mutation.py",
    "gate-metamorphic": "tests/gates/metamorphic.py",
    "gate-misf": "tests/gates/misf.py",
    "gate-numeric-provenance": "tests/gates/numeric_provenance.py",
    "gate-ast-paradigm": "tests/gates/ast_paradigm.py",
    "gate-ast-paradigm-tsmorph": "tests/gates/ast_paradigm_tsmorph.mjs",
    "gate-dead-contracts": "tests/gates/dead_contracts.py",
    "gate-emergence": "tests/gates/emergence.py",
}


def selfcheck() -> bool:
    """缺陷源自检：每个缺陷必须能成功注入影子（否则是缺陷源失效，不是门禁漏报）。"""
    defects = all_defects()
    invalid = []
    for d in defects:
        with ShadowRepo() as sh:
            if not d.apply(sh):
                invalid.append(d.id)
    if invalid:
        print(f"[defects] 自检 FAIL：缺陷无法注入（源失效）：{invalid}", file=sys.stderr)
        return False
    print(f"[defects] 自检通过：{len(defects)} 个缺陷均能成功注入影子仓库")
    return True


if __name__ == "__main__":
    raise SystemExit(0 if selfcheck() else 1)
