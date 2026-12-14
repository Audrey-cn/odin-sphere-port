// 数据驱动的 FMBS 动画播放器
// - 按动作包内各槽位的最大形变分配细分网格，姿态切换只更新 position/uv 缓冲与材质
// - inKey：0 阶跃 / 1 线性 / 2 平滑(smoothstep)
// - s7：段内 move（数据 y 向下 → 屏幕取反）/ scale
// - flip：外层 group.scale.x

import * as THREE from "../vendor/three.module.js";

// A bilinear patch has a mixed term D*p*q. On each grid triangle the
// deviation from the patch is bounded by |D|/(4*grid²). Limit it to 0.25
// source units in position and UV, retaining the old 24 subdivisions as cap.
// Use one stable allocation per slot across all clips and interpolation.
const grids = new WeakMap();
function curvature([a,b,c,d]) {
  return Math.hypot(a[0]-b[0]+c[0]-d[0],a[1]-b[1]+c[1]-d[1]);
}
function slotGrids(data) {
  if (grids.has(data)) return grids.get(data);
  const sizes = [];
  for (const clip of Object.values(data.anims)) {
    for (const seg of clip.segs) seg.layers.forEach((layer,i)=>{
      const d = Math.max(curvature(layer.dst),curvature(layer.uv));
      const min = Array.isArray(layer.color) ? 16 : 3;
      sizes[i] = Math.min(24,Math.max(sizes[i] || min,min,Math.ceil(Math.sqrt(d))));
    });
  }
  grids.set(data,sizes);
  return sizes;
}
const FADE_FRAMES = 4;      // 动作切换交叉淡入时长（60fps ≈ 0.067s）
const MORPH_MAX = 220;      // 逐层形变匹配的最大质心位移（px），超出只淡出

function bilinear(c0, c1, c2, c3, p, q) {
  return [
    (1 - p) * (1 - q) * c0[0] + p * (1 - q) * c1[0] + p * q * c2[0] + (1 - p) * q * c3[0],
    (1 - p) * (1 - q) * c0[1] + p * (1 - q) * c1[1] + p * q * c2[1] + (1 - p) * q * c3[1],
  ];
}

function centroid(c) {
  return [(c[0][0] + c[1][0] + c[2][0] + c[3][0]) / 4,
          (c[0][1] + c[1][1] + c[2][1] + c[3][1]) / 4];
}

// A single atlas contains faces, limbs and effects. Never interpolate across regions.
function sameRegion(a, b) {
  return a === b || !!a && !!b && a.every(([u,v], i) => b[i][0] === u && b[i][1] === v);
}
const locomotion = new Set(["IDLE","WALK","RUN"]);

function lerpCorners(a, b, t) {
  return b.map((c, k) => [a[k][0] + (c[0] - a[k][0]) * t,
                          a[k][1] + (c[1] - a[k][1]) * t]);
}

// 把四角的 dst/uv 写入双线性网格。
// vStart/vCount 让合批几何的一段连续顶点只写自己那层切片，网格边长由本段长度推出。
function writeGrid(pos, uv, corners, u0, tw, th, vStart = 0, vCount = pos.length / 3) {
  const n = Math.round(Math.sqrt(vCount)), grid = n-1;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const p = i / grid, q = j / grid;
      const u = bilinear(u0[0],u0[1],u0[2],u0[3], p, q);
      const k = vStart + j * n + i;
      uv[k * 2] = u[0] / tw;
      uv[k * 2 + 1] = u[1] / th;
      const x = (1 - p) * (1 - q) * corners[0][0] + p * (1 - q) * corners[1][0] + p * q * corners[2][0] + (1 - p) * q * corners[3][0];
      const y = (1 - p) * (1 - q) * corners[0][1] + p * (1 - q) * corners[1][1] + p * q * corners[2][1] + (1 - p) * q * corners[3][1];
      pos[k * 3] = x;
      pos[k * 3 + 1] = -y;
    }
}

