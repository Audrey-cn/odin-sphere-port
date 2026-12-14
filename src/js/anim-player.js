// 数据驱动的 FMBS 动画播放器
// - 按动作包内各槽位的最大形变分配细分网格，姿态切换只更新 position/uv 缓冲与材质
// - inKey：0 阶跃 / 1 线性 / 2 平滑(smoothstep)
// - s7：段内 move（数据 y 向下 → 屏幕取反）/ scale
// - flip：外层 group.scale.x

import * as THREE from "../vendor/three.module.js";
import {posePlayers,reducedMotion} from "./render-interp.js";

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
  const sizes = [], palette = new Map();
  for (const clip of Object.values(data.anims)) {
    for (const seg of clip.segs) seg.layers.forEach((layer,i)=>{
      // Parse the immutable FMBS palette once per source pack, never per draw.
      channels(layer.tint,palette);
      if (Array.isArray(layer.color)) for (const c of layer.color) channels(c,palette);
      else channels(layer.color,palette);
      const d = Math.max(curvature(layer.dst),curvature(layer.uv));
      const min = Array.isArray(layer.color) ? 16 : 3;
      sizes[i] = Math.min(24,Math.max(sizes[i] || min,min,Math.ceil(Math.sqrt(d))));
    });
  }
  const rig={sizes,palette};
  grids.set(data,rig);
  return rig;
}
const FADE_FRAMES = 4;      // 动作切换交叉淡入时长（60fps ≈ 0.067s）
const MORPH_MAX = 220;      // 逐层形变匹配的最大质心位移（px），超出只淡出

const locomotion = new Set(["IDLE","WALK","RUN"]);
const quad = () => [[0,0],[0,0],[0,0],[0,0]];
function sameRegion(a,b) {
  if (a===b) return true;
  if (!a || !b) return false;
  for(let i=0;i<4;i++)
    if (a[i][0]!==b[i][0] || a[i][1]!==b[i][1]) return false;
  return true;
}

function mix(out,a,b,f) {
  let dirty=false;
  for(let k=0;k<4;k++) {
    const x=a[k][0]+(b[k][0]-a[k][0])*f;
    const y=a[k][1]+(b[k][1]-a[k][1])*f;
    if (out[k][0]!==x || out[k][1]!==y) dirty=true;
    out[k][0]=x; out[k][1]=y;
  }
  return dirty;
}
function turn(c,i) {
  const a=c[i],b=c[(i+1)&3],d=c[(i+3)&3];
  return (b[0]-a[0])*(d[1]-a[1])-(b[1]-a[1])*(d[0]-a[0]);
}
function compatible(a,b) {
  if (!a || textureId(a)!==textureId(b) || a.blend!==b.blend ||
      a.flags!==b.flags || !sameRegion(a.uv,b.uv)) return false;
  for(let i=0;i<4;i++) {
    const A=a.dst[i], B=b.dst[i];
    if (turn(a.dst,i)*turn(b.dst,i)<=0 ||
        (A[0]-B[0])**2+(A[1]-B[1])**2>MORPH_MAX*MORPH_MAX) return false;
  }
  return true;
}

