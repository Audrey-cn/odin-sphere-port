// Area30 stage units, 60 Hz. All movement and action times live on the same
// clock. A menu selection is not consumed until its animation has finished.
export const CHAIR=530, SHELF=175;
const zoom=1.1, cameraInset=16+400/zoom, width=835.33252;
export const screenX=(x,camera)=>(x-camera)*zoom;
const LEFT=45, RIGHT=641, stride=1.9, searchDistance=50;
const clamp=x=>Math.max(LEFT,Math.min(RIGHT,x));
const holding=phase=>phase==="free" || phase==="carry";
// RESD_Alice.mbs object-level sb entries whose type at +0xc is 1.
const catExit={CAT_IDLE_B:125,CAT_IDLE_C:138,CAT_IDLE_D:223,CAT_IDLE_E:635,CAT_TURN:14};
export class Attic {
  constructor({clips,books,selected,sound,schedule,random=Math.random,catRandom=Math.random}) {
    this.clips=clips;
    this.sound=sound;
    this.schedule=schedule;
    // The timeout belongs to the standing state, independent of FMBS loops.
    this.idleDelay=()=>(20+Math.floor(random()*21))*60;
    this.idleWait=this.idleDelay();
    const gap=Math.min(100,Math.floor(511/books.length));
    this.positions=new Map(books.map((id,i)=>[id,340+gap*(i-(books.length-1)/2)]));
    this.positions.set(-1,450);
    this.catRandom=catRandom;
    this.catIdle(this.catDelay(3));
    this.sliding=new Map();
    this.speed=0;
    this.x=this.positions.get(selected);
    this.face=1;
    this.catFace=1;
    this.picked=null;
    this.dir=0;
    this.target=null;
    this.phase="free";
    this.play("IDLE");
    this.time=0;
    this.partial=0;
  }
  enter() {
    this.x=-50;
    this.phase="enter";
    this.target={x:85};
  }
  skipEntry() {
    this.x=85;
    this.target=null;
    this.idle();
  }
  get prefix(){return this.picked===null?"ALICE_":this.picked<0?"AC_":"AB_";}
  get seated(){return this.pose.includes("_SIT_");}
  get canWalk(){return holding(this.phase);}
  get busy(){return !this.canWalk && this.phase!=="seated";}
  get cameraX(){return Math.max(cameraInset,Math.min(width-cameraInset,this.x));}
  get byShelf(){return Math.abs(this.x-SHELF)<searchDistance;}
  get byChair(){return Math.abs(this.x-CHAIR)<searchDistance;}
  get carrying(){return this.picked!==null;}
  get subject(){return this.phase.startsWith("shelf")?"shelf":this.picked;}
  get clipTime(){return this.action==="MOVE_2"?this.frame*1.7:this.frame;}
  sounds(pose,from,to) {
    // Match the exact track clock used to paint the pose. MOVE_2 can cross
    // a cue between ticks, and its intro never repeats on the next loop.
    const events=this.schedule?.clips?.[pose];
    if (!events) return;
    for (const [frame,key,level,index] of events) {
      let at=frame;
      if (at<=from) {
        const {length,loop}=this.clips[pose].tracks[index];
        if (loop<0 || loop>frame || loop>=length) continue;
        const period=length-loop;
        at+=(1+Math.floor((from-frame)/period))*period;
      }
      if (at<=to) this.sound(key,level);
    }
  }
  play(suffix) {
    this.action=suffix;
    if (!suffix.startsWith("MOVE")) this.speed=0;
    this.pose=this.prefix+suffix;
    this.frame=0;
    this.duration=Math.max(...this.clips[this.pose].tracks.map(t=>t.length));
    this.sounds(this.pose,-1,0);
  }
  nearest() {
    let best=null, distance=Infinity;
    for (const [id,pos] of this.positions) {
      const delta=(this.x-pos)*(id===-1?this.catFace:-1);
      if (delta<-(id<0?35:23) || delta>50 || Math.abs(delta)>=distance) continue;
      distance=Math.abs(delta);
      best=id;
    }
    return best;
  }
  approach(id) {
    if (this.phase!=="free" || !this.positions.has(id)) return;
    this.target={x:this.positions.get(id),id};
    if (this.target.x===this.x) this.take(id);
  }
  direction(dir) {
    this.dir=dir;
    if (dir && this.canWalk) this.target=null;
  }
  release() {
    this.dir=0;
    if (this.canWalk) this.target=null;
  }
  take(id=this.nearest()) {
    if (id===null || this.phase!=="free" || !this.positions.has(id)) return;
    const distance=this.positions.get(id)-this.x;
    if (Math.abs(distance)>50) return;
    this.target=null;
    this.picked=id;
    if (id===-1) {
      // A click pursues a moving cat. Stop its feet only on actual pickup.
      this.catSpeed=0;
      const exit=catExit[this.catPose];
      if (exit===undefined) this.catPlay("CAT_IDLE");
      else this.catTime=Math.max(exit,this.catTime);
    }
    this.phase="pickup";
    this.queued=null;
    this.fromX=this.x;
    const goalFace=id===-1?this.catFace:-1;
    this.play(this.face===goalFace?"PICK_A":"PICK_B");
    this.face=goalFace;
  }
  drop() {
    if (this.phase==="pickup") { this.queued="drop";return; }
    if (this.phase==="seated" && !this.carrying) return this.stand();
    if (this.phase!=="carry" && this.phase!=="seated") return;
    this.target=null;
    if (this.phase==="seated") return this.stand(this.picked!==-1);
    this.phase="return";
    this.play("RETURN");
  }
  putDown(offset) {
    const id=this.picked;
    const x=clamp(this.x+this.face*offset);
    this.positions.set(id,x);
    if (id===-1) {
      this.catFace=this.face;
      this.catIdle(0);
    } else this.spreadBooks(id);
    this.picked=null;
  }
  spreadBooks(anchor) {
    // Keep the book at the player's feet and make space on either side.
    const row=[...this.positions].filter(([id])=>id!==-1).sort((a,b)=>a[1]-b[1]);
    const i=row.findIndex(([id])=>id===anchor);
    const gap=70;
    const left=Math.max(0,row.length-1-Math.floor((RIGHT-this.x)/gap));
    const right=Math.min(row.length-1,Math.floor((this.x-LEFT)/gap));
    const j=Math.min(right,Math.max(left,i));
    row.splice(j,0,...row.splice(i,1));
    for (const dir of [-1,1]) {
      let x=this.x;
      for (let k=j+dir;row[k];k+=dir) {
        const [id,old]=row[k];
        const bound=dir===1?RIGHT-gap*(row.length-1-k):LEFT+gap*k;
        x=dir*Math.min(bound*dir,Math.max(old*dir,x*dir+gap));
        if (Math.abs(old-x)>.1) this.sliding.set(id,{x,v:0,wait:16});
      }
    }
  }
  objects() {
    for (const [id,m] of this.sliding) {
      if (id===this.picked) {this.sliding.delete(id);continue;}
      if (m.wait-->0) continue;
      const x=this.positions.get(id),dx=m.x-x;
      m.v=Math.min(2,m.v*.8+Math.min(.8,Math.abs(dx)*.28));
      this.positions.set(id,x+Math.sign(dx)*Math.min(m.v,Math.abs(dx)));
      if (Math.abs(dx)<=m.v) this.sliding.delete(id);
      if (this.target?.id===id) this.target.x=this.positions.get(id);
    }
    if (this.picked===-1) {
      if (this.phase==="pickup" && this.catPose!=="CAT_IDLE" && ++this.catTime>=this.catLength)
        this.catPlay("CAT_IDLE");
      return;
    }
    this.catStep();
    if (this.target?.id===-1) this.target.x=this.positions.get(-1);
  }
  catDelay(count=9) { return (2+Math.floor(this.catRandom()*count))*60; }
  catPlay(pose) {
    this.catPose=pose;
    this.catTime=0;
    this.catLength=Math.max(...this.clips[pose].tracks.map(t=>t.length));
    this.sounds(pose,-1,0);
  }
  catIdle(wait) {
    // Status 7 has two independent clocks: choose a destination and choose
    // an idle pose. A long pose can run past the destination deadline.
    this.catWait=wait;
    this.catVariation=this.catDelay();
    this.catSpeed=0;
    this.catPlay("CAT_IDLE");
  }
  get catCanGreet() {
    return this.canWalk && this.action.startsWith("IDLE") && !this.target && !this.dir;
  }
  catGreet(chance) {
    const ahead=(this.x-this.positions.get(-1))*this.catFace;
    if (this.catRandom()>=chance || this.catPose==="CAT_IDLE_D" ||
        !this.catCanGreet || ahead<15 || ahead>60) return false;
    this.catPlay("CAT_IDLE_D");
    if (!this.carrying && this.action==="IDLE") this.play("IDLE_C");
    return true;
  }
  catChoose() {
    // 812ed882 selects the target first, then tests for the greeting.
    const pick=Math.floor(this.catRandom()*(0x4ccc+2*0x5999));
    if (this.catGreet(.30)) return;
    if (pick>0x4ccc+0x5999) return this.catIdle(this.catDelay());
    // null means track Alice, not the spot where she used to stand.
    this.catGoal=pick<=0x4ccc?null:50+this.catRandom()*(width-100);
    const distance=(this.catGoal??this.x)-this.positions.get(-1);
    if (Math.abs(distance)<40) return this.catIdle(0);
    const turn=this.catFace!==Math.sign(distance);
    this.catFace=Math.sign(distance);
    this.catPlay(turn?"CAT_TURN":"CAT_MOVE_1");
  }
  catStep() {
    const pose=this.catPose;
    if (pose==="CAT_IDLE_D" && !this.catCanGreet)
      this.catTime=Math.max(this.catTime,catExit[pose]);
    this.catTime++;
    this.sounds(pose,this.catTime-1,this.catTime);
    const ended=this.catTime>=this.catLength;
    if (pose==="CAT_IDLE_D") {
      if (ended) this.catChoose();
    } else if (pose.startsWith("CAT_IDLE")) {
      if (this.catWait>0) this.catWait--;
      if (pose!=="CAT_IDLE") {
        if (ended) this.catIdle(this.catWait);
      } else if (!this.catWait) this.catChoose();
      else if (this.catTime>=this.catVariation && !this.catGreet(.20)) {
        const pick=Math.floor(this.catRandom()*(2*0x547a+0x5709));
        this.catPlay(pick<=0x547a?"CAT_IDLE_B":pick<=2*0x547a?"CAT_IDLE_C":"CAT_IDLE_E");
      }
    } else {
      const at=this.positions.get(-1);
      const distance=((this.catGoal??this.x)-at)*this.catFace;
      if (pose==="CAT_MOVE_END") {
        if (ended) return this.catChoose();
        this.catSpeed=Math.max(0,this.catSpeed-.3);
      } else {
        this.catSpeed=Math.min(1.6,this.catSpeed+.3);
        if (pose==="CAT_MOVE_2") {
          if (distance<40 || clamp(at+this.catFace)===at) this.catPlay("CAT_MOVE_END");
        } else if (ended) this.catPlay("CAT_MOVE_2");
      }
      const step=pose==="CAT_MOVE_END"?this.catSpeed:Math.min(this.catSpeed,Math.max(0,distance));
      this.positions.set(-1,clamp(at+this.catFace*step));
    }
  }
  use() {
    if (this.phase==="pickup") {this.queued="use";return;}
    if (this.phase==="seated" && this.carrying) {
      this.phase="ask";
      return;
    }
    if (!this.canWalk) return;
    this.phase="chair";
    this.target={x:CHAIR};
  }
  shelf() {
    if (this.phase!=="free") return;
    this.target={x:SHELF};
    this.phase="shelfWalk";
  }
  stand(drop=false) {
    this.phase="stand";
    this.queued=drop?"drop":null;
    this.play("SIT_END");
  }
  accept() {
    if (this.phase==="shelfAsk") {this.phase="shelfOpen";return;}
    if (this.phase!=="ask") return;
    this.phase="open";
  }
  close() {
    if (this.phase==="shelfOpen") return this.descend();
    if (this.phase==="open") this.phase="seated";
  }
  descend() {
    this.phase="descend";
    this.play("UP_END");
  }
  cancel() {
    switch(this.phase) {
      case "chair":case "shelfWalk":
        this.target=null;
        return this.idle();
      case "shelfAsk":return this.descend();
      case "ask":
        if (this.action==="SIT_IDLE_A") {
          if (this.picked===-1) {this.phase="seated";return;}
          return this.stand();
        }
        this.phase="cancelSit";
        return this.play("SIT_1_CANCEL");
      case "seated":return this.stand();
      case "carry":case "pickup":return this.drop();
    }
  }
  idle() {
    this.phase=this.carrying?"carry":"free";
    this.play("IDLE");
  }
  finish() {
    switch (this.phase) {
      case "pickup":
        if (this.action!=="PICK_END") {
          this.play("PICK_END");
          return;
        }
        this.idle();
        if (this.queued==="use") this.use();
        else if (this.queued==="drop") this.drop();
        this.queued=null;
        return;
      case "return":
        this.putDown(this.picked===-1?43:0);
        return this.idle();
      case "sit":
        if (this.carrying) {
          this.phase="reading";
          this.play("SIT_2");
        }
        else {this.phase="seated";this.play("SIT_IDLE_A");}
        return;
      case "reading":
        this.phase="ask";
        return this.play("SIT_IDLE_A");
      case "stand":
        // AC_SIT_END puts Socrates down but leaves Alice in the chair.
        if (this.picked===-1) {
          this.putDown(0);
          this.phase="seated";
          return this.play("SIT_IDLE_A");
        }
        this.idle();
        if (this.queued==="drop") this.drop();
        this.queued=null;
        return;
      case "climb":
        this.phase="shelfAsk";
        return this.play("UP_IDLE");
      case "descend":case "cancelSit":
        return this.idle();
    }
    // AB_IDLE_B has a loop starting at 151. Alice and AC end naturally.
    if ((this.action==="IDLE_B" || this.action==="IDLE_C") &&
        this.clips[this.pose].tracks.every(t=>t.loop<0)) this.play("IDLE");
    else if (this.action.startsWith("MOVE_1")) this.play("MOVE_2");
    else if (this.action.includes("MOVE_END")) this.play("IDLE");
  }
  move() {
    const remaining=this.target?.x-this.x;
    if (this.target && Math.abs(remaining)<=(this.phase==="chair"?15:stride)) {
      const {x,id}=this.target;
      this.x=x;
      this.speed=0;
      this.target=null;
      if (this.phase==="enter") {this.phase="free";this.play("MOVE_END");}
      else if (this.phase==="shelfWalk") {
        this.phase="climb";
        this.play(this.face<0?"UP_1A":"UP_1B");
        this.face=1;
      } else if (this.phase==="chair") {
        this.phase="sit";
        this.play(this.face>0?"SIT_1B":"SIT_1A");
        this.face=-1;
      } else if (id!==undefined) this.take(id);
      else this.play("MOVE_END");
      return;
    }
    const dir=this.target?Math.sign(remaining):this.dir;
    const walking=this.action==="MOVE_2" || this.action.startsWith("MOVE_1");
    if (dir && dir!==this.face) this.speed=0;
    this.speed=dir ? Math.min(stride,this.speed+.9) : Math.max(0,this.speed-.3);
    const next=this.phase==="enter"?this.x+this.speed:clamp(this.x+(dir||this.face)*this.speed);
    if (next===this.x) {
      if (walking) this.play("MOVE_END");
      this.speed=0;
      return;
    }
    if (dir && (!walking || dir!==this.face)) {
      this.play(dir===this.face?"MOVE_1A":"MOVE_1B");
      this.face=dir;
    }
    this.x=next;
  }
  step(frames) {
    this.partial+=frames;
    while (this.partial>=1) {
      this.partial--;
      this.time++;
      if (this.phase==="enter") {
        for (const [at,key,level] of this.schedule?.entry || [])
          if (this.time===at) this.sound(key,level);
      }
      this.objects();
      const before=this.clipTime;
      this.frame++;
      this.sounds(this.pose,before,this.clipTime);
      if (this.phase==="pickup" && this.action!=="PICK_END") {
        const u=Math.min(1,this.frame/this.duration);
        this.x=this.fromX+(this.positions.get(this.picked)-this.fromX)*u*u*(3-2*u);
      }
      if (this.frame===this.duration) this.finish();
      if (this.canWalk || this.phase==="chair" || this.phase==="shelfWalk" ||
          this.phase==="enter" && this.time>=177) this.move();
      if (this.canWalk && this.action==="IDLE" && this.frame>=this.idleWait) {
        this.idleWait=this.idleDelay();
        this.play("IDLE_B");
      }
    }
  }
  draw() {
    const t=this.time, camera=this.cameraX;
    // World sprites follow the room camera. Screen-space GUI is drawn later.
    const layer=(bank,clip,frame,x,y,face=1,variant=0)=>
      [bank,clip,frame,screenX(x,camera),(y-16)*zoom,face*zoom,zoom,0,undefined,variant];
    const items=[layer("Area30","BG01",t,423.9,-22),
      layer("Area30_2","RECORD_1",t,711.8,-23.6)];
    const actor=layer("Alice",this.pose,this.clipTime,this.x,160,this.face,this.picked??0);
    // The seated animation already contains the chair. Floor objects are
    // painted in depth order, with the book in front of the cat's paws.
    items.push(this.seated?actor:layer("Alice","CHAIR",t,CHAIR,160,-1));
    if (!this.seated) items.push(actor);
    const lifting=this.phase==="pickup" && this.action!=="PICK_END";
    if (this.picked!==-1 || lifting) {
      const x=this.positions.get(-1);
      if (this.picked!==-1) items.push(layer("Alice","CAT_SHADOW",0,x,160));
      items.push(layer("Alice",this.catPose,this.catTime,x,160,this.catFace));
    }
    for (const [id,pos] of this.positions) {
      if (id<0 || id===this.picked && !lifting) continue;
      const appear=this.phase==="enter" && t<75;
      items.push(layer("Alice","BOOK"+(id+1)+(appear?"_1":""),appear?t:0,pos,160,-1,id));
    }
    return items;
  }
}
