#!/usr/bin/env python3
"""颜色参考 fixture 的生成器（015 阶段 I · 3.3）。

**独立于运行时管线**：不 import `colorimetry`，自己读数据文件、自己插值、自己积分。
运行时用 1 nm 矩形求和（快、够用）；这里用 0.1 nm 网格 + 梯形/矩形混合积分（慢、更细），
两条路径只在「网格与求和方式」上不同——这正是对拍要验证的东西：若运行时把白点归一、
光程换算或谱叠加写错，两边不可能同时错成一样。

产物 `tests/fixtures/optics/colour.json` 存**物理量 XYZ 与色度 xy**，不存 rgb：
rgb 依赖表现层映射（曝光、饱和度、色域策略），那是视觉验收的事，不是物理基准。

用法：
    packages/solver-worker/.venv/bin/python tools/gen-colour-fixture.py          # 生成
    packages/solver-worker/.venv/bin/python tools/gen-colour-fixture.py --check  # 校验与文件一致
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np

GRID_NM = 0.1
EMIT_GRID_NM = 0.01


def cmfs_and_illuminant():
    import colour
    from colour import MSDS_CMFS, SDS_ILLUMINANTS
    from colour.colorimetry import SpectralShape

    shape = SpectralShape(360.0, 780.0, GRID_NM)
    cmfs = MSDS_CMFS["CIE 1931 2 Degree Standard Observer"].copy().align(shape)
    illum = SDS_ILLUMINANTS["D65"].copy().align(shape)
    wl = np.asarray(cmfs.wavelengths, dtype=float)
    bar = np.asarray(cmfs.values, dtype=float)[:, :3]
    s = np.asarray(illum.values, dtype=float)
    # 白点归一：只除 Σ S·ȳ（与运行时同一定义；连续积分里 Δλ 上下约掉，离散求和不需再乘）
    return colour, wl, bar, s, 0.0


def load_records(root: Path) -> dict:
    data = json.loads((root / "content" / "optics" / "species_spectra.json").read_text(encoding="utf-8"))
    return {"version": data["spectra_version"], "records": {r["species_id"]: r for r in data["records"]}}


def load_flame(root: Path) -> dict:
    data = json.loads((root / "content" / "optics" / "flame_lines.json").read_text(encoding="utf-8"))
    return {"version": data["flame_lines_version"], "elements": {e["element"]: e for e in data["elements"]}}


def epsilon(record: dict, wl: np.ndarray) -> np.ndarray:
    """与运行时同一条公式，但插值/求和独立实现。"""
    if record["method"] == "measured":
        pts = sorted(record["points"], key=lambda p: p[0])
        xs = np.array([p[0] for p in pts], dtype=float)
        ys = np.array([p[1] for p in pts], dtype=float)
        return np.interp(wl, xs, ys, left=0.0, right=0.0)
    out = np.zeros_like(wl)
    for band in record.get("bands", []):
        out += float(band["epsilon_max"]) * np.exp(
            -4.0 * np.log(2.0) * ((wl - float(band["lambda_max_nm"])) / float(band["fwhm_nm"])) ** 2)
    return out


def absorption_xyz(records: dict, concentrations: dict, path_mm: float,
                   wl: np.ndarray, bar: np.ndarray, s: np.ndarray, k: float) -> np.ndarray:
    a = np.zeros_like(wl)
    for sid, conc in concentrations.items():
        rec = records.get(sid)
        if rec is None:
            continue
        a += epsilon(rec, wl) * float(conc) * (float(path_mm) / 10.0)
    t = np.power(10.0, -np.clip(a, 0.0, 300.0))
    # XYZ = Σ(T·S·x̄) / Σ(S·ȳ)：白点归一**只除 Y 的积分**，不逐通道除
    return np.sum((t * s)[:, None] * bar, axis=0) / np.sum(s * bar[:, 1])


def emission_xyz(element: dict, wl: np.ndarray, bar: np.ndarray) -> np.ndarray:
    spec = np.zeros_like(wl)
    for ln in element["lines"]:
        fwhm = max(1e-4, float(ln.get("fwhm_nm", 0.02)))
        spec += float(ln["relative_intensity"]) * np.exp(
            -4.0 * np.log(2.0) * ((wl - float(ln["wavelength_nm"])) / fwhm) ** 2)
    xyz = np.sum(spec[:, None] * bar, axis=0)
    return xyz / float(xyz[1])


def xy_of(xyz: np.ndarray) -> list[float]:
    total = float(np.sum(xyz))
    return [round(float(xyz[0] / total), 6), round(float(xyz[1] / total), 6)]


def build(root: Path) -> dict:
    colour, wl, bar, s, k = cmfs_and_illuminant()
    spectra = load_records(root)
    flame = load_flame(root)

    cases = [
        {"name": "cu-5mM-38mm", "concentrations": {"Cu+2": 0.005}, "path_mm": 38.0},
        {"name": "cu-20mM-38mm", "concentrations": {"Cu+2": 0.02}, "path_mm": 38.0},
        {"name": "cu-50mM-38mm", "concentrations": {"Cu+2": 0.05}, "path_mm": 38.0},
        {"name": "cu-20mM-10mm", "concentrations": {"Cu+2": 0.02}, "path_mm": 10.0},
        {"name": "cu-20mM-80mm", "concentrations": {"Cu+2": 0.02}, "path_mm": 80.0},
        {"name": "mno4-0.1mM-38mm", "concentrations": {"MnO4-": 1e-4}, "path_mm": 38.0},
        {"name": "mix-cu-mno4-38mm",
         "concentrations": {"Cu+2": 0.02, "MnO4-": 5e-5}, "path_mm": 38.0},
        {"name": "phenolphthalein-0.1mM-38mm",
         "concentrations": {"phenolphthalein_base": 1e-4}, "path_mm": 38.0},
    ]
    for case in cases:
        xyz = absorption_xyz(spectra["records"], case["concentrations"], case["path_mm"], wl, bar, s, k)
        case["xyz"] = [round(float(v), 9) for v in xyz]
        case["xy"] = xy_of(xyz)

    # 发射用更细的网格，重新取一次 CMFS（窄线需要）
    from colour import MSDS_CMFS
    from colour.colorimetry import SpectralShape

    shape = SpectralShape(360.0, 780.0, EMIT_GRID_NM)
    cmfs_fine = MSDS_CMFS["CIE 1931 2 Degree Standard Observer"].copy().align(shape)
    wl_f = np.asarray(cmfs_fine.wavelengths, dtype=float)
    bar_f = np.asarray(cmfs_fine.values, dtype=float)[:, :3]
    emissions = []
    for sym, element in flame["elements"].items():
        xyz = emission_xyz(element, wl_f, bar_f)
        emissions.append({"element": sym, "xyz": [round(float(v), 9) for v in xyz],
                          "xy": xy_of(xyz)})

    return {
        "schema_version": "st.colour_fixture.v1",
        "meta": {
            "generated_by": "tools/gen-colour-fixture.py",
            "method": f"独立实现：{GRID_NM} nm 网格（吸收）/ {EMIT_GRID_NM} nm（发射）矩阵求和，"
                      "不 import 运行时 colorimetry；白点归一只除 ΣS·ȳ",
            "tolerance": {
                "xyz_rel": 0.002,
                "xy_abs": 0.002,
                "note": "1 nm 矩形求和 vs 0.1 nm 细网格的离散化差异上界；实测余量见 tests/optics 输出",
            },
            "species_spectra_version": spectra["version"],
            "flame_lines_version": flame["version"],
        },
        "absorption": cases,
        "emission": emissions,
    }


def main() -> int:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    root = Path(args[0]) if args else Path(__file__).resolve().parents[1]
    out = root / "tests" / "fixtures" / "optics" / "colour.json"
    payload = build(root)
    text = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    if "--check" in sys.argv:
        if not out.exists():
            print(f"[gen-colour-fixture] 缺少 {out}", file=sys.stderr)
            return 1
        if out.read_text(encoding="utf-8") != text:
            print("[gen-colour-fixture] fixture 与当前数据/算法不一致（重跑本工具生成）", file=sys.stderr)
            return 1
        print("[gen-colour-fixture] 通过：fixture 与当前谱表/焰色表一致")
        return 0
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(text, encoding="utf-8")
    print(f"[gen-colour-fixture] 已生成 {out.relative_to(root)}："
          f"{len(payload['absorption'])} 条吸收 + {len(payload['emission'])} 条发射")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
