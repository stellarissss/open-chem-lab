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
import re
import threading
from pathlib import Path
from typing import Any

from phreeqpython import PhreeqPython
import phreeqpython as _phreeqpython_pkg

from . import complexity, constants, electrochem, kinetics
from .paths import repo_root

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
    # 单一口径：容器读 ST_REPO_ROOT，本地按事实层标记上溯（paths.repo_root）。
    # 旧实现这里内联、constants/colorimetry 却硬编码 parents[4]，容器里后者直接崩。
    return repo_root()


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
                   ph: float | None = 7.0, ionic_strength: float = 0.0) -> dict[str, Any]:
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


def signed_redox_couples(ruleset: dict[str, Any]) -> list[dict[str, Any]]:
    """已签核电对（spec-017 / D-017-08）：电对是 redox 数据原语，pending 只登记不进实现。"""
    out: list[dict[str, Any]] = []
    for c in ruleset.get("redox_couples") or []:
        if isinstance(c, dict) and c.get("signoff") == "signed":
            out.append(c)
    return out


def independent_redox_compounds(ruleset: dict[str, Any]) -> set[str]:
    """独立有机电势路径的还原态化合物 id（如 ascorbic_acid）：不进 PHREEQC 元素账，
    但须被 solve() 的覆盖检查放行——它由电对数据（不是 element_composition）声明。"""
    return {str(c.get("reduced_species")) for c in signed_redox_couples(ruleset)
            if c.get("path") == "independent_organic" and c.get("reduced_species")}


# 反应物/产物“在场”判据：低于 1e-6 mmol/L（=1e-9 mol/L，与物种出口阈值同量级）按缺省处理。
_REDOX_PRESENT_MMOL = 1e-6
# 低于该净转化（mmol/L）按「无显著反应」出口，避免活度下限造成的天文数字小根被当成反应。
_REDOX_SIGNIFICANT_MMOL = 1e-6
# 一对相遇的多轮上限（多种电对竞争时逐对推进）；下限 8，电对更多时按 3×电对数放大。
_REDOX_MAX_ROUNDS = 8
# 一次 solve 内 PHREEQC 试探求解上限（每轮二分 ~15-25 次）：超限按收敛失败降级，不挂死。
# 120 为 4 电对基线；电对更多时按 60×电对数放大（6 对=360），保证多电对竞争能收敛。
_REDOX_SOLVE_BUDGET = 120
_REDOX_BUDGET_PER_COUPLE = 60
_REDOX_ROUNDS_PER_COUPLE = 3


def _independent_amounts(substances: list[dict[str, Any]],
                         total_volume_L: float) -> dict[str, float]:
    """substances 中化合物在混合液里的浓度（mol/L，按总体积归一）。"""
    out: dict[str, float] = {}
    if total_volume_L <= 0:
        return out
    for s in substances:
        cid = str(s.get("compound_id") or "")
        if not cid:
            continue
        try:
            conc = float(s.get("concentration_mol_L", 0.0) or 0.0)
            vol = float(s.get("volume_L", 0.0) or 0.0)
        except (TypeError, ValueError):
            continue
        if conc > 0 and vol > 0:
            out[cid] = out.get(cid, 0.0) + conc * vol / total_volume_L
    return out


