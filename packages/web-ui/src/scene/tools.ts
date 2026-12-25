/**
 * tools.ts — 台面工具类器材的程序化几何（spec-010 / 04 §三）
 *
 * 与 vessel.ts 的分工：容器是「装东西的」，工具是「做事的手」。
 * 工具没有液体、没有腔体，但有自己的可读面（天平数显、温度计读数、pH 计读数）
 * 与操作锚点（托盘面、勺头、棒端、探头尖端）——锚点给交互层用，读数给 HUD 用。
 *
 * 一切尺寸来自 apparatus 卡（render/physics），不写死像素：卡改了，模型跟着变。
 */
import {
  BoxGeometry, CanvasTexture, Color, ConeGeometry, CylinderGeometry, DoubleSide, Group,
  LatheGeometry, Mesh, MeshBasicMaterial, MeshPhysicalMaterial, MeshStandardMaterial, PlaneGeometry,
  SphereGeometry, SRGBColorSpace, TorusGeometry, Vector2, Vector3,
} from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { buildGlass } from "./profiles";
import { glassMaterial, metalMaterial, TOKEN } from "./materials";
import type { VesselShape } from "./profiles";

/** 器材卡里工具类需要的字段（缺省值集中在 DEFAULT_TOOL 里，不散落在几何代码里）。 */
export interface ToolCard {
  width_mm?: number;
  height_mm?: number;
  wall_thickness_mm?: number;
  resolution_g?: number;
  capacity_g?: number;
  pan_height_mm?: number;
  capacity_mL?: number;
  spoon_volume_mL?: number;
  tip_outer_mm?: number;
  response_tau_s?: number;
}

/** 数显面板贴图（读数由状态驱动；EEEE 是真实天平的超量程表现，不是错误码伪装）。 */
export function displayTexture(text: string, opts: {
  w?: number; h?: number; fg?: string; bg?: string; size?: number; align?: CanvasTextAlign;
} = {}): CanvasTexture {
  const W = 256;
  const H = 96;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = opts.bg ?? "#101a16";
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = opts.fg ?? "#8ef0c0";
    ctx.font = `600 ${opts.size ?? 58}px ui-monospace, SFMono-Regular, Consolas, monospace`;
    ctx.textAlign = opts.align ?? "right";
    ctx.textBaseline = "middle";
    ctx.fillText(text, opts.align === "center" ? W / 2 : W - 14, H / 2 + 2);
  }
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/** 舞台侧只需要这几件事，收成一个别名，避免把六个具体类都写进 stage 的联合类型。 */
export type ToolObjectLike = ToolBase;

/** 工具基类：位置 + 拾取 + 选中微亮，不含液体逻辑。 */
export abstract class ToolBase {
  readonly root = new Group();
  private readonly pickList: Mesh[] = [];
  protected readonly bodyMaterials: MeshStandardMaterial[] = [];

  constructor(readonly id: string, readonly apparatusId: string) {
    this.root.name = `tool:${id}`;
    this.root.userData.pickId = id;
  }

  /** 只登记拾取、不改变场景层级（用于自己 build 好再 add 的网格）。 */
  protected registerPick(mesh: Mesh): Mesh {
    mesh.userData.pickId = this.id;
    this.pickList.push(mesh);
    return mesh;
  }

  protected register(mesh: Mesh): Mesh {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.pickId = this.id;
    this.pickList.push(mesh);
    this.root.add(mesh);
    const mat = mesh.material as MeshStandardMaterial;
    if (mat && "emissive" in mat) this.bodyMaterials.push(mat);
    return mesh;
  }

  setTransform(x: number, y: number, z: number): void {
    this.root.position.set(x, y, z);
  }

  /** 状态自发光（如炉膛黑体辉光）与选中高亮叠加，互不覆盖。 */
  protected syncEmissive(m: MeshStandardMaterial): void {
    const base = m.userData.baseEmissive as Color | undefined;
    const k = (m.userData.selectGlow as number | undefined) ?? 0;
    const b = base ?? new Color(0, 0, 0);
    m.emissive.setRGB(
      b.r + TOOL_GLOW.r * k,
      b.g + TOOL_GLOW.g * k,
      b.b + TOOL_GLOW.b * k,
    );
  }

