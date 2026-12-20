#!/usr/bin/env python3
"""MISF 防背题门禁（Metamorphic-Invariant + Seeded Fuzzing）。

替代已删除的私有 held-out（Q14→本次决策）：防实现方针对可见用例优化/背题。

为什么这样设计
--------------
held-out 靠「隐藏用例、实现方看不到」防作弊——但本仓库实现方持有完整文件系统与
推送授权，信息不对称的前提不成立。MISF 换成「公开规则、使作弊不可能」：

  1. 判定源是**蜕变关系/不变量**（O2），不是固定期望值。关系覆盖无限输入空间，
     针对若干具体输入写死/特判无法通过随机重抽。
  2. 用例池是**参数化生成器 + 关系断言**，不存"输入→答案"对。每次运行从系统熵源
     (secrets) 取全随机 seed，随机排列组合生成 N 个用例；下一轮 seed 必然不同。
  3. 显式日志：每轮把 seed、每个用例的生成参数、判定结果写入日志（默认 stdout，
     --log-file 落盘供 CI artifact）。日志用于定位失败输入；因下一轮全随机重抽，
     实现方无法针对日志里的具体输入写特判——这正是"显式日志"与"防背题"不冲突的关键。
  4. 收敛准则（用户裁决）：批内任一用例红 → 整批红；实现方从根部修通用逻辑后重抽，
     直到全绿。针对单次失败输入打补丁，下次重抽即失效。

双层域（用户裁决"双层域"）
--------------------------
  --domain pure（默认，每次 CI）：complexity 纯函数域，零依赖，本地与 CI 同构。
      关系：元素守恒/电荷不变/括号展开/水合加和/排列等变/熵有界/计量数线性。
      参数由 seed 随机生成，右侧期望由独立原子量表动态计算——无硬编码答案。
  --domain full（周期任务，需 solver venv）：solver.solve 随机稀释不变量。
      关系：同组成下体积翻倍+浓度减半 → pH 不变（强度量，与绝对体积无关）；
      phreeqpython 求解 pH 是活度域，稀释不变是物理不变量。

用例池可写入
-----------
GENERATORS 是注册表；新增一类关系=加一个生成器函数并注册。关系断言在生成器内部，
池里只有"怎么生成输入 + 怎么验证关系"，没有"哪些输入对应哪些答案"。

用法：
  python3 tests/gates/misf.py                         # pure 域，随机 seed，1 批
  python3 tests/gates/misf.py --count 64 --rounds 3   # 3 轮随机重抽
  python3 tests/gates/misf.py --domain full           # 完整求解域（需 solver venv）
  python3 tests/gates/misf.py --seed 123 --log-file /tmp/misf.log
  python3 tests/gates/misf.py --selfcheck             # 可证伪自检
"""
from __future__ import annotations

import argparse
import json
import math
import random
import secrets
import sys
from pathlib import Path
from typing import Any, Callable

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "packages" / "solver-worker" / "src"))
from st_solver_worker import complexity as cx  # type: ignore

W = cx._atomic_weights()
ELEMENTS = sorted(W.keys())


# ---------------------------------------------------------------------------
# 用例池：参数化生成器。每个生成器 (rng) -> (case_id, params, ok, detail)
#   - 用 rng 随机生成输入参数（不预置答案）
#   - 关系右侧由被测函数/独立原子量表动态计算
#   - 返回 ok=关系是否成立，detail=失败时的可定位信息
# ---------------------------------------------------------------------------
def close(a: float, b: float, tol: float = 0.02) -> bool:
    return math.isclose(a, b, abs_tol=tol, rel_tol=0.0)


