#!/usr/bin/env python3
"""019 通用热浴 / 干燥 / 分解物理门禁（P2-7 注册）——以标准解释器壳执行同源 TS 测试。

与 cake_physics_gate.py 同构：门禁注册表统一用 `python3 <script>` 调用，
而被测实现与断言（thermalBath.ts）是 TypeScript、与前端同源；本壳只做调度与透传退出码，
不做任何数值加工。

可证伪自检（`--selfcheck`）注入五处已知缺陷到临时副本：
  1. 去掉分解的 CO2 自抑制驱动项 `1 - p_CO2/p_eq` → 密闭顶空必须判红；
  2. 去掉自然对流 Nu 对 Ra 的依赖 → 换浴液物性蜕变断言必须判红；
  3. 去掉 Stefan–Boltzmann 辐射散热 → 浴温收敛断言必须判红；
  4. 盖缝环缝交换面积置零 → 盖缝 CaO 回吸断言必须判红；
  5. 倾倒 Weber 飞溅判据置零 → 飞溅守恒断言必须判红。
五处缺陷都必须被同一物理不变量检出，证明断言有判定力而非恒真。

用法：
  python3 tests/gates/thermal_bath_gate.py
  python3 tests/gates/thermal_bath_gate.py --selfcheck
"""
from __future__ import annotations

import re
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TSX = ROOT / "packages" / "gateway" / "node_modules" / ".bin" / "tsx"
TEST = ROOT / "tests" / "thermal-bath" / "test.mts"
SRC = ROOT / "packages" / "web-ui" / "src" / "thermalBath.ts"


def _run(args: list[str], timeout: int = 90) -> subprocess.CompletedProcess[str]:
    return subprocess.run(args, cwd=str(ROOT), capture_output=True, text=True, timeout=timeout)


def _probe(tmp: Path) -> subprocess.CompletedProcess[str]:
    """用注入缺陷后的临时 thermalBath.ts 跑关键物理不变量探针。"""
    probe = tmp / "probe.mts"
    probe.write_text(
        'import { bathHeatTransferCoeff, bathSelfEnergyStep, caoReabsorptionStep, '
        'decompositionEquilibriumPressureAtm, decompositionStep, lidExchangeFractionOf, '
        'lidGapMmOf, pourSplashFractionOf } from "./thermalBath.ts";\n'
        'import { readFileSync } from "node:fs";\n'
        'const root = process.cwd() + "/";\n'
        'const rs = JSON.parse(readFileSync(root + "content/materialized/ruleset.json", "utf8"));\n'
        'const C = rs.physics_constants.find((c: any) => c.constants_id === "thermal_bath").constants;\n'
        'const RULE = rs.compounds.find((c: any) => c.compound_id === "calcium_carbonate").thermal_decomposition;\n'
        'const ap = (id: string) => rs.apparatus.find((a: any) => a.apparatus_id === id).physics;\n'
        'const props = (id: string) => ({ cp_J_per_gK: ap(id).bath_cp_J_per_gK, '
        'density_g_ml: ap(id).bath_density_g_ml, conductivity_W_per_mK: ap(id).bath_conductivity_W_per_mK, '
        'viscosity_mPa_s: ap(id).bath_viscosity_mPa_s, expansion_per_K: ap(id).bath_expansion_per_K });\n'
        'const water = props("water_bath"), oil = props("oil_bath");\n'
        'const failed: string[] = [];\n'
        'const pEq = decompositionEquilibriumPressureAtm(1173.15, RULE);\n'
        'const sealed = decompositionStep({ temperature_K: 1173.15, '
        'co2_partial_pressure_atm: pEq * 1.2, remaining_mol: 0.01, dt_s: 1.0, rule: RULE });\n'
        'if (!(sealed.extent_mol === 0)) failed.push("自抑制");\n'
        'const hW = bathHeatTransferCoeff("water", water, 40, 0.06, C).h_W_per_m2K;\n'
        'const hCp = bathHeatTransferCoeff("water", {...water, cp_J_per_gK: 3.5}, 40, 0.06, C).h_W_per_m2K;\n'
        'if (!(Math.abs(hW - hCp) > 1e-6)) failed.push("物性蜕变");\n'
        'const hot = bathSelfEnergyStep({ bath_temperature_K: 900, ambient_temperature_K: 298.15, '
        'medium: "oil", medium_mass_g: 602, medium_cp_J_per_gK: 1.88, shell_mass_g: 1600, '
        'shell_cp_J_per_gK: 0.50, radius_m: 0.087, height_m: 0.115, heater_power_W: 800, '
        'heat_to_vessels_J: 0, dt_s: 5, constants: C });\n'
        'if (!(hot.heat_loss_radiation_J > 0)) failed.push("辐射散热");\n'
        'const lid = ap("crucible").lid;\n'
        'const reabs = (g: number) => caoReabsorptionStep({ cao_mass_g: 1, temperature_K: 298.15, '
        'gap_mm: g, radius_mm: 20, ambient_vapor_pressure_kPa: C.ambient_vapor_partial_pressure_kPa.value, '
        'calcium_carbonate_log10_p_eq: C.calcium_carbonate_decomposition_log10_p_eq, dt_s: 60, constants: C });\n'
        'const fOpen = lidExchangeFractionOf(lidGapMmOf("open", lid), 20, lid.ref_gap_mm);\n'
        'const fClosed = lidExchangeFractionOf(lidGapMmOf("closed", lid), 20, lid.ref_gap_mm);\n'
        'if (!(fOpen > fClosed && reabs(lidGapMmOf("open", lid)).cao_consumed_g > '
        'reabs(lidGapMmOf("closed", lid)).cao_consumed_g)) failed.push("盖缝回吸");\n'
        'const sp = pourSplashFractionOf({ flow_mL_s: 45, mouth_diameter_mm: 8, guided_by_rod: false, '
        'density_g_ml: 1, constants: C });\n'
        'if (!(sp > 0)) failed.push("Weber 飞溅");\n'
        'if (failed.length) { console.log("DEFECT_CAUGHT:" + failed.join(",")); process.exit(1); }\n'
        'console.log("DEFECT_MISSED"); process.exit(0);\n',
        encoding="utf-8",
    )
    return _run([str(TSX), str(probe)], timeout=60)


