import Fastify from "fastify";
import websocket from "@fastify/websocket";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  PHENOMENON_SCHEMA_VERSION,
  SOLUTION_SPECIATION_SCHEMA_VERSION,
  BENCH_WORLD_SCHEMA_VERSION,
  OPERATION_EVENT_SCHEMA_VERSION,
  CONTAINER_STATE_SCHEMA_VERSION,
  BENCH_SNAPSHOT_SCHEMA_VERSION,
} from "@st/protocol";
import type { SolutionSpeciation, PhenomenonDirective } from "@st/protocol";
import { Scheduler, type ScheduleEvent, type SolveResult, type AttentionSignals } from "./scheduler.js";

const PORT = Number(process.env.PORT ?? 3001);
const HOST = process.env.HOST ?? "0.0.0.0";
const SERVICE_VERSION = process.env.SERVICE_VERSION ?? "0.1.0";
// 求解 worker 的本地 HTTP 端点；容器编排里指向 solver-worker:8765。
// web-ui 只访问 gateway，绝不直连求解库（01 第六节依赖规则）。
const SOLVER_URL = process.env.SOLVER_URL ?? "http://127.0.0.1:8765";
const startedAt = Date.now();

const app = Fastify({ logger: true });

await app.register(websocket);

/**
 * 台面目录（008）：试剂架 / 器材架从物化 ruleset 派生，web-ui 不再硬编码药品表。
 * 路径由 ST_REPO_ROOT 指定（容器内为 /app），本地默认上溯仓库根。规则集只读、
 * 构建期物化，gateway 启动时加载一次；版本随 ruleset_version 暴露供前端对齐。
 */

const REPO_ROOT = process.env.ST_REPO_ROOT
  ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
interface BenchCatalog {
  ruleset_version: string;
  reagents: unknown[];
  solids: unknown[];
  /** 沉淀产物参数（014）：熟化的界面能、光敏色。前端据此陈化与变色，不重算化学。 */
  precipitates: unknown[];
  apparatus: unknown[];
  /** 活泼金属等「计量终态」规则：前端据此消费金属、放热、产气并触发定性现象 */
  endpoints: unknown[];
  /** 全化合物摩尔质量/密度（产物换算体积份额用） */
  compound_physics: Record<string, unknown>;
  /** 物理层常数卡（019 通用热浴/干燥/分解：前端只消费签核值，不另存一份） */
  physics_constants: Record<string, unknown>;
  /** 019 热分解规则（compound_id → thermal_decomposition，来自事实层签核卡） */
  decomposition_rules: Record<string, unknown>;
}
let benchCatalogCache: BenchCatalog | null = null;

/**
 * 二元相图（016 返修）：卡上 `melting.phase_diagram` 只是一句**引用**
 * （`phase-diagrams/naoac-water.json`），前端要插值就得拿到液相线本身。
 * 启动时把整个目录读进内存（文件少、几 KB），按下发对象随 solid 一起给。
 * 缺文件不阻断启动——门禁 `validate:content` 会抓「引用了不存在的相图」。
 */
function loadPhaseDiagrams(): Record<string, unknown> {
  const dir = path.join(REPO_ROOT, "content/phase-diagrams");
  const out: Record<string, unknown> = {};
  let files: string[] = [];
  try { files = readdirSync(dir).filter((f) => f.endsWith(".json")); } catch { return out; }
  for (const f of files) {
    try {
      out[f] = JSON.parse(readFileSync(path.join(dir, f), "utf8"));
    } catch {
      // 单个坏文件不能拖垮整个台面目录；坏在哪由内容门禁报告
    }
  }
  return out;
}

/**
 * 台面目录：瓶装液体试剂（reagent_solution）+ 固体试剂（phase=solid）+ 器材。
 *
 * 固体走独立列表：它没有「瓶装浓度」，玩家取到的是**干燥固体**，浓度由称量与溶解产生。
 * 把固体的物性（堆密度/晶密度/粒径/扩散系数/溶解度曲线）一并下发，前端才能算出
 * 「舀多少、溶多快、什么时候饱和」——前端不硬编码任何化学数值。
 */
