/**
 * pour.ts — 倾倒水流柱（04 §七「水流柱半径 1.5–3 mm、连续曲线」）
 *
 * 几何由瓶口到落点实时重建，半径随瞬时流量变化；颜色取自液体本身（求解派生）。
 * 水量与流速来自 benchPhysics 的托里拆利积分，表现层不产生任何数值。
 */
import {
  Color, Mesh, MeshPhysicalMaterial, QuadraticBezierCurve3, TubeGeometry, Vector3,
} from "three";

export class PourStream {
  readonly mesh: Mesh;
  private readonly material: MeshPhysicalMaterial;
  private lastKey = "";
  private readonly from = new Vector3();
  private readonly to = new Vector3();
  private readonly mid = new Vector3();
  private readonly curve = new QuadraticBezierCurve3(new Vector3(), new Vector3(), new Vector3());

  constructor() {
    // 与玻璃同口径：默认不开 transmission（无环境贴图时透射只会把水柱压成灰管子）。
    // 半透明体色 + 强高光，1.5–3 mm 的水柱才有「水」的观感。
    this.material = new MeshPhysicalMaterial({
      color: new Color("#e8f6fa"), transmission: 0, ior: 1.333,
      roughness: 0.05, metalness: 0, transparent: true, opacity: 0.55,
      clearcoat: 1, clearcoatRoughness: 0.04, specularIntensity: 1.2,
      depthWrite: false, envMapIntensity: 1.2,
      attenuationColor: new Color("#eaf6f8"), attenuationDistance: 60,
    });
    this.mesh = new Mesh(new TubeGeometry(this.curve, 16, 2, 8, false), this.material);
    this.mesh.visible = false;
    this.mesh.renderOrder = 5;
    this.mesh.frustumCulled = false;
  }

  setColor(color: Color | null): void {
    const c = color ?? new Color("#eaf6f8");
    this.material.color.copy(c).lerp(new Color("#ffffff"), 0.25);
    this.material.attenuationColor.copy(c);
    // 有颜色（溶液）时水柱更实一些，纯水近透明
    this.material.opacity = color ? 0.72 : 0.5;
  }

  /** 每帧更新：flow mL/s = 0 时隐藏。返回落点世界坐标。 */
  update(from: Vector3, to: Vector3, flowMlS: number, timeS: number): Vector3 {
    this.from.copy(from);
    this.to.copy(to);
    const visible = flowMlS > 0.2;
    this.mesh.visible = visible;
    if (!visible) return this.to;

    // 半径 1.5–3 mm：流量越大水柱越粗（对数压缩，避免细流时跳变）
    const radius = Math.min(3.1, 1.4 + Math.log1p(flowMlS) * 0.55);
    const fall = Math.max(6, this.from.y - this.to.y);
    // 控制点：出口初速略水平 + 重力下坠；横向偏移朝落点方向，
    // 否则从左向右倒时水柱会先反向甩一下再折回（S 形）。
    this.mid.copy(this.from).lerp(this.to, 0.45);
    this.mid.y += fall * 0.08;
    this.mid.x += Math.sign(this.to.x - this.from.x) * 2.5;
    this.curve.v0.copy(this.from);
    this.curve.v1.copy(this.mid);
    this.curve.v2.copy(this.to);
    // 曲线端点被原地改写后必须让弧长缓存失效，否则 TubeGeometry 的 getPointAt
    // 仍按旧映射采样，水柱会塌成一个点。
    (this.curve as unknown as { needsUpdate: boolean }).needsUpdate = true;

    // key 必须覆盖两端全部坐标：只比 y 会让几何停在首次构建时的短曲线上（水柱塌成一小段）
    const key = `${radius.toFixed(2)}:${this.from.x.toFixed(1)},${this.from.y.toFixed(1)},${this.from.z.toFixed(1)}`
      + `:${this.to.x.toFixed(1)},${this.to.y.toFixed(1)},${this.to.z.toFixed(1)}`;
    if (key !== this.lastKey) {
      this.mesh.geometry.dispose();
      this.mesh.geometry = new TubeGeometry(this.curve, 18, radius, 8, false);
      this.lastKey = key;
    }
    void timeS;
    return this.to;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}
