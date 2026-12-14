/**
 * outline.ts — 写实线稿后处理（04 §4.2：深度 + 法线边缘检测，线宽 1 px、墨色 #2a2a28）。
 *
 * 场景先渲染到多重采样 RT；再以「法线 + 线性深度」覆盖材质渲染半分辨率边缘 RT；
 * 最后合成：色彩 + 线稿 + 8% 暗角。关闭后处理即回到纯色彩（降级路径，04 §九）。
 */
import {
  Camera, Color, HalfFloatType, LinearFilter, Mesh, OrthographicCamera, PlaneGeometry,
  Scene, ShaderMaterial, Vector2, WebGLRenderTarget, WebGLRenderer,
} from "three";

const overrideVertex = /* glsl */ `
  varying vec3 vNormal;
  varying float vDepth;
  uniform float uDist;
  uniform float uRange;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vNormal = normalize(normalMatrix * normal);
    vDepth = clamp((-mv.z - (uDist - uRange * 0.5)) / uRange, 0.0, 1.0);
    gl_Position = projectionMatrix * mv;
  }
`;

const overrideFragment = /* glsl */ `
  varying vec3 vNormal;
  varying float vDepth;
  void main() {
    gl_FragColor = vec4(normalize(vNormal) * 0.5 + 0.5, vDepth);
  }
`;

const compositeVertex = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const compositeFragment = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D tScene;
  uniform sampler2D tEdge;
  uniform vec2 uEdgeTexel;
  uniform vec3 uInk;
  uniform float uEdgeOpacity;
  uniform float uVignette;
  uniform float uSaturation;

  /**
   * 线性 → sRGB（OETF）。
   *
   * 这一整块后处理链（主场景 → HalfFloat RT → 本合成 pass → 屏幕）**中间没有
   * 任何一处做输出色彩空间转换**：three 只在渲染到屏幕（currentRenderTarget === null）
   * 时给材质加 colorspace_fragment，而我们的场景是画进 RT 的；本 pass 又是自写
   * ShaderMaterial，不会自动带 linearToOutputTexel。
   * 于是整幅画面一直在「把线性值当 sRGB 直接显示」——中间调被抬亮、饱和被压平，
   * 台面 #d9d2c4 上线后成了 #b1a58e 的淡奶油色，墙与玻璃糊成一片（返修规格 P0-2
   * 「平涂卡通感」的机制性根因，比贴图配色更深一层）。
   * 这里补上标准 OETF：材质色 = 令牌色时，光照中和后成图就是令牌色。
   */
  vec3 lin2srgb(vec3 c) {
    c = clamp(c, 0.0, 1.0);
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
  }

  float edgeAt(vec2 uv) {
    vec2 e = uEdgeTexel;
    vec4 sTl = texture2D(tEdge, uv + vec2(-e.x, -e.y));
    vec4 sTc = texture2D(tEdge, uv + vec2( 0.0, -e.y));
    vec4 sTr = texture2D(tEdge, uv + vec2( e.x, -e.y));
    vec4 sMl = texture2D(tEdge, uv + vec2(-e.x,  0.0));
    vec4 sMr = texture2D(tEdge, uv + vec2( e.x,  0.0));
    vec4 sBl = texture2D(tEdge, uv + vec2(-e.x,  e.y));
    vec4 sBc = texture2D(tEdge, uv + vec2( 0.0,  e.y));
    vec4 sBr = texture2D(tEdge, uv + vec2( e.x,  e.y));
    vec4 sCc = texture2D(tEdge, uv);

    vec3 tl = sTl.rgb, tc = sTc.rgb, tr = sTr.rgb;
    vec3 ml = sMl.rgb, mr = sMr.rgb;
    vec3 bl = sBl.rgb, bc = sBc.rgb, br = sBr.rgb;

    // 法线用 Sobel：只关心朝向突变（棱线、轮廓）
    vec3 gx = (tr + mr * 2.0 + br) - (tl + ml * 2.0 + bl);
    vec3 gy = (bl + bc * 2.0 + br) - (tl + tc * 2.0 + tr);
    float nEdge = smoothstep(0.5, 1.1, length(gx) + length(gy));

    // 深度用拉普拉斯：线性斜面（台面、柜门）二阶导为 0，不会被误判成墨线；
    // 只有真正的深度断裂（轮廓、前后遮挡）才留下 1 px 墨边。
    float lap = abs(4.0 * sCc.a - (sTc.a + sBc.a + sMl.a + sMr.a));
    float dEdge = smoothstep(0.025, 0.085, lap);

    // 轮廓（深度断裂）与内部棱线分开给权重：轮廓是「器型」的载体，按 04 §4.2 的
    // 线宽 1 px、墨色 #2a2a28 给足；内部的折面/接缝轻一档，否则整块柜体被画成
    // 一堆等粗黑线——那正是「卡通描边」而不是「工程线稿」。
    return max(dEdge * 1.0, nEdge * 0.5);
  }

  void main() {
    vec3 col = texture2D(tScene, vUv).rgb;
    // 轻微提高饱和，抵消 ACES/多光源叠色后的灰化（线性空间里做，幅度很小）
    float l = dot(col, vec3(0.299, 0.587, 0.114));
    col = mix(vec3(l), col, uSaturation);

    // 线稿：墨色在**线性空间**混合（ink 是 sRGB#2a2a28 → 线性 0.023），
    // 再整体做 OETF，出来就是 04 §4.2 要求的 1 px #2a2a28。
    float edge = clamp(edgeAt(vUv), 0.0, 1.0);
    col = mix(col, uInk, edge * uEdgeOpacity);

    vec2 p = vUv - 0.5;
    float vig = 1.0 - uVignette * smoothstep(0.35, 0.85, dot(p, p) * 1.6);
    col *= vig;

    gl_FragColor = vec4(lin2srgb(col), 1.0);
  }
