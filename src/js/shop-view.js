// Interface.mbs, objects 782–799 and MM_BAG / MM_ITEMBOX. Render in the
// source's 800 x 450 menu space; pointer hit areas use the same coordinates.
import {drawSellRing} from "./shop-ring.js";
import {displayItem} from "./trade.js";
import {packedSize} from "./loot.js";
import {actionKey} from "./settings.js";
const art=new Map();
const cream="#F4E7CA",gold="#EBCD8B";
const label=["購買","出售","道具箱","離開"];
const limit=(v,min,max)=>Math.min(max,Math.max(min,v));
const font='"Songti TC","Noto Serif CJK TC","STSong",serif';
const shorten=s=>String(s||"").replace(/@\/?[cZ](?:\(\d+\))?/g,"").replace(/\s*\n\s*/g,"　");

export class ShopView {
  constructor(shop,assets) {
    Object.assign(this,assets);
    this.shop=shop;
    this.light=new Set(this.ui.lighter);
    this.canvas=document.createElement("canvas");
    this.canvas.width=1600;this.canvas.height=900;
    this.c=this.canvas.getContext("2d");
    const el=this.el=document.createElement("section");
    el.id="shop";el.setAttribute("role","dialog");
    el.setAttribute("aria-modal","true");
    el.append(this.canvas);
    document.body.classList.add("shopping");document.body.append(el);
    el.oncontextmenu=e=>{e.preventDefault();shop.key("Escape");};
    this.canvas.onclick=e=>{
      const r=this.canvas.getBoundingClientRect();
      const x=(e.clientX-r.left)*800/r.width,y=(e.clientY-r.top)*450/r.height;
      // Expanded touch zones can overlap at their edges. Pick the zone whose
      // centre is nearest so a tap near a row's middle stays on that row.
      const hit=this.zones.filter(z=>Math.abs(x-z.x)<=z.w/2 && Math.abs(y-z.y)<=z.h/2)
        .sort((a,b)=>(x-a.x)**2+(y-a.y)**2-((x-b.x)**2+(y-b.y)**2))[0];
      if (hit) {hit.run();this.draw();}
    };
    this.canvas.onwheel=e=>{
      e.preventDefault();
      if (e.deltaY) shop.key(e.deltaY>0?"ArrowDown":"ArrowUp");
    };
  }
  close(){this.el.remove();document.body.classList.remove("shopping");}
  zone(x,y,w,h,run){
    // 44 px hit minimum in the canvas' local 800×450 space. Rows and footer
    // strips are ~31–44 px tall at phone-landscape sizes; the canvas remains
    // the visible artwork.
    const unit=this.unit||1,min=44*unit;
    this.zones.push({x,y,w:Math.max(w,min),h:Math.max(h,min),run});
  }
  sprite(name,x,y,scale=1,rotation=0) {
    const [u,v,w,h,dx,dy,res]=this.ui.frames[name];
    const c=this.c;
    c.save();c.translate(x,y);c.rotate(rotation);c.scale(scale,scale);
    if (this.light.has(name)) c.globalCompositeOperation="lighter";
    c.drawImage(this.atlas,u,v,w,h,dx,dy,w/res,h/res);
    c.restore();
  }
  item(it,x,y,size) {
    if (!it?.icon) return;
    const src="../../data/web/"+it.icon+this.version;
    if (!art.has(src)) {
      const i=new Image();
      // The shared image cache must not retain the first ShopView forever.
      i.onload=i.onerror=()=>{
        i.onload=i.onerror=null;
        if(i.naturalWidth && this.el.isConnected)this.draw();
      };
      art.set(src,i);i.src=src;
    }
    const img=art.get(src);
    if (!img.naturalWidth) return;
    const k=size/Math.max(img.naturalWidth,img.naturalHeight);
    const w=img.naturalWidth*k,h=img.naturalHeight*k;
    this.c.drawImage(img,x-w/2,y-h/2,w,h);
  }
  text(s,x,y,size=14,color=cream,align="left",width=760) {
    const c=this.c;
    c.save();
    c.font="bold "+size+"px "+font;
    c.textAlign=align;c.textBaseline="middle";
    c.lineJoin="round";c.strokeStyle="#100b07e8";c.lineWidth=2;
    c.strokeText(s,x,y,width);c.fillStyle=color;c.fillText(s,x,y,width);
    c.restore();
  }
  window(type,x,y,content) {
    const s=this.shop,c=this.c;
    const frames=this.ui.objects["SHOP_WINDOW_"+type+(s.mode==="closing"?"2":"0")].tracks[0].keys;
    const tick=s.mode==="closing"?s.ticks:type==="A"?s.time:s.ticks;
    const i=Math.max(0,frames.findLastIndex(f=>f.frame<=tick)),a=frames[i],b=frames[i+1]||a;
    const t=(tick-a.frame)/Math.max(1,b.frame-a.frame);
    const scale=a.scale[0]+(b.scale[0]-a.scale[0])*t;
    c.save();
    const ax=x+a.move[0],ay=y+a.move[1];
    c.translate(ax,ay);c.scale(scale,scale);c.translate(-ax,-ay);
    c.globalAlpha=limit((a.alpha+(b.alpha-a.alpha)*t)/255,0,1);
    this.sprite(type==="B" && !s.ctx.hasBox?"B1_LOCKED":type+"1",x,y);
    content();c.restore();
  }
  menu(mode) {
    const s=this.shop,{bag}=s.ctx,p=this.ui.params;
    const x=400+p.POS_X,y=225+p.POS_Y,scale=p.SUM_NUMBER_SCALE;
    this.window("A",x,y,()=>{
      const stats={GOLD:bag.money,BAG:bag.size+" / "+bag.capacity,
        BOX:s.ctx.hasBox?packedSize(bag.box)+" / "+bag.source.prices.box.base:"—"};
      for (const [key,v] of Object.entries(stats))
        this.text(v,x+p["SUM_"+key+"_POS_X"]*scale,y+p["SUM_"+key+"_POS_Y"]*scale,18,key==="GOLD"?gold:cream,"right",86);
    });
    if (mode==="main") this.window("B",x,y,()=>{
      this.sprite("B_CURSOR0"+(s.time%60<30?"":"_ALT"),x,y+s.main*p.SELECT_CURSOR_OFS_Y);
      for(let i=0;i<4;i++)this.zone(x+112,y-112+i*p.SELECT_CURSOR_OFS_Y,108,31,()=>s.selectMain(i));
    });
    if (mode==="buy") this.window("C",x,y,()=>{
      const dy=p.LIST_LINESIZE_Y*p.LIST_SCALE;
      for(let i=0;i<5;i++) {
        const index=i+s.head,row=s.rows[index];
        if (!row) break;
        const selected=s.index===index;
        const top=y+p.LIST_POS_Y+i*dy;
        if (selected) this.sprite("C_CURSOR0"+(s.time%60<30?"":"_ALT"),x,y+dy*i);
        const n=s.cart.get(row.key)||0;
        const left=x+p.LIST_POS_X;
        this.item(row.item,left,top+12,39);
        this.text(displayItem(row.item),left+30,top+2,15,selected?gold:cream,"left",181);
        const priceY=top+23;
        const accent=n?gold:cream;
        this.text(row.price+" G",left+58,priceY,15,row.price>bag.money?"#ff8f81":cream,"right",56);
        this.text("×",left+73,priceY,12);
        this.text("‹",left+95,priceY,20,selected?gold:cream,"center");
        this.text(n,left+117,priceY,17,accent,"center");
        this.text("›",left+139,priceY,20,selected?gold:cream,"center");
        this.text("=",left+161,priceY,14);
        this.text(n*row.price+" G",left+222,priceY,15,accent,"right",57);
        const units=stock=>Object.keys(stock).reduce((sum,k)=>sum+(bag.item(k).id===row.item.id?stock[k]:0),0);
        this.text(units(bag.carried),x+155,top,12,cream,"right",22);
        this.text(s.ctx.hasBox?units(bag.box):"–",x+155,top+23,12,cream,"right",22);
        this.zone(x-12,top+10,310,dy,()=>s.choose(index));
        for (const sign of [-1,1]) this.zone(left+117+sign*23,priceY,45,34,()=>{
          s.index=index;s.change(row,sign);
        });
      }
      if (s.rows.length>5) {
        const f=s.index/(s.rows.length-1);
        this.sprite("C_SLIDER",x,y);
        this.sprite("C_SLIDER_GLOW",x,y+f*this.ui.sliderDelta);
        this.sprite("C_SLIDER_KNOB",x,y+f*this.ui.sliderDelta);
        for (const sign of [-1,1]) {
          if (sign<0?!s.head:s.head+5>=s.rows.length) continue;
          this.sprite((sign<0?"C_ARROW_UP":"C_ARROW_DOWN")+(s.time%40<20?"":"_ALT"),x,y);
          this.zone(x,y+sign*130,96,24,()=>s.choose(s.index+sign));
        }
      }
      this.text(s.total+" G",x+p.TOTAL_PRICE_POS_X,y+p.TOTAL_POS_Y,17,s.total>bag.money?"#ff8f81":gold,"right",105);
    });
    if (mode==="sell" || mode==="sellBox") this.window("D",x,y,()=>{
      let i=0;
      for (const row of s.rows) for(let n=0;n<(s.cart.get(row.key)||0);n++) {
        const [dx,dy]=this.ui.sellSlots[i++];
        this.item(row.item,x+dx,y+dy,48);
        this.zone(x+dx,y+dy,54,59,()=>s.change(row,-1));
      }
      this.text((s.current?.price??0)+" G",x+p.SELL_PRICE_POS_X,y+p.SELL_POS_Y,17,cream,"right",91);
      this.text(s.total+" G",x+p.TOTAL_PRICE_POS_X,y+p.TOTAL_POS_Y,17,gold,"right",100);
    });
  }
  grid(side,sell) {
    const s=this.shop,c=this.c,ui=this.ui,b=s.ctx.bag,ed=ui.itemEdit;
    const hero=side?s.ctx.boxes[s.boxIndex].id:s.ctx.hero;
    const name=side?"MM_ITEMBOX_2":ui.bags[hero],active=side===s.side;
    const scale=sell?ui.params.SELLBAG_SCALE:active?ed.INPUT_SCALE:ed.OUTPUT_SCALE;
    const x=400+(sell?ui.params.SELLBAG_POS_X:(side?1:-1)*(active?ed.INPUT_POS_X:ed.OUTPUT_POS_X));
    const y=225+(sell?(side?ui.params.SELLBOX_POS_Y:ui.params.SELLBAG_POS_Y):ed.ITEMBAG_POS_Y);
    const page=s.page[side],capacity=side?b.source.prices.box.base:b.capacity;
    const digits=ui.digits[name],width=digits.length/2;
    const stock=side?s.box:b.carried;
    const counts=String(packedSize(stock)).padStart(width," ")+String(capacity).padStart(width,"0");
    c.save();c.translate(x,y);c.scale(scale,scale);
    this.sprite(name,0,0);
    this.sprite(name+"_"+(page+1),0,0);
    digits.forEach(([dx,dy],i)=>{
      if (counts[i]!==" ") this.sprite((i<width?"DIGIT_":"DIGIT_MAX_")+counts[i],dx,dy);
    });
    const slots=[...ui.slots,...ui.seedSlots,...ui.mandragoraSlots];
    slots.forEach(([dx,dy],i)=>{
      const row=s.grid[side][i],count=s.cart.get(row?.key)||0;
      if (active && s.cursor===i) {
        this.sprite("BAG_CURSOR_A",dx,dy,ui.itemBag.CURSOR_SCALE,-s.time*Math.PI/60);
      }
      if (i<32 && i+page*32>=capacity) {
        c.fillStyle="#0c0809aa";c.fillRect(dx-21,dy-19,42,38);
        this.text("×",dx,dy,15,"#83725a","center");
      }
      if (row) {
        this.item(row.item,dx,dy,i>=32?35:42);
        if (i>=32) this.text(row.limit,dx+18,dy+13,16,gold,"right");
        if (row.worn) this.sprite("EQU",dx+ui.equipOffset[0],dy+ui.equipOffset[1]);
        else if (count && (!row.ordinal || s.marked(row))) this.text(i<32?"✓":"−"+count,dx-18,dy-11,17,gold);
      } else if (i>=32 || page*32+i<capacity) this.sprite("MARU",dx,dy,ui.itemScale+ui.emptyExtraScale);
      this.zone(x+scale*dx,y+scale*dy,(i>=32?43:54)*scale,45*scale,()=>{
        const same=side===s.side && s.cursor===i;
        s.side=side;s.cursor=i;
        if (same && row) s.key(sell?"KeyJ":"Enter");
        else s.sound("move");
      });
    });
    c.restore();
    if (capacity>32) this.zone(x+scale*146,y-scale*188,170*scale,26,()=>{
      s.side=side;s.movePage(1);
    });
  }
  // The shop's interaction plane is a single canvas. Ink the return
  // marker in that same coordinate space without moving its hit zone.
  returnTag(x,width) {
    const c=this.c,w=width/2;
    c.save();c.translate(x,433);
    c.fillStyle="#2A171B";c.strokeStyle="#B99760";c.lineWidth=.7;
    c.beginPath();c.moveTo(-w,0);c.lineTo(-w+10,-13);c.lineTo(w,-13);
    c.lineTo(w-5,0);c.lineTo(w,13);c.lineTo(-w+10,13);c.closePath();
    c.fill();c.stroke();
    c.setLineDash([3,3]);c.strokeStyle="#EBCD8B99";
    c.beginPath();c.moveTo(-w+12,-10);c.lineTo(w-5,-10);
    c.moveTo(-w+12,10);c.lineTo(w-5,10);c.stroke();
    c.translate(-w+12,0);c.rotate(Math.PI/4);
    c.fillStyle="#EBCD8B";c.fillRect(-3,-3,6,6);
    c.restore();
  }
  footer(mode) {
    const s=this.shop,c=this.c;
    const it=s.current?.item;
    const hint=mode==="main"?label[s.main]:it?
      (mode==="buy"?"":displayItem(it)+"　")+shorten(it.description):
      mode==="box"?"選擇要存放或取出的道具。":"";
    const bg=c.createLinearGradient(0,380,0,450);
    bg.addColorStop(0,"#1B101A00");bg.addColorStop(.38,"#1B101Aea");bg.addColorStop(1,"#1B101A");
    c.fillStyle=bg;c.fillRect(0,380,800,70);
    this.text(hint,400,407,14,cream,"center",744);
    let commands=[];
    // A finger UI keeps the same tappable zones but shows Chinese labels only.
    const finger=document.body.classList.contains("input-touch");
    const pages=actionKey("pageLeft")+" "+actionKey("pageRight")+" 翻頁";
    const pagesText=finger?"翻頁":pages;
    if (mode==="buy") commands=[[finger?"數量":"← → 數量","ArrowRight"],[pagesText,"KeyE"]];
    if (s.selling) {
      commands=[[finger?"一併出售":"J 一併出售","KeyJ"]];
      if (s.ctx.hasBox) commands.push([finger?"背包":"I "+(s.side?"背包":"道具箱"),"KeyI"]);
    }
    if (mode==="sell") commands.push([finger?"背包式":"C "+(s.ring?"背包式":"道具環式"),"KeyC"]);
    if (mode==="box") {
      commands=[[finger?"交換":"I 交換","KeyI"],[pagesText,"KeyE"]];
      if (s.ctx.boxes.length>1) commands.push([finger?s.ctx.boxes[s.boxIndex].name:"T "+s.ctx.boxes[s.boxIndex].name,"KeyT"]);
    }
    commands.push([finger?(mode==="box"?"移動道具":"決定"):"F "+(mode==="box"?"移動道具":"決定"),"Enter"],
      [finger?(mode==="main"?"離開":"取消"):"K "+(mode==="main"?"離開":"取消"),"Escape"]);
    const step=Math.min(145,785/commands.length);
    commands.forEach(([name,key],i)=>{
      const x=400+step*(i-(commands.length-1)*.5);
      if (key==="Escape") this.returnTag(x,step-12);
      this.text(name,x,434,14,key==="Escape"?cream:gold,"center",step-8);
      this.zone(x,432,step-2,36,()=>s.key(key));
    });
  }
  prompt() {
    this.zones=[];
    const s=this.shop,c=this.c;
    this.zones=[];
    const message=s.warning||this.ui.messages[s.mode==="buy"?141:142];
    c.fillStyle="#0b061268";c.fillRect(0,0,800,450);
    const bg=c.createLinearGradient(0,159,0,292);
    bg.addColorStop(0,"#1B101AF2");bg.addColorStop(.55,"#2A171BFA");bg.addColorStop(1,"#1B101AF5");
    c.fillStyle=bg;c.fillRect(0,159,800,132);
    c.fillStyle="#B99760";c.fillRect(0,159,800,1);c.fillRect(0,290,800,1);
    const lines=message.split("\n");
    lines.forEach((line,i)=>this.text(line,400,193+23*(i-(lines.length-1)*.5),18,cream,"center",738));
    if (s.prompt) this.text(s.prompt.total+" G",400,223,20,gold,"center");
    for (const yes of s.prompt?[true,false]:[true]) {
      const x=s.prompt?400+(yes?-75:75):400;
      const active=s.prompt?s.prompt.yes===yes:true;
      if (active) this.sprite("B_CURSOR0",x-112,260+112);
      this.text(s.warning?"確定":yes?"是":"否",x,260,17,active?gold:cream,"center");
      this.zone(x,260,143,47,()=>{if(s.prompt)s.prompt.yes=yes;s.key("Enter");});
    }
  }
  draw() {
    const s=this.shop,c=this.c;
    const mode=s.mode==="closing"?s.closingFrom:s.mode;
    this.zones=[];
    const cr=this.canvas.getBoundingClientRect();
    this.unit=cr.height?450/cr.height:1;
    c.setTransform(2,0,0,2,0,0);c.clearRect(0,0,800,450);
    if (mode!=="opening" && !(s.mode==="closing" && s.ticks>=10)) {
      if (mode==="box") {
        this.grid(1-s.side,false);this.grid(s.side,false);
        const dir=s.side?-1:1;
        const {ARROW_POS_X:x,ARROW_POS_Y:y}=this.ui.itemEdit;
        this.sprite(s.time%40<20?"ARROW_A":"ARROW_A_ALT",400+dir*x,225+y,1,s.side?Math.PI:0);
        this.zone(400+dir*x,225+y,44,48,()=>s.key("KeyI"));
      } else {
        this.menu(mode);
        if (s.selling) {
          if (s.ring) drawSellRing(this,s.circle,s.ringIndex);
          else this.grid(s.side,true);
        }
      }
      if (s.mode!=="closing") this.footer(mode);
      if (s.warning||s.prompt) this.prompt();
    }
    if (s.mode==="closing") this.zones=[];
    const info=s.warning?"warning":s.prompt?"confirm":s.mode;
    const attrs={mode:info,display:s.ring?"ring":"grid",store:String(s.ctx.store?.index??""),side:String(s.side),
      item:String(s.current?.item.id??""),total:String(s.total),selected:String(mode==="main"?s.main:mode==="buy"?s.index:s.ring?s.ringIndex:s.cursor)};
    for (const [k,v] of Object.entries(attrs)) if(this.el.dataset[k]!==v)this.el.dataset[k]=v;
    const title=(mode==="main"?label[s.main]:s.current?.item.name)||"道具箱";
    if(this.el.ariaLabel!==title) this.el.setAttribute("aria-label",title);
  }
}
