/**
 * physics2d.ts — rapier2d 台面刚体世界（04 §二.5、arch/physics.md §一）
 *
 * 为什么是「2D 世界」而不是真 3D：主视图是 7° 俯视的正交 2.5D，玩家的操作面
 * 就是台面正立面。给碎片/容器跑完整 3D 会引入大量看不见的自由度（侧向滚出画面、
 * 绕 x/y 翻转后躺进台面），既贵又出戏。世界约束在 XY 平面：x 左右、y 上下、绕 z 自转；
 * 前后（z）只决定绘制顺序，不参与碰撞。
 *
 * 单位：内部一律 **米**（rapier 的求解容差与休眠阈值按米制调），出入口一律 **毫米**。
 * 换算只在边界发生。
 *
 * 本文件不产生化学数值，也不依赖 Three.js / zustand —— 可被测试直接 import。
 * 化学后果只通过两个出口交给状态层：`onSpill`（洒液）与 `onBreak`（跌碎）。
 */
import RAPIER from "@dimforge/rapier2d-compat";
import type { Point2 } from "../devicePhysics";

/** 固定物理步长：1/120 s。 */
export const PHYS_DT_S = 1 / 120;
/** 单帧最多补几步：掉帧时宁可让时间变慢，也不要一帧补 20 步把主线程卡死。 */
export const MAX_SUBSTEPS = 4;
const MM = 0.001;
/** 休眠助推：平滑速度低于此值（mm/s）且持续 `SETTLE_HOLD_S` 秒即判静止。 */
const SETTLE_EMA_MM_S = 75;
const SETTLE_HOLD_S = 0.55;
/** 地面：y = −870 mm 视为「落地」（台面高 900，柜体踢脚以下）。 */
export const FLOOR_Y_MM = -870;

const G_BENCH = 0b0001;
const G_DEBRIS = 0b0010;
const G_ITEM = 0b0100;
const groups = (member: number, filter: number): number => (member << 16) | filter;

let wasmReady = false;
let wasmInit: Promise<void> | null = null;

/**
 * 初始化 WASM（每页一次）。必须在构造 `Physics2D` 之前 await；
 * 之后所有世界同步创建，API 保持同步，便于测试与渲染循环。
 */
export async function initPhysics(): Promise<void> {
  if (wasmReady) return;
  if (!wasmInit) {
    wasmInit = RAPIER.init().then(() => { wasmReady = true; });
  }
  await wasmInit;
}

export function physicsReady(): boolean { return wasmReady; }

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
  friction?: number;
  restitution?: number;
  vx_mm_s?: number;
  vy_mm_s?: number;
  omega_rad_s?: number;
  rot_rad?: number;
  z_mm?: number;
  sleep?: boolean;
}

/** 台面实体：容器 / 器材 / 工具 / 固体罐（04 §2.1）。 */
export interface RigidItemSpec {
  id: string;
  /** 底面中心（mm） */
  x_mm: number;
  /** 底面高度（mm；支撑面上就是支撑面顶） */
  y_mm: number;
  width_mm: number;
  height_mm: number;
  mass_kg: number;
  /** 形状：圆柱容器用圆角盒、细杆用胶囊、箱式器材用矩形 */
  shape?: "box" | "capsule";
  friction?: number;
  restitution?: number;
  /** 容器才有：液体体积/内半径/瓶口高度，用于倾覆洒液 */
  liquid?: { volume_mL: number; inner_radius_mm: number; rim_height_mm: number };
  /** 拖动中（运动学体） */
  dragging?: boolean;
}

export interface RigidHooks {
  /** 洒液出口：物理层只报「洒了多少」，扣账由状态层做（arch/physics.md §1.4） */
  onSpill?: (id: string, volume_mL: number, reason: "tip") => void;
  /** 跌碎出口：从台面以上跌到地面 */
  onBreak?: (id: string, cause: "fall") => void;
}

export interface Physics2DStats {
  bodies: number;
  substeps: number;
  awake: number;
}