def _couple_presence(couple: dict[str, Any], totals: dict[str, float],
                     indep_state: dict[str, dict[str, float]]
                     ) -> tuple[bool, bool, float, float]:
    """电对的在场状态与可转移上限（按该电对自身半反应式的进度 mmol/L）。

    返回 (oxidized_present, reduced_present, oxidized_extent_avail, reduced_extent_avail)。
    在场只看**显式价态总量**（totals）和实际加入的化合物——不看 PHREEQC 的数值尾迹物种。
    """
    if couple.get("path") == "independent_organic":
        red_id = str(couple.get("reduced_species") or "")
        st = indep_state.get(red_id) or {}
        amount_mmol = max(0.0, float(st.get("reduced", 0.0)) * 1000.0)
        red_coeff = max(float(couple.get("reduced_species_coeff", 1.0)), 1e-12)
        avail = amount_mmol / red_coeff
        return False, amount_mmol > _REDOX_PRESENT_MMOL, 0.0, avail
    ox_key = str(couple.get("oxidized_element") or "")
    red_key = str(couple.get("reduced_element") or "")
    ext = max(float(couple.get("extent_element_mol", 1.0)), 1e-12)
    ox_t = max(0.0, float(totals.get(ox_key, 0.0) or 0.0))
    red_t = max(0.0, float(totals.get(red_key, 0.0) or 0.0))
    return (ox_t > _REDOX_PRESENT_MMOL, red_t > _REDOX_PRESENT_MMOL,
            ox_t / ext, red_t / ext)


def _species_activity(snap: SolutionSnapshot, species_id: str) -> float:
    if not species_id:
        return 0.0
    try:
        return float(snap.activity(species_id))
    except Exception:
        return 0.0


def _couple_activities(couple: dict[str, Any], snap: SolutionSnapshot,
                       indep_state: dict[str, dict[str, float]], red_extent_mmol: float
                       ) -> tuple[float, float]:
    """电对的 (a_oxidized, a_reduced)。

    aqueous_network：取 PHREEQC 实际活度（试探解已按试探总量重新平衡）；
    independent_organic：无 PHREEQC 物种，按理想活度（=浓度）由物料衡算给出，
    `red_extent_mmol` > 0 表示该电对被还原（生成还原态）、< 0 表示被氧化。
    """
    if couple.get("path") == "independent_organic":
        red_id = str(couple.get("reduced_species") or "")
        st = indep_state.get(red_id) or {}
        base_red = max(0.0, float(st.get("reduced", 0.0)))
        base_ox = max(0.0, float(st.get("oxidized", 0.0)))
        red_ct = float(couple.get("reduced_species_coeff", 1.0))
        ox_ct = float(couple.get("oxidized_species_coeff", 1.0))
        # red_extent_mmol > 0 = 该电对被还原（还原态生成、氧化态消耗）；< 0 = 被氧化（相反）
        c_red = max(electrochem.ACTIVITY_FLOOR, base_red + red_extent_mmol * red_ct / 1000.0)
        c_ox = max(electrochem.ACTIVITY_FLOOR, base_ox - red_extent_mmol * ox_ct / 1000.0)
        return c_ox, c_red
    return (_species_activity(snap, str(couple.get("oxidized_species") or "")),
            _species_activity(snap, str(couple.get("reduced_species") or "")))


class _RedoxBudgetError(RuntimeError):
    pass


