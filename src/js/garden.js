// Seeds belong to a room. Saved rows contain only game state. The actor,
// audio events and GPU resources are rebuilt from the local FMBS pack.
import {AnimPlayer} from "./anim-player.js";
import {hurtBoxes} from "./hitbox.js";
import {animal,hitAnimal} from "./garden-animals.js";
import {playCue} from "./sfx.js";

const overlaps=(a,b)=>a.x1<=b.x2 && a.x2>=b.x1 && a.y1<=b.y2 && a.y2>=b.y1;
const clip=(v,min,max)=>Math.max(min,Math.min(v,max));
const count=n=>Number.isSafeInteger(n) && n>=0?n:0;

// Reserve all the slots before starting PLANT, then check them again at
// the release frame. Cancelling a selection or getting hit costs nothing.
export function seedOrder(bag,slots,used) {
  const table=bag.source.pallet,seeds=bag.source.garden?.seeds;
  if (!table || !Array.isArray(slots) || !slots.length || slots.length>table.capacity ||
    used+slots.length>table.limit) return;
  const cost={},items=[];
  let need=0;
  for (const key of slots) {
    const item=bag.item(key);
    if (item?.kind!=="seed" || !seeds?.[item.id]) return;
    cost[key]=(cost[key]||0)+1;
    if (!(cost[key]<=bag.carried[key])) return;
    items.push(item.id);
    need+=seeds[item.id].need;
  }
  return {cost,items,need};
}

