// 敌人：复用 FMBS 动画数据
// 简单 AI：玩家远 → 巡逻；进入追击范围 → 接近；到攻击距离 → 挥击/射击
// 受击硬直 + 后退；死亡倒地重生。MAX_ATTACKERS 由 game.js 统一发放（包夹上限）。

import { AnimPlayer } from "./anim-player.js";
import { boxesAt, hurtBoxes, union } from "./hitbox.js";
import { GROUND_Y } from "./world.js";

// FMBS source poses and attack boxes face left in these rigs.
const leftFacing = new Set(["grizzly","warrior","elfhunter","redcaps","gargoyle",
  "mage","boss_skulldy","boss_verdo"]);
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
    this.boss = opts.boss;
    this.maxHp = this.boss ? 6 : 2;
    if (this.boss || opts.size) {
      // Fit the 480-unit camera. Both attack and hurt boxes must follow this scale.
      const [x1,y1,x2,y2] = this.boss?.idleRect || opts.size;
      const scale = Math.min(1,305/(y2-y1));
      this.anim.group.scale.set(scale,scale,1);
      this.radius = Math.max(45,Math.min(116,(x2-x1)*scale*0.28));
    }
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
    // Potion status timers (docs/133 effects; durations marked B where the
    // original data does not record one). They never alter authored AI values.
    this.morphT = 0;
    this.stunT = 0;
    this.slowT = 0;
    this.slowFactor = .4;
    this.patrolDir = 1;
    this.y = opts.height || 0;    // 离地高度（平台/台阶）
    this.vy = 0;
    this.spawnY = this.y;
    this.groundAt = opts.groundAt || null;   // game.js 传入的 groundSupport
    this.ranged = !!opts.ranged;
    this.kind = opts.kind || "?";
    this.hitboxData = opts.hitbox || null;
    this.meleeClips = new Set(Object.entries(this.hitboxData?.actions || {})
      .filter(([,a])=>a.segs.some(s=>s.boxes.some(b=>b.role==="hit"))).map(([name])=>name));
    this.bounds = opts.bounds;
    // Per-enemy clone: extracted AI values must not mutate the shared table.
    this.ai = {...(this.ranged ? AI.ranged : AI.melee)};
    // Darkover's scaled strike lands 177–291 units from its origin.
    if (this.kind==="boss_darkover") this.ai = {...AI.melee,attackRange:235,retreatRange:176};
    if (opts.ai) this.applyExtractedAI(opts.ai);
    this.anims = data.anims;
    this.name = "?";
    this.play("IDLE");
    this.state = "IDLE";
  }

  // Values from PATCH1 DbReg via data/web/enemy-ai.json (docs/132).
  // Static evidence: the two distance comparisons use RANGE_S and RANGE_L as
  // CENTRE-to-centre thresholds and skip the body-width deduction, so ranges
  // are used as-is (no width term). RANGE_SS is not compared on those paths.
  // moveSpeed is per-frame; MOVE_SCALE=1.0 (×60). IDLETIME_DEFAULT is an idle
  // timer, not an attack cooldown, so the web cooldown stays and is marked.
  applyExtractedAI(entry) {
    if (!entry) return;
    const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
    const ranges=entry.ranges||{};
    if (!this.ranged && this.kind!=="boss_darkover" && Number.isFinite(ranges.s))
      this.ai.attackRange=clamp(ranges.s,60,400);
    if (!this.ranged && Number.isFinite(ranges.l))
      this.ai.chaseRange=clamp(ranges.l,240,900);
    if (Number.isFinite(entry.moveSpeed))
      this.ai.chaseSpeed=clamp(entry.moveSpeed*60,82.5,198);
    this.aiSource={classKey:entry.classKey,species:entry.species,
      attack:Number.isFinite(ranges.s)?"A-":"web",
      chase:Number.isFinite(ranges.l)?"A-":"web",
      speed:Number.isFinite(entry.moveSpeed)?"A":"web-TODO",
      cooldown:"web-TODO"};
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

  get originY() {
    // Airborne rigs are anchored around their body. Preserve that offset in
    // collision space as well as the rendered sprite. Hover height is provisional.
    const lift=this.kind==="boss_leavanthan"?65:this.kind==="extra_bee"?58:
      /^extra_(elemental_[bf]|ghoul_(fish|bird))$/.test(this.kind)?87:0;
    return GROUND_Y+33+this.y+lift;
  }

  boxes(role) {
    if (!this.hitboxData || !this.anim.anim) return [];
    return boxesAt(this.hitboxData, this.anim.animName, this.anim.segIndex,
      this.anim.anim.segs[this.anim.segIndex], role, this.x, this.originY, Math.sign(this.anim.group.scale.x), this.anim.group.scale.y);
  }

  hitbox() {
    if (this.hitboxData && this.anim.anim) {
      const u = union(hurtBoxes(this.hitboxData, this.anim.animName, this.anim.segIndex,
        this.anim.anim.segs[this.anim.segIndex], this.x, this.originY, Math.sign(this.anim.group.scale.x), this.anim.group.scale.y));
      if (u) return u;
    }
    const r = this.radius || 45;
    return { x1: this.x - r, x2: this.x + r,
             y1: -30 + this.y, y2: 160 + this.y };
  }

  attackBox() {
    const u = union(this.boxes("hit"));
    if (u) return u;
    return this.facing > 0
      ? { x1: this.x, x2: this.x + 100, y1: -30 + this.y, y2: 150 + this.y }
      : { x1: this.x - 100, x2: this.x, y1: -30 + this.y, y2: 150 + this.y };
  }

  // Potion effects. morph/stun stop AI decisions; slow scales walking speed.
  // lift is a short upward pulse handled by the shared vertical physics.
  applyEffect({morph=0,stun=0,slow=0,factor=0,lift=0}={}) {
    if (morph>0) this.morphT=Math.max(this.morphT,morph);
    if (stun>0) this.stunT=Math.max(this.stunT,stun);
    if (slow>0) this.slowT=Math.max(this.slowT,slow);
    if (factor>0) this.slowFactor=factor;
    if (lift>0 && this.hp>0 && this.state!=="DEAD") this.vy=Math.max(this.vy,260);
  }

  // 位移前检查：台阶过高或前方悬崖则原地不动（粗糙的 ledge 感知）
  stepX(dx) {
    if (!this.anims.ATTACK || this.kind==="boss_cauldron") return;
    if (this.slowT>0) dx*=this.slowFactor;
    if (!dx) return;
    const nx = this.bounds ? Math.max(this.bounds.x1+40, Math.min(this.bounds.x2-40,this.x+dx)) : this.x+dx;
    if (this.groundAt && this.kind!=="extra_beehive") {
      const sup = this.groundAt(nx, this.y + 0.1);
      if (sup > this.y + 40) return;
      if (this.y - sup > 80) return;
    }
    this.x = nx;
  }

  // Crowd corrections never cross a wall or push the actor over a ledge.
  // Return actual travel so a blocked step isn't charged to the player.
  nudge(dx,radius,slide) {
    const x=this.x;
    const to=slide?slide(x,x+dx,this.y,radius):x+dx;
    if ((to-x)*dx<=0 || Math.abs(to-x)>Math.abs(dx)+.01) return 0;
    this.stepX(to-x);
    if (this.x===x) return 0;
    const h=this.groundAt(this.x,this.y+.1);
    if (Math.abs(h-this.y)>14 || (this.x-x)*dx<=0 || Math.abs(this.x-x)>Math.abs(dx)+.01) {
      this.x=x;
      return 0;
    }
    this.y=h;
    return this.x-x;
  }

  // 玩家攻击命中：返回 "hit" | "kill" | null；fromX 为攻击者实际站位（决定击退方向）
  takeHit(playerBox, fromX, damage=1, chain=null) {
    // The caller has already deduplicated this active window. A distinct
    // pulse of the same chain may land before the ordinary i-frame expires.
    if (this.state === "DEAD" || (this.iframe>0 && !(chain && this.hitChain===chain))) return null;
    const hb = this.hitbox();
    if (playerBox.x2 < hb.x1 || playerBox.x1 > hb.x2 ||
        playerBox.y2 < hb.y1 || playerBox.y1 > hb.y2) return null;
    this.hp = Math.max(0,this.hp-damage);
    this.iframe = 0.35;
    this.hitChain=chain;
    const px = fromX ?? (playerBox.x1 + playerBox.x2) / 2;
    this.kbv = this.ignoreFlinch ? 0 : (this.x >= px ? 1 : -1) * AI.knockback;
    if (this.hp <= 0) {
      this.setState("DEAD");
      this.deadT = 5;
      return "kill";
    }
    if (!this.ignoreFlinch) this.setState("HURT");
    return "hit";
  }

  // Track each active frame until the first contact. Ranged actors use consumeShot.
  activeAttackBox() {
    if (this.ranged) return null;
    if (this.state !== "ATTACK" || this.hitDone || this.hp <= 0) return null;
    if (this.meleeClips.has(this.anim.animName)) return union(this.boxes("hit"));
    // No known contact box for this move (e.g. some scripted bosses).
    const p = this.anim.progress;
    return p >= 0.25 && p <= 0.6 ? this.attackBox() : null;
  }

  consumeShot() {
    if (!this.ranged || this.state !== "ATTACK" || this.shotDone || this.hp <= 0) return false;
    const p = this.anim.progress;
    if (p < 0.3 || p > 0.55) return false;
    this.shotDone = true;
    return true;
  }

  update(dt, playerX, allowAttack = true, playerY = 0) {
    this.cool = Math.max(0, this.cool - dt);
    this.iframe = Math.max(0, this.iframe - dt);
    this.morphT = Math.max(0, this.morphT - dt);
    this.stunT = Math.max(0, this.stunT - dt);
    this.slowT = Math.max(0, this.slowT - dt);

    if (this.state === "DEAD") {
      this.deadT -= dt;
      if (this.dieDur > 0) {
        this.dieDur -= dt;
        if (this.dieDur <= 0) this.anim.group.visible = false;
      }
      if (this.deadT <= 0 && this.waveIndex === undefined) {
        this.hp = this.maxHp;
        this.x = this.spawnX;
        this.y = this.spawnY; this.vy = 0;
        this.anim.group.visible = true;
        this.state = "";
        this.setState("IDLE");
      }
      if (this.anims.DIE && this.anim.group.visible) this.anim.update(dt * 60);
      this.anim.group.position.set(this.x, this.originY, 0);
      return;
    }

    if (this.state === "HURT") {
      // 受击后退：短促滑移，指数衰减
      this.stepX(this.kbv * dt);
      this.kbv *= Math.max(0, 1 - 10 * dt);
      this.hurtT -= dt;
      if (this.hurtT <= 0) { this.kbv = 0; this.setState("IDLE"); }
    } else if (this.stunT > 0 || this.morphT > 0) {
      // Flash/poison stagger and metamorphosis suppress decisions, but the
      // actor still animates and falls. The exact original immunity boundary
      // is unproven, so this is a documented web status layer.
      if (this.state !== "IDLE") this.setState("IDLE");
    } else if (!this.anims.ATTACK) {
      this.setState("IDLE");
    } else if (this.state !== "ATTACK") {
      if (this.lessonTarget!=null && (Math.abs(this.lessonTarget-this.x)<=5 ||
          Math.abs(playerX-this.x)<=this.ai.attackRange)) this.lessonTarget=null;
      const dist = playerX - this.x;
      const absd = Math.abs(dist);
      // TutorialTask summons at ±800 and supplies a separate approach point.
      if (this.lessonTarget!=null && Math.abs(this.lessonTarget-this.x)>5 && absd>this.ai.attackRange) {
        this.facing=Math.sign(this.lessonTarget-this.x);
        this.setState("WALK");
        this.stepX(this.facing*this.ai.chaseSpeed*dt);
      } else if (absd < (this.ai.retreatRange || 0)) {
        this.facing = Math.sign(dist) || this.facing;
        this.setState("WALK");
        this.stepX(-this.facing * this.ai.chaseSpeed * dt);
      } else if (absd <= this.ai.attackRange) {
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

    // Hover around the recorded spawn until the player comes in range.
    // Altitude tracking during pursuit is a Web approximation. Avoid
    // snapping a flying enemy to the invisible plane under a shaft.
    if (this.airborne && this.state!=="HURT") {
      const target=Math.abs(playerX-this.x)<this.ai.chaseRange*2 ? playerY : this.spawnY;
      const speed=this.ai.chaseSpeed*5;
      this.y+=Math.max(-speed*dt,Math.min(speed*dt,target-this.y));
    }
    // 垂直物理：与玩家共用 groundSupport（单向平台：从上方落下才承接）
    if (this.groundAt && this.kind!=="extra_beehive") {
      const s = this.groundAt(this.x, this.y + 0.1);
      if (s >= this.y - 0.01) { this.y = s; this.vy = 0; }
      else {
        this.vy -= 2400 * dt;
        this.y += this.vy * dt;
        if (this.y <= s) { this.y = s; this.vy = 0; }
      }
    }

    // The dragon attack clips have different authored facings from locomotion.
    const reversed=leftFacing.has(this.kind) ||
      (["boss_wagner","boss_belial"].includes(this.kind) && this.state!=="ATTACK");
    this.anim.setFlip(reversed ? -this.facing : this.facing);
    this.anim.update(dt * 60);
    this.anim.group.position.set(this.x, this.originY, 0);
  }
}
