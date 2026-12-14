// 场景加载器：读 data/web/scenes/<id>/scene.json（契约见 docs/07）
// OSB kind6 视差按绝对舞台坐标计算。旧场景保留 parallax 估值。
// 每个 quad 用 8×8 细分网格双线性映射（背景层多为梯形拼接）

import * as THREE from "../vendor/three.module.js";
import {quietCamera} from "./render-interp.js";

// Parallelograms with affine UVs and constant colour have an exact
// two-triangle representation. Keep the fine grid on all warped surfaces.
const affine = points => [0,1].every(i=>Math.abs(points[0][i]+points[2][i]-points[1][i]-points[3][i])<0.001);
const flat = q => affine(q.dst) && affine(q.uv) &&
  (!Array.isArray(q.color) || q.color.every(c=>c===q.color[0]));
const matCache = new WeakMap();   // texture → blend → material（避免每个 quad 编译一个材质）
// SD_Area58_a slot 1 contains only opaque black-backed flames. Other
// blend-6 art (including the café background) needs ordinary alpha. See docs/100.
const flameSheet = "1626733398374eb957079623934ee9ddecb526d7a5059a6eaac2cf49deea2c19";

// v2.5 网页适配：斜切、透视变形的背景取档位上限；正面图集用 1× 双线性，
// 避免相邻格被整张图的 mip 链带入。角色由 game.js 独立加载，保持默认 1×。
// 同一张图被多层共用时按最斜的投影取上限，不能逐 draw 改共享纹理参数。
const TEXTURE_TIERS = Object.freeze({ eco: 2, balanced: 4, storybook: 8 });
function storedTier() {
  try {
    const value = globalThis.localStorage?.getItem?.("odin.quality.1");
    return TEXTURE_TIERS[value] ? value : null;
  } catch {
    return null;
  }
}
let textureAnisotropy = TEXTURE_TIERS[storedTier()] ?? TEXTURE_TIERS.balanced;

function applyTextureSampling(tex) {
  const oblique = tex.userData.stageOblique;
  const mip = oblique || !tex.userData.stageAtlas;
  const af = oblique ? textureAnisotropy : 1;
  const min = mip ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  if (tex.anisotropy === af && tex.minFilter === min && tex.generateMipmaps === mip &&
      tex.magFilter === THREE.LinearFilter) return;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = min;
  tex.generateMipmaps = mip;
  tex.anisotropy = af;
  tex.needsUpdate = true;
}

// The optional DataArrayTexture is room-owned rather than in the source pool.
const liveArrays = new Set();

/**
 * 可选接线：设置场景贴图的各向异性档位。
 * level 可为 "eco" | "balanced" | "storybook"、1..16 数值，
 * 或 {anisotropy:number}。rendererOrMax 可传 WebGLRenderer 或 GPU 上限数值；
 * 不传时按 16 保守钳制（three 上传时仍会按真实上限再钳一次）。
 * 已加载且仍在池中的贴图会即时更新（needsUpdate 触发 sampler 参数重设）。
 * @returns {number} 实际生效的目标各向异性
 */
export function setTextureQuality(level = "balanced", rendererOrMax = null) {
  let anisotropy = TEXTURE_TIERS.balanced;
  if (typeof level === "number") anisotropy = level;
  else if (typeof level === "string") anisotropy = TEXTURE_TIERS[level] ?? TEXTURE_TIERS.balanced;
  else if (level && typeof level === "object" && Number.isFinite(level.anisotropy)) anisotropy = level.anisotropy;
  const max = typeof rendererOrMax === "number"
    ? rendererOrMax
    : rendererOrMax?.capabilities?.getMaxAnisotropy?.() ?? 16;
  textureAnisotropy = Math.max(1, Math.min(16, Number.isFinite(anisotropy) ? Math.floor(anisotropy) : 1,
    Number.isFinite(max) ? Math.floor(max) : 1));
  for (const tex of liveArrays) applyTextureSampling(tex);
  for (const entry of pool.values()) {
    entry.promise.then(applyTextureSampling, () => {});
  }
  return textureAnisotropy;
}

export function getTextureQuality() {
  return textureAnisotropy;
}

// v2.1: one texture-array per room. Every source sheet becomes one array
// layer of the room-wide max size, with transparent-unused areas filled by
// edge replication. Normalized UVs are rescaled by sheetSize/arraySize, which
// keeps the sampled texel coordinates identical (mips stay inside the sheet
// because power-of-two sheets align at the top-left and edges are replicated).
const arrayCache = new WeakMap();   // textures array of one room → array
function buildTextureArray(textures) {
  const cached = arrayCache.get(textures);
  if (cached) return cached;
  const entries = [];
  for (let i = 0; i < textures.length; i++)
    if (textures[i]) entries.push({index: i, tex: textures[i]});
  if (!entries.length) return null;
  const W = Math.max(...entries.map(e => e.tex.image.width));
  const H = Math.max(...entries.map(e => e.tex.image.height));
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d", {willReadFrequently: true});
  const data = new Uint8Array(W * H * 4 * (entries.length + 1));
  const layerOf = new Map(), byTex = new WeakMap();
  entries.forEach((entry, layer) => {
    const {image} = entry.tex, w = image.width, h = image.height;
    ctx.clearRect(0, 0, W, H);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(image, 0, 0);
    // 1:1 copy of the source, then replicate its right/bottom edge so the
    // sheet-local mip footprint matches the original standalone texture.
    if (W > w) ctx.drawImage(canvas, w - 1, 0, 1, h, w, 0, W - w, h);
    if (H > h) ctx.drawImage(canvas, 0, h - 1, W, 1, 0, h, W, H - h);
    data.set(ctx.getImageData(0, 0, W, H).data, layer * W * H * 4);
    const info = {layer, sx: w / W, sy: h / H};
    layerOf.set(entry.index, info);
    byTex.set(entry.tex, info);
  });
  // One opaque white layer stands in for flags&4 solid runs, whose material
  // has no map. Sampling white multiplies the vertex colour by 1.0 exactly,
  // so solid and textured runs can share one material and draw call.
  const white = entries.length;
  const whiteOffset = white * W * H * 4;
  for (let i = 0; i < W * H * 4; i++) data[whiteOffset + i] = 255;
  const tex = new THREE.DataArrayTexture(data, W, H, entries.length + 1);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  liveArrays.add(tex);
  const out = {tex, layerOf, byTex, solid: {layer: white, sx: 1, sy: 1}, width: W, height: H};
  arrayCache.set(textures, out);
  return out;
}

