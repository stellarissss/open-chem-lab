#!/usr/bin/env python3
"""生成器材缩略图 SVG（图标化线稿，纯 <path>，零 <text>）。

为什么不再是 1:1 mm 线稿：旧版把 apparatus 卡 `render.width_mm/height_mm` 直接当
viewBox（表面皿 90×16、毛玻璃片 80×3、玻璃棒 200×6），缩到柜卡片 72 px 后
描边只剩 0.3–0.8 px、墨迹只剩一条线/一段弧——玩家认不出器型（返修规格 P1-4 /
04 §六「禁止把 1:1 mm 线稿缩到 40 px 以下充当缩略图」）。

现在的口径：
- 统一 **64×64 图标画布**（`viewBox="0 0 64 64"`，正方形），描边固定 `1.9`，
  72 px 渲染时约 2.1 px —— 满足 04 §六「渲染后可见线宽 ≥ 1.5 px」。
- **器型可辨优先于毫米比例**：细长件（玻璃管/玻璃棒/木条/橡皮管）用斜放 3/4 视角
  或弯折/卷曲构图，让「厚度」在 72 px 下也读得出来；器皿保留卡上的高宽特征
  （表面皿=凸面浅碟 + 口沿椭圆，结晶皿=矮宽皿 + 皿底晶体，毛玻璃片=有厚度的
  斜视板 + 磨砂纹），三件重点件各有 ≥2 个不相连的墨迹分量（不是单线/单弧）。
- 全部图元 `<path>`，无 `<text>`、无外部字体。
- 卡片缩略图区 72 px 高、`object-fit: contain`，正方形画布不会拉伸。

产物许可：CC0-1.0（本项目自产、放弃权利），在 assets/attribution/ASSETS.csv 逐行署名。
判据与阈值：tests/ui/thumb-recognizable.mjs + tests/ui/states.config.json（节 `thumb`）。

用法：python3 tools/gen-apparatus-svg.py [repo_root]
"""
from __future__ import annotations

import sys
from pathlib import Path

# 图标画布边长（正方形）与描边（72/64 缩放后 ≈ 2.1 px ≥ 04 §六 的 1.5 px）
VIEW = 64.0
SW = 1.9
STROKE = "#23201b"


def n(v: float) -> str:
    """浮点压缩到 2 位并去掉多余的 0，减小体积、便于 diff。"""
    s = f"{float(v):.2f}"
    return s.rstrip("0").rstrip(".") if "." in s else s


def d_rect(x0: float, y0: float, x1: float, y1: float, r: float = 0.0) -> str:
    """矩形（可选圆角）路径。"""
    if r <= 0:
        return f"M{n(x0)} {n(y0)}H{n(x1)}V{n(y1)}H{n(x0)}Z"
    return (
        f"M{n(x0 + r)} {n(y0)}H{n(x1 - r)}A{n(r)} {n(r)} 0 0 1 {n(x1)} {n(y0 + r)}"
        f"V{n(y1 - r)}A{n(r)} {n(r)} 0 0 1 {n(x1 - r)} {n(y1)}H{n(x0 + r)}"
        f"A{n(r)} {n(r)} 0 0 1 {n(x0)} {n(y1 - r)}V{n(y0 + r)}"
        f"A{n(r)} {n(r)} 0 0 1 {n(x0 + r)} {n(y0)}Z"
    )


def d_ellipse(cx: float, cy: float, rx: float, ry: float) -> str:
    """闭合椭圆（两段 180° 弧）。"""
    return (
        f"M{n(cx - rx)} {n(cy)}A{n(rx)} {n(ry)} 0 1 0 {n(cx + rx)} {n(cy)}"
        f"A{n(rx)} {n(ry)} 0 1 0 {n(cx - rx)} {n(cy)}Z"
    )


def d_circle(cx: float, cy: float, r: float) -> str:
    return d_ellipse(cx, cy, r, r)


