import {earnedExperience} from "./growth.js";
// The bell, props, cooks, guests and dishes each have their own FMBS clock.
// A meal is atomic. Until the last bite the ingredients still belong to the bag.
import {AnimPlayer} from "./anim-player.js";
import {hurtBoxes} from "./hitbox.js";
import {play,narrate,stopVoice} from "./sfx.js";

export function orderFor(bag,id) {
  const recipe=bag.source.cooking?.recipes[id];
  if (!recipe || !bag.archive[recipe.archiveId] || recipe.takeout && !bag.item(recipe.item)) return;
  const slots=[];
  const stock={...bag.carried};
  for (const ingredient of recipe.ingredients) {
    const key=Object.keys(stock).find(k=>stock[k]>0 && bag.item(k).id===ingredient && !bag.equipped.includes(k));
    if (!key) return;
    --stock[key];
    slots.push(key);
  }
  const count=bag.meals[id]||0;
  const bonus=recipe.bonus[count]||0;
  return {recipe,slots,count,bonus};
}
export function finishMeal(bag,id,boost=0) {
  const order=orderFor(bag,id);
  if (!order) return;
  const {recipe,slots,count,bonus}=order;
  for (const k of slots) if (!--bag.carried[k]) delete bag.carried[k];
  if (recipe.takeout) {
    bag.carried[recipe.item]=(bag.carried[recipe.item]||0)+1;
    bag.claim();
    return {name:recipe.name,takeout:true};
  }
  bag.meals[id]=count+1;
  const xp=earnedExperience(recipe.exp+bonus,bag.effect(399),boost);
  const maxHp=Math.max(0,Math.min(9999-bag.foodHP,recipe.maxHp));
  bag.xp+=xp;
  bag.foodHP+=maxHp;
  const result={xp,maxHp,bonus,heal:recipe.heal,name:recipe.name};
  const next=bag.source.cooking.recipes[recipe.unlock];
  if (count>=2 && next && !bag.archive[next.archiveId]) {
    bag.archive[next.archiveId]=1;
    result.unlock=next.name;
  }
  bag.claim();
  return result;
}