const arrayMatCache = new WeakMap();
function disposeTextureArray(textures) {
  const array = arrayCache.get(textures);
  if (!array) return;
  for (const material of Object.values(arrayMatCache.get(array.tex) || {})) material.dispose();
  arrayMatCache.delete(array.tex);
  arrayCache.delete(textures);
  liveArrays.delete(array.tex);
  array.tex.dispose();
}
// v2.5: room art only. Bind the palette to this renderer (not a material
// shared by rooms). Actor meshes never run this shader. The same band travels
// with a quad through static/animation batching; no screen-space depth guess.
const airByRenderer = new WeakMap();
function stageAir(renderer) {
  let air = airByRenderer.get(renderer);
  if (!air) {
    air = new Float32Array(12);
    if (renderer) airByRenderer.set(renderer, air);
  }
  return air;
}
function writeBand(data, offset, rgb, opacity) {
  data[offset] = rgb[0]; data[offset+1] = rgb[1]; data[offset+2] = rgb[2];
  data[offset+3] = opacity;
}
export function setStageHaze(renderer, frame) {
  const air = stageAir(renderer);
  if (!(frame?.strength > 0) || !frame.far || !frame.mid || !frame.near) {
    air.fill(0);
    return;
  }
  // 网页适配：沿用旧 2.8% 天空薄雾上限，越靠近人物越弱。
  const amount = Math.min(1,frame.strength) * .028;
  writeBand(air,0,frame.far,amount);
  writeBand(air,4,frame.mid,amount*.55);
  writeBand(air,8,frame.near,amount*.2);
}
function stageShader(shader, renderer) {
  shader.uniforms.stageAir = {value:stageAir(renderer)};
  shader.vertexShader = `
    attribute vec4 stageFog;
    attribute float stageBand;
    uniform vec4 stageAir[3];
    varying vec4 vStageFog, vStageAir;
  ` + shader.vertexShader.replace("#include <color_vertex>", `#include <color_vertex>
    vStageFog = stageFog;
    vStageAir = stageAir[int(stageBand)];`);
  shader.fragmentShader = "varying vec4 vStageFog, vStageAir;\n" + shader.fragmentShader
    .replace("#include <colorspace_fragment>", `#include <colorspace_fragment>
      gl_FragColor.rgb = mix(gl_FragColor.rgb, vStageFog.rgb, vStageFog.a);
      if (vStageAir.a > 0.0) {
        float lum = dot(gl_FragColor.rgb, vec3(0.2126,0.7152,0.0722));
        float gate = smoothstep(0.12,0.60,lum) * (1.0-smoothstep(0.82,0.98,lum));
        gl_FragColor.rgb += vStageAir.rgb * (vStageAir.a * gate);
      }`);
}
function arrayMaterial(array, blend, flame) {
  let cache = arrayMatCache.get(array.tex);
  if (!cache) arrayMatCache.set(array.tex, cache = {});
  const key = blend + ":" + (flame ? 1 : 0);
  if (cache[key]) return cache[key];
  return (cache[key] = new THREE.MeshBasicMaterial({
    map: array.tex, transparent: true, depthTest: false, depthWrite: false,
    side: THREE.DoubleSide, vertexColors: true, forceSinglePass: true,
    blending: blend === 0 || (blend === 6 && !flame)
      ? THREE.NormalBlending : THREE.AdditiveBlending,
    opacity: 1,
    onBeforeCompile(shader,renderer) {
      stageShader(shader,renderer);
      shader.vertexShader = "attribute float texLayer; varying float vTexLayer;\n" +
        shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\n vTexLayer = texLayer;");
      // Three r160 expands includes *after* onBeforeCompile.
      shader.fragmentShader = "varying float vTexLayer;\n" + shader.fragmentShader
        .replace("#include <map_pars_fragment>",THREE.ShaderChunk.map_pars_fragment
          .replace("uniform sampler2D map;", "uniform highp sampler2DArray map;"))
        .replace("#include <map_fragment>",THREE.ShaderChunk.map_fragment
          .replace("texture2D( map, vMapUv )", "texture( map, vec3( vMapUv, vTexLayer ) )"));
    },
  }));
}

function materialFor(tex, blend, solid) {
  let m = matCache.get(tex);
  if (!m) matCache.set(tex, m = []);
  const id=solid?blend+8:blend;
  return m[id] || (m[id] = new THREE.MeshBasicMaterial({
    map:solid?null:tex, transparent: true, depthTest: false, depthWrite: false,
    side: THREE.DoubleSide, vertexColors: true, forceSinglePass: true,
    blending: blend === 0 || (blend === 6 && (solid || !tex.userData.flameSheet))
      ? THREE.NormalBlending : THREE.AdditiveBlending,
    // Additive sky and cloud layers carry their own alpha (Area04_09).
    opacity: 1,
    onBeforeCompile: stageShader,
  }));
}

// Only the foreground stonework that can fully hide an actor. Preserve the
// OSB layer order, reflection and colour. This is a Web visibility aid, not
// a native CameraEvent. See docs/51 for the source records and measurements.
const stonework = new Set([
  "RE_Area54_a_03_FG_gareki",
  "RE_Area54_a_03_MID_kyarareen3_7",
  "RE_Area54_a_03_MID_kyarareen1_12",
  "RE_Area54_a_03_MID_kyarareen1_13",
  "RE_Area54_a_04_MID_kabe1_2",
  "RE_Area54_a_04_MID_kabe1_3",
  "RE_area03_a05_MID_OR_04",
]);
const originalOcclusion = new URLSearchParams(globalThis.location?.search).get("occlusion")==="original";

function stoneMaterial(source, focus) {
  // The same sheet is also drawn behind the actor and in prefetched rooms.
  // Keep both the shader variant and its player uniform private to this room.
  const m=source.clone();
  m.onBeforeCompile=(shader,renderer)=>{
    source.onBeforeCompile(shader,renderer);
    shader.uniforms.stageFocus={value:focus};
    shader.vertexShader="uniform vec2 stageFocus; varying vec2 vStageDistance;\n"+shader.vertexShader
      .replace("#include <project_vertex>", `#include <project_vertex>
        vStageDistance=((modelMatrix*vec4(transformed,1.)).xy-stageFocus)/vec2(110.,160.);`);
    shader.fragmentShader="varying vec2 vStageDistance;\n"+shader.fragmentShader
      .replace("#include <opaque_fragment>", `#include <opaque_fragment>
        gl_FragColor.a *= mix(.12,1.,smoothstep(.45,1.,length(vStageDistance)));`);
  };
  return m;
}

function rgbaOf(s) {
  if (typeof s !== "string" || s[0] !== "#" || s.length < 7) return [1, 1, 1, 1];
  const h = s.slice(1);
  return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255)
    .concat(h.length >= 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1);
}

// OSB kind9 stores these two packed DWORDs as B,G,R,A. FMBS vertex
// colours have a different layout. Leave the baked raw bytes intact.
function stageColor(hex) {
  const [b,g,r,a]=rgbaOf("#"+hex);
  return [r,g,b,a];
}

