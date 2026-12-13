// The shooter rooms use an unwrapped camera coordinate. Only the backdrop
// tiles wrap. AppearCamR and each repeated spawn stay in world coordinates.
import {Enemy} from "./enemy.js";
import {AnimPlayer} from "./anim-player.js";
import {boxesAt} from "./hitbox.js";

const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const approach=(x,y,step)=>x+clamp(y-x,-step,step);
const overlaps=(a,b)=>a && b && a.x1<=b.x2 && a.x2>=b.x1 && a.y1<=b.y2 && a.y2>=b.y1;

export class FlightTimeline {
  constructor(book,stage) {
    this.stage=stage;
    this.cfg=book;
    this.half=book.camera.halfWidth/stage.zoom;
    this.camera=this.half;
    this.speed=book.params.SHOOTING_AUTO_MOVE_X;
    this.tick=this.index=this.ramp=0;
    this.pending=[];
    this.phase="in";
    this.emitted=0;
    this.events=0;
  }
  get right(){return this.camera+this.half;}
  next() {
    ++this.tick;
    const ready=[];
    if (this.tick<=this.cfg.camera.atWait) return ready;
    const {stage}=this;
    if (this.ramp>0) {
      this.speed+=this.inc;
      if (!--this.ramp) this.speed=this.goal;
    }
    this.camera+=this.speed;
    while (this.index<stage.order.length) {
      const u=stage.units[stage.order[this.index]];
      if (this.right<=u.at) break;
      ++this.index;
      if (u.name==="SCROLLSPD") {
        this.goal=u.param0;
        this.ramp=u.param1;
        if (!this.ramp) this.speed=this.goal;
        else this.inc=(this.goal-this.speed)/this.ramp;
      } else if (u.rig) {
        this.pending.push({u,at:this.tick+u.wait,copy:0});
      } else if (u.classId===95) {
        ready.push({unit:u,x:u.x,copy:0});
        this.events++;
      }
    }
    for (const row of this.pending) {
      if (row.at>this.tick) continue;
      row.origin??=this.camera;
      ready.push({unit:row.u,x:row.u.x+this.camera-row.origin,copy:row.copy});
      this.emitted++;
      row.copy++;
      row.at+=row.u.delay+1;
    }
    this.pending=this.pending.filter(r=>r.copy<r.u.count);
    return ready;
  }
  clear() {
    const {clear}=this.cfg,period=this.stage.bounds.x2;
    if (this.phase==="clear" || this.phase==="out") return;
    this.phase="clear";
    this.after=0;
    this.pending=[];
    this.ramp=0;
    this.wait=clear.after;
    this.period=period;
  }
  coast() {
    const p=this.cfg.clear;
    ++this.tick;
    if (++this.after<=this.wait) {this.camera+=this.speed;return;}
    if (this.stopAt==null) {
      const left=this.camera-this.half;
      const origin=this.right+p.left+p.right<this.period ? this.right :
        Math.ceil((left-p.right)/this.period)*this.period;
      this.stopAt=origin+p.left+this.half;
    }
    if (this.camera<this.stopAt) this.speed=Math.min(p.max,this.speed+p.accel);
    else this.speed=Math.max(0,this.speed-p.decel);
    this.camera+=this.speed;
    if (this.speed===0) this.phase="out";
  }
}

function pathPoint(path,t) {
  const i=path.keys.findLastIndex(k=>k.start<=t);
  const a=path.keys[i],b=path.keys[i+1]??a;
  const mix=clamp((t-a.start)/a.f,0,1);
  return [a.x+(b.x-a.x)*mix,a.y+(b.y-a.y)*mix];
}

