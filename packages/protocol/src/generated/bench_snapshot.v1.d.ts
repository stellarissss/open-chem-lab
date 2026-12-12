// GENERATED from schemas/bench_snapshot.v1.schema.json — DO NOT EDIT. Run pnpm build:types.

/**
 * st.bench_snapshot.v1 — 台面快照（010）：把「此刻台面上有什么、每个容器是什么状态、数值从哪来」汇编成一次可留档的投影。**汇编投影，非事实层**：数值零加工，逐条带 source_ref 回指上游（求解出口 / 事实层卡 / 物理层常数），不重算、不改写、不补全。取代 spec-006 的实验报告——台面是持续沙盘，没有「实验」会话，只有某一刻的快照。
 */
export interface BenchSnapshot {
  schema_version: "st.bench_snapshot.v1";
  /**
   * 内容寻址 ID：由容器状态 + ruleset 版本 + 求解器版本派生，同状态同 ID（可复现）
   */
  snapshot_id: string;
  /**
   * 快照生成时刻 ms（台面会话时钟）
   */
  created_at_ms: number;
  /**
   * 当前运行层事实源版本
   */
  ruleset_version: string;
  /**
   * 求解器版本（可选，供证据自证）
   */
  solver_version?: string;
  /**
   * 会话累计操作事件数（可观测性，不含过程叙事）
   */
  operation_count?: number;
  /**
   * 台面上每个容器的汇编状态（含空容器：空态同样如实记录）
   */
  containers: ContainerSnapshot[];
  /**
   * 本次快照引用到的全部上游来源（求解出口 / 事实层卡 / 物理层常数），供逐条回指
   */
  source_refs: SourceRef[];
}
export interface ContainerSnapshot {
  instance_id: string;
  apparatus_id: string;
  label?: string;
  /**
   * 溶液体积 mL（操作产生，非预设）
   */
  volume_mL: number;
  /**
   * 溶液质量 g（求解密度 × 体积）
   */
  mass_g?: number;
  temperature_K: number;
  /**
   * 已溶组分（浓度 × 体积 = 物质的量，守恒可复核）
   */
  contents: {
    compound_id: string;
    concentration_mol_L: number;
    volume_L: number;
  }[];
  /**
   * 未溶固体（质量 + 粒径 + 来源），与 contents 分列：溶解只是两栏之间的搬运
   */
  solids: {
    compound_id: string;
    mass_g: number;
    d32_mm?: number;
    /**
     * 固相来源（016）：reagent=投料粉末（d32 为粉末粒径）；crystal=从溶液长出来的晶体（d50 为晶粒粒径）。过滤/收率/洗涤按来源分账。
     */
    origin?: "reagent" | "crystal";
    /**
     * 晶粒中位粒径 mm（origin=crystal 时有效，由生长模型给出）
     */
    d50_mm?: number;
    /**
     * 该固相在本温度下不再熔化（016）：不一致熔化沉出的无水盐熔点远高于水合物。
     */
    no_melt?: boolean;
    /**
     * 该固相是无水盐（016）：溶解时不释放结晶水（与水合物是两种固相）。
     */
    anhydrous?: boolean;
  }[];
  /**
   * 最近一次求解出口的原样摘要（ph/ionic_strength/activity_model/outcome），未求解时缺省
   */
  speciation?: {
    speciation_id?: string;
    ph?: number;
    ionic_strength?: number;
    activity_model?: "davies" | "pitzer";
    outcome?: "solved" | "no_significant_change" | "degraded";
    confidence?: number;
    reason?: string;
  };
  /**
   * 该容器条目的上游来源
   */
  source_refs?: SourceRef[];
}
export interface SourceRef {
  kind: "solver_exit" | "fact_card" | "physics_constant" | "apparatus_card" | "operation_log";
  /**
   * 上游标识：speciation_id / 卡路径 / constants_id / apparatus_id
   */
  ref: string;
  note?: string;
}
