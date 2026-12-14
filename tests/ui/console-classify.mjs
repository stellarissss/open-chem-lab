/**
 * console-classify.mjs — 页面错误的分类器（返修续跑规格 P0-1 / V25 的判据核心）。
 *
 * 为什么需要分类：
 *   浏览器门禁要回答的问题是「**页面本身**有没有出错」，而不是「外部服务是否在线」。
 *   上一版把两条 `503 /api/v1/optics/flame-colors` 和真正的 JS 异常一起算失败，
 *   于是 CI 只起 gateway+web（没起 solver）时 `validate:ui` 恒红，而规格仍标"已完成"。
 *   反过来，把 503 直接当"可以忽略"又会让真正的求解故障被静默吞掉。
 *
 * 所以这里把 console 错误分成三类，并**强制记录**：
 *   ignore   — 404 资源（可选资源缺失，历史口径）
 *   degraded — 外部服务降级：5xx（尤其 503）/ 求解不可达（gateway 的 flame-colors 代理）
 *   fatal    — 其余一切（页面 JS 异常、404 以外的逻辑错误、网络错误等）→ 门禁失败
 *
 * 纪律：
 *   1. degraded 不是"无事发生"：每条都必须带来源与次数打印出来（`[degraded] ×N ...`），
 *      禁止只调计数器不落日志。
 *   2. CI 里 solver 是被真正启动的，所以设 `ST_REQUIRE_NO_DEGRADED=1` 后 degraded>0 直接失败——
 *      「绿灯必须来自真实全绿」，不能靠分类器把降级当通过。
 */

/** 外部服务降级的可识别特征（保持窄，宁可漏判成 fatal 也不要把页面错误放走）。 */
const DEGRADED_RULES = [
  {
    id: "http-503",
    // 浏览器对 503 的两种常见措辞 + 日志里直接写的 "… 503"（gateway 的 503 代理返回）
    test: (t) => /\bstatus of 503\b/i.test(t) || /\bHTTP\s*503\b/i.test(t) || /\b503\b/.test(t),
    note: "网关/求解 503（服务不可用）",
  },
  {
    id: "solver-proxy-optics",
    test: (t) => /optics\/flame-colors/i.test(t) && /(50[0-9]|failed to fetch|networkerror)/i.test(t),
    note: "焰色代理取不到求解侧（求解未连接）",
  },
  {
    id: "solver-unavailable",
    test: (t) => /solver unavailable|求解服务未连接|求解服务暂时不可用|求解服务离线/i.test(t),
    note: "求解服务未连接",
  },
];

/**
 * 分类一条页面错误。
 * @param {{ type: "console"|"pageerror", text: string, url?: string }} entry
 * @returns {{ kind: "ignore"|"degraded"|"fatal", rule: string, note: string, source: string }}
 */
export function classifyError(entry) {
  const text = String(entry?.text ?? "");
  const url = entry?.url ? String(entry.url) : "";
  const source = url && !text.includes(url) ? `${text} <${url}>` : text;

  // pageerror = 未捕获的运行时异常，永远 fatal
  if (entry?.type === "pageerror") {
    return { kind: "fatal", rule: "pageerror", note: "未捕获的页面异常", source };
  }
  // 404：可选资源缺失（沿用既有口径，只在计数里体现，不算降级也不算失败）
  if (/\b404\b/.test(text)) {
    return { kind: "ignore", rule: "http-404", note: "资源 404", source };
  }
  for (const rule of DEGRADED_RULES) {
    if (rule.test(text) || (url && rule.test(url))) {
      return { kind: "degraded", rule: rule.id, note: rule.note, source };
    }
  }
  return { kind: "fatal", rule: "unclassified", note: "页面错误（未归类为外部降级）", source };
}

/** 把原始错误列表聚合成 {kind, err, count} 的有序列表（按 source 去重，顺序稳定）。 */
export function aggregate(entries) {
  const map = new Map();
  for (const e of entries) {
    const c = classifyError(e);
    const key = `${c.kind}|${c.source}`;
    const cur = map.get(key);
    if (cur) cur.count += 1;
    else map.set(key, { ...c, count: 1 });
  }
  return [...map.values()];
}

/**
 * 逐条打印记录（含来源与次数）。返回计数摘要。
 * 任何 degraded / fatal 都必须经过这里落日志——调用方不许只读计数。
 */
export function report(entries, log = console.log) {
  const items = aggregate(entries);
  const counts = { ignore: 0, degraded: 0, fatal: 0, pageErrors: 0 };
  for (const it of items) {
    counts[it.kind] += it.count;
    if (it.kind === "ignore") {
      log(`  [ignored] ×${it.count} ${it.note}: ${it.source.slice(0, 200)}`);
    } else if (it.kind === "degraded") {
      log(`  [degraded] ×${it.count} ${it.note} (${it.rule}): ${it.source.slice(0, 200)}`);
    } else {
      log(`  [fatal] ×${it.count} ${it.note} (${it.rule}): ${it.source.slice(0, 200)}`);
    }
  }
  counts.pageErrors = entries.filter((e) => e.type === "pageerror").length;
  return counts;
}
