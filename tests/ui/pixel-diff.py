"""两态像素差（纯标准库 PNG 解码）。

输入：目录 + `a:b` 对；输出 JSON `{"a:b": 差异像素占比}`。
为什么不用 Pillow：门禁要在最干净的 Python 里能跑，Pillow 不是必装项；
而 PNG（8 bit、非隔行、RGBA/RGB）的解码只有 zlib + 5 种滤波器，四十行能写完。
"""
import json
import struct
import sys
import zlib
from pathlib import Path


def read_png(path):
    data = Path(path).read_bytes()
    assert data[:8] == b"\x89PNG\r\n\x1a\n", f"不是 PNG：{path}"
    pos = 8
    width = height = depth = color = 0
    idat = bytearray()
    while pos < len(data):
        (length,) = struct.unpack(">I", data[pos:pos + 4])
        kind = data[pos + 4:pos + 8]
        body = data[pos + 8:pos + 8 + length]
        pos += 12 + length
        if kind == b"IHDR":
            width, height, depth, color = struct.unpack(">IIBB", body[:10])
            interlace = body[12]
            assert depth == 8 and interlace == 0, "只支持 8 bit 非隔行"
        elif kind == b"IDAT":
            idat += body
        elif kind == b"IEND":
            break
    channels = {0: 1, 2: 3, 4: 2, 6: 4}[color]
    raw = zlib.decompress(bytes(idat))
    stride = width * channels
    out = bytearray(stride * height)
    prev = bytearray(stride)
    at = 0
    for y in range(height):
        f = raw[at]
        at += 1
        line = bytearray(raw[at:at + stride])
        at += stride
        if f == 1:
            for i in range(channels, stride):
                line[i] = (line[i] + line[i - channels]) & 0xFF
        elif f == 2:
            for i in range(stride):
                line[i] = (line[i] + prev[i]) & 0xFF
        elif f == 3:
            for i in range(stride):
                left = line[i - channels] if i >= channels else 0
                line[i] = (line[i] + ((left + prev[i]) >> 1)) & 0xFF
        elif f == 4:
            for i in range(stride):
                a = line[i - channels] if i >= channels else 0
                b = prev[i]
                c = prev[i - channels] if i >= channels else 0
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                pred = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                line[i] = (line[i] + pred) & 0xFF
        out[y * stride:(y + 1) * stride] = line
        prev = line
    return width, height, channels, out


def diff_ratio(a_path, b_path, tol=8):
    w1, h1, c1, a = read_png(a_path)
    w2, h2, c2, b = read_png(b_path)
    assert (w1, h1, c1) == (w2, h2, c2), "两张图尺寸/通道不一致"
    diff = 0
    for i in range(0, len(a), c1):
        # 只要有一个通道差 > tol 就算「可辨」：2 px 描边在抗锯齿后单通道差常在 10 上下
        if (abs(a[i] - b[i]) > tol
                or abs(a[i + 1] - b[i + 1]) > tol
                or abs(a[i + 2] - b[i + 2]) > tol):
            diff += 1
    return diff / (w1 * h1)


def main():
    root = Path(sys.argv[1])
    out = {}
    for pair in sys.argv[2:]:
        a, b = pair.split(":")
        out[pair] = round(diff_ratio(root / f"{a}.png", root / f"{b}.png"), 6)
    print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()
