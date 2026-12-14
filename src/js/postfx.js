// 极简后期（零外部库）：主 RT → RCAS 锐化 → 半分辨率暖色 bloom → 合成到 canvas。
//
// 渲染路径（postfx 开启时）：
//   scene ──> mainRT ──(extract+2×可分离高斯)──> bloomA
//        └──> composite(mainRT + bloomA + vignette) ──> canvas
// 关闭时直接 renderer.render(scene, camera)，与旧直出路径同规。
//
// 色彩约定（three r160）：
//   * WebGL2 + sRGB 输出：mainRT 内部格式固定 RGBA8，并让 offscreen pass 使用
//     texture.colorSpace=sRGB（three 的 isXRRenderTarget 分支）。场景着色器在
//     <colorspace_fragment> 之后还会做 OSB 雾色混合；若 RT 用 SRGB8_ALPHA8 +
//     线性 shader 输出，雾色/叠加混合会换空间。这里改为「shader 内先编码 sRGB，
//     RGBA8 附件原样存储」，与直出画布同规；锐化/bloom/暗角工作在 display 值。
//   * WebGL1：mainRT 用 NoColorSpace（线性 8-bit），合成末尾手动编码；
//     8-bit 线性在暗部会有轻微色带，这是不依赖 EXT_sRGB 的降级折中。
//   * 两条路径的 bloom 阈值/暖色常量都按目标空间换算，观感保持一致。
//
// 资源：mainRT + bloomA + bloomB 三张；resize 走 RenderTarget.setSize()
// （内部 dispose 旧 FBO/纹理）；dispose() 后 renderer.info.memory.textures 回落。

import * as THREE from "../vendor/three.module.js";

const VERTEX = /* glsl */`
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

// 半分辨率亮度阈值提取：2×2 全分辨率箱式下采样后，只保留高光。
const EXTRACT = /* glsl */`
  uniform sampler2D tScene;
  uniform vec2 uFullTexel;
  uniform float uThreshold;
  uniform float uKnee;
  varying vec2 vUv;

  void main() {
    vec2 o = uFullTexel * 0.5;
    vec3 a = texture2D(tScene, vUv + vec2(-o.x, -o.y)).rgb;
    vec3 b = texture2D(tScene, vUv + vec2( o.x, -o.y)).rgb;
    vec3 c = texture2D(tScene, vUv + vec2(-o.x,  o.y)).rgb;
    vec3 d = texture2D(tScene, vUv + vec2( o.x,  o.y)).rgb;
    vec3 col = (a + b + c + d) * 0.25;
    float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
    float w = smoothstep(uThreshold, uThreshold + uKnee, lum);
    gl_FragColor = vec4(col * w, 1.0);
  }
`;

// 两遍可分离高斯（9-tap，sigma≈2.4）；uDir 为半分辨率纹素方向向量。
const BLUR = /* glsl */`
  uniform sampler2D tInput;
  uniform vec2 uDir;
  varying vec2 vUv;

  void main() {
    vec3 c = texture2D(tInput, vUv).rgb * 0.2143;
    c += (texture2D(tInput, vUv + uDir * 1.0).rgb + texture2D(tInput, vUv - uDir * 1.0).rgb) * 0.1961;
    c += (texture2D(tInput, vUv + uDir * 2.0).rgb + texture2D(tInput, vUv - uDir * 2.0).rgb) * 0.1301;
    c += (texture2D(tInput, vUv + uDir * 3.0).rgb + texture2D(tInput, vUv - uDir * 3.0).rgb) * 0.0534;
    c += (texture2D(tInput, vUv + uDir * 4.0).rgb + texture2D(tInput, vUv - uDir * 4.0).rgb) * 0.0133;
    gl_FragColor = vec4(c, 1.0);
  }