// RE multi-track bundles preserve per-quad colours and the track multiplier.
// The optional fields are absent on opaque white layers and older bundles.
const white=[1,1,1,1];
// As in the scene and drama renderers, bit 2 selects untextured colour.
// Keep a shared white map so a slot can switch modes without a shader change.
const solid = new THREE.DataTexture(new Uint8Array([255,255,255,255]),1,1);
solid.needsUpdate = true;
const textureId = layer => layer.flags&4 ? -2 : layer.tex;
function channels(value) {
  return value ? [1,3,5,7].map(i=>parseInt(value.slice(i,i+2),16)/255) : white;
}
// 颜色属性在构造时就分配为纯白；合批材质默认 vertexColors=true。
// 这里只在层颜色/倍率变化时重写 RGBA 缓冲，返回是否变化。
function applyColor(slot,layer) {
  const {color,tint}=layer;
  const grid=slot.grid;
  if (slot.color===color && slot.tint===tint) return false;
  slot.color=color;
  slot.tint=tint;
  const multiplier=channels(tint);
  const corners=Array.isArray(color) ? color.map(channels) : null;
  const single=corners ? null : channels(color);
  const out=slot.geo.getAttribute("color").array;
  if (single) {
    const v=single.map((c,i)=>c*multiplier[i]);
    for (let k=0;k<out.length;k+=4) out.set(v,k);
  } else {
    let k=0;
    for (let y=0;y<=grid;y++) for (let x=0;x<=grid;x++) {
      const p=x/grid, q=y/grid;
      for (let i=0;i<4;i++) {
        out[k++]=multiplier[i]*((1-p)*(1-q)*corners[0][i]+p*(1-q)*corners[1][i]+
          p*q*corners[2][i]+(1-p)*q*corners[3][i]);
      }
    }
  }
  slot.geo.getAttribute("color").needsUpdate=true;
  return true;
}

// 每 (texture, blend) 档只建一份材质：map 固定，首次绑定后不再 needsUpdate。
// vertexColors 恒开，颜色全部走顶点 RGBA；纯白层与有色层共用同一着色器变体。
function makeMaterial(blend, texture) {
  const add = blend !== 0;
  const m = new THREE.MeshBasicMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide, forceSinglePass: true,
    blending: add ? THREE.AdditiveBlending : THREE.NormalBlending,
    opacity: blend === 1 ? 0.25 : 1,
    map: texture,
    vertexColors: true,
  });
  m.needsUpdate = true;      // 首次绑定才编译着色器变体
  return m;
}

// 普通对象（accept_guard 的假纹理）没有 uuid，用 WeakMap 发稳定 id。
let textureSeq = 0;
const textureIds = new WeakMap();
function textureKey(texture) {
  let id = textureIds.get(texture);
  if (!id) textureIds.set(texture, id = ++textureSeq);
  return id;
}
const blendIndex = b => b === 0 || b === 6 ? 0 : b === 1 ? 1 : 2;
const BATCH_MIN_SLOTS = 4;   // 同键至少 4 个潜在槽位才值得合批（保留少量纯色特效层的原始顺序）

export class AnimPlayer {
  // batchDefault 可整体回退：主会话或测试在构造前设 AnimPlayer.batchDefault = false。
  static batchDefault = true;