def d_line(x0: float, y0: float, x1: float, y1: float) -> str:
    return f"M{n(x0)} {n(y0)}L{n(x1)} {n(y1)}"


def svg(paths: list[str]) -> str:
    body = "".join(f'<path d="{d}"/>' for d in paths)
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{n(VIEW)}" height="{n(VIEW)}" '
        f'viewBox="0 0 {n(VIEW)} {n(VIEW)}" fill="none" stroke="{STROKE}" '
        f'stroke-width="{n(SW)}" stroke-linejoin="round" stroke-linecap="round">{body}</svg>\n'
    )


# ------------------------------------------------------------------ 三个重点件

def watch_glass() -> list[str]:
    """表面皿 90 mm：凸面朝上的浅碟 + 口沿椭圆（3/4 视角）+ 玻璃高光。

    与蒸发皿（碗口朝上、有碗壁）区分：这里拱顶在口沿之上、下方只是外翻的口沿椭圆；
    与结晶皿（矮宽直壁 + 皿底晶体）区分：没有侧壁、没有晶体。
    墨迹分量：碟体（拱顶与口沿连成一体）＋ 独立高光短弧 ≥ 2。
    """
    return [
        # 口沿椭圆（口朝下，前弧落在 y=37）
        d_ellipse(32, 30, 26, 7),
        # 凸面拱顶：从左口沿拱到右口沿（顶点约 y=11）
        "M6 30Q32 -8 58 30",
        # 玻璃高光（独立短弧，与拱顶/口沿都留 ≥4 单位净距）
        "M22 19.5Q27 17 33 17",
    ]


def crystallizing_dish() -> list[str]:
    """结晶皿 90 mm：矮宽直壁皿 + 口沿椭圆 + 内壁底线 + 皿底晶体。

    卡上 90 mm 口径 × 30 mm 高（高宽比 1:3）——缩略图保留这个「矮而宽」的比例，
    再加三颗菱形晶体，一眼与烧杯 / 表面皿 / 蒸发皿分开。
    墨迹分量：皿体 ＋ 内壁底线 ＋ 3 颗晶体 ≥ 2。
    """
    return [
        # 皿体：口沿椭圆（上口）+ 左壁 → 皿底 → 右壁
        d_ellipse(32, 16, 25, 6.5),
        "M7 16L10 44Q32 52 54 44L57 16",
        # 内壁底线（壁厚 / 液面层，与皿底留 ≥4 单位净距）
        "M14 40Q32 47 50 40",
        # 皿底晶体（三颗菱形，彼此及与内底/口沿都留 ≥3 单位净距）
        "M18 32L22 28L26 32L22 36Z",
        "M38 33L42 29L46 33L42 37Z",
        "M30 35L32 33L34 35L32 37Z",
    ]


def glass_plate() -> list[str]:
    """毛玻璃片 80 mm：有厚度的斜视板（顶面 + 前面 + 右侧面）+ 磨砂纹理线。

    旧版是一条 80×3 的黑线（玩家认不出是玻璃片）。现在画成 3/4 斜视的厚板：
    外轮廓一条闭合路径，前上棱与右棱勾出顶面/前面/侧面，顶面三道磨砂斜纹。
    墨迹分量：板体 ＋ 3 道磨砂纹 ≥ 2。
    """
    return [
        # 外轮廓：前左（6,26）→ 后左（14,14）→ 后右（60,14）→ 右下（60,32）→ 前右底（52,44）→ 前左底（6,44）
        "M6 26L14 14H60V32L52 44H6Z",
        # 前上棱 + 前右棱（顶面 / 前面 / 侧面分界）
        "M6 26H52L60 14M52 26V44",
        # 顶面磨砂斜纹（3 道，与各轮廓留净距）
        d_line(23, 20.5, 30, 17.5),
        d_line(33, 22.5, 40, 19.5),
        d_line(44, 24.5, 51, 21.5),
    ]


