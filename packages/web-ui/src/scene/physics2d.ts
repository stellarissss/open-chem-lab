/**
 * physics2d.ts — cannon-es 二维刚体世界（spec-011 第 1 步）
 *
 * 为什么是「2D 世界」而不是真 3D：本项目的主视图是 7° 俯视的正交 2.5D（`04` §一），
 * 玩家的操作面就是台面正立面。给碎片/塞子跑完整 3D 会引入大量看不见的自由度
 * （侧向滚出画面、绕 x/y 轴翻转后躺进台面），既贵又出戏。这里把世界约束在 XY 平面：
 *   linearFactor(1,1,0)  —— 只允许台面左右 + 上下
 *   angularFactor(0,0,1) —— 只允许绕观察者轴自转
 * 于是「玻璃碎片落台弹两下、塞子抛物飞出摔在台面上滚半圈」这类手感依然成立，
 * 而结果对黄金截图可复现。
 *
 * 单位：内部一律 **米**（cannon-es 的求解容差、休眠阈值都是按米制调的），
 * 出入口一律 **毫米**（与 Three 场景、器材事实层同口径）。换算只在边界发生。
 *
 * 本文件不产生任何化学数值，也不依赖 Three.js / zustand —— 可被测试直接 import。
 */
import {
  Body, Box, ContactMaterial, ConvexPolyhedron, Material, Plane, Quaternion, SAPBroadphase, Vec3, World,
} from "cannon-es";
import type { Point2 } from "../devicePhysics";

/** 固定物理步长：1/120 s。60 Hz 屏每帧 2 步，30 Hz 屏每帧 4 步。 */
export const PHYS_DT_S = 1 / 120;
/** 单帧最多补几步：掉帧到 30 Hz 以下时宁可让时间「变慢」，也不要一帧补 20 步把主线程卡死。 */
export const MAX_SUBSTEPS = 4;
const MM = 0.001;
/** 休眠助推：平滑速度低于此值（mm/s）且持续 `SETTLE_HOLD_S` 秒即判静止。 */
const SETTLE_EMA_MM_S = 75;
const SETTLE_HOLD_S = 0.55;

/** 碰撞分组：台面只与碎屑碰，碎屑只与台面碰（见 `Physics2D` 类注释「为什么碎屑互不碰撞」）。 */
const G_BENCH = 1;
const G_DEBRIS = 2;

/** 一个刚体的可视化位姿（毫米 / 弧度，与 Three 场景同口径）。 */
export interface BodyPose {
  x_mm: number;
  y_mm: number;
  /** 绕观察者轴（世界 z）的自转角，右手正向。 */
  rot_rad: number;
  asleep: boolean;
}

export interface BodyOptions {
  /** 质量 kg。0 = 静态（台面/器壁）。 */
  mass_kg?: number;
  /** 台面摩擦系数（玻璃 0.42 / 橡胶 0.85），缺省按玻璃。 */
  friction?: number;
  /** 恢复系数（弹跳）。玻璃落台 0.26，橡胶塞 0.34。 */
  restitution?: number;
  /** 初速 mm/s。 */
  vx_mm_s?: number;
  vy_mm_s?: number;
  /** 初始自转 rad/s。 */
  omega_rad_s?: number;
  /** 初始姿态角 rad（塞子被顶飞时随机翻转用）。 */
  rot_rad?: number;
  /** 深度偏移 mm：让同批碎片落在不同深度层，视觉上成「一摊」而不是严丝合缝的一层。 */
  z_mm?: number;
  /** 是否参与休眠（默认 true；飞行中的碎片靠休眠让帧率回落）。 */
  sleep?: boolean;
}

/**
 * 凸多边形 → 三棱柱刚体形状（薄片）。
 *
 * cannon-es 的 `ConvexPolyhedron` 要求：
 *  1. 顶点相对**形状质心**（否则 `computeNormals` 会抱怨法线朝内）；
 *  2. 每个面从外侧看是 **逆时针**（右手定则）。
 * Voronoi 单元本身是凸的，且 Sutherland–Hodgman 保持绕向（CCW），所以正面直接用，
 * 背面反序、侧面按 [j前, i前, i后, j后] 拼——这个次序算出来的法线正好是边的外法线。
 */
export function prismFromPolygon(points: readonly Point2[], thicknessMm: number): ConvexPolyhedron {
  const n = points.length;
  const cx = points.reduce((s, p) => s + p.x, 0) / n;
  const cy = points.reduce((s, p) => s + p.y, 0) / n;
  const halfT = Math.max(0.4, thicknessMm / 2) * MM;
  const verts: Vec3[] = [];
  for (const p of points) verts.push(new Vec3((p.x - cx) * MM, (p.y - cy) * MM, halfT));
  for (const p of points) verts.push(new Vec3((p.x - cx) * MM, (p.y - cy) * MM, -halfT));
  const faces: number[][] = [];
  const front = Array.from({ length: n }, (_, i) => i);
  faces.push(front);
  faces.push(front.map((i) => i + n).reverse());
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    faces.push([j, i, n + i, n + j]);
  }
  return new ConvexPolyhedron({ vertices: verts, faces });
}

