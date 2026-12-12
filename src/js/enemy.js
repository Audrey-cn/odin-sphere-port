// 敌人：复用 FMBS 动画数据
// 简单 AI：玩家远 → 巡逻；进入追击范围 → 接近；到攻击距离 → 挥击/射击
// 受击硬直 + 后退；死亡倒地重生。MAX_ATTACKERS 由 game.js 统一发放（包夹上限）。

import { AnimPlayer } from "./anim-player.js";
import { boxesAt, hurtBoxes, union } from "./hitbox.js";
import { GROUND_Y } from "./world.js";

const AI = {
  melee: { attackRange: 105, chaseRange: 720, cooldown: 1.5, chaseSpeed: 52 },
  ranged: { attackRange: 330, chaseRange: 400, cooldown: 2.0, chaseSpeed: 40 },
  patrolRange: 140,
  patrolSpeed: 38,
  knockback: 180,
};

export class Enemy {
  constructor(data, textures, scene, x, baseOrder = 10, opts = {}) {
    this.anim = new AnimPlayer(data, textures, baseOrder);
    scene.add(this.anim.group);
    this.spawnX = x;
    this.x = x;
    this.facing = -1;
    this.maxHp = 2;
    this.hp = this.maxHp;
    this.state = "";
    this.cool = 0;
    this.iframe = 0;
    this.hitDone = false;
    this.shotDone = false;
    this.attackAlt = false;
    this.hurtT = 0;
    this.deadT = 0;
    this.dieDur = 0;
    this.kbv = 0;                 // 受击后退速度
    this.patrolDir = 1;
    this.y = opts.height || 0;    // 离地高度（平台/台阶）
    this.vy = 0;
    this.spawnY = this.y;
    this.groundAt = opts.groundAt || null;   // game.js 传入的 groundSupport
    this.ranged = !!opts.ranged;
    this.kind = opts.kind || "?";
    this.hitboxData = opts.hitbox || null;   // data/web/<char>/hitbox.json
    this.ai = this.ranged ? AI.ranged : AI.melee;
    this.anims = data.anims;
    this.name = "?";
    this.play("IDLE");
    this.state = "IDLE";
  }

  play(name, loop = true) {
    if (!this.anims[name]) name = "IDLE";
    this.anim.onEnd = null;           // 清掉上一段动画的收尾回调（防串线）
    this.anim.play(name, { loop });
  }

  // 只在状态仍是 from 时才切到 to（异步回调防串线）
  transition(from, to) {
    if (this.state === from) this.setState(to);
  }

  setState(s) {
    if (this.state === s) return;
    this.state = s;
    this.hitDone = false;
    if (s === "IDLE") this.play("IDLE");
    else if (s === "WALK") this.play("WALK");
    else if (s === "ATTACK") {
      this.shotDone = false;
      // 有第二套攻击的敌人交替使用，动作集利用率更高
      this.attackAlt = !this.attackAlt;
      this.play(this.attackAlt && this.anims.ATTACK2 ? "ATTACK2" : "ATTACK", false);
      this.anim.onEnd = () => this.transition("ATTACK", "IDLE");
    } else if (s === "HURT") {
      this.hurtT = (this.anims.HURT ? this.anims.HURT.frames : 18) / 60;
      this.play("HURT", false);
    } else if (s === "DEAD") {
      if (this.anims.DIE) {
        this.play("DIE", false);
        this.dieDur = this.anims.DIE.frames / 60;
      } else {
        this.play("IDLE", true);
        this.dieDur = 0;
        this.anim.group.visible = false;
      }
    }
  }

  boxes(role) {
    if (!this.hitboxData || !this.anim.anim) return [];
    return boxesAt(this.hitboxData, this.state, this.anim.segIndex,
      this.anim.anim.segs[this.anim.segIndex], role, this.x, GROUND_Y + this.y, this.facing);
  }

  hitbox() {
    if (this.hitboxData && this.anim.anim) {
      const u = union(hurtBoxes(this.hitboxData, this.state, this.anim.segIndex,
        this.anim.anim.segs[this.anim.segIndex], this.x, GROUND_Y + this.y, this.facing));
      if (u) return u;
    }
    return { x1: this.x - 45, x2: this.x + 45,
             y1: -30 + this.y, y2: 160 + this.y };
  }

  attackBox() {
    const u = union(this.boxes("hit"));
    if (u) return u;
    return this.facing > 0
      ? { x1: this.x, x2: this.x + 100, y1: -30 + this.y, y2: 150 + this.y }
      : { x1: this.x - 100, x2: this.x, y1: -30 + this.y, y2: 150 + this.y };
  }

