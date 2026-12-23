/**
 * apparatus.ts — 装置类器材的程序化几何（spec-011 / 04 §三）
 *
 * 与 tools.ts 的分工：工具是「做事的手」（天平/药匙/温度计），装置是「把东西架起来、
 * 连起来」的结构件——铁架台、铁圈、三脚架、石棉网、漏斗、滤纸、胶塞、导管、橡胶管、
 * 集气瓶、水槽、毛玻璃片、肥皂水瓶、抹布。它们的共同点：**没有读数，但有接口**。
 * 接口（`port_kinds`）决定它们能和谁接上，接上之后密封质量如何（011 第 4–6 步）。
 *
 * 一切尺寸来自 apparatus 卡（`render` / `physics`），不写死像素。
 */
import {
  BoxGeometry, BufferGeometry, CircleGeometry, Color, ConeGeometry, CylinderGeometry, DoubleSide,
  Group, LatheGeometry, Line, LineBasicMaterial, Mesh, MeshBasicMaterial, MeshPhysicalMaterial,
  MeshStandardMaterial, PlaneGeometry, Quaternion, SphereGeometry, TorusGeometry, TubeGeometry,
  Vector2, Vector3, CatmullRomCurve3,
} from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { glassMaterial, metalMaterial } from "./materials";
import { displayTexture, ToolBase, type ToolCard } from "./tools";

/** 器材卡里装置类需要的字段。 */
export interface ApparatusCard extends ToolCard {
  type?: string;
  /** 接口种类（决定能接谁、怎么判密封） */
  port_kinds?: string[];
  stopper_bottom_mm?: number;
  stopper_height_mm?: number;
  stopper_holes?: number;
  neck_inner_mm?: number;
  tube_length_mm?: number;
  tube_inner_mm?: number;
  tube_outer_mm?: number;
  tube_outlet_dx_mm?: number;
  tube_outlet_dy_mm?: number;
  filter_pore_um?: number;
  filter_area_mm2?: number;
  cloth_area_mm2?: number;
  stopper_hold_kPa?: number;
  empty_mass_g?: number;
  /** 019 热浴介质与外观（外观色来自 lab.ts bathLiquidColorOf，单一事实源）。 */
  bath_medium?: string;
  bath_color?: [number, number, number, number];
  liquid_top_frac?: number;
}

const IRON = "#4a4f52";
const CHROME = "#b8bec2";
const RUBBER = "#7a2f2a";
const ACRYLIC = "#e8f1f4";

/** 铸铁底座：倒角 + 略暗的哑光，避免和台面糊在一起。 */
function castIron(w: number, h: number, d: number): Mesh {
  const m = new Mesh(new RoundedBoxGeometry(w, h, d, 3, Math.min(4, h * 0.35)),
    new MeshStandardMaterial({ color: new Color(IRON), roughness: 0.62, metalness: 0.55 }));
  return m;
}

/* ============================ 各类装置 ============================ */

/** 铁架台：铸铁底座 200×140×15 + 镀铬立杆 φ12×600（杆靠底座后缘，前面留出台面）。 */
function buildRetortStand(card: ApparatusCard): Group {
  const g = new Group();
  const baseW = card.width_mm ?? 200;
  const baseH = 15;
  const baseD = Math.max(90, baseW * 0.7);
  const rodH = card.height_mm ?? 600;
  const base = castIron(baseW, baseH, baseD);
  base.position.y = baseH / 2;
  g.add(base);
  const rod = new Mesh(new CylinderGeometry(6, 6, rodH, 20),
    new MeshStandardMaterial({ color: new Color(CHROME), roughness: 0.18, metalness: 0.95 }));
  rod.position.set(0, baseH + rodH / 2, -baseD / 2 + 16);
  g.add(rod);
  // 杆顶 M8 螺纹端：一小段略细的深色柱，提示「上面还能拧东西」
  const cap = new Mesh(new CylinderGeometry(4, 4, 12, 14), metalMaterial("#6d7276", 0.5));
  cap.position.set(0, baseH + rodH + 4, -baseD / 2 + 16);
  g.add(cap);
  g.userData.mountY = baseH; // 立杆可夹持段的起始高度
  g.userData.rodZ = -baseD / 2 + 16;
  return g;
}

/** 十字夹：夹体 60×35×22 + 两个滚花螺旋（夹杆 / 夹物各一）。 */
function buildCrossClamp(card: ApparatusCard): Group {
  const g = new Group();
  const w = card.width_mm ?? 60;
  const h = card.height_mm ?? 35;
  const body = castIron(w, h, 22);
  g.add(body);
  const knob = (x: number, y: number, len: number, axis: "y" | "z"): Mesh => {
    const m = new Mesh(new CylinderGeometry(5.5, 5.5, len, 16),
      new MeshStandardMaterial({ color: new Color("#2f3437"), roughness: 0.5, metalness: 0.6 }));
    if (axis === "z") m.rotation.x = Math.PI / 2; else m.rotation.x = 0;
    m.position.set(x, y, axis === "z" ? 11 + len / 2 : 0);
    return m;
  };
  g.add(knob(-w / 2 + 10, 6, 16, "z"));
  g.add(knob(w / 2 - 10, 6, 16, "z"));
  // 夹爪：两片开口，开口 6–16 mm 由卡里给，这里画 12
  for (const s of [-1, 1]) {
    const jaw = new Mesh(new BoxGeometry(10, 6, 20), metalMaterial(CHROME, 0.28));
    jaw.position.set(s * 11, -h / 2 + 8, 0);
    g.add(jaw);
  }
  return g;
}

/** 铁圈：内径 80 圆环 + 柄 120（柄朝 −x，末端方头）。 */
function buildIronRing(card: ApparatusCard): Group {
  const g = new Group();
  const inner = 40;
  const stem = 120;
  const ring = new Mesh(new TorusGeometry(inner, 4, 12, 40), metalMaterial(IRON, 0.5));
  ring.rotation.x = -Math.PI / 2;
  g.add(ring);
  const bar = new Mesh(new CylinderGeometry(4, 4, stem, 14), metalMaterial(IRON, 0.5));
  bar.rotation.z = Math.PI / 2;
  bar.position.set(-(inner + stem / 2), 0, 0);
  g.add(bar);
  const head = new Mesh(new BoxGeometry(12, 12, 12), metalMaterial(IRON, 0.55));
  head.position.set(-(inner + stem), 0, 0);
  g.add(head);
  // 受热面：圈下那一层暗色氧化，提示「这东西是要被烧的」
  const scorch = new Mesh(new TorusGeometry(inner, 4.6, 8, 32),
    new MeshStandardMaterial({ color: new Color("#2b2622"), roughness: 0.9, metalness: 0.2 }));
  scorch.rotation.x = -Math.PI / 2;
  scorch.position.y = -0.6;
  g.add(scorch);
  return g;
}

