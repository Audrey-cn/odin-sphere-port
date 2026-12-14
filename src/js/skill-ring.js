import {modeKey,subscribe,modalScope} from "./input-mode.js";
import {actionKey} from "./settings.js";
import {syncShortcut,disposeRing} from "./ring-view.js";
// Battle list (manual p.25). Input and inventory stay with the room owner.
import {play} from "./sfx.js";

const root=new URL("../../data/web/",import.meta.url);
const size=n=>"calc(var(--skill-px) * "+n+")";
const fallback={
  limit:6,themes:["A","A","B","B","B"],
  params:{CENTER_X:40,CENTER_Y:-110,RADIUS_X:350,RADIUS_Y:420,START_D:184,ADD_D:-6}
};
let pending,revision;
async function load(version) {
  const response=await fetch(new URL("skill-ring/manifest.json",root).href+version);
  if (!response.ok) throw Error("skill ring HTTP "+response.status);
  const data=await response.json();
  if (data.schema!=="odin-sphere-port/skill-ring@1" || data.limit!==6) throw Error("skill ring schema");
  const image=new Image();
  image.src=new URL("skill-ring/atlas.webp",root).href+version;
  await image.decode();
  for (const name of ["baseA","baseB","lineA","lineB","focusA","focusB","ppA","ppB","pow","slider"]) {
    for (const f of data.clips[name].frames) for (const [key] of f.groups) {
      const [x,y,w,h,,,r]=data.frames[key];
      if (!(x>=0 && y>=0 && w>0 && h>0 && r>0 && x+w<=image.width && y+h<=image.height))
        throw Error("skill ring atlas "+key);
    }
  }
  return {data,image};
}

function draw(ctx,pack,name,x,y,tick=0) {
  const {image,data}=pack;
  const seq=data.clips[name].frames;
  const frame=seq.findLast(row=>row.start<=tick);
  for (const [key,blend] of frame.groups) {
    const [u,v,w,h,ox,oy,r]=data.frames[key];
    ctx.globalCompositeOperation=blend?"lighter":"source-over";
    ctx.drawImage(image,u,v,w,h,x+ox,y+oy,w/r,h/r);
  }
  ctx.globalCompositeOperation="source-over";
}

function point(p,angle) {
  const a=angle*Math.PI/180;
  return [480+p.CENTER_X+p.RADIUS_X*Math.cos(a),270+p.CENTER_Y+p.RADIUS_Y*Math.sin(a)];
}

function appear(el,p,i,angle) {
  if (!p.ITEM_APPEAR_MOVE_TIME || !el.animate) return;
  // Acceleration, cruise and deceleration share one integrated distance.
  const n=p.ITEM_APPEAR_MOVE_TIME,a=p.ITEM_APPEAR_MOVE_ACC,d=p.ITEM_APPEAR_MOVE_DCC;
  const length=n-(a+d)/2;
  const frames=[];
  const [x,y]=point(p,angle);
  for (let t=0;t<=n;t++) {
    const travelled=t<a?t*t/(2*a):t<=n-d?t-a/2:length-(n-t)**2/(2*d);
    const [tx,ty]=point(p,angle+p.ITEM_APPEAR_START_DEG*(1-travelled/length));
    frames.push({opacity:Math.min(1,t/6),transform:"translate("+size(tx-x)+","+size(ty-y)+")"});
  }
  el.animate(frames,{duration:n*1000/60,delay:i*p.ITEM_APPEAR_INTERVAL*1000/60,fill:"backwards"});
}

