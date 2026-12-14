// v2.1 Wave 1 · 绘本光影与氛围粒子（storybook/balanced）。
//
// 证据等级：
//  * 光源位置来自运行时真实对象（phozon 晶体 / 技能 burst / 投射物 / 主角自身），
//    魔晶主色来自 book-theme.js（docs/136 §5）——属于 A/B 混合：
//    位置为 A（运行时数据），发光强度与半径是 B（网页适配，原版无对应参数表）。
//  * 火把/环境灯：本作 2D 场景没有可在运行时取位置的灯对象（scene-loader 只产出
//    quad/atlas），因此明确降级为 0 个，不伪造第 9 个光源。见 docs/137 v2.1 追加节。
//  * v2.5：空气透视依据原始层 k 与 actorAt，经 postfx.setHaze 送进场景材质。
//    维持 2.8% 最大强度（B，网页适配）；不对角色或 HUD 做屏幕纵坐标混色。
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
    float core = 1.0 - smoothstep(0.0, 1.0, d);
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
    float core = 1.0 - smoothstep(0.05, 1.0, d);
    float a = core * core;
    gl_FragColor = vec4(vColor, a * vAlpha * 0.5);
  }
`;

function makeQuadGeometry(capacity, attributes) {
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute([
    -0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0,
  ], 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  geo.instanceCount = 0;
  for (const [name, itemSize] of attributes) {
    const attr = new THREE.InstancedBufferAttribute(new Float32Array(capacity * itemSize), itemSize);
    attr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute(name, attr);
  }
  return geo;
}

const defaultBands = Object.freeze([.6,.6,.6]);
const emptyFrame = Object.freeze({});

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
  const lightGeo = makeQuadGeometry(MAX_LIGHTS, [
    ["aCenter", 2], ["aSize", 1], ["aColor", 3], ["aStrength", 1],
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
  const particleGeo = makeQuadGeometry(MAX_PARTICLES, [
    ["aPos", 2], ["aSize", 1], ["aColor", 3], ["aAlpha", 1], ["aPhase", 1],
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

  // ---- 场景材质空气透视 ----
  let style = NEUTRAL_STYLE;
  let hazeBands = defaultBands;
  // Never pin the previous room graph while eco skips update() entirely.
  const bandsByRoom = new WeakMap();
  function resetHaze() {
    hazeBands = defaultBands;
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
    if (!layers?.length) return defaultBands;
    const cached = bandsByRoom.get(layers);
    if (cached) return cached;
    let far = 0, mid = 0, near = 0;
    const bands = layers.logicalAirBands;
    const n = bands ? bands.length : layers.length;
    for (let i=0; i<n; i++) {
      const band = bands ? bands[i] : layers[i].airBand;
      if (band === 0) far++;
      else if (band === 1) mid++;
      else near++;
    }
    if (!n) return defaultBands;
    const weights=[0.6+0.8*far/n,0.6+0.8*mid/n,0.6+0.8*near/n];
    bandsByRoom.set(layers,weights);
    return weights;
  }

  // Rendering quality/room changes may reseed at display rate. Never perturb
  // the combat RNG. The local xorshift32 stream is replayable per style.
  let seed = 1;
  function rand(a,b) {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    return a + (b-a)*((seed>>>0) / 4294967296);
  }

  function reseedParticles(viewW, viewH, cx, cy) {
    seed=1;
    for(let i=0;i<style.key.length;i++) seed = Math.imul(31,seed) + style.key.charCodeAt(i);
    const p = style.particle;
    const full = level >= 2;
    particleCount = full ? MAX_PARTICLES : level === 1 ? 48 : 0;
    particleMesh.visible = particleCount > 0;
    particleGeo.instanceCount = particleCount;
    const halfW = Math.max(1, viewW) / 2 + 90;
    const halfH = Math.max(1, viewH) / 2 + 90;
    const palette = p.colors.map(rgbOf);
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const depth = rand(0,1);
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

  let lastFamily, lastScene;
  function setStyle(family, sceneId) {
    if (lastFamilyKey && lastFamily===family && lastScene===sceneId) return;
    lastFamily=family;
    lastScene=sceneId;
    style = styleFor(family, sceneId);
    familyKey = style.key;
    if (familyKey !== lastFamilyKey) {
      lastFamilyKey = familyKey;
      reseedParticles(stateCache.viewW, stateCache.viewH, stateCache.cx, stateCache.cy);
    }
  }

  const stateCache = { viewW: 800, viewH: 450, cx: 0, cy: 0 };
  let heroColor = HERO_RGB.gwen, heroId;
  // Fixed top-eight insertion. Only move references within these eight seats;
  // never allocate a candidate array or retain mutable external source rows.
  const seats=Array.from({length:MAX_LIGHTS},()=>({
    priority:0,strength:0,distance:0,x:0,y:0,size:0,boost:0,
  }));
  function offer(priority,x,y,size,strength,boost) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(strength) || strength<=0) return;
    const dx=Math.abs(x-stateCache.cx), dy=Math.abs(y-stateCache.cy);
    if (dx>=stateCache.viewW/2+size/2 || dy>=stateCache.viewH/2+size/2) return;
    const distance=dx+dy*.5;
    let pos=0;
    while (pos<lightCount) {
      const a=seats[pos];
      if (priority>a.priority || (priority===a.priority &&
          (strength>a.strength || (strength===a.strength && distance<a.distance)))) break;
      pos++;
    }
    if (pos===MAX_LIGHTS) return;
    if (lightCount<MAX_LIGHTS) lightCount++;
    const seat=seats[lightCount-1];
    for (let i=lightCount-1;i>pos;i--) seats[i]=seats[i-1];
    seats[pos]=seat;
    seat.priority=priority; seat.strength=strength; seat.distance=distance;
    seat.x=x; seat.y=y; seat.size=size; seat.boost=boost;
  }
  function collectLights(input) {
    lightCount=0;
    if (heroId!==input.charId) {
      heroId=input.charId;
      heroColor=HERO_RGB[resolveBookTheme(heroId)] || HERO_RGB.gwen;
    }
    const sources=input.sources;
    for (let i=0,n=sources?.length??0;i<n;i++) {
      const s=sources[i];
      if (s?.kind==="skill") offer(3,s.x,s.y,118,s.strength??.155,.55);
      else if (s?.kind==="shot") offer(2,s.x,s.y,86,s.strength??.105,.25);
      else if (s?.kind==="phozon") offer(1,s.x,s.y,74,s.strength??.095,0);
    }
    const hero=input.hero;
    // Actor origin is at the feet; match scene-loader's body focus.
    if (hero && Number.isFinite(hero.y))
      offer(0,hero.x,hero.y+90,hero.attack?152:132,hero.attack ? .06 : .042,0);
  }

  function update(input = emptyFrame) {
    if (disposed) return frameInfo();
    const viewW = Math.max(1, Number(input.viewW) || 800);
    const viewH = Math.max(1, Number(input.viewH) || 450);
    const cx = Number(input.cameraX) || 0;
    const cy = Number(input.cameraY) || 0;
    stateCache.viewW = viewW; stateCache.viewH = viewH;
    stateCache.cx = cx; stateCache.cy = cy;

    if (!enabled || level === 0) {
      lightMesh.visible = false;
      particleMesh.visible = false;
      lightGeo.instanceCount = 0;
      particleGeo.instanceCount = 0;
      lightCount = 0;
      hazeBridge.strength = 0;
      return frameInfo();
    }

    setStyle(input.family, input.sceneId);
    hazeBands=bandStats(input.layers);
    const now = performance.now();
    const dt = input.dt ?? Math.min(0.05, Math.max(0, (now - lastNow) / 1000));
    lastNow = now;
    elapsed += dt;
    if (!particleMesh.visible && level > 0) reseedParticles(viewW, viewH, cx, cy);

    // ---- 光池 ----
    collectLights(input);
    const qScale = level >= 2 ? 1.0 : 0.7;
    let total = 0;
    for (let i=0;i<lightCount;i++) total += seats[i].strength;
    const cap = total > 0.56 ? 0.56 / total : 1;
    lightGeo.instanceCount = lightCount;
    lightMesh.visible = lightCount > 0;
    for (let i = 0; i < lightCount; i++) {
      const s = seats[i];
      lightAttr.center.setXY(i, s.x, s.y);
      lightAttr.size.setX(i, s.size);
      lightAttr.strength.setX(i, s.strength * qScale * cap);
      // 技能/投射物略偏白，晶体用主角魔晶色：同色叠加会发灰，中心提亮更通透。
      const boost = s.boost;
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

    // ---- 空气透视（交给 stage shader；0 额外 draw call） ----
    hazeBridge.strength = level >= 2 ? 1.0 : 0.6;
    hazeBridge.far = style.haze.far;
    hazeBridge.mid = style.haze.mid;
    hazeBridge.near = style.haze.near;
    hazeBridge.bands = hazeBands;
    return frameInfo();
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

  // update() returns a borrowed frame record. info() still yields an owned
  // snapshot on explicit inspection, never on a regular display frame.
  const frame = {bands:{}};
  function frameInfo(out=frame) {
    out.enabled=enabled && !disposed;
    out.level=level;
    out.family=familyKey;
    out.lights=lightCount;
    out.particles=particleMesh.visible ? particleCount : 0;
    out.haze=out.enabled && level>0 ? 3 : 0;
    out.drawCalls=(lightMesh.visible ? 1 : 0) + (particleMesh.visible ? 1 : 0);
    out.bands.far=hazeBands[0]; out.bands.mid=hazeBands[1]; out.bands.near=hazeBands[2];
    out.hazeStrength=hazeBridge.strength;
    return out;
  }
  function info() { return frameInfo({bands:{}}); }

  function dispose() {
    if (disposed) return;
    disposed = true;
    resetHaze();
    lightMesh.visible = particleMesh.visible = false;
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
