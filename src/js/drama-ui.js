// Source material is local. Both players sample the same raw FMBS
// transform/pose tracks as the publisher and boot screens.
import * as THREE from "../vendor/three.module.js";
import {stageView} from "./drama.js";
import {appendPose} from "./boot.js";
import {drawText,textWidth} from "./font.js";
import {play} from "./sfx.js";

const paused=()=>document.hidden || document.body.classList.contains("rotate") ||
  matchMedia("(orientation:portrait) and (any-pointer:coarse)").matches;
const artRoot="../../data/web/drama-ui/";
const heroNames={gwen:"VALKYRIE",cornelius:"POOKA",mercedes:"FAERIE",oswald:"BLACK",velvet:"FATE",
  ragnarok:"ENDING",epilogue:"REEL"};

// Home's lettering track ends with 32 moving, opaque black rectangles. They
// uncover the ink row by row and must not paint over the separate paper track.
// Both glyphs and mattes are axis aligned, with some glyphs mirrored.
function revealInk(pose,first) {
  const ink=pose.splice(first),mattes=ink.splice(ink.findIndex(q=>q.solid));
  for (const q of ink) {
    const [[x,y],,[u,v]]=q.dst;
    const left=Math.min(x,u),right=Math.max(x,u),top=Math.min(y,v),bottom=Math.max(y,v);
    if (left===right || top===bottom) continue;
    let spans=[[left,top,right,bottom]];
    for (const m of mattes) {
      const [[a,b],,[c,d]]=m.dst;
      if (a>=right || c<=left || b>=bottom || d<=top) continue;
      const remaining=[];
      for (const [l,t,r,h] of spans) {
        if (a>=r || c<=l || b>=h || d<=t) {remaining.push([l,t,r,h]);continue;}
        if (l<a) remaining.push([l,t,a,h]);
        if (c<r) remaining.push([c,t,r,h]);
        if (t<b) remaining.push([Math.max(l,a),t,Math.min(r,c),b]);
        if (d<h) remaining.push([Math.max(l,a),d,Math.min(r,c),h]);
      }
      spans=remaining;
      if (!spans.length) break;
    }
    for (const [l,t,r,h] of spans) {
      const dst=[[l,t],[l,h],[r,h],[r,t]];
      const uv=dst.map(([px,py])=>{
        const s=(px-x)/(u-x),w=(py-y)/(v-y);
        return [0,1].map(i=>q.uv[0][i]+s*(q.uv[3][i]-q.uv[0][i])+w*(q.uv[1][i]-q.uv[0][i]));
      });
      pose.push({...q,dst,uv});
    }
  }
}

function painter(canvas,bank,version,link) {
  const renderer=new THREE.WebGLRenderer({canvas,alpha:true,antialias:true});
  renderer.setSize(1280,720,false);
  const view=stageView(renderer);
  let rig,stage;
  const ready=view.loadRigs([bank],version,artRoot,data=>{
    if (data.schema!=="odin-sphere-port/drama-ui@1") throw Error("剧情界面数据格式不匹配");
    rig=data;
    if (link) {
      stage=link.page ? link : rig.links?.[link.hero]?.[link.kind];
      if (!rig.pages[stage?.page]) throw Error("缺少过渡图 "+stage?.page);
      rig.textures[0]=rig.pages[stage.page];
    }
    rig.clips.current={tracks:[{length:1,loop:-1,keys:[[0,rig.poses.length,0]]}]};
    rig.poses.push([]);
  });
  function draw(items) {
    const pose=rig.poses.at(-1);
    pose.length=0;
    for (const [clip,t,dx=0,dy=0] of items) {
      if (t<0 || !rig.clips[clip]) continue;
      const start=pose.length;
      for (const [i,track] of rig.clips[clip].tracks.entries()) {
        const first=pose.length;
        appendPose(rig,track,t,pose);
        if (clip==="home" && i===1 && pose.length>first && pose.at(-1).solid) revealInk(pose,first);
      }
      for (let i=start;i<pose.length;i++) {
        const q=pose[i];
        if (q.blend===2) q.credits=true;
        if (q.blend===1) {q.credits=true;q.fullAdd=true;}
      }
      if (dx || dy) for (let i=start;i<pose.length;i++)
        for (const p of pose[i].dst) {p[0]+=dx;p[1]+=dy;}
    }
    view.paint([[bank,"current",0]]);
  }
  function dispose() {view.dispose();renderer.dispose();renderer.forceContextLoss();}
  function duration(name) {
    const c=rig.clips[name];
    return c.tracks[c.main].length;
  }
  return {ready,draw,dispose,duration,get options(){return rig.options;},get stage(){return stage;}};
}