export function skillRing(powers,version,cast,close,assign) {
  const ordered=new Set([...(powers.order??[]),...powers.skills.keys()]);
  let ids=[...ordered].filter(id=>powers.skills.get(id)?.levels[powers.ranks[id]-1] && powers.clips[id]);
  let current=Math.max(0,ids.indexOf(powers.current)),first=0,sorting,pack,done=false,timer;
  let status="",touched=false;
  const reduce=matchMedia("(prefers-reduced-motion: reduce)").matches;
  const box=document.createElement("section");
  box.id="skillRing";
  box.dataset.ring="loading";
  box.setAttribute("role","dialog");
  box.setAttribute("aria-modal","true");
  box.setAttribute("aria-label","魔晶技能");
  box.tabIndex=-1;
  const add=(parent,tag,cls,text="")=>{
    const el=document.createElement(tag);
    el.className=cls;
    el.textContent=text;
    parent.append(el);
    return el;
  };
  const stage=add(box,"div","skill-stage");
  const rowList=add(stage,"div","skill-rows");
  const header=add(stage,"div","skill-vitals");
  const detail=add(stage,"div","skill-info");
  detail.setAttribute("aria-live","polite");
  const bar=add(stage,"div","skill-actions");
  function button(cls,fn,label) {
    const b=add(bar,"button","skill-"+cls);
    b.setAttribute("aria-label",label);
    add(b,"span","skill-keycap").setAttribute("aria-hidden","true");
    add(b,"span","skill-verb");
    b.onclick=fn;
    return b;
  }
  const use=button("use",activate,"發動技能"), shortcut=button("shortcut",setShortcut,"設定快捷操作");
  const reorder=button("sort",sort,"變更技能排序"), back=button("close",cancel,"返回");
  document.body.append(box);
  const scope=modalScope(box);
  const maxPow=powers.g?.powMax||10000;
  const pct=n=>Math.trunc(n/maxPow*100)+"%";
  const slotData=id=>powers.cost?.(id)??powers.skills.get(id).levels[powers.ranks[id]-1];
  function lack(id) {
    const row=slotData(id);
    if (row.pp>powers.pp) return "PP 不足";
    if (row.powRaw>powers.pow) return "POW 不足";
    return "";
  }
  function show(note="",intro=false) {
    if (done) return;
    status=note;
    clearTimeout(timer);
    const {limit,params:p,themes}=pack?.data||fallback;
    const theme=themes[Math.floor((powers.weapon??ids[0]??0)/22)]??"A";
    box.dataset.theme=theme;
    box.dataset.sorting=String(!!sorting);
    const selected=ids[current],node=powers.skills.get(selected);
    first=Math.max(0,Math.min(first,current,ids.length-limit));
    if (current>=first+limit) first=current-limit+1;
    rowList.replaceChildren();
    if (pack) {
      const canvas=add(rowList,"canvas","skill-arc");
      canvas.width=960;
      canvas.height=540;
      canvas.setAttribute("aria-hidden","true");
      const ctx=canvas.getContext("2d");
      const base="base"+theme;
      draw(ctx,pack,base,480,270);
      if (ids.length>=limit) draw(ctx,pack,"slider",480,270,Math.round(current*100/(ids.length-1)));
      if (!reduce && intro) {
        const anim=pack.data.clips[base];
        canvas.style.transformOrigin=size(480+p.CENTER_X)+" "+size(270+p.CENTER_Y);
        canvas.animate?.([{opacity:0,transform:"scale("+anim.enterScale+")"},{opacity:1,transform:"none"}],
          anim.enterFrames*1000/60);
      }
    }
    const crystals=[];
    for (let i=0;i<Math.min(ids.length,limit);i++) {
      const index=first+i,id=ids[index],skill=powers.skills.get(id),row=slotData(id);
      const angle=p.START_D+i*p.ADD_D;
      const [x,y]=point(p,angle);
      const active=index===current;
      const slot=add(rowList,"button","skill-slot");
      slot.dataset.id=id;
      slot.dataset.shortcut=String(powers.current===id);
      slot.dataset.low=String(!!lack(id));
      slot.setAttribute("aria-current",String(active));
      slot.setAttribute("aria-label",skill.name+"　"+((row.usesPP||row.pp)?"PP "+row.pp:"POW "+pct(row.powRaw)));
      slot.style.left=size(x-44);
      slot.style.top=size(y-21);
      if (pack) {
        const canvas=add(slot,"canvas","skill-ink");
        canvas.width=840;
        canvas.height=160;
        canvas.setAttribute("aria-hidden","true");
        const ctx=canvas.getContext("2d");
        ctx.scale(2,2);
        draw(ctx,pack,(active?"focus":"line")+theme,44,47);
        if (row.usesPP||row.pp) crystals.push(ctx);
        else draw(ctx,pack,"pow",44,47);
      }
      if (skill.icon) {
        const icon=add(slot,"img","skill-icon");
        icon.alt="";
        icon.src=new URL(skill.icon,root).href+version;
        icon.onerror=()=>icon.remove();
      }
      add(slot,"span","skill-label",skill.name);
      add(slot,"span","skill-price",(pack?"":row.usesPP||row.pp?"PP ":"POW ")+(row.usesPP||row.pp?row.pp:pct(row.powRaw)));
      if (id===powers.current) add(slot,"span","skill-bound");
      slot.onclick=()=>index===current?activate():choose(index);
      if (intro && !reduce) appear(slot,p,i,angle);
      else if (active && !reduce && p.ITEM_SELLECT_MOVE_TIME)
        slot.animate?.([{opacity:.66},{opacity:1}],p.ITEM_SELLECT_MOVE_TIME*1000/60);
    }
    if (crystals.length) {
      const spin=()=>{
        if (done || !box.isConnected) return;
        const t=reduce?0:Math.floor(performance.now()*.06)%pack.data.clips["pp"+theme].duration;
        for (const ctx of crystals) {
          ctx.clearRect(285,16,64,60);
          draw(ctx,pack,"pp"+theme,44,47,t);
        }
        if (!reduce) timer=setTimeout(spin,250);
      };
      spin();
    }
    if (node) {
      const row=slotData(selected);
      header.textContent="PP　"+Math.floor(powers.pp)+" / "+powers.maxPP+"　　 POW　"+pct(powers.pow);
      detail.textContent=note || (sorting?"↑ ↓　移動技能，再次確認以保存排序":
        [lack(selected),row.command||node.description].filter(Boolean).join("　"));
      detail.dataset.low=String(!sorting && !note && !!lack(selected));
    } else {
      detail.textContent="尚未習得可發動的魔晶技能";
    }
    use.hidden=shortcut.hidden=!node;
    reorder.hidden=ids.length<2;
    syncHints();
  }
  // Never rebuild under the finger on a mode edge: the original button
  // must still receive its click when the pointer goes up.
  function syncHints() {
    const finger=document.body.classList.contains("input-touch");
    function hint(b,action,key,verb) {
      const cap=b.firstElementChild,label=b.lastElementChild;
      const glyph=finger?"":modeKey(action,key);
      cap.hidden=finger;
      cap.textContent=glyph?glyph+"　":"";
      if (label.textContent!==verb) label.textContent=verb;
      syncShortcut(b,glyph);
    }
    hint(use,"interact","F",sorting?"確認":"發動");
    hint(shortcut,"attack",actionKey("attack"),sorting?"取消":"設定快捷操作");
    hint(reorder,"bag",actionKey("bag"),sorting?"確認排序":"變更排序");
    hint(back,"guard","Esc",finger?"點擊返回":"返回");
    const bound=box.querySelector(".skill-bound");
    if (bound) {
      bound.hidden=finger;
      bound.textContent=finger?"":modeKey("skill",actionKey("skill"));
    }
  }
  const unsubscribe=subscribe(syncHints);
  function leave() {
    if (done) return;
    done=true;
    clearTimeout(timer);
    unsubscribe();
    disposeRing(box);
    scope.release();
    close();
  }
  function choose(index) {
    if (done || ids.length<2) return;
    const to=(index+ids.length)%ids.length;
    if (to===current) return;
    if (sorting) [ids[current],ids[to]]=[ids[to],ids[current]];
    current=to;
    play("select");
    show();
  }
  function activate() {
    if (done || !ids.length) return;
    if (sorting) return sort();
    const id=ids[current],reason=lack(id);
    const result=reason||cast(id);
    if (result===true) {
      play("confirm");
      leave();
    } else {
      play("cancel");
      show(typeof result==="string"?result:"現在無法發動");
    }
  }
  function setShortcut() {
    if (done || !ids.length) return;
    if (sorting) return cancel();
    if (assign(ids[current])!==false) {
      play("confirm");
      show("已設定快捷操作　"+powers.skills.get(ids[current]).name);
    }
  }
  function sort() {
    if (done || ids.length<2) return;
    if (sorting) {
      powers.order=[...ids];
      sorting=null;
    } else sorting={ids:[...ids],current,first};
    play("confirm");
    show();
  }
  function cancel() {
    if (done) return;
    play("cancel");
    if (!sorting) return leave();
    ({ids,current,first}=sorting);
    sorting=null;
    show();
  }
  function key(code) {
    touched=true;
    if (["KeyQ","Escape","KeyK","Backspace"].includes(code)) cancel();
    else if (["KeyF","Enter","Space"].includes(code)) activate();
    else if (code==="KeyJ") setShortcut();
    else if (code==="KeyI") sort();
    else if (["ArrowDown","KeyS"].includes(code)) choose(current+1);
    else if (["ArrowUp","KeyW"].includes(code)) choose(current-1);
  }
  let drag,scrollAt=0;
  box.addEventListener("pointerdown",e=>{
    touched=true;
    if (!e.isPrimary || bar.contains(e.target)) return;
    drag={id:e.pointerId,y:e.clientY};
  });
  box.addEventListener("pointerup",e=>{
    if (!drag || drag.id!==e.pointerId) return;
    const dy=e.clientY-drag.y;
    drag=null;
    if (Math.abs(dy)>Math.max(12,stage.clientHeight*.05)) choose(current-Math.sign(dy));
  });
  box.addEventListener("pointercancel",()=>{drag=null;});
  box.addEventListener("wheel",e=>{
    if (!e.deltaY || performance.now()<scrollAt) return;
    scrollAt=performance.now()+140;
    touched=true;
    choose(current+Math.sign(e.deltaY));
  });
  show();
  if (!pending || revision!==version) {
    revision=version;
    pending=load(version).catch(error=>{
      console.warn("魔晶技能列表资源未加载",error);
      return null;
    });
  }
  pending.then(value=>{
    if (done || !box.isConnected) return;
    pack=value;
    box.dataset.ring=pack?"ready":"fallback";
    if (pack) show(status,!touched);
  });
  return {key,close:leave};
}