  setSelected(on: boolean, hover = false): void {
    const k = on ? 0.10 : hover ? 0.05 : 0;
    for (const m of this.bodyMaterials) {
      m.userData.selectGlow = k;
      this.syncEmissive(m);
    }
  }

  pickTargets(): Mesh[] {
    return this.pickList;
  }

  /** 子类覆盖：每帧把状态推进到几何（读数/堆积/填充）。 */
  applyState(_state: unknown): void { /* 默认无状态 */ }

  dispose(): void {
    this.root.removeFromParent();
    this.root.traverse((o) => {
      const m = o as Mesh;
      m.geometry?.dispose();
      const mat = m.material as MeshBasicMaterial | undefined;
      if (mat) {
        (mat as MeshBasicMaterial & { map?: CanvasTexture }).map?.dispose();
        mat.dispose();
      }
    });
  }
}

const TOOL_GLOW = new Color(0.24, 0.52, 0.38);
/** 液珠池容量（同时在空中的最多液珠数）。 */
const DROP_POOL = 6;
/** 重力加速度 mm/s²（场景 1 unit = 1 mm；与 benchPhysics 的 G_M_S2 同源）。 */
const G_MM_S2 = 9.80665 * 1000;

/* ------------------------------------------------------------------ 天平 */

/**
 * 电子天平：底座 + 秤体 + 秤盘 + 数显窗 + 去皮键。
 * 盘面尺寸来自卡（180×160），机身厚 60，数显窗 60×22。
 * 容器要落在盘面上才读数——托盘面高度由 `panTopY()` 给出，供落点系统用。
 */
export class BalanceObject extends ToolBase {
  private readonly display: Mesh;
  private readonly displayMaterial: MeshBasicMaterial;
  private readonly pan: Mesh;
  private readonly plateHeight: number;
  private readonly panHeight: number;
  private readonly bodyHeight: number;
  private reading = "0.00";

  constructor(id: string, card: ToolCard | undefined) {
    super(id, "electronic_balance");
    const width = card?.width_mm ?? 180;
    const depth = 160; // 卡内 source：盘面 180×160
    // 卡给的是整机高 60：底板 32 + 秤体 22 + 盘 6 = 60，各段按比例分配
    this.plateHeight = 32;
    this.panHeight = 6;
    this.bodyHeight = Math.max(6, (card?.height_mm ?? 60) - this.plateHeight - this.panHeight);
    const bodyHeight = this.bodyHeight;

    const shell = metalMaterial("#cfd3d6", 0.42);
    const plate = this.register(new Mesh(
      new RoundedBoxGeometry(width, this.plateHeight, depth, 3, 4).translate(0, this.plateHeight / 2, 0),
      shell,
    ));
    plate.material = shell;
    this.register(new Mesh(
      new RoundedBoxGeometry(width - 8, bodyHeight, depth - 10, 2, 3)
        .translate(0, this.plateHeight + bodyHeight / 2, 0),
      metalMaterial("#e2e5e7", 0.5),
    ));

    // 秤盘：不锈钢圆盘，边缘一圈亮环（俯视 7° 下靠环才看得出「这是盘」）
    const panY = this.plateHeight + bodyHeight;
    const panR = Math.min(width, depth) * 0.42;
    this.pan = this.register(new Mesh(
      new CylinderGeometry(panR, panR, this.panHeight, 48).translate(0, panY + this.panHeight / 2, 0),
      metalMaterial("#b9bec2", 0.34),
    ));
    const rim = new Mesh(
      new TorusGeometry(panR - 0.6, 0.7, 6, 64).rotateX(Math.PI / 2).translate(0, panY + this.panHeight, 0),
      metalMaterial("#8f979c", 0.3),
    );
    this.root.add(rim);

    // 数显窗：正面 60×22
    this.displayMaterial = new MeshBasicMaterial({
      map: displayTexture(this.reading), toneMapped: false,
    });
    this.display = new Mesh(new PlaneGeometry(60, 22), this.displayMaterial);
    this.display.position.set(-width / 2 + 46, this.plateHeight + bodyHeight * 0.62, depth / 2 + 0.6);
    this.root.add(this.display);

    // 去皮键（TARE）：真实天平的前面板按键，不是装饰
    const key = new Mesh(new BoxGeometry(16, 7, 2).translate(0, 0, 0), metalMaterial(TOKEN.metal, 0.3));
    key.position.set(width / 2 - 40, this.plateHeight + bodyHeight * 0.62, depth / 2 + 1);
    this.root.add(key);
  }

