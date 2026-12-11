// 场景加载器：读 data/web/scenes/<id>/scene.json（契约见 docs/07）
// 图层按 parallax 平移：group.x = cameraX * parallax（1=跟随镜头/固定，0=世界锁定）
// 每个 quad 用 8×8 细分网格双线性映射（背景层多为梯形拼接）

import * as THREE from "../vendor/three.module.js";

const GRID = 8;

function bilinear(c0, c1, c2, c3, p, q) {
  return [
    (1 - p) * (1 - q) * c0[0] + p * (1 - q) * c1[0] + p * q * c2[0] + (1 - p) * q * c3[0],
    (1 - p) * (1 - q) * c0[1] + p * (1 - q) * c1[1] + p * q * c2[1] + (1 - p) * q * c3[1],
  ];
}

async function loadTex(base, file, V) {
  const tex = await new THREE.TextureLoader().loadAsync(base + file + V);
  tex.flipY = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipMapLinearFilter;
  tex.generateMipmaps = true;
  return tex;
}

function makeQuad(layer, quad, textures, order) {
  const n = GRID + 1;
  const pos = new Float32Array(n * n * 3);
  const uv = new Float32Array(n * n * 2);
  const tex = textures[quad.tex];
  const tw = tex.image.width, th = tex.image.height;
  const d = quad.dst, u = quad.uv;

  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const p = i / GRID, q = j / GRID;
      const xyz = bilinear(d[0], d[1], d[2], d[3], p, q);
      const k = j * n + i;
      pos[k * 3] = xyz[0];
      pos[k * 3 + 1] = -xyz[1];      // 数据 y 向下 → three y 向上
    }
  }
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const p = i / GRID, q = j / GRID;
      const uvv = bilinear(u[0], u[1], u[2], u[3], p, q);
      const k = j * n + i;
      uv[k * 2] = uvv[0] / tw;
      uv[k * 2 + 1] = uvv[1] / th;
    }
  }
  const idx = [];
  for (let j = 0; j < GRID; j++)
    for (let i = 0; i < GRID; i++) {
      const a = j * n + i, b = a + 1, c = a + n, dd = c + 1;
      idx.push(a, c, b, b, c, dd);
    }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setIndex(idx);
  const blend = quad.blend === 0 ? THREE.NormalBlending : THREE.AdditiveBlending;
  const mat = new THREE.MeshBasicMaterial({
    map: tex, transparent: true, depthTest: false, depthWrite: false,
    side: THREE.DoubleSide, blending: blend,
    opacity: quad.blend === 1 ? 0.25 : 1,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = order;
  mesh.frustumCulled = false;
  return mesh;
}

// base 形如 "../../data/web/scenes/<id>/"；目录名统一小写（兼容 macOS 大小写不敏感）
export async function loadScene(sceneId, V) {
  const dir = sceneId.toLowerCase();
  const base = "../../data/web/scenes/" + dir + "/";
  const data = await (await fetch(base + "scene.json" + V, { cache: "no-store" })).json();
  const textures = [];
  for (const t of (data.textures || [])) {
    textures.push(t ? await loadTex(base, t.file, V) : null);
  }

  const root = new THREE.Group();
  root.name = "scene";
  const layers = [];
  let order = -800;   // 场景层全部落在世界层（地面 -90 之下）
  for (const layer of (data.layers || [])) {
    const g = new THREE.Group();
    g.name = "scene:" + (layer.name || "layer");
    for (const q of (layer.quads || [])) {
      if (!textures[q.tex]) continue;
      g.add(makeQuad(layer, q, textures, order++));
    }
    root.add(g);
    // scene.json 的 parallax 是"远近度"（0=远、1=近，数据侧估计值）
    // 渲染跟随系数 k = 1 - depth：越大越贴近屏幕（视差越慢）
    layers.push({ group: g, k: 1 - (layer.parallax ?? 0.5) });
  }

  return {
    id: data.id || sceneId,
    root,
    layers,
    bounds: data.bounds || { x1: -1200, x2: 1200 },
    groundY: data.ground_y ?? 0,
    platforms: data.platforms || [],
    data,
    // cameraX：视差平移
    update(cameraX) {
      for (const l of layers) l.group.position.x = cameraX * l.k;
    },
  };
}
