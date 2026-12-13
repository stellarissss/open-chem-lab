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


def stand(w: float, h: float) -> str:
    body = (
        f'<path d="M{w*0.04} {h*0.94}h{w*0.42}v{h*0.04}H{w*0.04}Z"/>'
        f'<path d="M{w*0.25} {h*0.94}V{h*0.03}"/>'
        f'<path d="M{w*0.25} {h*0.18}h{w*0.34}v{h*0.05}H{w*0.25}Z"/>'
        f'<path d="M{w*0.62} {h*0.2}l{w*0.24} {h*0.03}"/>'
    )
    return svg(w, h, body)

def clamp(w: float, h: float) -> str:
    body = (
        f'<path d="M{w*0.08} {h*0.2}h{w*0.44}v{h*0.6}H{w*0.08}Z"/>'
        f'<path d="M{w*0.52} {h*0.32}h{w*0.32}v{h*0.1}H{w*0.52}"/>'
        f'<path d="M{w*0.52} {h*0.58}h{w*0.32}v{h*0.1}H{w*0.52}"/>'
        f'<path d="M{w*0.28} {h*0.2}v-{h*0.12}h{w*0.1}v{h*0.12}"/>'
        f'<path d="M{w*0.86} {h*0.44}h{w*0.1}"/>'
    )
    return svg(w, h, body)

def ring(w: float, h: float) -> str:
    cy = h * 0.45
    body = (
        f'<ellipse cx="{w*0.38}" cy="{cy}" rx="{w*0.3}" ry="{h*0.3}"/>'
        f'<ellipse cx="{w*0.38}" cy="{cy}" rx="{w*0.24}" ry="{h*0.2}"/>'
        f'<path d="M{w*0.68} {cy}h{w*0.26}"/>'
        f'<path d="M{w*0.94} {cy-h*0.12}v{h*0.24}"/>'
    )
    return svg(w, h, body)

def tripod(w: float, h: float) -> str:
    body = (
        f'<ellipse cx="{w/2}" cy="{h*0.12}" rx="{w*0.28}" ry="{h*0.06}"/>'
        f'<path d="M{w*0.26} {h*0.16}L{w*0.12} {h*0.95}"/>'
        f'<path d="M{w*0.74} {h*0.16}L{w*0.88} {h*0.95}"/>'
        f'<path d="M{w*0.5} {h*0.18}V{h*0.95}"/>'
        f'<path d="M{w*0.12} {h*0.95}h{w*0.76}"/>'
    )
    return svg(w, h, body)

def gauze(w: float, h: float) -> str:
    lines = "".join(f'<path d="M{x} {h*0.1}v{h*0.8}"/>' for x in [w*0.1*i for i in range(1, 10)])
    rows = "".join(f'<path d="M{w*0.04} {h*0.1*i}H{w*0.96}"/>' for i in range(1, 5))
    body = (
        f'<path d="M{w*0.04} {h*0.1}h{w*0.92}v{h*0.8}H{w*0.04}Z"/>'
        f'<circle cx="{w/2}" cy="{h/2}" r="{min(w,h)*0.3}"/>'
        + lines + rows
    )
    return svg(w, h, body)

def funnel(w: float, h: float) -> str:
    body = (
        f'<path d="M{w*0.06} {h*0.04}h{w*0.88}L{w*0.56} {h*0.56}H{w*0.44}Z"/>'
        f'<path d="M{w*0.44} {h*0.56}h{w*0.12}v{h*0.4}h-{w*0.12}Z"/>'
        f'<path d="M{w*0.44} {h*0.96}h{w*0.12}"/>'
    )
    return svg(w, h, body)

def paper(w: float, h: float) -> str:
    body = (
        f'<circle cx="{w/2}" cy="{h/2}" r="{w*0.46}"/>'
        f'<path d="M{w/2} {h*0.06}v{h*0.88}"/>'
        f'<path d="M{w*0.08} {h/2}h{w*0.84}"/>'
    )
    return svg(w, h, body)

def stopper(w: float, h: float) -> str:
    body = (
        f'<path d="M{w*0.36} {h*0.94}h{w*0.28}l{w*0.1} -{h*0.8}h-{w*0.48}Z"/>'
        f'<path d="M{w*0.44} {h*0.94}h{w*0.12}v-{h*0.8}h-{w*0.12}Z"/>'
        f'<path d="M{w*0.2} {h*0.14}h{w*0.6}"/>'
    )
    return svg(w, h, body)

def tube_straight(w: float, h: float) -> str:
    body = (
        f'<path d="M{w*0.3} {h*0.02}h{w*0.4}v{h*0.96}h-{w*0.4}Z"/>'
        f'<path d="M{w*0.42} {h*0.02}v{h*0.96}"/>'
    )
    return svg(w, h, body)

def tube_bent(w: float, h: float) -> str:
    body = (
        f'<path d="M{w*0.12} {h*0.12}h{w*0.18}v{h*0.66}h{w*0.58}v{h*0.14}H{w*0.12}Z"/>'
        f'<path d="M{w*0.3} {h*0.24}v{h*0.54}h{w*0.58}"/>'
    )
    return svg(w, h, body)

