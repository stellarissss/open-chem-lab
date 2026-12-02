#!/usr/bin/env node
/**
 * sync-apparatus-thumbs.mjs — 把器材线稿同步进 web-ui 的静态目录（011）
 *
 * 为什么不在组件里 `import.meta.glob("../../../assets/...")` 直接引用：
 * 器材 SVG 在 vite 的 project root（packages/web-ui）之外。glob 对越界目录的扫描
 * 只拿到一部分文件（实测 41 个里只匹配到 7 个，且是被 tree-shake 保留下来的那批），
 * 静默少图。改成显式的「读目录 → 复制 → 生成清单」，行为确定，还顺带把
 * 只被器材卡引用到的 29 个文件筛出来（assets/ 里另有 160 KB 级的手绘示意图，不该进前端包）。
 *
 * 产出（均入库，保证任何环境开箱可跑）：
 *   packages/web-ui/public/apparatus/<apparatus_id>.svg
 *   packages/web-ui/src/apparatusThumbs.generated.ts
 *
 * 用法：node tools/sync-apparatus-thumbs.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = path.join(ROOT, "assets/apparatus");
const PUBLIC = path.join(ROOT, "packages/web-ui/public/apparatus");
const OUT_TS = path.join(ROOT, "packages/web-ui/src/apparatusThumbs.generated.ts");

/** 器材卡是 id 的唯一来源：有卡才上柜，上柜才需要图。 */
function apparatusIds() {
  const ids = [];
  const rulesDir = path.join(ROOT, "content/rules");
  for (const ruleset of fs.readdirSync(rulesDir)) {
    const dir = path.join(rulesDir, ruleset, "apparatus");
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith(".json")) continue;
      try {
        const card = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
        if (card?.apparatus_id) ids.push(card.apparatus_id);
      } catch { /* 坏卡由 schema 门禁负责，这里不重复报错 */ }
    }
  }
  return [...new Set(ids)].sort();
}

/**
 * 图名兜底，按「离卡 id 由近到远」试：
 *   1. 精确同名（001 起的新线稿都按 apparatus_id 命名）
 *   2. 去掉容量后缀再换连字符（`graduated_cylinder_100ml` → `graduated-cylinder.svg`）
 *   3. 仅换连字符（老命名 `heat-flask` 风格）
 */
function resolveSvg(id) {
  const stem = id.replace(/_(\d+)ml$/, "");
  for (const name of [id, stem.replace(/_/g, "-"), stem, id.replace(/_/g, "-")]) {
    const p = path.join(SRC, `${name}.svg`);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

const ids = apparatusIds();
fs.rmSync(PUBLIC, { recursive: true, force: true });
fs.mkdirSync(PUBLIC, { recursive: true });

const have = [];
const missing = [];
for (const id of ids) {
  const src = resolveSvg(id);
  if (!src) { missing.push(id); continue; }
  fs.copyFileSync(src, path.join(PUBLIC, `${id}.svg`));
  have.push(id);
}

const ts = `/**
 * apparatusThumbs.generated.ts — 由 tools/sync-apparatus-thumbs.mjs 生成，勿手改。
 *
 * 只列**确实有图**的器材 id：没有图的件在抽屉里退化为首字方章，
 * 而不是显示一个 404 的空框（空框看起来像加载失败，不像「这件没画图」）。
 */
export const APPARATUS_THUMB_IDS: readonly string[] = ${JSON.stringify(have, null, 2)};

const SET: ReadonlySet<string> = new Set(APPARATUS_THUMB_IDS);

export function apparatusThumbOf(apparatusId: string): string | null {
  return SET.has(apparatusId) ? \`/apparatus/\${apparatusId}.svg\` : null;
}
`;
fs.writeFileSync(OUT_TS, ts);

console.log(`器材缩略图：${have.length} 张已同步 → public/apparatus`);
if (missing.length) console.log(`无图（退化为首字方章）：${missing.join(", ")}`);