export class Garden {
  constructor(room,sheet,oeb,hero,lights,mode=1) {
    this.room=room;
    this.sheet=sheet;
    this.lights=lights;
    this.cfg=room.bag.source.garden;
    this.spoilFrames=this.cfg.spoilFrames[mode]??this.cfg.spoilFrames[1];
    this.release=this.cfg.heroes[hero];
    this.rows=room.bag.gardens[oeb]??=[];
    this.actors=new Map();
    this.oeb=oeb;
    this.dirty=false;
  }
  async restore() {
    const drops=[];
    for (const p of this.rows) {
      if (p.drop) {
        drops.push(this.room.placeDrop(p.drop,p.x,p.y,40));
        continue;
      }
      if (p.done || !this.cfg.objects[p.clip]) continue;
      const rule=this.cfg.rules[p.seed];
      if (!rule || ((p.phase==="idle" || p.phase==="grow") && !rule.motions[p.stage])) continue;
      this.show(p,p.clip,p.phase,count(p.time));
      if (p.seed===4 && [128,129,138].includes(p.clip)) this.apples(p);
    }
    await Promise.all(drops);
  }
  get size() {
    // Both commands consult the same list of field objects (classes 5
    // and 18). A chicken stops occupying its egg slot once it hatches.
    let total=this.room.drops.filter(m=>m.drop.count>0).length;
    if (this.room.plant && !this.room.plant.obj.opened) total++;
    for (const p of this.actors.keys()) {
      if (p.done || p.wild || p.lamb) continue;
      if (!p.chick || p.phase==="egg" || p.phase==="hatch") total++;
    }
    return total;
  }
  canDrop(item) {
    const {bag}=this.room;
    return !!item && item.kind!=="key" && bag.carried[item.slot]>bag.equipped.filter(it=>it===item.slot).length;
  }
  order(slots,discard=false) {
    const {bag}=this.room,item=bag.item(slots[0]);
    if (this.size>=this.cfg.params.fieldLimit || (discard && !this.canDrop(item))) return;
    if (slots.length===1 && (item?.id===212 || discard) && bag.carried[item.slot])
      return {cost:{[item.slot]:1},items:[item.id],need:0};
    return seedOrder(bag,slots,this.size);
  }
  position(x,y) {
    const {bounds,support}=this.room;
    const {spacing,edgeRange}=this.cfg.params;
    const min=bounds.x1+40,max=bounds.x2-40;
    const range=Math.max(0,Math.min(edgeRange,max-min));
    if (x<bounds.x1 || x>bounds.x2) {
      const inward=(this.random||Math.random)()*range;
      x=x<bounds.x1?min+inward:max-inward;
    }
    x=clip(x,min,max);
    const planted=[...this.actors.keys()].filter(p=>!p.lamb && !p.chick && !p.wild && !p.done);
    // Search to both sides, breaking equal distances to the right. The
    // 200-unit edge correction is not a limit on the number of plants.
    for (let i=0;i<=planted.length*2;i++) {
      const delta=(i%2?1:-1)*spacing*Math.ceil(i/2);
      const px=x+delta;
      if (px<min || px>max) continue;
      const py=support(px,y+Math.abs(delta)+40);
      if (!planted.some(p=>Math.hypot(px-p.x,py-p.y)<spacing)) return [px,py];
    }
    return [x,support(x,y+40)];
  }
  mark(discard) {
    return discard?this.release.dump:this.release;
  }
  hold(slot,state,frame,discard) {
    const action=this.mark(discard);
    const mark=discard?action:action.hold.find(m=>frame>=m.frame && frame<m.end);
    if (!mark) return;
    if (!this.hand) {
      const item=this.room.bag.item(slot), hand=this.hand={};
      this.room.spawn(item.dir,item.idle,state.x,state.y,460).then(obj=>{
        if (!obj) return;
        if (this.hand!==hand) return obj.actor.dispose();
        hand.actor=obj.actor;
        hand.actor.group.position.set(hand.x,hand.y,0);
      },err=>console.warn("seed",err));
    }
    const h=this.hand;
    h.x=state.x+state.facing*mark.x;
    h.y=state.y-mark.y;
    h.actor?.group.position.set(h.x,h.y,0);
  }
  releaseHand() {
    this.hand?.actor?.dispose();
    this.hand=null;
  }
  start(slots,state,discard=false) {
    const order=this.order(slots,discard);
    if (!order) return false;
    const {bag}=this.room;
    for (const [key,n] of Object.entries(order.cost)) {
      bag.carried[key]-=n;
      if (!bag.carried[key]) delete bag.carried[key];
    }
    bag.claim();
    for (const seed of order.items) {
      const tx=state.x+state.facing*this.mark(discard).x;
      if (discard) {
        const {grade,points}=bag.item(slots[0]);
        this.drop(state,seed,tx,grade,points);
        continue;
      }
      const [x,y]=this.position(tx,state.y);
      if (seed===212) {
        const egg={seed,chick:true,x,y,vx:0,vy:0,dir:-state.facing,feeds:0};
        this.rows.push(egg);
        this.show(egg,70,"egg");
        continue;
      }
      const p={x,y,seed,received:0,stage:0};
      this.rows.push(p);
      this.idle(p);
    }
    this.room.save();
    return true;
  }
  show(p,object,phase,time=0) {
    const name=this.cfg.objects[object];
    let a=this.actors.get(p);
    if (!a) {
      a=new AnimPlayer(this.sheet.data,this.sheet.textures,(p.lamb || p.chick)?360:325);
      a.group.position.set(p.x,p.y,0);
      a.soundTrack=(tag,lo,hi)=>{
        for (const note of this.cfg.sounds?.[tag]||[]) {
          const [frame,,cue,level,stop]=note;
          if (frame>lo && frame<=hi && !stop && cue) playCue(cue,.24*((level||100)/100));
        }
      };
      this.room.scene.add(a.group);
      this.actors.set(p,a);
    }
    const loop=phase==="idle" || phase==="fruit" || phase==="bloom" || phase==="walk" || phase==="egg" || phase==="rest";
    p.clip=object;p.phase=phase;p.time=time;
    const frames=a.anims[name].frames;
    a.play(name,{loop,restart:true,frame:loop?time%frames:Math.min(time,frames-1)});
    if (p.lamb || p.chick) a.setFlip(p.dir===1?1:-1);
  }
  idle(p) {
    const rule=this.cfg.rules[p.seed];
    const row=rule.motions[p.stage];
    if (row?.[0]!=null) this.show(p,row[0],"idle");
    else if (p.stage>0) {
      // A grape shares the first mango shoot and has no second idle.
      const prev=rule.motions[p.stage-1];
      const id=prev[1]??prev[0];
      this.show(p,id,"idle",this.sheet.data.anims[this.cfg.objects[id]].frames-1);
      this.actors.get(p).loop=false;
    }
  }
  target(x) {
    let best=null,nearest=Infinity;
    for (const p of this.actors.keys()) {
      if (p.wild || p.lamb || p.chick || p.done || p.received>=this.cfg.seeds[p.seed].need) continue;
      const d=Math.abs(x-p.x);
      if (d<nearest) {nearest=d;best=p;}
    }
    return best;
  }
  absorb(p) {
    p.received++;
    this.dirty=true;
  }
  finish(p) {
    this.actors.get(p)?.fruit?.forEach(f=>f?.dispose());
    this.actors.get(p)?.dispose();
    this.actors.delete(p);
    p.done=true;
    this.dirty=true;
  }
  drop(p,id,x,grade=0,points=0) {
    const {bounds,support}=this.room;
    x=clip(x,bounds.x1+40,bounds.x2-40);
    const y=support(x,p.y+40);
    const drop={id,count:1,grade};
    if (points) drop.points=points;
    this.rows.push({x,y,drop});
    this.room.placeDrop(drop,x,y);
    this.dirty=true;
  }
  wildRoses(room,level) {
    const spec=this.cfg.wildRose;
    for (const w of this.cfg.wild[this.oeb]||[]) {
      const unit=room.units[w.unitIndex];
      if (unit?.classId!==spec.classId || this.rows.some(p=>p.wild===w.unitIndex+1)) continue;
      const x=unit.x,y=this.room.support(x,-unit.y);
      const amount=this.lights.config.tables[spec.type].normal[clip(level,1,99)-1];
      const p={wild:w.unitIndex+1,x,y,seed:7,remaining:Math.trunc(amount*spec.rate/100)};
      this.rows.push(p);
      this.show(p,spec.idle,"bloom");
    }
  }
  bloom(p) {
    const {interval,radius,offsetY,end}=this.cfg.wildRose;
    if (p.time%interval) return;
    if (p.wild && !p.active) {
      p.active=[...this.actors.keys()].some(t=>!t.wild && !t.lamb && !t.chick && t.received<this.cfg.seeds[t.seed].need &&
        Math.hypot(t.x-p.x,t.y-p.y)<radius);
      if (!p.active) return;
    }
    if (this.lights.lights.length>=this.lights.config.pool) return;
    this.lights.scatter(p.x,p.y-offsetY,1,p.wild?"wildRose":"rose");
    if (--p.remaining<=0) this.show(p,end,"end");
    this.dirty=true;
  }
  mature(p) {
    const r=this.cfg.rules[p.seed];
    if (p.seed===5) return this.finish(p);
    if (p.seed===7) {
      p.remaining=this.cfg.seeds[7].emit;
      return this.show(p,r.mature,"bloom");
    }
    this.show(p,r.mature,"fruit");
    if (p.seed===4) this.apples(p);
    this.dirty=true;
  }
  // Each apple has a separate animation on a vertex of the parent tree.
  apples(p) {
    const a=this.actors.get(p);
    const segment=this.sheet.hitbox.actions[a.animName].segs[a.segIndex];
    const poly=segment.boxes.find(b=>b.flags===16)?.poly;
    if (!poly) return;
    a.fruit??=[];
    for (const [i,v] of [0,3].entries()) {
      if (((p.picked||0)&(1<<i)) || (i===1 && p.clip===128)) continue;
      const x=p.x+poly[v][0],y=p.y-poly[v][1];
      let child=a.fruit[i];
      if (!child) {
        child=new AnimPlayer(this.sheet.data,this.sheet.textures,335);
        this.room.scene.add(child.group);
        a.fruit[i]=child;
      }
      const id=p.clip===138 && p.time>=this.cfg.params.NAPPLE_DRY_TIMING?136:
        p.clip===129 && i===1 && p.time===0?131:134;
      if (child.animName!==this.cfg.objects[id]) {
        const clip=this.sheet.data.anims[this.cfg.objects[id]];
        const t=Math.max(0,p.time-(id===136?this.cfg.params.NAPPLE_DRY_TIMING:0));
        const frame=t<clip.frames?t:clip.loopStart+(t-clip.loopStart)%(clip.frames-clip.loopStart);
        child.play(this.cfg.objects[id],{frame});
      }
      child.group.position.set(x,y,0);
      child.update(1);
    }
  }
  lamb(p,mark,dir) {
    const sheep={seed:p.seed,lamb:true,dir,x:p.x+mark.x,y:p.y-mark.y,vx:0,vy:0};
    this.rows.push(sheep);
    this.show(sheep,153,"fall");
    this.dirty=true;
  }
  boxes(a,box) {
    return this.fruitBoxes(a).filter(b=>overlaps(b,box));
  }
  fruitBoxes(a) {
    const {x,y}=a.group.position;
    return hurtBoxes(this.sheet.hitbox,a.animName,a.segIndex,a.anim.segs[a.segIndex],x,y,Math.sign(a.flipGroup.scale.x));
  }
  overripe(p,a) {
    if (p.seed===4) {
      this.show(p,138,"dry");
    } else {
      const id=this.cfg.seeds[p.seed].extra.rottenItem;
      for (const b of this.fruitBoxes(a)) this.drop(p,id,(b.x1+b.x2)/2);
      this.show(p,p.clip===194?195:p.clip===197?198:this.cfg.rules[p.seed].finish,"end");
    }
    this.dirty=true;
  }
  hit(box) {
    let hit=false;
    for (const [p,a] of this.actors) {
      if (p.done || p.phase==="end") continue;
      if (p.lamb || p.chick) {
        if (this.boxes(a,box).length && hitAnimal(this,p,a)) hit=true;
      } else if (p.phase==="fruit" || p.clip===128) {
        const r=this.cfg.rules[p.seed];
        if (p.seed===4) {
          for (const [index,fruit] of (a.fruit||[]).entries()) {
            if (!fruit || !this.boxes(fruit,box).length) continue;
            this.drop(p,r.item,fruit.group.position.x);
            fruit.dispose();
            a.fruit[index]=null;
            p.picked=(p.picked||0)|(1<<index);
            hit=true;
          }
          if (p.picked===3) this.show(p,130,"end");
        } else {
          const list=this.boxes(a,box);
          if (!list.length) continue;
          for (const b of list) this.drop(p,r.item,(b.x1+b.x2)/2);
          if (p.seed===1 && p.clip===191 && list.length===1) {
            const left=list[0].x1<p.x;
            this.show(p,left?193:196,"partial");
          } else this.show(p,p.clip===194?195:p.clip===197?198:r.finish,"end");
          hit=true;
        }
      }
    }
    if (hit) this.save();
    return hit;
  }
  save() {
    this.dirty=false;
    this.room.save();
  }
  step() {
    for (const [p,a] of this.actors) {
      a.update(1);
      p.time++;
      const end=p.time>=(a.anim.endFrame||a.anim.frames);
      if (p.phase==="end") {
        if (end) this.finish(p);
        continue;
      }
      if (p.lamb || p.chick) {animal(this,p,a);continue;}
      if (p.phase==="bloom") {this.bloom(p);continue;}
      if (p.phase==="partial") {
        if (end) this.show(p,p.clip===193?194:197,"fruit");
        continue;
      }
      if (p.phase==="dry") {
        this.apples(p);
        if (p.time===this.cfg.params.NAPPLE_DROP_TIMING) {
          for (const fruit of a.fruit||[]) if (fruit) {
            this.drop(p,19,fruit.group.position.x);
            fruit.dispose();
          }
          a.fruit=[];
          p.picked=3;
        }
        if (end) this.finish(p);
        continue;
      }
      if (p.phase==="fruit") {
        if (p.seed===4) this.apples(p);
        if (p.seed<=4 && p.time>=this.spoilFrames+(p.seed===4?1:0)) this.overripe(p,a);
        continue;
      }
      const rule=this.cfg.rules[p.seed],stages=rule.stages;
      if (p.phase==="grow") {
        if (p.clip===128) this.apples(p);
        if (p.seed===5) {
          const marks=this.cfg.seeds[5].extra.spawns;
          marks.forEach((m,i)=>{
            if (a.animName===m.action && p.time===m.frame) this.lamb(p,m,i?1:-1);
          });
        }
        if (!end) continue;
        p.stage++;
        if (p.stage>=stages.length || !rule.motions[p.stage][1]) this.mature(p);
        else this.idle(p);
      } else {
        const threshold=stages.slice(0,p.stage+1).reduce((a,b)=>a+b,0);
        if (p.received<threshold || (p.seed===7 && p.time<this.cfg.params.roseWait)) continue;
        if (p.clip===127) {
          p.wait=count(p.wait)+1;
          if (p.wait<=this.cfg.params.appleWait) continue;
        }
        this.show(p,rule.motions[p.stage][1],"grow");
      }
    }
    if (this.dirty) {
      // Pickups and short-lived tree actors have already been removed from
      // the save. Keep long sessions from accumulating inactive harvests.
      if (this.rows.length>64) {
        const live=this.rows.filter(p=>p.drop?p.drop.count>0:p.wild || !p.done);
        this.rows=this.room.bag.gardens[this.oeb]=live;
      }
      this.save();
    }
  }
  dispose() {
    this.releaseHand();
    for (const a of this.actors.values()) {
      a.fruit?.forEach(f=>f?.dispose());
      a.dispose();
    }
    this.actors.clear();
  }
}