  // 位移前检查：台阶过高或前方悬崖则原地不动（粗糙的 ledge 感知）
  stepX(dx) {
    if (!dx) return;
    const nx = this.x + dx;
    if (this.groundAt) {
      const sup = this.groundAt(nx, this.y + 0.1);
      if (sup > this.y + 40) return;
      if (this.y - sup > 80) return;
    }
    this.x = nx;
  }

  // 玩家攻击命中：返回 "hit" | "kill" | null；fromX 为攻击者实际站位（决定击退方向）
  takeHit(playerBox, fromX) {
    if (this.state === "DEAD" || this.iframe > 0) return null;
    const hb = this.hitbox();
    if (playerBox.x2 < hb.x1 || playerBox.x1 > hb.x2 ||
        playerBox.y2 < hb.y1 || playerBox.y1 > hb.y2) return null;
    this.hp -= 1;
    this.iframe = 0.35;
    const px = fromX ?? (playerBox.x1 + playerBox.x2) / 2;
    this.kbv = (this.x >= px ? 1 : -1) * AI.knockback;
    if (this.hp <= 0) {
      this.setState("DEAD");
      this.deadT = 5;
      return "kill";
    }
    this.setState("HURT");
    return "hit";
  }

  // 攻击判定窗内返回伤害箱（每段攻击只判定一次）；远程用 consumeShot 发射投射物
  activeAttackBox() {
    if (this.ranged) return null;
    if (this.state !== "ATTACK" || this.hitDone || this.hp <= 0) return null;
    const p = this.anim.progress;
    if (p < 0.25 || p > 0.6) return null;
    this.hitDone = true;
    return this.attackBox();
  }

  consumeShot() {
    if (!this.ranged || this.state !== "ATTACK" || this.shotDone || this.hp <= 0) return false;
    const p = this.anim.progress;
    if (p < 0.3 || p > 0.55) return false;
    this.shotDone = true;
    return true;
  }

  update(dt, playerX, allowAttack = true) {
    this.cool = Math.max(0, this.cool - dt);
    this.iframe = Math.max(0, this.iframe - dt);

    if (this.state === "DEAD") {
      this.deadT -= dt;
      if (this.dieDur > 0) {
        this.dieDur -= dt;
        if (this.dieDur <= 0) this.anim.group.visible = false;
      }
      if (this.deadT <= 0) {
        this.hp = this.maxHp;
        this.x = this.spawnX;
        this.y = this.spawnY; this.vy = 0;
        this.anim.group.visible = true;
        this.state = "";
        this.setState("IDLE");
      }
      this.anim.group.position.set(this.x, 3 + this.y, 0);
      return;
    }

    if (this.state === "HURT") {
      // 受击后退：短促滑移，指数衰减
      this.stepX(this.kbv * dt);
      this.kbv *= Math.max(0, 1 - 10 * dt);
      this.hurtT -= dt;
      if (this.hurtT <= 0) { this.kbv = 0; this.setState("IDLE"); }
    } else if (this.state !== "ATTACK") {
      const dist = playerX - this.x;
      const absd = Math.abs(dist);
      if (absd <= this.ai.attackRange) {
        this.facing = Math.sign(dist) || this.facing;
        if (this.cool <= 0 && allowAttack) {
          this.setState("ATTACK");
          this.cool = this.ai.cooldown;
        } else {
          this.setState("IDLE");
        }
      } else if (absd <= this.ai.chaseRange) {
        this.facing = Math.sign(dist) || 1;
        if (this.state !== "WALK") this.setState("WALK");
        this.stepX(this.facing * this.ai.chaseSpeed * dt);
      } else {
        // 玩家不在警戒范围 → 在出生点附近来回巡逻
        const lo = this.spawnX - AI.patrolRange, hi = this.spawnX + AI.patrolRange;
        if (this.x <= lo) this.patrolDir = 1;
        else if (this.x >= hi) this.patrolDir = -1;
        this.facing = this.patrolDir;
        if (this.state !== "WALK") this.setState("WALK");
        this.stepX(this.patrolDir * AI.patrolSpeed * dt);
      }
    }

    // 垂直物理：与玩家共用 groundSupport（单向平台：从上方落下才承接）
    if (this.groundAt) {
      const s = this.groundAt(this.x, this.y + 0.1);
      if (s >= this.y - 0.01) { this.y = s; this.vy = 0; }
      else {
        this.vy -= 2400 * dt;
        this.y += this.vy * dt;
        if (this.y <= s) { this.y = s; this.vy = 0; }
      }
    }

    this.anim.setFlip(this.facing);
    this.anim.update(dt * 60);
    this.anim.group.position.set(this.x, 3 + this.y, 0);
  }
}