interface ItemRec {
  spec: RigidItemSpec;
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  prevVy: number;
  tipped: boolean;
  spillAcc: number;
}

/** 凸多边形质心（碎片刚体原点要落在这里，渲染时才不会「绕着角落转」）。 */
export function polygonCentroid(points: readonly Point2[]): Point2 {
  const n = Math.max(1, points.length);
  return {
    x: points.reduce((s, p) => s + p.x, 0) / n,
    y: points.reduce((s, p) => s + p.y, 0) / n,
  };
}

/**
 * 凸多边形顶点（米，相对质心）。rapier 用 `ColliderDesc.convexHull` 直接吃这个数组；
 * 保留旧导出名是为了已有碎片测试不必改调用点。
 */
export function prismFromPolygon(points: readonly Point2[], thicknessMm = 2.2): Float32Array {
  const c = polygonCentroid(points);
  void thicknessMm;
  const out = new Float32Array(points.length * 2);
  points.forEach((p, i) => {
    out[i * 2] = (p.x - c.x) * MM;
    out[i * 2 + 1] = (p.y - c.y) * MM;
  });
  return out;
}

export class Physics2D {
  readonly world: RAPIER.World;
  private readonly poses = new Map<string, BodyPose>();
  private readonly bodies = new Map<string, RAPIER.RigidBody>();
  private readonly debris = new Set<string>();
  private readonly items = new Map<string, ItemRec>();
  private readonly hooks: RigidHooks;
  private readonly settle = new Map<string, { ema: number; still: number }>();
  private accumulator = 0;
  private lastSubsteps = 0;

  constructor(hooks: RigidHooks = {}) {
    if (!wasmReady) {
      throw new Error("rapier 未初始化：先 await initPhysics()");
    }
    this.hooks = hooks;
    this.world = new RAPIER.World({ x: 0, y: -9.81 });
    this.world.timestep = PHYS_DT_S;
  }