  /** 秤盘上表面高度（mm，相对天平底座）：容器落盘时 y 用这个值。 */
  panTopY(): number {
    return this.plateHeight + this.bodyHeight + this.panHeight;
  }

  /** 盘面中心世界坐标（托盘吸附用）。 */
  panCenterWorld(target = { x: 0, y: 0, z: 0 }): { x: number; y: number; z: number } {
    target.x = this.root.position.x;
    target.y = this.root.position.y + this.pan.position.y + this.panHeight / 2;
    target.z = this.root.position.z;
    return target;
  }

  /** 读数：质量 g 或 null（超量程 → EEEE）。 */
  /**
   * 待机显示：架上陈列的样品天平不该亮着 0.00——那读起来像「一台正在工作的天平」，
   * 玩家会以为台面上已经摆了一台。真实天平未通电/未置零时显示空窗。
   */
  setIdle(): void {
    this.reading = "--";
    const map = this.displayMaterial.map as CanvasTexture | null;
    map?.dispose();
    this.displayMaterial.map = displayTexture("--", { fg: "#5d6f68" });
    this.displayMaterial.needsUpdate = true;
  }

  setReading(grams: number | null): void {
    const text = grams === null ? "EEEE" : grams.toFixed(2);
    if (text === this.reading) return;
    this.reading = text;
    const map = this.displayMaterial.map as CanvasTexture | null;
    map?.dispose();
    this.displayMaterial.map = displayTexture(text, { fg: grams === null ? "#ff8a66" : "#8ef0c0" });
    this.displayMaterial.needsUpdate = true;
  }
}

/* ------------------------------------------------------------- 药匙 / 玻璃棒 */

/** 药匙：一端勺（12×8×4 mm 勺头、≈0.2 mL）、一端扁铲；平放台面。 */
export class SpatulaObject extends ToolBase {
  private readonly heap: Mesh;
  private readonly spoonY: number;

  constructor(id: string, card: ToolCard | undefined) {
    super(id, "spatula");
    // 卡把平放的工具写成 width=总长、height=横宽（132×12），别按“竖立高度”读
    const length = card?.width_mm ?? 132;
    const bladeW = card?.height_mm ?? 12;
    const shaftR = 1.6;
    // 手柄沿 x 平放：勺头在 -x 端、扁铲在 +x 端
    const shaft = new CylinderGeometry(shaftR, shaftR, length - 22, 16)
      .rotateZ(Math.PI / 2);
    this.register(new Mesh(shaft, metalMaterial("#d8dde0", 0.28)));

    // 勺头：半椭球（8 mm 宽 × 4 mm 深），把 12×8 的勺口表达出来
    this.spoonY = 2.4;
    const bowl = new LatheGeometry([
      new Vector2(0, 0), new Vector2(2.2, 0.5), new Vector2(3.8, 1.6),
      new Vector2(4.0, 2.6), new Vector2(3.2, 2.6), new Vector2(2.0, 1.6), new Vector2(0, 1.2),
    ], 28);
    const bowlMesh = this.register(new Mesh(bowl, metalMaterial("#e6eaec", 0.24)));
    bowlMesh.position.set(-length / 2 + 4, 1.2, 0);
    bowlMesh.rotation.z = -Math.PI / 2;

    // 扁铲：+x 端一片薄平面
    const paddle = this.register(new Mesh(
      new BoxGeometry(16, 0.8, bladeW * 0.75).translate(length / 2 - 8, 1.6, 0),
      metalMaterial("#dfe4e7", 0.26),
    ));
    paddle.name = "spatula:paddle";

    // 勺里那点粉：填充率驱动体积，用半球近似（表现层近似，质量仍以 store 为准）
    this.heap = new Mesh(
      new ConeGeometry(3.4, 2.4, 24, 1, true).rotateX(Math.PI).translate(0, 1.2, 0),
      new MeshStandardMaterial({ color: new Color("#f0efe9"), roughness: 0.92, side: DoubleSide }),
    );
    this.heap.visible = false;
    this.heap.position.set(-length / 2 + 4, this.spoonY, 0);
    this.root.add(this.heap);
  }

