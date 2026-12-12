// GENERATED from schemas/phase_diagram.v1.schema.json — DO NOT EDIT. Run pnpm build:types.

/**
 * 二元盐–水相图（016）：把溶解度（相平衡量）、水合物身份（化学计量量）与熔化路径（相变）连成一张显式关系的图，而不是靠人工对齐两个不同的量。液相线由本文件驱动，引擎只做插值，不写物质特判。
 */
export interface PhaseDiagram {
  schema_version: "st.phase_diagram.v1";
  diagram_id: string;
  /**
   * 体系名（如 NaOAc-H2O）
   */
  system: string;
  /**
   * 溶质 compound_id；其 properties.melting.phase_diagram 指向本文件
   */
  salt: string;
  solvent?: string;
  /**
   * 水合物身份点：化学计量组成（与溶解度不同层的量，本文件让二者的差成为相分离的物理来源）
   */
  hydrate?: {
    compound_id: string;
    waters: number;
    /**
     * 水合物中无水盐质量分数（NaOAc·3H2O = 0.6028）
     */
    composition_wt: number;
  };
  /**
   * 液相线分段（温度升序的折线）。w_salt 为无水盐质量分数（0–1），temperature_K 为该组成完全溶解的温度。引擎在段内线性插值；段间不连续处即 special_points。
   *
   * @minItems 1
   */
  liquidus: [
    {
      /**
       * 该段液相线平衡的固相：ice=冰（稀溶液侧）、hydrate=水合物、anhydrous=无水盐
       */
      branch: "ice" | "hydrate" | "anhydrous";
      /**
       * @minItems 2
       */
      points: [
        {
          w_salt: number;
          temperature_K: number;
        },
        {
          w_salt: number;
          temperature_K: number;
        },
        ...{
          w_salt: number;
          temperature_K: number;
        }[]
      ];
    },
    ...{
      /**
       * 该段液相线平衡的固相：ice=冰（稀溶液侧）、hydrate=水合物、anhydrous=无水盐
       */
      branch: "ice" | "hydrate" | "anhydrous";
      /**
       * @minItems 2
       */
      points: [
        {
          w_salt: number;
          temperature_K: number;
        },
        {
          w_salt: number;
          temperature_K: number;
        },
        ...{
          w_salt: number;
          temperature_K: number;
        }[]
      ];
    }[]
  ];
  /**
   * 相图特征点：共晶（冰 + 水合物同时析出）与 peritectic（水合物 ⇌ 无水盐 + 液）
   */
  special_points?: {
    eutectic?: {
      w_salt: number;
      temperature_K: number;
    };
    peritectic?: {
      w_salt: number;
      temperature_K: number;
    };
  };
  notes?: string;
  source: Source;
  confidence?: Confidence;
}
/**
 * 来源链：kind + ref 必填；权威衍生需带 version/snapshot_date/sha256
 */
export interface Source {
  /**
   * 来源类别；cameo_fact 为隔离仓事实性结论，computed 为对拍推导
   */
  kind: "authoritative_db" | "official_doc" | "literature" | "cameo_fact" | "computed";
  /**
   * 来源标识（数据库名/文档/URL/DOI）
   */
  ref: string;
  /**
   * 取数 endpoint（构建期快照来源）
   */
  endpoint?: string | null;
  /**
   * 数据许可（CC-BY-SA 衍生须标）
   */
  license?: string | null;
  /**
   * 数据源版本
   */
  version?: string | null;
  /**
   * 快照日期 ISO-8601
   */
  snapshot_date?: string | null;
  /**
   * 快照 sha256，保证可追溯与可回滚
   */
  sha256?: string | null;
}
export interface Confidence {
  /**
   * verified=用户签核进可玩层；extracted=候选池；crosschecked=AI 对拍；ml_guess=禁用（门禁拒绝）
   */
  level: "verified" | "extracted" | "crosschecked" | "ml_guess";
  /**
   * 置信度说明
   */
  note?: string;
}