`;

// 合成：RCAS（对比度自适应 + 局部 min/max 钳制，无白边振铃）
//       + 暖色 bloom 叠加（只加不减，不抬暗部）
//       + 极轻暗角（storybook）
//       + v2.1 空气透视（远/中/近三层主色薄雾，极低强度；0 额外 draw call）。
const COMPOSITE = /* glsl */`
  uniform sampler2D tScene;
  uniform sampler2D tBloom;
  uniform vec2 uFullTexel;
  uniform float uRcas;
  uniform float uBloom;
  uniform vec3 uBloomColor;
  uniform float uVignette;
  // v2.1 atmosphere（由 atmosphere.js 经 setHaze 写入；eco 时 strength=0）。
  uniform vec3 uHazeFar;
  uniform vec3 uHazeMid;
  uniform vec3 uHazeNear;
  uniform vec3 uHazeBands;
  uniform float uHaze;
  varying vec2 vUv;

  vec3 sharpen(vec3 e, vec3 b, vec3 d, vec3 f, vec3 h) {
    vec3 mn = min(min(b, d), min(e, min(f, h)));
    vec3 mx = max(max(b, d), max(e, max(f, h)));
    // CAS 内核：中心×4 − 四邻域；0.25 归一化。
    vec3 delta = e * 4.0 - (b + d + f + h);
    float contrast = max(mx.r - mn.r, max(mx.g - mn.g, mx.b - mn.b));
    // 高对比线稿少加锐，避免墨线两侧泛白/振铃；低对比的放大软边多加锐。
    float adaptive = 1.0 - smoothstep(0.22, 0.70, contrast);
    vec3 sharp = e + delta * 0.25 * uRcas * adaptive;
    // 关键：结果钳制在本邻域 [min,max]，任何过冲都收回到邻域范围。
    return clamp(sharp, mn, mx);
  }

  void main() {
    vec3 color;
    if (uRcas > 0.0001) {
      vec3 e = texture2D(tScene, vUv).rgb;
      vec3 b = texture2D(tScene, vUv - vec2(0.0, uFullTexel.y)).rgb;
      vec3 d = texture2D(tScene, vUv - vec2(uFullTexel.x, 0.0)).rgb;
      vec3 f = texture2D(tScene, vUv + vec2(uFullTexel.x, 0.0)).rgb;
      vec3 h = texture2D(tScene, vUv + vec2(0.0, uFullTexel.y)).rgb;
      color = sharpen(e, b, d, f, h);
    } else {
      color = texture2D(tScene, vUv).rgb;
    }
    if (uBloom > 0.0001)
      color += texture2D(tBloom, vUv).rgb * uBloomColor * uBloom;
    if (uVignette > 0.0001) {
      float radial = length(vUv - 0.5) * 1.41421356;
      color *= 1.0 - uVignette * smoothstep(0.55, 1.0, radial);
    }
    // 空气透视：只给中间调叠一层极低强度主色，暗部与高光都保持原样
    // （避免把墨线洗灰、也不再制造新的高光裁剪）；权重来自 sceneObj.layers
    // 的 parallax 分档（atmosphere.js 计算）。
    if (uHaze > 0.0001) {
      float top = smoothstep(0.22, 1.0, vUv.y);
      float mid = clamp(1.0 - abs(vUv.y - 0.46) * 1.7, 0.0, 1.0);
      float bottom = smoothstep(0.62, 0.04, vUv.y);
      float wFar = top * uHazeBands.x;
      float wMid = mid * uHazeBands.y;
      float wNear = bottom * uHazeBands.z;
      float wSum = max(1e-4, wFar + wMid + wNear);
      vec3 hz = (uHazeFar * wFar + uHazeMid * wMid + uHazeNear * wNear) / wSum;
      float lum = dot(color, vec3(0.2126, 0.7152, 0.0722));
      float gate = smoothstep(0.12, 0.60, lum) * (1.0 - smoothstep(0.82, 0.98, lum));
      color += hz * (uHaze * 0.028 * gate);
    }
    gl_FragColor = vec4(color, 1.0);
    #ifdef ODIN_LINEAR_TARGET
      // WebGL1 fallback: RT 里是线性 8-bit，这里手动编码到显示空间。
      #include <colorspace_fragment>
    #endif
  }
