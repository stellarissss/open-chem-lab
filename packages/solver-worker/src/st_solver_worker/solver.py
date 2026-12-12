"""中和体系求解内核（spec-003）。

职责：把「物质组合 + 条件」经 phreeqpython 主引擎（权威源 .dat 快照）求解为
st.solution_speciation.v1 契约输出。活度域口径统一（01 第五节 5.2）：

- pH 取 phreeqpython 的活度 pH（s.pH，Davies/延展 Debye–Hückel），非理想浓度解。
- 权威源 .dat 快照是唯一数值真理源；化学计量只从物化 ruleset 读取，不硬编码。
- 输出三态出口 outcome（01 科学边界）：
    solved              覆盖范围内给出定量解
    no_significant_change  条件不在事实层覆盖范围（合法结论）
    degraded            数值不收敛或活度模型超适用域（I >= 0.5），附 confidence
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import re
import threading
from pathlib import Path
from typing import Any

from phreeqpython import PhreeqPython
import phreeqpython as _phreeqpython_pkg

from . import complexity, constants, kinetics

# 单位换算：输入浓度 mol/L → phreeqpython add_solution_simple 的 mmol（默认水 1L）
_MMOL_PER_MOL_L = 1000.0
# 活度模型适用域上限（D-003-06：稀区 Davies，浓区 pitzer）
_ACTIVITY_I_LIMIT = 0.5
# 相名进 PHREEQC 输入前的白名单校验：相名来自事实层卡（不是用户输入），
# 但仍不允许换行/引号等能改变输入结构的字符——把「数据」当「代码」注入是另一类错误。
_PHASE_NAME_RE = re.compile(r"^[A-Za-z0-9()_:+\-. ]{1,60}$")

# 元素计量不再在代码里维护（014）：每个 compound 卡带 properties.element_composition，
# 求解器只从物化 ruleset 读取。曾经的 `_ELEMENTS_OF` 硬编码表是「化学事实埋进代码」，
# 与 arch/entities.md「计量从事实层读取」相悖，也让新物质必须改代码才能进求解。
#
# 物种白名单同理（015 批次 G 修正）：原来是 30 个写死的名字，新增 MnO4-/Ni+2/PbI2 等
# 物种后面板与颜色全都看不到——「加物质必须改代码」正是本切片要消灭的东西。
# 现在按**本次输入涉及的元素的化学式匹配**决定保留哪些物种；只有名字不是化学式的
# 有机伪物种（Acetate/HAc）仍需显式登记，水永远排除（溶剂，不是溶质）。
_SPECIES_EXTRA = {"Acetate", "HAc"}
_SPECIES_ALWAYS = {"H+", "OH-"}
_SPECIES_NEVER = {"H2O", "H2", "O2", "N2"}  # 溶剂与溶解气体不是「溶质物种」，面板不铺
_SPECIES_ELEMS_CACHE: dict[str, frozenset[str] | None] = {}


def _species_elements(name: str) -> frozenset[str] | None:
    """从 PHREEQC 物种名取元素集合（`Fe2(OH)2+4` → {Fe,O,H}）；不是化学式就返回 None。

    只做「这是不是一个能解析的化学式」的判断，不做计量推断；电荷后缀（`+`/`-2`）先剥掉。
    """
    cached = _SPECIES_ELEMS_CACHE.get(name)
    if cached is not None or name in _SPECIES_ELEMS_CACHE:
        return cached
    body = re.sub(r"[+-]\d*$", "", name)
    if not re.fullmatch(r"(?:[A-Z][a-z]?|\(|\)|\d+)+", body):
        _SPECIES_ELEMS_CACHE[name] = None
        return None
    stack: list[dict[str, int]] = [{}]
    i = 0
    while i < len(body):
        ch = body[i]
        if ch == "(":
            stack.append({})
            i += 1
        elif ch == ")":
            group = stack.pop()
            i += 1
            m = re.match(r"\d+", body[i:])
            mult = int(m.group(0)) if m else 1
            i += len(m.group(0)) if m else 0
            for el, n in group.items():
                stack[-1][el] = stack[-1].get(el, 0) + n * mult
        else:
            m = re.match(r"[A-Z][a-z]?", body[i:])
            assert m is not None
            el = m.group(0)
            i += len(el)
            m2 = re.match(r"\d+", body[i:])
            n = int(m2.group(0)) if m2 else 1
            i += len(m2.group(0)) if m2 else 0
            stack[-1][el] = stack[-1].get(el, 0) + n
    out = frozenset(stack[0])
    _SPECIES_ELEMS_CACHE[name] = out
    return out


def _keep_species(name: str, elements: set[str] | None) -> bool:
    if name in _SPECIES_NEVER:
        return False
    if name in _SPECIES_ALWAYS or name in _SPECIES_EXTRA:
        return True
    if elements is None:  # 老调用路径：退回「只给主量物种」，不让面板被络合物淹没
        return False
    els = _species_elements(name)
    return bool(els) and bool(els & elements)
# 强酸/强碱的「净质子计量」：一分子该物质在完全解离时净给出的 H+ / OH- 数。
# 不用元素反推（否则 NaCl 会同时命中 Na 与 Cl，被误判成强酸强碱对而凭空放热）。
_STRONG_ACID_H = {"hcl": 1.0, "hno3": 1.0}
_STRONG_BASE_OH = {"naoh": 1.0, "koh": 1.0}
# 指示剂 compound_id：痕量探针，不参与平衡求解（权威源 .dat 未定义其平衡），
# 只记录到 indicators 供现象派生；倒什么看什么，且不以伪元素破坏求解收敛。
_INDICATOR_IDS = {"methyl_orange", "phenolphthalein"}
# 溶剂 compound_id：水是溶剂（化学计量基准 1kg 水本身），不贡献溶质元素，
# 但贡献体积参与归一——加水稀释时溶质浓度被正确稀释。水作为特例走纯水温度路径。
_SOLVENT_IDS = {"water"}
# 氧化态键的形状：`Fe(3)` / `S(6)` / `N(+5)` 或裸元素 `Na`。
# 解析基线库的 SOLUTION_MASTER_SPECIES 后，凡是有多个价态的**元素**都必须显式带价态——
# 否则「总铁/总硫由求解器按 pe 分配」这道口子会重新打开（D-015-06）。
_ELEMENT_KEY_RE = re.compile(r"^([A-Z][a-z]?)(?:\(([^)]+)\))?$")
_MASTER_CACHE: dict[str, dict[str, set[str]]] = {}


def _repo_root() -> Path:
    # 容器部署时仓库根为 /app（Dockerfile 把 content/ 与 src/ 平级放置），
    # 本地开发时从 src/st_solver_worker/solver.py 上溯四层到仓库根。
    override = os.environ.get("ST_REPO_ROOT")
    if override:
        return Path(override).resolve()
    return Path(__file__).resolve().parents[4]


def load_ruleset(root: Path | None = None) -> dict[str, Any]:
    root = root or _repo_root()
    path = root / "content" / "materialized" / "ruleset.json"
    return json.loads(path.read_text(encoding="utf-8"))


def _database_dir(root: Path | None = None) -> Path:
    """权威源 .dat 快照目录（ai-crosscheck neutralization）。"""
    root = root or _repo_root()
    return (root / "content" / "ai-crosscheck" / "neutralization").resolve()


_BASELINE_NAME = "minteq.dat.snapshot"
_DB_INFO_CACHE: dict[str, dict[str, Any]] = {}


def database_info(root: Path | None = None) -> dict[str, Any]:
    """本次求解实际使用的热力学库（014：基线 + 扩展层合并产物）。

    优先级：`content/db/materialized/manifest.json` 指向的合并库（存在时）→ 只读基线。
    返回的 `db_ver` 进求解缓存键：改了 overlay 却没换 db_ver，会命中旧缓存，
    表现为「卡改了、结果不变」——那是比报错更难查的静默错误。
    """
    root = root or _repo_root()
    key = str(root)
    cached = _DB_INFO_CACHE.get(key)
    if cached:
        return cached
    baseline_dir = _database_dir(root)
    info: dict[str, Any] = {
        "name": _BASELINE_NAME,
        "directory": baseline_dir,
        "baseline": _BASELINE_NAME,
        "overlay_version": None,
        "db_ver": "baseline",
        "sha256": None,
    }
    manifest_path = root / "content" / "db" / "materialized" / "manifest.json"
    if manifest_path.exists():
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            rec = (manifest.get("databases") or {}).get(_BASELINE_NAME)
            if rec:
                out_path = root / rec["output"]
                if out_path.exists():
                    info = {
                        "name": out_path.name,
                        "directory": out_path.parent,
                        "baseline": _BASELINE_NAME,
                        "overlay_version": rec.get("overlay_version"),
                        "db_ver": rec.get("db_ver") or "baseline",
                        "sha256": rec.get("output_sha256"),
                    }
        except (OSError, ValueError, KeyError):
            # manifest 坏了不等于「没有扩展」——退回基线是诚实降级，但要能被看见（出口 sha 为 null）
            pass
    _DB_INFO_CACHE[key] = info
    return info


def _database_name() -> str:
    """兼容旧调用点：当前运行库名（合并库或基线）。"""
    return str(database_info()["name"])


def _pitzer_dir() -> Path:
    """pitzer.dat 随 phreeqpython 分发（零新增依赖），用于高离子强度区。"""
    return Path(_phreeqpython_pkg.__file__).resolve().parent / "database"


# PHREEQC 实例进程内复用 + 串行访问。
#
# 早期每次 solve 都新建 PhreeqPython：每个实例都要重新加载 minteq.dat（≈3 MB 常驻，
# 且内部 IPhreeqc 对象的释放滞后）。加热 tick 每秒一次，四分钟就是 ~270 次调用；
# 实测 200 次调用常驻内存 49 MB → 673 MB，随后进程被 OOM 杀掉——表现为「烧着烧着
# 整个实验室失联」。VIPhreeqc 本身可复用，每次求解前清掉上一轮 SOLUTION 即可。
_ENGINES: dict[tuple[str, str], PhreeqPython] = {}
_ENGINE_LOCK = threading.RLock()


def make_phreeq(root: Path | None = None, database: str | None = None,
                database_dir: Path | None = None) -> PhreeqPython:
    if database is None and database_dir is None:
        info = database_info(root)
        name, directory = str(info["name"]), Path(info["directory"])
    else:
        name = database or _database_name()
        directory = database_dir or _database_dir(root)
    key = (name, str(directory))
    with _ENGINE_LOCK:
        pp = _ENGINES.get(key)
        if pp is None:
            pp = PhreeqPython(database=key[0], database_directory=Path(key[1]))
            _ENGINES[key] = pp
        return pp


def _reset_engine(pp: PhreeqPython) -> None:
    """清空上一轮求解状态（SOLUTION/EQUILIBRIUM 等），防止溶液对象无限累积。"""
    try:
        pp.ip.run_string("DELETE; -all")
    except Exception:  # 旧状态清不掉不影响本次求解
        pass


class SolutionSnapshot:
    """求解读数快照（与 phreeqpython Solution 同形接口的只读切片）。

    为什么必须快照：phreeqpython 的 Solution 是「活引用」——只持有实例 + 溶液编号，
    pH / I / molality / species 全是 property，每次访问都回 IPhreeqc 的**当前**状态现读。
    而本模块为省内存复用同一 PhreeqPython 实例（见 _ENGINES），且每次清场后编号又从 1
    开始，于是第二次求解会覆写同一编号的读数：先拿到的 Solution 会「跟着变」。
    实测 1°C 与 99°C 两次调用返回的对象 .pH 同为 6.0265，纯水温度依赖断言假失败。
    故求解结束（锁内、状态还是本次的）立刻把读数固化下来，把活引用挡在求解内核里。
    """

    __slots__ = ("pH", "I", "density", "species", "_molality", "_activity")

    def __init__(self, ph: float, ionic: float, species: list[str],
                 molality: dict[str, float], activity: dict[str, float],
                 density: float = 1.0) -> None:
        self.pH = ph
        self.I = ionic
        self.density = density
        self.species = species
        self._molality = molality
        self._activity = activity

    def molality(self, species: str) -> float:
        return self._molality.get(species, 0.0)

    def activity(self, species: str) -> float:
        return self._activity.get(species, 0.0)


def _snapshot(solution: Any) -> SolutionSnapshot:
    names = list(solution.species)
    return SolutionSnapshot(
        ph=float(solution.pH),
        ionic=float(solution.I),
        species=names,
        # molality 默认单位是 mmol/kgw（下游按此换算成 mol/L）；
        # activity 是**无量纲**量，phreeqpython 默认会乘 1000 当成「mmol」返回，
        # 直接把 0.0133 当活度会让 Ksp 校验差三个数量级——必须显式取原值。
        molality={sp: float(solution.molality(sp)) for sp in names},
        activity={sp: float(solution.activity(sp, units="mol")) for sp in names},
        density=float(solution.density),
    )


def _zero_fill_valences(totals: dict[str, float],
                        groups: dict[str, set[str]] | None) -> list[str]:
    """给多价态元素补齐「其它价态 = 0」的输入行，关闭隐式 pe 分配。

    为什么必须补：PHREEQC 只收到 `Fe(3) x` 时，仍会用默认 pe 在 Fe(II)/Fe(III) 之间
    分配一点平衡量（实测 Fe+2 ≈ 1.5e-7 mol/L）。那不是数据给的价态，是求解器按 pe
    猜的。而**同一元素有多个价态显式输入**时，PHREEQC 明确按输入分别求解、不做 redox
    平衡（实测 `Fe(2) 0 + Fe(3) 10` → Fe+2 精确为 0，其余读数逐位不变）。
    所以「补 0」不是加物质，是把「该价态为零」这句话显式说出来。

    只补 master species 里真实存在的价态别名；裸名（`Fe` 本身）不补——它是库的
    默认入口，补它等于重复给总量。库解析不出来（groups 为空）时不补，退化为旧行为。
    """
    if not groups:
        return []
    present: dict[str, set[str]] = {}
    for key in totals:
        m = _ELEMENT_KEY_RE.match(str(key))
        if not m:
            continue
        present.setdefault(m.group(1), set()).add((m.group(2) or "").replace("+", ""))
    lines: list[str] = []
    for elem, vals in present.items():
        aliases = groups.get(elem)
        if not aliases or len(aliases) <= 1:
            continue
        for alias in sorted(aliases):
            if not alias:
                continue
            norm = alias.replace("+", "")
            if norm in vals:
                continue
            # 同一元素只补「尚未给出的价态」，否则同一物种会被写两次、
            # 后一行 0 覆盖前一行总量（实测会把整杯铁算没，A_max 直接归零）。
            lines.append(f"{elem}({alias}) 0")
    return lines


def _phreeqc_input(totals: dict[str, float], temp_C: float,
                   phases: list[tuple[str, float]] | None = None,
                   valences: dict[str, set[str]] | None = None,
                   ph0: float = 7.0) -> str:
    """一组元素总量 → PHREEQC 输入。

    写法取 SOLUTION 而非 REACTION（phreeqpython 的 add_solution_simple 走 REACTION）：
    REACTION 的操作数是**化学式**，`S(6)` / `C(4)` 这类带价态的元素在那里会被公式解析器
    拒收（"unexpected character"）；而 SOLUTION 原生接受 `S(6) 50`。价态必须显式给出，
    否则总硫/总碳要由 pe 在 S(-2)…S(6) 之间分配，等于替玩家猜一个氧化态。
    `pH 7 charge` = 初值 7、由电中性条件反解 pH：元素总量不含 H+/OH-，
    酸碱强弱因此全部交给平衡算，不由输入预设。

    phases（014）：[(相名, 初始相量 mol/kgw)]。相量 0 = 只析出不回溶；>0 = 已有固相可回溶。
    相量用 `SELECTED_OUTPUT`/`USER_PUNCH` 的 `EQUI("相名")` 读回——这是 PHREEQC 官方
    读取平衡相量的方式，比「用元素总量差反推」在多相共存时可靠。
    """
    # ph0 只是**迭代初值**，不是结果：`charge` 让 PHREEQC 用电中性反解真正的 pH。
    # 但对强碱性体系（S(-2)、大量 NH3）从 7 出发会掉进不收敛区——实测 Na2S 22 mmol
    # 从 pH 7 起步报 "S(-2) has not converged"，从 12 起步一次收敛。故由调用方给初值，
    # 失败再换（_PH_BOOTSTRAP），而不是给某个元素写死特例。
    lines = ["SOLUTION 1", f"-temp {temp_C}", "units mmol/kgw", f"pH {ph0:g} charge"]
    lines += [f"{element} {mmol}" for element, mmol in totals.items()]
    lines += _zero_fill_valences(totals, valences)
    valid = [(n, amt) for n, amt in (phases or []) if _PHASE_NAME_RE.match(n)]
    if valid:
        lines.append("EQUILIBRIUM_PHASES 1")
        lines += [f"{name} 0 {amount:.12g}" for name, amount in valid]
        lines.append("SELECTED_OUTPUT 1")
        lines.append("-reset false")
        lines.append("USER_PUNCH 1")
        lines.append("-headings " + " ".join(f"p{i}" for i in range(len(valid))))
        lines.append("-start")
        for i, (name, _amount) in enumerate(valid):
            lines.append(f"{10 + i * 10} PUNCH EQUI(\"{name}\")")
        lines.append("-end")
    lines += ["SAVE SOLUTION 1", "END"]
    return "\n".join(lines) + "\n"


def solve_pure_water(temp_C: float, root: Path | None = None) -> SolutionSnapshot:
    """纯水（无溶质）专用求解：走 PHREEQC 原生 SOLUTION + -temp，温度依赖正确。

    根因：phreeqpython 的 add_solution_simple({}) 空组成路径不建立配平水溶液，
    pH 恒返回 7.0，导致纯水在 25°C 外的中性点科学错误（100°C 应约 6.02）。
    权威 .dat 的水解离带 delta_h 13.345 kcal，PHREEQC 原生输入能正确算温度依赖，
    实测与 IAPWS 中性点序列吻合（0°C 7.45 / 25°C 7.00 / 100°C 6.02）。
    返回 SolutionSnapshot（pH/I/density/species/molality/activity），不是活引用。
    """
    return _run_engine({}, temp_C, root, 0.0)


def _empty_outcome(container_id: str, ruleset_version: str, outcome: str,
                   confidence: float | None = None, reason: str = "",
                   ph: float = 7.0, ionic_strength: float = 0.0) -> dict[str, Any]:
    result: dict[str, Any] = {
        "schema_version": "st.solution_speciation.v1",
        "speciation_id": hashlib.sha256(
            f"{container_id}:{outcome}:{reason}".encode("utf-8")
        ).hexdigest()[:16],
        "container_id": container_id,
        "species": [],
        "ph": ph,
        "ionic_strength": ionic_strength,
        "outcome": outcome,
        "ruleset_version": ruleset_version,
        "source": {"kind": "solver", "ref": "phreeqpython/minteq.dat.snapshot"},
    }
    if confidence is not None:
        result["confidence"] = confidence
    # 诚实降级：把原因写进契约输出（spec-003 承诺 degraded 附 confidence 与原因）。
    if reason:
        result["reason"] = reason
    return result


def _run_engine_full(totals: dict[str, float], temp_C: float, root: Path | None,
                     solute_mass_per_L: float, database: str | None = None,
                     database_dir: Path | None = None,
                     phases: list[tuple[str, float]] | None = None,
                     ph0: float = 7.0
                     ) -> tuple[SolutionSnapshot, dict[str, float], dict[str, float], list[str]]:
    """一次平衡求解：返回（读数快照, 平衡相量 mol/kgw, SI, 本溶液相关相列表）。

    totals 为空即纯水（无元素线），温度依赖由 PHREEQC 原生水解离给出。
    相量只对传入的候选相读取；未传相时两个字典为空（不产生任何额外输入行）。
    `related` 是 PHREEQC 判定的「该溶液实际相关相」（只含体系中出现的元素），
    用于挑选候选相——不把全库塞进 EQUILIBRIUM_PHASES。
    """
    valid = [(n, amt) for n, amt in (phases or []) if _PHASE_NAME_RE.match(n)]
    with _ENGINE_LOCK:
        pp = make_phreeq(root, database=database, database_dir=database_dir)
        _reset_engine(pp)
        pp.ip.run_string(_phreeqc_input(totals, temp_C, valid, master_species(root), ph0))
        # run_string 不抛异常，解析/收敛错误只落在错误串里；不查就会把上一次的溶液
        # 当成这次的结果返回（NaN 与「静默沿用旧值」都比报错更难查）。
        err = pp.ip.get_error_string()
        if err:
            raise RuntimeError(" ".join(str(err).split()))
        # 不能假设 SAVE SOLUTION 1 一定拿到编号 1：复用实例时编号单调递增，旧编号
        # 的溶液仍在缓存里。取「本次运行后列表里的最后一个」才是刚算出来的那支。
        lst = list(pp.ip.get_solution_list())
        number = lst[-1] if lst else 1
        snap = _snapshot(pp.get_solution(number))
        phase_mol: dict[str, float] = {}
        phase_si: dict[str, float] = {}
        if valid:
            arr = pp.ip.get_selected_output_array()
            row = arr[-1] if arr and len(arr) > 1 else []
            for i, (name, _amount) in enumerate(valid):
                try:
                    phase_mol[name] = float(row[i]) if i < len(row) else 0.0
                except (TypeError, ValueError):
                    phase_mol[name] = 0.0
                try:
                    phase_si[name] = float(pp.ip.get_si(number, name))
                except Exception:
                    phase_si[name] = 0.0
        related = list(pp.ip.get_phases(number)) if number else []
        return snap, phase_mol, phase_si, related


# pH 迭代初值序列（015 批次 G）：`charge` 会反解真正的 pH，这里只是起点。
# 单一初值（7）对强碱性体系不收敛——实测 Na2S 22 mmol/kgw 从 7 起步失败、从 12 起步收敛。
# 所以按「中性 → 强碱 → 酸性 → 弱碱」依次试，第一个收敛的即采用；全失败才降级。
# 不按元素写特例：同一个元素在不同浓度下的最佳初值并不固定。
_PH_BOOTSTRAP = (7.0, 12.0, 4.0, 10.0)


def _run_engine_bootstrap(totals: dict[str, float], temp_C: float, root: Path | None,
                          solute_mass_per_L: float,
                          phases: list[tuple[str, float]] | None = None
                          ) -> tuple[SolutionSnapshot, dict[str, float], dict[str, float], list[str], float]:
    """依次尝试 `_PH_BOOTSTRAP` 的初值，返回（快照, 相量, SI, 相关相, 生效初值）。"""
    last: Exception | None = None
    for ph0 in _PH_BOOTSTRAP:
        try:
            snap, mol, si, rel = _run_engine_full(
                totals, temp_C, root, solute_mass_per_L, phases=phases, ph0=ph0)
            return snap, mol, si, rel, ph0
        except Exception as exc:  # 记录最后一个错误；全失败时抛出，由调用方降级
            last = exc
    raise last or RuntimeError("pH bootstrap exhausted")


def _run_engine(totals: dict[str, float], temp_C: float, root: Path | None,
                solute_mass_per_L: float, database: str | None = None,
                database_dir: Path | None = None) -> SolutionSnapshot:
    """兼容入口：只要读数快照（纯水/常规求解）。"""
    snap, _mol, _si, _related = _run_engine_full(
        totals, temp_C, root, solute_mass_per_L, database, database_dir)
    return snap


def _species_rows(snap: SolutionSnapshot, solute_mass_per_L: float,
                  elements: set[str] | None = None) -> list[dict[str, Any]]:
    """物种 mol/kgw → mol/L。

    每升溶液含水千克数由质量守恒直接给出：m_water_per_L = ρ − m_solute_per_L
    （溶质总质量来自输入、配平不改变总质量）。稀区该系数≈1、浓区不可忽略，
    写死 1.0 会让 5 mol/L 体系的浓度偏高一成。活度是量纲一量（γ·m/m°），原值输出。
    """
    water_kg_per_L = max(snap.density - solute_mass_per_L / 1000.0, 1e-3)
    rows: list[dict[str, Any]] = []
    for sp in snap.species:
        if not _keep_species(sp, elements):
            continue
        # phreeqpython 的 molality 以 mmol/kgw 给出（add_solution 的 units 口径）
        conc = snap.molality(sp) / 1000.0 * water_kg_per_L
        # 与 complexity.species_richness 同一阈值（1e-9 mol/L）：低于它的物种是数值尾迹
        # （实测 Pb(NO3)2+KI 会漏出 1e-38 的 NH4+），上面板只会变成噪声。
        if conc < 1e-9:
            continue
        rows.append({"species_id": sp, "concentration_mol_L": conc, "activity": snap.activity(sp)})
    return rows


def element_compositions(ruleset: dict[str, Any]) -> dict[str, dict[str, float]]:
    """物质 → PHREEQC 元素计量（014：唯一来源是 compound 卡的 properties.element_composition）。"""
    out: dict[str, dict[str, float]] = {}
    for c in ruleset.get("compounds", []):
        props = c.get("properties") or {}
        comp = props.get("element_composition")
        if isinstance(comp, dict) and comp:
            out[str(c["compound_id"])] = {str(k): float(v) for k, v in comp.items()}
    return out


def master_species(root: Path | None = None) -> dict[str, set[str]]:
    """解析当前热力学库的 SOLUTION_MASTER_SPECIES：元素 → 已定义的价态集合。

    只用于「价态是否显式声明」的门禁，不参与任何数值计算。之所以从库文件读而不是
    在代码里写死一份多价态元素表：库换了（overlay/换库），门禁必须跟着换——
    「哪些元素会通过 pe 自己分配价态」是库的属性，不是代码的属性。
    """
    db = database_info(root)
    path = Path(db["directory"]) / str(db["name"])
    key = str(path)
    cached = _MASTER_CACHE.get(key)
    if cached is not None:
        return cached
    groups: dict[str, set[str]] = {}
    try:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        _MASTER_CACHE[key] = groups
        return groups
    inside = False
    for raw in lines:
        s = raw.strip()
        if not inside:
            if s.upper().startswith("SOLUTION_MASTER_SPECIES"):
                inside = True
            continue
        if not s or s.startswith("#"):
            continue
        parts = s.split()
        m = _ELEMENT_KEY_RE.match(parts[0])
        if not m:
            # 段内允许非元素行（如 `Alkalinity CO3-2 ...` 定义碱度基组）；
            # 只有遇到下一个全大写关键字（SOLUTION_SPECIES / PHASES …）才结束本段。
            if len(parts) == 1 and parts[0].replace("_", "").isalpha() and parts[0].isupper():
                break
            continue
        if len(parts) < 2:
            continue
        groups.setdefault(m.group(1), set()).add(m.group(2) or "")
    _MASTER_CACHE[key] = groups
    return groups


def valence_violation(compound_ids: list[str], ruleset: dict[str, Any],
                      root: Path | None = None) -> tuple[str, str] | None:
    """检查本次体系用到的物质是否把多价态元素的价态写清楚了。

    返回 (compound_id, element_key) 或 None。裸写 `Cu` / `Fe` / `S` 时，PHREEQC 会
    按库的默认 master species 或 pe 分配价态——那是求解器替玩家决定氧化态，
    与 D-015-06 直接冲突。这里把「缺声明」变成显式拒绝，而不是静默猜一个。
    """
    groups = master_species(root)
    multi = {e for e, vals in groups.items() if len(vals) > 1}
    if not multi:
        return None
    table = element_compositions(ruleset)
    wanted = set(compound_ids)
    for cid, comp in table.items():
        if cid not in wanted:
            continue
        for elem in comp:
            m = _ELEMENT_KEY_RE.match(elem)
            base = m.group(1) if m else elem
            if base in multi and (m is None or not m.group(2)):
                return cid, elem
    return None


def reductant_equivalents(ruleset: dict[str, Any]) -> dict[str, float]:
    """还原剂索引：compound_id → 每摩尔转移的电子数。

    数据驱动：卡上写了 `properties.reducing_equivalents_per_mol` 就是还原剂，
    代码里不维护名单。这类物质**不给** element_composition——有机分子进 PHREEQC 的
    碳/氮价态会被当成碳酸盐/硝酸盐，凭空制造出一个不存在的酸碱体系。
    """
    out: dict[str, float] = {}
    for c in ruleset.get("compounds", []):
        props = c.get("properties") or {}
        eq = props.get("reducing_equivalents_per_mol")
        try:
            value = float(eq)
        except (TypeError, ValueError):
            continue
        if value > 0:
            out[str(c["compound_id"])] = value
    return out


def _redox_transfer(system: dict[str, Any], totals: dict[str, float],
                    ruleset: dict[str, Any], total_volume_L: float
                    ) -> list[dict[str, Any]]:
    """按显式 redox 规则做价态转移（015 阶段 C）。

    只搬同一元素的电子数：把 `oxidant_element` 的总量按一阶定律转给 `product_element`。
    不引入还原剂的有机元素，也不让 PHREEQC 用 pe 重新分配两个价态——
    实测「同时显式给出 Fe(2) 与 Fe(3)」时 PHREEQC 按输入各自独立求解，不做 redox 平衡，
    这正是我们要的「氧化态由数据给」。

    时间来自 `system.reaction_time_s`（前端按真实时钟累计，求解器无状态）。
    缺省或 0 → 转化分数 0：刚倒进去的一瞬间还没有产物，符合物理直觉。
    """
    red_eq = reductant_equivalents(ruleset)
    if not red_eq:
        return []
    raw = system.get("reaction_time_s")
    try:
        elapsed = float(raw)
    except (TypeError, ValueError):
        elapsed = 0.0
    if elapsed != elapsed or elapsed < 0:  # NaN / 负值一律按「还没开始」
        elapsed = 0.0
    substances = system.get("substances") or []
    reports: list[dict[str, Any]] = []
    handled: set[str] = set()
    for rule in ruleset.get("reaction_rules") or []:
        rd = rule.get("redox")
        if not isinstance(rd, dict):
            continue
        rule_id = str(rule.get("rule_id") or "")
        if rule_id in handled:
            # 同一规则出现两次（物化/overlay 合并事故）会转两次，直接违反守恒。
            continue
        handled.add(rule_id)
        red_id = str(rd.get("reductant") or "")
        if red_id not in red_eq:
            continue
        ox_key = str(rd.get("oxidant_element") or "")
        pr_key = str(rd.get("product_element") or "")
        if not ox_key or not pr_key:
            continue
        oxidant_mmol = float(totals.get(ox_key, 0.0) or 0.0)
        if oxidant_mmol <= 1e-12:
            continue
        n_red_mol = sum(
            float(s.get("concentration_mol_L", 0.0)) * float(s.get("volume_L", 1.0))
            for s in substances if s.get("compound_id") == red_id)
        if n_red_mol <= 0:
            continue
        e_red = float(rd.get("electrons_per_reductant") or 0.0)
        e_ox = float(rd.get("electrons_per_oxidant") or 1.0)
        if e_red <= 0 or e_ox <= 0:
            continue
        # 还原剂当量折成「每升可还原的氧化剂 mmol」：电子数比 × 摩尔数 / 总体积
        red_equiv_mmol = n_red_mol * (e_red / e_ox) * _MMOL_PER_MOL_L / max(total_volume_L, 1e-12)
        capacity = min(oxidant_mmol, red_equiv_mmol)
        kin = rule.get("kinetics") or {}
        try:
            k = float(kin.get("rate_constant_25C") or 0.0)
        except (TypeError, ValueError):
            k = 0.0
        fraction = 0.0 if k <= 0 or elapsed <= 0 else 1.0 - math.exp(-k * elapsed)
        fraction = min(1.0, max(0.0, fraction))
        converted = capacity * fraction
        if converted > 0:
            totals[ox_key] = oxidant_mmol - converted
            totals[pr_key] = float(totals.get(pr_key, 0.0) or 0.0) + converted
        reports.append({
            "rule_id": rule.get("rule_id"),
            "law": str(kin.get("law") or "mass"),
            "oxidant": rd.get("oxidant"),
            "product": rd.get("product"),
            "reductant": red_id,
            "elapsed_s": round(elapsed, 3),
            "fraction": round(fraction, 6),
            "capacity_mmol_per_L": round(capacity, 9),
            "converted_mmol_per_L": round(max(0.0, converted), 9),
            "teaching": bool(kin.get("teaching")),
        })
    return reports


def _totals_for(substances: list[dict[str, Any]], ruleset: dict[str, Any]
                ) -> tuple[dict[str, float], float, float]:
    """物质列表 → (元素总量 mmol/L, 总体积 L, 溶质质量 g/L)。

    浓度按各自体积折成摩尔数后除以总体积归一（pH 是强度量，与绝对体积无关）；
    溶剂只贡献体积；指示剂是痕量探针，不参与元素统计。
    计量来自事实层卡（element_composition），代码里不再有物质→元素表。
    """
    reactive = [s for s in substances if s["compound_id"] not in _INDICATOR_IDS]
    total_volume_L = sum(float(s.get("volume_L", 1.0)) for s in reactive)
    totals: dict[str, float] = {}
    element_map = element_compositions(ruleset)
    molar_mass = {
        c["compound_id"]: float((c.get("properties") or {}).get("molar_mass_g_mol") or 0.0)
        for c in ruleset.get("compounds", [])
    }
    solute_mass_g = 0.0
    if total_volume_L <= 0:
        return totals, total_volume_L, 0.0
    for sub in reactive:
        cid = sub["compound_id"]
        if cid in _SOLVENT_IDS:
            continue
        conc = float(sub.get("concentration_mol_L", 0.1))
        vol = float(sub.get("volume_L", 1.0))
        n_mol = conc * vol
        for element, coeff in element_map.get(cid, {}).items():
            totals[element] = totals.get(element, 0.0) + n_mol * coeff * _MMOL_PER_MOL_L / total_volume_L
        # 只有 PHREEQC 认识的溶质才进「溶质质量」：它用于把 density 折回含水千克数，
        # 而求解器给出的 density 不包含它不认识的组分（如有机还原剂）。
        # 把这些质量算进去，会把 water_kg_per_L 压低、进而让全部浓度系统性偏低。
        if cid in element_map:
            solute_mass_g += n_mol * molar_mass.get(cid, 0.0)
    return totals, total_volume_L, solute_mass_g / total_volume_L


def inert_solid_cards(ruleset: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """惰性在场固相索引：加了进杯子、但既不溶解也不参与平衡的固体（015 修正）。

    判据全部来自事实层，不逐物质点名：
      `playable: true` + `properties.insoluble: true`
      + 无 `element_composition`（不该有：它不提供可溶形态的元素）
      + 无 `precipitate`（不是相平衡产物）
      + 不被任何规则的 `endpoint.reactants_compounds` 引用（活泼金属走计量终态）

    为什么需要它：这些卡以前在 solve 入口被判成 `out-of-coverage`——玩家把 MnO₂
    丢进稀盐酸，系统回答「覆盖外物质」，等于把「它不溶」这个化学结论说成了「我们不会算」。
    它们真正的身份是**在场的惰性固体**：不贡献元素总量，但必须在出口里如实列出，
    并带上卡上的溶解度依据。这样「为什么不反应」由数据回答（不溶 + 无可用溶解路径），
    而不是靠一条条手写的 none 规则。
    """
    endpoint_reactants = set()
    for r in ruleset.get("reaction_rules") or []:
        ep = r.get("endpoint") or {}
        endpoint_reactants.update((ep.get("reactants_compounds") or {}).keys())
    out: dict[str, dict[str, Any]] = {}
    for c in ruleset.get("compounds", []):
        cid = str(c.get("compound_id") or "")
        props = c.get("properties") or {}
        if not cid or props.get("insoluble") is not True:
            continue
        if props.get("precipitate") is True:
            continue
        if props.get("element_composition"):
            # 有计量却又标不溶：数据自相矛盾，交给 schema 门禁去红，不在这里猜。
            continue
        if cid in endpoint_reactants:
            continue
        out[cid] = {
            "compound_id": cid,
            "formula": c.get("formula"),
            "molar_mass_g_mol": float(props.get("molar_mass_g_mol") or 0.0),
            "solubility": props.get("solubility"),
            "solubility_note": props.get("solubility_note"),
            "solid_color": str((c.get("presentation") or {}).get("solid_color") or "#f2f2f2"),
        }
    return out


def _inert_charge(substances: list[dict[str, Any]],
                  inert: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    """惰性固相的实际投料量与出处（数据驱动，不猜）。"""
    rows: list[dict[str, Any]] = []
    for sub in substances:
        card = inert.get(str(sub.get("compound_id")))
        if card is None:
            continue
        n_mol: float | None = None
        mass_g = sub.get("mass_g")
        if mass_g is not None and card["molar_mass_g_mol"] > 0:
            try:
                n_mol = float(mass_g) / card["molar_mass_g_mol"]
            except (TypeError, ValueError):
                n_mol = None
        if n_mol is None:
            try:
                n_mol = float(sub.get("concentration_mol_L", 0.0)) * float(sub.get("volume_L", 1.0))
            except (TypeError, ValueError):
                n_mol = 0.0
        rows.append({
            "compound_id": card["compound_id"],
            "formula": card["formula"],
            "mol": round(float(n_mol), 9),
            "dissolved_mol": 0.0,
            "color": card["solid_color"],
            "basis": card["solubility_note"] or card["solubility"] or "insoluble: true",
        })
    return rows


def precipitate_cards(ruleset: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """固相卡索引：PHREEQC 相名 → 卡（相名映射来自事实层，代码不写死矿物名）。

    只收 `properties.precipitate === true` 且带 `phase_name` / `phase_composition` 的卡。
    漏给组成是硬错误：从元素总量里扣已沉淀部分时会算错，宁可让该卡不参与，也不猜。
    """
    out: dict[str, dict[str, Any]] = {}
    for c in ruleset.get("compounds", []):
        props = c.get("properties") or {}
        if props.get("precipitate") is not True:
            continue
        name = props.get("phase_name")
        comp = props.get("phase_composition")
        if not isinstance(name, str) or not name or not isinstance(comp, dict) or not comp:
            continue
        out[name] = {
            "compound_id": str(c["compound_id"]),
            "formula": c.get("formula"),
            "phase_composition": {str(k): float(v) for k, v in comp.items()},
            "molar_mass_g_mol": float(props.get("molar_mass_g_mol") or 0.0),
            "density_g_ml": float(props.get("crystal_density_g_ml") or 0.0),
            "d50_mm": float(props.get("d50_mm") or 0.0),
            "color": str((c.get("presentation") or {}).get("solid_color") or "#f2f2f2"),
            "log_k": props.get("log_k"),
            "dissolution_gas": props.get("dissolution_gas"),
            "polymorph": props.get("polymorph"),
        }
    return out


def _polymorph_allowed(cards: dict[str, dict[str, Any]], present: dict[str, float],
                       temp_K: float) -> set[str]:
    """同质多晶互斥：同组相在同一溶液里只能有一个候选（014）。

    为什么必须互斥：PHREEQC 同时给方解石与文石时，会一步把亚稳相全转成稳定相——
    那是 t→∞ 的答案，不是室温下几小时内的事实。这里把「哪个相在成核」交给事实层的
    温度窗口（nucleates_above_K / nucleates_below_K）与「谁已经在杯里」决定；
    已经存在的相永远保留（否则它的相量会从出口里凭空消失）。
    """
    groups: dict[str, list[str]] = {}
    for name, card in cards.items():
        poly = card.get("polymorph")
        if isinstance(poly, dict) and poly.get("group"):
            groups.setdefault(str(poly["group"]), []).append(name)
    allowed = set(cards)
    for members in groups.values():
        chosen: list[str] = [n for n in members if n in present]
        if not chosen:
            for name in members:
                poly = cards[name]["polymorph"]
                above = poly.get("nucleates_above_K")
                below = poly.get("nucleates_below_K")
                if isinstance(above, (int, float)) and temp_K >= float(above):
                    chosen.append(name)
                elif isinstance(below, (int, float)) and temp_K < float(below):
                    chosen.append(name)
        if not chosen:
            stable = [n for n in members
                      if str(cards[n]["polymorph"].get("role")) == "stable"]
            chosen = stable[:1] or members[:1]
        for name in members:
            if name not in chosen:
                allowed.discard(name)
    return allowed


def _transform_t50_s(poly: dict[str, Any], temp_K: float) -> float | None:
    """亚稳相转变半衰期 s：按 1/T 在实测表上线性插值（超范围取端点，不外推）。"""
    transform = poly.get("transform")
    if not isinstance(transform, dict):
        return None
    table = [p for p in (transform.get("t50_table") or [])
             if isinstance(p, dict) and float(p.get("t50_s") or 0) > 0
             and float(p.get("temperature_K") or 0) > 0]
    if len(table) < 2:
        return None
    pts = sorted((1.0 / float(p["temperature_K"]), float(p["t50_s"])) for p in table)
    x = 1.0 / max(1.0, temp_K)
    if x <= pts[0][0]:
        return pts[0][1]
    if x >= pts[-1][0]:
        return pts[-1][1]
    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
        if x0 <= x <= x1:
            f = (x - x0) / (x1 - x0)
            return float(math.exp(math.log(y0) + f * (math.log(y1) - math.log(y0))))
    return pts[-1][1]


def solve(system: dict[str, Any], ruleset: dict[str, Any] | None = None,
          root: Path | None = None) -> dict[str, Any]:
    """对一组物质求解（014 起含固相析出与回溶）。

    system 形状（内部 JSON 契约）：
        {
          "container_id": "beaker-1",
          "substances": [
            {"compound_id": "hcl", "concentration_mol_L": 0.1, "volume_L": 1.0}
          ],
          "temperature_K": 298.15,
          "present_phases": [{"phase_name": "Cerargyrite", "mol": 0.001}]   # 可选
        }
    体积用于混合稀释：各物质 mmol = concentration * volume_L * 1000，
    phreeqpython 默认溶剂 1 kg 水，故总摩尔按实际 volume 缩放后除以总体积归一。
    """
    ruleset = ruleset or load_ruleset(root)
    container_id = system.get("container_id", "default")
    ruleset_version = ruleset.get("ruleset_version", "neutralization-r1")
    substances = system.get("substances", [])
    temp_K = float(system.get("temperature_K", 298.15))

    if not substances:
        return _empty_outcome(container_id, ruleset_version, "no_significant_change",
                              reason="empty system")

    # 仅接受已签核可玩物质；未知物质按"覆盖外"诚实出口。
    # 指示剂虽无平衡元素，但属已签核可玩探针，允许通过（只进 indicators）。
    element_map = element_compositions(ruleset)
    playable = {c["compound_id"] for c in ruleset.get("compounds", []) if c.get("playable")}
    red_eq = reductant_equivalents(ruleset)
    inert = inert_solid_cards(ruleset)
    for sub in substances:
        cid = sub.get("compound_id")
        allowed = (cid in element_map or cid in _INDICATOR_IDS
                   or cid in _SOLVENT_IDS or cid in red_eq or cid in inert)
        if cid not in playable or not allowed:
            return _empty_outcome(container_id, ruleset_version, "no_significant_change",
                                  reason=f"out-of-coverage: {cid}")

    # 价态门禁（015 阶段 C）：多价态元素必须显式声明氧化态，否则拒绝求解。
    # 只在「本体系用到的物质」上查——库里别的一张卡写得不清楚，不该让这杯水算不出来。
    viol = valence_violation([str(s.get("compound_id")) for s in substances], ruleset, root)
    if viol is not None:
        bad_cid, bad_elem = viol
        return _empty_outcome(
            container_id, ruleset_version, "degraded", confidence=0.3,
            reason=(f"valence-undeclared: {bad_cid} 把 {bad_elem} 写成裸元素；"
                    f"多价态元素必须显式给出氧化态（如 Fe(3)/Fe(2)），"
                    f"不让求解器按 pe 替玩家决定价态（D-015-06）"))

    # 实际加入的指示剂（痕量探针，供现象派生：只对加入的指示剂派生变色，倒什么看什么）
    indicators = [s["compound_id"] for s in substances
                  if s["compound_id"] in _INDICATOR_IDS]

    # 汇总元素 mmol，并归一到 phreeqpython 的固定 1kg 水基准。
    # pH 是强度量，只取决于浓度 = 总物质的量 / 总体积，与绝对体积无关。
    # 先按各自体积折算实际物质的量（mmol），再除以总体积得到「1L 基准的 mmol」：
    #   total_mmol / total_volume_L == Σ(conc_i × vol_i) / Σ(vol_i) × 1000
    # 缺此归一会让 0.1M×2L 被当成 0.2M（pH 从 1.08 错到 0.80），违反事实零错。
    # 指示剂是被动探针，不贡献体积基准也不参与平衡。
    totals, total_volume_L, solute_mass_per_L = _totals_for(substances, ruleset)
    if total_volume_L <= 0:
        return _empty_outcome(container_id, ruleset_version, "degraded",
                              confidence=0.2, reason="non-positive reactive volume")
    # 惰性在场固相（不溶、无计量、不参与平衡）：必须在出口里如实列出，
    # 否则「加了 MnO₂ 却什么都没发生」会变成沉默而不是结论。
    inert_rows = _inert_charge(substances, inert)
    # 「没有可反应溶质」不等于「没有 pH」：水的自电离带温度依赖（0 ℃ 7.45 / 25 ℃ 7.00 / 100 ℃ 6.02）。
    # 早先这里把 ph 写死 7.0，纯水在 0/100 ℃ 的黄金用例就永远是错的——出口说「无变化」是对的，
    # 读数错是另一回事。走 solve_pure_water（PHREEQC 原生 SOLUTION + -temp，带 delta_h）。
    pw_ph, pw_i = 7.0, 0.0
    try:
        _pw = solve_pure_water(float(temp_K) - 273.15, root)
        pw_ph, pw_i = float(_pw.pH), float(_pw.I)
    except Exception:  # 引擎不可用时退回 7.0，但出口仍是「无显著变化」，不伪造温度依赖
        pass
    if not totals:
        # 只有溶剂与惰性固体：没有元素进入平衡，这是「没有可观测反应」而不是「覆盖外」。
        # 原因逐条取自卡的溶解度依据（数据驱动，不写死化学解释）。
        if inert_rows:
            detail = "；".join(
                f"{r['formula'] or r['compound_id']} 不溶（{r['basis']}）" for r in inert_rows)
            out = _empty_outcome(container_id, ruleset_version, "no_significant_change",
                                 reason=f"inert solids only: {detail}",
                                 ph=pw_ph, ionic_strength=pw_i)
            out["inert_solids"] = inert_rows
            return out
        return _empty_outcome(container_id, ruleset_version, "no_significant_change",
                              reason="no solute with elemental composition",
                              ph=pw_ph, ionic_strength=pw_i)

    # ---- 014 固相：容器里已有的沉淀 + 候选相 ----
    cards = precipitate_cards(ruleset)
    present: dict[str, float] = {}
    age_s: dict[str, float] = {}
    for p in system.get("present_phases") or []:
        name = str(p.get("phase_name") or "")
        try:
            mol = float(p.get("mol") or 0.0)
        except (TypeError, ValueError):
            continue
        try:
            age = max(0.0, float(p.get("age_s") or 0.0))
        except (TypeError, ValueError):
            age = 0.0
        if name in cards and mol > 1e-12 and _PHASE_NAME_RE.match(name):
            present[name] = present.get(name, 0.0) + mol
            age_s[name] = max(age_s.get(name, 0.0), age)
    # 陈化转变（014）：亚稳相的半衰期到了就按「同量换相」迁移，再交给平衡修正。
    # 迁移只换相名、不改元素总量（同质多晶的元素计量相同），所以守恒不受影响；
    # 之后的平衡求解会按稳定相重新分配固/液（稳定相更难溶，通常会再析出一小截）。
    prev_present = dict(present)
    for name in list(present.keys()):
        poly = cards[name].get("polymorph") or {}
        target_id = poly.get("transforms_to")
        t50 = _transform_t50_s(poly, temp_K)
        if not target_id or t50 is None or age_s.get(name, 0.0) < t50:
            continue
        target = next((c for c in cards.values() if c["compound_id"] == str(target_id)), None)
        if target is None:
            continue
        target_name = next(n for n, c in cards.items() if c is target)
        present[target_name] = present.get(target_name, 0.0) + present.pop(name)
        age_s[target_name] = max(age_s.get(target_name, 0.0), age_s.pop(name, 0.0))
    # 已沉淀的元素不在溶液里：从元素总量中扣除（投料 = 溶液 + 固相）。
    # 不扣会让求解器把同一批离子既算在液相、又算在相量里，析出量翻倍。
    for name, mol in present.items():
        for element, coeff in cards[name]["phase_composition"].items():
            per_L = mol / total_volume_L * coeff * _MMOL_PER_MOL_L
            totals[element] = max(0.0, totals.get(element, 0.0) - per_L)

    # 电子转移（015 阶段 C）：只作用于**留在溶液里**的氧化剂——已经沉淀的铁不参与
    # （固相还原是表面过程，本切片不建模）。转移发生在平衡求解之前，之后的 pH、
    # 水解分配与颜色全部按新的 Fe(2)/Fe(3) 比例重新算，而不是在结果上做涂抹。
    redox = _redox_transfer(system, totals, ruleset, total_volume_L)

    temp_C = temp_K - 273.15
    try:
        # 第一遍：不带沉淀相，拿到「该溶液实际相关的相」——只把卡上有的相当候选，
        # 不把全库塞进 EQUILIBRIUM_PHASES（也不必为此付两次求解的代价：
        # 基线体系相关相与卡无交集时直接采用这一遍的解）。
        snap, _m0, _si0, related, ph_used = _run_engine_bootstrap(
            totals, temp_C, root, solute_mass_per_L)
    except Exception as exc:  # 数值不收敛 → 诚实降级
        return _empty_outcome(container_id, ruleset_version, "degraded",
                              confidence=0.3, reason=f"non-convergence: {exc}")

    # 同质多晶互斥：同组只留一个候选（见 _polymorph_allowed）。基线体系没有多晶卡，
    # 这个集合就是 cards 本身，行为与 014 首版逐位一致。
    allowed = _polymorph_allowed(cards, present, temp_K)
    candidates = [n for n in related if n in cards and n in allowed]
    for n in present:
        if n not in candidates and n in allowed:
            candidates.append(n)
    precipitates: list[dict[str, Any]] = []
    gas_release: list[dict[str, Any]] = []
    phase_mol: dict[str, float] = {}
    phase_si: dict[str, float] = {}
    if candidates:
        phases = [(n, present.get(n, 0.0) / total_volume_L) for n in candidates]
        try:
            snap, phase_mol, phase_si, _related2, ph_used = _run_engine_bootstrap(
                totals, temp_C, root, solute_mass_per_L, phases=phases)
        except Exception as exc:
            return _empty_outcome(container_id, ruleset_version, "degraded",
                                  confidence=0.3,
                                  reason=f"phase equilibrium failed: {exc}")
        for name in (list(phase_mol.keys())
                     + [n for n in present if n not in phase_mol]
                     + [n for n in prev_present if n not in present and n not in phase_mol]):
            mol = phase_mol.get(name, 0.0) * total_volume_L
            # 转变出去的相要以 mol=0 / delta<0 出现在出口里，否则前端会一直留着它
            prev = prev_present.get(name, 0.0)
            # 相量归零但之前有沉淀：也要输出（mol=0, delta<0），否则前端不知道「它溶完了」，
            # 杯底会永远留着一层看不见的固相。这正是再溶解链最容易静默失败的一处。
            if mol <= 1e-12 and prev <= 1e-12:
                continue
            card = cards[name]
            volume_ml = mol * card["molar_mass_g_mol"] / max(1e-9, card["density_g_ml"])
            solution_ml = total_volume_L * 1000.0
            precipitates.append({
                "phase_name": name,
                "compound_id": card["compound_id"],
                "mol": mol,
                "delta_mol": mol - prev,
                "si": phase_si.get(name, 0.0),
                "d50_mm": card["d50_mm"] or 0.001,
                "density_g_ml": card["density_g_ml"] or 2.7,
                "color": card["color"],
                "molar_mass_g_mol": card["molar_mass_g_mol"] or 1.0,
                "volume_fraction": min(1.0, volume_ml / max(1e-9, solution_ml)),
                "mass_g_per_l": (mol * (card["molar_mass_g_mol"] or 1.0)) / max(1e-9, total_volume_L),
            })
            # 溶解产气：只对「本次减少」且卡上声明了气体的相记账。
            # 口径（卡上注明）：开放烧杯、CO₂ 全部逸出的**上界**——速率与传质未建模，
            # 属 01 §八 允许的「终态半定量 + 定性现象」诚实出口；碳计量恒等于溶解摩尔，
            # 由黄金用例断言（不能用亨利平衡代替：宏观平衡下 0.025 M CO₂ 未达饱和，
            # 但真实实验里局部过饱和 + 成核照样冒泡，此处取可学习的因果，不假装精确）。
            gas = card.get("dissolution_gas")
            if gas and (mol - prev) < -1e-12:
                dissolved = prev - mol
                carbon = dissolved * float(gas["mol_per_mol"])
                gas_release.append({
                    "compound_id": str(gas["compound_id"]),
                    "mol": carbon,
                    "carbon_mol": carbon,
                })

    activity_model = "davies"
    if snap.I >= _ACTIVITY_I_LIMIT and totals:
        # Davies(minteq) 超出适用域（I ≥ 0.5）：切 Pitzer 离子互作用模型继续求解，
        # 而不是把「模型换库能算」说成「算不出来」（D-014-01）。
        # pitzer.dat 随 phreeqpython 分发，零新增依赖。
        # 浓区不走相平衡（D-014-02）：沉淀结论作废，避免用稀区活度模型硬算高离子强度固相。
        try:
            snap = _run_engine(totals, temp_C, root, solute_mass_per_L,
                               database="pitzer.dat", database_dir=_pitzer_dir())
            activity_model = "pitzer"
            precipitates = []
            gas_release = []
        except Exception as exc:
            return _empty_outcome(
                container_id, ruleset_version, "degraded", confidence=0.4,
                reason=(f"ionic strength {snap.I:.3f} >= {_ACTIVITY_I_LIMIT} "
                        f"(Davies domain) and pitzer failed: {exc}"))
    ph, ionic, density = snap.pH, snap.I, snap.density
    # 面板与颜色只看「玩家真的加进来的元素」的物种：从总量键剥掉价态得到元素集合。
    # 这不是硬编码白名单，新增物质只要卡上有 element_composition 就自动可见。
    solute_elements = {m.group(1) for k in totals if (m := _ELEMENT_KEY_RE.match(str(k)))} | {"H", "O"}
    species = _species_rows(snap, solute_mass_per_L, solute_elements)

    # 数值噪声清理（015 阶段 C）：EQUILIBRIUM_PHASES 内部会为满足相平衡与电中性做一次
    # 再平衡，即使显式写了 `Fe(+2) 0`，仍会漏出 ~1.5e-7 mol/L 的 Fe(II)（占总量 1.5e-6）。
    # 那不是玩家加的、也不是 redox 规则转的——按「该价态没有显式输入也没有显式转移
    # = 它为零」的口径剔除。否则面板会显示「我没加还原剂，怎么冒出来二价铁」，
    # 玩家只能猜是 bug。有显式输入（如 FeCl2）或规则确实转移了量时，totals 里就有
    # 该价态键，一律保留。
    for r in ruleset.get("reaction_rules") or []:
        rd = r.get("redox")
        if not isinstance(rd, dict):
            continue
        prod_key = str(rd.get("product_element") or "")
        prod_sp = str(rd.get("product") or "")
        if not prod_key or not prod_sp or prod_key in totals:
            continue
        species = [s for s in species
                   if not (s["species_id"] == prod_sp
                           and float(s.get("concentration_mol_L") or 0.0) < 1e-6)]

    # 错误操作后果：强酸+强碱混合的中和放热回写 temperature_K，
    # 使状态派生能产出 temperature_change 现象（"错误混合入求解"）。
    heat = neutralization_heat(substances, ruleset)
    final_temp_K = heat["final_temperature_K"] if heat["outcome"] == "solved" else temp_K

    db = database_info(root)

    # 速率定律分类（015 阶段 B）：只对「反应物都在体系里」的规则判定，
    # 缺反应物的规则不是「不激活」，而是根本不适用于这杯溶液——不进入结论清单。
    present_species = {s["species_id"] for s in species
                       if (s.get("concentration_mol_L") or 0) > 1e-6}
    kin_ctx = {
        "temperature_K": final_temp_K,
        "ph": ph,
        "species": present_species,
        "catalysts": present_species,
        "light": bool(system.get("light")),
        "oxygen": bool(system.get("oxygen")),
    }
    # 适用性判定：普通规则要求「反应物物种都在体系里」；redox 规则的反应物含有机还原剂
    # （它不是 PHREEQC 物种，永远不在 present_species 里），故改判「氧化剂在溶液里
    # 且还原剂确实加入了」——两套判据，同一个分类器。
    def _rule_applies(r: dict[str, Any]) -> bool:
        if not r.get("kinetics"):
            return False
        rd = r.get("redox")
        if isinstance(rd, dict):
            ox = str(rd.get("oxidant") or "")
            red = str(rd.get("reductant") or "")
            return bool(ox and ox in present_species and red and red in red_eq
                        and any(s.get("compound_id") == red for s in substances))
        return set((r.get("reaction") or {}).get("reactants") or {}).issubset(present_species)

    applicable = [r for r in ruleset.get("reaction_rules", []) if _rule_applies(r)]
    kin_states = kinetics.classify(applicable, kin_ctx)
    no_reaction = kinetics.no_reaction_verdict(kin_states)
    result: dict[str, Any] = {
        "schema_version": "st.solution_speciation.v1",
        "speciation_id": hashlib.sha256(
            json.dumps(system, sort_keys=True, ensure_ascii=False).encode("utf-8")
        ).hexdigest()[:16],
        "container_id": container_id,
        "species": species,
        "ph": ph,
        "ionic_strength": ionic,
        "density_g_ml": density,
        "activity_model": activity_model,
        "outcome": "solved",
        "temperature_K": final_temp_K,
        "equilibria": [r["rule_id"] for r in ruleset.get("reaction_rules", [])
                       if r.get("system") == "neutralization"],
        "hidden_reactions": ["water_dissociation"],
        "indicators": indicators,
        "precipitates": precipitates,
        "gas_release": gas_release,
        "database": {
            "baseline": str(db["baseline"]),
            "overlay_version": db["overlay_version"],
            "db_ver": "pitzer" if activity_model == "pitzer" else str(db["db_ver"]),
            "sha256": None if activity_model == "pitzer" else db["sha256"],
        },
        "ruleset_version": ruleset_version,
        "source": {
            "kind": "solver",
            "ref": ("phreeqpython/pitzer.dat" if activity_model == "pitzer"
                    else f"phreeqpython/{db['name']}"),
            "version": "pitzer-2024" if activity_model == "pitzer" else "minteq-2024",
            "snapshot_date": "2026-11-22",
        },
    }
    # 体系复杂度（015 阶段 D）：纯加法、半定量；算不出来就不给，不影响 solved 出口。
    cx = complexity.compute(species)
    if cx:
        result["complexity"] = cx
    if kin_states:
        result["kinetics"] = kin_states
    if inert_rows:
        # 在场但不溶的固体：溶液在算，固相也在场。不列出来，玩家会以为它消失了。
        result["inert_solids"] = inert_rows
    if redox:
        # 价态转移的如实记录：转了多少、受谁限制、过了多久。前端据此决定还要不要继续推进。
        result["redox"] = redox
    if no_reaction:
        # 「没有明显变化」是结论，不是失败：把原因写进出口，别让它变成沉默。
        result["outcome"] = "no_significant_change"
        result["reason"] = no_reaction
    if heat["outcome"] == "solved":
        result["physics_note"] = heat["hazard"]
    # 请求时刻原样回传（schema 可选、类型 integer）：前端拿它当「面板版本号」判重绘。
    # 缺了它面板时间戳恒为 undefined，台面只在体积/温度变化时才重刷——
    # 颜色、沉淀、指示剂都会停在旧解上（实测：三杯硫酸铜里最深那杯屏上仍是清水）。
    ts = system.get("timestamp_ms")
    if isinstance(ts, int) and ts >= 0:
        result["timestamp_ms"] = ts
    return result


# 强酸/强碱的中和净计量（用于判定中和放热）：一分子完全解离净给 H+ / OH- 数。
# 不用元素反推——NaCl 同时含 Na 与 Cl，按元素判会把它误当强酸强碱对而凭空放热。
_STRONG_ACID_H = {"hcl": 1.0, "hno3": 1.0}
_STRONG_BASE_OH = {"naoh": 1.0, "koh": 1.0}
_WATER_CP = constants.WATER_CP_J_PER_G_K  # J/(g·K)，与 thermal.json 同源
_WATER_DENSITY_G_PER_L = constants.WATER_DENSITY_G_PER_L  # 1L 水 ≈ 1000 g（稀溶液近似）
# 浓硫酸：浓区热效应物质，不进稀区平衡求解。物性来自已签核物质卡。
_CONC_ACID_ID = "sulfuric_acid_conc"
_CONC_ACID_CONC_MOL_L = 18.4  # 约 98% 质量分数，ρ=1.84 g/mL
_CONC_ACID_DENSITY_G_ML = 1.84
_WATER_DENSITY_G_ML = 1.0


def neutralization_heat(substances: list[dict[str, Any]],
                        ruleset: dict[str, Any] | None = None) -> dict[str, Any]:
    """强酸 + 强碱混合的绝热温升（错误操作后果，复用 ruleset 的 delta_h）。

    ΔT = |ΔH| × n_neutralized / (m_water × cp)
    n_neutralized = min(强酸 H+ mmol, 强碱 OH- mmol) / 1000
    m_water = 混合后总体积 × 水密度（1L≈1000g）——固定 1000g 会把 1L+1L 的
    温升高估一倍，违反事实零错，故按实际总体积折算。
    """
    ruleset = ruleset or load_ruleset()
    def _net(sub: dict[str, Any], table: dict[str, float]) -> float:
        coeff = table.get(sub.get("compound_id"))
        if not coeff:
            return 0.0
        return (float(sub.get("concentration_mol_L", 0.1))
                * float(sub.get("volume_L", 1.0)) * coeff * _MMOL_PER_MOL_L)

    acid_mmol = sum(_net(s, _STRONG_ACID_H) for s in substances)
    base_mmol = sum(_net(s, _STRONG_BASE_OH) for s in substances)
    n_mol = min(acid_mmol, base_mmol) / _MMOL_PER_MOL_L
    if n_mol <= 0:
        return {"outcome": "no_significant_change", "reason": "no strong acid/base pair"}

    rule = next((r for r in ruleset.get("reaction_rules", [])
                 if r.get("rule_id") == "strong_acid_strong_base"), None)
    if rule is None:
        return {"outcome": "degraded", "reason": "missing strong_acid_strong_base rule"}
    dh = float(rule["equilibrium"].get("delta_h_kj_mol", -55.84))  # kJ/mol
    # 指示剂为痕量探针，不计入水量（与 solve() 口径一致）
    reactive = [s for s in substances if s.get("compound_id") not in _INDICATOR_IDS]
    total_volume_L = sum(float(s.get("volume_L", 1.0)) for s in reactive)
    water_mass_g = max(total_volume_L, 1.0) * _WATER_DENSITY_G_PER_L
    delta_T = abs(dh) * 1000 * n_mol / (water_mass_g * _WATER_CP)
    return {
        "outcome": "solved",
        "reaction": "H+ + OH- = H2O",
        "delta_h_kj_mol": dh,
        "moles": round(n_mol, 6),
        "total_volume_L": round(total_volume_L, 4),
        "water_mass_g": round(water_mass_g, 4),
        "delta_T_K": round(delta_T, 4),
        "final_temperature_K": round(298.15 + delta_T, 4),
        "hazard": "强酸入水放热：须酸入水、缓慢搅拌，绝热条件下可致沸腾飞溅",
        "ruleset_version": ruleset.get("ruleset_version", "neutralization-r1"),
        "source": {"kind": "computed", "ref": "ruleset.strong_acid_strong_base.delta_h"},
    }


def dilution_heat(substances: list[dict[str, Any]], ruleset: dict[str, Any] | None = None,
                  addition_order: str = "acid_into_water") -> dict[str, Any]:
    """浓硫酸稀释的绝热温升与飞溅风险（错误操作后果，spec-003）。

    物理模型（严格分层，对齐 01 第五节）：
    - 事实层：稀释焓 ΔH 是状态函数，与加入方向无关；总放热 Q = n(H2SO4)·|ΔH|，
      整体绝热温升 ΔT = Q /(m_total·cp)，两种方向数值相同——浓硫酸入水整体温度同样急剧上升。
    - 安全层：飞溅由「加入顺序」派生——水入酸（water_into_acid）时水密度小浮于酸面，
      界面薄层吸收稀释热瞬间闪沸（flash boiling）、裹挟酸液飞溅；酸入水（acid_into_water）
      时酸沉底、热量分散于大水体，不飞溅。这是密度分层 + 局部传热的机制结论，
      不改变放热总量，表现层据此派生 splash 强度（近似，不进事实层）。
    """
    ruleset = ruleset or load_ruleset()
    rule = next((r for r in ruleset.get("reaction_rules", [])
                 if r.get("rule_id") == "sulfuric_acid_dilution"), None)
    if rule is None:
        return {"outcome": "degraded", "reason": "missing sulfuric_acid_dilution rule"}
    dh = float(rule["equilibrium"]["delta_h_kj_mol"])  # kJ/mol，负值放热

    acid = next((s for s in substances if s.get("compound_id") == _CONC_ACID_ID), None)
    if acid is None:
        return {"outcome": "no_significant_change", "reason": "no concentrated sulfuric acid"}
    a_vol_L = float(acid.get("volume_L", 1.0))
    a_conc = float(acid.get("concentration_mol_L", _CONC_ACID_CONC_MOL_L))
    n_mol = a_conc * a_vol_L
    acid_mass_g = a_vol_L * _CONC_ACID_DENSITY_G_ML * _WATER_DENSITY_G_PER_L

    # 水量：其他物质按体积折算为水（本体系只有水与浓硫酸）
    water_vol_L = sum(float(s.get("volume_L", 1.0)) for s in substances
                      if s.get("compound_id") != _CONC_ACID_ID)
    water_mass_g = water_vol_L * _WATER_DENSITY_G_PER_L
    total_mass_g = acid_mass_g + water_mass_g
    if total_mass_g <= 0:
        return {"outcome": "degraded", "reason": "non-positive mass"}

    q_kj = n_mol * abs(dh)
    delta_T = q_kj * 1000 / (total_mass_g * _WATER_CP)
    # 飞溅是安全层派生：由加入顺序这个可观测操作状态驱动，不改放热总量。
    splash_risk = addition_order == "water_into_acid"
    return {
        "outcome": "solved",
        "reaction": "H2SO4 = 2H+ + SO4-2",
        "delta_h_kj_mol": dh,
        "moles": round(n_mol, 6),
        "heat_released_kj": round(q_kj, 4),
        "total_mass_g": round(total_mass_g, 4),
        "delta_T_K": round(delta_T, 4),
        "final_temperature_K": round(298.15 + delta_T, 4),
        "addition_order": addition_order,
        "splash_risk": splash_risk,
        "hazard": ("水入浓硫酸：界面薄层闪沸、酸液飞溅（错误操作）" if splash_risk
                   else "酸入水：整体急剧升温，须缓慢沿壁加入并搅拌；热量分散不飞溅"),
        "ruleset_version": ruleset.get("ruleset_version", "neutralization-r1"),
        "source": {"kind": "computed", "ref": "ruleset.sulfuric_acid_dilution.delta_h"},
    }


def solve_heat(compound_ids: list[str] | None = None, ruleset: dict[str, Any] | None = None,
               substances: list[dict[str, Any]] | None = None,
               addition_order: str = "acid_into_water") -> dict[str, Any]:
    """错误操作后果热效应。浓硫酸稀释走 dilution_heat（方向相关的飞溅风险），
    其余强酸强碱中和走 neutralization_heat。兼容旧接口（compound_ids）。
    """
    if substances is None:
        substances = [
            {"compound_id": cid, "concentration_mol_L": 0.1, "volume_L": 1.0}
            for cid in compound_ids
        ]
    if any(s.get("compound_id") == _CONC_ACID_ID for s in substances):
        return dilution_heat(substances, ruleset, addition_order)
    return neutralization_heat(substances, ruleset)



# ============================ 气相平衡（spec-011） ============================

def _phreeqc_input_co2(totals: dict[str, float], temp_C: float, log_p_co2: float,
                       valences: dict[str, set[str]] | None = None) -> str:
    """带固定 CO₂ 分压的 SOLUTION 输入（EQUILIBRIUM_PHASES CO2(g)）。

    与 `_phreeqc_input` 的唯一差别是多了一行气相平衡：CO₂ 的溶解量由
    `p_CO2` 与溶液 pH 共同决定，而不是「全留在液相」。
    """
    lines = ["SOLUTION 1", f"-temp {temp_C}", "units mmol/kgw", "pH 7 charge"]
    lines += [f"{element} {mmol}" for element, mmol in totals.items()]
    lines += _zero_fill_valences(totals, valences)
    lines += ["EQUILIBRIUM_PHASES 1", f"CO2(g) {log_p_co2:.6f} 10", "SAVE SOLUTION 1", "END"]
    return "\n".join(lines) + "\n"


def _dissolved_c_mol_per_l(totals: dict[str, float], temp_C: float, root: Path | None,
                           solute_mass_per_L: float, log_p_co2: float) -> tuple[float, float]:
    """固定 p_CO2 求解一次，返回 (溶解总碳 mol/L, pH)。"""
    with _ENGINE_LOCK:
        pp = make_phreeq(root)
        _reset_engine(pp)
        pp.ip.run_string(_phreeqc_input_co2(totals, temp_C, log_p_co2, master_species(root)))
        err = pp.ip.get_error_string()
        if err:
            raise RuntimeError(" ".join(str(err).split()))
        lst = list(pp.ip.get_solution_list())
        sol = pp.get_solution(lst[-1] if lst else 1)
        c_mmol_per_kgw = float(sol.total_element("C"))
        density = float(sol.density)
        ph = float(sol.pH)
    water_kg_per_l = max(density - solute_mass_per_L / 1000.0, 1e-3)
    return c_mmol_per_kgw / 1000.0 * water_kg_per_l, ph


def solve_gas(system: dict[str, Any], ruleset: dict[str, Any] | None = None,
              root: Path | None = None) -> dict[str, Any]:
    """顶空气相平衡：给定溶液组成与顶空体积，算 CO₂ 分压与气相摩尔数。

    为什么需要单独一条路径：PHREEQC 的常规 SOLUTION 是**封闭**体系，碳酸盐加酸
    生成的 CO₂ 会全部留在液相里（以 H2CO3/HCO3- 形式），不会冒泡、不会憋压。
    真实烧杯是开放的、密闭瓶是有顶空的——所以按 `EQUILIBRIUM_PHASES CO2(g)` 固定
    分压求解，再对「气相摩尔 = 总碳 − 溶解碳」与「p = nRT/V」做一维二分。

    守恒口径：总碳来自物质卡的元素计量（碳酸盐/碳酸氢盐），不写死产气量；
    压力用理想气体；溶解碳的活度由 PHREEQC 与所选活度模型给出。
    """
    ruleset = ruleset or load_ruleset(root)
    container_id = system.get("container_id", "default")
    substances = system.get("substances", [])
    temp_K = float(system.get("temperature_K", 298.15))
    headspace_mL = float(system.get("headspace_mL", 0.0))
    totals, total_volume_L, solute_mass_per_L = _totals_for(substances, ruleset)
    total_c_mol = totals.get("C(4)", 0.0) / 1000.0 * total_volume_L
    base = {
        "schema_version": "st.gas_equilibrium.v1",
        "container_id": container_id,
        "total_carbon_mol": total_c_mol,
        "headspace_mL": headspace_mL,
        "outcome": "solved",
    }
    if total_c_mol <= 1e-12 or headspace_mL <= 0:
        return {**base, "p_co2_kPa": 0.0, "n_gas_mol": 0.0,
                "dissolved_c_mol": total_c_mol, "iterations": 0}

    v_head_m3 = headspace_mL / 1e6
    temp_C = temp_K - 273.15

    def residual(log_p: float) -> float:
        c_diss, _ = _dissolved_c_mol_per_l(totals, temp_C, root, solute_mass_per_L, log_p)
        p_pa = constants.STANDARD_ATMOSPHERE_PA * (10.0 ** log_p)
        gas_mol = total_c_mol - c_diss * total_volume_L
        # 气相摩尔不能超过该压力下顶空能容纳的量：超过即压力应更高
        return gas_mol - (p_pa * v_head_m3) / (constants.GAS_CONSTANT_J_PER_MOL_K * temp_K)

    lo, hi = -8.0, 3.0
    f_lo, f_hi = residual(lo), residual(hi)
    if f_lo <= 0:
        # 全部碳都能溶在液相（极少见：碱度极高），没有气相
        c_diss, ph = _dissolved_c_mol_per_l(totals, temp_C, root, solute_mass_per_L, lo)
        return {**base, "p_co2_kPa": 0.0, "n_gas_mol": 0.0,
                "dissolved_c_mol": c_diss * total_volume_L, "iterations": 1, "ph": ph}
    if f_hi > 0:
        hi = 6.0
    it = 0
    mid = lo
    ph = 7.0
    c_diss = total_c_mol
    for _ in range(22):
        mid = (lo + hi) / 2
        c_diss, ph = _dissolved_c_mol_per_l(totals, temp_C, root, solute_mass_per_L, mid)
        r = total_c_mol - c_diss * total_volume_L - (constants.STANDARD_ATMOSPHERE_PA * (10.0 ** mid) * v_head_m3) / (
            constants.GAS_CONSTANT_J_PER_MOL_K * temp_K)
        it += 1
        if abs(r) < max(1e-9, total_c_mol * 1e-6):
            break
        if r > 0:
            lo = mid
        else:
            hi = mid
    p_pa = constants.STANDARD_ATMOSPHERE_PA * (10.0 ** mid)
    n_gas = (p_pa * v_head_m3) / (constants.GAS_CONSTANT_J_PER_MOL_K * temp_K)
    return {
        **base,
        "p_co2_kPa": p_pa / 1000.0,
        "n_gas_mol": n_gas,
        "dissolved_c_mol": max(0.0, total_c_mol - n_gas),
        "ph": ph,
        "iterations": it,
        "source": {"kind": "solver", "ref": "phreeqpython/minteq.dat.snapshot + EQUILIBRIUM_PHASES CO2(g)"},
    }