// Nullable outputs: motion alone must never rewrite UVs or colours.
// The scalar bilinear form avoids a temporary pair per grid vertex.
function writeGrid(pos,uv,d,u,tw,th,vStart=0,vCount=pos ? pos.length/3 : uv.length/2) {
  const n=Math.round(Math.sqrt(vCount)),grid=n-1;
  for(let j=0;j<n;j++) for(let i=0;i<n;i++) {
    const p=i/grid,q=j/grid,k=vStart+j*n+i;
    const a=(1-p)*(1-q), b=p*(1-q), c=p*q, e=(1-p)*q;
    if (pos) {
      pos[k*3]=a*d[0][0]+b*d[1][0]+c*d[2][0]+e*d[3][0];
      pos[k*3+1]=-(a*d[0][1]+b*d[1][1]+c*d[2][1]+e*d[3][1]);
    }
    if (uv) {
      uv[k*2]=(a*u[0][0]+b*u[1][0]+c*u[2][0]+e*u[3][0])/tw;
      uv[k*2+1]=(a*u[0][1]+b*u[1][1]+c*u[2][1]+e*u[3][1])/th;
    }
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
function channels(value,palettes) {
  if (!value) return white;
  let rgba=palettes.get(value);
  if (!rgba) {
    rgba=[1,3,5,7].map(i=>parseInt(value.slice(i,i+2),16)/255);
    palettes.set(value,rgba);
  }
  return rgba;
}
// 颜色属性在构造时就分配为纯白；合批材质默认 vertexColors=true。
// 这里只在层颜色/倍率变化时重写 RGBA 缓冲，返回是否变化。
function applyColor(slot,layer,palettes) {
  const {color,tint}=layer;
  const grid=slot.grid;
  if (slot.tint===tint && (slot.color===color ||
      Array.isArray(color) && Array.isArray(slot.color) &&
      color[0]===slot.color[0] && color[1]===slot.color[1] &&
      color[2]===slot.color[2] && color[3]===slot.color[3])) return false;
  slot.color=color;
  slot.tint=tint;
  const multiplier=channels(tint,palettes);
  const out=slot.geo.getAttribute("color").array;
  if (!Array.isArray(color)) {
    const v=channels(color,palettes);
    for(let k=0;k<out.length;k+=4) for(let j=0;j<4;j++) out[k+j]=v[j]*multiplier[j];
  } else {
    const corners=slot.colours;
    for (let j=0;j<4;j++) corners[j]=channels(color[j],palettes);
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

// B / 网页适配. One five-sample tapered strip, not one mesh per afterimage.
// Samples are world-space points from the forward edge of the active FMBS
// strike box (the runtime does not export a named blade bone). Only the
// drawing vertices are transformed to unmirrored actor-local coordinates.
const TIPS=5;
function makeTrail(actor) {
  const geo=new THREE.BufferGeometry();
  const pos=new THREE.BufferAttribute(new Float32Array(TIPS*2*3),3);
  const color=new THREE.BufferAttribute(new Float32Array(TIPS*2*4),4);
  const indices=[];
  for (let i=0;i<TIPS;i++) {
    const k=i*2,a=.48*(1-i/(TIPS-1));
    color.setXYZW(k,1,.85,.5,a);
    color.setXYZW(k+1,.6,.9,1,0);
    if (i) indices.push(k-2,k-1,k,k,k-1,k+1);
  }
  geo.setAttribute("position",pos);
  geo.setAttribute("color",color);
  geo.setIndex(indices);
  const mat=new THREE.MeshBasicMaterial({
    vertexColors:true,transparent:true,side:THREE.DoubleSide,forceSinglePass:true,
    depthTest:false,depthWrite:false,blending:THREE.AdditiveBlending
  });
  const mesh=new THREE.Mesh(geo,mat);
  mesh.renderOrder=actor.baseOrder-.1;
  mesh.visible=mesh.frustumCulled=false;
  actor.group.add(mesh);
  return {mesh,pos,x:new Float64Array(TIPS),y:new Float64Array(TIPS),count:0};
}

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
    this.ghostMoveFrom = new THREE.Vector3();
    this.ghostMoveTo = new THREE.Vector3();
    this.ghostScaleFrom = new THREE.Vector3();
    this.ghostScaleTo = new THREE.Vector3();
    this.fade = 1;
    this.opacity = 1;
    this.fadeFrame = 0;
    this.fadeDur = 0;

    // 材质池：本实例内每个 texture 只建三档 blend 材质，槽位共享（替代原先每槽 3 份）。
    this._materials = new Map();
    this._materialList = [];
    // 回退：AnimPlayer.batchDefault = false；浏览器亦可用 ?nobatch=1 全局关闭合批。
    const queryNoBatch = /(?:\?|&)nobatch=1(?:&|$)/.test(globalThis.location?.search || "");
    this.batching = options.batch !== false && AnimPlayer.batchDefault !== false && !queryNoBatch;
    this.batches = new Map();
    this.batchSeq = 0;
    this.batchList = [];
    this.cut = 0;
    this.hold = 0;
    this.pose = {cut:-1};
    this.older = {cut:-1};
    this.presenting = false;
    posePlayers.set(this.group,this);

    this.slots = [];
    const {sizes,palette}=slotGrids(data);
    this.palette=palette;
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
                        scratch:quad(), sampled:quad(), history:quad(), previous:quad(),
                        colours:[null,null,null,null], ghost:null, batch:null });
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
          const key = textureKey(tex)*3+bi;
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
      const batch={key,tex:g.tex,bi:g.bi,geo,mesh,pos,uv,color,regions,index:ind,
        members:new Int32Array(list.length),memberCount:0,used:0,
        dirtyMembers:false,dirtyPos:false,dirtyUV:false,dirtyColor:false};
      this.batches.set(key,batch);
      this.batchList.push(batch);
    }
  }

  _materialsFor(texture) {
    const key = textureKey(texture);
    let mats = this._materials.get(key);
    if (!mats) {
      mats = [makeMaterial(0, texture), makeMaterial(1, texture), makeMaterial(2, texture)];
      this._materials.set(key, mats);
      this._materialList.push(mats);
    }
    return mats;
  }

  get group() {
    return this.flipGroup;
  }

  dispose() {
    posePlayers.delete(this.group);
    this.group.removeFromParent();
    for (const slot of this.slots) if (slot.ghost) {
      slot.ghost.geometry.dispose();
      slot.ghost.material.dispose();
      slot.ghost=null;
    }
    if (this.trail) {
      this.trail.mesh.removeFromParent();
      this.trail.mesh.geometry.dispose();
      this.trail.mesh.material.dispose();
      this.trail=null;
    }
    this._clearGhost();
    for (const {geo} of this.slots) geo.dispose();
    for (const b of this.batches.values()) b.geo.dispose();
    // 材质池按实例持有，池内每份只 dispose 一次；纹理属于共享资产缓存。
    for (const mats of this._materialList)
      for (const material of mats) material.dispose();
    this._materials.clear();
    this._materialList.length=0;
  }

  setFlip(facing) {
    if (Math.sign(this.flipGroup.scale.x)!==Math.sign(facing)) this.breakMotion();
    this.flipGroup.scale.x = facing * this.flipGroup.scale.y; // 1 右 / -1 左
  }

  play(name, { loop = true, frame = 0, restart = false } = {}) {
    if (!restart && this.animName === name && this.loop === loop) return;
    if (!this.anims[name]) throw Error("Unknown animation " + name);
    this._cutPose();
    this.melee=/^(?:AIR_)?ATTACK[2345]?(?:_B)?$/.test(name);
    this.heavy=this.melee && /[345]/.test(name);
    if (!reducedMotion() && locomotion.has(this.animName) && locomotion.has(name) && this.fade === 1) this._snapshotGhost();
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

  // One lazily allocated mesh per slot. A texture belongs to the shared atlas,
  // never to a ghost. Recycle on fade-out, free on actor disposal only.
  _snapshotGhost() {
    this._clearGhost();
    this.ghostGroup.position.copy(this.moveGroup.position);
    this.ghostGroup.scale.copy(this.moveGroup.scale);
    for (const slot of this.slots) {
      const m=slot.mesh.material;
      if (!slot.mesh.visible || !m?.map || !slot.corners || !slot.uvs) continue;
      let g=slot.ghost;
      if (!g) {
        g=slot.ghost=new THREE.Mesh(slot.geo.clone(),m.clone());
        g.renderOrder=slot.mesh.renderOrder+1;
        g.frustumCulled=false;
        g.userData.from=quad();
        g.userData.scratch=quad();
      }
      const gd=g.userData,attrs=g.geometry.attributes;
      g.material.map=m.map;
      g.material.blending=m.blending;
      g.material.opacity=gd.baseOpacity=m.opacity;
      gd.tex=slot.texId;
      gd.blend=slot.blend;
      gd.fromUv=slot.uvs;
      gd.to=null;
      mix(gd.from,slot.corners,slot.corners,0);
      writeGrid(attrs.position.array,attrs.uv.array,gd.from,gd.fromUv,m.map.image.width,m.map.image.height);
      attrs.color.array.set(slot.geo.attributes.color.array);
      attrs.position.needsUpdate=attrs.uv.needsUpdate=attrs.color.needsUpdate=true;
      this.ghostGroup.add(g);
    }
  }

  _clearGhost() {
    if (this.ghostGroup.children.length) this.ghostGroup.clear();
  }

  _matchGhosts() {
    const ghosts=this.ghostGroup.children;
    if (!ghosts.length) return;
    const seg=this.anim.segs[this.segIndex];
    this.ghostMoveFrom.copy(this.ghostGroup.position);
    this.ghostScaleFrom.copy(this.ghostGroup.scale);
    this.ghostMoveTo.set(seg.move[0],-seg.move[1],0);
    this.ghostScaleTo.set(seg.scale[0],seg.scale[1],1);
    // Cold transition only. Resolve eligible one-to-one matches by closest
    // centroid, using slot flags instead of allocating/sorting a pair list.
    for (const slot of this.slots) slot.claimed=false;
    let matched=false;
    for (const g of ghosts) {
      const gd=g.userData;
      let best=-1,distance=Infinity;
      for (let i=0;i<seg.layers.length;i++) {
        const L=seg.layers[i];
        if (this.slots[i].claimed || textureId(L)!==gd.tex || L.blend!==gd.blend ||
            !sameRegion(gd.fromUv,L.uv)) continue;
        let dx=0,dy=0;
        for(let j=0;j<4;j++) {
          dx+=gd.from[j][0]-L.dst[j][0];dy+=gd.from[j][1]-L.dst[j][1];
        }
        const d=(dx*dx+dy*dy)/16;
        if (d<=MORPH_MAX*MORPH_MAX && d<distance) { distance=d; best=i; }
      }
      // Locomotion clips can replace or omit individual layers. Leave those
      // snapshots at their old corners to fade out; never morph across UVs.
      if (best<0) continue;
      this.slots[best].claimed=true;
      gd.to=seg.layers[best].dst;
      matched=true;
    }
    // A completely unrelated pose (e.g. a full atlas swap) still hard-cuts.
    if (!matched) this._clearGhost();
  }

  _writeGhost(g,f) {
    const gd=g.userData;
    if (!gd.to) return;
    mix(gd.scratch,gd.from,gd.to,f);
    const pos=g.geometry.attributes.position;
    writeGrid(pos.array,null,gd.scratch);
    pos.needsUpdate=true;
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
    for (const mats of this._materialList)
      for (let bi = 0; bi < mats.length; bi++)
        mats[bi].opacity = (bi === 1 ? 0.25 : 1) * f * this.opacity;
    for (const g of this.ghostGroup.children) {
      if (g.userData.to) this._writeGhost(g, f);
      g.material.opacity = g.userData.baseOpacity * (1 - f);
    }
    if (this.ghostGroup.children.length) {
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
    this.breakMotion();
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

  // Slot membership is already visited in ascending order; no per-frame
  // Set, no stale indices and no upload for unchanged attributes.
  _applyGeometry(slot,corners,tex,dPos,dUV,dColour) {
    const b=slot.batch;
    if (b) {
      const r=b.regions.get(slot.index);
      if (dPos || dUV) writeGrid(dPos?b.pos:null,dUV?b.uv:null,corners,slot.uvs,
        tex.image.width,tex.image.height,r.vStart,r.vCount);
      if (dColour) b.color.set(slot.geo.attributes.color.array,r.vStart*4);
      b.dirtyPos ||= dPos; b.dirtyUV ||= dUV; b.dirtyColor ||= dColour;
    } else if (dPos || dUV) {
      writeGrid(dPos?slot.pos:null,dUV?slot.uv:null,corners,slot.uvs,tex.image.width,tex.image.height);
      if (dPos) slot.geo.attributes.position.needsUpdate=true;
      if (dUV) slot.geo.attributes.uv.needsUpdate=true;
    }
  }

  _applySlot(slot, layer, corners, moved) {
    const mesh=slot.mesh;
    const tex = layer.flags & 4 ? solid : this.textures[layer.tex];
    const bi = blendIndex(layer.blend);
    const changedColor = applyColor(slot, layer, this.palette);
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

    const batch=this.batching?this.batches.get(textureKey(tex)*3+bi):null;
    const force=batch!==slot.batch || slot.lastTex!==tex;
    slot.batch=batch;
    if (batch) {
      if (mesh.parent) mesh.removeFromParent();
      if (batch.members[batch.used]!==slot.index) {
        batch.members[batch.used]=slot.index;
        batch.dirtyMembers=true;
      }
      batch.used++;
    } else if (mesh.parent!==this.moveGroup) this.moveGroup.add(mesh);
    this._applyGeometry(slot,corners,tex,force || (slot.lastPose===corners?moved:!sameRegion(slot.lastPose,corners)),
      force || !sameRegion(slot.lastUV,u0),force || changedColor);
    slot.lastPose = corners;
    slot.lastUV = u0;
    slot.lastTex = tex;
  }

  _hide(slot) {
    slot.batch=null;
    slot.mesh.visible = false;

    if (slot.mesh.parent) slot.mesh.removeFromParent();
    slot.lastPose = slot.lastUV = slot.lastTex = null;
  }

  // Only fixed-step updates advance the timeline, sound and completion hooks.
  // presentPose/restorePose below never change a frame number or dispatch events.
  update(framesDelta) {
    if (!this.anim) return;
    if (this.hold>0) {
      this.hold=Math.max(0,this.hold-framesDelta);
      if (!this.hold || reducedMotion()) { this.hold=0; this.cut++; }
    }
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
        this._cutPose();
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
    // At most one additional 60 Hz interval after the actual impact frame.
    // Never pin across a segment, including the single-frame damage windows.
    if (this.hold>0 && idx===this.segIndex && segs[idx].f>1) return;
    if (this.hold>0) { this.hold=0; this.cut++; }
    if (idx !== this.segIndex) {
      this.segIndex = idx;
      this.segStart = acc;
    }
    const seg = segs[idx];
    const prev = segs[(idx - 1 + segs.length) % segs.length];
    const local = this.frame - acc;
    let a;
    if (seg.inKey===0 || seg.f<=1 || (this.melee && prev.f<=1) ||
        seg.scale[0]*prev.scale[0]<=0 || seg.scale[1]*prev.scale[1]<=0 ||
        this.isWarp(seg.move[0]-prev.move[0],seg.move[1]-prev.move[1])) {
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
    for (const b of this.batchList) b.used=0;
    for (let i = 0; i < n; i++) {
      const slot = this.slots[i];
      if (!slot) break;
      const L = cur[i];
      if (!L) { this._hide(slot); continue; }
      let corners = L.dst;
      let moved=false;
      if (a<1 && compatible(prv[i],L)) {
        corners=slot.scratch;
        moved=mix(corners,prv[i].dst,L.dst,a);
      }
      this._applySlot(slot,L,corners,moved);
    }
    for (let i = n; i < this.slots.length; i++) this._hide(this.slots[i]);
    for (const b of this.batchList) {
      this._syncBatchMembers(b);
      if (b.dirtyPos && b.used) b.geo.attributes.position.needsUpdate = true;
      if (b.dirtyUV && b.used) b.geo.attributes.uv.needsUpdate = true;
      if (b.dirtyColor && b.used) b.geo.attributes.color.needsUpdate = true;
      b.dirtyPos = b.dirtyUV = b.dirtyColor = false;
    }
  }

  _cutPose() {
    this.cut++;
    this.hold=0;
    this.canSample=false;
    if (this.trail) {
      this.trail.count=0;
      this.trail.mesh.visible=false;
    }
  }

  breakMotion() {
    this._cutPose();
    if (this.ghostGroup.children.length) {
      this._clearGhost();
      this.fade=1;
      this._applyFade();
    }
  }

  isWarp(dx,dy) { return dx*dx+dy*dy>MORPH_MAX*MORPH_MAX; }

  prepareTrail() { this.trail??=makeTrail(this); }

  // Called once by Targets.update, after strike resolution, never on render.
  // Null marks the end of the active window. Modulate the pose only: the
  // movement root, FMBS frame, hit boxes, audio and callbacks stay live.
  strikeTip(x,y,landed) {
    if (!this.melee || !Number.isFinite(x) || !Number.isFinite(y) || reducedMotion()) {
      if (this.trail) { this.trail.count=0; this.trail.mesh.visible=false; }
      return;
    }
    if (this.heavy && landed && !this.hold && this.anim.segs[this.segIndex].f>1) {
      this.hold=2;
      this.cut++;
    }
    const t=this.trail;
    const {position:p,scale:s}=this.group;
    if (!t || !s.x || !s.y) return;
    if (t.count && this.isWarp(x-t.x[0],y-t.y[0])) t.count=0;
    const n=t.count=Math.min(TIPS,t.count+1);
    for(let i=n-1;i>0;i--) { t.x[i]=t.x[i-1];t.y[i]=t.y[i-1]; }
    t.x[0]=x;t.y[0]=y;
    for(let i=0;i<n;i++) {
      const j=i===0?1:i-1,dx=t.x[j]-t.x[i],dy=t.y[j]-t.y[i];
      const width=(i===0?-1:1)*7*(1-i/TIPS)/Math.max(1,Math.hypot(dx,dy));
      t.pos.setXYZ(2*i,(t.x[i]-p.x)/s.x,(t.y[i]-p.y)/s.y,0);
      t.pos.setXYZ(2*i+1,(t.x[i]-p.x-dy*width)/s.x,(t.y[i]-p.y+dx*width)/s.y,0);
    }
    t.pos.needsUpdate=true;
    t.mesh.geometry.setDrawRange(0,(n-1)*6);
    t.mesh.visible=n>=2;
  }

  // Snapshot four corners, not the subdivided vertex arrays. Keep current
  // slot.corners authoritative even inside a throwing render callback.
  capturePose(continuous) {
    if (!this.anim || this.segIndex<0) { this.canSample=false; return; }
    const old=this.pose,now=this.pose=this.older;
    this.older=old;
    const seg=this.anim.segs[this.segIndex],m=this.moveGroup;
    now.cut=this.cut;now.idx=this.segIndex;now.seg=seg;
    now.x=m.position.x;now.y=m.position.y;
    now.sx=m.scale.x;now.sy=m.scale.y;
    let valid=continuous && this.cut===old.cut && !this.hold &&
      (now.idx===old.idx || now.idx===old.idx+1) && seg.f>1 && old.seg.f>1 &&
      seg.inKey!==0 && seg.layers.length===old.seg.layers.length &&
      now.sx*old.sx>0 && now.sy*old.sy>0 && !this.isWarp(now.x-old.x,now.y-old.y);
    for(let i=0;i<seg.layers.length;i++) {
      const slot=this.slots[i],scratch=slot.previous;
      slot.previous=slot.history;
      slot.history=scratch;
      mix(scratch,slot.corners,slot.corners,0);
      slot.moves=!sameRegion(slot.previous,scratch);
      if (valid && old.seg!==seg && !compatible(old.seg.layers[i],seg.layers[i])) valid=false;
    }
    this.canSample=valid;
  }

  _presentCorners(alpha) {
    for(let i=0;i<this.pose.seg.layers.length;i++) {
      const slot=this.slots[i];
      if (!slot.moves) continue;
      if (alpha!==1) mix(slot.sampled,slot.previous,slot.history,alpha);
      this._applyGeometry(slot,alpha===1?slot.corners:slot.sampled,slot.lastTex,true,false,false);
    }
    for(const b of this.batchList) if (b.dirtyPos) {
      b.geo.attributes.position.needsUpdate=true;
      b.dirtyPos=false;
    }
  }

  presentPose(alpha) {
    if (!this.canSample || this.pose.cut!==this.cut || alpha===1) return;
    const a=this.older,b=this.pose,m=this.moveGroup;
    this.presenting=true;
    m.position.x=a.x+(b.x-a.x)*alpha;
    m.position.y=a.y+(b.y-a.y)*alpha;
    m.scale.x=a.sx+(b.sx-a.sx)*alpha;
    m.scale.y=a.sy+(b.sy-a.sy)*alpha;
    this._presentCorners(alpha);
  }

  restorePose() {
    if (!this.presenting) return;
    const p=this.pose,m=this.moveGroup;
    m.position.x=p.x;m.position.y=p.y;
    m.scale.x=p.sx;m.scale.y=p.sy;
    this._presentCorners(1);
    this.presenting=false;
  }

  _syncBatchMembers(b) {
    b.mesh.visible=b.used>0;
    if (!b.dirtyMembers && b.used===b.memberCount) return;
    const arr=b.index.array,regions=b.regions;
    let k=0;
    for(let m=0;m<b.used;m++) {
      const i=b.members[m];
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
    b.memberCount=b.used;
    b.dirtyMembers=false;
    b.index.needsUpdate = true;
    b.geo.setDrawRange(0, k);
  }
}
