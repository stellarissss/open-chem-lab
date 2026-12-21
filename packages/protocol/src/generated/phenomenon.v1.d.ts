// GENERATED from schemas/phenomenon.v1.schema.json — DO NOT EDIT. Run pnpm build:types.

/**
 * st.phenomenon.v1 — 求解层与表现层的解耦协议。服务端只发『现象指令』，WASM 表现层只认指令 ID 与物理量，不认分子、不认求解细节。数值零错红线不作用于本协议（表现层可夸张）。
 */
export interface PhenomenonDirective {
  /**
   * 协议版本常量，解耦双方的唯一握手凭据
   */
  schema_version: "st.phenomenon.v1";
  /**
   * 指令唯一 ID，供幂等与回放去重
   */
  directive_id: string;
  /**
   * 目标容器/器材 ID
   */
  container_id: string;
  /**
   * 现象类别（表现层注册表，新增类别走协议版本升级，不进化学事实层）
   */
  type:
    | "liquid_change"
    | "gas_bubble"
    | "precipitate"
    | "flame"
    | "splash"
    | "color_change"
    | "temperature_change"
    | "crystallization"
    | "smoke"
    | "glow"
    | "phase_separation"
    | "motion"
    | "glass_crack"
    | "leak_bubble"
    | "stopper_eject"
    | "debris"
    | "gas_flow"
    | "filtration";
  /**
   * 相对仿真起点的毫秒时间戳，驱动时间轴对齐
   */
  timestamp_ms: number;
  /**
   * 归一化表现强度（可夸张，非化学量）
   */
  intensity?: number;
  /**
   * 表现持续时长；0 表示瞬时事件
   */
  duration_ms?: number;
  /**
   * 关联物理量快照（仅表现所需，如温度/体积，均为显示值）
   */
  physics?: {
    /**
     * liquid_change 的溶液体色 sRGB（015：由物种吸收谱 × 浓度 × 光程推导后经表现层映射；渲染层只消费这三个数）
     *
     * @minItems 3
     * @maxItems 3
     */
    rgb?: [number, number, number];
    /**
     * 全谱最大吸光度 A_max（物理层量；表现层据此做高吸收压缩，不得回写化学结论）
     */
    absorbance_max?: number;
    /**
     * 本次推导所用光程 = 当前液层高度 mm（与 04 §5.1 同一套体积-高度口径）
     */
    path_mm?: number;
    /**
     * 颜色来源的数据精度层级；mixed = 多个不同层级的物种共同显色
     */
    color_method?: "measured" | "band_model" | "from_color" | "mixed";
    /**
     * 物理层 CIE XYZ（相对亮度，Y=1 为纯水）；保留原值供追溯与断言，渲染层不用
     *
     * @minItems 3
     * @maxItems 3
     */
    xyz?: [number, number, number];
    /**
     * 本次参与显色的物种 id（回答「是哪个物种让它变蓝」）
     */
    color_species?: string[];
    /**
     * phase_separation 的液相分层（018，[上→下] 按密度升序）。每层颜色可缺省（无色相靠界面折射可见）；界面张力/折射率由物质卡派生，渲染据此算菲涅尔反射与弯月面。
     */
    layers?: {
      kind: "aqueous" | "organic";
      volume_mL: number;
      density_g_ml: number;
      refractive_index?: number;
      /**
       * 与本层下界面的张力（Antonow |γ_i−γ_{i+1}|）
       */
      interface_gamma_mN_m?: number;
      color?: string;
      [k: string]: unknown;
    }[];
    /**
     * 乳化带界面厚度 mm（018）：搅拌输入功率→Hinze 液滴 d32→Stokes 恢复；静置后按 τ=液柱高/v 衰减，不写死秒数。
     */
    emulsion_mm?: number;
    [k: string]: unknown;
  };
  trigger?: StateTrigger;
}
/**
 * 可观测状态触发器：现象由 solution_speciation 的客观状态派生，手写规则与涌现反应共用同一触发机制
 */
export interface StateTrigger {
  /**
   * 触发所用的可观测量：ph / temperature_K / species_concentration / ionic_strength / indicator_ratio / addition_order 等
   */
  observable:
    | "ph"
    | "temperature_K"
    | "species_concentration"
    | "ionic_strength"
    | "indicator_ratio"
    | "time_ms"
    | "addition_order";
  /**
   * 取数来源：solution_speciation（求解输出）或 apparatus（器材/操作状态，如倾倒顺序）
   */
  source: "solution_speciation" | "apparatus";
  /**
   * observable=species_concentration 时指定的物种 ID
   */
  species_id?: string;
  /**
   * 可选触发条件说明（如跨阈值、区间、单调变化），表现层据此决定 intensity 与时长
   */
  condition?: string;
  /**
   * 状态→强度的派生规则标识（如 henderson_hasselbalch / threshold_cross / delta），表现层按标识实现
   */
  derivation?: string;
}
