/**
 * 刻度文字几何门禁（spec-018 P2-1 / P2-4）：用桩 canvas 真跑 makeTickTexture。
 *
 * 断言的是可读性的几何条件（不是「看起来差不多」）：
 *   1. 锥形瓶 5 档刻度全部落字，相邻文字行垂直间距 ≥ (字高和)·0.55（不叠字）；
 *   2. 密集刻度（41 档）宁可少标字也不叠字，字号不低于下限 20 px；
 *   3. 量筒 10 档刻度同样满足不叠字；
 *   4. 无 graduations（空数组）不凭空编刻度文字；
 *   5. 文字水平方向不出画布（右对齐起点 x 减去估算宽度仍 > 0）。
 * 每条断言都能失败——叠字判定用「同时满足间距约束且间距显式存在」。
 */
import assert from "node:assert/strict";

type Row = { text: string; x: number; y: number; font: string };
const texts: Row[] = [];
let curFont = "";
const ctx: Record<string, unknown> = {
  clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
  set font(v: string) { curFont = v; },
  get font() { return curFont; },
  fillText(text: string, x: number, y: number) { texts.push({ text, x, y, font: curFont }); },
};

// @ts-expect-error 仅在 Node 单测里桩一个最小 canvas（浏览器里是真实 CanvasRenderingContext2D）
globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) };

const { makeTickTexture } = await import("../../packages/web-ui/src/scene/ticks.ts");

const W = 1024;
const H = 512;
let passed = 0;
const ok = (cond: boolean, msg: string) => { assert.ok(cond, msg); passed++; };

function layout(apparatusId: string, capacity: number, marks: number[], fracs?: number[]): Row[] {
  texts.length = 0;
  makeTickTexture(apparatusId, capacity, marks, fracs);
  return texts
    .map((r) => ({ ...r }))
    .sort((a, b) => a.y - b.y);
}

const fontPx = (font: string): number => {
  const m = font.match(/(\d+(?:\.\d+)?)px/);
  return m ? Number(m[1]) : NaN;
};

function assertReadable(rows: Row[], label: string): void {
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i]!;
    const f = fontPx(r.font);
    ok(Number.isFinite(f) && f >= 20, `${label}: 字号不低于 20px（${r.text} → ${f}）`);
    // 垂直：字盒中心 y，上下各占 f/2；必须留在画布内
    ok(r.y - f / 2 >= 0 && r.y + f / 2 <= H, `${label}: ${r.text} 文字纵向在画布内（y=${r.y.toFixed(1)}）`);
    // 水平：右对齐起点 x，估算宽 = 字符数×0.62×字号；左边缘不得出画布
    const width = r.text.length * f * 0.62;
    ok(W > r.x && r.x - width >= 2, `${label}: ${r.text} 文字左侧不出画布（x=${r.x}, width≈${width.toFixed(1)}）`);
    if (i > 0) {
      const p = rows[i - 1]!;
      const pf = fontPx(p.font);
      const gap = r.y - p.y;
      // 行间距 ≥ 0.55×(两行字高)（makeTickTexture 的跳过阈；小于此即叠字）
      ok(gap >= (pf + f) * 0.55 - 1e-6,
        `${label}: ${p.text}/${r.text} 不叠字（间距 ${gap.toFixed(1)} ≥ ${((pf + f) * 0.55).toFixed(1)}）`);
    }
  }
}

// 1. 锥形瓶 250 mL：5 档全落字，不叠字
const flask = layout("flask_250ml", 250, [50, 100, 150, 200, 250], [0.1, 0.28, 0.5, 0.72, 0.9]);
ok(flask.length === 5, `锥形瓶 5 档刻度全部标字（实际 ${flask.length}）`);
assertReadable(flask, "flask");
ok(flask.every((r) => ["50", "100", "150", "200", "250"].includes(r.text)), "锥形瓶标字与卡上档位一致");

// 2. 密集刻度（每 5 mL 一档，共 41 档）：宁可跳过部分文字也不叠字
const denseMarks = Array.from({ length: 41 }, (_, i) => (i + 1) * 5);
const denseFracs = denseMarks.map((m) => 0.08 + (m / 250) * 0.84);
const dense = layout("flask_250ml", 250, denseMarks, denseFracs);
ok(dense.length < denseMarks.length, `密集刻度跳过部分标字（标 ${dense.length}/${denseMarks.length}）`);
ok(dense.length > 0, "密集刻度仍有可读标注");
assertReadable(dense, "dense");

// 3. 量筒 100 mL：10 档不叠字
const cylMarks = Array.from({ length: 10 }, (_, i) => (i + 1) * 10);
const cylFracs = cylMarks.map((m) => 0.06 + (m / 100) * 0.84);
const cyl = layout("graduated_cylinder_100ml", 100, cylMarks, cylFracs);
ok(cyl.length === 10, `量筒 10 档全部标字（实际 ${cyl.length}）`);
assertReadable(cyl, "cylinder");

// 4. 无刻度数据不编刻度（旧实现兜底 10 档）
const none = layout("flask_250ml", 250, [], undefined);
ok(none.length === 0, "无 graduations 时不产生任何刻度文字（无源不画）");

console.log(`[ticks-layout] 通过：锥形瓶/密集刻度/量筒/无刻度 4 组几何断言全绿（${passed} 项）`);
