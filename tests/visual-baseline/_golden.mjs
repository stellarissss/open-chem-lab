/**
 * 黄金截图哈希锁的公共实现（纯 Node，无浏览器、无第三方依赖）。
 *
 * 分工：
 *   - `lock-golden.mjs`  —— 人跑：重新锁定（`--write`）或不写盘的体检；
 *   - `repro-check.mjs`  —— CI 跑：把 `golden-sha256.json` 当作黄金截图的**指纹台账**，
 *     逐文件校验「文件存在 + 字节数 + sha256 一致」，并内置篡改自检证明这条门禁可被证伪。
 *
 * 为什么要锁指纹：本轮的渲染管线（sRGB OETF / 背板材质 / 相机中心 96→140）改一次，
 * 01–52 的画面就跟着变；没有台账时「黄金截图被谁悄悄换过」只能靠肉眼翻 git diff。
 * 台账不比对像素、不做跨平台渲染复现——它守的是「上屏的这张图就是 QA 签收的那张字节」。
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";

export const MANIFEST_NAME = "golden-sha256.json";
/**
 * 锁定的编号范围：39–52（取用层与交互态 39–46 + 续跑规格新增 47–52）+
 * 56–59（017 氧化还原电对：紫褪色 / 碘棕黄 / 铁价态联动 / 物种面板氧化还原区块）。
 * 39–59 全部入锁：53–55 已由 018（滤饼湿干/油水分层/饼厚阶梯）真实链路产出并签收，
 * 解除预留排除，避免 `--write` 把已交付的图当空号漏掉。
 */
// REASON: 019 新增 60–63 四张真实链路黄金截图（通用热浴/干燥恒重/灼烧分解/器材套件），
// 范围由 39–59 扩至 39–63，共 25 张；既有 21 张字节未变。
export const SCOPE = { min: 39, max: 63, exclude: [] };
export const SCOPE_LABEL = "39–63（取用层与交互态 39–46 + 续跑规格新增 47–52 + 018 滤饼两态与液液分层 53–55 + 017 氧化还原电对 56–59 + 019 通用热浴/干燥恒重/灼烧分解/新器材套件 60–63；共 25 张，由各自 capture-*.mjs 真实链路产出）";

export const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/** 目录下落在编号范围内（且不在预留排除项）的黄金截图（按文件名排序，顺序稳定）。 */
export function listGoldens(dir, { min, max, exclude = [] } = SCOPE) {
  return readdirSync(dir)
    .filter((n) => /^\d{2}-.*\.png$/.test(n))
    .filter((n) => {
      const k = Number(n.slice(0, 2));
      return k >= min && k <= max && !exclude.includes(k);
    })
    .sort();
}

export function readManifest(dir) {
  const p = `${dir}${MANIFEST_NAME}`;
  if (!existsSync(p)) throw new Error(`[golden] 缺少台账：${p}`);
  return JSON.parse(readFileSync(p, "utf8"));
}

/**
 * 重新锁定：扫盘算 sha256，写回台账。
 * 已有的 `bitStable` / `note`（人工测量得到的稳定性结论）被保留，
 * 因为它们不是文件字节的属性，是「连跑几次会不会变」的实测结论。
 */
export function lockGoldens(dir, { min, max, exclude } = SCOPE) {
  let prev = {};
  try { prev = readManifest(dir).artifacts ?? {}; } catch { /* 首次锁定 */ }
  const names = listGoldens(dir, { min, max, exclude });
  const artifacts = {};
  for (const name of names) {
    const buf = readFileSync(`${dir}${name}`);
    const old = prev[name] ?? {};
    artifacts[name] = {
      sha256: sha256(buf),
      bytes: buf.length,
      ...(old.bitStable !== undefined ? { bitStable: old.bitStable } : {}),
      ...(old.note ? { note: old.note } : {}),
    };
  }
  return { artifacts, names };
}

export function writeManifest(dir, { artifacts, meta = {} }) {
  const doc = {
    schema: "st.golden-sha256.v1",
    scope: SCOPE_LABEL,
    compare: "逐文件 sha256(bytes) + 字节数；文件缺失、少 1 字节、改 1 字节都判红",
    refresh: "xvfb-run -a node tests/visual-baseline/capture-return.mjs && "
      + "xvfb-run -a node tests/visual-baseline/capture-redox.mjs && "
      + "node tests/visual-baseline/lock-golden.mjs --write",
    ...meta,
    artifacts,
  };
  writeFileSync(`${dir}${MANIFEST_NAME}`, `${JSON.stringify(doc, null, 2)}\n`);
  return doc;
}

/**
 * 校验：返回逐条结果（不抛异常，由调用方决定怎么红）。
 * `issues` 里每条都带文件名与原因，CI 日志能直接定位。
 */
export function verifyGoldens(dir, manifest = readManifest(dir)) {
  const issues = [];
  const checked = [];
  const artifacts = manifest.artifacts ?? {};
  const names = Object.keys(artifacts);
  if (names.length === 0) issues.push("台账 artifacts 为空——哈希门禁会变成恒真");
  for (const name of names) {
    const rec = artifacts[name];
    const path = `${dir}${name}`;
    if (!existsSync(path)) { issues.push(`缺文件：${name}`); continue; }
    const buf = readFileSync(path);
    const got = sha256(buf);
    if (got !== rec.sha256) {
      issues.push(`sha256 不符：${name} 盘上 ${got.slice(0, 16)}… ≠ 台账 ${String(rec.sha256).slice(0, 16)}…`);
      continue;
    }
    if (rec.bytes !== undefined && buf.length !== rec.bytes) {
      issues.push(`字节数不符：${name} 盘上 ${buf.length} ≠ 台账 ${rec.bytes}`);
      continue;
    }
    checked.push({ name, sha256: got, bytes: buf.length, bitStable: rec.bitStable });
  }
  return { issues, checked, total: names.length };
}
