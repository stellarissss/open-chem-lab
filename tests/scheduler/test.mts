/**
 * 调度器单测（spec-009 验收标准 1/2）：关注度单调、帧预算回队、稳态缓存命中与失效、事件唤醒。
 * 纯逻辑测试：注入确定性 nowFn / solveFn / pushFn，不依赖 gateway 或 solver 进程。
 *
 * 用法：packages/gateway/node_modules/.bin/tsx tests/scheduler/test.mts
 */
import assert from "node:assert/strict";
import {
  Scheduler, attentionScore, contentAddressKey, stableStringify,
  type ScheduleEvent, type SolveResult,
} from "../../packages/gateway/src/scheduler.ts";

let passed = 0;
const ok = (cond: boolean, msg: string) => { assert.ok(cond, msg); passed++; console.log(`  ok  ${msg}`); };

async function main() {
  // 1. 关注度评分：四项信号按权重累加、单调
  const base = attentionScore({});
  const inview = attentionScore({ inView: true });
  const focus = attentionScore({ focused: true });
  const all = attentionScore({ inView: true, recentlyOperated: true, hasPhenomenon: true, focused: true });
  ok(base === 0, "无信号关注度=0");
  ok(focus > inview && inview > base, "用户聚焦 > 视野内 > 无信号（权重单调）");
  ok(all === 14, `四项信号累加=14（实测 ${all}）`);

  // 2. 内容寻址键：同输入同键、不同输入异键
  const k1 = contentAddressKey("c1", { a: 1, b: 2 });
  const k2 = contentAddressKey("c1", { b: 2, a: 1 });
  const k3 = contentAddressKey("c1", { a: 1, b: 3 });
  ok(k1 === k2, "内容寻址键与键顺序无关（canonical）");
  ok(k1 !== k3, "不同输入不同键");
  ok(contentAddressKey("c2", { a: 1, b: 2 }) !== k1, "不同容器不同键");

  // 3. 事件唤醒 + 稳态缓存命中与失效
  let t = 0;
  let solveCalls = 0;
  const pushed: Array<{ id: string; payload: unknown }> = [];
  const makeDeps = (budgetClock: { t: number }) => ({
    nowFn: () => budgetClock.t,
    solveFn: async (e: ScheduleEvent): Promise<SolveResult> => {
      solveCalls++;
      return { containerId: e.containerId, result: { v: (e.payload as { v: number }).v }, solveLatencyMs: 1 };
    },
    pushFn: (id: string, payload: unknown) => pushed.push({ id, payload }),
  });
  const clock = { t };
  const sched = new Scheduler(makeDeps(clock));
  const ev = (v: number): ScheduleEvent => ({
    containerId: "beaker-1", reason: "operation", payload: { v }, timestampMs: clock.t,
  });

  sched.submit(ev(1));
  ok(sched.pending === 1, "submit 只入队、不立即求解（事件唤醒与处理解耦）");
  await sched.tick(16.7);
  ok(solveCalls === 1, "首次状态变化触发求解");
  ok(sched.stats.solved === 1, "求解计数=1");

  sched.submit(ev(1)); // 相同输入 → 稳态
  await sched.tick(16.7);
  ok(solveCalls === 1, "稳态命中缓存、不重复求解（免算实证）");
  ok(sched.stats.cacheHits === 1, "缓存命中计数=1");
  ok(pushed.length === 2, "稳态命中仍推送缓存结果（表现层拿到状态）");

  sched.submit(ev(2)); // 状态变化 → 失效重算
  await sched.tick(16.7);
  ok(solveCalls === 2, "状态变化后缓存失效、触发重算");
  ok(sched.isSteady("beaker-1", { v: 2 }), "新状态成为稳态");
  ok(!sched.isSteady("beaker-1", { v: 1 }), "旧状态不再是稳态");

  // 4. 关注度排序：聚焦容器优先于未关注容器
  let order: string[] = [];
  const clock2 = { t: 0 };
  const sched2 = new Scheduler({
    nowFn: () => clock2.t,
    solveFn: async (e) => { order.push(e.containerId); return { containerId: e.containerId, result: {}, solveLatencyMs: 0 }; },
    pushFn: () => {},
  });
  sched2.submit({ containerId: "cold", reason: "thermal", payload: {}, timestampMs: 0 });
  sched2.setAttention("hot", { focused: true, inView: true });
  sched2.submit({ containerId: "hot", reason: "operation", payload: {}, timestampMs: 0 });
  await sched2.tick(16.7);
  ok(order[0] === "hot", "高关注度容器优先求解");

  // 5. 帧预算：预算耗尽时剩余事件回队（不丢弃、动态配额）
  let clock3 = { t: 0 };
  let n = 0;
  const sched3 = new Scheduler({
    nowFn: () => { clock3.t += 2; return clock3.t; }, // 每次调用推进时钟，模拟求解耗时
    solveFn: async (e) => { n++; return { containerId: e.containerId, result: {}, solveLatencyMs: 2 }; },
    pushFn: () => {},
  });
  for (let i = 0; i < 5; i++) {
    sched3.submit({ containerId: `c${i}`, reason: "operation", payload: { i }, timestampMs: 0 });
  }
  const solvedFirst = await sched3.tick(6); // 预算 6ms，每次 now 推进 2ms
  ok(solvedFirst < 5, `帧预算内只处理部分事件（本帧 ${solvedFirst}/5）`);
  ok(sched3.pending > 0, "预算耗尽剩余事件回队、不丢弃");

  // 6. 衰减：操作热度衰减后关注度下降
  const sched4 = new Scheduler({ solveFn: async (e) => ({ containerId: e.containerId, result: {}, solveLatencyMs: 0 }), pushFn: () => {} });
  sched4.submit({ containerId: "x", reason: "operation", payload: {}, timestampMs: 0 });
  const scoreBefore = attentionScore(sched4["attention"].get("x") ?? {});
  sched4.decayAttention("x");
  const scoreAfter = attentionScore(sched4["attention"].get("x") ?? {});
  ok(scoreAfter < scoreBefore, `操作热度衰减后关注度下降（${scoreBefore}→${scoreAfter}）`);

  // 7. 内容寻址键必须覆盖嵌套物质（旧实现用 replacer 数组，把 substances 过滤成 [{}]，
  //    「水」「乙醇」两种状态算出同一个键 → 缓存命中返回另一份化学结果）
  const water = { container_id: "c", substances: [{ compound_id: "water", volume_L: 0.25 }] };
  const ethanol = { container_id: "c", substances: [{ compound_id: "ethanol", volume_L: 0.25 }] };
  ok(contentAddressKey("c", water) !== contentAddressKey("c", ethanol),
    "嵌套 substances 参与寻址（不同溶质不同键）");
  ok(contentAddressKey("c", water) === contentAddressKey("c", {
    substances: [{ volume_L: 0.25, compound_id: "water" }], container_id: "c",
  }), "嵌套键顺序无关（递归 canonical）");
  ok(stableStringify({ b: 1, a: [{ d: 2, c: 3 }] }) === '{"a":[{"c":3,"d":2}],"b":1}',
    "stableStringify 递归排序");

  // 8. resolve()：同步路径必须返回**本次请求**的结果，不得复用同容器的其他载荷
  let clock5 = { t: 0 };
  let resolveCalls = 0;
  const sched5 = new Scheduler({
    nowFn: () => clock5.t,
    solveFn: async (e) => {
      resolveCalls++;
      const p = e.payload as { kind?: string };
      return {
        containerId: e.containerId,
        result: { kind: p.kind ?? "operation", temperature_K: p.kind === "thermal" ? 373 : undefined },
        solveLatencyMs: 0,
      };
    },
    pushFn: () => {},
  });
  const opEv: ScheduleEvent = { containerId: "c9", reason: "operation", payload: { v: 1 }, timestampMs: 0 };
  const heatEv: ScheduleEvent = { containerId: "c9", reason: "thermal", payload: { kind: "thermal", v: 1 }, timestampMs: 1 };
  const opRes = await sched5.resolve(opEv);
  const heatRes = await sched5.resolve(heatEv);
  ok((opRes.result as { kind: string }).kind === "operation", "首次 resolve 返回操作结算");
  ok((heatRes.result as { kind: string }).kind === "thermal",
    "热演化 resolve 不会被同容器的操作结果顶掉（旧 getCachedResult 的缺陷）");
  ok((heatRes.result as { temperature_K?: number }).temperature_K === 373, "热演化载荷含 temperature_K");
  const again = await sched5.resolve(opEv);
  ok((again.result as { kind: string }).kind === "operation" && resolveCalls === 2,
    "完全相同的输入命中缓存、不重复求解");

  // 9. resolve() 并发同键合并：两个相同请求只调一次求解器
  let concurrentCalls = 0;
  const sched6 = new Scheduler({
    solveFn: async (e) => {
      concurrentCalls++;
      await new Promise((r) => setTimeout(r, 10));
      return { containerId: e.containerId, result: { ok: 1 }, solveLatencyMs: 10 };
    },
    pushFn: () => {},
  });
  const dupEv: ScheduleEvent = { containerId: "c10", reason: "thermal", payload: { kind: "thermal", dt: 1 }, timestampMs: 0 };
  await Promise.all([sched6.resolve(dupEv), sched6.resolve(dupEv), sched6.resolve(dupEv)]);
  ok(concurrentCalls === 1, `同键并发请求合并为一次求解（实测 ${concurrentCalls} 次）`);

  console.log(`[scheduler] 通过：${passed} 项断言`);
}

main().catch((err) => { console.error(err); process.exit(1); });
