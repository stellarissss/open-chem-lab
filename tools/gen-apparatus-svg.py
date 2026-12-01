#!/usr/bin/env python3
"""从 apparatus 卡的 render 尺寸生成缩略图 SVG（纯 path/基本图元，无 <text>）。

为什么需要：010 的 6 件新器材是程序化几何（LatheGeometry / 组合体），没有 tikz 源。
它们的缩略图不需要另画一套——卡里的 `render.height_mm/width_mm` 就是真实外形，
按它生成轮廓即可，比例天然与 3D 模型一致（04 §六「缩略图比例与实体一致」）。

产物许可：CC0-1.0（本项目自产、放弃权利），在 assets/attribution/ASSETS.csv 逐行署名。

用法：python3 tools/gen-apparatus-svg.py [repo_root]
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

STROKE = "#000"
SW = 0.9


def _trim(m: re.Match[str]) -> str:
    """把 20.400000000000002 之类的浮点尾巴压到 2 位，减小文件体积、便于 diff。"""
    return f"{float(m.group(0)):.2f}"


def svg(w: float, h: float, body: str) -> str:
    body = re.sub(r"\d+\.\d{3,}", _trim, body)
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{w:g}" height="{h:g}" '
        f'viewBox="0 0 {w:g} {h:g}" fill="none" stroke="{STROKE}" '
        f'stroke-width="{SW}" stroke-linejoin="round" stroke-linecap="round">'
        f"{body}</svg>\n"
    )


def balance(w: float, h: float) -> str:
    # 机身（下 2/3）+ 称量盘（上）+ 数显窗 + 去皮键
    body = (
        f'<path d="M6 {h * 0.34}h{w - 12}a5 5 0 0 1 5 5v{h * 0.6 - 5}a5 5 0 0 1-5 5H6a5 5 0 0 1-5-5'
        f'V{h * 0.34 + 5}a5 5 0 0 1 5-5Z"/>'
        f'<path d="M{w * 0.06} {h * 0.34}V{h * 0.22}h{w * 0.88}V{h * 0.34}"/>'
        f'<path d="M{w * 0.34} {h * 0.5}h{w * 0.3}v{h * 0.2}h-{w * 0.3}Z"/>'
        f'<path d="M{w * 0.72} {h * 0.52}h{w * 0.14}v{h * 0.16}h-{w * 0.14}Z"/>'
    )
    return svg(w, h, body)


def spatula(w: float, h: float) -> str:
    # 左端勺头、中间柄、右端扁铲（真实双头药匙）
    body = (
        f'<path d="M{w * 0.02} {h * 0.5}c0-{h * 0.36} {w * 0.1}-{h * 0.36} {w * 0.1} 0'
        f'c0 {h * 0.36}-{w * 0.1} {h * 0.36}-{w * 0.1} 0Z"/>'
        f'<path d="M{w * 0.12} {h * 0.44}h{w * 0.72}v{h * 0.12}h-{w * 0.72}Z"/>'
        f'<path d="M{w * 0.84} {h * 0.34}l{w * 0.14} {h * 0.08}v{h * 0.16}l-{w * 0.14} {h * 0.08}Z"/>'
    )
    return svg(w, h, body)


def rod(w: float, h: float) -> str:
    body = f'<path d="M{h / 2} 0h{w - h}a{h / 2} {h / 2} 0 0 1 0 {h}h-{w - h}a{h / 2} {h / 2} 0 0 1 0-{h}Z"/>'
    return svg(w, h, body)


def thermometer(w: float, h: float) -> str:
    bodyTop = h * 0.33
    body = (
        f'<path d="M2 4a4 4 0 0 1 4-4h{w * 0.5}a4 4 0 0 1 4 4v{bodyTop - 8}a4 4 0 0 1-4 4'
        f'H6a4 4 0 0 1-4-4Z"/>'
        f'<path d="M{w * 0.14} {h * 0.06}h{w * 0.3}v{h * 0.14}h-{w * 0.3}Z"/>'
        f'<path d="M{w * 0.28} {h * 0.33}v{h * 0.55}"/>'
        f'<path d="M{w * 0.19} {h * 0.33}v{h * 0.53}l{w * 0.09} {h * 0.14} {w * 0.09}-{h * 0.14}'
        f'V{h * 0.33}"/>'
        f'<path d="M2 {bodyTop}c-3 {h * 0.1}-1 {h * 0.2} 3 {h * 0.16}"/>'
    )
    return svg(w, h, body)


def ph_meter(w: float, h: float) -> str:
    body = (
        f'<path d="M4 4a4 4 0 0 1 4-4h{w - 16}a4 4 0 0 1 4 4v{h * 0.66}a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4Z"/>'
        f'<path d="M{w * 0.24} {h * 0.08}h{w * 0.52}v{h * 0.14}h-{w * 0.52}Z"/>'
        f'<path d="M{w * 0.18} {h * 0.72}h{w * 0.64}v{h * 0.22}l-{w * 0.32} {h * 0.06}-{w * 0.32}-{h * 0.06}Z"/>'
    )
    return svg(w, h, body)


def jar(w: float, h: float) -> str:
    shoulder = h * 0.2
    body = (
        f'<path d="M{w * 0.2} 0h{w * 0.6}v{h * 0.07}H{w * 0.2}Z"/>'
        f'<path d="M{w * 0.26} {h * 0.07}v{h * 0.05}h{w * 0.48}V{h * 0.07}"/>'
        f'<path d="M{w * 0.06} {shoulder}h{w * 0.88}v{h * 0.74}a4 4 0 0 1-4 4H{w * 0.1}'
        f'a4 4 0 0 1-4-4Z"/>'
        f'<path d="M{w * 0.16} {h * 0.42}h{w * 0.68}v{h * 0.42}h-{w * 0.68}Z" stroke-dasharray="2 2"/>'
    )
    return svg(w, h, body)


def bottle(w: float, h: float) -> str:
    # 细颈试剂瓶：螺旋盖 + 短颈 + 斜肩 + 直筒身 + 标签区（与 profiles.reagentBottle250 同源）
    neckTop = h * 0.05
    shoulder = h * 0.26
    body = (
        f'<path d="M{w * 0.36} 0h{w * 0.28}v{h * 0.04}H{w * 0.36}Z"/>'
        f'<path d="M{w * 0.39} {h * 0.04}v{h * 0.03}h{w * 0.22}V{h * 0.04}"/>'
        f'<path d="M{w * 0.40} {neckTop}V{shoulder}L{w * 0.06} {shoulder + h * 0.06}V{h * 0.92}'
        f'a4 4 0 0 0 4 4h{w * 0.8}a4 4 0 0 0 4-4V{shoulder + h * 0.06}L{w * 0.60} {shoulder}'
        f'V{neckTop}"/>'
        f'<path d="M{w * 0.16} {h * 0.46}h{w * 0.68}v{h * 0.36}h-{w * 0.68}Z" stroke-dasharray="2 2"/>'
    )
    return svg(w, h, body)


RENDER = {
    "reagent_bottle": bottle,
    "electronic_balance": balance,
    "spatula": spatula,
    "stirring_rod": rod,
    "digital_thermometer": thermometer,
    "ph_meter_pen": ph_meter,
    "reagent_jar": jar,
}


def main() -> int:
    root = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[1]
    out = root / "assets" / "apparatus"
    out.mkdir(parents=True, exist_ok=True)
    cards = {p.stem: p for p in (root / "content" / "rules").rglob("apparatus/*.json")}
    written = 0
    for aid, fn in RENDER.items():
        card = json.loads(cards[aid].read_text(encoding="utf-8"))
        r = card["render"]
        target = out / f"{aid}.svg"
        target.write_text(fn(float(r["width_mm"]), float(r["height_mm"])), encoding="utf-8")
        written += 1
        print(f"[gen-svg] {target.relative_to(root)}  {r['width_mm']}×{r['height_mm']} mm")
    print(f"[gen-svg] 共 {written} 个缩略图（轮廓取自 apparatus 卡 render 尺寸）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
