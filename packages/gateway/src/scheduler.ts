/**
 * scheduler.ts — 自适应求解调度器（spec-009，009 玩法核心）
 *
 * 职责（01 §四）：事件唤醒（非轮询）→ 关注度评分 → 帧预算队列 → 稳态缓存 → 定向推送。
 * 设计遵循调研结论「消息到达与渲染解耦」：submit 只入队不处理；tick 由帧循环驱动、
 * 在预算内批量求解；结果经注入的 pushFn 推送，表现层按自身 rAF 节奏插值。
 *
 * 依赖注入、可独立替换（验收标准 4）：solveFn / pushFn / nowFn / hashFn 全部注入，
 * 调度器不 import gateway 或 solver 细节；新增化学体系无需改本模块。
 *
 * 诚实计算：本模块只决策「何时算、算谁、算不算缓存」，绝不生成/加工任何化学数值——
 * 数值全部来自注入的 solveFn（真实求解引擎），缓存键只做免算复用。
 */
import { createHash } from "node:crypto";

/** 一次待求解事件（状态变化唤醒）。 */
export interface ScheduleEvent {
  containerId: string;
  /** 变更原因：操作 / 加热 tick / 焦点切换 */
  reason: "operation" | "thermal" | "focus";
  /** 求解输入（不透明载荷，原样交给 solveFn） */
  payload: unknown;
  timestampMs: number;
}

/** 容器关注度信号（由前端上报 / gateway 状态维护）。 */
export interface AttentionSignals {
  inView?: boolean;        // 视野内
  recentlyOperated?: boolean; // 刚被操作
  hasPhenomenon?: boolean; // 有可见现象
  focused?: boolean;       // 用户聚焦
}

/** 求解结果（不透明，调度器不加工数值）。 */
export interface SolveResult {
  containerId: string;
  result: unknown;
  solveLatencyMs: number;
}

export interface SchedulerDeps {
  /** 真实求解函数（注入；返回 undefined 表示稳态命中缓存由调度器处理） */
  solveFn: (event: ScheduleEvent) => Promise<SolveResult>;
  /** 定向推送函数（注入；按 containerId 推送） */
  pushFn: (containerId: string, payload: unknown) => void;
  /** 当前时间（注入，便于单测确定性） */
  nowFn?: () => number;
}

/** 关注度权重（视野内 + 刚被操作 + 有可见现象 + 用户聚焦）。 */
const WEIGHTS = { inView: 1, recentlyOperated: 4, hasPhenomenon: 3, focused: 6 } as const;

export function attentionScore(s: AttentionSignals): number {
  return (s.inView ? WEIGHTS.inView : 0)
    + (s.recentlyOperated ? WEIGHTS.recentlyOperated : 0)
    + (s.hasPhenomenon ? WEIGHTS.hasPhenomenon : 0)
    + (s.focused ? WEIGHTS.focused : 0);
}

/** 稳态内容寻址键：容器 + 输入 canonical + 求解状态。相同键命中缓存即免算。 */
export function contentAddressKey(containerId: string, payload: unknown): string {
  const canonical = JSON.stringify(payload, Object.keys(payload as object ?? {}).sort());
  return createHash("sha256").update(`${containerId}|${canonical}`).digest("hex").slice(0, 24);
}

interface CacheEntry {
  key: string;
  result: SolveResult;
  createdAtMs: number;
}

export class Scheduler {
  private queue: ScheduleEvent[] = [];
  private attention = new Map<string, AttentionSignals>();
  private cache = new Map<string, CacheEntry>();
  private lastSolved = new Map<string, string>(); // containerId → 上次求解的键（状态变化即失效）
  private solving = false;
  private readonly deps: SchedulerDeps;
  private readonly now: () => number;

  /** 统计（供门禁/面板可观测）。 */
  stats = { submitted: 0, solved: 0, cacheHits: 0, dropped: 0, lastTickMs: 0 };

  constructor(deps: SchedulerDeps) {
    this.deps = deps;
    this.now = deps.nowFn ?? (() => Date.now());
  }

  /** 事件唤醒入口：只入队、不求解（与渲染解耦）。 */
  submit(event: ScheduleEvent): void {
    this.queue.push(event);
    // 关注度信号：操作/加热/焦点事件更新对应容器信号（刚被操作/有现象）
    const cur = this.attention.get(event.containerId) ?? {};
    if (event.reason === "operation") cur.recentlyOperated = true;
    if (event.reason === "thermal") cur.hasPhenomenon = true;
    this.attention.set(event.containerId, cur);
    this.stats.submitted += 1;
  }

  /** 更新关注度信号（前端上报：视野/焦点/现象）。 */
  setAttention(containerId: string, signals: AttentionSignals): void {
    this.attention.set(containerId, { ...this.attention.get(containerId), ...signals });
  }

  /** 标记容器已无操作/现象（操作热度衰减，供降频）。 */
  decayAttention(containerId: string): void {
    const cur = this.attention.get(containerId);
    if (!cur) return;
    cur.recentlyOperated = false;
    cur.hasPhenomenon = false;
    this.attention.set(containerId, cur);
  }

  /** 稳态缓存命中判定：输入键与上次求解键相同即免算。 */
  isSteady(containerId: string, payload: unknown): boolean {
    return this.lastSolved.get(containerId) === contentAddressKey(containerId, payload);
  }

  /** 一帧调度：按关注度排序、帧预算内出队批量求解、稳态命中免算、定向推送。
   *  返回本帧求解数（供验证帧预算与降频）。 */
  async tick(frameBudgetMs = 16.7): Promise<number> {
    if (this.solving || this.queue.length === 0) return 0;
    this.solving = true;
    const started = this.now();
    let solved = 0;

    // 按关注度降序、同分按入队顺序（稳定排序）
    const scored = this.queue.map((e, i) => ({
      e, i, score: attentionScore(this.attention.get(e.containerId) ?? {}),
    }));
    scored.sort((a, b) => b.score - a.score || a.i - b.i);
    this.queue = [];

    try {
      for (const { e } of scored) {
        // 帧预算耗尽：剩余事件回队（下一帧处理），实现动态配额而非丢弃
        if (this.now() - started >= frameBudgetMs) {
          this.queue.push(e);
          continue;
        }
        const key = contentAddressKey(e.containerId, e.payload);
        // 稳态命中：输入未变且已求解 → 免算（缓存复用实证）
        if (this.isSteady(e.containerId, e.payload) && this.cache.has(key)) {
          const hit = this.cache.get(key)!;
          this.deps.pushFn(e.containerId, hit.result.result);
          this.stats.cacheHits += 1;
          continue;
        }
        const result = await this.deps.solveFn(e);
        this.cache.set(key, { key, result, createdAtMs: this.now() });
        this.lastSolved.set(e.containerId, key);
        this.deps.pushFn(e.containerId, result.result);
        this.stats.solved += 1;
        solved += 1;
      }
    } finally {
      this.solving = false;
      this.stats.lastTickMs = this.now() - started;
    }
    return solved;
  }

  /** 待处理队列长度（可观测）。 */
  get pending(): number { return this.queue.length; }

  /** 取回某容器最近一次求解结果（供同步返回；稳态命中亦返回同一载荷）。 */
  getCachedResult(containerId: string): SolveResult | undefined {
    let latest: CacheEntry | undefined;
    for (const entry of this.cache.values()) {
      if (entry.result.containerId === containerId
          && (!latest || entry.createdAtMs >= latest.createdAtMs)) latest = entry;
    }
    return latest?.result;
  }
}
