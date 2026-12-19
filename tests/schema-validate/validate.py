#!/usr/bin/env python3
"""内容层 schema 校验门禁（Python jsonschema，非 ajv）。

职责（spec-002 验收标准 2/3）：
- 校验 schemas/ 下各 JSON Schema 本身符合 draft 2020-12；
- 校验 content/rules/** 的数据文件对相应 schema 通过；
- 事实层护栏断言：
    * confidence=ml_guess → 拒绝（禁用）；
    * playable=true 须 review.status=signed_off 且 confidence=verified；
    * 非 verified 数据不得进入可玩层（compound.playable / rule 参与求解）；
    * 同一 reaction 反应物集合 + applicability.conditions 不得有两条 verified 规则（条件互斥）；
    * 反应计量守恒：net_charge_reactants == net_charge_products；
    * rule_revision 存在且 >= 1（参数变更可回滚）。

用法：python3 tests/schema-validate/validate.py [repo_root]
依赖：jsonschema（系统/venv 均已装 4.26.0，无新增依赖）。
"""
from __future__ import annotations

import json
import math
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

try:
    from jsonschema import Draft202012Validator
except ImportError as exc:
    print(f"[schema-validate] 缺少 jsonschema: {exc}", file=sys.stderr)
    raise SystemExit(2)

SCHEMA_MAP = {
    "compound": "compound.v1.schema.json",
    "apparatus": "apparatus.v1.schema.json",
    "reaction_rule": "reaction_rule.v1.schema.json",
    "solution_speciation": "solution_speciation.v1.schema.json",
    "thermal_constants": "thermal_constants.v1.schema.json",
    "species_spectra": "species_spectra.v1.schema.json",
    "visual_audit": "visual_audit.v1.schema.json",
    "flame_lines": "flame_lines.v1.schema.json",
    "capability_ledger": "capability_ledger.v1.schema.json",
    "phase_diagram": "phase_diagram.v1.schema.json",
    "redox_couple": "redox_couple.v1.schema.json",
}

# 焰色数据层的元素集合：反应卡的 endpoint.emission.elements 必须在这里有落点。
FLAME_ELEMENTS: set[str] = set()

errors: list[str] = []


def fail(msg: str) -> None:
    errors.append(msg)


def load_json(p: Path):
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        fail(f"无法解析 JSON {p}: {exc}")
        return None


def schema_for(root: Path, name: str):
    p = root / "schemas" / SCHEMA_MAP[name]
    data = load_json(p)
    if data is None:
        return None
    try:
        Draft202012Validator.check_schema(data)
    except Exception as exc:  # noqa: BLE001
        fail(f"schema 自身非法 {p.name}: {exc}")
        return None
    return Draft202012Validator(data)


def validate_instance(path: Path, validator, label: str) -> dict | None:
    data = load_json(path)
    if data is None:
        return None
    errs = sorted(validator.iter_errors(data), key=lambda e: list(e.path))
    if errs:
        for e in errs[:5]:
            fail(f"schema 校验失败 {label} @{list(e.path)}: {e.message}")
        if len(errs) > 5:
            fail(f"  ... 另有 {len(errs)-5} 处错误")
    return data