def g_element_additivity(rng: random.Random) -> tuple[str, dict, bool, str]:
    """元素守恒：随机选 n 个元素各带随机计量数，M(拼接式)==Σ n_i·w_i。"""
    k = rng.randint(2, 4)
    picks = rng.sample(ELEMENTS, k)
    counts = [rng.randint(1, 3) for _ in picks]
    formula = "".join(f"{e}{c if c > 1 else ''}" for e, c in zip(picks, counts))
    got = cx.molar_mass(formula, W)
    want = sum(W[e] * c for e, c in zip(picks, counts))
    ok = got is not None and close(got, want)
    return "element_additivity", {"formula": formula, "picks": picks, "counts": counts}, ok, f"got={got} want={want:.4f}"


def g_charge_invariance(rng: random.Random) -> tuple[str, dict, bool, str]:
    """电荷不变：随机主干+随机电荷后缀，带电与不带电质量相等。"""
    e = rng.choice(ELEMENTS)
    c = rng.randint(1, 3)
    body = f"{e}{c if c > 1 else ''}"
    suffix = rng.choice(["+", "-", "+2", "-2", "+3"])
    got = cx.molar_mass(body + suffix, W)
    want = cx.molar_mass(body, W)
    ok = got is not None and want is not None and close(got, want)
    return "charge_invariance", {"body": body, "suffix": suffix}, ok, f"got={got} want={want}"


def g_bracket_expansion(rng: random.Random) -> tuple[str, dict, bool, str]:
    """括号展开：M(X(AB)m)==M(X)+m·(M(A)+M(B))，随机 X/A/B/m。"""
    x, a, b = rng.sample(ELEMENTS, 3)
    m = rng.randint(1, 3)
    formula = f"{x}({a}{b}){m if m > 1 else ''}"
    got = cx.molar_mass(formula, W)
    want = W[x] + m * (W[a] + W[b])
    ok = got is not None and close(got, want)
    return "bracket_expansion", {"formula": formula, "m": m}, ok, f"got={got} want={want:.4f}"


def g_hydrate_additivity(rng: random.Random) -> tuple[str, dict, bool, str]:
    """水合加和：M(盐:nH2O)==M(盐)+n·M(H2O)，随机盐与 n。"""
    salt_e, other = rng.sample(ELEMENTS, 2)
    salt = f"{salt_e}{other}"
    n = rng.randint(1, 4)
    formula = f"{salt}:{n}H2O"
    got = cx.molar_mass(formula, W)
    want = cx.molar_mass(salt, W)
    water = cx.molar_mass("H2O", W)
    ok = None not in (got, want, water) and close(got, want + n * water)
    return "hydrate_additivity", {"formula": formula, "n": n}, ok, f"got={got} want={(want + n * water) if want is not None else None}"


def g_permutation_equivariance(rng: random.Random) -> tuple[str, dict, bool, str]:
    """排列等变：随机浓度向量，打乱顺序后 mean_molar_mass/entropy 不变。"""
    k = rng.randint(2, 6)
    species = rng.sample(ELEMENTS, k)
    rows = [{"species_id": s, "concentration_mol_L": round(rng.uniform(0.01, 1.0), 4)} for s in species]
    shuffled = rows[:]
    rng.shuffle(shuffled)
    a = cx.compute(rows)
    b = cx.compute(shuffled)
    ok = (a is not None and b is not None
          and close(a["mean_molar_mass_g_mol"], b["mean_molar_mass_g_mol"], 1e-6)
          and close(a["shannon_entropy"], b["shannon_entropy"], 1e-6))
    return "permutation_equivariance", {"k": k, "species": species}, ok, f"a={a} b={b}"


def g_entropy_bounded(rng: random.Random) -> tuple[str, dict, bool, str]:
    """熵有界：N 种等浓度物种的 Shannon 熵 = ln(N)，随机 N。"""
    n = rng.randint(2, 8)
    rows = [{"species_id": f"X{i}", "concentration_mol_L": 1.0} for i in range(n)]
    got = cx.compute(rows)
    ok = got is not None and close(got["shannon_entropy"], math.log(n), 1e-3)
    return "entropy_bounded", {"n": n}, ok, f"got={got['shannon_entropy'] if got else None} want={math.log(n):.4f}"