  constructor(data, textures, baseOrder = 0, options = {}) {
    this.baseOrder = baseOrder;
    this.data = data;
    this.textures = textures;
    this.fps = data.fps;
    this.anims = data.anims;

    this.flipGroup = new THREE.Group();
    this.moveGroup = new THREE.Group();
    this.flipGroup.add(this.moveGroup);
    // 跨动作交叉淡入：切换时快照旧姿态，作为独立半透明层淡出
    this.ghostGroup = new THREE.Group();
    this.ghostGroup.name = "crossfade";
    this.flipGroup.add(this.ghostGroup);
    this.ghostMoveFrom = null;
    this.ghostMoveTo = null;
    this.ghostScaleFrom = null;
    this.ghostScaleTo = null;
    this.fade = 1;
    this.opacity = 1;
    this.fadeFrame = 0;
    this.fadeDur = 0;

    // 材质池：本实例内每个 texture 只建三档 blend 材质，槽位共享（替代原先每槽 3 份）。
    this._materials = new Map();
    // 回退：AnimPlayer.batchDefault = false；浏览器亦可用 ?nobatch=1 全局关闭合批。
    const queryNoBatch = /(?:\?|&)nobatch=1(?:&|$)/.test(globalThis.location?.search || "");
    this.batching = options.batch !== false && AnimPlayer.batchDefault !== false && !queryNoBatch;
    this.batches = new Map();
    this.batchSeq = 0;

    this.slots = [];
    const sizes = slotGrids(data);
    for (let i = 0; i < sizes.length; i++) {
      const grid = sizes[i];
      const n = grid + 1;
      const geo = new THREE.BufferGeometry();
      const pos = new Float32Array(n * n * 3);
      const uv = new Float32Array(n * n * 2);
      // 顶点 RGBA 恒存在：白层也是 1,1,1,1，材质统一 vertexColors，避免中途切着色器。
      const color = new Float32Array(n * n * 4).fill(1);
      geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
      geo.setAttribute("color", new THREE.BufferAttribute(color, 4));
      const idx = [];
      for (let j = 0; j < grid; j++)
        for (let x = 0; x < grid; x++) {
          const a = j * n + x, b = a + 1, c = a + n, d = c + 1;
          idx.push(a, c, b, b, c, d);
        }
      geo.setIndex(idx);
      const initial = this._materialsFor(solid);
      const mesh = new THREE.Mesh(geo, initial[0]);
      mesh.frustumCulled = false;
      mesh.visible = false;
      mesh.renderOrder = baseOrder + i;
      mesh.userData.mats = initial;
      // 合批模式下槽位 mesh 只是逻辑/测试载体，需要时才挂到 moveGroup。
      if (!this.batching) this.moveGroup.add(mesh);
      this.slots.push({ index: i, grid, mesh, geo, pos, uv, tex: -1, blend: 0,
                        corners: null, uvs: null, texId: -1,
                        batchKey: null, batchVisible: false });
    }

    if (this.batching) this._buildBatches(sizes);

    this.anim = null;
    this.frame = 0;
    this.segIndex = -1;
    this.onEnd = null;
    this.loop = true;
  }

  // 预扫描所有段的层，把可能共享 (texture, blend) 且槽位数 >= BATCH_MIN_SLOTS 的
  // 键做成一份预分配动态几何；每层一段连续顶点 + 固定索引，逐帧只写脏层。
  _buildBatches(sizes) {
    const usage = new Map();
    for (const clip of Object.values(this.anims)) {
      for (const seg of clip.segs) {
        for (let i = 0; i < seg.layers.length; i++) {
          if (!this.slots[i]) continue;
          const L = seg.layers[i];
          const tex = L.flags & 4 ? solid : this.textures[L.tex];
          if (!tex) continue;
          const bi = blendIndex(L.blend);
          const key = textureKey(tex) + ":" + bi;
          let g = usage.get(key);
          if (!g) usage.set(key, g = { tex, bi, slots: new Set() });
          g.slots.add(i);
        }
      }
    }
    for (const [key, g] of usage) {
      if (g.slots.size < BATCH_MIN_SLOTS) continue;
      const list = [...g.slots].sort((a, b) => a - b);
      let total = 0;
      for (const i of list) total += (sizes[i] + 1) ** 2;
      const geo = new THREE.BufferGeometry();
      const pos = new Float32Array(total * 3);
      const uv = new Float32Array(total * 2);
      // 初始全透明 + 零面积，未使用的槽位不会留下原点三角形。
      const color = new Float32Array(total * 4);
      const regions = new Map();
      let vOff = 0, cap = 0;
      for (const i of list) {
        const grid = sizes[i], n = grid + 1;
        regions.set(i, { vStart: vOff, vCount: n * n, grid });
        vOff += n * n;
        cap += grid * grid * 6;
      }
      geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
      geo.setAttribute("color", new THREE.BufferAttribute(color, 4));
      // 索引只在可见成员变化（切动作/段）时重写；逐帧仅改 drawRange 之外的缓冲。
      const ind = new THREE.BufferAttribute(new Uint32Array(cap), 1);
      geo.setIndex(ind);
      geo.setDrawRange(0, 0);
      const mesh = new THREE.Mesh(geo, this._materialsFor(g.tex)[g.bi]);
      mesh.frustumCulled = false;
      mesh.visible = false;
      // 同一角色内合批层先于零散层（如纯色特效）绘制；0.4 保留 slot0 之前/之后的近似顺序。
      mesh.renderOrder = this.baseOrder + 0.4 + this.batchSeq++ * 0.001;
      this.moveGroup.add(mesh);
      this.batches.set(key, { key, tex: g.tex, bi: g.bi, geo, mesh, pos, uv, color,
                              regions, index: ind, members: new Set(), visibleNow: new Set(),
                              dirtyPos: false, dirtyUV: false, dirtyColor: false });
    }
  }