`;

export class OutlineComposite {
  private readonly sceneRT: WebGLRenderTarget;
  private readonly edgeRT: WebGLRenderTarget;
  private readonly quadScene = new Scene();
  private readonly quadCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad: Mesh;
  private readonly material: ShaderMaterial;
  private readonly overrideMaterial: ShaderMaterial;
  private readonly edgeScene = new Scene();
  private width = 1;
  private height = 1;
  private enabled = true;
  /** 主场景 pass 的渲染统计（合成 pass 会重置 renderer.info，故在此留存）。 */
  readonly stats = { calls: 0, triangles: 0 };

  constructor(private readonly edgeScale = 1) {
    this.sceneRT = new WebGLRenderTarget(1, 1, {
      type: HalfFloatType, samples: 4, depthBuffer: true,
      minFilter: LinearFilter, magFilter: LinearFilter,
    });
    this.edgeRT = new WebGLRenderTarget(1, 1, {
      type: HalfFloatType, depthBuffer: true,
      minFilter: LinearFilter, magFilter: LinearFilter,
    });
    this.overrideMaterial = new ShaderMaterial({
      vertexShader: overrideVertex,
      fragmentShader: overrideFragment,
      uniforms: { uDist: { value: 7000 }, uRange: { value: 2600 } },
      side: 2,
    });
    this.material = new ShaderMaterial({
      vertexShader: compositeVertex,
      fragmentShader: compositeFragment,
      uniforms: {
        tScene: { value: this.sceneRT.texture },
        tEdge: { value: this.edgeRT.texture },
        uEdgeTexel: { value: new Vector2(1 / 512, 1 / 512) },
        uInk: { value: new Color("#2a2a28") },
        uEdgeOpacity: { value: 0.85 },
        uVignette: { value: 0.08 },
        uSaturation: { value: 1.06 },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new Mesh(new PlaneGeometry(2, 2), this.material);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    this.material.uniforms.uEdgeOpacity!.value = on ? 0.85 : 0;
  }

  get isEnabled(): boolean { return this.enabled; }

  setSize(width: number, height: number): void {
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    this.sceneRT.setSize(this.width, this.height);
    const ew = Math.max(1, Math.floor(this.width * this.edgeScale));
    const eh = Math.max(1, Math.floor(this.height * this.edgeScale));
    this.edgeRT.setSize(ew, eh);
    this.material.uniforms.uEdgeTexel!.value.set(1 / ew, 1 / eh);
  }

  /** 相机距离/范围用于深度归一（正交相机视深有限，用固定范围提高精度）。 */
  setDepthRange(dist: number, range: number): void {
    this.overrideMaterial.uniforms.uDist!.value = dist;
    this.overrideMaterial.uniforms.uRange!.value = range;
  }

  render(renderer: WebGLRenderer, scene: Scene, camera: Camera): void {
    // 粒子层（layer 1）：点精灵没有法线，参与边缘 pass 会被 overrideMaterial 当成
    // 「法线全 0 + 深度突变」的物体，在蒸汽/烟雾上盖出一圈黑点。边缘 pass 只看 layer 0。
    camera.layers.enable(1);

    // 1) 主场景 → 多重采样 RT（透射材质在 RT 内正常工作）
    renderer.setRenderTarget(this.sceneRT);
    renderer.clear(true, true, true);
    renderer.render(scene, camera);
    this.stats.calls = renderer.info.render.calls;
    this.stats.triangles = renderer.info.render.triangles;

    // 2) 法线 + 深度 → 边缘 RT（半分辨率）
    if (this.enabled) {
      const bg = scene.background;
      const env = scene.environment;
      scene.background = null;
      scene.environment = null;
      scene.overrideMaterial = this.overrideMaterial;
      const layerMask = camera.layers.mask;
      camera.layers.set(0);
      renderer.setRenderTarget(this.edgeRT);
      renderer.clear(true, true, true);
      renderer.render(scene, camera);
      camera.layers.mask = layerMask;
      scene.overrideMaterial = null;
      scene.background = bg;
      scene.environment = env;
    }

    // 3) 合成 → 屏幕
    renderer.setRenderTarget(null);
    renderer.clear(true, true, true);
    renderer.render(this.quadScene, this.quadCamera);
  }

  dispose(): void {
    this.sceneRT.dispose();
    this.edgeRT.dispose();
    this.material.dispose();
    this.overrideMaterial.dispose();
    this.quad.geometry.dispose();
  }
}