def g_stoich_linearity(rng: random.Random) -> tuple[str, dict, bool, str]:
    """计量数线性：M(Ek)==k·M(E)，随机元素与 k（守住乘数解析）。"""
    e = rng.choice(ELEMENTS)
    k = rng.randint(2, 5)
    got = cx.molar_mass(f"{e}{k}", W)
    want = k * W[e]
    ok = got is not None and close(got, want)
    return "stoich_linearity", {"element": e, "k": k}, ok, f"got={got} want={want:.4f}"


def g_entropy_monotonic(rng: random.Random) -> tuple[str, dict, bool, str]:
    """熵单调：等浓度下物种数越多熵越大，随机 N 比较 N 与 2N。"""
    n = rng.randint(2, 6)
    def ent(m: int) -> float:
        rows = [{"species_id": f"X{i}", "concentration_mol_L": 1.0} for i in range(m)]
        r = cx.compute(rows)
        return r["shannon_entropy"] if r else -1.0
    e1, e2 = ent(n), ent(2 * n)
    ok = e1 < e2
    return "entropy_monotonic", {"n": n}, ok, f"ent({n})={e1} ent({2*n})={e2}"


# 完整求解域生成器（需 solver venv）
def g_dilution_invariance(rng: random.Random, solver_mod: Any) -> tuple[str, dict, bool, str]:
    """稀释不变：同组成下体积翻倍+浓度减半 → pH 不变（强度量与绝对体积无关）。"""
    conc = round(rng.uniform(0.005, 0.2), 4)
    def ph(c: float, v: float) -> float | None:
        system = {"container_id": "misf", "substances": [
            {"compound_id": "hcl", "concentration_mol_L": c, "volume_L": v}]}
        out = solver_mod.solve(system)
        return out.get("ph") if out.get("outcome") in ("solved", "no_significant_change") else None
    p1 = ph(conc, 1.0)
    p2 = ph(conc / 2, 2.0)
    ok = p1 is not None and p2 is not None and close(p1, p2, 0.05)
    return "dilution_invariance", {"conc": conc, "ph1": p1, "ph2": p2}, ok, f"ph1={p1} ph2={p2}"


PURE_GENERATORS: list[Callable[[random.Random], tuple[str, dict, bool, str]]] = [
    g_element_additivity,
    g_charge_invariance,
    g_bracket_expansion,
    g_hydrate_additivity,
    g_permutation_equivariance,
    g_entropy_bounded,
    g_stoich_linearity,
    g_entropy_monotonic,
]


def run_batch(domain: str, count: int, seed: int, log: Callable[[str], None],
              solver_mod: Any = None) -> tuple[int, list[dict]]:
    """用给定 seed 生成一批用例，逐一判定；返回 (失败数, 记录列表)。"""
    rng = random.Random(seed)
    log(f"[misf] domain={domain} seed={seed} count={count}")
    failures = 0
    records: list[dict] = []
    pool: list[Callable] = list(PURE_GENERATORS)
    if domain == "full":
        if solver_mod is None:
            return -1, []  # 调用方负责诚实降级
        pool = [lambda r, sm=solver_mod: g_dilution_invariance(r, sm)]
    for i in range(count):
        gen = rng.choice(pool)
        cid, params, ok, detail = gen(rng)
        rec = {"i": i, "case": cid, "params": params, "ok": ok, "detail": detail}
        records.append(rec)
        # 显式日志：每个用例都留痕（seed + 参数 + 判定），供审计与失败定位；
        # 下一轮全随机重抽，实现方无法针对日志里的具体输入写特判。
        log(f"[misf] #{i} {'PASS' if ok else 'FAIL'} {cid} "
            f"params={json.dumps(params, ensure_ascii=False)} {detail}")
        if not ok:
            failures += 1
    log(f"[misf] 批次结果：{count - failures}/{count} 通过（seed={seed}）")
    return failures, records