function bilinear(c0, c1, c2, c3, p, q) {
  return [
    (1 - p) * (1 - q) * c0[0] + p * (1 - q) * c1[0] + p * q * c2[0] + (1 - p) * q * c3[0],
    (1 - p) * (1 - q) * c0[1] + p * (1 - q) * c1[1] + p * q * c2[1] + (1 - p) * q * c3[1],
  ];
}

async function loadTex(base, file, V, digest) {
  const tex = await new THREE.TextureLoader().loadAsync(base + file + V);
  tex.userData.flameSheet = digest === flameSheet;
  tex.flipY = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  applyTextureSampling(tex);
  return tex;
}

const linear = v => v<=.04045 ? v/12.92 : ((v+.055)/1.055)**2.4;
function makeQuads(quads, tex, order, tint) {
  const geo = buildGeometry(quads, tex, tint);
  const mesh = new THREE.Mesh(geo, materialFor(tex, quads[0].blend, quads[0].flags&4));
  mesh.renderOrder = order;
  return mesh;
}

// v2.1 static batching: build one geometry for all quads of a layer run, then
// concatenate same-material runs so vertex values and per-quad grid choice stay
// exactly what makeQuads produced (no UV, tint, blend or silhouette changes).
function buildGeometry(quads, tex, tint) {
  const GRID = quads.every(flat) ? 1 : 8;
  const n = GRID + 1, vc = n * n, ic = GRID * GRID * 6;
  const pos = new Float32Array(quads.length * vc * 3);
  const uv = new Float32Array(quads.length * vc * 2);
  const col = new Float32Array(quads.length * vc * 4);
  const idx = new Uint32Array(quads.length * ic);
  const fog = new Float32Array(col.length);
  const mul = tint ? stageColor(tint[0]) : [1,1,1,1];
  const wash = tint ? stageColor(tint[1]) : null;
  const tw = tex.image.width, th = tex.image.height;
  quads.forEach((quad, qi) => {
    const d = quad.dst, vo = qi * vc, io = qi * ic;
    let u = quad.uv;
    if (!(quad.flags & 4)) {
      const xs = u.map(v=>v[0]), ys = u.map(v=>v[1]);
      const x = Math.min(...xs), y = Math.min(...ys);
      const right = Math.max(...xs), bottom = Math.max(...ys);
      const cropped = x>0 || y>0 || right<tw || bottom<th;
      if (cropped) tex.userData.stageAtlas = true;
      // Skewed or warped surfaces benefit from AF; do not switch a sheet
      // between samplers inside a frame. Ordinary axis-aligned fills stay 1×.
      if (!affine(d) || d.some(([a,b],i)=>{
        const next=d[(i+1)%4];
        return Math.abs(a-next[0])>.001 && Math.abs(b-next[1])>.001;
      })) tex.userData.stageOblique = true;
      // Tiny atlas fills carry a transparent one-texel frame. This special
      // shrink replaces (never compounds) the ordinary half-texel inset.
      if (quad.blend===6 && right-x===18 && bottom-y===18 &&
          d.some(([a,b])=>Math.hypot(a-d[0][0],b-d[0][1])>180)) {
        u=u.map(([a,b])=>[x+1.5+(a-x)*15/18,y+1.5+(b-y)*15/18]);
      } else if (cropped && right>x && bottom>y && u.every(([a,b])=>
        Number.isInteger(a) && Number.isInteger(b) && (a===x || a===right) && (b===y || b===bottom))) {
        // Integer cutouts only. Preserve skewed/authored sub-texel UVs and
        // full-sheet edges. Sample the first/last texel centre, not a join.
        u=u.map(([a,b])=>[a+(a===x && x>0 ? .5 : a===right && right<tw ? -.5 : 0),
          b+(b===y && y>0 ? .5 : b===bottom && bottom<th ? -.5 : 0)]);
      }
    }
    const corners = Array.isArray(quad.color) ? quad.color.map(rgbaOf) : null;
    const flat = corners ? null : rgbaOf(quad.color);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const p = i / GRID, q = j / GRID, k = j * n + i;
        const xyz = bilinear(d[0], d[1], d[2], d[3], p, q);
        pos[(vo + k) * 3] = xyz[0];
        pos[(vo + k) * 3 + 1] = -xyz[1];   // 数据 y 向下 → three y 向上
        const uvv = bilinear(u[0], u[1], u[2], u[3], p, q);
        uv[(vo + k) * 2] = uvv[0] / tw;
        uv[(vo + k) * 2 + 1] = uvv[1] / th;
        const o4 = (vo + k) * 4;
        if (corners) {
          for (let ch = 0; ch < 4; ch++)
            col[o4 + ch] = (1 - p) * (1 - q) * corners[0][ch] + p * (1 - q) * corners[1][ch]
              + p * q * corners[2][ch] + (1 - p) * q * corners[3][ch];
        } else {
          col[o4] = flat[0]; col[o4 + 1] = flat[1]; col[o4 + 2] = flat[2]; col[o4 + 3] = flat[3];
        }
        // Authoring colours are bytes in display space. MeshBasicMaterial
        // multiplies in linear space, then encodes the final fragment to sRGB.
        for (let ch=0;ch<3;ch++) col[o4+ch]=linear(col[o4+ch]*mul[ch]);
        col[o4+3]*=mul[3];
        if (wash) fog.set(wash,o4);
      }
    }
    let o = io;
    for (let j = 0; j < GRID; j++)
      for (let i = 0; i < GRID; i++) {
        const a = vo + j * n + i, b = a + 1, c = a + n, dd = c + 1;
        idx[o++] = a; idx[o++] = c; idx[o++] = b;
        idx[o++] = b; idx[o++] = c; idx[o++] = dd;
      }
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setAttribute("color", new THREE.BufferAttribute(col, 4));
  geo.setAttribute("stageFog", new THREE.BufferAttribute(fog,4));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeBoundingSphere();
  return geo;
}

