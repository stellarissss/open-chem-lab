// GENERATED from schemas/container_state.v1.schema.json — DO NOT EDIT. Run pnpm build:types.

/**
 * st.container_state.v1 — 容器实时状态定向推送（008）：gateway 经 WS 按 container_id 定向推送，替换旧 phenomenon 全局广播。状态变化驱动求解的结果流，多容器现象不串扰。数值来自求解、原样转发不加工。
 */
export interface ContainerState {
  schema_version: "st.container_state.v1";
  /**
   * 定向推送键：仅订阅该 container_id 的客户端收到
   */
  container_id: string;
  /**
   * 该容器的 st.solution_speciation.v1 求解结果（原样转发，含三态出口）
   */
  speciation: {};
  /**
   * 该容器派生的 st.phenomenon.v1 现象指令（只含本容器）
   */
  directives: {}[];
  /**
   * 本次求解耗时 ms（反馈真实开销，非虚标）
   */
  solve_latency_ms?: number;
  /**
   * 求解器版本，供缓存失效与证据自证
   */
  solver_version: string;
  /**
   * 规则集版本（可选，与 bench_world 对齐）
   */
  ruleset_version?: string;
  /**
   * 溶液体积 mL（010：蒸发/溶解后由求解侧结算回传，供液面与天平读数）
   */
  volume_mL?: number;
  /**
   * 溶液质量 g（= 求解密度 × 体积；010 天平读数用，非写死 1.0 g/mL）
   */
  mass_g?: number;
  /**
   * 本次求解所用活度模型：I≤0.5 走 Davies(minteq)，I>0.5 切 Pitzer（D-003-06）
   */
  activity_model?: "davies" | "pitzer";
  /**
   * 容器内未溶固体（010）：只参与质量/体积/堆积形态，不参与平衡求解；溶解量由溶解度曲线与传质速率决定
   */
  solids?: {
    compound_id: string;
    mass_g: number;
    /**
     * Sauter 粒径 mm（比表面积来源；缺省取事实层值）
     */
    d32_mm?: number;
    /**
     * 固相来源（016）：reagent=投料粉末；crystal=从溶液长出来的晶体。过滤/收率/洗涤按来源分账。
     */
    origin?: "reagent" | "crystal";
    /**
     * 晶粒中位粒径 mm（origin=crystal 时由生长模型给出）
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
   * 顶空表压 kPa（011：密闭容器加热/产气；负值为倒吸负压）
   */
  pressure_gauge_kPa?: number;
  /**
   * 本 tick 的泄压事件（塞飞/炸裂，011）
   */
  relief_event?: "none" | "stopper_ejected" | "burst";
  /**
   * 顶空气体摩尔账（011）
   */
  gas?: {
    air?: number;
    co2?: number;
    h2?: number;
  };
  /**
   * 干烧损伤累积 0–1（011）
   */
  damage?: number;
}