  _materialsFor(texture) {
    const key = textureKey(texture);
    let mats = this._materials.get(key);
    if (!mats) {
      mats = [makeMaterial(0, texture), makeMaterial(1, texture), makeMaterial(2, texture)];
      this._materials.set(key, mats);
    }
    return mats;
  }

  get group() {
    return this.flipGroup;
  }

  dispose() {
    this.group.removeFromParent();
    this._clearGhost();
    for (const {geo} of this.slots) geo.dispose();
    for (const b of this.batches.values()) b.geo.dispose();
    // 材质池按实例持有，池内每份只 dispose 一次；纹理属于共享资产缓存。
    for (const mats of this._materials.values())
      for (const material of mats) material.dispose();
    this._materials.clear();
  }

  setFlip(facing) {
    this.flipGroup.scale.x = facing * this.flipGroup.scale.y; // 1 右 / -1 左
  }

  play(name, { loop = true, frame = 0, restart = false } = {}) {
    if (!restart && this.animName === name && this.loop === loop) return;
    if (!this.anims[name]) throw Error("Unknown animation " + name);
    if (locomotion.has(this.animName) && locomotion.has(name) && this.fade === 1) this._snapshotGhost();
    else this._clearGhost();
    this.segAppliedEnd = null;
    this.animName = name;
    this.anim = this.anims[name];
    this.loop = loop;
    this.frame = frame;
    this.segIndex = -1;
    this._locate();
    if (frame===0) this.soundTrack?.(name,-1,0);
    this._matchGhosts();
    this.fade = this.ghostGroup.children.length ? 0 : 1;
    this.fadeFrame = 0;
    this.fadeDur = FADE_FRAMES;
    this._render();
  }

  // 快照当前姿态到 ghostGroup（几何/材质克隆，继承 s7 move/scale 与 flip）
  _snapshotGhost() {
    this._clearGhost();
    this.ghostGroup.position.copy(this.moveGroup.position);
    this.ghostGroup.scale.copy(this.moveGroup.scale);
    for (const slot of this.slots) {
      const mesh = slot.mesh;
      if (!mesh.visible || !mesh.material?.map || !slot.corners || !slot.uvs) continue;
      const g = mesh.geometry.clone();
      // 合批槽位的槽几何不逐帧更新，快照时按记住的 corners/uv 重写整段。
      writeGrid(g.attributes.position.array, g.attributes.uv.array,
                slot.corners, slot.uvs,
                mesh.material.map.image.width, mesh.material.map.image.height);
      g.attributes.position.needsUpdate = true;
      g.attributes.uv.needsUpdate = true;
      const m = mesh.material.clone();
      m.transparent = true;
      const ghost = new THREE.Mesh(g, m);
      ghost.renderOrder = mesh.renderOrder + 1;
      ghost.frustumCulled = false;
      ghost.userData.baseOpacity = mesh.material.opacity;
      ghost.userData.tex = slot.texId;
      ghost.userData.blend = slot.blend;
      ghost.userData.from = slot.corners ? slot.corners.map(c => c.slice()) : null;
      ghost.userData.fromUv = slot.uvs ? slot.uvs.map(c => c.slice()) : null;
      ghost.userData.texW = m.map.image.width;
      ghost.userData.texH = m.map.image.height;
      this.ghostGroup.add(ghost);
    }
  }

  _clearGhost() {
    for (const g of this.ghostGroup.children) {
      g.geometry.dispose();
      g.material.dispose();
    }
    this.ghostGroup.clear();
    this.ghostMoveFrom = null;
    this.ghostMoveTo = null;
    this.ghostScaleFrom = null;
    this.ghostScaleTo = null;
  }