function loadBenchCatalog(): BenchCatalog {
  if (benchCatalogCache) return benchCatalogCache;
  const ruleset = JSON.parse(readFileSync(path.join(REPO_ROOT, "content/materialized/ruleset.json"), "utf8")) as {
    ruleset_version?: string;
    compounds?: Array<Record<string, unknown>>;
    apparatus?: unknown[];
    reaction_rules?: Array<Record<string, unknown>>;
    physics_constants?: unknown[];
  };
  const compounds = ruleset.compounds ?? [];
  const phaseDiagrams = loadPhaseDiagrams();
  const reagents = compounds
    .filter((c) => c.reagent_solution && typeof c.reagent_solution === "object")
    .map((c) => {
      const rs = c.reagent_solution as Record<string, unknown>;
      const names = c.names as { zh?: string; en?: string } | undefined;
      const safety = (c.safety ?? {}) as { hazard_notes?: string };
      return {
        compound_id: c.compound_id,
        label: names?.zh ?? String(c.compound_id),
        // 英文名 / CAS 用于「柜」的六字段检索（04 §3.7）：事实层有就下发，没有就 null，
        // 前端不另存一份检索表（避免同一物质两套名字）。
        label_en: names?.en ?? null,
        cas: (c.cas_number as string | undefined) ?? null,
        formula: c.formula,
        concentration_mol_L: rs.concentration_mol_L,
        hazard: rs.hazard ?? false,
        hazard_notes: safety.hazard_notes ?? null,
        solvent: rs.solvent ?? false,
        // 018 返修 N5：类别来自事实层签核字段，前端不再按 compound_id 字符串猜测
        category: (rs.category as string | undefined) ?? null,
        applicability: rs.applicability ?? null,
        solution_color: (c.presentation as { solution_color?: string } | undefined)?.solution_color ?? null,
      };
    });

  const solids = compounds
    .filter((c) => {
      const props = c.properties as Record<string, unknown> | undefined;
      // 沉淀产物（014）：phase=solid 但 precipitate=true，是平衡解出来的固相，
      // 不是玩家能从试剂架舀取的干燥试剂——把它列进固体栏会让「氯化银」凭空出现在柜子里。
      // 例外由事实层显式签核 solid_reagent（如碳酸钙既是沉淀相，也是常备煅烧固体试剂）。
      return c.playable === true && props?.phase === "solid"
        && (props?.precipitate !== true || c.solid_reagent === true);
    })
    .map((c) => {
      const p = c.properties as Record<string, unknown>;
      const presentation = (c.presentation ?? {}) as { solid_color?: string; crystal_habit?: string };
      const ghs = ((c.safety ?? {}) as { ghs_codes?: string[] }).ghs_codes ?? [];
      return {
        compound_id: c.compound_id,
        label: (c.names as { zh?: string } | undefined)?.zh ?? String(c.compound_id),
        label_en: (c.names as { en?: string } | undefined)?.en ?? null,
        cas: (c.cas_number as string | undefined) ?? null,
        formula: c.formula,
        color: presentation.solid_color ?? "#f2f2f2",
        molar_mass_g_mol: p.molar_mass_g_mol,
        bulk_density_g_ml: p.bulk_density_g_ml,
        crystal_density_g_ml: p.crystal_density_g_ml,
        d32_mm: p.d32_mm,
        diffusivity_m2_s: p.diffusivity_m2_s,
        angle_of_repose_deg: p.angle_of_repose_deg,
        solubility_curve: p.solubility_curve ?? [],
        // 016：结晶计量与成核参数随卡下发，前端不另存一份
        hydrate_waters: p.hydrate_waters ?? 0,
        solubility_basis: p.solubility_basis ?? "anhydrous_per_100g_water",
        melting: p.melting ?? null,
        nucleation: p.nucleation ?? null,
        // 016：相图按卡上的引用解析成对象下发（引擎只插值，不写物质特判）
        phase_diagram: (() => {
          const ref = (p.melting as { phase_diagram?: string } | undefined)?.phase_diagram;
          if (typeof ref !== "string") return null;
          return phaseDiagrams[path.basename(ref)] ?? null;
        })(),
        habit: presentation.crystal_habit ?? "powder",
        hazard: ghs.length > 0,
      };
    });

  /**
   * 计量终态规则（011）：活泼金属与水这类「不可逆快速反应」没有平衡可解，
   * 由 endpoint 规则给精确计量 + 定性现象。前端只消费，不改数：
   * 金属消耗、产物摩尔、放热与气体全部来自卡上的 endpoint / thermo。
   */
  const endpoints = (ruleset.reaction_rules ?? [])
    .filter((r) => r.system === "active_metal" && r.endpoint)
    .map((r) => ({
      rule_id: r.rule_id,
      system: r.system,
      reaction: r.reaction,
      endpoint: r.endpoint,
      thermo: r.thermo,
      effects: r.effects,
      source: r.source,
      confidence: r.confidence,
    }));

  /**
   * 物质物性小表：活度终态反应要把「产物摩尔」换算成体积份额/放热，
   * 需要所有化合物（不止固体试剂）的摩尔质量与密度。前端不另存一份。
   */
  const compound_physics: Record<string, unknown> = {};
  for (const c of compounds) {
    const p = (c.properties ?? {}) as Record<string, unknown>;
    if (p.molar_mass_g_mol == null) continue;
    compound_physics[String(c.compound_id)] = {
      molar_mass_g_mol: p.molar_mass_g_mol,
      density_g_ml: p.density_g_ml ?? null,
      crystal_density_g_ml: p.crystal_density_g_ml ?? null,
      phase: p.phase ?? null,
      // 018：液- liquid 物性（选液上层先出 + 界面物理），前端按物质卡派生相序、不写死物质对
      refractive_index: p.refractive_index ?? null,
      surface_tension_mN_m: p.surface_tension_mN_m ?? null,
      viscosity_mPa_s: p.viscosity_mPa_s ?? null,
      immiscible_with: p.immiscible_with ?? null,
    };
  }

  // 沉淀产物（014）：只下发表现层与陈化需要的参数。它们不进器材柜、不参与取样，
  // 但熟化（界面能）与光敏（AgCl 变灰紫）必须在客户端连续演化——求解器是事件驱动的，
  // 没有事件就没有"时间"，把这些交给每 250 ms 的前端时钟才符合物理。
  const precipitates = compounds
    .filter((c) => {
      const p = (c.properties ?? {}) as Record<string, unknown>;
      return c.playable === true && p.phase === "solid" && p.precipitate === true;
    })
    .map((c) => {
      const p = (c.properties ?? {}) as Record<string, unknown>;
      const presentation = (c.presentation ?? {}) as { solid_color?: string };
      return {
        compound_id: c.compound_id,
        label: (c.names as { zh?: string } | undefined)?.zh ?? String(c.compound_id),
        color: presentation.solid_color ?? "#f2f2f2",
        d50_mm: p.d50_mm ?? 0,
        density_g_ml: p.crystal_density_g_ml ?? 0,
        molar_mass_g_mol: p.molar_mass_g_mol ?? 0,
        solubility_curve: p.solubility_curve ?? [],
        log_k: p.log_k ?? null,
        aging: p.aging ?? null,
        photochromic: p.photochromic ?? null,
        metastable: (p.polymorph as { role?: string } | undefined)?.role === "metastable",
      };
    });

  benchCatalogCache = {
    ruleset_version: String(ruleset.ruleset_version ?? "unknown"),
    reagents,
    solids,
    precipitates,
    apparatus: ruleset.apparatus ?? [],
    endpoints,
    compound_physics,
    decomposition_rules: Object.fromEntries(
      compounds.filter((c) => c.thermal_decomposition)
        .map((c) => [String(c.compound_id), c.thermal_decomposition]),
    ),
    physics_constants: Object.fromEntries(
      ((ruleset.physics_constants ?? []) as { constants_id: string; constants: Record<string, unknown> }[])
        .map((card) => [card.constants_id, card.constants]),
    ),
  };
  return benchCatalogCache;
}

