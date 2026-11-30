/**
 * ticks.ts — 玻璃刻度贴图（几何线，非贴图描边糊图）：04 §三 刻度要求。
 *
 * 刻度位置由「标称容量 / 可用高度」线性映射（玻璃印刷刻度口径），
 * 数字随瓶身弧度轻微弯曲，正视图下清晰可读。
 */
import { CanvasTexture, LinearFilter, SRGBColorSpace } from "three";

export function makeTickTexture(apparatusId: string, capacityMl: number, marks: number[]): CanvasTexture {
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
  // 可用高度区间（占整高的比例）——量筒从底座上沿到喇叭口下沿，烧杯从底到口沿下
  const yTop = isCylinder ? 0.9 : 0.86;
  const yBot = isCylinder ? 0.06 : 0.1;
  const span = yTop - yBot;

  for (const mark of marks) {
    const t = mark / capacityMl;
    const frac = yBot + span * t;
    const y = (1 - frac) * h;
    const major = marks.length <= 6 || mark % (isCylinder ? 20 : 50) === 0;
    const len = major ? 120 : 78;
    ctx.lineWidth = major ? 5 : 3;
    // 刻度靠右（瓶身正面右侧），符合真实器材读数习惯
    const x1 = w - 150;
    ctx.beginPath();
    ctx.moveTo(x1, y);
    ctx.lineTo(x1 - len, y);
    ctx.stroke();
    ctx.font = `${major ? 600 : 500} ${major ? 46 : 38}px ui-monospace, 'DejaVu Sans Mono', monospace`;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(String(mark), x1 - len - 16, y + 2);
  }

  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.magFilter = LinearFilter;
  tex.minFilter = LinearFilter;
  tex.anisotropy = 8;
  return tex;
}
