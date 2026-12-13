// Os2UI_MsgDialog. The caller supplies simulation age, never wall-clock time.
// Keep the fallback timing identical on a cold cache and with optional art absent.
import {appendPose} from "./boot.js";
import {drawText,loadFont,textWidth} from "./font.js";

const defaults={
  title:[197,284,294,312],center:[206,208,290,291,299,303,335,336,340],
  delay:0,fade:6,interval:2,speed:.7
};
const arrows={33:"↑",34:"↓",35:"→",36:"←"};
const clamp=x=>Math.max(0,Math.min(1,x));
function parse(text) {
  const lines=[[]];
  let ink=null,count=0;
  for (const [token,color,direction] of text.matchAll(/@c\((\d+)\)|@\/c|@#\((\d+)\)| [A-Z0-9] | Space |\n|./gu)) {
    if (token==="\n") lines.push([]);
    else if (color) ink=Number(color);
    else if (token==="@/c") ink=null;
    else lines.at(-1).push({text:arrows[direction]??token,ink,index:count++});
  }
  return {lines,count};
}
export const isManualMessage=id=>defaults.center.includes(+id);
function frameFor(id,age,hold,layout,rig,confirmed=Infinity) {
  const title=rig.title.includes(id),manual=rig.center.includes(id),typing=!(title || manual);
  const open=title?58:18,close=title?31:18;
  const duration=typing && layout.count
    ?Math.ceil((rig.delay+(layout.count-1)*rig.interval+rig.fade)/rig.speed):0;
  const exit=manual?confirmed:open+duration+hold,done=age>=exit+close;
  const phase=age<open?0:age<exit?1:2;
  const clip=title?["TUTORIAL_STAGE","TUTORIAL_STAGE_1","TUTORIAL_STAGE_2"][phase]
    :"MULTI_F_"+Math.min(7,layout.lines.length)+"_"+(phase+1);
  const time=age-[0,open,exit][phase];
  const progress=typing?Math.max(0,age-open)*rig.speed:Infinity;
  const alpha=clamp(phase===2?1-time/(close*.33):age/(open*1.5));
  return {id,age,clip,time,title,typing,manual,alpha,progress,done,total:exit+close};
}
export function messageFrame(id,age,hold,text,rig=defaults) {
  return frameFor(+id,age,hold,parse(text),rig);
}

export function messageStrip(node,version="") {
  let data,layout,key,current,confirmed=Infinity;
  const ready=assets(version).then(loaded=>{
    if (!loaded) return;
    data={...loaded};
    if (current) paint(node,data,layout,current);
  });
  function confirm() {
    if (!current?.manual || confirmed!==Infinity || current.age<18+50) return false;
    confirmed=current.age;
    return true;
  }
  function click(ev) {
    ev.stopImmediatePropagation();
    confirm();
  }
  function clear() {
    current=null;
    node.removeEventListener("click",click,true);
    if (data) restore(node,data);
  }
  return {ready,clear,confirm,update(id,age,hold,text) {
    if (!current || current.id!==+id || age<current.age) {
      confirmed=Infinity;
      node.addEventListener("click",click,true);
    }
    if (key!==text) { key=text;layout=parse(text); }
    current=frameFor(+id,age,hold,layout,data?.rig??defaults,confirmed);
    if (current.done) { clear();return true; }
    if (data) paint(node,data,layout,current);
    return false;
  }};
}

let cached,revision;
function assets(version) {
  if (!cached || revision!==version) {
    revision=version;
    // The clock and click target also work with just gameHint's readable DOM.
    cached=art(version).catch(()=>null);
  }
  return cached;
}
async function art(version) {
  const {strip}=await (await fetch("../../data/web/text/dialogue.json"+version)).json();
  if (!strip) throw Error("message art unavailable");
  const load=file=>new Promise((resolve,reject)=>{
    const img=new Image();
    img.onload=()=>resolve(img);
    img.onerror=reject;
    img.src="../../data/web/"+file+version;
  });
  const [font,light,...images]=await Promise.all([loadFont(version),load("phozons/light.webp").catch(()=>null),
    ...[0,1,2].map(i=>load("menu/Interface/"+i+".webp"))]);
  return {rig:strip,font,images,light};
}

// FMBS may exchange or reflect the two UV axes (notably the page flying in
// over TUTORIAL_STAGE). Locate the original texture corners before drawing.
const opacity=color=>parseInt(color.slice(7,9),16)/255;
function quad(ctx,images,{dst,uv,color,tint,tex,solid,blend}) {
  ctx.save();
  ctx.globalAlpha=opacity(tint);
  if (blend===1) ctx.globalCompositeOperation="lighter";
  const project=([x,y],right,down)=>ctx.transform(right[0]-x,right[1]-y,down[0]-x,down[1]-y,x,y);
  if (solid) {
    project(dst[0],dst[3],dst[1]);
    if (Array.isArray(color)) {
      const stop=color[0]===color[1]?[1,0]:[0,1];
      const gradient=ctx.createLinearGradient(0,0,...stop);
      gradient.addColorStop(0,color[0]);
      gradient.addColorStop(1,color[2]);
      ctx.fillStyle=gradient;
    } else ctx.fillStyle=color;
    ctx.fillRect(0,0,1,1);
  } else {
    const us=uv.map(v=>v[0]),vs=uv.map(v=>v[1]);
    const x=Math.min(...us),y=Math.min(...vs),r=Math.max(...us),b=Math.max(...vs);
    const at=(u,v)=>dst[uv.findIndex(p=>p[0]===u && p[1]===v)];
    project(at(x,y),at(r,y),at(x,b));
    ctx.globalAlpha*=opacity(color);
    ctx.drawImage(images[tex],x,y,r-x,b-y,0,0,1,1);
  }
  ctx.restore();
}

// Render individual glyph masks once per message. This preserves the original
// font and colour changes without compositing over the ribbon underneath.
function lettering(layout,{font,images,rig},typing) {
  const scale=rig.size/font.map.metrics.fullwidth_adv;
  const text=document.createElement("canvas");
  text.width=1600;
  text.height=layout.lines.length*60;
  const ctx=text.getContext("2d");
  ctx.scale(2,2);
  const runs=[];
  let widest=0;
  for (const [index,line] of layout.lines.entries()) {
    const widths=line.map(glyph=>textWidth(font,glyph.text,scale));
    const width=widths.reduce((a,b)=>a+b,0);
    widest=Math.max(widest,width);
    let x=typing?140:(800-width)/2;
    const y=index*30;
    for (const [i,glyph] of line.entries()) {
      const w=widths[i],turn="→↓←↑".indexOf(glyph.text);
      ctx.save();
      if (turn>=0) {
        ctx.translate(x+w/2,y+12);
        ctx.rotate(turn*Math.PI/2);
        ctx.drawImage(images[2],0,75,29,27,-10,-10,21,20);
      } else {
        if (glyph.text.length===1 && !font.map.charmap[glyph.text]) {
          // Unmapped traditional characters share the visual centre of the
          // 20x26 atlas cells. A system font's baseline is not the bitmap's.
          ctx.font='600 '+(rig.size*.94)+'px "Songti TC","Noto Serif CJK TC",serif';
          ctx.fillStyle="#fff";
          const box=ctx.measureText(glyph.text);
          const center=(box.actualBoundingBoxAscent-box.actualBoundingBoxDescent)/2;
          ctx.fillText(glyph.text,x+(w-box.width)/2,y+11+center);
        } else drawText(ctx,font,glyph.text,x,y,scale);
        ctx.globalCompositeOperation="source-in";
        ctx.fillStyle=rig.colors[glyph.ink]??"#ffffff";
        ctx.beginPath();
        ctx.rect(x,y,w,30);
        ctx.clip();
        ctx.fillRect(x,y,w,30);
      }
      ctx.restore();
      runs.push({index:glyph.index,x,y,w});
      x+=w;
    }
  }
  return {runs,text,widest};
}

function restore(node,data) {
  if (!data.canvas) return;
  data.canvas.remove();
  node.style.cssText=data.originalStyle;
  data.canvas=null;
}

function paint(node,data,layout,frame) {
  const {rig,images}=data;
  const height=36+(layout.lines.length-1)*30;
  if (!data.canvas || layout!==data.layout || data.id!==frame.id) {
    restore(node,data);
    data.layout=layout;
    data.id=frame.id;
    data.originalStyle=node.style.cssText;
    const canvas=data.canvas=document.createElement("canvas");
    canvas.setAttribute("aria-hidden","true");
    canvas.width=1600;
    canvas.height=frame.title?768:Math.max(192,height*4+16);
    // Use the existing lesson as the accessible target. A transparent canvas
    // must not intercept clicks outside the visible part of the strip.
    Object.assign(node.style,{
      top:((224+(frame.typing?-100:frame.title?20:0)-height/2)/448*100)+"%",
      height:(height/448*100)+"%",minHeight:"0",padding:"0",border:"none",
      background:"none",textShadow:"none",fontSize:"0",color:"transparent",
      pointerEvents:frame.manual?"auto":"none",cursor:frame.manual?"pointer":"default"
    });
    Object.assign(canvas.style,{position:"fixed",width:"100%",left:"0",pointerEvents:"none",
      top:((224+(frame.typing?-100:0)-canvas.height/4)/448*100)+"%",
      height:(canvas.height/896*100)+"%"});
    data.ink=lettering(layout,data,frame.typing);
  }
  const {canvas,ink}=data;
  if (canvas.parentNode!==node) node.append(canvas);
  canvas.dataset.clip=frame.clip;
  const ctx=canvas.getContext("2d");
  ctx.resetTransform();
  ctx.clearRect(0,0,canvas.width,canvas.height);
  ctx.setTransform(2,0,0,2,800,canvas.height/2);
  const pose=[];
  for (const track of rig.clips[frame.clip].tracks) appendPose(rig,track,frame.time,pose);
  for (const q of pose) quad(ctx,images,q);
  const top=(frame.title?24:4)-ink.text.height/4;
  if (data.light && frame.id===335) {
    // 81444bd2: flag 2 draws SD_Light.gxt at (left-40,baseline-2).
    ctx.save();
    ctx.globalAlpha=frame.alpha;
    ctx.globalCompositeOperation="lighter";
    ctx.drawImage(data.light,0,0,48,64,-ink.widest/2-40-24,4-2-32,48,64);
    ctx.restore();
  }
  ctx.save();
  ctx.shadowColor="#000";
  ctx.shadowOffsetY=2;
  for (const {index,x,y,w} of ink.runs) {
    const amount=clamp((frame.progress-rig.delay-index*rig.interval)/rig.fade);
    if (amount===0) break;
    ctx.globalAlpha=frame.alpha*amount;
    ctx.drawImage(ink.text,x*2,y*2,w*2,60,x-400,y+top,w,30);
  }
  ctx.restore();
}
