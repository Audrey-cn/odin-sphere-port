// Cook01/Cook02 are scripted on entering Area37/36. The player stays at
// the same table for subsequent orders. Maury's roaming kitchen has a
// different introduction, economy and exit but shares the bite animations.
import {Kitchen,pack,artwork,chair} from "./cooking.js";
import {payMeal} from "./village.js";
import {diningMenu} from "./village-menu.js";
import {narrate,stopVoice,playCue} from "./sfx.js";

async function image(path,V) {
  const img=new Image();
  img.src=new URL("../../data/web/"+path,import.meta.url).href+V;
  await img.decode();
  return img;
}
export class DiningRoom extends Kitchen {
  constructor(scene,bag,hero,load,callbacks,room,chapter) {
    super(scene,bag,hero,room.cook,-room.cook.y,false,load,callbacks);
    this.room=room;
    this.service=room.service;
    this.chapter=chapter;
    this.dishes=bag.source.dishes;
    this.art=bag.source.villageArt;
    this.spec=this.art.rooms[room.id];
    this.server=this.art.characters.find(c=>c.id===this.spec.server);
    this.pictures={};
    this.cursor=0;
  }
  async enter(V,stage,state) {
    const props=this.spec.props;
    const [chef,furniture,guest,food,takeout,atlas,extra,...coins]=await Promise.all([
      pack("village/"+this.spec.server,this.load),pack("village/"+this.spec.furniture,this.load),
      pack("cooking/"+this.hero,this.load),pack("cooking/"+this.service,this.load),
      pack("cooking/takeout",this.load),artwork(V),image("village/atlas.webp",V),
      ...this.dishes.coins.map(id=>image(this.bag.item(id).icon,V))
    ]);
    this.dishes.coins.forEach((id,i)=>this.pictures[id]=coins[i]);
    Object.assign(this,{guest,food,takeout,atlas,extra});
    // The object is a character-specific chair behind the player, but
    // the tabletop needs to occlude the guest's knees and sit under food.
    for (const p of props) {
      for (const l of stage.layers) if (l.index===p.index) l.group.visible=false;
      const table=p.key==="TABLE";
      this.actor(furniture,table?"TABLE":"CHAIR_"+chair[this.hero],p.x,p.y,table?650:200);
      if (table) {
        this.seatX=p.x;
        this.seatY=p.y;
      }
    }
    this.chef=this.actor(chef,"IDLE_E",this.x,this.y,300);
    this.chef.soundTrack=(clip,lo,hi)=>{
      const audio=this.callbacks.audio;
      if (!audio) return;
      const {x,y}=this.chef.group.position;
      audio.contact(x,y,true);
      for (const n of this.server.steps[clip]||[]) if (lo<n.frame && hi>=n.frame)
        audio.emit([n.frame,n.slot,null,n.level],clip);
    };
    this.caption=document.createElement("div");
    this.caption.id="serviceText";
    this.caption.hidden=true;
    document.body.append(this.caption);
    this.phase="enter";
    this.time=this.elapsed=this.speech=0;
    state.x=this.seatX-117;
    state.y=this.floor(state.x,this.seatX,this.seatY);
    this.speed=.4;
    this.callbacks.start();
    this.callbacks.walk(1,false);
  }
  near(){return false;}
  moveChef(x) {
    const pos=this.chef.group.position;
    pos.y=this.floor(x,pos.x,pos.y);
    pos.x=x;
  }
  say(id) {
    const row=this.dishes.dialogue[id];
    this.caption.textContent=row?.original||this.data.messages[id];
    this.caption.hidden=false;
    this.speech=Math.max(45,Math.ceil((row?.ms||1200)*.06));
    if (row?.voice) narrate(row.voice);
  }
  phaseTo(phase,clip) {
    this.phase=phase;
    this.time=0;
    if (clip) this.chef.play(clip);
  }
  open() {
    this.phaseTo("menu","IDLE_E");
    this.caption.hidden=true;
    this.callbacks.panel(diningMenu(this));
  }
  select(id) {
    const meal=payMeal(this.bag,this.service,this.chapter,id,this.callbacks.boost(),this.callbacks.commit);
    if (meal.error) return meal.error;
    this.meal=meal;
    this.recipe=this.data.recipes[id];
    this.phaseTo("accept","TALK_E");
    this.say(983);
  }
  leave() {
    this.say(986);
    this.phaseTo("thanks",this.meal?"TALK_E":"TALK_A");
  }
  tray() {
    const c=this.chef;
    const a=this.server.anchors[c.animName]?.find(p=>p.start<=c.frame && p.end>c.frame);
    if (a) this.dish.group.position.set(c.group.position.x+c.group.scale.x*a.x,c.group.position.y+a.y,0);
  }
  step(state,fast=false) {
    const a=this.player, c=this.chef;
    const end=a && a.frame+1>=a.anim.endFrame;
    const serverEnd=c.frame+1>=c.anim.endFrame;
    for (const actor of this.actors) if (actor.group.visible) actor.update(1);
    ++this.elapsed;
    const t=++this.time;
    if (this.speech && --this.speech===0) this.caption.hidden=true;
    if (this.phase==="enter") {
      if (t===80) {this.say(977);c.play("TALK_E");}
      if (!a) {
        const dx=this.seatX-state.x;
        const step=Math.min(dx,this.speed);
        this.speed=Math.min(2,this.speed+.4);
        const seated=dx<=step;
        state.y=seated?this.seatY:this.floor(state.x+step,state.x,state.y);
        state.x+=step;
        this.callbacks.walk(1,seated);
        if (seated) this.player=this.actor(this.guest,"_HT_SIT",this.seatX,this.seatY,410);
      } else if (end && a.animName==="_HT_SIT") a.play("_HT_SIT2");
      else if (end && a.animName==="_HT_SIT2") a.play("HT_SIT2");
      if (t>=80 && !this.speech && a?.animName==="HT_SIT2") {
        this.say(981);
        this.phaseTo("ask","TALK_E");
      }
      return;
    }
    if (this.phase==="ask") {
      if (!this.speech) this.open();
      return;
    }
    if (this.phase==="thanks") {
      if (this.speech) return;
      a.play("HT_SIT2_");
      this.phaseTo("rise",this.meal?"IDLE_E":"IDLE_A");
      return;
    }
    if (this.phase==="rise") {
      if (end) {
        if (a.animName==="HT_SIT2_") a.play("HT_SIT_");
        else {
          a.group.visible=false;
          this.phaseTo("exit");
          this.callbacks.walk(-1,false);
        }
      }
      return;
    }
    if (this.phase==="exit") {
      const x=Math.max(this.seatX-217,state.x-2);
      state.y=this.floor(x,state.x,state.y);
      state.x=x;
      this.callbacks.walk(-1,false);
      if (x<=this.seatX-217) {
        this.phaseTo("closing");
        this.callbacks.exit();
      }
      return;
    }
    if (this.phase==="closing" || this.phase==="menu") return;
    const {recipe:r}=this,p=this.data.params;
    if (this.phase==="accept") {
      if (!this.speech) {
        a.play("HT_SIT2_");
        this.speed=0;
        c.setFlip(-1);
        this.phaseTo("fetch","IDLE_A_MOVE_B");
      }
      return;
    }
    if (this.phase==="fetch") {
      if (c.animName==="IDLE_A_MOVE_B" && serverEnd) c.play("MOVE_B");
      this.speed=Math.min(5,this.speed+.4);
      this.moveChef(c.group.position.x+this.speed);
      if (c.group.position.x>=this.seatX+383) {
        playCue("ON_MEMORY_0820");
        c.setFlip(1);
        this.speed=0;
        this.phaseTo("serve",r.takeout?"MOVE_B":"MOVE_D");
        if (!r.takeout) {
          this.dish=this.actor(this.food,r.bites[0],this.x,this.y,730);
          this.tray();
        }
      }
      return;
    }
    if (a.animName==="HT_SIT2_" && end) a.play("HT_SIT");
    const pos=c.group.position;
    if (this.phase==="serve") {
      const goal=this.seatX+p.DISH_POS_X;
      this.speed=Math.min(3,this.speed+.2);
      this.moveChef(Math.max(goal,pos.x-this.speed));
      if (pos.x<=goal) this.phaseTo("present",r.takeout?"MOVE_B_IDLE_A":"MOVE_D_DISH");
      if (this.dish) this.tray();
      return;
    }
    if (this.phase==="present") {
      if (this.dish) this.tray();
      if (serverEnd) {
        this.say(984);
        this.phaseTo("wait",r.takeout?"TALK_E":"WAIT_1");
      }
      return;
    }
    if (this.phase==="wait") {
      if (this.dish) this.tray();
      if (this.speech) return;
      if (r.takeout) {
        this.dish=this.actor(this.takeout,r.bites[0],this.seatX+p.DISH_ADD_POS_X,this.seatY-p.DISH_ADD_POS_Y,730);
        this.phaseTo("pack","MOVE_B");
        c.setFlip(-1);
      } else this.phaseTo("place","DISH_1");
      return;
    }
    if (this.phase==="place") {
      this.tray();
      if (!serverEnd) return;
      const {dy,mercedesDy}=this.dishes.recipes[r.id];
      this.dish.group.position.set(this.seatX+p.DISH_ADD_POS_X,
        this.seatY-(this.hero==="mercedes"?mercedesDy:dy),0);
      this.phaseTo("served","DISH_2");
      this.beginMeal();
      return;
    }
    if (c.animName==="DISH_2" || c.animName==="MOVE_B") {
      const goal=this.seatX+p.DISH_POS_X+70;
      this.moveChef(Math.min(goal,pos.x+70/(c.animName==="MOVE_B"?50:c.anim.frames)));
      if (pos.x>=goal || serverEnd) {
        c.setFlip(1);
        c.play("IDLE_E");
      }
    }
    if (this.phase==="receipt") {
      if (end && a.animName==="_HT_SIT2") a.play("HT_SIT2");
      if (t>=110) {
        if (r.takeout) return this.open();
        this.say(985);
        this.phaseTo("ask","TALK_E");
      }
      return;
    }
    this.eatStep(t,end,fast);
  }
  leavePlate(){this.done();}
  done() {
    this.dish.dispose();
    this.actors.splice(this.actors.indexOf(this.dish),1);
    this.dish=null;
    this.player.play("_HT_SIT2");
    const m=this.meal;
    let text=m.name+"　EXP +"+m.xp+"　HP MAX +"+m.maxHp;
    if (m.takeout) {
      text=this.data.messages[994].replace("%s",m.name);
      if (m.gift) text+="　"+this.data.messages[995].replace("%s",this.bag.item(m.gift).name);
    }
    this.caption.textContent=text;
    this.caption.hidden=false;
    this.phaseTo("receipt");
  }
  dispose() {
    this.caption?.remove();
    stopVoice();
    super.dispose();
  }
}
