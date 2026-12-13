// Navigation and transaction controller. All input sources go through key()
// or the equivalent hit regions on the game panels.
import {goods,heldItems,quote,trade,transfer} from "./trade.js";
import {categoryIndex} from "./ring-view.js";
import {dedicated} from "./loot.js";
import {playCue,warmCues} from "./sfx.js";
import {ShopView} from "./shop-view.js";

let pending;
export function loadShopUI(version) {
  if (!pending) pending=(async()=>{
    const root=new URL("../../data/web/",import.meta.url);
    const r=await fetch(new URL("shops/ui.json",root).href+version);
    if (!r.ok) throw Error("shop interface "+r.status);
    const ui=await r.json();
    if (ui.schema!=="odin-sphere-port/shop-ui@1") throw Error("shop interface schema");
    const atlas=new Image();
    atlas.src=new URL(ui.atlas,root).href+version;
    await atlas.decode();
    return {ui,atlas,version};
  })().catch(e=>{pending=null;throw e;});
  return pending;
}

const cycle=(n,max)=>max?(n+max)%max:0;
const slots=[1,2,3,4,5,6,7,249,245,246,247,248];
export function vendorPose(actor,...groups) {
  if (!actor) return;
  const names=groups.map(g=>g.split("|").find(k=>actor.anims[k])).filter(Boolean);
  const play=()=>{
    actor.onEnd=null;
    const k=names.shift();
    if (!k) return;
    actor.play(k,{restart:true,loop:names.length===0});
    if (names.length) actor.onEnd=play;
  };
  play();
}
export class Shop {
  constructor(ctx,assets) {
    this.paging=true;
    this.ctx=ctx;
    this.ui=assets.ui;
    this.page=[0,0];
    this.cart=new Map();
    this.marks=new Set();
    this.time=this.main=this.side=this.cursor=this.head=this.index=this.ticks=this.boxIndex=0;
    this.mode=ctx.store?"main":"opening";
    this.ready=0;
    this.view=new ShopView(this,assets);
    warmCues(Object.values(this.ui.cues));
    if (ctx.store) {
      this.sound("open");
      vendorPose(ctx.actor,"WELCOME_A|IDLE_SEEK","SHOW_A|SHOW|IDLE");
    } else {
      const {actor,spec}=ctx.crate;
      vendorPose(actor,spec.open,spec.opened);
      this.ready=actor.anims[spec.open].frames;
    }
    this.refresh();
  }
  sound(name){playCue(this.ui.cues[name],.35);}
  get selling(){return this.mode==="sell" || this.mode==="sellBox";}
  get box(){return this.boxIndex?this.ctx.boxes[this.boxIndex].contents:this.ctx.bag.box;}
  get total(){return this.rows.reduce((s,r)=>s+(this.cart.get(r.key)||0)*r.price,0);}
  get current(){
    if (this.mode==="buy") return this.rows[this.index];
    if (this.ring) return this.circle[this.ringIndex];
    if (this.mode==="box" || this.selling) return this.grid?.[this.side][this.cursor];
  }
  refresh() {
    const {bag,store,discount}=this.ctx;
    this.rows=this.mode==="buy"?goods(bag,store,discount):this.selling?heldItems(bag,this.side?this.box:null):[];
    this.index=Math.min(this.index,Math.max(0,this.rows.length-1));
    this.head=Math.max(0,Math.min(this.head,this.rows.length-5));
    if (this.mode==="box" || this.selling) {
      this.grid=[null,this.box].map((box,side)=>{
        const items=heldItems(bag,box);
        const display=[];
        for (const it of items) if (!dedicated(it.item.id))
          for (let i=0;i<it.limit;i++) display.push({...it,ordinal:i+1});
        // Equipped duplicates still occupy slots but cannot be selected for trade.
        if (!side) for (const key of bag.equipped) if (key)
          display.push({key,item:bag.item(key),worn:true,price:0,limit:0});
        const stacks=slots.map(id=>items.find(it=>it.item.id===id));
        if (!side && this.mode==="sell") {
          const all=display.concat(stacks.filter(Boolean));
          for (const [i,row] of all.entries()) {
            row.page=i<display.length?Math.floor(i/32):0;
            row.cell=i<display.length?i%32:32+stacks.indexOf(row);
          }
          this.circle=all.sort((a,b)=>categoryIndex(a.item)-categoryIndex(b.item));
        }
        const start=this.page[side]*32;
        const result=Array.from({length:32},(_,i)=>display[start+i]);
        return result.concat(stacks);
      });
    }
    this.view.draw();
  }
  frame(n) {
    this.time+=n;this.ticks+=n;
    if (this.mode==="opening" && this.ticks>=this.ready) {
      this.mode="box";this.ticks=0;this.sound("open");this.refresh();
    }
    if (this.mode==="closing" && this.ticks>=(this.release??10)) {
      this.view.close();
      if (this.paid) this.ctx.deliver(this.paid);
      this.ctx.finish(!!this.paid);
      return;
    }
    this.ctx.animate(n);
    this.view.draw();
  }
  message(id) {
    this.sound("error");
    this.warning=this.ui.messages[id]||"無法儲存，交易已取消。";
  }
  clearCart(){this.cart.clear();this.marks.clear();}
  marked(row){return row.ordinal && this.marks.has(row.key+":"+row.ordinal);}
  selectRing(i){
    if (!this.ring) return;
    if (this.ringIndex===i) this.toggle(this.current);
    else {this.ringIndex=i;this.sound("move");}
  }
  swapDisplay(){
    if (this.ring) {
      const row=this.current;
      this.cursor=row?.cell??0;
      this.page[0]=row?.page??0;
    } else this.ringIndex=Math.max(0,this.circle.indexOf(this.current));
    this.ring=!this.ring;
    this.refresh();this.sound("move");
  }
  switchTo(mode,silent=false) {
    if ((mode==="box" || mode==="sellBox") && !this.ctx.hasBox) {
      this.sound("error");return;
    }
    if (mode==="exit") {
      this.sound("close");
      this.closingFrom=this.mode;
      this.mode="closing";this.ticks=0;
      return;
    }
    if (!silent) this.sound(mode==="main"?"cancel":"confirm");
    this.mode=mode;
    this.ring=false;this.clearCart();
    this.ticks=this.index=this.head=this.cursor=this.boxIndex=0;
    this.side=Number(mode==="sellBox");
    this.page=[0,0];
    this.refresh();
    const {actor,crate}=this.ctx;
    if (mode==="box" && actor) vendorPose(crate.actor,crate.spec.open,crate.spec.opened);
    if (mode==="main" && crate && crate.actor.animName!==crate.spec.idle)
      vendorPose(crate.actor,crate.spec.close,crate.spec.idle);
    if (mode==="buy") vendorPose(actor,"SHOW_SEEK|IDLE_SEEK","SEEK","SEEK_SHOW_A|SEEK_SHOW","SHOW_A|SHOW|IDLE");
    if (mode==="main" || this.selling) vendorPose(actor,"SHOW_A|SHOW|IDLE");
  }
  selectMain(i) {
    this.main=i;
    this.switchTo(["buy","sell","box","exit"][i]);
  }
  change(row,delta) {
    if (!row || row.worn) return this.sound("error");
    const n=(this.cart.get(row.key)||0)+delta;
    if (n<0 || n>row.limit) return this.sound("error");
    if (this.selling && delta>0 &&
        [...this.cart.values()].reduce((s,x)=>s+x,0)>=this.ctx.bag.source.prices.sellLimit) return this.message(143);
    if (this.selling) {
      if (row.ordinal) this.marks[delta>0?"add":"delete"](row.key+":"+row.ordinal);
      else if (delta<0) {
        const k=[...this.marks].reverse().find(k=>k.startsWith(row.key+":"));
        if (k) this.marks.delete(k);
      }
    }
    if (n) this.cart.set(row.key,n);
    else this.cart.delete(row.key);
    this.sound("move");
  }
  toggle(row) {
    const n=this.cart.get(row?.key)||0;
    this.change(row,(row?.ordinal?this.marked(row):n===row?.limit)?-1:1);
  }
  review() {
    if (!this.cart.size) {
      if (!this.current || this.current.worn) return this.sound("error");
      this.cart.set(this.current.key,1);
      if (this.current.ordinal) this.marks.add(this.current.key+":"+this.current.ordinal);
    }
    const q=quote(this.ctx,this.mode,this.cart);
    if (q.error) return this.message(q.error);
    this.prompt={total:q.total,yes:true};this.sound("confirm");
  }
  confirm() {
    const {total}=this.prompt;
    this.prompt=null;
    const result=trade(this.ctx,this.mode,this.cart,total);
    if (result.error) return this.message(result.error);
    this.clearCart();
    this.sound("trade");
    const {actor}=this.ctx;
    if (this.mode==="buy") {
      // Close the panels, extend the vendor's hand, then release all items
      // together. The final ground coordinates are already in the save.
      this.paid=result.drops;
      this.release=(actor.anims.SHOW_A_PAYMENT_A||actor.anims.SHOW_PAYMENT).frames+31;
      vendorPose(actor,"SHOW_A_PAYMENT_A|SHOW_PAYMENT","PAYMENT_A|PAYMENT");
      this.switchTo("exit");
    } else {
      this.switchTo("main",true);
      vendorPose(actor,"SHOW_THANKS","THANKS_A|THANKS|THANKS_TALK_1","SHOW_A|SHOW|IDLE");
    }
  }
  moveOne() {
    const row=this.current;
    if (!row || row.worn) return this.sound("error");
    const save=next=>this.ctx.persistBox(this.boxIndex,next);
    let attempted=false;
    if (!transfer(this.ctx.bag,row.key,!this.side,box=>{attempted=true;return save(box);},this.boxIndex?this.box:null)) {
      if (attempted) this.message("save");
      else this.sound("error");
      return;
    }
    this.sound("confirm");this.refresh();
  }
  movePage(delta) {
    const count=this.side?4:Math.ceil(this.ctx.bag.capacity/32);
    this.page[this.side]=cycle(this.page[this.side]+delta,count);
    this.sound("move");this.refresh();
  }
  flip() {
    if (this.selling) return this.switchTo(this.side?"sell":"sellBox");
    this.side=1-this.side;this.sound("move");this.refresh();
  }
  choose(index) {
    this.index=cycle(index,this.rows.length);
    this.head=Math.min(this.index,Math.max(this.head,this.index-4));
    this.sound("move");
  }
  moveGrid(dx,dy) {
    const base=[0,8,16,24,32,39,44];
    const i=base.findLastIndex(n=>n<=this.cursor),col=this.cursor-base[i];
    if (dx) {
      const n=base[i+1]-base[i];
      if (this.mode==="box" && (this.side===0 && dx>0 && col===n-1 || this.side===1 && dx<0 && col===0)) this.side=1-this.side;
      this.cursor=base[i]+cycle(col+dx,n);
    } else {
      const j=cycle(i+dy,6);
      this.cursor=base[j]+Math.min(col,base[j+1]-base[j]-1);
    }
    this.sound("move");
  }
  key(code) {
    if (this.mode==="closing" || this.mode==="opening") return;
    const back=["Escape","KeyK","Backspace"].includes(code);
    const ok=["Enter","Space","KeyF"].includes(code);
    const x=Number(["KeyD","ArrowRight"].includes(code))-Number(["KeyA","ArrowLeft"].includes(code));
    const y=Number(["KeyS","ArrowDown"].includes(code))-Number(["KeyW","ArrowUp"].includes(code));
    const mark=code==="KeyJ" || code==="KeyX";
    if (this.warning) {this.warning=null;this.sound("cancel");}
    else if (this.prompt) {
      if (x||y) {this.prompt.yes=!this.prompt.yes;this.sound("move");}
      else if (back || ok&&!this.prompt.yes) {this.prompt=null;this.sound("cancel");}
      else if (ok) this.confirm();
    } else if (back) {
      if (this.cart.size) {this.clearCart();this.sound("cancel");}
      else this.switchTo(this.mode==="main" || !this.ctx.store?"exit":"main");
    } else if (this.mode==="main") {
      if (y) {this.main=cycle((this.main||0)+y,4);this.sound("move");}
      else if (ok||mark) this.selectMain(this.main||0);
    } else if (this.mode==="buy") {
      if (y) this.choose(this.index+y);
      else if (x) this.change(this.current,x);
      else if (code==="KeyQ" || code==="KeyE") this.choose(this.index+(code==="KeyQ"?-5:5));
      else if (ok||mark) this.review();
    } else if (this.mode==="sell" && code==="KeyC") this.swapDisplay();
    else if (this.ring && (x||y || code==="KeyQ" || code==="KeyE")) {
      const n=this.circle.length;
      const sign=x||y||(code==="KeyQ"?-1:1);
      const category=this.current && categoryIndex(this.current.item);
      for (let i=0;i<n;i++) {
        this.ringIndex=cycle(this.ringIndex+sign,n);
        if (x || y || category!==categoryIndex(this.current.item)) break;
      }
      this.sound("move");
    } else if (x||y) this.moveGrid(x,y);
    else if (code==="KeyQ" || code==="KeyE" || code==="KeyL") this.movePage(code==="KeyQ"?-1:1);
    else if (code==="KeyI" || code==="Tab") this.flip();
    else if (this.selling) {
      if (mark) this.toggle(this.current);
      else if (ok) this.review();
    } else if ((code==="KeyT" || code==="KeyC") && this.ctx.boxes.length>1) {
      this.boxIndex=cycle(this.boxIndex+1,this.ctx.boxes.length);
      this.page[1]=0;this.sound("move");this.refresh();
    } else if (ok||mark) this.moveOne();
    this.view.draw();
  }
}