  /** 台面：静态盒，顶面 y = 0；左右挡边把碎片留在画面内。 */
  ensureBench(halfWidthMm = 900): void {
    if (this.bodies.has("bench")) return;
    const ground = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.5),
    );
    const col = this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(halfWidthMm * MM + 0.5, 0.5)
        .setFriction(0.42).setRestitution(0.15)
        .setCollisionGroups(groups(G_BENCH, G_BENCH | G_DEBRIS | G_ITEM)),
      ground,
    );
    void col;
    this.bodies.set("bench", ground);
    this.poses.set("bench", { x_mm: 0, y_mm: 0, rot_rad: 0, asleep: true });
  }

  ensureWalls(halfWidthMm: number): void {
    if (this.bodies.has("wall_l")) return;
    const make = (id: string, xMm: number): void => {
      const b = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(xMm * MM, 1));
      this.world.createCollider(
        RAPIER.ColliderDesc.cuboid(0.05, 2).setFriction(0.5)
          .setCollisionGroups(groups(G_BENCH, G_DEBRIS | G_ITEM)),
        b,
      );
      this.bodies.set(id, b);
      this.poses.set(id, { x_mm: xMm, y_mm: 1000, rot_rad: 0, asleep: true });
    };
    make("wall_l", -halfWidthMm);
    make("wall_r", halfWidthMm);
  }

  /* ------------------------------ 碎片 ------------------------------ */

  addShard(
    id: string, points: readonly Point2[], centroidMm: Point2,
    opts: BodyOptions & { floorMm?: number } = {},
  ): void {
    if (points.length < 3) return;
    this.remove(id);
    const verts = prismFromPolygon(points, 2.2);
    const floor = opts.floorMm ?? 0;
    const minLocalY = Math.min(...points.map((p) => p.y));
    const y = Math.max(centroidMm.y, floor - minLocalY + 0.5);
    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(centroidMm.x * MM, y * MM)
        .setRotation(opts.rot_rad ?? 0)
        .setLinearDamping(0.02).setAngularDamping(0.16)
        .setCanSleep(opts.sleep !== false),
    );
    body.setLinvel({ x: (opts.vx_mm_s ?? 0) * MM, y: (opts.vy_mm_s ?? 0) * MM }, true);
    body.setAngvel(opts.omega_rad_s ?? 0, true);
    const desc = RAPIER.ColliderDesc.convexHull(verts);
    if (!desc) { this.world.removeRigidBody(body); return; }
    desc.setMass(Math.max(0.001, opts.mass_kg ?? 0.01))
      .setFriction(opts.friction ?? 0.42)
      .setRestitution(opts.restitution ?? 0.26)
      .setCollisionGroups(groups(G_DEBRIS, G_BENCH));
    this.world.createCollider(desc, body);
    this.bodies.set(id, body);
    this.debris.add(id);
    this.poses.set(id, { x_mm: centroidMm.x, y_mm: y, rot_rad: opts.rot_rad ?? 0, asleep: false });
  }

  addBoxBody(
    id: string,
    sizeMm: { w: number; h: number; d?: number },
    atMm: Point2,
    opts: BodyOptions & { material?: "glass" | "rubber" } = {},
  ): void {
    this.remove(id);
    const w = Math.max(1, sizeMm.w);
    const h = Math.max(1, sizeMm.h);
    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(atMm.x * MM, atMm.y * MM)
        .setRotation(opts.rot_rad ?? 0)
        .setLinearDamping(0.02).setAngularDamping(0.16)
        .setCanSleep(opts.sleep !== false),
    );
    body.setLinvel({ x: (opts.vx_mm_s ?? 0) * MM, y: (opts.vy_mm_s ?? 0) * MM }, true);
    body.setAngvel(opts.omega_rad_s ?? 0, true);
    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid((w / 2) * MM, (h / 2) * MM)
        .setMass(Math.max(0.001, opts.mass_kg ?? 0.01))
        .setFriction(opts.friction ?? (opts.material === "rubber" ? 0.85 : 0.42))
        .setRestitution(opts.restitution ?? (opts.material === "rubber" ? 0.34 : 0.26))
        .setCollisionGroups(groups(G_DEBRIS, G_BENCH)),
      body,
    );
    this.bodies.set(id, body);
    this.debris.add(id);
    this.poses.set(id, { x_mm: atMm.x, y_mm: atMm.y, rot_rad: opts.rot_rad ?? 0, asleep: false });
  }

  /* ------------------------------ 台面实体 ------------------------------ */

  /**
   * 增/改一件台面实体。同一 id 重复调用只更新位姿与形状（不重建刚体），
   * 这样每帧同步 store 不会把正在下落的物体「瞬移」回原位。
   */
  upsertItem(spec: RigidItemSpec): void {
    const cur = this.items.get(spec.id);
    const w = Math.max(4, spec.width_mm);
    const h = Math.max(4, spec.height_mm);
    if (cur) {
      cur.spec = spec;
      const body = cur.body;
      if (spec.dragging) {
        body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
      } else if (body.bodyType() === RAPIER.RigidBodyType.KinematicPositionBased) {
        body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
      }
      return;
    }
    const shape = spec.shape ?? "box";
    const desc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(spec.x_mm * MM, (spec.y_mm + h / 2) * MM)
      .setLinearDamping(0.05).setAngularDamping(0.20)
      .setCanSleep(true);
    const body = this.world.createRigidBody(desc);
    if (spec.dragging) body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
    const colDesc = shape === "capsule"
      ? RAPIER.ColliderDesc.capsule(Math.max(0.002, (h / 2 - w / 2) * MM), (w / 2) * MM)
      : RAPIER.ColliderDesc.roundCuboid((w / 2) * MM, (h / 2) * MM, Math.min(2, w / 4) * MM);
    colDesc.setMass(Math.max(0.005, spec.mass_kg))
      .setFriction(spec.friction ?? 0.42)
      .setRestitution(spec.restitution ?? 0.15)
      .setCollisionGroups(groups(G_ITEM, G_BENCH | G_ITEM));
    const collider = this.world.createCollider(colDesc, body);
    this.items.set(spec.id, {
      spec, body, collider, prevVy: 0, tipped: false, spillAcc: 0,
    });
    this.poses.set(spec.id, { x_mm: spec.x_mm, y_mm: spec.y_mm, rot_rad: 0, asleep: false });
  }

  /** 拖动：运动学体跟手，撞到谁就按质量比推谁（04 §3.4）。 */
  dragItem(id: string, xMm: number, yMm: number): void {
    const rec = this.items.get(id);
    if (!rec) return;
    const h = rec.spec.height_mm;
    if (rec.body.bodyType() !== RAPIER.RigidBodyType.KinematicPositionBased) {
      rec.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
    }
    rec.body.setNextKinematicTranslation({ x: xMm * MM, y: (yMm + h / 2) * MM });
  }

  /** 松手：交还重力。落点无支撑就自己掉（不允许瞬移回台面）。 */
  releaseItem(id: string, xMm: number, yMm: number): void {
    const rec = this.items.get(id);
    if (!rec) return;
    const h = rec.spec.height_mm;
    rec.body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    rec.body.setTranslation({ x: xMm * MM, y: (yMm + h / 2) * MM }, true);
    rec.body.setLinvel({ x: 0, y: 0 }, true);
    rec.body.setAngvel(0, true);
    rec.tipped = false;
    rec.spec.dragging = false;
    rec.spec.x_mm = xMm;
    rec.spec.y_mm = yMm;
  }

  /**
   * 把某件推倒：在瓶口高度施加**水平冲量**（04 §3.5 判据③：外力作用于重心上方 > 60% 高度）。
   *
   * 冲量不是拍脑袋的系数，而是按「重心抬过支撑边所需能量」反解：
   * 绕支撑边的转动惯量 I = m(w²+h²)/12 + m·r²（平行轴，r 为重心到支撑边距离），
   * 抬升 Δh = r − h/2，所需角动量 L = √(2·I·m·g·Δh)，冲量 J = 1.35·L / 力臂。
   * 1.35 是余量：刚好越过临界点会让瓶子在边上「犹豫」几秒，观感像卡住。
   *
   * 为什么不是纯角冲量：旧实现 `applyTorqueImpulse(0.35·m)` 换算成角速度约 175 rad/s，
   * 瓶子像被抽了一鞭子，飞出 400 mm 还转体两周——那是「弹飞」，不是「倒」。
   * 矮胖烧杯所需的冲量比细高瓶大 3 倍，固定系数必然一边推飞、一边推不动。
   */
  tipOver(id: string): void {
    const rec = this.items.get(id);
    if (!rec) return;
    // 拖动中的件是运动学体（跟手走），对它们施冲量没有意义
    if (rec.body.bodyType() === RAPIER.RigidBodyType.KinematicPositionBased) return;
    const m = Math.max(0.05, rec.spec.mass_kg);
    const w = rec.spec.width_mm * MM;
    const h = rec.spec.height_mm * MM;
    const r = Math.hypot(w / 2, h / 2);
    const dh = Math.max(1e-4, r - h / 2);
    const iEdge = (m * (w * w + h * h)) / 12 + m * r * r;
    const arm = Math.max(1e-4, h * 0.92);
    const j = (1.35 * Math.sqrt(2 * iEdge * m * 9.81 * dh)) / arm;
    const t = rec.body.translation();
    rec.body.applyImpulseAtPoint(
      { x: j, y: 0 },
      { x: t.x, y: t.y + rec.spec.height_mm * 0.42 * MM },
      true,
    );
  }

  /** 「扶正」：清掉倒伏角与角速度，放回台面。 */
  standUp(id: string): void {
    const rec = this.items.get(id);
    if (!rec) return;
    const h = rec.spec.height_mm;
    rec.body.setRotation(0, true);
    rec.body.setAngvel(0, true);
    rec.body.setTranslation({ x: rec.spec.x_mm * MM, y: (rec.spec.y_mm + h / 2) * MM }, true);
    rec.tipped = false;
  }

  remove(id: string): void {
    const body = this.bodies.get(id) ?? this.items.get(id)?.body;
    if (body) this.world.removeRigidBody(body);
    this.bodies.delete(id);
    this.debris.delete(id);
    const rec = this.items.get(id);
    if (rec) {
      this.items.delete(id);
      this.settle.delete(id);
    }
    this.poses.delete(id);
  }

  removeItem(id: string): void { this.remove(id); }

  clear(keepBench = true): void {
    for (const id of [...this.items.keys()]) this.remove(id);
    for (const id of [...this.debris]) this.remove(id);
    if (!keepBench) {
      for (const id of [...this.bodies.keys()]) this.remove(id);
    }
  }

  has(id: string): boolean { return this.bodies.has(id) || this.items.has(id); }

  /* ------------------------------ 步进 ------------------------------ */

  step(dtS: number): void {
    if (!(dtS > 0)) { this.lastSubsteps = 0; return; }
    this.accumulator = Math.min(this.accumulator + dtS, PHYS_DT_S * MAX_SUBSTEPS);
    let n = 0;
    while (this.accumulator >= PHYS_DT_S && n < MAX_SUBSTEPS) {
      this.world.step();
      this.accumulator -= PHYS_DT_S;
      n++;
    }
    if (n >= MAX_SUBSTEPS) this.accumulator = 0;
    this.lastSubsteps = n;
    this.settleAssist(PHYS_DT_S * n);
    this.syncPoses();
    this.handleItems(PHYS_DT_S * n);
  }

  /**
   * 倾斜/撞击 → 倾覆 → 洒液。
   * 倾覆判据在物理层只认可观测量：转角超过溢出角、或落地前竖直速度突变足够大。
   * 洒液量按托里拆利流量积分（出口取 30 mm² 等效口径），扣账在状态层。
   */
  private handleItems(dtS: number): void {
    if (!(dtS > 0)) return;
    for (const [id, rec] of this.items) {
      const body = rec.body;
      if (body.bodyType() === RAPIER.RigidBodyType.KinematicPositionBased) {
        rec.prevVy = body.linvel().y;
        continue;
      }
      const p = this.poses.get(id);
      if (!p) continue;
      const rot = Math.abs(p.rot_rad);
      const liquid = rec.spec.liquid;
      if (liquid && liquid.volume_mL > 1e-6) {
        const hLiq = (liquid.volume_mL * 1000) / (Math.PI * liquid.inner_radius_mm ** 2);
        const theta = Math.atan2(Math.max(0.5, liquid.rim_height_mm - hLiq), Math.max(2, liquid.inner_radius_mm));
        if (rot > theta) {
          // 托里拆利水头 = 出口（瓶口最低点）到自由液面的**竖直**距离。
          // 竖着倒：靠液面高出瓶口的那段；躺下后：靠圆截面里的液深（最多一个直径）。
          // 只写 `sinθ·rim − h_liq` 会在 90° 时把水头算成「瓶口比液面高多少」——
          // 躺平的满瓶几乎不漏，与「一倒就洒」的常识相反。
          const headUpright = Math.max(0, (liquid.rim_height_mm - hLiq) * Math.cos(rot));
          const fill = Math.min(1, Math.max(0, hLiq / Math.max(1, liquid.rim_height_mm)));
          const headLying = 2 * liquid.inner_radius_mm * fill * Math.sin(rot);
          const head = Math.max(0.004, Math.max(headUpright, headLying)) * MM;
          const q = 0.6 * 30e-6 * Math.sqrt(2 * 9.81 * head) * 1e6; // mL/s
          const factor = Math.min(1, (rot - theta) / (Math.PI / 2 - theta + 1e-6));
          const vol = Math.min(liquid.volume_mL, q * factor * dtS);
          if (vol > 1e-4) {
            liquid.volume_mL -= vol;
            this.hooks.onSpill?.(id, vol, "tip");
          }
          rec.tipped = true;
        }
      }
      // 撞击：竖直速度突变 > 0.9 m/s 且高瘦（h/w > 1.4）→ 视为重心被撞出底面
      const vy = body.linvel().y;
      if (Math.abs(vy - rec.prevVy) > 0.9 && rec.spec.height_mm > rec.spec.width_mm * 1.4) {
        body.applyTorqueImpulse((vy > rec.prevVy ? 1 : -1) * 0.12 * Math.max(0.05, rec.spec.mass_kg), true);
      }
      rec.prevVy = vy;
      // 落到地面：跌碎（状态层生成碎片并清内容）
      if (p.y_mm < FLOOR_Y_MM + 20) {
        this.hooks.onBreak?.(id, "fall");
      }
    }
  }

  private syncPoses(): void {
    for (const [id, rec] of this.items) {
      const p = this.poses.get(id);
      if (!p) continue;
      const body = rec.body;
      const t = body.translation();
      const rot = body.rotation();
      // 「底面高」必须是**旋转后包围盒的最低点**，不是「中心减去半高」。
      // 躺倒的瓶若按半高算，会算出负的底面高（−33 mm），渲染时半个瓶身沉进台面。
      const halfH = Math.abs(Math.sin(rot)) * (rec.spec.width_mm / 2)
        + Math.abs(Math.cos(rot)) * (rec.spec.height_mm / 2);
      p.x_mm = t.x / MM;
      p.y_mm = t.y / MM - halfH;
      p.rot_rad = rot;
      p.asleep = body.isSleeping();
    }
    for (const id of this.debris) {
      const body = this.bodies.get(id);
      const p = this.poses.get(id);
      if (!body || !p) continue;
      const t = body.translation();
      p.x_mm = t.x / MM;
      p.y_mm = t.y / MM;
      p.rot_rad = body.rotation();
      p.asleep = body.isSleeping();
    }
  }

  /** 碎片休眠助推：薄片互相挤压会周期性蹦出接触尖峰，把瞬时速度判静止永远判不到。 */
  private settleAssist(dtS: number): void {
    if (!(dtS > 0)) return;
    for (const id of this.debris) {
      const body = this.bodies.get(id);
      if (!body || body.isSleeping()) continue;
      const v = body.linvel();
      const w = body.angvel();
      const speed = Math.hypot(v.x, v.y) * 1000 + Math.abs(w) * 30;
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

  pose(id: string): BodyPose | undefined { return this.poses.get(id); }

  eachPose(fn: (id: string, pose: BodyPose) => void): void {
    for (const [id, p] of this.poses) if (id !== "bench") fn(id, p);
  }

  eachItemPose(fn: (id: string, pose: BodyPose) => void): void {
    for (const id of this.items.keys()) {
      const p = this.poses.get(id);
      if (p) fn(id, p);
    }
  }

  itemCount(): number { return this.items.size; }

  itemIds(): string[] { return [...this.items.keys()]; }

  get stats(): Physics2DStats {
    let awake = 0;
    let dynamic = 0;
    for (const rec of this.items.values()) {
      dynamic++;
      if (!rec.body.isSleeping()) awake++;
    }
    for (const id of this.debris) {
      const b = this.bodies.get(id);
      if (!b) continue;
      dynamic++;
      if (!b.isSleeping()) awake++;
    }
    return { bodies: dynamic, substeps: this.lastSubsteps, awake };
  }

  kineticEnergyJ(id: string): number {
    const body = this.bodies.get(id) ?? this.items.get(id)?.body;
    if (!body) return 0;
    const v = body.linvel();
    const w = body.angvel();
    const r = Math.hypot((this.items.get(id)?.spec.width_mm ?? 20) * MM, (this.items.get(id)?.spec.height_mm ?? 20) * MM) / 2;
    return 0.5 * body.mass() * (v.x * v.x + v.y * v.y) + 0.5 * (0.5 * body.mass() * r * r) * w * w;
  }

  dispose(): void {
    this.clear(false);
    this.world.free();
  }
}