# ------------------------------------------------------------------ 玻璃管 / 棒 / 软管

def glass_tube_straight() -> list[str]:
    """直玻璃管：斜放 3/4 视角（左下 → 右上），管壁双线之间留管腔中线。"""
    return [
        # 管身（厚 9 的斜放矩形，端角靠 linejoin 收圆）
        "M7.5 49.5L51.5 9.5L56.5 14.5L12.5 54.5Z",
        # 管腔中线（两端缩进，不与端面相连）
        "M15 44L48 14.5",
    ]


def glass_tube_bent() -> list[str]:
    """弯玻璃管 90°：竖腿 + 圆弧弯 + 横腿，双线表示管壁、中线段表示管腔。"""
    return [
        # 外形：左竖腿外壁 → 外弯 → 横腿外壁 → 横腿内壁 → 内弯 → 左竖腿内壁
        "M14 10V36A16 16 0 0 0 30 52H56V44H30A8 8 0 0 1 22 36V10Z",
        # 管腔中线（沿弯心走，两端缩进）
        "M18 15V36A12 12 0 0 0 30 48H51",
    ]


def glass_tube_delivery() -> list[str]:
    """导气管（∩ 形下弯）：两腿 + 半圆拱，双线管壁。"""
    return [
        "M14 54V24A18 18 0 0 1 50 24V54H42V24A10 10 0 0 0 22 24V54Z",
        # 管腔中线
        "M18 49V24A14 14 0 0 1 46 24V49",
    ]


def stirring_rod() -> list[str]:
    """玻璃棒：斜放 3/4 视角 + 端部收圆 + 棒身高光线。"""
    return [
        "M8.5 48.5L50.5 10.5A4.2 4.2 0 0 1 56.5 16.5L14.5 54.5A4.2 4.2 0 0 1 8.5 48.5Z",
        "M16 43L46 15.5",
    ]


def rubber_tubing() -> list[str]:
    """橡皮管：卷成一圈、右侧留两个切口（内孔可见的 C 形软管）。

    旧版是两条平行波浪线（72 px 下像两条划痕）；卷管 + 切口厚度才是「软管」的识别特征。
    """
    return [
        # 外弧（半径 23，绕左侧 310°）→ 下切口 → 内弧（半径 14，绕回）→ 上切口
        "M52.8 22.3A23 23 0 1 0 52.8 41.7L44.7 37.9A14 14 0 1 1 44.7 26.1Z",
        # 上切口端面的管孔（小椭圆）
        d_ellipse(48.4, 24.1, 3.0, 1.5),
    ]


# ------------------------------------------------------------ 支撑 / 夹持 / 加热

def iron_ring() -> list[str]:
    """铁圈：双椭圆（圈体厚度）+ 右侧柄 + 夹紧端板。"""
    return [
        d_ellipse(26, 32, 19, 9.5),
        d_ellipse(26, 32, 12.5, 5.5),
        "M45 32H56V26M56 38V32",
    ]


def tripod_stand() -> list[str]:
    """三脚架：顶圈 + 三条腿（左右外撇、中腿在后）+ 底环。"""
    return [
        d_ellipse(32, 16, 22, 6.5),
        d_line(15, 21, 8, 55),
        d_line(49, 21, 56, 55),
        d_line(32, 22.5, 32, 55),
        "M7 55H57",
    ]


def wire_gauze() -> list[str]:
    """石棉网：方形铁丝网 + 中央陶心圆 + 网纹。"""
    return [
        d_rect(7, 18, 57, 46, 2),
        d_circle(32, 32, 8.5),
        d_line(17, 19.5, 17, 44.5),
        d_line(27, 19.5, 27, 26),
        d_line(37, 38, 37, 44.5),
        d_line(47, 19.5, 47, 44.5),
        d_line(8.5, 36, 22, 36),
        d_line(42, 36, 55.5, 36),
    ]


