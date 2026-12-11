// 可互动物件（蜂巢/宝箱/陷阱）：待机循环，被攻击 → 破坏动画 → 消失 → 重生

import { AnimPlayer } from "./anim-player.js";

export class Prop {
  constructor(data, textures, scene, x, y = 0, baseOrder = 30) {
    this.anim = new AnimPlayer(data, textures, baseOrder);
    scene.add(this.anim.group);
    this.data = data;
    this.x = x;
    this.y = y;                 // data y=0 为地面线
    this.state = "IDLE";
    this.timer = 0;
    this.hp = 1;
    this.play("IDLE", true);
    this.anim.group.position.set(x, y, 0);
  }

  play(name, loop) {
    if (!this.data.anims[name]) name = "IDLE";
    this.anim.onEnd = null;
    this.anim.play(name, { loop });
  }

  hitbox() { return { x1: this.x - 60, x2: this.x + 60, y1: -30, y2: 150 }; }

  takeHit(playerBox) {
    if (this.state !== "IDLE") return false;
    const hb = this.hitbox();
    if (playerBox.x2 < hb.x1 || playerBox.x1 > hb.x2 ||
        playerBox.y2 < hb.y1 || playerBox.y1 > hb.y2) return false;
    const breakName = this.data.anims.BREAK ? "BREAK"
      : this.data.anims.DIE ? "DIE" : null;
    if (breakName) {
      this.state = "BREAKING";
      this.play(breakName, false);
      this.anim.onEnd = () => {
        if (this.state !== "BREAKING") return;
        this.state = "GONE";
        this.timer = 8;
        this.anim.group.visible = false;
      };
    } else {
      this.state = "GONE";
      this.timer = 8;
      this.anim.group.visible = false;
    }
    return true;
  }

  update(dt) {
    if (this.state === "GONE") {
      this.timer -= dt;
      if (this.timer <= 0) {
        this.state = "IDLE";
        this.anim.group.visible = true;
        this.play("IDLE", true);
      }
      return;
    }
    this.anim.update(dt * 60);
  }
}
