/**
 * vessel.ts — 台面容器（玻璃 + 液体 + 刻度 + 贴标 + 选中态）
 *
 * 液体实现：内腔网格按**世界水平面**裁剪（renderer.localClippingEnabled），
 * 液面盘抵消容器倾角保持世界水平——正立面下重力竖直向下（04 §5.1）。
 * 体积→液面高度由器型截面积积分，禁用固定百分比（04 §5.1）。
 */
import {
  BoxGeometry, BufferAttribute, BufferGeometry, CircleGeometry, Color, ConeGeometry, CylinderGeometry,
  DoubleSide, DynamicDrawUsage, Group, InstancedMesh, Mesh, MeshBasicMaterial, MeshPhysicalMaterial,
  MeshStandardMaterial, Object3D, OctahedronGeometry, Plane, PlaneGeometry,
  Points, PointsMaterial, RingGeometry, SRGBColorSpace, TorusGeometry, Vector3,
} from "three";
import type { VisualState } from "../phenomenaVisual";
import { DERIVED, porcelainMaterial } from "./materials";
import {
  buildGlass, cavityGeometry, cylinderBase, glassHighlightBand, innerRadiusAt, levelForVolume,
  levelForVolumeFromMouth, meniscusRingGeometry, surfaceDisc, wallBand, type VesselShape,
} from "./profiles";
import {
  contactShadowTexture, glassHighlightTexture, glassMaterial, labelTexture, solutionMaterial, TOKEN,
} from "./materials";
import { makeTickTexture } from "./ticks";

export interface VesselOptions {
  id: string;
  apparatusId: string;
  shape: VesselShape;
  label: string;
  formula?: string;
  hazard?: boolean;
  /** 试剂瓶标签的类别色带/类别字/浓度行（来自试剂数据，渲染层不猜） */
  categoryColor?: string;
  categoryLabel?: string;
  labelNote?: string;
  /** 试剂瓶贴标（无标签的器材为 false）。 */
  showLabel?: boolean;
  capacityMl: number;
  /** 刻度值（mL）：唯一事实源是 apparatus 卡 `graduations`，渲染层不得自行编造。 */
  graduations?: number[];
  /**
   * 器身材质（apparatus 卡 `physics.material`，单一事实源）。
   * 只影响**外观**：瓷皿不透明、玻璃透明；传热差异由求解侧按同一字段算，不在渲染层猜。
   */
  material?: string;
}

/** 瓷器（蒸发皿/结晶皿）：不透明乳白，不是玻璃。 */
const isPorcelain = (material?: string): boolean => material === "porcelain";

let shadowTexture: ReturnType<typeof contactShadowTexture> | null = null;
function sharedShadowTexture(): ReturnType<typeof contactShadowTexture> {
  if (!shadowTexture) shadowTexture = contactShadowTexture();
  return shadowTexture;
}

const WHITE = new Color("#ffffff");
/** 受热微亮的自发光色（表现层近似，非化学数值）。 */
const HOT = new Color(0.5, 0.16, 0.04);
/** 悬浮颗粒池大小：够把「乳浊」读出来，又不至于像撒了一把盐（单容器常驻，不随帧分配）。 */
const FLOC_COUNT = 150;

/** 晶体簇实例池大小：够读出「一簇晶体」，又留出液柱内的悬浮晶体段。 */
const CRYSTAL_COUNT = 64;
/** 晶体在杯底聚成几簇：真实结晶从有限的成核点长出，不是均匀撒一层。 */
const CRYSTAL_CLUSTERS = 3;
/**
 * 表现层粒度增益（016 二次返修，观感）：物理 d50 是真实晶粒中位径，一个像素级数字，
 * 直接当渲染尺寸时 ≤1 mm 的晶体在近景里读不出来（d50 不因此改变，账仍诚实）。
 * 04 §五允许表现层近似：把「读得出晶面」的尺寸下限抬到可见区间，上限仍封顶避免巨晶。
 * 这是**显示**尺寸，不进任何质量/收率/溶解度计算——纯函数读到的一直是物理 d50。
 */
const CRYSTAL_DISPLAY_GAIN = 2.0;
const CRYSTAL_DISPLAY_MIN_MM = 1.6;
const CRYSTAL_DISPLAY_MAX_MM = 6.5;

/** 晶习 → 单位晶体的长宽比（立方/针/片/柱/八面体/粉）。 */
const HABIT_SCALE: Record<string, [number, number, number]> = {
  cubic: [1, 1, 1],
  needle: [0.32, 2.4, 0.32],
  plate: [1.2, 0.16, 1.2],
  prismatic: [0.7, 1.7, 0.7],
  octahedral: [1, 1, 1],
  powder: [0.8, 0.8, 0.8],
};

function fract(x: number): number {
  return x - Math.floor(x);
}

/**
 * 掠射观测角的 cos（表现层口径，04 §五允许）：台面相机约 7° 俯视，视线几乎水平地扫过
 * 水平液面/液-液界面，与界面法线（竖直）夹角约 83°，cos≈0.12。
 * 这是「相机怎么看」的表现层常量，**不是**为任何物质写死的画法——所有液体对共用同一个
 * Schlick 近似，反射强度只由求解下发的正入射 Fresnel 反射率 R₀ 决定。
 */
const GRAZING_COS = 0.12;
function grazingReflectance(r0: number): number {
  const r = Math.max(0, Math.min(1, r0));
  return r + (1 - r) * Math.pow(1 - GRAZING_COS, 5);
}

interface LayerSlot {
  mesh: Mesh;
  material: MeshPhysicalMaterial;
  /** 法线朝下：保留 y < 上界 */
  topPlane: Plane;
  /** 法线朝上：保留 y > 下界 */
  bottomPlane: Plane;
  /** 本层的局部高度区间（mm），倾角变化时据此重算世界裁剪面 */
  y0: number;
  y1: number;
}

interface InterfaceSlot {
  ring: Mesh;
  emulsion: Mesh;
  key: string;
}

export class VesselObject {
  readonly id: string;
  readonly apparatusId: string;
  readonly shape: VesselShape;
  readonly root = new Group();
  /** 倾角组：支点在瓶口，倾倒时容器绕瓶口旋转（04 §七）。 */
  readonly tiltGroup = new Group();
  readonly model = new Group();
  readonly glass: Mesh;
  readonly liquid: Mesh;
  readonly cap: Mesh;
  /** 液面亮环：7° 俯视下液面几乎侧视，靠一圈高光才看得出「有水」。 */
  readonly surfaceRing: Mesh | null;
  readonly capGroup = new Group();
  readonly selectionRing: Mesh;
  /** 光环的实心细环边（与 selectionRing 同心、在外沿；0.25 的软环要有边才读得出） */
  readonly selectionRingCore: Mesh;
  /** 未溶固体堆（休止角锥）：在杯底按真实堆积形态显示，不是平铺一层。 */
  private readonly heap: Mesh;
  /** 沉降层（014）：沉淀沉到杯底的饼状薄层，厚度由「固相体积 / 截面积」给。 */
  private readonly sediment: Mesh;
  /**
   * 宽口浅盆（冰浴盆、蒸发皿）里的固体层：按**内腔形状**铺成截锥，而不是休止角锥。
   * 锥是「粉倒在平面上」的形态；盆底只有几毫米宽，用锥会把固体从盆底挤出去，
   * 看起来像盆里浮着一顶白帽子（首版冰浴就是这样）。
   */
  private bed: Mesh | null = null;
  /** 上一次铺层的形状键，避免每帧重建几何 */
  private bedKey = "";
  /**
   * 长出来的晶体（016）：按晶习渲染的一簇晶体，不是休止角粉末锥。
   * 用 InstancedMesh 固定池：晶体数量随质量增长，但每帧不分配对象。
   */
  private readonly crystal: InstancedMesh;
  /**
   * 沉降晶体的质心（容器局部坐标 mm）：放大镜要「对着有晶体的地方」看。
   * 这是**派生量**——由本帧画出的晶粒位置平均得到，不参与任何质量账；
   * 没有它，放大镜只能死盯皿心，拍到的是空皿底（真实人也会把镜片移到有晶体的位置）。
   */
  readonly crystalCentroid = new Vector3();
  /** 连片凝固块（016 补章）：晶体搭成骨架把母液锁住时，整杯成一团乳白胶体。 */
  private readonly solidBlock: Mesh;
  private crystalHabit: string | null = null;
  /**
   * 悬浮颗粒云（014）：浑浊不是「一杯均匀的白汤」——真实悬浊液里看得见细颗粒在动。
   * 固定池 + 逐帧积分，不每帧分配；位置在单位圆柱里，靠 scale 贴到当前液柱。
   */
  private readonly floc: Points;
  private readonly flocPos: Float32Array;
  private readonly flocSeed: Float32Array;
  private readonly flocMat: PointsMaterial;
  private flocLast = 0;
  /** 当前相的 Stokes 终端速度 mm/s（求解侧给；0 = 不猜，颗粒静止悬着）。 */
  private flocStokes = 0;
  private readonly liquidMaterial: MeshPhysicalMaterial;
  private readonly capMaterial: MeshPhysicalMaterial;
  /** 内腔几何共用一份：分层时每层一个 mesh，但裁剪面在材质上，几何不必重建。 */
  private readonly cavityGeo: BufferGeometry;
  /**
   * 分层液体槽（018）：visual.layers 每出现一层就惰性建一个 mesh + 上下裁剪面。
   * 单层/无色体系走原来的 liquid mesh，槽全部隐藏——老行为零改动。
   */
  private readonly layerSlots: LayerSlot[] = [];
  /** 界面环 + 乳化带槽（018）：层间 n-1 个界面，强度全部从物性派生。 */
  private readonly interfaceSlots: InterfaceSlot[] = [];
  /** 界面组：与液面盘同口径抵消倾角，保持界面世界水平。 */
  private readonly interfaceGroup = new Group();
  // 法线朝下：three 保留 dot(n, p) + constant >= 0 的一侧，故 n=(0,-1,0) + constant=level 即「保留液面以下」
  private readonly clipPlane = new Plane(new Vector3(0, -1, 0), 0);
  private level_mm: number;
  private tilt_deg = 0;
  /** 物理倒伏角（与玩家倾角分开：一个绕瓶口，一个绕瓶身中心） */
  private fall_deg = 0;
  private inverted = false;
  private visual: VisualState | null = null;
  private readonly halfWidth: number;
  private readonly lipRadius: number;
  private readonly heightMm: number;
  private readonly shadow: Mesh;
  /** 复用点，避免 updateSurface 每帧分配。 */
  private readonly axisPoint = new Vector3();
  private readonly tmpColor = new Color();
  private readonly tmpColloidColor = new Color();