export function dramaPause(root,version,font,done) {
  const menu=document.createElement("div");
  menu.className="drama-pause";
  menu.setAttribute("role","menu");
  menu.innerHTML='<canvas class="frames"></canvas><canvas class="help" width="960" height="540"></canvas>';
  root.querySelector(".screen").append(menu);
  root.classList.add("pausing");
  let index=0,view,raf,disposed=false;
  const labels=["CANCEL","SKIP","SKIP ALL"];
  const buttons=labels.map((text,i)=>{
    const b=document.createElement("button");
    b.type="button";
    b.setAttribute("role","menuitem");
    b.textContent=text;
    b.style.top=50+(i-1)*30/450*100+"%";
    b.onpointermove=e=>{if (e.pointerType==="mouse" && index!==i) select(i);};
    b.onclick=()=>choose(i);
    menu.append(b);
    return b;
  });
  function select(i) {
    if (index!==i) play("select");
    index=(i+3)%3;
    menu.dataset.index=index;
    buttons.forEach((b,j)=>b.setAttribute("aria-current",String(j===index)));
    const text=view?.options?.[index].help;
    if (!text) return;
    const canvas=menu.querySelector(".help"),ctx=canvas.getContext("2d");
    canvas.setAttribute("aria-label",text);
    ctx.clearRect(0,0,960,540);
    ctx.shadowColor="#000";
    ctx.shadowBlur=4;
    if (font) {
      const scale=Math.min(1,720/textWidth(font,text));
      drawText(ctx,font,text,162,490,scale);
    } else {
      ctx.font='20px serif';ctx.fillStyle="white";ctx.fillText(text,162,511);
    }
  }
  function choose(i) {
    if (disposed || paused()) return;
    play(i?"confirm":"cancel");
    done(["cancel","next","skip"][i]);
  }
  function key(code,repeat) {
    if (["ArrowUp","KeyW"].includes(code)) select(index-1);
    if (["ArrowDown","KeyS"].includes(code)) select(index+1);
    if (repeat) return;
    if (["Enter","NumpadEnter","Space","KeyJ","KeyC","KeyF"].includes(code)) choose(index);
    if (["Escape","Backspace","KeyK"].includes(code)) choose(0);
  }
  function dispose() {
    disposed=true;
    cancelAnimationFrame(raf);
    view?.dispose();
    menu.remove();
    root.classList.remove("pausing");
  }
  select(0);
  play("menu");
  async function prepare() {
    view=painter(menu.querySelector(".frames"),"pause",version);
    await view.ready;
    if (disposed) return;
    menu.classList.add("loaded");
    buttons.forEach((b,i)=>b.textContent=view.options[i].label);
    select(index);
    let frame=0,stamp=performance.now();
    function draw(now) {
      if (!paused()) {
        frame+=Math.min(10,(now-stamp)*.06);
        const intro=frame<18;
        const items=[[intro?"MULTI_F_3_1":"MULTI_F_3_2",frame],
          [frame<9?"MULTI_HELP_1":"MULTI_HELP_2",frame]];
        for (let i=0;i<3;i++) items.push(["MULTI_B_2_"+(intro?1:i===index?3:2),
          intro?frame:frame-18,0,(i-1)*30]);
        view.draw(items);
        menu.style.setProperty("--label",String(Math.min(1,Math.max(0,(frame-10)/6))));
      }
      stamp=now;
      raf=requestAnimationFrame(draw);
    }
    raf=requestAnimationFrame(draw);
  }
  prepare().catch(error=>{if (!disposed) console.warn("剧情暂停图案加载失败",error);});
  return {key,dispose};
}

