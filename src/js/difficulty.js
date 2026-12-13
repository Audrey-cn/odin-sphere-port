// Post-tutorial Os2UI_ModeSelect. The caller owns the 60 Hz input clock,
// campaign state and save. Only the three playable difficulties are exposed.
import * as THREE from "../vendor/three.module.js";
import {stageView} from "./drama.js";
import {appendPose} from "./boot.js";
import {loadFont,drawText,textWidth} from "./font.js";

const names=["SWEET","NORMAL","EXPERT"];
const timing={enter:30,confirm:12,fade:60};
const layer={position:"absolute",inset:"0",width:"100%",height:"100%",pointerEvents:"none"};
const clamp=v=>Math.max(0,Math.min(1,v));

function artwork(version) {
  const canvas=document.createElement("canvas");
  const text=document.createElement("canvas");
  for (const c of [canvas,text]) {
    Object.assign(c.style,layer);
    c.setAttribute("aria-hidden","true");
  }
  text.width=1600;text.height=896;
  const ctx=text.getContext("2d");
  ctx.setTransform(2,0,0,2,800,448);
  ctx.shadowColor="#000";
  ctx.shadowOffsetY=2;
  const renderer=new THREE.WebGLRenderer({canvas,alpha:true,antialias:true});
  renderer.setSize(1600,896,false);
  const view=stageView(renderer);
  let rig,font;
  const ready=Promise.all([
    view.loadRigs(["difficulty"],version,"../../data/web/",bank=>{
      if (bank.schema!=="odin-sphere-port/difficulty@1" || bank.params.count!==names.length ||
          Object.entries(timing).some(([key,value])=>bank.params[key]!==value))
        throw Error("difficulty rig");
      rig=bank;
      rig.clips.current={tracks:[{length:1,loop:-1,keys:[[0,rig.poses.length,0]]}]};
      rig.poses.push([]);
    }),
    loadFont(version).then(f=>{font=f;})
  ]);
  function label(value,y,size,alpha) {
    ctx.globalAlpha=clamp(alpha);
    const lines=value.split("\n");
    const scale=size/font.map.metrics.fullwidth_adv;
    for (const [i,line] of lines.entries()) {
      const w=textWidth(font,line,scale);
      let x=-w/2;
      const top=y+4+(i-(lines.length-1)/2)*30-15;
      for (const ch of line) {
        const width=textWidth(font,ch,scale);
        if (font.map.charmap[ch]) drawText(ctx,font,ch,x,top,scale);
        else {
          // Place unsupported traditional glyphs on the bitmap's optical centre.
          ctx.font='600 '+size*.94+'px "Songti TC","Noto Serif CJK TC",serif';
          ctx.fillStyle="#fff";
          const box=ctx.measureText(ch);
          ctx.fillText(ch,x+(width-box.width)/2,top+11+(box.actualBoundingBoxAscent-box.actualBoundingBoxDescent)/2);
        }
        x+=width;
      }
    }
  }
  function draw(index,age,selected,confirmed) {
    const p=rig.params,pose=rig.poses.at(-1);
    pose.length=0;
    function append(track,t,y=0,alpha=1,sx=1) {
      const first=pose.length;
      appendPose(rig,track,t,pose);
      for (let i=first;i<pose.length;i++) {
        const q=pose[i];
        for (const point of q.dst) {
          point[0]*=sx;
          point[1]=(point[1]+y)*450/448;
        }
        if (alpha<1) q.tint=q.tint.slice(0,7)+Math.round(255*alpha).toString(16).padStart(2,"0");
        q.credits=true; // FMBS vertex tints are encoded in display space.
      }
    }
    function strip(name,y) {
      const enter=rig.clips[name+"1"].tracks[0];
      if (age<enter.length) append(enter,age,y);
      else append(rig.clips[name+"2"].tracks[0],age-enter.length,y);
      return age/(1.5*enter.length);
    }
    const tracks=rig.clips.DIFFICULTY.tracks;
    const alpha=clamp(age/p.enter),flash=confirmed!==null;
    // The black strips run edge-to-edge. On wide phones the lettering and
    // buttons use the same centred 800 × 448 rectangle as the touch targets.
    const sx=Math.min(1,innerHeight*800/(innerWidth*448));
    for (let i=0;i<p.count;i++) {
      append(tracks[i*3],0,p.y,alpha,sx);
      if (i===index) append(tracks[i*3+(flash?2:1)],age-(flash?confirmed:selected),p.y,alpha,sx);
    }
    ctx.clearRect(-400,-224,800,448);
    label(rig.text[153],p.headerY,p.font,strip("MULTI_F_2_",p.headerY));
    label(rig.text[590+index],p.helpY,p.helpFont,strip("MULTI_HELP_",0));
    view.paint([["difficulty","current",0]]);
  }
  function attach(box,buttons) {
    const targets=document.createElement("div");
    targets.className="difficulty-targets";
    targets.append(text,...buttons);
    box.prepend(canvas,targets);
    box.setAttribute("aria-label",rig.text[153]);
    for (const [i,b] of buttons.entries()) {
      b.setAttribute("aria-description",rig.text[590+i]);
      const [x,y,w,h]=rig.bounds[i];
      Object.assign(b.style,{top:(224+y+rig.params.y)/448*100+"%",left:(400+x)/8+"%",
        width:w/8+"%",height:h/448*100+"%"});
    }
  }
  return {ready,draw,attach,dispose(){
    view.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }};
}

