import {playCue,play} from "./sfx.js";
import {actionKey} from "./settings.js";
import {quoteMeal,restaurantMenu} from "./village.js";

// GUI/RESD_Kitchin. Each restaurant has its own paper, illuminated heading,
// bookmarks and hand-lettered dish names. All controls share canvas bounds.
export function diningMenu(k) {
  const {data,bag,dishes,art,service,chapter,spec,callbacks}=k;
  const menu=restaurantMenu(dishes,service,chapter);
  const el=document.createElement("canvas");
  el.width=960;el.height=540;el.id="cookMenu";el.setAttribute("role","dialog");
  document.body.append(el);
  const ctx=el.getContext("2d"),p=data.params;
  const per=8,base=578,top=270+p.LIST_POS_Y+24,dy=p.DISHNAME_LINE_SIZE_Y;
  let mode="list",error="",yes=true;
  const id=()=>menu[k.cursor];
  const start=()=>Math.floor(k.cursor/per)*per;
  function sprite(key,x,y,scale=1) {
    const [u,v,w,h,dx,dy,r]=art.frames[key]||data.frames[key];
    ctx.drawImage(art.frames[key]?k.extra:k.atlas,u,v,w,h,x+dx*scale,y+dy*scale,w/r*scale,h/r*scale);
  }
  function text(s,x,y,size=19,color="#fff3cd",width=400,align="left") {
    ctx.save();
    ctx.font="bold "+size+"px Georgia,'Songti SC','Noto Serif CJK SC',serif";
    ctx.fillStyle=color;
    if (mode==="list" || y>400) {ctx.shadowBlur=4;ctx.shadowColor="#100805";ctx.shadowOffsetY=1;}
    ctx.textAlign=align;
    ctx.fillText(s,x,y,width);ctx.restore();
  }
  const cue=key=>playCue(art.cues[key][0].cue);
  function draw(){
    const r=data.recipes[id()],row=dishes.recipes[id()];
    el.dataset.step=mode;
    el.dataset.recipe=r.id;
    el.dataset.count=menu.length;
    el.setAttribute("aria-label",[k.room.label,r.original,error].filter(Boolean).join("　"));
    ctx.clearRect(0,0,el.width,el.height);
    ctx.fillStyle="#0f090547";ctx.fillRect(0,0,960,540);
    for (let page=Math.ceil(menu.length/per)-1;page>=0;--page) {
      const i=page*4+(page===start()/per?1:2);
      sprite(spec.base+"_"+i,base,290);
      if (page===start()/per && menu.length>per) sprite("PAGE_A_"+(page+1),base,214);
    }
    sprite(spec.base,base,290);
    sprite(spec.base+"_ADD",base,290);
    for (let i=start();i<Math.min(start()+per,menu.length);i++) {
      const item=data.recipes[menu[i]],y=top+dy*(i-start());
      if (i===k.cursor) sprite("SELECT_1",base,y+147);
      ctx.globalAlpha=i===k.cursor?1:.81;
      const f=data.frames[item.menu];
      sprite(item.menu,base+101,y+6,Math.min(1,155*f[6]/f[2]));
      if (item.takeout) sprite("TAKEOUT",base+247,y-12,.7);
      ctx.globalAlpha=1;
    }
    sprite("PRICE_1",19,-82);
    ctx.save();
    ctx.translate(93,101);ctx.rotate(p.ICONGROUP_ROT_Z);
    for (const [i,coin] of dishes.coins.entries()) {
      const y=52*i,have=bag.coins[coin]||0,need=row.cost[coin]||0;
      ctx.drawImage(k.pictures[coin],-12,y-26,38,38);
      text(bag.item(coin).name,36,y,17,"#ffefcf",109);
      text(need+" / "+have,209,y,18,need>have?"#ff9182":"#fff6de",70,"right");
    }
    ctx.restore();
    const shade=ctx.createLinearGradient(0,359,0,530);
    shade.addColorStop(0,"#0000");shade.addColorStop(.45,"#060303cf");shade.addColorStop(1,"#050201fa");
    ctx.fillStyle=shade;ctx.fillRect(0,359,960,181);
    text("‹　"+(1+Math.floor(k.cursor/per))+" / "+Math.ceil(menu.length/per)+"　›",base+170,463,17,"#ffefd2",160,"center");
    text(r.original+(r.takeout?"　"+data.messages[997]:""),57,430,26,"#ffda8a",478);
    if (r.takeout) {
      const name=bag.item(r.item);
      text(name.description?.split("\n")[0]||name.name,57,464,19,"#fff1d2",490);
    } else text("EXP  "+row.exp+"　　 最大HP ＋"+row.maxHp+"　　 HP恢復量  "+row.heal,57,464,19,"#fff1d2",490);
    if (mode!=="list") {
      ctx.fillStyle="#0a0507b8";ctx.fillRect(0,0,960,540);
      sprite("DISH_BASE",480,270,.80);
      const msg=data.messages[mode==="leave"?987:982];
      text(msg,480,241,25,"#49261d",355,"center");
      if (mode==="confirm") text(r.original,480,199,21,"#88351b",300,"center");
      for (let j=0;j<2;j++) {
        const x=414+j*132;
        if (yes===!j) sprite("SELECT_1",x-94,454);
        text(j?"否":"是",x,313,24,yes===!j?"#813119":"#51352b",70,"center");
      }
    }
    const finger=document.body.classList.contains("input-touch");
    const hint=mode!=="list"?(finger?"選擇　　　決定　　　返回":"← → 選擇　　　 F 決定　　　 K 返回"):
      error||(finger?"選擇料理　　 翻頁　　 決定　　 離開店裡":
        "↑ ↓ 選擇料理　　 "+actionKey("pageLeft")+" "+actionKey("pageRight")+" 翻頁　　 F 決定　　 K 離開店裡");
    text(hint,480,521,19,error?"#ffbd92":"#ffedbf",880,"center");
  }
  function change(n) {
    if (mode!=="list") {yes=!yes;play("select");}
    else {
      const old=start();
      k.cursor=(k.cursor+n+menu.length)%menu.length;
      if (old!==start()) cue("PRICE_3");
      else play("select");
      error="";
    }
    draw();
  }
  function close() {el.remove();callbacks.panel(null);}
  function key(code) {
    if (mode==="list" && ["KeyQ","KeyE"].includes(code)) {
      const page=(Math.floor(k.cursor/per)+(code==="KeyQ"?-1:1)+Math.ceil(menu.length/per))%Math.ceil(menu.length/per);
      return change(page*per-k.cursor);
    }
    if (["ArrowDown","KeyS","ArrowRight","KeyD"].includes(code)) return change(1);
    if (["ArrowUp","KeyW","ArrowLeft","KeyA"].includes(code)) return change(-1);
    if (["Escape","KeyK","Backspace"].includes(code)) {
      error="";
      mode=mode==="list"?"leave":"list";yes=true;
      play("cancel");draw();return;
    }
    if (!["KeyJ","KeyF","Space","Enter","KeyT"].includes(code)) return;
    if (mode!=="list" && !yes) return key("KeyK");
    if (mode==="leave") {cue("PRICE_4");close();k.leave();return;}
    const reason=mode==="list"?quoteMeal(bag,service,chapter,id()).error:k.select(id());
    if (reason) {
      mode="list";play("cancel");
      error=reason==="save"?"存檔失敗，未扣除硬幣。":(data.messages[reason]||dishes.messages[reason]).split("\n")[0];
    } else if (mode==="list") {
      mode="confirm";yes=true;error="";cue("SELECT_2");
    } else {
      cue("SELECT_3");close();return;
    }
    draw();
  }
  let down=null;
  el.onpointerdown=e=>{down=e.clientY;el.setPointerCapture(e.pointerId);};
  el.onpointercancel=()=>{down=null;};
  el.onpointerup=e=>{
    if (down===null) return;
    const rect=el.getBoundingClientRect(),x=(e.clientX-rect.left)*960/rect.width,y=(e.clientY-rect.top)*540/rect.height;
    const travel=(down-e.clientY)*540/rect.height;
    down=null;
    if (mode!=="list") {
      if (y>=275 && y<=356 && x>=337 && x<=623) {yes=x<480;key("Enter");}
      else key("KeyK");
      return;
    }
    if (Math.abs(travel)>30) {
      // One short flick should not crawl through a 20+ dish menu one row at
      // a time. Scale the swipe to the painted row height and repeat the
      // existing selection step, so keyboard, wheel and touch share one path.
      const steps=Math.min(8,Math.max(1,Math.round(Math.abs(travel)/Math.max(28,dy))));
      const sign=Math.sign(travel);
      for (let n=0;n<steps;n++) change(sign);
      return;
    }
    if (x>570 && y>=top-22 && y<=top+dy*per-22) {
      const i=start()+Math.floor((y-top+22)/dy);
      if (i>=menu.length) return;
      if (i!==k.cursor) return change(i-k.cursor);
      return key("Enter");
    }
    if (x>570 && y>420 && y<489) return key(x>743?"KeyE":"KeyQ");
    if (y>485 && x<=658 && x>450) return key("Enter");
    if (y>485 && x<=450) return key(x<330?"KeyQ":"KeyE");
    if (x<55 || x>897 || y>485) key("KeyK");
  };
  el.onwheel=e=>{if (mode==="list") change(Math.sign(e.deltaY));};
  cue("PRICE_3");
  draw();
  return {key,paging:true};
}
