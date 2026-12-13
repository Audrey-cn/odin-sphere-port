// 程序化背景（紫黑夜空 + 月亮）、地面、软阴影

import * as THREE from "../vendor/three.module.js";

export const GROUND_Y = -30; // 世界 y（three 坐标），角色脚底线

function skyTexture() {
  // 世界可见带（720px 窗口）：世界 y -30..225 ↔ canvas y 351..165
  // 月亮/星群/远云都画在这一带内
  const c = document.createElement("canvas");
  c.width = 1024; c.height = 512;
  const g = c.getContext("2d");
  const grad = g.createLinearGradient(0, 140, 0, 370);
  grad.addColorStop(0, "#0e0818");
  grad.addColorStop(0.55, "#2a163c");
  grad.addColorStop(0.85, "#4e2348");
  grad.addColorStop(1, "#2a1430");
  g.fillStyle = "#0e0818";
  g.fillRect(0, 0, 1024, 512);
  g.fillStyle = grad;
  g.fillRect(0, 140, 1024, 240);
  // 地平线雾光
  const fog = g.createLinearGradient(0, 330, 0, 380);
  fog.addColorStop(0, "rgba(120,60,120,0)");
  fog.addColorStop(0.7, "rgba(140,70,130,0.35)");
  fog.addColorStop(1, "rgba(160,90,140,0.5)");
  g.fillStyle = fog;
  g.fillRect(0, 330, 1024, 50);

  // 星
  for (let i = 0; i < 180; i++) {
    const x = Math.random() * 1024, y = 150 + Math.random() * 200;
    g.globalAlpha = Math.random() * 0.65 + 0.15;
    g.fillStyle = "#e8d8ff";
    g.beginPath(); g.arc(x, y, Math.random() * 1.2 + 0.3, 0, 7); g.fill();
  }
  g.globalAlpha = 1;

  // 月亮（画面中上方）
  const mx = 600, my = 248, mr = 32;
  let rg = g.createRadialGradient(mx, my, 8, mx, my, 120);
  rg.addColorStop(0, "rgba(255,230,255,0.85)");
  rg.addColorStop(0.35, "rgba(225,175,225,0.22)");
  rg.addColorStop(1, "rgba(225,175,225,0)");
  g.fillStyle = rg;
  g.beginPath(); g.arc(mx, my, 120, 0, 7); g.fill();
  g.fillStyle = "#f8eaff";
  g.beginPath(); g.arc(mx, my, mr, 0, 7); g.fill();
  g.fillStyle = "rgba(190,150,200,0.45)";
  g.beginPath(); g.arc(mx - 11, my - 7, 7, 0, 7); g.fill();
  g.beginPath(); g.arc(mx + 12, my + 11, 10, 0, 7); g.fill();

  // 远云剪影（贴地平线）
  for (const [cx, cy, s, a] of [[150, 330, 1.2, 0.4], [470, 336, 1.6, 0.32], [880, 326, 1.4, 0.36]]) {
    g.globalAlpha = a;
    g.fillStyle = "#3a1f4a";
    g.beginPath();
    g.ellipse(cx, cy, 90 * s, 14 * s, 0, 0, 7);
    g.ellipse(cx + 60 * s, cy + 5, 66 * s, 10 * s, 0, 0, 7);
    g.fill();
  }
  g.globalAlpha = 1;

  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function groundTexture() {
  const c = document.createElement("canvas");
  c.width = 128; c.height = 128;
  const g = c.getContext("2d");
  g.fillStyle = "#3d2a50";
  g.fillRect(0, 0, 128, 128);
  // 竖向雨丝岩纹（全幅均匀）
  for (let i = 0; i < 220; i++) {
    const x = Math.random() * 128;
    const a = Math.random() * 0.16 + 0.04;
    g.strokeStyle = `rgba(150,110,165,${a})`;
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x + (Math.random() - 0.5) * 4, 128);
    g.stroke();
  }
  for (let i = 0; i < 1400; i++) {
    const x = Math.random() * 128, y = Math.random() * 128;
    const v = 40 + Math.random() * 40;
    g.fillStyle = `rgba(${v + 18},${v + 4},${v + 30},0.55)`;
    g.fillRect(x, y, 1.4, 1.4);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

function shadowTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  const rg = g.createRadialGradient(64, 64, 4, 64, 64, 60);
  rg.addColorStop(0, "rgba(0,0,0,0.55)");
  rg.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = rg;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

export class World {
  constructor(scene) {
    this.WORLD_W = 2400;
    this.group = new THREE.Group();
    scene.add(this.group);

    // 天空（视差 0.7，保证月亮常驻画面上半部）
    this.sky = new THREE.Mesh(
      new THREE.PlaneGeometry(2600, 700),
      new THREE.MeshBasicMaterial({ map: skyTexture(), depthTest: false, depthWrite: false }));
    this.sky.position.set(0, 100, -100);
    this.sky.renderOrder = -100;
    this.sky.frustumCulled = false;
    this.group.add(this.sky);

    // 地面
    const gt = groundTexture();
    gt.repeat.set(72, 30);
    this.ground = new THREE.Mesh(
      new THREE.PlaneGeometry(6000, 2000),
      new THREE.MeshBasicMaterial({ map: gt, depthTest: false, depthWrite: false,
        transparent: true }));
    this.ground.position.set(0, GROUND_Y - 1000, -50);
    this.ground.renderOrder = -60;
    this.ground.frustumCulled = false;
    this.group.add(this.ground);

    // 地面顶沿亮线
    this.rim = new THREE.Mesh(
      new THREE.PlaneGeometry(6000, 5),
      new THREE.MeshBasicMaterial({ color: 0x8a5a96, depthTest: false, depthWrite: false,
        transparent: true }));
    this.rim.position.set(0, GROUND_Y + 1, -49);
    this.rim.renderOrder = -55;
    this.group.add(this.rim);

    // 角色阴影
    this.shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(130, 46),
      new THREE.MeshBasicMaterial({
        map: shadowTexture(), transparent: true, depthTest: false,
        depthWrite: false, opacity: 0.8,
      }));
    this.shadow.renderOrder = -5;
    this.group.add(this.shadow);
    this.shadows = [];
  }

  actorShadow(index) {
    if (!this.shadows[index]) {
      const mesh = this.shadow.clone();
      mesh.material = this.shadow.material.clone();
      this.group.add(mesh);
      this.shadows.push(mesh);
    }
    this.shadows[index].visible = true;
    return this.shadows[index];
  }

  hideShadowsFrom(first) {
    for (let i=first;i<this.shadows.length;i++) this.shadows[i].visible = false;
  }

  // cameraX：相机中心（世界像素）
  update(cameraX, playerX, cameraY=90) {
    this.sky.position.y = cameraY+10;
    this.sky.position.x = cameraX;   // 固定背板（月亮不受视差漂移）
    this.shadow.position.set(playerX, GROUND_Y + 6, -10);
  }
}
