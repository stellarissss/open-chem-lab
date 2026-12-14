/**
 * no-red.mjs — V25 `ci/ui-no-red` 的自检与日志审计门禁。
 *
 * 这道门禁守的不是"页面能不能跑"，而是**门禁本身可不可信**（规格 P0-1 / §五 V25）：
 *   1. 分类器自检：503 必须判为 degraded 且带来源；JS 异常/pageerror 必须 fatal；
 *      404 仍忽略。分类语义一改就红——防止有人把 503 从 error 计数里悄悄删掉。
 *   2. 日志审计（`--log <path>`）：任何带 503 的行都必须落在 `[degraded]` 记录行里，
 *      且必须存在 `states.mjs summary:` 摘要行——"静默吞错"在这里不可能通过。
 *   3. 严格模式：设了 `ST_REQUIRE_NO_DEGRADED=1`（CI 起 solver 时）则要求摘要 `degraded=0`。
 *
 * 用法（纯 Node，不需要浏览器）：
 *   node tests/ui/no-red.mjs                       # 只跑分类器自检
 *   node tests/ui/no-red.mjs --log /tmp/validate-ui.log
 */
import { readFileSync } from "node:fs";
import { classifyError, aggregate, report } from "./console-classify.mjs";

let passed = 0;
const ok = (cond, msg) => {
  if (!cond) throw new Error("FAIL: " + msg);
  passed += 1;
  console.log("  ok  " + msg);
};

/* -------------------------- 1. 分类器自检 -------------------------- */

const cases = [
  {
    entry: { type: "console", text: "Failed to load resource: the server responded with a status of 503 (Service Unavailable)", url: "http://localhost:5173/api/v1/optics/flame-colors" },
    kind: "degraded",
    rule: "http-503",
  },
  {
    entry: { type: "console", text: "GET /api/v1/optics/flame-colors 503", url: "" },
    kind: "degraded",
    rule: "http-503",
  },
  {
    entry: { type: "console", text: "求解服务未连接", url: "" },
    kind: "degraded",
    rule: "solver-unavailable",
  },
  {
    entry: { type: "console", text: "TypeError: Cannot read properties of undefined (reading 'map')", url: "http://localhost:5173/src/scene/stage.ts" },
    kind: "fatal",
    rule: "unclassified",
  },
  {
    entry: { type: "console", text: "Failed to load resource: the server responded with a status of 500 (Internal Server Error)", url: "http://localhost:5173/api/v1/bench/catalog" },
    kind: "fatal",
    rule: "unclassified",
  },
  {
    entry: { type: "pageerror", text: "Uncaught Error: boom", url: "" },
    kind: "fatal",
    rule: "pageerror",
  },
  {
    entry: { type: "console", text: "Failed to load resource: the server responded with a status of 404 (Not Found)", url: "http://localhost:5173/apparatus/x.svg" },
    kind: "ignore",
    rule: "http-404",
  },
];
for (const c of cases) {
  const got = classifyError(c.entry);
  ok(got.kind === c.kind && got.rule === c.rule,
    `分类 ${c.entry.type} "${c.entry.text.slice(0, 44)}…" → ${c.kind}/${c.rule}（实际 ${got.kind}/${got.rule}）`);
}

// 聚合与逐条记录：degraded 必须带来源与次数打印出来（禁止静默吞错）
const lines = [];
const counts = report([
  { type: "console", text: "Failed to load resource: the server responded with a status of 503 (Service Unavailable)", url: "http://localhost:5173/api/v1/optics/flame-colors" },
  { type: "console", text: "Failed to load resource: the server responded with a status of 503 (Service Unavailable)", url: "http://localhost:5173/api/v1/optics/flame-colors" },
  { type: "pageerror", text: "Uncaught Error: boom", url: "" },
], (s) => lines.push(s));
ok(counts.degraded === 2 && counts.fatal === 1 && counts.pageErrors === 1,
  `聚合计数 degraded=2 fatal=1 pageErrors=1（实际 ${counts.degraded}/${counts.fatal}/${counts.pageErrors}）`);
const degradedLine = lines.find((l) => l.includes("[degraded]"));
ok(Boolean(degradedLine) && degradedLine.includes("×2") && degradedLine.includes("flame-colors"),
  "degraded 条目逐条打印：含次数与来源 URL");
ok(lines.some((l) => l.includes("[fatal]") && l.includes("boom")),
  "fatal 条目逐条打印：含来源文本");

// 摘要必须含去重后的条目数（2 次相同 503 → 1 条 ×2）
const agg = aggregate([
  { type: "console", text: "503 x", url: "u" },
  { type: "console", text: "503 x", url: "u" },
]);
ok(agg.length === 1 && agg[0].count === 2, "重复降级项聚合成 1 条 ×2（不因重复刷屏，但不丢来源）");

/* -------------------------- 2. 日志审计 -------------------------- */

function auditLog(path) {
  const raw = readFileSync(path, "utf8");
  const lines2 = raw.split(/\r?\n/);
  // 任何提到 503 的行都必须是 [degraded] 记录行
  const bad = lines2.filter((l) => /\b503\b/.test(l) && !l.includes("[degraded]"));
  ok(bad.length === 0,
    `日志中所有 503 行都带 [degraded] 记录（越界行数 ${bad.length}${bad.length ? "：" + bad[0].slice(0, 120) : ""}）`);
  const fatalLines = lines2.filter((l) => l.includes("[fatal]"));
  ok(fatalLines.length === 0, `日志中无 [fatal] 条目（实际 ${fatalLines.length}）`);
  const summary = lines2.filter((l) => l.includes("states.mjs summary:"));
  ok(summary.length >= 1, "日志含 states.mjs 结构化摘要行");
  const last = summary[summary.length - 1] ?? "";
  const num = (k) => {
    const m = new RegExp(`${k}=(\\d+)`).exec(last);
    return m ? Number(m[1]) : null;
  };
  ok(num("fatal") === 0 && num("pageErrors") === 0,
    `摘要 fatal=0 pageErrors=0（摘要：${last.trim().slice(0, 140)}）`);
  // 摘要里每个 503 都必须在 [degraded] 行里出现（条数对账）
  const degradedLines = lines2.filter((l) => l.includes("[degraded]"));
  const degradedCount = degradedLines.reduce((sum, l) => {
    const m = /\[degraded\] ×(\d+)/.exec(l);
    return sum + (m ? Number(m[1]) : 1);
  }, 0);
  const summaryDegraded = num("degraded");
  ok(summaryDegraded === null || summaryDegraded === degradedCount,
    `摘要 degraded=${summaryDegraded} 与 [degraded] 记录条数 ${degradedCount} 一致`);
  if (process.env.ST_REQUIRE_NO_DEGRADED === "1") {
    ok(summaryDegraded === 0, `ST_REQUIRE_NO_DEGRADED=1：摘要 degraded=0（实际 ${summaryDegraded}）`);
  }
  return { summaryDegraded, degradedCount };
}

const logArg = process.argv.indexOf("--log");
if (logArg >= 0) {
  const path = process.argv[logArg + 1];
  if (!path) throw new Error("--log 需要路径");
  console.log(`\n审计日志 ${path}`);
  const { summaryDegraded, degradedCount } = auditLog(path);
  console.log(`  审计结论：degraded=${degradedCount} 条均已逐条记录`);
  void summaryDegraded;
}

console.log(`\nno-red.mjs: ${passed} 项通过`);