/** 三脚架：展开 φ130、顶环 φ70、高 150（三腿内收）。 */
function buildTripod(card: ApparatusCard): Group {
  const g = new Group();
  const h = card.height_mm ?? 150;
  const spread = (card.width_mm ?? 130) / 2;
  const topR = 35;
  const ring = new Mesh(new TorusGeometry(topR, 4, 10, 32), metalMaterial(IRON, 0.5));
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = h;
  g.add(ring);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + Math.PI / 2;
    const foot = new Vector3(Math.cos(a) * spread, 0, Math.sin(a) * spread);
    const top = new Vector3(Math.cos(a) * topR, h, Math.sin(a) * topR);
    const mid = foot.clone().lerp(top, 0.5);
    const len = foot.distanceTo(top);
    const leg = new Mesh(new CylinderGeometry(3.4, 3.4, len, 12), metalMaterial(IRON, 0.52));
    leg.position.copy(mid);
    // 让圆柱轴朝向 top−foot
    const dir = top.clone().sub(foot).normalize();
    leg.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), dir);
    g.add(leg);
  }
  return g;
}

/** 石棉网：125×125 铁丝网 + 中心 φ60 白色石棉圆。 */
function buildWireGauze(card: ApparatusCard): Group {
  const g = new Group();
  const w = card.width_mm ?? 125;
  const mat = new MeshStandardMaterial({ color: new Color("#8d9298"), roughness: 0.55, metalness: 0.7 });
  const frame = new Mesh(new BoxGeometry(w, 1.5, w), mat);
  g.add(frame);
  const pad = new Mesh(new CylinderGeometry(30, 30, 2.2, 28),
    new MeshStandardMaterial({ color: new Color("#e8e4d8"), roughness: 0.95, metalness: 0 }));
  pad.position.y = 1.1;
  g.add(pad);
  // 网格：几根细丝（不追求密，1 mm 一根在 2.5D 里会摩尔纹）
  const wire = new MeshBasicMaterial({ color: new Color("#6e7378") });
  for (let i = -2; i <= 2; i++) {
    for (const axis of [0, 1]) {
      const seg = new Mesh(new BoxGeometry(w * 0.98, 0.5, 0.5), wire);
      seg.position.set(axis === 0 ? 0 : i * (w / 6), 0.9, axis === 0 ? i * (w / 6) : 0);
      g.add(seg);
    }
  }
  return g;
}

/** 漏斗 60 mm：60° 锥角 + 颈 φ8×75，总高 = 75 + 30/tan30° ≈ 127。 */
function buildFunnel(card: ApparatusCard): Group {
  const g = new Group();
  const mouthR = (card.width_mm ?? 60) / 2;
  const neckR = 4;
  const neckH = 75;
  // 60° 全角 ⇒ 半角 30°：锥深由口半径反解，不能拿「总高 − 颈长」凑
  // （旧算法 110−75=35 实际约 81°，斗部偏浅，口沿还多出一条平环高光）。
  const coneH = mouthR / Math.tan(Math.PI / 6);
  const h = neckH + coneH;
  const wall = card.wall_thickness_mm ?? 1.2;
  const glass = glassMaterial({ thickness: wall, transmission: false });
  const outer: Vector2[] = [
    new Vector2(neckR, 0),
    new Vector2(neckR, neckH),
    new Vector2(mouthR, h),
    new Vector2(mouthR - wall, h),
    new Vector2(neckR + wall, neckH),
    new Vector2(neckR + wall, 0),
    new Vector2(neckR, 0),
  ];
  const shell = new Mesh(new LatheGeometry(outer, 48), glass);
  shell.position.y = 0;
  g.add(shell);
  // 口沿卷边：真实漏斗是圆唇，不是一条平的环形高光
  const rim = new Mesh(new TorusGeometry(mouthR - wall / 2, 0.62, 8, 48), glass);
  rim.rotation.x = Math.PI / 2;
  rim.position.y = h;
  g.add(rim);
  // 颈口斜切：一小段斜置的环形收口
  const lip = new Mesh(new TorusGeometry(neckR + wall / 2, 0.7, 8, 20), glass);
  lip.rotation.x = Math.PI / 2;
  lip.position.y = 0.4;
  g.add(lip);
  g.userData.coneH = coneH;
  g.userData.mouthR = mouthR;
  g.userData.neckH = neckH;
  return g;
}

/** 滤纸 φ90：四折成锥（锥高 35、口半径 28，正好贴 60 mm 漏斗内壁），折痕可见。 */
function buildFilterPaper(card: ApparatusCard): Group {
  const g = new Group();
  void card;
  // φ90 的纸四折后斜边 45 mm；但要让滤纸**贴着 60° 漏斗内壁**，锥面必须与漏斗同角，
  // 纸边沿锥壁落在口沿下方（真实操作也是把纸按进锥斗、边缘贴壁）。
  const rimR = 28;
  const coneH = 50;
  const mat = new MeshPhysicalMaterial({
    color: new Color("#f6f4ec"), roughness: 0.92, metalness: 0, side: DoubleSide,
    transparent: true, opacity: 0.92, clearcoat: 0.05,
  });
  const cone = new Mesh(new LatheGeometry([
    new Vector2(0.5, 0), new Vector2(rimR, coneH),
  ], 64, 0, Math.PI * 2), mat);
  cone.userData.paperMat = mat;
  g.add(cone);
  // 四条折痕（从锥顶到口沿）：滤纸的「折」必须看得见，否则又是一张斜搭的扁片
  const creaseMat = new LineBasicMaterial({ color: new Color("#d8d2c2"), transparent: true, opacity: 0.9 });
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const pts = [new Vector3(0.6, 0.6, 0), new Vector3(Math.cos(a) * rimR, coneH, Math.sin(a) * rimR)];
    const line = new Line(new BufferGeometry().setFromPoints(pts), creaseMat);
    g.add(line);
  }
  g.userData.wetTargets = [mat];
  return g;
}

/**
 * 胶塞：上径 24 / 下径 20 / 高 28（24/29），锥度 1:10、单孔 φ7。
 * 孔的可见性很重要——「导管插到底没有」全靠塞子孔与导管的关系读出来。
 */
function buildStopper(card: ApparatusCard): Group {
  const g = new Group();
  const top = card.width_mm ?? 24;
  const bottom = card.stopper_bottom_mm ?? 20;
  const h = card.stopper_height_mm ?? card.height_mm ?? 28;
  const holes = card.stopper_holes ?? 1;
  const rubber = new MeshStandardMaterial({ color: new Color(RUBBER), roughness: 0.82, metalness: 0.02 });
  const body = new Mesh(new CylinderGeometry(top / 2, bottom / 2, h, 28), rubber);
  body.position.y = h / 2;
  g.add(body);
  // 塞子顶面的孔（深色小圆：透光看进去就是「通孔」）
  const holeMat = new MeshBasicMaterial({ color: new Color("#1e1512") });
  for (let i = 0; i < holes; i++) {
    const hole = new Mesh(new CircleGeometry(3.5, 16), holeMat);
    hole.rotation.x = -Math.PI / 2;
    hole.position.set(holes === 1 ? 0 : (i === 0 ? -6 : 6), h + 0.05, 0);
    g.add(hole);
  }
  g.userData.topR = top / 2;
  g.userData.bottomR = bottom / 2;
  g.userData.height = h;
  return g;
}

