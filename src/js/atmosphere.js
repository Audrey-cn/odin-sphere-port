// v2.1 Wave 1 · 绘本光影与氛围粒子（storybook/balanced）。
//
// 证据等级：
//  * 光源位置来自运行时真实对象（phozon 晶体 / 技能 burst / 投射物 / 主角自身），
//    魔晶主色来自 book-theme.js（docs/136 §5）——属于 A/B 混合：
//    位置为 A（运行时数据），发光强度与半径是 B（网页适配，原版无对应参数表）。
//  * 火把/环境灯：本作 2D 场景没有可在运行时取位置的灯对象（scene-loader 只产出
//    quad/atlas），因此明确降级为 0 个，不伪造第 9 个光源。见 docs/137 v2.1 追加节。
//  * 空气透视按 sceneObj.layers[].k（parallax follow 系数）分远/中/近三档，
//    在 postfx composite 内做极低强度主色混合（0 额外 draw call）。
//    它是屏幕空间近似，不是逐层材质雾：逐层雾需要改 scene-loader（只读域），
//    所以该效果标 B（网页适配），强度上限 6%。
//  * 粒子：单 InstancedMesh（1 draw call），≤80 实例；样式按章节 family 选择。
//
// eco：level=0 时两个 mesh 都 visible=false，update 直接返回，0 draw call、0 状态写入。

import * as THREE from "../vendor/three.module.js";
import {BOOK_THEMES, resolveBookTheme} from "./book-theme.js";

const MAX_LIGHTS = 8;
const MAX_PARTICLES = 80;

// 画质档 → 氛围强度。eco 必须为 0；数值与 quality.js 的档位同步。
const QUALITY_LEVEL = Object.freeze({ eco: 0, balanced: 1, storybook: 2 });

