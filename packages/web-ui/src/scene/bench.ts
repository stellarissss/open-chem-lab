/**
 * bench.ts — 正立面实验台场景（04 §二）
 *
 * 台面 / 柜体 / 常用架。**场景不陈列目录**：试剂满架（30 瓶必然重叠）与器材
 * 常驻（细杆件在 1 px/mm 下不可辨）都已收进柜的抽屉；架上只有玩家收藏的
 * 最多 6 瓶常用试剂，格位由几何保证不重叠（04 §3.2）。
 */
import {
  BoxGeometry, BufferGeometry, CircleGeometry, Color, CylinderGeometry, DoubleSide, Group, LatheGeometry, Mesh,
  MeshBasicMaterial, MeshPhysicalMaterial, MeshStandardMaterial, PlaneGeometry, Vector2, Vector3,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import {
  benchDepthTexture, benchMaterial, benchSpeckleTexture, cabinetMaterial, CATEGORY_COLOR,
  contactShadowTexture, glassHighlightTexture, glassMaterial, labelTexture, metalMaterial, panelEdgeTexture,
  plaqueTexture, seamShadowTexture, shelfWoodMaterial,
  solutionMaterial, TOKEN, wallShadowTexture, wallTexture,
} from "./materials";
import {
  buildGlass, glassHighlightBand, reagentBottleAcid, reagentBottleBase, reagentBottleDropper, reagentBottleSalt, wallBand,
  type ReagentBottleShape,
} from "./profiles";
import { BENCH, categoryOfReagent, FAVORITE_SLOTS } from "./world";

export interface ShelfReagent {
  compound_id: string;
  label: string;
  formula: string;
  hazard: boolean;
  solutionColor: string | null;
  /** 试剂类别来源：事实层 reagent_solution.solvent（真溶剂 → 溶剂格），不再靠 id 猜测 */
  solvent?: boolean;
  concentrationMolL?: number;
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
  // 颜色只由材质 color 给（= 令牌 #d9d2c4）；贴图是近白的肌理，不再把颜色藏进贴图里
  const benchMat = benchMaterial();
  benchMat.map = benchSpeckleTexture();
  const bench = new Mesh(benchGeo, benchMat);
  bench.receiveShadow = true;
  bench.castShadow = true;
  group.add(bench);

  // 台面前沿倒角高光（04 §4.1「边缘倒角」）：主光在上前方，2 mm 倒角在正立面
  // 顶端留出一条 1.8 mm 的亮边——没有它，台面前沿只是「色块的下边界」，
  // 读不出板材厚度（P2-7「干净矢量插画」的典型症状）。
  const bevel = new Mesh(
    new PlaneGeometry(top.width, 1.8),
    new MeshBasicMaterial({ color: new Color("#f6f1e4"), transparent: true, opacity: 0.5, depthWrite: false }),
  );
  bevel.position.set(0, -1.0, top.depth / 2 + 0.6);
  bevel.renderOrder = 2;
  group.add(bevel);

  // 台面自后向前的柔和压暗（靠背墙那一带被架体挡光）：只压后 45%，前沿不动
  const benchDepth = new Mesh(
    new PlaneGeometry(top.width, top.depth),
    new MeshBasicMaterial({ map: benchDepthTexture(), transparent: true, depthWrite: false }),
  );
  benchDepth.rotation.x = -Math.PI / 2;
  benchDepth.position.set(0, 0.25, 0);
  benchDepth.renderOrder = 1;
  group.add(benchDepth);

  // 柜体：4 组门作视觉分格；抽屉是整宽面板，不按组分格（04 §二）
  const cabinetParts: BoxGeometry[] = [];
  const metalParts: BoxGeometry[] = [];
  /** 每块门板/抽屉面板正前方的边缘接触阴影片（内缘 AO，见 panelEdgeTexture） */
  const panelParts: PlaneGeometry[] = [];
  const totalW = cabinet.groups * cabinet.groupWidth + (cabinet.groups - 1) * cabinet.gap;
  const startX = -totalW / 2;
  const bodyTop = -top.thickness;
  const bodyZ = cabinet.frontInset - cabinet.depth / 2;
  const frontZ = bodyZ + cabinet.depth / 2 + 1;
  cabinetParts.push(boxAt(totalW, cabinet.height, cabinet.depth - 20, 0, bodyTop - cabinet.height / 2, bodyZ - 10));
  for (let i = 0; i < cabinet.groups; i++) {
    const cx = startX + i * (cabinet.groupWidth + cabinet.gap) + cabinet.groupWidth / 2;
    const w = cabinet.groupWidth - 12;
    const drawerH = cabinet.drawer - 10;
    const drawerCy = bodyTop - 8 - drawerH / 2;
    cabinetParts.push(boxAt(w, drawerH, 18, cx, drawerCy, frontZ - 9));
    panelParts.push(new PlaneGeometry(w, drawerH).translate(cx, drawerCy, frontZ + 0.5));
    const doorTop = bodyTop - cabinet.drawer - 12;
    const doorH = cabinet.door - 12;
    cabinetParts.push(boxAt(w, doorH, 18, cx, doorTop - doorH / 2, frontZ - 9));
    panelParts.push(new PlaneGeometry(w, doorH).translate(cx, doorTop - doorH / 2, frontZ + 0.5));
    metalParts.push(boxAt(7, 130, 7, cx + w / 2 - 40, doorTop - 90, frontZ + 4));
  }
  cabinetParts.push(boxAt(totalW - 40, cabinet.toe, cabinet.depth - 90, 0, bodyTop - cabinet.height + cabinet.toe / 2, bodyZ - 30));

  const cabMesh = new Mesh(mergeGeometries(cabinetParts)!, cabinetMaterial());
  cabMesh.receiveShadow = true;
  cabMesh.castShadow = true;
  group.add(cabMesh);
  cabinetParts.forEach((g) => g.dispose());
  if (panelParts.length) {
    const panel = new Mesh(mergeGeometries(panelParts)!, new MeshBasicMaterial({
      map: panelEdgeTexture(), transparent: true, depthWrite: false, opacity: 0.62,
    }));
    panel.renderOrder = 1;
    group.add(panel);
    panelParts.forEach((g) => g.dispose());
  }
  // 缝的接触阴影：**只做抽屉与柜门之间的横缝（14 mm）**。柜组之间的竖缝（32 mm）
  // 落着材质门禁的柜体探针 (0,−380,41)——那一条缝上再加暗会把「上屏色 vs 令牌」
  // 的 ΔE 从 7 推到 20（实测）；竖缝保留现状（门板 AO 衬出两侧暗边，缝本身略亮）。
  const seamParts: PlaneGeometry[] = [];
  for (let i = 0; i < cabinet.groups; i++) {
    const cx = startX + i * (cabinet.groupWidth + cabinet.gap) + cabinet.groupWidth / 2;
    const seamY = bodyTop - cabinet.drawer - 5;
    // 旋转 90°：贴图的 u 轴（缝内深、两端浅）转到竖直方向，横缝就沿 y 方向衰减
    seamParts.push(new PlaneGeometry(14 + 12, cabinet.groupWidth - 12).rotateZ(Math.PI / 2)
      .translate(cx, seamY, bodyZ + cabinet.depth / 2 + 0.8));
  }
  if (seamParts.length) {
    const seams = new Mesh(mergeGeometries(seamParts)!, new MeshBasicMaterial({
      map: seamShadowTexture(), transparent: true, depthWrite: false, opacity: 1,
    }));
    seams.renderOrder = 1;
    group.add(seams);
    seamParts.forEach((g) => g.dispose());
  }

  // 台面出挑在柜体立面上的接触阴影：贴着柜体上沿的一道软暗（没有它，台面与柜门
  // 是两块贴在一起的色块，谁在谁前面读不出来）
  const cabShade = new Mesh(
    new PlaneGeometry(totalW, 24),
    new MeshBasicMaterial({ map: wallShadowTexture({ fromTop: true }), transparent: true, depthWrite: false, opacity: 0.62 }),
  );
  cabShade.position.set(0, bodyTop - 12, frontZ + 0.7);
  cabShade.renderOrder = 1;
  group.add(cabShade);

  const metalMesh = new Mesh(mergeGeometries(metalParts)!, metalMaterial("#8f969a", 0.28));
  metalMesh.castShadow = true;
  group.add(metalMesh);
  metalParts.forEach((g) => g.dispose());

  // 背板：04 §二 只规定「1600×780×10，提供接触阴影承接面」——是背墙，不是装饰瓷砖墙。
  // 用背景令牌之间的中性墙面 + 极淡竖向拼缝；颜色与色调只从令牌派生（04 §4.3）。
  const wall = wallTexture();
  wall.repeat.set(back.width / 520, 1);
  const wallMat = new MeshStandardMaterial({
    color: new Color("#ffffff"), map: wall, roughness: 0.9, metalness: 0, envMapIntensity: 0.4,
  });
  const backMesh = new Mesh(
    new BoxGeometry(back.width, back.height, back.thickness).translate(0, back.height / 2 - 10, back.z),
    wallMat,
  );
  backMesh.receiveShadow = true;
  group.add(backMesh);

  // 墙脚接触阴影带：背板与台面相交处的柔和暗压（04 §二「接触阴影承接面」）
  const wallShade = new Mesh(
    new PlaneGeometry(back.width, 34),
    new MeshBasicMaterial({ map: wallShadowTexture(), transparent: true, depthWrite: false, opacity: 0.9 }),
  );
  wallShade.position.set(0, 17, back.z + back.thickness / 2 + 0.6);
  wallShade.renderOrder = 1;
  group.add(wallShade);

  // 隔板投在背板上的接触阴影：三层隔板各一条（紧贴板底向下衰减 26 mm）。
  // 主光的阴影贴图在「正面补光占大头」的布光下只剩 1 成的压暗，墙上的这条软影
  // 才是隔板「贴」在墙上的接触感（04 §4.2 接触阴影 0.18–0.25）。
  const shelfShadeTex = wallShadowTexture({ fromTop: true });
  for (const y of [shelf.lowerY, shelf.upperY, shelf.topY]) {
    const strip = new Mesh(
      new PlaneGeometry(shelf.width, 26),
      new MeshBasicMaterial({ map: shelfShadeTex, transparent: true, depthWrite: false, opacity: 0.85 }),
    );
    strip.position.set(0, y - shelf.thickness - 13, back.z + back.thickness / 2 + 0.5);
    strip.renderOrder = 1;
    group.add(strip);
  }

  const woodParts: BoxGeometry[] = [];
  const uprightParts: BoxGeometry[] = [];
  for (const sx of [-1, 1]) {
    uprightParts.push(boxAt(upright.section, upright.height, upright.section, sx * (top.width / 2 - upright.inset), upright.height / 2, upright.z));
  }
  for (const y of [shelf.lowerY, shelf.upperY, shelf.topY]) {
    woodParts.push(boxAt(shelf.width, shelf.thickness, shelf.depth, 0, y - shelf.thickness / 2, upright.z));
  }
  // 顶板前沿的 54 mm 垂檐（旧版的装饰条）已删除：相机中心抬到 140 后它正好落在 HUD 顶条
  // 下沿、且挡在上排瓶正前方（它在 z=−110，瓶子在 z=−244）——后景木条切掉瓶塞是最糟的
  // 一种「裁切」。04 §二 的顶板只规定 1500×12×280 @ y=+750，没有这道檐。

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

/**
 * 常用架上的实物瓶：最多 6 瓶，按格心摆放（间距由格位保证，永不重叠）。
 *
 * P2-1：瓶子按**试剂类别**取瓶型（酸=细口瓶+磨口玻璃塞 / 碱=细口瓶+橡胶塞 /
 * 指示剂=滴瓶+胶头 / 盐·溶剂=标准细口瓶），瓶颈套一圈类别色环（04 §六 类别色，
 * 与抽屉缩略图的 `capColor` 同一套色），瓶身贴**曲面标签**（名称/化学式/类别色带）。
 * 三件东西同时区分：名称、化学式、类别色——与 04 §六「三重区分」同一条规则。
 */
export function buildFavoritesGroup(reagents: ShelfReagent[]): {
  group: Group;
  mesh: Mesh | null;
  bottles: ShelfBottle[];
} {
  const group = new Group();
  const bottles: ShelfBottle[] = [];
  if (reagents.length === 0) return { group, mesh: null, bottles };

  const glassParts: BufferGeometry[] = [];
  const liquidParts: BufferGeometry[] = [];
  const rubberParts: BufferGeometry[] = [];
  const groundParts: BufferGeometry[] = [];
  const shadowParts: BufferGeometry[] = [];
  const highlightParts: BufferGeometry[] = [];

  const n = Math.min(reagents.length, FAVORITE_SLOTS.length);
  for (let i = 0; i < n; i++) {
    const r = reagents[i];
    const slot = FAVORITE_SLOTS[i];
    if (!r || !slot) continue;
    const z = BENCH.upright.z;
    bottles.push({ id: r.compound_id, x: slot.x, y: slot.y, z });

    const cat = categoryOfReagent({ compound_id: r.compound_id, solvent: r.solvent });
    const color = CATEGORY_COLOR[cat];
    const catLabel: Record<string, string> = { acid: "酸", base: "碱", salt: "盐", indicator: "指示剂", solvent: "溶剂" };
    const shape: ReagentBottleShape =
      cat === "acid" ? reagentBottleAcid()
        : cat === "base" ? reagentBottleBase()
          : cat === "indicator" ? reagentBottleDropper()
            : reagentBottleSalt();
    const move = (g: BufferGeometry): BufferGeometry => g.translate(slot.x, slot.y, z);

    glassParts.push(move(buildGlass(shape)));

    // 落地接触阴影（04 §4.2：阴影透明度 0.18–0.25、模糊半径 6–12 mm）：φ60 的瓶子立在
    // 隔板上，玻璃又不写深度——没有这层投影，瓶底是「浮在木纹上的一条线」。
    // 贴图中心 0.85 × 材质 opacity 0.24 = 有效 0.20（在区间内）。
    shadowParts.push(new CircleGeometry(42, 28).rotateX(-Math.PI / 2).translate(slot.x, slot.y + 0.35, z));

    // 瓶塞/瓶帽：磨口玻璃塞（酸/盐）、橡胶塞（碱）、胶头滴管帽（指示剂）
    // 半径一律按 shape.neckOuterR 走——收藏瓶已回到 φ60 × ≤107 的真实比例（见 profiles.ts），
    // 塞子若用写死的毫米数就会比瓶颈还细（φ60 瓶配 φ17 胶头，读成「插了根钉子」）。
    const nr = shape.neckOuterR;
    if (shape.closure === "ground-glass") {
      const stopper = new LatheGeometry([
        new Vector2(0, 0),
        new Vector2(nr * 0.94, 0),
        new Vector2(nr * 1.0, 6),
        new Vector2(nr * 1.3, 6.4),
        new Vector2(nr * 1.38, 10),
        new Vector2(nr * 1.24, 12),
        new Vector2(0, 12.2),
      ], 28).translate(0, shape.closureY - 5, 0);
      groundParts.push(move(stopper));
    } else if (shape.closure === "rubber") {
      const stopper = new LatheGeometry([
        new Vector2(0, 0),
        new Vector2(nr * 0.96, 0),
        new Vector2(nr * 1.02, 6),
        new Vector2(nr * 1.26, 9),
        new Vector2(nr * 1.22, 12),
        new Vector2(nr * 0.9, 13.4),
        new Vector2(0, 13.6),
      ], 28).translate(0, shape.closureY - 4.5, 0);
      rubberParts.push(move(stopper));
    } else {
      // 胶头滴管帽：细颈套 + 乳胶头（全部按 neckOuterR 等比，比例取自真实滴瓶胶头）
      const bulb = new LatheGeometry([
        new Vector2(0, 0),
        new Vector2(nr * 1.16, 0),
        new Vector2(nr * 1.16, 4),
        new Vector2(nr * 1.62, 6),
        new Vector2(nr * 0.94, 9),
        new Vector2(nr * 0.98, 12.4),
        new Vector2(nr * 0.74, 15.4),
        new Vector2(nr * 0.38, 17.2),
        new Vector2(0, 17.6),
      ], 28).translate(0, shape.closureY - 3, 0);
      rubberParts.push(move(bulb));
    }

    // 瓶颈的类别色环（04 §六 类别色）：瓶口下方一圈 4 mm 色带，半径外扩到 nr·1.42，
    // 否则被瓶塞法兰边或肩线吃掉，颜色等于没画。
    const collarR = nr * 1.42;
    const collar = new CylinderGeometry(collarR, collarR, 4, 32, 1, true)
      .translate(slot.x, slot.y + shape.closureY - 2.5, z);
    const collarMesh = new Mesh(collar, new MeshStandardMaterial({
      color: new Color(color), roughness: 0.45, metalness: 0.05,
    }));
    collarMesh.castShadow = true;
    group.add(collarMesh);

    // 瓶内液体：有溶液色才画（无色溶液不伪造颜色，04 §5.3），按瓶身内径装到约六成高
    if (r.solutionColor) {
      const rIn = shape.width_mm / 2 - 5.5;
      const hLiq = Math.min(shape.closureY * 0.62, 58);
      liquidParts.push(new CylinderGeometry(rIn, rIn, hLiq, 28).translate(slot.x, slot.y + 6 + hLiq / 2, z));
    }

    // 曲面标签：贴着瓶身的弧带（不是悬空平板——平板上 52 mm 宽的标签会从 φ60 的瓶身
    // 两侧探出去）。弧 ±1.05 rad（弦 52 mm）绕在**正对相机**的那一侧，高 = labelTop−labelBottom。
    const arcMm = (shape.width_mm / 2) * 2.1;
    const bandTop = shape.labelTopMm;
    const bandBottom = shape.labelBottomMm;
    const bandH = bandTop - bandBottom;
    const labelTex = labelTexture(r.label, r.formula, r.hazard, {
      categoryColor: color, categoryLabel: catLabel[cat],
      // 浓度行来自试剂事实（原先对所有瓶写死 0.1 mol/L，水/油被错标）
      note: r.solvent ? "纯液体" : `${r.concentrationMolL ?? 0.1} mol/L`,
      compact: true, aspect: arcMm / bandH,
    });
    // wallBand 的方位角是 x=cos(a)、z=sin(a)：a=0 朝 +x（右手边）、a=π/2 朝 +z（正对玩家）。
    // 标签必须绕在**正对相机**的那一侧（π/2 ± 1.05），否则在 2.5D 正视图里只剩一条边
    // ——上一版收藏架的贴标就是这个毛病（P2-1「标签模糊」的一半原因）。
    // u 随 a 增大而向右变左，故水平翻转 uv（repeat.x = -1, offset.x = 1），字才不是镜像。
    // v 只取 [bandBottom, bandTop] 这一段（裁掉带底下的空白），不然小瓶上字会被压到底边。
    labelTex.repeat.set(-1, bandTop / bandH);
    labelTex.offset.set(1, -bandBottom / bandH);
    const band = wallBand(shape, {
      offsetMm: 0.6, phiStart: Math.PI / 2 - 1.05, phiLength: 2.1, topMm: bandTop,
    });
    band.translate(slot.x, slot.y, z);
    const label = new Mesh(band, new MeshBasicMaterial({
      map: labelTex, transparent: true, side: DoubleSide, depthWrite: false,
    }));
    label.renderOrder = 4;
    group.add(label);

    // 玻璃高光条（04 §4.1）：与台面器皿同一支贴图、同一套方位（右前侧）。
    // 收藏瓶只有 60 mm 宽，亮带再宽就成了「白条糊瓶身」——沿用 glassHighlightBand 的窄弧。
    highlightParts.push(glassHighlightBand(shape).translate(slot.x, slot.y, z));
  }

  if (highlightParts.length) {
    const hl = new Mesh(mergeGeometries(highlightParts)!, new MeshBasicMaterial({
      map: glassHighlightTexture(), transparent: true, depthWrite: false, side: DoubleSide, opacity: 0.9,
    }));
    hl.renderOrder = 3;
    // layer 1 = 不描边：亮带进轮廓 pass 会被描成两道竖线，整只瓶子像套了个框
    hl.layers.set(1);
    group.add(hl);
    highlightParts.forEach((g) => g.dispose());
  }

  if (shadowParts.length) {
    const shadow = new Mesh(mergeGeometries(shadowParts)!, new MeshBasicMaterial({
      map: contactShadowTexture(), transparent: true, opacity: 0.24, depthWrite: false,
      color: new Color("#2a2418"),
    }));
    shadow.renderOrder = 1;
    group.add(shadow);
    shadowParts.forEach((g) => g.dispose());
  }

  const glassMesh = new Mesh(mergeGeometries(glassParts)!, glassMaterial({ thickness: 3 }));
  glassMesh.castShadow = true;
  glassMesh.receiveShadow = true;
  glassMesh.userData.shelfReagents = true;
  glassMesh.userData.shelfBottles = bottles.length;
  group.add(glassMesh);
  glassParts.forEach((g) => g.dispose());

  if (rubberParts.length) {
    const rubber = new Mesh(mergeGeometries(rubberParts)!, new MeshStandardMaterial({
      color: new Color("#3c3c3c"), roughness: 0.9, metalness: 0,
    }));
    rubber.castShadow = true;
    group.add(rubber);
    rubberParts.forEach((g) => g.dispose());
  }
  if (groundParts.length) {
    const ground = new Mesh(mergeGeometries(groundParts)!, new MeshPhysicalMaterial({
      color: new Color("#dde3e0"), roughness: 0.42, metalness: 0, clearcoat: 0.5,
      clearcoatRoughness: 0.3, transparent: true, opacity: 0.94,
    }));
    ground.castShadow = true;
    group.add(ground);
    groundParts.forEach((g) => g.dispose());
  }

  if (liquidParts.length) {
    // 收藏瓶的装饰液体与台面器皿同一口径（D-017-15）：不用 transmission、不混白；
    // 透光由 opacity 表达。继续写 transmission 会把整瓶推进透射队列，背景叠回后发灰发粉。
    const liquidMat = solutionMaterial(new Color("#dfeae7"), { attenuationDistance: 60 });
    liquidMat.opacity = 0.55;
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