/** 玻璃导管：直管 / 90° 弯管（外径 8、壁 1.2）。 */
function buildGlassTube(card: ApparatusCard, bent: boolean): Group {
  const g = new Group();
  const outer = 4;
  const wall = card.wall_thickness_mm ?? 1.2;
  const glass = glassMaterial({ thickness: wall, transmission: false });
  const len = card.tube_length_mm ?? (bent ? 220 : 200);
  if (!bent) {
    const tube = new Mesh(new CylinderGeometry(outer, outer, len, 18, 1, true), glass);
    tube.position.y = len / 2;
    g.add(tube);
    const inner = new Mesh(new CylinderGeometry(outer - wall, outer - wall, len - 1, 18, 1, true),
      glassMaterial({ thickness: wall * 0.5 }));
    inner.position.y = len / 2;
    g.add(inner);
    g.userData.tipY = len;
    return g;
  }
  // 90° 弯：直段 + 四分之一圆弧 + 直段
  const straight = len * 0.35;
  const bendR = 26;
  const legA = new Mesh(new CylinderGeometry(outer, outer, straight, 16, 1, true), glass);
  legA.position.y = straight / 2;
  g.add(legA);
  const arc = new Mesh(new TorusGeometry(bendR, outer, 12, 20, Math.PI / 2), glass);
  arc.position.set(bendR, straight, 0);
  arc.rotation.z = Math.PI / 2;
  g.add(arc);
  const legB = new Mesh(new CylinderGeometry(outer, outer, straight, 16, 1, true), glass);
  legB.rotation.z = Math.PI / 2;
  legB.position.set(bendR + straight / 2, straight + bendR, 0);
  g.add(legB);
  g.userData.tipY = straight + bendR;
  return g;
}

/**
 * 下弯导气管（011 集气）：一腿插塞孔，拱顶跨过，另一腿垂入水面以下。
 * 出口偏移**由卡给出**（`tube_outlet_dx_mm/dy_mm`），交接层与几何层读同一份数字——
 * 出口位置一旦两边各写一套，屏幕上「管口在水里」和逻辑上「管口在空气中」就会分家。
 */
function buildDeliveryTube(card: ApparatusCard): Group {
  const g = new Group();
  const outer = (card.tube_outer_mm ?? 8) / 2;
  const wall = 1.2;
  const dx = card.tube_outlet_dx_mm ?? 100;
  const dy = card.tube_outlet_dy_mm ?? -100;
  const riser = Math.max(40, dy + 190);  // 拱顶高度的基准：管座以上 90 mm
  const glass = glassMaterial({ thickness: wall, transmission: false });

  // 左腿：从管座向上
  const legA = new Mesh(new CylinderGeometry(outer, outer, riser, 16, 1, true), glass);
  legA.position.y = riser / 2;
  g.add(legA);
  // 拱顶：半圆（从 (0,riser) 跨到 (dx,riser)）
  const arc = new Mesh(new TorusGeometry(dx / 2, outer, 12, 36, Math.PI), glass);
  arc.position.set(dx / 2, riser, 0);
  g.add(arc);
  // 右腿：从拱顶向下垂到出口（dy 为负）
  const down = Math.max(20, riser - dy);
  const legB = new Mesh(new CylinderGeometry(outer, outer, down, 16, 1, true), glass);
  legB.position.set(dx, riser - down / 2, 0);
  g.add(legB);
  // 管口：一圈磨圆的玻璃口（侧看是一小段横口，提示「气从这里出来」）
  const lip = new Mesh(new TorusGeometry(outer - 0.4, 0.55, 6, 18), glass);
  lip.rotation.x = Math.PI / 2;
  lip.position.set(dx, dy, 0);
  g.add(lip);

  g.userData.outletX = dx;
  g.userData.outletY = dy;
  g.userData.riser = riser;
  return g;
}

/** 橡胶管：暗红、微颗粒、松弛下垂的一段（300 mm 长，两端各有接管口）。 */
function buildRubberTubing(card: ApparatusCard): Group {
  const g = new Group();
  const len = card.tube_length_mm ?? 300;
  const rOuter = ((card.tube_inner_mm ?? 8) + 3) / 2;
  const span = Math.min(len, (card.width_mm ?? 120));
  const sag = Math.min(40, span * 0.35);
  const curve = new CatmullRomCurve3([
    new Vector3(-span / 2, 0, 0),
    new Vector3(-span / 4, -sag, 0),
    new Vector3(0, -sag * 1.15, 0),
    new Vector3(span / 4, -sag, 0),
    new Vector3(span / 2, 0, 0),
  ]);
  const mat = new MeshStandardMaterial({
    color: new Color(RUBBER), roughness: 0.94, metalness: 0.01,
    // 表面微颗粒：用粗糙度 + 轻微法线感（无贴图时靠 roughnessMap 缺省，这里只做色差）
  });
  const tube = new Mesh(new TubeGeometry(curve, 40, rOuter, 12, false), mat);
  g.add(tube);
  g.userData.sag = sag;
  return g;
}

/** 水槽：200×150×80、壁 4，透明亚克力 + 底部防滑纹。 */
function buildTrough(card: ApparatusCard): Group {
  const g = new Group();
  const w = card.width_mm ?? 200;
  const h = card.height_mm ?? 80;
  const d = Math.round(w * 0.75);
  const wall = 4;
  const acrylic = new MeshPhysicalMaterial({
    color: new Color(ACRYLIC), roughness: 0.14, metalness: 0, transparent: true, opacity: 0.34,
    side: DoubleSide, clearcoat: 0.6, clearcoatRoughness: 0.2,
  });
  const bottom = new Mesh(new BoxGeometry(w, wall, d), acrylic);
  bottom.position.y = wall / 2;
  g.add(bottom);
  for (const s of [-1, 1]) {
    const sideX = new Mesh(new BoxGeometry(wall, h, d), acrylic);
    sideX.position.set(s * (w / 2 - wall / 2), h / 2, 0);
    g.add(sideX);
    const sideZ = new Mesh(new BoxGeometry(w, h, wall), acrylic);
    sideZ.position.set(0, h / 2, s * (d / 2 - wall / 2));
    g.add(sideZ);
  }
  // 防滑纹：底部几条浅色线条
  const rib = new MeshBasicMaterial({ color: new Color("#b9cad0"), transparent: true, opacity: 0.5 });
  for (let i = -2; i <= 2; i++) {
    const line = new Mesh(new PlaneGeometry(w * 0.9, 1.2), rib);
    line.rotation.x = -Math.PI / 2;
    line.position.set(0, wall + 0.2, i * (d / 6));
    g.add(line);
  }
  g.userData.waterTopY = h - 6;
  g.userData.innerW = w - wall * 2;
  return g;
}

/** 毛玻璃片 φ80：半透明、一面磨砂（磨砂面用略高的粗糙度表示）。 */
function buildGlassPlate(card: ApparatusCard): Group {
  const g = new Group();
  const r = (card.width_mm ?? 80) / 2;
  const frost = new MeshPhysicalMaterial({
    color: new Color("#eef4f2"), roughness: 0.72, metalness: 0, transparent: true, opacity: 0.72,
    transmission: 0, clearcoat: 0.2,
  });
  const disc = new Mesh(new CylinderGeometry(r, r, 3, 40), frost);
  disc.position.y = 1.5;
  g.add(disc);
  return g;
}