def _redox_equilibrium(system: dict[str, Any], totals: dict[str, float],
                       ruleset: dict[str, Any], total_volume_L: float,
                       temp_C: float, root: Path | None, solute_mass_per_L: float,
                       temp_K: float = 298.15
                       ) -> tuple[list[dict[str, Any]], dict[str, float]]:
    """电对相遇的瞬时平衡（spec-017 / D-017-08 ~ D-017-10）。

    流程（无时间轴、无 teaching）：
      1. 从已签核电对里找「氧化态在场」×「还原态在场」的有序对（高电势者作氧化剂）；
      2. 每个候选对以 PHREEQC 实测活度算条件电势 ΔE = E_ox − E_red（能斯特，25 ℃）；
         ΔE ≤ 0 → 诚实出口 direction=none；
      3. ΔE > 0 的对按 ΔE 从大往小推进：在 [0, max_extent] 上二分求 ΔE(ξ)→0 的根
         （每个试探点都重新跑 PHREEQC 平衡拿真实活度/pH，不用理想近似），
         若到上限仍 ΔE>0 则该反应物耗尽；电子守恒换算另一电对的进度；
      4. 按半反应系数同步改元素总量（同一元素在价态键间转移；独立有机电对不碰元素账），
         质子交换按 m_H·ξ 结算进报告（`protons_exchanged` 是半反应计量账，释放为正/消耗为负，
         不是游离 H⁺ 浓度差；pH 变化由 PHREEQC 电荷平衡对实际总量求解给出，方向与符号一致）；
      5. 多电对竞争时逐对推进并重算，直到没有 ΔE>0 的可反应对或达到轮次上限。

    返回 (redox 出口记录列表, 更新后的 totals)。
    """
    couples = signed_redox_couples(ruleset)
    if not couples:
        return [], totals
    max_rounds = max(_REDOX_MAX_ROUNDS, _REDOX_ROUNDS_PER_COUPLE * len(couples))
    trial_budget = max(_REDOX_SOLVE_BUDGET, _REDOX_BUDGET_PER_COUPLE * len(couples))
    indep_amounts = _independent_amounts(system.get("substances") or [], total_volume_L)
    # 每个独立有机还原态化合物一份显式物料：还原态（化合物）/ 氧化态（虚拟产物）。
    # 只在本次 solve 内随多轮竞争递减（求解器无状态，输入不因求解而改写）。
    indep_state: dict[str, dict[str, float]] = {
        cid: {"reduced": conc, "oxidized": 0.0} for cid, conc in indep_amounts.items()
    }
    # 只有 independent_organic 电对的还原态来自 substances；其余电对只看显式价态总量。
    current = dict(totals)
    reports: dict[tuple[str, str], dict[str, Any]] = {}
    solve_count = 0
    snap_cache: dict[tuple[tuple[str, float], ...], SolutionSnapshot] = {}

    def _totals_key(t: dict[str, float]) -> tuple[tuple[str, float], ...]:
        return tuple(sorted((k, round(float(v), 12)) for k, v in t.items()))

    def _snapshot(t: dict[str, float]) -> SolutionSnapshot:
        nonlocal solve_count
        key = _totals_key(t)
        cached = snap_cache.get(key)
        if cached is not None:
            return cached
        solve_count += 1
        if solve_count > trial_budget:
            raise _RedoxBudgetError(f"redox trial solves exceed budget {trial_budget}")
        snap, _mol, _si, _rel, _ph0 = _run_engine_bootstrap(
            t, temp_C, root, solute_mass_per_L)
        snap_cache[key] = snap
        return snap

    def _with_deltas(base: dict[str, float], deltas: dict[str, float]) -> dict[str, float]:
        out = dict(base)
        for k, dv in deltas.items():
            out[k] = max(0.0, float(out.get(k, 0.0) or 0.0) + float(dv))
        return out

    for _round in range(max_rounds + 1):
        # 1) 本轮候选对：氧化态在场 × 还原态在场的不同电对（A 氧化剂 → B 还原剂）
        states: dict[str, tuple[bool, bool, float, float]] = {}
        for c in couples:
            states[str(c["couple_id"])] = _couple_presence(c, current, indep_state)
        # 每个无序电对只取「在场形态支持」的取向；两种取向都成立时取电势差更大的那个，
        # 不把同一对倒过来再报一条 none（那只是同一平衡的镜像）。
        candidates: list[tuple[dict[str, Any], dict[str, Any]]] = []
        for i in range(len(couples)):
            for j in range(i + 1, len(couples)):
                a, b = couples[i], couples[j]
                oa = states[str(a["couple_id"])]
                ob = states[str(b["couple_id"])]
                orient: list[tuple[dict[str, Any], dict[str, Any]]] = []
                if oa[0] and ob[1]:
                    orient.append((a, b))
                if ob[0] and oa[1]:
                    orient.append((b, a))
                candidates.extend(orient)
        if not candidates:
            break

        # 2) 初始态（当前 totals）快照与每对 ΔE
        base_snap = _snapshot(current)
        ph0_now = float(base_snap.pH)
        evaluations: dict[tuple[str, str], tuple[float, float, float]] = {}
        for a, b in candidates:
            aox, ared = _couple_activities(a, base_snap, indep_state, 0.0)
            box, bred = _couple_activities(b, base_snap, indep_state, 0.0)
            e_ox, e_red, de = electrochem.delta_e(
                a, b, a_ox_of_ox=aox, a_red_of_ox=ared,
                a_ox_of_red=box, a_red_of_red=bred, ph=ph0_now, temperature_K=temp_K)
            evaluations[(str(a["couple_id"]), str(b["couple_id"]))] = (e_ox, e_red, de)

        # 同一无序对若两种取向都在候选里（两电对各两态都在场），只保留 ΔE 较大的取向
        pair_groups: dict[frozenset[str], list[tuple[str, str]]] = {}
        for key in evaluations:
            pair_groups.setdefault(frozenset(key), []).append(key)
        for keys in pair_groups.values():
            if len(keys) > 1:
                keep = max(keys, key=lambda k: evaluations[k][2])
                for k in keys:
                    if k != keep:
                        evaluations.pop(k, None)

        positive = [(key, val) for key, val in evaluations.items()
                    if val[2] > electrochem.DELTA_E_TOL_V]
        if not positive:
            # 3b) 所有候选对 ΔE ≤ 容差：不反应，留下诚实出口（direction=none）。
            # 已经在前面轮次反应过的无序对（及其镜像取向）不再重复记：那是同一平衡的残差。
            reported_pairs = {frozenset(k) for k in reports}
            for (aid, bid), (e_ox, e_red, de) in evaluations.items():
                k = (aid, bid)
                if k in reports or frozenset(k) in reported_pairs:
                    continue
                reports[k] = {
                    "oxidant_couple": aid,
                    "reductant_couple": bid,
                    "E_ox": round(e_ox, 6),
                    "E_red": round(e_red, 6),
                    "delta_E": round(de, 6),
                    "direction": "none",
                    "limit": "none",
                    "converted_mmol_per_L": 0.0,
                    "protons_exchanged": 0.0,
                }
            break

        # 取 ΔE 最大的候选对推进
        (aid, bid), _val = max(positive, key=lambda kv: kv[1][2])
        ca = next(c for c in couples if c["couple_id"] == aid)
        cb = next(c for c in couples if c["couple_id"] == bid)
        n_a = float(ca["n_electrons"])
        n_b = float(cb["n_electrons"])
        ox_avail_a = states[aid][2]
        red_avail_b = states[bid][3]
        max_extent_ox = min(ox_avail_a, red_avail_b * n_b / n_a)
        if max_extent_ox <= _REDOX_SIGNIFICANT_MMOL:
            # 上限太小，按无显著反应处理，不再消耗预算
            k = (aid, bid)
            if k not in reports:
                e_ox, e_red, de = evaluations[k]
                reports[k] = {
                    "oxidant_couple": aid, "reductant_couple": bid,
                    "E_ox": round(e_ox, 6), "E_red": round(e_red, 6),
                    "delta_E": round(de, 6), "direction": "none", "limit": "none",
                    "converted_mmol_per_L": 0.0, "protons_exchanged": 0.0,
                }
            break
        oxidant_limiting = (ox_avail_a * n_a <= red_avail_b * n_b)

        last_eval: dict[str, Any] = {}

        def evaluate(extent: float) -> float:
            """试探进度 ξ_A（mmol/L）→ ΔE；每次都用 PHREEQC 重新平衡后的真实活度。"""
            trial = _with_deltas(current, electrochem.extent_transfer(ca, cb, extent))
            snap_t = _snapshot(trial)
            ph_t = float(snap_t.pH)
            red_extent_b = -extent * n_a / n_b
            aox_t, ared_t = _couple_activities(ca, snap_t, indep_state, extent)
            box_t, bred_t = _couple_activities(cb, snap_t, indep_state, red_extent_b)
            e_ox_t, e_red_t, de_t = electrochem.delta_e(
                ca, cb, a_ox_of_ox=aox_t, a_red_of_ox=ared_t,
                a_ox_of_red=box_t, a_red_of_red=bred_t, ph=ph_t, temperature_K=temp_K)
            last_eval["e_ox"], last_eval["e_red"], last_eval["de"] = e_ox_t, e_red_t, de_t
            return de_t

        extent, limit = electrochem.solve_extent(evaluate, max_extent_ox)
        if extent <= _REDOX_SIGNIFICANT_MMOL:
            # 平衡根在天文数字小处（活度下限造成）→ 按无显著净转化出口
            e_ox0, e_red0 = evaluations[(aid, bid)][0], evaluations[(aid, bid)][1]
            reports[(aid, bid)] = {
                "oxidant_couple": aid, "reductant_couple": bid,
                "E_ox": round(e_ox0, 6), "E_red": round(e_red0, 6),
                "delta_E": round(e_ox0 - e_red0, 6), "direction": "none", "limit": "none",
                "converted_mmol_per_L": 0.0, "protons_exchanged": 0.0,
            }
            break
        if limit == "depleted":
            limit = "oxidant_depleted" if oxidant_limiting else "reductant_depleted"

        deltas = electrochem.extent_transfer(ca, cb, extent)
        current = _with_deltas(current, deltas)
        protons = electrochem.protons_exchanged(ca, cb, extent)
        # 独立有机电对：同步物料衡算（还原态消耗、氧化态产物生成），供本轮之后的多轮竞争
        red_extent_b = extent * n_a / n_b
        for couple, r_ext in ((ca, extent), (cb, -red_extent_b)):
            if couple.get("path") == "independent_organic":
                rid = str(couple.get("reduced_species") or "")
                st = indep_state.setdefault(rid, {"reduced": 0.0, "oxidized": 0.0})
                rc = float(couple.get("reduced_species_coeff", 1.0))
                oc = float(couple.get("oxidized_species_coeff", 1.0))
                st["reduced"] = max(0.0, st["reduced"] + r_ext * rc / 1000.0)
                st["oxidized"] = max(0.0, st["oxidized"] - r_ext * oc / 1000.0)
        # 最终状态的条件电势（在收敛后的总量上重算一次，供出口）
        final_snap = _snapshot(current)
        final_ph = float(final_snap.pH)
        aox_f, ared_f = _couple_activities(ca, final_snap, indep_state, 0.0)
        box_f, bred_f = _couple_activities(cb, final_snap, indep_state, 0.0)
        e_ox_f, e_red_f, de_f = electrochem.delta_e(
            ca, cb, a_ox_of_ox=aox_f, a_red_of_ox=ared_f,
            a_ox_of_red=box_f, a_red_of_red=bred_f, ph=final_ph, temperature_K=temp_K)
        prev = reports.get((aid, bid))
        prev_converted = float(prev.get("converted_mmol_per_L", 0.0)) if prev else 0.0
        prev_protons = float(prev.get("protons_exchanged", 0.0)) if prev else 0.0
        reports[(aid, bid)] = {
            "oxidant_couple": aid,
            "reductant_couple": bid,
            "E_ox": round(e_ox_f, 6),
            "E_red": round(e_red_f, 6),
            "delta_E": round(de_f, 6),
            "direction": "oxidant_reduced",
            "limit": limit,
            "converted_mmol_per_L": round(prev_converted + extent, 9),
            "protons_exchanged": round(prev_protons + protons, 9),
        }

    return list(reports.values()), current


