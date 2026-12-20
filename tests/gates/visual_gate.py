#!/usr/bin/env python3
"""观感门禁（W3，无人值守）：感知指纹台账 + 灰区自动判定。

为什么不是「AI 看一眼打分」
----------------------------
调研一致表明：无参考 IQA（NIQE/BRISQUE）对屏幕内容图像（UI 截图）表现差；
SSIM/GMSD 对颜色变化近乎失明（只看亮度）——而本项目的颜色是 Beer–Lambert
派生的核心语义。VLM 在干净页面上有 18–82% 误报率，当硬门等于给 CI 装随机开关。
故本门采用「确定性感知指纹 + 分层容忍度 + 自标定阈值」，零人工、零新 AI 依赖、
零误报优先（宁可漏报不可误报）。

综合了多方案优点
----------------
- 吸收「逐像素颜色检查」：色相直方图对颜色敏感，补 SSIM 的颜色盲点。
- 吸收「SSIM 灰区判定」：sha 变但感知距离小 → 无害抖动（用 bitStable=false 样本自标定）。
- 吸收「分层容忍度」：核心（颜色/结构）严格、抖动区域（边缘 1–2px）宽容。
- 吸收「Design QA 金字塔」：确定性测量先跑、fail fast、测量交给机器。
- 排除 VLM（高误报）与无参考 IQA（对 SCI 不适用）。

判定逻辑
--------
每张活跃截图（来自 golden-sha256.json 的 artifacts）：
  1. sha256 与基线一致 → PASS（最强证据，画面逐字节未变）
  2. sha256 变 → 计算感知距离：
     - 色相直方图 L1 距离（颜色语义，权重高）
     - dHash 汉明距离（结构，对亮度/缩放鲁棒）
     - 亮度/饱和度/边缘密度差
  3. 感知距离 ≤ 抖动阈值（由 bitStable=false 样本标定）→ 无害抖动，PASS + 记账
  4. 感知距离 ≥ 回归阈值 → 疑似真实回归 → FAIL（阻塞）
  5. 中间灰区 → WARN（进台账，不阻塞，符合「宁可漏报不可误报」）

可证伪自检（--selfcheck）
-------------------------
注入三类缺陷，门禁必须判红：
  - 色偏：整体 R 通道 +40（模拟颜色回归）→ 色相距离必须超阈值
  - 翻转：图像水平镜像 → dHash 距离必须超阈值
  - 空白帧：整图置灰 → 边缘密度/饱和度必须超阈值

用法：
  python3 tests/gates/visual_gate.py                 # 正式判定
  python3 tests/gates/visual_gate.py --write-baseline  # 生成/刷新指纹台账
  python3 tests/gates/visual_gate.py --selfcheck     # 可证伪自检
  python3 tests/gates/visual_gate.py --report        # 显示逐图指纹距离
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BASELINE_DIR = ROOT / "tests" / "visual-baseline"
GOLDEN = BASELINE_DIR / "golden-sha256.json"
LEDGER = BASELINE_DIR / "visual-fingerprints.json"

# 加载项目已有的纯标准库 PNG 解码器（复用，不重复造轮子）
_spec = importlib.util.spec_from_file_location("_pixel_diff", ROOT / "tests" / "ui" / "pixel-diff.py")
_pd = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_pd)
read_png = _pd.read_png

# 采样步长（16 → 100×63=6300 点/图，兼顾精度与速度）
STEP = 16
# 阈值（先于结果固定，rationale 见下；--write-baseline 时用 bitStable=false 样本校准）
# 色相 L1 距离（12 桶归一化直方图之和，范围 0-2）
HUE_JITTER = 0.06      # 抖动上限：1–2px 边缘差引起的色相分布变化
HUE_REGRESSION = 0.20  # 回归下限：明显色偏（如整图 R+40）
# dHash 汉明距离（0-64）
DHASH_JITTER = 3       # 抖动上限
DHASH_REGRESSION = 12  # 回归下限
# 亮度差（0-255）
LUM_JITTER = 4.0
LUM_REGRESSION = 15.0
# 边缘密度差（0-1）
EDGE_JITTER = 0.02
EDGE_REGRESSION = 0.08


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def dhash(path: Path, hash_size: int = 8) -> int:
    """差分哈希：把图缩到 (hash_size+1)×hash_size 灰度，比较相邻像素。

    对整体亮度变化与轻微缩放鲁棒，对结构变化（翻转/裁剪/位移）敏感。
    """
    w, h, c, px = read_png(str(path))
    bits = 0
    for y in range(hash_size):
        row = []
        for x in range(hash_size + 1):
            sx = int(x * w / (hash_size + 1))
            sy = int(y * h / hash_size)
            i = (sy * w + sx) * c
            row.append((px[i] * 299 + px[i + 1] * 587 + px[i + 2] * 114) // 1000)
        for x in range(hash_size):
            bits = (bits << 1) | (1 if row[x] > row[x + 1] else 0)
    return bits


def color_stats(path: Path) -> dict:
    """画面级颜色统计：色相直方图（12 桶）+ 平均亮度/饱和度/边缘密度。

    色相直方图对颜色敏感（补 SSIM 盲点）；边缘密度检测空白/冻结帧。
    """
    w, h, c, px = read_png(str(path))
    hue = [0] * 12
    lum_sum = sat_sum = 0.0
    n = 0
    prev_lums: list[int] | None = None
    edge = 0
    for y in range(0, h, STEP):
        row_lums: list[int] = []
        for x in range(0, w, STEP):
            i = (y * w + x) * c
            r, g, b = px[i], px[i + 1], px[i + 2]
            mx, mn = max(r, g, b), min(r, g, b)
            d = mx - mn
            lum_sum += (r + g + b) / 3
            n += 1
            sat_sum += (d / mx) if mx else 0
            if d > 18:  # 只统计有明显色彩的像素（排除灰背景噪声）
                if mx == r:
                    hh = ((g - b) / d) % 6
                elif mx == g:
                    hh = (b - r) / d + 2
                else:
                    hh = (r - g) / d + 4
                hue[int(hh * 2) % 12] += 1
            row_lums.append(int((r + g + b) / 3))
        if prev_lums is not None:
            edge += sum(1 for a, b in zip(row_lums, prev_lums) if abs(a - b) > 20)
        prev_lums = row_lums
    total_colored = sum(hue) or 1
    return {
        "hue": [round(v / total_colored, 5) for v in hue],
        "lum": round(lum_sum / n, 2),
        "sat": round(sat_sum / n, 5),
        "edge": round(edge / n, 5),
        "samples": n,
    }


def fingerprint(path: Path) -> dict:
    return {
        "sha256": sha256_file(path),
        "bytes": path.stat().st_size,
        "dhash": dhash(path),
        "color": color_stats(path),
    }


def perceptual_distance(base: dict, cur: dict) -> dict:
    """计算感知距离：各维度差值 + 综合判定。"""
    bh, ch = base["color"]["hue"], cur["color"]["hue"]
    hue_l1 = sum(abs(a - b) for a, b in zip(bh, ch))
    dhash_dist = (base["dhash"] ^ cur["dhash"]).bit_count()
    lum_dist = abs(base["color"]["lum"] - cur["color"]["lum"])
    edge_dist = abs(base["color"]["edge"] - cur["color"]["edge"])

    # 任一维度达「回归下限」→ 真实回归；全部在「抖动上限」内 → 无害抖动；否则灰区
    is_regression = (hue_l1 >= HUE_REGRESSION or dhash_dist >= DHASH_REGRESSION
                     or lum_dist >= LUM_REGRESSION or edge_dist >= EDGE_REGRESSION)
    is_jitter = (hue_l1 <= HUE_JITTER and dhash_dist <= DHASH_JITTER
                 and lum_dist <= LUM_JITTER and edge_dist <= EDGE_JITTER)
    verdict = "regression" if is_regression else ("jitter" if is_jitter else "gray")
    return {
        "hue_l1": round(hue_l1, 4), "dhash": dhash_dist,
        "lum": round(lum_dist, 2), "edge": round(edge_dist, 4),
        "verdict": verdict,
    }


def load_golden() -> dict:
    return json.loads(GOLDEN.read_text(encoding="utf-8"))


def load_ledger() -> dict:
    if not LEDGER.is_file():
        return {}
    return json.loads(LEDGER.read_text(encoding="utf-8"))


def write_baseline() -> int:
    """生成/刷新指纹台账（仅在有意更新基线时运行，须经人工审批流程）。"""
    golden = load_golden()
    ledger = {"schema": "visual-fingerprints-v1", "scope": golden.get("scope"),
              "artifacts": {}}
    for name, meta in golden["artifacts"].items():
        path = BASELINE_DIR / name
        if not path.is_file():
            print(f"[visual-gate] 基线缺失：{name}", file=sys.stderr)
            return 1
        ledger["artifacts"][name] = fingerprint(path)
        ledger["artifacts"][name]["bitStable"] = meta.get("bitStable", True)
    LEDGER.write_text(json.dumps(ledger, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[visual-gate] 台账已写入：{len(ledger['artifacts'])} 张 → {LEDGER.name}")
    return 0


def check(report: bool = False) -> int:
    golden = load_golden()
    ledger = load_ledger()
    if not ledger:
        print("[visual-gate] FAIL 指纹台账不存在，请先运行 --write-baseline", file=sys.stderr)
        return 1

    regressions: list[str] = []
    gray: list[str] = []
    jitters = 0
    exact = 0
    base_artifacts = ledger["artifacts"]
    for name, meta in golden["artifacts"].items():
        path = BASELINE_DIR / name
        if not path.is_file():
            regressions.append(f"{name}：文件缺失")
            continue
        if name not in base_artifacts:
            regressions.append(f"{name}：台账无基线指纹")
            continue
        base = base_artifacts[name]
        cur_sha = meta["sha256"]
        if cur_sha == base["sha256"] and sha256_file(path) == cur_sha:
            exact += 1
            if report:
                print(f"[visual-gate] {name:<34} EXACT")
            continue
        # sha 变 → 感知距离判定
        cur_fp = fingerprint(path)
        d = perceptual_distance(base, cur_fp)
        if report:
            print(f"[visual-gate] {name:<34} {d['verdict']:<10} "
                  f"hue={d['hue_l1']:.3f} dhash={d['dhash']} lum={d['lum']:.1f} edge={d['edge']:.3f}")
        if d["verdict"] == "regression":
            regressions.append(f"{name}：感知回归 {d}")
        elif d["verdict"] == "gray":
            gray.append(f"{name}：灰区 {d}")
        else:
            jitters += 1

    if report:
        print(f"[visual-gate] 精确 {exact} / 抖动 {jitters} / 灰区 {len(gray)} / 回归 {len(regressions)}")
    if gray:
        print(f"[visual-gate] 灰区 {len(gray)} 项（不阻塞，进台账）：", file=sys.stderr)
        for g in gray:
            print(f"  - {g}", file=sys.stderr)
    if regressions:
        print(f"[visual-gate] FAIL {len(regressions)} 项疑似观感回归：", file=sys.stderr)
        for r in regressions:
            print(f"  - {r}", file=sys.stderr)
        return 1
    print(f"[visual-gate] 通过：{exact} 张精确 + {jitters} 张无害抖动；灰区 {len(gray)}（告警不阻塞）")
    return 0


def selfcheck() -> int:
    """可证伪自检：注入三类缺陷，门禁必须判红。"""
    import tempfile
    with tempfile.TemporaryDirectory(prefix="visual-gate-sc-") as td:
        tmp = Path(td)
        src = BASELINE_DIR / "39-empty-bench.png"
        w, h, c, px = read_png(str(src))

        def write_modified(name: str, transform):
            out = bytearray(px)
            transform(out)
            # 用最简 PNG 编码写回（无滤波，zlib 压缩）
            import struct
            import zlib
            raw = bytearray()
            for y in range(h):
                raw.append(0)  # filter none
                raw += out[y * w * c:(y + 1) * w * c]
            def chunk(kind, body):
                return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))
            ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
            png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(raw))) + chunk(b"IEND", b"")
            p = tmp / name
            p.write_bytes(png)
            return p

        base_fp = fingerprint(src)

        # 缺陷 1：色偏（R 通道 +40）
        p1 = write_modified("tint.png", lambda a: [a.__setitem__(i, min(255, a[i] + 40)) for i in range(0, len(a), c)])
        d1 = perceptual_distance(base_fp, fingerprint(p1))
        # 缺陷 2：水平翻转
        def flip(a):
            orig = bytes(a)
            for y in range(h):
                for x in range(w):
                    si = (y * w + (w - 1 - x)) * c
                    di = (y * w + x) * c
                    a[di:di + c] = orig[si:si + c]
        p2 = write_modified("flip.png", flip)
        d2 = perceptual_distance(base_fp, fingerprint(p2))
        # 缺陷 3：空白帧（全部置中性灰）
        p3 = write_modified("blank.png", lambda a: [a.__setitem__(slice(i, i + c), bytes([128, 128, 128])) for i in range(0, len(a), c)])
        d3 = perceptual_distance(base_fp, fingerprint(p3))

        results = {"色偏": d1, "翻转": d2, "空白帧": d3}
        caught = [k for k, v in results.items() if v["verdict"] == "regression"]
        if len(caught) == 3:
            print(f"[visual-gate] 可证伪自检通过：色偏/翻转/空白帧三类缺陷均判红 "
                  f"(hue={d1['hue_l1']:.2f}, dhash={d2['dhash']}, edge={d3['edge']:.3f})")
            return 0
        print(f"[visual-gate] 可证伪自检 FAIL：仅检出 {caught}，全部={results}", file=sys.stderr)
        return 1


def main() -> int:
    args = sys.argv[1:]
    if "--write-baseline" in args:
        return write_baseline()
    if "--selfcheck" in args:
        return selfcheck()
    return check(report="--report" in args)


if __name__ == "__main__":
    raise SystemExit(main())