def guard_compound(data: dict, path: Path, spectra_ids: set[str] | None = None) -> None:
    conf = data.get("confidence", {}).get("level")
    review = data.get("review", {}).get("status")
    if conf == "ml_guess":
        fail(f"护栏拒绝 {path.name}: confidence=ml_guess 禁用")
    if data.get("playable") is True:
        if conf != "verified":
            fail(f"护栏拒绝 {path.name}: playable=true 但 confidence={conf}（须 verified）")
        if review != "signed_off":
            fail(f"护栏拒绝 {path.name}: playable=true 但 review.status={review}（须 signed_off）")
    if data.get("rule_revision", 0) < 1:
        fail(f"护栏拒绝 {path.name}: rule_revision 须 >=1")

    # 015：颜色来源可校验。声明有色却查不到谱 = 写了「这个杯子会变色」却没有数据，
    # 这种卡以前会静默退回固定 hex——现在直接红。
    pres = data.get("presentation") or {}
    src = pres.get("color_source")
    if src in ("spectrum", "band_model", "from_color"):
        ids = pres.get("color_species") or []
        if not ids:
            fail(f"护栏拒绝 {path.name}: color_source={src} 但未给 color_species")
        if spectra_ids is not None:
            for sid in ids:
                if sid not in spectra_ids:
                    fail(f"护栏拒绝 {path.name}: color_species={sid!r} 在 "
                         f"content/optics/species_spectra.json 无记录")
    # 指示剂两态若声明了物种 id，碱式必须有谱（酸式允许无色 → 允许缺记录）
    ind = pres.get("indicator") or {}
    if ind.get("species_base") and spectra_ids is not None:
        if ind["species_base"] not in spectra_ids:
            fail(f"护栏拒绝 {path.name}: indicator.species_base="
                 f"{ind['species_base']!r} 无谱记录")

    # 016 成核覆盖率：凡有溶解度曲线的固体都必须有 derived/measured 的 γ 与 σ*。
    # 这条不是「建议」，是把「新物质入库零改码」变成可判定的门：有曲线 → 必须能算成核。
    props = data.get("properties") or {}
    if props.get("solubility_curve") and not props.get("insoluble") and props.get("phase") == "solid":
        nuc = props.get("nucleation") or {}
        if not nuc:
            fail(f"护栏拒绝 {path.name}: 有溶解度曲线但缺 properties.nucleation（γ 覆盖率未达标）")
        else:
            g = nuc.get("gamma_mJ_m2")
            if not isinstance(g, (int, float)) or not (0.5 <= g <= 150):
                fail(f"护栏拒绝 {path.name}: gamma={g} 超出物理带 0.5–150 mJ/m²")
            if nuc.get("level") not in ("measured", "derived"):
                fail(f"护栏拒绝 {path.name}: nucleation.level={nuc.get('level')!r} "
                     f"须为 measured/derived（estimated 不得作为唯一依据）")
            ss, ssh = nuc.get("sigma_star"), nuc.get("sigma_star_homogeneous")
            if ss is None or ss <= 0:
                fail(f"护栏拒绝 {path.name}: 缺 sigma_star")
            # 域与取得方式必须自洽：Mersmann 只能算溶液域、Turnbull 只能算熔体域。
            # 旧实现的病根是把两域当同一个量、要求它们相等；这条护栏把「跨域混用」挡在入库前。
            dom, method = nuc.get("gamma_domain"), nuc.get("gamma_method")
            if dom not in ("solution", "melt"):
                fail(f"护栏拒绝 {path.name}: gamma_domain={dom!r} 须为 solution/melt")
            elif method == "mersmann" and dom != "solution":
                fail(f"护栏拒绝 {path.name}: Mersmann 只能用于溶液域（当前 domain={dom}）")
            elif method == "turnbull" and dom != "melt":
                fail(f"护栏拒绝 {path.name}: Turnbull 只能用于熔体域（当前 domain={dom}）")
            # σ 只有浓度比一种口径（D-016-11）：留一个 ΔT 枚举就等于留一条「前端按 c/c_sat−1、
            # 卡片按 T_m−T」的混用通道，两张卡能各自自洽而互相不可比。
            if nuc.get("sigma_basis") != "concentration_ratio":
                fail(f"护栏拒绝 {path.name}: sigma_basis 只能是 concentration_ratio（σ 无第二口径）")
            # 有实测 MSZW 的卡：实测 σ* 与 CNT 预测必须对拍（0.5–2 倍）。
            # 这条能真正抓住 γ 用错——KNO₃ 若误用 Mersmann 的 17.75，CNT 给 0.448，差 12.8 倍。
            ssm = nuc.get("sigma_star_measured")
            if ssm and ssh:
                if not (0.5 <= ssm / ssh <= 2.0):
                    fail(f"护栏拒绝 {path.name}: 实测 σ*={ssm} 与 CNT 预测 {ssh} 相差 "
                         f"{ssm / ssh:.2f} 倍（允许 0.5–2；超出说明 γ 或 MSZW 至少有一个错）")
            elif nuc.get("level") == "derived" and ssh is not None:
                if abs(ss - ssh) > 1e-6:
                    fail(f"护栏拒绝 {path.name}: derived 卡的 sigma_star 必须等于 CNT 预测值 "
                         f"（{ss} ≠ {ssh}）；要不同的值请走 measured 路径")
                # **独立复算**：不信任卡上那两个数是否自洽——用 γ 与 V_m 现场算一遍。
                # 只比对「ss 与 ssh 相等」是抓不到错的：两者一起被写成 0.05 时仍然「自洽」，
                # 而那正是首轮 P0-4 的形态（八张卡全 0.05）。复算才是护栏。
                mm, rho = props.get("molar_mass_g_mol"), props.get("crystal_density_g_ml")
                if isinstance(mm, (int, float)) and isinstance(rho, (int, float)) and mm > 0 and rho > 0:
                    # 分子体积 m³（与 tools/derive-nucleation.py 的 molarVolume 同口径：
                    # CNT 的 B 式里 v 是**每个分子**的体积，用摩尔体积会放大 1e48 倍）
                    v_m = mm / (rho * 1e6) / 6.02214076e23
                    g_si = float(g) / 1000.0       # mJ/m² → J/m²
                    k_b, t_ref, a_pref, j_thr = 1.380649e-23, 298.15, 1e33, 1e6
                    b_exp = 16.0 * math.pi * g_si ** 3 * v_m ** 2 / (3.0 * k_b ** 3 * t_ref ** 3)
                    recalc = math.exp(math.sqrt(b_exp / math.log(a_pref / j_thr))) - 1.0
                    if recalc <= 0 or abs(ss / recalc - 1.0) > 0.02:
                        fail(f"护栏拒绝 {path.name}: sigma_star={ss} 与按 γ={g} mJ/m² 复算的 "
                             f"CNT 值 {recalc:.4f} 不符（±2%）；这个数必须是算出来的，不是填的")
            # γ 交叉校验必须注明比较对象（旧实现把「实测 vs Mersmann」塞进 crosscheck 字段冒充两式校验）
            cc = nuc.get("gamma_crosscheck")
            if cc and cc.get("compared") not in (
                    "measured_vs_mersmann", "turnbull_vs_mersmann", "turnbull_vs_measured"):
                fail(f"护栏拒绝 {path.name}: gamma_crosscheck 缺 compared（必须写明是哪两个量之差）")
            # 有熔化焓就必须落 Turnbull（熔体域）值，两域分字段存，不互相替代
            melt = props.get("melting") or {}
            if melt.get("enthalpy_J_per_g") and nuc.get("level") == "derived" and not nuc.get("gamma_melt"):
                fail(f"护栏拒绝 {path.name}: 有熔化焓却没有 gamma_melt（Turnbull 熔体域值）")
    # 016 水合物计量：声明了结晶水的卡，其摩尔质量必须大于无水物（否则 n 与式量矛盾）
    n_w = props.get("hydrate_waters")
    if isinstance(n_w, int) and n_w > 0:
        m = props.get("molar_mass_g_mol")
        if not m or m <= n_w * 18.015:
            fail(f"护栏拒绝 {path.name}: hydrate_waters={n_w} 与摩尔质量 {m} 矛盾")

    # 016 相图引用必须落到真实文件
    melting = props.get("melting") or {}
    pd = melting.get("phase_diagram")
    if pd and not (path.parents[3] / "phase-diagrams" / Path(pd).name).exists():
        fail(f"护栏拒绝 {path.name}: melting.phase_diagram={pd!r} 指向的文件不存在")


