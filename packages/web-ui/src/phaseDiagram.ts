/**
 * phaseDiagram.ts — 二元相图的**只读插值层**（016 返修）。
 *
 * 为什么单独一个文件：相图是「层与层之间的关系」的唯一载体（D-016-02）。数据在
 * `content/phase-diagrams/*.json`，引擎只准**读**、不准在代码里写物质特判。
 *
 * 上一版的病：相图建好了、schema 校验也过了，但**引擎从未读过** `liquidus`——
 * 于是「结晶放热回升到液相线就停」只是一句文档，温度照样冲过相平衡。这里把它接上。
 *
 * 口径：
 * - 组成为**无水盐的质量分数** `w_salt = m_anhydrous / (m_anhydrous + m_water)`，
 *   与相图文件的 `w_salt` 同义。不用摩尔分数：相图数据本身按质量分数给出，换一次就多一个误差源。
 * - 同一 `w` 可能被多支覆盖（冰支与盐支在共晶点相遇）：取**最高**温度，那才是稳定液相线。
 */

export interface LiquidusPoint {
  w_salt: number;
  temperature_K: number;
}

export type LiquidusBranchName = "ice" | "hydrate" | "anhydrous";

export interface LiquidusBranch {
  branch: LiquidusBranchName;
  points: LiquidusPoint[];
}

export interface PhaseDiagram {
  diagram_id: string;
  liquidus: LiquidusBranch[];
  special_points?: {
    eutectic?: { w_salt: number; temperature_K: number };
    peritectic?: { w_salt: number; temperature_K: number };
  };
  hydrate?: { compound_id?: string; waters?: number; composition_wt?: number };
}

/** 在一支液相线上线性插值（端点外取端点值，不外推——外推出来的「液相线」没有物理依据）。 */
function interpolate(points: readonly LiquidusPoint[], wSalt: number): number | null {
  if (points.length < 2) return null;
  const k = Math.max(0, Math.min(1, wSalt));
  if (k <= points[0]!.w_salt) return points[0]!.temperature_K;
  const last = points[points.length - 1]!;
  if (k >= last.w_salt) return last.temperature_K;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i]!;
    const b = points[i + 1]!;
    if (k >= a.w_salt && k <= b.w_salt) {
      const span = b.w_salt - a.w_salt;
      const f = span <= 0 ? 0 : (k - a.w_salt) / span;
      return a.temperature_K + f * (b.temperature_K - a.temperature_K);
    }
  }
  return last.temperature_K;
}

/** 该组成对应的稳定液相线温度 K；相图缺失或数据不足时返回 null（调用方不得自己编一个）。 */
export function liquidusTempK(diagram: PhaseDiagram | null | undefined, wSalt: number): number | null {
  if (!diagram?.liquidus?.length) return null;
  if (!Number.isFinite(wSalt)) return null;
  let best: number | null = null;
  for (const b of diagram.liquidus) {
    const t = interpolate(b.points, wSalt);
    if (t == null) continue;
    if (best == null || t > best) best = t;
  }
  return best;
}

/** 该组成落在哪一支液相线上（用于 UI 与调试：读「现在析出的是冰还是盐」）。 */
export function liquidusBranch(
  diagram: PhaseDiagram | null | undefined, wSalt: number,
): LiquidusBranchName | null {
  if (!diagram?.liquidus?.length || !Number.isFinite(wSalt)) return null;
  let best: { name: LiquidusBranchName; t: number } | null = null;
  for (const b of diagram.liquidus) {
    const t = interpolate(b.points, wSalt);
    if (t == null) continue;
    if (!best || t > best.t) best = { name: b.branch, t };
  }
  return best?.name ?? null;
}

/** 给定温度下的饱和组成（质量分数）：把液相线当单调曲线反解；不在任何支的范围内返回 null。 */
export function saturationWt(diagram: PhaseDiagram | null | undefined, temperatureK: number): number | null {
  if (!diagram?.liquidus?.length) return null;
  // 取「盐支」：冰支的温度随 w 下降，反解会落到负区，不是饱和溶解度
  const saltBranches = diagram.liquidus.filter((b) => b.branch !== "ice");
  let best: { w: number; t: number } | null = null;
  for (const b of saltBranches) {
    const pts = b.points;
    for (let i = 0; i < pts.length - 1; i += 1) {
      const a = pts[i]!;
      const c = pts[i + 1]!;
      if (c.temperature_K < a.temperature_K) continue;
      if (temperatureK >= a.temperature_K && temperatureK <= c.temperature_K) {
        const span = c.temperature_K - a.temperature_K;
        const f = span <= 0 ? 0 : (temperatureK - a.temperature_K) / span;
        const w = a.w_salt + f * (c.w_salt - a.w_salt);
        if (!best || w > best.w) best = { w, t: temperatureK };
      }
    }
  }
  return best?.w ?? null;
}