// 五主角魔晶色（display 空间手工解析，避免 ColorManagement 把 hex 转成线性值，
// 与 postfx 的 display-space RT 保持同一编码空间）。
function rgbOf(hex) {
  const n = parseInt(String(hex).replace(/^#/, ""), 16);
  if (!Number.isFinite(n)) return [1, 1, 1];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
const HERO_RGB = Object.freeze(Object.fromEntries(
  Object.entries(BOOK_THEMES).map(([key, theme]) => [key, rgbOf(theme.accent)]),
));

// 章节 family（routes.json 的 chapter 形如 "1_Valentine"）→ 场景类型。
// family 来自数据（A）；颜色与粒子密度是美术适配（B）。
const FAMILY_STYLE = Object.freeze({
  Valentine: {
    key: "battle",
    haze: { far: [0.78, 0.58, 0.46], mid: [0.68, 0.47, 0.36], near: [0.52, 0.35, 0.27] },
    particle: { colors: ["#ffb066", "#ff8a4a", "#ffd88a"], size: [1.7, 4.6], vx: [-10, 10], vy: [14, 48], alpha: 0.72 },
  },
  Elrit: {
    key: "forest",
    haze: { far: [0.60, 0.72, 0.55], mid: [0.46, 0.58, 0.38], near: [0.32, 0.42, 0.26] },
    particle: { colors: ["#ffe9a8", "#d8f0b0", "#fff6d0"], size: [2.0, 5.0], vx: [-6, 10], vy: [2, 8], alpha: 0.5 },
  },
  Titania: {
    key: "forest",
    haze: { far: [0.60, 0.72, 0.55], mid: [0.46, 0.58, 0.38], near: [0.32, 0.42, 0.26] },
    particle: { colors: ["#ffe9a8", "#d8f0b0", "#fff6d0"], size: [2.0, 5.0], vx: [-6, 10], vy: [2, 8], alpha: 0.5 },
  },
  Ringford: {
    key: "village",
    haze: { far: [0.82, 0.74, 0.55], mid: [0.68, 0.58, 0.40], near: [0.48, 0.38, 0.25] },
    particle: { colors: ["#fff2cf", "#ffe0b0", "#ffd9e0"], size: [2.2, 5.4], vx: [-3, 6], vy: [0.5, 3], alpha: 0.45 },
  },
  Endelphia: {
    key: "swamp",
    haze: { far: [0.42, 0.36, 0.60], mid: [0.30, 0.50, 0.42], near: [0.16, 0.34, 0.26] },
    particle: { colors: ["#a6ffe0", "#7ff0d0", "#c8a8ff"], size: [2.2, 5.6], vx: [-4, 4], vy: [1, 5], alpha: 0.5 },
  },
  Nebulapolis: {
    key: "dark",
    haze: { far: [0.48, 0.56, 0.78], mid: [0.32, 0.40, 0.66], near: [0.16, 0.20, 0.40] },
    particle: { colors: ["#c496ff", "#8fa6ff", "#e0d6ff"], size: [1.7, 4.1], vx: [-3, 3], vy: [2, 10], alpha: 0.45 },
  },
  Winterhorn: {
    key: "snow",
    haze: { far: [0.72, 0.82, 0.94], mid: [0.56, 0.66, 0.80], near: [0.36, 0.46, 0.62] },
    particle: { colors: ["#e8f4ff", "#bcd8ff"], size: [1.6, 4.0], vx: [-16, -8], vy: [-18, -6], alpha: 0.55 },
  },
  Volkenon: {
    key: "ember",
    haze: { far: [0.76, 0.50, 0.36], mid: [0.64, 0.38, 0.28], near: [0.46, 0.25, 0.18] },
    particle: { colors: ["#ffb066", "#ff8a4a", "#ffd88a"], size: [1.7, 4.6], vx: [-10, 10], vy: [14, 48], alpha: 0.72 },
  },
  Home: {
    key: "village",
    haze: { far: [0.82, 0.74, 0.55], mid: [0.68, 0.58, 0.40], near: [0.48, 0.38, 0.25] },
    particle: { colors: ["#fff2cf", "#ffe0b0", "#ffd9e0"], size: [2.2, 5.4], vx: [-3, 6], vy: [0.5, 3], alpha: 0.45 },
  },
});
const NEUTRAL_STYLE = Object.freeze({
  key: "neutral",
  haze: { far: [0.60, 0.62, 0.68], mid: [0.48, 0.50, 0.55], near: [0.32, 0.34, 0.38] },
  particle: { colors: ["#f2eee2", "#d8d2c4"], size: [1.4, 3.6], vx: [-4, 6], vy: [1, 4], alpha: 0.4 },
});

// Scene id 兜底（非 campaign 的 debug 房没有 room.chapter）。
function styleFor(family, sceneId) {
  const clean = String(family ?? "").split("_").pop()?.trim();
  if (FAMILY_STYLE[clean]) return FAMILY_STYLE[clean];
  const id = String(sceneId ?? "").toLowerCase();
  if (/^area04|^area12/.test(id)) {
    // Area04 是 Valentine 的战场废墟；Area12 的第一段是 Nebulapolis 暗城。
    return id.startsWith("area12") ? FAMILY_STYLE.Nebulapolis : FAMILY_STYLE.Valentine;
  }
  if (/^area06|^area56|^area54_a/.test(id)) return FAMILY_STYLE.Elrit;
  if (/^area51|^area01_14/.test(id)) return FAMILY_STYLE.Endelphia;
  if (/^area53|^area44/.test(id)) return FAMILY_STYLE.Nebulapolis;
  return NEUTRAL_STYLE;
}

const LIGHT_VERT = /* glsl */`
  attribute vec2 aCenter;
  attribute float aSize;
  attribute vec3 aColor;
  attribute float aStrength;
  varying vec2 vQ;
  varying vec3 vColor;
  varying float vStrength;
  void main() {
    vQ = position.xy;
    vColor = aColor;
    vStrength = aStrength;
    vec3 p = vec3(aCenter.x + position.x * aSize, aCenter.y + position.y * aSize, 0.0);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;

const LIGHT_FRAG = /* glsl */`
  varying vec2 vQ;
  varying vec3 vColor;
  varying float vStrength;
  void main() {
    float d = length(vQ) * 2.0;
    float core = smoothstep(1.0, 0.0, d);
    // 三次方：中心亮、边缘长尾；叠加总量由 JS 端全局上限压住，避免过曝。
    float a = core * core * core;
    gl_FragColor = vec4(vColor, a * vStrength);
  }
`;

const PARTICLE_VERT = /* glsl */`
  attribute vec2 aPos;
  attribute float aSize;
  attribute vec3 aColor;
  attribute float aAlpha;
  attribute float aPhase;
  uniform float uTime;
  varying vec2 vQ;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vQ = position.xy;
    vColor = aColor;
    // 呼吸式闪烁：不改变位置，只改透明度，保持 1 draw call。
    float twinkle = 0.72 + 0.28 * sin(uTime * 1.6 + aPhase * 6.2831853);
    vAlpha = aAlpha * twinkle;
    vec3 p = vec3(aPos + position.xy * aSize, 0.0);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;

const PARTICLE_FRAG = /* glsl */`
  varying vec2 vQ;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    float d = length(vQ) * 2.0;
    float core = smoothstep(1.0, 0.05, d);
    float a = core * core;
    gl_FragColor = vec4(vColor, a * vAlpha * 0.5);
  }
`;

function makeQuadGeometry(instanced, attributes) {
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute([
    -0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0,
  ], 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  geo.instanceCount = 0;
  for (const [name, size, itemSize] of attributes) {
    const attr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PARTICLES * size * itemSize), itemSize);
    attr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute(name, attr);
  }
  return geo;
}

const rand = (a, b) => a + Math.random() * (b - a);

/**
 * @param {object} scene three.js Scene
 * @param {object} camera 正交相机（与 sceneObj.update 使用同一 camX/camY）
 */
export function createAtmosphere(scene, camera) {
  if (!scene?.isScene) throw new TypeError("createAtmosphere expects a Scene");
  if (!camera?.isCamera) throw new TypeError("createAtmosphere expects a Camera");

  let level = 1;
  let enabled = true;
  let disposed = false;

  // ---- 光池（≤8，单 draw call） ----
  const lightGeo = makeQuadGeometry(true, [
    ["aCenter", 2, 2], ["aSize", 1, 1], ["aColor", 3, 3], ["aStrength", 1, 1],
  ]);
  const lightAttr = {
    center: lightGeo.getAttribute("aCenter"),
    size: lightGeo.getAttribute("aSize"),
    color: lightGeo.getAttribute("aColor"),
    strength: lightGeo.getAttribute("aStrength"),
  };
  const lightMat = new THREE.ShaderMaterial({
    vertexShader: LIGHT_VERT,
    fragmentShader: LIGHT_FRAG,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const lightMesh = new THREE.Mesh(lightGeo, lightMat);
  lightMesh.frustumCulled = false;
  lightMesh.renderOrder = 120000;
  lightMesh.visible = false;
  scene.add(lightMesh);

  // ---- 粒子（≤80，单 draw call） ----
  const particleGeo = makeQuadGeometry(true, [
    ["aPos", 2, 2], ["aSize", 1, 1], ["aColor", 3, 3], ["aAlpha", 1, 1], ["aPhase", 1, 1],
  ]);
  const particleAttr = {
    pos: particleGeo.getAttribute("aPos"),
    size: particleGeo.getAttribute("aSize"),
    color: particleGeo.getAttribute("aColor"),
    alpha: particleGeo.getAttribute("aAlpha"),
    phase: particleGeo.getAttribute("aPhase"),
  };
  const particleMat = new THREE.ShaderMaterial({
    vertexShader: PARTICLE_VERT,
    fragmentShader: PARTICLE_FRAG,
    uniforms: { uTime: { value: 0 } },
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const particleMesh = new THREE.Mesh(particleGeo, particleMat);
  particleMesh.frustumCulled = false;
  particleMesh.renderOrder = 130000;
  particleMesh.visible = false;
  scene.add(particleMesh);

  // 屏幕分层视差偏移（世界单位，相对相机中心）。kp 越小越“远”。
  const px = new Float32Array(MAX_PARTICLES);
  const py = new Float32Array(MAX_PARTICLES);
  const pvx = new Float32Array(MAX_PARTICLES);
  const pvy = new Float32Array(MAX_PARTICLES);
  const pk = new Float32Array(MAX_PARTICLES);
  const pphase = new Float32Array(MAX_PARTICLES);
  const psize = new Float32Array(MAX_PARTICLES);
  const palpha = new Float32Array(MAX_PARTICLES);

  let particleCount = 0;
  let lastFamilyKey = "";
  let lastCx = 0;
  let lastCy = 0;
  let lastNow = performance.now();
  let elapsed = 0;
  let lightCount = 0;
  let familyKey = "neutral";

  // ---- 空气透视（postfx composite 消费） ----
  let style = NEUTRAL_STYLE;
  let hazeColors = {};
  let hazeBands = [0.6, 0.6, 0.6];
  // Never pin the previous room graph while eco skips update() entirely.
  const bandsByRoom = new WeakMap();
  function resetHaze() {
    hazeBands = [0.6,0.6,0.6];
    hazeBridge.bands = hazeBands;
    hazeBridge.strength = 0;
  }
  const hazeBridge = {
    strength: 0,
    far: style.haze.far,
    mid: style.haze.mid,
    near: style.haze.near,
    bands: hazeBands,
  };

  function bandStats(layers) {
    const cached = bandsByRoom.get(layers);
    if (cached) { hazeBands=cached; return; }
    if (!Array.isArray(layers) || !layers.length) {
      hazeBands = [0.6, 0.6, 0.6];
      return;
    }
    let far = 0, mid = 0, near = 0, n = 0;
    for (const l of layers.logicalBands ?? layers) {
      const k = Number(typeof l === 'number' ? l : l?.k);
      if (!Number.isFinite(k)) continue;
      n++;
      if (k < 0.30) far++;
      else if (k < 0.65) mid++;
      else near++;
    }
    if (!n) { hazeBands = [0.6, 0.6, 0.6]; return; }
    // 占比 → 0.6..1.4 影响系数；三层占比不会同时为 0。
    hazeBands = [0.6 + 0.8 * (far / n), 0.6 + 0.8 * (mid / n), 0.6 + 0.8 * (near / n)];
    bandsByRoom.set(layers, hazeBands);
  }

  function reseedParticles(viewW, viewH, cx, cy) {
    const p = style.particle;
    const full = level >= 2;
    particleCount = full ? MAX_PARTICLES : level === 1 ? 48 : 0;
    particleMesh.visible = particleCount > 0;
    particleGeo.instanceCount = particleCount;
    const halfW = Math.max(1, viewW) / 2 + 90;
    const halfH = Math.max(1, viewH) / 2 + 90;
    const palette = p.colors.map(rgbOf);
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const depth = Math.random();
      const kp = depth < 0.34 ? 0.4 : depth < 0.68 ? 0.7 : 1.0;
      pk[i] = kp;
      // 近景略大/略亮，远景略小/略淡：与视差一起构成纵深。
      const nearBoost = 0.78 + 0.45 * kp;
      psize[i] = rand(p.size[0], p.size[1]) * nearBoost;
      palpha[i] = p.alpha * (0.75 + 0.25 * kp);
      px[i] = rand(-halfW, halfW);
      py[i] = rand(-halfH, halfH);
      pvx[i] = rand(p.vx[0], p.vx[1]);
      pvy[i] = rand(p.vy[0], p.vy[1]);
      pphase[i] = rand(0, 1);
      const c = palette[i % palette.length];
      particleAttr.color.setXYZ(i, c[0], c[1], c[2]);
      particleAttr.size.setX(i, psize[i]);
      particleAttr.alpha.setX(i, palpha[i]);
      particleAttr.phase.setX(i, pphase[i]);
      particleAttr.pos.setXY(i, cx + px[i], cy + py[i]);
    }
    particleAttr.color.needsUpdate = true;
    particleAttr.size.needsUpdate = true;
    particleAttr.alpha.needsUpdate = true;
    particleAttr.phase.needsUpdate = true;
    particleAttr.pos.needsUpdate = true;
    lastCx = cx;
    lastCy = cy;
  }

  function setStyle(family, sceneId) {
    style = styleFor(family, sceneId);
    familyKey = style.key;
    hazeColors = style.haze;
    if (familyKey !== lastFamilyKey) {
      lastFamilyKey = familyKey;
      reseedParticles(stateCache.viewW, stateCache.viewH, stateCache.cx, stateCache.cy);
    }
  }

  const stateCache = { viewW: 800, viewH: 450, cx: 0, cy: 0 };
  const heroColor = [1, 1, 1];

  function collectLights(input) {
    const out = [];
    const h = HERO_RGB[resolveBookTheme(input.charId)] || HERO_RGB.gwen;
    heroColor[0] = h[0]; heroColor[1] = h[1]; heroColor[2] = h[2];
    const view = Math.max(1, input.viewW);
    const viewH = Math.max(1, input.viewH);
    const onScreen = (x, y) =>
      Math.abs(x - input.cameraX) < view / 2 + 260 &&
      Math.abs(y - input.cameraY) < viewH / 2 + 260;

    // 技能 burst 优先（最亮、最短命），其次投射物，再次晶体，最后主角柔光。
    for (const s of input.sources || []) {
      if (s.kind === "skill" && Number.isFinite(s.x) && Number.isFinite(s.y) && onScreen(s.x, s.y))
        out.push({ kind: "skill", x: s.x, y: s.y, size: 118, strength: 0.155 });
    }
    for (const s of input.sources || []) {
      if (s.kind === "shot" && Number.isFinite(s.x) && Number.isFinite(s.y) && onScreen(s.x, s.y))
        out.push({ kind: "shot", x: s.x, y: s.y, size: 86, strength: 0.105 });
    }
    for (const s of input.sources || []) {
      if (s.kind === "phozon" && Number.isFinite(s.x) && Number.isFinite(s.y) && onScreen(s.x, s.y))
        out.push({ kind: "phozon", x: s.x, y: s.y, size: 74, strength: 0.095 });
    }
    const hero = input.hero;
    if (hero && Number.isFinite(hero.x) && Number.isFinite(hero.y)) {
      // anim.group.position 是脚底原点；柔光中心抬到身体中段（scene-loader
      // 的 focus 也用 +90），否则光会落在脚边像地灯。
      out.push({ kind: "hero", x: hero.x, y: hero.y + 90, size: hero.attack ? 152 : 132,
        strength: hero.attack ? 0.06 : 0.042 });
    }

    // 只保留 8 个；同类里离屏幕中心近的优先（观感更稳）。
    const cx = input.cameraX, cy = input.cameraY;
    out.sort((a, b) => {
      const da = Math.abs(a.x - cx) + Math.abs(a.y - cy) * 0.5;
      const db = Math.abs(b.x - cx) + Math.abs(b.y - cy) * 0.5;
      return da - db;
    });
    return out.slice(0, MAX_LIGHTS);
  }

  function update(input = {}) {
    if (disposed) return info();
    const viewW = Math.max(1, Number(input.viewW) || 800);
    const viewH = Math.max(1, Number(input.viewH) || 450);
    const cx = Number(input.cameraX) || 0;
    const cy = Number(input.cameraY) || 0;
    stateCache.viewW = viewW; stateCache.viewH = viewH;
    stateCache.cx = cx; stateCache.cy = cy;

    setStyle(input.family, input.sceneId);
    if (enabled && level>0) bandStats(input.layers);

    if (!enabled || level === 0) {
      lightMesh.visible = false;
      particleMesh.visible = false;
      lightGeo.instanceCount = 0;
      particleGeo.instanceCount = 0;
      lightCount = 0;
      hazeBridge.strength = 0;
      return info();
    }

    const now = performance.now();
    const dt = input.dt ?? Math.min(0.05, Math.max(0, (now - lastNow) / 1000));
    lastNow = now;
    elapsed += dt;
    if (!particleMesh.visible && level > 0) reseedParticles(viewW, viewH, cx, cy);

    // ---- 光池 ----
    const sources = collectLights(input);
    const qScale = level >= 2 ? 1.0 : 0.7;
    let total = 0;
    for (const s of sources) total += s.strength;
    const cap = total > 0.56 ? 0.56 / total : 1;
    lightCount = sources.length;
    lightGeo.instanceCount = lightCount;
    lightMesh.visible = lightCount > 0;
    for (let i = 0; i < lightCount; i++) {
      const s = sources[i];
      lightAttr.center.setXY(i, s.x, s.y);
      lightAttr.size.setX(i, s.size);
      lightAttr.strength.setX(i, s.strength * qScale * cap);
      // 技能/投射物略偏白，晶体用主角魔晶色：同色叠加会发灰，中心提亮更通透。
      const boost = s.kind === "skill" ? 0.55 : s.kind === "shot" ? 0.25 : 0;
      lightAttr.color.setXYZ(i,
        Math.min(1, heroColor[0] + (1 - heroColor[0]) * boost),
        Math.min(1, heroColor[1] + (1 - heroColor[1]) * boost),
        Math.min(1, heroColor[2] + (1 - heroColor[2]) * boost));
    }
    lightAttr.center.needsUpdate = true;
    lightAttr.size.needsUpdate = true;
    lightAttr.strength.needsUpdate = true;
    lightAttr.color.needsUpdate = true;

    // ---- 粒子（屏幕分层视差 + 世界坐标） ----
    particleMat.uniforms.uTime.value = elapsed;
    if (particleCount > 0) {
      const dx = cx - lastCx;
      const dy = cy - lastCy;
      lastCx = cx; lastCy = cy;
      const halfW = viewW / 2 + 90;
      const halfH = viewH / 2 + 90;
      for (let i = 0; i < particleCount; i++) {
        // 相机移动时远景（kp 小）在屏幕上滑得更慢，形成层次。
        px[i] += pvx[i] * dt - dx * (1 - pk[i]);
        py[i] += pvy[i] * dt - dy * (1 - pk[i]);
        if (px[i] > halfW) px[i] -= halfW * 2;
        else if (px[i] < -halfW) px[i] += halfW * 2;
        if (py[i] > halfH) py[i] -= halfH * 2;
        else if (py[i] < -halfH) py[i] += halfH * 2;
        particleAttr.pos.setXY(i, cx + px[i], cy + py[i]);
      }
      particleAttr.pos.needsUpdate = true;
    }

    // ---- 空气透视（交给 postfx composite；0 额外 draw call） ----
    hazeBridge.strength = level >= 2 ? 1.0 : 0.6;
    hazeBridge.far = hazeColors.far;
    hazeBridge.mid = hazeColors.mid;
    hazeBridge.near = hazeColors.near;
    hazeBridge.bands = hazeBands;
    return info();
  }

  function setQuality(name) {
    const next = QUALITY_LEVEL[name] ?? level;
    if (next === level) return;
    level = next;
    lastFamilyKey = "";
    if (level === 0) {
      resetHaze();
      lightMesh.visible = false;
      particleMesh.visible = false;
      lightGeo.instanceCount = 0;
      particleGeo.instanceCount = 0;
      lightCount = 0;
      particleCount = 0;
    } else {
      reseedParticles(stateCache.viewW, stateCache.viewH, stateCache.cx, stateCache.cy);
    }
  }

  function setEnabled(on) {
    enabled = !!on;
    if (!enabled) {
      resetHaze();
      lightMesh.visible = false;
      particleMesh.visible = false;
      lightGeo.instanceCount = 0;
      particleGeo.instanceCount = 0;
      lightCount = 0;
      particleCount = 0;
      hazeBridge.strength = 0;
    }
  }

  function haze() {
    return hazeBridge;
  }

  function info() {
    return {
      enabled: enabled && !disposed,
      level,
      family: familyKey,
      lights: lightCount,
      particles: particleMesh.visible ? particleCount : 0,
      haze: enabled && level > 0 ? 3 : 0,
      drawCalls: (lightMesh.visible ? 1 : 0) + (particleMesh.visible ? 1 : 0),
      bands: { far: hazeBands[0], mid: hazeBands[1], near: hazeBands[2] },
      hazeStrength: hazeBridge.strength,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    resetHaze();
    scene.remove(lightMesh);
    scene.remove(particleMesh);
    lightGeo.dispose();
    particleGeo.dispose();
    lightMat.dispose();
    particleMat.dispose();
    lightCount = particleCount = 0;
  }

  setQuality("balanced");

  return Object.freeze({
    update,
    setQuality,
    setEnabled,
    haze,
    info,
    dispose,
    get level() { return level; },
    get disposed() { return disposed; },
  });
}
