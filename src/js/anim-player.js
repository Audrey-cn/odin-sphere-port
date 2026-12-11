// 数据驱动的 FMBS 动画播放器
// - 固定 25x25 细分网格槽位，姿态切换只更新 position/uv 缓冲与材质
// - inKey：0 阶跃 / 1 线性 / 2 平滑(smoothstep)
// - s7：段内 move（数据 y 向下 → 屏幕取反）/ scale
// - flip：外层 group.scale.x

import * as THREE from "../vendor/three.module.js";

const GRID = 24;
const MAX_SLOTS = 96;
const FADE_FRAMES = 6;      // 动作切换交叉淡入时长（60fps ≈ 0.1s）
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

function lerpCorners(a, b, t) {
  return b.map((c, k) => [a[k][0] + (c[0] - a[k][0]) * t,
                          a[k][1] + (c[1] - a[k][1]) * t]);
}

// 把四角色 dst/uv 写成 25×25 双线性网格
function writeGrid(pos, uv, corners, u0, tw, th) {
  const n = GRID + 1;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const p = i / GRID, q = j / GRID;
      const u = bilinear(...u0, p, q);
      const k = j * n + i;
      uv[k * 2] = u[0] / tw;
      uv[k * 2 + 1] = u[1] / th;
      const x = (1 - p) * (1 - q) * corners[0][0] + p * (1 - q) * corners[1][0] + p * q * corners[2][0] + (1 - p) * q * corners[3][0];
      const y = (1 - p) * (1 - q) * corners[0][1] + p * (1 - q) * corners[1][1] + p * q * corners[2][1] + (1 - p) * q * corners[3][1];
      pos[k * 3] = x;
      pos[k * 3 + 1] = -y;
    }
}

function makeMaterial(blend) {
  const add = blend !== 0;
  return new THREE.MeshBasicMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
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
    this.fadeFrame = 0;
    this.fadeDur = 0;

    this.slots = [];
    for (let i = 0; i < MAX_SLOTS; i++) {
      const n = GRID + 1;
      const geo = new THREE.BufferGeometry();
      const pos = new Float32Array(n * n * 3);
      const uv = new Float32Array(n * n * 2);
      geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
      const idx = [];
      for (let j = 0; j < GRID; j++)
        for (let x = 0; x < GRID; x++) {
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
      this.slots.push({ mesh, geo, pos, uv, tex: -1, blend: 0,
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

  setFlip(facing) {
    this.flipGroup.scale.x = facing; // 1 右 / -1 左
  }

  play(name, { loop = true, frame = 0 } = {}) {
    if (this.animName === name) return;
    if (this.anim) this._snapshotGhost();
    this.animName = name;
    this.anim = this.anims[name];
    this.loop = loop;
    this.frame = frame;
    this.segIndex = -1;
    this._locate();
    this._matchGhosts();
    this.fade = this.ghostGroup.children.length ? 0 : 1;
    this.fadeFrame = 0;
    this.fadeDur = FADE_FRAMES;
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
        if (L.tex !== g.userData.tex) continue;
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
      p.g.userData.toUv = L.uv.map(c => c.slice());
    }
  }

  _writeGhost(g, f) {
    const gd = g.userData;
    if (!gd.to || !gd.from || !gd.fromUv) return;
    const corners = lerpCorners(gd.from, gd.to, f);
    const uvs = lerpCorners(gd.fromUv, gd.toUv, f);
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
  _applyFade() {
    const f = this.fade;
    for (const slot of this.slots) {
      const mesh = slot.mesh;
      if (!mesh.visible) continue;
      const mats = mesh.userData.mats;
      const bi = mesh.material === mats[0] ? 0 : mesh.material === mats[1] ? 1 : 2;
      mesh.material.opacity = (bi === 1 ? 0.25 : 1) * f;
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
    const tex = this.textures[layer.tex];
    // 材质（混合模式）
    const bi = layer.blend === 0 ? 0 : layer.blend === 1 ? 1 : 2;
    if (mesh.material !== mesh.userData.mats[bi]) {
      mesh.material = mesh.userData.mats[bi];
    }
    if (mesh.material.map !== tex) {
      mesh.material.map = tex;
      mesh.material.needsUpdate = true;
    }
    // UV（纹素 → 0..1，左上原点，flipY=false）
    const u0 = layer.uv;
    const tw = tex.image.width, th = tex.image.height;
    slot.corners = corners;
    slot.uvs = u0;
    slot.texId = layer.tex;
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
    this.frame += framesDelta;
    const total = this.anim.frames;
    let ended = false;

    if (this.frame >= total) {
      if (this.loop) {
        this.frame %= total;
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
      if (a < 1 && prv[i] && prv[i].tex === L.tex) {
        const A = prv[i].dst, B = L.dst;
        corners = B.map((c, k) => [A[k][0] + (c[0] - A[k][0]) * a,
                                  A[k][1] + (c[1] - A[k][1]) * a]);
      }
      this._applySlot(slot, L, corners);
    }
    for (let i = n; i < MAX_SLOTS; i++) this._hide(this.slots[i]);
  }
}
