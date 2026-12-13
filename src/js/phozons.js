// See docs/67. Only newly dropped lights grant HP and PP. Emitted ones
// still return to the pool and restart the POW boost when reabsorbed.
import {AnimPlayer} from "./anim-player.js";

export function dropCount(config,stats) {
  const spec=config.byClass[stats.classKey];
  if (!spec) return 0;
  const amount=config.tables[spec.type]?.normal[stats.level-1]||0;
  return Math.trunc(Math.fround(amount*Math.fround(spec.rate*Math.fround(.01))));
}

export class Phozons {
  constructor(sheet,config,scene,powers,collect) {
    this.sheet=sheet;
    this.config=config;
    this.scene=scene;
    this.powers=powers;
    this.collect=collect;
    this.lights=[];
    this.fx=[];
  }
  actor(clip,x,y) {
    const a=new AnimPlayer(this.sheet.data,this.sheet.textures,515);
    a.group.position.set(x,y,0);
    a.play(clip,{loop:clip==="IDLE"});
    this.scene.add(a.group);
    return a;
  }
  burst(x,y) {
    const actor=this.actor("PHOZON_EFFECT_"+(1+Math.floor(Math.random()*4)),x,y);
    actor.onEnd=()=>{actor.dispose();this.fx.splice(this.fx.indexOf(actor),1);};
    this.fx.push(actor);
  }
  spawn(x,y,vx,vy,source) {
    const {ramp,dropWait,emitWait,lifetime}=this.config;
    this.lights.push({actor:this.actor("IDLE",x,y),vx,vy,source,
      t:ramp,wait:source==null?emitWait:dropWait,life:lifetime});
  }
  drop(e) {
    const c=this.config,x=e.x,y=e.y+85;
    const n=Math.min(c.pool-this.lights.length,dropCount(c,e.stats)-(this.powers.claimed[e.ordinal]||0));
    this.scatter(x,y,n,e.ordinal);
  }
  scatter(x,y,n,source) {
    const c=this.config;
    for (let i=0;i<n && this.lights.length<c.pool;i++) {
      this.burst(x,y);
      this.spawn(x,y,c.dropX+Math.floor(Math.random()*8),-c.dropY,source);
    }
  }
  emit(x,y,dir,points) {
    const gem=points?.[Math.floor(Math.random()*points.length)]?.[0];
    x+=dir*(gem?.[0]??48);
    y-=gem?.[1]??-95;
    const c=this.config;
    if (this.lights.length>=c.pool || this.powers.phozons<=0) return;
    const a=Math.random()*Math.PI/2;
    this.powers.phozons--;
    this.burst(x,y);
    this.spawn(x,y,c.emitSpeed*Math.cos(a)*dir,c.emitSpeed*Math.sin(a),null);
  }
  step(x,y,active,dir,points,garden) {
    const c=this.config;
    for (let i=this.fx.length-1;i>=0;i--) this.fx[i].update(1);
    for (let i=this.lights.length-1;i>=0;i--) {
      const l=this.lights[i],pos=l.actor.group.position;
      let dx=x-pos.x,dy=y-pos.y;
      // Re-evaluate after each collection so surplus lights never get
      // consumed by a plant which just reached its final threshold.
      const plant=(!active || l.source==="wildRose") && garden?.target(pos.x,pos.y);
      if (plant) {
        dx=plant.x-pos.x;
        dy=plant.y-pos.y;
      } else if (points?.length) {
        const ox=dx,oy=dy;
        dx+=dir*points[0][0][0];dy-=points[0][0][1];
        let best=100000;
        for (const gem of points) for (let j=1;j<gem.length;j++) {
          const tx=ox+dir*gem[j][0],ty=oy-gem[j][1],sq=tx*tx+ty*ty;
          if (sq<best) {best=sq;dx=tx;dy=ty;}
        }
      } else dy+=90;
      const d=Math.hypot(dx,dy);
      if (--l.life<=0 || (l.wait<=0 && d<c.collectDistance)) {
        if (l.life>0) {
          if (plant) garden.absorb(plant);
          this.collect(l.source,!!plant);
        }
        l.actor.dispose();
        this.lights.splice(i,1);
        continue;
      }
      if (l.wait>0) l.wait--;
      else {
        let scale=Math.max(.05,Math.min(.99,Math.max(.1,1-d/300))**2);
        if (l.t>0) {
          if (!active && !plant) scale*=(1-l.t/c.ramp)**2;
          l.t--;
        }
        const speed=Math.hypot(l.vx,l.vy)+(l.t>0?c.accel:c.fastAccel);
        l.vx+=(dx*speed/d-l.vx)*scale;
        l.vy+=(dy*speed/d-l.vy)*scale;
        const f=Math.min(1,Math.min(d,c.maxSpeed)/(Math.hypot(l.vx,l.vy)||1));
        l.vx*=f;
        l.vy*=f;
      }
      pos.x+=l.vx;
      pos.y+=l.vy;
    }
  }
  clear() {
    for (const l of this.lights) l.actor.dispose();
    for (const a of this.fx) a.dispose();
    this.fx.length=this.lights.length=0;
  }
}