export async function loadFlight(hooks,book,registry,index) {
  const stage=book.stages[index];
  if (!stage || stage.oeb!==hooks.oeb || stage.id!==hooks.background.id)
    throw Error("飛行關卡與房間不一致");
  const rigs=new Map();
  const ids=new Set(stage.units.filter(u=>u.rig).map(u=>u.rig));
  await Promise.all([...ids].map(async id=>{
    const spec=registry.characters.find(s=>s.id===id);
    const [rig,more]=await Promise.all([hooks.load(spec.dir),hooks.read(registry.supplements[id])]);
    Object.assign(rig.data.anims,more.anims);
    Object.assign(rig.hitbox.actions,more.actions);
    rig.data.maxLayers=Math.max(more.maxLayers||0,rig.data.maxLayers||0);
    rigs.set(id,{...rig,spec});
  }));
  return new Flight(hooks,book,registry,stage,rigs);
}

// The looping route and the reward platform share stage space, but only
// one group should cover the player at a time, including after a reload.
export function showFlightGroups(background,stage,playing) {
  for (const row of background.layers) {
    const group=stage.groups.find(g=>/^(ST_CLEAR|SHOOTING_LOOP)/.test(g.name) &&
      row.index>=g.from && row.index<g.to);
    if (!group) continue;
    row.hideForFlight=group.name.startsWith("ST_CLEAR")===playing;
    row.group.visible=!row.hideForFlight;
  }
}