app.get("/api/v1/bench/catalog", async (_request, reply) => {
  reply.header("x-protocol", BENCH_WORLD_SCHEMA_VERSION);
  return reply.send(loadBenchCatalog());
});

/**
 * 焰色：元素 → rgb。计算在求解侧（与溶液色同一份 CIE 管线），gateway 只代理。
 * 求解侧不可达时返回空表——前端据此不点焰，而不是回退到「词 → hex」的本地表。
 */
app.get("/api/v1/optics/flame-colors", async (_request, reply) => {
  try {
    const res = await fetch(`${SOLVER_URL}/optics/flame-colors`, {
      // 018 P2-5：冷机首次 import colour-science 可 >3 s；求解侧已后台预热，
      // 这里放宽到 15 s 兜住预热尚未完成的首次请求，避免误报 503 阻塞采集。
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`solver ${res.status}`);
    return reply.send(await res.json());
  } catch (err) {
    app.log.warn({ err }, "flame-colors: solver unavailable");
    return reply.code(503).send({ elements: {}, error: "solver unavailable" });
  }
});

/** 本地求解端点代理：gateway 是唯一对外入口，求解细节不暴露给表现层。 */
async function callSolver<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${SOLVER_URL}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    // 带出求解器的错误正文：thermal 在并发 tick 下偶发 500，只报状态码无法定位
    const detail = await res.text().catch(() => "");
    throw new Error(`solver ${path} responded ${res.status}${detail ? `: ${detail.slice(0, 300)}` : ""}`);
  }
  return (await res.json()) as T;
}

