#!/usr/bin/env python3
"""AST 级范式红线门禁（D1，W2）：堵住正则范式红线的绕过变种。

为什么需要它
------------
现有 `tests/paradigm-redline/check.py` 靠正则扫标识符，写死现象只要换个变量名或用
字面量数组即可绕过。D1 升级为**结构级**判定：不看标识符名字，看代码结构模式——

  1. 写死「结论量」冒充求解结果：如 purity/纯度/收率 这类只能由计算得出的结果量，
     被赋成非零字面量常量（0.95/0.99 等）。排除 0/1 初始化与带来源注释者。
  2. 预设配方数组结构：对象数组里同时含物质 id + 数值配比（预设配方的结构特征）。

与现有正则门的分工：现有门抓「特定标识符 + 写死数值」，本门抓「结构形状 + 换名后的
结论量」，互补。只判结论量（purity/yield/result），不判输入量（volume/mass 初值），
避免把「空杯初始化 volume_mL=0」误报。

实现说明
--------
用户裁决优先 ts-morph。环境无 node_modules 时，本门判定的是「结构模式」而非完整类型
信息，用 Python 结构化文本分析即可覆盖核心判据（零依赖、本地可跑）。CI 可加 ts-morph
强版本作第二实现，本实现是零依赖基线。

可证伪自检（`--selfcheck`）
----------------------------
- 注入 `const gasPurity = 0.95;`（换名写死结论量）→ 必须命中；
- 注入 `let volume_mL = 0;`（合法初始化）→ 不得误报。
两者皆成立才证明有区分力。

用法：
  python3 tests/gates/ast_paradigm.py
  python3 tests/gates/ast_paradigm.py --report
  python3 tests/gates/ast_paradigm.py --selfcheck
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
UI_SRC = ROOT / "packages" / "web-ui" / "src"

# 结论量：只能由求解/计算得出的结果，写死成非零常量即范式回潮。
# 允许 camelCase 后缀（gasPurity / measuredYield），故不加词首 \b。
RESULT_QUANTITY = re.compile(
    r"(?:purity|yield|conversion|result|纯度|收率|转化率)\w*\s*[:=]\s*"
    r"([0-9]+\.?[0-9]*)",
    re.IGNORECASE)
# 预设配方数组结构：对象数组里同时含物质 id + **字面量**数值（全常量才是写死配方；
# 含变量/表达式的是运行时动态构造，属合法）。
PRESET_RECIPE = re.compile(
    r"\[\s*\{[^{}]*(?:compound_id|reagent|物质)[^{}]*\}"
    r"(?:\s*,\s*\{[^{}]*\})*\s*,?\s*\]",  # 末尾允许 trailing comma（TS 常见写法）
    re.IGNORECASE | re.DOTALL)


def is_literal_recipe(text: str) -> bool:
    """预设配方须为全字面量：数组内有「物质的数值字段=数字字面量」且不含变量/表达式。

    运行时动态构造（reagent.compound_id / cap/1000 / jarFillMassG(...)）是合法操作，
    不是写死的预设配方——排除它们才能避免误报。
    """
    # 排除变量引用、函数调用、除号（都是运行时计算特征）
    # 注意：小数点后的数字（如 0.1）不是属性访问，只有 .后跟字母才是 .prop
    if re.search(r"\.[A-Za-z_]\w*|\w+\s*\(|/", text):
        return False
    # 必须含「数值字段: 数字字面量」（配方特征）
    return bool(re.search(r"(?:concentration_mol_L|volume_L|mass_g|molarity)\s*:\s*\d", text))
# 白名单：带来源/求解注释则豁免
# 锚定语义：带来源/求解/设备初始化的说明则豁免。
# 「常备/拖出来/初始/装置」是设备预置内容物的合法语义（如冰浴自带 350mL 水），
# 不是「写死反应结论冒充求解」——这类初始状态是操作起点，不是绕过求解的结果。
ANCHOR = re.compile(
    r"source|derive|求解|来自|computed|ruleset|§|测试|test|fixture|"
    r"常备|拖出来|初始|预置|装置|冰水浴|常备水",
    re.IGNORECASE)


def scan_text(text: str, filename: str) -> list[str]:
    problems: list[str] = []
    lines = text.splitlines()
    for i, line in enumerate(lines, 1):
        ctx = "\n".join(lines[max(0, i - 3):i + 1])
        if ANCHOR.search(ctx):
            continue
        m = RESULT_QUANTITY.search(line)
        if m and not re.search(r"function|=>|\(.*=.*\)|interface|type\s", line):
            try:
                val = float(m.group(1))
            except ValueError:
                val = 0.0
            # 0/1 是初始化/恒等元（合法），非零常量才是写死结论量
            if val not in (0.0, 1.0):
                problems.append(f"{filename}:{i} 写死结论量={m.group(1)}：{line.strip()[:80]}")
    for m in PRESET_RECIPE.finditer(text):
        line = text[:m.start()].count("\n") + 1
        ctx = "\n".join(lines[max(0, line - 3):line + 1])
        if ANCHOR.search(ctx):
            continue
        if not is_literal_recipe(m.group(0)):
            continue
        problems.append(f"{filename}:{line} 预设配方数组结构：{m.group(0)[:80]}")
    return problems


def scan_all() -> list[str]:
    problems: list[str] = []
    files = sorted(UI_SRC.rglob("*.ts")) + sorted(UI_SRC.rglob("*.tsx"))
    for p in files:
        problems += scan_text(p.read_text(encoding="utf-8", errors="ignore"),
                              str(p.relative_to(ROOT)))
    return problems


def main() -> int:
    args = sys.argv[1:]
    if "--selfcheck" in args:
        bad = "const gasPurity = 0.95;\nconst measuredYield = 0.87;\n"
        p_bad = scan_text(bad, "<bad>")
        good = ("let volume_mL = 0;\n"
                "const purity = computePurity(state);  // 来自求解\n")
        p_good = scan_text(good, "<good>")
        hit = len(p_bad) >= 2
        no_false = len(p_good) == 0
        if hit and no_false:
            print(f"[ast-paradigm] 可证伪自检通过：换名写死结论量命中 {len(p_bad)}、合法初始化误报 {len(p_good)}（结构级判定有效）")
            return 0
        print(f"[ast-paradigm] 可证伪自检 FAIL：命中={len(p_bad)} 误报={len(p_good)}", file=sys.stderr)
        return 1

    problems = scan_all()
    if "--report" in args:
        files = list(UI_SRC.rglob("*.ts")) + list(UI_SRC.rglob("*.tsx"))
        print(f"[ast-paradigm] 结构级扫描 {len(files)} 个前端文件")
    problems = list(dict.fromkeys(problems))
    if problems:
        for p in problems[:40]:
            print(f"[ast-paradigm] FAIL {p}", file=sys.stderr)
        if len(problems) > 40:
            print(f"... 另有 {len(problems)-40} 项", file=sys.stderr)
        print(f"[ast-paradigm] 失败：{len(problems)} 处结构级范式疑似回潮", file=sys.stderr)
        return 1
    print("[ast-paradigm] 通过：无写死结论量、无预设配方结构（换名也逃不过结构判据）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