export function difficultyPanel({version="",initial="SWEET",sound=()=>{},done}) {
  const box=document.createElement("section");
  box.id="difficulty";
  box.setAttribute("role","dialog");
  box.setAttribute("aria-modal","true");
  const title=document.createElement("h2");
  title.textContent="請選擇遊戲難度";
  box.setAttribute("aria-label",title.textContent);
  box.append(title);
  let index=names.includes(initial)?names.indexOf(initial):0;
  let age=0,selected=0,confirmed=null,disposed=false,view;
  const buttons=names.map((name,i)=>{
    const b=document.createElement("button");
    b.textContent=name;
    b.type="button";
    b.onpointermove=e=>{if (e.pointerType==="mouse") select(i);};
    b.onfocus=()=>select(i);
    b.onclick=()=>{select(i);accept();};
    box.append(b);
    return b;
  });
  const rotated=()=>document.body.classList.contains("rotate");
  const shade=document.createElement("div");
  shade.className="difficulty-shade";
  box.append(shade);
  const enabled=()=>!disposed && !rotated() && age>=timing.enter && confirmed===null;
  function draw() {
    const elapsed=confirmed===null?0:age-confirmed;
    box.dataset.phase=age<timing.enter?"enter":confirmed===null?"select":elapsed<timing.confirm?"confirm":"fade";
    buttons.forEach((b,i)=>{
      b.disabled=!enabled();
      b.setAttribute("aria-current",String(i===index));
    });
    if (box.dataset.art==="ready") view.draw(index,age,selected,confirmed);
    shade.style.opacity=String(clamp((elapsed-timing.confirm)/timing.fade));
  }
  function select(i) {
    if (!enabled() || i===index) return;
    index=i;
    selected=age;
    sound("select");
    draw();
  }
  function accept() {
    if (!enabled()) return;
    confirmed=age;
    sound("confirm");
    draw();
  }
  function key(code) {
    if (["ArrowDown","ArrowRight"].includes(code)) select((index+1)%names.length);
    if (["ArrowUp","ArrowLeft"].includes(code)) select((index+names.length-1)%names.length);
    if (["Enter","NumpadEnter","KeyJ","Space","KeyF"].includes(code)) accept();
  }
  function frame(n) {
    if (disposed || rotated()) return;
    age+=n;
    if (confirmed!==null && age-confirmed>=timing.confirm+timing.fade) {
      dispose();
      done(names[index]);
    } else draw();
  }
  function dispose() {
    if (disposed) return;
    disposed=true;
    removeEventListener("resize",draw);
    box.remove();
    view?.dispose();
  }
  async function prepare() {
    try {
      view=artwork(version);
      await view.ready;
      if (disposed) return;
      view.draw(index,age,selected,confirmed);
      title.remove();
      view.attach(box,buttons);
      box.dataset.art="ready";
    } catch (error) {
      if (disposed) return;
      view?.dispose();
      view=null;
      box.dataset.art="missing";
      box.replaceChildren(title,...buttons,shade);
      for (const b of buttons) b.removeAttribute("style");
      console.warn("難度選擇改用文字",error);
    }
  }
  document.body.append(box);
  addEventListener("resize",draw);
  draw();
  const ready=prepare();
  return {key,frame,dispose,ready};
}
