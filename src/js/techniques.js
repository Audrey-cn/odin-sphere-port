// FMBS time is in ticks. DRG speeds and accelerations are per tick, whereas
// game.js stores vertical velocity in stage units per second.
import {WINDOWS} from "./combo.js";
const avoid=new Set(["DODGE","AIR_DODGE","FLY_DODGE"]);
const flight=new Set(["FLIGHT","FLY_IDLE","FLY_UP","FLY_DOWN","FLY_MOVE","FLY_DASH","FLY_DASH_START","FLY_DASH_END"]);
const float=new Set(["GLIDE_START","GLIDE","SPIN"]);
const dash=new Set(["DASH_ATTACK","DASH_ATTACK2","DASH_ATTACK3","AIR_DASH_ATTACK"]);
const plunge=new Set(["DOWN_ATTACK","DOWN_THRUST"]);
const sustained=new Set([...flight,...float,"WARP","V_IDLE","R_IDLE","CHARGE_START"]);
const duration=clip=>clip.loopStart>0?clip.loopStart:clip.frames;
const approach=(x,target,a)=>x+Math.sign(target-x)*Math.min(a,Math.abs(target-x));

// The fifth timeline drives the chain pivot. Other timelines can split a
// segment without inserting a new pivot (e.g. 66, 76 and 77 share a key).
function chainMotion(clip,boxes) {
  if (!clip || !boxes) return null;
  const keys=[];
  let end;
  for (const [i,seg] of clip.segs.entries()) {
    const {start,boxes:list}=boxes.segs[i];
    if (seg.flags&0x2000) {end=start;break;}
    const key=seg.times.at(-1),point=list.find(b=>b.flags===29)?.poly[3];
    if (point && keys.at(-1)?.key!==key) keys.push({key,start,point});
  }
  if (!end || keys.length<2) return null;
  const steps=Array.from({length:end+1},()=>[0,0]);
  for (let i=1;i<keys.length;i++) {
    const a=keys[i-1],b=keys[i],frames=b.start-a.start;
    const dx=(a.point[0]-b.point[0])/frames,dy=(b.point[1]-a.point[1])/frames;
    for (let t=a.start+1;t<=b.start;t++) steps[t]=[dx,dy];
  }
  return {steps,end};
}

