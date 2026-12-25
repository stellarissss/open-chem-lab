#!/usr/bin/env python3
"""从细节 SVG 派生法线/粗糙度贴图（04 §四、§六）。

同一份 SVG 路径既驱动 2D 缩略图细节，又经灰度高度图 → Sobel 派生 3D 微表面；
只用于刻度、铭牌、滚花、砖缝、散热百叶、金属网等**局部细节**，不把整件线稿压成浮雕。
输出确定（无随机、无时间依赖），可作为构建期资产直接入库，零运行时开销。

用法：python3 tools/gen-detail-maps.py
"""
from __future__ import annotations

from pathlib import Path
import io
import numpy as np
import cairosvg
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SVG_DIR = ROOT / "tools" / "detail-svg"
OUT_DIR = ROOT / "packages" / "web-ui" / "public" / "pbr"
SIZE = 512


def svg_height(svg: str) -> np.ndarray:
    """SVG → 灰度高度图（白=凸起，黑=凹陷），归一化到 [0,1]。"""
    png = cairosvg.svg2png(bytestring=svg.encode("utf-8"), output_width=SIZE,
                           output_height=SIZE, background_color="#000000")
    rgb = np.asarray(Image.open(io.BytesIO(png)).convert("RGB"), dtype=np.float32)
    # 白灰阶即高度；黑底 0
    return rgb.mean(axis=2) / 255.0


def height_to_normal(h: np.ndarray, strength: float) -> np.ndarray:
    """Sobel 高度梯度 → OpenGL 切空间法线（+Y 朝上，与 uv 一致）。"""
    gx = np.zeros_like(h)
    gy = np.zeros_like(h)
    gx[1:-1, 1:-1] = (
        (h[:-2, 2:] + 2 * h[1:-1, 2:] + h[2:, 2:])
        - (h[:-2, :-2] + 2 * h[1:-1, :-2] + h[2:, :-2])
    )
    gy[1:-1, 1:-1] = (
        (h[2:, :-2] + 2 * h[2:, 1:-1] + h[2:, 2:])
        - (h[:-2, :-2] + 2 * h[:-2, 1:-1] + h[:-2, 2:])
    )
    nx = -gx * strength
    ny = gy * strength
    nz = np.ones_like(h)
    inv = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz)
    return np.stack([(nx * inv * 0.5 + 0.5) * 255,
                     (ny * inv * 0.5 + 0.5) * 255,
                     (nz * inv * 0.5 + 0.5) * 255], axis=2).clip(0, 255).astype(np.uint8)


def derive(name: str, strength: float, rough_hi: float, rough_lo: float) -> None:
    svg = (SVG_DIR / f"{name}.svg").read_text(encoding="utf-8")
    h = svg_height(svg)
    normal = height_to_normal(h, strength)
    # 凹陷处积垢更粗糙，凸起抛光面更光滑；均值居中，不覆盖令牌基色
    rough = (rough_hi + (rough_lo - rough_hi) * h) * 255
    Image.fromarray(normal, "RGB").save(OUT_DIR / f"detail-{name}-normalgl.jpg", quality=88, optimize=True)
    Image.fromarray(rough.clip(0, 255).astype(np.uint8), "L").save(
        OUT_DIR / f"detail-{name}-roughness.jpg", quality=88, optimize=True)
    print(f"[ok] {name}: height std={h.std():.3f}")


def reinforce_flat_normals() -> None:
    """部分 CC0 表面（拉丝金属/平滑木饰面）法线近乎平坦，用其粗糙度图派生微表面起伏。"""
    for name, strength in [("brushed-steel", 1.1), ("wood", 0.8)]:
        rough = OUT_DIR / f"{name}-roughness.jpg"
        normal = OUT_DIR / f"{name}-normalgl.jpg"
        if not rough.exists() or not normal.exists():
            continue
        h = 1.0 - np.asarray(Image.open(rough).convert("L"), dtype=np.float32) / 255.0
        current = np.asarray(Image.open(normal).convert("RGB"), dtype=np.float32)
        if current[:, :, :2].std() > 2.0:
            continue
        Image.fromarray(height_to_normal(h, strength), "RGB").save(normal, quality=88, optimize=True)
        print(f"[ok] {name}: normal reinforced from roughness")


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for name, strength, hi, lo in [
        ("graduations", 1.8, 0.78, 0.28),
        ("nameplate", 2.4, 0.72, 0.22),
        ("knurl", 2.6, 0.80, 0.26),
        ("firebrick", 2.2, 0.92, 0.64),
        ("vent", 2.5, 0.88, 0.30),
        ("mesh", 2.0, 0.82, 0.24),
    ]:
        derive(name, strength, hi, lo)
    reinforce_flat_normals()


if __name__ == "__main__":
    main()
