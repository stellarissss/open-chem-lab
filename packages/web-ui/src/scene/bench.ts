/**
 * bench.ts — 正立面实验台场景（04 §二）
 *
 * 台面 / 柜体 / 常用架。**场景不陈列目录**：试剂满架（30 瓶必然重叠）与器材
 * 常驻（细杆件在 1 px/mm 下不可辨）都已收进柜的抽屉；架上只有玩家收藏的
 * 最多 6 瓶常用试剂，格位由几何保证不重叠（04 §3.2）。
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
import { BENCH, FAVORITE_SLOTS } from "./world";

export interface ShelfReagent {
  compound_id: string;
  label: string;
  formula: string;
  hazard: boolean;
  solutionColor: string | null;
}

/** 常用架上的一个瓶位（世界坐标，供拾取与取用）。 */
export interface ShelfBottle {
  id: string;
  x: number;
  y: number;
  z: number;
}

export interface BenchBuild {
  group: Group;
  /** 收藏瓶子树（收藏变化时只换这一棵，家具不重建） */
  favoriteGroup: Group;
  /** 常驻瓶网格（射线命中后按最近格位换算试剂）；没有收藏时为 null */
  reagentMesh: Mesh | null;
  reagentList: ShelfReagent[];
  bottles: ShelfBottle[];
  /** 器材取用位：柜已经接管取用，这里保留为空 Map（接口不删，避免调用方分支） */
  apparatusSources: Map<string, Vector3>;
}

function boxAt(w: number, h: number, d: number, x: number, y: number, z: number): BoxGeometry {
  return new BoxGeometry(w, h, d).translate(x, y, z);
}

/** 台面 + 柜体 + 背板 + 常用架骨架。 */
function buildFurniture(): Group {
  const group = new Group();
  const { top, cabinet, back, upright, shelf } = BENCH;

  const benchGeo = new RoundedBoxGeometry(top.width, top.thickness, top.depth, 3, 2);
  benchGeo.translate(0, -top.thickness / 2, 0);
  const benchMat = benchMaterial();
  benchMat.color.set("#ffffff");
  benchMat.map = benchSpeckleTexture();
  const bench = new Mesh(benchGeo, benchMat);
  bench.receiveShadow = true;
  bench.castShadow = true;
  group.add(bench);

  // 柜体：4 组门作视觉分格；抽屉是整宽面板，不按组分格（04 §二）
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

  const woodParts: BoxGeometry[] = [];
  const uprightParts: BoxGeometry[] = [];
  for (const sx of [-1, 1]) {
    uprightParts.push(boxAt(upright.section, upright.height, upright.section, sx * (top.width / 2 - upright.inset), upright.height / 2, upright.z));
  }
  for (const y of [shelf.lowerY, shelf.upperY, shelf.topY]) {
    woodParts.push(boxAt(shelf.width, shelf.thickness, shelf.depth, 0, y - shelf.thickness / 2, upright.z));
  }
  woodParts.push(boxAt(shelf.width, 54, 12, 0, shelf.topY - 44, upright.z + shelf.depth / 2 - 6));

  const wood = new Mesh(mergeGeometries(woodParts)!, shelfWoodMaterial());
  wood.castShadow = true;
  wood.receiveShadow = true;
  group.add(wood);
  woodParts.forEach((g) => g.dispose());
  const uprights = new Mesh(mergeGeometries(uprightParts)!, metalMaterial(TOKEN.metal, 0.34));
  uprights.castShadow = true;
  group.add(uprights);
  uprightParts.forEach((g) => g.dispose());

  return group;
}

/** 常用架的 6 个格位：淡色圆底座 + 浅刻编号（空位也要能看出「这里可以放一瓶」）。 */
function buildFavoriteSlots(): Group {
  const group = new Group();
  for (const slot of FAVORITE_SLOTS) {
    // 0.11 在 1600×1000 主视图里等于不存在（V18 要求空位可辨）：加深到 0.18 并收一点半径，
    // 仍是「淡色底座」而不是贴纸
    const pad = new Mesh(new CircleGeometry(48, 40), new MeshBasicMaterial({
      color: new Color("#6f5f42"), transparent: true, opacity: 0.18, depthWrite: false,
    }));
    pad.rotation.x = -Math.PI / 2;
    pad.position.set(slot.x, slot.y + 0.4, BENCH.upright.z);
    group.add(pad);

    const tex = plaqueTexture(slot.label, { width: 128, height: 64, size: 44 });
    // 编号贴在**层板前立面**上，不躺平：7° 俯视下平放的 38×17 mm 铭牌只剩 2 px 线，
    // 空位等于看不见（V18「空位可辨」直接不成立）。立起来的 11 mm 小牌才读得出 01…06。
    const num = new Mesh(new PlaneGeometry(30, 11), new MeshBasicMaterial({
      map: tex, transparent: true, opacity: 0.72, side: DoubleSide, depthWrite: false,
    }));
    num.position.set(slot.x, slot.y - 8.5, BENCH.upright.z + BENCH.shelf.depth / 2 + 0.6);
    group.add(num);
  }
  return group;
}

