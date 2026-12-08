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
# 关注物种（面板与现象派生只需要这些；其余留在求解内核里，不铺满推送体）。
# 电荷守恒断言只统计以 + / - 结尾的单价物种，多价物种（Ca+2）不计入，故不破坏既有断言。
_KEEP_SPECIES = {
    "H+", "OH-", "Na+", "K+", "Cl-", "NO3-", "NH4+", "NH3", "Acetate", "HAc",
    "Ca+2", "Cu+2", "CuOH+", "SO4-2", "HSO4-", "HCO3-", "CO3-2", "NaHCO3", "CaSO4", "CaCO3",
    "H2CO3", "CO2",
    # 014 沉淀体系：银、钡、铁的水合/络合物种（面板要看得到「银去哪了」）
    "Ag+", "AgCl", "AgCl2-", "AgCl3-2", "AgCl4-3", "Ag(NH3)+", "Ag(NH3)2+", "AgOH",
    "Ba+2", "BaSO4", "BaOH+",
    "Fe+3", "FeOH+2", "Fe(OH)2+", "Fe(OH)3", "Fe(OH)4-", "Fe2(OH)2+4", "Fe3(OH)4+5",
}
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


def _phreeqc_input(totals: dict[str, float], temp_C: float,
                   phases: list[tuple[str, float]] | None = None) -> str:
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
    lines = ["SOLUTION 1", f"-temp {temp_C}", "units mmol/kgw", "pH 7 charge"]
    lines += [f"{element} {mmol}" for element, mmol in totals.items()]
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
                   confidence: float | None = None, reason: str = "") -> dict[str, Any]:
    result: dict[str, Any] = {
        "schema_version": "st.solution_speciation.v1",
        "speciation_id": hashlib.sha256(
            f"{container_id}:{outcome}:{reason}".encode("utf-8")
        ).hexdigest()[:16],
        "container_id": container_id,
        "species": [],
        "ph": 7.0,
        "ionic_strength": 0.0,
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
                     phases: list[tuple[str, float]] | None = None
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
        pp.ip.run_string(_phreeqc_input(totals, temp_C, valid))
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


def _run_engine(totals: dict[str, float], temp_C: float, root: Path | None,
                solute_mass_per_L: float, database: str | None = None,
                database_dir: Path | None = None) -> SolutionSnapshot:
    """兼容入口：只要读数快照（纯水/常规求解）。"""
    snap, _mol, _si, _related = _run_engine_full(
        totals, temp_C, root, solute_mass_per_L, database, database_dir)
    return snap


def _species_rows(snap: SolutionSnapshot, solute_mass_per_L: float) -> list[dict[str, Any]]:
    """物种 mol/kgw → mol/L。

    每升溶液含水千克数由质量守恒直接给出：m_water_per_L = ρ − m_solute_per_L
    （溶质总质量来自输入、配平不改变总质量）。稀区该系数≈1、浓区不可忽略，
    写死 1.0 会让 5 mol/L 体系的浓度偏高一成。活度是量纲一量（γ·m/m°），原值输出。
    """
    water_kg_per_L = max(snap.density - solute_mass_per_L / 1000.0, 1e-3)
    return [
        {
            "species_id": sp,
            # phreeqpython 的 molality 以 mmol/kgw 给出（add_solution 的 units 口径）
            "concentration_mol_L": snap.molality(sp) / 1000.0 * water_kg_per_L,
            "activity": snap.activity(sp),
        }
        for sp in snap.species
        if sp in _KEEP_SPECIES
    ]


def element_compositions(ruleset: dict[str, Any]) -> dict[str, dict[str, float]]:
    """物质 → PHREEQC 元素计量（014：唯一来源是 compound 卡的 properties.element_composition）。"""
    out: dict[str, dict[str, float]] = {}
    for c in ruleset.get("compounds", []):
        props = c.get("properties") or {}
        comp = props.get("element_composition")
        if isinstance(comp, dict) and comp:
            out[str(c["compound_id"])] = {str(k): float(v) for k, v in comp.items()}
    return out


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
        solute_mass_g += n_mol * molar_mass.get(cid, 0.0)
    return totals, total_volume_L, solute_mass_g / total_volume_L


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
    for sub in substances:
        cid = sub.get("compound_id")
        allowed = cid in element_map or cid in _INDICATOR_IDS or cid in _SOLVENT_IDS
        if cid not in playable or not allowed:
            return _empty_outcome(container_id, ruleset_version, "no_significant_change",
                                  reason=f"out-of-coverage: {cid}")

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
    try:
        # 第一遍：不带沉淀相，拿到「该溶液实际相关的相」——只把卡上有的相当候选，
        # 不把全库塞进 EQUILIBRIUM_PHASES（也不必为此付两次求解的代价：
        # 基线体系相关相与卡无交集时直接采用这一遍的解）。
        snap, _m0, _si0, related = _run_engine_full(totals, temp_C, root, solute_mass_per_L)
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
            snap, phase_mol, phase_si, _related2 = _run_engine_full(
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
    species = _species_rows(snap, solute_mass_per_L)

    # 错误操作后果：强酸+强碱混合的中和放热回写 temperature_K，
    # 使状态派生能产出 temperature_change 现象（"错误混合入求解"）。
    heat = neutralization_heat(substances, ruleset)
    final_temp_K = heat["final_temperature_K"] if heat["outcome"] == "solved" else temp_K

    db = database_info(root)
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
    if heat["outcome"] == "solved":
        result["physics_note"] = heat["hazard"]
    return result


# 强酸/强碱的中和净计量（用于判定中和放热）：一分子完全解离净给 H+ / OH- 数。
# 不用元素反推——NaCl 同时含 Na 与 Cl，按元素判会把它误当强酸强碱对而凭空放热。
_STRONG_ACID_H = {"hcl": 1.0, "hno3": 1.0}
_STRONG_BASE_OH = {"naoh": 1.0, "koh": 1.0}
_WATER_CP = 4.184  # J/(g·K)
_WATER_DENSITY_G_PER_L = 1000.0  # 1L 水 ≈ 1000 g（稀溶液近似）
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

def _phreeqc_input_co2(totals: dict[str, float], temp_C: float, log_p_co2: float) -> str:
    """带固定 CO₂ 分压的 SOLUTION 输入（EQUILIBRIUM_PHASES CO2(g)）。

    与 `_phreeqc_input` 的唯一差别是多了一行气相平衡：CO₂ 的溶解量由
    `p_CO2` 与溶液 pH 共同决定，而不是「全留在液相」。
    """
    lines = ["SOLUTION 1", f"-temp {temp_C}", "units mmol/kgw", "pH 7 charge"]
    lines += [f"{element} {mmol}" for element, mmol in totals.items()]
    lines += ["EQUILIBRIUM_PHASES 1", f"CO2(g) {log_p_co2:.6f} 10", "SAVE SOLUTION 1", "END"]
    return "\n".join(lines) + "\n"


def _dissolved_c_mol_per_l(totals: dict[str, float], temp_C: float, root: Path | None,
                           solute_mass_per_L: float, log_p_co2: float) -> tuple[float, float]:
    """固定 p_CO2 求解一次，返回 (溶解总碳 mol/L, pH)。"""
    with _ENGINE_LOCK:
        pp = make_phreeq(root)
        _reset_engine(pp)
        pp.ip.run_string(_phreeqc_input_co2(totals, temp_C, log_p_co2))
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
        p_pa = 101325.0 * (10.0 ** log_p)
        gas_mol = total_c_mol - c_diss * total_volume_L
        # 气相摩尔不能超过该压力下顶空能容纳的量：超过即压力应更高
        return gas_mol - (p_pa * v_head_m3) / (8.314462618 * temp_K)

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
        r = total_c_mol - c_diss * total_volume_L - (101325.0 * (10.0 ** mid) * v_head_m3) / (
            8.314462618 * temp_K)
        it += 1
        if abs(r) < max(1e-9, total_c_mol * 1e-6):
            break
        if r > 0:
            lo = mid
        else:
            hi = mid
    p_pa = 101325.0 * (10.0 ** mid)
    n_gas = (p_pa * v_head_m3) / (8.314462618 * temp_K)
    return {
        **base,
        "p_co2_kPa": p_pa / 1000.0,
        "n_gas_mol": n_gas,
        "dissolved_c_mol": max(0.0, total_c_mol - n_gas),
        "ph": ph,
        "iterations": it,
        "source": {"kind": "solver", "ref": "phreeqpython/minteq.dat.snapshot + EQUILIBRIUM_PHASES CO2(g)"},
    }
