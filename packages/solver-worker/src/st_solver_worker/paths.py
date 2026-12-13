"""仓库根定位（单一口径）。

为什么需要这个模块：
    本地开发时源码在 `packages/solver-worker/src/st_solver_worker/`，上溯四层才是仓库根；
    容器部署时 Dockerfile 把 `src/` 与 `content/` 平铺到 `/app`，只上溯两层。
    历史上 `constants.py` / `colorimetry.py` 各自硬编码 `parents[4]`，`solver.py` 却认
    `ST_REPO_ROOT`——口径分裂的后果是「本地全绿、容器启动即 IndexError」，
    而部署门禁只跑得到接口，看不到 import 期的崩溃。
    现在**只有这一个函数**能回答「仓库根在哪」，其它模块一律调用它。

解析顺序（宁可启动失败，也不要带着猜出来的路径跑）：
    1. `ST_REPO_ROOT` 环境变量（容器显式给定，最优先）；
    2. 从本文件所在目录逐级上溯，**按事实层标记文件**认定仓库根
       （`content/rules/neutralization/physics/thermal.json`）。不数层数——目录深度
       会随打包方式变化，标记文件不会；
    3. 都找不到：抛 RuntimeError 并打印已搜索的路径，让部署问题一眼可诊。
"""
from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path

# 事实层标记：存在这个文件才说明「这里是仓库根」。它由物化规则集长期保证存在。
_MARKER = Path("content") / "rules" / "neutralization" / "physics" / "thermal.json"


@lru_cache(maxsize=1)
def repo_root() -> Path:
    """返回仓库根（含 content/ 事实层）。同一进程内只解析一次。"""
    override = os.environ.get("ST_REPO_ROOT")
    if override:
        root = Path(override).resolve()
        if not (root / _MARKER).is_file():
            raise RuntimeError(
                f"ST_REPO_ROOT={root} 下找不到事实层标记 {_MARKER.as_posix()}；"
                "容器镜像必须把 content/ 与 src/ 一起 COPY 到同一层"
            )
        return root

    here = Path(__file__).resolve()
    searched: list[str] = []
    for parent in here.parents:
        searched.append(str(parent))
        if (parent / _MARKER).is_file():
            return parent

    raise RuntimeError(
        "无法定位仓库根：从 "
        f"{here} 上溯均未找到 {_MARKER.as_posix()}（已搜索 {len(searched)} 层）。"
        "本地开发请确认在仓库内运行；容器部署请设置 ST_REPO_ROOT=/app 并保证 content/ 已 COPY。"
    )
