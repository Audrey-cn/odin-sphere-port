// Phozon 水晶靶 + 命中粒子

import * as THREE from "../vendor/three.module.js";
import { GROUND_Y } from "./world.js";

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

    // 粒子池
    this.parts = [];
    const pgeo = new THREE.PlaneGeometry(10, 10);
    for (let i = 0; i < 80; i++) {
      const m = new THREE.Mesh(
        pgeo,
        new THREE.MeshBasicMaterial({
          map: this.glowTex, transparent: true, opacity: 0,
          blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false,
        }));
      m.visible = false; m.renderOrder = 320;
      scene.add(m);
      this.parts.push({ mesh: m, vx: 0, vy: 0, life: 0 });
    }
    this.pIdx = 0;
    this.score = 0;
    this.onScore = null;
  }

  burst(x, y) {
    for (let k = 0; k < 14; k++) {
      const p = this.parts[this.pIdx];
      this.pIdx = (this.pIdx + 1) % this.parts.length;
      const a = Math.random() * Math.PI * 2;
      const sp = 60 + Math.random() * 140;
      p.vx = Math.cos(a) * sp;
      p.vy = Math.sin(a) * sp + 60;
      p.life = 0.45 + Math.random() * 0.3;
      p.mesh.position.set(x, y, 20);
      p.mesh.visible = true;
      p.mesh.material.opacity = 1;
    }
  }

  // hitbox {x1,x2,y1,y2}（世界坐标），命中存活水晶
  hitCheck(hb) {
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
    this.score = 0;
    if (this.onScore) this.onScore(0);
    for (const it of this.items) {
      it.alive = true; it.respawn = 0; it.grp.visible = true;
    }
    for (const p of this.parts) { p.life = 0; p.mesh.visible = false; }
  }

  update(dt) {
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
    for (const p of this.parts) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) { p.mesh.visible = false; continue; }
      p.vy -= 420 * dt;
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.y += p.vy * dt;
      p.mesh.material.opacity = Math.max(0, p.life / 0.6);
    }
  }
}
