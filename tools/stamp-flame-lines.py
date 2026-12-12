#!/usr/bin/env python3
"""焰色谱线表的内容哈希与强度复算（015 阶段 I）。

两件事，缺一不可：

1. **内容指纹**：每个元素记录去掉 `source.sha256` 后按 key 排序、紧凑分隔符序列化，
   取 SHA-256 写回。改一条谱线不同步指纹，`--check` 直接红——防止静默改数。
2. **强度复算**：原子线的 `relative_intensity` 必须能由
   `nist_intensity × exp(−(E−E_ref)/k · (1/T_flame − 1/T_NIST))` 在同一元素内归一得到。
   这不是门禁自造的口径，而是数据层的定义：NIST 给的是电弧条件（约 5000 K）的持久线强度，
   火焰（约 2000 K）里高能级线的权重必须按 Boltzmann 因子压下来。复算保证表里没有
   「看着像」的手工数字。

单条原子线的元素（Li、Ca）跳过比值复算——只有一条线时归一化因子无法外部确定；
Ca 的 422.67 nm 还乘了「火焰中自由 Ca 占比」的表观因子，属于数据判断，写在 note 里。

用法：
    python3 tools/stamp-flame-lines.py           # 重算并写回指纹
    python3 tools/stamp-flame-lines.py --check   # 只校验（CI）
"""
from __future__ import annotations

import hashlib
import json
import math
import sys
from pathlib import Path

K_B_EV = 8.617333262e-5  # eV/K
REL_TOL = 5e-3           # 指纹复算容差（表里保留 1 位小数）


def canonical(obj) -> str:
    return json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def element_digest(element: dict) -> str:
    body = json.loads(json.dumps(element))
    src = body.get("source") or {}
    src.pop("sha256", None)
    body["source"] = src
    return hashlib.sha256(canonical(body).encode("utf-8")).hexdigest()


def expected_atomic_intensities(doc: dict, element: dict) -> dict[float, float] | None:
    """按 Boltzmann 换算 + 元素内归一，返回 {wavelength_nm: relative_intensity}。

    只有一条原子线时返回 None（归一化因子由数据给定）。
    """
    atomic = [ln for ln in element.get("lines", []) if ln.get("kind") == "atomic"]
    if len(atomic) < 2:
        return None
    t1 = float(doc["reference_temperature_K"])
    t2 = float(doc["flame_temperature_K"])
    delta = 1.0 / t2 - 1.0 / t1
    ref = max(atomic, key=lambda ln: float(ln["nist_intensity"]))
    e_ref = float(ref["upper_energy_ev"])
    raw = {
        float(ln["wavelength_nm"]): float(ln["nist_intensity"])
        * math.exp(-(float(ln["upper_energy_ev"]) - e_ref) / K_B_EV * delta)
        for ln in atomic
    }
    peak = max(raw.values())
    return {wl: v * 1000.0 / peak for wl, v in raw.items()}


def main() -> int:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    root = Path(args[0]) if args else Path(__file__).resolve().parents[1]
    path = root / "content" / "optics" / "flame_lines.json"
    if not path.exists():
        print(f"[stamp-flame-lines] 缺少 {path}", file=sys.stderr)
        return 2
    doc = json.loads(path.read_text(encoding="utf-8"))
    check_only = "--check" in sys.argv
    errors: list[str] = []

    for element in doc.get("elements", []):
        el = element.get("element", "?")
        want = expected_atomic_intensities(doc, element)
        if want is not None:
            by_wl = {float(ln["wavelength_nm"]): ln for ln in element["lines"]
                     if ln.get("kind") == "atomic"}
            for wl, expect in want.items():
                got = float(by_wl[wl]["relative_intensity"])
                if abs(got - expect) > max(REL_TOL, REL_TOL * expect):
                    errors.append(
                        f"{el} {wl} nm: relative_intensity={got} 与 Boltzmann 复算 {expect:.3f} 不符")
        # 归一基准：至少有一个发射体等于 1000（原子线之间按 Boltzmann 比值归一）；
        # 分子带可以高于 1000（SrOH 红带就比 460.7 nm 原子线强），这是观测事实而非错误。
        peak = max(float(ln["relative_intensity"]) for ln in element.get("lines", []))
        if peak < 1000.0 - 1e-6:
            errors.append(f"{el}: 缺少 1000 归一基准，最强发射体只有 {peak}")

        digest = element_digest(element)
        recorded = (element.get("source") or {}).get("sha256") or ""
        if check_only:
            if digest != recorded:
                errors.append(f"{el}: source.sha256 与记录内容不符（改谱须重跑本工具）")
        else:
            element["source"]["sha256"] = digest

    if errors:
        print(f"[stamp-flame-lines] 失败 {len(errors)} 项：", file=sys.stderr)
        for e in errors:
            print(f"  X {e}", file=sys.stderr)
        return 1

    if not check_only:
        path.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"[stamp-flame-lines] 已写入 {len(doc.get('elements', []))} 个元素的指纹")
    else:
        print(f"[stamp-flame-lines] 通过：{len(doc.get('elements', []))} 个元素指纹一致、"
              f"原子线强度与 Boltzmann 复算一致")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
