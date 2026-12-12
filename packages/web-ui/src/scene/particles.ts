/**
 * particles.ts — 气泡 / 蒸汽 / 溅落粒子（GPU 实例化，04 §五/§九）
 *
 * 粒子只是现象的**表现**：数量与速度由求解指令（gas_bubble / boiling / splash）驱动，
 * 无状态源时不生成（诚实计算红线）。
 */
import {
  AdditiveBlending, BufferAttribute, BufferGeometry, CanvasTexture, Color, Float32BufferAttribute,
  Group, InstancedMesh, LatheGeometry, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial,
  PointLight, Points, PointsMaterial, Quaternion, SphereGeometry, SRGBColorSpace, Vector2, Vector3,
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


/**
 * 金属焰（钠/钾入水）：一簇在液面上跳动的火苗。
 *
 * 为什么单独做：焰色是**发射现象**，不是温度场的一部分。
 * 火焰的存在由状态层给（谁在反应、产气多快），颜色由求解侧按该元素的发射谱线经 CIE
 * 管线算出（与溶液色同一份匹配函数），这里只负责「看起来在烧」——不持有任何颜色常数。
 *
 * 造型与配色上的三个决定（都被截图验收打回过）：
 * 1. **不用加法混合**：这套画风的背景是米白墙面，加法混合在亮底上等于没加（250+50 仍是 255），
 *    火焰会彻底消失。焰在白墙上之所以可见，是因为它**比周围更饱和**，不是因为更亮。
 * 2. **不用圆锥**：圆锥是个「帽子」，一眼假。用旋成的水滴（底部圆钝、腰最宽、尖端收细），
 *    顶点色由下往上从橙红过渡到亮黄，才像火。
 * 3. 焰根**压在液面上**（-1 mm），不是悬在半空；再叠一层更小更亮的内焰当芯。
 */
function flameProfile(): Vector2[] {
  // x = 半径、y = 高度（都归一化到 1，用时按毫米缩放）
  return [
    new Vector2(0.00, 0.00),
    new Vector2(0.30, 0.02),
    new Vector2(0.58, 0.09),
    new Vector2(0.84, 0.22),
    new Vector2(0.96, 0.36),
    new Vector2(0.86, 0.54),
    new Vector2(0.62, 0.72),
    new Vector2(0.36, 0.86),
    new Vector2(0.16, 0.94),
    new Vector2(0.05, 0.985),
    new Vector2(0.00, 1.00),
  ];
}

function flameGeometry(segments = 18): BufferGeometry {
  const geo = new LatheGeometry(flameProfile(), segments);
  // 顶点色：底部橙红 → 中段金 → 尖端亮黄白（按高度插值，不依赖贴图）
  const pos = geo.getAttribute("position");
  const colors = new Float32Array(pos.count * 3);
  // 顶点色只给**明度**梯度（焰根暗、焰尖亮），色相由材质色（= 发射色）乘上来。
  // 若顶点色自带橙红，紫色焰会被乘成暗红——那等于在几何里写死了一个色相。
  const stops = [
    { y: 0.00, c: new Color("#9e9e9e") },
    { y: 0.35, c: new Color("#c4c4c4") },
    { y: 0.70, c: new Color("#e8e8e8") },
    { y: 1.00, c: new Color("#ffffff") },
  ];
  const tmp = new Color();
  for (let i = 0; i < pos.count; i++) {
    const y = Math.max(0, Math.min(1, pos.getY(i)));
    let k = 0;
    while (k < stops.length - 2 && y > stops[k + 1]!.y) k++;
    const a = stops[k]!, b = stops[k + 1]!;
    const f = b.y > a.y ? (y - a.y) / (b.y - a.y) : 0;
    tmp.copy(a.c).lerp(b.c, f);
    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }
  geo.setAttribute("color", new Float32BufferAttribute(colors, 3));
  return geo;
}

export class FlameJet {
  readonly group = new Group();
  private readonly outer: Mesh;
  private readonly inner: Mesh;
  private readonly light: PointLight;
  private readonly outerMat: MeshBasicMaterial;
  private readonly innerMat: MeshBasicMaterial;
  private intensity = 0;

  constructor() {
    // toneMapped: false —— 焰是发光体，不是被照亮的表面。ACES 会把满亮度的橙压成奶粉色
    // （实测钠焰 #ff8600 经 ACES 后 ≈ 三文鱼色），关掉后屏上颜色才等于发射色。
    this.outerMat = new MeshBasicMaterial({
      vertexColors: true, transparent: true, opacity: 0, depthWrite: false, side: 2, toneMapped: false,
    });
    this.innerMat = new MeshBasicMaterial({
      color: new Color("#fff6cf"), transparent: true, opacity: 0, depthWrite: false, side: 2, toneMapped: false,
    });
    this.outer = new Mesh(flameGeometry(18), this.outerMat);
    this.inner = new Mesh(flameGeometry(14), this.innerMat);
    // 内焰必须画在外焰之后：同是半透明，按距离排序会把芯盖掉
    this.outer.renderOrder = 1;
    this.inner.renderOrder = 2;
    this.outer.position.y = 0;
    this.inner.position.y = 0;
    this.light = new PointLight(new Color("#ffb43a"), 0, 140, 2);
    this.light.position.y = 8;
    this.group.add(this.outer, this.inner, this.light);
    this.group.visible = false;
    // 焰是发光体，不该被描成黑边 → 走 layer 1（主场景可见、边缘 pass 不可见）
    this.group.traverse((o) => o.layers.set(1));
  }

  /**
   * @param dt 秒；@param intensity 0..1（产气强度）；@param scaleMm 焰的基准高度 mm
   * @param yMm 焰根位置（液面）；@param color 发射谱线算出的焰色（rgb 十六进制）
   */
  update(dt: number, intensity: number, scaleMm: number, yMm: number, color: string, timeS: number): void {
    // 起焰/收焰都不许瞬移：0.12 s 的时间常数，像真的点着和熄灭
    const k = 1 - Math.exp(-dt / 0.12);
    this.intensity += (Math.max(0, Math.min(1, intensity)) - this.intensity) * k;
    const on = this.intensity > 0.03;
    this.group.visible = on;
    if (!on) return;
    // 火苗抖动：两个不同频率的正弦叠加，避免机械的周期感
    const flick = 0.80 + 0.14 * Math.sin(timeS * 17.3) + 0.06 * Math.sin(timeS * 41.7 + 1.3);
    const h = scaleMm * (0.85 + 0.55 * this.intensity) * flick;
    const w = scaleMm * 0.42 * (0.75 + 0.35 * this.intensity);
    this.outer.scale.set(w, h, w);
    this.inner.scale.set(w * 0.58, h * 0.68, w * 0.58);
    // 焰根压在液面上 1 mm：火是从液面长出来的，不是浮在上面
    this.group.position.set(Math.sin(timeS * 3.1) * 0.8, yMm - 1, 0);
    const c = new Color(color);
    // 发射色是「物理亮度」口径（_EMIT_WHITE 基准），直接画在米白墙前会读成一块暗褐色颜料。
    // 显示时归一到满亮度（最大通道 = 1）：**只动亮度、不动色相**，与「色度只由谱线决定」一致。
    const peak = Math.max(c.r, c.g, c.b);
    if (peak > 0.02) c.multiplyScalar(1 / peak);
    // 外焰 = 明度梯度（顶点灰）× 焰色；内焰 = 焰色向白提亮 3%。
    // 注意：Color.lerp 走**线性空间**，向白提 0.3 会加进大量蓝，屏上变成三文鱼色而不是火焰，
    // 所以只提 3%——「芯更白」靠光晕与强度，不靠把颜色洗淡。
    this.outerMat.color.copy(c);
    this.innerMat.color.copy(c).lerp(new Color("#ffffff"), 0.03);
    this.outerMat.opacity = 0.95 * this.intensity;
    this.innerMat.opacity = 0.92 * this.intensity;
    this.light.color.copy(c);
    this.light.intensity = 30 * this.intensity;
  }

  dispose(): void {
    this.outer.geometry.dispose();
    this.inner.geometry.dispose();
    this.outerMat.dispose();
    this.innerMat.dispose();
  }
}

/** 溅落粒子池：水流落点处飞溅（splash / 倾倒），受重力、短生命周期。 */export class SplashPool {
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
