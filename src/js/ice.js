// Classes 234 and 325. Projectile positions use the same world space as heroY().
// Local archive angles are measured clockwise in a y-down space.
import {AnimPlayer} from "./anim-player.js";
import {boxesAt} from "./hitbox.js";
const rad=Math.PI/180;
const angleDiff=a=>Math.atan2(Math.sin(a),Math.cos(a));
// Rotate the active transformed FMBS rectangle around the emitter, including
// scale for the ground crawler and the four small homing bolts.
// B / 网页适配: flying records own their 60 Hz coordinates. Never read a
// temporary render transform to integrate, home, build hitboxes or sweep.
function shotBoxes(sheet,actor,pos,angle,scale=1) {
  const cos=Math.cos(angle),sin=Math.sin(angle);
  return boxesAt(sheet.hitbox,actor.animName,actor.segIndex,
    actor.anim.segs[actor.segIndex],"hit",0,0,1,scale).map(r=>{
    const cx=(r.x1+r.x2)/2,cy=(r.y1+r.y2)/2,w=(r.x2-r.x1)/2,h=(r.y2-r.y1)/2;
    const dx=Math.abs(cos)*w+Math.abs(sin)*h,dy=Math.abs(sin)*w+Math.abs(cos)*h;
    const x=pos.x+cos*cx-sin*cy,y=pos.y+sin*cx+cos*cy;
    return {x1:x-dx,x2:x+dx,y1:y-dy,y2:y+dy};
  });
}

export class SkillShots {
  constructor(sheet,scene,sound) {
    this.sound=sound;
    this.sheet=sheet;
    this.scene=scene;
    this.active=[];
  }
  flash(p,x,y,facing) {
    const angle=Math.atan2(-p.dy,facing*p.dx);
    const spawn=clip=>{
      const actor=new AnimPlayer(this.sheet.data,this.sheet.textures,530);
      this.scene.add(actor.group);
      actor.group.position.set(x,y,0);
      actor.group.rotation.z=angle;
      actor.play(clip,{loop:clip==="FLY"});
      return actor;
    };
    this.sound?.(325,"out");
    const muzzle={actor:spawn("OUT"),stationary:true};
    muzzle.actor.onEnd=()=>muzzle.finished=true;
    this.active.push(muzzle,{actor:spawn("FLY"),pos:{x,y},angle,age:0,speed:p.speed,p,source:x,suffix:""});
  }
  shoot(p,i,count,x,y,facing,enemies) {
    const a=-(p.angle+(i-(count-1)/2)*p.spread)*rad;
    const angle=facing===1?a:Math.PI-a;
    const candidates=enemies.filter(e=>e.hp>0 && e.waveIndex!==-1);
    const target=candidates[Math.floor(Math.random()*candidates.length)];
    const actor=new AnimPlayer(this.sheet.data,this.sheet.textures,530+i);
    this.scene.add(actor.group);
    const suffix=Math.random()<.5?"":"2";
    actor.play("OUT"+suffix,{loop:false});
    const pos={x:x+p.distance*Math.cos(angle),y:y+p.distance*Math.sin(angle)};
    actor.group.position.set(pos.x,pos.y,0);
    actor.group.rotation.z=angle;
    actor.onEnd=()=>actor.play("FLY"+suffix);
    this.active.push({actor,pos,suffix,target,angle,age:0,speed:p.speed??20,p,source:x});
  }
  update(strike) {
    for (let i=this.active.length-1;i>=0;i--) {
      const b=this.active[i],{actor,p,target,pos}=b;
      actor.update(1);
      if (b.finished) {
        actor.dispose();
        this.active.splice(i,1);
        continue;
      }
      if (b.hit || b.stationary) continue;
      b.age++;
      if (b.age<=p.delay) b.speed*=p.damping??.9;
      else if (p.upperTime) {
        if (target?.hp>0) {
          const body=target.hitbox();
          const wanted=Math.atan2((body.y1+body.y2)/2-pos.y,(body.x1+body.x2)/2-pos.x);
          b.angle+=Math.max(-p.turn*rad,Math.min(p.turn*rad,angleDiff(wanted-b.angle)));
        }
        b.speed=Math.min(p.speed??20,b.speed+(p.speed??20)/p.upperTime);
      }
      pos.x+=Math.cos(b.angle)*b.speed;
      pos.y+=Math.sin(b.angle)*b.speed;
      actor.group.position.set(pos.x,pos.y,0);
      actor.group.rotation.z=b.angle;
      for (const box of shotBoxes(this.sheet,actor,pos,b.angle)) {
        if (strike(box,b.source)) {b.hit=true;break;}
      }
      if (b.age>=(p.life??72) || b.hit) {
        b.hit=true;
        this.sound?.(325,"hit");
        actor.play("HIT"+b.suffix,{loop:false});
        actor.onEnd=()=>b.finished=true;
      }
    }
  }
  clear() {
    for (const {actor} of this.active) actor.dispose();
    this.active.length=0;
  }
}

