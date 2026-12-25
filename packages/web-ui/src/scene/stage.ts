/**
 * stage.ts — Three.js 正交 2.5D 舞台（spec-013）
 *
 * 职责：渲染（场景/器材/液体/粒子/线稿后处理）、交互（拾取/拖拽/倾倒/缩放平移）、
 * 帧循环与性能降级。**不产生任何化学数值**——液体颜色与气泡来自求解指令。
 */
import {
  ACESFilmicToneMapping, AmbientLight, Box3, CanvasTexture, CircleGeometry, Color, DirectionalLight,
  DoubleSide, Group,
  HemisphereLight, LatheGeometry, Mesh, MeshBasicMaterial, MeshPhysicalMaterial,
  OrthographicCamera, PCFShadowMap, Plane, PlaneGeometry, PMREMGenerator, Raycaster, RingGeometry,
  Scene, Vector2, Vector3, WebGLRenderer, WebGLRenderTarget, SRGBColorSpace,
} from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { CATEGORY_COLOR, DERIVED, TOKEN, backgroundTexture, glassMaterial, labelTexture, metalMaterial } from "./materials";
import { BENCH, categoryOfReagent, REAGENT_CATEGORIES, SCENE_EXTENT, SHELF_LOWER_Y, VIEW } from "./world";
import { buildBench, buildFavoritesGroup, nearestBottle, type BenchBuild, type ShelfReagent } from "./bench";
import { VesselObject } from "./vessel";
import { BurnerObject } from "./burner";
import { OutlineComposite } from "./outline";
import { BubbleField, FlameJet, SplashPool, SteamField } from "./particles";
import { PourStream } from "./pour";
import { levelForVolume, shapeFor } from "./profiles";
import { Physics2D } from "./physics2d";
import {
  BUBBLE_RATE_TTL_MS, bathLiquidColorOf, bubbleRate, bubbleRateAt,
  metalFlame, outletBubble, reactionBubble,
  reactionBubbleAt, TROUGH_CLEARANCE_MM,
} from "../lab";
import { ApparatusObject, isApparatusType } from "./apparatus";
import { grabOffsetOf, isBathApparatus } from "../thermal019";
import {
  BalanceObject, DropperObject, JarObject, MagnifierObject, PhMeterObject, RodObject, SpatulaObject,
  SplintObject, ThermometerObject, type ToolCard, type ToolObjectLike,
} from "./tools";
import { solidHeap } from "../benchPhysics";
import {
  blendSolidColors, crystalVisualOf, sedimentThicknessMm, settleTauS, stokesSettlingMmS,
} from "../benchSolids";
import { hash32, seededRandom, tiltOnDebris } from "../devicePhysics";
import { spoonFillFromHold, tiltFromPointer } from "../benchPhysics";
import {
  balanceReadingOf, currentFlow, footprint, hostVesselOf, jarFillMassG, shapeOf, supportYOf,
  toolBaseYOf, useLab, visualOf, type BenchItem,
} from "../lab";
import type { VisualState } from "../phenomenaVisual";
import type { DebrisPiece } from "../lab";
import {
  ExtrudeGeometry, ShapeGeometry, Shape, Line, LineBasicMaterial, BufferGeometry, Float32BufferAttribute,
  SphereGeometry, MeshStandardMaterial,
} from "three";

/** 一摊台面液渍：不建流体，30 s 后消失（04 §二.5）。 */
interface Puddle {
  mesh: Mesh;
  mat: MeshBasicMaterial;
  /** 高光片：没有它，一摊深色椭圆会被读成「影子」而不是「水」 */
  sheen: Mesh;
  sheenMat: MeshBasicMaterial;
  born: number;
  /** 首次落点的绘制不透明度（有色溶液更深，无色只留水痕） */
  base: number;
  /** 几何半径（mm）：后续按累计体积用缩放表达 */
  r0: number;
  /** 目标缩放：洒得越多摊得越大 */
  target: number;
  /** 累计洒出体积（mL） */
  vol: number;
  /** 最后一次扣账时刻：1.5 s 内视为同一次倾倒 */
  lastAt: number;
}

export interface StageStats {
  fps: number;
  p95Ms: number;
  drawCalls: number;
  triangles: number;
  particles: number;
  degraded: number;
}

export interface StageHooks {
  onDragStart: (id: string) => void;
  onDragTo: (x: number, z: number) => void;
  onDragEnd: () => void;
  onShelfPlace: (kind: "reagent" | "apparatus" | "solid", id: string, x: number, z: number) => void;
  /** 药匙舀取蓄积：按住时长 → 勺内填充率（null = 结束） */
  onScoopHold: (jarId: string, ratio: number | null) => void;
  /** 舀取落定：按填充率取粉 */
  onScoop: (jarId: string, fillRatio: number) => void;
  /** 按住/松开滴管（true=按住，false=松开收尾） */
  onDropperHold: (toolId: string, holding: boolean) => void;
  onPourTilt: (deg: number) => void;
  onEndPour: () => void;
  onSelect: (id: string | null) => void;
  onHover: (id: string | null) => void;
  onStats: (stats: StageStats) => void;
  onZoom: (zoom: number) => void;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/**
 * 放大镜观察窗：圆形，直径占视口高的 30%（NDC 半径 0.15）。
 *
 * 用 NDC 高度定尺寸而不是像素：换分辨率窗口大小比例不变，5× 的像素口径
 * 由 `renderMagnifier` 按当前主相机缩放反算视场，两者一起才能守住「250/f」。
 */
const MAG_R = 0.15;
const MAG_DIAM_FRAC = MAG_R * 2;

/** 仪器垫上可用取的器具（其余 spot 由各自的专用构造函数建）。 */
const TOOL_IDS = new Set([
  "electronic_balance", "spatula", "stirring_rod", "digital_thermometer", "ph_meter_pen",
  "magnifier_50mm",
]);

interface VesselRuntime {
  vessel: VesselObject;
  bubbles: BubbleField;
  steam: SteamField;
  /** 液面上方的金属焰（钠/钾入水）：没有反应时不显示 */
  flame: FlameJet;
  visual: VisualState | null;
  signature: string;
  /** 裂纹折线（首次开裂时创建；碎片化后随容器一起隐藏） */
  crack?: Line;
  /** 当前绘制位姿（倒扣/提出水面的过渡期间与 store 的最终位姿不同） */
  lastX: number;
  lastY: number;
  lastZ: number;
  /** 当前绘制翻转角：0 = 正放，π = 倒扣 */
  flipAngle: number;
  /** 倒扣入水的动画起点（拿到 at_ms 时建一次） */
  flip?: {
    t0: number; dur: number;
    fromX: number; fromY: number; fromZ: number; fromRot: number;
    toX: number; toY: number; toZ: number; toRot: number;
  };
  /** 本次入水的 at_ms，用来识别「新的一次入水」而不是每帧重启动画 */
  submergedAt?: number;
  /**
   * 压在碎玻璃上的支撑倾角（°，正 = 向右倒）。
   * 由 `tiltOnDebris` 按碎片真实高度算出，与 `item.tilt_deg`（倾倒角）相加——
   * 歪着摆在残骸上再倒液，两个角当然叠加。
   */
  supportTilt: number;
  /**
   * 沉降演化（014）：相组成 + 相量的记账与一阶覆盖率。
   * 覆盖率按 Stokes 特征时间推进（τ = 液柱高 / 终端速度），不写死「几秒沉完」。
   */
  settleKey?: string;
  settleMol?: number;
  /** 沉降起点（舞台时钟 ms）：覆盖率 = 1 − e^{−(now−t0)/τ}，是时间的解析函数 */
  settleT0?: number;
  /** 起点时刻的覆盖率基数（重新搅起后从 0.35·cov 继续沉，而不是从 0 重来） */
  settleBase?: number;
  /** 上一帧的舞台时钟（ms）：识别「时针被拨动」而不是真的过了很久 */
  settleLastNow?: number;
  settleCov: number;
}

/** 器材卡材质 → 台面摩擦（玻璃 0.42 / 橡胶 0.85 / 金属 0.50）。 */
function apFrictionOf(st: ReturnType<typeof useLab.getState>, apparatusId: string): number {
  const mat = st.apparatus.find((a) => a.apparatus_id === apparatusId)?.physics?.material;
  if (mat === "rubber") return 0.85;
  if (mat === "metal" || mat === "iron") return 0.50;
  return 0.42;
}

export class LabStage {
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera: OrthographicCamera;
  private readonly post: OutlineComposite;
  private readonly raycaster = new Raycaster();
  private readonly pointer = new Vector2();
  private readonly benchPlane = new Plane(new Vector3(0, 1, 0), 0);
  // ── 放大镜像（016 补章）：同场景同材质的第二次渲染，不是 UI 缩放 ──────────
  private readonly magRT: WebGLRenderTarget;
  private readonly magCam: OrthographicCamera;
  private readonly magOverlay = new Scene();
  private readonly magOverlayCam: OrthographicCamera;
  /** 圆形视场 = 镜片口径；外圈一道金属环，读作「从镜片里看出去」。 */
  private readonly magGizmo = new Group();
  private readonly magPlane: Mesh;
  private magOn = false;

  private readonly bench: BenchBuild;
  private readonly vessels = new Map<string, VesselRuntime>();
  private readonly burners = new Map<string, BurnerObject>();
  /** 工具类器材（天平/药匙/玻璃棒/温度计/pH 计/广口瓶）：无液体，按状态推进读数与堆积。 */
  private readonly tools = new Map<string, ToolObjectLike>();
  private readonly shelfObjects = new Group();
  private readonly overlays = new Group();
  private readonly splash = new SplashPool(160);
  /** 台面液渍贴花（30 s 生命周期）：不建流体，见 addSpill */
  private readonly spills: Puddle[] = [];
  /** 同一只容器的液渍按事件合并：逐帧新建会沿瓶身拖出一条圆点虚线 */
  private readonly spillBy = new Map<string, Puddle>();
  /** 每条暴沸事件只播一次溅落（按时刻去重，不按帧）。 */
  private readonly splashSeen = new Map<string, number>();
  private readonly tmpSplashPoint = new Vector3();
  private readonly stream = new PourStream();
  private readonly dragGhost: Mesh;
  private readonly dragBadge: Mesh;
  /** 进入非法落点的时刻：抖 3 次（3 × 90 ms）就停，不持续晃 */
  private invalidDropAt = 0;
  /** 选中徽章的画布纹理与当前文字（文字不变就不重绘） */
  private badgeMesh: Mesh;
  private badgeTex: CanvasTexture | null = null;
  private badgeText = "";
  private badgeAspect = 1;
  /**
   * DOM 贴标（`.scene-label`）此刻是否可见。两处都是「名称 + 读数」的同一块信息，
   * 同时出现就是同一行字在一帧里印两遍（P2-5）。面板可见 → 3D 徽章让位；
   * 面板因模式隐藏（dragging / pouring）→ 徽章补位，选中件头顶始终有名字。
   */
  private labelVisible = false;
  /** 悬停填充面（04 §七：轮廓 2 px + 青色 15% 填充） */
  private hoverFill!: Mesh;
  /** 台面实体与玻璃碎片的二维刚体世界（rapier2d）；台面 + 两侧挡边在构造时建好 */
  private readonly physics = new Physics2D({
    onSpill: (id, ml) => {
      // 状态层扣账（体积/溶质/提示），渲染层留 30 s 液渍贴花
      useLab.getState().spillFrom(id, ml, "tip");
      this.addSpill(id, ml);
    },
    onBreak: (id, cause) => useLab.getState().breakVessel(id, cause),
  });
  /** 上一帧被拖的件：松手那一帧要交还重力（运动学 → 动态） */
  private prevDragId: string | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private lastPoseAt = 0;
  private readonly debrisMeshes = new Map<string, Mesh>();
  /**
   * 检漏气泡（011 §6）：接口抹过肥皂水且当下有压差时才冒。
   * 用固定池 + 复活，不每帧 new Mesh——气泡最多几十个，但每帧新建会让 GC 抖动。
   */
  private readonly bubbleGroup = new Group();
  private readonly bubblePool: Mesh[] = [];
  /**
   * `topY` 只给**水下管口**的气泡：它们升到水面就该破，不能像肥皂泡那样一路飘到天上。
   * 检漏气泡没有 topY（贴着缝鼓大、破），两类共用同一个池子靠这一个字段区分。
   */
  private readonly bubbleState: Array<{
    life: number; vy: number; life0: number; size: number; topY?: number;
  }> = [];
  private bubbleAccum = new Map<string, number>();
  /** 水下管口的气泡生成余数（按导管 id 记，和检漏的 bubbleAccum 互不干扰） */
  private readonly outletAccum = new Map<string, number>();
  /** 正在飞的塞子（id → 刚体已建）：位姿由物理决定，落地后才交回 store */
  private readonly flying = new Set<string>();
  /** 每只容器的冒泡相位：让新泡沿着缝**轮流落位**，而不是挤在一处 */
  private bubblePhase = new Map<string, number>();
  /** 当前可见的检漏气泡数（DEV 钩子/测试读，渲染不依赖它） */
  private bubbleLive = 0;
  /**
   * 气泡用的确定性随机（LCG）。用 Math.random 会让黄金截图每次都不一样——
   * 04 §10.1 要求「固定相机/固定状态 → 可复现」，所以画面里每一处随机都得可复算。
   */
  private bubbleRng = 0x9e3779b9;

  /** 已生成的碎片签名（只用于快速判断「这帧有没有新碎片」） */
  private debrisSig = "";

  private zoom = 1;
  private panX = 0;
  private panY = 0;
  private width = 1;
  private height = 1;
  private dpr = 1;
  private raf = 0;
  private lastTs = 0;
  private timeS = 0;
  private fixedTime: number | null = null;
  private disposed = false;
  private readonly frameTimes: number[] = [];
  private lastStatsAt = 0;
  private lastPickAt = 0;
  private dragging = false;
  /** 起拖锚点补偿：抓的是 elevated 器材（盘上/浴中/炉内），拖动全程补偿指针落点与台面投影之差 */
  private grabOffset = { x: 0, z: 0 };
  private panning = false;
  private panStart = { x: 0, y: 0, panX: 0, panY: 0 };
  private hoverId: string | null = null;
  /** 常用架签名：收藏集合变了才重建瓶树（家具不重建） */
  private favoriteSig = "";
  /** 选中/悬停框：2 px 描边 + 四角句柄（04 §七）。屏幕像素尺寸，随 zoom 反算 mm。 */
  private selFrame = new Group();
  private selBars: Mesh[] = [];
  private selHandles: Mesh[] = [];
  /** 句柄的浅色衬底（与 selHandles 一一对应，只服务可辨性） */
  private selHalos: Mesh[] = [];
  private hoverFrame = new Group();
  private hoverBars: Mesh[] = [];
  /** 舀取手势：按住广口瓶蓄积，指针位移超阈值则转为拖拽。 */
  private scoop: { id: string; t0: number; x: number; y: number } | null = null;
  /** 滴管按压态：按住不动=吸/滴，位移超阈值升级为拖拽（同一手势不打架） */
  private dropper: { id: string; x: number; y: number } | null = null;
  /** 每支滴管已出现的滴数（比对新值决定补几颗液珠） */
  private readonly dropCount = new Map<string, number>();
  private degradeLevel = 0;
  private slowFrames = 0;
  private degradeTick = 0;

  constructor(
    private readonly container: HTMLElement,
    private readonly hooks: StageHooks,
    reagents: ShelfReagent[],
  ) {
    this.renderer = new WebGLRenderer({
      antialias: false, alpha: false, powerPreference: "high-performance", stencil: false,
    });
    this.renderer.setClearColor(new Color("#eef0ea"), 1);
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.96;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.localClippingEnabled = true;
    const r = this.renderer as unknown as { transmissionResolutionScale?: number };
    if ("transmissionResolutionScale" in this.renderer) r.transmissionResolutionScale = 0.5;
    this.renderer.domElement.className = "scene-canvas";
    container.appendChild(this.renderer.domElement);

    this.camera = new OrthographicCamera(-900, 900, 600, -600, VIEW.near, VIEW.far);
    this.camera.position.set(0, 0, VIEW.distance);
    this.camera.lookAt(0, 0, 0);

    this.scene.background = backgroundTexture();
    this.setupLights();
    this.bench = buildBench(reagents);
    this.scene.add(this.bench.group);
    this.scene.add(this.overlays);
    this.favoriteSig = reagents.map((r) => r.compound_id).join(",");

    this.dragGhost = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({
      color: new Color("#2f6b4f"), transparent: true, opacity: 0.16, depthWrite: false,
    }));
    this.dragGhost.rotation.x = -Math.PI / 2;
    this.dragGhost.visible = false;
    // 落点提示是三维场景里的 UI 叠层：不参与深度测试，才不会被容器本体挡住
    (this.dragGhost.material as MeshBasicMaterial).depthTest = false;
    this.dragGhost.renderOrder = 9;
    // 7° 俯视下水平落点框会被压成一条线：非法落点再加一个正对相机的红环，
    // 语义（落点范围）与可读性（一眼看到「不行」）兼顾。
    // 细环 + 中等透明度：粗环会像「禁止」图标一样糊住整件器材，
    // 反而看不清落点覆盖（04 §七只要求 20% 覆盖，环是可读性辅助）
    this.dragBadge = new Mesh(new RingGeometry(0.9, 1, 48), new MeshBasicMaterial({
      color: new Color("#c0392b"), transparent: true, opacity: 0.6, depthTest: false, side: DoubleSide,
    }));
    // 环躺在地面上（与落点矩形同心）：正对相机的大环会像「禁止」图标糊住器材，
    // 而 7° 俯视下地面矩形又被压成细条——两者叠加才既读得出范围、又不遮物。
    this.dragBadge.rotation.x = -Math.PI / 2;
    this.dragBadge.renderOrder = 10;
    this.dragBadge.visible = false;
    this.overlays.add(this.dragBadge);
    this.overlays.add(this.dragGhost);