/**
 * solver 版本探针：/api/v1/health 的报告项。缓存 5 s，避免健康检查频繁打穿到 solver。
 * 版本是「求解链是否漂移」的唯一外部凭据，故必须真去问 solver，不能在本进程里假装。
 */
let solverVersionCache: { value: string; at: number } = { value: "unknown", at: 0 };
/**
 * 热力学库版本探针（014）：`db_ver` 必须进求解缓存键，否则改了 overlay 仍命中旧缓存，
 * 表现为「卡改了、结果不变」。5 秒缓存，避免每个求解 tick 都多打一次 solver。
 */
let dbVerCache: { value: string; at: number } = { value: "unknown", at: 0 };
async function probeDbVer(): Promise<string> {
  if (Date.now() - dbVerCache.at < 5000 && dbVerCache.value !== "unknown") return dbVerCache.value;
  try {
    const res = await fetch(`${SOLVER_URL}/health`);
    if (res.ok) {
      const body = (await res.json()) as { database?: { db_ver?: string } };
      dbVerCache = { value: body.database?.db_ver ?? "unknown", at: Date.now() };
    }
  } catch {
    // solver 不可达时保持旧值：求解本身会先失败，缓存键不是第一现场
  }
  return dbVerCache.value;
}
async function probeSolverVersion(): Promise<string> {
  if (Date.now() - solverVersionCache.at < 5000) return solverVersionCache.value;
  try {
    const res = await fetch(`${SOLVER_URL}/health`);
    if (res.ok) {
      const body = (await res.json()) as { version?: string };
      solverVersionCache = { value: body.version ?? "unknown", at: Date.now() };
    }
  } catch {
    // solver 未起时不改变缓存：健康检查本身照常返回 gateway 侧状态
  }
  return solverVersionCache.value;
}

