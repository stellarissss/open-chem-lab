#!/usr/bin/env python3
"""热演化物理单测（spec-009 验收标准 3）：可判定地验证物理正确性与诚实计算。

覆盖：
1. Antoine 沸点-气压：760mmHg→约100°C（自检），低压沸点单调下降（珠峰量级约71°C）；
2. 牛顿冷却收敛：无热源时液体渐近环境温度、不越过；有热源时收敛到平衡点、无写死 ΔT；
3. 能量守恒：每步 heat_in = sensible + vapor + lost（残差≈0）；
4. 沸腾钳制：达沸点后温度不再上升，多余热量全部用于蒸发；
5. 蒸发失水浓缩：体积减少、溶质物质的量守恒（浓度×体积不变）；
6. 温度入求解：同一组成不同温度 pH 变化（温度真的进入 solve()）；
7. 无写死 ΔT：不同 dt/功率得不同温升（温升由物理积分产生，非固定值）。

用法：PYTHONPATH=<repo>/packages/solver-worker/src python3 tests/thermal-physics/test.py [repo_root]
依赖：solver venv（phreeqpython），从 ruleset 物化常数读取。
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

REPO = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "packages" / "solver-worker" / "src"))

from st_solver_worker import thermal  # noqa: E402

passed = 0


def ck(cond: bool, msg: str) -> None:
    global passed
    if not cond:
        raise AssertionError(f"FAIL {msg}")
    passed += 1
    print(f"  ok  {msg}")


def close(a: float, b: float, tol: float) -> bool:
    return abs(a - b) <= tol


def main() -> None:
    consts = thermal.load_thermal(REPO)
    print("[thermal-physics] 物理常数来源锚定校验")

    # 1. Antoine 沸点-气压（NIST/CRC mmHg-°C 惯例自检）
    bp_760 = thermal.boiling_point_C(760.0, consts)
    bp_250 = thermal.boiling_point_C(250.0, consts)
    ck(close(bp_760, 100.0, 0.6), f"标准大气压沸点≈100°C（实测 {bp_760:.2f}°C）")
    ck(69 < bp_250 < 74, f"250mmHg（珠峰量级）沸点≈71°C（实测 {bp_250:.2f}°C）")
    ck(bp_250 < bp_760, "气压降低沸点单调下降")

    # 2. 牛顿冷却：数值解 vs 解析解 T(t)=T_env+(T0−T_env)·exp(−hA·t/(m·cp))
    #    自然对流散热时间常数 τ=m·cp/(hA) 约 2.4 小时，故解析比对 100s 区间。
    T0, T_env_sim, m_g = 350.0, 298.15, 250.0
    cp = consts["water_cp_J_per_gK"]["value"]
    hA = 12 * 0.01
    tau = m_g * cp / hA
    steps, dt = 100, 1.0
    T = T0
    for _ in range(steps):
        T = thermal.thermal_step(
            temperature_K=T, volume_mL=m_g, power_W=0,
            heat_loss_W_per_m2K=12, exposed_area_m2=0.01,
            env_temperature_K=T_env_sim, dt_s=dt, consts=consts,
        )["temperature_K"]
    analytic = T_env_sim + (T0 - T_env_sim) * math.exp(-steps * dt / tau)
    ck(T > T_env_sim and T < T0, "牛顿冷却单调下降、不越过环境温度")
    ck(close(T, analytic, 0.01), f"数值解吻合牛顿冷却解析解（数值 {T:.4f}K vs 解析 {analytic:.4f}K）")

    # 3. 加热趋向热平衡点：解析解 T(t)=T*+(T0−T*)·exp(−t/τ), T*=T_env+P/(hA)
    P = 2.4  # W；T*=298.15+2.4/0.12=318.15K
    T_star = 298.15 + P / hA
    T_eq = 298.15
    for _ in range(2000):
        T_eq = thermal.thermal_step(
            temperature_K=T_eq, volume_mL=250, power_W=P,
            heat_loss_W_per_m2K=12, exposed_area_m2=0.01,
            env_temperature_K=298.15, dt_s=0.05, consts=consts,
        )["temperature_K"]
    analytic_eq = T_star + (298.15 - T_star) * math.exp(-2000 * 0.05 / tau)
    ck(close(T_eq, analytic_eq, 0.01), f"加热趋向热平衡点、吻合解析解（数值 {T_eq:.4f}K vs 解析 {analytic_eq:.4f}K，T*={T_star:.2f}K）")

    # 4. 能量守恒：单步残差≈0
    r = thermal.thermal_step(
        temperature_K=320, volume_mL=100, power_W=150,
        heat_loss_W_per_m2K=12, exposed_area_m2=0.01,
        env_temperature_K=298.15, dt_s=0.5, consts=consts,
    )
    ck(close(r["energy_balance_J"], 0.0, 1e-6), f"能量账本守恒（残差={r['energy_balance_J']:.2e}J）")

    # 5. 沸腾钳制 + 蒸发：本生灯标称 300W 持续加热至沸腾（真实可达、非写死）
    T = 298.15
    evap_total = 0.0
    reached_boil = False
    for _ in range(6000):
        r = thermal.thermal_step(
            temperature_K=T, volume_mL=250, power_W=300,
            heat_loss_W_per_m2K=12, exposed_area_m2=0.01,
            env_temperature_K=298.15, dt_s=0.1, consts=consts,
        )
        T = r["temperature_K"]
        evap_total += r["evaporated_mL"]
        if r["boiling"]:
            reached_boil = True
            ck(T <= bp_760 + 273.15 + 0.01, f"沸腾时温度钳制在沸点（T={T:.2f}K）")
            ck(abs(r["energy_balance_J"]) < 1e-6, "沸腾步能量守恒")
            break
    ck(reached_boil, "强热源下达到沸腾")
    ck(evap_total > 0, f"沸腾产生蒸发失水（累计 {evap_total:.3f}mL）")

    # 6. 蒸发浓缩守恒：物质的量（浓度×体积）不变
    before = [{"compound_id": "hcl", "concentration_mol_L": 0.1, "volume_L": 0.25}]
    after = thermal.concentrate_substances(before, 250, 200)
    n_before = before[0]["concentration_mol_L"] * before[0]["volume_L"]
    n_after = after[0]["concentration_mol_L"] * after[0]["volume_L"]
    ck(close(n_before, n_after, 1e-9), "蒸发浓缩物质的量守恒")
    ck(after[0]["concentration_mol_L"] > before[0]["concentration_mol_L"], "蒸发后浓度上升")

    # 7. 无写死 ΔT：不同功率/时长得不同温升
    a = thermal.thermal_step(298.15, 250, 100, 12, 0.01, 298.15, 1.0, consts=consts)
    b = thermal.thermal_step(298.15, 250, 300, 12, 0.01, 298.15, 1.0, consts=consts)
    dt_a = a["temperature_K"] - 298.15
    dt_b = b["temperature_K"] - 298.15
    ck(dt_b > dt_a > 0, f"温升由功率积分产生、非固定值（100W→{dt_a:.3f}K, 300W→{dt_b:.3f}K）")

    # 8. 温度入求解：纯水温度依赖（走原生 SOLUTION -temp，权威已验证）
    #    空体系 solve() 按设计返 no_significant_change，故直接验证 solve_pure_water 温度依赖。
    from st_solver_worker.solver import solve_pure_water
    pw_cold = solve_pure_water(1.0, REPO)
    pw_hot = solve_pure_water(99.0, REPO)
    ck(float(pw_cold.pH) > float(pw_hot.pH), f"纯水 pH 随温度升高而降低（1°C {float(pw_cold.pH):.2f} > 99°C {float(pw_hot.pH):.2f}）")
    # 含溶质体系：temperature_K 确实透传到求解输出（温度入求解）
    spec_hcl = thermal.solve({
        "container_id": "hcl", "substances": [{"compound_id": "hcl", "concentration_mol_L": 0.1, "volume_L": 1.0}],
        "temperature_K": 323.15,
    }, root=REPO)
    ck(spec_hcl["outcome"] == "solved" and close(spec_hcl["temperature_K"], 323.15, 0.01),
       f"温度入求解、透传到输出（T={spec_hcl.get('temperature_K')}K, outcome={spec_hcl['outcome']}）")

    # 9. 反应热（010）：溶解吸热让溶液降到室温以下，结晶放热抬高温度——
    #    两者都进同一本能量账，且账本残差为 0（不凭空造热）。
    cp = float(consts["water_cp_J_per_gK"]["value"])
    cool = thermal.thermal_step(298.15, 100, 0, 12, 0.004, 298.15, 1.0,
                                extra_heat_J=-2500.0, consts=consts)
    dT = cool["temperature_K"] - 298.15
    ck(close(dT, -2500.0 / (100 * cp), 0.02),
       f"吸热溶解使 100 mL 水降温 {dT:.3f} K（−2500 J / (100 g × {cp} J/gK)）")
    ck(cool["temperature_K"] < 298.15, "吸热反应允许温度低于环境温度（冰盐混合物同机理）")
    ck(close(cool["energy"]["energy_balance_J"] if "energy" in cool else cool["energy_balance_J"], 0.0, 1e-6),
       "反应热并入能量账后残差为 0")
    warn = thermal.thermal_step(298.15, 100, 0, 12, 0.004, 298.15, 1.0,
                                extra_heat_J=1500.0, consts=consts)
    ck(warn["temperature_K"] > 298.15, f"放热反应使温度升高（+1500 J → {warn['temperature_K']:.2f} K）")
    # 无反应热时仍受环境温度下限约束（牛顿冷却渐近，不被反应热路径改坏）
    pure = thermal.thermal_step(310.0, 100, 0, 12, 0.4, 298.15, 1.0, consts=consts)
    ck(pure["temperature_K"] >= 298.15, "纯散热不会低于环境温度（改动未影响原边界）")

    # 10. 空容器分支：无液体时键集必须与有液体分支完全一致。
    #     缺键会让 thermal_settle 读 step["heat_from_reaction_J"] 抛 KeyError
    #     （真实表现：空烧杯放上灯架点火，整条热 tick 500、前端拿 502）。
    wet = thermal.thermal_step(300.0, 100, 100, 12, 0.004, 298.15, 1.0, consts=consts)
    dry = thermal.thermal_step(300.0, 0.0, 100, 12, 0.004, 298.15, 1.0, consts=consts)
    ck(set(dry) == set(wet),
       f"空容器分支键集与有液体一致（缺 {sorted(set(wet) - set(dry))}）")
    ck(dry["volume_mL"] == 0.0 and dry["evaporated_mL"] == 0.0, "空容器不蒸发、体积为 0")
    settled_dry = thermal.thermal_settle(
        container_id="empty-beaker", substances=[], temperature_K=298.15,
        power_W=300.0, dt_s=1.0, root=REPO)
    ck(settled_dry["volume_mL"] == 0.0 and settled_dry["speciation"]["outcome"] == "no_significant_change",
       f"空容器走过完整结算不崩（outcome={settled_dry['speciation']['outcome']}）")

    print(f"[thermal-physics] 通过：{passed} 项断言，常数来源=物化 ruleset physics_constants")


if __name__ == "__main__":
    main()
