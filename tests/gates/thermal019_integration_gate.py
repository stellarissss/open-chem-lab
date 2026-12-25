#!/usr/bin/env python3
"""019 台面级集成门禁（P2-2 补齐）——以标准解释器壳执行真 TS 集成断言。

门禁注册表统一以 `python3 <script>` 调度；被测实现是与前端同源的 `useLab` 状态机
与 `thermal019.ts` / `thermalBath.ts` 纯函数层，断言写在
`tests/thermal-bath/integration.test.mts`。本壳只做调度与透传退出码，不改数值。

可证伪自检（`--selfcheck`）依次注入八处已知缺陷并证明同一断言集必然判红：
  1. 恢复「空容器跳过」前置检查 → 空烧杯坐热浴不升温（P0-2）；
  2. `powerOf` 恒返回 0 → 通电事件功率与器材卡不一致（P0-5）；
  3. `grabOffsetOf` 置零 → 起拖锚点补偿失效（P1-1）；
  4. 坩埚盖缝隙写死 40 mm → 三档连续缝隙断言失效；
  5. 炉门散热系数置零 → 开关炉门炉温对照失效；
  6. 玻璃棒引流判定恒假 → Weber 飞溅抑制断言失效；
  7. 滴管接触液面不沾残液 → 交叉污染断言失效；
  8. 干燥器滑盖敞开不吸湿 → 硅胶湿气账断言失效。

用法：
  python3 tests/gates/thermal019_integration_gate.py
  python3 tests/gates/thermal019_integration_gate.py --selfcheck
"""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TSX = ROOT / "packages" / "gateway" / "node_modules" / ".bin" / "tsx"
TEST = ROOT / "tests" / "thermal-bath" / "integration.test.mts"
LAB = ROOT / "packages" / "web-ui" / "src" / "lab.ts"
THERM = ROOT / "packages" / "web-ui" / "src" / "thermal019.ts"


def _run(timeout: int = 60) -> subprocess.CompletedProcess[str]:
    return subprocess.run([str(TSX), str(TEST)], cwd=str(ROOT), capture_output=True,
                          text=True, timeout=timeout)


def _patch_and_test(path: Path, old: str, new: str) -> tuple[bool, str]:
    """临时注入一处缺陷、跑真实集成断言，finally 无条件还原源文件。"""
    src = path.read_text(encoding="utf-8")
    if src.count(old) != 1:
        return False, f"缺陷注入锚点失配（{path.name}，命中 {src.count(old)} 次）"
    try:
        path.write_text(src.replace(old, new, 1), encoding="utf-8")
        r = _run()
        out = (r.stdout + r.stderr).strip()
        return r.returncode != 0, out.splitlines()[-1] if out else "(无输出)"
    finally:
        path.write_text(src, encoding="utf-8")


def selfcheck() -> int:
    if not TSX.exists():
        print(f"[thermal019-integration] 可证伪自检 FAIL：找不到 tsx（{TSX}）", file=sys.stderr)
        return 1
    mutations = [
        ("空容器坐浴跳过", LAB,
         "if (vessel.contents.length === 0 && vessel.solids.length === 0) {",
         "if (vessel.contents.length === 0 && vessel.solids.length === 0) { continue;"),
        ("功率上报为 0", LAB,
         "return ap?.heating?.power_W ?? item.power_W ?? 0;",
         "return 0;"),
        ("起拖 grabOffset 置零", THERM,
         "return item && pointerBench\n    ? { x: item.x_mm - pointerBench.x, z: item.z_mm - pointerBench.z }\n    : { x: 0, z: 0 };",
         "return { x: 0, z: 0 };"),
        ("坩埚盖缝隙写死", LAB,
         "const gap_mm = lidGapMmOf(next, ap?.physics?.lid);",
         "const gap_mm = 40;"),
        ("炉门散热不计入", LAB,
         "const doorW = b.furnace_door_open",
         "const doorW = false && b.furnace_door_open"),
        ("玻璃棒引流失效", LAB,
         'const rodNear = items.some((it) => it.apparatus_id === "stirring_rod"',
         'const rodNear = false && items.some((it) => it.apparatus_id === "stirring_rod"'),
        ("滴管不沾残液", LAB,
         "if (touchedLiquid && host.volume_mL > residualMl && host.contents.length > 0) {",
         "if (false && touchedLiquid && host.volume_mL > residualMl && host.contents.length > 0) {"),
        ("滑盖敞开不吸湿", LAB,
         "if (!des.desiccator_lid_open || !des.desiccant_state) continue;",
         "if (!des.desiccator_lid_open || !des.desiccant_state || true) continue;"),
    ]
    caught: list[str] = []
    for label, path, old, new in mutations:
        red, detail = _patch_and_test(path, old, new)
        if red:
            caught.append(label)
        else:
            print(f"[thermal019-integration] 可证伪自检 FAIL：{label} 未被判红（{detail}）",
                  file=sys.stderr)
            return 1
    print(f"[thermal019-integration] 可证伪自检通过：注入 {len(caught)} 处缺陷"
          f"（{'、'.join(caught)}）均被台面级断言判红")
    return 0


def main() -> int:
    args = sys.argv[1:]
    if "--selfcheck" in args:
        return selfcheck()
    if not TSX.exists() or not TEST.is_file():
        print("[thermal019-integration] FAIL：缺 tsx 或集成断言脚本", file=sys.stderr)
        return 1
    r = _run()
    out = (r.stdout + r.stderr).strip()
    tail = out.splitlines()[-1] if out else "(无输出)"
    if r.returncode != 0:
        print(f"[thermal019-integration] FAIL（rc={r.returncode}）：{tail}", file=sys.stderr)
        return 1
    print(f"[thermal019-integration] 通过：{tail}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