`;

function clamp01(v, fallback = 0) {
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : fallback;
}

// 线性阈值 → sRGB 显示值（两者只差 gamma；用于 same-as-canvas RT 路径）。
function linearToSrgb(v) {
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

function srgbToLinear(v) {
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function normalizePreset(preset = {}) {
  const bloomFlag = preset.bloom === undefined ? null : !!preset.bloom;
  const bloomN = Math.max(0, Number(preset.bloomStrength) || 0);
  const vignetteFlag = preset.vignette === undefined ? null : !!preset.vignette;
  const vignetteN = Math.max(0, Number(preset.vignetteStrength) || 0);
  return Object.freeze({
    postfx: !!preset.postfx,
    rcas: !!preset.rcas,
    rcasStrength: clamp01(preset.rcasStrength, 0),
    // 显式 false 一定关闭；只给数值时按数值；只给 true 时用低强度默认。
    bloomStrength: bloomFlag === false ? 0 : (bloomN || (bloomFlag ? 0.12 : 0)),
    bloomThreshold: clamp01(preset.bloomThreshold, 0.5),
    vignetteStrength: vignetteFlag === false ? 0 : (vignetteN || (vignetteFlag ? 0.10 : 0)),
  });
}

/**
 * 创建后期实例。同一 renderer 建议只建一个，档位/尺寸都在实例内热切换。
 *
 * @param {import("../vendor/three.module.js").WebGLRenderer} renderer
 * @param {{renderScene?:(scene:object,camera:object)=>void,
 *          renderPass?:(object:object,camera:object)=>void}} [options]
 *   renderScene/renderPass 仅用于自动化注入时绕过被包装的 renderer.render；
 *   正常接线不传，内部直接用 renderer.render。
 * @returns {{
 *   render:(scene:object,camera:object)=>void,
 *   setQuality:(preset:object)=>object,
 *   setHaze:(frame:object)=>void,
 *   setAuxInfo:(provider:(()=>object)|null)=>void,
 *   resize:(w?:number,h?:number,dpr?:number)=>void,
 *   dispose:()=>void,
 *   readonly targets:object, readonly materials:object,
 *   readonly quality:object, readonly passes:number, readonly disposed:boolean,
 *   info:()=>object
 * }}
 */
export function createPostFX(renderer, options = {}) {
  if (!renderer?.isWebGLRenderer) throw new TypeError("createPostFX expects a WebGLRenderer");

  const renderScene = options.renderScene || ((scene, camera) => renderer.render(scene, camera));
  const renderPass = options.renderPass || ((object, camera) => renderer.render(object, camera));

  const useSrgbTarget = renderer.capabilities?.isWebGL2 === true &&
    renderer.outputColorSpace === THREE.SRGBColorSpace;
  // 同画布着色空间路径（only WebGL2 + SRGB output）：场景仍按 display 空间编码
  // 后再存进 RGBA8 附件，这样 onBeforeCompile 里 <colorspace_fragment> 之后的
  // OSB 雾色混合、Additive/Normal 混合与旧直出画布逐字节同规；合成 pass 也就
  // 直接拿 display 值工作，不需要再做一次 gamma 编码。
  const displaySpace = useSrgbTarget;

  const quadScene = new THREE.Scene();
  const quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quadGeometry = new THREE.PlaneGeometry(2, 2);
  const quad = new THREE.Mesh(quadGeometry, null);
  quad.frustumCulled = false;
  quad.matrixAutoUpdate = false;
  quadScene.add(quad);

  const extractMaterial = new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: EXTRACT,
    uniforms: {
      tScene: { value: null },
      uFullTexel: { value: new THREE.Vector2(1, 1) },
      uThreshold: { value: 0.5 },
      uKnee: { value: 0.28 },
    },
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const blurMaterial = new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: BLUR,
    uniforms: {
      tInput: { value: null },
      uDir: { value: new THREE.Vector2(1, 0) },
    },
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const compositeMaterial = new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: COMPOSITE,
    // WebGL1/线性 RT 才在合成末尾再编码；display-space RT 已是 sRGB 值。
    defines: displaySpace ? {} : { ODIN_LINEAR_TARGET: "" },
    uniforms: {
      tScene: { value: null },
      tBloom: { value: null },
      uFullTexel: { value: new THREE.Vector2(1, 1) },
      uRcas: { value: 0.45 },
      uBloom: { value: 0.1 },
      // #ffcf8a：display-space 时用原 sRGB 分量，线性路径用其线性分量。
      uBloomColor: {
        value: displaySpace
          ? new THREE.Color(1.0, 207 / 255, 138 / 255)
          : new THREE.Color(1.0, srgbToLinear(207 / 255), srgbToLinear(138 / 255)),
      },
      uVignette: { value: 0 },
      // 空气透视（atmosphere.js → setHaze）；默认 0，eco/关闭时完全不参与。
      uHazeFar: { value: new THREE.Color(0.60, 0.62, 0.68) },
      uHazeMid: { value: new THREE.Color(0.48, 0.50, 0.55) },
      uHazeNear: { value: new THREE.Color(0.32, 0.34, 0.38) },
      uHazeBands: { value: new THREE.Vector3(0.6, 0.6, 0.6) },
      uHaze: { value: 0 },
    },
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });

  let quality = normalizePreset({ postfx: true, rcas: true, rcasStrength: 0.45, bloomStrength: 0.1 });
  let mainRT = null;
  let bloomA = null;
  let bloomB = null;
  let disposed = false;
  let manualSize = null;
  let passes = 0;
  // v2.1：氛围层计数（光池/粒子）与空气透视参数由 game.js 接线注入。
  let auxInfoProvider = null;

  const sizeVector = new THREE.Vector2();

  function targetSize() {
    if (manualSize) return { w: manualSize.w, h: manualSize.h };
    renderer.getDrawingBufferSize(sizeVector);
    return {
      w: Math.max(1, Math.floor(sizeVector.x)),
      h: Math.max(1, Math.floor(sizeVector.y)),
    };
  }

  function makeTarget(w, h, { srgb, depth, internalFormat = null }) {
    const target = new THREE.WebGLRenderTarget(w, h, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      internalFormat,
      generateMipmaps: false,
      depthBuffer: depth,
      stencilBuffer: false,
      samples: 0, // 主 RT 不做 MSAA：2x 渲染 + 浏览器合成已等效于 SSAA，省显存
      colorSpace: srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace,
    });
    return target;
  }

  function ensureTargets() {
    if (disposed || !quality.postfx) return false;
    const { w, h } = targetSize();
    const bw = Math.max(1, Math.floor(w / 2));
    const bh = Math.max(1, Math.floor(h / 2));
    if (!mainRT) {
      mainRT = makeTarget(w, h, {
        srgb: useSrgbTarget,
        depth: true,
        // internalFormat=RGBA8 让 sRGB 编码在 shader 里完成、附件不再二次转换；
        // isXRRenderTarget 是 three r160 中让 offscreen pass 使用 texture.colorSpace
        // 的唯一公开分支（见 WebGLPrograms outputColorSpace）。仅此两处用来保持
        // 与直出画布一致的混合/雾色空间，不涉及 XR 运行时。
        internalFormat: displaySpace ? "RGBA8" : null,
      });
      if (displaySpace) mainRT.isXRRenderTarget = true;
      bloomA = makeTarget(bw, bh, { srgb: false, depth: false });
      bloomB = makeTarget(bw, bh, { srgb: false, depth: false });
    } else {
      // setSize 内部会 dispose 旧 FBO/纹理，再在下一次绑定重新分配；不累积。
      if (mainRT.width !== w || mainRT.height !== h) mainRT.setSize(w, h);
      if (bloomA.width !== bw || bloomA.height !== bh) bloomA.setSize(bw, bh);
      if (bloomB.width !== bw || bloomB.height !== bh) bloomB.setSize(bw, bh);
    }
    return true;
  }

  function disposeTargets() {
    if (!mainRT && !bloomA && !bloomB) return;
    // 若当前正绑定在本实例的 RT 上，先回默认 framebuffer，避免删掉在用附件。
    const bound = renderer.getRenderTarget?.();
    if (bound && (bound === mainRT || bound === bloomA || bound === bloomB))
      renderer.setRenderTarget(null);
    mainRT?.dispose();
    bloomA?.dispose();
    bloomB?.dispose();
    mainRT = bloomA = bloomB = null;
  }

  function draw(material, target) {
    quad.material = material;
    renderer.setRenderTarget(target);
    renderPass(quadScene, quadCamera);
  }

  function applyUniforms() {
    // 阈值按目标空间换算：display-space RT 里存的是 sRGB 值。
    extractMaterial.uniforms.uThreshold.value = displaySpace
      ? linearToSrgb(quality.bloomThreshold)
      : quality.bloomThreshold;
    compositeMaterial.uniforms.uRcas.value = quality.rcas ? quality.rcasStrength : 0;
    compositeMaterial.uniforms.uBloom.value = quality.postfx ? quality.bloomStrength : 0;
    compositeMaterial.uniforms.uVignette.value = quality.postfx ? quality.vignetteStrength : 0;
  }

  function updateTexelUniforms() {
    if (!mainRT) return;
    extractMaterial.uniforms.uFullTexel.value.set(1 / mainRT.width, 1 / mainRT.height);
    compositeMaterial.uniforms.uFullTexel.value.set(1 / mainRT.width, 1 / mainRT.height);
    blurMaterial.uniforms.uDir.value.set(1 / bloomA.width, 0);
  }

  /**
   * v2.1 空气透视入口。frame 由 atmosphere.haze() 生成：
   * {strength: 0..1, far:[r,g,b], mid:[...], near:[...], bands:[far,mid,near]}
   * 值均为 display 空间（与 display-space RT 同规）。eco 不创建 composite，
   * 因此不会多花任何 GPU 成本。
   */
  function setHaze(frame = {}) {
    const u = compositeMaterial.uniforms;
    u.uHaze.value = clamp01(frame.strength, 0);
    if (frame.far) u.uHazeFar.value.setRGB(frame.far[0], frame.far[1], frame.far[2]);
    if (frame.mid) u.uHazeMid.value.setRGB(frame.mid[0], frame.mid[1], frame.mid[2]);
    if (frame.near) u.uHazeNear.value.setRGB(frame.near[0], frame.near[1], frame.near[2]);
    if (frame.bands) u.uHazeBands.value.set(frame.bands[0], frame.bands[1], frame.bands[2]);
  }

  /** 注入氛围计数（atmosphere.info()）；不影响渲染路径，只用于验收。 */
  function setAuxInfo(provider) {
    auxInfoProvider = typeof provider === "function" ? provider : null;
  }

  function render(scene, camera) {
    if (disposed || !quality.postfx) {
      passes = 0;
      disposeTargets();
      renderScene(scene, camera);
      return;
    }
    if (!ensureTargets()) {
      passes = 0;
      renderScene(scene, camera);
      return;
    }

    applyUniforms();
    updateTexelUniforms();

    const prevTarget = renderer.getRenderTarget?.() ?? null;
    const prevAutoClear = renderer.autoClear;
    const ownInfo = renderer.info?.autoReset;
    if (ownInfo) {
      // 统计一次完整后期链（场景 draw + 各 pass）；否则最后一次 pass 会把场景清零。
      renderer.info.autoReset = false;
      renderer.info.reset();
    }

    try {
      renderer.autoClear = true; // 主 RT 必须清屏
      renderer.setRenderTarget(mainRT);
      renderScene(scene, camera);

      renderer.autoClear = false; // 全屏三角覆盖整个目标，无需清屏
      passes = 1;
      if (quality.bloomStrength > 0.0001) {
        extractMaterial.uniforms.tScene.value = mainRT.texture;
        draw(extractMaterial, bloomA); // 阈值提取 + 半分辨率
        passes++;

        blurMaterial.uniforms.tInput.value = bloomA.texture;
        blurMaterial.uniforms.uDir.value.set(1 / bloomA.width, 0);
        draw(blurMaterial, bloomB); // 水平
        passes++;

        blurMaterial.uniforms.tInput.value = bloomB.texture;
        blurMaterial.uniforms.uDir.value.set(0, 1 / bloomA.height);
        draw(blurMaterial, bloomA); // 垂直
        passes++;
      }

      compositeMaterial.uniforms.tScene.value = mainRT.texture;
      compositeMaterial.uniforms.tBloom.value = bloomA?.texture ?? null;
      draw(compositeMaterial, prevTarget);
      passes++;
    } finally {
      // 任何 shader/尺寸异常都不能把 renderer 留在离屏 target 或关闭清屏的状态。
      renderer.autoClear = prevAutoClear;
      if (ownInfo) renderer.info.autoReset = true;
      renderer.setRenderTarget(prevTarget);
    }
  }

  function setQuality(preset = {}) {
    quality = normalizePreset(preset);
    applyUniforms();
    if (!quality.postfx) {
      disposeTargets();
    } else {
      ensureTargets();
    }
    return quality;
  }

  /**
   * 显式尺寸（CSS 像素 × dpr）。不传/传 0 恢复跟随 renderer drawing buffer。
   * 窗口 resize / 切 dpr 时 game.js 已调用 renderer.setSize，通常无需显式调用。
   */
  function resize(w, h, dpr = renderer.getPixelRatio?.() ?? 1) {
    if (!w || !h) {
      manualSize = null;
    } else {
      manualSize = {
        w: Math.max(1, Math.round(w * dpr)),
        h: Math.max(1, Math.round(h * dpr)),
      };
    }
    if (quality.postfx && !disposed) ensureTargets();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    passes = 0;
    disposeTargets();
    extractMaterial.dispose();
    blurMaterial.dispose();
    compositeMaterial.dispose();
    quadGeometry.dispose();
    quadScene.remove(quad);
    quad.material = null;
  }

  function info() {
    const aux = auxInfoProvider?.() ?? null;
    return {
      disposed,
      enabled: !!quality.postfx && !disposed,
      width: mainRT?.width ?? 0,
      height: mainRT?.height ?? 0,
      bloomWidth: bloomA?.width ?? 0,
      bloomHeight: bloomA?.height ?? 0,
      passes: passes,
      srgbTarget: useSrgbTarget,
      displaySpace,
      quality,
      // v2.1 氛围层（验收字段）：光源实例、粒子实例、空气透视层数。
      lights: aux?.lights ?? 0,
      particles: aux?.particles ?? 0,
      haze: aux?.haze ?? 0,
      atmosphere: aux,
    };
  }

  applyUniforms();

  return Object.freeze({
    render,
    setQuality,
    setHaze,
    setAuxInfo,
    resize,
    dispose,
    info,
    get targets() {
      return Object.freeze({ main: mainRT, bloomA, bloomB });
    },
    get materials() {
      return Object.freeze({
        extract: extractMaterial,
        blur: blurMaterial,
        composite: compositeMaterial,
      });
    },
    get quality() {
      return quality;
    },
    get passes() {
      return passes;
    },
    get disposed() {
      return disposed;
    },
  });
}
