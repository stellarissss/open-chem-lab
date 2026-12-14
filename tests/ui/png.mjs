/**
 * png.mjs — 纯 Node（zlib）PNG 解码 + 色彩判据工具（门禁共用，零第三方依赖）。
 *
 * 为什么不用 Pillow / sharp：
 *   门禁要在最干净的 Node 环境里能跑（CI ui-validate 只装 playwright + node），
 *   而 Playwright 截图产出的 PNG 是 8 bit、非隔行、RGB/RGBA——zlib + 5 种行滤波器，
 *   六十行能写完。`tests/ui/pixel-diff.py` 是同一思路的 Python 版（已有门禁在用）。
 *
 * 色彩口径（全部写死在这里，避免各门禁各算一套）：
 *   - sRGB 相对亮度（WCAG 2.x）: Y = 0.2126R + 0.7152G + 0.0722B（通道先线性化）
 *   - 对比度 = (L1 + 0.05) / (L2 + 0.05)
 *   - CIE76 ΔE = √(ΔL*² + Δa*² + Δb*²)，Lab 由 sRGB(D65) 经 XYZ 转换
 */
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";

/**
 * 解码 PNG → { width, height, channels, data }。
 * 只支持 8 bit 非隔行（灰色/灰+α/RGB/RGBA）；其它直接抛错，不猜。
 */
export function readPng(path) {
  const buf = readFileSync(path);
  if (buf.subarray(0, 8).toString("latin1") !== "\x89PNG\r\n\x1a\n") {
    throw new Error(`不是 PNG：${path}`);
  }
  let pos = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let color = 0;
  const idat = [];
  while (pos < buf.length) {
    const length = buf.readUInt32BE(pos);
    const kind = buf.subarray(pos + 4, pos + 8).toString("latin1");
    const body = buf.subarray(pos + 8, pos + 8 + length);
    pos += 12 + length;
    if (kind === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      depth = body[8];
      color = body[9];
      const interlace = body[12];
      if (depth !== 8 || interlace !== 0) throw new Error("仅支持 8 bit 非隔行 PNG");
    } else if (kind === "IDAT") {
      idat.push(body);
    } else if (kind === "IEND") {
      break;
    }
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[color];
  if (!channels) throw new Error(`不支持的 PNG 色彩类型 ${color}`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = new Uint8Array(stride * height);
  let prev = new Uint8Array(stride);
  let at = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[at];
    at += 1;
    const line = new Uint8Array(raw.subarray(at, at + stride));
    at += stride;
    if (filter === 1) {
      for (let i = channels; i < stride; i += 1) line[i] = (line[i] + line[i - channels]) & 0xff;
    } else if (filter === 2) {
      for (let i = 0; i < stride; i += 1) line[i] = (line[i] + prev[i]) & 0xff;
    } else if (filter === 3) {
      for (let i = 0; i < stride; i += 1) {
        const left = i >= channels ? line[i - channels] : 0;
        line[i] = (line[i] + ((left + prev[i]) >> 1)) & 0xff;
      }
    } else if (filter === 4) {
      for (let i = 0; i < stride; i += 1) {
        const a = i >= channels ? line[i - channels] : 0;
        const b = prev[i];
        const c = i >= channels ? prev[i - channels] : 0;
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        const pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        line[i] = (line[i] + pred) & 0xff;
      }
    }
    out.set(line, y * stride);
    prev = line;
  }
  return { width, height, channels, data: out, path };
}

/** 取 (x, y) 的 sRGB 三元组（越界钳到边界）。 */
export function pixelAt(img, x, y) {
  const cx = Math.max(0, Math.min(img.width - 1, Math.round(x)));
  const cy = Math.max(0, Math.min(img.height - 1, Math.round(y)));
  const i = (cy * img.width + cx) * img.channels;
  const d = img.data;
  if (img.channels >= 3) return [d[i], d[i + 1], d[i + 2]];
  return [d[i], d[i], d[i]];
}

/** 区域均值（含首尾），用于抵抗单像素噪点/抗锯齿。 */
export function meanColor(img, x0, y0, x1, y1) {
  const ax = Math.max(0, Math.min(img.width - 1, Math.round(Math.min(x0, x1))));
  const bx = Math.max(0, Math.min(img.width - 1, Math.round(Math.max(x0, x1))));
  const ay = Math.max(0, Math.min(img.height - 1, Math.round(Math.min(y0, y1))));
  const by = Math.max(0, Math.min(img.height - 1, Math.round(Math.max(y0, y1))));
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let y = ay; y <= by; y += 1) {
    for (let x = ax; x <= bx; x += 1) {
      const p = pixelAt(img, x, y);
      r += p[0];
      g += p[1];
      b += p[2];
      n += 1;
    }
  }
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
}

export const hexToRgb = (hex) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex).trim());
  if (!m) throw new Error(`不是 6 位 hex 色：${hex}`);
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
};

export const rgbToHex = ([r, g, b]) => "#" + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");

const toLinear = (v) => {
  const s = v / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};

/** WCAG 相对亮度（0–1）。 */
export function luminance([r, g, b]) {
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/** WCAG 对比度（1–21）。 */
export function contrast(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

/** sRGB → CIE Lab（D65 2°）。 */
export function rgbToLab([r, g, b]) {
  const R = toLinear(r);
  const G = toLinear(g);
  const B = toLinear(b);
  // sRGB → XYZ（D65）
  const x = (0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047;
  const y = 0.2126729 * R + 0.7151522 * G + 0.0721750 * B;
  const z = (0.0193339 * R + 0.1191920 * G + 0.9503041 * B) / 1.08883;
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** CIE76 色差。 */
export function deltaE76(a, b) {
  const la = rgbToLab(a);
  const lb = rgbToLab(b);
  return Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]);
}

/** 两帧同尺寸图在矩形内的「可辨像素」计数（任一通道差 > tol）。 */
export function diffCount(a, b, rect, tol = 8) {
  if (a.width !== b.width || a.height !== b.height) throw new Error("两帧尺寸不一致");
  const x0 = Math.max(0, Math.round(rect.x0 ?? rect.x));
  const y0 = Math.max(0, Math.round(rect.y0 ?? rect.y));
  const x1 = Math.min(a.width - 1, Math.round(rect.x1 ?? (rect.x + rect.w)));
  const y1 = Math.min(a.height - 1, Math.round(rect.y1 ?? (rect.y + rect.h)));
  let n = 0;
  let total = 0;
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const p = pixelAt(a, x, y);
      const q = pixelAt(b, x, y);
      total += 1;
      if (Math.abs(p[0] - q[0]) > tol || Math.abs(p[1] - q[1]) > tol || Math.abs(p[2] - q[2]) > tol) n += 1;
    }
  }
  return { changed: n, total, ratio: total ? n / total : 0 };
}