export class Techniques {
  constructor(player,state,hero,hooks,params) {
    this.player=player;
    this.s=state;
    this.hero=hero;
    this.hooks=hooks;
    this.p=params;
    this.chain=chainMotion(player.anims?.CHAIN_JUMP,hooks.chain);
    this.reset();
  }
  reset() {
    this.items?.clear();
    this.releaseVictim(false);
    this.rush=null;
    this.ticks=0;
    this.name="";
    this.cast=null;
    this.clearButtons();
    this.shadow=null;
    this.resetAir();
  }
  clearButtons() {
    this.heldAttack=this.heldJump=this.heldAvoid=0;
    this.aiming=this.shortSwing=this.dashUsed=false;
  }
  resetAir() {
    this.airDodge=this.chained=this.exhausted=false;
    this.airTime=this.flyX=this.flyY=0;
  }
  get warping(){return this.name.startsWith("WARP");}
  get invulnerable(){return this.name==="WARP" || (avoid.has(this.name) && this.ticks<this.p.AVOID_NOHIT_TIME);}
  get weightless(){return this.rush && this.name==="CHARGE2" || this.flying || this.warping || this.name==="CHAIN_JUMP";}
  get flying(){return this.name.startsWith("FLY") || this.name==="FLIGHT";}
  get firing(){return this.name.startsWith("FLY_ATTACK") || this.name.startsWith("LOW_SHOT");}
  has(name){return !!this.player.anims[name];}
  start(name,repeat=false) {
    if (!this.has(name)) return false;
    this.dodged=false;
    this.aiming=false;
    if (dash.has(name)) {
      this.dashUsed=true;
      // Gwendolyn winds up backwards. The native launch flag is approximated
      // by the first active attack box, which can differ from the loop point.
      if (this.hero==="gwen") {
        const frames=this.hooks.hitboxes?.[name]?.segs;
        this.launchTick=frames?.find(f=>f.boxes.some(b=>b.role==="hit"))?.start??7;
        this.dashVX=-35;
      }
    }
    if (this.hero==="gwen" && name.endsWith("DASH_ATTACK_END"))
      this.dashDrag=this.hooks.connected?.()?this.p.DASH_BREAK_GENRATE_HIT:this.p.DASH_BREAK_GENRATE_NOHIT;
    this.name=name;
    this.ticks=0;
    this.hooks.enter(name);
    const loop=repeat || sustained.has(name) || name==="GRAB_DRAIN" || this.rush && name==="CHARGE2" || (plunge.has(name) && this.player.anims[name].loopStart>=0);
    this.player.play(name,{loop,restart:true});
    return true;
  }
  castSkill(result) {
    if (!this.start(result.clip)) return false;
    this.cast=result;
    this.window=-1;
    return true;
  }
  stop() {
    this.releaseVictim(false);
    this.rush=null;
    this.cast=null;
    this.name="";
    this.hooks.exit();
    return false;
  }
  launch() {
    if (!this.has("DOUBLE_JUMP")) return;
    const a=this.player;
    a.play("DOUBLE_JUMP",{loop:false,restart:true});
    a.onEnd=()=>{
      if (this.s.name==="JUMP" && this.s.vy>0)
        a.play(this.has("DOUBLE_JUMP_2")?"DOUBLE_JUMP_2":"RISE");
    };
  }
  landing() {
    this.resetAir();
    if (!this.name || this.cast || this.rush) return;
    if (this.warping) {
      if (this.name==="WARP") this.leaveWarp();
      return;
    }
    if ((plunge.has(this.name) || this.name==="DOWN_ATTACK_START") && this.has("DOWN_ATTACK_END"))
      return this.start("DOWN_ATTACK_END");
    if (this.name.startsWith("GLIDE_ATTACK")) return this.start("GLIDE_ATTACK_END");
    this.stop();
  }
  // JUMP3_1 and JUMP3_3 end on their FMBS 0x2000 markers. The JUMP3_2
  // origin is the moving shadow, above the actor's ordinary foot origin.
  leaveWarp() {
    const {s,hooks:{warp}}=this;
    s.x+=s.facing*warp.exit[0];
    s.y-=warp.exit[1];
    s.vy=0;
    this.shadow=null;
    return this.start("WARP_END");
  }
  warpAction({jump,dir,up,down}) {
    const {s,hooks:{warp}}=this;
    this.ticks++;
    if (this.name==="WARP_START") {
      if (this.ticks<warp.start) return true;
      s.x+=s.facing*warp.enter[0];
      s.y-=warp.enter[1];
      if (this.hooks.learned(warp.upgrade.id)) this.shadow={vx:s.facing,vy:0};
      this.start("WARP");
    } else if (this.name==="WARP_END") {
      if (this.ticks<warp.end) return true;
      return this.stop();
    }
    const v=this.shadow,p=v?warp.upgrade:warp;
    if (!jump || this.ticks>=p.time) return this.leaveWarp();
    if (!v) {
      if (dir) s.facing=dir;
      s.x+=s.facing*p.x;
      s.vy=-p.y*60;
      return true;
    }
    const dy=Number(!!up)-Number(!!down);
    let speed=Math.hypot(v.vx,v.vy),angle=Math.atan2(v.vy,v.vx);
    if (dy || dir) {
      speed=Math.min(p.max,speed+p.accel);
      const d=Math.atan2(dy,dir)-angle,turn=p.deg*Math.PI/180;
      angle+=Math.max(-turn,Math.min(turn,Math.atan2(Math.sin(d),Math.cos(d))));
    } else speed=Math.max(p.min,speed-p.decel);
    v.vx=Math.cos(angle)*speed;
    v.vy=Math.sin(angle)*speed;
    if (dir*v.vx<0) v.vx=-v.vx;
    if (Math.abs(v.vx)>.001) s.facing=Math.sign(v.vx);
    s.x+=v.vx;
    s.vy=v.vy*60;
    return true;
  }
  chainAction({dir}) {
    const {p,s,ticks:t,chain}=this;
    if (this.name==="CHAIN_JUMP_2") {
      if (t>=p.CHAINMOVE_LOCKTIME && (this.heldAttack || this.heldAvoid)) return this.stop();
      return t>=duration(this.player.anim)?this.stop():true;
    }
    const elapsed=t-p.CHAINMOVE_START_TIMING;
    if ((elapsed>0 && this.heldJump===1) || (elapsed>=p.CHAINMOVE_END_TIMING && t>=chain.end)) {
      const factor=!dir?1:dir===s.facing?1.45:.5;
      s.airVX=s.facing*p.CHAINMOVE_END_SPD_X*factor;
      s.airCap=Math.max(Math.abs(s.airVX),p.JUMP_START_MINSPD_X);
      s.launched=true;
      s.vy=-p.CHAINMOVE_END_SPD_Y*60;
      return this.start("CHAIN_JUMP_2");
    }
    return true;
  }
  moveChain() {
    const {p,s,ticks:t}=this,elapsed=t-p.CHAINMOVE_START_TIMING;
    if (elapsed<=0) {
      s.vy=s.vy>0?s.vy*.9-42:s.vy*.1-30;
      s.x+=this.entryVX;
      this.entryVY=s.vy/60;
      return;
    }
    const [dx,dy]=this.chain.steps[t]??[0,0];
    const blend=Math.min(1,elapsed/p.CHAINMOVE_START_INTERPOLATION);
    s.x+=this.entryVX*(1-blend)+s.facing*dx*blend;
    s.vy=60*(this.entryVY*(1-blend)+dy*blend);
  }
  // The first hit of C_ABSORB can hand one live, flinching target to
  // C_ABSORB_A1. The boss and fixed objects stay in their regular AI.
  grab(enemy) {
    if (!this.hooks.rage || this.hooks.rage.active || this.name!=="CHARGE2" ||
        this.victim || enemy.boss || enemy.ignoreFlinch || !enemy.groundAt ||
        enemy.hp<2 || enemy.fixedFloor || enemy.state!=="HURT") return false;
    this.victim=enemy;
    enemy.held=true;
    return true;
  }
  releaseVictim(completed) {
    const e=this.victim;
    if (!e) return;
    this.victim=null;
    e.held=false;
    if (e.hp<=0) return;
    const g=this.hooks.rage.data.grab;
    e.kbv=this.s.facing*60*(completed?g.releaseX:this.p.CHARGEATK_HOLD_CANCEL_RELEASE_X);
    e.vy=-60*(completed?g.releaseY:this.p.CHARGEATK_HOLD_CANCEL_RELEASE_Y);
    e.hurtT=Math.max(e.hurtT,.3);
  }
  positionVictim() {
    const e=this.victim;
    if (!e?.held || !this.name.startsWith("GRAB_")) return;
    const pivot=this.hooks.grabPoint();
    if (!pivot) return;
    const box=e.hitbox();
    e.x+=pivot[0]-(box.x1+box.x2)/2;
    e.y+=pivot[1]-(box.y1+box.y2)/2;
    e.anim.group.position.set(e.x,e.originY,0);
  }
  grabAction(attack,down) {
    const {name,ticks:t,hooks:{rage}}=this;
    const g=rage.data.grab,clip=this.player.anim;
    const ended=t>=(clip.endFrame??duration(clip));
    if (name==="CHARGE2") {
      if (this.victim) return this.start("GRAB_START");
      return t<g.dash || this.start("GRAB_MISS");
    }
    if (name==="GRAB_START" && ended) return this.start("GRAB_DRAIN");
    if (name==="GRAB_DRAIN") {
      if (t>=g.time || !(this.victim?.hp>1)) return this.start("GRAB_END");
      if (attack && this.heldAttack===1) this.rapidUntil=t+g.interval;
      rage.absorb(t-1,t<=this.rapidUntil);
    }
    if (name==="GRAB_END" && ended) {
      this.releaseVictim(true);
      return this.start(down?"GRAB_RECOVER_C":"GRAB_RECOVER");
    }
    if (name==="GRAB_MISS" && ended) return this.start(down?"GRAB_MISS_END_C":"GRAB_MISS_END");
    if (/^GRAB_(RECOVER|MISS_END)/.test(name) && ended) return this.stop();
    return true;
  }
  rushAction({dir,up,down,jump,dodge}) {
    const {s,rush:v,ticks:t,hooks:{rage}}=this,d=rage.data.dash;
    if (this.name!=="CHARGE2") return t<(this.player.anim.endFrame??duration(this.player.anim)) || this.stop();
    if (t>=d.time || (t>12 && (dodge || jump))) {
      s.vy=0;
      return this.start(s.grounded?"B_CHARGE2_END_B":"B_CHARGE2_END_A");
    }
    const dy=Number(!!up)-Number(!!down);
    if (dir || dy) {
      const delta=Math.atan2(dy,dir)-v.angle,turn=d.turn*Math.PI/180;
      v.angle+=Math.max(-turn,Math.min(turn,Math.atan2(Math.sin(delta),Math.cos(delta))));
    }
    if (Math.abs(Math.cos(v.angle))>.001) s.facing=Math.sign(Math.cos(v.angle));
    return true;
  }
  releaseCharge() {
    const p=this.p,n=this.ticks;
    if (n<(p.CHARGEATK_LV1TIME??p.CHARGEATK_LV2TIME)) return this.start("SLIDE");
    const large=n>=(p.CHARGEATK_LV2TIME??60);
    if (this.has("LOW_SHOT")) return this.start(n>=p.CHARGEATK_LV3TIME?"LOW_SHOT_L":"LOW_SHOT");
    const level=n>=p.CHARGEATK_LV3TIME && this.has("CHARGE3")?"3":large && this.has("CHARGE2")?"2":"";
    if (this.hooks.rage && level==="2") {
      const {rage}=this.hooks;
      if (rage.active) this.rush={angle:this.s.facing<0?Math.PI:0,speed:rage.data.dash.speed};
      else {this.grabVX=rage.data.grab.speed;this.rapidUntil=0;}
    }
    return this.start("CHARGE"+level);
  }
  flightAction({dir,up,down,attack,dodge}) {
    if (dir) this.s.facing=dir;
    const name=this.name,fast=name.startsWith("FLY_DASH") && name!=="FLY_DASH_END";
    if (name==="FLIGHT" && this.ticks<this.player.anim.frames) return true;
    if (dodge || dir && this.heldAttack>=15) {
      if (!fast) return this.start("FLY_DASH_START");
      if (name==="FLY_DASH_START" && this.ticks>=this.player.anim.frames) this.start("FLY_DASH");
      return true;
    }
    if (fast) return this.start("FLY_DASH_END");
    if (attack && (!dir || this.heldAttack===1)) return this.start(up?"FLY_ATTACK_UP":down?"FLY_ATTACK_DOWN":"FLY_ATTACK");
    if (name==="FLY_DASH_END" && this.ticks<this.player.anim.frames) return true;
    const to=up?"FLY_UP":down?"FLY_DOWN":dir?"FLY_MOVE":"FLY_IDLE";
    return name===to || this.start(to);
  }
  action(input) {
    const {attack,jump,dodge,down,up,dir}=input;
    const s=this.s,p=this.p;
    this.shortSwing=false;
    const fresh=input.fresh;
    if (!attack || fresh?.attack) this.dashUsed=false;
    this.heldAvoid=dodge?(fresh?.dodge?1:this.heldAvoid+1):0;
    this.heldAttack=attack?(fresh?.attack?1:this.heldAttack+1):0;
    this.heldJump=jump?(fresh?.jump?1:this.heldJump+1):0;
    if (s.grounded) this.resetAir();
    if (s.ko || s.name==="HURT" || s.clearing) {this.reset();return false;}
    if (this.items?.active) return true;
    if (this.warping) return this.warpAction(input);
    if (this.rush) {this.ticks++;return this.rushAction(input);}
    if (this.hooks.rage && (this.name==="CHARGE2" || this.name.startsWith("GRAB_"))) {
      this.ticks++;return this.grabAction(attack,down);
    }
    if (this.name==="CHAIN_JUMP" || this.name==="CHAIN_JUMP_2") {
      this.ticks++;
      return this.chainAction(input);
    }
    if (this.cast || this.name==="PLANT" || this.name==="DUMP_B") {
      this.ticks++;
      if (this.ticks>=this.player.anim.frames) return this.stop();
      return true;
    }
    if (this.has("VACUUM")) {
      const name=this.name;
      if (["VACUUM","VACUUM_END","RELEASE","RELEASE_END","V_IDLE","R_IDLE"].includes(name)) {
        const release=name[0]==="R",end=name.endsWith("_END");
        if (release && input.absorb) return this.start("VACUUM");
        if (!release && input.emit) {this.releaseTicks=0;return this.start("RELEASE");}
        const held=release?input.emit:input.absorb;
        const complete=++this.ticks>=(this.player.anim.endFrame??duration(this.player.anim));
        if (end) return complete?this.stop():true;
        if (release && held) this.hooks.emit(++this.releaseTicks);
        if (name.endsWith("IDLE") || complete) {
          if (!held) return this.start(release?"RELEASE_END":"VACUUM_END");
          if (!name.endsWith("IDLE")) return this.start(release?"R_IDLE":"V_IDLE");
        }
        return true;
      }
      if (!name && s.grounded && !attack && !dodge && !jump && !s.name.startsWith("ATTACK")) {
        if (input.absorb) return this.start("VACUUM");
        if (input.emit) {this.releaseTicks=0;return this.start("RELEASE");}
      }
    }
    if (!this.has("DODGE")) return false;
    if (this.flying) {
      // FLIGHT_LIMIT is present in the registry, but no countdown is
      // established. The exit of Area58_18 is 3200 px above the last foothold.
      if (this.heldJump===1) {
        this.exhausted=true;
        this.stop();
        return true;
      }
    } else if (this.heldAvoid===1 && (!avoid.has(this.name) || this.ticks>=p.AVOID_CANCEL_TIMING)
        && (s.grounded || !this.airDodge)) {
      this.airDodge=!s.grounded;
      if (!s.grounded) s.vy=p.AVOID_AIR_SPD_Y*60;
      return this.start(s.grounded?"DODGE":"AIR_DODGE");
    }
    if (this.name) {
      this.ticks++;
      const name=this.name;
      if (name==="CHARGE_START") return attack && down || this.releaseCharge();
      if (flight.has(name)) return this.flightAction(input);
      if (float.has(name)) {
        if (this.heldJump===1 || down || ++this.airTime>=(p.GLIDE_LIMIT_TIME??600)) {
          this.exhausted=true;
          if (name==="SPIN") return this.start("SPIN_END");
          if (this.has("GLIDE_END")) return this.start("GLIDE_END");
          this.stop();
          return true;
        }
        if (name==="SPIN") return attack || this.start("SPIN_END");
        if (attack && this.has("GLIDE_ATTACK_START")) return this.start("GLIDE_ATTACK_START");
        if (dir && this.heldAttack>=15 && this.has("SPIN")) return this.start("SPIN");
        if (name==="GLIDE_START" && this.ticks>=duration(this.player.anim)) this.start("GLIDE");
        return true;
      }
      if (plunge.has(name)) return true;
      const end=this.hero==="gwen" && dash.has(name)
        ? this.launchTick+Math.trunc(p.DASH_TIME)
        : dash.has(name)?this.player.anim.frames:duration(this.player.anim);
      if (this.ticks<end) return true;
      if (name==="DOWN_ATTACK_START") return this.start("DOWN_ATTACK");
      if (name==="GLIDE_ATTACK_START") return this.start("GLIDE_ATTACK");
      if (name==="GLIDE_ATTACK") return this.start("GLIDE_ATTACK_RECOVER");
      if (name==="DASH_ATTACK" && attack && dir && this.has("DASH_ATTACK2")) return this.start("DASH_ATTACK2");
      if (name==="DASH_ATTACK2" && attack && dir && this.has("DASH_ATTACK3")) return this.start("DASH_ATTACK3");
      if ((dash.has(name) || name==="CHARGE2") && this.has(name+"_END")) return this.start(name+"_END");
      if (name.startsWith("FLY_") && !s.grounded) return this.start("FLY_IDLE");
      return this.stop();
    }
    // 81329d3c..9eae reads attack duration and both axes separately.
    // Pressing the two keys in a different order must not miss the dash.
    const move=s.grounded?"DASH_ATTACK":this.has("SPIN")?"SPIN":"AIR_DASH_ATTACK";
    const horizontal=dir && !up && !down && this.has(move);
    if (!this.dashUsed && horizontal && this.heldAttack>=WINDOWS.dashStart && !input.tapped &&
        (this.aiming || s.name==="ATTACK" || this.heldAttack===WINDOWS.dashStart && !s.name.startsWith("ATTACK"))) {
      s.facing=dir;
      this.dashUsed=true;
      return this.start(move);
    }
    if (s.name.startsWith("ATTACK") && !(input.canCancel && fresh?.attack && (down || up))) return false;
    // A short directional press is still one ordinary strike. While the
    // button is undecided, movement continues and no phantom hit is emitted.
    if (this.aiming) {
      this.aiming=!!(attack && horizontal && !fresh?.attack);
      this.shortSwing=!attack && !jump;
    } else if (horizontal && this.heldAttack===1 && !input.tapped && !jump) {
      this.aiming=true;
    }
    if (attack && dir) s.facing=dir;
    const airCommand=jump && (this.heldJump>=30 || (!s.jumpHeld && s.secondJump));
    if (!s.grounded && airCommand && !this.chained && this.chain) {
      this.chained=true;
      this.entryVX=s.launched?s.airVX:dir*(s.airSpeed||0)/60;
      return this.start("CHAIN_JUMP");
    }
    if (s.grounded && down && attack) return this.start("CHARGE_START");
    if (attack && up && this.has("UP_ATTACK")) return this.start(s.grounded?"UP_ATTACK":"AIR_UP_ATTACK");
    if (attack && down && !s.grounded && this.has("DOWN_ATTACK"))
      return this.start(this.has("DOWN_ATTACK_START")?"DOWN_ATTACK_START":"DOWN_ATTACK");
    if (!s.grounded && this.heldJump>=14 && !this.exhausted) {
      if (this.hooks.warp && this.heldJump>=this.hooks.warp.hold && this.has("WARP_START")) {
        this.exhausted=true;
        s.vy=s.airVX=0;
        return this.start("WARP_START");
      }
      if (this.has("FLIGHT") && airCommand) return this.start("FLIGHT");
      if (down && this.has("DOWN_THRUST")) return this.start("DOWN_THRUST");
      if (this.has("GLIDE")) return this.start(this.has("GLIDE_START")?"GLIDE_START":"GLIDE");
    }
    return false;
  }
  move(dt,dir,up,down) {
    const s=this.s,n=this.name,p=this.p,t=this.ticks;
    if (!n) return;
    if (this.rush) {
      const v=this.rush,d=this.hooks.rage.data.dash,active=n==="CHARGE2";
      s.x+=Math.cos(v.angle)*v.speed;
      if (active) {
        s.vy=Math.sin(v.angle)*v.speed*60;
        if (s.vy>1) s.grounded=false;
        v.speed=approach(v.speed,d.stay,d.friction);
      } else v.speed*=d.endFriction;
    } else if (this.hooks.rage && (n==="CHARGE2" || n.startsWith("GRAB_"))) {
      const g=this.hooks.rage.data.grab;
      s.x+=s.facing*this.grabVX;
      this.grabVX=Math.max(0,this.grabVX-(n==="CHARGE2"?g.decel:n==="GRAB_MISS"?g.missDecel:g.hitDecel));
    } else if (this.cast) {
      const p=this.cast.power,m=p.motion||{},age=t-(m.start??0);
      let vx=0;
      if (t===1 && m.jumpVy) {
        s.grounded=false;
        s.vy=-m.jumpVy*60;
      }
      if (age>=0 && age<(m.duration??1)) {
        vx=(m.vx||0)*Math.pow(m.dampingX??1+(m.friction||0),age);
        if (m.vy && (!s.grounded || age===0)) {
          s.grounded=false;
          s.vy=-(m.vy+(m.gravity||0)*age)*60*Math.pow(m.dampingY??1,age);
        }
        if (m.shotInterval && age>0 && age%m.shotInterval===0) this.hooks.volley(p.rapid);
      } else if (age>=m.duration && m.endDampingX) vx=m.vx*Math.pow(m.endDampingX,age-m.duration+1);
      if (t>=m.finishStart) vx=m.finishVx*Math.pow(m.finishDampingX??1,t-m.finishStart);
      s.x+=s.facing*vx*dt*60;
      const shot=p.projectile;
      if (shot && t>=shot.release && (t-shot.release)%shot.interval===0) {
        const index=(t-shot.release)/shot.interval;
        const count=this.cast.row.params[0]||shot.count;
        if (index<count) this.hooks.shoot(shot,index,count);
      }
      const active=p.windows?.[n]?.findIndex(([a,b])=>t+1>=a && t+1<b);
      if (active>=0 && this.window!==active) {this.window=active;this.hooks.newHit();}
    } else if (avoid.has(n)) {
      // 81330be2..c2c sets facing opposite the dodge direction. Ground
      // friction is an absolute decrement (81330cba → 812c7a12).
      if (n==="DODGE" && t===0 && dir) s.facing=-dir;
      const speed=n==="DODGE"?p.AVOID_LAND_SPD-t*p.AVOID_LAND_FLC:
        p.AVOID_AIR_SPD_X*Math.pow(1-p.AVOID_LAND_FLC,t);
      s.x-=s.facing*Math.max(0,speed)*60*dt;
    } else if (n==="SLIDE") {
      const speed=p.SLIDING_SPD??p.SLIDING_FIRST_SPD??20, drag=p.SLIDING_FLC??p.SLIDING_FRINCTION??.08;
      s.x+=s.facing*speed*Math.pow(1-drag,t)*60*dt;
    } else if (this.hero==="gwen" && (dash.has(n) || n.endsWith("DASH_ATTACK_END"))) {
      // 812ff61a..668, 812ff91a..93c and 812ffc70..cd4. Units/tick.
      if (dash.has(n)) {
        if (t===this.launchTick) this.dashVX=p.DASH_SPD;
        else this.dashVX*=t<this.launchTick ? 0.9 : p.DASH_GEN;
      } else this.dashVX*=this.dashDrag;
      s.x+=s.facing*this.dashVX*60*dt;
    } else if (dash.has(n)) {
      s.x+=s.facing*505*dt;
    } else if (this.flying) {
      const fast=n==="FLY_DASH" || n==="FLY_DASH_START";
      const mode=fast?"AIR_DASH_":"AIR_MOVE_";
      this.flyX=approach(this.flyX,(dir || (fast?s.facing:0))*p[mode+"SPD_MAX_X"]*this.hooks.multiplier("SPEE"),p[mode+"ACC_X"]);
      this.flyY=approach(this.flyY,(up?1:down?-1:0)*p[mode+"SPD_MAX_Y"]*this.hooks.multiplier("SPEE"),p[mode+"ACC_Y"]);
      s.vy=this.flyY*60;
      s.x+=this.flyX*60*dt;
    } else if (float.has(n) || n.startsWith("GLIDE_ATTACK")) {
      if (dir) s.facing=dir;
      if (!s.grounded) {
        const target=s.facing*(p.GLIDE_LIMITSPD_X_STAY??11)*this.hooks.multiplier("FAST");
        this.flyX=approach(this.flyX,target,p.GLIDE_ADDMOVE_X??.25);
        s.x+=this.flyX*60*dt;
        s.vy=n==="GLIDE_ATTACK"?-490:Math.max(up?95:-40,Math.min(120,s.vy));
      }
    } else if (plunge.has(n)) {
      s.vy=t<6?0:-632;
    } else if (n==="CHAIN_JUMP") this.moveChain();
    else if (n==="CHAIN_JUMP_2") s.x+=s.airVX*60*dt;
  }
}
