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

// 把四角的 dst/uv 写入双线性网格
function writeGrid(pos, uv, corners, u0, tw, th) {
  const n = Math.sqrt(pos.length/3), grid = n-1;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const p = i / grid, q = j / grid;
      const u = bilinear(u0[0],u0[1],u0[2],u0[3], p, q);
      const k = j * n + i;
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
function applyColor(slot,layer) {
  const {color,tint}=layer;
  const grid=slot.grid;
  if (slot.color===color && slot.tint===tint) return;
  slot.color=color;
  slot.tint=tint;
  const multiplier=channels(tint);
  const corners=Array.isArray(color) ? color.map(channels) : null;
  const single=corners ? null : channels(color);
  let attr=slot.geo.getAttribute("color");
  if (!attr) {
    attr=new THREE.BufferAttribute(new Float32Array((grid+1)**2*4),4);
    slot.geo.setAttribute("color",attr);
    for (const m of slot.mesh.userData.mats) {
      m.vertexColors=true;
      m.needsUpdate=true;
    }
  }
  const out=attr.array;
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
  attr.needsUpdate=true;
}

function makeMaterial(blend) {
  const add = blend !== 0;
  return new THREE.MeshBasicMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide, forceSinglePass: true,
    blending: add ? THREE.AdditiveBlending : THREE.NormalBlending,
    opacity: blend === 1 ? 0.25 : 1,
  });
}

export class AnimPlayer {
  constructor(data, textures, baseOrder = 0) {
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

    this.slots = [];
    const sizes = slotGrids(data);
    for (let i = 0; i < sizes.length; i++) {
      const grid = sizes[i];
      const n = grid + 1;
      const geo = new THREE.BufferGeometry();
      const pos = new Float32Array(n * n * 3);
      const uv = new Float32Array(n * n * 2);
      geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
      const idx = [];
      for (let j = 0; j < grid; j++)
        for (let x = 0; x < grid; x++) {
          const a = j * n + x, b = a + 1, c = a + n, d = c + 1;
          idx.push(a, c, b, b, c, d);
        }
      geo.setIndex(idx);
      const mats = [makeMaterial(0), makeMaterial(1), makeMaterial(2)];
      const mesh = new THREE.Mesh(geo, mats[0]);
      mesh.frustumCulled = false;
      mesh.visible = false;
      mesh.renderOrder = baseOrder + i;
      mesh.userData.mats = mats;
      this.moveGroup.add(mesh);
      this.slots.push({ grid, mesh, geo, pos, uv, tex: -1, blend: 0,
                        corners: null, uvs: null, texId: -1 });
    }

    this.anim = null;
    this.frame = 0;
    this.segIndex = -1;
    this.onEnd = null;
    this.loop = true;
  }

  get group() {
    return this.flipGroup;
  }

  dispose() {
    this.group.removeFromParent();
    this._clearGhost();
    for (const {mesh, geo} of this.slots) {
      geo.dispose();
      for (const material of mesh.userData.mats) material.dispose();
    }
    // Character textures belong to the shared asset cache.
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
      if (!mesh.visible || !mesh.material.map) continue;
      const g = mesh.geometry.clone();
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
    for (const slot of this.slots) {
      const mesh = slot.mesh;
      if (!mesh.visible) continue;
      const mats = mesh.userData.mats;
      const bi = mesh.material === mats[0] ? 0 : mesh.material === mats[1] ? 1 : 2;
      mesh.material.opacity = (bi === 1 ? 0.25 : 1) * f * this.opacity;
    }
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

  _applySlot(slot, layer, corners) {
    const { mesh, geo, pos, uv } = slot;
    const tex = layer.flags&4 ? solid : this.textures[layer.tex];
    applyColor(slot,layer);
    // 材质（混合模式）
    const bi = layer.blend === 0 || layer.blend === 6 ? 0 : layer.blend === 1 ? 1 : 2;
    if (mesh.material !== mesh.userData.mats[bi]) {
      mesh.material = mesh.userData.mats[bi];
    }
    // Hidden slots can return after a fade with stale or zero opacity.
    slot.blend = layer.blend;
    mesh.material.opacity = (bi === 1 ? 0.25 : 1) * this.fade * this.opacity;
    if (mesh.material.map !== tex) {
      mesh.material.map = tex;
      mesh.material.needsUpdate = true;
    }
    // UV（纹素 → 0..1，左上原点，flipY=false）
    const u0 = layer.uv;
    const tw = tex.image.width, th = tex.image.height;
    slot.corners = corners;
    slot.uvs = u0;
    slot.texId = textureId(layer);
    if (slot.lastPose === corners && slot.lastUV === u0 && slot.lastTex === tex) {
      mesh.visible = true;
      return;
    }
    slot.lastPose = corners;
    slot.lastUV = u0;
    slot.lastTex = tex;
    writeGrid(pos, uv, corners, u0, tw, th);
    geo.attributes.position.needsUpdate = true;
    geo.attributes.uv.needsUpdate = true;
    mesh.visible = true;
  }

  _hide(slot) {
    slot.mesh.visible = false;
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
  }
}
