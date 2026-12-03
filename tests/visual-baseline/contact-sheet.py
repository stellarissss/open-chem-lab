#!/usr/bin/env python3
"""黄金截图索引图（CONTACT-SHEET.png）：把 tests/visual-baseline/*.png 拼成一张带编号的总览。

用法：python3 tests/visual-baseline/contact-sheet.py
产物：tests/visual-baseline/CONTACT-SHEET.png（4 列，缩略图宽 256，带序号与文件名）
依赖：Pillow（已在运行环境预装）。
"""
from __future__ import annotations

import re
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
THUMB_W = 256
COLS = 4
PAD = 10
LABEL_H = 22
BG = (245, 243, 236)
INK = (42, 42, 40)


def font(size: int) -> ImageFont.ImageFont:
    for name in ("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
                 "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"):
        if Path(name).is_file():
            return ImageFont.truetype(name, size)
    return ImageFont.load_default()


def main() -> int:
    shots = sorted(
        (p for p in HERE.glob("*.png") if re.match(r"^\d{2}-", p.name)),
        key=lambda p: int(p.name[:2]),
    )
    if not shots:
        print("[contact-sheet] 没有截图")
        return 1
    first = Image.open(shots[0])
    ratio = first.height / first.width
    thumb_h = round(THUMB_W * ratio)
    rows = (len(shots) + COLS - 1) // COLS
    cell_w = THUMB_W + PAD
    cell_h = thumb_h + LABEL_H + PAD
    sheet = Image.new("RGB", (COLS * cell_w + PAD, rows * cell_h + PAD), BG)
    draw = ImageDraw.Draw(sheet)
    f = font(13)

    for i, path in enumerate(shots):
        r, c = divmod(i, COLS)
        x = PAD + c * cell_w
        y = PAD + r * cell_h
        im = Image.open(path).convert("RGB").resize((THUMB_W, thumb_h), Image.LANCZOS)
        sheet.paste(im, (x, y))
        draw.rectangle([x, y, x + THUMB_W - 1, y + thumb_h - 1], outline=(200, 197, 188))
        draw.text((x + 2, y + thumb_h + 4), path.stem, fill=INK, font=f)

    out = HERE / "CONTACT-SHEET.png"
    sheet.save(out, optimize=True)
    print(f"[contact-sheet] {len(shots)} 张 → {out.name} ({sheet.width}×{sheet.height})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
