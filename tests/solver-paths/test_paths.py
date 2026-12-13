#!/usr/bin/env python3
"""求解器事实层路径门禁（部署回归）。

背景（2026-12-13 玩家视角测评 · P0-1）：
    本地 `pnpm dev` 全绿，官方 `docker compose up -d --build` 起服时 solver-worker
    启动即崩：`constants.py:19` 硬编码 `parents[4]`，容器里源码在 `/app/src/st_solver_worker/`，
    上溯四层越界 → `IndexError: 4`。本地目录深两层，所以这个崩溃**在本地永远复现不了**。

本门禁不再依赖 docker，直接复现「展平布局」：
    1. 本地布局下 `repo_root()` 指向真正的仓库根；
    2. 把包与最小事实层复制成 `<tmp>/app/{src,content}`（容器形状），子进程 import
       `constants`，必须读到物理常数而不是抛 IndexError / FileNotFound；
    3. `ST_REPO_ROOT` 指错时**必须**抛错，不许带着猜出来的路径继续跑；
    4. 静态护栏：除 `paths.py` 外任何模块不得再写 `parents[` 或自己读 `ST_REPO_ROOT`。
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "packages" / "solver-worker" / "src" / "st_solver_worker"
MARKER = Path("content") / "rules" / "neutralization" / "physics" / "thermal.json"

failures: list[str] = []


def check(name: str, cond: bool, detail: str = "") -> None:
    print(("PASS " if cond else "FAIL ") + name + (f" — {detail}" if detail else ""))
    if not cond:
        failures.append(name)


def run_py(code: str, *, cwd: Path, pythonpath: Path, env_extra: dict[str, str] | None = None) -> subprocess.CompletedProcess[str]:
    env = {k: v for k, v in os.environ.items() if k != "ST_REPO_ROOT"}
    env["PYTHONPATH"] = str(pythonpath)
    env.update(env_extra or {})
    return subprocess.run([sys.executable, "-c", code], cwd=str(cwd), env=env,
                          capture_output=True, text=True, timeout=60)


def main() -> int:
    # 1. 本地布局
    probe = run_py(
        "import json, st_solver_worker.constants as c, st_solver_worker.paths as p;"
        "print(json.dumps({'root': str(p.repo_root()), 'gas': c.value('gas_constant_J_per_molK')}))",
        cwd=ROOT, pythonpath=ROOT / "packages" / "solver-worker" / "src",
    )
    ok = probe.returncode == 0
    detail = (probe.stdout.strip() or probe.stderr.strip().splitlines()[-1:][0] if probe.stderr else "")
    check("本地布局：import constants 并解析仓库根", ok, detail)
    if ok:
        got = json.loads(probe.stdout.strip().splitlines()[-1])
        check("本地布局：repo_root 指向仓库根", Path(got["root"]) == ROOT, got["root"])
        expected = json.loads((ROOT / MARKER).read_text(encoding="utf-8"))["constants"]
        check("本地布局：物理常数与事实层一致",
              got["gas"] == float(expected["gas_constant_J_per_molK"]["value"]), str(got["gas"]))

    # 2. 容器展平布局：<tmp>/app/src + <tmp>/app/content（与 Dockerfile 的 /app 同形）
    with tempfile.TemporaryDirectory(prefix="st-container-shape-") as td:
        app = Path(td) / "app"
        shutil.copytree(SRC, app / "src" / "st_solver_worker",
                        ignore=shutil.ignore_patterns("__pycache__"))
        (app / MARKER).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT / MARKER, app / MARKER)
        (app / "content" / "optics").mkdir(parents=True, exist_ok=True)
        for f in ("species_spectra.json", "flame_lines.json"):
            shutil.copy2(ROOT / "content" / "optics" / f, app / "content" / "optics" / f)
        (app / "content" / "materialized").mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT / "content" / "materialized" / "ruleset.json", app / "content" / "materialized" / "ruleset.json")

        shaped = run_py(
            "import json, st_solver_worker.constants as c, st_solver_worker.paths as p;"
            "print(json.dumps({'root': str(p.repo_root()), 'gas': c.value('gas_constant_J_per_molK')}))",
            cwd=app, pythonpath=app / "src",
        )
        ok = shaped.returncode == 0
        err = shaped.stderr.strip().splitlines()[-1] if shaped.stderr.strip() else ""
        check("展平布局：import constants 不崩（旧实现 IndexError: 4）", ok, err or shaped.stdout.strip())
        if ok:
            got = json.loads(shaped.stdout.strip().splitlines()[-1])
            check("展平布局：repo_root 认到 /app 形状的根", Path(got["root"]) == app.resolve(), got["root"])

        # 3. ST_REPO_ROOT 指错必须大声失败
        wrong = run_py("import st_solver_worker.paths as p; p.repo_root()",
                       cwd=app, pythonpath=app / "src", env_extra={"ST_REPO_ROOT": str(Path(td) / "nowhere")})
        check("ST_REPO_ROOT 指错：抛 RuntimeError 而非静默回退",
              wrong.returncode != 0 and "ST_REPO_ROOT" in (wrong.stderr or ""),
              (wrong.stderr.strip().splitlines()[-1] if wrong.stderr.strip() else "未抛错"))

        # 3b. 显式 ST_REPO_ROOT 正确时优先采用（容器编排会设置）
        good = run_py("import st_solver_worker.paths as p; print(p.repo_root())",
                      cwd=app, pythonpath=app / "src", env_extra={"ST_REPO_ROOT": str(app)})
        check("ST_REPO_ROOT 正确：优先采用环境变量",
              good.returncode == 0 and Path(good.stdout.strip().splitlines()[-1]) == app.resolve(),
              good.stderr.strip().splitlines()[-1] if good.stderr.strip() else good.stdout.strip())

    # 4. 静态护栏：路径口径只许有一个出口
    offenders_parents = []
    offenders_env = []
    for f in sorted(SRC.glob("*.py")):
        if f.name == "paths.py":
            continue
        text = f.read_text(encoding="utf-8")
        for i, line in enumerate(text.splitlines(), 1):
            # 只看代码，不看注释：注释里写「历史教训：parents[4]」不构成第二个口径
            code = line.split("#", 1)[0]
            if "parents[" in code:
                offenders_parents.append(f"{f.name}:{i}")
            if "ST_REPO_ROOT" in code:
                offenders_env.append(f"{f.name}:{i}")
    check("静态护栏：除 paths.py 外无 parents[ 硬编码", not offenders_parents, ", ".join(offenders_parents))
    check("静态护栏：除 paths.py 外无 ST_REPO_ROOT 自行解析", not offenders_env, ", ".join(offenders_env))

    print()
    if failures:
        print(f"[solver-paths] FAIL：{len(failures)} 项未通过 — " + "; ".join(failures))
        return 1
    print("[solver-paths] 通过：本地/容器两种布局同一口径，指错会失败，护栏闭合")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