def tube_delivery(w: float, h: float) -> str:
    # ∩ 形下弯导气管：左腿插塞孔、拱顶跨过、右腿垂入水面以下
    body = (
        f'<path d="M{w*0.22} {h*0.96}V{h*0.36}a{w*0.20} {w*0.20} 0 0 1 {w*0.40} 0V{h*0.96}"/>'
        f'<path d="M{w*0.30} {h*0.96}V{h*0.38}a{w*0.12} {w*0.12} 0 0 1 {w*0.24} 0V{h*0.96}"/>'
    )
    return svg(w, h, body)

def splint(w: float, h: float) -> str:
    # 横放的木条：双线为杆身，右端斜切为烧焦的尖端（6 mm 薄的画幅里也能读出来）
    y0 = h * 0.32
    y1 = h * 0.68
    body = (
        f'<path d="M{w*0.04} {y0:.2f}h{w*0.78}l{w*0.10} {h*0.06}l-{w*0.10} {h*0.26}H{w*0.04}Z"/>'
        f'<path d="M{w*0.08} {y1:.2f}h{w*0.80}"/>'
        f'<path d="M{w*0.82} {y0:.2f}l{w*0.10} {h*0.22}" fill="{STROKE}"/>'
    )
    return svg(w, h, body)

def tubing(w: float, h: float) -> str:
    body = (
        f'<path d="M{w*0.06} {h*0.3}c{w*0.18} -{h*0.4} {w*0.3} {h*0.5} {w*0.44} {h*0.2}'
        f's{w*0.22} -{h*0.34} {w*0.44} {h*0.14}"/>'
        f'<path d="M{w*0.06} {h*0.42}c{w*0.18} -{h*0.4} {w*0.3} {h*0.5} {w*0.44} {h*0.2}'
        f's{w*0.22} -{h*0.34} {w*0.44} {h*0.14}"/>'
    )
    return svg(w, h, body)

def gasjar(w: float, h: float) -> str:
    body = (
        f'<path d="M{w*0.14} {h*0.06}h{w*0.72}v{h*0.9}H{w*0.14}Z"/>'
        f'<path d="M{w*0.08} {h*0.06}h{w*0.84}"/>'
        f'<path d="M{w*0.08} {h*0.02}h{w*0.84}"/>'
        f'<path d="M{w*0.16} {h*0.9}v{h*0.04}h{w*0.68}"/>'
    )
    return svg(w, h, body)

def trough(w: float, h: float) -> str:
    body = (
        f'<path d="M{w*0.04} {h*0.1}h{w*0.92}v{h*0.84}H{w*0.04}Z"/>'
        f'<path d="M{w*0.1} {h*0.1}v{h*0.7}h{w*0.8}v-{h*0.7}"/>'
        f'<path d="M{w*0.1} {h*0.28}h{w*0.8}"/>'
    )
    return svg(w, h, body)

def plate(w: float, h: float) -> str:
    body = f'<path d="M{w*0.04} {h*0.2}h{w*0.92}v{max(2,h*0.6)}H{w*0.04}Z"/>'
    return svg(w, h, body)

def dish(w: float, h: float) -> str:
    """浅皿（蒸发皿/结晶皿）：宽而矮的碗，口沿外翻。

    比例直接取卡里的真实口径与高度（90×40 / 90×30），所以缩略图与 3D 模型同形；
    不要按「容量」猜一个高瘦的杯子——那会让玩家在货架上认错器材。
    """
    body = (
        f'<path d="M{w*0.04} {h*0.14}c{w*0.02} {h*0.72} {w*0.2} {h*0.82} {w*0.46} {h*0.82}'
        f's{w*0.44} -{h*0.1} {w*0.46} -{h*0.68}"/>'
        f'<path d="M{w*0.12} {h*0.2}c{w*0.02} {h*0.56} {w*0.16} {h*0.64} {w*0.38} {h*0.64}'
        f's{w*0.36} -{h*0.08} {w*0.38} -{h*0.44}"/>'
        f'<path d="M{w*0.04} {h*0.14}h{w*0.92}"/>'
    )
    return svg(w, h, body)


def ice_bath(w: float, h: float) -> str:
    """冰浴盆：宽口浅盆 + 浮冰。

    与 3D 同形（140×75 的塑料盆），水里画两块斜置方冰——
    「盆」和「水槽」在缩略图上必须一眼分得开，否则玩家会拿错器材。
    """
    body = (
        f'<path d="M{w*0.03} {h*0.18}h{w*0.94}v{h*0.70}H{w*0.03}Z"/>'
        f'<path d="M{w*0.10} {h*0.18}v{h*0.60}h{w*0.80}v-{h*0.60}"/>'
        f'<path d="M{w*0.10} {h*0.40}h{w*0.80}"/>'
        f'<path d="M{w*0.22} {h*0.34}l{w*0.10} -{h*0.08}l{w*0.10} {h*0.08}l-{w*0.10} {h*0.08}Z"/>'
        f'<path d="M{w*0.54} {h*0.38}l{w*0.11} -{h*0.09}l{w*0.11} {h*0.09}l-{w*0.11} {h*0.09}Z"/>'
    )
    return svg(w, h, body)


