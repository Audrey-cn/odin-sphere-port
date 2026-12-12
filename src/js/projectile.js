// 投射物：复用 salamander 的 FIRE_SHOT 动画（data/web/projectiles/fire_shot）
// 水平飞行，命中/超时播 BREAK 后消失；是否命中由 game.js 判定。

import { AnimPlayer } from "./anim-player.js";

export class Projectile {
  constructor(data, textures, scene, x, y, facing, speed = 260, owner = null) {
    this.anim = new AnimPlayer(data, textures, 240);
    this.anim.play("IDLE", { loop: true });
    this.anim.setFlip(facing);
    scene.add(this.anim.group);
    this.x = x;
    this.y = y;
    this.vx = facing * speed;
    this.owner = owner;
    this.life = 6;
    this.alive = true;
    this.done = false;
  }

  box() { return { x1: this.x - 18, x2: this.x + 18, y1: this.y - 18, y2: this.y + 18 }; }

  burst() {
    if (!this.alive) return;
    this.alive = false;
    this.anim.play("BREAK", { loop: false });
    this.anim.onEnd = () => { this.done = true; };
  }

  update(dt) {
    if (this.alive) {
      this.x += this.vx * dt;
      this.life -= dt;
      if (this.life <= 0) this.burst();
    }
    this.anim.update(dt * 60);
    this.anim.group.position.set(this.x, this.y, 0);
    return this.done;
  }
}