def _totals_for(substances: list[dict[str, Any]], ruleset: dict[str, Any]
                ) -> tuple[dict[str, float], float, float]:
    """物质列表 → (元素总量 mmol/L, 总体积 L, 溶质质量 g/L)。

    浓度按各自体积折成摩尔数后除以总体积归一（pH 是强度量，与绝对体积无关）；
    溶剂只贡献体积；指示剂是痕量探针，不参与元素统计。
    计量来自事实层卡（element_composition），代码里不再有物质→元素表。
    惰性非水液相（018：与水不互溶、无元素计量的液相）自成一层，不进水相体积归一——
    否则往水里浮一层油会把盐浓度「稀释」，那是把两相当成单相才会有的结果。
    """
    inert_liq = inert_liquid_cards(ruleset)
    reactive = [s for s in substances
                if s["compound_id"] not in _INDICATOR_IDS
                and s["compound_id"] not in inert_liq]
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


def inert_liquid_cards(ruleset: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """惰性非水液相索引（018 返修）：与水不互溶、无元素计量、不进水相平衡的液体。

    判据全部来自事实层，不逐物质点名：
      `playable: true` + `properties.phase == "liquid"`
      + `properties.immiscible_with` 含 `"water"`（物性卡声明它不和水混溶）
      + 无 `element_composition`（不提供可溶元素，不参与水相 pH/活度）
      + 非溶剂特例（water）/指示剂/氧化还原独立相/沉淀/计量终态反应物

    为什么需要它：这些卡以前在 solve 入口被判成 `out-of-coverage`——玩家把矿物油
    浮在水上，系统回答「覆盖外物质」。真实答案是**两相共存**：油相自成一层，
    水相照常算 pH/平衡，油体积不参与水相稀释归一；出口如实列出 `inert_liquids`。
    分层几何（密度/界面张力/折射率）由 phenomena 从同一张卡的 properties 派生。
    """
    element_map = element_compositions(ruleset)
    indep_redox = independent_redox_compounds(ruleset)
    endpoint_reactants = set()
    for r in ruleset.get("reaction_rules") or []:
        ep = r.get("endpoint") or {}
        endpoint_reactants.update((ep.get("reactants_compounds") or {}).keys())
    out: dict[str, dict[str, Any]] = {}
    for c in ruleset.get("compounds", []):
        cid = str(c.get("compound_id") or "")
        if not cid or cid in _SOLVENT_IDS or cid in _INDICATOR_IDS:
            continue
        if cid in element_map or cid in indep_redox or cid in endpoint_reactants:
            continue
        props = c.get("properties") or {}
        if c.get("playable") is not True or props.get("phase") != "liquid":
            continue
        imm = props.get("immiscible_with")
        if not (isinstance(imm, list) and "water" in imm):
            continue
        density = props.get("density_g_ml")
        if density is None:
            continue
        out[cid] = {
            "compound_id": cid,
            "names": c.get("names") or {},
            "density_g_ml": float(density),
            "refractive_index": props.get("refractive_index"),
            "surface_tension_mN_m": props.get("surface_tension_mN_m"),
            "viscosity_mPa_s": props.get("viscosity_mPa_s"),
            "immiscible_with": list(imm),
            "liquid_color": str((c.get("presentation") or {}).get("solution_color") or ""),
        }
    return out


def _inert_liquid_charge(substances: list[dict[str, Any]],
                         inert_liq: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    """惰性非水液相的投料量与出处（数据驱动，不猜）。"""
    rows: list[dict[str, Any]] = []
    for sub in substances:
        card = inert_liq.get(str(sub.get("compound_id")))
        if card is None:
            continue
        vol_l = float(sub.get("volume_L") or 0.0)
        rows.append({
            "compound_id": card["compound_id"],
            "volume_mL": round(vol_l * 1000.0, 4),
            "density_g_ml": card["density_g_ml"],
            "immiscible_with": card["immiscible_with"],
            "basis": "immiscible_with water; phase=liquid; no aqueous elemental composition",
        })
    return rows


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
    indep_redox = independent_redox_compounds(ruleset)
    inert = inert_solid_cards(ruleset)
    inert_liq = inert_liquid_cards(ruleset)
    for sub in substances:
        cid = sub.get("compound_id")
        allowed = (cid in element_map or cid in _INDICATOR_IDS
                   or cid in _SOLVENT_IDS or cid in indep_redox or cid in inert
                   or cid in inert_liq)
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
    # 惰性在场固相/非水液相（不溶/不互溶、无计量、不参与水相平衡）：必须在出口里如实列出，
    # 否则「加了 MnO₂ / 浮了一层油却什么都没发生」会变成沉默而不是结论。
    inert_rows = _inert_charge(substances, inert)
    inert_liq_rows = _inert_liquid_charge(substances, inert_liq)
    if total_volume_L <= 0:
        if inert_liq_rows:
            # 纯油相（没有任何水相体积）：水相平衡不适用，但油相在场这件事必须如实说。
            detail = "；".join(f"{r['compound_id']} {r['volume_mL']} mL" for r in inert_liq_rows)
            # 无水相：非水液体不存在 pH，出口 ph=null（契约允许 nullable），绝不伪造 7.0（N3）。
            out = _empty_outcome(container_id, ruleset_version, "no_significant_change",
                                 reason=f"inert liquids only (no aqueous phase): {detail}",
                                 ph=None, ionic_strength=0.0)
            out["inert_liquids"] = inert_liq_rows
            if inert_rows:
                out["inert_solids"] = inert_rows
            return out
        return _empty_outcome(container_id, ruleset_version, "degraded",
                              confidence=0.2, reason="non-positive reactive volume")
    # 「没有可反应溶质」不等于「没有 pH」：水的自电离带温度依赖（0 ℃ 7.45 / 25 ℃ 7.00 / 100 ℃ 6.02）。
    # 早先这里把 ph 写死 7.0，纯水在 0/100 ℃ 的黄金用例就永远是错的——出口说「无变化」是对的，
    # 读数错是另一回事。走 solve_pure_water（PHREEQC 原生 SOLUTION + -temp，带 delta_h）。
    pw_ph, pw_i = 7.0, 0.0  # 求解失败兜底：中性 pH 初值（下面立即被 solve_pure_water 覆盖；定义值非化学事实）
    try:
        _pw = solve_pure_water(float(temp_K) - 273.15, root)
        pw_ph, pw_i = float(_pw.pH), float(_pw.I)
    except Exception:  # 引擎不可用时退回 7.0，但出口仍是「无显著变化」，不伪造温度依赖
        pass
    if not totals:
        # 只有溶剂（与惰性固体/惰性非水液相）：没有元素进入平衡，这是「没有可观测反应」而不是「覆盖外」。
        # 原因逐条取自卡的溶解度/不互溶依据（数据驱动，不写死化学解释）。
        if inert_rows or inert_liq_rows:
            parts: list[str] = []
            if inert_rows:
                parts.append("；".join(
                    f"{r['formula'] or r['compound_id']} 不溶（{r['basis']}）" for r in inert_rows))
            if inert_liq_rows:
                parts.append("；".join(
                    f"{r['compound_id']} {r['volume_mL']} mL 不与水混溶（{r['basis']}）"
                    for r in inert_liq_rows))
            detail = "；".join(parts)
            prefix = ("inert solids + liquids only: " if inert_rows and inert_liq_rows
                      else ("inert solids only: " if inert_rows else "inert liquids only: "))
            out = _empty_outcome(container_id, ruleset_version, "no_significant_change",
                                 reason=f"{prefix}{detail}",
                                 ph=pw_ph, ionic_strength=pw_i)
            if inert_rows:
                out["inert_solids"] = inert_rows
            if inert_liq_rows:
                out["inert_liquids"] = inert_liq_rows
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

    temp_C = temp_K - 273.15

    # 电对相遇的瞬时平衡（spec-017 / D-017-08~10）：只作用于**留在溶液里**的氧化剂——
    # 已经沉淀的铁不参与（固相还原是表面过程，本切片不建模）。求解器算出价态转移量、
    # 质子收支后改元素总量，之后的 pH、水解分配与颜色全部按新的价态比例重新算。
    # 无已签核电对相遇时直接原样返回，不额外跑引擎。
    try:
        redox, totals = _redox_equilibrium(
            system, totals, ruleset, total_volume_L, temp_C, root, solute_mass_per_L, temp_K)
    except _RedoxBudgetError as exc:
        return _empty_outcome(container_id, ruleset_version, "degraded",
                              confidence=0.4, reason=f"redox budget: {exc}")
    except electrochem.NonMonotonicError as exc:
        return _empty_outcome(container_id, ruleset_version, "degraded",
                              confidence=0.4, reason=f"redox non-monotonic: {exc}")
    except Exception as exc:  # 试探求解不收敛 → 诚实降级
        return _empty_outcome(container_id, ruleset_version, "degraded",
                              confidence=0.4, reason=f"redox non-convergence: {exc}")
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

    # 数值噪声清理（017 泛化自 015 的 redox 产物清理）：EQUILIBRIUM_PHASES 内部会为满足
    # 相平衡与电中性做一次再平衡，即使显式写了 `Fe(+2) 0`，仍会漏出 ~1.5e-7 mol/L 的 Fe(II)。
    # 那不是玩家加的、也不是电对转移出来的——按「该价态没有显式输入也没有显式转移
    # = 它为零」的口径剔除。否则面板会显示「我没加还原剂，怎么冒出来二价铁」。
    # 有显式输入（如 FeCl2）或电对确实转移了量时，totals 里就有该价态键，一律保留。
    for c in signed_redox_couples(ruleset):
        if c.get("path") == "independent_organic":
            continue
        for sp_key, el_key in (("oxidized_species", "oxidized_element"),
                               ("reduced_species", "reduced_element")):
            sp_id = str(c.get(sp_key) or "")
            count_key = str(c.get(el_key) or "")
            if not sp_id or not count_key or float(totals.get(count_key, 0.0) or 0.0) > 0:
                continue
            species = [s for s in species
                       if not (s["species_id"] == sp_id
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
    # 适用性判定：反应物物种都在体系里才判。redox 不再走反应规则（017：电对原语驱动，
    # 记录在 redox[]），所以这里只有一套判据。
    def _rule_applies(r: dict[str, Any]) -> bool:
        if not r.get("kinetics"):
            return False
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
    if inert_liq_rows:
        # 在场但不进平衡的非水液相：水相读数照常，油相作为独立层如实列出。
        result["inert_liquids"] = inert_liq_rows
    if redox:
        # 电对相遇的瞬时平衡记录（017）：条件电势、方向、限度、转化量与质子收支。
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

    v_head_m3 = headspace_mL / 1e6  # mL→m³ 单位换算（1e6 = 10⁶，量纲常数非化学事实）
    temp_C = temp_K - 273.15

    def residual(log_p: float) -> float:
        c_diss, _ = _dissolved_c_mol_per_l(totals, temp_C, root, solute_mass_per_L, log_p)
        p_pa = constants.STANDARD_ATMOSPHERE_PA * (10.0 ** log_p)
        gas_mol = total_c_mol - c_diss * total_volume_L
        # 气相摩尔不能超过该压力下顶空能容纳的量：超过即压力应更高
        return gas_mol - (p_pa * v_head_m3) / (constants.GAS_CONSTANT_J_PER_MOL_K * temp_K)

    lo, hi = -8.0, 3.0  # log10(p_CO2) 二分搜索边界（算法骨架，覆盖 -8…3 的 p 范围；非化学事实）
    f_lo, f_hi = residual(lo), residual(hi)
    if f_lo <= 0:
        # 全部碳都能溶在液相（极少见：碱度极高），没有气相
        c_diss, ph = _dissolved_c_mol_per_l(totals, temp_C, root, solute_mass_per_L, lo)
        return {**base, "p_co2_kPa": 0.0, "n_gas_mol": 0.0,
                "dissolved_c_mol": c_diss * total_volume_L, "iterations": 1, "ph": ph}
    if f_hi > 0:
        hi = 6.0  # 二分上界扩展（算法骨架：高碱度时 p 可能超出 3，非化学事实）
    it = 0
    mid = lo
    ph = 7.0  # pH 迭代初值占位（二分中每次由 _dissolved_c_mol_per_l 覆盖；定义值非化学事实）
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