// 健康检查：前端壳页与 Compose healthcheck 共用。返回体保持最小、稳定。
app.get("/api/v1/health", async () => ({
  status: "ok" as const,
  service: "gateway",
  version: SERVICE_VERSION,
  solver_version: await probeSolverVersion(),
  protocol: PHENOMENON_SCHEMA_VERSION,
  uptime_ms: Date.now() - startedAt,
}));

// 物种读取接口：返回体即 st.solution_speciation.v1，不包裹、不加工数值。
app.post("/api/v1/speciation", async (request, reply) => {
  try {
    const body = request.body as Record<string, unknown> | null;
    if (!body || !Array.isArray(body.substances)) {
      return reply.code(400).send({ error: "expected { container_id?, substances: [...] }" });
    }
    const spec = await callSolver<SolutionSpeciation>("/solve", body);
    reply.header("x-protocol", SOLUTION_SPECIATION_SCHEMA_VERSION);
    return reply.send(spec);
  } catch (err) {
    request.log.error(err);
    return reply.code(502).send({ error: "solver unavailable" });
  }
});

// 错误操作后果（浓硫酸稀释）：代理 solver 热结果 + 派生现象指令（spec-005 飞溅链路）。
// 返回体含 heat 字段（ΔT / splash_risk）与 directives（splash / temperature_change）。
// web-ui 只认指令 ID 与物理量，求解细节不外泄。
function broadcastPhenomena(directives: PhenomenonDirective[]): void {
  const payload = JSON.stringify({ type: "phenomenon", directives });
  for (const sub of phenomenonSubscribers) {
    try { sub.send(payload); } catch { /* 断连订阅者由 close 事件清理 */ }
  }
}

app.post("/api/v1/heat", async (request, reply) => {
  try {
    const body = request.body as Record<string, unknown> | null;
    if (!body || !Array.isArray(body.substances)) {
      return reply.code(400).send({ error: "expected { container_id?, addition_order?, substances: [...] }" });
    }
    const heat = await callSolver<Record<string, unknown> & { directives: PhenomenonDirective[] }>(
      "/solve/heat", body);
    reply.header("x-protocol", PHENOMENON_SCHEMA_VERSION);
    if (heat.directives?.length) broadcastPhenomena(heat.directives);
    return reply.send(heat);
  } catch (err) {
    request.log.error(err);
    return reply.code(502).send({ error: "solver unavailable" });
  }
});

// 操作原语事件上报（008）：st.operation_event.v1 经 gateway 校验形状后计入会话计数。
// 台面是持续沙盘、不存「实验」；事件用于可观测性（计数回显）与范式证据，不入库留存。
let operationEventCount = 0;
app.post("/api/v1/bench/operation", async (request, reply) => {
  const body = request.body as Record<string, unknown> | null;
  if (!body || typeof body.event_id !== "string" || typeof body.op_type !== "string"
      || typeof body.timestamp_ms !== "number") {
    return reply.code(400).send({ error: "expected st.operation_event.v1 core fields" });
  }
  operationEventCount += 1;
  reply.header("x-protocol", OPERATION_EVENT_SCHEMA_VERSION);
  return reply.send({ accepted: true, count: operationEventCount });
});

// 现象成因溯源：返回 st.phenomenon.v1 指令列表（只供面板展示 trigger，不渲染）。
app.post("/api/v1/speciation/phenomena", async (request, reply) => {
  try {
    const directives = await callSolver<PhenomenonDirective[]>(
      "/solve/phenomena",
      request.body ?? {},
    );
    reply.header("x-protocol", PHENOMENON_SCHEMA_VERSION);
    return reply.send(directives);
  } catch (err) {
    request.log.error(err);
    return reply.code(502).send({ error: "solver unavailable" });
  }
});

