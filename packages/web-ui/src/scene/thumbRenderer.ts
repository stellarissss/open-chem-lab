/**
 * thumbRenderer.ts — 柜卡缩略图同源离屏渲染（04 §六）
 *
 * 复用主场景的 createToolObject / VesselObject / 材质与 RoomEnvironment，
 * 在 72×72 透明画布上正交正立面渲染，实现「唯一来源、材质同源」。
 * 试剂瓶保留液位/颜色/固体堆参数化通道，数据仍来自事实层，不手工定值。
 */
import {
  AmbientLight, Box3, Color, DirectionalLight, HemisphereLight, Mesh,
  MeshStandardMaterial, OrthographicCamera, PMREMGenerator, Scene, TorusGeometry,
  Vector3, WebGLRenderer,
} from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { useLab } from "../lab";
import { createToolObject } from "./factory";
import { VesselObject } from "./vessel";
import { shapeFor } from "./profiles";
import { EMPTY_VISUAL, type VisualState } from "../phenomenaVisual";
import { capColorOf, cssColorOf } from "../labThumbs";

const SIZE = 72;
const cache = new Map<string, string | null>();

let engine: {
  renderer: WebGLRenderer;
  scene: Scene;
  camera: OrthographicCamera;
} | null = null;

function getEngine() {
  if (engine) return engine;
  const renderer = new WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
  renderer.setSize(SIZE, SIZE, false);
  renderer.setPixelRatio(1);
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = "srgb";
  const scene = new Scene();
  const pmrem = new PMREMGenerator(renderer);
  const env = pmrem.fromScene(new RoomEnvironment(), 0.04);
  scene.environment = env.texture;
  scene.environmentIntensity = 0.08;
  pmrem.dispose();
  // 与主场景 setupLights 同一套光比
  scene.add(new AmbientLight(new Color("#f4f4f4"), 0.13));
  scene.add(new HemisphereLight(new Color("#f8f8f8"), new Color("#b8b8b8"), 0.58));
  const key = new DirectionalLight(new Color("#ffffff"), 1.42);
  key.position.set(240, 1700, 640);
  scene.add(key);
  const front = new DirectionalLight(new Color("#ffffff"), 1.32);
  front.position.set(120, 260, 1600);
  scene.add(front);
  const camera = new OrthographicCamera(-1, 1, 1, -1, 1, 10000);
  camera.position.set(0, 0, 2000);
  camera.lookAt(0, 0, 0);
  engine = { renderer, scene, camera };
  return engine;
}

/** 将对象置于正交相机视野正中，保留 8% 边距；透明底直接输出 PNG dataURL。 */
function capture(root: import("three").Object3D): string | null {
  const { renderer, scene, camera } = getEngine();
  scene.add(root);
  const box = new Box3().setFromObject(root);
  if (box.isEmpty()) { scene.remove(root); return null; }
  const center = box.getCenter(new Vector3());
  const size = box.getSize(new Vector3());
  const thin = Math.min(size.x, size.y) < 14 || Math.max(size.x, size.y) / Math.max(1, Math.min(size.x, size.y)) > 3.5;
  // 72 px 卡片没有主场景的边缘线稿与高光带：给透明/浅色材质临时副本提不透明度、
  // 压暗体色，否则细线件与双面玻璃在浅色卡片上几乎不可见（不修改共享材质）。
  const swapped: Array<{ mesh: import("three").Mesh; original: unknown }> = [];
  root.traverse((o) => {
    const mesh = o as import("three").Mesh;
    if (!mesh.isMesh || !mesh.material) return;
    const mat = mesh.material as import("three").MeshPhysicalMaterial;
    if (!mat.color) return;
    const isGlass = Boolean(mat.userData?.isGlass && mat.transparent);
    const isTranslucent = mat.transparent && (mat.opacity ?? 1) < 0.85;
    const luma = 0.2126 * mat.color.r + 0.7152 * mat.color.g + 0.0722 * mat.color.b;
    const pale = !mat.transparent && luma > 0.7;
    if (!isGlass && !isTranslucent && !pale && !thin) return;
    const enhanced = mat.clone();
    if (isGlass) enhanced.opacity = thin ? 0.58 : 0.46;
    else if (isTranslucent) enhanced.opacity = Math.max(mat.opacity ?? 0.5, thin ? 0.7 : 0.62);
    const shade = isGlass ? (thin ? 0.68 : 0.78)
      : isTranslucent ? 0.72
      : thin ? 0.74 : 0.84;
    enhanced.color.multiplyScalar(shade);
    swapped.push({ mesh, original: mat });
    mesh.material = enhanced;
  });
  root.position.sub(center);
  const span = Math.max(size.x, size.y, 1) * 1.16;
  camera.left = -span / 2;
  camera.right = span / 2;
  camera.top = span / 2;
  camera.bottom = -span / 2;
  camera.updateProjectionMatrix();
  renderer.clear(true, true, true);
  renderer.render(scene, camera);
  const url = renderer.domElement.toDataURL("image/png");
  scene.remove(root);
  for (const s of swapped) {
    (s.mesh.material as import("three").Material).dispose();
    s.mesh.material = s.original as import("three").Material;
  }
  return url;
}

