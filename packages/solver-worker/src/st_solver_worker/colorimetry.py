"""溶液颜色与焰色的物理推导（spec-015 阶段 A / 阶段 I）。

口径（D-015-01…04、D-015-19）：
    溶液色 = f(物种, 浓度, 光程)，不是化合物卡上的固定 hex。
    A(λ) = Σ ε_s(λ)·c_s·l      l = 实际液层高度（mm→cm），不是固定 1 cm
    T(λ) = 10^-A(λ)
    XYZ  = ∫ T·S_D65·x̄ dλ / ∫ S_D65·ȳ dλ      （白点归一**只除 Y**，不逐通道除）

    焰色 = f(元素发射谱线)，与溶液色共用同一份 CIE 匹配函数与 sRGB 转换。
    XYZ_emit = ∫ [Σ I_i·g(λ; λ_i)]·x̄ dλ       （**不乘光源谱**：发射体自己发光，
                                               D65 只作 sRGB 的参考白点）

色度学（CIE 1931 2° 观察者、D65、XYZ→sRGB、色域裁剪）全部来自 colour-science
（BSD-3-Clause）——表色计算属成熟领域，自写矩阵是本项目已犯过的「重复造轮子」。

物理层与表现层分离（D-015-02）：
    物理层只给 XYZ 与 A_max / 发射 XYZ；表现层做亮度压缩/饱和度映射后转 sRGB。
    纯物理透射在屏幕上偏淡偏青（20 µM 亚甲基蓝 1 cm ≈ #9ef4ff，真实观感是深蓝），
    映射层让「好看」可调、可截图验证，且不污染物理值。

已知限制：
    - 谱带线型统一为波长域高斯，`band_model` 记录的尾部偏保守（见数据层 notes）。
    - 溶剂固定为水；有机溶剂的红移未建模。
    - 只算体吸收（透射），不做荧光、散射、多次内反射。
    - 焰色只算「理想薄发射体」：不做自吸收、不做火焰温度场分层，
      分子带强度取空气-燃气焰的典型观感（见 flame_lines.json notes）。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

import numpy as np

# 积分区间：CIE 1931 2°（360–830 nm）与 D65（300–780 nm）的交集取 360–780 nm。
_WL_START, _WL_END, _WL_STEP = 360.0, 780.0, 1.0
_WL = np.arange(_WL_START, _WL_END + 1e-9, _WL_STEP)
# 发射积分网格：原子线宽 0.02 nm，1 nm 网格会让一条线落在两格之间而丢强度。
_WL_FINE = np.arange(_WL_START, _WL_END + 1e-9, 0.01)

# ---- 表现层映射参数（视觉验收的一部分，改这里必须重采黄金截图）----
# 曝光：Y=1（纯水）映射到 0.90；Y≈0.30（三成透射）映射到 0.55 附近的中灰锚点。
_Y_WHITE = 0.90
# 亮度压缩指数：>1 才压得住「浓溶液必须更深」，同时不让稀溶液糊成灰。
_GAMMA_Y = 0.70
# 饱和度增益：补偿 sRGB 色域与屏幕观感，保持色相不变。
_SAT_GAIN = 1.25
# 高吸收软化：A_max > 4 后逐步去饱和，避免浓高锰酸钾糊成一块纯色（04 §5.3）。
_ABS_KNEE = 4.0
_ABS_SOFT = 0.05
# 近黑下限：只托底、不抬亮。物理亮度压到 L*≈11 以下时兜到 0.008，避免渲染成纯 #000；
# 早先设 0.16（L*≈47）是抬亮，会把「近黑紫红」抬成「亮玫红」，既违反「浓度↑⇒更深」，
# 也把色相从紫红推向品红（015 验收 P3 的根因之一）。
_ABS_LUMA_FLOOR = 0.008
# 焰色的显示亮度：发射体是自发光，屏幕亮度不来自「透射率」，由表现层给一个固定曝光基准，
# 渲染层再乘反应强度（产气/放热速率）做明暗。只动亮度，不动色度。
_EMIT_WHITE = 0.18

_COLOUR = None
_COLOUR_ERR: str | None = None
_CMFS_FINE: tuple[np.ndarray, np.ndarray] | None = None


def _colour():
    """延迟导入 colour-science：缺库时求解链仍可工作（只是不出颜色指令）。"""
    global _COLOUR, _COLOUR_ERR
    if _COLOUR is not None or _COLOUR_ERR is not None:
        return _COLOUR
    try:
        import colour  # noqa: PLC0415
        from colour import MSDS_CMFS, SDS_ILLUMINANTS  # noqa: PLC0415
        from colour.colorimetry import SpectralShape  # noqa: PLC0415

        shape = SpectralShape(_WL_START, _WL_END, _WL_STEP)
        cmfs = MSDS_CMFS["CIE 1931 2 Degree Standard Observer"].copy().align(shape)
        illum = SDS_ILLUMINANTS["D65"].copy().align(shape)
        s = np.asarray(illum.values, dtype=float)
        bar = np.asarray(cmfs.values, dtype=float)[:, :3]
        # 白点归一：k = 1/Σ S·ȳ，使 T≡1 时 Y≡1（相对亮度）。逐通道除以白点会改变色度。
        k = 1.0 / float((s * bar[:, 1]).sum())
        # D65 的色度坐标：发射色转 sRGB 时向它收敛。由同一份光源表积分得到，不写死。
        white_xyz = k * (s[:, None] * bar).sum(axis=0)
        xy_white = (float(white_xyz[0] / white_xyz.sum()), float(white_xyz[1] / white_xyz.sum()))
        _COLOUR = {"colour": colour, "S": s, "bar": bar, "k": k, "xy_white": xy_white}
    except Exception as exc:  # noqa: BLE001 - 缺库/版本不符都按「无颜色」降级
        _COLOUR_ERR = str(exc)
        print(f"[colorimetry] colour-science 不可用，颜色指令降级为缺失：{exc}",
              file=sys.stderr)
    return _COLOUR


def available() -> bool:
    return _colour() is not None


def _cmfs_fine() -> tuple[np.ndarray, np.ndarray] | None:
    """0.01 nm 网格上的 CIE 1931 2° 匹配函数（发射积分专用，与 1 nm 表同源）。

    同一次 `MSDS_CMFS` 读取，只是插值到更细的网格——不是第二套色度表。
    """
    global _CMFS_FINE
    c = _colour()
    if c is None:
        return None
    if _CMFS_FINE is None:
        from colour import MSDS_CMFS  # noqa: PLC0415
        from colour.colorimetry import SpectralShape  # noqa: PLC0415

        shape = SpectralShape(_WL_START, _WL_END, 0.01)
        cmfs = MSDS_CMFS["CIE 1931 2 Degree Standard Observer"].copy().align(shape)
        _CMFS_FINE = (np.asarray(cmfs.wavelengths, dtype=float),
                      np.asarray(cmfs.values, dtype=float)[:, :3])
    return _CMFS_FINE


# ------------------------------------------------------------------ 数据层

_CACHE: dict[str, dict[str, Any]] = {}
_CACHE_KEY: dict[str, tuple[float, int]] = {}


def load_spectra(root: Path | None = None) -> dict[str, Any]:
    """读取物种光谱数据层（按 mtime+size 缓存，改谱表即失效）。"""
    base = root or Path(__file__).resolve().parents[4]
    path = base / "content" / "optics" / "species_spectra.json"
    if not path.exists():
        return {"schema_version": "st.species_spectra.v1", "records": []}
    st = path.stat()
    key = str(path)
    if _CACHE_KEY.get(key) == (st.st_mtime, st.st_size) and key in _CACHE:
        return _CACHE[key]
    data = json.loads(path.read_text(encoding="utf-8"))
    db: dict[str, Any] = {
        "version": data.get("spectra_version", "unknown"),
        "records": {r["species_id"]: r for r in data.get("records", [])},
    }
    _CACHE[key] = db
    _CACHE_KEY[key] = (st.st_mtime, st.st_size)
    return db


_FLAME_CACHE: dict[str, Any] = {}
_FLAME_KEY: dict[str, tuple[float, int]] = {}


def load_flame_lines(root: Path | None = None) -> dict[str, Any]:
    """读取元素发射谱线层（按 mtime+size 缓存，改表即失效）。"""
    base = root or Path(__file__).resolve().parents[4]
    path = base / "content" / "optics" / "flame_lines.json"
    if not path.exists():
        return {"version": "unknown", "elements": {}, "t_ref": 5000.0, "t_flame": 2000.0}
    st = path.stat()
    key = str(path)
    if _FLAME_KEY.get(key) == (st.st_mtime, st.st_size) and key in _FLAME_CACHE:
        return _FLAME_CACHE[key]
    data = json.loads(path.read_text(encoding="utf-8"))
    db: dict[str, Any] = {
        "version": data.get("flame_lines_version", "unknown"),
        "t_ref": float(data.get("reference_temperature_K", 5000.0)),
        "t_flame": float(data.get("flame_temperature_K", 2000.0)),
        "elements": {e["element"]: e for e in data.get("elements", [])},
    }
    _FLAME_CACHE[key] = db
    _FLAME_KEY[key] = (st.st_mtime, st.st_size)
    return db


def epsilon_on_grid(record: dict[str, Any]) -> np.ndarray:
    """单条记录 → 360–780 nm @1 nm 的 ε(λ) 数组。"""
    method = record.get("method")
    if method == "measured":
        pts = sorted(((float(p[0]), float(p[1])) for p in record.get("points", [])),
                     key=lambda x: x[0])
        if len(pts) < 2:
            return np.zeros_like(_WL)
        xs = np.array([p[0] for p in pts])
        ys = np.array([p[1] for p in pts])
        return np.interp(_WL, xs, ys, left=0.0, right=0.0)
    out = np.zeros_like(_WL)
    for band in record.get("bands", []):
        lam = float(band["lambda_max_nm"])
        emax = float(band["epsilon_max"])
        fwhm = max(1e-6, float(band["fwhm_nm"]))
        out += emax * np.exp(-4.0 * np.log(2.0) * ((_WL - lam) / fwhm) ** 2)
    return out


# ------------------------------------------------------------------ 物理层

def absorbance(concentrations: dict[str, float], path_cm: float,
               db: dict[str, Any] | None = None,
               root: Path | None = None) -> tuple[np.ndarray, list[dict[str, Any]], float]:
    """Σ ε·c·l → (A(λ), 参与物种摘要, A_max)。

    concentrations 的键是物种 ID；没有谱记录的物种 ε≡0（无色，零数据成本）。
    浓度非正或光程非正的项直接跳过——负浓度是上游 bug，不该在这里变成负吸收。
    """
    db = db or load_spectra(root)
    records = db.get("records", {})
    total = np.zeros_like(_WL)
    used: list[dict[str, Any]] = []
    for species_id, conc in (concentrations or {}).items():
        c = float(conc)
        # 低于 1e-9 mol/L 的物种对颜色没有可观测贡献，但会把 trace 物种列进 color_species，
        # 让「这杯子里到底有什么在显色」变得不可读（实测 t=0 的 Fe+2 痕量被一并列出）。
        if c <= 1e-9:
            continue
        record = records.get(species_id)
        if not record:
            continue
        eps = epsilon_on_grid(record)
        if not np.any(eps > 0):
            continue
        total += eps * c * path_cm
        used.append({
            "species_id": species_id,
            "concentration_mol_L": round(c, 9),
            "method": record.get("method"),
            "confidence": record.get("confidence"),
        })
    return total, used, float(total.max()) if total.size else 0.0


def transmittance_to_xyz(A: np.ndarray) -> np.ndarray:
    """A(λ) → XYZ（相对亮度；纯水 Y=1）。"""
    c = _colour()
    if c is None:
        raise RuntimeError("colour-science unavailable")
    T = np.power(10.0, -np.clip(A, 0.0, 300.0))
    return (c["k"] * ((T * c["S"])[:, None] * c["bar"]).sum(axis=0))


# ------------------------------------------------------------------ 发射层（焰色）

def emission_spectrum(lines: list[dict[str, Any]]) -> np.ndarray:
    """谱线表 → 0.01 nm 网格上的相对光谱功率。

    原子线用 0.02 nm 高斯（多普勒+仪器展宽量级，只为积分取样）；分子带用登记的半高宽。
    """
    spec = np.zeros_like(_WL_FINE)
    for ln in lines:
        lam = float(ln["wavelength_nm"])
        inten = float(ln["relative_intensity"])
        fwhm = max(1e-4, float(ln.get("fwhm_nm", 0.02)))
        spec += inten * np.exp(-4.0 * np.log(2.0) * ((_WL_FINE - lam) / fwhm) ** 2)
    return spec


def emission_xyz(lines: list[dict[str, Any]]) -> np.ndarray | None:
    """发射谱线 → XYZ。**不乘光源谱**：发射体自己发光，D65 只作 sRGB 参考白点。

    归一化到 Y=1（相对光谱功率），色度不变——焰色的「多亮」由渲染层按反应强度给。
    """
    fine = _cmfs_fine()
    if fine is None or not lines:
        return None
    _, bar = fine
    spec = emission_spectrum(lines)
    if float(spec.max()) <= 0.0:
        return None
    xyz = (spec[:, None] * bar).sum(axis=0) * 0.01
    if float(xyz[1]) <= 0.0:
        return None
    return xyz / float(xyz[1])


# ------------------------------------------------------------------ 表现层

def _in_gamut(colour_mod: Any, lab: np.ndarray) -> bool:
    rgb = colour_mod.XYZ_to_sRGB(colour_mod.Lab_to_XYZ(lab))
    return bool(np.all(rgb >= -1e-4) and np.all(rgb <= 1.0 + 1e-4))


def _fit_gamut(colour_mod: Any, lab: np.ndarray) -> np.ndarray:
    """色域裁剪：保持明度与色相，按比例收缩色度直到落进 sRGB。

    直接 clip 通道会把高饱和谱色推成纯 #ff00ff 的荧光色；收缩色度等价于
    「显示器画不出这么纯的颜色」，观感与真实照片一致。
    """
    lab = np.array(lab, dtype=float)
    if _in_gamut(colour_mod, lab):
        return lab
    lo, hi = 0.0, 1.0
    for _ in range(16):
        mid = 0.5 * (lo + hi)
        trial = lab.copy()
        trial[1:] = lab[1:] * mid
        if _in_gamut(colour_mod, trial):
            lo = mid
        else:
            hi = mid
    trial = lab.copy()
    trial[1:] = lab[1:] * lo
    return trial


def display_rgb(XYZ: np.ndarray, abs_max: float) -> list[int]:
    """物理 XYZ → 显示 sRGB（0–255）。这是唯一允许「调观感」的地方。"""
    c = _colour()
    if c is None:
        raise RuntimeError("colour-science unavailable")
    colour_mod = c["colour"]
    x, y, Y = colour_mod.XYZ_to_xyY(np.asarray(XYZ, dtype=float))
    if not np.isfinite(y) or y <= 0:
        return [244, 246, 246]
    # 亮度压缩：Y^0.70 让浓溶液更深、稀溶液更浅（04 §5.3 曝光基准）。
    Y_d = _Y_WHITE * (max(float(Y), 1e-9) ** _GAMMA_Y)
    # 只托底不抬亮：物理亮度已足够时一像素都不动；浓到 A≫4 时兜住「纯黑」。
    Y_d = max(Y_d, _ABS_LUMA_FLOOR)
    lab = np.array(colour_mod.XYZ_to_Lab(colour_mod.xyY_to_XYZ([x, y, min(1.0, Y_d)])),
                   dtype=float)
    # 高吸收软化 + 饱和度增益：只动色度（a,b），不动明度 L。
    soft = 1.0 / (1.0 + _ABS_SOFT * max(0.0, abs_max - _ABS_KNEE))
    lab[1:] *= _SAT_GAIN * soft
    lab = _fit_gamut(colour_mod, lab)
    rgb = colour_mod.XYZ_to_sRGB(colour_mod.Lab_to_XYZ(lab))
    return [int(round(min(1.0, max(0.0, v)) * 255)) for v in np.clip(rgb, 0.0, 1.0)]


def _fit_gamut_toward_white(colour_mod: Any, xy: tuple[float, float], Y_d: float,
                            white: tuple[float, float]) -> np.ndarray:
    """焰色的色域处理：在色度图上向白点收敛，保持明度、降低饱和度。

    与溶液的 Lab 收缩（保持 L 与 h、缩 a/b）是两种不同策略，各自明示（D-015-19）：
    溶液是「显示器画不出这么纯的**漫透射**色」，观感是变暗；发射色是「显示器画不出这么纯的**光**」，
    观感是变淡。两者都不做通道 clip——那会把谱色推成 `#ff00ff` 的荧光块。
    """
    x, y = float(xy[0]), float(xy[1])
    wx, wy = white

    def rgb_at(t: float) -> np.ndarray:
        xx = x + (wx - x) * t
        yy = y + (wy - y) * t
        return np.asarray(colour_mod.XYZ_to_sRGB(colour_mod.xyY_to_XYZ([xx, yy, Y_d])),
                          dtype=float)

    def in_gamut(t: float) -> bool:
        rgb = rgb_at(t)
        return bool(np.all(rgb >= -1e-4) and np.all(rgb <= 1.0 + 1e-4))

    if in_gamut(0.0):
        return rgb_at(0.0)
    # t=0 是原色（可能出色域），t=1 是白点（必在域内）：二分找边界上的可行点。
    lo, hi = 0.0, 1.0
    for _ in range(24):
        mid = 0.5 * (lo + hi)
        if in_gamut(mid):
            hi = mid
        else:
            lo = mid
    return rgb_at(hi)


def emission_color(elements: list[str] | tuple[str, ...],
                   db: dict[str, Any] | None = None,
                   root: Path | None = None) -> dict[str, Any] | None:
    """元素列表 → 焰色（rgb + 色度 + 发射 XYZ）。无谱线的元素不给颜色。

    多元素同时存在时按谱线强度叠加（如钠污染下的钾焰会被钠的黄盖过）——
    这是物理，不是取舍；「看不出钾的紫」正是真实实验里要隔钴玻璃的原因。
    """
    c = _colour()
    if c is None:
        return None
    db = db or load_flame_lines(root)
    known = db.get("elements", {})
    els = [e for e in dict.fromkeys(elements or []) if e in known]
    lines: list[dict[str, Any]] = []
    for e in els:
        lines.extend(known[e].get("lines", []))
    xyz = emission_xyz(lines)
    if xyz is None:
        return None
    colour_mod = c["colour"]
    x, y = colour_mod.XYZ_to_xy(xyz)
    rgb = _fit_gamut_toward_white(colour_mod, (float(x), float(y)), _EMIT_WHITE, c["xy_white"])
    rgb = np.clip(rgb, 0.0, 1.0)
    return {
        "rgb": [int(round(float(v) * 255)) for v in rgb],
        "xy": [round(float(x), 6), round(float(y), 6)],
        "xyz": [round(float(v), 6) for v in xyz],
        "elements": els,
        "lines": len(lines),
        "flame_lines_version": db.get("version", "unknown"),
    }


def liquid_color(concentrations: dict[str, float], path_mm: float,
                 db: dict[str, Any] | None = None,
                 root: Path | None = None) -> dict[str, Any] | None:
    """完整链路：浓度 + 光程 → 指令用 physics 字段。无谱/不可用/无光程 → None。"""
    if _colour() is None:
        return None
    try:
        path_cm = float(path_mm) / 10.0
    except (TypeError, ValueError):
        return None
    if not np.isfinite(path_cm) or path_cm <= 0:
        return None
    db = db or load_spectra(root)
    A, used, abs_max = absorbance(concentrations, path_cm, db=db)
    if not used or abs_max <= 1e-4:
        # 没有显色物种 = 无色。不发指令 = 杯子保持透明，而不是发一条「白色」。
        return None
    XYZ = transmittance_to_xyz(A)
    rgb = display_rgb(XYZ, abs_max)
    methods = {u["method"] for u in used}
    method = methods.pop() if len(methods) == 1 else "mixed"
    return {
        "rgb": rgb,
        "absorbance_max": round(abs_max, 5),
        "path_mm": round(float(path_mm), 3),
        "color_method": method,
        "xyz": [round(float(v), 6) for v in XYZ],
        "color_species": [u["species_id"] for u in used],
        "spectra_version": db.get("version", "unknown"),
    }