  /** 勺头里的粉量（0–1）：视觉反馈用，质量以 store 的 heldSolid 为准。 */
  setFill(fillRatio: number, color?: string): void {
    const on = fillRatio > 0.02;
    this.heap.visible = on;
    if (!on) return;
    const k = Math.min(1, fillRatio);
    this.heap.scale.set(0.6 + k * 0.4, 0.5 + k * 1.6, 0.6 + k * 0.4);
    (this.heap.material as MeshStandardMaterial).color.set(color ?? "#f0efe9");
  }
}

/** 玻璃棒：φ6×200 硼硅棒，两端圆头，平放台面。 */
export class RodObject extends ToolBase {
  constructor(id: string, card: ToolCard | undefined) {
    super(id, "stirring_rod");
    const length = card?.width_mm ?? 200;
    const r = (card?.height_mm ?? card?.wall_thickness_mm ?? 6) / 2;
    const shaft = this.register(new Mesh(
      new CylinderGeometry(r, r, length - r * 2, 20).rotateZ(Math.PI / 2).translate(0, r, 0),
      glassMaterialRod(),
    ));
    shaft.name = "rod:shaft";
    // 两端圆头：球心退到 length/2 − r，外缘正好落在 length/2（否则总长会超出卡值）
    for (const sx of [-1, 1]) {
      const cap = new Mesh(new SphereGeometry(r, 16, 12), glassMaterialRod());
      cap.position.set(sx * (length / 2 - r), r, 0);
      cap.userData.pickId = id;
      this.root.add(cap);
    }
  }
}

/**
 * 木条（011 验满）：一根 160 mm 的木条，斜倚在台面上；点燃后尖端有一小簇火焰。
 * 火焰不是装饰——它是验满判定的读数面：CO₂ 熄灭、O₂ 复燃、H₂ 爆鸣，玩家看火。
 */
export class SplintObject extends ToolBase {
  private readonly flame = new Group();
  private lit = false;
  private readonly tipLocal = new Vector3();
  /** 杆身所在的分组：尖端坐标要经它变换，不能用 root（root 不含倾角）。 */
  private readonly stick = new Group();

  constructor(id: string, card: ToolCard | undefined) {
    super(id, "wooden_splint");
    const length = card?.width_mm ?? 160;
    const t = Math.max(3, card?.height_mm ?? 5);
    const stick = new Group();
    // 木条是**斜着往上**举到瓶口的：集气瓶高 135 mm，瓶口在瓶子最上面，
    // 横着拿只能戳到瓶身。锚点是握持端，尖端朝左上：160 mm 的杆举 33°（距竖直线），
    // 尖端刚好落在 135 mm 高、横向偏出 86 mm —— 这就是「验满时手为什么要抬起来」。
    stick.rotation.z = 0.57;
    stick.position.y = Math.max(1, t * 0.4);
    const wood = new MeshStandardMaterial({ color: new Color("#c8a471"), roughness: 0.9, metalness: 0 });
    const shaft = new Mesh(new BoxGeometry(t, length, t).translate(0, length / 2, 0), wood);
    stick.add(this.register(shaft));
    // 烧焦的尖端：一小段深色，提示「这一头是点过的」
    const charred = new Mesh(
      new BoxGeometry(t * 1.02, 9, t * 1.02).translate(0, length - 4.5, 0),
      new MeshStandardMaterial({ color: new Color("#3a2b20"), roughness: 0.95 }),
    );
    stick.add(this.register(charred));
    // 火焰：外焰（橙）+ 内焰（蓝白），低多边形即可，靠亮度读
    const outer = new Mesh(new ConeGeometry(4.2, 17, 10).translate(0, 8.5, 0),
      new MeshBasicMaterial({ color: new Color("#ff9b3d"), transparent: true, opacity: 0.9 }));
    const inner = new Mesh(new ConeGeometry(2.2, 9, 8).translate(0, 4.5, 0),
      new MeshBasicMaterial({ color: new Color("#bfe6ff"), transparent: true, opacity: 0.95 }));
    this.flame.add(outer, inner);
    this.flame.position.set(0, length + 1, 0);
    this.flame.visible = false;
    stick.add(this.flame);
    this.tipLocal.set(0, length + 2, 0);
    this.stick = stick;
    this.root.add(stick);
    this.root.userData.splint = true;
  }

  setLit(on: boolean): void {
    this.lit = on;
    this.flame.visible = on;
  }

  isLit(): boolean { return this.lit; }

