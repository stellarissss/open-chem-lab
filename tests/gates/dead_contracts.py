#!/usr/bin/env python3
"""死契约配对门禁（C4，W2）：消灭「有画面没真相」。

为什么需要它
------------
顾问清单点名的最高优先缺陷：`phase_separation` 在协议 schema 登记、前端有渲染分支，
但全库无求解规则产出——画布上能画，求解却永远不会产生这个现象。这类「死契约」在
最显眼处断链：玩家看到效果，却不是真实计算的结果，直接违背「诚实计算」红线。

判定方法（静态配对）
--------------------
1. 从前端 `phenomenaVisual.ts` 的 transformVisual 提取所有可渲染的 phenomenon 类型。
2. 从协议 `phenomenon.v1.d.ts` 提取所有声明的类型。
3. 从求解链（solver.py / thermal.py / phenomena.py / benchSolids.ts）提取所有
   **实际产出**的现象类型（`type` 字段或求解出口字段）。
4. 对每个「可渲染 + 已声明」的类型，必须有产出方；否则 = 死契约 → 红。

这是「渲染分支 ↔ 求解产出方」的配对检查，与 A1（物理源存在性）判据不同：
A1 判「是否有从状态计算的来源」，C4 判「是否有能产出该类型的出口」。

豁免：明确标注 presentation-only 的类型（纯表现层、不伪装成求解结果）可登记豁免，
但必须给出理由——延续项目「excluded 要写理由」纪律。

可证伪自检（`--selfcheck`）：注入一个虚构渲染类型 + 虚构产出，验证配对逻辑判定正确。

用法：
  python3 tests/gates/dead_contracts.py
  python3 tests/gates/dead_contracts.py --report
  python3 tests/gates/dead_contracts.py --selfcheck
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
VISUAL_TS = ROOT / "packages" / "web-ui" / "src" / "phenomenaVisual.ts"
PROTOCOL = ROOT / "packages" / "protocol" / "src" / "generated" / "phenomenon.v1.d.ts"
SOLVER_FILES = [
    ROOT / "packages" / "solver-worker" / "src" / "st_solver_worker" / "phenomena.py",
    ROOT / "packages" / "solver-worker" / "src" / "st_solver_worker" / "solver.py",
    ROOT / "packages" / "solver-worker" / "src" / "st_solver_worker" / "thermal.py",
    ROOT / "packages" / "web-ui" / "src" / "benchSolids.ts",
]
# 明确标注为「已知断链、当前玩法未启用」的类型（结构化登记：理由 + 绑定的实现 spec + 解除条件）。
# 登记不等于放过：它把死契约从「隐藏」变成「显式待办」，延续 excluded 要写理由的纪律。
# 防永久挂账：登记绑定 spec 的「未交付态」——一旦 spec 状态不再含这些词（视为已交付），
# 而求解产出方仍未出现，登记自动失效 → 门禁变红，逼迫接上产出或显式改登记。
DEAD_CONTRACT_ACK: dict[str, dict[str, object]] = {
    "phase_separation": {
        "reason": (
            "顾问清单 2026-12-16 点名的遗留死契约：协议登记+前端有渲染分支，全库无求解产出。"
            "当前 M3 玩法未启用液-液分相；spec-018 已规划真实最小源（液体石蜡/水按密度分层，"
            "倾倒上层先出，判据 D-017-06），属排队待实现而非废弃，故暂登记为待办。"
        ),
        "spec": "docs/specs/spec-018-滤饼两态与液液分层.md",
        "pending_markers": ["未开工", "粗稿", "排队", "待复核", "待启动"],
        "resolved_when": "求解链产出 phase_separation 事件后登记自动失效（render∩declared−produced 为空）",
    },
}


def ack_text(t: str) -> str:
    """登记的可读展示（兼容旧调用）。"""
    a = DEAD_CONTRACT_ACK[t]
    return str(a.get("reason", "")) + " 解除：" + str(a.get("resolved_when", ""))


def stale_acknowledgements(produced: set[str]) -> list[str]:
    """登记时效检查：绑定的 spec 若不再处于未交付态，而产出方仍未出现 → 登记失效。

    防止「永久挂账」：spec 明明交付了，死契约却仍靠登记豁免不被发现。
    """
    stale: list[str] = []
    for t, a in DEAD_CONTRACT_ACK.items():
        if t in produced:
            continue  # 产出方已出现，登记本就自动失效，无需判 stale
        spec = ROOT / str(a.get("spec", ""))
        if not spec.is_file():
            stale.append(f"「{t}」登记失效：绑定的 spec 不存在（{spec.name}），须改登记或补产出")
            continue
        text = spec.read_text(encoding="utf-8")
        markers = [str(m) for m in a.get("pending_markers", [])]
        # 登记者声明的「未交付态关键词」全部消失 → 视为已交付，登记必须失效。
        # 不依赖具体交付词（各 spec 措辞不一），只看登记时约定的未交付态是否还在。
        still_pending = any(m in text for m in markers)
        if not still_pending:
            stale.append(f"「{t}」登记失效：绑定的 spec 已不含未交付态标记（{markers}），"
                         f"但求解链仍无产出方，须接上产出或改登记")
    return stale


def unacknowledged(problems: list[str]) -> list[str]:
    """过滤掉已显式登记的断链（已登记=已暴露为待办，不再让门禁恒红）。"""
    out = []
    for p in problems:
        if any(f"「{t}」" in p for t in DEAD_CONTRACT_ACK):
            continue
        out.append(p)
    return out


def renderable_types() -> set[str]:
    text = VISUAL_TS.read_text(encoding="utf-8")
    start = text.find("function transformVisual")
    sw = text.find("switch (type)", start)
    if start < 0 or sw < 0:
        return set()
    end = text.find("default:", sw)
    block = text[sw:end if end > 0 else len(text)]
    return set(re.findall(r'case\s+"([a-z_]+)"', block))


def declared_types() -> set[str]:
    text = PROTOCOL.read_text(encoding="utf-8")
    # 联合类型：| "type" 形式
    return set(re.findall(r'\|\s*"([a-z_]+)"', text))


def produced_types() -> set[str]:
    produced: set[str] = set()
    for path in SOLVER_FILES:
        if not path.is_file():
            continue
        text = path.read_text(encoding="utf-8")
        # directive 产出：type: "xxx"
        for t in re.findall(r'["\']type["\']\s*:\s*["\']([a-z_]+)["\']', text):
            produced.add(t)
        # 求解出口字段（现象的物理源）
        for t in ("color_change", "liquid_change", "precipitate", "crystallization",
                  "gas_bubble", "temperature_change", "splash", "indicator"):
            if t in text:
                produced.add(t)
    return produced


def analyze(extra_render: set[str] | None = None,
            extra_produced: set[str] | None = None) -> list[str]:
    render = renderable_types() | (extra_render or set())
    declared = declared_types()
    produced = produced_types() | (extra_produced or set())
    problems: list[str] = []
    # 渲染 ∩ 声明 的类型必须有产出方
    for t in sorted(render & declared):
        if t in produced:
            continue
        if t in DEAD_CONTRACT_ACK:
            problems.append(f"已知断链「{t}」（已登记为待办）：{ack_text(t)}")
            continue
        problems.append(
            f"死契约「{t}」：协议已声明 + 前端有渲染分支，但求解链无产出方"
            f"（新断链，须补求解产出或登记理由）")
    return problems


def main() -> int:
    args = sys.argv[1:]
    if "--selfcheck" in args:
        # 注入一个「协议已声明 + 前端渲染，但未登记、无产出」的虚构类型 → 必须判为新断链红
        render, declared, produced = renderable_types(), declared_types(), produced_types()
        # 选一个已声明但当前前端未渲染、求解未产出的类型，注入到渲染集
        candidates = declared - produced - render - set(DEAD_CONTRACT_ACK)
        victim = sorted(candidates)[0] if candidates else "phantom_effect"
        p_injected = analyze(extra_render={victim})
        new_dead = [p for p in p_injected if "新断链" in p and f"「{victim}」" in p]
        # 时效检查的判定力：注入一个「已交付 spec」的假登记，必须判 stale
        fake_ack = {"__stale_probe__": {"spec": "docs/specs/spec-018-滤饼两态与液液分层.md",
                                        "pending_markers": ["绝不存在的未交付词"]}}
        saved = dict(DEAD_CONTRACT_ACK)
        DEAD_CONTRACT_ACK.update(fake_ack)
        stale_probe = stale_acknowledgements(produced)
        DEAD_CONTRACT_ACK.clear()
        DEAD_CONTRACT_ACK.update(saved)
        stale_ok = any("__stale_probe__" in s for s in stale_probe)
        if new_dead and stale_ok:
            print(f"[dead-contracts] 可证伪自检通过：注入未登记渲染类型「{victim}」判新断链 + "
                  f"注入已交付 spec 的假登记判 stale（配对+时效双判定力）")
            return 0
        print(f"[dead-contracts] 可证伪自检 FAIL：new_dead={bool(new_dead)} stale_ok={stale_ok}", file=sys.stderr)
        return 1

    problems = analyze()
    # 登记时效检查：已交付 spec 的断链不得继续靠登记豁免
    stale = stale_acknowledgements(produced_types())
    if "--report" in args:
        print(f"[dead-contracts] 渲染={sorted(renderable_types())}")
        print(f"[dead-contracts] 声明={sorted(declared_types())}")
        print(f"[dead-contracts] 产出={sorted(produced_types())}")
    hard = [p for p in problems if "新断链" in p or "死契约「" in p]
    known = [p for p in problems if "已知断链" in p]
    for p in known:
        print(f"[dead-contracts] 待办（已登记，不阻塞）：{p}")
    if stale:
        for p in stale:
            print(f"[dead-contracts] FAIL {p}", file=sys.stderr)
    if hard or stale:
        print(f"[dead-contracts] 失败：{len(hard)} 个未登记死契约 + {len(stale)} 个失效登记", file=sys.stderr)
        return 1
    print(f"[dead-contracts] 通过：无未登记死契约；已登记待办 {len(known)} 项（显式暴露，绑定 spec 且未交付）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