/** 多边形质心（碎片刚体原点要落在这里，渲染时才不会「绕着角落转」）。 */
export function polygonCentroid(points: readonly Point2[]): Point2 {
  const n = Math.max(1, points.length);
  return {
    x: points.reduce((s, p) => s + p.x, 0) / n,
    y: points.reduce((s, p) => s + p.y, 0) / n,
  };
}

/**
 * 台面刚体的约束（碎片「落台」的下界）。
 * 台面 y = 0 是场景的地面基线；静态盒顶面正好贴到 y = 0，厚度给足免得高速碎片穿透。
 */
export interface Physics2DStats {
  bodies: number;
  substeps: number;
  awake: number;
}

export class Physics2D {
  readonly world: World;
  private readonly poses = new Map<string, BodyPose>();
  private readonly bodies = new Map<string, Body>();
  /** 休眠助推的平滑速度与静止累计时长 */
  private readonly settle = new Map<string, { ema: number; still: number }>();
  private readonly mats: { glass: Material; rubber: Material; bench: Material };
  private accumulator = 0;
  private lastSubsteps = 0;
  private benchHalfWidthMm = 0;
  private benchHalfDepthMm = 0;

  constructor() {
    this.world = new World();
    this.world.gravity.set(0, -9.81, 0);
    this.world.broadphase = new SAPBroadphase(this.world);
    this.world.allowSleep = true;
    // GSSolver 的迭代次数与容差（World.solver 的类型是基类 Solver，运行时才是 GSSolver）
    const solver = this.world.solver as unknown as { iterations: number; tolerance: number };
    solver.iterations = 20;   // 12 片薄片同时接触时 10 次迭代压不住穿透，20 次后 minY 稳定 ≥0
    solver.tolerance = 0.002;

    this.mats = {
      glass: new Material("glass"),
      rubber: new Material("rubber"),
      bench: new Material("bench"),
    };
    const add = (
      a: Material, b: Material, friction: number, restitution: number,
    ): void => {
      this.world.addContactMaterial(new ContactMaterial(a, b, { friction, restitution }));
    };
    add(this.mats.glass, this.mats.bench, 0.42, 0.26);
    add(this.mats.rubber, this.mats.bench, 0.85, 0.34);
    add(this.mats.glass, this.mats.glass, 0.30, 0.20);
    add(this.mats.glass, this.mats.rubber, 0.55, 0.24);
    add(this.mats.rubber, this.mats.rubber, 0.90, 0.30);
  }

  /**
   * 台面：一个**无限平面**半空间，法线朝上、过 y = 0。
   *
   * 为什么不用 Box：cannon-es 没有连续碰撞检测，4.2 m/s 的碎片在 1/120 s 里要走 35 mm，
   * 一个 2.2 mm 厚的薄片撞上去时 SAT 可能挑中侧面的接触法线，于是碎片被推向侧面、
   * 卡在板里抖个不停（实测 minY 会稳定停在 −20 mm 且永不休眠）。
   * 半空间的接触法线恒为 +y，穿透一定被顶出来；静态体加厚/加大都不需要了。
   */
  ensureBench(halfWidthMm = 1600, halfDepthMm = 1): void {
    void halfDepthMm;
    this.benchHalfWidthMm = halfWidthMm;
    this.benchHalfDepthMm = halfDepthMm;
    const same = this.bodies.get("bench");
    if (same) return;
    const body = new Body({ mass: 0, material: this.mats.bench, type: Body.STATIC });
    body.collisionFilterGroup = G_BENCH;
    body.collisionFilterMask = G_DEBRIS;
    body.addShape(new Plane());
    // Plane 的局部法线是 +z：绕 x 转 −90° 后指向世界 +y，平面过原点
    body.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    body.position.set(0, 0, 0);
    this.world.addBody(body);
    this.bodies.set("bench", body);
  }

  /**
   * 加一片预切玻璃碎片（多边形来自 `shardLayout`，坐标是器皿局部的毫米）。
   *
   * `centroidMm` 是**多边形质心**要落的台面位置（不是第一个顶点）：刚体原点就在形状质心，
   * 碎片才会绕自己转而不是绕角落甩。
   * `floorMm` 给出台面高度：碎片若本来有一半埋在地面以下（贴着器皿底部的那些），
   * 会被抬到刚好落在台面上——否则它会**卡在台面里**抖个不停，永远睡不着。
   */
  addShard(
    id: string, points: readonly Point2[], centroidMm: Point2,
    opts: BodyOptions & { floorMm?: number } = {},
  ): void {
    if (points.length < 3) return;
    const shape = prismFromPolygon(points, 2.2);
    const floor = opts.floorMm ?? 0;
    const minLocalY = Math.min(...points.map((p) => p.y));
    const cy = Math.max(centroidMm.y, floor - minLocalY + 0.5);
    this.attach(id, shape, { x: centroidMm.x, y: cy },
      { ...opts, restitution: opts.restitution ?? 0.26 }, this.mats.glass);
  }

