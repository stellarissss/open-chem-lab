// GENERATED from schemas/redox_couple.v1.schema.json — DO NOT EDIT. Run pnpm build:types.

/**
 * 氧化还原电对原语（spec-017 / D-017-08）：半反应 + 标准电极电势 E°。电对是一等数据原语，求解器按能斯特方程计算条件电势、由电子守恒与质子收支自动配平，方向（谁氧化谁）与限度（反应到什么程度）由模型算出而非逐反应写死。线型：ox_coeff·Ox + n_e·e⁻ + m_H·H⁺ → red_coeff·Red（还原半反应写法）；E0_V 是在 E0_ph_basis 条件下的标准/形式电极电势（25 °C，标准态）；跨基准的原始 E° 不得直接比较——求解器以基准 pH 为锚经能斯特方程归一化到溶液实际 pH（D-017-09 / D-017-13）。
 */
export type RedoxCouple = {
  schema_version: "st.redox_couple.v1";
  /**
   * 电对唯一 ID（如 Fe3+/Fe2+、MnO4-/Mn2+、I2/I-）
   */
  couple_id: string;
  /**
   * 氧化态物种 id：aqueous_network 时为 PHREEQC species id（如 Fe+3 / I2）；independent_organic 时为不建平衡网络的虚拟物种 id（如 dehydroascorbic_acid）
   */
  oxidized_species: string;
  /**
   * 还原态物种 id：aqueous_network 时为 PHREEQC species id（如 Fe+2 / I-）；independent_organic 时为 substances 里的 compound_id（如 ascorbic_acid）
   */
  reduced_species: string;
  /**
   * aqueous_network：电对两态都进 PHREEQC 平衡网络，按元素总量键结算；independent_organic：有机还原剂独立电势路径（D-017-11），不进 PHREEQC 元素账，只供电子与质子
   */
  path: "aqueous_network" | "independent_organic";
  /**
   * 同一元素守恒的元素符号（aqueous_network 必填；independent_organic 不得填）
   */
  element?: string;
  /**
   * 氧化态在 PHREEQC 元素总量中的键（如 Fe(3) / Mn(7) / I(0)）；aqueous_network 必填
   */
  oxidized_element?: string;
  /**
   * 还原态在 PHREEQC 元素总量中的键（如 Fe(2) / Mn(2) / I(-1)）；aqueous_network 必填
   */
  reduced_element?: string;
  /**
   * 还原半反应式中氧化态物种的化学计量系数（如 I2 + 2e⁻ → 2I⁻ 的 1）
   */
  oxidized_species_coeff?: number;
  /**
   * 还原半反应式中还原态物种的化学计量系数（如 I2 + 2e⁻ → 2I⁻ 的 2）
   */
  reduced_species_coeff?: number;
  /**
   * 每摩尔半反应进度从氧化态键转移到还原态键的元素总量（mol 元素/mol 进度）：Fe 1、Mn 1、I₂ 2（I2→2I⁻ 移 2 mol I 原子）。须等于 oxidized_species_coeff × 每分子氧化态物种的元素原子数，且等于还原侧的对应值
   */
  extent_element_mol?: number;
  /**
   * 半反应电子数 n_e（Fe 1、MnO₄⁻ 5、I₂ 2、脱氢抗坏血酸/抗坏血酸 2）
   */
  n_electrons: number;
  /**
   * 半反应质子数 m_H（Fe 0、MnO₄⁻ 8、I₂ 0、抗坏血酸 2）
   */
  n_protons: number;
  /**
   * 标准/形式电极电势 E°（V，vs SHE，25 °C），在 E0_ph_basis 条件下取值——数值必须由权威源签核，不得估填
   */
  E0_V: number;
  /**
   * E0_V 的 pH 基准（0 = 酸性标准态，如 MnO₄⁻/Mn²⁺ 的 +1.507 V；7 = 生理/中性形式电势 E°′，如脱氢抗坏血酸/抗坏血酸 +0.080 V）
   */
  E0_ph_basis: number;
  /**
   * 半反应式、计量与建模边界说明
   */
  note?: string;
  /**
   * independent_organic 必填：独立路径的代价与依据（不建自身酸碱解离/络合、不进 PHREEQC 元素账的理由，D-017-11）
   */
  basis?: string;
  source: {
    kind: "authoritative_db" | "official_doc" | "literature";
    /**
     * 权威源锚点（如 CRC Handbook 表名/版次/条目）
     */
    ref: string;
    endpoint?: string | null;
    /**
     * 引用身份（数值事实本身不受版权保护）
     */
    license: string;
    /**
     * 取数日期 ISO-8601
     */
    snapshot_date: string;
    /**
     * 记录内容哈希：去掉 source.sha256 后按 key 排序、紧凑分隔符序列化的 SHA-256（由 tools/stamp-couples.py 生成与校验，与 species_spectra 同口径）
     */
    sha256: string;
  };
  /**
   * 签核记录；signoff=signed 时必填且 reviewer/date 非空
   */
  review?: {
    reviewer?: string | null;
    date?: string | null;
  };
  /**
   * pending 只登记不进实现（D 段签核闸）；signed 须带 review.reviewer 与 review.date
   */
  signoff: "pending" | "signed";
  /**
   * 参数变更版本（禁原地覆盖，可回滚）
   */
  rule_revision: number;
};