def cross_clamp() -> list[str]:
    """十字夹：夹头方块 + 上下两对夹爪（开口朝右）+ 左侧 T 形紧固螺钉。"""
    return [
        d_rect(24, 21, 44, 43, 2),
        "M44 23H59V29H44",
        "M44 35H59V41H44",
        "M24 32H8",
        d_line(13, 25, 13, 39),
    ]


def retort_stand() -> list[str]:
    """铁架台：底座 + 立杆 + 横臂 + 夹口。"""
    return [
        d_rect(6, 52, 36, 58, 1.5),
        d_rect(17, 8, 23, 52, 1.5),
        "M23 22H45V26H23",
        "M45 17V31",
    ]


# --------------------------------------------------------------- 测量 / 工具 / 耗材

def electronic_balance() -> list[str]:
    """电子天平：机身 + 称量盘（浅盆）+ 数显窗 + 两个按键。"""
    return [
        d_rect(6, 32, 58, 50, 3),
        # 称量盘：口沿直线 + 下方浅弧
        "M12 22H52A20 7 0 0 1 12 22Z",
        d_rect(12, 37, 30, 45, 1),
        d_line(40, 39, 50, 39),
        d_line(40, 43, 50, 43),
    ]


def digital_thermometer() -> list[str]:
    """数字温度计：机身 + 数显窗 + 细探头（机身与探头一体，探头带圆头）。"""
    return [
        "M22 6H42A4 4 0 0 1 46 10V30A4 4 0 0 1 42 34H34V54A2 2 0 0 1 30 54V34H22"
        "A4 4 0 0 1 18 30V10A4 4 0 0 1 22 6Z",
        d_rect(23, 12, 41, 22, 1),
        d_line(27, 17, 37, 17),
    ]


def ph_meter_pen() -> list[str]:
    """pH 计笔：笔身 + 数显窗 + 收尖电极头 + 笔夹。"""
    return [
        "M23 8H41A3 3 0 0 1 44 11V38L36 56H28L20 38V11A3 3 0 0 1 23 8Z",
        d_rect(25, 14, 39, 24, 1),
        d_line(28, 19, 36, 19),
        "M44 13V27",
    ]


def magnifier() -> list[str]:
    """手持放大镜：镜框 + 镜片内圈 + 手柄 + 镜面高光。"""
    return [
        d_circle(25, 25, 16),
        d_circle(25, 25, 11),
        # 手柄（斜向右下，厚约 5.4）
        "M34.2 37.9L50.1 53.8L53.8 50.1L37.9 34.2Z",
        # 镜面高光
        "M17.5 21A8.5 8.5 0 0 1 24 16.6",
    ]


def wooden_splint() -> list[str]:
    """木条：斜放 3/4 视角 + 木纹线 + 烧焦端（横跨杆身的焦带）。"""
    return [
        "M4.7 51L40.7 11L47.3 17L11.3 57Z",
        # 木纹（沿杆身中线，两端缩进）
        "M13 47.5L36 22",
        # 烧焦端：横跨杆身的短带
        "M39.4 15.6L44.6 20.4",
    ]


def cleaning_cloth() -> list[str]:
    """抹布：带波浪上下摆的布片 + 两道折痕。"""
    return [
        "M8 22C16 16 22 26 32 20C42 14 48 24 56 18V44C48 50 42 40 32 46C22 52 16 42 8 48Z",
        "M13 31C24 27 42 35 52 29",
        "M13 40C24 36 42 44 52 38",
    ]


def filter_paper() -> list[str]:
    """滤纸：圆形纸片 + 内圈折痕 + 外缘褶裥（四周放射短线）。

    折痕做在纸缘（不画成「轮辐」）：轮辐状会被读成轮子，褶裥才像折过的圆滤纸。
    """
    import math
    pts: list[str] = [d_circle(32, 32, 25), d_circle(32, 32, 14)]
    for k in range(8):
        a = math.radians(22.5 + 45 * k)
        r0, r1 = 17.0, 23.0
        pts.append(d_line(32 + r0 * math.cos(a), 32 + r0 * math.sin(a),
                          32 + r1 * math.cos(a), 32 + r1 * math.sin(a)))
    return pts