  /**
   * 火焰尖端的台面世界坐标（验满判定与浮标定位用）。
   * 必须经 `stick` 变换：`root` 只有位置没有倾角，用它算出来的尖端会停在
   * 「杆子竖直时」的位置，和画面上那根斜着的木条差 80 mm 以上。
   */
  tipWorld(target = new Vector3()): Vector3 {
    return this.stick.localToWorld(target.copy(this.tipLocal));
  }
}

function glassMaterialRod(): MeshStandardMaterial {
  return new MeshStandardMaterial({
    color: new Color("#e8f2f4"), roughness: 0.05, metalness: 0, transparent: true,
    opacity: 0.62, envMapIntensity: 1.1,
  });
}

/* ------------------------------------------------------- 温度计 / pH 计 */

/** 探针类仪表：一根立杆 + 机身 + 数显；探头尖端给出世界坐标供「插液」判定。 */
class ProbeTool extends ToolBase {
  protected readonly displayMaterial: MeshBasicMaterial;
  protected readonly probeTipLocalY: number;
  private text = "---";

  constructor(id: string, apparatusId: string, opts: {
    height_mm: number; probeDiameter_mm: number; bodyW: number;
    bodyH: number; bodyD: number; bodyColor: string;
  }) {
    super(id, apparatusId);
    const probeLen = opts.height_mm - opts.bodyH;
    // 尖端在**杆底**（root 处），不是杆顶。此前取 probeLen 等于把「杆与机身的连接处」
    // 当探头，尖端永远在杯口之上，读数恒为 `---`——测温/pH 整条链因此不工作。
    // 抬 3 mm 让尖端落在杯底玻璃之上，而不是插进玻璃里。
    this.probeTipLocalY = 3;
    const probe = this.register(new Mesh(
      new CylinderGeometry(opts.probeDiameter_mm / 2, opts.probeDiameter_mm / 2, probeLen, 20)
        .translate(0, probeLen / 2, 0),
      metalMaterial("#c2c8cc", 0.32),
    ));
    probe.name = "probe:shaft";
    const body = this.register(new Mesh(
      new RoundedBoxGeometry(opts.bodyW, opts.bodyH, opts.bodyD, 2, 3)
        .translate(0, probeLen + opts.bodyH / 2, 0),
      new MeshStandardMaterial({ color: new Color(opts.bodyColor), roughness: 0.55 }),
    ));
    body.name = "probe:body";
    this.displayMaterial = new MeshBasicMaterial({ map: displayTexture(this.text), toneMapped: false });
    const win = new Mesh(new PlaneGeometry(opts.bodyW * 0.62, opts.bodyH * 0.5), this.displayMaterial);
    win.position.set(0, probeLen + opts.bodyH * 0.56, opts.bodyD / 2 + 0.6);
    this.root.add(win);
  }

  /** 探头尖端世界坐标（判断是否浸入液面）。 */
  tipWorld(target = { x: 0, y: 0, z: 0 }): { x: number; y: number; z: number } {
    target.x = this.root.position.x;
    target.y = this.root.position.y + this.probeTipLocalY;
    target.z = this.root.position.z;
    return target;
  }

  private value: number | null = null;
  private lastMs = 0;

  /**
   * 一阶滞后读数：dT/dt = (T_target − T_disp)/τ。
   * 探头插进液体不会瞬间变到液温——τ 来自器材卡（热敏电阻 3 s / 玻璃电极 4 s）。
   */
  updateReading(target: number | null, nowMs: number, digits: number, unit = ""): void {
    const dt = Math.min(0.5, Math.max(0, (nowMs - this.lastMs) / 1000));
    this.lastMs = nowMs;
    if (target === null) {
      this.value = null;
      this.setDisplay("---");
      return;
    }
    const tau = Math.max(0.1, (this as unknown as { tau_s?: number }).tau_s ?? 3);
    if (this.value === null) this.value = target;
    else this.value += (target - this.value) * (1 - Math.exp(-dt / tau));
    this.setDisplay(`${this.value.toFixed(digits)}${unit}`);
  }

  setDisplay(text: string): void {
    if (text === this.text) return;
    this.text = text;
    const map = this.displayMaterial.map as CanvasTexture | null;
    map?.dispose();
    this.displayMaterial.map = displayTexture(text, { fg: text === "---" ? "#9aa8a2" : "#8ef0c0" });
    this.displayMaterial.needsUpdate = true;
  }
}