/** 肥皂水瓶：45×90，挤嘴 + 半透明瓶身（液体肥皂色偏琥珀）。 */
function buildSoapBottle(card: ApparatusCard): Group {
  const g = new Group();
  const w = card.width_mm ?? 45;
  const h = card.height_mm ?? 90;
  const bodyH = h * 0.72;
  const body = new Mesh(new CylinderGeometry(w / 2, w / 2, bodyH, 24),
    new MeshPhysicalMaterial({
      color: new Color("#f3e3c0"), roughness: 0.35, transparent: true, opacity: 0.55,
      clearcoat: 0.4,
    }));
  body.position.y = bodyH / 2;
  g.add(body);
  const shoulder = new Mesh(new CylinderGeometry(w / 2 - 4, w / 2, 8, 20),
    new MeshStandardMaterial({ color: new Color("#cfd6d8"), roughness: 0.6 }));
  shoulder.position.y = bodyH + 4;
  g.add(shoulder);
  const nozzle = new Mesh(new CylinderGeometry(2.6, 4, h - bodyH - 8, 14),
    new MeshStandardMaterial({ color: new Color("#9aa3a6"), roughness: 0.55 }));
  nozzle.position.y = bodyH + 8 + (h - bodyH - 8) / 2;
  g.add(nozzle);
  return g;
}

/** 抹布：160×160、厚 3，折边 + 表面绒感（用起伏顶点代替贴图）。 */
function buildCloth(card: ApparatusCard): Group {
  const g = new Group();
  const w = card.width_mm ?? 120;
  const geo = new PlaneGeometry(w, w, 18, 18);
  const pos = geo.attributes.position as unknown as {
    count: number; getX(i: number): number; getY(i: number): number; getZ(i: number): number;
    setZ(i: number, v: number): void; needsUpdate: boolean;
  };
  // 折边 + 皱褶：确定性正弦叠加（不用随机，黄金截图要可复现）
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const wave = Math.sin(x * 0.16) * 1.6 + Math.cos(y * 0.21) * 1.3
      + Math.sin((x + y) * 0.07) * 1.1;
    pos.setZ(i, wave);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  const cloth = new Mesh(geo, new MeshStandardMaterial({
    color: new Color("#cfcac0"), roughness: 0.97, metalness: 0, side: DoubleSide,
  }));
  cloth.rotation.x = -Math.PI / 2;
  cloth.position.y = 1.6;
  g.add(cloth);
  // 厚度：一层极薄的底，让侧看时不至于是一张纸
  const under = new Mesh(new BoxGeometry(w * 0.96, 2.4, w * 0.96),
    new MeshStandardMaterial({ color: new Color("#bdb7ac"), roughness: 0.98 }));
  under.position.y = 0.6;
  g.add(under);
  return g;
}

/* ============================ 工厂 ============================ */

/**
 * 装置类器材的几何工厂。返回 `null` 表示「这类不该走装置路径」（容器/工具各有专线）。
 * `bent` 由 apparatus_id 决定：导管直弯在内容上是两张卡（不同 port_length），几何按卡画。
 */
export class ApparatusObject extends ToolBase {
  readonly card: ApparatusCard;
  /** 子类/装配层用的锚点（立杆夹持段高度、漏斗锥深、水槽水面上限…） */
  readonly anchors: Record<string, number> = {};
  private stopperPose: { insertDepthMm: number; tiltDeg: number; coaxMm: number } | null = null;
  private stopperBaseY = 0;
  /** 水槽里的水（体积 → 液面高度由内腔截面积积分，不按百分比） */
  private water: Mesh | null = null;
  private waterSurface: Mesh | null = null;
  private troughInner = { w: 0, d: 0, h: 0, wall: 4 };
  /**
   * 漏斗锥斗内腔（011 过滤）：`H` 锥深、`rT` 口半径、`rB` 锥底半径。
   * 漏斗里排队的液体要看得见——否则「漏斗满了」只是弹一行字。
   */
  private funnelInner: { H: number; rT: number; rB: number } | null = null;
  /** 锥斗底面在漏斗局部坐标里的高度（原点在颈口） */
  private funnelBaseY = 0;
  /** 滤纸被润湿后要变半透明的材质（0.92 → 0.75，湿纸透光） */
  private readonly wetMats: MeshPhysicalMaterial[] = [];
  /** 滤饼（011 过滤 / 014 沉淀截留）：贴在锥斗内壁的一层固相 */
  private cake: Mesh | null = null;
  /** 019：分析天平防风罩门 / 炉膛观察窗 / 数显材质 */
  private shieldDoor: Group | null = null;
  private furnaceWindow: Mesh | null = null;
  private balanceDisplay: MeshBasicMaterial | null = null;