// 台面快照（spec-010）：取代 spec-006 的实验报告。
// 与报告的差别不只是改名——报告记「一次实验的过程叙事」，快照只记「此刻台面是什么」。
// gateway 只转发给 solver 做汇编投影（补 snapshot_id / source_refs），不重算任何化学量。
app.post("/api/v1/bench/snapshot", async (request, reply) => {
  try {
    const body = request.body as Record<string, unknown> | null;
    if (!body || !Array.isArray(body.containers)) {
      return reply.code(400).send({ error: "expected { containers: [...] }" });
    }
    const built = await callSolver<Record<string, unknown>>("/solve/bench-snapshot", body);
    reply.header("x-protocol", BENCH_SNAPSHOT_SCHEMA_VERSION);
    return reply.send(built);
  } catch (err) {
    request.log.error(err);
    return reply.code(502).send({ error: "solver unavailable" });
  }
});

// WS 握手：echo（兼容）+ phenomenon 频道（兼容旧）+ container_state 按 container_id 定向订阅（008）。
// container_state 替换旧 phenomenon 全局广播：订阅者的 key 为 container_id，只收本容器的状态。
type WsSocket = { send: (data: string) => void };
const phenomenonSubscribers = new Set<WsSocket>();
/** container_id → 订阅该容器的 socket 集合。定向推送，多容器现象不串扰。 */
const containerSubscribers = new Map<string, Set<WsSocket>>();

/** 定向推送 container_state：只发给订阅该 container_id 的客户端。 */
function pushContainerState(containerId: string, payload: unknown): number {
  const subs = containerSubscribers.get(containerId);
  if (!subs || subs.size === 0) return 0;
  const data = JSON.stringify(payload);
  let sent = 0;
  for (const sub of subs) {
    try { sub.send(data); sent += 1; } catch { /* 断连由 close 清理 */ }
  }
  return sent;
}

/**
 * 容器状态求解（真实求解引擎，调度器通过 solveFn 注入调用）。
 * 本函数只做「取数 + 组装载荷」，不生成任何化学数值（诚实计算）。
 */
async function solveContainerState(input: {
  containerId: string; substances: unknown[]; addition_order?: string;
  /** 容器里已有的固相（相名 + mol）：不回传 → 求解器每次都把全部元素重新析出，
   *  已沉淀的量会被重复扣体积、再溶解也无从发生（014 的守恒硬约束）。 */
  present_phases?: Array<{ phase_name: string; mol: number; age_s?: number }>;
  /** 015：溶液体色的光程 = 当前液层高度 mm。前端按容器几何算好传来，
   *  求解侧只做 Beer–Lambert，不猜容器形状。 */
  path_mm?: number;
  /** 018：搅拌输入（ω/棒半径/浸入/体积），供求解侧派生乳化带厚度与静置恢复时间。 */
  stir?: unknown;
}): Promise<SolveResult> {
  const started = Date.now();
  const payload = {
    container_id: input.containerId,
    substances: input.substances,
    addition_order: input.addition_order ?? "acid_into_water",
    present_phases: input.present_phases ?? [],
    ...(typeof input.path_mm === "number" && Number.isFinite(input.path_mm)
      ? { path_mm: input.path_mm } : {}),
    // 018：搅拌输入（ω/棒半径/浸入/体积）随请求走，供乳化带物理派生；无搅拌则清晰界面
    ...(input.stir && typeof input.stir === "object" ? { stir: input.stir } : {}),
  };
  const [spec, directives] = await Promise.all([
    callSolver<Record<string, unknown>>("/solve", payload),
    callSolver<unknown[]>("/solve/phenomena", payload),
  ]);
  return {
    containerId: input.containerId,
    solveLatencyMs: Date.now() - started,
    result: {
      schema_version: CONTAINER_STATE_SCHEMA_VERSION,
      container_id: input.containerId,
      speciation: spec,
      directives,
      solve_latency_ms: Date.now() - started,
      solver_version: String((spec as Record<string, unknown>).solver_version ?? "unknown"),
      ruleset_version: String((spec as Record<string, unknown>).ruleset_version ?? ""),
    },
  };
}

