/**
 * burner.ts — 程序化本生灯（apparatus 卡 95×130 mm，04 §三）+ 体积火焰。
 *
 * 火焰是表现层几何（着色器渐变 + 闪烁），加热功率与温度一律来自求解（009 链路）。
 * 顶部加热网承载容器：容器底部落在 BURNER_GRID_Y，杜绝悬空/穿模（04 §二.2）。
 */
import {
  AdditiveBlending, BoxGeometry, Color, ConeGeometry, DoubleSide, Group, LatheGeometry, Mesh,
  NormalBlending,
  MeshBasicMaterial, MeshStandardMaterial, PointLight, ShaderMaterial, TorusGeometry, Vector2,
  Vector3,
} from "three";

/** 加热网（容器支撑面）高度 mm。 */
export const BURNER_GRID_Y = 150;

const flameVertex = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime;
  uniform float uFlicker;
  void main() {
    vUv = uv;
    vec3 p = position;
    float sway = sin(uTime * 7.0 + p.y * 0.8) * 0.6 * (1.0 - uv.y);
    p.x += sway * uFlicker;
    p.z += cos(uTime * 5.3 + p.y * 0.6) * 0.4 * (1.0 - uv.y) * uFlicker;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;

const flameFragment = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime;
  uniform vec3 uOuter;
  uniform vec3 uInner;
  uniform float uIntensity;
  void main() {
    float h = vUv.y;
    // 外焰橙黄、内焰蓝：沿高度混合，底部与顶端透明
    vec3 col = mix(uInner, uOuter, smoothstep(0.05, 0.55, h));
    float body = smoothstep(0.0, 0.16, h) * (1.0 - smoothstep(0.75, 1.0, h));
    float lick = 0.85 + 0.15 * sin(uTime * 9.0 + h * 12.0);
    gl_FragColor = vec4(col, body * lick * uIntensity * 0.85);
  }
`;

export class BurnerObject {
  readonly root = new Group();
  readonly id: string;
  private readonly flame = new Group();
  private readonly light: PointLight;
  private readonly glow: Mesh;
  private readonly flameUniforms = {
    uTime: { value: 0 },
    uFlicker: { value: 1 },
    uIntensity: { value: 1 },
    uOuter: { value: new Color("#f2a23c") },
    uInner: { value: new Color("#5fa8ff") },
  };
  private lit = false;
  private readonly metal: MeshStandardMaterial;

  constructor(id: string) {
    this.id = id;
    this.root.name = `burner:${id}`;
    this.metal = new MeshStandardMaterial({ color: new Color("#5c6165"), roughness: 0.34, metalness: 0.9 });
    const dark = new MeshStandardMaterial({ color: new Color("#2f3336"), roughness: 0.5, metalness: 0.65 });

    // 底座：95 mm 直径、10 mm 高的稳重盘
    const base = new Mesh(new LatheGeometry([
      new Vector2(0, 0), new Vector2(46, 0), new Vector2(47.5, 1.5),
      new Vector2(45, 6), new Vector2(30, 10), new Vector2(20, 12), new Vector2(0, 12),
    ], 48), this.metal);
    base.castShadow = true;
    base.receiveShadow = true;
    this.root.add(base);

    // 灯管：14 mm 外径，带空气孔环
    const tube = new Mesh(new LatheGeometry([
      new Vector2(0, 10), new Vector2(9, 10), new Vector2(9, 22), new Vector2(7.4, 26),
      new Vector2(7.4, 78), new Vector2(8.6, 84), new Vector2(8.6, 86), new Vector2(0, 86),
    ], 40), this.metal);
    tube.castShadow = true;
    this.root.add(tube);

    // 空气孔（深色环带，视觉识别特征）
    const collar = new Mesh(new TorusGeometry(7.6, 1.1, 8, 32).rotateX(Math.PI / 2).translate(0, 30, 0), dark);
    this.root.add(collar);

    // 燃气侧管
    const inlet = new Mesh(new LatheGeometry([
      new Vector2(0, 0), new Vector2(3.2, 0), new Vector2(3.2, 24), new Vector2(0, 24),
    ], 20), this.metal);
    inlet.rotation.z = Math.PI / 2;
    inlet.position.set(16, 20, 0);
    this.root.add(inlet);

    // 加热网：三脚 + 圆环 + 五根横梁，容器坐在 96 mm 处
    const ring = new Mesh(new TorusGeometry(36, 1.3, 8, 48).rotateX(Math.PI / 2).translate(0, BURNER_GRID_Y, 0), this.metal);
    ring.castShadow = true;
    this.root.add(ring);
    for (let i = -2; i <= 2; i++) {
      const bar = new Mesh(new BoxGeometry(72, 1.8, 1.8).translate(0, BURNER_GRID_Y, i * 13), this.metal);
      this.root.add(bar);
    }
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + 0.6;
      const leg = new Mesh(new BoxGeometry(2.4, BURNER_GRID_Y - 12, 2.4)
        .translate(Math.cos(a) * 30, (BURNER_GRID_Y - 12) / 2 + 12, Math.sin(a) * 30), this.metal);
      leg.castShadow = true;
      this.root.add(leg);
    }

    // 火焰：外焰 + 内焰（体积，非贴图）；灯管口 86 → 加热网 150 之间是可见火舌
    this.flame.position.y = 86;
    const outer = new Mesh(
      new ConeGeometry(8.5, 60, 20, 6, true).translate(0, 30, 0),
      new ShaderMaterial({
        uniforms: this.flameUniforms, vertexShader: flameVertex, fragmentShader: flameFragment,
        transparent: true, depthWrite: false, blending: NormalBlending, side: DoubleSide,
      }),
    );
    outer.renderOrder = 6;
    this.flame.add(outer);
    const inner = new Mesh(
      new ConeGeometry(4, 26, 16, 4, true).translate(0, 13, 0),
      new ShaderMaterial({
        uniforms: this.flameUniforms, vertexShader: flameVertex, fragmentShader: flameFragment,
        transparent: true, depthWrite: false, blending: NormalBlending, side: DoubleSide,
      }),
    );
    inner.renderOrder = 7;
    this.flame.add(inner);
    this.glow = new Mesh(
      new ConeGeometry(13, 76, 20, 1, true).translate(0, 38, 0),
      new MeshBasicMaterial({
        color: new Color("#ff9b3d"), transparent: true, opacity: 0,
        blending: AdditiveBlending, depthWrite: false,
      }),
    );
    this.flame.add(this.glow);
    this.flame.visible = false;
    this.root.add(this.flame);

    this.light = new PointLight(new Color("#ffa04a"), 0, 620, 2);
    this.light.position.set(0, 120, 30);
    this.root.add(this.light);
  }

  setTransform(x: number, z: number): void {
    this.root.position.set(x, 0, z);
  }

  setLit(lit: boolean): void {
    this.lit = lit;
    this.flame.visible = lit;
    this.light.intensity = lit ? 90 : 0;
    (this.glow.material as MeshBasicMaterial).opacity = lit ? 0.14 : 0;
  }

  update(timeS: number): void {
    if (!this.lit) return;
    this.flameUniforms.uTime.value = timeS;
    this.flameUniforms.uFlicker.value = 0.8 + 0.2 * Math.sin(timeS * 3.1);
    this.light.intensity = 80 + Math.sin(timeS * 11.0) * 10 + Math.sin(timeS * 5.3) * 6;
  }

  /** 网格世界坐标（容器支撑点）。 */
  gridWorld(target = new Vector3()): Vector3 {
    return this.root.localToWorld(target.set(0, BURNER_GRID_Y, 0));
  }

  pickTargets(): Mesh[] {
    return this.root.children.filter((c): c is Mesh => (c as Mesh).isMesh);
  }
}