  constructor(private readonly opts: VesselOptions) {
    this.id = opts.id;
    this.apparatusId = opts.apparatusId;
    this.shape = opts.shape;
    this.halfWidth = opts.shape.width_mm / 2;
    this.heightMm = opts.shape.height_mm;
    this.lipRadius = opts.shape.mouthRadius_mm;

    this.root.name = `vessel:${opts.id}`;
    this.root.userData.pickId = opts.id;
    this.root.add(this.tiltGroup);
    // 支点：瓶口（+x 侧）；容器绕瓶口倾倒，不是绕几何中心
    this.tiltGroup.position.set(this.lipRadius, this.heightMm, 0);
    this.tiltGroup.add(this.model);
    this.model.position.set(-this.lipRadius, -this.heightMm, 0);
    this.model.add(this.buildDecor());

    this.glass = new Mesh(
      buildGlass(opts.shape),
      isPorcelain(opts.material) ? porcelainMaterial() : glassMaterial(),
    );
    this.glass.castShadow = true;
    this.glass.receiveShadow = true;
    this.glass.userData.pickId = opts.id;
    this.model.add(this.glass);

    // 杯口不再叠一圈 torus：旋转体轮廓本身已有外翻口沿，再叠一圈在 7° 俯视下
    // 变成一圈「黑色胶圈」。倾斜倒液的壶嘴形状由轮廓的 ±0.7 mm 外翻表达。
    if (opts.apparatusId === "graduated_cylinder_100ml") {
      const base = new Mesh(cylinderBase(60, 8), glassMaterial({ tint: "#e9f1ef" }));
      base.castShadow = true;
      base.userData.pickId = opts.id;
      this.model.add(base);
    }
    // 集气瓶的卷边：倒扣后瓶口朝下，这圈口沿就是「哪头是开口」的唯一几何线索
    if (opts.apparatusId === "gas_jar_250ml") {
      const rim = new Mesh(
        new TorusGeometry(opts.shape.mouthRadius_mm + 0.2, 0.9, 8, 64).rotateX(Math.PI / 2),
        glassMaterial({ tint: "#eef7f5", thickness: 1.4 }),
      );
      rim.position.y = opts.shape.height_mm;
      rim.userData.pickId = opts.id;
      this.model.add(rim);
    }

    // 液体：内腔整体（静态几何），世界水平面裁剪——体积变化只改裁剪面，不重建几何
    this.cavityGeo = cavityGeometry(opts.shape);
    this.liquidMaterial = solutionMaterial(new Color("#e8eef0"), {});
    this.liquidMaterial.clippingPlanes = [this.clipPlane];
    this.liquidMaterial.clipShadows = true;
    this.liquid = new Mesh(this.cavityGeo, this.liquidMaterial);
    this.liquid.renderOrder = 2;
    this.liquid.visible = false;
    this.liquid.userData.pickId = opts.id;
    this.model.add(this.liquid);

    // 分层界面组（018）：与液面盘同口径抵消倾角，保持界面世界水平；惰性填槽，单层时为空。
    this.interfaceGroup.rotation.order = "ZYX";
    this.model.add(this.interfaceGroup);

    // 液面盘：抵消倾角、世界水平；边缘弯月面上翘
    this.capGroup.rotation.order = "ZYX";
    this.model.add(this.capGroup);
    this.capMaterial = solutionMaterial(new Color("#e8eef0"), {});
    this.capMaterial.transmission = 0;
    this.capMaterial.roughness = 0.08;
    this.capMaterial.thickness = 1;
    this.capMaterial.clippingPlanes = [];
    this.cap = new Mesh(surfaceDisc(opts.shape, opts.shape.mouthRadius_mm), this.capMaterial);
    this.cap.renderOrder = 3;
    this.cap.visible = false;
    this.capGroup.add(this.cap);

    if (opts.shape.kind === "lathe") {
      const ringMat = new MeshStandardMaterial({
        color: new Color("#ffffff"), roughness: 0.05, metalness: 0,
        transparent: true, opacity: 0.6, depthWrite: false, side: DoubleSide,
      });
      this.surfaceRing = new Mesh(
        new TorusGeometry(opts.shape.mouthRadius_mm - 0.25, 0.5, 6, 96).rotateX(Math.PI / 2),
        ringMat,
      );
      // 与液面盘共面会 z-fighting（表现为液面上一条抖动的白弧）；抬高 0.25 mm 贴住弯月面
      this.surfaceRing.position.y = 0.25;
      this.surfaceRing.renderOrder = 4;
      this.surfaceRing.visible = false;
      this.capGroup.add(this.surfaceRing);
    } else {
      this.surfaceRing = null;
    }

    // 接触阴影（blob shadow）：贴台面，随容器移动；离台面抬高时变淡
    this.shadow = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({
      map: sharedShadowTexture(), transparent: true, opacity: 0.22,
      depthWrite: false, color: new Color("#2a2418"),
    }));
    this.shadow.rotation.x = -Math.PI / 2;
    this.shadow.renderOrder = 1;

    // 选中光环（04 §七：半径 = 底宽 × 0.6 = 1.2 × 半宽，环带宽 0.12 × 半宽，透明度 0.25）
    const ringR = this.halfWidth * 1.2;
    // 环带要有实体宽度：0.06 × R 在默认视口下只剩 1 px，等于没画
    const ringGeo = new RingGeometry(ringR * 0.84, ringR * 1.10, 72);
    this.selectionRing = new Mesh(ringGeo, new MeshBasicMaterial({
      // 0.25 的透明度按 04 §七 保持不变（states.mjs 逐值断言），可辨性靠**颜色与宽度**：
      // 墨绿 accentStrong 压 25% 后对浅台面仍有可见暗度（≈1.55:1 的柔和暗环），
      // 再叠一圈 0.55 的实心细环做出「环的边」，玩家才读得出「这是接地光环」。
      color: new Color(DERIVED.accentStrong), transparent: true, opacity: 0, depthWrite: false,
      toneMapped: false,
    }));
    this.selectionRing.rotation.x = -Math.PI / 2;
    this.selectionRing.renderOrder = 4;
    this.selectionRingCore = new Mesh(
      new RingGeometry(ringR * 1.0, ringR * 1.07, 72),
      new MeshBasicMaterial({
        color: new Color(DERIVED.accentStrong), transparent: true, opacity: 0, depthWrite: false,
        toneMapped: false,
      }),
    );
    this.selectionRingCore.rotation.x = -Math.PI / 2;
    this.selectionRingCore.renderOrder = 5;