// Concatenate geometries that use the same material. Vertex arrays are copied
// verbatim, so flat quads keep GRID=1 and warped quads keep GRID=8.
function mergeGeometries(geos) {
  if (geos.length === 1) return geos[0];
  let vc = 0, ic = 0;
  for (const g of geos) { vc += g.attributes.position.count; ic += g.index.count; }
  const pos = new Float32Array(vc * 3), uv = new Float32Array(vc * 2);
  const col = new Float32Array(vc * 4), fog = new Float32Array(vc * 4);
  const layers = geos[0].attributes.texLayer ? new Float32Array(vc) : null;
  const idx = new Uint32Array(ic);
  let vo = 0, io = 0;
  for (const g of geos) {
    pos.set(g.attributes.position.array, vo * 3);
    uv.set(g.attributes.uv.array, vo * 2);
    col.set(g.attributes.color.array, vo * 4);
    fog.set(g.attributes.stageFog.array, vo * 4);
    if (layers) layers.set(g.attributes.texLayer.array, vo);
    const src = g.index.array;
    for (let i = 0; i < src.length; i++) idx[io + i] = src[i] + vo;
    io += src.length;
    vo += g.attributes.position.count;
    g.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setAttribute("color", new THREE.BufferAttribute(col, 4));
  geo.setAttribute("stageFog", new THREE.BufferAttribute(fog, 4));
  if (layers) geo.setAttribute("texLayer", new THREE.BufferAttribute(layers, 1));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeBoundingSphere();
  return geo;
}

// Static layer fog is applied once at build time. Bake the same linear-space
// multiply that applyColor() performs so different-fog layers can share a mesh.
function applyFog(geo, hex) {
  if (hex) {
    const mul = rgbaOf(hex).map((v, i) => i < 3 ? linear(v) : v);
    const a = geo.attributes.color.array;
    for (let i = 0; i < a.length; i++) a[i] *= mul[i % 4];
  }
  return geo;
}

// OSB Mone uses R·D·K after the FMBS pose. Both the baked positions and
// anim.place already include signed scale D, so apply R·D·K·D⁻¹ at the
// instance pivot. K(x,y)=(x-kx*y,y+ky*x) in source coordinates (Y down).
function placeAffine(layer, [x,y,kx,ky,degrees,sx,sy], reflection) {
  if (reflection?.[0]) sx = -sx;
  if (reflection?.[1]) sy = -sy;
  const t = degrees*Math.PI/180, co = Math.cos(t), si = Math.sin(t);
  const u = kx*sx/sy, v = ky*sy/sx;
  const a = co-si*v, b = -co*u-si, c = si+co*v, d = co-si*u;
  // Static meshes and wrapping bounds, including the first animated pose.
  for (const q of layer.quads) for (const p of q.dst) {
    const dx = p[0]-x, dy = p[1]-y;
    p[0] = x+a*dx+b*dy;
    p[1] = y+c*dx+d*dy;
  }
  // Animated vertices are already Y-up in makeQuads.
  if (layer.anim) layer.anim.affine = new THREE.Matrix4().set(
    a, -b, 0, x-a*x-b*y,
    -c, d, 0, -y+c*x+d*y,
    0, 0, 1, 0,
    0, 0, 0, 1);
}

// 动画层：keys 为原始局部 quad（未过 trans），times 按帧推进，逐帧套用 2D 仿射
function applyColor(group, hex) {
  if (group.currentColor===hex) return;
  const mul=rgbaOf(hex).map((v,i)=>i<3?linear(v):v);
  for (const m of group.children) {
    const attr=m.geometry.attributes.color;
    const initial=m.authoredColors ??= attr.array.slice();
    for (let i=0;i<initial.length;i++) attr.array[i]=initial[i]*mul[i%4];
    attr.needsUpdate=true;
  }
  group.currentColor=hex;
}
function applyAnimFrame(anim) {
  const t = anim.times[anim.idx];
  for (let i = 0; i < anim.keys.length; i++) anim.keys[i].visible = i === t[0];
  let fog=anim.fog?.[t[1]];
  let transform=anim.trans[t[1]];
  const interp=anim.interp?.[anim.idx]?.[0];
  if (interp && (anim.idx>0 || anim.loop===0)) {
    const previous=anim.times.at(anim.idx-1)[1];
    const from=anim.trans[previous];
    const k=anim.acc/t[2], f=interp===2?k*k*(3-2*k):k;
    transform=Array.from({length:7},(_,i)=>(1-f)*(from[i]??0)+f*(transform[i]??0));
    if (anim.fog && fog!==anim.fog[previous]) {
      const a=rgbaOf(anim.fog[previous]), b=rgbaOf(fog);
      fog="#"+a.map((v,i)=>Math.round(255*(v*(1-f)+b[i]*f)).toString(16).padStart(2,"0")).join("");
    }
  }
  if (anim.fog) applyColor(anim.keys[t[0]],fog);
  const [mx, my, rz, sxq, syq, rx=0, ry=0]=transform;
  const { sx, sy, x: X, y: Y } = anim.place;
  const cz = Math.cos(rz), sz = Math.sin(rz);
  // 数据 y 向下；makeQuads 已取反，故矩阵按 diag(1,-1) 共轭后再写入
  const cx = Math.cos(rx), cy = Math.cos(ry), tilt = Math.sin(rx)*Math.sin(ry);
  anim.root.matrix.set(
    sx * sxq * cz * cy, sx * syq * sz * cy, 0, sx * mx + X,
    -sy * sxq * (sz*cx + cz*tilt), sy * syq * (cz*cx - sz*tilt), 0, -(sy * my + Y),
    0, 0, 1, 0,
    0, 0, 0, 1);
  if (anim.affine) anim.root.matrix.premultiply(anim.affine);
  anim.root.matrixWorldNeedsUpdate = true;
}

function makeAnimLayer(layer, texs, order, tint) {
  const root = new THREE.Group();
  root.matrixAutoUpdate = false;
  const keys = (layer.anim.keys || []).map((rows,ki) => {
    const kg = new THREE.Group();
    let run = [], runKey = "";
    const flush = () => { if (run.length) { kg.add(makeQuads(run, texs[run[0].tex], order++, tint)); run = []; } };
    for (const [i,r] of rows.entries()) {
      const [dst,uv,tex,blend,color,flags=layer.anim.flags?.[ki]?.[i]??0]=r;
      if (!texs[tex] || (flags&2)) continue;
      const key = tex + "|" + blend + "|" + (flags&4);
      if (key !== runKey) { flush(); runKey = key; }
      run.push({dst,uv,tex,blend,color,flags});
    }
    flush();
    return kg;
  });
  for (const kg of keys) { root.add(kg); kg.visible = false; }
  const anim = { root, keys, times: layer.anim.times, trans: layer.anim.trans,
                 place:layer.anim.place, affine:layer.anim.affine, loop:layer.anim.loop??0,
                 interp:layer.anim.interp, fog:layer.anim.fog, hideEnd:layer.anim.hideEnd, idx:0, acc:0 };
  applyAnimFrame(anim);
  anim.nextOrder = order;
  return anim;
}

// v2.4 网页适配, opt in with ?animbatch=1. One strip per contiguous
// animated span, bounded by the actor split, static, wrap and stone layers.
// Keep the authored clocks/keys intact. At draw time only the selected keys
// participate: A,A,B,A => AA/B/A, never AAA/B (transparent painter's order).
// 16 mat4s use 64 vertex uniform vectors; leave room for the Three built-ins.
const STRIP_SIZE = 16;
function stripMaterial(source, poses) {
  const m = source.clone();
  m.customProgramCacheKey = () => "stage-pose-v1:" + source.customProgramCacheKey();
  m.onBeforeCompile = (shader, renderer) => {
    source.onBeforeCompile(shader, renderer);
    shader.uniforms.stageModelView = {value:poses};
    // Use the exact Three r160 projection arithmetic, not CPU-baked Float32
    // positions followed by a second float32 camera transform.
    shader.vertexShader = "attribute float stagePose; uniform mat4 stageModelView[" + STRIP_SIZE + "];\n" +
      shader.vertexShader.replace("#include <project_vertex>",
        THREE.ShaderChunk.project_vertex.replace("modelViewMatrix","stageModelView[int(stagePose)]"));
  };
  return m;
}

function animationStrip(rows) {
  const poses = Array.from({length:STRIP_SIZE},()=>new THREE.Matrix4());
  const sources = new Map();
  let vertices=0, indices=0, order=Infinity, common=false;
  const slots = rows.map((row, pose) => {
    let vMax=0, iMax=0;
    const keys = row.anim.keys.map(key => {
      let v=0, i=0;
      const parts = key.children.map(mesh => {
        const g = mesh.geometry;
        v += g.attributes.position.count;
        i += g.index.count;
        order = Math.min(order, mesh.renderOrder);
        const source = mesh.material;
        let entry = sources.get(source);
        if (!entry) {
          entry = {index:sources.size,pose};
          sources.set(source,entry);
        } else if (entry.pose!==pose) common=true;
        return {mesh, material:entry.index, colorVersion:-1};
      });
      vMax=Math.max(vMax,v);
      iMax=Math.max(iMax,i);
      return parts;
    });
    vertices+=vMax;
    indices+=iMax;
    return {row,keys,pose,active:null};
  });
  if (!common) return null; // No material in common even across key changes.
  const geo = new THREE.BufferGeometry();
  for (const [name,width] of [["position",3],["uv",2],["stageFog",4],["stageBand",1],["color",4],["stagePose",1]]) {
    geo.setAttribute(name,new THREE.BufferAttribute(new Float32Array(vertices*width),width)
      .setUsage(THREE.DynamicDrawUsage));
  }
  geo.setIndex(new THREE.BufferAttribute(new Uint32Array(indices),1).setUsage(THREE.DynamicDrawUsage));
  const materials = Array.from(sources.keys(),source=>stripMaterial(source,poses));
  const strip = new THREE.Mesh(geo, materials);
  strip.name="scene:animation-strip";
  strip.renderOrder=order;
  // Keep the originals in the hierarchy so their matrixWorld includes both
  // parallax and all parent transforms, but never upload their source buffers.
  for (const slot of slots) for (const parts of slot.keys)
    for (const part of parts) part.mesh.visible=false;

  const local = new THREE.Matrix4(), sphere = new THREE.Sphere();
  geo.boundingSphere = new THREE.Sphere();
  strip.updateMatrixWorld = function(force) {
    THREE.Mesh.prototype.updateMatrixWorld.call(this,force);
    let layout=false;
    for (const slot of slots) {
      const {row,keys} = slot, a = row.anim;
      const active = row.group.visible && !row.hideForFlight && a.root.visible ?
        keys[a.times[a.idx][0]] : null;
      if (slot.active!==active) { layout=true; slot.active=active; }
    }
    // Visibility may change without a tick (flight groups, animReset).
    // Repack only on key change; ordinary motion updates uniforms, fog only colour.
    if (layout) geo.clearGroups();
    geo.boundingSphere.makeEmpty();
    let vo=0, io=0, previous=null, calls=0, recolor=false;
    for (const slot of slots) {
      if (!slot.active) continue;
      local.multiplyMatrices(slot.row.group.matrix,slot.row.anim.root.matrix);
      for (const part of slot.active) {
        const {attributes:attrs,index,boundingSphere} = part.mesh.geometry;
        geo.boundingSphere.union(sphere.copy(boundingSphere).applyMatrix4(local));
        if (layout) {
          for (const name of ["position","uv","stageFog","stageBand"])
            geo.attributes[name].array.set(attrs[name].array,vo*attrs[name].itemSize);
          geo.attributes.stagePose.array.fill(slot.pose,vo,vo+attrs.position.count);
          for (let i=0;i<index.count;i++) geo.index.array[io+i]=index.array[i]+vo;
          if (previous?.materialIndex===part.material) previous.count+=index.count;
          else {
            geo.addGroup(io,index.count,part.material);
            previous=geo.groups.at(-1);
          }
        }
        if (layout || part.colorVersion!==attrs.color.version) {
          geo.attributes.color.array.set(attrs.color.array,vo*4);
          part.colorVersion=attrs.color.version;
          recolor=true;
        }
        vo+=attrs.position.count;
        io+=index.count;
        calls++;
      }
    }
    if (layout) {
      geo.setDrawRange(0,io);
      geo.index.needsUpdate=true;
      for (const name of ["position","uv","stageFog","stageBand","stagePose"]) geo.attributes[name].needsUpdate=true;
    }
    if (recolor) geo.attributes.color.needsUpdate=true;
    this.visible=io>0;
    this.userData.sourceRuns=calls;
  };
  strip.onBeforeRender = function(renderer,scene,camera,geometry,material,group) {
    // Three calls this once per group; groups of the same transparent mesh
    // compare equal and are stably ordered in r160.
    if (group && group!==geo.groups[0]) return;
    for (const {pose,row} of slots)
      poses[pose].multiplyMatrices(camera.matrixWorldInverse,row.anim.root.matrixWorld);
  };
  return strip;
}

function installAnimationStrips(root, layers) {
  const strips=[];
  let span=[];
  function flush() {
    const strip=span.length>1 && animationStrip(span);
    if (strip) { root.add(strip); strips.push(strip); }
    span=[];
  }
  for (const row of layers) {
    if (!row.anim || !row.batchSide) { flush(); continue; }
    if (span.length===STRIP_SIZE || (span.length && span[0].batchSide!==row.batchSide)) flush();
    span.push(row);
  }
  flush();
  return strips;
}

// base 形如 "../../data/web/scenes/<id>/"；目录名统一小写（兼容 macOS 大小写不敏感）
// 本地服务/浏览器偶发连接重置：取数重试（最终仍失败才抛出，由调用方决定兜底）
async function fetchJSON(url, tries = 3) {
  for (let i = 0; ; i++) {
    try { const response = await fetch(url);
      if (!response.ok) throw Error(url + " HTTP " + response.status);
      return await response.json(); }
    catch (e) {
      if (i >= tries - 1) throw e;
      await new Promise(r => setTimeout(r, 120 * (i + 1)));
    }
  }
}

let motionPromise, extraPromise, trackIndex, affinePromise, cameraPromise;
function getCameras(V) {
  return cameraPromise ||= fetchJSON("../../data/web/scenes/camera.json"+V,1).then(data=>{
    if (data.schema!=="odin-sphere-port/camera@1") throw Error("camera schema");
    return data.scenes;
  }).catch(e=>{cameraPromise=null;console.warn("OSB camera unavailable",e);return {};});
}
function getAffines(V) {
  return affinePromise ||= fetchJSON("../../data/web/scenes/stage_affine.json"+V,1)
    .then(d=>d.scenes).catch(()=>{affinePromise=null; console.warn("stage affine transforms unavailable"); return {};});
}
async function extraTracks(id,V) {
  const base="../../data/web/scenes/";
  const index=await (trackIndex ||= fetchJSON(base+"stage_tracks.json"+V,1)
    .then(d=>d.scenes).catch(e=>{trackIndex=null;console.warn("stage tracks unavailable",e);return {};}));
  if (!index[id]) return {};
  return fetchJSON(base+index[id]+V);
}
function getMotion(V) {
  return motionPromise ||= fetchJSON("../../data/web/scenes/stage_motion.json"+V, 1)
    .then(d => d.scenes).catch(() => { motionPromise=null; return {}; });
}

// Share identical textures across the active room and one anticipated room.
// A ready promise owns one reference per slot, even while decoding.
const pool = new Map();
let anticipated;
const stats = {loads:0, reused:0, hot:0};
export function sceneStats() {
  return {...stats, retained:pool.size, pending:!!anticipated};
}

function release(slots) {
  for (const entry of slots) if (entry && --entry.refs===0) {
    pool.delete(entry.key);
    entry.promise.then(tex=>{
      for (const material of matCache.get(tex) || []) material?.dispose();
      matCache.delete(tex);
      tex.dispose();
    },()=>{});
  }
}

async function readRoom(dir,V) {
  const base = "../../data/web/scenes/" + dir + "/";
  const [data, motions, extra, tracks, affines, cameras] = await Promise.all([
    fetchJSON(base + "scene.json" + V), getMotion(V),
    extraPromise ||= fetchJSON("../../data/web/scenes/extra_motion.json"+V,1).then(d=>d.scenes).catch(()=>({})),
    dir.startsWith("k9_") ? extraTracks(dir.slice(3),V) : {},
    dir.startsWith("k9_") ? getAffines(V) : {},
    dir.startsWith("k9_") ? getCameras(V) : {}]);
  const motion = data.stage && motions[data.id.toLowerCase()];
  const affine = motion && affines[data.id.toLowerCase()];
  const slots = (data.textures || []).map((t,i)=>{
    if (!t) return null;
    const digest = motion?.textureKeys?.[i];
    const key = (digest || base+t.file)+V;
    let entry = pool.get(key);
    if (!entry) {
      stats.loads++;
      entry = {key,refs:0,promise:loadTex(base,t.file,V,digest)};
      pool.set(key,entry);
    } else stats.reused++;
    entry.refs++;
    return entry;
  });
  try {
    const textures = await Promise.all(slots.map(t=>t?.promise));
    return {data,motion,extra,tracks,affine,slots,textures,framing:cameras[data.id?.toLowerCase()]};
  } catch (e) { release(slots); throw e; }
}

function forget() {
  if (!anticipated) return;
  anticipated.promise.then(room=>release(room.slots),()=>{});
  anticipated=null;
}
export function prepareScene(sceneId,V) {
  const dir = sceneId.toLowerCase();
  if (anticipated?.dir===dir) return;
  forget();
  const promise = readRoom(dir,V);
  anticipated={dir,promise};
  promise.catch(()=>{ if (anticipated?.promise===promise) anticipated=null; });
}
export async function loadScene(sceneId,V) {
  const dir = sceneId.toLowerCase();
  let pending;
  if (anticipated?.dir===dir) {
    stats.hot++;
    pending=anticipated.promise;
    anticipated=null;
  } else forget();
  const room=await (pending || readRoom(dir,V));
  try { return assemble(sceneId,room); }
  catch (e) { disposeTextureArray(room.textures); release(room.slots); throw e; }
}
function assemble(sceneId,{data,motion,extra,tracks,affine,slots,textures,framing}) {
  const x0 = motion ? data.stage.rect[0] : 0;
  const root = new THREE.Group();
  root.name = "scene";
  const layers = [];
  const animLayers = [];
  const adaptStone=!originalOcclusion && /^area(?:03_|54_a_)/i.test(data.id);
  let focus,stoneMaterials;
  let band = 0;
  // Band + parallax row shared by the legacy path and the v2.1 batch path.
  function computeRow(layer) {
    const index = Number(layer.name?.split("_").pop());
    const row = {group:null, anim:null, index, k:1-(layer.parallax ?? 0.5), ky:0, period:0};
    if (motion && motion.groups.length && Number.isFinite(index)) {
      while (motion.groups[band+1]?.[0] <= index) ++band;
      const [,px,py,period] = motion.groups[band];
      row.k = 1-px;
      row.ky = 1-py;
      // All tracks of one sky must use the same transform. A sky can
      // include small details far outside the visible region.
      if (px===0 && band===0 && !motion.wrap[band] && sky) row.sky=sky;

      if (motion.wrap[band] && period > 0) {
        row.period = period;
        let lo = Infinity, hi = -Infinity;
        for (const q of layer.quads) for (const [x] of q.dst) {
          lo = Math.min(lo,x); hi = Math.max(hi,x);
        }
        row.center = (lo + hi)/2;
        row.radius = (hi-lo)/2;
        row.copies = [];
      }
    }
    // k=1 follows the camera (sky); k=0 is attached to the world.
    // Foreground at/after actorAt must never be treated as distant sky.
    row.airBand = index >= motion?.actorAt ? 2 : row.k >= .7 ? 0 : row.k > .35 ? 1 : 2;
    return row;
  }
  function bindDepth(group,row) {
    group.traverse(mesh=>{
      if (!mesh.isMesh) return;
      const geo=mesh.geometry;
      geo.setAttribute("stageBand",new THREE.BufferAttribute(
        new Uint8Array(geo.attributes.position.count).fill(row.airBand),1));
    });
  }
  function register(layer, group, anim, row = computeRow(layer)) {
    const index = row.index;
    if (adaptStone && index>=motion?.actorAt && stonework.has(layer.name.replace(/(?:_track\d+)?_\d+$/,""))) {
      focus??=new THREE.Vector2(-100000,-100000);
      stoneMaterials??=new Map();
      group.traverse(mesh=>{
        if (!mesh.isMesh || mesh.material.blending!==THREE.NormalBlending) return;
        const source=mesh.material;
        if (!stoneMaterials.has(source)) stoneMaterials.set(source,stoneMaterial(source,focus));
        mesh.material=stoneMaterials.get(source);
      });
    }
    bindDepth(group,row);
    row.group=group; row.anim=anim;
    layers.push(row);
    return row;
  }
  let order=-1000000, sky;
  const allLayers=[];
  for (const original of data.layers || []) {
    const supplemental=tracks.layers?.[original.name] || [];
    const source=original.anim ?? extra[data.id?.toLowerCase()]?.[original.name];
    const patch=tracks.primaryTime?.[original.name];
    if (source) original.anim={...source,...patch};
    else if (patch) {
      original.fog=patch.fog?.[0];
      if (patch.flags?.[0]) original.quads.forEach((q,i)=>q.flags=patch.flags[0][i]);
    }
    allLayers.push(original,...supplemental);
  }
  if (motion && allLayers.length && motion.groups[0]?.[1]===0) {
    const corners=allLayers[0].quads.flatMap(q=>q.dst);
    if (corners.length) {
      const min=Math.min(...corners.map(v=>v[0])), max=Math.max(...corners.map(v=>v[0]));
      if (max-min>700) sky={center:(min+max)/2,width:max-min};
    }
  }
  // v2.1 static-quad batching (B: web render adaptation). Adjacent static
  // layers inside one parallax band share a group transform, so same-material
  // runs can be concatenated into one BufferGeometry. Runs are appended in
  // their original paint order, and final meshes receive monotonically
  // increasing renderOrder, so translucent layering is unchanged.
  const noQuads = !/(?:\?|&)quads=1(?:&|$)/.test(globalThis.location?.search || "");
  const noArray = !/(?:\?|&)array=1(?:&|$)/.test(globalThis.location?.search || "");
  const flags = new URLSearchParams(globalThis.location?.search);
  const animBatch = flags.get("animbatch")==="1";
  const debug = flags.get("quaddbg")==="1";
  // Atmosphere weights depend on authored layers, not the number of draws.
  if (!noQuads) layers.logicalAirBands=[];
  const array = noQuads || noArray ? null : buildTextureArray(textures);
  const solidTex = textures.find(Boolean) || null;
  let pending = null;
  function flushBatch() {
    if (!pending) return;
    const {geos, tex, blend, solid, flame, row, lo, hi} = pending;
    const material = pending.array ? arrayMaterial(pending.array, blend, flame)
      : materialFor(tex, blend, solid);
    const mesh = new THREE.Mesh(mergeGeometries(geos), material);
    mesh.renderOrder = order++;
    if (debug) mesh.userData.staticRuns=geos.length;
    const g = new THREE.Group();
    g.name = "scene:" + (row.name || "layer");
    g.add(mesh);
    if (row.period) {
      row.center = (lo + hi) / 2;
      row.radius = (hi - lo) / 2;
      row.copies = [];
    }
    bindDepth(g,row);
    row.group = g;
    row.anim = null;
    layers.push(row);
    root.add(g);
    pending = null;
  }
  for (const layer of allLayers) {
    const index=Number(layer.name.split("_").pop());
    const tint=motion?.tints?.[index];
    const reflection=motion?.mirrors?.[index];
    if (reflection) {
      const [fx,fy,x,y]=reflection;
      if (layer.anim) {
        const p=layer.anim.place;
        layer.anim.place={...p,sx:fx?-p.sx:p.sx,sy:fy?-p.sy:p.sy};
      }
      // Also mirror bounds used for wrapping the animated layer.
      for (const q of layer.quads) for (const v of q.dst) {
        if (fx) v[0]=2*x-v[0];
        if (fy) v[1]=2*y-v[1];
      }
    }
    if (affine?.[index]) placeAffine(layer,affine[index],reflection);
    if (order<0 && index>=motion?.actorAt) {
      flushBatch(); // Commit the pending background with its original negative order.
      order=100000;
    }

    const row = computeRow(layer);
    layers.logicalAirBands?.push(row.airBand);
    const stone = adaptStone && index>=motion?.actorAt &&
      stonework.has((layer.name || "").replace(/(?:_track\d+)?_\d+$/,""));
    // Wrap (period) layers derive their group centre/radius from all quads in
    // the layer; merging them changes the integer period snap phase (measured
    // 0.21% pixels, max 83). Sky layers share one room-wide centre/width and
    // therefore one transform, so they merge exactly as long as the shared
    // sky identity matches. This path is opt-in (?quads=1); the default
    // remains the v2.0 per-layer path, which is pixel-identical to HEAD.
    if (!layer.anim && !stone && !noQuads && !row.period && layer.quads?.length) {
      let lo = Infinity, hi = -Infinity;
      for (const q of layer.quads) for (const [x] of q.dst) { lo = Math.min(lo,x); hi = Math.max(hi,x); }
      const bkey = row.k + "|" + row.ky
        + "|" + (row.sky ? "s" + row.sky.center + "|" + row.sky.width : "");
      let run = [], runKey = "";
      const flushRun = () => {
        if (!run.length) return;
        const solid = (run[0].flags&4) ? 4 : 0;
        const texture = textures[run[0].tex];
        const flame = !solid && texture?.userData?.flameSheet ? 1 : 0;
        // With a room-wide texture array the sheet index no longer switches
        // material, so same-band runs merge across textures and across the
        // no-map solid runs (which sample an opaque white array layer).
        const useArray = !!array;
        const key = solid ? "a|" + run[0].blend + "|" + flame
          : useArray ? "a|" + run[0].blend + "|" + flame
          : run[0].tex + "|" + run[0].blend + "|" + (run[0].flags&4);
        if (!pending || pending.bkey!==bkey || pending.key!==key) {
          flushBatch();
          pending = {
            bkey, key, tex: solid ? solidTex : texture,
            blend: run[0].blend, solid, flame, array: useArray ? array : null,
            row: {...row, name: layer.name, copies: row.period ? [] : undefined},
            geos: [], lo: Infinity, hi: -Infinity,
          };
        }
        let geo = buildGeometry(run, texture, tint);
        if (useArray) {
          const info = solid ? array.solid : array.byTex.get(texture);
          if (info) {
            if (!solid) {
              const uv = geo.attributes.uv.array;
              for (let i = 0; i < uv.length; i += 2) { uv[i] *= info.sx; uv[i+1] *= info.sy; }
            }
            const layers = new Float32Array(geo.attributes.position.count).fill(info.layer);
            geo.setAttribute("texLayer", new THREE.BufferAttribute(layers, 1));
          }
        }
        pending.geos.push(applyFog(geo, layer.fog));
        pending.lo = Math.min(pending.lo, lo);
        pending.hi = Math.max(pending.hi, hi);
        run = [];
      };
      for (const q of (layer.quads || [])) {
        if (!textures[q.tex] || (q.flags&2)) continue;
        const key = q.tex + "|" + q.blend + "|" + (q.flags&4);
        if (key !== runKey) { flushRun(); runKey = key; }
        run.push(q);
      }
      flushRun();
      continue;
    }
    flushBatch();

    const g = new THREE.Group();
    g.name = "scene:" + (layer.name || "layer");
    if (layer.anim) {
      if (animBatch && !row.period && !stone) row.batchSide=order<0?-1:1;
      const anim = makeAnimLayer(layer, textures, order, tint);
      order = anim.nextOrder;
      g.add(anim.root);
      root.add(g);
      register(layer,g,anim,row);
      animLayers.push({ name: layer.name, anim });
      continue;
    }
    // 相邻且同纹理/同混合的 quad 合成一次 draw call（图层内绘制顺序不变）
    let run = [], runKey = "";
    const flush = () => {
      if (run.length) { g.add(makeQuads(run, textures[run[0].tex], order++, tint)); run = []; }
    };
    for (const q of (layer.quads || [])) {
      if (!textures[q.tex] || (q.flags&2)) continue;
      const key = q.tex + "|" + q.blend + "|" + (q.flags&4);
      if (key !== runKey) { flush(); runKey = key; }
      run.push(q);
    }
    flush();
    if (layer.fog) applyColor(g,layer.fog);
    root.add(g);
    // scene.json 的 parallax 是"远近度"（0=远、1=近，数据侧估计值）
    // 渲染跟随系数 k = 1 - depth：越大越贴近屏幕（视差越慢）
    register(layer,g,null,row);
  }
  flushBatch();

  for (const tex of textures) if (tex) applyTextureSampling(tex);
  if (array) {
    array.tex.userData.stageOblique = textures.some(t=>t?.userData.stageOblique);
    array.tex.userData.stageAtlas = textures.some(t=>t?.userData.stageAtlas);
    applyTextureSampling(array.tex);
  }
  const strips = animBatch ? installAnimationStrips(root,layers) : null;
  const scene = {
    id: data.id || sceneId,
    root,
    layers,
    animLayers, motion, framing, extraTracks:allLayers.length-data.layers.length,
    bounds: data.bounds || { x1: -1200, x2: 1200 },
    groundY: data.ground_y ?? 0,
    platforms: data.platforms || [],
    data,
    // 释放本场景的几何/纹理（整页重载以外的切场路径用）
    dispose() {
      if (this.disposed) return;
      this.disposed=true;
      const resources = new Set();
      root.traverse(o => {
        if (o.geometry) resources.add(o.geometry);
      });
      for (const r of resources) r.dispose();
      if (array) disposeTextureArray(textures);
      if (strips) for (const strip of strips) for (const m of strip.material) m.dispose();
      if (debug && globalThis.__sceneDebug===this) delete globalThis.__sceneDebug;
      if (stoneMaterials) for (const m of stoneMaterials.values()) m.dispose();
      release(slots);
    },
    // 清空动画时序（测试/重开时保证确定性）
    animReset() {
      for (const l of layers) if (l.anim) {
        l.anim.idx = 0; l.anim.acc = 0; l.anim.root.visible=true;
        applyAnimFrame(l.anim);
      }
    },
    // cameraX：视差平移；dt：动画层按 60fps 帧时序推进（0 = 暂停）
    update(cameraX, dt = 0, cameraY = 0, viewWidth = 800, player) {
      quietCamera(root.parent,dt,player);
      // Body centre is 120 above the collision plane (player.y - 30).
      if (focus) {
        if (Number.isFinite(player?.x) && Number.isFinite(player?.y)) focus.set(player.x,player.y+90);
        else focus.set(cameraX+viewWidth+512,cameraY);
      }
      for (const l of layers) {
        if (l.hideForFlight) {
          l.group.visible=false;
          for (const copy of l.copies??[]) if (copy) copy.visible=false;
          continue;
        }
        let x = (cameraX + x0)*l.k;
        // x0 and floor_y were subtracted by the baker. Parallax is
        // measured from stage zero in *both* axes. Y points down in OSB.
        const y = (cameraY - (data.stage?.floor_y ?? 0))*l.ky;
        if (l.sky) {
          const {center,width} = l.sky;
          const sx = Math.max(1,viewWidth*1.025/width);
          x=cameraX-center*sx;
          l.group.scale.x=sx;
        }
        if (l.period) x += Math.round((cameraX - x - l.center)/l.period)*l.period;
        l.group.position.set(x,y,0);
        if (l.anim) {
          const a = l.anim;
          a.acc += dt * 60;
          let guard = 0;
          while (a.acc >= a.times[a.idx][2] && guard++ < 500) {
            a.acc -= a.times[a.idx][2];
            if (a.idx+1<a.times.length) ++a.idx;
            else if (a.loop>=0 && a.loop<a.times.length) a.idx=a.loop;
            else { a.root.visible=!a.hideEnd; a.acc=0; break; }
            applyAnimFrame(a);
          }
        }
        if (l.anim?.interp?.[l.anim.idx]?.[0]) applyAnimFrame(l.anim);
        // A tile crossing a seam may be visible on both sides. Clones share all
        // geometry/materials. Only the per-key transform and visibility change.
        if (l.period) {
          const pairs = Math.ceil((viewWidth/2 + l.radius) / l.period + 0.5);
          for (let j=0; j<Math.max(l.copies.length,2*pairs); j++) {
            const xx = x + (j%2 ? 1 : -1) * l.period * (1 + Math.floor(j/2));
            const show = Math.abs(xx+l.center-cameraX) <= viewWidth/2+l.radius+8;
            if (show && !l.copies[j]) {
              l.copies[j] = l.group.clone();
              root.add(l.copies[j]);
            }
            const g = l.copies[j];
            if (!g) continue;
            g.visible = show;
            if (!show) continue;
            g.position.set(xx,y,0);
            if (l.anim) {
              const a = g.children[0];
              a.visible=l.anim.root.visible;
              a.matrix.copy(l.anim.root.matrix);
              a.matrixWorldNeedsUpdate = true;
              a.children.forEach((k,i) => k.visible = l.anim.keys[i].visible);
            }
          }
        }
      }
    },
  };
  // Read-only probe for the v2.1 static-quad batching benchmark. Off by default;
  // only a ?quaddbg=1 page exposes the assembled scene graph.
  if (debug) {
    // Record actual submissions, not just query flags or constructed meshes.
    let canvas;
    const probe = scene.batchProbe = {
      getCanvas() { return canvas; },
      staticEnabled:!noQuads, animatedEnabled:animBatch,
      reset() {
        canvas=null;
        Object.assign(this,{camera:null,legacy:0,staticDraws:0,staticRuns:0,
          animatedDraws:0,animatedRuns:0});
      },
    };
    probe.reset();
    root.traverse(mesh=>{
      if (!mesh.isMesh) return;
      const before=mesh.onBeforeRender;
      mesh.onBeforeRender=function(renderer,world,camera,geometry,material,group) {
        before.call(this,renderer,world,camera,geometry,material,group);
        canvas=renderer.domElement;
        probe.camera ??= [camera.position.x,camera.position.y,camera.zoom,camera.left,camera.right,camera.top,camera.bottom];
        if (this.userData.staticRuns) {
          probe.staticDraws++;
          probe.staticRuns+=this.userData.staticRuns;
        } else if (strips?.includes(this)) {
          probe.animatedDraws++;
          if (group===geometry.groups[0]) probe.animatedRuns+=this.userData.sourceRuns;
        } else probe.legacy++;
      };
    });
    globalThis.__sceneDebug = scene;
  }
  return scene;
}