def guard_apparatus(data: dict, path: Path) -> None:
    """器材护栏：apparatus_id 小写 snake_case 且与文件名一致；id 唯一由 collect 层保证。"""
    aid = data.get("apparatus_id", "")
    if not re.fullmatch(r"[a-z0-9_]+", aid):
        fail(f"护栏拒绝 {path.name}: apparatus_id 须小写 snake_case，实际 {aid!r}")
    if aid != path.stem:
        fail(f"护栏拒绝 {path.name}: apparatus_id={aid!r} 与文件名 {path.stem!r} 不一致")
    conf = data.get("confidence", {}).get("level")
    review = data.get("review", {}).get("status")
    if conf == "ml_guess":
        fail(f"护栏拒绝 {path.name}: confidence=ml_guess 禁用")
    if conf == "verified" and review != "signed_off":
        fail(f"护栏拒绝 {path.name}: verified 器材须 signed_off")
    if data.get("rule_revision", 0) < 1:
        fail(f"护栏拒绝 {path.name}: rule_revision 须 >=1")
    is_heat_source = data.get("type") in ("burner", "hot_plate")
    # 容器类必须给容量；工具类（天平/药匙/玻璃棒/温度计/pH 计/铁架台）本身不是容器，
    # 容量对他们没有意义——用「有容量的类别」白名单判定，而不是给所有器材硬塞 capacity_mL。
    container_types = {
        "beaker", "flask", "test_tube", "burette", "pipette",
        "graduated_cylinder", "dropper", "reagent_jar",
    }
    if data.get("type") in container_types and data.get("capacity_mL", 0) <= 0:
        fail(f"护栏拒绝 {path.name}: 容器类 apparatus 的 capacity_mL 须 > 0")
    if is_heat_source and not data.get("heating"):
        fail(f"护栏拒绝 {path.name}: 热源类 apparatus 须有 heating 参数（功率带来源）")
    grads = data.get("graduations", [])
    if grads and any(g > data.get("capacity_mL", 0) for g in grads):
        fail(f"护栏拒绝 {path.name}: 刻度值超出容量")