def watch_glass(w: float, h: float) -> str:
    """表面皿：上凸的浅碟（90×16），口沿外翻。

    与 3D 同形：凸面朝上、碟口朝下。它是「盖」也是「观察台」——缩略图必须
    与蒸发皿（碗口朝上）区分开，否则玩家会把两种皿混用。
    """
    body = (
        f'<path d="M{w*0.02} {h*0.86}c{w*0.04} -{h*0.62} {w*0.24} -{h*0.80} {w*0.48} -{h*0.80}'
        f's{w*0.44} {h*0.18} {w*0.48} {h*0.80}"/>'
        f'<path d="M{w*0.06} {h*0.86}c{w*0.03} -{h*0.44} {w*0.20} -{h*0.60} {w*0.44} -{h*0.60}'
        f's{w*0.41} {h*0.16} {w*0.44} {h*0.60}"/>'
    )
    return svg(w, h, body)


def magnifier(w: float, h: float) -> str:
    """手持放大镜（φ50 镜、f=50）：圆环 + 镜柄，水平放置。"""
    cx, cy, r = w * 0.38, h * 0.46, h * 0.36
    body = (
        f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="{r:.1f}"/>'
        f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="{r*0.78:.1f}"/>'
        f'<path d="M{cx + r*0.72:.1f} {cy + r*0.72:.1f}l{w*0.30:.1f} {h*0.30:.1f}"/>'
        f'<path d="M{cx + r*0.86:.1f} {cy + r*0.86:.1f}l{w*0.26:.1f} {h*0.22:.1f}"/>'
    )
    return svg(w, h, body)

def soap(w: float, h: float) -> str:
    body = (
        f'<path d="M{w*0.2} {h*0.32}h{w*0.6}v{h*0.62}H{w*0.2}Z"/>'
        f'<path d="M{w*0.44} {h*0.32}v-{h*0.14}h{w*0.12}v{h*0.14}"/>'
        f'<path d="M{w*0.56} {h*0.18}l{w*0.1} -{h*0.06}"/>'
        f'<path d="M{w*0.22} {h*0.46}h{w*0.56}"/>'
    )
    return svg(w, h, body)

def cloth(w: float, h: float) -> str:
    body = (
        f'<path d="M{w*0.06} {h*0.1}c{w*0.2} {h*0.06} {w*0.3} -{h*0.04} {w*0.44} {h*0.02}'
        f's{w*0.28} {h*0.06} {w*0.44} -{h*0.02}v{h*0.82}'
        f'c-{w*0.16} {h*0.06} -{w*0.3} -{h*0.04} -{w*0.44} {h*0.02}'
        f's-{w*0.28} -{h*0.06} -{w*0.44} {h*0.02}Z"/>'
        f'<path d="M{w*0.1} {h*0.5}c{w*0.26} {h*0.1} {w*0.52} -{h*0.1} {w*0.8} {h*0.04}"/>'
    )
    return svg(w, h, body)

def flask(w: float, h: float) -> str:
    body = (
        f'<path d="M{w*0.38} {h*0.04}h{w*0.24}v{h*0.24}l{w*0.3} {h*0.6}'
        f'a{w*0.05} {h*0.05} 0 0 1 -{w*0.02} {h*0.08}H{w*0.1}'
        f'a{w*0.05} {h*0.05} 0 0 1 -{w*0.02} -{h*0.08}l{w*0.3} -{h*0.6}V{h*0.04}Z"/>'
        f'<path d="M{w*0.38} {h*0.06}h{w*0.24}"/>'
        f'<path d="M{w*0.14} {h*0.68}h{w*0.72}"/>'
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
    "retort_stand": stand,
    "cross_clamp": clamp,
    "iron_ring": ring,
    "tripod_stand": tripod,
    "wire_gauze": gauze,
    "funnel_60mm": funnel,
    "filter_paper_90mm": paper,
    "rubber_stopper_24_29": stopper,
    "rubber_stopper_19_26": stopper,
    "glass_tube_straight": tube_straight,
    "glass_tube_bent": tube_bent,
    "glass_tube_delivery": tube_delivery,
    "rubber_tubing": tubing,
    "gas_jar_250ml": gasjar,
    "pneumatic_trough": trough,
    "glass_plate_80mm": plate,
    "soap_bottle": soap,
    "cleaning_cloth": cloth,
    "wooden_splint": splint,
    "flask_250ml": flask,
    "evaporating_dish_90mm": dish,
    "crystallizing_dish_90mm": dish,
    "ice_bath": ice_bath,
    "watch_glass_90mm": watch_glass,
    "magnifier_50mm": magnifier,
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
