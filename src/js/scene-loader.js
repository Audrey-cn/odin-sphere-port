// 场景加载器：读 data/web/scenes/<id>/scene.json（契约见 docs/07）
// 图层按 parallax 平移：group.x = cameraX * parallax（1=跟随镜头/固定，0=世界锁定）
// 每个 quad 用 8×8 细分网格双线性映射（背景层多为梯形拼接）

import * as THREE from "../vendor/three.module.js";

const GRID = 8;
const matCache = new WeakMap();   // texture → blend → material（避免每个 quad 编译一个材质）

function materialFor(tex, blend) {
  let m = matCache.get(tex);
  if (!m) matCache.set(tex, m = []);
  return m[blend] || (m[blend] = new THREE.MeshBasicMaterial({
    map: tex, transparent: true, depthTest: false, depthWrite: false,
    side: THREE.DoubleSide, vertexColors: true,
    blending: blend === 0 ? THREE.NormalBlending : THREE.AdditiveBlending,
    opacity: blend === 1 ? 0.25 : 1,
  }));
}

function rgbaOf(s) {
  if (typeof s !== "string" || s[0] !== "#" || s.length < 7) return [1, 1, 1, 1];
  const h = s.slice(1);
  return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255)
    .concat(h.length >= 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1);
}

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

function makeQuads(quads, tex, order) {
  const n = GRID + 1, vc = n * n, ic = GRID * GRID * 6;
  const pos = new Float32Array(quads.length * vc * 3);
  const uv = new Float32Array(quads.length * vc * 2);
  const col = new Float32Array(quads.length * vc * 4);
  const idx = new Uint32Array(quads.length * ic);
  const tw = tex.image.width, th = tex.image.height;
  quads.forEach((quad, qi) => {
    const d = quad.dst, u = quad.uv, vo = qi * vc, io = qi * ic;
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
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeBoundingSphere();
  const mesh = new THREE.Mesh(geo, materialFor(tex, quads[0].blend));
  mesh.renderOrder = order;
  return mesh;
}

// 动画层：keys 为原始局部 quad（未过 trans），times 按帧推进，逐帧套用 2D 仿射
function applyAnimFrame(anim) {
  const t = anim.times[anim.idx];
  for (let i = 0; i < anim.keys.length; i++) anim.keys[i].visible = i === t[0];
  const [mx, my, rz, sxq, syq] = anim.trans[t[1]];
  const { sx, sy, x: X, y: Y } = anim.place;
  const cz = Math.cos(rz), sz = Math.sin(rz);
  // 数据 y 向下；makeQuads 已取反，故矩阵按 diag(1,-1) 共轭后再写入
  anim.root.matrix.set(
    sx * sxq * cz, sx * syq * sz, 0, sx * mx + X,
    -sy * sxq * sz, sy * syq * cz, 0, -(sy * my + Y),
    0, 0, 1, 0,
    0, 0, 0, 1);
  anim.root.matrixWorldNeedsUpdate = true;
}

function makeAnimLayer(layer, texs, order) {
  const root = new THREE.Group();
  root.matrixAutoUpdate = false;
  const keys = (layer.anim.keys || []).map(rows => {
    const kg = new THREE.Group();
    let run = [], runKey = "";
    const flush = () => { if (run.length) { kg.add(makeQuads(run, texs[run[0].tex], order++)); run = []; } };
    for (const r of rows) {
      const [dst, uv, tex, blend, color] = r;
      if (!texs[tex]) continue;
      const key = tex + "|" + blend;
      if (key !== runKey) { flush(); runKey = key; }
      run.push({ dst, uv, tex, blend, color });
    }
    flush();
    return kg;
  });
  for (const kg of keys) { root.add(kg); kg.visible = false; }
  const anim = { root, keys, times: layer.anim.times, trans: layer.anim.trans,
                 place: layer.anim.place, idx: 0, acc: 0 };
  applyAnimFrame(anim);
  return anim;
}

// base 形如 "../../data/web/scenes/<id>/"；目录名统一小写（兼容 macOS 大小写不敏感）
// 本地服务/浏览器偶发连接重置：取数重试（最终仍失败才抛出，由调用方决定兜底）
async function fetchJSON(url, tries = 3) {
  for (let i = 0; ; i++) {
    try { return await (await fetch(url, { cache: "no-store" })).json(); }
    catch (e) {
      if (i >= tries - 1) throw e;
      await new Promise(r => setTimeout(r, 120 * (i + 1)));
    }
  }
}

export async function loadScene(sceneId, V) {
  const dir = sceneId.toLowerCase();
  const base = "../../data/web/scenes/" + dir + "/";
  const data = await fetchJSON(base + "scene.json" + V);
  const textures = await Promise.all((data.textures || [])
    .map(t => t ? loadTex(base, t.file, V) : null));
  const root = new THREE.Group();
  root.name = "scene";
  const layers = [];
  const animLayers = [];
  let order = -800;   // 场景层全部落在世界层（地面 -90 之下）
  for (const layer of (data.layers || [])) {
    const g = new THREE.Group();
    g.name = "scene:" + (layer.name || "layer");
    if (layer.anim) {
      const anim = makeAnimLayer(layer, textures, order++);
      g.add(anim.root);
      root.add(g);
      layers.push({ group: g, k: 1 - (layer.parallax ?? 0.5), anim });
      animLayers.push({ name: layer.name, anim });
      continue;
    }
    // 相邻且同纹理/同混合的 quad 合成一次 draw call（图层内绘制顺序不变）
    let run = [], runKey = "";
    const flush = () => {
      if (run.length) { g.add(makeQuads(run, textures[run[0].tex], order++)); run = []; }
    };
    for (const q of (layer.quads || [])) {
      if (!textures[q.tex]) continue;
      const key = q.tex + "|" + q.blend;
      if (key !== runKey) { flush(); runKey = key; }
      run.push(q);
    }
    flush();
    root.add(g);
    // scene.json 的 parallax 是"远近度"（0=远、1=近，数据侧估计值）
    // 渲染跟随系数 k = 1 - depth：越大越贴近屏幕（视差越慢）
    layers.push({ group: g, k: 1 - (layer.parallax ?? 0.5) });
  }

  return {
    id: data.id || sceneId,
    root,
    layers,
    animLayers,
    bounds: data.bounds || { x1: -1200, x2: 1200 },
    groundY: data.ground_y ?? 0,
    platforms: data.platforms || [],
    data,
    // 释放本场景的几何/纹理（整页重载以外的切场路径用）
    dispose() {
      root.traverse(o => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) o.material.dispose();
      });
      for (const t of textures) t?.dispose();
    },
    // 清空动画时序（测试/重开时保证确定性）
    animReset() {
      for (const l of layers) if (l.anim) {
        l.anim.idx = 0; l.anim.acc = 0;
        applyAnimFrame(l.anim);
      }
    },
    // cameraX：视差平移；dt：动画层按 60fps 帧时序推进（0 = 暂停）
    update(cameraX, dt = 0) {
      for (const l of layers) {
        l.group.position.x = cameraX * l.k;
        if (l.anim) {
          const a = l.anim;
          a.acc += dt * 60;
          let guard = 0;
          while (a.acc >= a.times[a.idx][2] && guard++ < 500) {
            a.acc -= a.times[a.idx][2];
            a.idx = (a.idx + 1) % a.times.length;
            applyAnimFrame(a);
          }
        }
      }
    },
  };
}