def guard_couple(data: dict, path: Path) -> None:
    """电对护栏（spec-017）：签核、来源哈希、半反应计量自洽。"""
    if data.get("signoff") not in ("pending", "signed"):
        fail(f"护栏拒绝 {path.name}: signoff 须为 pending/signed")
    if data.get("signoff") == "signed":
        rev = data.get("review") or {}
        if not (isinstance(rev.get("reviewer"), str) and rev["reviewer"].strip()
                and isinstance(rev.get("date"), str) and rev["date"].strip()):
            fail(f"护栏拒绝 {path.name}: signoff=signed 但缺 review.reviewer/date（签核不可匿名）")
    # 来源哈希：记录内容哈希（与 tools/stamp-couples.py 同口径），静默改数必须被抓住。
    import hashlib  # noqa: PLC0415
    body = {k: v for k, v in data.items() if k != "source"}
    src = {k: v for k, v in (data.get("source") or {}).items() if k != "sha256"}
    body["source"] = src
    want = hashlib.sha256(
        json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    ).hexdigest()
    got = (data.get("source") or {}).get("sha256")
    if got != want:
        fail(f"护栏拒绝 {path.name}: source.sha256 与记录内容不一致（重跑 tools/stamp-couples.py）")
    n, m = data.get("n_electrons"), data.get("n_protons")
    if not isinstance(n, (int, float)) or n <= 0:
        fail(f"护栏拒绝 {path.name}: n_electrons 必须 > 0")
    if not isinstance(m, (int, float)) or m < 0:
        fail(f"护栏拒绝 {path.name}: n_protons 必须 >= 0")
    if not isinstance(data.get("E0_V"), (int, float)) or not (-3.0 <= data["E0_V"] <= 3.0):
        fail(f"护栏拒绝 {path.name}: E0_V 超出合理带（-3..3 V）")
    if data.get("path") == "aqueous_network":
        elem = data.get("element")
        oxe, re_e = str(data.get("oxidized_element") or ""), str(data.get("reduced_element") or "")
        for label, key in (("oxidized_element", oxe), ("reduced_element", re_e)):
            mm = re.match(r"^([A-Z][a-z]?)", key)
            if not mm or mm.group(1) != elem:
                fail(f"护栏拒绝 {path.name}: {label}={key!r} 与 element={elem!r} 不同元素（同元素守恒）")
        if oxe == re_e:
            fail(f"护栏拒绝 {path.name}: 氧化态与还原态元素键相同（无价态转移）")
        ext = data.get("extent_element_mol", 1)
        if not isinstance(ext, (int, float)) or ext <= 0:
            fail(f"护栏拒绝 {path.name}: extent_element_mol 必须 > 0")
    else:
        if any(k in data for k in ("element", "oxidized_element", "reduced_element")):
            fail(f"护栏拒绝 {path.name}: 独立有机路径不得声明 element 元素键（不进 PHREEQC 元素账）")
        if not (data.get("basis") or "").strip():
            fail(f"护栏拒绝 {path.name}: 独立有机路径缺少 basis（代价须明示，D-017-11）")


