#!/usr/bin/env python3
"""溶液颜色物理门禁（spec-015 阶段 A）。

只测**物理层与表现层之间那条可证伪的线**：颜色是 f(物种, 浓度, 光程) 的函数，
因此必须满足 Beer–Lambert 的两条代数性质（浓度线性、光程线性）与一条叠加性质
（多物种吸收相加）；无色必须有「零数据」出口，而不是编一个白色。

六条断言组：
  1. 浓度线性：同一物种浓度翻倍，A(λ) 逐点翻倍；
  2. 光程线性：光程翻倍，A(λ) 逐点翻倍（且 mm→cm 换算正确）；
  3. 吸收加和：Cu²⁺ 与 MnO₄⁻ 同时存在时 A = 各自 A 之和（逐点）；
  4. 无色零数据：纯水/无谱物种不发指令；A≡0 的透射算出的显示色近中性白；
  5. 单调性：浓度↓ 或 光程↓ ⇒ A_max↓ 且显示亮度↑（观感方向与物理方向一致）；
  6. 谱表契约：method 与字段自洽、ε 非负、必有 source.ref、confidence 合法；
     以及色域合法（三个 0–255 整数，永不越界、永不 NaN）。

用法：packages/solver-worker/.venv/bin/python tests/optics/test.py [repo_root]
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

REPO = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "packages" / "solver-worker" / "src"))

from st_solver_worker import colorimetry  # noqa: E402

# 记录内容哈希的算法只存在一处（tools/stamp-spectra.py）；测试直接引用它，
# 避免「门禁自己另写一份实现」——两份实现不一致时门禁会绿，而库是坏的。
import importlib.util  # noqa: E402

_spec = importlib.util.spec_from_file_location("stamp_spectra", REPO / "tools" / "stamp-spectra.py")
_stamp = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_stamp)

errors: list[str] = []


def fail(msg: str) -> None:
    errors.append(msg)
    print(f"[optics] FAIL {msg}")


def check(cond: bool, msg: str) -> None:
    if not cond:
        fail(msg)


def luma(rgb: list[int]) -> float:
    """Rec.709 相对亮度（仅用于比较大小，不参与物理计算）。"""
    r, g, b = rgb
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def spec_diff(a: np.ndarray, b: np.ndarray) -> float:
    return float(np.max(np.abs(a - b)))


def main() -> int:
    if not colorimetry.available():
        fail("colour-science 不可用：颜色链路无法验收（离线环境请先 uv sync）")
        return 1

    db = colorimetry.load_spectra(REPO)
    records = db["records"]
    print(f"[optics] spectra_version={db['version']} 记录 {len(records)} 条")

    # ---------------------------------------------------------------- 1 浓度线性
    cu_lo, _, amax_lo = colorimetry.absorbance({"Cu+2": 0.01}, 3.8, db=db)
    cu_hi, _, amax_hi = colorimetry.absorbance({"Cu+2": 0.02}, 3.8, db=db)
    check(spec_diff(cu_hi, cu_lo * 2.0) < 1e-12,
          f"浓度线性失败：0.02 M 与 2×0.01 M 的 A(λ) 最大差 {spec_diff(cu_hi, cu_lo*2.0):.2e}")
    check(abs(amax_hi - 2 * amax_lo) < 1e-12, "浓度线性失败：A_max 不随浓度线性变化")

    # ---------------------------------------------------------------- 2 光程线性
    ml_lo, _, _ = colorimetry.absorbance({"MnO4-": 1e-4}, 1.0, db=db)
    ml_hi, _, _ = colorimetry.absorbance({"MnO4-": 1e-4}, 4.0, db=db)
    check(spec_diff(ml_hi, ml_lo * 4.0) < 1e-12,
          f"光程线性失败：4 cm 与 4×1 cm 的 A(λ) 最大差 {spec_diff(ml_hi, ml_lo*4.0):.2e}")
    # mm → cm：38 mm 的光程必须等于 3.8 cm，而不是 38
    _, _, a38 = colorimetry.absorbance({"MnO4-": 1e-4}, 3.8, db=db)
    check(abs(a38 - colorimetry.liquid_color({"MnO4-": 1e-4}, 38.0, db=db)["absorbance_max"]) < 5e-6,
          "光程换算失败：liquid_color 的 mm→cm 与 absorbance(path_cm=3.8) 不一致")

    # ---------------------------------------------------------------- 3 吸收加和
    mix = {"Cu+2": 0.02, "MnO4-": 5e-5}
    a_mix, used_mix, _ = colorimetry.absorbance(mix, 3.8, db=db)
    a_cu, _, _ = colorimetry.absorbance({"Cu+2": 0.02}, 3.8, db=db)
    a_mn, _, _ = colorimetry.absorbance({"MnO4-": 5e-5}, 3.8, db=db)
    check(spec_diff(a_mix, a_cu + a_mn) < 1e-12,
          "加和性失败：混合溶液 A(λ) ≠ 各物种 A(λ) 之和")
    check(sorted(u["species_id"] for u in used_mix) == ["Cu+2", "MnO4-"],
          f"参与物种摘要错误：{used_mix}")
    _, _, a_cu_only = colorimetry.absorbance({"Cu+2": 0.02}, 3.8, db=db)
    check(a_cu_only > 0.0, "单物种吸收为 0：谱表或插值有问题")

    # ---------------------------------------------------------------- 4 无色零数据
    check(colorimetry.liquid_color({}, 38.0, db=db) is None, "空体系不得发颜色指令")
    check(colorimetry.liquid_color({"Na+": 0.5, "Cl-": 0.5}, 38.0, db=db) is None,
          "无谱物种（ε≡0）不得发颜色指令")
    check("Na+" not in records and "Cl-" not in records,
          "无色物种不应在谱表里建记录（零数据成本，不虚构 ε）")
    check(colorimetry.liquid_color({"Cu+2": 0.05}, 0.0, db=db) is None, "光程为 0 不得出颜色")
    check(colorimetry.liquid_color({"Cu+2": 0.05}, float("nan"), db=db) is None, "光程 NaN 不得出颜色")

    white = colorimetry.display_rgb(colorimetry.transmittance_to_xyz(np.zeros_like(colorimetry._WL)), 0.0)
    check(min(white) >= 240, f"纯水显示色偏暗：{white}")
    check(max(white) - min(white) <= 8, f"纯水显示色不够中性（白点归一只应除 Y）：{white}")

    # ---------------------------------------------------------------- 5 单调性
    concs = [0.05, 0.01, 0.005, 0.001]
    rows = []
    for c in concs:
        info = colorimetry.liquid_color({"Cu+2": c}, 38.0, db=db)
        check(info is not None, f"Cu²⁺ {c} M 应显色")
        if info is None:
            return 1
        rows.append((c, info["absorbance_max"], luma(info["rgb"]), info["rgb"]))
    for (c1, a1, l1, _), (c2, a2, l2, _) in zip(rows, rows[1:]):
        check(a2 < a1, f"浓度递减但 A_max 未递减：{c1}→{c2} ({a1}→{a2})")
        check(l2 > l1, f"浓度递减但显示未变浅：{c1}→{c2} (luma {l1:.1f}→{l2:.1f})")
    print("[optics] Cu²⁺ 稀释序列：" + "  ".join(
        f"{c:g}M A={a:.3f} rgb={r}" for c, a, _, r in rows))

    paths = [10.0, 38.0, 80.0]
    prows = []
    for p in paths:
        info = colorimetry.liquid_color({"MnO4-": 1e-4}, p, db=db)
        check(info is not None, f"MnO₄⁻ 光程 {p} mm 应显色")
        if info is None:
            return 1
        prows.append((p, info["absorbance_max"], luma(info["rgb"]), info["rgb"]))
    for (p1, a1, l1, _), (p2, a2, l2, _) in zip(prows, prows[1:]):
        check(a2 > a1, f"光程变长但 A_max 未增大：{p1}→{p2} mm")
        check(l2 < l1, f"光程变长但显示未加深：{p1}→{p2} mm")
    print("[optics] MnO₄⁻ 光程序列：" + "  ".join(
        f"{p:g}mm A={a:.3f} rgb={r}" for p, a, _, r in prows))

    # ---------------------------------------------------------------- 6 谱表契约 + 色域
    allowed_method = {"measured", "computed", "band_model", "from_color"}
    allowed_conf = {"verified", "approximate", "estimated"}
    for sid, r in records.items():
        m = r.get("method")
        check(m in allowed_method, f"{sid}: method={m} 非法")
        check(r.get("confidence") in allowed_conf, f"{sid}: confidence 非法")
        src = r.get("source") or {}
        check(bool(src.get("ref")), f"{sid}: 缺 source.ref（无来源的光谱 = 编数据）")
        check(bool(src.get("snapshot_date")), f"{sid}: 缺 source.snapshot_date")
        check(bool(src.get("license")), f"{sid}: 缺 source.license（说不清引用身份的谱不得入库）")
        check(_stamp.digest(r) == src.get("sha256"),
              f"{sid}: source.sha256 与记录内容不符（改谱须重跑 tools/stamp-spectra.py）")
        if m == "measured":
            check(len(r.get("points") or []) >= 3, f"{sid}: measured 必须有 ≥3 个点")
            check(not r.get("bands"), f"{sid}: measured 不应同时给 bands")
        else:
            check(len(r.get("bands") or []) >= 1, f"{sid}: {m} 必须有 bands")
        eps = colorimetry.epsilon_on_grid(r)
        check(eps.shape == colorimetry._WL.shape, f"{sid}: ε(λ) 网格长度不符")
        check(float(eps.min()) >= 0.0, f"{sid}: ε(λ) 出现负值")
        check(float(eps.max()) > 0.0, f"{sid}: ε(λ) 恒为 0（零记录的物种不该建记录）")

    # 6b 高锰酸根的蓝翼：紫红 = 绿被吃掉、蓝紫与红都透。对称高斯把 ε 铺到 460 nm
    # 会把蓝紫一起吃掉，色相偏成玫红——这条守的是**数据形状**，不是某个 RGB 定值。
    mn = records.get("MnO4-")
    check(mn is not None, "缺 MnO4- 记录：高锰酸钾的紫红无数据可依")
    if mn is not None:
        eps_mn = colorimetry.epsilon_on_grid(mn)

        def _at(lam: float) -> float:
            return float(eps_mn[int(round(lam - colorimetry._WL_START))])

        ratio = _at(460.0) / max(_at(540.0), 1e-9)
        check(ratio < 0.20, f"MnO₄⁻ 蓝翼过肥：ε(460)/ε(540)={ratio:.2f}（实测 ≈0.13，>0.2 会偏玫红）")
        info = colorimetry.liquid_color({"MnO4-": 1e-3}, 45.0, db=db)
        check(info is not None, "1 mM MnO₄⁻ @45 mm 应显色")
        if info is not None:
            r_, g_, b_ = info["rgb"]
            print(f"[optics] MnO₄⁻ 1 mM @45 mm：A={info['absorbance_max']:.2f} rgb={info['rgb']}")
            check(b_ > r_ * 0.5, f"MnO₄⁻ 蓝紫没透出来：rgb={info['rgb']}（B 应显著大于 R/2）")
            check(g_ == min(info["rgb"]), f"MnO₄⁻ 绿区未被吃掉：rgb={info['rgb']}")

    # 极端输入不越界、不 NaN（负浓度是上游 bug，这里只保证不产生非法像素）
    extreme = [
        {"MnO4-": 1e-2}, {"MnO4-": 1e-3}, {"Fe+3": 0.5}, {"FeOH+2": 1e-3},
        {"methyl_orange_acid": 1e-4, "methyl_orange_base": 1e-4},
        {"phenolphthalein_base": 1e-4}, {"Fe+2": 1.0},
    ]
    for conc in extreme:
        for p in (1.0, 38.0, 200.0):
            info = colorimetry.liquid_color(conc, p, db=db)
            check(info is not None, f"{conc} @ {p} mm 应显色")
            if info is None:
                continue
            rgb = info["rgb"]
            check(len(rgb) == 3 and all(isinstance(v, int) and 0 <= v <= 255 for v in rgb),
                  f"{conc} @ {p} mm 输出非法 rgb：{rgb}")
            check(all(np.isfinite(info["xyz"])), f"{conc} @ {p} mm 输出非法 xyz：{info['xyz']}")
            check(-1e-6 <= info["absorbance_max"] < 1e6, f"{conc} @ {p} mm A_max 异常")
    neg = colorimetry.absorbance({"Cu+2": -0.1}, 3.8, db=db)
    check(abs(neg[2]) < 1e-12, "负浓度不得产生负吸收（应由上游拦截，这里静默跳过）")

    if errors:
        print(f"\n[optics] {len(errors)} 条断言失败")
        return 1
    print("\n[optics] 通过：Beer–Lambert 线性/加和、光程单调、无色零数据、谱表契约、色域合法")
    return 0


if __name__ == "__main__":
    sys.exit(main())
