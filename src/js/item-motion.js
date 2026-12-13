import {playCue} from "./sfx.js";

// The ITEM table supplies the wait. It is independent of pose loops and
// of the actor's bite marker. The inventory is only changed at commit.
export class ItemMotion {
  constructor(pack,techniques,commit,origin,release) {
    this.pack=pack;
    this.tech=techniques;
    this.commit=commit;
    this.origin=origin;
    this.release=release;
    this.clear();
  }
  get active() {return !!this.clip;}
  get locked() {return this.active && !this.crouching && !this.ending;}
  clear() {
    this.dropHand();
    this.clip="";
    this.queue=this.room=this.item=this.bottle=null;
    this.down=this.picked=false;
    this.crouching=this.ending=this.applied=false;
    this.time=0;
  }
  stop() {
    const owns=this.clip && this.tech.name===this.clip;
    this.clear();
    if (owns) this.tech.stop();
  }
  play(clip,loop=false) {
    this.clip=clip;
    this.time=0;
    this.tech.start(clip,loop);
    this.mark=this.pack.marks[this.tech.hooks.rage?.clip(clip)??clip];
  }
  crouch() {
    this.down=this.crouching=true;
    this.play("CROUCH");
  }
  // An input during recovery can start another action. A mere release
  // of Down still plays the exit pose instead of snapping to idle.
  input(down,dir,other) {
    if (!this.active) return;
    if (this.tech.s.name!==this.clip) return this.clear();
    if (this.locked) return;
    if (other || (this.ending && down)) return this.stop();
    // Pressing a direction after crouching must still let the player
    // walk along a row of drops. A reversal first shows the turn.
    if (dir) {
      // Holding a direction while collecting a drop used to cut the
      // pickup and the crouching turn to a single displayed frame.
      if ((this.clip==="C_TURN" || this.clip==="CROUCH" && this.picked) &&
          this.time<(this.mark.cancel??this.mark.endFrame)) {
        this.down=down;
        return;
      }
      if (down && this.crouching && dir!==this.tech.s.facing && this.clip!=="C_TURN") {
        this.tech.s.facing=dir;
        this.play("C_TURN");
      } else this.stop();
      return;
    }
    if (!this.crouching) return;
    this.down=down;
    if (!down && this.clip!=="CROUCH" && this.clip!=="CROUCH_END") this.play("CROUCH_END");
    else if (down && this.clip==="CROUCH_END") this.play("CROUCH");
  }
  get ready() {
    const {s,name}=this.tech;
    return s.grounded && !name && !s.clearing && ["IDLE","WALK","RUN","GUARD"].includes(s.name);
  }
  // Modal time drives the hero alone. An attack or an airborne pose that
  // was paused by the ring must resume at its original animation frame.
  openRing() {
    if (!this.ready) return;
    const {player}=this.tech;
    player.onEnd=null;
    player.play("ITEM",{loop:true,restart:true});
    let remaining=this.pack.marks.ITEM.endFrame;
    return {
      frame(n) {
        if (remaining>0) {
          const dt=Math.min(n,remaining);
          player.update(dt);
          n-=dt;
          remaining-=dt;
          if (remaining<=0) player.play("I_IDLE",{loop:true});
        }
        if (n>0) player.update(n);
      },
      close:()=>{
        if (!this.ready || !["ITEM","I_IDLE"].includes(player.animName)) return;
        this.ending=true;
        this.play("ITEM_END");
      }
    };
  }
  model(item) {
    const dirs=this.pack.bottles[item.id]?.dirs;
    return dirs?.[item.grade]??dirs?.[0]??item.dir;
  }
  begin(room,items) {
    if (!this.ready)
      return "請先站穩再使用道具。";
    const left={...room.bag.carried};
    for (const item of items) {
      const row=this.pack.use[item.id];
      const mode=row?.mode;
      if (!item.effect || !row || !["EAT","DRINK","HOIST","THROW","DUMP"].includes(mode) || !(left[item.slot]>0))
        return "無法使用這個道具。";
      if ((mode==="THROW" || mode==="DUMP") && items.length>1)
        return "一次只能使用一瓶。";
      left[item.slot]--;
    }
    this.batch=items.length>1;
    this.queue=items.slice();
    this.room=room;
    this.next();
    return true;
  }
  next() {
    this.dropHand();
    const item=this.queue.shift();
    this.item=item;
    this.rule=this.pack.use[item.id];
    this.applied=false;
    const {mode,delay}=this.rule;
    this.bottle=this.pack.bottles?.[item.id];
    // 813344c2 switches to I2_IDLE for a queued meal. A single
    // serving keeps the hand raised from the item ring. Each new item
    // returns to state 123, separate from another bite of the same item.
    if (mode==="EAT") this.play(this.batch ? "I2_IDLE" : "I_IDLE",true);
    else if (mode==="HOIST") this.play("HOIST");
    else if (mode==="THROW" || mode==="DUMP") this.play(mode);
    else this.play("I2_IDLE",true);
    this.delay=delay;
    if (mode==="EAT") {
      for (const code of [15,20]) this.delay=Math.trunc(this.delay/(1+this.room.bag.bonus(code)/100));
      this.delay+=this.pack.marks.EAT_1.release;
    }
    const dir=this.model(item);
    // Thrown/dumped potions are the "mix" bottle rig; the shared bottle
    // pack only exists for the drinkable grades.
    this.prop=this.bottle?(mode==="DRINK"?"U1":"IDLE"):item.idle;
    const token=this.token={};
    this.room.spawn(dir,this.prop,0,0,465).then(obj=>{
      if (!obj) return;
      if (this.token!==token) return obj.actor.dispose();
      this.hand=obj.actor;
      // Late loads join the current phase without replaying the opening sound.
      this.hand.play(this.prop,{restart:true});
      this.hand.update(this.time);
      this.follow();
    },err=>console.warn("item pose",err));
  }
  changeProp(name) {
    if (!this.bottle) return;
    this.prop=name;
    this.hand?.play(name,{restart:true});
  }
  openingSound() {
    for (const [frame,,cue,level] of this.bottle?.sounds[this.prop]||[])
      if (frame===this.time) playCue(cue,.26*(level||100)/100);
  }
  dropHand() {
    this.token=this.prop=null;
    this.hand?.dispose();
    this.hand=null;
  }
  follow() {
    const {player,s}=this.tech;
    const p=this.mark.hold.find(m=>m.frame<=player.frame && player.frame<m.end);
    this.hand.group.visible=!!p;
    if (!p) return;
    this.hand.setFlip(s.facing);
    // The first and fourth hand vertices define the held object's local axis.
    this.hand.group.rotation.z=s.facing*(p.rot||0);
    this.hand.group.position.set(s.x+s.facing*p.x,this.origin()-p.y,0);
  }
  step() {
    if (!this.active) return;
    const {s,player}=this.tech;
    if (s.name!==this.clip || player.animName!==this.clip || this.tech.name!==this.clip) {
      this.clear();
      return;
    }
    this.time++;
    const end=this.time>=this.mark.endFrame;
    if (this.crouching) {
      if (this.clip==="C_IDLE" && this.time===300 && this.tech.has("C_IDLE_B")) this.play("C_IDLE_B",true);
      else if (end && this.clip==="CROUCH_END") this.stop();
      else if (end && ["CROUCH","C_TURN"].includes(this.clip))
        this.play(this.down?"C_IDLE":"CROUCH_END",this.down);
      return;
    }
    this.openingSound();
    this.hand?.update(1);
    if (this.ending) {
      if (end) return this.stop();
    } else if (this.clip==="I_IDLE" || this.clip==="I2_IDLE") {
      if (this.rule.mode==="EAT") {
        if (this.time>30) this.play("EAT_1",true);
      } else if (this.time>=this.bottle.openFrames) {
        this.play("DRINK_1",true);
        this.changeProp("U2");
      }
    } else if (this.clip==="HOIST") {
      if (end) {
        this.play("H_IDLE",true);
        this.changeProp("U1");
      }
    } else {
      const mode=this.rule.mode,delay=this.delay;
      const bite=mode==="EAT",therm=mode==="THROW"||mode==="DUMP";
      // THROW/DUMP commit at the recorded release frame (18/4 for Gwendolyn),
      // not at the ITEM wait. docs/128 marks.release.
      const gate=therm?this.mark.release:bite?this.mark.release:delay;
      if (!this.applied && this.time>=gate) {
        const ok=therm?this.release(this.item,mode):this.commit(this.item);
        if (!ok) return this.stop();
        this.applied=true;
        if (bite || mode==="HOIST" || therm) this.dropHand();
      }
      if (therm) {
        if (end) return this.stop();
      } else if (this.applied && this.time>=delay) {
        if (this.queue.length) return this.next();
        this.ending=true;
        this.play(mode+"_END");
        if (mode==="DRINK") this.changeProp("UX");
      }
    }
    if (this.hand) this.follow();
  }
  snapshot() {
    if (!this.active) return null;
    const hand=this.hand?.group;
    return {clip:this.clip,time:this.time,applied:this.applied,ending:this.ending,
      slot:this.queue?this.item.slot:null,remaining:this.queue?.length,
      prop:hand?.visible?this.prop:null,hand:hand?.visible?[hand.position.x,hand.position.y]:null};
  }
}