  /** 加一个矩形刚体（胶塞/毛玻璃片/橡胶管：这些小件不值得上凸包）。 */
  addBoxBody(
    id: string,
    sizeMm: { w: number; h: number; d?: number },
    atMm: Point2,
    opts: BodyOptions & { material?: "glass" | "rubber" } = {},
  ): void {
    const shape = new Box(new Vec3(
      Math.max(0.5, sizeMm.w / 2) * MM,
      Math.max(0.5, sizeMm.h / 2) * MM,
      Math.max(0.5, (sizeMm.d ?? Math.min(sizeMm.w, sizeMm.h)) / 2) * MM,
    ));
    const mat = opts.material === "rubber" ? this.mats.rubber : this.mats.glass;
    this.attach(id, shape, atMm, opts, mat);
  }

  /**
   * 台面两侧的挡边（不可见，只在视觉范围外）。
   *
   * 用途是把碎片留在台面上：爆裂初速 1.2–4.2 m/s，无挡边时碎片会飞到 2 m 外、
   * 直接出画（实测最远 −1248 mm），玩家看到的是「炸完台面空了」。
   * 真实验室里台面两侧就是相邻工位/挡板，碎屑本来就撞在上面掉回来——
   * 这条挡边既符合现实，又让碎屑堆在残骸附近（04 §三「落地有接触阴影与滚动」）。
   */
  ensureWalls(halfWidthMm: number): void {
    if (this.bodies.has("wall_l")) return;
    const make = (id: string, xMm: number, yaw: number): void => {
      const body = new Body({ mass: 0, material: this.mats.bench, type: Body.STATIC });
      body.collisionFilterGroup = G_BENCH;
      body.collisionFilterMask = G_DEBRIS;
      body.addShape(new Plane());
      body.quaternion.setFromEuler(0, yaw, 0);
      body.position.set(xMm * MM, 0, 0);
      this.world.addBody(body);
      this.bodies.set(id, body);
    };
    make("wall_l", -halfWidthMm, Math.PI / 2);   // 法线 +x：挡住左侧
    make("wall_r", halfWidthMm, -Math.PI / 2);   // 法线 −x：挡住右侧
  }

  private attach(
    id: string, shape: ConvexPolyhedron | Box, atMm: Point2, opts: BodyOptions, mat: Material,
  ): void {
    this.remove(id);
    const mass = Math.max(0, opts.mass_kg ?? 0.01);
    const body = new Body({
      mass, shape, material: mat,
      linearDamping: 0.02,
      angularDamping: 0.16,
    });
    body.position.set(atMm.x * MM, atMm.y * MM, (opts.z_mm ?? 0) * MM);
    body.quaternion.copy(this.zQuat(opts.rot_rad ?? 0));
    body.velocity.set((opts.vx_mm_s ?? 0) * MM, (opts.vy_mm_s ?? 0) * MM, 0);
    body.angularVelocity.set(0, 0, opts.omega_rad_s ?? 0);
    // 二维约束：台面左右 + 上下，且只许绕观察者轴自转
    body.linearFactor.set(1, 1, 0);
    body.angularFactor.set(0, 0, 1);
    // 只与台面碰（不与其它碎屑碰）——这一条同时解决三件事：抖动不休眠、相互弹飞、碰撞对组合爆炸
    body.collisionFilterGroup = G_DEBRIS;
    body.collisionFilterMask = G_BENCH;
    body.allowSleep = opts.sleep !== false;
    body.sleepSpeedLimit = 0.07; // m/s：薄片碎片在接触抖动下速度不会真归零，70 mm/s 以下 + 0.4 s 静止即判入睡
    body.sleepTimeLimit = 0.4;
    this.world.addBody(body);
    this.bodies.set(id, body);
    this.poses.set(id, { x_mm: atMm.x, y_mm: atMm.y, rot_rad: opts.rot_rad ?? 0, asleep: false });
  }

  /** 只转 z 的四元数（避免每帧做完整 Euler 分解）。 */
  private zQuat(rot: number): Quaternion {
    const h = rot / 2;
    const q = new Quaternion();
    q.set(0, 0, Math.sin(h), Math.cos(h));
    return q;
  }

