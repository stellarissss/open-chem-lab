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

    # 11. 相变潜热平台（016 验收 4.2）：冰浴必须全程钉在 0 ℃，直到冰耗尽。
    #     这一条在旧实现（h·A·ΔT 换热速率式）上是**必挂**的：速率式里温度是输入，
    #     永远得不到「温度被相变钉住」这个结果，冰没化完水温就已经在往下掉。
    ice_g, water_g = 20.0, 100.0
    T_ice = 293.15
    phases = [{"temperature_K": 273.15, "latent_J_per_g": 333.55,
               "mass_g": ice_g, "compound_id": "ice", "pinnable": True}]
    ice_left = ice_g
    temps = []
    for _ in range(60):
        if ice_left <= 1e-9:
            break
        st = thermal.thermal_step(
            temperature_K=T_ice, volume_mL=water_g, power_W=0,
            heat_loss_W_per_m2K=12, exposed_area_m2=0.01,
            env_temperature_K=273.15, dt_s=1.0,
            phases=[{**phases[0], "mass_g": ice_left}], consts=consts,
        )
        melted = sum(float(t["mass_g"]) for t in st["transforms"]
                     if t.get("compound_id") == "ice")
        ice_left -= melted
        T_ice = st["temperature_K"]
        temps.append(T_ice)
        ck(abs(st["energy_balance_J"]) < 1e-6,
           f"冰浴步能量账残差为 0（{st['energy_balance_J']:.2e}）")
        break  # 单步已足够看清机制；多步循环留给下面的端到端
    ck(abs(T_ice - 273.15) <= 0.05,
       f"冰未化完时温度钉在 0 ℃（实测 {T_ice - 273.15:+.3f} ℃）")
    ck(ice_left < ice_g - 1e-6, f"冰真的化了（{ice_g - ice_left:.3f} g）")

    # 端到端：多步推进，冰化完之前温度不许离开 0 ℃
    T, left = 293.15, 20.0
    violations = 0
    for _ in range(80):
        if left <= 1e-9:
            break
        st = thermal.thermal_step(
            temperature_K=T, volume_mL=100.0, power_W=0,
            heat_loss_W_per_m2K=12, exposed_area_m2=0.01,
            env_temperature_K=273.15, dt_s=1.0,
            phases=[{"temperature_K": 273.15, "latent_J_per_g": 333.55,
                     "mass_g": left, "compound_id": "ice", "pinnable": True}], consts=consts,
        )
        T = st["temperature_K"]
        left -= sum(float(t["mass_g"]) for t in st["transforms"]
                    if t.get("compound_id") == "ice")
        if left > 1e-6 and T > 273.15 + 0.05:
            violations += 1
    ck(violations == 0, f"冰未化完的每一拍 T ≤ 0 ℃（越界 {violations} 拍）")
    ck(left <= 1e-6, f"冰最终化完（剩 {left:.4f} g）")

    # 11b. 部分熔化：冰多到一杯 20 ℃ 的水化不完时，温度必须停在 0 ℃ 而不是继续降。
    st_partial = thermal.thermal_step(
        temperature_K=293.15, volume_mL=100.0, power_W=0,
        heat_loss_W_per_m2K=12, exposed_area_m2=0.01,
        env_temperature_K=273.15, dt_s=1.0,
        phases=[{"temperature_K": 273.15, "latent_J_per_g": 333.55,
                 "mass_g": 40.0, "compound_id": "ice", "pinnable": True}], consts=consts,
    )
    melted_partial = sum(float(t["mass_g"]) for t in st_partial["transforms"]
                         if t.get("compound_id") == "ice")
    ck(0 < melted_partial < 40.0,
       f"冰过量时只化掉一部分（{melted_partial:.2f} g / 40 g）")
    ck(abs(st_partial["temperature_K"] - 273.15) < 1e-6,
       f"部分熔化时温度钉在 0 ℃（{st_partial['temperature_K'] - 273.15:+.4f} ℃）")
    ck(abs(st_partial["energy_balance_J"]) < 1e-6, "部分熔化的能量账仍平")

    # 12. 液相线封顶（016 验收 4.1）：有晶体时终温不得越过液相线，
    #     越界显热记为 capped_J（不是凭空消失），能量账仍平。
    T_cap = 331.15   # 三水合醋酸钠 58 ℃ 的液相线
    T = 325.0
    capped_total = 0.0
    over = 0
    for _ in range(40):
        st = thermal.thermal_step(
            temperature_K=T, volume_mL=100.0, power_W=200.0,
            heat_loss_W_per_m2K=12, exposed_area_m2=0.004,
            env_temperature_K=298.15, dt_s=1.0,
            max_temperature_K=T_cap, consts=consts,
        )
        T = st["temperature_K"]
        capped_total += st["heat_capped_J"]
        if T > T_cap + 0.05:
            over += 1
        ck(abs(st["energy_balance_J"]) < 1e-6,
           f"封顶步能量账残差为 0（{st['energy_balance_J']:.2e}）")
        break
    # 单步已越过则温度必须停住
    st = thermal.thermal_step(
        temperature_K=T_cap, volume_mL=100.0, power_W=200.0,
        heat_loss_W_per_m2K=12, exposed_area_m2=0.004,
        env_temperature_K=298.15, dt_s=1.0,
        max_temperature_K=T_cap, consts=consts,
    )
    ck(abs(st["temperature_K"] - T_cap) < 1e-6,
       f"温度停在液相线上（{st['temperature_K']:.3f} K vs 液相线 {T_cap:.3f} K）")
    ck(st["heat_capped_J"] > 0.0,
       f"越界显热被记成 capped_J={st['heat_capped_J']:.1f} J（不是凭空消失）")
    ck(abs(st["energy_balance_J"]) < 1e-6, "封顶后能量账仍平（没有偷偷丢能量）")

    # 13. 冷却方向不许「失热反而把冰化掉」（016 返修）：
    #     旧实现把冷却到相变点以下的那段冷量错记成 melt，于是浴里的冰越冷越少——
    #     既反物理（熔化要吸热，不是放热），又让冰浴这个冷源凭空消失。
    #     正确行为：温度钉在相变点，冰的质量不变，那段冷量记成「冻结放热」闭合能量账。
    T13 = 273.15   # 已经在相变点上（冰水共存），往下只是「失热」
    ice13 = 100.0
    melted13 = 0.0
    worst13 = 0.0
    for _ in range(25):
        st = thermal.thermal_step(
            temperature_K=T13, volume_mL=100.0, power_W=0,
            heat_loss_W_per_m2K=2000, exposed_area_m2=0.05,
            env_temperature_K=268.15, dt_s=1.0,
            phases=[{"temperature_K": 273.15, "latent_J_per_g": 333.55,
                     "mass_g": ice13, "compound_id": "ice", "pinnable": True}], consts=consts,
        )
        T13 = st["temperature_K"]
        melted13 += sum(float(t["mass_g"]) for t in st["transforms"]
                        if t.get("compound_id") == "ice")
        worst13 = max(worst13, abs(st["energy_balance_J"]))
    ck(abs(T13 - 273.15) < 1e-6,
       f"有冰时冷却停在 0 ℃（{T13 - 273.15:+.4f} ℃，不是继续降到环温）")
    ck(melted13 <= 1e-9,
       f"失热不化冰（化了 {melted13:.3f} g —— 熔化要吸热，冷却是放热）")
    ck(worst13 < 1e-6,
       f"冻结段的能量账仍平（最大残差 {worst13:.2e}）")

    # 14. 盐相不许在冷却方向钉温（016 返修）：
    #     三水合醋酸钠 58 ℃ 是它的熔点，不是凝固边界。旧实现按「有相在下方 → 钉住」处理，
    #     于是冷却中的热冰熔体永远停在 58 ℃、冰浴都拉不下来（截图链路就死在这里）。
    #     判据在相上：只有溶剂相（水/冰）pinnable，盐相不钉。
    st14 = thermal.thermal_step(
        temperature_K=331.15, volume_mL=50.0, power_W=0,
        heat_loss_W_per_m2K=400, exposed_area_m2=0.01,
        env_temperature_K=273.15, dt_s=1.0,
        phases=[{"temperature_K": 331.15, "latent_J_per_g": 264.0,
                 "mass_g": 4.4, "compound_id": "sodium_acetate_trihydrate",
                 "pinnable": False}], consts=consts,
    )
    drop = 331.15 - st14["temperature_K"]
    ck(drop > 0.5, f"冷却不被盐的熔点钉住（一拍降了 {drop:.2f} K）")
    ck(abs(st14["energy_balance_J"]) < 1e-6,
       f"盐相冷却的能量账仍平（{st14['energy_balance_J']:.2e}）")

    # ── 016 补章：连片凝固（gelled）后自然对流掐断，降温变慢 ──────────────
    # 同一杯 200 mL 水坐在 0 ℃ 水浴里（h=400 对流）；凝固后表面换热降为导热主导
    # h_cond = k_eff/L（Maxwell–Eucken）。判据：降同样 5 K，凝固后用时显著更长；
    # 若不传 slurry（k_eff 不生效），两段等长——这就是可证伪点。
    def time_to_drop_5k(slurry):
        t = 333.15
        last = None
        ticks = 20000
        for i in range(1, 20001):
            last = thermal.thermal_step(
                temperature_K=t, volume_mL=200.0, power_W=0,
                heat_loss_W_per_m2K=400, exposed_area_m2=0.03,
                env_temperature_K=273.15, dt_s=1.0,
                slurry=slurry, consts=consts,
            )
            t = last["temperature_K"]
            if t <= 328.15:
                ticks = i
                break
        ck(last is not None and abs(last["energy_balance_J"]) < 1e-6,
           "凝固降温的能量账仍平（逐拍守恒）")
        return ticks

    t_free = time_to_drop_5k(None)
    t_gel = time_to_drop_5k({"gelled": True, "phi": 0.2, "k_s": 1.0, "k_l": 0.6, "depth_m": 0.05})
    ck(t_gel > t_free * 2,
       f"凝固后降 5 K 用时是凝固前的 {t_gel / max(1, t_free):.1f} 倍（h_eff = k_eff/L 生效）")

    # φ 越大，k_eff 越大（k_s > k_l 时），降温略快——证明 φ 真的进了 Maxwell–Eucken
    t_gel_hi = time_to_drop_5k({"gelled": True, "phi": 0.4, "k_s": 1.0, "k_l": 0.6, "depth_m": 0.05})
    ck(t_gel_hi < t_gel,
       f"φ 从 0.2 增到 0.4 时 k_eff 上升、降温更快（{t_gel_hi} vs {t_gel} 拍）")

    print(f"[thermal-physics] 通过：{passed} 项断言，常数来源=物化 ruleset physics_constants")


if __name__ == "__main__":
    main()
