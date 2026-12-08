/**
 * scheduler.ts — 自适应求解调度器（spec-009，009 玩法核心）
 *
 * 职责（docs/arch/scheduler.md）：事件唤醒（非轮询）→ 关注度评分 → 帧预算队列 → 稳态缓存 → 定向推送。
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
  /**
   * 热力学库版本（014）：进内容寻址键。基线/overlay 任一变动都换 db_ver，
   * 缓存与证据自动失效——缺这一项，改了 overlay 仍会命中旧解。
   */
  dbVerFn?: () => Promise<string> | string;
}

/** 关注度权重（视野内 + 刚被操作 + 有可见现象 + 用户聚焦）。 */
const WEIGHTS = { inView: 1, recentlyOperated: 4, hasPhenomenon: 3, focused: 6 } as const;

export function attentionScore(s: AttentionSignals): number {
  return (s.inView ? WEIGHTS.inView : 0)
    + (s.recentlyOperated ? WEIGHTS.recentlyOperated : 0)
    + (s.hasPhenomenon ? WEIGHTS.hasPhenomenon : 0)
    + (s.focused ? WEIGHTS.focused : 0);
}

/**
 * 稳定序列化：递归按 key 排序。
 *
 * 不能用 `JSON.stringify(payload, Object.keys(payload).sort())`——replacer 数组形式会
 * 在**每一层**过滤 key，嵌套的 `substances:[{compound_id, concentration_mol_L, volume_L}]`
 * 会被序列化成 `[{}]`，于是「溶剂不同但溶质数量相同」的两个状态算出同一个键，
 * 缓存命中后返回另一份化学结果（错误的答案比慢更糟）。
 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const body = Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`);
  return `{${body.join(",")}}`;
}

/**
 * 稳态内容寻址键：容器 + 输入 canonical + 热力学库版本。
 * `dbVer` 参与哈希（014）：换库即换键，不会拿旧库的解冒充新库的结果。
 */
export function contentAddressKey(containerId: string, payload: unknown, dbVer = ""): string {
  const canonical = stableStringify(payload);
  return createHash("sha256").update(`${containerId}|${canonical}|db:${dbVer}`).digest("hex").slice(0, 24);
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
  private readonly inflight = new Map<string, Promise<SolveResult>>(); // 同键并发去重
  private solving = false;
  /** 最近一次探到的库版本（同步 isSteady 用；resolve/tick 开头刷新） */
  private dbVer = "";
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
    this.noteAttention(event);
    this.stats.submitted += 1;
  }

  /** 关注度信号记账（submit 与同步 resolve 共用）。 */
  private noteAttention(event: ScheduleEvent): void {
    const cur = this.attention.get(event.containerId) ?? {};
    if (event.reason === "operation") cur.recentlyOperated = true;
    if (event.reason === "thermal") cur.hasPhenomenon = true;
    this.attention.set(event.containerId, cur);
  }

  /**
   * 同步求解（HTTP 请求-响应路径专用）：保证返回的载荷**属于本次请求**。
   *
   * 旧实现是 `submit() → tick(16.7) → getCachedResult(containerId)`：
   *  - tick 遇到 `solving` 直接返回 0（并发请求），队列里的事件还没算；
   *  - 帧预算耗尽时事件回队，同样没算；
   *  - getCachedResult 只按 containerId 取「最近一条」，可能是上一次**操作**结算
   *    （container_state，无 temperature_K / volume_mL）。
   * 于是热演化 tick 会拿到「上一次倾倒的求解结果」，前端温度原地不动并因缺字段抛错。
   *
   * 因此这里按**内容键**精确复用：键相同才免算，否则就地求解（同键并发合并）；
   * 排队/帧预算语义只用于后台推送路径，HTTP 不参与排队。
   */
  async resolve(event: ScheduleEvent): Promise<SolveResult> {
    this.noteAttention(event);
    this.stats.submitted += 1;
    await this.refreshDbVer();

    const key = contentAddressKey(event.containerId, event.payload, this.dbVer);
    const cached = this.cache.get(key);
    if (cached) {
      this.stats.cacheHits += 1;
      this.deps.pushFn(event.containerId, cached.result.result);
      return cached.result;
    }
    const running = this.inflight.get(key);
    if (running) return running;

    const task = this.deps.solveFn(event).then((result) => {
      this.cache.set(key, { key, result, createdAtMs: this.now() });
      this.lastSolved.set(event.containerId, key);
      this.stats.solved += 1;
      this.pruneCache();
      this.deps.pushFn(event.containerId, result.result);
      return result;
    }).finally(() => { this.inflight.delete(key); });

    this.inflight.set(key, task);
    return task;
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

  /** 刷新热力学库版本（注入缺失时为空，等价于旧行为）。 */
  private async refreshDbVer(): Promise<void> {
    if (!this.deps.dbVerFn) return;
    try {
      this.dbVer = String(await this.deps.dbVerFn());
    } catch {
      // 探不到就沿用旧值：求解会先暴露 solver 不可达，不让缓存键掩盖第一现场
    }
  }

  /** 稳态缓存命中判定：输入键与上次求解键相同即免算。 */
  isSteady(containerId: string, payload: unknown): boolean {
    return this.lastSolved.get(containerId) === contentAddressKey(containerId, payload, this.dbVer);
  }

  /** 缓存修剪：每容器只留最近若干条，避免加热 tick（每帧一个新键）无限膨胀。 */
  private pruneCache(keepPerContainer = 8): void {
    if (this.cache.size <= 64) return;
    const byContainer = new Map<string, CacheEntry[]>();
    for (const entry of this.cache.values()) {
      const list = byContainer.get(entry.result.containerId) ?? [];
      list.push(entry);
      byContainer.set(entry.result.containerId, list);
    }
    for (const [id, list] of byContainer) {
      if (list.length <= keepPerContainer) continue;
      list.sort((a, b) => a.createdAtMs - b.createdAtMs);
      for (const stale of list.slice(0, list.length - keepPerContainer)) {
        this.cache.delete(stale.key);
        if (this.lastSolved.get(id) === stale.key) this.lastSolved.delete(id);
      }
    }
  }

  /** 一帧调度：按关注度排序、帧预算内出队批量求解、稳态命中免算、定向推送。
   *  返回本帧求解数（供验证帧预算与降频）。 */
  async tick(frameBudgetMs = 16.7): Promise<number> {
    if (this.solving || this.queue.length === 0) return 0;
    this.solving = true;
    await this.refreshDbVer();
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
        const key = contentAddressKey(e.containerId, e.payload, this.dbVer);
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
        this.pruneCache();
        this.deps.pushFn(e.containerId, result.result);
        this.stats.solved += 1;
        solved += 1;      }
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