const loaded=new Map();
export function pack(dir,load) {
  if (!loaded.has(dir)) loaded.set(dir,load(dir).catch(err=>{loaded.delete(dir);throw err;}));
  return loaded.get(dir);
}
let atlas;
export async function artwork(version) {
  if (atlas) return atlas;
  const image=new Image();
  image.src=new URL("../../data/web/cooking/atlas.webp",import.meta.url).href+version;
  await image.decode();
  return atlas=image;
}
export const chair={gwen:1,cornelius:2,mercedes:3,oswald:4,velvet:5};
const confirm=["Enter","Space","KeyF","KeyJ","KeyT"];
const back=["Escape","KeyK","Backspace"];
export class Kitchen {
  constructor(scene,bag,hero,unit,y,lesson,load,callbacks) {
    Object.assign(this,{scene,bag,hero,x:unit.x,y,lesson,load,callbacks});
    this.data=bag.source.cooking;
    this.actors=[];
    this.phase="bell";
    this.action={id:"maury",label:"莫瑞",run:()=>this.talk()};
  }
  actor(sheet,clip,x,y,order,next) {
    const a=new AnimPlayer(sheet.data,sheet.textures,order);
    if (sheet===this.pack || sheet===this.guest) this.callbacks.audio?.attach(a,sheet===this.pack?"maury":this.hero);
    a.group.position.set(x,y,0);
    a.play(clip,{loop:!next});
    if (next) a.onEnd=()=>a.play(next);
    this.scene.add(a.group);
    this.actors.push(a);
    return a;
  }
  async enter(version) {
    [this.pack,this.atlas]=await Promise.all([pack("cooking/maury",this.load),artwork(version)]);
    this.callbacks.audio?.warm("maury");
    this.bell=this.actor(this.pack,"BELL_0",this.x,this.y,346);
  }
  hit(box,fromX) {
    if (this.phase!=="bell" || !box) return false;
    const {bell:a,pack:sheet,x,y}=this;
    const boxes=hurtBoxes(sheet.hitbox,a.animName,a.segIndex,a.anim.segs[a.segIndex],x,y,1);
    if (!boxes.some(b=>box.x1<=b.x2 && box.x2>=b.x1 && box.y1<=b.y2 && box.y2>=b.y1)) return false;
    this.summon(false,fromX);
    return true;
  }
  // Trace the support under the bell, including slopes. A distant lookup
  // with a high ceiling can latch on to a platform above the dining room.
  floor(x,start=this.x,height=this.y) {
    if (!this.callbacks.support) return height;
    const n=Math.ceil(Math.abs(start-x)/8);
    for (let i=1;i<=n;i++) {
      const y=this.callbacks.support(start+(x-start)*i/n,height+12.5);
      if (Math.abs(y-height)>12.5) break;
      height=y;
    }
    return height;
  }
  summon(restored,fromX) {
    const {bell:a,pack:sheet,x,y}=this;
    if (restored && this.callbacks.audio) this.callbacks.audio.quiet=true;
    if (!restored && !this.callbacks.audio) play("cookBell");
    this.phase="arrival";
    this.time=0;
    a.play(fromX<x?"BELL_0_2":"BELL_0_1",{loop:false});
    a.onEnd=()=>{a.group.visible=false;};
    const i=chair[this.hero],seat="CHAIR_"+i;
    this.seatX=x-this.data.params.PLAYER_SIT_POS_X;
    this.seatY=this.floor(this.seatX);
    const potX=x+this.data.params.DEFAULT_POS_X;
    this.actor(sheet,"KITCHEN_COME",potX,this.floor(potX),310,"KITCHEN");
    this.actor(sheet,seat+(i===1?"_COME":"__COME"),this.seatX,this.seatY,315,seat);
    this.actor(sheet,"TABLE_COME",this.seatX,this.seatY,453,"TABLE");
    this.chef=this.actor(sheet,"COME",x,y,345,"IDLE_A");
    if (restored) {
      try {for (const actor of this.actors) actor.update(310);}
      finally {if (this.callbacks.audio) this.callbacks.audio.quiet=false;}
      this.phase="ready";
    }
  }
  near(state) {
    return this.phase==="ready" && state.grounded && Math.abs(state.x-this.x)<143 && Math.abs(state.y-this.y)<85;
  }
  talk() {
    if (!this.callbacks.canTalk() || this.phase!=="ready") return;
    this.chef.play("TALK_A");
    this.callbacks.speak((this.bag.metMaury?[1018]:this.data.first[this.hero]).map(k=>this.data.dialogue[k]),
      accepted=>{
        this.chef.play("IDLE_A");
        if (!accepted) return;
        this.bag.metMaury=true;
        this.callbacks.save();
        this.callbacks.panel(menu(this,this.atlas));
      });
  }
  async order(recipe) {
    const [guest,food]=await Promise.all([pack("cooking/"+this.hero,this.load),pack(recipe.dir,this.load)]);
    this.recipe=recipe;
    this.guest=guest;
    this.food=food;
    this.phase="sit";
    this.time=0;
    this.chef.play("DISH_1",{loop:false});
    this.chef.onEnd=()=>this.chef.play("IDLE_A");
    narrate(this.data.dialogue[1035].voice);
    this.callbacks.start();
  }
  step(state,fast=false) {
    // Some nonlooping exits coincide with the end of the clip. AnimPlayer
    // wraps there, so decide whether to branch before advancing that frame.
    const exit=this.player && this.player.frame+1>=this.player.anim.endFrame;
    for (const a of this.actors) if (a.group.visible) a.update(1);
    if (this.phase==="bell" || this.phase==="ready") return;
    const t=++this.time;
    if (this.phase==="arrival") {
      if (!this.callbacks.audio) {
        if (t===235) play("cookPot");
        if (t===255) play("cookDesk");
        if (t===275) play("cookChair");
      }
      if (t>=this.pack.data.anims.KITCHEN_COME.endFrame) this.phase="ready";
      return;
    }
    if (this.phase==="sit") {
      const p=this.data.params;
      if (t===90) narrate(this.data.dialogue[1037].voice);
      if (!this.player && !this.recipe.takeout) {
        const dx=this.seatX-state.x;
        const speed=p.PLAYER_SIT_MAXSPEED_X;
        const next=state.x+Math.max(-speed,Math.min(dx,speed));
        const seated=Math.abs(dx)<=speed;
        state.y=seated?this.seatY:this.floor(next,state.x,state.y);
        state.x=next;
        this.callbacks.walk(dx,seated);
        if (seated) {
          this.player=this.actor(this.guest,"_HT_SIT",this.seatX,this.seatY,410);
          this.player.setFlip(1);
        }
      }
      if (this.player && this.player.animName==="_HT_SIT" && exit)
        this.player.play("HT_SIT");
      if (t<134 || !this.recipe.takeout && this.player?.animName!=="HT_SIT") return;
      this.chef.play("DISH_2",{loop:false});
      this.chef.onEnd=()=>this.chef.play("IDLE_A");
      this.dish=this.actor(this.food,this.recipe.bites[0],this.seatX+p.DISH_ADD_POS_X,this.seatY-p.DISH_ADD_POS_Y,468);
      this.time=0;
      this.beginMeal();
      return;
    }
    this.eatStep(t,exit,fast);
  }
  beginMeal() {
    if (this.recipe.takeout) this.phase="pack";
    else {
      this.phase="bite";
      this.bite=0;
      this.eat="HT_EAT_"+({8:"A",9:"B",10:"C"}[this.recipe.type]);
      this.player.play(this.eat+"1");
    }
  }
  eatStep(t,exit,fast) {
    if (this.phase==="pack") {
      if (t>=71) this.done();
      return;
    }
    const a=this.player;
    if (this.phase==="bite" && exit) {
      a.play(this.eat+"2");
      this.phase="chew";
      this.time=0;
      this.wait=0;
    } else if (this.phase==="chew") {
      if (!this.wait && (fast || t>=this.data.firstBite)) this.takeBite();
      if (this.wait>0 && (this.wait-=fast?10:1)<=0) {
        a.play(this.eat+"3");
        this.phase="finish";
      }
    } else if (this.phase==="finish" && exit) {
      if (++this.bite<this.recipe.bites.length) {
        this.phase="bite";
        a.play(this.eat+"1");
      } else this.leavePlate();
    } else if (this.phase==="stand" && exit) this.done();
  }
  leavePlate() {
    this.player.play("HT_SIT_");
    this.phase="stand";
  }
  takeBite() {
    if (!this.callbacks.audio) play("eatRE");
    this.wait=this.recipe.chew[this.bite];
    if (this.bite+1<this.recipe.bites.length) this.dish.play(this.recipe.bites[this.bite+1]);
    else this.dish.group.visible=false;
  }
  done() {
    for (const a of [this.dish,this.player]) if (a) {
      a.dispose();
      this.actors.splice(this.actors.indexOf(a),1);
    }
    this.dish=this.player=null;
    this.phase="ready";
    stopVoice();
    this.callbacks.finish(this.recipe.id);
  }
  dispose() {
    for (const a of this.actors) a.dispose();
    this.actors=[];
  }
}

