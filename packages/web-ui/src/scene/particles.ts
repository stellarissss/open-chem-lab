/**
 * particles.ts — 气泡 / 蒸汽 / 溅落粒子（GPU 实例化，04 §五/§九）
 *
 * 粒子只是现象的**表现**：数量与速度由求解指令（gas_bubble / boiling / splash）驱动，
 * 无状态源时不生成（诚实计算红线）。
 */
import {
  AdditiveBlending, BufferAttribute, BufferGeometry, CanvasTexture, Color, InstancedMesh,
  Matrix4, MeshStandardMaterial, Points, PointsMaterial, Quaternion, SphereGeometry,
  SRGBColorSpace, Vector3,
} from "three";

const dummy = new Matrix4();
const tmpPos = new Vector3();
const tmpScale = new Vector3();
const tmpQuat = new Quaternion();

function steamTexture(): CanvasTexture {
  const size = 64;
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(size / 2, size / 2, 1, size / 2, size / 2, size / 2);
  g.addColorStop(0, "rgba(255,255,255,0.85)");
  g.addColorStop(0.5, "rgba(255,255,255,0.28)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

/** 容器内气泡：从底部生成、上升、到液面破裂。 */
export class BubbleField {
  readonly mesh: InstancedMesh;
  private readonly px: Float32Array;
  private readonly pz: Float32Array;
  private readonly py: Float32Array;
  private readonly pr: Float32Array;
  private readonly speed: Float32Array;
  private readonly phase: Float32Array;
  private active = 0;

  constructor(private readonly capacity: number) {
    const mat = new MeshStandardMaterial({
      color: new Color("#ffffff"), roughness: 0.05, metalness: 0,
      transparent: true, opacity: 0.86, depthWrite: false,
      emissive: new Color("#f2fbff"), emissiveIntensity: 0.55,
    });
    this.mesh = new InstancedMesh(new SphereGeometry(1, 8, 6), mat, capacity);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.px = new Float32Array(capacity);
    this.pz = new Float32Array(capacity);
    this.py = new Float32Array(capacity);
    this.pr = new Float32Array(capacity);
    this.speed = new Float32Array(capacity);
    this.phase = new Float32Array(capacity);
  }

  private spawn(i: number, radius: number, bottom: number, top: number, boiling: number): void {
    const a = Math.random() * Math.PI * 2;
    const r = Math.sqrt(Math.random()) * radius * 0.8;
    this.px[i] = Math.cos(a) * r;
    this.pz[i] = Math.sin(a) * r;
    this.py[i] = bottom + Math.random() * Math.max(1, (top - bottom) * 0.12);
    this.pr[i] = boiling > 0 ? 1.5 + Math.random() * 2.6 : 0.8 + Math.random() * 1.3;
    this.speed[i] = boiling > 0 ? 95 + Math.random() * 85 : 26 + Math.random() * 40;
    this.phase[i] = Math.random() * Math.PI * 2;
  }

  /**
   * @param intensity 0..1 气泡强度；@param boiling 0..1 沸腾强度
   * @param radius 内腔半径 mm；@param bottom/top 液面高度范围 mm
   */
  update(dt: number, intensity: number, boiling: number, radius: number, bottom: number, top: number, timeS: number): void {
    const density = Math.min(1, intensity * 0.75 + boiling * 1.1);
    const target = Math.round(this.capacity * density);
    if (target > this.active) {
      for (let i = this.active; i < target; i++) this.spawn(i, radius, bottom, top, boiling);
    }
    this.active = target;
    this.mesh.count = target;
    if (target === 0) return;

    const span = Math.max(2, top - bottom);
    for (let i = 0; i < target; i++) {
      this.py[i]! += this.speed[i]! * dt;
      if (this.py[i]! > top) this.spawn(i, radius, bottom, top, boiling);
      const y = this.py[i]!;
      const shrink = Math.min(1, (top - y) / (span * 0.12) + 0.25);
      const wobble = Math.sin(timeS * 3.2 + this.phase[i]!) * 0.5;
      const s = this.pr[i]! * shrink;
      dummy.compose(
        tmpPos.set(this.px[i]! + wobble, y, this.pz[i]!),
        tmpQuat.identity(),
        tmpScale.set(s, s, s),
      );
      this.mesh.setMatrixAt(i, dummy);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as MeshStandardMaterial).dispose();
  }
}

/** 液体上方的蒸汽（沸腾时）：低透明度粒子缓慢上升消散。 */
export class SteamField {
  readonly points: Points;
  private readonly pos: Float32Array;
  private readonly life: Float32Array;
  private readonly phase: Float32Array;
  private readonly speed: Float32Array;
  private readonly max: number;

  constructor(max = 42) {
    this.max = max;
    this.pos = new Float32Array(max * 3);
    this.life = new Float32Array(max);
    this.phase = new Float32Array(max);
    this.speed = new Float32Array(max);
    for (let i = 0; i < max; i++) {
      this.phase[i] = Math.random() * Math.PI * 2;
      this.speed[i] = 26 + Math.random() * 34;
      this.life[i] = Math.random();
    }
    const geo = new BufferGeometry();
    geo.setAttribute("position", new BufferAttribute(this.pos, 3));
    const mat = new PointsMaterial({
      map: steamTexture(), transparent: true, opacity: 0, depthWrite: false,
      // 正交相机下 sizeAttenuation 会把点缩到 1–2 px（几乎不可见）；蒸汽按屏幕像素定尺寸
      size: 15, sizeAttenuation: false, blending: AdditiveBlending, color: new Color("#ffffff"),
    });
    this.points = new Points(geo, mat);
    this.points.frustumCulled = false;
    // 点精灵走 layer 1：主场景可见、边缘 pass 不可见（见 outline.ts render）
    this.points.layers.set(1);
  }

  update(dt: number, intensity: number, radius: number, topY: number, timeS: number): void {
    const mat = this.points.material as PointsMaterial;
    mat.opacity = Math.min(0.5, intensity * 0.55);
    this.points.visible = intensity > 0.02;
    if (!this.points.visible) return;
    for (let i = 0; i < this.max; i++) {
      this.life[i]! += dt * (0.35 + intensity * 0.4);
      if (this.life[i]! > 1) {
        this.life[i] = 0;
        const a = Math.random() * Math.PI * 2;
        const r = Math.sqrt(Math.random()) * radius * 0.6;
        this.pos[i * 3] = Math.cos(a) * r;
        this.pos[i * 3 + 1] = topY;
        this.pos[i * 3 + 2] = Math.sin(a) * r;
      }
      this.pos[i * 3 + 1]! += this.speed[i]! * dt * (1 + this.life[i]! * 0.8);
      this.pos[i * 3]! += Math.sin(timeS * 1.4 + this.phase[i]!) * 3 * dt;
    }
    this.points.geometry.attributes.position!.needsUpdate = true;
  }

  dispose(): void {
    this.points.geometry.dispose();
    (this.points.material as PointsMaterial).dispose();
  }
}

/** 溅落粒子池：水流落点处飞溅（splash / 倾倒），受重力、短生命周期。 */
export class SplashPool {
  readonly mesh: InstancedMesh;
  private readonly p: Float32Array;
  private readonly v: Float32Array;
  private readonly life: Float32Array;
  private readonly size: Float32Array;
  private readonly max: number;
  private readonly material: MeshStandardMaterial;
  private cursor = 0;

  constructor(max = 160) {
    this.max = max;
    this.p = new Float32Array(max * 3);
    this.v = new Float32Array(max * 3);
    this.life = new Float32Array(max);
    this.size = new Float32Array(max);
    this.material = new MeshStandardMaterial({
      color: new Color("#e2f1f5"), roughness: 0.1, metalness: 0,
      transparent: true, opacity: 0.82, depthWrite: false,
    });
    this.mesh = new InstancedMesh(new SphereGeometry(1, 6, 4), this.material, max);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
  }

  /** 在落点喷出若干液滴。 */
  burst(origin: Vector3, strength: number, count = 4): void {
    const n = Math.min(count, 12);
    for (let k = 0; k < n; k++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % this.max;
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * 2.2;
      this.p[i * 3] = origin.x + Math.cos(a) * r;
      this.p[i * 3 + 1] = origin.y;
      this.p[i * 3 + 2] = origin.z + Math.sin(a) * r;
      const sp = 24 + Math.random() * 46 * Math.max(0.4, strength);
      this.v[i * 3] = Math.cos(a) * sp * 0.5;
      this.v[i * 3 + 1] = 30 + Math.random() * 50;
      this.v[i * 3 + 2] = Math.sin(a) * sp * 0.5;
      this.life[i] = 0.55 + Math.random() * 0.35;
      this.size[i] = 0.5 + Math.random() * 1.1;
    }
  }

  update(dt: number, gravity = 980): void {
    let maxAlive = 0;
    for (let i = 0; i < this.max; i++) {
      if (this.life[i]! <= 0) {
        // 已死粒子压成 0 尺寸：否则会保留上一次的矩阵残影（池子回绕时尤其明显）
        dummy.compose(tmpPos.set(0, -999, 0), tmpQuat.identity(), tmpScale.set(0, 0, 0));
        this.mesh.setMatrixAt(i, dummy);
        continue;
      }
      this.life[i]! -= dt;
      this.v[i * 3 + 1]! -= gravity * dt;
      this.p[i * 3]! += this.v[i * 3]! * dt;
      this.p[i * 3 + 1]! += this.v[i * 3 + 1]! * dt;
      this.p[i * 3 + 2]! += this.v[i * 3 + 2]! * dt;
      const s = this.size[i]! * Math.max(0, Math.min(1, this.life[i]! * 2));
      dummy.compose(
        tmpPos.set(this.p[i * 3]!, this.p[i * 3 + 1]!, this.p[i * 3 + 2]!),
        tmpQuat.identity(),
        tmpScale.set(s, s, s),
      );
      this.mesh.setMatrixAt(i, dummy);
      maxAlive = i + 1;
    }
    this.mesh.count = maxAlive;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}