  constructor(id: string, apparatusId: string, card: ApparatusCard) {
    super(id, apparatusId);
    this.card = card;
    const g = this.build(apparatusId);
    this.root.add(g);
    this.root.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      m.castShadow = true;
      m.receiveShadow = true;
      m.userData.pickId = id;
      this.registerPick(m);
      const mat = m.material as MeshStandardMaterial;
      if (mat && "emissive" in mat) (this as unknown as { bodyMaterials: MeshStandardMaterial[] }).bodyMaterials.push(mat);
      if (m.userData.paperMat && mat instanceof MeshPhysicalMaterial) this.wetMats.push(mat);
    });
    if (apparatusId.startsWith("rubber_stopper")) this.stopperBaseY = 0;
    if (card.type === "pneumatic_trough") this.buildTroughWater();
    if (card.type === "funnel") this.buildFunnelWater();
  }

  /**
   * 漏斗里的液体。锥斗是倒圆锥台，液面高度要按**锥体积分**反解（不是按百分比）：
   * 30 mL 在锥底会积到近半高，按线性比例会画成刚没过锥底。
   */
  private buildFunnelWater(): void {
    const H = this.anchors.coneH || 35;
    const fullH = this.card.height_mm ?? 110;
    // 漏斗几何的原点在**颈口**：颈从 0 到 (fullH − H)，锥斗再往上 H。
    // 液柱必须坐在锥斗底（不是颈口），否则整根液柱藏在不透明的颈里看不见。
    this.funnelBaseY = fullH - H;
    const rT = (this.anchors.mouthR || 30) - 1.4;     // 贴内壁
    const rB = 5.2;                                    // 锥斗底（颈内径 + 壁厚）
    this.funnelInner = { H, rT, rB };
    // 浑浊液：乳白半透明。真正的颜色仍由求解给容器里的液体，这里只表示「漏斗里有东西」
    const mat = new MeshPhysicalMaterial({
      color: new Color("#e9e7df"), roughness: 0.25, metalness: 0,
      // 液体不用 transmission（D-017-15）：透射队列会把背景叠回体色，统一用 opacity 透光
      transparent: true, opacity: 0.72, transmission: 0,
      side: DoubleSide, depthWrite: false,
    });
    // 锥斗里的液体是**圆台**不是圆柱：按液面处半径缩放时，直筒会在下半段穿出锥壁，
    // 看上去像漏斗里塞了个方盒子。底/顶半径比取锥斗本身（rB/rT），缩放到任意液位都对得上锥壁。
    const taper = Math.max(0.02, 5.2 / Math.max(6, (this.anchors.mouthR || 30) - 1.4));
    const body = new Mesh(new CylinderGeometry(1, taper, 1, 24, 1, true).translate(0, 0.5, 0), mat);
    body.renderOrder = 1;
    body.visible = false;
    this.root.add(body);
    this.water = body;
    const surf = new Mesh(
      new CircleGeometry(1, 20).rotateX(-Math.PI / 2),
      new MeshBasicMaterial({ color: new Color("#f4f2ea"), transparent: true, opacity: 0.55, depthWrite: false }),
    );
    surf.renderOrder = 2;
    surf.visible = false;
    this.root.add(surf);
    this.waterSurface = surf;
  }

  /**
   * 水槽的水体。高 1 mm 的盒子按液面高度缩放——体积一变只改 scale，
   * 不重建几何；液面高度 = V / 内腔截面积（1 mL = 1000 mm³）。
   */
  private buildTroughWater(): void {
    const w = this.card.width_mm ?? 200;
    const h = this.card.height_mm ?? 80;
    const d = Math.round(w * 0.75);
    const wall = 4;
    this.troughInner = { w: w - wall * 2, d: d - wall * 2, h: h - wall - 1, wall };
    const mat = new MeshPhysicalMaterial({
      color: new Color("#cfe6ee"), roughness: 0.05, metalness: 0,
      // 同上：固定水体与求解溶液同一透光口径（D-017-15）
      transparent: true, opacity: 0.5, transmission: 0,
      side: DoubleSide, depthWrite: false,
    });
    const body = new Mesh(new BoxGeometry(this.troughInner.w - 1, 1, this.troughInner.d - 1).translate(0, 0.5, 0), mat);
    body.position.y = wall;
    body.renderOrder = 1;
    body.visible = false;
    this.root.add(body);
    this.water = body;
    const surf = new Mesh(
      new PlaneGeometry(this.troughInner.w - 1, this.troughInner.d - 1).rotateX(-Math.PI / 2),
      new MeshBasicMaterial({ color: new Color("#eaf7fb"), transparent: true, opacity: 0.42, depthWrite: false }),
    );
    surf.renderOrder = 2;
    surf.visible = false;
    this.root.add(surf);
    this.waterSurface = surf;
  }

  /** 水槽水位（mL）：0 时隐藏水体。 */
  setWater(volumeMl: number): void {
    if (!this.water || !this.waterSurface) return;
    if (this.funnelInner) { this.setFunnelWater(volumeMl); return; }
    const area = Math.max(1, this.troughInner.w * this.troughInner.d); // mm²
    const level = Math.max(0, Math.min(this.troughInner.h, (volumeMl * 1000) / area));
    const on = level > 0.2;
    this.water.visible = on;
    this.waterSurface.visible = on;
    if (!on) return;
    this.water.scale.y = level;
    this.water.position.y = this.troughInner.wall;
    this.waterSurface.position.y = this.troughInner.wall + level + 0.2;
  }

  /** 漏斗里的液体：二分反解锥台体积，得到液面高度与当时的半径。 */
  private setFunnelWater(volumeMl: number): void {
    const { H, rT, rB } = this.funnelInner!;
    const volAt = (h: number): number => {
      const r = rB + (rT - rB) * (h / H);
      return (Math.PI * h / 3) * (rB * rB + rB * r + r * r);   // mm³
    };
    const full = volAt(H);
    const want = Math.max(0, volumeMl) * 1000;
    const on = want > 20 && full > 1;
    this.water!.visible = on;
    this.waterSurface!.visible = on;
    if (!on) return;
    let lo = 0; let hi = H;
    for (let i = 0; i < 16; i++) {
      const mid = (lo + hi) / 2;
      if (volAt(mid) < want) lo = mid; else hi = mid;
    }
    const h = Math.min(H, (lo + hi) / 2);
    const r = rB + (rT - rB) * (h / H);
    // 液体柱按**液面处的半径**画，高度 = 液面高度：锥斗里看着就是一根浅色液柱，
    // 不会穿出锥壁（半径取液面处，往下自然更窄）
    this.water!.scale.set(r, h, r);
    this.water!.position.y = this.funnelBaseY;
    this.waterSurface!.scale.set(r, 1, r);
    this.waterSurface!.position.y = this.funnelBaseY + h + 0.15;
  }

  /* ────────────────────── 019 热浴 / 干燥 / 灼烧套件 ────────────────────── */

  /** 泥三角：铁丝弯成等边三角形，三边套陶瓷管，架起坩埚受明火。 */
  private buildClayTriangle(card: ApparatusCard): Group {
    const g = new Group();
    const side = (card.width_mm ?? 90) / Math.sqrt(3);
    const y = (card.height_mm ?? 25) - 2;
    const R = side / Math.sqrt(3);
    const corners = [
      new Vector3(0, y, -R),
      new Vector3(-side / 2, y, R / 2),
      new Vector3(side / 2, y, R / 2),
    ];
    const wireMat = metalMaterial("#4e5255", 0.55);
    const clayMat = new MeshStandardMaterial({ color: new Color("#d9d1bd"), roughness: 0.92, metalness: 0.02 });
    for (let i = 0; i < 3; i++) {
      const a = corners[i]!, b = corners[(i + 1) % 3]!;
      const dir = new Vector3().subVectors(b, a);
      const len = dir.length();
      const mid = new Vector3().addVectors(a, b).multiplyScalar(0.5);
      const quat = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), dir.clone().normalize());
      const wire = new Mesh(new CylinderGeometry(0.9, 0.9, len, 8), wireMat);
      wire.position.copy(mid); wire.quaternion.copy(quat); g.add(wire);
      // 每边套三段陶瓷管，露出金属弯角（真实泥三角的构造）
      for (const frac of [-0.30, 0, 0.30]) {
        const tube = new Mesh(new CylinderGeometry(2.6, 2.6, len * 0.26, 10), clayMat);
        tube.position.copy(mid).addScaledVector(dir, frac);
        tube.quaternion.copy(quat); g.add(tube);
      }
    }
    // 三只弯脚落到台面（高度来自卡 render.height_mm）
    for (const c of corners) {
      const leg = new Mesh(new CylinderGeometry(0.9, 0.9, y, 8), wireMat);
      leg.position.set(c.x, y / 2, c.z); g.add(leg);
    }
    return g;
  }

  /** 干燥器：φ200 磨口玻璃钟罩 + 底层硅胶干燥剂 + 圆顶盖与顶钮。 */
  private buildDesiccator(card: ApparatusCard): Group {
    const g = new Group();
    const R = (card.width_mm ?? 200) / 2;
    const H = card.height_mm ?? 220;
    const glass = glassMaterial({ tint: "#dce9e6", thickness: 4 });
    const bodyH = H * 0.68;
    const body = new Mesh(new CylinderGeometry(R * 0.96, R * 0.92, bodyH, 40, 1, true), glass);
    body.position.y = bodyH / 2; g.add(body);
    const base = new Mesh(new CylinderGeometry(R * 0.92, R * 0.94, 10, 40),
      glassMaterial({ tint: "#d4e2df", thickness: 6 }));
    base.position.y = 5; g.add(base);
    // 硅胶干燥剂层：浅蓝颗粒铺在底部（不是纯装饰，对应卡上 desiccant=silica_gel）
    const gelMat = new MeshStandardMaterial({ color: new Color("#8fb9d4"), roughness: 0.85 });
    for (let i = 0; i < 28; i++) {
      const ang = i * 2.399963;
      const rad = Math.sqrt(i / 28) * R * 0.78;
      const bead = new Mesh(new SphereGeometry(3.0 + (i % 3) * 0.5, 8, 6), gelMat);
      bead.position.set(Math.cos(ang) * rad, 12 + (i % 2) * 2, Math.sin(ang) * rad);
      g.add(bead);
    }
    // 中部搁板（坩埚放在瓷板上，不直接压在干燥剂上）
    const shelf = new Mesh(new CylinderGeometry(R * 0.84, R * 0.84, 3, 36),
      new MeshStandardMaterial({ color: new Color("#e7e3d8"), roughness: 0.9 }));
    shelf.position.y = bodyH * 0.42; g.add(shelf);
    const rim = new Mesh(new TorusGeometry(R * 0.96, 3, 8, 48), glassMaterial({ tint: "#e6f1ee", thickness: 6 }));
    rim.rotation.x = Math.PI / 2; rim.position.y = bodyH; g.add(rim);
    // 磨口盖：圆顶 + 顶钮
    const lid = new Mesh(new SphereGeometry(R * 0.96, 36, 16, 0, Math.PI * 2, 0, Math.PI * 0.45), glass);
    lid.position.y = bodyH; lid.scale.y = (H - bodyH) / (R * 0.96); g.add(lid);
    const knob = new Mesh(new CylinderGeometry(9, 12, 16, 16), glassMaterial({ tint: "#ddeae7", thickness: 5 }));
    knob.position.y = H - 4; g.add(knob);
    return g;
  }

  /** 019 分析天平：0.5 mg 数显 + 秤盘 + 可开合玻璃防风罩。 */
  private buildAnalyticalBalance(card: ApparatusCard): Group {
    const g = new Group();
    const W = card.width_mm ?? 220;
    const H = card.height_mm ?? 320;
    const panY = (card as ApparatusCard & { pan_height_mm?: number }).pan_height_mm ?? 95;
    const D = Math.min(240, W * 0.8);
    const body = castIron(W, 52, D);
    body.position.y = 26; g.add(body);
    // 数显窗（4 位小数，0.0005 g 分度）
    const dispMat = new MeshBasicMaterial({ map: displayTexture("0.0000", { fg: "#8ef0c0" }), toneMapped: false });
    this.balanceDisplay = dispMat;
    const disp = new Mesh(new PlaneGeometry(88, 26), dispMat);
    disp.position.set(-W / 2 + 58, 28, D / 2 + 0.8); g.add(disp);
    const key = new Mesh(new BoxGeometry(18, 7, 2), metalMaterial("#9aa3a8", 0.3));
    key.position.set(W / 2 - 42, 28, D / 2 + 1); g.add(key);
    // 秤盘（盘面高度 = 卡 pan_height_mm，与 supportYOf 同源）
    const pan = new Mesh(new CylinderGeometry(44, 44, 4, 36), metalMaterial("#c6ccd0", 0.28));
    pan.position.y = panY - 2; g.add(pan);
    const stem = new Mesh(new CylinderGeometry(8, 10, panY - 52, 14), metalMaterial("#8e969b", 0.4));
    stem.position.y = 52 + (panY - 52) / 2; g.add(stem);
    // 防风罩：左右后三面固定玻璃 + 顶盖；前门可开合
    const shield = glassMaterial({ tint: "#eef6f8", thickness: 3 });
    const cageH = H - panY - 12;
    const cageW = W * 0.76;
    const cageD = D * 0.72;
    const back = new Mesh(new PlaneGeometry(cageW, cageH), shield);
    back.position.set(0, panY + cageH / 2, -cageD / 2); g.add(back);
    for (const sx of [-1, 1]) {
      const side = new Mesh(new PlaneGeometry(cageD, cageH), shield);
      side.rotation.y = Math.PI / 2;
      side.position.set(sx * cageW / 2, panY + cageH / 2, 0); g.add(side);
    }
    const top = new Mesh(new PlaneGeometry(cageW, cageD), shield);
    top.rotation.x = Math.PI / 2; top.position.y = panY + cageH; g.add(top);
    // 前门：关时遮住前面，开时绕左边旋开（真实防风罩）
    const door = new Group();
    const doorMesh = new Mesh(new PlaneGeometry(cageW, cageH), glassMaterial({ tint: "#eef6f8", thickness: 3 }));
    doorMesh.position.set(cageW / 2, panY + cageH / 2, cageD / 2);
    door.add(doorMesh);
    door.position.set(-cageW / 2, 0, 0);
    g.add(door);
    this.shieldDoor = door;
    return g;
  }

  /** 019 通用热浴槽：不锈钢半开槽体 + 介质液面 + 温控数显（介质色由卡派生）。 */
  private buildBath(card: ApparatusCard): Group {
    const g = new Group();
    const W = card.width_mm ?? 180;
    const H = card.height_mm ?? 110;
    const R = W / 2;
    const wall = card.wall_thickness_mm ?? 2;
    const fillFrac = card.liquid_top_frac ?? 0.28;
    const fillH = Math.max(6, H * fillFrac);
    const steel = new MeshStandardMaterial({ color: new Color("#c3cbcf"), roughness: 0.28, metalness: 0.55, side: DoubleSide });
    // 后半圈槽壁：前方敞开，坐进浴里的烧杯可见（2.5D 正立面剖面）
    const back = new Mesh(new CylinderGeometry(R, R * 0.97, H, 48, 1, true, Math.PI / 2, Math.PI), steel);
    back.position.y = H / 2; g.add(back);
    const bottom = new Mesh(new CylinderGeometry(R * 0.97, R * 0.95, 4, 48), steel);
    bottom.position.y = 2; g.add(bottom);
    // 前沿低唇：给出「盆」的圆形前缘，高度只到介质面上方一点，不挡烧杯
    const lipH = Math.max(12, Math.min(22, fillH + 6));
    const lip = new Mesh(new CylinderGeometry(R, R * 0.99, lipH, 48, 1, true, -Math.PI / 2, Math.PI), steel);
    lip.position.y = lipH / 2; g.add(lip);
    const [r, gr, b, a] = card.bath_color ?? [198, 226, 240, 0.30];
    const liquidMat = new MeshPhysicalMaterial({
      color: new Color(`rgb(${r},${gr},${b})`), roughness: card.bath_medium === "sand" ? 0.95 : 0.12,
      metalness: 0, transparent: true, opacity: a, depthWrite: false, side: DoubleSide,
    });
    const innerR = R - wall - 1;
    const body = new Mesh(new CylinderGeometry(innerR, innerR * 0.97, fillH, 48, 1, true, Math.PI / 2, Math.PI), liquidMat);
    body.position.y = fillH / 2 + 3; body.renderOrder = 2; g.add(body);
    const surface = new Mesh(new CircleGeometry(innerR, 48), liquidMat);
    surface.rotation.x = -Math.PI / 2; surface.position.y = fillH + 3;
    surface.renderOrder = 2; g.add(surface);
    // 干石英砂是颗粒填充床：确定性撒一层浅色颗粒（不是液体波纹）
    if (card.bath_medium === "sand") {
      const grainMat = new MeshStandardMaterial({ color: new Color("#c9b489"), roughness: 0.96 });
      for (let i = 0; i < 48; i++) {
        const phi = (i * 2.399963) % (Math.PI * 2);
        const rad = innerR * Math.sqrt((i + 0.5) / 48);
        const grain = new Mesh(new SphereGeometry(1.1 + (i % 3) * 0.35, 6, 4), grainMat);
        grain.position.set(Math.sin(phi) * rad, fillH + 3.4, Math.cos(phi) * rad);
        g.add(grain);
      }
    }
    // 前下方温控数显（读数来自浴自身能量账，不是恒温器设定值）
    const panel = new Mesh(new RoundedBoxGeometry(74, 24, 3, 2, 2), metalMaterial("#3d4347", 0.5));
    // 面板放在前唇之外，避免圆形前缘遮住中央数字
    panel.position.set(0, 12, R + 2); g.add(panel);
    const dispMat = new MeshBasicMaterial({ map: displayTexture(" 25 ℃", { fg: "#8ef0c0" }), toneMapped: false });
    this.balanceDisplay = dispMat;
    const disp = new Mesh(new PlaneGeometry(62, 18), dispMat);
    disp.position.set(0, 12, R + 3.8); g.add(disp);
    return g;
  }

  /** 019 瓷坩埚：乳白釉面旋转体 + 外翻唇 + 口沿蓝釉环（灼烧/称量用）。 */
  private buildCrucible(card: ApparatusCard): Group {
    const g = new Group();
    const H = card.height_mm ?? 35;
    const R = (card.width_mm ?? 40) / 2;
    const wall = card.wall_thickness_mm ?? 2;
    const pts = [
      new Vector2(0, 0), new Vector2(R * 0.62, 0), new Vector2(R * 0.68, 2),
      new Vector2(R * 0.94, H - 3), new Vector2(R, H), new Vector2(R - wall * 0.4, H),
      new Vector2(R * 0.88 - wall, H - 3), new Vector2(R * 0.62 - wall, 3), new Vector2(0, 3),
    ];
    const porcelain = new MeshPhysicalMaterial({
      color: new Color("#f1eee6"), roughness: 0.24, metalness: 0, clearcoat: 0.35,
      clearcoatRoughness: 0.12, side: DoubleSide,
    });
    const body = new Mesh(new LatheGeometry(pts, 36), porcelain);
    g.add(body);
    const ring = new Mesh(new TorusGeometry(R * 0.95, 0.6, 6, 36),
      new MeshStandardMaterial({ color: new Color("#4a7c9b"), roughness: 0.3 }));
    ring.rotation.x = Math.PI / 2; ring.position.y = H - 5; g.add(ring);
    return g;
  }

  /** 019 马弗炉：铸铁箱体 + 耐火炉膛观察窗（高温按炉温发红）+ 温控数显。 */
  private buildMuffleFurnace(card: ApparatusCard): Group {
    const g = new Group();
    const W = card.width_mm ?? 260;
    const H = card.height_mm ?? 260;
    const D = W * 0.85;
    const shell = castIron(W, H * 0.86, D);
    shell.position.y = H * 0.43; g.add(shell);
    // 顶部温控面板
    const ctrl = new Mesh(new RoundedBoxGeometry(W * 0.96, 24, D * 0.94, 2, 3),
      metalMaterial("#3d4347", 0.5));
    ctrl.position.y = H * 0.86 + 12; g.add(ctrl);
    const dispMat = new MeshBasicMaterial({ map: displayTexture("  25 ℃", { fg: "#8ef0c0" }), toneMapped: false });
    this.balanceDisplay = dispMat;
    const disp = new Mesh(new PlaneGeometry(86, 18), dispMat);
    disp.position.set(-W / 2 + 56, H * 0.86 + 12, D * 0.47 + 0.6); g.add(disp);
    // 炉门：略深的面板 + 耐火观察窗 + 把手
    const door = new Mesh(new RoundedBoxGeometry(W * 0.66, H * 0.52, 8, 2, 2),
      metalMaterial("#5c6266", 0.52));
    door.position.set(0, H * 0.44, D / 2 + 4); g.add(door);
    this.furnaceWindow = new Mesh(new PlaneGeometry(W * 0.34, H * 0.26),
      new MeshBasicMaterial({ color: new Color("#181414"), toneMapped: false }));
    this.furnaceWindow.position.set(0, H * 0.44, D / 2 + 8.6); g.add(this.furnaceWindow);
    const handle = new Mesh(new CylinderGeometry(4, 4, 70, 10), metalMaterial("#b8bec2", 0.3));
    handle.rotation.z = Math.PI / 2;
    handle.position.set(W * 0.25, H * 0.44, D / 2 + 12); g.add(handle);
    return g;
  }

  private build(apparatusId: string): Group {
    const card = this.card;
    switch (card.type) {
      case "retort_stand": {
        const g = buildRetortStand(card);
        this.anchors.mountY = g.userData.mountY as number;
        this.anchors.rodZ = g.userData.rodZ as number;
        return g;
      }
      case "clamp": return buildCrossClamp(card);
      case "iron_ring": return buildIronRing(card);
      case "tripod": return buildTripod(card);
      case "wire_gauze": return buildWireGauze(card);
      case "funnel": {
        const g = buildFunnel(card);
        this.anchors.coneH = g.userData.coneH as number;
        this.anchors.mouthR = g.userData.mouthR as number;
        return g;
      }
      case "filter_paper": return buildFilterPaper(card);
      case "stopper": {
        const g = buildStopper(card);
        this.anchors.height = g.userData.height as number;
        this.anchors.topR = g.userData.topR as number;
        return g;
      }
      case "glass_tube": {
        if (apparatusId.includes("delivery")) {
          const g = buildDeliveryTube(card);
          this.anchors.outletX = (g.userData.outletX as number) ?? 100;
          this.anchors.outletY = (g.userData.outletY as number) ?? -100;
          return g;
        }
        return buildGlassTube(card, apparatusId.includes("bent"));
      }
      case "rubber_tubing": return buildRubberTubing(card);
      case "pneumatic_trough": {
        const g = buildTrough(card);
        this.anchors.waterTopY = g.userData.waterTopY as number;
        return g;
      }
      case "glass_plate": return buildGlassPlate(card);
      case "soap_bottle": return buildSoapBottle(card);
      case "cleaning_cloth": return buildCloth(card);
      case "clay_triangle": return this.buildClayTriangle(card);
      case "desiccator": return this.buildDesiccator(card);
      case "analytical_balance": return this.buildAnalyticalBalance(card);
      case "muffle_furnace": return this.buildMuffleFurnace(card);
      case "bath": return this.buildBath(card);
      case "crucible": return this.buildCrucible(card);
      default: return new Group();
    }
  }

  /**
   * 胶塞姿态几何化（011 第 4 步）。
   *
   * 接合抽样的结果**只体现为塞子的落位**，不在 UI 上给任何数字：
   * 插得浅就露一截在瓶口外、歪了就明显偏在一侧、型号偏小就整只往下坐。
   * 玩家必须靠「看起来歪不歪 / 有没有露头」+ 检漏来自己判断——
   * 一旦显示 seal_quality 数字，检漏这套玩法就失去意义（011 §5 的红线）。
   */
  setStopperPose(insertDepthMm: number, tiltDeg: number, coaxMm: number): void {
    this.stopperPose = { insertDepthMm, tiltDeg, coaxMm };
    const h = this.anchors.height ?? this.card.stopper_height_mm ?? 28;
    // 插入深度 → 竖直位移：全插入时塞子大部分进颈内，只露 6 mm
    const seat = h - 6;
    this.root.position.y = this.stopperBaseY - Math.min(insertDepthMm, seat);
    this.root.rotation.z = (tiltDeg * Math.PI) / 180;
    this.root.position.x += coaxMm * 0.0;
  }

  /**
   * 装配后的倾斜（011）：接合抽样给的轴偏 → 视觉倾角。
   * 只影响观感，不参与任何化学计算——所以不写回 store，也不该被当成「数据」。
   */
  setMountTilt(deg: number): void {
    this.root.rotation.z = (deg * Math.PI) / 180;
  }

  /** 滤纸润湿：湿纸更透光（0.92 → 0.75），颜色也略沉。没垫纸/没液体时不调用。 */
  setWet(on: boolean): void {
    for (const m of this.wetMats) {
      m.opacity = on ? 0.75 : 0.92;
      m.color.set(on ? "#e9e5d8" : "#f6f4ec");
      m.roughness = on ? 0.86 : 0.92;
    }
  }

  /**
   * 滤饼（011 过滤 / 014 沉淀截留 / 018 厚度与湿干两态）。
   *
   * 形态：贴滤纸的一层**锥面薄膜**（不是塞满锥斗的实心块）——真实抽滤/重力过滤里，
   * 截留物是沿整张锥形滤纸沉积的薄层，越积越厚、颜色越实。
   *
   * 018 起厚度与颜色都只读派生账，渲染层不猜：
   *   - 厚度 = `filter.cake_thickness_mm = m/(ρ_bulk·A_cone)`（store 派生量），
   *     表现层给可见下限（04 §五：亚毫米饼按几何画永远看不见），但**相对厚薄**严格随质量；
   *   - 湿干两态色由持液权重 `filter.wet_fraction` 决定：湿饼显示被母液染深的 `cake_color`，
   *     持液趋零（滤液流干/烘干）回到固相本色 `cake_color_dry`。同一物理链，无物质特判。
   *
   * 必须 DoubleSide：锥面法线朝外，玩家是从锥斗**里面**看这张饼，单面会被背面剔除，
   * 结果就是「有饼、有读数、屏上什么也没有」（014 验收缺陷 47）。
   */
  setFilterCake(cake: {
    cake_g: number; color: string | null; dryColor: string | null;
    thicknessMm: number; wetFraction: number;
  }): void {
    const inner = this.funnelInner;
    if (!inner) return;
    const massG = cake.cake_g;
    const color = cake.color ?? cake.dryColor;
    const on = massG > 0.005 && Boolean(color);
    if (!on) {
      if (this.cake) this.cake.visible = false;
      return;
    }
    if (!this.cake) {
      const rimR = Math.max(3, inner.rT - 1.6);
      const coneH = Math.max(4, inner.H - 2.4);
      const taper = Math.max(0.02, inner.rB / rimR);
      const mesh = new Mesh(
        new CylinderGeometry(rimR, rimR * taper, coneH, 40, 1, true).translate(0, coneH / 2, 0),
        new MeshStandardMaterial({
          color: new Color("#f2f1ea"), roughness: 0.95, metalness: 0,
          side: DoubleSide, transparent: true, opacity: 0.5, depthWrite: false,
        }),
      );
      // 抬高 0.9 mm 并排到液体之后：滤纸躺在锥斗里，饼贴纸生长；两者共面会 z-fighting，
      // 而 `renderOrder 3` 与液面同层，母液一进来就把饼盖掉（实测 12.6 g 的蓝饼屏上无影）。
      mesh.position.y = this.funnelBaseY + 0.9;
      mesh.renderOrder = 6;
      this.root.add(mesh);
      this.cake = mesh;
    }
    this.cake.visible = true;
    const mat = this.cake.material as MeshStandardMaterial;
    // 湿/干色：store 已按持液权重算好湿显示色（cake_color）与干基准（cake_color_dry）；
    // 这里再按 wet_fraction 做一次连续插值，让「滤液流干 → 回本色」是渐变而非跳变。
    const dry = cake.dryColor ? new Color(cake.dryColor) : new Color(color!);
    const wet = new Color(color!);
    const w = Math.max(0, Math.min(1, cake.wetFraction));
    mat.color.copy(dry).lerp(wet, w);
    // 厚度 → 遮盖力：派生厚度越大越不透光（04 §五「薄层用不透明度表达」）。
    // 映射对亚毫米段敏感：h/0.3 归一，0.05→0.11 mm 也能读出递增的「实」，
    // 而不是全被统一下限抹平（那样三档投料的厚度阶梯在屏上就消失了）。
    // 同时保住下限 0.34：太透时湿/干色被玻璃器壁冲淡，ΔE 在屏上读不出来。
    const h = Math.max(0, cake.thicknessMm);
    mat.opacity = Math.min(0.95, 0.34 + Math.min(1, h / 0.3) * 0.55);
    mat.transparent = mat.opacity < 0.93;
  }

  /** 倾斜/偏移只影响表现，不影响任何化学量（数值在装配层）。 */
  currentStopperPose(): { insertDepthMm: number; tiltDeg: number; coaxMm: number } | null {
    void this.stopperPose;
    return this.stopperPose;
  }

  /** 019 分析天平防风罩开合（开时门向外旋开，读数漂移可见）。 */
  setDraftShield(open: boolean): void {
    if (!this.shieldDoor) return;
    const want = open ? -Math.PI * 0.55 : 0;
    if (Math.abs(this.shieldDoor.rotation.y - want) < 1e-3) return;
    this.shieldDoor.rotation.y = want;
  }

  /** 019 数显（分析天平 0.0005 g / 马弗炉炉温 ℃）。 */
  setDigitalReading(text: string, warn = false): void {
    if (!this.balanceDisplay) return;
    const prev = this.balanceDisplay.userData.text as string | undefined;
    if (prev === text) return;
    this.balanceDisplay.userData.text = text;
    const old = this.balanceDisplay.map;
    this.balanceDisplay.map = displayTexture(text, { fg: warn ? "#ff8a66" : "#8ef0c0" });
    this.balanceDisplay.needsUpdate = true;
    old?.dispose();
  }

  /** 019 炉膛观察窗颜色：由炉温按黑体辐射色阶派生，不写死「几度变红」。 */
  setFurnaceGlow(temperature_K: number): void {
    if (!this.furnaceWindow) return;
    const mat = this.furnaceWindow.material as MeshBasicMaterial;
    const t = Math.max(0, Math.min(1, (temperature_K - 600) / 850));
    const r = Math.round(24 + 231 * t);
    const g = Math.round(20 + 148 * t ** 2.2);
    const b = Math.round(20 + 46 * t ** 3.5);
    mat.color.setRGB(r / 255, g / 255, b / 255);
  }
}

/** 这些 `type` 走装置路径；容器（flask/gas_jar）与工具（天平/药匙…）各有专线。 */
export const APPARATUS_TYPES = new Set([
  "retort_stand", "clamp", "iron_ring", "tripod", "wire_gauze", "funnel", "filter_paper",
  "stopper", "glass_tube", "rubber_tubing", "pneumatic_trough", "glass_plate",
  "soap_bottle", "cleaning_cloth",
  "clay_triangle", "desiccator", "analytical_balance", "muffle_furnace",
  "bath", "crucible",
]);

export function isApparatusType(type: string | undefined): boolean {
  return Boolean(type && APPARATUS_TYPES.has(type));
}