/** 数字温度计：探头 φ4×120 + 机身 40×18×12（卡）。 */
export class ThermometerObject extends ProbeTool {
  readonly tau_s: number;

  constructor(id: string, card: ToolCard | undefined) {
    super(id, "digital_thermometer", {
      height_mm: card?.height_mm ?? 150,
      probeDiameter_mm: 4,
      bodyW: 40, bodyH: 18, bodyD: 12,
      bodyColor: "#f2f4f2",
    });
    this.tau_s = card?.response_tau_s ?? 3;
  }
}

/** pH 计笔：φ30×180（卡）。 */
export class PhMeterObject extends ProbeTool {
  readonly tau_s: number;

  constructor(id: string, card: ToolCard | undefined) {
    super(id, "ph_meter_pen", {
      height_mm: card?.height_mm ?? 180,
      probeDiameter_mm: 8,
      bodyW: 30, bodyH: 34, bodyD: 22,
      bodyColor: "#e7ecea",
    });
    this.tau_s = card?.response_tau_s ?? 4;
  }
}

/* --------------------------------------------------------------- 胶头滴管 */

/**
 * 胶头滴管：胶头 + 玻璃管 + 出液口 + 管内液柱（spec-010 逐滴）。
 *
 * 尺寸全部来自卡（宽 9 × 高 90）：出液口外径 1.2 mm 既画出来、也是 Tate 定律的 d_tip，
 * 所以"画多大就滴多大"，不是两个各写各的数。
 * 管内液柱高度 = 持有体积 / 容量：吸了多少一眼看得见，不用读数字。
 */
export class DropperObject extends ToolBase {
  private readonly liquid: Mesh;
  private readonly liquidMaterial: MeshStandardMaterial;
  private readonly tubeBottomY: number;
  private readonly tubeTopY: number;
  private readonly drops: Mesh[] = [];
  private readonly dropVy = new Array<number>(DROP_POOL).fill(0);
  private readonly dropAlive = new Array<boolean>(DROP_POOL).fill(false);
  private dropCursor = 0;

  constructor(id: string, card: ToolCard | undefined) {
    super(id, "dropper");
    const height = card?.height_mm ?? 90;
    const width = card?.width_mm ?? 9;
    const tipR = Math.max(0.35, (card?.tip_outer_mm ?? 1.2) / 2);
    // 管径取卡宽的 23%：卡宽 9 mm 是含胶头的最宽处（SVG 包围盒实测），
    // 管太粗会让它读成"玻璃棒"，太细又会像注射器针头
    const tubeR = Math.max(tipR + 0.9, width * 0.23);
    const bulbR = width / 2;

    // 出液口：从 tipR 锥扩到管径，6 mm 长——这一段就是"滴多大"的几何来源
    const tipLen = Math.max(4, height * 0.055);
    this.register(new Mesh(
      new CylinderGeometry(tubeR, tipR, tipLen, 18).translate(0, tipLen / 2, 0),
      glassMaterialJar(),
    ));

    // 玻璃管：上半截，胶头从这儿往上
    // 胶头要够长才像胶头：真实 90 mm 滴管的乳胶头约 20 mm，短了就成了"针上的球"
    const bulbH = bulbR * 4.2;
    this.tubeBottomY = tipLen;
    this.tubeTopY = height - bulbH;
    const tubeLen = Math.max(6, this.tubeTopY - this.tubeBottomY);
    this.register(new Mesh(
      new CylinderGeometry(tubeR, tubeR, tubeLen, 20)
        .translate(0, this.tubeBottomY + tubeLen / 2, 0),
      glassMaterialJar(),
    ));

    // 胶头：略扁的椭球，越靠顶端越细（手指捏的位置是这里）
    const bulb = this.register(new Mesh(
      new SphereGeometry(bulbR, 24, 18),
      new MeshStandardMaterial({ color: new Color("#d8a9a2"), roughness: 0.62 }),
    ));
    bulb.scale.set(1, bulbH / (bulbR * 2), 1);
    bulb.position.y = this.tubeTopY + bulbH / 2;

    // 胶头与玻管的套接圈：真实滴管这里有一小段乳胶箍，缺了它就变成"球插在棍上"
    const collar = new Mesh(
      new TorusGeometry(bulbR * 0.62, 0.55, 8, 28).rotateX(Math.PI / 2),
      new MeshStandardMaterial({ color: new Color("#c99a93"), roughness: 0.7 }),
    );
    collar.position.y = this.tubeTopY + 0.6;
    this.root.add(collar);

    // 管内液柱：只画在玻璃管段内，按填充率伸缩（液体颜色随溶液走）
    this.liquidMaterial = new MeshStandardMaterial({
      color: new Color("#cfe8f2"), roughness: 0.18, metalness: 0,
      transparent: true, opacity: 0.9,
    });
    const liquidLen = Math.max(2, tubeLen - 2);
    this.liquid = new Mesh(
      new CylinderGeometry(tubeR * 0.72, tubeR * 0.72, 1, 18)
        .translate(0, 0.5, 0), // 底端原点，缩放时从底部往上长
      this.liquidMaterial,
    );
    this.liquid.position.set(0, this.tubeBottomY + 1, 0);
    this.liquid.scale.y = liquidLen;
    this.liquid.visible = false;
    this.root.add(this.liquid);

    // 液珠池：逐滴时看得见"一滴一滴落下去"，比数字跳变更像在滴
    for (let i = 0; i < DROP_POOL; i++) {
      // 半径由滴体积反算：V=0.0277 mL → r=(3V/4π)^(1/3)=1.88 mm。
      // 画多大就滴多大，不是"随便画个小球"。
      const bead = new Mesh(
        new SphereGeometry(1.88, 14, 10),
        new MeshStandardMaterial({ color: new Color("#cfe8f2"), roughness: 0.12, transparent: true, opacity: 0.92 }),
      );
      bead.visible = false;
      this.root.add(bead);
      this.drops.push(bead);
    }
  }