  remove(id: string): void {
    const body = this.bodies.get(id);
    if (body) {
      this.world.removeBody(body);
      this.bodies.delete(id);
    }
    this.poses.delete(id);
    this.settle.delete(id);
  }

  clear(keepBench = true): void {
    for (const id of [...this.bodies.keys()]) {
      if (keepBench && this.bodies.get(id)?.mass === 0) continue;
      this.remove(id);
    }
    if (!keepBench) this.benchHalfWidthMm = 0;
  }

  has(id: string): boolean { return this.bodies.has(id); }

  /** 推进世界：固定步长 + 累加器，单帧最多 `MAX_SUBSTEPS` 步。 */
  step(dtS: number): void {
    if (!(dtS > 0)) { this.lastSubsteps = 0; return; }
    this.accumulator = Math.min(this.accumulator + dtS, PHYS_DT_S * MAX_SUBSTEPS);
    let n = 0;
    while (this.accumulator >= PHYS_DT_S && n < MAX_SUBSTEPS) {
      this.world.step(PHYS_DT_S);
      this.accumulator -= PHYS_DT_S;
      n++;
    }
    // 追赶不上就丢掉余量：宁可慢一点，也不要越积越多（否则会出现「物理时间漂移」）
    if (n >= MAX_SUBSTEPS) this.accumulator = 0;
    this.lastSubsteps = n;
    this.settleAssist(PHYS_DT_S * n);
    this.syncPoses();
  }

  /**
   * 休眠助推（不是物理作弊，是薄片碎屑的必需品）。
   *
   * cannon 自带的休眠看的是**瞬时**速度：2.2 mm 厚的玻璃薄片在互相挤压时，
   * 每隔几步就会蹦出一次 100 mm/s 的接触尖峰，一次尖峰就把 SLEEPY 计时清零，
   * 于是实测「12 片碎片在台面上以 2 mm/s 缓慢蠕动，10 秒后仍然全部醒着」——
   * 帧率永远回不去。这里改成对**平滑速度**判静止：尖峰被 EMA 吸收，
   * 真正在滚的碎片仍然很快（EMA ≥ 60 mm/s），会继续动。
   * 残余蠕动 ~2 mm/s 在 0.75 px/mm 的视图下是 1.5 px/s，肉眼不可见。
   */
  private settleAssist(dtS: number): void {
    if (!(dtS > 0)) return;
    for (const [id, body] of this.bodies) {
      if (id === "bench" || body.sleepState === Body.SLEEPING) continue;
      const speed = body.velocity.length() * 1000 + Math.abs(body.angularVelocity.z) * 30;
      const prev = this.settle.get(id);
      const ema = prev ? prev.ema * 0.85 + speed * 0.15 : speed;
      const still = ema < SETTLE_EMA_MM_S ? (prev?.still ?? 0) + dtS : 0;
      this.settle.set(id, { ema, still });
      if (still >= SETTLE_HOLD_S) {
        body.sleep();
        this.settle.delete(id);
      }
    }
  }

  private syncPoses(): void {
    for (const [id, body] of this.bodies) {
      if (id === "bench") continue;
      const p = this.poses.get(id);
      if (!p) continue;
      const q = body.quaternion;
      p.x_mm = body.position.x / MM;
      p.y_mm = body.position.y / MM;
      // 纯 z 旋转下 q = (0, 0, sin(θ/2), cos(θ/2))，这比 toEuler 稳（无万向锁退化）
      p.rot_rad = 2 * Math.atan2(q.z, q.w);
      p.asleep = body.sleepState === Body.SLEEPING;
    }
  }

  pose(id: string): BodyPose | undefined { return this.poses.get(id); }

  /** 遍历所有非台面刚体的位姿（渲染同步用）。 */
  eachPose(fn: (id: string, pose: BodyPose) => void): void {
    for (const [id, p] of this.poses) if (id !== "bench") fn(id, p);
  }

  get stats(): Physics2DStats {
    let awake = 0;
    let dynamic = 0;
    for (const b of this.bodies.values()) {
      if (b.mass <= 0) continue;
      dynamic++;
      if (b.sleepState !== Body.SLEEPING) awake++;
    }
    return { bodies: dynamic, substeps: this.lastSubsteps, awake };
  }

  /** 调试/门禁：某刚体的动能 J（碎片全部入睡即「已静止」）。 */
  kineticEnergyJ(id: string): number {
    const b = this.bodies.get(id);
    if (!b) return 0;
    const v = b.velocity.length();
    const w = b.angularVelocity.z;
    // 薄片绕 z 的转动惯量按 mr²/2 粗估（r 取包围球半径）
    const r = b.shapes[0]?.boundingSphereRadius ?? 0.01;
    return 0.5 * b.mass * v * v + 0.5 * (0.5 * b.mass * r * r) * w * w;
  }

  dispose(): void {
    this.clear(false);
    this.world.bodies.length = 0;
  }
}