def spatula() -> list[str]:
    """药匙：斜放双头药匙（左端勺头 + 细柄 + 右端扁铲）。"""
    return [
        d_ellipse(12.5, 50.5, 6, 4.2),
        "M16 46.5L46 19.5L49 23L19 50Z",
        "M46 19.5L54 12L58 16L49 23Z",
    ]


# ---------------------------------------------------------------- 瓶 / 皿 / 槽

def reagent_bottle() -> list[str]:
    """细口试剂瓶：螺旋盖 + 细颈 + 斜肩 + 直筒身 + 标签。"""
    return [
        "M27 11H37V16L48 24V56H16V24L27 16Z",
        d_rect(26, 5, 38, 11, 1),
        # 标签框 + 两道标签行
        "M22 32H42V46H22Z",
        d_line(26, 37, 38, 37),
        d_line(26, 41, 34, 41),
    ]


def reagent_jar() -> list[str]:
    """广口瓶：宽盖 + 宽瓶身 + 标签。"""
    return [
        d_rect(13, 5, 51, 12, 1.5),
        "M16 16H48V48A5 5 0 0 1 43 53H21A5 5 0 0 1 16 48Z",
        "M22 28H42V42H22Z",
    ]


def rubber_stopper(small: bool) -> list[str]:
    """橡胶塞：上宽下窄的梯形 + 顶部唇边 + 中心塞孔（孔径区分两种规格）。"""
    if small:
        # φ19/26：上口 34 宽、下口 18 宽、塞孔 4 宽
        outline = "M17 18Q17 14 21 14H43Q47 14 47 18L41 50Q40 54 36 54H28Q24 54 23 50Z"
        bore_l, bore_r, lip = 30.0, 34.0, "M18 24H46"
    else:
        # φ24/29：上口 40 宽、下口 22 宽、塞孔 7 宽
        outline = "M14 18Q14 14 18 14H46Q50 14 50 18L44 50Q43 54 39 54H25Q21 54 20 50Z"
        bore_l, bore_r, lip = 28.0, 36.0, "M16 24H48"
    return [
        outline,
        # 顶部唇边（塞子翻边）
        lip,
        # 塞孔（两条竖线从顶面往下，表示打孔塞）
        d_line(bore_l, 14.5, bore_l, 24),
        d_line(bore_r, 14.5, bore_r, 24),
    ]


def rubber_stopper_19_26() -> list[str]:
    return rubber_stopper(True)


def rubber_stopper_24_29() -> list[str]:
    return rubber_stopper(False)


def flask() -> list[str]:
    """锥形瓶：细颈 + 锥体 + 锥底宽边。"""
    return [
        "M26 8H38V22L52 53H12L26 22Z",
        "M24 12H40",
        "M13 48H51",
    ]


def gas_jar() -> list[str]:
    """集气瓶：直筒 + 磨砂口沿 + 瓶底。"""
    return [
        d_rect(14, 10, 50, 14, 1),
        "M16 14H48V54H16Z",
        "M18 50H46",
    ]


def funnel() -> list[str]:
    """漏斗：锥斗 + 管脚 + 口沿。"""
    return ["M8 12H56L34 38H30Z", "M30 38H34V55H30Z", "M6 12H58"]


def evaporating_dish() -> list[str]:
    """蒸发皿：碗口朝上的浅碗 + 口沿椭圆 + 外壁 / 内壁双线。"""
    return [
        d_ellipse(32, 18, 25, 6),
        "M7 18Q9 46 32 47Q55 46 57 18",
        "M12 20Q14 41 32 42Q50 41 52 20",
    ]