class Flight {
  constructor(h,book,registry,stage,rigs) {
    this.h=h;
    this.stage=stage;
    this.book=book;
    this.registry=registry;
    this.rigs=rigs;
    this.lines=new FlightTimeline(book,stage);
    this.zoom=stage.zoom;
    this.mid=(stage.bounds.h1+stage.bounds.h2)/2;
    this.shots=[];
    this.lava=[];
    this.outTime=this.cool=this.fired=this.kills=0;
    showFlightGroups(h.background,stage,true);
    this.anchor();
    this.pose(registry.paths.STG_IN.body);
    this.position();
  }
  anchor() {
    const s=this.h.state;
    s.camX=this.lines.camera;
    s.camY=this.mid;
  }
  pose(name,restart=false) {
    const {state:s,player}=this.h;
    if (!restart && player.animName===name) return;
    s.name=name;
    s.facing=1;
    s.grounded=false;
    s.launched=false;
    s.vy=0;
    player.onEnd=null;
    player.play(name,{restart,loop:!name.startsWith("FLY_ATTACK")});
  }
  position() {
    const {state:s}=this.h,tl=this.lines,incoming=tl.phase==="in";
    const path=this.registry.paths[incoming?"STG_IN":"STG_OUT"];
    const t=(incoming?tl.tick:this.outTime)*path.speed;
    const [x,y]=pathPoint(path,t);
    s.x=tl.camera-tl.half*.5+x;
    s.y=this.mid-90-y;
    if (t>=path.frames) {
      if (incoming) tl.phase="play";
      else this.done=true;
    }
  }
  spawn({unit:u,x,copy}) {
    const {scene,enemies,stats}=this.h;
    if (!u.rig) {
      if (/^VULCAN_APPEAR/.test(u.name) && this.boss?.hp>0) {
        const b=this.boss;
        b.x=x;b.y=u.y;b.appear=u.name;b.age=0;
        b.phase={VULCAN_APPEAR01:100,VULCAN_APPEAR02:101,VULCAN_APPEAR03:108}[u.name];
        b.shown=b.anim.group.visible=true;
        b.origin=null;b.retreat=0;b.state="IDLE";
        b.play("DASH_ATTACK_START",false);
      }
      if (u.name==="LAVA_SHOT") this.lava.push({u,age:0});
      return;
    }
    const r=this.rigs.get(u.rig);
    const e=new Enemy(r.data,r.textures,scene,x,30,{height:u.y,kind:u.rig,size:r.spec.idleRect,hitbox:r.hitbox});
    e.waveIndex=0;
    e.stats=stats(u);
    e.ordinal=this.stage.oeb+"#"+u.sourceIndex+"."+copy;
    e.unit=u;
    e.age=0;e.shown=true;e.targetable=true;
    if (u.classId===96) e.phase=102;
    e.name=u.rig;
    e.anim.group.name="enemy:"+e.kind;
    e.hp=e.maxHp=e.stats?.maxHp??2;
    if (u.middleBoss) { this.boss=e; e.boss=r.spec; }
    e.play(this.travel(e));
    enemies.push(e);
  }
  travel(e) {
    const {classId:id,variant}=e.unit;
    if (id===91) return "B_MOVE_1A";
    if (id===102) return variant?"DINGHY_C_MOVE_A_2":"DINGHY_B_MOVE_A_2";
    if (id===105) return "GLIDE_2";
    if (id===104) return "JUMP_2";
    return "IDLE";
  }
  missile(e,name,x,y,dx,dy,scale=1,lifetime=180) {
    const rig=this.rigs.get(e.kind);
    if (!rig.data.anims[name]) return;
    const a=new AnimPlayer(rig.data,rig.textures,380);
    a.play(name);
    a.group.scale.set(scale,scale,1);
    a.setFlip(dx<0?-1:1);
    this.h.scene.add(a.group);
    this.shots.push({a,rig,x,y,dx,dy,scale,lifetime,e});
  }
  missiles(body) {
    const {state:s}=this.h;
    this.shots=this.shots.filter(p=>{
      p.x+=p.dx;p.y+=p.dy;
      p.a.group.position.set(p.x,p.y,0);
      p.a.update(1);
      const seg=p.a.anim.segs[p.a.segIndex];
      const hits=boxesAt(p.rig.hitbox,p.a.animName,p.a.segIndex,seg,"hit",p.x,p.y,p.dx<0?-1:1,p.scale);
      const contact=hits.some(b=>overlaps(b,body));
      if (contact) this.h.hurt(p.e);
      if (contact || --p.lifetime<=0 || Math.abs(p.x-s.camX)>s.viewW || Math.abs(p.y-s.camY)>s.viewH) {
        p.a.dispose();
        return false;
      }
      return true;
    });
  }
  fire(e,clip,speed) {
    const {state:s}=this.h,x=e.x,y=e.originY+72;
    const d=Math.max(1,Math.hypot(s.x-x,s.y+90-y));
    this.missile(e,clip,x,y,(s.x-x)*speed/d,(s.y+90-y)*speed/d);
  }
  vulcan(e) {
    const tl=this.lines,{state:s}=this.h,{SHSTAGE:p}=this.registry.params;
    const age=e.age,top=this.stage.bounds.h2;
    // Keep the participant and its HP across the four appearances. Locations
    // on the authored timeline are absolute, targets move with the camera.
    const move=(x,y,frames,acc=20,dec=40)=>{
      if (e.path!==frames || !e.origin) {
        e.origin={x:e.x-tl.camera,y:e.y,t:age};
        e.path=frames;
      }
      const t=clamp(age-e.origin.t,0,frames);
      const span=frames-(acc+dec)/2;
      const k=t<acc?t*t/(2*acc*span):t>frames-dec?
        1-(frames-t)**2/(2*dec*span):(t-acc/2)/span;
      e.x=tl.camera+e.origin.x*(1-k)+x*k;
      e.y=e.origin.y*(1-k)+y*k;
    };
    const pose=(clip,loop=false)=>{
      if (e.state!=="HURT" && e.anim.animName!==clip) e.play(clip,loop);
    };
    // The flags in 101 and 106 suppress reaction, not damage.
    e.targetable=e.phase!==107;
    switch(e.phase) {
      case 102: {
        // 0x81293902. Keep the holds separate from the length of each clip.
        const t=age-6;
        e.x+=tl.speed;
        if (t<=0) pose("BACK_1A");
        else if (t<=135) {
          pose("BACK_2",true);
          if (t<=90) {
            const v=e.drift??.2;
            e.y+=v;
            if (v>4) e.slow=true;
            e.drift=e.slow?v*.96:v+.15;
            e.x=approach(e.x,tl.right-120,3);
          }
        } else if (t<=144) pose("BACK_END");
        else if (t<=159) pose("IDLE",true);
        else if (t<=189) pose("DASH_ATTACK_START");
        else {
          e.aim??={x:s.x-tl.camera,y:s.y};
          const dx=e.aim.x+tl.camera;
          if (!e.near && Math.abs(dx-e.x)<300) e.near=age;
          const n=age-(e.near??age);
          if (!e.near || n<19) {
            pose(e.near?"DASH_ATTACK_B2":"DASH_ATTACK_B1",!e.near);
            e.x=approach(e.x,dx,20);
            e.y=approach(e.y,e.aim.y,12);
          } else if (n<84) {
            pose("DASH_ATTACK_B3");move(tl.half-120,top-320,65,15,15);
          } else if (n<121) pose("DASH_ATTACK_B_END");
          else if (n<127) pose("BACK_1A");
          else if (n<295) pose("BACK_2",true);
          else if (n<304) pose("BACK_END");
          else e.phase=106;
        }
        break;
      }
      case 100: {
        const start=p.VOLCAN_TARGET_MOVE_FRAME;
        if (age<=start) {
          pose("DASH_ATTACK_B1",true);
          move(tl.half-230,top-250,start);
        } else if (age<=start+50) {
          pose("IDLE",true);
          e.x+=tl.speed;
        } else {
          // 0x81290e78. The source alternates the two sets of shots.
          // Aim and within-volley release offsets remain estimates.
          let t=age-start-51;
          for(let i=0;i<4;i++) {
            const a=i%2===0,span=42+(a?19:15);
            if (t<span) {
              e.x+=tl.speed;
              if (t<42) {
                pose(a?"ATTACK_B2_A":"ATTACK_B2_B");
                if (t>=9 && t%9===0 && t<=(a?36:27)) this.fire(e,"ATTACK_B_SHOT",9);
              } else pose(a?"ATTACK_B2_A_END":"ATTACK_B2_B_END");
              break;
            }
            t-=span;
            if (i===3) e.phase=106;
          }
        }
        break;
      }
      case 101:
        move(tl.half-200,top-320,p.VOLCAN_TARGET_MOVE_FRAME);
        if (age>120) pose(age<=140?"CALL_1":age<=290?"CALL_2":age<=440?"CALL_3":"CALL_4",true);
        if (age>=495) e.phase=106;
        break;
      case 106: {
        e.retreat=(e.retreat||0)+1;
        move(tl.half+800,e.y,p.VOLCAN_TARGET_MOVE_FRAME);
        if (e.retreat>=p.VOLCAN_TARGET_MOVE_FRAME) e.phase=107;
        break;
      }
      case 107:
        e.shown=false;
        e.anim.group.visible=false;
        return;
      case 108: {
        const cycle=p.VOLCAN_TARGET_MOVE_FRAME;
        const phase=age%cycle;
        const slow=p.VOLCAN_TARGET_SLOW_MOVE_FRAME;
        if (age<=slow) {
          move(tl.half-200,this.mid-120,slow,p.VOLCAN_TARGET_SLOW_MOVE_ACC_FRAME,p.VOLCAN_TARGET_SLOW_MOVE_DCC_FRAME);
        } else if (age<=slow+30) {
          pose("IDLE",true);
          e.x+=tl.speed;
        }
        else {
          e.x+=tl.speed;
          e.y=approach(e.y,this.mid-90+80*Math.sin(age/85),3);
          pose(phase<65?"ATTACK_B2_A":"IDLE",true);
          if (phase===30) this.fire(e,"ATTACK_B_SHOT",9);
        }
        break;
      }
    }
    e.ignoreFlinch=e.phase===101 || e.phase===106;
    if (e.phase===106 && !e.retreat) e.origin=null;
  }
  foe(e,body) {
    const {state:s}=this.h,tl=this.lines,age=++e.age;
    const id=e.unit.classId,name=e.unit.name,{SHSTAGE:p,SHBATTLESHIP:ship}=this.registry.params;
    if (e.hp<=0) {
      e.anim.update(1);
      e.removeAt-=1/60;
      return e.removeAt>0;
    }
    e.iframe=Math.max(0,e.iframe-1/60);
    if (e.state==="HURT" && (e.hurtT-=1/60)<=0) {
      e.state="IDLE";e.play(this.travel(e));
    }
    const distance=e.x-tl.camera;
    const attacking=clip=>{if (e.state!=="HURT") e.play(clip,false);};
    if (id===96) this.vulcan(e);
    else if (id===101) {
      const lead=tl.camera+tl.half*.52;
      e.x=approach(e.x+tl.speed,lead,Math.max(8,Math.abs(lead-e.x)/40));
      const altitude=this.mid-145+80*Math.sin(age/85);
      e.y=approach(e.y,altitude,3);
      if (age>1 && age%ship.THSHOT_LOOPTIME===1)
        this.fire(e,"EFFECT_CANNON_A_2",ship.THSHOT_SPEED);
    } else if (id===91) {
      if (name==="BULLET" && distance<tl.half+p.ELEM_RUSH_CAMERA_LENGTH) {
        if (!e.rush) {
          const a=Math.atan2(s.y+90-e.y,s.x-e.x);
          e.rush={dx:Math.cos(a),dy:Math.sin(a),v:p.ELEM_RUSH_FIRST_SPD};
          attacking("B_MOVE_1B");
        }
        const v=e.rush;
        e.x+=v.dx*v.v;e.y+=v.dy*v.v;
        v.v=Math.min(p.ELEM_RUSH_MAX_SPD,v.v+p.ELEM_RUSH_ACC_SPD);
      } else {
        const pattern=this.registry.params.ELEMENTAL;
        e.x-=pattern?.SH_WAFTMOVE_SPEED_X??2;
        e.y+=(pattern?.SH_WAFTMOVE_RADIUS??3)*Math.sin(age*(pattern?.SH_WAFTMOVE_ADDANGLE??2)*Math.PI/180);
      }
    } else if (id===92) {
      if (name==="RUNNER") e.x+=tl.speed+4;
      if (age===20) attacking(name==="FIREBREATH"?"BREATH_1":"SHOOT_1");
      if (age===55) {
        if (name==="FIREBREATH") attacking("BREATH_2");
        else this.fire(e,"FIRE_SHOT",8);
      }
      if (age===120 && name==="FIREBREATH") attacking("BREATH_3");
    } else if (id===102) {
      const {GYRODWARF:gyro}=this.registry.params;
      e.x+=e.spawnX<tl.camera && age<60 ? tl.speed+8 : -1;
      if (age===30) attacking(e.unit.variant?"DINGHY_C_ATTACK_B2":"DINGHY_B_ATTACK_B2");
      if (age===55) {
        const speed=gyro?.SH_BOMB_SPEED??20;
        for (const [i,[x,y]] of [[.275552,-.961213],[.052322,-.998595],[.484751,-.874571]].entries())
          this.missile(e,"EFFECT_BOMB",e.x,e.y,-x*speed,y*speed,1,(gyro?.SH_BOMB_EXPLOSION_WAITTIME??87)+i*5);
      }
    } else if (id===105) {
      const pr=this.registry.params.VALKYRIE;
      if (age>(pr?.SH_DEFAULT_IDLE_TIME??30)) e.x-=pr?.SH_GLIDE_SPEED??12;
      if (age===36) attacking("GLIDEATTACK_1");
    } else if (id===104) {
      e.x-=2;
      e.y=e.spawnY+90*Math.sin(age/35);
      if (age===60) attacking("ATTACK_D_1");
    }
    e.anim.setFlip(-1);
    e.anim.group.position.set(e.x,e.originY,0);
    e.anim.update(e.phase===100 && e.anim.animName.startsWith("ATTACK_B2_") ? 1.6 : 1);
    if (!e.boss && (e.x<tl.camera-tl.half-350 || age>600)) return false;
    if (tl.phase==="play" && e.shown && (e.boxes("hit").some(b=>overlaps(b,body)) ||
      (id===91 && Math.abs(e.x-s.x)<48 && Math.abs(e.y-s.y-85)<70))) this.h.hurt(e);
    return true;
  }
  step({x,y,attack,fast}) {
    const tl=this.lines,{state:s,player,body,shoot,bolts,enemies}=this.h;
    const was=tl.camera,p=this.book.params;
    if (tl.phase==="clear") tl.coast();
    else if (tl.phase!=="out") for (const event of tl.next()) this.spawn(event);
    this.anchor();
    if (tl.phase==="in" || tl.phase==="out") {
      this.pose(this.registry.paths[tl.phase==="in"?"STG_IN":"STG_OUT"].body);
      if (tl.phase==="out") this.outTime++;
      this.position();
    } else if (!s.ko) {
      const speed=(fast?p.FLIGHTSTAGE_DASH_SPD:p.FLIGHTSTAGE_MOVE_SPD)/Math.max(1,Math.hypot(x,y));
      s.x=clamp(s.x+tl.camera-was+x*speed,tl.camera-tl.half+50,tl.right-65);
      s.y=clamp(s.y+y*speed,this.mid-s.halfH+44,this.mid+s.halfH-200);
      if (s.name!=="HURT") {
        if (attack && tl.phase==="play" && this.cool<=0) {
          this.pose("FLY_ATTACK",true);
          if (shoot()) this.fired++;
          this.cool=player.anim.frames;
        } else if (!attack || this.cool<=0) {
          this.pose(fast?"FLY_DASH":y>0?"FLY_UP":y<0?"FLY_DOWN":x?"FLY_MOVE":"FLY_IDLE");
        }
      }
    }
    this.cool--;
    player.setFlip(1);
    player.update(tl.phase==="in"?this.registry.paths.STG_IN.speed:1);
    player.group.position.set(s.x,s.y-3,0);
    const hb=body();
    for (let i=enemies.length-1;i>=0;i--) {
      if (!this.foe(enemies[i],hb)) {
        enemies[i].anim.dispose();
        enemies.splice(i,1);
      }
    }
    const {SHSTAGE:cfg}=this.registry.params;
    for (const event of this.lava) {
      event.age++;
      for (const k of [1,2,3]) if (event.age===cfg["LAVASHOT0"+k+"_TIMIG"] && this.boss)
        this.missile(this.boss,"ATTACK_D_SHOT",event.u.x,event.u.y,0,10);
    }
    this.missiles(hb);
    bolts();
    if (this.boss && this.boss.hp<=0 && tl.phase==="play") {
      tl.clear();
      for (const shot of this.shots) shot.a.dispose();
      this.shots=[];this.lava=[];
      for (const e of enemies) if (e!==this.boss) e.anim.dispose();
      enemies.splice(0,enemies.length,this.boss);
    }
  }
  snapshot() {
    const t=this.lines;
    return {phase:t.phase,tick:t.tick,camera:t.camera,speed:t.speed,at:t.index,total:this.stage.order.length,
      spawned:t.emitted,events:t.events,shots:this.fired,after:t.after,
      boss:this.boss && {kind:this.boss.kind,phase:this.boss.phase,active:this.boss.shown && this.boss.targetable,hp:this.boss.hp,max:this.boss.maxHp,...this.boss.hitbox()}};
  }
  dispose() {
    showFlightGroups(this.h.background,this.stage,false);
    for (const e of this.h.enemies) e.anim.dispose();
    this.h.enemies.length=0;
    for (const p of this.shots) p.a.dispose();
    for (const rig of this.rigs.values()) for (const tex of rig.textures) tex?.dispose();
    this.rigs.clear();
  }
}