/** 自适应调度器（009）：事件唤醒 → 关注度评分 → 帧预算队列 → 稳态缓存 → 定向推送。 */
const scheduler = new Scheduler({
  solveFn: async (event) => {
    const p = event.payload as {
      kind?: "speciation" | "thermal"; container_id: string; substances: unknown[];
      addition_order?: string; present_phases?: Array<{ phase_name: string; mol: number; age_s?: number }>;
      path_mm?: number;
      stir?: unknown;
    };
    if (p.kind === "thermal") {
      // 加热 tick：调 solver 热演化端点（温度入求解 + 沸腾蒸发），组装 container_state 载荷
      const started = Date.now();
      const settled = await callSolver<Record<string, unknown>>("/solve/thermal", p);
      return {
        containerId: p.container_id,
        solveLatencyMs: Date.now() - started,
        result: {
          schema_version: CONTAINER_STATE_SCHEMA_VERSION,
          ...settled,
          solve_latency_ms: Date.now() - started,
        },
      };
    }
    return solveContainerState({
      containerId: p.container_id, substances: p.substances,
      addition_order: p.addition_order, present_phases: p.present_phases,
      path_mm: p.path_mm, stir: p.stir,
    });
  },
  pushFn: (containerId, payload) => { pushContainerState(containerId, { type: "container_state", ...(payload as object) }); },
  dbVerFn: () => probeDbVer(),
});

/** 倾倒结算：经调度器入队+帧预算求解，定向推送 + 同步返回（前端契约不变）。 */
app.post("/api/v1/bench/container-state", async (request, reply) => {
  try {
    const body = request.body as Record<string, unknown> | null;
    if (!body || typeof body.container_id !== "string" || !Array.isArray(body.substances)) {
      return reply.code(400).send({ error: "expected { container_id, substances: [...] }" });
    }
    const containerId = body.container_id;
    // HTTP 路径按内容键精确复用，不参与排队/帧预算（否则可能拿回上一次的其他载荷）
    const state = await scheduler.resolve({
      containerId, reason: "operation", timestampMs: Date.now(),
      payload: {
        container_id: containerId,
        substances: body.substances,
        addition_order: body.addition_order ?? "acid_into_water",
        present_phases: Array.isArray(body.present_phases) ? body.present_phases : [],
        // 015：光程随请求走，缺省则不产生溶液体色指令（不猜容器形状）
        ...(typeof body.path_mm === "number" && Number.isFinite(body.path_mm)
          ? { path_mm: body.path_mm } : {}),
        ...(body.stir && typeof body.stir === "object" ? { stir: body.stir } : {}),
      },
    });
    reply.header("x-protocol", CONTAINER_STATE_SCHEMA_VERSION);
    reply.header("x-scheduler-cache-hits", String(scheduler.stats.cacheHits));
    return reply.send(state.result);
  } catch (err) {
    request.log.error(err);
    return reply.code(502).send({ error: "solver unavailable" });
  }
});

/**
 * 加热 tick（009）：经调度器入队求解热演化（牛顿冷却/沸点/蒸发/温度入求解）。
 * dt_s 来自真实帧间隔；前端持续加热时按帧节奏调用，熄火/移开即停。
 */
app.post("/api/v1/bench/thermal", async (request, reply) => {
  try {
    const body = request.body as Record<string, unknown> | null;
    if (!body || typeof body.container_id !== "string" || !Array.isArray(body.substances)) {
      return reply.code(400).send({ error: "expected { container_id, substances, power_W, dt_s, ... }" });
    }
    const containerId = body.container_id;
    const state = await scheduler.resolve({
      containerId, reason: "thermal", timestampMs: Date.now(),
      payload: { kind: "thermal", ...body },
    });
    reply.header("x-protocol", CONTAINER_STATE_SCHEMA_VERSION);
    return reply.send(state.result);
  } catch (err) {
    request.log.error(err);
    return reply.code(502).send({ error: "solver unavailable" });
  }
});