  /** 落下一滴：从出液口生成一颗小液珠，按重力下落（表现层，体积以 store 为准）。 */
  spawnDrop(color?: string): void {
    const idx = this.dropCursor % DROP_POOL;
    this.dropCursor += 1;
    const mesh = this.drops[idx]!;
    (mesh.material as MeshStandardMaterial).color.set(color ?? "#cfe8f2");
    mesh.position.set(0, 0.6, 0);
    mesh.visible = true;
    this.dropVy[idx] = 0;
    this.dropAlive[idx] = true;
  }

  /** 液珠下落 + 落到液面即消失；floorLocalY 为目标液面相对本模型底座的高度（mm）。 */
  update(dt: number, floorLocalY: number): void {
    if (dt <= 0) return;
    const step = Math.min(0.05, dt);
    for (let i = 0; i < DROP_POOL; i++) {
      if (!this.dropAlive[i]) continue;
      const vy = (this.dropVy[i] ?? 0) - G_MM_S2 * step; // 重力向下（mm/s²）
      this.dropVy[i] = vy;
      const y = this.drops[i]!.position.y + vy * step;
      if (y <= floorLocalY) {
        this.dropAlive[i] = false;
        this.drops[i]!.visible = false;
        continue;
      }
      this.drops[i]!.position.y = y;
      // 下落中略微拉长，模拟表面张力拖尾
      this.drops[i]!.scale.set(1, 1 + Math.min(0.8, Math.abs(vy) / 900), 1);
    }
  }

  /** 管内液柱：fill 为 0..1（持有体积/容量）。 */
  setFill(fill: number, color?: string): void {
    const k = Math.max(0, Math.min(1, fill));
    this.liquid.visible = k > 0.005;
    if (!this.liquid.visible) return;
    const len = Math.max(2, this.tubeTopY - this.tubeBottomY - 2);
    this.liquid.scale.y = len * k;
    this.liquidMaterial.color.set(color ?? "#cfe8f2");
  }
}

/* --------------------------------------------------------------- 广口瓶 */
/**
 * 广口试剂瓶：玻璃瓶身（lathe，尺寸来自卡）+ 瓶内粉堆（休止角锥）。
 * 粉堆半径/高度由 `solidHeap()` 算（benchPhysics），不是画死的一个锥体。
 */
export class JarObject extends ToolBase {
  private readonly heap: Mesh;
  private readonly innerBottomY: number;
  private readonly innerRadius: number;
  private readonly shape: VesselShape;