let card,catalog;
async function cardIndex(version) {
  if (catalog?.version===version) return catalog.data;
  const response=await fetch(artRoot+"index.json"+version);
  if (!response.ok) throw Error("缺少过渡卡目录");
  const data=await response.json();
  if (data.schema!=="odin-sphere-port/drama-cards@1") throw Error("过渡卡版本不匹配");
  catalog={version,data};
  return data;
}
export async function showDramaCard({version="",hero="gwen",chapter=0,act,kind="drama",id}={}) {
  if (card) return card;
  // Allow the original prologue calls without a numeric act. Later acts
  // require an explicit number. Missing pages must never show the base map.
  if (chapter===0 && act==null) act=kind==="battle"?2:1;
  let row,stage;
  if (chapter===0 && id==null && (act===1 || act===2)) {
    kind=act===1?"drama":"battle";
    stage={hero,kind};
  } else {
    try {
      row=(await cardIndex(version)).books[hero]?.[chapter]?.[act];
    } catch (error) {
      console.warn("未读到场景过渡目录",error);
      return "unavailable";
    }
    stage=id==null?row?.default:row?.byId[id];
    if (!stage?.page) return "unavailable";
    kind=row.kind;
  }
  if (card) return card;
  const host=document.createElement("div");
  host.id="drama-card";
  Object.assign(host.dataset,{hero,chapter,act});
  host.setAttribute("role","button");
  host.setAttribute("aria-label","跳过场景过渡");
  const canvas=document.createElement("canvas");
  host.append(canvas);
  document.body.append(host);
  const lifetime=new AbortController(),{signal}=lifetime;
  let view,frame=0,raf,resolve;
  const task=card=new Promise(done=>resolve=done);
  function close(reason) {
    if (signal.aborted) return;
    lifetime.abort();
    cancelAnimationFrame(raf);
    view?.dispose();
    host.remove();
    card=null;
    resolve(reason);
  }
  window.addEventListener("keydown",e=>{
    if (e.altKey || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!paused() && !e.repeat && ["Enter","NumpadEnter","Escape","Space","KeyC","KeyF","KeyJ","KeyK"].includes(e.code))
      close("skip");
  },{signal,capture:true});
  host.addEventListener("drama-pad",e=>{
    if (!paused() && ["Space","Escape","KeyK","KeyJ","KeyF"].includes(e.detail)) close("skip");
  },{signal});
  host.onclick=()=>{if (!paused()) close("skip");};
  async function load() {
    view=painter(canvas,"cards",version,stage);
    await view.ready;
    if (signal.aborted) return;
    const clip=kind==="battle"?"battle":kind==="home"?"home":"drama_a";
    const duration=view.duration(clip);
    host.dataset.kind=clip;
    host.dataset.script=row?.script || view.stage.script;
    if (view.stage) host.dataset.location=view.stage.page;
    const items=[[clip,0]];
    // Os2UI_StageName loads four independent players for the title.
    if (heroNames[hero]) {
      const last=chapter===7 || (hero==="ragnarok" && chapter===6) || (hero==="epilogue" && chapter===2);
      items.push(["L_"+heroNames[hero],0],["L_A_"+(last?"B":chapter || "A"),0],
        ["L_B_"+act,0],["L_0_0",0]);
    }
    let stamp=performance.now();
    function draw(now) {
      if (!paused()) {
        frame+=Math.min(10,(now-stamp)*.06);
        if (frame>=duration) return close("end");
        host.dataset.frame=Math.floor(frame);
        view.draw(items.map(([name,start])=>[name,frame-start]));
      }
      stamp=now;
      raf=requestAnimationFrame(draw);
    }
    draw(stamp);
  }
  load().catch(e=>{
    if (!signal.aborted) {console.warn("未读到场景过渡",e);close("unavailable");}
  });
  return task;
}