def selfcheck() -> int:
    """可证伪自检：注入一个『背题实现』，证明 MISF 能检出。

    背题实现 = monkeypatch cx.molar_mass：只对若干固定化学式返回正确值，其余返回
    一个写死的常数。真实规则下随机生成的绝大多数用例会命中"其余"分支 → 关系破裂。
    若注入后仍全绿，说明生成器退化（关系恒真），门禁失效。
    """
    real = cx.molar_mass
    fixed = {k: real(k, W) for k in ("CaCO3", "Fe(OH)2", "H2O", "NaCl")}
    constant = W["H"]  # 写死常数：模拟"对所有未背过的输入返回同一个数"

    def cheating(formula: str, weights: Any = None) -> float | None:
        return fixed.get(formula, constant)

    cx.molar_mass = cheating  # type: ignore
    try:
        lines: list[str] = []
        f, _ = run_batch("pure", 48, 20261220, lines.append)
        detected = f > 0
    finally:
        cx.molar_mass = real  # type: ignore
    if detected:
        print("[misf] 可证伪自检通过：注入『固定输入写死+其余返回常数』的背题实现后，"
              f"48 个随机用例中 {f} 个变红（非恒真）")
        return 0
    print("[misf] 可证伪自检 FAIL：注入背题实现后仍全绿（生成器退化/关系恒真）", file=sys.stderr)
    return 1


def main() -> int:
    ap = argparse.ArgumentParser(description="MISF 防背题门禁")
    ap.add_argument("--domain", choices=["pure", "full"], default="pure")
    ap.add_argument("--count", type=int, default=32, help="每轮随机用例数")
    ap.add_argument("--rounds", type=int, default=1, help="独立随机重抽轮数")
    ap.add_argument("--seed", type=int, default=None, help="指定 seed（默认系统熵源全随机）")
    ap.add_argument("--log-file", type=str, default=None, help="日志落盘路径")
    ap.add_argument("--selfcheck", action="store_true")
    args = ap.parse_args()

    if args.selfcheck:
        return selfcheck()

    log_lines: list[str] = []
    def log(msg: str) -> None:
        # 详细用例行写入内存日志（--log-file 落盘）；stdout 只显示失败行与汇总，
        # 避免 CI 日志被 N×rounds 行淹没。失败行始终实时可见以便定位。
        log_lines.append(msg)
        if "FAIL" in msg or "批次" in msg or "domain=" in msg:
            print(msg)

    solver_mod = None
    if args.domain == "full":
        try:
            from st_solver_worker import solver as solver_mod  # type: ignore
        except ImportError as exc:
            # 诚实降级（对齐 heldout 既有纪律）：无 solver venv 时不假装通过，显式标注 skipped
            print(f"[misf] SKIP full 域：本地无 phreeqpython/solver（{exc}）。"
                  "full 域走周期任务（gates-weekly.yml，solver venv）", file=sys.stderr)
            return 0

    total_fail = 0
    total_cases = 0
    for r in range(args.rounds):
        # 全随机 seed：未指定时每轮从系统熵源独立取值，下一轮必然不同
        seed = args.seed if args.seed is not None else secrets.randbits(63)
        f, _recs = run_batch(args.domain, args.count, seed, log, solver_mod)
        if f < 0:
            return 1
        total_fail += f
        total_cases += args.count

    if args.log_file:
        p = Path(args.log_file)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text("\n".join(log_lines) + "\n", encoding="utf-8")
        print(f"[misf] 日志已写入 {p}")

    if total_fail:
        print(f"[misf] FAIL {total_fail}/{total_cases} 个随机用例变红；"
              "请从根部修通用逻辑后重抽（勿针对单次失败输入打补丁）", file=sys.stderr)
        return 1
    print(f"[misf] 通过 {total_cases}/{total_cases}（{args.rounds} 轮 × {args.count} 用例，"
          f"关系覆盖 {len(PURE_GENERATORS)} 类；seed 全随机、无答案可背）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
