// OTM uses the actor's source timeline, including nonzero loop starts.
// See docs/72. A cue is submitted only if its frame was actually reached.
import {playCue,warmCues,cancelSteps,stopCue} from "./sfx.js";
const strideClips=new Set(["WALK","RUN","TURN","WALK_END","RUN_START","RUN_END"]);

export function floorMaterial(motion,columns,x,y) {
  if (!columns || !motion || columns.length!==motion.floors.length) return 0;
  let score=Infinity,material=0;
  for (let i=0;i<columns.length;i++) {
    const [a,b,c,d]=motion.floors[i];
    if ((motion.floorTypes[i]&3)>1 || c-a<1 || Math.abs(b-d)>1.5*(c-a) || x<a-2 || x>c+2) continue;
    const u=Math.min(c,Math.max(x,a));
    const dy=Math.abs(y+b+(u-a)*(d-b)/(c-a));
    const distance=dy+Math.abs(u-x);
    if (dy<=2 && distance<score) {material=columns[i];score=distance;}
  }
  return material;
}

export class ActionAudio {
  constructor(table,hero,surfaces) {
    this.surfaces=surfaces;
    this.table=table;
    this.voices=table.voices && new Set(table.voices);
    this.hero=hero;
    this.material=0;
    this.ready=new Set();
    this.walkers=new Set();
    this.counts={};
  }
  enter(obj) {
    this.cancelSteps();
    this.motion=obj?.motion;
    this.columns=this.surfaces?.scenes[obj?.id?.toLowerCase()];
    this.material=0;
    for (const c of new Set(this.columns||[0])) {
      if (this.ready.has(c)) continue;
      this.ready.add(c);
      warmCues([0,1,2,3,10,11,15,16,25,26].map(id=>this.table.surfaces[id][c]));
    }
  }
  contact(x,y,grounded) {
    this.material=grounded ? floorMaterial(this.motion,this.columns,x,y) : 0;
  }
  name([,id,cue]) {
    return this.table.surfaces[id]?.[this.material]??cue;
  }
  warm(actor=this.hero) {
    const keys=actor==="maury"?["BELL_0_1","COME","TABLE_COME","KITCHEN_COME","CHAIR_1_COME"]:
      ["WALK","RUN_START","RUN","WALK_END","RUN_END","TURN","RUN_BRAKE","JUMP","LAND",
       "ATTACK","ATTACK2","ATTACK3","AIR_ATTACK","HURT","DODGE",
       "CROUCH","CROUCH_END","ITEM","ITEM_END","EAT_1","DRINK_1","HOIST","HOIST_END"];
    const clips=this.table.heroes[actor];
    if (actor==="mercedes") keys.push("CHARGE_START","LOW_SHOT_L","FLY_ATTACK","FLY_MOVE","FLY_DASH_START");
    if (actor==="gwen" || actor==="cornelius") keys.push("GLIDE_START","GLIDE");
    const names=keys.flatMap(k=>(clips[k]||[]).filter(row=>!row[4]).map(r=>this.name(r)));
    if (actor==="mercedes") for (const phases of Object.values(this.table.shots||{})) {
      for (const rows of Object.values(phases)) for (const row of rows) names.push(this.name(row));
    }
    warmCues(names);
  }
  // Effect.otm and the per-shot call of skill 45, independent of the
  // actor's OTM. Ordinary bolts have no separate muzzle or flight cue.
  shot(id,phase) {
    if (this.quiet || this.hero!=="mercedes") return;
    for (const row of this.table.shots?.[id]?.[phase]||[]) this.emit(row);
  }
  attach(a,actor=this.hero) {
    const clips=this.table.heroes[actor];
    // Several actors can share this audio sheet. Their clocks are independent.
    const channel={held:new Map()};
    a.soundTrack=(clip,lo,hi)=>{
      const moving=strideClips.has(clip);
      const key=actor===this.hero && this.rage?this.rage.clip(clip):clip;
      const events=clips[key];
      if (channel.key!==key) {
        if (channel.gait || !moving) cancelSteps(channel,moving);
        channel.key=key;
        channel.gait=clip==="WALK" || clip==="RUN";
        for (const [id,handle] of channel.held) {
          // 814710aa keeps a long cue only when the next object starts
          // it again at frame zero, e.g. FLY_DASH_START -> FLY_DASH.
          if (handle.loops && events?.some(r=>r[0]===0 && !r[4] && this.name(r)===handle.name))
            continue;
          stopCue(handle);
          channel.held.delete(id);
        }
        if (!moving && !channel.held.size) this.walkers.delete(channel);
      }
      if (!events || this.quiet) return;
      for (const row of events) {
        if (row[0]>hi) break;
        if (row[0]<=lo) continue;
        const id=row[1];
        const previous=channel.held.get(id);
        if (row[4]) {
          if (row[4]===1 && previous) {
            stopCue(previous);
            channel.held.delete(id);
          }
          continue;
        }
        if (moving && id<=3) {
          this.walkers.add(channel);
          this.emit(row,clip,channel);
          continue;
        }
        const name=this.name(row),loops=this.table.loops?.[name];
        if (loops && previous?.name===name) continue;
        let handle;
        if (loops || events.some(r=>r[1]===id && r[4]===1)) {
          if (previous) stopCue(previous);
          handle={name,loops};
          channel.held.set(id,handle);
          this.walkers.add(channel);
        }
        this.emit(row,clip,undefined,handle);
      }
    };
  }
  cancelSteps() {
    for (const channel of this.walkers) {
      cancelSteps(channel);
      for (const handle of channel.held.values()) stopCue(handle);
      channel.held.clear();
    }
    this.walkers.clear();
  }
  emit(row,clip,channel,handle) {
    const [,id,,level]=row;
    const foot=id<=3, name=this.name(row);
    const gain=(id>=103000 && id<=103003) ? .25 : foot ? .20 : .26;
    // Level 0 is the default in OTM. Preserve relative per-note trims.
    // Legacy slots can point to the same cue as a direct ACB id.
    // Retain the old heuristic only for pre-category local exports.
    const voice=this.voices?.has(name) ??
      (id<100000 && /^(GWENDLYN|POOKA01|MERCEDES|OSWALD|VELBET)_/.test(name));
    const immediate=foot || strideClips.has(clip) || clip==="RUN_BRAKE";
    playCue(name,gain*((level||100)/100),immediate,channel,voice,handle);
    const key=foot && clip==="WALK"?"step":foot && clip==="RUN"?"run":
      clip==="JUMP" || clip==="DOUBLE_JUMP"?"jump":clip==="LAND"?"land":null;
    if (key) this.counts[key]=(this.counts[key]||0)+1;
  }
  // Landing while immediately walking skips the LAND pose in the controller.
  land() {
    const key=this.rage?.clip("LAND")??"LAND";
    const sound=this.table.heroes[this.hero][key]?.find(r=>r[1]===15 || r[1]===16);
    if (sound) this.emit(sound,"LAND");
  }
}
