#!/usr/bin/env python3
"""门禁注册表（W0 元基建）：每条门禁的「四件套」元数据 + 五维标注 + oracle 层 + 分级。

为什么需要它
------------
现有 55 步 CI 门禁无法回答三个元问题：
  1. 这条门禁属于「约束」还是「适应度函数」？（五维：atomic/holistic、triggered/continual、
     static/dynamic、automated/manual、temporal）
  2. 它靠什么判定源（oracle）？O1 独立对拍 / O2 物理不变量 / O3 语义结构 / O4 感知趋势
  3. 它有没有「可证伪自检」——注入一个已知缺陷后它会不会真的变红？（判断是不是恒真假门禁）

注册表把这些问题变成**机器可读的结构化数据**，于是：
  - `coverage.py` 能生成「红线 × 门禁」覆盖矩阵，一眼看出哪里空白、哪里堆积；
  - `selfcheck.py` 能强制每条关键门禁跑一遍「注入缺陷→必须失败」自检；
  - `docs/arch/gates.md` 的门禁清单可以与之对账，防止文档与实现脱节。

设计原则（对齐 AGENTS.md 与 gates.md）
--------------------------------------
- 纯标准库、纯函数、显式阈值；不依赖 phreeqpython / node_modules，本地与 CI 同构。
- 每条门禁 = 判定逻辑 + 可证伪自检 + 五维标注 + rationale（用户裁决「四件套全采纳」）。
- 分级：key（失败阻塞）/ relevant（追踪，趋势恶化才升级）/ excluded（明确不做+理由）。
- 「从未变红且无自检记录」的门禁标疑似失效（适应度函数治理原则）。

用法：
  python3 tests/gates/registry.py            # 校验注册表自身完整性（结构门禁）
  python3 tests/gates/registry.py --list     # 列出全部门禁
  python3 tests/gates/registry.py --json     # 输出 JSON（供 coverage/selfcheck 消费）
"""
from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

# ---- 合法取值域（写死在注册表，防止元数据漂移）----
ORACLE = {"O1", "O2", "O3", "O4"}
GRADE = {"key", "relevant", "excluded"}
DIM = {
    "scope": {"atomic", "holistic"},
    "trigger": {"triggered", "continual"},
    "nature": {"static", "dynamic"},
    "autonomy": {"automated", "manual"},
    "temporal": {"none", "expiry"},
}
# 五维标注的键顺序（用于校验与展示）
DIM_KEYS = ("scope", "trigger", "nature", "autonomy", "temporal")

# 用户第 4 组裁决：不预设 excluded；任何门禁暂不判死刑。
# 但「明确不做」清单仍需记录理由（gates.md 既有纪律），故保留 grade=excluded 类型而不预填。