    // 选中框：四条 2 px 边 + 四角句柄。用薄矩形而不是 Line（WebGL 的 linewidth
    // 在多数驱动上恒为 1 px，写 2 也没用）；depthTest false 保证不被液体/玻璃盖住。
    //
    // 颜色（P1-1「测试可见、玩家不可见」的根因）：上一版取 --accent 提亮 20% 的 #3aa87a，
    // 压在浅台面 #d9d2c4 上只有 1.98:1 —— 肉眼等于没有。现在用 DERIVED.accentStrong
    // (#1b5238)：同色相、相对亮度 0.087，对 #d9d2c4 = 6.04:1、对墙 #eef0ea = 7.91:1，
    // 过 B2/V27 的 4.5:1。并关掉 tone mapping（toneMapped:false）——
    // 否则同一支墨绿经 ACES 压缩后亮度会漂，对比度算不准也画不稳。
    const frameMat = () => new MeshBasicMaterial({
      color: new Color(DERIVED.accentStrong), transparent: true, depthTest: false, depthWrite: false,
      toneMapped: false,
    });
    for (let i = 0; i < 4; i++) {
      const bar = new Mesh(new PlaneGeometry(1, 1), frameMat());
      bar.renderOrder = 20;
      bar.visible = false;
      this.selFrame.add(bar);
      this.selBars.push(bar);
      const hb = new Mesh(new PlaneGeometry(1, 1), frameMat());
      hb.renderOrder = 23;
      hb.visible = false;
      this.selFrame.add(hb);
      this.selHandles.push(hb);
      // 句柄的浅色衬底：深色方块压在深色瓶身上会消失（「句柄可见」是命中优先级的可见依据）。
      // 双色（衬底 + 实心）在明暗两种底上都读得出来，且句柄尺寸可辨。
      const halo = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({
        color: new Color(DERIVED.accentPaper), transparent: true, opacity: 0.95,
        depthTest: false, depthWrite: false, toneMapped: false,
      }));
      halo.renderOrder = 22;
      halo.visible = false;
      this.selFrame.add(halo);
      this.selHalos.push(halo);
      const hbar = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({
        color: new Color(TOKEN.accent), toneMapped: false, depthTest: false, depthWrite: false,
        transparent: true, opacity: 1,
      }));
      hbar.renderOrder = 19;
      hbar.visible = false;
      this.hoverFrame.add(hbar);
      this.hoverBars.push(hbar);
    }
    // 悬停还要一块 15% 的青色面：只有细边的话，0.4× 缩放下和「没选中」几乎一样
    this.hoverFill = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({
      color: new Color(TOKEN.accent), transparent: true, opacity: 0.15,
      depthTest: false, depthWrite: false, side: DoubleSide,
    }));
    this.hoverFill.renderOrder = 18;
    this.hoverFill.visible = false;
    this.hoverFrame.add(this.hoverFill);
    // 名称徽章（04 §七：12 px、贴标同款）：贴在包围盒上沿内侧，选中即读得到名字，
    // 不必等 60 mm 引线贴标飘到视口外。文字用 canvas 纹理，按屏幕像素反算毫米，
    // 缩放时字高恒定 12 px——否则 zoom 2.5× 会变成 30 px 的广告牌。
    this.badgeMesh = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({
      transparent: true, depthTest: false, depthWrite: false,
    }));
    this.badgeMesh.renderOrder = 22;
    this.badgeMesh.visible = false;
    this.selFrame.add(this.badgeMesh);

    this.selFrame.visible = false;
    this.hoverFrame.visible = false;
    this.overlays.add(this.selFrame);
    this.overlays.add(this.hoverFrame);

    this.scene.add(this.stream.mesh);
    this.overlays.add(this.splash.mesh);
    // 碎片刚体世界：台面（无限平面，顶面 y = 0）+ 两侧挡边（把碎屑留在台面上）
    this.physics.ensureBench(780);
    this.physics.ensureWalls(780);
    this.scene.add(this.bubbleGroup);
    // 气泡池：48 个（一圈肥皂泡要铺满接合缝才像「抹了肥皂水」，
    // 24 个在 84 mm 的口沿上只够排小半圈，看着像几颗珠子）
    const bubbleGeo = new SphereGeometry(2.4, 12, 8);
    {
      // 顶点色：顶白、下蓝灰。不进描边之后球体只剩环境光的微小梯度，
      // 在米色墙上就是一片白；给它一层纵向明暗，才看得出「是个鼓起来的泡」。
      const pos = bubbleGeo.attributes.position!;
      const cTop = new Color("#ffffff");
      const cBot = new Color("#9dc2da");
      const cols: number[] = [];
      for (let i = 0; i < pos.count; i++) {
        const t = Math.max(0, Math.min(1, (1 - pos.getY(i) / 2.4) / 2));
        const c = cTop.clone().lerp(cBot, t ** 1.5);
        cols.push(c.r, c.g, c.b);
      }
      bubbleGeo.setAttribute("color", new Float32BufferAttribute(cols, 3));
    }
    for (let i = 0; i < 48; i++) {
      // 肥皂膜不是塑料珠：近白的本体 + 极低粗糙度（高光成一小点）+ 不加厚度。
      const m = new Mesh(bubbleGeo, new MeshStandardMaterial({
        vertexColors: true, roughness: 0.04, metalness: 0, envMapIntensity: 2.2,
        transparent: true, opacity: 0, depthWrite: false,
      }));
      m.visible = false;
      // layer 1 = 不进轮廓 pass。气泡是半透明的薄膜，被描一圈墨线就变成
      // 「深色小浆果」——那是描边，不是肥皂泡（3–5 mm 时墨线仍占到直径的 1/4）。
      // 立体感改由顶点色给：上白下蓝灰，球就有了明暗。
      m.layers.set(1);
      this.bubbleGroup.add(m);
      this.bubblePool.push(m);
      this.bubbleState.push({ life: 0, vy: 0, life0: 1.6, size: 1 });
    }

    this.post = new OutlineComposite(1);
    // 放大镜像：320×320 的离屏渲染 + 屏幕空间一块**圆形**观察窗。只在放大镜对准
    // 表面皿时渲染，不进常驻队列（`renderMagnifier` 每帧末按需触发）。
    // 正方形的理由：镜片是圆的，正方形的渲染目标贴到圆形视场上不会把画面拉扁。
    this.magRT = new WebGLRenderTarget(320, 320);
    // 视场由 zoom 在每帧按「倍率 = 250/f」反算（见 renderMagnifier），这里只给单位方框
    this.magCam = new OrthographicCamera(-1600, 1600, 1600, -1600, VIEW.near, VIEW.far);
    this.magOverlayCam = new OrthographicCamera(-1, 1, 1, -1, -1, 1);
    this.magPlane = new Mesh(
      new CircleGeometry(MAG_R, 64),
      new MeshBasicMaterial({ map: this.magRT.texture, depthTest: false, transparent: true }),
    );
    // 镜框：圆视场的边缘那道细环。没有它，一块圆形贴图读起来像「透视叠了个圆」，
    // 有它才是「透过镜片看」——视场边界正是镜片口径（真实光学里也就该是这样）。
    const magEdge = new Mesh(
      new RingGeometry(MAG_R * 0.985, MAG_R * 1.03, 64),
      new MeshBasicMaterial({ color: "#c9cfd4", depthTest: false, transparent: true, opacity: 0.92 }),
    );
    // 渐晕：镜片边缘的光衰减（真实透镜的渐晕），同时把观众的视线收到画面中心——
    // 窗里是白皿白晶体，没有这一层边缘压暗，整块读起来会像「墙上贴了张白纸」。
    const vignette1 = new Mesh(
      new RingGeometry(MAG_R * 0.52, MAG_R, 64),
      new MeshBasicMaterial({ color: "#1d1f22", transparent: true, opacity: 0.07, depthTest: false }),
    );
    const vignette2 = new Mesh(
      new RingGeometry(MAG_R * 0.84, MAG_R, 64),
      new MeshBasicMaterial({ color: "#1d1f22", transparent: true, opacity: 0.10, depthTest: false }),
    );
    this.magGizmo.add(this.magPlane, vignette1, vignette2, magEdge);
    this.magGizmo.position.set(0.75, 0.60, 0);
    this.magGizmo.visible = false;
    this.magOverlay.add(this.magGizmo);
    this.attachEvents();
    this.resize();
    // DEV 钩子：检漏气泡的可观测性（测试读「此刻可见气泡数」与它们的屏幕位置）
    if (import.meta.env.DEV) {
      (window as unknown as Record<string, unknown>).__stBubbles = () => ({
        live: this.bubbleLive,
        rate: Object.fromEntries(bubbleRate),
        at: this.bubblePool.filter((m) => m.visible).map((m) => ({
          x: m.position.x, y: m.position.y, z: m.position.z,
        })),
      });
    }
    this.raf = requestAnimationFrame(this.loop);
  }

  /* ----------------------------- 场景搭建 ----------------------------- */

  private setupLights(): void {
    const pmrem = new PMREMGenerator(this.renderer);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04);
    this.scene.environment = env.texture;
    // 04 §4.2：RoomEnvironment 做 PMREM、envMapIntensity 1.0。上一版压到 0.32——
    // 环境光只剩 1/3，玻璃的 clearcoat 高光与金属的反射全被抹平（P0-2「没有材质层次」）。
    this.scene.environmentIntensity = 0.08;
    pmrem.dispose();

    // 灯全用**中性白**：上一版主光 #fff7ea ×2.05 把台面推到 (241,228,198)，
    // 离令牌 #d9d2c4 差一条街（整幅画面发米黄，P0-2）。颜色由材质给，灯只给亮度。
    this.scene.add(new AmbientLight(new Color("#f4f4f4"), 0.13));
    this.scene.add(new HemisphereLight(new Color("#f8f8f8"), new Color("#b8b8b8"), 0.58));

    const key = new DirectionalLight(new Color("#ffffff"), 1.42);
    key.position.set(240, 1700, 640);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    // 阴影相机要盖住整面背板（x±800、y 0…780）与台面：上一版 ±1000/±900 在
    // 斜光下会在背板上切出一条明暗分界线（「墙上有一块亮斑」）。留足余量。
    key.shadow.camera.left = -1500;
    key.shadow.camera.right = 1500;
    key.shadow.camera.top = 1300;
    key.shadow.camera.bottom = -1100;
    key.shadow.camera.near = 200;
    key.shadow.camera.far = 3600;
    key.shadow.bias = -0.0006;
    key.shadow.normalBias = 1.6;
    key.shadow.radius = 4;
    // 阴影是「接触感」的主要来源（04 §4.2：阴影透明度 0.18–0.25）：太淡等于没接地
    key.shadow.intensity = 0.62;
    this.scene.add(key);

    const fill = new DirectionalLight(new Color("#ffffff"), 0.45);
    fill.position.set(-900, 600, 700);
    this.scene.add(fill);

    const rim = new DirectionalLight(new Color("#ffffff"), 0.85);
    rim.position.set(-200, 900, -1000);
    this.scene.add(rim);

    // 正面补光：抬亮柜体正立面（竖直面拿不到主光的 N·L）与器皿正立面
    const front = new DirectionalLight(new Color("#ffffff"), 1.32);
    front.position.set(120, 260, 1600);
    this.scene.add(front);
  }

  /** 器材卡里工具类需要的物理字段（尺寸/分辨率/勺容/时间常数）。 */
  private toolCard(apparatusId: string): ToolCard | undefined {
    const ap = useLab.getState().apparatus.find((a) => a.apparatus_id === apparatusId);
    if (!ap) return undefined;
    return {
      width_mm: ap.render?.width_mm,
      height_mm: ap.render?.height_mm,
      wall_thickness_mm: ap.physics?.wall_thickness_mm,
      resolution_g: ap.physics?.resolution_g,
      capacity_g: ap.physics?.capacity_g,
      pan_height_mm: ap.physics?.pan_height_mm,
      capacity_mL: ap.capacity_mL,
      spoon_volume_mL: ap.physics?.spoon_volume_mL,
      tip_outer_mm: ap.physics?.tip_outer_mm,
      response_tau_s: ap.physics?.response_tau_s,
    };
  }

  private createTool(apparatusId: string, id: string): ToolObjectLike | null {
    const ap = useLab.getState().apparatus.find((a) => a.apparatus_id === apparatusId);
    // 装置类（铁架台/铁圈/三脚架/石棉网/漏斗/滤纸/胶塞/导管/橡胶管/水槽/毛玻璃片/肥皂水/抹布）
    // 走独立的几何工厂：它们没有读数，但有接口与装配关系
    if (isApparatusType(ap?.type)) {
      return new ApparatusObject(id, apparatusId, {
        type: ap?.type,
        width_mm: ap?.render?.width_mm,
        height_mm: ap?.render?.height_mm,
        capacity_mL: ap?.capacity_mL,
        wall_thickness_mm: ap?.physics?.wall_thickness_mm,
        empty_mass_g: ap?.physics?.empty_mass_g,
        port_kinds: ap?.physics?.port_kinds,
        stopper_bottom_mm: ap?.physics?.stopper_bottom_mm,
        stopper_height_mm: ap?.physics?.stopper_height_mm,
        stopper_holes: ap?.physics?.stopper_holes,
        neck_inner_mm: ap?.physics?.neck_inner_mm,
        tube_length_mm: ap?.physics?.tube_length_mm,
        tube_inner_mm: ap?.physics?.tube_inner_mm,
        filter_pore_um: ap?.physics?.filter_pore_um,
        filter_area_mm2: ap?.physics?.filter_area_mm2,
        cloth_area_mm2: ap?.physics?.cloth_area_mm2,
        stopper_hold_kPa: ap?.physics?.stopper_hold_kPa,
        bath_medium: ap?.physics?.bath_medium,
        bath_color: ap?.physics?.bath_medium ? bathLiquidColorOf(String(ap.physics.bath_medium)) : undefined,
        liquid_top_frac: (ap?.render as { liquid_top_frac?: number } | undefined)?.liquid_top_frac,
      });
    }
    const card = this.toolCard(apparatusId);
    switch (apparatusId) {
      case "electronic_balance": return new BalanceObject(id, card);
      case "spatula": return new SpatulaObject(id, card);
      case "stirring_rod": return new RodObject(id, card);
      case "digital_thermometer": return new ThermometerObject(id, card);
      case "ph_meter_pen": return new PhMeterObject(id, card);
      case "dropper": return new DropperObject(id, card);
      case "wooden_splint": return new SplintObject(id, card);
      case "magnifier_50mm": return new MagnifierObject(id, card);
      case "reagent_jar": return new JarObject(id, card, shapeFor("reagent_jar", 250));
      default: return null;
    }
  }

  /** 容器里的未溶固体：按休止角堆在杯底（质量来自 store，形状来自事实层粒径/堆密度）。 */
  private applyVesselSolids(vessel: VesselObject, item: BenchItem): void {
    if (item.solids.length === 0) {
      vessel.setSolids(0, 0, "#f2f1ea");
      vessel.setCrystals(0, 0, "#ffffff", "powder");
      return;
    }
    const cats = useLab.getState().solids;
    // 016：投料粉末与长出来的晶体分两种形态画——粉末是休止角锥，晶体是按晶习的一簇晶面。
    // 「无源不画」在这里自然成立：没有 origin=crystal 的固相，就没有任何晶体视觉。
    const grown = item.solids.filter((x) => x.origin === "crystal");
    const powder = item.solids.filter((x) => x.origin !== "crystal");

    const topPowder = powder.length ? powder.reduce((a, b) => (b.mass_g > a.mass_g ? b : a)) : null;
    const specPowder = topPowder ? cats.find((s) => s.compound_id === topPowder.compound_id) : null;

    // 有源才可画（验收 7）：判定在纯函数里，测试能直接断言「没有 origin=crystal 就没有晶体」
    const cv = crystalVisualOf(grown, cats);
    if (cv) {
      // 悬浮/沉降与凝胶全部读物理层的 `solidForm`，渲染不改写比例：
      // 细晶悬着、粗晶沉底是 d50 的后果；`gelled` 时整杯连片，前沿由 φ 推。
      const sf = item.solidForm;
      const gelled = sf?.slurry.gelled === true;
      const phi = sf?.slurry.phi ?? 0;
      const phiGel = sf?.slurry.phi_gel ?? 0.3;
      const fillFrontFrac = gelled
        ? Math.max(0.45, Math.min(1, 0.45 + 0.55 * (phi - phiGel) / Math.max(0.08, 1 - phiGel)))
        : 1;
      vessel.setCrystals(cv.mass_g, cv.d50_mm, cv.color, cv.habit, {
        suspendedG: sf?.settle.reduce((n, s) => n + s.suspended_g, 0) ?? 0,
        settledG: sf?.settle.reduce((n, s) => n + s.settled_g, 0) ?? 0,
        gelled,
        fillFrontFrac,
      });
    } else {
      vessel.setCrystals(0, 0, "#ffffff", "powder");
    }
    if (topPowder && specPowder) {
      // 宽口浅盆（冰浴盆、蒸发皿）里「堆成锥」是错的：盆底只有几毫米宽，
      // 锥会把固体从盆底挤出来（冰浴首版看起来像盆里浮着一顶白帽子）。
      // 浅盆按内腔截面积铺成截锥——体积一样的固体，铺出来就是真实的水位面。
      // 判据用「口径/深」：烧杯 0.39、量筒更小；冰浴盆 0.89、蒸发皿 1.06。
      const wide = vessel.shape.mouthRadius_mm >= vessel.shape.height_mm * 0.7;
      if (wide) {
        vessel.setSolids(0, 0, specPowder.color);
        vessel.setSolidsBed(topPowder.mass_g / Math.max(0.05, specPowder.bulk_density_g_ml), specPowder.color);
      } else {
        const heap = solidHeap(topPowder.mass_g, specPowder.bulk_density_g_ml, specPowder.angle_of_repose_deg,
          Math.max(3, vessel.shape.width_mm / 2 - 3));
        vessel.setSolids(heap.radius_mm, heap.height_mm, specPowder.color);
      }
    } else {
      vessel.setSolids(0, 0, "#f2f1ea");
    }
  }

  /**
   * 沉淀沉降层（014 §6）。
   *
   * 厚度由固相体积 / 杯底截面积给出（含 0.5 堆积空隙率），覆盖率按 Stokes 特征时间一阶推进
   * （τ = 液柱高 / 终端速度）。终端速度优先取现象指令（求解器按 d50 与密度算的权威值），
   * 指令未到的首帧按同一公式兜底。相组成变化或相量明显增长 → 视为重新搅起，覆盖率打折。
   */
  private applyVesselSediment(rt: VesselRuntime, item: BenchItem): number {
    const ps = item.precipitates ?? [];
    const totalMol = ps.reduce((s, p) => s + p.mol, 0);
    if (ps.length === 0 || totalMol <= 1e-12) {
      rt.settleCov = 0;
      rt.settleKey = undefined;
      rt.settleMol = undefined;
      rt.settleT0 = undefined;
      rt.settleBase = undefined;
      rt.settleLastNow = undefined;
      rt.vessel.setSediment(0, 0, "#f2f1ea", 0);
      return 0;
    }
    // 用舞台时钟（fixedTime 优先）：黄金截图能给定一个确定时刻，覆盖率可复现
    const now = this.clock();

    const shape = shapeOf(item);
    const baseR = Math.max(2, shape.width_mm / 2 - 2.5);
    const level = Math.min(shape.height_mm, levelForVolume(shape, item.volume_mL));
    const directiveV = rt.visual?.precipitate?.stokes_mm_s ?? 0;
    const fallbackV = ps.reduce(
      (v, p) => Math.max(v, stokesSettlingMmS(p.d50_mm, p.density_g_ml)), 0);
    const tau = settleTauS(directiveV > 0 ? directiveV : fallbackV, level);
    if (!Number.isFinite(tau) || tau <= 0) {
      rt.settleCov = 0;
      rt.vessel.setSediment(0, 0, "#f2f1ea", 0);
      return 0;
    }

    const key = ps.map((p) => p.phase_name).sort().join("+");
    const grew = rt.settleMol !== undefined && totalMol > rt.settleMol * 1.05 + 1e-9;
    // 时钟跳变（黄金截图把时针拨到几小时后）不是「又倒了一批」：跳变帧不重新计时，
    // 否则回溯锚点落在跳变时刻，覆盖率立刻归零，静置半小时的画面永远出不来。
    const jumped = rt.settleLastNow !== undefined && now - rt.settleLastNow > 60_000;
    const fresh = rt.settleT0 === undefined;
    const resuspend = !jumped && (fresh || key !== rt.settleKey || grew);
    if (resuspend) {
      // 新相出现 / 又倒进来一批 → 絮体被重新搅起：已沉的那部分不会飞起来，覆盖率打折而非归零
      rt.settleBase = fresh ? 0 : clamp((rt.settleCov ?? 0) * 0.35, 0, 0.99);
      rt.settleT0 = now;
      rt.settleKey = key;
    } else if (key !== rt.settleKey) {
      rt.settleKey = key;
    }
    rt.settleMol = totalMol;
    rt.settleLastNow = now;

    // 覆盖率始终是时间的解析函数：cov = 1 − (1 − 基数)·e^{−Δ/τ}
    // （逐帧累加会在掉帧/暂停后与真实沉降进度脱节，且截图定格无法复现）
    const t0 = rt.settleT0 ?? now;
    const elapsedS = Math.max(0, now - t0) / 1000;
    const base = rt.settleBase ?? 0;
    rt.settleCov = clamp(1 - (1 - base) * Math.exp(-elapsedS / tau), 0, 1);

    const thickness = sedimentThicknessMm(ps, Math.PI * baseR * baseR, rt.settleCov);
    const color = blendSolidColors(
      ps.map((p) => ({ color: p.color, mass_g: p.mol * p.molar_mass_g_mol })),
    ) ?? ps[0]?.color ?? "#f2f1ea";
    // 铺展模型：沉降层是**整片铺在杯底**、随覆盖率长厚（真实悬浮液不会先在正中堆一个小圆饼）。
    // 覆盖率低时靠透明度表达「只有薄薄一层」，而不是缩成一小块——缩半径读起来像「杯里悬着个东西」。
    const radius = baseR * (0.94 + 0.06 * Math.sqrt(rt.settleCov));
    rt.vessel.setSediment(radius, thickness, color, rt.settleCov);
    return rt.settleCov;
  }

  /** 用容器里固相的实际颜色覆盖悬浮液乳光色（陈化/光敏后的显示色优先）。 */
  private tintColloidByPrecipitates(visual: VisualState | null, item: BenchItem): VisualState | null {
    const ps = item.precipitates ?? [];
    if (!visual || !visual.colloid || ps.length === 0) return visual;
    const hex = blendSolidColors(
      ps.map((p) => ({ color: p.color, mass_g: p.mol * p.molar_mass_g_mol })),
    );
    if (!hex) return visual;
    const rgba = this.rgbaFromHex(hex);
    if (!rgba) return visual;
    return { ...visual, colloid: { ...visual.colloid, color: rgba } };
  }

  /** #rrggbb → 0–255 RGBA（表现层换色；不做色彩管理）。 */
  private rgbaFromHex(hex: string): [number, number, number, number] | null {
    const h = hex.replace("#", "");
    if (h.length !== 6) return null;
    const v = Number.parseInt(h, 16);
    if (!Number.isFinite(v)) return null;
    return [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff, 255];
  }

  /** 舞台时钟：黄金截图用 fixedTime 定格，运行时用真实时钟。 */
  private clock(): number {
    return this.fixedTime ?? performance.now();
  }

  /** 覆盖率越高，悬浮絮体越少：散射强度按覆盖率削掉（仅表现层，不改化学量）。 */
  private dimmedBySettling(visual: VisualState | null, coverage: number): VisualState | null {
    if (!visual || coverage <= 0.01 || !visual.colloid) return visual;
    // 下限压到 2 %：杯底已经积起一层时，液里就不该再飘着可见的絮体了——
    // 早先留 8 % 的残量，沉降到底后整杯仍在「下雪」，与杯底的饼自相矛盾。
    const keep = Math.max(0.02, 1 - 0.98 * coverage);
    return { ...visual, colloid: { ...visual.colloid, amount: visual.colloid.amount * keep } };
  }

  /** 工具状态：广口瓶显示瓶内粉堆（休止角锥），药匙显示勺里的粉。 */
  private applyToolState(tool: ToolObjectLike, item: BenchItem): void {
    if (tool instanceof BalanceObject) {
      const state = useLab.getState();
      tool.setReading(balanceReadingOf(item, state.items, state.solids).reading_g);
      return;
    }
    if (tool instanceof ThermometerObject || tool instanceof PhMeterObject) {
      // 探头插进哪个容器就读哪个：按探头尖端的台面落点判定，液面高度也参与
      const state = useLab.getState();
      const tip = tool.tipWorld();
      const target = state.items.find((it) => {
        if (it.kind !== "vessel" && it.kind !== "reagent_bottle") return false;
        if (it.volume_mL <= 0.05) return false;
        const f = footprint(it);
        if (tip.x < f.x0 || tip.x > f.x1 || tip.z < f.z0 || tip.z > f.z1) return false;
        // 探头尖端要低于液面：液面高度由体积-高度积分给出
        return tip.y <= supportYOf(it, state.items) + levelForVolume(shapeOf(it), it.volume_mL) + 2;
      });
      const panel = target ? state.panelByContainer[target.instance_id] : undefined;
      const now = performance.now();
      if (tool instanceof ThermometerObject) {
        tool.updateReading(target ? target.temperature_K - 273.15 : null, now, 1, " °C");
      } else {
        tool.updateReading(target && Number.isFinite(panel?.ph) ? panel!.ph : null, now, 2);
      }
      return;
    }
    if (tool instanceof DropperObject) {
      const state = useLab.getState();
      const card = state.apparatus.find((a) => a.apparatus_id === "dropper");
      const capacity = card?.capacity_mL ?? 2;
      // 液体颜色跟着溶液走：滴管里装的是硫酸铜就不是清水色
      const solute = item.contents.find((c) => c.compound_id !== "water");
      const color = solute
        ? state.reagents.find((r) => r.compound_id === solute.compound_id)?.solution_color
        : undefined;
      tool.setFill(capacity > 0 ? item.volume_mL / capacity : 0, color ?? undefined);
      // 滴数增加 → 补出对应颗数的液珠（一次最多补 3 颗，避免长按后一帧爆出十几颗）
      const hold = state.dropperHold;
      const shown = this.dropCount.get(item.instance_id) ?? 0;
      if (hold && hold.toolId === item.instance_id) {
        const grow = hold.drops - shown;
        if (grow > 0) {
          for (let i = 0; i < Math.min(3, grow); i++) tool.spawnDrop(color ?? undefined);
          this.dropCount.set(item.instance_id, hold.drops);
        }
      } else if (shown > 0) {
        this.dropCount.delete(item.instance_id);
      }
      return;
    }
    if (tool instanceof SplintObject) {
      tool.setLit(Boolean(item.lit));
      return;
    }
    if (tool instanceof JarObject) {
      const entry = item.solids.reduce<{ compound_id: string; mass_g: number } | null>(
        (acc, s) => (acc && acc.mass_g >= s.mass_g ? acc : { compound_id: s.compound_id, mass_g: s.mass_g }),
        null,
      );
      const spec = entry ? useLab.getState().solids.find((s) => s.compound_id === entry.compound_id) : undefined;
      if (!entry || !spec) { tool.setHeap(0, 0, "#f2f1ea"); return; }
      const shape = tool.readShape();
      const baseR = shape.kind === "lathe" ? Math.max(4, shape.mouthRadius_mm - 2.2) : shape.width_mm / 2;
      const heap = solidHeap(entry.mass_g, spec.bulk_density_g_ml, spec.angle_of_repose_deg, baseR);
      tool.setHeap(heap.radius_mm, heap.height_mm, spec.color);
    }
  }

  /* ----------------------------- 同步状态 ----------------------------- */

  /**
   * 名称徽章的画面：与 `.scene-label` 同款字体/底色，只是更紧凑（12 px 文字、6 px 侧距）。
   * 画布按 3× 采样再缩到 12 px，缩略与高分屏都不糊。
   */
  private setBadgeText(text: string): void {
    if (text === this.badgeText && this.badgeTex) return;
    this.badgeText = text;
    const dpr = 3;
    const fontPx = 12;
    const padX = 7;
    const padY = 3;
    const family = getComputedStyle(document.body).fontFamily || "sans-serif";
    const font = `650 ${fontPx}px ${family}`;
    const probe = document.createElement("canvas").getContext("2d")!;
    probe.font = font;
    const w = Math.ceil(probe.measureText(text).width) + padX * 2;
    const h = fontPx + padY * 2 + 2;

    const c = document.createElement("canvas");
    c.width = Math.ceil(w * dpr);
    c.height = Math.ceil(h * dpr);
    const g = c.getContext("2d")!;
    g.scale(dpr, dpr);
    g.font = font;
    g.textBaseline = "middle";
    // 圆角底 + 1 px 青边：与贴标同款，但描边用 accent，避免和未选中件混淆
    const r = 7;
    g.beginPath();
    g.moveTo(r, 0.5);
    g.lineTo(w - r, 0.5);
    g.quadraticCurveTo(w - 0.5, 0.5, w - 0.5, r);
    g.lineTo(w - 0.5, h - r);
    g.quadraticCurveTo(w - 0.5, h - 0.5, w - r, h - 0.5);
    g.lineTo(r, h - 0.5);
    g.quadraticCurveTo(0.5, h - 0.5, 0.5, h - r);
    g.lineTo(0.5, r);
    g.quadraticCurveTo(0.5, 0.5, r, 0.5);
    g.closePath();
    g.fillStyle = "rgba(255,253,248,0.96)";
    g.fill();
    g.strokeStyle = TOKEN.accent;
    g.lineWidth = 1;
    g.stroke();
    g.fillStyle = "#25392e";
    g.fillText(text, padX, h / 2 + 0.5);

    this.badgeTex?.dispose();
    const tex = new CanvasTexture(c);
    tex.colorSpace = SRGBColorSpace;
    tex.anisotropy = 4;
    this.badgeTex = tex;
    const mat = this.badgeMesh.material as MeshBasicMaterial;
    mat.map = tex;
    mat.needsUpdate = true;
    this.badgeAspect = w / h;
  }

  /**
   * 选中 / 悬停框（04 §七）：2 px 青色描边 + 四角 8 px 句柄 + 接地光环。
   * 尺寸按**屏幕像素**反算毫米——zoom 2.5× 时框不能跟着变成 5 px 粗。
   * 悬停只给描边、不给句柄（句柄只在选中态出现）。
   */
  private updateSelectionFrame(): void {
    const st = useLab.getState();
    const canvasH = this.renderer.domElement.clientHeight || 1;
    const pxPerMm = canvasH / (VIEW.height / this.camera.zoom);
    const t = 2 / pxPerMm;
    // 04 §七 写的是 8×8 px 句柄；8 px 在 1600×1000 默认视口下只是一个 8 px 色点，
    // 且压在深色瓶身上会消失（P1-1：「句柄几乎看不出」）。抬到 11 px 实心 + 15 px 浅色衬底，
    // 尺寸与命中优先级的可见依据一起成立。见回报「文档改动建议」。
    const hs = 11 / pxPerMm;
    const halo = 15 / pxPerMm;
    const inset = 2 / pxPerMm;

    const badDrop = st.mode === "dragging" && !!st.drag && !st.drag.valid;

    const draw = (id: string | null, bars: Mesh[], handles: Mesh[], withHandles: boolean, group: Group): void => {
      const hideAll = (): void => {
        bars.forEach((b) => { b.visible = false; });
        handles.forEach((h) => { h.visible = false; });
        if (withHandles) {
          this.badgeMesh.visible = false;
          this.selHalos.forEach((h) => { h.visible = false; });
        } else {
          this.hoverFill.visible = false;
        }
      };
      if (!id) { hideAll(); return; }
      const item = st.items.find((i) => i.instance_id === id);
      if (!item) { hideAll(); return; }
      const shape = shapeOf(item);
      const w = item.kind === "heater" ? 95 : shape.width_mm;
      const h = item.kind === "heater" ? 130 : shape.height_mm;
      const baseY = supportYOf(item, st.items) + (item.fall_y_mm ?? 0);
      const cx = item.x_mm;
      const z = item.z_mm + 2;
      // 倒伏件绕着底面转：框也跟着转，否则躺倒的瓶会被一个直立的框套住
      // （子节点全部用「以底面中心为原点」的局部坐标）
      group.position.set(cx, baseY, z);
      group.rotation.set(0, 0, -((item.fall_rot_deg ?? 0) * Math.PI) / 180);

      const [top, bottom, left, right] = bars;
      if (!top || !bottom || !left || !right) return;
      // 组原点在「底面中心」（与容器 root 同一约定），所以框是 0…h，不是 ±h/2
      top.position.set(0, h, 0); top.scale.set(w, t, 1);
      bottom.position.set(0, 0, 0); bottom.scale.set(w, t, 1);
      left.position.set(-w / 2, h / 2, 0); left.scale.set(t, h, 1);
      right.position.set(w / 2, h / 2, 0); right.scale.set(t, h, 1);
      // 选中用深一档的 accentStrong（对浅底 6.04:1）；悬停用令牌原色 accent
      const stroke = withHandles ? (badDrop ? TOKEN.danger : DERIVED.accentStrong) : TOKEN.accent;
      bars.forEach((b) => {
        b.visible = true;
        // 非法落点时外框转红：地面红区会被器材本体盖住大半，框不变色就看不出「放不下」
        (b.material as MeshBasicMaterial).color.set(stroke);
      });

      if (!withHandles) {
        this.hoverFill.position.set(0, h / 2, -1);
        this.hoverFill.scale.set(w, h, 1);
        this.hoverFill.visible = true;
      }

      // 名称徽章：只在选中态出现，贴在包围盒上沿内侧。
      // DOM 贴标可见时让位（同一标签只显示一处，04 §七/§八），贴标隐藏的模式下补位。
      if (withHandles) {
        this.setBadgeText(item.label);
        const bh = 18 / pxPerMm;
        const bw = bh * this.badgeAspect;
        // 贴在外沿上方 4 px：压在杯口上会挡住器型（烧杯的口沿正是它的辨识特征）
        const gap = 4 / pxPerMm;
        this.badgeMesh.position.set(0, h + gap + bh / 2, 1);
        this.badgeMesh.scale.set(bw, bh, 1);
        this.badgeMesh.visible = !this.labelVisible;
      } else {
        this.badgeMesh.visible = false;
      }

      handles.forEach((hd, i) => {
        const hb = this.selHalos[i];
        if (!withHandles) {
          hd.visible = false;
          if (hb) hb.visible = false;
          return;
        }
        const sx = i % 2 === 0 ? -1 : 1;
        const sy = i < 2 ? -1 : 1;
        const px = sx * (w / 2 - inset);
        const py = h / 2 + sy * (h / 2 - inset);
        hd.position.set(px, py, 0);
        hd.scale.set(hs, hs, 1);
        hd.visible = true;
        (hd.material as MeshBasicMaterial).color.set(badDrop ? TOKEN.danger : DERIVED.accentStrong);
        if (hb) {
          hb.position.set(px, py, -0.5);
          hb.scale.set(halo, halo, 1);
          hb.visible = true;
        }
      });
    };

    const hoverId = st.hoverId && st.hoverId !== st.selectedId ? st.hoverId : null;
    draw(st.selectedId, this.selBars, this.selHandles, true, this.selFrame);
    draw(hoverId, this.hoverBars, [], false, this.hoverFrame);
    this.selFrame.visible = Boolean(st.selectedId);
    this.hoverFrame.visible = Boolean(hoverId);
  }

  /** 器材空载质量基线（规格 §3.2）：卡上没给时按件型兜底，不搞「所有件同一个质量」。 */
  private static readonly EMPTY_MASS_G: Record<string, number> = {
    beaker: 90, reagent_bottle: 120, graduated_cylinder: 80, test_tube: 20,
    gas_jar: 150, flask: 100, round_bottom_flask: 110, evaporating_dish: 120,
    crystallizing_dish: 90, burner: 600, balance: 1200, retort_stand: 2500,
    tripod: 300, wire_gauze: 50, funnel: 50, stopper: 8, stirrer: 20, spatula: 15,
    dropper: 6, thermometer: 20, ph_meter: 40, watch_glass: 30, magnifier: 80,
    wash_bottle: 100, soap_bottle: 100, cleaning_cloth: 30, pneumatic_trough: 400,
    ice_bath: 500, glass_tube: 25, glass_plate: 40,
  };

  private massOf(item: BenchItem, st: ReturnType<typeof useLab.getState>): number {
    const ap = st.apparatus.find((a) => a.apparatus_id === item.apparatus_id);
    const empty = (ap?.physics?.empty_mass_g ?? LabStage.EMPTY_MASS_G[ap?.type ?? ""] ?? 80) / 1000;
    const liquid = (item.volume_mL ?? 0) * 1e-3;
    const solids = (item.solids ?? []).reduce((n, x) => n + x.mass_g, 0) * 1e-3;
    const precip = (item.precipitates ?? []).reduce((n, x) => n + ((x as { mass_g?: number }).mass_g ?? 0), 0) * 1e-3;
    return Math.max(0.005, empty + liquid + solids + precip);
  }

  /**
   * 台面实体 ↔ 刚体同步（04 §2.1）。
   * store 是「玩家意图」的权威，物理是「后果」的权威：
   * 拖动期间 store 定位、刚体作运动学体跟手；松手后交还重力，
   * 物理把落点/倒伏写回 `fall_y_mm` / `fall_rot_deg`，渲染层只读。
   */
  private syncRigidItems(): void {
    const st = useLab.getState();
    const seen = new Set<string>();
    for (const item of st.items) {
      if ((item.status ?? "intact") === "broken") { this.physics.removeItem(item.instance_id); continue; }
      seen.add(item.instance_id);
      const shape = shapeOf(item);
      const w = item.kind === "heater" ? 95 : Math.max(8, shape.width_mm);
      const h = item.kind === "heater" ? 130 : Math.max(8, shape.height_mm);
      const baseY = supportYOf(item, st.items);
      const dragging = st.mode === "dragging" && st.drag?.instanceId === item.instance_id;
      const thin = item.kind === "tool" && ["stirrer", "thermometer", "dropper", "ph_meter", "glass_tube", "splint"].includes(
        st.apparatus.find((a) => a.apparatus_id === item.apparatus_id)?.type ?? "");
      this.physics.upsertItem({
        id: item.instance_id, x_mm: item.x_mm, y_mm: baseY, width_mm: w, height_mm: h,
        mass_kg: this.massOf(item, st), shape: thin ? "capsule" : "box",
        friction: apFrictionOf(st, item.apparatus_id),
        restitution: 0.15,
        dragging,
        liquid: (item.kind === "vessel" || item.kind === "reagent_bottle") && item.volume_mL > 0
          ? { volume_mL: item.volume_mL, inner_radius_mm: w * 0.40, rim_height_mm: h * 0.95 }
          : undefined,
      });
      if (dragging) this.physics.dragItem(item.instance_id, item.x_mm, baseY);
    }
    // 已经不在台面上的件（移除/破碎/清台）→ 刚体一并删除
    for (const id of [...this.physics.itemIds()]) {
      if (!seen.has(id)) this.physics.removeItem(id);
    }
    // 松手：交还重力。落点无支撑就自己掉，不瞬移回台面。
    if (this.prevDragId && (!st.drag || st.drag.instanceId !== this.prevDragId)) {
      const item = st.items.find((i) => i.instance_id === this.prevDragId);
      if (item) this.physics.releaseItem(this.prevDragId, item.x_mm, supportYOf(item, st.items));
      this.prevDragId = null;
    }
    if (st.drag) this.prevDragId = st.drag.instanceId;

    // 扶正请求（倒伏后可点）
    if (st.standUpRequest) {
      this.physics.standUp(st.standUpRequest);
      const id = st.standUpRequest;
      useLab.setState((s0) => ({
        standUpRequest: null,
        items: s0.items.map((it) => it.instance_id === id
          ? { ...it, fall_y_mm: 0, fall_rot_deg: 0, rigid: { ...it.rigid, tipped: false } } : it),
      }));
    }
  }

  /** 物理位姿写回 store（80 ms 一次；拖动中的件跳过，store 才是权威）。 */
  private writeBackRigid(): void {
    const now = performance.now();
    if (now - this.lastPoseAt < 80) return;
    this.lastPoseAt = now;
    const st = useLab.getState();
    if (st.clockPaused) return;
    const patches = new Map<string, { x: number; y: number; rot: number; tipped: boolean }>();
    this.physics.eachItemPose((id, p) => {
      if (st.drag?.instanceId === id) return;
      const item = st.items.find((i) => i.instance_id === id);
      if (!item) return;
      const y = Math.max(0, Math.min(600, p.y_mm));
      const rot = (p.rot_rad * 180) / Math.PI;
      const dy = Math.abs((item.fall_y_mm ?? 0) - y);
      const dr = Math.abs((item.fall_rot_deg ?? 0) - rot);
      const dx = Math.abs(item.x_mm - p.x_mm);
      if (dy < 0.6 && dr < 0.6 && dx < 0.6) return;
      patches.set(id, { x: p.x_mm, y, rot, tipped: Math.abs(p.rot_rad) > 1.0 });
    });
    if (patches.size === 0) return;
    useLab.setState((s0) => ({
      items: s0.items.map((it) => {
        const p = patches.get(it.instance_id);
        return p ? { ...it, x_mm: p.x, fall_y_mm: p.y, fall_rot_deg: p.rot, rigid: { ...it.rigid, tipped: p.tipped } } : it;
      }),
    }));
  }

  /**
   * 常用架同步：收藏是唯一会改变「架上有什么」的来源。
   * 只换瓶树（`favoriteGroup`），家具/格位不动——重建整张台面会让阴影与
   * 相机过渡闪一下，且完全没必要。
   */
  private syncFavorites(): void {
    const st = useLab.getState();
    const sig = st.favorites.join(",");
    if (sig === this.favoriteSig) return;
    this.favoriteSig = sig;
    const list: ShelfReagent[] = st.favorites
      .map((id) => st.reagents.find((r) => r.compound_id === id))
      .filter((r): r is NonNullable<typeof r> => Boolean(r))
      .map((r) => ({
        compound_id: r.compound_id, label: r.label, formula: r.formula,
        hazard: r.hazard, solutionColor: r.solution_color,
        solvent: r.solvent, category: r.category, concentrationMolL: r.concentration_mol_L,
      }));
    this.bench.group.remove(this.bench.favoriteGroup);
    const next = buildFavoritesGroup(list);
    this.bench.group.add(next.group);
    this.bench.favoriteGroup = next.group;
    this.bench.reagentMesh = next.mesh;
    this.bench.reagentList = list;
    this.bench.bottles = next.bottles;
  }

  /** 每帧把 store 的台面实例同步到场景图（增删/位置/液体/现象）。 */
  private syncItems(): void {
    const state = useLab.getState();
    const seen = new Set<string>();

    for (const item of state.items) {
      seen.add(item.instance_id);
      if (item.kind === "heater") {
        let burner = this.burners.get(item.instance_id);
        if (!burner) {
          burner = new BurnerObject(item.instance_id);
          this.burners.set(item.instance_id, burner);
          burner.root.traverse((o) => { o.userData.pickId = item.instance_id; });
          this.scene.add(burner.root);
        }
        burner.setTransform(item.x_mm, item.z_mm);
        burner.setLit(Boolean(item.lit));
        continue;
      }

      if (item.kind === "tool" || item.kind === "solid_jar") {
        let tool = this.tools.get(item.instance_id);
        if (!tool) {
          const made = this.createTool(item.apparatus_id, item.instance_id);
          if (!made) continue;
          this.tools.set(item.instance_id, made);
          this.scene.add(made.root);
          tool = made;
        }
        // 被顶飞的塞子（011）：从这一帧起它的位姿不再由 store 决定，由刚体决定。
        // 落地静止后把落点写回 store（只写一次），之后又回到「摆在台面上」的普通件。
        if (item.eject) {
          this.driveEjected(item, tool);
          this.applyToolState(tool, item);
          continue;
        }
        // 装配件（011）：轴偏变成横向微移，倾角由轴偏派生（歪得越明显，看起来越斜）
        const coax = item.mounted_on ? (item.mount_coax_mm ?? 0) : 0;
        let tx = item.x_mm + coax;
        let ty = toolBaseYOf(item, state.items) + (item.fall_y_mm ?? 0);
        let tz = item.z_mm;
        // 毛玻璃片贴在瓶口：瓶子在倒扣/出水动画里，玻片得跟着**当前绘制位姿**走，
        // 按 store 的最终位置算会出现「瓶子翻了、盖子留在原地」。
        if (item.mount_point === "mouth" && item.mounted_on) {
          const host = state.items.find((i) => i.instance_id === item.mounted_on);
          const hrt = host ? this.vessels.get(host.instance_id) : undefined;
          if (host && hrt) {
            ty = hrt.lastY + hrt.vessel.shape.height_mm * Math.cos(hrt.flipAngle);
            tx = hrt.lastX + coax;
            tz = hrt.lastZ;
          }
        }
        tool.setTransform(tx, ty, tz);
        if (tool instanceof ApparatusObject) {
          // 滤纸是平的：给它加装倾角会变成「歪戴的帽子」，滤纸该躺在锥斗里
          if (item.apparatus_id !== "filter_paper_90mm") tool.setMountTilt(coax * 0.7);
          if (item.apparatus_id === "pneumatic_trough") tool.setWater(item.water_mL ?? 0);
          // 漏斗里排队的液体（过滤）：看不见就只剩「漏斗满了」一行字
          if (item.apparatus_id === "funnel_60mm") {
            tool.setWater(item.volume_mL ?? 0);
            // 滤饼：截留的未溶物与沉淀留在纸上，厚度/湿干色都读派生账（011/014/018）
            tool.setFilterCake({
              cake_g: item.filter?.cake_g ?? 0,
              color: item.filter?.cake_color ?? null,
              dryColor: item.filter?.cake_color_dry ?? null,
              thicknessMm: item.filter?.cake_thickness_mm ?? 0,
              // 干视图：wetFraction 置 0 → 显示干饼本色；不写任何化学账，仅切展示面。
              wetFraction: item.cake_dry_view ? 0 : (item.filter?.wet_fraction ?? 0),
            });
          }
          // 滤纸碰到液体就湿：半透明变化是「这张纸在工作」的唯一视觉证据
          if (item.apparatus_id === "filter_paper_90mm") {
            const host = item.mounted_on
              ? state.items.find((i) => i.instance_id === item.mounted_on) : undefined;
            tool.setWet(Boolean(host && (host.volume_mL > 0.2
              || (host.filter?.filtrate_mL ?? 0) > 0)));
          }
          // 019 分析天平：防风罩开合 + 0.0005 g 数显（含热漂移）
          if (item.apparatus_id === "analytical_balance") {
            tool.setDraftShield(Boolean(item.draft_shield_open));
            const { reading_g } = balanceReadingOf(item, state.items, state.solids);
            tool.setDigitalReading(reading_g === null ? "EEEE" : reading_g.toFixed(4), reading_g === null);
          }
          // 019 干燥器：硅胶指示色随湿气账饱和度变化（失效可见）
          if (item.apparatus_id === "desiccator" && item.desiccant_state) {
            const ds = item.desiccant_state;
            tool.setDesiccantSaturation(ds.capacity_g > 0 ? ds.water_g / ds.capacity_g : 0);
          }
          // 019 马弗炉：炉温读数 + 炉膛黑体辐射梯度；选中或炉内有载荷时开门，坩埚可见可拾取
          if (item.apparatus_id === "muffle_furnace") {
            const T = item.furnace_temperature_K ?? 298.15;
            const loaded = state.items.some((i) => i.furnace_of?.furnace_id === item.instance_id);
            tool.setFurnaceGlow(T);
            tool.setFurnaceDoorOpen(state.selectedId === item.instance_id || loaded);
            tool.setDigitalReading(`${Math.round(T - 273.15)} ℃`);
          }
          // 019 通用热浴：浴温读数 + 沸腾/冒烟/起火相变后果（自身能量账派生）
          if (isBathApparatus(state.apparatus.find((a) => a.apparatus_id === item.apparatus_id))) {
            tool.setBathState(Boolean(item.boiling), Boolean(item.smoking), Boolean(item.burning));
            tool.setDigitalReading(`${Math.round((item.temperature_K ?? 298.15) - 273.15)} ℃`);
          }
        }
        this.applyToolState(tool, item);
        tool.setSelected(state.selectedId === item.instance_id, state.hoverId === item.instance_id);
        continue;
      }

      let rt = this.vessels.get(item.instance_id);
      if (!rt) {
        const shape = shapeOf(item);
        const rCat = item.kind === "reagent_bottle" && item.reagent
          ? categoryOfReagent({ compound_id: item.reagent.compound_id, solvent: item.reagent.solvent, category: item.reagent.category })
          : null;
        const vessel = new VesselObject({
          id: item.instance_id,
          apparatusId: item.apparatus_id,
          shape,
          label: item.label,
          formula: item.formula,
          hazard: item.hazard,
          showLabel: item.kind === "reagent_bottle",
          capacityMl: shape.capacity_mL,
          // 刻度来自 apparatus 卡（单一事实源）；卡片缺失时不画，而不是本地编一套
          graduations: state.apparatus.find((a) => a.apparatus_id === item.apparatus_id)?.graduations,
          material: state.apparatus.find((a) => a.apparatus_id === item.apparatus_id)?.physics?.material,
          // 018 P1-2：瓶标三重区分（名称/化学式/类别色带）+ 浓度行都来自试剂事实，不写死
          categoryColor: rCat ? CATEGORY_COLOR[rCat] : undefined,
          categoryLabel: rCat ? REAGENT_CATEGORIES.find((c) => c.key === rCat)?.label : undefined,
          labelNote: item.reagent
            ? (item.reagent.solvent ? "纯液体" : `${item.reagent.concentration_mol_L} mol/L`)
            : undefined,
        });
        vessel.attachHelpers(this.overlays);
        this.scene.add(vessel.root);
        const bubbles = new BubbleField(90);
        const steam = new SteamField(36);
        const flame = new FlameJet();
        vessel.model.add(bubbles.mesh);
        vessel.model.add(steam.points);
        vessel.model.add(flame.group);
        rt = { vessel, bubbles, steam, flame, visual: null, signature: "", lastX: item.x_mm, lastY: 0, lastZ: item.z_mm, flipAngle: 0, supportTilt: 0, settleCov: 0 };
        this.vessels.set(item.instance_id, rt);
      }

      let baseY = supportYOf(item, state.items) + (item.fall_y_mm ?? 0);
      let placeX = item.x_mm;
      let placeZ = item.z_mm;
      // 倾倒时把**瓶口**送到目标杯口上方：只绕瓶口旋转会让瓶身整体悬在半空
      // （绕 88° 时瓶底升到瓶口高度，画面像「瓶子飞在天上倒水」）。
      // 这里平移容器使 lip 落在目标杯口上方 14 mm，旋转支点仍在瓶口（04 §七），
      // 水位/体积/流速一律不受影响——纯表现层的持瓶位姿。
      const pouringThis = state.mode === "pouring"
        && state.pourSourceId === item.instance_id && state.pourTargetId;
      if (pouringThis) {
        const target = state.items.find((i) => i.instance_id === state.pourTargetId);
        const targetRt = target ? this.vessels.get(target.instance_id) : undefined;
        if (target && targetRt) {
          const targetShape = shapeOf(target);
          const lipX = target.x_mm + (item.x_mm >= target.x_mm ? 1 : -1)
            * (targetShape.mouthRadius_mm * 0.55);
          const lipY = supportYOf(target, state.items) + targetShape.height_mm + 10;
          const srcShape = shapeOf(item);
          placeX = lipX - srcShape.mouthRadius_mm;
          baseY = lipY - srcShape.height_mm;
          placeZ = target.z_mm;
        }
      }
      // 集气瓶倒扣入水 / 提出水面：位姿由动画演，store 只给最终位置。
      // 直接跳到最终位姿会「瞬移 + 瞬间翻转」，观感上像换了一个瓶子。
      const sub = item.submerged_in;
      let drawX = placeX;
      let drawY = baseY;
      let drawZ = placeZ;
      let flip = sub ? Math.PI : 0;
      if (sub) {
        drawY = TROUGH_CLEARANCE_MM + rt.vessel.shape.height_mm;
        if (rt.submergedAt !== sub.at_ms) {
          rt.submergedAt = sub.at_ms;
          rt.flip = {
            t0: sub.at_ms, dur: 640,
            fromX: rt.lastX, fromY: rt.lastY, fromZ: rt.lastZ, fromRot: rt.flipAngle,
            toX: placeX, toY: drawY, toZ: placeZ, toRot: Math.PI,
          };
        }
      } else if (rt.submergedAt !== undefined) {
        rt.submergedAt = undefined;
        rt.flip = {
          t0: performance.now(), dur: 720,
          fromX: rt.lastX, fromY: rt.lastY, fromZ: rt.lastZ, fromRot: rt.flipAngle,
          toX: placeX, toY: baseY, toZ: placeZ, toRot: 0,
        };
      }
      if (rt.flip) {
        const prog = Math.min(1, Math.max(0, (performance.now() - rt.flip.t0) / rt.flip.dur));
        const e = 1 - Math.pow(1 - prog, 3);
        drawX = rt.flip.fromX + (rt.flip.toX - rt.flip.fromX) * e;
        drawY = rt.flip.fromY + (rt.flip.toY - rt.flip.fromY) * e;
        drawZ = rt.flip.fromZ + (rt.flip.toZ - rt.flip.fromZ) * e;
        flip = rt.flip.fromRot + (rt.flip.toRot - rt.flip.fromRot) * e;
        if (prog >= 1) rt.flip = undefined;
      }
      rt.lastX = drawX;
      rt.lastY = drawY;
      rt.lastZ = drawZ;
      rt.flipAngle = flip;
      rt.vessel.setFlipAngle(flip);
      // 倒伏角单独传给 vessel：物理倒地绕瓶身中心，玩家倾倒绕瓶口——
      // 两个枢轴混在一起会把躺倒的瓶子甩到半空（setTransform 里做枢轴换算）
      const fallDeg = item.fall_rot_deg ?? 0;
      // 压在碎玻璃上就歪着——倾角来自碎片实际高度，不是预设值
      rt.vessel.setTransform(drawX, drawY, drawZ, item.tilt_deg + rt.supportTilt, fallDeg);

      const panel = state.panelByContainer[item.instance_id];
      const panelStamp = panel?.timestampMs ?? 0;
      // 沉降层（014）：每帧推进覆盖率——它是时间的函数，不能只在面板变化时刷一次
      const coverage = this.applyVesselSediment(rt, item);
      const covStamp = coverage > 0.002 ? coverage.toFixed(2) : "";
      // 固相显示色也进签名：AgCl 见光由白转灰紫，色变必须能推动重绘（熟化/光敏是连续量）
      const colorStamp = (item.precipitates ?? []).map((pp) => pp.color).join(",");
      // 视觉状态本身进签名：求解是异步的，体积/温度常常在解回来之前就已经稳定，
      // 只靠 volume|temperature|面板时间戳判重绘会把「色变」丢在门外
      // （实测：三杯硫酸铜里最深那杯屏上仍是清水，直到玩家再倒一点水才刷新）。
      const vis = visualOf(item);
      const visStamp = vis
        ? `${vis.liquid?.join(",") ?? "-"}|${vis.colloid?.amount.toFixed(2) ?? ""}|${vis.precipitate?.amount.toFixed(2) ?? ""}|${vis.layers.length}|${vis.bubbles.toFixed(2)}|${vis.emulsion_mm.toFixed(2)}`
        : "-";
      const signature = `${(item.volume_mL ?? 0).toFixed(2)}|${(item.temperature_K ?? 0).toFixed(2)}|${panelStamp}|${panel?.phenomena?.length ?? 0}|${covStamp}|${colorStamp}|${visStamp}`;
      if (signature !== rt.signature) {
        rt.visual = vis;
        rt.signature = signature;
        // 浑浊的颜色以**容器里实际固相**为准（含陈化后的显示色），而不是指令里的初始色：
        // 否则 AgCl 在杯里变灰紫了，悬浮液的乳光还停在白色。
        const aged = this.tintColloidByPrecipitates(rt.visual, item);
        // 絮体沉下去就不再散射光：上清液透光率随覆盖率回升（只改散射，不改任何化学量）
        rt.vessel.applyState(item.volume_mL, this.dimmedBySettling(aged, coverage), item.temperature_K);
      }
      this.applyVesselSolids(rt.vessel, item);
      // 暴沸飞溅（016）：求解侧只报「哪一刻、多强」，液滴从液面炸开——同一个溅落池，
      // 与倾倒落点共用（04 §七）。同一时刻只播一次。
      const spAt = item.splash_at_ms ?? 0;
      if (spAt > 0 && this.splashSeen.get(item.instance_id) !== spAt) {
        this.splashSeen.set(item.instance_id, spAt);
        const baseY = supportYOf(item, state.items) + rt.vessel.level + 2;
        this.splash.burst(
          this.tmpSplashPoint.set(item.x_mm, baseY, item.z_mm),
          Math.min(1, item.splash_intensity ?? 0.5),
          6 + Math.round(10 * (item.splash_intensity ?? 0.5)),
        );
      }
      // 悬浮颗粒逐帧下沉（014）：不能挂在签名变化里，否则「有状态变化才动一下」像被冻住
      rt.vessel.tickFloc(this.clock() / 1000);
      // 损毁表现（011 §8）：已碎 → 容器消失（只剩台面上的碎片）；已裂 → 加一条裂纹线
      const status = item.status ?? "intact";
      rt.vessel.root.visible = status !== "broken";
      this.applyCrack(rt, item, status === "cracked");
      rt.vessel.setSelected(state.selectedId === item.instance_id, state.hoverId === item.instance_id);
    }

    for (const [id, rt] of this.vessels) {
      if (seen.has(id)) continue;
      rt.vessel.dispose();
      rt.bubbles.dispose();
      rt.steam.dispose();
      rt.flame.dispose();
      this.vessels.delete(id);
    }
    for (const [id, b] of this.burners) {
      if (seen.has(id)) continue;
      b.root.removeFromParent();
      this.burners.delete(id);
    }
    for (const [id, t] of this.tools) {
      if (seen.has(id)) continue;
      t.dispose();
      this.tools.delete(id);
    }
    // 飞行中的塞子被一并清台（抹布/清台/取走）时，刚体不能留在世界里
    for (const id of [...this.flying]) {
      if (seen.has(id)) continue;
      this.physics.remove(id);
      this.flying.delete(id);
    }
  }

  /**
   * 裂纹（011 §12）：从起裂点向器壁上游走的分支折线，0.15 s 内向贯穿扩展。
   * 用折线而不是贴图：走向每次不同（由容器 id 派生），且能按损伤程度拉长。
   */
  private applyCrack(rt: VesselRuntime, item: BenchItem, cracked: boolean): void {
    if (!cracked) {
      if (rt.crack) rt.crack.visible = false;
      return;
    }
    if (!rt.crack) {
      const pts: number[] = [];
      const rnd = seededRandom(hash32(item.instance_id));
      const w = rt.vessel.shape.width_mm;
      let x = (rnd() - 0.5) * w * 0.4;
      let y = 6;
      for (let i = 0; i < 7; i++) {
        pts.push(x, y, rt.vessel.shape.width_mm / 2 + 0.4);
        x += (rnd() - 0.5) * w * 0.22;
        y += rt.vessel.shape.height_mm / 7;
      }
      const geo = new BufferGeometry();
      geo.setAttribute("position", new Float32BufferAttribute(pts, 3));
      const line = new Line(geo, new LineBasicMaterial({
        color: new Color("#eaf6ff"), transparent: true, opacity: 0.92,
        depthTest: false,
      }));
      line.renderOrder = 6;
      rt.vessel.model.add(line);
      rt.crack = line;
    }
    rt.crack.visible = true;
    // 0.15 s 的贯穿窗口内裂纹由短到长（视觉与 status 的 crack→broken 同步）
    const age = (performance.now() - (item.cracked_at_ms ?? performance.now())) / 1000;
    const grow = Math.max(0.25, Math.min(1, age / 0.15));
    rt.crack.scale.y = grow;
  }

  /**
   * 碎片同步：store 里新增的碎片建刚体 + 网格，被抹布擦掉的回收。
   * 描述（多边形/质量/冲量）来自 store，刚体只在场景层存在——状态树里不放物理对象。
   */
  private syncDebris(): void {
    const list = useLab.getState().debris;
    const sig = `${list.length}|${list[list.length - 1]?.debris_id ?? ""}`;
    if (sig === this.debrisSig) return;
    this.debrisSig = sig;
    const alive = new Set<string>();
    for (const d of list) {
      alive.add(d.debris_id);
      if (this.debrisMeshes.has(d.debris_id)) continue;
      this.spawnDebris(d);
    }
    for (const [id, mesh] of this.debrisMeshes) {
      if (alive.has(id)) continue;
      mesh.removeFromParent();
      mesh.geometry.dispose();
      (mesh.material as MeshBasicMaterial).dispose();
      this.debrisMeshes.delete(id);
      this.physics.remove(id);
    }
  }

  /**
   * 检漏气泡：从瓶口长出来、贴着肥皂膜鼓大、破掉。
   * 全部是现象——冒泡不代表「一定漏」（可能只是热胀），不冒也不代表「一定严」
   * （可能根本还没建压）。玩家要自己结合加热与时间判断。
   */
  private rndBubble(): number {
    this.bubbleRng = (Math.imul(this.bubbleRng, 1664525) + 1013904223) >>> 0;
    return this.bubbleRng / 4294967296;
  }

  private updateLeakBubbles(dt: number): void {
    // 1) 生成：按每个容器的冒泡速率累加
    const nowMs = performance.now();
    for (const [id, rate] of bubbleRate) {
      const rt = this.vessels.get(id);
      // 速率有有效期：装置演化 4 Hz，渲染 60 Hz，靠时间戳判过期而不是每帧清空
      if (!rt || nowMs - (bubbleRateAt.get(id) ?? 0) > BUBBLE_RATE_TTL_MS) {
        bubbleRate.delete(id);
        bubbleRateAt.delete(id);
        this.bubbleAccum.delete(id);
        this.bubblePhase.delete(id);
        continue;
      }
      // 气泡池能同时容纳的数量有限，所以「漏得越猛」不是「同时出现越多泡」，
      // 而是**一个泡活得更短**（泡泡堆一圈、不停破、不停冒）——这才是真实肥皂水漏气的样子。
      // 但两端都要有地板：寿命太短只剩十来颗像珠子；生成率不封顶会挤成一条白棉絮。
      // 状态层照旧报真实频率（门禁读的是 bubbleRate），这里封的是**画得出来的**那部分。
      const life0 = Math.max(0.85, Math.min(2.0, 30 / Math.max(1, rate)));
      const acc = Math.min(3, (this.bubbleAccum.get(id) ?? 0) + Math.min(rate, 34) * dt);
      let n = Math.floor(acc);
      this.bubbleAccum.set(id, acc - n);
      // 气泡从**缝的外沿**挤出来：内径不动，玻璃壁还有 ~1.5 mm 厚，
      // 放在内径上气泡会被瓶壁包住看不见（真实现象也确实是贴着外壁的缝冒出来）。
      const rim = Math.max(2, rt.vessel.shape.mouthRadius_mm) + 4.5;
      // 只在**朝向观众那半圈**生成：背面那半圈池子白占着，正面就稀了，
      // 屏幕上一稀就成了「几颗珠子」。肥皂膜本来就糊满整圈缝，看不见的那半圈不生成不丢人。
      const spread = rate > 25 ? 1.9 : 2.2;
      // 冒泡相位：每冒一颗就把落点往前推一格，一圈（spread）走完再绕回来。
      // 纯随机取角会让同一小段缝上连撞好几颗、别处空着——屏幕上就是一坨白点，
      // 而不是「沿缝浮起来的一圈泡」。
      const slotStep = spread / 9;
      let phase = this.bubblePhase.get(id) ?? -spread / 2;
      while (n-- > 0) {
        const bubble = this.bubblePool.find((m) => !m.visible);
        if (!bubble) break;
        const idx = this.bubblePool.indexOf(bubble);
        // 气泡冒在**接合缝**上，不是凭空飘在瓶口上方：沿口沿取一点。
        phase += slotStep * (0.55 + this.rndBubble() * 0.9);
        if (phase > spread / 2) phase -= spread;
        this.bubblePhase.set(id, phase);
        const ang = Math.PI / 2 + phase;
        // 缝不是一条几何线：气泡在 ±1.4 mm 的带里挤出来，前后错落才不会排成一串珠子
        const jitter = (this.rndBubble() - 0.5) * 2.8;
        bubble.position.set(
          rt.vessel.root.position.x + Math.cos(ang) * (rim + jitter),
          rt.vessel.root.position.y + rt.vessel.shape.height_mm + 0.4 + this.rndBubble() * 1.6,
          rt.vessel.root.position.z + Math.sin(ang) * (rim + jitter),
        );
        bubble.visible = true;
        // 肥皂泡大小不齐才是肥皂泡：0.5–0.95 倍基半径（约 1.2–2.3 mm）
        const size = 0.5 + this.rndBubble() * 0.45;
        bubble.scale.setScalar(size * 0.62);
        (bubble.material as MeshStandardMaterial).opacity = 0.66;
        // 贴着缝的气泡几乎不往上走（肥皂膜拽着它），鼓大、撑一会儿、破
        this.bubbleState[idx] = { life: 1, vy: 1.2 + this.rndBubble() * 4, life0, size };
      }
    }
    // 2) 演化：鼓大 + 微微上爬 + 破掉
    let alive = 0;
    this.bubblePool.forEach((m, i) => {
      if (!m.visible) return;
      const st = this.bubbleState[i]!;
      st.life -= dt / st.life0;
      if (st.life <= 0) { m.visible = false; return; }
      // 水下气泡到水面就破：气泡越不出水，也飘不到空气里
      if (st.topY !== undefined && m.position.y >= st.topY) { m.visible = false; return; }
      alive++;
      m.position.y += st.vy * dt;
      // 先鼓大（0.62→1.35 倍），最后 25% 生命期略微回缩并淡出（膜变薄、快破了）
      const age = 1 - st.life;
      m.scale.setScalar(st.size * (0.62 + age * 0.73 - Math.max(0, age - 0.78) * 0.7));
      (m.material as MeshStandardMaterial).opacity = Math.min(0.66, st.life * 1.0);
    });
    this.bubbleLive = alive;
  }

  /**
   * 水下管口冒泡（011）：气从导管口顶开背压冒出来，升到水面破。
   * 这是**唯一**能直接看见「气在往外走」的地方——封着的接缝里跑气看不见，
   * 所以水封既是最古老的检漏法，也是这里最好的读数：不冒泡 = 要么没气，要么堵了。
   */
  private updateOutletBubbles(dt: number): void {
    const nowMs = performance.now();
    for (const [tubeId, o] of outletBubble) {
      // 与检漏同一套 TTL：装置演化 4 Hz、渲染 60 Hz，靠时间戳判过期
      if (nowMs - o.at > BUBBLE_RATE_TTL_MS) {
        outletBubble.delete(tubeId);
        this.outletAccum.delete(tubeId);
        continue;
      }
      const rise = Math.max(6, o.top_mm - o.y_mm);
      // 水里的小气泡上浮得快（~0.1 m/s 量级）：池子里的泡总数有限，
      // 所以「气多」表现为**冒得密**，而不是一颗泡停留得更久。
      const vy = 95 + this.rndBubble() * 70;
      const acc = Math.min(4, (this.outletAccum.get(tubeId) ?? 0)
        + Math.min(o.rate, 40) * dt);
      let n = Math.floor(acc);
      this.outletAccum.set(tubeId, acc - n);
      while (n-- > 0) {
        const bubble = this.bubblePool.find((m) => !m.visible);
        if (!bubble) break;
        const idx = this.bubblePool.indexOf(bubble);
        // 气泡在管口 ±1.2 mm 的范围里挤出来（管口不是喷头，不会一条直线往上窜）
        bubble.position.set(
          o.x_mm + (this.rndBubble() - 0.5) * 2.4,
          o.y_mm + this.rndBubble() * 1.2,
          o.z_mm + (this.rndBubble() - 0.5) * 2.4,
        );
        bubble.visible = true;
        // 水下气泡比肥皂泡大一圈：管口 5.6 mm，冒出来的泡 3–5 mm 直径才是真实现象
        const size = 0.62 + this.rndBubble() * 0.42;
        bubble.scale.setScalar(size * 0.66);
        (bubble.material as MeshStandardMaterial).opacity = 0.8;
        // 寿命按「浮到水面所需的行程」算，到顶正好破——不会在半水里凭空消失
        this.bubbleState[idx] = {
          life: 1, vy, life0: Math.max(0.12, rise / vy), size, topY: o.top_mm,
        };
      }
    }
  }


  /**
   * 顶飞的塞子：首帧按 store 给的初速建刚体，此后每帧读刚体位姿驱动网格；
   * 落台静止后把落点写回 store 并撤掉刚体。
   * 物理量（初速）来自 benchDevice 的冲量计算，这里只负责把它演出来。
   */
  private driveEjected(item: BenchItem, tool: ToolObjectLike): void {
    const id = item.instance_id;
    const shape = shapeOf(item);
    if (!this.flying.has(id)) {
      if (!item.eject) return;
      this.physics.addBoxBody(id, {
        w: Math.max(8, shape.width_mm * 0.78), h: Math.max(8, shape.height_mm * 0.9), d: 22,
      }, { x: item.eject.x_mm, y: item.eject.y_mm }, {
        mass_kg: 0.02, material: "rubber",
        vx_mm_s: item.eject.vx_mm_s, vy_mm_s: item.eject.vy_mm_s,
        omega_rad_s: item.eject.omega_rad_s,
      });
      this.flying.add(id);
    }
    const pose = this.physics.pose(id);
    if (!pose) { this.flying.delete(id); return; }
    const halfH = Math.max(4, shape.height_mm * 0.45);
    tool.setTransform(pose.x_mm, pose.y_mm - halfH, item.z_mm);
    tool.root.rotation.z = -pose.rot_rad;
    // 落地判定：睡着，或已经贴到台面
    if (pose.asleep || pose.y_mm - halfH <= 0.6) {
      this.physics.remove(id);
      this.flying.delete(id);
      tool.root.rotation.z = 0;
      useLab.getState().landEjected(id, pose.x_mm, item.z_mm);
    }
  }

  private spawnDebris(d: DebrisPiece): void {
    // 片形：把多边形挤出 2.2 mm（玻璃壁厚量级），厚度方向对着观察者。
    // 用 ShapeGeometry（零厚度平面）描边 pass 会在同一片的正反面上反复判出边缘，
    // 屏幕上就是「白色纸片 + 虚线毛边」——碎片必须有断面。
    const shape = new Shape();
    d.points.forEach((p, i) => (i === 0 ? shape.moveTo(p.x, p.y) : shape.lineTo(p.x, p.y)));
    shape.closePath();
    const THICK = 2.2;
    const geo = new ExtrudeGeometry(shape, {
      // 不要 bevel：0.25 mm 的倒角在主视图里不足 1 px，渲染成一条忽明忽暗的
      // 「打孔线」，看着像虚线毛边。断面要直，轮廓交给下面那条墨线。
      depth: THICK, bevelEnabled: false, curveSegments: 1,
    });
    geo.translate(0, 0, -THICK / 2);
    const color = d.material === "soda_lime" ? "#dff1ea" : "#e8f6f2";
    // 碎片是**玻璃**，不是纸片：给标准材质 + 环境反射才有厚度感和高光。
    // （曾经用 MeshBasicMaterial 平涂，炸裂瞬间看着像纸屑撒了一地。）
    const mat = new MeshStandardMaterial({
      color: new Color(color), side: DoubleSide, transparent: true, opacity: 0.82,
      roughness: 0.08, metalness: 0, envMapIntensity: 2.0,
    });
    const mesh = new Mesh(geo, mat);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    // 自己描一圈墨线：碎片是正面朝观众的薄棱柱，边缘 pass 在它身上采到的深度差
    // 只有 bevel 那一两个像素，采样会时有时无——屏幕上就是「虚线毛边」。
    // 用多边形折线画死更稳（ink #2a2a28，与 04 §4.2 一致），且放 layer 1 不再进边缘 pass。
    const loopPts = d.points.map((p) => new Vector3(p.x, p.y, THICK / 2 + 0.06));
    loopPts.push(loopPts[0]!.clone());
    const rim = new Line(new BufferGeometry().setFromPoints(loopPts),
      new LineBasicMaterial({ color: new Color("#2a2a28"), transparent: true, opacity: 0.85 }));
    rim.layers.set(1);
    mesh.add(rim);
    this.scene.add(mesh);
    this.debrisMeshes.set(d.debris_id, mesh);
    // 局部多边形转「以质心为原点」：刚体原点在质心，mesh 才绕自己转
    const cx = d.points.reduce((sum, p) => sum + p.x, 0) / d.points.length;
    const cy = d.points.reduce((sum, p) => sum + p.y, 0) / d.points.length;
    this.physics.addShard(d.debris_id, d.points, { x: d.x_mm, y: d.y_mm }, {
      mass_kg: Math.max(0.002, d.mass_g / 1000),
      vx_mm_s: d.vx_mm_s, vy_mm_s: d.vy_mm_s, omega_rad_s: d.omega_rad_s,
      z_mm: d.z_mm, floorMm: 0,
    });
    mesh.userData.debris = d.debris_id;
    void cx; void cy;
  }

  /* ----------------------------- 交互 ----------------------------- */

  private attachEvents(): void {
    const el = this.renderer.domElement;
    el.addEventListener("pointerdown", this.onPointerDown);
    el.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("pointerup", this.onPointerUp);
    el.addEventListener("wheel", this.onWheel, { passive: false });
    el.addEventListener("pointerleave", this.onPointerLeave);
    window.addEventListener("resize", this.resize);
    // 容器尺寸变化不一定伴随 window resize（侧栏开合、柜体伸缩、首帧布局）：
    // 只监听 window 会让画布停在小尺寸，表现为「场景只在屏幕上半截」。
    this.resizeObserver = new ResizeObserver(this.resize);
    this.resizeObserver.observe(this.container);
  }

  private updatePointer(e: PointerEvent): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    this.pointer.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
  }

  /** 指针 → 台面平面（y=0）上的世界坐标。 */
  private pointerToBench(): Vector3 | null {
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hit = new Vector3();
    return this.raycaster.ray.intersectPlane(this.benchPlane, hit) ? hit : null;
  }

  /**
   * 屏幕坐标 → 台面落点（给抽屉拖拽用）。
   * 与 pointerToBench 共用同一套射线，避免「点击落点」和「拖放落点」各算一套。
   */
  benchPointFromClient(clientX: number, clientY: number): { x_mm: number; z_mm: number } | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    this.pointer.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    const p = this.pointerToBench();
    return p ? { x_mm: p.x, z_mm: p.z } : null;
  }

  /** 拾取：台面实例优先，其次货架陈列与试剂瓶。 */
  private pick(): { instanceId?: string; shelf?: { kind: "reagent" | "apparatus" | "solid"; id: string } } | null {
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const targets: Mesh[] = [];
    for (const rt of this.vessels.values()) targets.push(...rt.vessel.pickTargets());
    for (const b of this.burners.values()) targets.push(...b.pickTargets());
    for (const t of this.tools.values()) targets.push(...t.pickTargets());
    this.shelfObjects.traverse((o) => {
      const m = o as Mesh;
      if (m.isMesh) targets.push(m);
    });
    const hits = this.raycaster.intersectObjects(targets, false);
    // 拾取按「射线距离 + 遮挡外壳折扣」择优：钟罩/炉体/防风罩不会盖住内部可见坩埚
    hits.sort((a, b) =>
      (a.distance + ((a.object.userData.pickPenalty as number | undefined) ?? 0))
      - (b.distance + ((b.object.userData.pickPenalty as number | undefined) ?? 0)));
    for (const hit of hits) {
      const obj = hit.object as Mesh;
      if (obj.userData.pickId) return { instanceId: obj.userData.pickId as string };
      const solidId = obj.userData.shelfSolid as string | undefined;
      if (solidId) return { shelf: { kind: "solid", id: solidId } };
      const shelf = obj.userData.shelfApparatus as string | undefined;
      if (shelf) return { shelf: { kind: "apparatus", id: shelf } };
    }
    if (this.bench.reagentMesh) {
      const hit = this.raycaster.intersectObject(this.bench.reagentMesh, false)[0];
      if (hit) {
        const bottle = nearestBottle(this.bench.bottles, hit.point);
        if (bottle) return { shelf: { kind: "reagent", id: bottle.id } };
      }
    }
    return null;
  }

  /** 记录起拖锚点偏移，保证 elevated 器材起拖瞬间不跳位。 */
  private beginDragOf(instanceId: string, state: ReturnType<typeof useLab.getState>): void {
    const item = state.items.find((i) => i.instance_id === instanceId);
    this.grabOffset = grabOffsetOf(item, this.pointerToBench());
    this.dragging = true;
    this.hooks.onDragStart(instanceId);
  }

  private onPointerDown = (e: PointerEvent): void => {
    this.updatePointer(e);
    const state = useLab.getState();
    if (state.mode === "pouring" || state.mode === "heating") return;
    const hit = this.pick();
    if (hit?.instanceId) {
      const item = state.items.find((i) => i.instance_id === hit.instanceId);
      if (!item) return;
      this.hooks.onSelect(hit.instanceId);
      // 广口瓶，或杯底有晶体的容器：先按「舀取」处理，位移超阈值才升级为拖拽（同一手势不打架）。
      // 杯底晶体要能被刮出来放到表面皿上，否则「晶体长出来了」只停在原地——看得见、取不出。
      const scoopable = item.kind === "solid_jar"
        || item.solids.some((s) => s.origin === "crystal" && s.mass_g > 1e-9);
      if (scoopable) {
        this.scoop = { id: hit.instanceId, t0: performance.now(), x: e.clientX, y: e.clientY };
        (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
        return;
      }
      // 滴管：按下即挤压（空管吸、有液滴）；拖开才变成搬动
      if (item.apparatus_id === "dropper") {
        this.dropper = { id: hit.instanceId, x: e.clientX, y: e.clientY };
        this.hooks.onDropperHold(hit.instanceId, true);
        (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
        return;
      }
      this.beginDragOf(hit.instanceId, state);
      (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
      return;
    }
    if (hit?.shelf) {
      const p = this.pointerToBench();
      if (p) this.hooks.onShelfPlace(hit.shelf.kind, hit.shelf.id, p.x, p.z);
      this.dragging = true;
      return;
    }
    this.panning = true;
    this.panStart = { x: e.clientX, y: e.clientY, panX: this.panX, panY: this.panY };
    this.hooks.onSelect(null);
  };

  private onPointerMove = (e: PointerEvent): void => {
    this.updatePointer(e);
    const state = useLab.getState();

    if (this.panning) {
      // 1:1 跟随：正交视图下「mm/CSS px」= 视口高度 / (高度 × zoom)
      const k = VIEW.height / (this.height * this.zoom);
      const lim = this.panLimits();
      this.panX = clamp(this.panStart.panX - (e.clientX - this.panStart.x) * k, -lim.x, lim.x);
      this.panY = clamp(this.panStart.panY + (e.clientY - this.panStart.y) * k, -lim.down, lim.up);
      return;
    }
    if (this.dropper) {
      const moved = Math.hypot(e.clientX - this.dropper.x, e.clientY - this.dropper.y);
      if (moved > 6) {
        const id = this.dropper.id;
        this.dropper = null;
        this.hooks.onDropperHold(id, false);
        this.beginDragOf(id, state);
      } else {
        return;
      }
    }
    if (this.scoop) {
      const moved = Math.hypot(e.clientX - this.scoop.x, e.clientY - this.scoop.y);
      if (moved > 6) {
        const id = this.scoop.id;
        this.scoop = null;
        this.hooks.onScoopHold(id, null);
        this.beginDragOf(id, state);
      } else {
        this.hooks.onScoopHold(this.scoop.id, spoonFillFromHold((performance.now() - this.scoop.t0) / 1000));
        return;
      }
    }
    if (state.mode === "dragging" && this.dragging) {
      const p = this.pointerToBench();
      if (p) this.hooks.onDragTo(p.x + this.grabOffset.x, p.z + this.grabOffset.z);
      return;
    }
    if (state.mode === "pouring" && state.pourSourceId) {
      const rt = this.vessels.get(state.pourSourceId);
      if (rt) {
        const anchor = rt.vessel.root.position.clone();
        anchor.y += rt.vessel.level * 0.4;
        const c = this.screenOf(anchor.x, anchor.y, anchor.z);
        this.hooks.onPourTilt(tiltFromPointer(c.x, c.y, e.clientX, e.clientY, 112));
      }
      return;
    }

    const now = performance.now();
    if (now - this.lastPickAt < 40) return;
    this.lastPickAt = now;
    const hit = this.pick();
    const next = hit?.instanceId ?? null;
    if (next !== this.hoverId) {
      this.hoverId = next;
      this.hooks.onHover(next);
    }
    this.renderer.domElement.style.cursor = next ? "grab" : hit?.shelf ? "copy" : "default";
  };

  private onPointerUp = (e: PointerEvent): void => {
    // 不检查 e.target：拖拽/倾倒中把指针拖出画布再松手（或停在 HUD 上松手）也必须收尾，
    // 否则交互会卡在 dragging/pouring 态。
    void e;
    const state = useLab.getState();
    if (this.panning) { this.panning = false; return; }
    if (this.dropper) {
      const moved = Math.hypot(e.clientX - this.dropper.x, e.clientY - this.dropper.y);
      const id = this.dropper.id;
      this.dropper = null;
      this.hooks.onDropperHold(id, false);
      if (moved > 6) { this.updatePointer(e); this.beginDragOf(id, state); }
      return;
    }
    if (this.scoop) {
      const moved = Math.hypot(e.clientX - this.scoop.x, e.clientY - this.scoop.y);
      if (moved > 6) {
        const id = this.scoop.id;
        this.scoop = null;
        this.hooks.onScoopHold(id, null);
        this.updatePointer(e);
        this.beginDragOf(id, state);
      } else {
        this.hooks.onScoopHold(this.scoop.id, spoonFillFromHold((performance.now() - this.scoop.t0) / 1000));
        return;
      }
    }
    if (state.mode === "dragging" && this.dragging) {
      this.dragging = false;
      this.hooks.onDragEnd();
      return;
    }
    if (state.mode === "pouring") this.hooks.onEndPour();
  };

  private onPointerLeave = (): void => {
    if (this.hoverId) { this.hoverId = null; this.hooks.onHover(null); }
  };

  /**
   * 以指针为锚的滚轮缩放（04 §一）：缩放前后指针下的世界点保持不动，
   * 否则 2.5× 时主体会直接跑出视口。
   */
  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const rect = this.renderer.domElement.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width - 0.5;
    const ny = -((e.clientY - rect.top) / rect.height - 0.5);
    const before = this.viewSize(this.zoom);
    const next = clamp(this.zoom * Math.exp(-e.deltaY * 0.0012), VIEW.zoomMin, VIEW.zoomMax);
    if (next === this.zoom) return;
    const after = this.viewSize(next);
    const lim = this.panLimits(next);
    this.panX = clamp(this.panX + nx * (before.w - after.w), -lim.x, lim.x);
    this.panY = clamp(this.panY + ny * (before.h - after.h), -lim.down, lim.up);
    this.zoom = next;
    this.hooks.onZoom(this.zoom);
  };

  /** 当前 zoom 下的可见尺寸（mm）。 */
  private viewSize(zoom = this.zoom): { w: number; h: number } {
    const aspect = this.width / Math.max(1, this.height);
    return { w: (VIEW.height * aspect) / zoom, h: VIEW.height / zoom };
  }

  /**
   * 平移限界（04 §一）：保证视口不越出场景（台面 + 试剂架），并随 zoom 收紧/放宽。
   * 高倍放大时允许更大的位移，低倍时几乎不可移动——否则会出现「拖到空白」。
   */
  private panLimits(zoom = this.zoom): { x: number; up: number; down: number } {
    const { w, h } = this.viewSize(zoom);
    return {
      x: Math.max(0, SCENE_EXTENT.halfX - w / 2),
      up: Math.max(0, SCENE_EXTENT.topY - (VIEW.center.y + h / 2)),
      down: Math.max(0, VIEW.center.y - h / 2 - SCENE_EXTENT.bottomY),
    };
  }

  /* ----------------------------- 帧循环 ----------------------------- */

  private loop = (ts: number): void => {
    if (this.disposed) return;
    // 任何一帧的异常都不能终止 rAF：否则一次坏数据就让整个场景永久定格（黑屏/静止），
    // 用户看到的是「卡死」而不是「某项数据有问题」。异常按 1s 节流上报，下一帧继续。
    try {
      this.frame(ts);
    } catch (err) {
      const now = performance.now();
      if (now - this.lastFrameErrorAt > 1000) {
        this.lastFrameErrorAt = now;
        console.error("[stage] frame error", err);
      }
    }
    this.raf = requestAnimationFrame(this.loop);
  };

  private lastFrameErrorAt = 0;

  private frame(ts: number): void {
    const rawDt = this.lastTs ? (ts - this.lastTs) / 1000 : 0.016;
    this.lastTs = ts;
    // 固定时间 = 定格：dt 归零，液珠/气泡/蒸汽都不再走，黄金截图因此可复现
    const dt = this.fixedTime !== null ? 0 : Math.min(0.05, Math.max(0, rawDt));
    this.timeS = this.fixedTime ?? this.timeS + dt;

    this.syncFavorites();
    this.syncItems();
    this.updateSelectionFrame();
    this.syncRigidItems();
    this.syncDebris();
    // 碎片物理：固定步长 1/120 s，单帧最多 4 步（physics2d 内部累加器）
    this.physics.step(dt);
    this.writeBackRigid();
    this.physics.eachPose((id, p) => {
      const mesh = this.debrisMeshes.get(id);
      if (!mesh) return;
      mesh.position.set(p.x_mm, p.y_mm, 0);
      mesh.rotation.z = p.rot_rad;
    });
    this.updatePour(dt);
    this.updateSupportTilt();
    this.updateParticles(dt);
    this.updateSpills(performance.now());
    this.updateOutletBubbles(dt);
    this.updateLeakBubbles(dt);
    this.updateCamera();
    this.updateDragFeedback();
    this.updateDegrade(rawDt);

    for (const [, b] of this.burners) b.update(this.timeS);

    this.post.render(this.renderer, this.scene, this.camera);
    this.renderMagnifier();

    if (ts - this.lastStatsAt > 500) {
      this.lastStatsAt = ts;
      this.emitStats();
    }
  }

  private updatePour(dt: number): void {
    const state = useLab.getState();
    if (state.mode !== "pouring" || !state.pourSourceId || !state.pourTargetId) {
      this.stream.mesh.visible = false;
      return;
    }
    const src = state.items.find((i) => i.instance_id === state.pourSourceId);
    const dst = state.items.find((i) => i.instance_id === state.pourTargetId);
    const srcRt = this.vessels.get(state.pourSourceId);
    const dstRt = this.vessels.get(state.pourTargetId);
    // 倒进漏斗时目标没有容器运行时（漏斗是工具）：落点按漏斗口算，
    // 否则整条水流都不画，玩家看不到「正在往漏斗里倒」。
    if (!src || !dst || !srcRt) return;

    state.pourTick(dt);

    const flow = currentFlow({ ...src, tilt_deg: srcRt.vessel.tiltDeg });
    if (flow <= 0.05) { this.stream.mesh.visible = false; return; }

    const from = srcRt.vessel.lipWorld();
    const toward = dst.x_mm + Math.sign(src.x_mm - dst.x_mm) * 8;
    const to = new Vector3(
      toward,
      dstRt
        ? supportYOf(dst, state.items) + dstRt.vessel.level + 1.2
        : supportYOf(dst, state.items) + shapeOf(dst).height_mm * 0.78,
      dst.z_mm,
    );
    const color = srcRt.visual?.liquid;
    this.stream.setColor(color
      ? this.streamColor.setRGB(color[0] / 255, color[1] / 255, color[2] / 255)
      : null);
    const impact = this.stream.update(from, to, flow, this.timeS);
    // 溅落按 12 Hz 节流：逐帧喷 12 颗会在 60 fps 下变成「喷泉」，与 04 §七「落点溅落」不符
    if (this.timeS - this.lastSplashAt > 0.08) {
      this.lastSplashAt = this.timeS;
      this.splash.burst(impact, Math.min(1, flow / 40), Math.max(1, Math.round(flow * 0.06)));
    }
  }

  private lastSplashAt = 0;
  private readonly streamColor = new Color();
  private readonly camDir = new Vector3();
  private readonly camUp = new Vector3();
  private readonly camCenter = new Vector3();

  /** 碎片低于这个高度就当家「平躺着」：薄片到处都是，不该让每个容器都歪一点点。 */
  private static readonly SUPPORT_MIN_MM = 3;

  /**
   * 碎片的世界最高点（mm）：质心高度 + 旋转后局部最大 y。
   * 碎片是 XY 平面内的刚体（physics2d），绕观察者轴自转，所以顶点要真的转过。
   */
  private debrisTopMm(d: DebrisPiece, yMm: number, rotRad: number): number {
    const c = Math.cos(rotRad);
    const s = Math.sin(rotRad);
    let top = -Infinity;
    for (const p of d.points) top = Math.max(top, p.x * s + p.y * c);
    return yMm + top;
  }

  /**
   * 压在碎玻璃上的容器会歪（spec-011 §14 #24）。
   *
   * 倾角不是写死的：`tiltOnDebris` 取「瓶底半径范围内碎片的最高点」，
   * 歪向由**高点在哪一侧**决定（左边垫着就往右倒）。碎片被抹布擦掉、或自己滑走，
   * 倾角下一帧就回到 0——所以「打完瓶子随手抹一把，台面就又能放平了」是成立的。
   * 平滑插值是为了碎片还在滑动时不抽搐。
   */
  private updateSupportTilt(): void {
    const state = useLab.getState();
    if (this.vessels.size === 0) return;
    const tops: { x: number; z: number; top: number }[] = [];
    if (state.debris.length) {
      const byId = new Map(state.debris.map((d) => [d.debris_id, d] as const));
      this.physics.eachPose((id, p) => {
        const d = byId.get(id);
        if (!d) return;
        const top = this.debrisTopMm(d, p.y_mm, p.rot_rad);
        if (top > LabStage.SUPPORT_MIN_MM) tops.push({ x: p.x_mm, z: d.z_mm, top });
      });
    }
    for (const item of state.items) {
      const rt = this.vessels.get(item.instance_id);
      if (!rt) continue;
      // 只在「真的坐在台面上」的容器上生效：挂着的（塞子/导管）、水里的集气瓶、
      // 被顶飞尚未落地的件都不该被地面碎片影响。
      const seated = !item.mounted_on && !item.submerged_in && !item.eject && !item.status?.startsWith("broken");
      let deg = 0;
      if (seated && tops.length) {
        const radius = Math.max(8, shapeOf(item).width_mm / 2);
        const near = tops.filter((t) => Math.abs(t.x - item.x_mm) <= radius + 6
          && Math.abs(t.z - item.z_mm) <= 60);
        if (near.length) {
          const highest = near.reduce((a, b) => (b.top > a.top ? b : a));
          // 高点在左 → 容器向右倒（tiltGroup.rotation.z = −tilt，正角 = 顺时针 = 向右）
          const sign = highest.x <= item.x_mm ? 1 : -1;
          deg = sign * tiltOnDebris(near.map((t) => t.top), radius);
        }
      }
      const next = rt.supportTilt + (deg - rt.supportTilt) * 0.25;
      rt.supportTilt = Math.abs(next) < 0.05 ? 0 : next;
    }
  }

  private updateParticles(dt: number): void {
    const state = useLab.getState();
    const nowMs = performance.now();
    let count = 0;
    for (const item of state.items) {
      const rt = this.vessels.get(item.instance_id);
      if (!rt) continue;
      const visual = rt.visual;
      const level = rt.vessel.level;
      const radius = rt.vessel.levelRadius();
      // 反应冒泡（碳酸盐遇酸、活泼金属遇水）：气是**在液里长出来的**，
      // 密度按「每秒多少个泡」映射到视觉强度——这是玩家判断「反应还在不在跑」的主要读数。
      const rb = reactionBubble.get(item.instance_id);
      const fresh = rb !== undefined
        && nowMs - (reactionBubbleAt.get(item.instance_id) ?? 0) <= BUBBLE_RATE_TTL_MS;
      const fizz = fresh ? Math.min(1, rb! / 45) : 0;
      const intensity = Math.max(visual?.bubbles ?? 0, fizz);
      const boilRaw = visual?.boiling ?? 0;
      // 指令里的 intensity 是「蒸发速率」标度（300 W 煮沸 250 mL 水 ≈ 0.026），
      // 直接当 0..1 用只会出 3–5 个气泡。这里做饱和映射到视觉强度（表现层近似，
      // 目标对齐 04 §5.2：250 mL 沸腾 20–50 个气泡）。
      const boiling = boilRaw > 0 ? 1 - Math.exp(-boilRaw * 18) : 0;
      rt.bubbles.update(dt, intensity, boiling, radius, 1.5, Math.max(3, level - 1.5), this.timeS);
      rt.steam.update(dt, boiling, radius, level + 3, this.timeS);
      // 金属焰：状态层只在「这张卡写了 flame 且真的在产气」时点亮它，
      // 过期即熄（不留一团无缘无故的火在瓶口烧）。
      const mf = metalFlame.get(item.instance_id);
      const litFlame = mf && nowMs <= mf.until;
      if (mf && !litFlame) metalFlame.delete(item.instance_id);
      rt.flame.update(
        dt, litFlame ? mf!.intensity : 0,
        Math.max(10, Math.min(24, radius * 0.8)), level + 1.5,
        litFlame ? mf!.color : "#ffb43a", this.timeS,
      );
      count += rt.bubbles.mesh.count;
    }
    // 滴管液珠：落到目标液面即消失（没对准容器就落到台面基线）
    for (const [id, tool] of this.tools) {
      if (!(tool instanceof DropperObject)) continue;
      const item = state.items.find((i) => i.instance_id === id);
      if (!item) continue;
      const host = hostVesselOf(item, state.items);
      const floorY = host
        ? supportYOf(host, state.items) + levelForVolume(shapeOf(host), host.volume_mL)
          - toolBaseYOf(item, state.items)
        : -toolBaseYOf(item, state.items);
      tool.update(dt, floorY);
    }
    this.splash.update(dt);
    count += this.splash.mesh.count;
    this.particleCount = count;
  }

  private particleCount = 0;

  private updateCamera(): void {
    const elevation = (VIEW.elevationDeg * Math.PI) / 180;
    this.camDir.set(0, Math.sin(elevation), Math.cos(elevation));
    // panX/panY 是「屏幕右/屏幕上」方向的世界位移，缩放与平移因此严格 1:1。
    // 上方向 = (0, cos, −sin)：绕水平轴俯仰后屏幕上方向不再是世界 +y。
    this.camUp.set(0, Math.cos(elevation), -Math.sin(elevation));
    this.camCenter.copy(VIEW.center);
    this.camCenter.x += this.panX;
    this.camCenter.addScaledVector(this.camUp, this.panY);
    this.camera.position.copy(this.camCenter).addScaledVector(this.camDir, VIEW.distance);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.camCenter);
    this.camera.zoom = this.zoom;
    this.camera.updateProjectionMatrix();
    this.post.setDepthRange(VIEW.distance, 3200);
  }

  /**
   * 放大镜像：把放大镜拖到表面皿上方，视口里出现同一场景的 5× 近距视图。
   *
   * 真实光学（D-017-05）：不是换模型、不是贴图放大像素——同一 `scene`、同一材质、
   * 同一光源，只把正交相机推到透镜处并收紧视场。视场 32 mm 对应 φ50/f50 透镜
   * 贴近观察的等效视角，1 mm 晶面在 320 px 视口里约 10 px，够数出八面体的 6 个可见面。
   */
  private renderMagnifier(): void {
    const target = this.magnifierTarget();
    if (!target) {
      this.magOn = false;
      this.magGizmo.visible = false;
      if (import.meta.env.DEV) (window as unknown as Record<string, unknown>).__stMagnifier = { on: false };
      return;
    }
    this.magOn = true;
    this.magGizmo.visible = true;
    const cam = this.magCam;
    // ── 观察窗的像素口径：每毫米 40 像素（可读性下限，04 §五）──────────────
    // 卡上的 `magnification = 250/f = 5×` 是**镜片的光学参数**，但它不能直接当屏幕倍率用：
    // 主视口 2.5× 时只有 ~2.1 px/mm，再乘 5 也才 12 px/mm——1 mm 晶体的一个面不到 4 px，
    // 「数可见面」这件事在物理上就没发生，图会拍成一块噪点。屏幕不是眼睛：人眼在 250 mm
    // 处分辨 1 mm 晶体的六个面靠的是 ~0.02° 的角分辨，等效像素密度远高于这个视口。
    // 因此观察窗按可读性下限定像素密度（26.7 px/mm ≈ 320 px 看 12 mm 视场），
    // 镜片的真实倍率仍按卡上参数生成为文案与判据（`__stMagnifier.mag`），两者不互相冒充。
    const MAG_FOV_MM = 12;
    cam.zoom = 3200 / MAG_FOV_MM;
    // 45° 俯视：正对皿底晶面，才有「数得出几个面」这回事。
    // 对准的是**晶体质心**而不是皿心：12 mm 视场里皿心往往是空皿底，
    // 对着空地看等于拍了一块白瓷（真实操作里人也会把镜片移到有晶体的位置）。
    const rt = this.vessels.get(target.dishId);
    const c = rt?.vessel.crystalCentroid;
    const fx = target.x + (c?.x ?? 0);
    const fz = target.z + (c?.z ?? 0);
    const fy = c?.y ?? 0;
    cam.position.set(fx, fy + 300, fz + 300);
    cam.up.set(0, 1, 0);
    cam.lookAt(fx, fy, fz);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    // 透过镜片看时，镜片与镜框本身不该出现在视场里（真实光学里它们就是视场边界）
    const magTool = this.tools.get(target.magId);
    if (magTool) magTool.root.visible = false;
    this.renderer.setRenderTarget(this.magRT);
    this.renderer.clear();
    this.renderer.render(this.scene, cam);
    this.renderer.setRenderTarget(null);
    if (magTool) magTool.root.visible = true;
    const prevAuto = this.renderer.autoClear;
    this.renderer.autoClear = false;
    this.renderer.clearDepth();
    this.renderer.render(this.magOverlay, this.magOverlayCam);
    this.renderer.autoClear = prevAuto;
    if (import.meta.env.DEV) {
      const ap = useLab.getState().apparatus.find((a) => a.apparatus_id === target.magApparatus);
      const focalMm = ap?.physics?.focal_length_mm ?? 50;
      (window as unknown as Record<string, unknown>).__stMagnifier = {
        on: true, x: target.x, z: target.z,
        fov_mm: MAG_FOV_MM, px_per_mm: 320 / MAG_FOV_MM,
        // 镜片的光学倍率（卡上参数），与窗内像素密度是两件事
        mag: 250 / Math.max(1, focalMm),
      };
    }
  }

  /** 放大镜对准的表面皿/结晶皿中心；没有对准就返回 null（移开即消失）。 */
  private magnifierTarget(): { x: number; z: number; dishId: string; magId: string; magApparatus: string } | null {
    const items = useLab.getState().items;
    const mags = items.filter((i) => i.apparatus_id === "magnifier_50mm");
    if (mags.length === 0) return null;
    const dishes = items.filter((i) =>
      i.apparatus_id === "watch_glass_90mm" || i.apparatus_id === "crystallizing_dish_90mm");
    for (const m of mags) {
      for (const d of dishes) {
        // 对准 = 镜片口径与皿口有交叠：皿 R45 + 镜 R25 = 70 mm 是「边缘相切」，
        // 再留 8 mm 让「镜片压在皿沿上」也成像。再远就是举到别处去了，窗该消失。
        if (Math.hypot(m.x_mm - d.x_mm, m.z_mm - d.z_mm) < 78) {
          return {
            x: d.x_mm, z: d.z_mm, dishId: d.instance_id,
            magId: m.instance_id, magApparatus: m.apparatus_id,
          };
        }
      }
    }
    return null;
  }

  private updateDragFeedback(): void {
    const state = useLab.getState();
    const drag = state.drag;
    if (state.mode !== "dragging" || !drag) {
      this.dragGhost.visible = false;
      this.dragBadge.visible = false;
      return;
    }
    const item = state.items.find((i) => i.instance_id === drag.instanceId);
    if (!item) { this.dragGhost.visible = false; return; }
    const shape = shapeOf(item);
    const w = item.kind === "heater" ? 96 : shape.width_mm;
    const d = item.kind === "heater" ? 96 : (shape.kind === "box" ? shape.depth_mm : shape.width_mm);
    this.dragGhost.visible = true;
    // 覆盖框比占地大 24%：正好等大时会被器材本体完全遮住，玩家看不到「红区」
    this.dragGhost.scale.set(w * (drag.valid ? 1.08 : 1.24), d * (drag.valid ? 1.08 : 1.24), 1);

    // 非法落点（04 §七）：红色 `--danger` 20% 覆盖 + 物体抖动 2 px（3 次，90 ms）。
    // 抖动只在刚变非法的那 270 ms 内发生——持续晃会让人以为界面卡了。
    const now = performance.now();
    if (drag.valid) {
      this.invalidDropAt = 0;
    } else if (this.invalidDropAt === 0) {
      this.invalidDropAt = now;
    }
    const shakeMs = drag.valid ? Infinity : now - this.invalidDropAt;
    const canvasH = this.renderer.domElement.clientHeight || 1;
    const pxPerMm = canvasH / (VIEW.height / this.camera.zoom);
    const dir = Math.floor(shakeMs / 90) % 2 === 0 ? 1 : -1;
    const shakeMm = shakeMs < 270 ? (2 / pxPerMm) * dir : 0;

    this.dragGhost.position.set(drag.x_mm + shakeMm, 2.4, drag.z_mm);
    const mat = this.dragGhost.material as MeshBasicMaterial;
    mat.color.set(drag.valid ? "#2f6b4f" : "#c0392b");
    mat.opacity = drag.valid ? 0.18 : 0.20;
    this.dragBadge.visible = !drag.valid;
    this.dragBadge.position.set(drag.x_mm + shakeMm, 3.2, drag.z_mm);
    this.dragBadge.scale.setScalar(Math.max(w, d) * (drag.valid ? 0.52 : 0.74));
  }

  /**
   * 台面液渍（04 §二.5）：洒出的液体**不建流体**，按体积结算后留 30 s 贴花。
   * 贴花半径随洒出量走（12 mL ≈ 37 mm），边缘带确定性抖动——正圆读起来像贴纸。
   * 颜色取杯里溶液的实际体色；无色溶液留一圈中性水痕（不能凭空染色）。
   */
  private addSpill(id: string, ml: number): void {
    const item = useLab.getState().items.find((i) => i.instance_id === id);
    if (!item || !(ml > 1e-6)) return;
    const now = performance.now();
    // 同一次倾倒：物理层逐帧报「这一帧漏了多少」，贴花按事件累计长大，
    // 而不是每帧丢一个新圆片（那会沿瓶身拖出一串圆点，读作「虚线」）。
    const cur = this.spillBy.get(id);
    if (cur && now - cur.lastAt < 1500) {
      cur.vol += ml;
      cur.lastAt = now;
      const grown = 30 + 3.4 * Math.sqrt(cur.vol);
      cur.target = Math.max(1, Math.min(2.6, grown / cur.r0));
      return;
    }
    const r = Math.min(110, 30 + 3.4 * Math.sqrt(ml));
    // 液渍落在**瓶口**下方，不是瓶底：倒在 60° 时瓶口已经甩出半个瓶身，
    // 把贴花画在重心投影处会离瓶口半米远，看起来像别人洒的。
    const th = (-((item.fall_rot_deg ?? 0) * Math.PI)) / 180;
    const mouthDx = -Math.sin(th) * (shapeOf(item).height_mm / 2);
    const spillX = item.x_mm + mouthDx;
    const geo = new CircleGeometry(r, 30);
    const pos = geo.getAttribute("position") as Float32BufferAttribute;
    const rnd = seededRandom(hash32(`spill|${id}|${Math.round(r * 10)}`));
    for (let i = 1; i < pos.count; i++) {
      const k = 0.92 + rnd() * 0.14;
      pos.setXY(i, pos.getX(i) * k, pos.getY(i) * k);
    }
    pos.needsUpdate = true;
    const vis = visualOf(item);
    // 无色溶液也留下看得见的水痕：液渍是「物理产生后果」的证据，不能淡到读不出。
    // 有色溶液用真实体色，透明度和深度都略高（染色的水比清水显眼，符合直觉）。
    const base = vis?.liquid ? 0.42 : 0.32;
    const color = vis?.liquid
      ? new Color(vis.liquid[0], vis.liquid[1], vis.liquid[2])
      : new Color(0x6b6154);
    const mat = new MeshBasicMaterial({
      color, transparent: true, opacity: 0, depthWrite: false,
    });
    const mesh = new Mesh(geo, mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(spillX, 0.45, item.z_mm);
    // 贴花画在台面之后、器物之前：它属于台面，不该盖住瓶底
    mesh.renderOrder = -1;
    this.scene.add(mesh);
    // 顶光在液面上的反光：一小片偏白的高光，位置压在靠观者一侧
    const sheenGeo = new CircleGeometry(r * 0.46, 24);
    const sheenMat = new MeshBasicMaterial({
      color: 0xf4f8f4, transparent: true, opacity: 0, depthWrite: false,
    });
    const sheen = new Mesh(sheenGeo, sheenMat);
    sheen.rotation.x = -Math.PI / 2;
    sheen.position.set(spillX - r * 0.16, 0.55, item.z_mm + r * 0.22);
    sheen.renderOrder = -1;
    this.scene.add(sheen);
    const entry: Puddle = {
      mesh, mat, sheen, sheenMat, born: now, base, r0: r, target: 1, vol: ml, lastAt: now,
    };
    this.spills.push(entry);
    this.spillBy.set(id, entry);
  }

  private clearSpills(): void {
    for (const s of this.spills) {
      this.scene.remove(s.mesh);
      this.scene.remove(s.sheen);
      s.mesh.geometry.dispose();
      s.mat.dispose();
      s.sheen.geometry.dispose();
      s.sheenMat.dispose();
    }
    this.spills.length = 0;
    this.spillBy.clear();
  }

  private updateSpills(now: number): void {
    // 清台就把液渍一起擦掉：留着会让「空台面」这张图带着上一轮的残渍
    if (this.spills.length > 0 && useLab.getState().items.length === 0) this.clearSpills();
    for (let i = this.spills.length - 1; i >= 0; i--) {
      const s = this.spills[i]!;
      const age = (now - s.born) / 1000;
      if (age > 30) {
        this.scene.remove(s.mesh);
        this.scene.remove(s.sheen);
        s.mesh.geometry.dispose();
        s.mat.dispose();
        s.sheen.geometry.dispose();
        s.sheenMat.dispose();
        this.spills.splice(i, 1);
        continue;
      }
      // 0.55 s 摊开（三次缓出）；26 s 起渐隐，30 s 消失
      const growth = Math.min(1, age / 0.55);
      const ease = 1 - Math.pow(1 - growth, 3);
      s.mesh.scale.setScalar((0.35 + 0.65 * ease) * s.target);
      s.sheen.scale.setScalar((0.35 + 0.65 * ease) * s.target);
      const fade = age < 26 ? 1 : Math.max(0, 1 - (age - 26) / 4);
      s.mat.opacity = s.base * Math.min(1, ease * 1.6) * fade;
      s.sheenMat.opacity = 0.30 * Math.min(1, ease * 1.6) * fade;
    }
  }

  private updateDegrade(rawDt: number): void {
    if (rawDt > 0 && rawDt < 0.2) {
      this.frameTimes.push(rawDt * 1000);
      if (this.frameTimes.length > 180) this.frameTimes.shift();
    }
    if (this.frameTimes.length < 60) return;
    this.degradeTick = (this.degradeTick + 1) % 15;
    if (this.degradeTick !== 0) return;
    const p95 = this.percentile95();
    if (p95 > 22) this.slowFrames++; else this.slowFrames = Math.max(0, this.slowFrames - 2);
    if (this.slowFrames > 50 && this.degradeLevel < 3) {
      this.degradeLevel++;
      this.slowFrames = 0;
      if (this.degradeLevel === 1) this.post.setEnabled(false);
      if (this.degradeLevel === 2) this.setDpr(Math.max(1, this.dpr * 0.75));
      if (this.degradeLevel === 3) this.applyLowQualityGlass();
    }
  }

  private percentile95(): number {
    if (this.frameTimes.length === 0) return 0;
    const sorted = [...this.frameTimes].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length * 0.95)] ?? 0;
  }

  private applyLowQualityGlass(): void {
    // 第三级降级：玻璃再简化（不透明度略升、粗糙度升），并关掉 clearcoat 的额外采样
    for (const rt of this.vessels.values()) {
      const mat = rt.vessel.glass.material as MeshPhysicalMaterial;
      mat.transmission = 0;
      mat.transparent = true;
      mat.opacity = 0.22;
      mat.roughness = 0.22;
      mat.clearcoat = 0;
      mat.needsUpdate = true;
    }
  }

  private emitStats(): void {
    const avg = this.frameTimes.length
      ? this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length : 0;
    this.hooks.onStats({
      fps: avg > 0 ? Math.min(240, 1000 / avg) : 0,
      p95Ms: this.percentile95(),
      drawCalls: this.post.stats.calls,
      triangles: this.post.stats.triangles,
      particles: this.particleCount,
      degraded: this.degradeLevel,
    });
  }

  /* ----------------------------- 公共 API ----------------------------- */

  resize = (): void => {
    const rect = this.container.getBoundingClientRect();
    this.width = Math.max(1, rect.width);
    this.height = Math.max(1, rect.height);
    const cap = this.degradeLevel >= 2 ? 1.5 : 2;
    this.setDpr(Math.min(window.devicePixelRatio || 1, cap));
  };

  private setDpr(dpr: number): void {
    this.dpr = dpr;
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(this.width, this.height, false);
    const aspect = this.width / this.height;
    const halfH = VIEW.height / 2;
    const halfW = halfH * aspect;
    this.camera.left = -halfW;
    this.camera.right = halfW;
    this.camera.top = halfH;
    this.camera.bottom = -halfH;
    this.camera.updateProjectionMatrix();
    // 观察窗是圆的：NDC 的 x/y 比例随窗口变，不按 aspect 校正会被拉成椭圆
    this.magGizmo.scale.set(1 / Math.max(0.2, aspect), 1, 1);
    const lim = this.panLimits();
    this.panX = clamp(this.panX, -lim.x, lim.x);
    this.panY = clamp(this.panY, -lim.down, lim.up);
    this.post.setSize(this.width * dpr, this.height * dpr);
  }

  /** 世界坐标 → CSS 像素（HUD 贴标/浮标定位）。 */
  screenOf(x: number, y: number, z: number): { x: number; y: number } {
    const p = new Vector3(x, y, z).project(this.camera);
    const rect = this.renderer.domElement.getBoundingClientRect();
    return {
      x: rect.left + ((p.x + 1) / 2) * rect.width,
      y: rect.top + ((-p.y + 1) / 2) * rect.height,
    };
  }

  /** 供测试固定动画时间（黄金截图可复现）。 */
  setFixedTime(t: number | null): void {
    this.fixedTime = t;
  }

  /** 屏幕像素 → 世界毫米（贴标/徽章这类 DOM 叠层要与 3D 尺寸对齐时用）。 */
  pxToMm(px: number): number {
    const h = this.renderer.domElement.clientHeight || 1;
    return px / (h / (VIEW.height / this.camera.zoom));
  }

  getZoom(): number { return this.zoom; }

  /**
   * DOM 贴标（`.scene-label`）可见性同步：贴标可见 → 3D 名称徽章隐藏，反之补位。
   * 同一件选中容器在屏幕上只印一次名字（P2-5「烧杯 250 mL」双显）。
   */
  setLabelVisible(on: boolean): void {
    if (this.labelVisible === on) return;
    this.labelVisible = on;
    this.updateSelectionFrame();
  }

  /**
   * 调试/黄金截图用：直接把视图设到确定的位置。
   * focus(x,y,z) 表示「把这个世界点放到画面中心」，zoom 为 0.6–2.5。
   */
  debugView(zoom: number, focus?: { x: number; y: number; z: number }): void {
    this.zoom = clamp(zoom, VIEW.zoomMin, VIEW.zoomMax);
    if (focus) {
      // 目标点在屏幕上的偏移 → 反解 pan（屏幕右/上为基）
      this.panX = focus.x - VIEW.center.x;
      this.panY = focus.y - VIEW.center.y;
    }
    const lim = this.panLimits();
    this.panX = clamp(this.panX, -lim.x, lim.x);
    this.panY = clamp(this.panY, -lim.down, lim.up);
    this.hooks.onZoom(this.zoom);
    this.updateCamera();
  }

  /**
   * 放入器材后的自动聚焦（017 返修 P1-3）：把该件移到画面中心并切到常用近景倍率。
   * 与 debugView 同一套 pan 限界，玩家仍可随时滚轮缩放/拖动平移。
   */
  focusItem(xMm: number, yMm: number, zoom = 2): void {
    this.debugView(zoom, { x: xMm, y: yMm, z: 0 });
  }

  /** 调试：货架试剂组的子对象清单。 */
  debugReagentChildren(): Array<{ type: string; count: number; pos: number[]; geo: string }> {
    const g = this.bench.group.children[2];
    if (!g) return [];
    return g.children.map((c) => {
      const m = c as Mesh & { count?: number };
      return {
        type: c.type,
        count: m.count ?? -1,
        pos: c.position.toArray().map((n) => Math.round(n)),
        geo: m.geometry?.type ?? "-",
      };
    });
  }

  /** 调试：按序号显隐试剂组子对象。 */
  debugChildVisible(i: number, visible: boolean): void {
    const g = this.bench.group.children[2];
    const c = g?.children[i];
    if (c) c.visible = visible;
  }

  /** 调试：隐藏货架试剂组（定位视觉异常）。 */
  debugHideReagents(visible: boolean): void {
    const g = this.bench.group.children[2];
    if (g) g.visible = visible;
  }

  /** 调试：按组显隐（定位视觉异常）。 */
  debugToggle(which: "bench" | "shelf" | "overlays", visible: boolean): void {
    if (which === "bench") this.bench.group.visible = visible;
    if (which === "shelf") this.shelfObjects.visible = visible;
    if (which === "overlays") this.overlays.visible = visible;
  }

  /** 调试：列出位于台面附近的可疑网格（定位视觉异常）。 */
  debugNearBench(): Array<{ chain: string; pos: number[]; geo: string }> {
    const out: Array<{ chain: string; pos: number[]; geo: string }> = [];
    this.scene.updateMatrixWorld(true);
    this.scene.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      const p = new Vector3();
      m.getWorldPosition(p);
      if (p.y > 200 || Math.abs(p.x) > 60) return;
      const chain: string[] = [];
      let cur: unknown = m;
      while (cur && (cur as { type?: string }).type) {
        const obj = cur as { name?: string; type: string };
        chain.push(obj.name || obj.type);
        cur = (obj as { parent?: unknown }).parent;
      }
      out.push({ chain: chain.join(" < "), pos: p.toArray().map((n) => Math.round(n)), geo: m.geometry?.type ?? "-" });
    });
    return out;
  }

  /** 调试：顶层对象清单（定位视觉异常）。 */
  debugTree(): Array<{ name: string; type: string; box: number[] }> {
    return this.scene.children.map((c) => {
      const b = new Box3().setFromObject(c);
      return { name: c.name || "(unnamed)", type: c.type, box: [...b.min.toArray(), ...b.max.toArray()].map((n) => Math.round(n)) };
    });
  }

  /** 调试：在屏幕坐标处拾取并返回对象谱系（定位视觉异常）。 */
  debugPick(clientX: number, clientY: number): string[] {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.scene.children, true).slice(0, 3);
    return hits.map((h) => {
      const names: string[] = [];
      let o: unknown = h.object;
      while (o && (o as { type?: string }).type) {
        const obj = o as { name?: string; type: string; userData?: Record<string, unknown> };
        names.push(`${obj.type}${obj.name ? `[${obj.name}]` : ""}${obj.userData?.shelfApparatus ? `(shelf:${obj.userData.shelfApparatus})` : ""}`);
        o = (obj as { parent?: unknown }).parent;
      }
      const m = h.object as Mesh;
      const chainPos: string[] = [];
      let cur: unknown = m;
      while (cur && (cur as { type?: string }).type) {
        const obj = cur as { position?: Vector3; type: string };
        chainPos.push(obj.position ? obj.position.toArray().map((n) => Math.round(n)).join(",") : "-");
        cur = (obj as { parent?: unknown }).parent;
      }
      return `d=${h.distance.toFixed(1)} geo=${m.geometry?.type ?? "-"} inst=${(h as { instanceId?: number }).instanceId ?? "-"} pos=[${chainPos.join(" | ")}] ${names.join(" < ")}`;
    });
  }

  /** 调试：实例化网格的分布（视觉基线脚本核对货架瓶用）。 */
  debugInstances(): Array<{ count: number; matrix: number[]; visible: boolean }> {
    const out: Array<{ count: number; matrix: number[]; visible: boolean }> = [];
    this.scene.traverse((o) => {
      const m = o as Mesh & { isInstancedMesh?: boolean; count?: number; instanceMatrix?: { array: Float32Array } };
      if (m.isInstancedMesh) {
        out.push({
          count: m.count ?? 0,
          matrix: Array.from(m.instanceMatrix?.array.slice(0, 160) ?? []).map((n) => Math.round(n * 10) / 10),
          visible: m.visible,
        });
      }
    });
    return out;
  }

  /** 场景包围盒（视觉基线脚本核对比例用）。 */
  measure(instanceId: string): { width_mm: number; height_mm: number } | null {
    const rt = this.vessels.get(instanceId);
    const obj = rt ? rt.vessel.glass : this.tools.get(instanceId)?.root;
    if (!obj) return null;
    const box = new Box3().setFromObject(obj);
    const size = box.getSize(new Vector3());
    return { width_mm: size.x, height_mm: size.y };
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    window.removeEventListener("resize", this.resize);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    window.removeEventListener("pointerup", this.onPointerUp);
    const el = this.renderer.domElement;
    el.removeEventListener("pointerdown", this.onPointerDown);
    el.removeEventListener("pointermove", this.onPointerMove);
    el.removeEventListener("wheel", this.onWheel);
    el.removeEventListener("pointerleave", this.onPointerLeave);
    for (const rt of this.vessels.values()) {
      rt.vessel.dispose();
      rt.bubbles.dispose();
      rt.steam.dispose();
      rt.flame.dispose();
    }
    for (const b of this.burners.values()) b.root.removeFromParent();
    for (const t of this.tools.values()) t.dispose();
    for (const m of this.debrisMeshes.values()) {
      m.removeFromParent();
      m.geometry.dispose();
      (m.material as MeshBasicMaterial).dispose();
    }
    this.debrisMeshes.clear();
    this.clearSpills();
    this.physics.dispose();
    this.splash.dispose();
    this.stream.dispose();
    this.post.dispose();
    this.renderer.dispose();
    el.remove();
  }
}
