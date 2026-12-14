// Phozon 水晶靶 + 命中粒子

import * as THREE from "../vendor/three.module.js";
import { GROUND_Y } from "./world.js";
import { posePlayers, reducedMotion } from "./render-interp.js";

const N_TARGETS = 5;
const SPAWN_X = [-820, -420, -40, 380, 820];

function glowTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d");
  const rg = g.createRadialGradient(32, 32, 2, 32, 32, 30);
  rg.addColorStop(0, "rgba(180,255,255,0.95)");
  rg.addColorStop(1, "rgba(80,200,255,0)");
  g.fillStyle = rg;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

export class Targets {
  constructor(scene) {
    this.group = new THREE.Group();
    scene.add(this.group);
    this.items = [];
    this.glowTex = glowTexture();

    for (let i = 0; i < N_TARGETS; i++) {
      const grp = new THREE.Group();
      const mat = new THREE.MeshBasicMaterial({
        color: 0x66ffee, transparent: true, opacity: 0.95,
        blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false,
      });
      const gem = new THREE.Mesh(new THREE.OctahedronGeometry(26, 0), mat);
      gem.renderOrder = -2;
      const halo = new THREE.Mesh(
        new THREE.PlaneGeometry(90, 90),
        new THREE.MeshBasicMaterial({
          map: this.glowTex, transparent: true, opacity: 0.55,
          blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false,
        }));
      halo.renderOrder = -3;
      const base = new THREE.Mesh(
        new THREE.CircleGeometry(30, 24),
        new THREE.MeshBasicMaterial({ color: 0x140e1c, depthTest: false, depthWrite: false }));
      base.position.y = -26;
      base.renderOrder = -4;
      grp.add(base, gem, halo);
      this.group.add(grp);
      this.items.push({ grp, gem, halo, alive: true, respawn: 0, x: SPAWN_X[i], hitAnim: 0 });
    }

    // B / 网页适配. Keep game.js's parts[].life and mesh.visible cleanup
    // contract. All shards reference the same separately drawn batch so the
    // stage still gets impact cues when the practice target group is hidden.
    this.parts=[];
    const capacity=80;
    const geo=new THREE.BufferGeometry();
    const pos=new THREE.BufferAttribute(new Float32Array(capacity*4*3),3);
    const uv=new THREE.BufferAttribute(new Float32Array(capacity*4*2),2);
    const color=new THREE.BufferAttribute(new Float32Array(capacity*4*4).fill(1),4);
    const indices=[];
    for(let i=0;i<capacity;i++) {
      const k=i*4;
      uv.setXY(k,0,0);uv.setXY(k+1,1,0);uv.setXY(k+2,1,1);uv.setXY(k+3,0,1);
      indices.push(k,k+1,k+2,k,k+2,k+3);
    }
    geo.setAttribute("position",pos);
    geo.setAttribute("uv",uv);
    geo.setAttribute("color",color);
    geo.setIndex(indices);
    geo.setDrawRange(0,0);
    const mesh=this.debris=new THREE.Mesh(geo,new THREE.MeshBasicMaterial({
      map:this.glowTex,vertexColors:true,transparent:true,blending:THREE.AdditiveBlending,
      depthTest:false,depthWrite:false,
    }));
    mesh.visible=mesh.frustumCulled=false;
    mesh.renderOrder=320;
    scene.add(mesh);
    for(let i=0;i<capacity;i++) this.parts.push({mesh,x:0,y:0,vx:0,vy:0,life:0});
    this.scene=scene;
    this.hero=posePlayers.get(scene.getObjectByName("player"));
    this.hero?.prepareTrail();
    this.striker=null;
    this.pIdx = 0;
    this.score = 0;
    this.onScore = null;
  }

  burst(x, y) {
    // Keep exactly the original random sequence even with reduced motion:
    // gameplay and particle effects can share the same RNG in replays.
    const quiet=reducedMotion();
    for (let k = 0; k < 14; k++) {
      const p = this.parts[this.pIdx];
      this.pIdx = (this.pIdx + 1) % this.parts.length;
      const a = Math.random() * Math.PI * 2;
      const sp = 60 + Math.random() * 140;
      p.vx = Math.cos(a) * sp;
      p.vy = Math.sin(a) * sp + 60;
      p.life = 0.45 + Math.random() * 0.3;
      p.x=x; p.y=y;
      if (quiet) p.life=0;
    }
  }