  // 逐层形变匹配：旧姿态层按纹理 + 质心距离配对到新姿态层，淡入期间同步位移
  _matchGhosts() {
    const ghosts = this.ghostGroup.children;
    if (!ghosts.length) return;
    const seg = this.anim.segs[this.segIndex];
    this.ghostMoveFrom = this.ghostGroup.position.clone();
    this.ghostScaleFrom = this.ghostGroup.scale.clone();
    this.ghostMoveTo = new THREE.Vector3(seg.move[0], -seg.move[1], 0);
    this.ghostScaleTo = new THREE.Vector2(seg.scale[0], seg.scale[1]);
    const pairs = [];
    for (const g of ghosts) {
      const from = g.userData.from;
      if (!from) continue;
      const c0 = centroid(from);
      for (let i = 0; i < seg.layers.length; i++) {
        const L = seg.layers[i];
        if (textureId(L) !== g.userData.tex || L.blend !== g.userData.blend ||
            !sameRegion(g.userData.fromUv, L.uv)) continue;
        const c1 = centroid(L.dst);
        const d = Math.hypot(c0[0] - c1[0], c0[1] - c1[1]);
        if (d <= MORPH_MAX) pairs.push({ g, i, d });
      }
    }
    pairs.sort((a, b) => a.d - b.d);
    const usedG = new Set(), usedL = new Set();
    for (const p of pairs) {
      if (usedG.has(p.g) || usedL.has(p.i)) continue;
      usedG.add(p.g);
      usedL.add(p.i);
      const L = seg.layers[p.i];
      p.g.userData.to = L.dst.map(c => c.slice());
    }
  }

  _writeGhost(g, f) {
    const gd = g.userData;
    if (!gd.to || !gd.from || !gd.fromUv) return;
    const corners = lerpCorners(gd.from, gd.to, f);
    const uvs = gd.fromUv;
    const geo = g.geometry;
    writeGrid(geo.attributes.position.array, geo.attributes.uv.array,
              corners, uvs, gd.texW, gd.texH);
    geo.attributes.position.needsUpdate = true;
    geo.attributes.uv.needsUpdate = true;
  }

  morphCount() {
    return this.ghostGroup.children.filter(g => g.userData.to).length;
  }

  // 新版姿态淡入 f，旧姿态淡出 1-f；结束后清掉 ghost
  setOpacity(amount) {
    this.opacity=Math.max(0,Math.min(1,amount));
    this._applyFade();
  }

  _applyFade() {
    const f = this.fade;
    // 材质按 (texture, blend) 池化，同一档共享淡入淡出值；逐槽重复写没有意义。
    for (const mats of this._materials.values())
      for (let bi = 0; bi < mats.length; bi++)
        mats[bi].opacity = (bi === 1 ? 0.25 : 1) * f * this.opacity;
    for (const g of this.ghostGroup.children) {
      if (g.userData.to) this._writeGhost(g, f);
      g.material.opacity = g.userData.baseOpacity * (1 - f);
    }
    if (this.ghostMoveTo) {
      this.ghostGroup.position.lerpVectors(this.ghostMoveFrom, this.ghostMoveTo, f);
      this.ghostGroup.scale.set(
        this.ghostScaleFrom.x + (this.ghostScaleTo.x - this.ghostScaleFrom.x) * f,
        this.ghostScaleFrom.y + (this.ghostScaleTo.y - this.ghostScaleFrom.y) * f, 1);
    }
    if (f >= 1) this._clearGhost();
  }

  _updateFade(framesDelta) {
    if (this.fade >= 1 && this.ghostGroup.children.length === 0) return;
    this.fadeFrame += framesDelta;
    this.fade = this.fadeDur > 0 ? Math.min(1, this.fadeFrame / this.fadeDur) : 1;
    this._applyFade();
  }

  _locate() {
    const segs = this.anim.segs;
    let f = this.frame;
    let start = 0;
    for (let i = 0; i < segs.length; i++) {
      if (f < start + segs[i].f || i === segs.length - 1) {
        this.segIndex = i;
        this.segStart = start;
        return;
      }
      start += segs[i].f;
    }
  }

  setFrame(f) {
    this._clearGhost();
    this.fade = 1;
    this.segAppliedEnd = null;
    this.frame = Math.max(0, Math.min(this.anim.frames - 1, f));
    this.segIndex = -1;
    this._render();
  }

  // 当前帧落在第几段（供游戏判定攻击活跃帧等）
  get progress() {
    const a = this.anim;
    if (!a) return 0;
    return this.frame / a.frames;
  }