ELEMENT_RE = re.compile(r"([A-Z][a-z]?)(\d*)")


def parse_formula(formula: str) -> Counter:
    """把简式解析为元素计数（如 CH3COOH -> C2 H4 O2, NH3·H2O -> N1 H5 O1）。

    支持点号水合物、括号按最外层展开不了的简单式；解析不了的返回空计数并由调用方跳过。
    这是计量守恒的元素计数校验，避免引入 RDKit 重依赖。
    """
    counts: Counter = Counter()
    # 点号分段（水合物/加合物），逐段解析后累加
    for part in formula.split("·"):
        for elem, num in ELEMENT_RE.findall(part):
            counts[elem] += int(num) if num else 1
    return counts


def element_balance(rxn: dict) -> tuple[Counter, Counter] | None:
    """从 reaction 的 reactants/products 计数映射 + 可选 formula 映射算元素守恒。

    reactants/products 的键是物种 ID；若物种 ID 本身是化学式（如 H+ / OH- / H2O），
    去掉电荷上标后解析。带下标数字的键按化学式处理；纯自定义 ID 无法解析则返回 None。
    """
    def side(mapping: dict) -> Counter | None:
        total: Counter = Counter()
        for species, coeff in mapping.items():
            base = species.split("+")[0].split("-")[0].strip()
            parsed = parse_formula(base)
            if not parsed:
                return None
            for elem, count in parsed.items():
                total[elem] += count * coeff
        return total

    left, right = side(rxn.get("reactants", {})), side(rxn.get("products", {}))
    if left is None or right is None:
        return None
    return left, right


def guard_rule(data: dict, path: Path, seen: dict) -> None:
    conf = data.get("confidence", {}).get("level")
    review = data.get("review", {}).get("status")
    if conf == "ml_guess":
        fail(f"护栏拒绝 {path.name}: confidence=ml_guess 禁用")
    if conf == "verified" and review != "signed_off":
        fail(f"护栏拒绝 {path.name}: verified 规则须 signed_off")
    if data.get("rule_revision", 0) < 1:
        fail(f"护栏拒绝 {path.name}: rule_revision 须 >=1")

    rxn = data.get("reaction", {})
    ncr, ncp = rxn.get("net_charge_reactants"), rxn.get("net_charge_products")
    if ncr is not None and ncp is not None and ncr != ncp:
        fail(f"计量守恒失败 {path.name}: 净电荷 {ncr} != {ncp}")

    # 元素守恒：反应前后各元素原子数相等（轻量解析，不依赖 RDKit）
    balance = element_balance(rxn)
    if balance is not None:
        left, right = balance
        if left != right:
            fail(
                f"元素守恒失败 {path.name}: "
                f"反应物 {dict(left)} != 产物 {dict(right)}"
            )

    # 015 阶段 I：规则卡引用的发射体必须在焰色谱线表里有记录。
    emission = (data.get("endpoint") or {}).get("emission") or {}
    for sym in emission.get("elements", []):
        if sym not in FLAME_ELEMENTS:
            fail(f"护栏拒绝 {path.name}: endpoint.emission.elements 引用了 {sym!r}，"
                 f"content/optics/flame_lines.json 无该元素记录")

    if conf == "verified":
        key = (
            tuple(sorted(rxn.get("reactants", {}).keys())),
            tuple(sorted(data.get("applicability", {}).get("conditions", []))),
        )
        if key in seen:
            fail(f"条件互斥失败 {path.name}: 与 {seen[key]} 同反应物+同条件且均 verified")
        seen[key] = path.name