  // resolveStrike calls hitCheck first, then credits confirmed contacts
  // (including normal enemy hits). Close that window BEFORE the next box:
  // an arrow striking later in the same tick must not hold a melee pose.
  _closeStrike() {
    if (this.awaiting && this.score>this.strikeScore) this.landed=true;
    this.awaiting=false;
  }

  // hitbox {x1,x2,y1,y2}（世界坐标），命中存活水晶
  hitCheck(hb) {
    this._closeStrike();
    // hitbox.js: boxesAt includes b02 even if undefined; ice.js: shotBoxes
    // intentionally rebuilds a plain swept rectangle without that FMBS tag.
    if ("b02" in hb) {
      if (this.hero?.group.parent!==this.scene) {
        this.hero=posePlayers.get(this.scene.getObjectByName("player"));
        this.hero?.prepareTrail();
      }
      const actor=this.hero;
      if (actor?.melee && actor.group.visible) {
        const face=Math.sign(actor.group.scale.x),tip=face>0?hb.x2:hb.x1;
        if (!this.striker || this.strikeCut!==actor.cut) {
          this.striker=actor;
          this.strikeCut=actor.cut;
          this.landed=false;
          this.tipX=tip;this.tipY=(hb.y1+hb.y2)/2;
        } else if (tip*face>this.tipX*face) {
          this.tipX=tip;this.tipY=(hb.y1+hb.y2)/2;
        }
        this.strikeScore=this.score;
        this.awaiting=true;
      }
    }
    for (const it of this.items) {
      if (!it.alive) continue;
      const x = it.x, y = GROUND_Y + 30;
      if (x + 24 < hb.x1 || x - 24 > hb.x2 || y - 30 < hb.y1 || y + 30 > hb.y2) continue;
      it.alive = false;
      it.respawn = 2.6;
      it.grp.visible = false;
      this.burst(x, y);
      this.score++;
      if (this.onScore) this.onScore(this.score);
    }
  }

  reset() {
    this.striker=null;
    this.awaiting=false;
    this.hero?.breakMotion();
    this.score = 0;
    if (this.onScore) this.onScore(0);
    for (const it of this.items) {
      it.alive = true; it.respawn = 0; it.grp.visible = true;
    }
    for (const p of this.parts) { p.life = 0; p.mesh.visible = false; }
  }

  update(dt) {
    this._closeStrike();
    const a=this.striker;
    if (a && a.group.parent===this.scene && a.cut===this.strikeCut)
      a.strikeTip(this.tipX,this.tipY,this.landed);
    else if (this.hero?.trail?.count) this.hero.strikeTip(null,null,false);
    this.striker=null;
    for (const it of this.items) {
      if (it.alive) {
        const t = performance.now() / 1000 + it.x;
        it.gem.rotation.y += dt * 1.6;
        it.gem.position.y = Math.sin(t * 1.4) * 5;
        it.halo.material.opacity = 0.4 + Math.sin(t * 2.2) * 0.15;
      } else {
        it.respawn -= dt;
        if (it.respawn <= 0) {
          it.alive = true;
          it.grp.visible = true;
        }
      }
      it.grp.position.set(it.x, GROUND_Y + 30, 0);
    }
    const quiet=reducedMotion(),mesh=this.debris;
    const {position,color}=mesh.geometry.attributes;
    let k=0;
    for (const p of this.parts) {
      if (p.life<=0) continue;
      p.life=quiet?0:p.life-dt;
      if (p.life<=0) continue;
      p.vy-=420*dt;
      p.x+=p.vx*dt;p.y+=p.vy*dt;
      const a=Math.min(1,p.life/.6);
      position.setXYZ(k,p.x-5,p.y-5,20);
      position.setXYZ(k+1,p.x+5,p.y-5,20);
      position.setXYZ(k+2,p.x+5,p.y+5,20);
      position.setXYZ(k+3,p.x-5,p.y+5,20);
      for (let j=0;j<4;j++) color.setW(k++,a);
    }
    mesh.visible=k>0;
    if (k) position.needsUpdate=color.needsUpdate=true;
    mesh.geometry.setDrawRange(0,k/4*6);
  }

  dispose() {
    this.group.removeFromParent();
    this.debris.removeFromParent();
    this.debris.geometry.dispose();
    this.debris.material.dispose();
    this.glowTex.dispose();
    this.group.traverse(node=>{
      if (node.isMesh) { node.geometry.dispose();node.material.dispose(); }
    });
    this.hero=this.striker=null;
  }
}