    this.heap = new Mesh(
      new ConeGeometry(1, 1, 40, 1, false),
      new MeshStandardMaterial({
        color: new Color("#f2f1ea"),
        roughness: 0.94,
        // 同晶体：投料粉末也泡在母液里，纯不透明会被整杯液体盖住（杯底「什么都没有」）。
        // 走 transparent 队列 + renderOrder 3（在沉降层/晶体之下、液体之上）。
        transparent: true,
        opacity: 1,
      }),
    );
    this.heap.renderOrder = 3;
    this.heap.visible = false;
    this.heap.castShadow = true;
    this.heap.receiveShadow = true;
    this.heap.userData.pickId = opts.id;
    this.model.add(this.heap);

    this.crystal = new InstancedMesh(
      new BoxGeometry(1, 1, 1),
      new MeshStandardMaterial({
        color: new Color("#ffffff"),
        roughness: 0.22,
        metalness: 0.02,
        // 晶体长在杯底、泡在母液里。液体走 transparent 队列，纯不透明晶体会被整杯液体
        // 整片盖住——杯底什么都不剩。走 transparent 队列 + renderOrder 4（在液体之后绘制），
        // 与 014 沉降层同一手法（04 §五「沉降层不得被液体遮挡」）。
        // opacity 保持 1：晶体本身不透明，靠队列顺序拿到「液体之后」的绘制权，
        // 内部实例之间仍由 depthTest/depthWrite 正确互相遮挡。
        transparent: true,
        opacity: 1,
      }),
      CRYSTAL_COUNT,
    );
    this.crystal.instanceMatrix.setUsage(DynamicDrawUsage);
    this.crystal.renderOrder = 4;
    this.crystal.visible = false;
    this.crystal.castShadow = true;
    this.crystal.receiveShadow = true;
    this.crystal.userData.pickId = opts.id;
    this.model.add(this.crystal);

    // 连片凝固块：杯底向上长的乳白胶体，晶体骨架嵌在其中（`gelled=true` 才出现）。
    // 走 transparent + renderOrder 3（在晶体 4 之下）：先铺一层「锁住母液的骨架」，
    // 再把晶粒画在它上面——读起来是「一杯连成块的晶体」，不是「杯底一堆沙」。
    this.solidBlock = new Mesh(
      new CylinderGeometry(1, 1, 1, 40, 1, false).translate(0, 0.5, 0),
      new MeshStandardMaterial({
        color: new Color("#f7f6f2"),
        roughness: 0.86,
        transparent: true,
        opacity: 0.62,
        depthWrite: false,
      }),
    );
    this.solidBlock.renderOrder = 3;
    this.solidBlock.visible = false;
    this.solidBlock.receiveShadow = true;
    this.solidBlock.userData.pickId = opts.id;
    this.model.add(this.solidBlock);

    // 沉降层：底面贴在杯底，向上长高；与「未溶固体堆」形状不同（沉淀是平的饼，不是休止角锥）
    this.sediment = new Mesh(
      new CylinderGeometry(1, 1, 1, 44, 1, false).translate(0, 0.5, 0),
      new MeshStandardMaterial({ color: new Color("#f2f1ea"), roughness: 0.96 }),
    );
    this.sediment.visible = false;
    this.sediment.receiveShadow = true;
    this.sediment.castShadow = false;
    // 层在液体里面：液体是透明体色（现不用 transmission，opacity 按吸光度），开后绘制+关深度测试，
    // 否则「看得见的沉降层」会被液体前表面整片遮住，只剩一句「已沉降」的读数。
    this.sediment.renderOrder = 4;
    (this.sediment.material as MeshStandardMaterial).depthTest = false;
    this.sediment.userData.pickId = opts.id;
    this.model.add(this.sediment);

    this.level_mm = opts.shape.baseThickness_mm;