  // 把一层的数据写进合批区段；区段起点/顶点数来自构造期预扫描。
  _writeBatchRegion(slot, batch, corners, u0, tex, forcePos, forceColor) {
    const region = batch.regions.get(slot.index);
    if (!region) return;
    const tw = tex.image.width, th = tex.image.height;
    if (forcePos) {
      writeGrid(batch.pos, batch.uv, corners, u0, tw, th, region.vStart, region.vCount);
      batch.dirtyPos = batch.dirtyUV = true;
    }
    if (forceColor || forcePos) {
      const out = slot.geo.getAttribute("color").array;
      batch.color.set(out, region.vStart * 4);
      batch.dirtyColor = true;
    }
  }

  // 收起合批区段：零面积 + 全透明，避免留下原点三角形或旧图。
  _clearBatchRegion(slot) {
    if (!slot.batchKey) return;
    const batch = this.batches.get(slot.batchKey);
    slot.batchKey = null;
    if (!batch) return;
    const region = batch.regions.get(slot.index);
    if (!region) return;
    const pos = batch.pos, color = batch.color;
    for (let k = region.vStart; k < region.vStart + region.vCount; k++) {
      pos[k * 3] = 0; pos[k * 3 + 1] = 0;
      color[k * 4 + 3] = 0;
    }
    batch.dirtyPos = batch.dirtyColor = true;
  }

  _applySlot(slot, layer, corners) {
    const { mesh, geo, pos, uv } = slot;
    const tex = layer.flags & 4 ? solid : this.textures[layer.tex];
    const bi = blendIndex(layer.blend);
    const changedColor = applyColor(slot, layer);
    // 材质来自本实例池；map 在创建时固定，切纹理不再 needsUpdate。
    const mats = this._materialsFor(tex);
    if (mesh.userData.mats !== mats) mesh.userData.mats = mats;
    if (mesh.material !== mats[bi]) mesh.material = mats[bi];
    // Hidden slots can return after a fade with stale or zero opacity.
    slot.blend = layer.blend;
    mesh.material.opacity = (bi === 1 ? 0.25 : 1) * this.fade * this.opacity;
    // UV（纹素 → 0..1，左上原点，flipY=false）
    const u0 = layer.uv;
    slot.corners = corners;
    slot.uvs = u0;
    slot.texId = textureId(layer);
    mesh.visible = true;

    const key = textureKey(tex) + ":" + bi;
    const batch = this.batching ? this.batches.get(key) : null;
    if (batch) {
      if (mesh.parent) mesh.removeFromParent();   // 合批槽位不再单独成 draw call
      if (slot.batchKey !== key) this._clearBatchRegion(slot);
      const force = slot.batchKey !== key || slot.lastTex !== tex || !slot.batchVisible;
      slot.batchKey = key;
      slot.batchVisible = true;
      batch.visibleNow.add(slot.index);
      if (force || slot.lastPose !== corners || slot.lastUV !== u0 || changedColor)
        this._writeBatchRegion(slot, batch, corners, u0, tex,
                               force || slot.lastPose !== corners || slot.lastUV !== u0,
                               force || changedColor);
    } else {
      if (slot.batchKey) this._clearBatchRegion(slot);
      slot.batchVisible = false;
      if (mesh.parent !== this.moveGroup) this.moveGroup.add(mesh);
      if (slot.lastPose !== corners || slot.lastUV !== u0 || slot.lastTex !== tex) {
        writeGrid(pos, uv, corners, u0, tex.image.width, tex.image.height);
        geo.attributes.position.needsUpdate = true;
        geo.attributes.uv.needsUpdate = true;
      }
    }
    slot.lastPose = corners;
    slot.lastUV = u0;
    slot.lastTex = tex;
  }

  _hide(slot) {
    if (slot.batchKey) this._clearBatchRegion(slot);
    slot.mesh.visible = false;
    slot.batchVisible = false;
    if (slot.mesh.parent) slot.mesh.removeFromParent();
    slot.lastPose = slot.lastUV = slot.lastTex = null;
  }