def selfcheck() -> int:
    if not TSX.exists():
        print(f"[thermal-bath] 可证伪自检 FAIL：找不到 tsx（{TSX}）", file=sys.stderr)
        return 1
    src = SRC.read_text(encoding="utf-8")
    mutations = [
        ("CO2 自抑制",
         r"const driving = pEq > 0 \? 1 - args\.co2_partial_pressure_atm / pEq : 0;",
         "const driving = pEq > 0 ? 1 : 0;"),
        ("Nu(Ra) 物性依赖",
         r"return 0\.68 \+ 0\.670 \* rayleigh \*\* 0\.25[\s\S]*?;",
         "return 0.68;"),
        ("Stefan–Boltzmann 辐射散热",
         r"const heat_loss_radiation_J = emissivity \* sigma \* area_m2",
         "const heat_loss_radiation_J = 0 * emissivity * sigma * area_m2"),
        ("盖缝气体交换面积",
         r"const rim = 2 \* Math\.PI \* radius_mm \* Math\.min\(gap_mm, ref_gap_mm \* 4\);",
         "const rim = 0;"),
        ("倾倒 Weber 飞溅判据",
         r"const we = \(args\.density_g_ml \* 1000\) \* v \* v \* dM / sigma;",
         "const we = 0;"),
    ]
    caught: list[str] = []
    for label, pattern, repl in mutations:
        mutated, n = re.subn(pattern, repl, src, count=1)
        if n != 1:
            print(f"[thermal-bath] 可证伪自检 FAIL：未能定位 {label}（正则失配）", file=sys.stderr)
            return 1
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            (tmp / "thermalBath.ts").write_text(mutated, encoding="utf-8")
            r = _probe(tmp)
            out = (r.stdout + r.stderr).strip()
            if r.returncode != 0 and "DEFECT_CAUGHT" in out:
                caught.append(label)
            else:
                print(f"[thermal-bath] 可证伪自检 FAIL：{label} 缺陷未被识破（rc={r.returncode}）：{out[-200:]}",
                      file=sys.stderr)
                return 1
    print(f"[thermal-bath] 可证伪自检通过：注入 {len(caught)} 处缺陷（{'、'.join(caught)}）均被物理断言判红")
    return 0


def main() -> int:
    args = sys.argv[1:]
    if "--selfcheck" in args:
        return selfcheck()
    if not TSX.exists():
        print(f"[thermal-bath] FAIL：缺 tsx 运行时（{TSX}）——先 pnpm install", file=sys.stderr)
        return 1
    if not TEST.exists():
        print(f"[thermal-bath] FAIL：缺测试脚本 {TEST}", file=sys.stderr)
        return 1
    r = _run([str(TSX), str(TEST)])
    out = (r.stdout + r.stderr).strip()
    tail = out.splitlines()[-1] if out else "(无输出)"
    if r.returncode != 0:
        print(f"[thermal-bath] FAIL（rc={r.returncode}）：{tail}", file=sys.stderr)
        return 1
    print(f"[thermal-bath] 通过：{tail}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