# ---------------------------------------------------------------------------
# 门禁注册表。字段说明：
#   id          唯一标识（与 CI step / package.json script 对应）
#   name        中文短名
#   family      族（A 涌现诚实 / B 数值 / C 观感 / D 范式 / E 文档 / F 趋势 / G 元门禁 / H 新增质检 / W0 元基建）
#   wave        实施波次（W0/W1/W2）
#   oracle      O1/O2/O3/O4
#   grade       key/relevant/excluded
#   dims        五维标注
#   rationale   为什么需要这条门禁（正向要求，不含历史修正痕迹）
#   selfcheck   可证伪自检的标识（selfcheck.py 据此调度；None=非关键门禁暂不强制）
#   script      判定逻辑入口（相对仓库根）
#   protects    守护的项目精神维度（供覆盖矩阵聚合）
# ---------------------------------------------------------------------------
GATES: list[dict[str, Any]] = [
    # -------- W0 元基建 --------
    {
        "id": "gate-registry", "name": "门禁元数据完整性", "family": "G", "wave": "W0",
        "oracle": "O3", "grade": "key",
        "dims": {"scope": "atomic", "trigger": "triggered", "nature": "static",
                 "autonomy": "automated", "temporal": "none"},
        "rationale": "门禁体系自身必须先可被审视：每条门禁有四件套元数据才能判断其价值与判定力",
        "selfcheck": "registry_selfcheck", "script": "tests/gates/registry.py",
        "protects": ["元门禁"],
    },
    {
        "id": "gate-coverage", "name": "红线-门禁覆盖矩阵", "family": "F", "wave": "W0",
        "oracle": "O3", "grade": "relevant",
        "dims": {"scope": "holistic", "trigger": "triggered", "nature": "static",
                 "autonomy": "automated", "temporal": "none"},
        "rationale": "覆盖热力图让「哪条精神红线没有门禁、哪处门禁堆积」一眼可见",
        "selfcheck": None, "script": "tests/gates/coverage.py",
        "protects": ["元门禁"],
    },

    # -------- W1 反形式化 --------
    {
        "id": "gate-falsifiability", "name": "可证伪自检强制化", "family": "G", "wave": "W1",
        "oracle": "O3", "grade": "key",
        "dims": {"scope": "atomic", "trigger": "triggered", "nature": "dynamic",
                 "autonomy": "automated", "temporal": "none"},
        "rationale": "从未变红的门禁是冗余或失效的；强制每条关键门禁注入缺陷并证明会失败，直接反形式化",
        "selfcheck": "falsifiability_selfcheck", "script": "tests/gates/selfcheck.py",
        "protects": ["元门禁", "诚实计算"],
    },
    {
        "id": "gate-threshold-guard", "name": "阈值变更监控", "family": "F", "wave": "W1",
        "oracle": "O3", "grade": "key",
        "dims": {"scope": "atomic", "trigger": "triggered", "nature": "static",
                 "autonomy": "automated", "temporal": "none"},
        "rationale": "改阈值/白名单/截图锁/删用例是「为绿而放宽门禁」的隐蔽路径；必须高亮+理由+单独审批",
        "selfcheck": "threshold_guard_selfcheck", "script": "tests/gates/threshold_guard.py",
        "protects": ["元门禁", "诚实计算"],
    },
    {
        "id": "gate-mutation", "name": "突变测试判定力", "family": "B", "wave": "W1",
        "oracle": "O2", "grade": "key",
        "dims": {"scope": "atomic", "trigger": "continual", "nature": "dynamic",
                 "autonomy": "automated", "temporal": "none"},
        "rationale": "100% 行覆盖 + 弱断言会败露；变异分数证明断言是否真的有判定力（反形式化最硬工具）",
        "selfcheck": "mutation_selfcheck", "script": "tests/gates/mutation.py",
        "protects": ["诚实计算", "数值正确"],
    },
    {
        "id": "gate-misf", "name": "MISF 防背题（蜕变不变量+种子化模糊）", "family": "B", "wave": "W1",
        "oracle": "O2", "grade": "key",
        "dims": {"scope": "holistic", "trigger": "triggered", "nature": "dynamic",
                 "autonomy": "automated", "temporal": "none"},
        "rationale": "替代私有 held-out：判定源是不变量关系而非固定答案，用例由全随机 seed 参数化生成并逐条留痕；"
                     "针对具体输入写死/特判无法通过随机重抽，防实现方背题（用户裁决：删除 held-out，改用不变量+模糊）",
        "selfcheck": "misf_selfcheck", "script": "tests/gates/misf.py",
        "protects": ["数值正确", "涌现", "诚实计算"],
    },

    # -------- W2 精神守卫 --------
    {
        "id": "gate-emergence", "name": "涌现/特判分类", "family": "A", "wave": "W2",
        "oracle": "O3", "grade": "key",
        "dims": {"scope": "atomic", "trigger": "triggered", "nature": "static",
                 "autonomy": "automated", "temporal": "none"},
        "rationale": "项目第一红线：现象必须由通用规则涌现，不得为单一现象写特判；用本质结构特征泛化识别",
        "selfcheck": "emergence_selfcheck", "script": "tests/gates/emergence.py",
        "protects": ["涌现", "自由"],
    },
    {
        "id": "gate-numeric-provenance", "name": "数值来源溯源", "family": "A", "wave": "W2",
        "oracle": "O3", "grade": "key",
        "dims": {"scope": "atomic", "trigger": "triggered", "nature": "static",
                 "autonomy": "automated", "temporal": "none"},
        "rationale": "把「不许猜的六个时刻」变成机器判定：参与计算的魔法数必须锚定事实层来源",
        "selfcheck": "provenance_selfcheck", "script": "tests/gates/numeric_provenance.py",
        "protects": ["诚实计算"],
    },
    {
        "id": "gate-metamorphic", "name": "变质关系库", "family": "A", "wave": "W2",
        "oracle": "O2", "grade": "key",
        "dims": {"scope": "atomic", "trigger": "triggered", "nature": "dynamic",
                 "autonomy": "automated", "temporal": "none"},
        "rationale": "用输入变换后的守恒/单调/对称关系绕开 oracle problem，是「难量化」的主破法（9 条核心全绿，MR9 由有效性实验返工补入）",
        "selfcheck": "metamorphic_selfcheck", "script": "tests/gates/metamorphic.py",
        "protects": ["涌现", "诚实计算", "数值正确"],
    },
    {
        "id": "gate-dead-contracts", "name": "死契约配对", "family": "C", "wave": "W2",
        "oracle": "O3", "grade": "key",
        "dims": {"scope": "atomic", "trigger": "triggered", "nature": "static",
                 "autonomy": "automated", "temporal": "none"},
        "rationale": "渲染分支必须有求解产出方，消灭「有画面没真相」（如 phase_separation 断链）",
        "selfcheck": "dead_contracts_selfcheck", "script": "tests/gates/dead_contracts.py",
        "protects": ["涌现", "诚实计算"],
    },
    {
        "id": "gate-ast-paradigm", "name": "AST 级范式红线", "family": "D", "wave": "W2",
        "oracle": "O3", "grade": "relevant",
        "dims": {"scope": "atomic", "trigger": "triggered", "nature": "static",
                 "autonomy": "automated", "temporal": "none"},
        "rationale": "现有正则范式红线易绕过；升级为结构级扫描，堵住「换变量名写死」的变种",
        "selfcheck": "ast_paradigm_selfcheck", "script": "tests/gates/ast_paradigm.py",
        "protects": ["自由", "涌现"],
    },
    {
        "id": "gate-semantic-contradiction", "name": "语义矛盾候选清单", "family": "E", "wave": "W2",
        "oracle": "O3", "grade": "relevant",
        "dims": {"scope": "holistic", "trigger": "triggered", "nature": "static",
                 "autonomy": "manual", "temporal": "none"},
        "rationale": "doc-hygiene 只做字面级；输出候选矛盾清单供独立 agent 在仓库外复核（用户裁决：不入仓 LLM）",
        "selfcheck": None, "script": "tests/gates/semantic_contradiction.py",
        "protects": ["诚实计算"],
    },

    # -------- 有效性实验（非 CI 门禁，独立阶段）--------
    {
        "id": "gate-effectiveness", "name": "非针对性有效性实验", "family": "G", "wave": "W2",
        "oracle": "O2", "grade": "relevant",
        "dims": {"scope": "holistic", "trigger": "continual", "nature": "dynamic",
                 "autonomy": "automated", "temporal": "none"},
        "rationale": "用独立缺陷源（变异算子+外部基准+红队盲测）验证门禁系统整体判定力，不先射箭后画靶",
        "selfcheck": "effectiveness_selfcheck", "script": "tests/gates/experiment/run.py",
        "protects": ["元门禁"],
    },
    # -------- W3 观感门禁（无人值守）--------
    {
        "id": "gate-visual-perception", "name": "观感感知指纹门禁", "family": "C", "wave": "W3",
        "oracle": "O4", "grade": "key",
        "dims": {"scope": "holistic", "trigger": "triggered", "nature": "dynamic",
                 "autonomy": "automated", "temporal": "none"},
        "rationale": "感知指纹台账+灰区自动判定：色相直方图补 SSIM 颜色盲点，自标定阈值区分无害抖动与真实回归，零人工零误报优先",
        "selfcheck": "visual_gate_selfcheck", "script": "tests/gates/visual_gate.py",
        "protects": ["观感"],
    },
    # -------- W1 AST 精确强版本（ts-morph，补 Python 文本基线之盲）--------
    {
        "id": "gate-ast-paradigm-tsmorph", "name": "范式红线 AST 精确检测（ts-morph）", "family": "D", "wave": "W1",
        "oracle": "O3", "grade": "relevant",
        "dims": {"scope": "atomic", "trigger": "triggered", "nature": "static",
                 "autonomy": "automated", "temporal": "none"},
        "rationale": "真实 TypeScript AST 识别拆拼常量表达式（quality=0.9+0.05）写死结论量，补 Python 文本基线盲点；需 node_modules，走周期任务",
        "selfcheck": "ast_paradigm_tsmorph_selfcheck", "script": "tests/gates/ast_paradigm_tsmorph.mjs",
        "protects": ["涌现", "诚实计算"],
    },
    # -------- 018 液-液通用物理 / 滤饼排液（P2-7 注册）--------
    {
        "id": "gate-immiscible-physics", "name": "液-液分层与乳化通用物理", "family": "B", "wave": "W2",
        "oracle": "O2", "grade": "key",
        "dims": {"scope": "atomic", "trigger": "triggered", "nature": "dynamic",
                 "autonomy": "automated", "temporal": "none"},
        "rationale": "分层/乳化恢复必须由密度、折射率、表面张力、搅拌功率等通用物性公式派生（非石蜡油特判）；"
                     "含 log 归一/Stokes 域/恢复时间单调/换液体对仍成立等可失败断言",
        "selfcheck": "immiscible_selfcheck", "script": "tests/immiscible/test.py",
        "protects": ["涌现", "数值正确", "诚实计算"],
    },
    {
        "id": "gate-cake-physics", "name": "滤饼厚度与排液持液物理", "family": "B", "wave": "W2",
        "oracle": "O2", "grade": "key",
        "dims": {"scope": "atomic", "trigger": "triggered", "nature": "dynamic",
                 "autonomy": "automated", "temporal": "none"},
        "rationale": "滤饼厚度由质量/堆密度/锥面面积派生，持液由达西排液特征时间与厚度相关因子给出（非三档拍脑袋）；"
                     "门禁以 tsx 跑与前端同源的 TS 实现，断言可失败",
        "selfcheck": "cake_physics_selfcheck", "script": "tests/gates/cake_physics_gate.py",
        "protects": ["数值正确", "诚实计算", "观感"],
    },
    # -------- 019 通用热浴 / 干燥 / 分解物理（P2-7 注册）--------
    # REASON: 019 新增 A/B/C 通用物理门禁，含双缺陷可证伪自检；不修改既有门禁阈值或白名单。
    {
        "id": "gate-thermal-bath", "name": "通用热浴耦合、干燥与分解物理", "family": "B", "wave": "W2",
        "oracle": "O2", "grade": "key",
        "dims": {"scope": "atomic", "trigger": "triggered", "nature": "dynamic",
                 "autonomy": "automated", "temporal": "none"},
        "rationale": "浴—容器换热系数由 Nu(Ra,Pr) 与物性派生，干燥失水由蒸气压传质通量驱动、恒重由连续称量差涌现，"
                     "热分解由平衡分解压与 Arrhenius 动力学共驱且产气反作用于顶空分压；门禁以 tsx 跑与前端同源的 TS 实现，"
                     "含换物性蜕变、守恒与自抑制等可失败断言",
        "selfcheck": "thermal_bath_selfcheck", "script": "tests/gates/thermal_bath_gate.py",
        "protects": ["涌现", "数值正确", "诚实计算"],
    },
    # REASON: 019 返工新增台面级集成门禁（P2-2），覆盖 lab.ts 状态机、关系派生、
    # 交互锚点与浮标择优等纯函数门禁盲区；含三处缺陷注入自检，不改既有阈值。
    {
        "id": "gate-thermal019-integration", "name": "019 台面级状态机与交互闭环", "family": "B", "wave": "W2",
        "oracle": "O2", "grade": "key",
        "dims": {"scope": "holistic", "trigger": "triggered", "nature": "dynamic",
                 "autonomy": "automated", "temporal": "none"},
        "rationale": "把纯函数物理接入真实台面状态机：空容器坐浴升温、通电不锁拖拽、沸腾汽化失水、"
                     "功率同源、grabOffset 起拖补偿、关系派生清理、热坩埚热震、浮标择优、水合物稳定性与"
                     "干燥器湿气账；以 tsx 驱动与前端同源的 useLab 状态机，含三处缺陷可证伪自检",
        "selfcheck": "thermal019_integration_selfcheck",
        "script": "tests/gates/thermal019_integration_gate.py",
        "protects": ["涌现", "自由", "诚实计算", "数值正确"],
    },
]