  update(framesDelta) {
    if (!this.anim) return;
    if (this.soundTrack && framesDelta>0) {
      const {frames,loopStart}=this.anim;
      const start=loopStart>=0 && loopStart<frames?loopStart:0;
      let end=this.frame+framesDelta;
      this.soundTrack(this.animName,this.frame,Math.min(frames-1,end));
      if (this.loop) while (end>=frames) {
        end-=frames-start;
        this.soundTrack(this.animName,start-1,Math.min(frames-1,end));
      }
    }
    this.frame += framesDelta;
    const total = this.anim.frames;
    let ended = false;

    if (this.frame >= total) {
      if (this.loop) {
        const loop = this.anim.loopStart;
        const start = loop >= 0 && loop < total ? loop : 0;
        this.frame = start + (this.frame - total) % (total - start);
        this._render();
      } else {
        this.frame = total - 1;
        if (this.segAppliedEnd !== this.frame) {
          this._render();
          this.segAppliedEnd = this.frame;
        }
        ended = true;
      }
    } else {
      this._render();
    }

    this._updateFade(framesDelta);

    if (ended && this.onEnd) {
      const cb = this.onEnd;
      this.onEnd = null;
      cb();
    }
  }

  _render() {
    const segs = this.anim.segs;
    let idx = 0, acc = 0;
    while (idx < segs.length - 1 && this.frame >= acc + segs[idx].f) {
      acc += segs[idx].f;
      idx++;
    }
    if (idx !== this.segIndex) {
      this.segIndex = idx;
      this.segStart = acc;
    }
    const seg = segs[idx];
    const prev = segs[(idx - 1 + segs.length) % segs.length];
    const local = this.frame - acc;
    let a;
    if (seg.inKey === 0 || seg.f <= 1) {
      a = 1;
    } else {
      const t = Math.min(1, Math.max(0, local / seg.f));
      a = seg.inKey === 2 ? t * t * (3 - 2 * t) : t;
    }

    // s7 段变换
    this.moveGroup.position.set(seg.move[0], -seg.move[1], 0);
    this.moveGroup.scale.set(seg.scale[0], seg.scale[1], 1);

    const cur = seg.layers, prv = prev.layers;
    const n = Math.max(cur.length, prv.length);
    for (const b of this.batches.values()) b.used = 0;
    for (let i = 0; i < n; i++) {
      const slot = this.slots[i];
      if (!slot) break;
      const L = cur[i];
      if (!L) { this._hide(slot); continue; }
      let corners = L.dst;
      if (a < 1 && prv[i] && textureId(prv[i]) === textureId(L) && prv[i].blend === L.blend &&
          sameRegion(prv[i].uv, L.uv)) {
        const A = prv[i].dst, B = L.dst;
        corners = B.map((c, k) => [A[k][0] + (c[0] - A[k][0]) * a,
                                  A[k][1] + (c[1] - A[k][1]) * a]);
      }
      this._applySlot(slot, L, corners);
    }
    for (let i = n; i < this.slots.length; i++) this._hide(this.slots[i]);
    for (const b of this.batches.values()) {
      this._syncBatchMembers(b);
      if (b.dirtyPos && b.members.size) b.geo.attributes.position.needsUpdate = true;
      if (b.dirtyUV && b.members.size) b.geo.attributes.uv.needsUpdate = true;
      if (b.dirtyColor && b.members.size) b.geo.attributes.color.needsUpdate = true;
      b.dirtyPos = b.dirtyUV = b.dirtyColor = false;
    }
  }

  // 只把本帧可见槽位的索引写进 drawRange，隐藏层不再浪费顶点/三角形。
  // 成员集合在切动作或段边界才会变化；逐帧比较 Set 是廉价操作。
  _syncBatchMembers(b) {
    const now = b.visibleNow, was = b.members;
    b.visibleNow = new Set();
    b.mesh.visible = now.size > 0;
    let same = now.size === was.size;
    if (same) for (const i of now) if (!was.has(i)) { same = false; break; }
    if (same) return;
    const arr = b.index.array, regions = b.regions;
    let k = 0;
    for (const i of [...now].sort((a, z) => a - z)) {
      const reg = regions.get(i);
      if (!reg) continue;
      const grid = reg.grid, n = grid + 1;
      for (let j = 0; j < grid; j++)
        for (let x = 0; x < grid; x++) {
          const a = reg.vStart + j * n + x, c = a + n, d = c + 1;
          arr[k++] = a; arr[k++] = c; arr[k++] = a + 1;
          arr[k++] = a + 1; arr[k++] = c; arr[k++] = d;
        }
    }
    b.members = now;
    b.index.needsUpdate = true;
    b.geo.setDrawRange(0, k);
  }
}
