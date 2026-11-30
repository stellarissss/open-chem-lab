/**
 * ticks.ts — 玻璃刻度贴图（几何线，非贴图描边糊图）：04 §三 刻度要求。
 *
 * 刻度位置由**该容器实际的体积→液面高度积分**给出（`levelFracs`，由 vessel 用
 * `levelForVolume` 反算后传入）。早期按「容量 / 可用高度」线性映射，导致 250 mL
 * 刻度画在 86% 高处，而实际液面只到 62%——刻度与真实液面不符，读数即谎言。
 */
import { CanvasTexture, LinearFilter, SRGBColorSpace } from "three";

export function makeTickTexture(
  apparatusId: string,
  capacityMl: number,
  marks: number[],
  levelFracs?: number[],
): CanvasTexture {
  const w = 1024;
  const h = 512;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = "rgba(38,44,42,0.85)";
  ctx.fillStyle = "rgba(38,44,42,0.9)";
  ctx.lineCap = "round";

  const isCylinder = apparatusId === "graduated_cylinder_100ml";
  // 兜底：无积分结果时按可用高度线性映射（仅用于形状未知的器材）
  const yTop = isCylinder ? 0.9 : 0.86;
  const yBot = isCylinder ? 0.06 : 0.1;
  const span = yTop - yBot;

  marks.forEach((mark, index) => {
    const frac = levelFracs?.[index] ?? yBot + span * (mark / capacityMl);
    const y = (1 - Math.max(0.01, Math.min(0.99, frac))) * h;
    const major = marks.length <= 6 || mark % (isCylinder ? 20 : 50) === 0;
    // 画布 1024px 覆盖约 149° 弧长（烧杯 ≈ 100 mm）→ 1 mm ≈ 10 px。
    // 真实玻璃量器主刻度 8–10 mm、字高 4–5 mm；早期 120 px 的刻度长达 24 mm，像贴着标签纸。
    const len = major ? 92 : 52;
    ctx.lineWidth = major ? 4 : 2.4;
    // 刻度落在**正面中心偏右**：贴图 u=0.5 正对相机（圆柱弧从 −1.3 到 +1.3 rad）。
    // 早期画在 u≈0.85 处，绕到侧面后被透视压扁，数字糊成小方块——这不是「刻度小」，是「刻度画到了侧面」。
    const x1 = Math.round(w * 0.62);
    ctx.beginPath();
    ctx.moveTo(x1, y);
    ctx.lineTo(x1 - len, y);
    ctx.stroke();
    ctx.font = `${major ? 600 : 500} ${major ? 40 : 32}px ui-monospace, 'DejaVu Sans Mono', monospace`;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(String(mark), x1 - len - 16, y + 2);
  });

  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.magFilter = LinearFilter;
  tex.minFilter = LinearFilter;
  tex.anisotropy = 8;
  return tex;
}