/**
 * 气相平衡（spec-011）：顶空 CO₂ 分压与气相摩尔。不排队——它是一次独立的
 * 物理平衡计算，与容器状态的调度频率无关；前端在产气/密封变化时调用。
 */
app.post("/api/v1/bench/gas", async (request, reply) => {
  try {
    const body = request.body as Record<string, unknown> | null;
    if (!body || !Array.isArray(body.substances)) {
      return reply.code(400).send({ error: "expected { substances, headspace_mL }" });
    }
    const result = await callSolver<Record<string, unknown>>("/solve/gas", body);
    return reply.send(result);
  } catch (err) {
    request.log.error(err);
    return reply.code(502).send({ error: "solver unavailable" });
  }
});

/** 关注度上报（前端视野/焦点/现象信号 → 调度器优先级）。 */
app.post("/api/v1/bench/attention", async (request, reply) => {
  const body = request.body as { container_id?: string; signals?: AttentionSignals } | null;
  if (!body || typeof body.container_id !== "string" || !body.signals) {
    return reply.code(400).send({ error: "expected { container_id, signals }" });
  }
  scheduler.setAttention(body.container_id, body.signals);
  return reply.send({ accepted: true });
});

/** 调度统计（可观测：提交/求解/缓存命中/回队/帧耗时）。 */
app.get("/api/v1/bench/scheduler-stats", async () => ({ ...scheduler.stats, pending: scheduler.pending }));

app.register(async (instance) => {
  instance.get("/ws", { websocket: true }, (socket) => {
    socket.send(
      JSON.stringify({ type: "welcome", protocol: PHENOMENON_SCHEMA_VERSION }),
    );
    socket.on("message", (raw: Buffer) => {
      let msg: { type?: string; channel?: string; container_id?: string };
      try {
        msg = JSON.parse(raw.toString()) as { type?: string; channel?: string; container_id?: string };
      } catch {
        socket.send(JSON.stringify({ type: "echo", payload: raw.toString() }));
        return;
      }
      if (msg.type === "subscribe" && msg.channel === "phenomenon") {
        phenomenonSubscribers.add(socket);
        socket.send(JSON.stringify({
          type: "subscribed", channel: "phenomenon", protocol: PHENOMENON_SCHEMA_VERSION,
        }));
        return;
      }
      if (msg.type === "unsubscribe" && msg.channel === "phenomenon") {
        phenomenonSubscribers.delete(socket);
        socket.send(JSON.stringify({ type: "unsubscribed", channel: "phenomenon" }));
        return;
      }
      // 008：按 container_id 定向订阅容器状态（替换全局广播）
      if (msg.type === "subscribe" && msg.channel === "container_state" && msg.container_id) {
        let set = containerSubscribers.get(msg.container_id);
        if (!set) { set = new Set(); containerSubscribers.set(msg.container_id, set); }
        set.add(socket);
        socket.send(JSON.stringify({
          type: "subscribed", channel: "container_state", container_id: msg.container_id,
          protocol: CONTAINER_STATE_SCHEMA_VERSION,
        }));
        return;
      }
      if (msg.type === "unsubscribe" && msg.channel === "container_state" && msg.container_id) {
        containerSubscribers.get(msg.container_id)?.delete(socket);
        socket.send(JSON.stringify({ type: "unsubscribed", channel: "container_state", container_id: msg.container_id }));
        return;
      }
      socket.send(JSON.stringify({ type: "echo", payload: raw.toString() }));
    });
    socket.on("close", () => {
      phenomenonSubscribers.delete(socket);
      for (const set of containerSubscribers.values()) set.delete(socket);
    });
  });
});

try {
  await app.listen({ port: PORT, host: HOST });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}

// 018 P2-5：启动即向求解侧发一次焰色请求，触发其色度管线预热（失败不阻塞网关）。
void fetch(`${SOLVER_URL}/optics/flame-colors`, { signal: AbortSignal.timeout(15_000) }).catch(() => {});