// GUI/Kitchin. Use one coordinate system for selection, touch and drawing.
function menu(k,image) {
  const {bag,data,lesson,callbacks}=k,p=data.params;
  const list=data.order.map(id=>data.recipes[id]).filter(r=>bag.archive[r.archiveId] && (!lesson || r.id===693));
  let index=0,choosing=false,loading=false,error="";
  const el=document.createElement("canvas");
  el.width=960;el.height=540;
  el.id="cookMenu";
  el.setAttribute("role","dialog");
  const ctx=el.getContext("2d");
  const draw=(name,x,y,f=1)=>{
    const [u,v,w,h,dx,dy,r]=data.frames[name];
    ctx.drawImage(image,u,v,w,h,x+dx*f,y+dy*f,w/r*f,h/r*f);
  };
  function text(s,x,y,size=20,color="#412219",width=500,align="left") {
    ctx.textAlign=align;
    ctx.font="bold "+size+"px 'Songti SC','Noto Serif CJK SC',serif";
    ctx.fillStyle=color;
    ctx.fillText(s,x,y,width);
  }
  const perPage=10;
  const offset=()=>Math.floor(index/perPage)*perPage;
  const top=270+p.LIST_POS_Y;
  function drawMenu() {
    const r=list[index],offer=r && orderFor(bag,r.id);
    el.dataset.step=loading?"loading":choosing?"ingredient":"menu";
    el.setAttribute("aria-label",r?.name||"尚未取得食譜");
    ctx.clearRect(0,0,960,540);
    ctx.fillStyle="rgba(12,5,2,.4)";ctx.fillRect(0,0,960,540);
    const base=586;
    draw("MORLEY_BASE_1",base,270);
    draw("MORLEY_BASE",base,270);
    draw("MORLEY_BASE_ADD",base,270);
    if (r) {
      for (let i=offset();i<Math.min(offset()+perPage,list.length);i++) {
        const row=list[i],y=top+(i-offset())*p.DISHNAME_LINE_SIZE_Y;
        if (i===index) draw("SELECT_1",base,y+135);
        text(row.original,480+p.LIST_POS_X,y,21,orderFor(bag,row.id)?"#402012":"#966953",178,"center");
      }
      draw("DISH_BASE",300,250);
      draw(r.menu,137,142,1.38);
      text(r.original,123,199,27);
      const header=choosing?"背包":"食材";
      text(header,125,249,20);
      const names=r.ingredients.map(id=>data.ingredientNames[id]);
      text(names.join("　"),195,249,19,offer?"#432217":"#922315",320);
      const bonus=r.bonus[bag.meals[r.id]||0]||0;
      text("EXP    "+r.exp,125,313,21);
      if (bonus) {
        draw("BONUS",312,304);
        text("+"+bonus,355,313,21,"#862621");
      }
      text("HP MAX  +"+r.maxHp+"　　　 HP  +"+r.heal,125,357);
      if (r.takeout) draw("TAKEOUT",475,186,1.4);
      text((index+1)+" / "+list.length,748,463,17,"#51271a",160,"center");
    } else text("尚未取得食譜",748,230,20,"#572c16",210,"center");
    const hint=error || (loading?"準備料理…":!r?"":!offer?"食材不足":choosing?"F　使用背包中的食材":"↑ ↓　選擇料理　　 F　決定");
    const bottom=(hint+"　　　 K　返回").trim();
    ctx.shadowBlur=6;ctx.shadowColor="black";
    text(bottom,480,516,20,"#fff0ca",900,"center");
    if (lesson && choosing) {
      const msg=id=>lesson.messages.find(m=>m.id===id).text.replaceAll("@#(100)"," F ");
      const lines=[msg(187).replace("\n",""),msg(188).replace("\n","")];
      ctx.fillStyle="rgba(16,8,4,.82)";ctx.fillRect(55,9,500,62);
      lines.forEach((line,i)=>text(line,305,33+i*25,17,"#ffe9bf",470,"center"));
    }
    ctx.shadowBlur=0;
  }
  function select(i) {
    if (!list.length || loading || choosing) return;
    index=(i+list.length)%list.length;
    play("select");error="";drawMenu();
  }
  function close() {el.remove();callbacks.panel(null);}
  function key(code) {
    if (loading) return;
    if (back.includes(code)) {
      play("cancel");
      if (!choosing) return close();
      choosing=false;error="";drawMenu();
    } else if (["ArrowDown","KeyS","ArrowRight"].includes(code)) select(index+1);
    else if (["ArrowUp","KeyW","ArrowLeft"].includes(code)) select(index-1);
    else if (confirm.includes(code)) {
      const r=list[index];
      if (!r) return close();
      if (!orderFor(bag,r.id)) {play("cancel");return;}
      play("confirm");
      if (!choosing) {choosing=true;drawMenu();return;}
      loading=true;drawMenu();
      k.order(r).then(close).catch(e=>{
        console.warn("kitchen",e);
        loading=false;error="讀取失敗，請重試";drawMenu();
      });
    }
  }
  el.onclick=e=>{
    if (drag===null) return;
    const rect=el.getBoundingClientRect(),x=960*(e.clientX-rect.left)/rect.width,y=540*(e.clientY-rect.top)/rect.height;
    if (x<45 || x>920 || y>480 && x>=570) return key("Escape");
    if (x>580 && y>=top-24 && y<top+perPage*p.DISHNAME_LINE_SIZE_Y && !choosing) {
      const i=offset()+Math.floor((y-top+24)/p.DISHNAME_LINE_SIZE_Y);
      if (i!==index && list[i]) return select(i);
    }
    key("Enter");
  };
  let drag;
  el.onpointerdown=e=>{drag=e.clientY;};
  el.onpointerup=e=>{
    if (drag!=null && Math.abs(e.clientY-drag)>el.clientHeight*.055) {
      select(index-Math.sign(e.clientY-drag));
      drag=null;
    }
  };
  el.onpointercancel=()=>{drag=null;};
  el.onwheel=e=>select(index+Math.sign(e.deltaY));
  document.body.append(el);
  drawMenu();
  return {key};
}