def validate() -> list[str]:
    """校验注册表结构完整性；返回问题清单（空=通过）。"""
    problems: list[str] = []
    seen: set[str] = set()
    for g in GATES:
        gid = g.get("id", "")
        if not gid:
            problems.append("存在无 id 的门禁条目")
            continue
        if gid in seen:
            problems.append(f"门禁 id 重复：{gid}")
        seen.add(gid)
        # 四件套
        for field in ("name", "family", "wave", "oracle", "grade", "dims", "rationale", "script"):
            if not g.get(field):
                problems.append(f"{gid} 缺字段 {field}")
        if g.get("oracle") not in ORACLE:
            problems.append(f"{gid} oracle 非法：{g.get('oracle')}")
        if g.get("grade") not in GRADE:
            problems.append(f"{gid} grade 非法：{g.get('grade')}")
        dims = g.get("dims") or {}
        for k in DIM_KEYS:
            if k not in dims:
                problems.append(f"{gid} 缺五维 {k}")
            elif dims[k] not in DIM[k]:
                problems.append(f"{gid} 五维 {k} 取值非法：{dims[k]}")
        # key 门禁必须有可证伪自检（用户裁决：关键门禁优先强制）
        if g.get("grade") == "key" and not g.get("selfcheck"):
            problems.append(f"{gid} 是 key 门禁但无可证伪自检标识")
        # protects 非空
        if not g.get("protects"):
            problems.append(f"{gid} 未声明守护的精神维度（protects）")
    return problems


def by_id(gid: str) -> dict[str, Any] | None:
    return next((g for g in GATES if g["id"] == gid), None)


def key_gates() -> list[dict[str, Any]]:
    return [g for g in GATES if g["grade"] == "key"]


def main() -> int:
    args = sys.argv[1:]
    if "--json" in args:
        print(json.dumps({"gates": GATES}, ensure_ascii=False, indent=2))
        return 0
    if "--list" in args:
        for g in GATES:
            dims = "/".join(str(g["dims"][k]) for k in DIM_KEYS)
            print(f"[{g['wave']}] {g['id']:<28} {g['grade']:<9} {g['oracle']} {dims}  {g['name']}")
        return 0
    problems = validate()
    if problems:
        for p in problems:
            print(f"[registry] FAIL {p}", file=sys.stderr)
        print(f"[registry] 失败 {len(problems)} 项", file=sys.stderr)
        return 1
    key_n = len(key_gates())
    print(f"[registry] 通过：{len(GATES)} 条门禁元数据完整，key={key_n} relevant={sum(1 for g in GATES if g['grade']=='relevant')} "
          f"excluded={sum(1 for g in GATES if g['grade']=='excluded')}；key 门禁均带可证伪自检标识")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