/** 常用架上的实物瓶：最多 6 瓶，按格心摆放（间距由格位保证，永不重叠）。 */
export function buildFavoritesGroup(reagents: ShelfReagent[]): {
  group: Group;
  mesh: Mesh | null;
  bottles: ShelfBottle[];
} {
  const group = new Group();
  const bottles: ShelfBottle[] = [];
  if (reagents.length === 0) return { group, mesh: null, bottles };

  const shape = reagentBottle250();
  const glassBase = buildGlass(shape);
  const glassParts: ReturnType<typeof glassBase.clone>[] = [];
  const liquidParts: ReturnType<typeof glassBase.clone>[] = [];

  const n = Math.min(reagents.length, FAVORITE_SLOTS.length);
  for (let i = 0; i < n; i++) {
    const r = reagents[i];
    const slot = FAVORITE_SLOTS[i];
    if (!r || !slot) continue;
    const z = BENCH.upright.z;
    bottles.push({ id: r.compound_id, x: slot.x, y: slot.y, z });
    glassParts.push(glassBase.clone().translate(slot.x, slot.y, z));

    // 真实试剂瓶里的无色溶液几乎看不见：**不伪造颜色**，只给液面盘一点点高光几何
    if (r.solutionColor) {
      const liquid = new CylinderGeometry(26, 26, 86, 24).translate(slot.x, slot.y + 46, z);
      liquidParts.push(liquid as unknown as ReturnType<typeof glassBase.clone>);
    }

    const tex = labelTexture(r.label, r.formula, r.hazard);
    const label = new Mesh(new PlaneGeometry(34, 38), new MeshBasicMaterial({
      map: tex, transparent: true, side: DoubleSide,
    }));
    label.position.set(slot.x, slot.y + 46, z + 30.2);
    group.add(label);
  }

  const glassMesh = new Mesh(mergeGeometries(glassParts)!, glassMaterial({ thickness: 3 }));
  glassMesh.castShadow = true;
  glassMesh.receiveShadow = true;
  glassMesh.userData.shelfReagents = true;
  group.add(glassMesh);
  glassParts.forEach((g) => g.dispose());

  if (liquidParts.length) {
    const liquidMat = solutionMaterial(new Color("#dfeae7"), { attenuationDistance: 60 });
    liquidMat.transmission = 0.7;
    const liquidMesh = new Mesh(mergeGeometries(liquidParts)!, liquidMat);
    group.add(liquidMesh);
    liquidParts.forEach((g) => g.dispose());
  }

  return { group, mesh: glassMesh, bottles };
}

export function buildBench(favorites: ShelfReagent[]): BenchBuild {
  const group = new Group();
  group.add(buildFurniture());
  group.add(buildFavoriteSlots());
  const shelf = buildFavoritesGroup(favorites);
  group.add(shelf.group);

  return {
    group,
    favoriteGroup: shelf.group,
    reagentMesh: shelf.mesh,
    reagentList: favorites,
    bottles: shelf.bottles,
    apparatusSources: new Map<string, Vector3>(),
  };
}

/** 由射线命中点找到最近的常用架瓶（合并网格没有实例 id，按格位换算）。 */
export function nearestBottle(bottles: ShelfBottle[], point: Vector3, maxDist = 52): ShelfBottle | null {
  let best: ShelfBottle | null = null;
  let bestD = maxDist;
  for (const b of bottles) {
    const d = Math.hypot(b.x - point.x, b.z - point.z);
    if (d < bestD && point.y >= b.y - 4 && point.y <= b.y + 120) {
      bestD = d;
      best = b;
    }
  }
  return best;
}