    /* ---------- 悬浮颗粒云（014 浑浊表现） ---------- */
    // 固定种子：黄金截图必须逐帧可复现，不能每次刷新换一套颗粒位置。
    const seed = new Float32Array(FLOC_COUNT * 4);
    let rng = 0x9e3779b9;
    const rnd = (): number => { rng = (rng * 1664525 + 1013904223) >>> 0; return rng / 4294967296; };
    for (let i = 0; i < FLOC_COUNT; i++) {
      const r = Math.sqrt(rnd()) * 0.86;
      const th = rnd() * Math.PI * 2;
      seed[i * 4] = Math.cos(th) * r;
      seed[i * 4 + 1] = Math.sin(th) * r;
      seed[i * 4 + 2] = rnd();
      seed[i * 4 + 3] = 0.55 + rnd() * 0.9; // 个体沉降速度差异：絮体大小不同，落得不一样快
    }
    this.flocSeed = seed;
    this.flocPos = new Float32Array(FLOC_COUNT * 3);
    for (let i = 0; i < FLOC_COUNT; i++) {
      this.flocPos[i * 3] = seed[i * 4]!;
      this.flocPos[i * 3 + 1] = seed[i * 4 + 2]!;
      this.flocPos[i * 3 + 2] = seed[i * 4 + 1]!;
    }
    const flocGeo = new BufferGeometry();
    flocGeo.setAttribute("position", new BufferAttribute(this.flocPos, 3));
    this.flocMat = new PointsMaterial({
      size: 1.0, sizeAttenuation: true, transparent: true, opacity: 0.5,
      depthWrite: false, depthTest: false, color: new Color("#ffffff"),
    });
    this.floc = new Points(flocGeo, this.flocMat);
    this.floc.renderOrder = 5;
    this.floc.frustumCulled = false;
    this.floc.visible = false;
    this.floc.userData.pickId = opts.id;
    this.model.add(this.floc);
  }

  /**
   * 悬浮颗粒云的参数同步（纯表现层）。
   *
   * 数量、透明度跟浑浊度走；下沉速度用求解侧给的 Stokes 终端速度（`precipitate.stokes_mm_s`），
   * 落到底就回到顶部——由沉降覆盖率（`dimmedBySettling` 已经把浑浊度压低）负责「越沉越少」。
   * 不给速度就不动（不猜动力学）：颗粒静止悬着，仍能看出「杯里有东西」。
   */
  private updateFloc(turbidity: number, volumeMl: number, stokesMmS: number): void {
    const on = turbidity > 0.06 && volumeMl > 0.4;
    this.floc.visible = on;
    this.flocStokes = stokesMmS;
    if (!on) { this.flocLast = 0; return; }
    const levelH = Math.max(0.6, this.level_mm - this.shape.baseThickness_mm);
    const r = Math.max(1.5, this.levelRadius() * 0.84);
    this.floc.scale.set(r, levelH, r);
    this.floc.position.y = this.shape.baseThickness_mm + 0.2;
    const n = Math.max(24, Math.round(FLOC_COUNT * (0.3 + 0.7 * turbidity)));
    this.floc.geometry.setDrawRange(0, n);
    const cc = this.visual?.colloid?.color;
    if (cc) this.flocMat.color.setRGB(cc[0] / 255, cc[1] / 255, cc[2] / 255, SRGBColorSpace).multiplyScalar(0.86);
    this.flocMat.opacity = 0.22 + 0.42 * turbidity;
  }

  /**
   * 悬浮颗粒的逐帧推进。**必须每帧调**，不能挂在 `applyState` 上——
   * 场景层只在签名变化时调 `applyState`（省重算），挂在里面就会「有状态变化才动一下」，
   * 看上去像颗粒被冻住。这里只碰 position 的 y，150 点、零分配。
   */
  tickFloc(nowS: number): void {
    if (!this.floc.visible) return;
    const levelH = Math.max(0.6, this.level_mm - this.shape.baseThickness_mm);
    const now = nowS;
    const dt = this.flocLast > 0 ? Math.min(0.12, Math.max(0, now - this.flocLast)) : 0;
    this.flocLast = now;
    const step = dt > 0 && this.flocStokes > 0 ? (this.flocStokes * dt) / levelH : 0;
    if (step <= 0) return;
    const pos = this.flocPos;
    const seed = this.flocSeed;
    for (let i = 0; i < FLOC_COUNT; i++) {
      let y = pos[i * 3 + 1]! - step * seed[i * 4 + 3]!;
      if (y < 0) y += 1;
      pos[i * 3 + 1] = y;
    }
    (this.floc.geometry.getAttribute("position") as BufferAttribute).needsUpdate = true;
  }

  /** 杯底未溶固体：半径/高度 mm 由 solidHeap（休止角）给出，颜色来自物质卡。 */
  /**
   * 晶体簇（016）：按晶习与粒度渲染长出来的晶体。
   *
   * 与「粉末锥」的区别不是装饰：晶体有晶面、有取向、沿杯底成簇生长；
   * 粒度取固相上的 d50（由生长模型给出），不是投料粉末的 d32。
   * 数量随质量增长但封顶，避免一颗大晶体被画成 100 颗小的。
   */
  setCrystals(
    massG: number, d50Mm: number, color: string, habit: string,
    form?: { suspendedG: number; settledG: number; gelled: boolean; fillFrontFrac: number },
  ): void {
    const on = massG > 0.004;
    this.crystal.visible = on;
    if (!on) {
      this.solidBlock.visible = false;
      return;
    }
    this.ensureCrystalGeometry(habit);
    const mat = this.crystal.material as MeshStandardMaterial;
    // 晶体是**反射色**、溶液是**透射色**（04 §10.1 第 31 条）：同一套颜色链，亮度不同。
    // 晶体在母液里仍应比母液亮——晶面把环境光镜面反射回来，而溶液只是吸收入射光。
    // 故色相严格取固相卡，明度向白抬一档，并给一点自发光模拟内部全反射。
    mat.color.set(color).lerp(WHITE, 0.24);
    mat.envMapIntensity = 1.3;
    // 自发光取**卡色本身**（不取白化后的颜色）：晶体内部全反射把光送回眼睛，
    // 提亮的同时保住饱和度——白化过的颜色会读成「灰色石头」，而胆矾是「亮蓝晶体」。
    //
    // 强度必须随晶体**明度**反过来走：自发光对深色晶体是「透亮」，对无色晶体是「抹平」。
    // 明矾（#f0f4f7，相对亮度 0.94）若也加 0.62 的自发光，八个面亮度全被拉到接近 1，
    // 放大镜下就只剩一团白——而晶面观察靠的正是**面与面的明暗差**（同一光源不同法线）。
    const base = new Color(color);
    const lumIn = 0.2126 * base.r + 0.7152 * base.g + 0.0722 * base.b;
    mat.emissive.copy(base).multiplyScalar(0.62 * Math.max(0, 1 - lumIn * 1.15));
    // 0.92 的不透明度买的是「浸没感」：晶体画在液体之后，剩下 8% 的液体色混进来，
    // 读起来是「泡在母液里的晶体」而不是「贴在杯前的贴纸」。depthWrite 保持 true，
    // 实例之间仍按真实前后互相遮挡。
    mat.opacity = 0.92;
    mat.depthWrite = true;

    // 铺开半径 = **该高度处的内腔半径**，不是「宽/2−3」：表面皿是平碟，皿底 2 mm 高处
    // 内半径只有十几毫米，按外形宽度摊开会把晶体撒到碟壁上（读起来像撒了一台面）。
    // 烧杯这类直壁容器两者几乎相同，所以这一改只对浅碟起作用。
    const baseR = Math.max(2, innerRadiusAt(this.shape, this.shape.baseThickness_mm + 0.5) - 1);
    // 表现层粒度补偿：物理 d50（真实中位粒径）原样进账，这里只把「画出来的晶面」抬到可见区间。
    // 1 mm 以下的晶粒在近景里是像素噪点，读不出「长出了晶体」——04 §五允许的表现层近似。
    // 补偿是**有界**的：下限保证可见，上限避免「把细晶画成鸡蛋」；纯函数读到的 d50 未变。
    const size = Math.max(CRYSTAL_DISPLAY_MIN_MM,
      Math.min(CRYSTAL_DISPLAY_MAX_MM, d50Mm * CRYSTAL_DISPLAY_GAIN));
    // 质量 → 实例数：一颗实例代表「一小堆晶体」，不是一颗真晶体。
    const count = Math.max(6, Math.min(CRYSTAL_COUNT, Math.round(6 + massG * 3.4)));
    // 悬浮/沉降的**比例由物理给**（`solidForm.settle`）：细晶悬着、粗晶沉底，
    // 不再用一个常数 0.45 假装「总有一部分在飘」。没有物理出口时（旧调用）退回全沉底。
    const gelled = form?.gelled === true;
    const susFrac = form && massG > 1e-9
      ? Math.max(0, Math.min(1, form.suspendedG / massG)) : 0;
    const suspendedCount = gelled ? 0
      : Math.min(Math.floor(count * susFrac), Math.max(0, CRYSTAL_COUNT - 6));
    const bottomCount = count - suspendedCount;
    // 液柱高度（applyState 先于本方法调用，level_mm 已是本帧的真值）；悬浮晶体只散布在液面以下。
    const liquidTop = Math.max(this.shape.baseThickness_mm + 0.5, this.level_mm - 0.5);
    const liquidH = Math.max(0.5, liquidTop - this.shape.baseThickness_mm);
    const suspendR = Math.max(2, this.levelRadius() * 0.82);
    const ratio = HABIT_SCALE[habit] ?? HABIT_SCALE.powder!;
    const [sx, sy, sz] = ratio;
    const dummy = new Object3D();
    const cSum = new Vector3();
    let cCount = 0;
    for (let i = 0; i < CRYSTAL_COUNT; i += 1) {
      if (i >= count) {
        dummy.scale.set(0, 0, 0);
        dummy.position.set(0, -100, 0);
        dummy.updateMatrix();
        this.crystal.setMatrixAt(i, dummy.matrix);
        continue;
      }
      // 固定种子（无随机漂移）：同一质量与粒度每帧长得一样，黄金截图可复现
      const r1 = fract(Math.sin(i * 12.9898 + 4.1414) * 43758.5453);
      const r2 = fract(Math.sin(i * 78.233 + 1.7321) * 12543.1234);
      const r3 = fract(Math.sin(i * 39.425 + 2.7182) * 9871.2345);
      const s = size * (0.9 + 0.6 * r3);
      if (gelled) {
        // ── 连片凝固：晶粒从杯底一直嵌到凝固前沿（由下往上）───────────────
        // 前沿高度由物理层的 φ 推（`fillFrontFrac`）：刚锁住时半杯，继续结晶向上长满。
        const a = r1 * Math.PI * 2;
        const rad = suspendR * Math.sqrt(r2);
        const front = Math.max(0.15, Math.min(1, form?.fillFrontFrac ?? 1));
        const y = this.shape.baseThickness_mm + liquidH * front * (0.05 + 0.9 * r3);
        dummy.position.set(Math.cos(a) * rad, y, Math.sin(a) * rad);
        cSum.x += dummy.position.x; cSum.y += dummy.position.y; cSum.z += dummy.position.z;
        cCount += 1;
        dummy.rotation.set(r2 * 1.4, a, r1 * 1.4);
        dummy.scale.set(s * sx, s * sy, s * sz);
        dummy.updateMatrix();
        this.crystal.setMatrixAt(i, dummy.matrix);
        continue;
      }
      if (i >= bottomCount) {
        // ── 悬浮段：在液柱内散布，读起来是「整杯都在结晶」────────────────
        // 数量严格随 massG 增长（suspendedCount 由 count 派生，count 由 massG 派生），
        // 过冷态 massG=0 → on=false → 整个 InstancedMesh 不可见，反证链不变。
        const a = r1 * Math.PI * 2;
        const rad = suspendR * Math.sqrt(r2);
        const y = this.shape.baseThickness_mm + liquidH * (0.12 + 0.8 * r3);
        dummy.position.set(Math.cos(a) * rad, y, Math.sin(a) * rad);
        dummy.rotation.set(r2 * 1.2, a, r1 * 1.2);
        // 悬浮晶粒略小（还没长到沉底大晶体的尺寸），但仍受显示下限约束
        const ss = s * 0.82;
        dummy.scale.set(ss * sx, ss * sy, ss * sz);
        dummy.updateMatrix();
        this.crystal.setMatrixAt(i, dummy.matrix);
        continue;
      }
      // ── 杯底簇段 ────────────────────────────────────────────────────────
      // 成簇：先取一个成核点（3 簇沿杯底错开），再在簇内半径内散布。
      // 均匀撒满杯底看起来像「一层沙子」，真实结晶是几个明显的晶簇。
      const cl = i % CRYSTAL_CLUSTERS;
      const cr = fract(Math.sin(cl * 91.7 + 0.37) * 2341.77);
      const ca = cr * Math.PI * 2 + 0.9;
      const cRad = baseR * (0.3 + 0.3 * fract(Math.sin(cl * 17.3 + 5.1) * 8417.3));
      const cx = Math.cos(ca) * cRad;
      const cz = Math.sin(ca) * cRad;
      // 簇的铺开会随质量变化：12 g 是杯底三个小丘，55 g（热冰）要摊满大半个杯底。
      const fill = Math.min(1, Math.max(0, massG) / 40);
      const spreadBase = baseR * (0.26 + 0.5 * fill);
      const spread = spreadBase * Math.sqrt(r1);
      const ang = r2 * Math.PI * 2;
      const px = cx + Math.cos(ang) * spread;
      const pz = cz + Math.sin(ang) * spread;
      const maxR = baseR * 0.9;
      const dist = Math.hypot(px, pz) || 1;
      const k = dist > maxR ? maxR / dist : 1;
      // 簇内成丘：靠近簇心的晶体被后长的晶体顶高，整簇读起来是「一丘晶体」而不是「平铺一层」。
      // 丘高由**固相体积摊在簇面积上**给出：1 g 晶体 ≈ 667 mm³（密度 1.5 g/cm³），
      // 12 g 摊成三簇约 4 mm，55 g 约 5 mm 但铺满杯底——与真实杯底那一层同量级。
      const bottomMass = massG * (bottomCount / Math.max(1, count));
      const pileMm = (Math.max(0, bottomMass) * 667) / (CRYSTAL_CLUSTERS * Math.PI * spreadBase * spreadBase);
      const mound = Math.min(16, pileMm) * (1 - spread / Math.max(1e-6, spreadBase));
      dummy.position.set(px * k, this.shape.baseThickness_mm + s * 0.5 + mound, pz * k);
      cSum.x += dummy.position.x; cSum.y += dummy.position.y; cSum.z += dummy.position.z;
      cCount += 1;
      // 向上为主（晶面朝上生长），只留少量倾倒
      dummy.rotation.set(r1 * 0.5 - 0.25, ang, r2 * 0.5 - 0.25);
      dummy.scale.set(s * sx, s * sy, s * sz);
      dummy.updateMatrix();
      this.crystal.setMatrixAt(i, dummy.matrix);
    }
    // 连片凝固块：从杯底长到前沿（由下往上）。晶粒 renderOrder 4 画在它（3）之上，
    // 读起来是「晶体骨架锁住母液」，而不是「杯底一层沙」。非凝胶态直接不画。
    if (gelled) {
      const front = Math.max(0.15, Math.min(1, form?.fillFrontFrac ?? 1));
      const r = this.levelRadius() * 0.95;
      this.solidBlock.visible = true;
      this.solidBlock.scale.set(r, Math.max(1, liquidH * front), r);
      this.solidBlock.position.set(0, this.shape.baseThickness_mm + 0.1, 0);
      const bm = this.solidBlock.material as MeshStandardMaterial;
      bm.color.set(color).lerp(WHITE, 0.62);
      bm.opacity = 0.52 + 0.22 * front;
    } else {
      this.solidBlock.visible = false;
    }
    // 质心：只统计「落底/嵌在凝固层里」的晶粒——悬浮那批本来就不该被对准（它们在动）
    if (cCount > 0) this.crystalCentroid.set(cSum.x / cCount, cSum.y / cCount, cSum.z / cCount);
    else this.crystalCentroid.set(0, this.shape.baseThickness_mm + 1, 0);
    this.crystal.instanceMatrix.needsUpdate = true;
  }

  /** 晶习 → 几何体（只有八面体换网格，其余靠拉伸表达）。 */
  private ensureCrystalGeometry(habit: string): void {
    if (this.crystalHabit === habit) return;
    this.crystalHabit = habit;
    const geo = habit === "octahedral"
      ? new OctahedronGeometry(0.62, 0)
      : new BoxGeometry(1, 1, 1);
    this.crystal.geometry.dispose();
    this.crystal.geometry = geo;
  }

  setSolids(radiusMm: number, heightMm: number, color: string): void {
    const on = radiusMm > 0.4 && heightMm > 0.2;
    this.heap.visible = on;
    if (this.bed) this.bed.visible = false;
    if (!on) return;
    const baseR = Math.max(2, this.shape.width_mm / 2 - 3);
    const r = Math.min(radiusMm, baseR);
    const h = heightMm * (r / Math.max(1e-6, radiusMm));
    this.heap.scale.set(r, h, r);
    this.heap.position.set(0, this.shape.baseThickness_mm + h / 2, 0);
    (this.heap.material as MeshStandardMaterial).color.set(color);
  }

  /**
   * 宽口浅盆的固体层：体积 → 液面高度 → 按内腔截面铺一层截锥。
   * 高度取 `levelForVolume`（与液体同一套积分），不做任何拍脑袋的百分比。
   */
  setSolidsBed(volumeMl: number, color: string): void {
    if (volumeMl <= 0.05) {
      if (this.bed) this.bed.visible = false;
      return;
    }
    const shape = this.shape;
    const level = levelForVolume(shape, volumeMl);
    const y0 = shape.baseThickness_mm;
    const h = Math.max(0.4, level - y0);
    const rTop = Math.max(1, innerRadiusAt(shape, level - 0.3));
    const rBottom = Math.max(1, innerRadiusAt(shape, y0 + 0.3));
    const key = `${h.toFixed(1)}|${rTop.toFixed(1)}|${rBottom.toFixed(1)}`;
    if (!this.bed) {
      this.bed = new Mesh(new CylinderGeometry(1, 1, 1, 48), new MeshStandardMaterial({
        color: new Color("#f2f1ea"), roughness: 0.94, transparent: true, opacity: 1,
      }));
      this.bed.renderOrder = 3;
      this.bed.castShadow = true;
      this.bed.receiveShadow = true;
      this.bed.userData.pickId = this.id;
      this.model.add(this.bed);
    }
    const bed = this.bed;
    bed.visible = true;
    if (key !== this.bedKey) {
      this.bedKey = key;
      bed.geometry.dispose();
      bed.geometry = new CylinderGeometry(rTop, rBottom, h, 48);
      bed.position.set(0, y0 + h / 2, 0);
    }
    (bed.material as MeshStandardMaterial).color.set(color);
  }

  /**
   * 沉降层：半径 mm + 厚度 mm + 固相色 + 覆盖率。
   *
   * 覆盖率 = 已沉降比例；不到 1 时这层「铺不满杯底」，用透明度表达，而不是假装已经很厚。
   * 最小厚度 1.5 mm：0.5 mmol AgCl 摊在 60 mm 直径上只有 0.005 mm——物理上确实那么薄，
   * 但完全按几何画就永远看不见（镜头约 0.4 mm/px）。视觉上给一个薄层下限（表现层近似，04 允许），
   * 颜色与「有没有」仍严格由求解结果决定。
   */
  setSediment(radiusMm: number, thicknessMm: number, color: string, coverage: number): void {
    // 覆盖率门槛 6 %：只沉降了一点点时，按几何画出来是杯底正中一个 1.5 mm 的小圆饼，
    // 看着像「液里悬着个东西」而不是「沉了一层」。这层少到看不出时，交给悬浮颗粒云表达。
    const on = radiusMm > 0.5 && thicknessMm > 0.002 && coverage > 0.06;
    this.sediment.visible = on;
    if (!on) return;
    const baseR = Math.max(2, this.shape.width_mm / 2 - 2.5);
    // 半径由调用方给（层随沉降量从中心向外铺开，√coverage 铺展）；这里只做杯底边界裁剪
    const r = Math.min(radiusMm, baseR);
    // 视觉下限 1.5 mm：0.5 mmol AgCl 的真厚度只有 0.005 mm、6.5 mmol BaSO₄ 约 0.12 mm，
    // 屏幕上不到一个像素。给一个薄层下限（04 §五 允许的表现层近似），
    // 「有没有、多厚（相对）、什么颜色」仍由固相体积与固相卡决定。
    const h = Math.max(1.5, Math.min(this.heightMm * 0.6, thicknessMm));
    this.sediment.scale.set(r, h, r);
    this.sediment.position.set(0, this.shape.baseThickness_mm + 0.05, 0);
    const mat = this.sediment.material as MeshStandardMaterial;
    mat.color.set(color).multiplyScalar(0.88);
    mat.opacity = Math.min(1, 0.2 + coverage * 0.8);
    mat.transparent = mat.opacity < 0.999;
  }

  private buildDecor(): Group {
    const g = new Group();
    const shape = this.shape;
    if (shape.kind === "lathe") {
      const marks = this.opts.graduations ?? [];
      // 刻度是器材卡的事实（唯一事实源）：卡上没有刻度就不画，不在渲染层编一套 10 档
      // （018 P2-1：锥形瓶卡缺 graduations 时兜底 10 档全挤在底部成黑团）。
      if (marks.length > 0) {
        // 刻度高度来自体积-高度积分：读数与真实液面必须一致（04 §三）
        const fracs = marks.map((m) => levelForVolume(shape, m) / shape.height_mm);
        const tex = makeTickTexture(this.apparatusId, shape.capacity_mL, marks, fracs);
        // 刻度要朝玩家（wallBand 的 a=0 朝 +x，正视图里只剩一条边——和贴标同一个毛病）：
        // 旋到 a=π/2 并水平翻转 uv，读数才是正的。
        tex.repeat.set(-1, 1);
        tex.offset.set(1, 0);
        // 贴在器壁上的曲面带（锥形瓶的壁是斜的，用等半径圆柱会套出一个方框）
        const geo = wallBand(shape, { offsetMm: 0.45, phiStart: Math.PI / 2 - 1.3, phiLength: 2.6 });
        const mat = new MeshBasicMaterial({
          map: tex, transparent: true, depthWrite: false, side: DoubleSide, opacity: 0.92,
        });
        const mesh = new Mesh(geo, mat);
        // 新几何自 0 起高（旧圆柱是居中于原点，需要抬 h/2）——这里不能再抬
        mesh.position.y = 0;
        mesh.renderOrder = 4;
        // 刻度带是「贴纸」不是玻璃：它薄薄一层贴在壁外，进轮廓 pass 会被描出
        // 两条竖边 + 上下两道横边，远看就是给瓶子套了个方框。layer 1 = 不描边。
        mesh.layers.set(1);
        g.add(mesh);
      }

      // 玻璃高光条（04 §4.1）：主光在右前上，器壁右前侧的一条柔光带。
      // 玻璃本体不透明度仍是 §4.1 的 0.17（口径不动），这层只补「反射」——
      // 没有它时 7° 俯视下器壁只有一层灰纱 + 一圈线稿，整件读起来像矢量插画。
      // 同样不进轮廓 pass（layer 1）：亮带进轮廓会被描成两道竖线，反而更假。
      // 瓷皿（蒸发皿/结晶皿）不上亮条：釉面高光由 clearcoat 给，亮条会把它画成玻璃。
      if (!isPorcelain(this.opts.material)) {
        const hl = new Mesh(glassHighlightBand(shape), new MeshBasicMaterial({
          map: glassHighlightTexture(), transparent: true, depthWrite: false, side: DoubleSide,
          opacity: 0.9,
        }));
        hl.renderOrder = 3;
        hl.layers.set(1);
        g.add(hl);
      }

      // 圆瓶的贴标：贴在柱面上的一段弧带（不是悬空的平面），随瓶身一起转
      if (this.opts.showLabel && this.apparatusId === "reagent_bottle") {
        const label = labelTexture(this.opts.label, this.opts.formula ?? "", this.opts.hazard ?? false, {
          categoryColor: this.opts.categoryColor,
          categoryLabel: this.opts.categoryLabel,
          note: this.opts.labelNote,
        });
        // 贴标旋到正对相机的一侧（a=π/2 朝 +z），并水平翻转 uv 免得字是镜像
        label.repeat.set(-1, 1);
        label.offset.set(1, 0);
        const band = wallBand(shape, {
          offsetMm: 0.55, phiStart: Math.PI / 2 - 0.58, phiLength: 1.16, topMm: 44,
        });
        band.translate(0, 22, 0);
        const tag = new Mesh(band, new MeshBasicMaterial({
          map: label, transparent: true, side: DoubleSide,
        }));
        tag.layers.set(1);
        tag.renderOrder = 4;
        g.add(tag);
      }
    }
    if (this.opts.showLabel && shape.kind === "box") {
      const tex = labelTexture(this.opts.label, this.opts.formula ?? "", this.opts.hazard ?? false, {
        categoryColor: this.opts.categoryColor,
        categoryLabel: this.opts.categoryLabel,
        note: this.opts.labelNote,
      });
      const front = new Mesh(new PlaneGeometry(36, 40), new MeshBasicMaterial({
        map: tex, transparent: true, side: DoubleSide,
      }));
      front.position.set(0, 46, shape.depth_mm / 2 + 0.2);
      g.add(front);
      const back = new Mesh(new PlaneGeometry(36, 40), new MeshBasicMaterial({
        map: tex, transparent: true, side: DoubleSide,
      }));
      back.position.set(0, 46, -shape.depth_mm / 2 - 0.2);
      back.rotation.y = Math.PI;
      g.add(back);
    }
    return g;
  }

  /**
   * 倒扣（集气瓶入水）：整个模型绕 z 转 180°，瓶口朝下。
   * 液面高度必须改从瓶口量——否则水会被画到「瓶底」（视觉上的顶端）那一小段。
   */
  setInverted(on: boolean): void {
    this.setFlipAngle(on ? Math.PI : 0);
  }

  /**
   * 连续翻转角（rad）：倒扣入水/提出水面的过渡用。
   * 液面从瓶口量还是从瓶底量，按「是否已翻过 90°」切换——
   * 90° 附近本来就看不出水面方向，切换点选在这里最不容易露馅。
   */
  setFlipAngle(rad: number): void {
    const inv = rad > Math.PI / 2;
    this.inverted = inv;
    this.root.rotation.z = rad;
    this.root.updateWorldMatrix(true, false);
    this.updateSurface();
  }

  isInverted(): boolean { return this.inverted; }

  /**
   * 位置：底座中心在 (x, baseY, z)，倾角绕瓶口。
   *
   * `fallDeg` 是**物理倒伏角**（与玩家倾倒分开）：它绕的是瓶身中心，不是瓶口。
   * 旋转枢轴在瓶口是倾倒（把嘴凑到杯口）需要的手感；但物理倒地若也绕瓶口转，
   * 60° 时瓶身会被整个甩到空中（底边离台面 50 mm），看起来像瓶子浮着。
   * 这里把 root 反向平移，使「绕瓶口转」在几何上等价于「绕瓶身中心转、底面贴地」：
   *   模型在 root 空间占 y∈[0,h]、x∈[−w/2,w/2]，枢轴 p=(mouthRadius, h)，
   *   重心 c=(0,h/2) 绕 p 转到 c'，则 root = C − c'，
   *   其中 C=(x, baseY + a|sinθ| + b|cosθ|) 是旋转后包围盒的中心。
   */
  setTransform(x: number, baseY: number, z: number, tiltDeg: number, fallDeg = 0): void {
    const tiltChanged = Math.abs(this.tilt_deg - tiltDeg) > 1e-3
      || Math.abs(this.fall_deg - fallDeg) > 1e-3;
    let rx = x;
    let ry = baseY;
    if (Math.abs(fallDeg) > 0.5) {
      const th = (-fallDeg * Math.PI) / 180;
      const a = this.halfWidth;
      const b = this.heightMm / 2;
      const px = this.lipRadius;
      const vx = -px;
      const vy = -b;
      const cos = Math.cos(th);
      const sin = Math.sin(th);
      const cxp = px + vx * cos - vy * sin;
      const cyp = this.heightMm + vx * sin + vy * cos;
      const cyBody = baseY + a * Math.abs(sin) + b * Math.abs(cos);
      rx = x - cxp;
      ry = cyBody - cyp;
    }
    this.root.position.set(rx, ry, z);
    this.tilt_deg = tiltDeg;
    this.fall_deg = fallDeg;
    // 视觉总角 = 玩家倾角 + 物理倒伏角；枢轴仍在瓶口，倒伏那部分的平移已由 root 抵消
    this.tiltGroup.rotation.z = (-(tiltDeg + fallDeg) * Math.PI) / 180;
    this.shadow.position.set(x, 0.4, z);
    const size = this.halfWidth * 2.8;
    this.shadow.scale.set(size, size * 0.86, 1);
    (this.shadow.material as MeshBasicMaterial).opacity = baseY > 8 ? 0.13 : 0.24;
    // 抬到 3 mm：0.9 mm 与台面顶面在正交深度缓冲里几乎同值，会被台面 z-fighting 吃掉
    this.selectionRing.position.set(x, 3, z);
    this.selectionRingCore.position.set(x, 3, z);
    // 倾角变化时液面盘与裁剪面必须重算：否则液面随容器一起倾斜，
    // 违反 04 §5.1「液面保持世界水平」。
    if (tiltChanged) {
      this.root.updateMatrixWorld(true);
      this.updateSurface();
    }
  }

  attachHelpers(sceneRoot: Group): void {
    sceneRoot.add(this.shadow);
    sceneRoot.add(this.selectionRing);
    sceneRoot.add(this.selectionRingCore);
  }

  detachHelpers(): void {
    this.shadow.removeFromParent();
    this.selectionRing.removeFromParent();
    this.selectionRingCore.removeFromParent();
  }

  setSelected(on: boolean, hover = false): void {
    // 悬停的「15% 填充 + 2 px 描边」由舞台的屏幕空间框表达；3D 光环只服务选中态，
    // 悬停时给 0.08 的一点点预热，避免两个环同时亮起来抢注意力。
    (this.selectionRing.material as MeshBasicMaterial).opacity = on ? 0.25 : hover ? 0.08 : 0;
    // 细环边跟着选中态走（悬停不给环：悬停由屏幕空间框表达，两个环同时亮会抢注意力）
    (this.selectionRingCore.material as MeshBasicMaterial).opacity = on ? 0.72 : 0;
  }

  /** 瓶口世界坐标（水流起点）。 */
  lipWorld(target = new Vector3()): Vector3 {
    return this.model.localToWorld(target.set(this.lipRadius * 0.9, this.heightMm - 1.2, 0));
  }

  /** 内腔当前液面半径（mm）。 */
  levelRadius(): number {
    return Math.max(2, innerRadiusAt(this.shape, this.level_mm));
  }

  get level(): number { return this.level_mm; }
  get tiltDeg(): number { return this.tilt_deg; }

  /** 惰性取第 i 层液体槽：每槽一份材质 + 上下两个世界裁剪面，几何共用 cavityGeo。 */
  private ensureLayerSlot(i: number): LayerSlot {
    while (this.layerSlots.length <= i) {
      const material = solutionMaterial(new Color("#e8eef0"), {});
      const topPlane = new Plane(new Vector3(0, -1, 0), 0);
      const bottomPlane = new Plane(new Vector3(0, 1, 0), 0);
      material.clippingPlanes = [topPlane, bottomPlane];
      material.clipShadows = true;
      const mesh = new Mesh(this.cavityGeo, material);
      mesh.renderOrder = 2;
      mesh.visible = false;
      mesh.userData.pickId = this.id;
      this.model.add(mesh);
      this.layerSlots.push({ mesh, material, topPlane, bottomPlane, y0: 0, y1: 0 });
    }
    return this.layerSlots[i]!;
  }

  /** 惰性取第 i 个界面槽：一圈弯月面高光环 + 一条乳化带。 */
  private ensureInterfaceSlot(i: number): InterfaceSlot {
    while (this.interfaceSlots.length <= i) {
      const ring = new Mesh(
        new RingGeometry(1, 1.1, 64),
        new MeshBasicMaterial({
          color: new Color("#ffffff"), transparent: true, opacity: 0.5,
          depthWrite: false, side: DoubleSide, toneMapped: false,
        }),
      );
      ring.renderOrder = 5;
      ring.visible = false;
      this.interfaceGroup.add(ring);
      // 乳化带：薄壁圆筒（无盖），厚度由 emulsion_mm 决定，静置后归零消失
      const emulsion = new Mesh(
        new CylinderGeometry(1, 1, 1, 48, 1, true),
        new MeshStandardMaterial({
          color: new Color("#eef1ec"), roughness: 0.9, transparent: true,
          opacity: 0.2, depthWrite: false, side: DoubleSide,
        }),
      );
      emulsion.renderOrder = 4;
      emulsion.visible = false;
      this.interfaceGroup.add(emulsion);
      this.interfaceSlots.push({ ring, emulsion, key: "" });
    }
    return this.interfaceSlots[i]!;
  }

  /**
   * 应用液-液分层（018）：`layers` 为 [上→下]（轻相在上），从杯底往上累加体积
   * 反解每层高度区间（体积→高度仍走器型截面积积分，不写死百分比）。
   *
   * 界面可见性全部由物理派生，无物质特判：
   *   - 高光环强度 = Schlick 掠射 Fresnel(正入射 R₀)，R₀ 由两相折射率差算出；
   *   - 环带宽度/上翘幅度 = 毛细长度 √(γ/Δρg) 的表现层映射；
   *   - 乳化带厚度 = 求解侧 Stokes/Hinze 链派生的 emulsion_mm，静置后衰减。
   */
  private applyLayers(visual: VisualState, volumeMl: number): void {
    const layers = visual.layers;
    const n = layers.length;
    const shape = this.shape;
    const base = shape.baseThickness_mm;

    // 从底往上累加：layers[n-1] 是最底层。fraction 是体积分数，先归一化防脏数据。
    const fSum = layers.reduce((a, l) => a + Math.max(0, l.fraction), 0) || 1;
    const spans: Array<{ y0: number; y1: number }> = new Array(n);
    let cum = 0;
    let yPrev = base;
    for (let k = n - 1; k >= 0; k--) {
      cum += (Math.max(0, layers[k]!.fraction) / fSum) * volumeMl;
      let yTop = levelForVolume(shape, cum);
      if (k === 0) yTop = this.level_mm;       // 最上层锚定真液面，消除积分累积误差
      if (yTop < yPrev) yTop = yPrev;          // 保证单调，绝不出现倒挂层
      spans[k] = { y0: yPrev, y1: yTop };
      yPrev = yTop;
    }

    this.root.updateWorldMatrix(true, false);
    for (let i = 0; i < n; i++) {
      const slot = this.ensureLayerSlot(i);
      const { mesh, material, topPlane, bottomPlane } = slot;
      mesh.visible = true;
      slot.y0 = spans[i]!.y0;
      slot.y1 = spans[i]!.y1;
      const col = layers[i]!.color;
      const c = new Color().setRGB(col[0] / 255, col[1] / 255, col[2] / 255, SRGBColorSpace);
      material.color.copy(c);
      material.attenuationColor.copy(c);
      // 无色相（alpha≈0.12）：只给极低可见度（靠液面反射与器壁透视读出「有液体」），
      // 不成色块；有色相按 alpha 给透光。不为无色物质造色（04 §5.3）。
      const alpha = Math.max(0, Math.min(1, col[3]));
      material.opacity = Math.max(0.08, Math.min(0.92, 0.08 + alpha * 0.84));
      material.roughness = 0.06;
      material.emissive.setRGB(0, 0, 0);
      // 世界水平裁剪面：上下界各自转到世界 y（法线定义见 LayerSlot）
      const pTop = this.axisPoint.set(0, slot.y1, 0);
      this.model.localToWorld(pTop);
      const pBot = this.axisPoint.set(0, slot.y0, 0);
      this.model.localToWorld(pBot);
      topPlane.constant = pTop.y;
      bottomPlane.constant = -pBot.y;
    }
    for (let i = n; i < this.layerSlots.length; i++) this.layerSlots[i]!.mesh.visible = false;

    // 界面：层间 n-1 个，位于 spans[i].y0（=上层底 =下层顶）。
    const emulsionMm = Math.max(0, visual.emulsion_mm);
    for (let i = 0; i < n - 1; i++) {
      const slot = this.ensureInterfaceSlot(i);
      // solver 把界面物理挂在**下层**（immiscible.py separate_phases：描述该层与上方相邻层的界面）。
      // 界面 i 位于 layers[i]（上）与 layers[i+1]（下）之间，故从下层读 R₀ 与毛细长度。
      const lower = layers[i + 1]!;
      const y = spans[i]!.y0;
      const r = Math.max(1, innerRadiusAt(shape, y) - 0.5);

      // 1) Fresnel 掠射反射：正入射 R₀ → 掠射观测角反射率（Schlick），任何液体对通用。
      const r0 = lower.fresnel_reflectance ?? 0;
      const graze = grazingReflectance(r0);
      slot.ring.visible = graze > 0.008;
      const ringMat = slot.ring.material as MeshBasicMaterial;
      ringMat.opacity = Math.max(0.1, Math.min(0.8, graze));

      // 2) 弯月面上翘几何：宽度/幅度由毛细长度 √(γ/Δρg) 派生（表现层封顶）。
      const capMm = Math.max(0, lower.capillary_length_mm ?? 0);
      const band = Math.max(0.5, Math.min(4, capMm * 0.6));
      const lift = Math.max(0.15, Math.min(2.5, capMm * 0.35));
      const key = `${r.toFixed(1)}|${band.toFixed(1)}|${lift.toFixed(1)}`;
      if (slot.key !== key) {
        slot.key = key;
        slot.ring.geometry.dispose();
        slot.ring.geometry = meniscusRingGeometry(r, band, lift);
      }
      slot.ring.position.y = y;

      // 3) 乳化带：厚度 = 搅拌功率派生的 emulsion_mm；静置后求解侧按 Stokes 衰减到 0。
      slot.emulsion.visible = emulsionMm > 0.15;
      if (slot.emulsion.visible) {
        const h = Math.max(0.4, Math.min(this.heightMm * 0.5, emulsionMm));
        slot.emulsion.scale.set(r, h, r);
        slot.emulsion.position.y = y - h / 2;
        const em = slot.emulsion.material as MeshStandardMaterial;
        em.opacity = Math.max(0.08, Math.min(0.5, 0.12 + Math.min(1, emulsionMm / 12) * 0.4));
      }
    }
    for (let i = n - 1; i < this.interfaceSlots.length; i++) {
      this.interfaceSlots[i]!.ring.visible = false;
      this.interfaceSlots[i]!.emulsion.visible = false;
    }
    this.interfaceGroup.rotation.z = (this.tilt_deg * Math.PI) / 180;
  }

  /** 隐藏所有分层槽（回到单层/无色体系时调用）。 */
  private hideLayers(): void {
    for (const s of this.layerSlots) s.mesh.visible = false;
    for (const s of this.interfaceSlots) { s.ring.visible = false; s.emulsion.visible = false; }
  }

  /**
   * 应用状态：体积（操作产生）、求解派生的视觉状态、温度。
   * 无求解指令时液体透明无色——不虚构颜色（诚实计算红线）。
   */
  applyState(volumeMl: number, visual: VisualState | null, temperatureK: number): void {
    this.visual = visual;
    // 倒扣时体积从瓶口往上算：水在低处（瓶口侧）、气在瓶底侧
    this.level_mm = this.inverted
      ? levelForVolumeFromMouth(this.shape, volumeMl)
      : levelForVolume(this.shape, volumeMl);

    const hasLiquid = volumeMl > 0.05;
    const layered = hasLiquid && (visual?.layers?.length ?? 0) >= 2;
    // 分层时单个 liquid mesh 让位给每层独立裁剪的 layerSlots；液面盘（最上层）仍保留。
    this.liquid.visible = hasLiquid && !layered;
    this.cap.visible = hasLiquid;
    if (this.surfaceRing) this.surfaceRing.visible = hasLiquid;
    if (!layered) this.hideLayers();
    if (!hasLiquid) {
      this.floc.visible = false;
      this.flocLast = 0;
      return;
    }

    const color = visual?.liquid ?? null;
    const turbidity = visual?.colloid?.amount ?? 0;
    const alpha = color ? color[3] : 0;
    const c = this.tmpColor;
    if (color && alpha > 0.02) {
      c.setRGB(color[0] / 255, color[1] / 255, color[2] / 255, SRGBColorSpace);
    } else {
      // 无色溶液**不造色**（04 §5.3：无色物种 ε≡0）。水在可见光区没有吸收带，
      // 它之所以看得见，靠液面反射与器壁透视，不靠体色。
      // 旧实现给了一笔 #bde6e8 淡青（注释还写着「不应发黄或发白」）——那是给无色体系
      // 凭空上色，实测 NaCl 溶液读出浅蓝（2026-12-13 测评 4.5）。白色 = 无吸收。
      c.setRGB(1, 1, 1, SRGBColorSpace);
    }
    // 浑浊：固相把入射光散射回来，液体的「体色」向固相色靠拢（不是整杯变白/变固相色）。
    // 蓝色溶液里漂蓝絮、白色 AgCl 让溶液发乳白——颜色分离靠这一步，糊成一块就全错了。
    const colloidColor = visual?.colloid?.color ?? null;
    if (colloidColor && turbidity > 0.02) {
      const cc = this.tmpColloidColor.setRGB(
        colloidColor[0] / 255, colloidColor[1] / 255, colloidColor[2] / 255, SRGBColorSpace);
      c.lerp(cc, Math.min(0.92, turbidity * 1.25));
      // 多次散射把白光照回来：同一固相的悬浮液比压实湿饼更亮、更淡（真实絮体是"牛奶咖啡"，
      // 不是"酱油"）。这是散射的表现层近似，不改「是哪个相」——相仍由固相卡颜色给定。
      c.lerp(WHITE, Math.min(0.12, turbidity * 0.12));
    }
    // 体色原样取求解色（不再向白 lerp 0.1：线性空间混白会把深色通道抬成粉彩）。
    this.liquidMaterial.color.copy(c);
    this.liquidMaterial.attenuationColor.copy(c);
    // 透光比例（017 视觉返修）：不用 transmission（transmissive 管线把背景叠回体色、
    // 把求解色洗淡），改由 alpha 透射表达——稀溶液能看见后墙，浓溶液几乎不透光：
    // 透光率 = 0.62·10^(−0.15·A_max)，opacity = 1 − 透光率（A≈0 → 0.38；A=7.5 → 0.955）。
    // 2 g/L 絮体已经是"看不见对面"的悬浊液：高浑浊区不透明（0.5+0.46·t）。
    const absorb = visual?.absorbance ?? 0;
    const clearTransmission = 0.62 * Math.pow(10, -0.15 * Math.max(0, absorb));
    const clearOpacity = Math.max(0.35, Math.min(0.97, 1 - clearTransmission * (1 - turbidity)));
    this.liquidMaterial.transmission = 0;
    this.liquidMaterial.opacity = turbidity > 0.35
      ? Math.min(0.96, 0.5 + turbidity * 0.46) : clearOpacity;
    this.liquidMaterial.roughness = 0.06 + turbidity * 0.5;
    // 液面不再向白 lerp 0.32（线性空间里那是把紫红液面刷成淡粉的元凶）：
    // 液面高光由镜面反射给出，体色仍是求解色。
    this.capMaterial.color.copy(c);
    this.capMaterial.attenuationColor.copy(c);
    // 液面与本体同一吸光度口径（深液浅面 → 一起收），同样不使用 transmission。
    this.capMaterial.transmission = 0;
    this.capMaterial.opacity = Math.max(0.42, Math.min(0.97, this.liquidMaterial.opacity + 0.12));
    this.capMaterial.roughness = color ? 0.12 : 0.04;

    // 受热区微亮（表现层近似；温度本身来自求解）
    const hot = Math.max(0, Math.min(1, (temperatureK - 298.15) / 80));
    this.liquidMaterial.emissive.copy(HOT).multiplyScalar(hot * 0.1);
    // 浑浊液面要「亮」：悬浊液的表层把光散射回来，物理上就是整杯最亮的一块。
    // 液面盘是水平薄面，7° 视角下几乎只剩掠射，单靠漫反射会压成一块灰盖子——
    // 这里补一点自发光（= 散射回来的光），强度随浑浊度上升，清液不受影响。
    const sheen = Math.max(0, Math.min(0.22, (turbidity - 0.2) * 0.55));
    this.capMaterial.emissive.copy(c).multiplyScalar(sheen);
    if (hot > 0) this.capMaterial.emissive.lerp(HOT, Math.min(1, hot * 0.3));
    this.updateFloc(turbidity, volumeMl, visual?.precipitate?.stokes_mm_s ?? 0);
    if (layered && visual) this.applyLayers(visual, volumeMl);
    this.updateSurface();
  }

  /** 液面盘：抵消倾角保持世界水平，按倾斜在 x 向拉伸成椭圆。 */
  updateSurface(): void {
    const rad = this.levelRadius();
    const theta = (this.tilt_deg * Math.PI) / 180;
    const flat = Math.min(Math.abs(theta), (62 * Math.PI) / 180);
    const stretch = 1 / Math.max(0.36, Math.cos(flat));
    if (this.shape.kind === "box") {
      this.cap.scale.set(stretch, 1, 1);
    } else {
      const k = rad / Math.max(1e-3, this.shape.mouthRadius_mm);
      this.cap.scale.set(k * stretch, 1, k);
      // 液面亮环是固定半径的 torus：不随液面半径缩放会「内缩」一圈，看着像水面比杯子小
      this.surfaceRing?.scale.set(k, 1, k);
    }
    this.capGroup.rotation.z = theta;
    this.capGroup.position.set(0, this.level_mm, 0);

    // 世界水平裁剪面：通过内腔轴点（0, level, 0）的世界 y
    this.root.updateWorldMatrix(true, false);
    const p = this.axisPoint.set(0, this.level_mm, 0);
    this.model.localToWorld(p);
    this.clipPlane.constant = p.y;

    // 分层液体：倾角变化时重算每层上下裁剪面（与液面同一世界水平口径），
    // 否则倒液时分层界面会跟着容器一起倾斜，违反 04 §5.1。
    if (this.visual && this.visual.layers.length >= 2) {
      for (const slot of this.layerSlots) {
        if (!slot.mesh.visible) continue;
        const pt = this.axisPoint.set(0, slot.y1, 0);
        this.model.localToWorld(pt);
        const pb = this.axisPoint.set(0, slot.y0, 0);
        this.model.localToWorld(pb);
        slot.topPlane.constant = pt.y;
        slot.bottomPlane.constant = -pb.y;
      }
      this.interfaceGroup.rotation.z = (this.tilt_deg * Math.PI) / 180;
    }
  }

  update(): void {
    this.updateSurface();
  }

  /** 射线拾取目标：玻璃 + 液体（分层时含每层可见液体 mesh，命中面积更大）。 */
  pickTargets(): Mesh[] {
    const targets = [this.glass, this.liquid];
    for (const s of this.layerSlots) if (s.mesh.visible) targets.push(s.mesh);
    return targets;
  }

  dispose(): void {
    this.detachHelpers();
    this.root.removeFromParent();
    this.root.traverse((o) => {
      const m = o as Mesh;
      if (m.geometry) m.geometry.dispose();
      const mat = m.material as MeshBasicMaterial | MeshBasicMaterial[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else mat?.dispose();
    });
  }
}