def pneumatic_trough() -> list[str]:
    """水槽：矩形槽体 + 上口卷边 + 水面波浪 + 两个气泡。"""
    return [
        "M6 24V50H58V24",
        "M3 24H61",
        "M11 35Q17 33 23 35T35 35T47 35T55 35",
        d_circle(24, 27, 2.6),
        d_circle(40, 28.5, 1.8),
    ]


def ice_bath() -> list[str]:
    """冰浴盆：宽口浅盆 + 水面 + 两块浮冰（菱形）。

    冰块与水面/盆沿各自留 ≥4 单位净距：72 px 下才不会糊成一团（旧版冰块跨在水线上，
    读起来只是一个「有拉链的盒子」）。
    """
    return [
        # 上口卷边 + 盆体（斜壁 + 圆底）
        "M5 16H59",
        "M8 16L11 44Q32 50 53 44L56 16",
        # 水面
        "M14 38H50",
        # 两块浮冰（菱形，浮在水面之上）
        "M16 26L22 20L28 26L22 32Z",
        "M34 28L40 22L46 28L40 34Z",
    ]


def soap_bottle() -> list[str]:
    """洗瓶：瓶身 + 瓶盖 + 弯嘴出水管。"""
    return [
        "M18 56H46V30Q46 22 38 22H26Q18 22 18 30Z",
        d_rect(26, 16, 38, 22, 1.5),
        "M30 16V10Q30 6 36 6H46Q50 6 50 10V18",
    ]


# ------------------------------------------------------------ icon 目录（id → 画法）

ICONS = {
    # 三件重点件（V29 / 续跑规格 P1-4）
    "watch_glass_90mm": watch_glass,
    "crystallizing_dish_90mm": crystallizing_dish,
    "glass_plate_80mm": glass_plate,
    # 玻璃 / 连接
    "glass_tube_straight": glass_tube_straight,
    "glass_tube_bent": glass_tube_bent,
    "glass_tube_delivery": glass_tube_delivery,
    "stirring_rod": stirring_rod,
    "rubber_tubing": rubber_tubing,
    "rubber_stopper_19_26": rubber_stopper_19_26,
    "rubber_stopper_24_29": rubber_stopper_24_29,
    # 支撑 / 夹持 / 加热
    "iron_ring": iron_ring,
    "tripod_stand": tripod_stand,
    "wire_gauze": wire_gauze,
    "cross_clamp": cross_clamp,
    "retort_stand": retort_stand,
    # 测量 / 工具 / 耗材
    "electronic_balance": electronic_balance,
    "digital_thermometer": digital_thermometer,
    "ph_meter_pen": ph_meter_pen,
    "magnifier_50mm": magnifier,
    "wooden_splint": wooden_splint,
    "cleaning_cloth": cleaning_cloth,
    "filter_paper_90mm": filter_paper,
    "spatula": spatula,
    # 瓶 / 皿 / 槽
    "reagent_bottle": reagent_bottle,
    "reagent_jar": reagent_jar,
    "flask_250ml": flask,
    "gas_jar_250ml": gas_jar,
    "funnel_60mm": funnel,
    "evaporating_dish_90mm": evaporating_dish,
    "pneumatic_trough": pneumatic_trough,
    "ice_bath": ice_bath,
    "soap_bottle": soap_bottle,
}


def main() -> int:
    root = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[1]
    out = root / "assets" / "apparatus"
    out.mkdir(parents=True, exist_ok=True)
    written = 0
    for aid, fn in sorted(ICONS.items()):
        (out / f"{aid}.svg").write_text(svg(fn()), encoding="utf-8")
        written += 1
        print(f"[gen-svg] assets/apparatus/{aid}.svg  64×64 icon")
    print(
        f"[gen-svg] 共 {written} 个缩略图（图标化 64×64 画布，描边 {SW}，"
        f"72 px 渲染 ≈ {SW * 72 / VIEW:.2f} px）"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
