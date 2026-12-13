"""跨装置物理常数（spec-015 阶段 E）：单一来源 = 物化 ruleset 的 physics_constants。

为什么单列一个模块：
    同一批常数曾经在前端 `devicePhysics.ts`、求解器 `solver.py`、`thermal.py` 三处各写一遍，
    值恰好一致纯属巧合——改一处就会静默漂移（气压差 0.1 % 在集气量上就是几毫升）。
    这里只做一件事：从 JSON 读一次，暴露成模块常量；任何新增常数先写 JSON 再从这里取。

口径：
    - 数值不在这里判断对错（schema 与 tests/device-physics 的一致性断言负责）；
    - 导入时不抛异常以外的副作用：文件缺失直接抛，宁可启动失败也不要带着默认值跑。
"""
from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any

from .paths import repo_root

# 路径解析统一走 paths.repo_root()：本地是 packages/solver-worker/src/...，容器是 /app/src/...，
# 层数不同。写死 parents[4] 在容器里会直接 IndexError（016 交付事故的根因之一）。
_JSON = repo_root() / "content" / "rules" / "neutralization" / "physics" / "thermal.json"


@lru_cache(maxsize=1)
def thermal_card() -> dict[str, Any]:
    data = json.loads(_JSON.read_text(encoding="utf-8"))
    return data["constants"]


def value(key: str) -> float:
    entry = thermal_card()[key]
    return float(entry["value"])


# ---- 通用常数（与前端 devicePhysics.ts 同名同值，由一致性断言守护）----
GAS_CONSTANT_J_PER_MOL_K: float = value("gas_constant_J_per_molK")
STANDARD_ATMOSPHERE_PA: float = value("standard_atmosphere_Pa")
STANDARD_ATMOSPHERE_MMHG: float = value("standard_atmosphere_mmHg")
AIR_VISCOSITY_PA_S: float = value("air_viscosity_Pa_s")
AIR_DENSITY_KG_PER_M3: float = value("air_density_kg_per_m3")

# ---- 水（热演化与中和放热共用）----
WATER_CP_J_PER_G_K: float = value("water_cp_J_per_gK")
WATER_DENSITY_G_PER_L: float = value("water_density_g_per_L")
WATER_MOLAR_MASS_G_PER_MOL = 18.01528  # IUPAC 原子量 H 1.008×2 + O 15.9994
