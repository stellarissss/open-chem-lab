/**
 * bench.ts — 正立面实验台场景（04 §二）：台面 / 柜体 / 两层试剂架 / 分格实物柜。
 *
 * 静态家具按材质合并成少量网格（一次 draw call）；货架瓶按位置合并为单一几何，
 * 保证 04 §九 的 draw call ≤ 150 预算。
 */
import {
  BoxGeometry, CircleGeometry, Color, CylinderGeometry, DoubleSide, Group, Mesh,
  MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, Vector3,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import {
  backsplashTexture, benchMaterial, benchSpeckleTexture, cabinetMaterial, glassMaterial,
  labelTexture, metalMaterial, plaqueTexture, shelfWoodMaterial, solutionMaterial, TOKEN,
} from "./materials";
import { buildGlass, reagentBottle250 } from "./profiles";
import { BENCH, REAGENT_CATEGORIES, SHELF_LOWER_Y, categoryOfReagent } from "./world";

export interface ShelfReagent {
  compound_id: string;
  label: string;
  formula: string;
  hazard: boolean;
  solutionColor: string | null;
}

/** 货架上的一瓶试剂（世界坐标，供拾取与取用）。 */
export interface ShelfBottle {
  id: string;
  x: number;
  y: number;
  z: number;
}

export interface BenchBuild {
  group: Group;
  /** 货架试剂瓶（合并网格）：射线命中后按最近瓶位换算试剂。 */
  reagentMesh: Mesh | null;
  reagentList: ShelfReagent[];
  bottles: ShelfBottle[];
  /** 器材取用位（可拖出）：apparatus_id → 世界位置。 */
  apparatusSources: Map<string, Vector3>;
}

function boxAt(w: number, h: number, d: number, x: number, y: number, z: number): BoxGeometry {
  return new BoxGeometry(w, h, d).translate(x, y, z);
}

/** 台面 + 柜体 + 背板 + 试剂架。 */
function buildFurniture(): Group {
  const group = new Group();
  const { top, cabinet, back, upright, shelf } = BENCH;

  // 台面板：2 mm 倒角（04 §二）
  const benchGeo = new RoundedBoxGeometry(top.width, top.thickness, top.depth, 3, 2);
  benchGeo.translate(0, -top.thickness / 2, 0);
  const benchMat = benchMaterial();
  // 贴图与 color 相乘：底色由贴图提供，材质基色置白，避免二次压暗（否则台面发黑）
  benchMat.color.set("#ffffff");
  benchMat.map = benchSpeckleTexture();
  const bench = new Mesh(benchGeo, benchMat);
  bench.receiveShadow = true;
  bench.castShadow = true;
  group.add(bench);

  // 柜体：4 组，上抽屉 + 柜门 + 踢脚；同材质合并
  const cabinetParts: BoxGeometry[] = [];
  const metalParts: BoxGeometry[] = [];
  const totalW = cabinet.groups * cabinet.groupWidth + (cabinet.groups - 1) * cabinet.gap;
  const startX = -totalW / 2;
  const bodyTop = -top.thickness;
  const bodyZ = cabinet.frontInset - cabinet.depth / 2;
  const frontZ = bodyZ + cabinet.depth / 2 + 1;
  cabinetParts.push(boxAt(totalW, cabinet.height, cabinet.depth - 20, 0, bodyTop - cabinet.height / 2, bodyZ - 10));
  for (let i = 0; i < cabinet.groups; i++) {
    const cx = startX + i * (cabinet.groupWidth + cabinet.gap) + cabinet.groupWidth / 2;
    const w = cabinet.groupWidth - 12;
    cabinetParts.push(boxAt(w, cabinet.drawer - 10, 18, cx, bodyTop - 8 - (cabinet.drawer - 10) / 2, frontZ - 9));
    const doorTop = bodyTop - cabinet.drawer - 12;
    cabinetParts.push(boxAt(w, cabinet.door - 12, 18, cx, doorTop - (cabinet.door - 12) / 2, frontZ - 9));
    metalParts.push(boxAt(120, 7, 7, cx, bodyTop - cabinet.drawer / 2 - 4, frontZ + 4));
    metalParts.push(boxAt(7, 130, 7, cx + w / 2 - 40, doorTop - 90, frontZ + 4));
  }
  cabinetParts.push(boxAt(totalW - 40, cabinet.toe, cabinet.depth - 90, 0, bodyTop - cabinet.height + cabinet.toe / 2, bodyZ - 30));

  const cabMesh = new Mesh(mergeGeometries(cabinetParts)!, cabinetMaterial());
  cabMesh.receiveShadow = true;
  cabMesh.castShadow = true;
  group.add(cabMesh);
  cabinetParts.forEach((g) => g.dispose());

  const metalMesh = new Mesh(mergeGeometries(metalParts)!, metalMaterial("#8f969a", 0.28));
  metalMesh.castShadow = true;
  group.add(metalMesh);
  metalParts.forEach((g) => g.dispose());

  // 背板：釉面方砖护墙板（承接接触阴影、给玻璃提供背景对比、避免大面积空白）
  const tile = backsplashTexture();
  tile.repeat.set(back.width / 150, back.height / 75);
  const backMesh = new Mesh(
    new BoxGeometry(back.width, back.height, back.thickness).translate(0, back.height / 2 - 10, back.z),
    new MeshStandardMaterial({
      color: new Color("#ffffff"), map: tile, roughness: 0.34, metalness: 0, envMapIntensity: 0.6,
    }),
  );
  backMesh.receiveShadow = true;
  group.add(backMesh);

  // 试剂架：两根立柱 + 隔板 + 顶板 + 顶檐（木/金属）
  const woodParts: BoxGeometry[] = [];
  const uprightParts: BoxGeometry[] = [];
  for (const sx of [-1, 1]) {
    uprightParts.push(boxAt(upright.section, upright.height, upright.section, sx * (top.width / 2 - upright.inset), upright.height / 2, upright.z));
  }
  for (const y of [shelf.lowerY, shelf.upperY, shelf.topY]) {
    woodParts.push(boxAt(shelf.width, shelf.thickness, shelf.depth, 0, y - shelf.thickness / 2, upright.z));
  }
  // 顶檐：封住上层隔板与顶板之间的 80 mm 空档，形成完整的柜体顶线
  woodParts.push(boxAt(shelf.width, 62, 12, 0, shelf.topY - 48, upright.z + shelf.depth / 2 - 6));

  const wood = new Mesh(mergeGeometries(woodParts)!, shelfWoodMaterial());
  wood.castShadow = true;
  wood.receiveShadow = true;
  group.add(wood);
  woodParts.forEach((g) => g.dispose());
  const uprights = new Mesh(mergeGeometries(uprightParts)!, metalMaterial(TOKEN.metal, 0.34));
  uprights.castShadow = true;
  group.add(uprights);
  uprightParts.forEach((g) => g.dispose());

  // 分格隔板：下层试剂区（400→640）按分类宽度切分
  const dividers: BoxGeometry[] = [];
  const divH = shelf.upperY - shelf.lowerY - shelf.thickness;
  const divY = (SHELF_LOWER_Y + shelf.upperY) / 2 - shelf.thickness / 2;
  let cursor = -shelf.width / 2 + 10;
  for (const cat of REAGENT_CATEGORIES) {
    dividers.push(boxAt(10, divH, shelf.depth - 20, cursor, divY, upright.z));
    cursor += cat.width;
  }
  dividers.push(boxAt(10, divH, shelf.depth - 20, cursor, divY, upright.z));
  const dividerMesh = new Mesh(mergeGeometries(dividers)!, shelfWoodMaterial());
  dividerMesh.castShadow = true;
  group.add(dividerMesh);
  dividers.forEach((g) => g.dispose());

  // 分类标牌：贴在上层隔板前沿、面向观察者（字号 40 px 贴图 ≈ 14 mm 实高 ≈ 12–13 px）
  let plaqueX = -shelf.width / 2 + 10;
  for (const cat of REAGENT_CATEGORIES) {
    const tex = plaqueTexture(cat.label, { width: 256, height: 64, size: 40 });
    const plaque = new Mesh(new PlaneGeometry(64, 16), new MeshBasicMaterial({
      map: tex, transparent: true, side: DoubleSide, opacity: 0.92,
    }));
    plaque.position.set(plaqueX + cat.width / 2, shelf.upperY - 20, upright.z + shelf.depth / 2 + 0.5);
    group.add(plaque);
    plaqueX += cat.width;
  }

  return group;
}

/** 器材取用区：台面后方的木托盘 + 陈列位（器材本体由 Stage 生成）。 */
function buildApparatusSources(): { group: Group; sources: Map<string, Vector3> } {
  const group = new Group();
  const sources = new Map<string, Vector3>();

  const tray = new Mesh(new RoundedBoxGeometry(600, 3, 190, 2, 2), new MeshStandardMaterial({
    color: new Color("#b9a887"), roughness: 0.7, metalness: 0.02,
  }));
  tray.position.set(-430, 0.9, -190);
  tray.receiveShadow = true;
  group.add(tray);

  // 右侧第二块垫子：仪器区（天平/药匙/玻璃棒/温度计/pH 计）。
  // 仪器要站着，而试剂架上层的净空只有 80 mm——摆上去必然穿板，所以放台面垫上。
  const instrumentTray = new Mesh(new RoundedBoxGeometry(680, 3, 190, 2, 2), new MeshStandardMaterial({
    color: new Color("#8f9a8b"), roughness: 0.78, metalness: 0.02,
  }));
  instrumentTray.position.set(420, 0.9, -190);
  instrumentTray.receiveShadow = true;
  group.add(instrumentTray);

  // 第三条垫子：装置区（011）。铁架台/铁圈/三脚架/石棉网/漏斗/滤纸/胶塞/导管/橡胶管/
  // 水槽/毛玻璃片/肥皂水/抹布——这些没有读数，但要能被拖上台面组装，
  // 所以按「器皿（左）｜仪器（右后）｜装置（前）」三带陈列，占台面前沿。
  const rigTray = new Mesh(new RoundedBoxGeometry(1400, 3, 150, 2, 2), new MeshStandardMaterial({
    color: new Color("#9c8f7a"), roughness: 0.74, metalness: 0.03,
  }));
  rigTray.position.set(0, 0.9, 168);
  rigTray.receiveShadow = true;
  group.add(rigTray);

  const spots: Array<{ id: string; x: number }> = [
    { id: "beaker_250ml", x: -660 },
    { id: "graduated_cylinder_100ml", x: -560 },
    { id: "dropper", x: -492 },
    { id: "bunsen_burner", x: -360 },
    { id: "electronic_balance", x: 190 },
    { id: "spatula", x: 340 },
    { id: "stirring_rod", x: 480 },
    { id: "digital_thermometer", x: 640 },
    { id: "ph_meter_pen", x: 726 },
  ];
  // 装置区落位：按器材宽度累加，不挤在一起（铁架台 200、铁圈 200、水槽 200 最占地方）
  const RIG_LAYOUT: Array<{ id: string; w: number }> = [
    { id: "retort_stand", w: 200 },
    { id: "iron_ring", w: 200 },
    { id: "tripod_stand", w: 130 },
    { id: "wire_gauze", w: 125 },
    { id: "cross_clamp", w: 62 },
    { id: "funnel_60mm", w: 62 },
    { id: "filter_paper_90mm", w: 92 },
    { id: "rubber_stopper_24_29", w: 30 },
    { id: "rubber_stopper_19_26", w: 30 },
    { id: "glass_tube_straight", w: 30 },
    { id: "glass_tube_bent", w: 84 },
    { id: "rubber_tubing", w: 124 },
    { id: "pneumatic_trough", w: 150 },
    { id: "glass_plate_80mm", w: 84 },
    { id: "soap_bottle", w: 48 },
    { id: "cleaning_cloth", w: 124 },
  ];
  {
    const gap = 10;
    const total = RIG_LAYOUT.reduce((sum, it) => sum + it.w + gap, -gap);
    let cursor = -total / 2;
    for (const it of RIG_LAYOUT) {
      const cx = cursor + it.w / 2;
      cursor += it.w + gap;
      sources.set(it.id, new Vector3(cx, 2.2, 168));
      const marker = new Mesh(new CircleGeometry(Math.min(34, it.w / 2 + 4), 24),
        new MeshBasicMaterial({
          color: new Color("#7d6f58"), transparent: true, opacity: 0.1, depthWrite: false,
        }));
      marker.rotation.x = -Math.PI / 2;
      marker.position.set(cx, 2.6, 168);
      group.add(marker);
    }
  }

  for (const spot of spots) {
    sources.set(spot.id, new Vector3(spot.x, 2.2, -190));
    const marker = new Mesh(new CircleGeometry(38, 32), new MeshBasicMaterial({
      color: new Color("#8a7a5c"), transparent: true, opacity: 0.12, depthWrite: false,
    }));
    marker.rotation.x = -Math.PI / 2;
    marker.position.set(spot.x, 2.6, -190);
    group.add(marker);
  }

  const tex = plaqueTexture("器 材", { width: 256, height: 64, size: 38 });
  const plaque = new Mesh(new PlaneGeometry(54, 13), new MeshBasicMaterial({
    map: tex, transparent: true, side: DoubleSide, opacity: 0.66,
  }));
  plaque.position.set(-735, 6, -150);
  const tex2 = plaqueTexture("仪 器", { width: 256, height: 64, size: 38 });
  const plaque2 = new Mesh(new PlaneGeometry(54, 13), new MeshBasicMaterial({
    map: tex2, transparent: true, side: DoubleSide, opacity: 0.66,
  }));
  plaque2.position.set(120, 6, -150);
  plaque.rotation.x = -Math.PI / 2.2;
  group.add(plaque);
  group.add(plaque2);

  return { group, sources };
}

/** 下层试剂架：按分类摆放实物瓶（合并几何 + 各自标签），面向观察者。 */
function buildReagents(reagents: ShelfReagent[]): {
  group: Group;
  mesh: Mesh | null;
  bottles: ShelfBottle[];
} {
  const group = new Group();
  const bottles: ShelfBottle[] = [];
  if (reagents.length === 0) return { group, mesh: null, bottles };

  const shape = reagentBottle250();
  const glassBase = buildGlass(shape);
  const liquidBase = new CylinderGeometry(26, 26, 62, 24);

  const slots = new Map<string, ShelfReagent[]>();
  for (const r of reagents) {
    const cat = categoryOfReagent(r.compound_id);
    const list = slots.get(cat) ?? [];
    list.push(r);
    slots.set(cat, list);
  }

  const glassParts: ReturnType<typeof glassBase.clone>[] = [];
  const liquidParts: ReturnType<typeof liquidBase.clone>[] = [];
  let cursor = -BENCH.shelf.width / 2 + 16;
  for (const cat of REAGENT_CATEGORIES) {
    const list = slots.get(cat.key) ?? [];
    const usable = cat.width - 24;
    list.forEach((r, i) => {
      const step = list.length > 1 ? Math.min(96, usable / (list.length - 1)) : 0;
      const x = cursor + 14 + (list.length > 1 ? i * step : usable / 2);
      const z = BENCH.upright.z + (i % 2 === 0 ? -8 : 8);
      const y = SHELF_LOWER_Y;
      bottles.push({ id: r.compound_id, x, y, z });
      glassParts.push(glassBase.clone().translate(x, y, z));
      liquidParts.push(liquidBase.clone().translate(x, y + 34, z));

      const tex = labelTexture(r.label, r.formula, r.hazard);
      const label = new Mesh(new PlaneGeometry(34, 38), new MeshBasicMaterial({
        map: tex, transparent: true, side: DoubleSide,
      }));
      label.position.set(x, y + 46, z + 30.2);
      group.add(label);
    });
    cursor += cat.width;
  }

  const glassMat = glassMaterial({ thickness: 3 });
  const glassMesh = new Mesh(mergeGeometries(glassParts)!, glassMat);
  glassMesh.castShadow = true;
  glassMesh.receiveShadow = true;
  glassMesh.userData.shelfReagents = true;
  group.add(glassMesh);
  glassParts.forEach((g) => g.dispose());

  // 瓶内存液：无色试剂（真实试剂瓶多为无色溶液），颜色不臆造
  const liquidMat = solutionMaterial(new Color("#dfeae7"), { attenuationDistance: 60 });
  liquidMat.transmission = 0.7;
  const liquidMesh = new Mesh(mergeGeometries(liquidParts)!, liquidMat);
  group.add(liquidMesh);
  liquidParts.forEach((g) => g.dispose());

  return { group, mesh: glassMesh, bottles };
}

export function buildBench(reagents: ShelfReagent[]): BenchBuild {
  const group = new Group();
  group.add(buildFurniture());
  const apparatus = buildApparatusSources();
  group.add(apparatus.group);
  const shelf = buildReagents(reagents);
  group.add(shelf.group);

  return {
    group,
    reagentMesh: shelf.mesh,
    reagentList: reagents,
    bottles: shelf.bottles,
    apparatusSources: apparatus.sources,
  };
}

/** 由射线命中点找到最近的货架瓶（合并网格没有实例 id，按位置换算）。 */
export function nearestBottle(bottles: ShelfBottle[], point: Vector3, maxDist = 46): ShelfBottle | null {
  let best: ShelfBottle | null = null;
  let bestD = maxDist;
  for (const b of bottles) {
    const d = Math.hypot(b.x - point.x, b.z - point.z);
    if (d < bestD && point.y >= b.y - 4 && point.y <= b.y + 118) {
      bestD = d;
      best = b;
    }
  }
  return best;
}
