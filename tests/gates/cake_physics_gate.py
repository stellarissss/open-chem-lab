#!/usr/bin/env python3
"""滤饼物理门禁（spec-018 验收 #1/#2，P2-7 注册）——以标准解释器的壳执行真 TS 测试。

为什么包一层 Python：门禁注册表（tests/gates/registry.py / run_all.py）统一用
`python3 <script>` 调判定逻辑；而被测实现与断言（cakePhysics.ts 的厚度派生、
达西排液特征时间、厚度相关持液因子）是 TypeScript、与前端同源。本壳只做
「调度 tsx 跑 tests/web-ui/cake-physics.test.mts + 透传退出码」，不做任何数值加工。

可证伪自检（`--selfcheck`）：复制一份 cakePhysics.ts 到临时目录，注入缺陷
（CAKE_RETENTION_GAIN=0 → 厚薄饼持液不再有差别），用同一套关键断言跑出失败——
证明这组断言确实能识破「厚度无关持液」这类缺陷，而不是恒真。

用法：
  python3 tests/gates/cake_physics_gate.py
  python3 tests/gates/cake_physics_gate.py --selfcheck
"""
from __future__ import annotations

import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TSX = ROOT / "packages" / "gateway" / "node_modules" / ".bin" / "tsx"
TEST = ROOT / "tests" / "web-ui" / "cake-physics.test.mts"
SRC = ROOT / "packages" / "web-ui" / "src" / "cakePhysics.ts"


def _run(args: list[str], timeout: int = 90) -> subprocess.CompletedProcess[str]:
    return subprocess.run(args, cwd=str(ROOT), capture_output=True, text=True, timeout=timeout)


def selfcheck() -> int:
    """注入缺陷：把厚薄持液增益常量改成 0，关键断言必须判红。"""
    if not TSX.exists():
        print(f"[cake-physics] 可证伪自检 FAIL：找不到 tsx（{TSX}）", file=sys.stderr)
        return 1
    src = SRC.read_text(encoding="utf-8")
    mutated, n = re.subn(r"export const CAKE_RETENTION_GAIN\s*=\s*[0-9.]+;",
                         "export const CAKE_RETENTION_GAIN = 0.0;", src)
    if n != 1:
        print("[cake-physics] 可证伪自检 FAIL：未能定位 CAKE_RETENTION_GAIN（正则失配）", file=sys.stderr)
        return 1
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        (tmp / "cakePhysics.ts").write_text(mutated, encoding="utf-8")
        probe = tmp / "probe.mts"
        probe.write_text(
            'import { thicknessHoldUpFactor } from "./cakePhysics.ts";\n'
            "const thick = thicknessHoldUpFactor(30, 8);\n"
            "const thin = thicknessHoldUpFactor(5, 8);\n"
            "// 与 cake-physics.test.mts 同式的关键断言：厚饼持液因子必须显著高于薄饼\n"
            "if (!(thick > thin + 0.05)) { console.log('DEFECT_CAUGHT'); process.exit(1); }\n"
            "console.log('DEFECT_MISSED'); process.exit(0);\n",
            encoding="utf-8",
        )
        r = _run([str(TSX), str(probe)], timeout=60)
        out = (r.stdout + r.stderr).strip()
        if r.returncode != 0 and "DEFECT_CAUGHT" in out:
            print("[cake-physics] 可证伪自检通过：注入 CAKE_RETENTION_GAIN=0 缺陷后关键断言判红")
            return 0
        print(f"[cake-physics] 可证伪自检 FAIL：缺陷未被识破（rc={r.returncode}）：{out[-200:]}",
              file=sys.stderr)
        return 1


def main() -> int:
    args = sys.argv[1:]
    if "--selfcheck" in args:
        return selfcheck()
    if not TSX.exists():
        print(f"[cake-physics] FAIL：缺 tsx 运行时（{TSX}）——先 pnpm install", file=sys.stderr)
        return 1
    if not TEST.exists():
        print(f"[cake-physics] FAIL：缺测试脚本 {TEST}", file=sys.stderr)
        return 1
    r = _run([str(TSX), str(TEST)])
    out = (r.stdout + r.stderr).strip()
    tail = out.splitlines()[-1] if out else "(无输出)"
    if r.returncode != 0:
        print(f"[cake-physics] FAIL（rc={r.returncode}）：{tail}", file=sys.stderr)
        return 1
    print(f"[cake-physics] 通过：{tail}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