function rgbaOf(css: string | null | undefined): VisualState["liquid"] {
  const s = cssColorOf(css);
  if (!s) return null;
  const c = new Color(s).convertLinearToSRGB();
  return [Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255), 0.78];
}

/** 器材缩略图：与主场景同一 ApparatusObject / ToolObject / VesselObject 工厂。 */
export function apparatusThumb(apparatusId: string): string | null {
  const key = `app:${apparatusId}`;
  if (cache.has(key)) return cache.get(key)!;
  let url: string | null = null;
  try {
    const obj = createToolObject(apparatusId, `thumb-${apparatusId}`);
    if (obj) {
      url = capture(obj.root);
    } else {
      // 玻璃器皿/容器类：主场景由 VesselObject 渲染，缩略图走同源构造
      const ap = useLab.getState().apparatus.find((a) => a.apparatus_id === apparatusId);
      if (ap) {
        const card = { render: ap.render, physics: ap.physics };
        const shape = shapeFor(apparatusId, ap.capacity_mL, card);
        const vessel = new VesselObject({
          id: `thumb-${apparatusId}`, apparatusId, shape,
          label: "", formula: "", hazard: false, showLabel: false,
          capacityMl: shape.capacity_mL,
          graduations: ap.graduations,
          material: ap.physics?.material,
        });
        url = capture(vessel.root);
      }
    }
  } catch {
    url = null;
  }
  cache.set(key, url);
  return url;
}

function bottleVisual(opts: { capacityMl: number; volumeMl: number; color: string | null; category?: string; solid?: boolean }): VesselObject {
  const apparatusId = opts.solid ? "wide_mouth_bottle_250ml" : "narrow_mouth_bottle_250ml";
  const ap = useLab.getState().apparatus.find((a) => a.apparatus_id === apparatusId);
  const shape = shapeFor(apparatusId, opts.capacityMl, ap ? {
    width_mm: ap.render?.width_mm, height_mm: ap.render?.height_mm,
    wall_thickness_mm: ap.physics?.wall_thickness_mm,
  } as never : undefined);
  const vessel = new VesselObject({
    id: `thumb-${apparatusId}`, apparatusId, shape,
    label: "", formula: "", hazard: false, showLabel: false,
    capacityMl: shape.capacity_mL,
  });
  // 类别色环与主场景收藏瓶同口径：试剂靠「名称 + 化学式 + 类别色环」三重区分
  const ring = new Mesh(
    new TorusGeometry(shape.mouthRadius_mm + 1.1, 1.5, 8, 32).rotateX(Math.PI / 2),
    new MeshStandardMaterial({ color: capColorOf(opts.category ?? ""), roughness: 0.52, metalness: 0.05 }),
  );
  ring.position.y = shape.height_mm * 0.83;
  vessel.root.add(ring);
  if (opts.solid) {
    vessel.setSolids(shape.width_mm * 0.34, shape.height_mm * 0.22, cssColorOf(opts.color) ?? "#e4e1d8");
  } else {
    const visual: VisualState = { ...EMPTY_VISUAL, liquid: rgbaOf(opts.color), absorbance: 0.28 };
    vessel.applyState(opts.volumeMl, visual, 298.15);
  }
  return vessel;
}

/** 试剂瓶缩略图：液位与颜色来自事实层参数，与主场景同一 VesselObject。 */
export function reagentThumb(opts: { capacityMl: number; volumeMl: number; color: string | null; category: string }): string | null {
  const key = `reagent:${opts.capacityMl}:${Math.round(opts.volumeMl)}:${opts.color ?? ""}:${opts.category}`;
  if (cache.has(key)) return cache.get(key)!;
  let url: string | null = null;
  try { url = capture(bottleVisual(opts).root); } catch { url = null; }
  cache.set(key, url);
  return url;
}

/** 固体广口瓶缩略图：固体颜色来自事实层 solid.color。 */
export function solidThumb(opts: { color: string }): string | null {
  const key = `solid:${opts.color}`;
  if (cache.has(key)) return cache.get(key)!;
  let url: string | null = null;
  try {
    url = capture(bottleVisual({ capacityMl: 250, volumeMl: 0, color: opts.color, solid: true }).root);
  } catch { url = null; }
  cache.set(key, url);
  return url;
}
