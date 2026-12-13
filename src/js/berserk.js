// Oswald, RE. All timers count 60 Hz simulation ticks. See docs/118.
const CHARGE="BERSERK_CHARGE", START="BERSERK_START", END="BERSERK_END";
const f=Math.fround;

export class Berserk {
  constructor(data,player,hitbox,{tutorial=false,rank=()=>0}={}) {
    this.data=data;
    this.player=player;
    this.hitbox=hitbox;
    this.rank=rank;
    this.tutorial=tutorial;
    this.max=data?.max??0;
    this.value=0;
    this.phase="";
    this.ticks=0;
    this.active=false;
    if (!data) return;

    // Combat has a single B_MOVE family. WALK is the story actor used by
    // the port for slow walking. Retain the speed choice in both forms.
    this.aliases={...data.aliases,WALK:"B_RUN",WALK_END:"B_RUN_END",CHARGE2:"B_CHARGE2"};
    this.baseAnims=player.anims;
    this.baseHits=hitbox.actions;
    this.altAnims={...this.baseAnims};
    this.altHits={...this.baseHits};
    for (const [name,alt] of Object.entries(this.aliases)) {
      if (!this.baseAnims[name]) continue;
      if (!this.baseAnims[alt] || !this.baseHits[alt] ||
          this.baseAnims[alt].object!==this.baseHits[alt].object)
        throw Error("Incomplete Oswald motion "+alt);
      this.altAnims[name]=this.baseAnims[alt];
      this.altHits[name]=this.baseHits[alt];
    }
  }

  get ratio(){return this.max?this.value/this.max:0;}
  get full(){return !!this.data && this.value>=this.max;}
  get flash(){return this.phase===START && this.rank(this.data.flash)>0;}
  get immune(){return this.active && this.rank(this.data.resist)>0;}
  clip(name){return this.active?this.aliases[name]??name:name;}

  // Use per-player lookup tables. Other actors may share the source rig.
  _switch(on) {
    if (this.active===on) return;
    this.active=on;
    this.player.anims=on?this.altAnims:this.baseAnims;
    this.hitbox.actions=on?this.altHits:this.baseHits;
  }
  reset() {
    const changed=this.active || this.phase;
    this._switch(false);
    this.phase="";
    this.ticks=this.value=0;
    if (changed) this.player.play("IDLE",{restart:true});
  }
  _add(amount) {
    if (!this.data || this.active || !Number.isFinite(amount) || amount<=0) return 0;
    const before=this.value;
    this.value=Math.min(this.max,f(before+f(amount)));
    return this.value-before;
  }
  hit() {
    if (!this.data) return 0;
    const lesson=typeof this.tutorial==="function"?this.tutorial():this.tutorial;
    return this._add(this.data.hit*(lesson?this.data.tutorial:1));
  }
  hurt(damage,maxHp) {
    return this.data && maxHp>0?this._add(f(Math.min(1,damage/maxHp))*this.data.hurt):0;
  }
  guard(){return this._add(this.data?.guard);}
  eclipse(){return this._add(this.data?.eclipse);}
  // Frame 0 is the first pulse of the drain phase, not the wind-up.
  absorb(frame,repeated=false) {
    const grab=this.data?.grab;
    if (!grab || frame<0 || frame>=grab.until || frame%(repeated?grab.rapid:grab.interval)) return 0;
    return this._add(f(this.max*f(grab.percent))*f(.01));
  }
  physics(base) {
    if (!this.active) return base;
    if (this.basePhysics!==base) {
      this.basePhysics=base;
      this.altPhysics={...base,...this.data.physics};
    }
    return this.altPhysics;
  }
  // The current combat estimate already assumes a normal-form attack.
  // Apply only the ratio of the two actual motion records to that estimate.
  damage(base,name=this.player?.animName,frame=this.player?.frame??0) {
    if (!this.active || !name) return base;
    const key=name.startsWith("B_")?name.slice(2):name;
    const {rates}=this.data;
    const normal=rates[key],alt=rates["B_"+key];
    if (!normal || !alt) return base;
    const power=rows=>rows[rows.length>1 && frame>=rows[1][0]?1:0][1];
    return f(base*power(alt)/power(normal));
  }
  incoming(base) {
    return this.active && this.rank(this.data.armor)>0?base*this.data.armorPercent/100:base;
  }
  recover(base) {
    return this.active && this.rank(this.data.recover)>0?base+Math.trunc(base*this.data.recoverPercent/100):base;
  }
  _begin(name) {
    this.phase=name;
    this.ticks=0;
    if (name===START || name===END) this._switch(name===START);
    this.player.onEnd=null;
    this.player.play(name||"IDLE",{loop:!name,restart:true});
    return name;
  }
  toggle() {
    if (!this.data || this.phase) return "";
    return this._begin(this.active?END:CHARGE);
  }
  step(canExit=true) {
    if (this.active) {
      const d=this.data,b=d.bonus[this.rank(d.extend)-1]??0;
      const rate=f(d.drain/f(1+f(b*f(.01))));
      this.value=Math.max(0,f(this.value-f(rate*f(1/60))));
      if (this.value===0 && !this.phase && canExit) return this._begin(END);
    }
    if (!this.phase) return "";
    this.ticks++;
    if (this.phase===CHARGE) {
      if (this.ticks>=this.data.charge) return this._begin(this.full?START:END);
    } else if (this.ticks>=(this.phase===START?this.data.start:this.data.end)) {
      return this._begin("");
    }
    return this.phase;
  }
}