// Classes 267, 272, 305 and 269 share RESD_Effect with class 325. Keep
// short-lived OUT and HIT objects separate from live projectiles, also
// during side-scrolling stages where the regular skill loop is suspended.
export class MercedesShots {
  constructor(sheet,scene,sound) {
    this.sheet=sheet;
    this.scene=scene;
    this.sound=sound;
    if (!sheet.data.arrows) throw Error("射擊資料缺失 · bake_powers.py");
    this.live=[];
    this.effects=[];
  }
  spawn(clip,x,y,angle,size,loop) {
    const actor=new AnimPlayer(this.sheet.data,this.sheet.textures,530);
    actor.group.position.set(x,y,0);
    actor.group.rotation.z=angle;
    actor.group.scale.setScalar(size);
    this.scene.add(actor.group);
    actor.play(clip,{loop});
    if (!loop) {
      actor.onEnd=()=>actor.finished=true;
      this.effects.push(actor);
    }
    return actor;
  }
  fire(id,source,x,y,facing,pitch,physics,enemies,rate) {
    const p=this.sheet.data.arrows[id];
    const homing=id===269,low=id===305;
    const size=low?physics.CHARGESHOT_CLAWLER_SCALE:homing?physics.CHARGESHOT_SCALE:1;
    const candidates=homing?enemies.filter(e=>e.hp>0 && e.targetable!==false):[];
    for (let i=0;i<(homing?physics.CHARGESHOT_NUM:1);i++) {
      const a=homing?-(physics.CHARGESHOT_ANG+i*physics.CHARGESHOT_ADDANG)*rad:pitch;
      const angle=facing===1?a:Math.PI-a;
      if (p.out) this.spawn(p.out,x,y,angle,size,false);
      const actor=this.spawn(p.fly,x,y,angle,size,true);
      this.live.push({actor,pos:{x,y},id,angle,source,p,size,rate,age:0,speed:p.speed,
        target:candidates.length?candidates[Math.floor(Math.random()*candidates.length)]:null,
        delay:physics.CHARGESHOT_MOVEWAIT,turn:physics.CHARGESHOT_HOMINGANGLIMIT*rad});
      this.sound?.(id,"out");
    }
  }
  update(strike,floor,scroll) {
    for (let i=this.effects.length-1;i>=0;i--) {
      const obj=this.effects[i];
      obj.group.position.x+=scroll;
      obj.update(1);
      if (obj.finished) {obj.dispose();this.effects.splice(i,1);}
    }
    for (let i=this.live.length-1;i>=0;i--) {
      const b=this.live[i],{actor,p,size,target,id,pos}=b;
      const prevX=pos.x+scroll,prevY=pos.y;
      if (target?.hp>0 && b.age>=b.delay) {
        const hb=target.hitbox();
        const aim=Math.atan2((hb.y1+hb.y2)/2-pos.y,(hb.x1+hb.x2)/2-pos.x);
        b.angle+=Math.max(-b.turn,Math.min(b.turn,angleDiff(aim-b.angle)));
      }
      pos.x=prevX+Math.cos(b.angle)*b.speed;
      pos.y+=Math.sin(b.angle)*b.speed;
      if (id===305) pos.y+=floor(pos.x)-floor(prevX);
      actor.group.position.set(pos.x,pos.y,0);
      actor.group.rotation.z=b.angle;
      actor.update(1);
      b.speed=Math.min(p.cap,b.speed+p.accel);
      b.age++;
      let contact=false;
      for (const box of shotBoxes(this.sheet,actor,pos,b.angle,size)) {
        // The projectile starts at the tip of the bow. Cover the gap between
        // the player and that tip once, then sweep one step at a time.
        const dx=(b.age===1 && id!==269?b.source:prevX)-pos.x,dy=prevY-pos.y;
        box.x1+=Math.min(0,dx);box.x2+=Math.max(0,dx);
        box.y1+=Math.min(0,dy);box.y2+=Math.max(0,dy);
        if (strike(box,b.source,null,b.rate)) {contact=true;break;}
      }
      if (contact || b.age>=p.life || pos.y<floor(pos.x)-10) {
        this.spawn(p.hit,pos.x,pos.y,b.angle,size,false);
        this.sound?.(id,"hit");
        actor.dispose();
        this.live.splice(i,1);
      }
    }
  }
  clear() {
    for (const b of this.live) b.actor.dispose();
    for (const a of this.effects) a.dispose();
    this.live.length=this.effects.length=0;
  }
}