def main() -> int:
    root = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[2]
    print(f"[schema-validate] root: {root}")

    validators = {name: schema_for(root, name) for name in SCHEMA_MAP}
    if any(v is None for v in validators.values()):
        return 2

    rules_dir = root / "content" / "rules"
    checked = defaultdict(int)
    seen_rules: dict = {}

    # 015 光学数据层：先校验谱表，再拿它的物种集合校验物质卡的 color_source。
    spectra_ids: set[str] = set()
    spectra_path = root / "content" / "optics" / "species_spectra.json"
    if not spectra_path.exists():
        fail("缺少 content/optics/species_spectra.json（015 颜色数据层）")
    else:
        spectra = validate_instance(spectra_path, validators["species_spectra"],
                                    str(spectra_path.relative_to(root)))
        if spectra is not None:
            checked["species_spectra"] += 1
            for rec in spectra.get("records", []):
                sid = rec.get("species_id")
                if sid in spectra_ids:
                    fail(f"谱表重复 species_id: {sid}")
                spectra_ids.add(sid)

    # 015 阶段 I 焰色数据层：元素 → 发射谱线。先校验表，再校验规则卡引用的元素存在。
    flame_path = root / "content" / "optics" / "flame_lines.json"
    if not flame_path.exists():
        fail("缺少 content/optics/flame_lines.json（焰色数据层）")
    else:
        flame = validate_instance(flame_path, validators["flame_lines"],
                                  str(flame_path.relative_to(root)))
        if flame is not None:
            checked["flame_lines"] += 1
            for e in flame.get("elements", []):
                sym = e.get("element")
                if sym in FLAME_ELEMENTS:
                    fail(f"焰色谱线表重复元素: {sym}")
                FLAME_ELEMENTS.add(sym)

    # 015 阶段 I 能力承接清单：结构与 status/落点语义由 schema 管，路径存在性由 capability-check 管。
    cap_path = root / "content" / "optics" / "capabilities-015.json"
    if not cap_path.exists():
        fail("缺少 content/optics/capabilities-015.json（能力承接清单）")
    else:
        cap = validate_instance(cap_path, validators["capability_ledger"],
                                str(cap_path.relative_to(root)))
        if cap is not None:
            checked["capability_ledger"] += 1

    # 015 视觉抽检台账：两份文件同一契约（ledger=人的裁决 / verdicts=判定器派生物）。
    for name in ("ledger.json", "auto-verdicts.json"):
        tp = root / "content" / "visual-audit" / name
        if not tp.exists():
            fail(f"缺少 content/visual-audit/{name}（015 抽检台账）")
            continue
        data = validate_instance(tp, validators["visual_audit"], str(tp.relative_to(root)))
        if data is not None:
            checked["visual_audit"] += 1
            # 裁决不能匿名：agreed 必须留下裁决人与日期，否则「谁批的」不可追。
            if name == "ledger.json":
                for e in data.get("entries", []):
                    if e.get("status") == "agreed" and not (e.get("reviewer") and e.get("date")):
                        fail(f"visual-audit/ledger.json {e.get('compound_id')}: "
                             f"status=agreed 但缺 reviewer/date（签核不可匿名）")

    for path in sorted(rules_dir.rglob("*.json")):
        rel = path.relative_to(root)
        # 由目录判断类型：compounds/ 下为 compound，apparatus/ 下为 apparatus，
        # physics/ 下为 thermal_constants，rules/ 下为 reaction_rule
        # （注意 apparatus/physics 判断须在 rules 之前，二者同属 rules/ 子树）。
        if "compounds" in path.parts:
            kind = "compound"
        elif "apparatus" in path.parts:
            kind = "apparatus"
        elif "physics" in path.parts:
            kind = "thermal_constants"
        elif "rules" in path.parts:
            kind = "reaction_rule"
        else:
            fail(f"无法判定类型: {rel}")
            continue
        data = validate_instance(path, validators[kind], str(rel))
        if data is None:
            continue
        checked[kind] += 1
        if kind == "compound":
            guard_compound(data, path, spectra_ids)
        elif kind == "apparatus":
            guard_apparatus(data, path)
        elif kind == "reaction_rule":
            guard_rule(data, path, seen_rules)
        # thermal_constants：schema 校验已覆盖结构，护栏在物理单测中做（数值自检）

    # 017 电对数据层：电对是 redox 一等原语（D-017-08），独立于 reaction_rule 存放。
    couple_dir = rules_dir.parent / "electrochemistry" / "couples"
    if not couple_dir.is_dir():
        fail("缺少 content/electrochemistry/couples（017 电对数据层）")
    else:
        couple_files = sorted(couple_dir.glob("*.json"))
        if not couple_files:
            fail("content/electrochemistry/couples 为空（电对原语未落地）")
        seen_ids: set[str] = set()
        for path in couple_files:
            data = validate_instance(path, validators["redox_couple"],
                                     str(path.relative_to(root)))
            if data is None:
                continue
            checked["redox_couple"] += 1
            cid = data.get("couple_id")
            if cid in seen_ids:
                fail(f"电对 couple_id 重复: {cid}")
            seen_ids.add(cid)
            guard_couple(data, path)
            if data.get("path") == "independent_organic":
                red_id = str(data.get("reduced_species") or "")
                card_paths = list(rules_dir.rglob(f"{red_id}.json"))
                if not card_paths:
                    fail(f"电对 {cid}: 独立有机还原态 {red_id!r} 找不到物质卡")
                else:
                    card = load_json(card_paths[0]) or {}
                    if (card.get("properties") or {}).get("element_composition"):
                        fail(f"护栏拒绝 {path.name}: 独立有机电对还原态 {red_id} 不得给 "
                             f"element_composition（否则有机碳进 PHREEQC 元素账，D-017-11）")

    # 016 相图数据层：二元相图与物质卡互为引用，两边都要指向对方，避免单边漂移。
    phase_dir = root / "content" / "phase-diagrams"
    diagrams: dict[str, dict] = {}
    if phase_dir.exists():
        for path in sorted(phase_dir.glob("*.json")):
            rel = path.relative_to(root).as_posix()
            data = validate_instance(path, validators["phase_diagram"], rel)
            if data is None:
                continue
            checked["phase_diagram"] += 1
            diagrams[rel] = data
            sp = data.get("special_points") or {}
            eut, per = sp.get("eutectic"), sp.get("peritectic")
            if eut and per and not eut["temperature_K"] < per["temperature_K"]:
                fail(f"相图 {rel}: 共晶温度须低于 peritectic 温度")
            hyd = data.get("hydrate")
            if hyd:
                comp = hyd["composition_wt"]
                if not 0 < comp < 1:
                    fail(f"相图 {rel}: hydrate.composition_wt 须在 (0,1)")

    for rel, data in diagrams.items():
        salt = data.get("salt")
        card_paths = list(rules_dir.rglob(f"{salt}.json"))
        if not card_paths:
            fail(f"相图 {rel}: salt={salt!r} 找不到对应物质卡")
            continue
        card = load_json(card_paths[0]) or {}
        melting = (card.get("properties") or {}).get("melting") or {}
        if melting.get("phase_diagram") != rel.replace("content/", ""):
            fail(f"相图 {rel}: 物质卡 {salt} 的 melting.phase_diagram 未指回本文件")

    total = sum(checked.values())
    if not total:
        fail("未发现任何 content/rules/**/*.json 数据文件")
    print(f"[schema-validate] 校验 {total} 个数据文件：{dict(checked)}")

    if errors:
        print(f"[schema-validate] 失败 {len(errors)} 项：", file=sys.stderr)
        for e in errors:
            print(f"  X {e}", file=sys.stderr)
        return 1
    print("[schema-validate] 通过：schema 合法、数据合规、护栏齐全（verified/signed_off、无 ml_guess、条件互斥、计量守恒）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