  constructor(id: string, card: ToolCard | undefined, shape: VesselShape) {
    super(id, "reagent_jar");
    this.shape = shape;
    const glass = new Mesh(buildGlass(shape), glassMaterialJar());
    glass.userData.pickId = id;
    this.root.add(glass);
    this.registerPick(glass);
    this.innerBottomY = shape.kind === "lathe" ? shape.baseThickness_mm : 3;
    this.innerRadius = Math.max(4, shape.mouthRadius_mm - 2.2);

    this.heap = new Mesh(
      new ConeGeometry(1, 1, 40, 1, false),
      new MeshStandardMaterial({ color: new Color("#f2f1ea"), roughness: 0.94, flatShading: false }),
    );
    this.heap.visible = false;
    this.heap.castShadow = true;
    this.root.add(this.heap);
  }

  /** 粉堆：半径/高度 mm 与颜色由状态给出（solidHeap 的几何结果）。 */
  setHeap(radiusMm: number, heightMm: number, color: string): void {
    const on = radiusMm > 0.4 && heightMm > 0.2;
    this.heap.visible = on;
    if (!on) return;
    const r = Math.min(radiusMm, this.innerRadius);
    const h = heightMm * (r / Math.max(1e-6, radiusMm));
    this.heap.scale.set(r, h, r);
    this.heap.position.set(0, this.innerBottomY + h / 2, 0);
    (this.heap.material as MeshStandardMaterial).color.set(color);
  }

  readShape(): VesselShape { return this.shape; }
}

/**
 * 滴管细管 / 试剂罐玻璃：04 §4.1「滴管细管：玻璃默认档的参数，但 opacity 0.35、
 * depthWrite true；空管不得隐藏」。
 *
 * 为什么不用 `glassMaterial()` 的默认档直接上：那一档 opacity 0.17 + depthWrite false
 * 是给烧杯/锥形瓶这类「双面内腔叠出有效不透明度」的大器皿用的。滴管只有一根 ~2 mm
 * 的细管，0.17 在浅色台面上等于隐形，空管时更是整根消失（续跑规格 P1-2 / V26）。
 * 0.35 + depthWrite true 让管壁自己成形、空管也一定可辨；试剂罐/广口瓶同用此档，
 * 玻璃瓶身在米色台面上同样有轮廓（04 §五）。
 *
 * 其余参数（clearcoat 1 / roughness 0.06 / ior 1.5 / metalness 0 / DoubleSide）
 * 一律继承 `glassMaterial()`，不在两处各写一遍。
 */
function glassMaterialJar(): MeshPhysicalMaterial {
  const m = glassMaterial();
  m.opacity = 0.35;
  m.depthWrite = true;
  return m;
}

/* ------------------------------------------------------------------ 放大镜（016 补章） */

/**
 * 手持放大镜：φ50 镜片 + 镜框 + 短柄，平放台面。
 *
 * 这里只建模**外观**；真正的放大像由 `stage` 用同场景同材质的第二次渲染给出
 * （D-017-05：真实光学，不是 UI 缩放、不是贴图替换）。镜片本身做成一片薄玻璃，
 * 不参与成像——玩家看到的「放大」来自把放大镜移到表面皿上方时出现的视口。
 */
export class MagnifierObject extends ToolBase {
  constructor(id: string, card: ToolCard | undefined) {
    super(id, "magnifier");
    // 镜片口径取卡上的 lens_diameter_mm（缺省 50），这里按半径用
    const R = 25;
    // 手柄：沿 +x 平放，末端略粗
    const handle = new Mesh(
      new CylinderGeometry(3.6, 3.2, 46, 14).rotateZ(Math.PI / 2),
      metalMaterial("#3f4548", 0.52),
    );
    handle.position.set(R + 12, 5, 0);
    this.register(handle);
    // 镜框
    const ring = new Mesh(new TorusGeometry(R, 2.2, 12, 44), metalMaterial("#ccd1d5", 0.26));
    ring.position.set(0, 7.5, 0);
    ring.rotation.x = Math.PI / 2;
    this.register(ring);
    // 镜片（一片薄玻璃；成像在视口里）
    const lens = new Mesh(
      new CylinderGeometry(R - 1, R - 1, 1.4, 44),
      new MeshPhysicalMaterial({
        color: new Color("#e6f2f8"), roughness: 0.03, metalness: 0,
        transmission: 0.9, thickness: 1.6, transparent: true, opacity: 0.55,
      }),
    );
    lens.position.set(0, 7.5, 0);
    this.register(lens);
  }
}
