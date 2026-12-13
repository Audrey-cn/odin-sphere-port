// FMBS startup, 60 authored frames per second. Use the same renderer as the
// title and theatre, with the menu's clock so hiding/rotating pauses playback.
import {stageView} from "./drama.js";
import {loadFont,drawText} from "./font.js";
import {setMusicScene,playCue,warmCues} from "./sfx.js";

// Renderer handoff only. Input is active after RE_TITLE_2's entry tick.
export const titleHandoff=940;
const lerp=(a,b,k)=>a+(b-a)*k;
const tween=(mode,t)=>mode===2 ? t*t*(3-2*t) : mode ? t : 0;
const bytes=s=>[1,3,5,7].map(i=>parseInt(s.slice(i,i+2),16));
function color(a,b,t) {
  if (a===b || !t) return a;
  const to=bytes(b);
  return "#"+bytes(a).map((v,i)=>Math.round(lerp(v,to[i],t)).toString(16).padStart(2,"0")).join("");
}
function shade(a,b,t) {
  if (!t || a===b) return a;
  if (!Array.isArray(a) && !Array.isArray(b)) return color(a,b,t);
  const x=Array.isArray(a)?a:[a,a,a,a];
  return x.map((v,i)=>color(v,Array.isArray(b)?b[i]:b,t));
}

// The two ribbon gleams contain an additive plate followed by horizontal
// mattes. Apply the mattes to that plate, never to the underlying artwork.
// Their original X breakpoints delimit strips of linearly varying opacity.
function ribbon(out,first) {
  const [plate,...mattes]=out.splice(first);
  const left=plate.dst[0][0], right=plate.dst[2][0];
  const cuts=new Set([left,right]);
  for (const mask of mattes) {
    for (const [x] of mask.dst) if (x>left && x<right) cuts.add(x);
  }
  const sorted=[...cuts].sort((x,y)=>x-y);
  function alpha(x) {
    let a=1;
    for (const m of mattes) {
      const start=m.dst[0][0], end=m.dst[2][0];
      if (start===end) continue;
      const p=(x-start)/(end-start);
      if (p>=0 && p<=1) {
        const c=Array.isArray(m.color)?m.color:[m.color,m.color,m.color];
        a*=1-lerp(bytes(c[0])[3],bytes(c[2])[3],p)/255;
      }
    }
    return "#ffffff"+Math.round(255*a).toString(16).padStart(2,"0");
  }
  for (let i=1;i<sorted.length;i++) {
    const x=sorted[i-1], y=sorted[i], a=alpha(x), b=alpha(y);
    if (a.endsWith("00") && b.endsWith("00")) continue;
    const strip=points=>[x,x,y,y].map((p,j)=>{
      const t=(p-left)/(right-left), k=j===0 || j===3 ? 0:1;
      return points[k].map((v,axis)=>lerp(v,points[3-k][axis],t));
    });
    out.push({...plate,dst:strip(plate.dst),uv:strip(plate.uv),color:[a,a,b,b]});
  }
}

export function appendPose(rig,track,time,out) {
  const {length,loop,keys}=track;
  if (time>=length) {
    if (loop>=0) time=loop+(time-loop)%(length-loop);
    else if (keys.at(-1)[8]&8) return;
    else time=length-1;
  }
  const [start,frames,fromKey,toKey,fromTr,toTr,ink,move,flags]=keys.findLast(k=>k[0]<=time);
  const t=(time-start)/frames, u=tween(ink,t), v=tween(move,t);
  const a=rig.transforms[fromTr], b=rig.transforms[toTr];
  const [mx,my,sx,sy,rx,ry,rz]=a.slice(0,7).map((n,i)=>lerp(n,b[i],v));
  const tint=color(a[7],b[7],v);
  if (tint.endsWith("00")) return;
  const cz=Math.cos(rz),sz=Math.sin(rz),cx=Math.cos(rx),cy=Math.cos(ry),tilt=Math.sin(rx)*Math.sin(ry);
  const dx=flags&1?-sx:sx, dy=flags&2?-sy:sy;
  const points=rig.poses[fromKey], next=rig.poses[toKey];
  const first=out.length;
  for (const [i,[dst,uv,tex,blend,rgba,attr]] of points.entries()) {
    if (attr&2) continue;
    const row=next[i], mix=u && points.length===next.length && row[2]===tex ? u:0;
    const vertices=dst.map(([x,y],j)=>{
      const px=dx*(mix?lerp(x,row[0][j][0],mix):x);
      const py=dy*(mix?lerp(y,row[0][j][1],mix):y);
      const xx=px*cz-py*sz;
      return [mx+xx*cy,my+(px*sz+py*cz)*cx+xx*tilt];
    });
    const c=mix?shade(rgba,row[4],mix):rgba;
    // The sky has a subtractive red/green gradient, shared with RE_BG.
    // Use stageView's display-space subtractive plate for this mask.
    const subtract=blend===2 && !!(attr&4) && Array.isArray(c);
    out.push({dst:vertices,uv,tex,blend,solid:!!(attr&4),color:c,tint,credits:subtract});
  }
  if (!(flags&32) && out.length>first+1 && out[first].blend===1 &&
      out.slice(first+1).every(q=>q.solid && q.blend===0)) ribbon(out,first);
}

// CommonMsg 1, 3, 2. The single-line MULTI_F box has independent enter,
// hold and exit clips. A progress notice must hold for >60 frames and a
// button notice accepts an edge only after >30 frames of holding.
async function saveCheck({rig,view,duration,controls,button,version,hasSave}) {
  if (!rig.save) return null;
  const flag="odin.boot.1";
  let known=hasSave;
  try { known ||= localStorage.getItem(flag)==="1"; } catch {}
  const font=await loadFont(version).catch(()=>null);
  const text=document.createElement("canvas");
  text.width=1600;text.height=900;text.style.pointerEvents="none";
  controls.prepend(text);
  const ctx=text.getContext("2d");
  const enter=duration("MULTI_F_1_1"),exit=duration("MULTI_F_1_3");
  let id,time,end,width;
  function start(index) {
    id=index;
    time=0;
    end=id===3 || id===13 ? Infinity : enter+61;
    const line=rig.save[id];
    button.setAttribute("aria-label",line);
    button.disabled=true;
    ctx.clearRect(0,0,1600,900);
    width=line.length*17;
    if (font) drawText(ctx,font,line,800-width,450-font.map.metrics.line_height*.85,1.7);
    else {
      ctx.font="34px serif";ctx.textBaseline="middle";ctx.textAlign="center";
      ctx.fillStyle="white";ctx.fillText(line,800,450);
    }
  }
  start(1);
  function confirm() {
    if (time>=enter+31 && end===Infinity) end=time;
  }
  function draw(dt) {
    time+=dt;
    while (time>=end+exit) {
      const left=time-end-exit;
      if (id===1 && !known) start(3);
      else if (id===3) {
        try {
          localStorage.setItem(flag,"1");
          start(2);
        } catch { start(13); }
      } else {
        text.remove();
        button.disabled=false;
        return left;
      }
      time=left;
    }
    const clip=time<enter?1:time<end?2:3;
    button.disabled=!(time>=enter+31 && end===Infinity);
    const local=clip===1?time:clip===2?time-enter:time-end;
    const out=rig.poses.at(-1);
    out.length=0;
    appendPose(rig,rig.clips["MULTI_F_1_"+clip].tracks[0],local,out);
    if (id===1 || id===2) {
      const first=out.length;
      appendPose(rig,rig.clips.LOADING_A.tracks[0],time,out);
      for (let i=first;i<out.length;i++) for (const p of out[i].dst) {
        p[0]=p[0]*.4-width/2-48;p[1]=p[1]*.4+4;
      }
    }
    view.paint([["logo","current",0]]);
    text.style.opacity=String(clip===1?Math.min(1,local/12):clip===2?1:Math.max(0,1-local/12));
    return null;
  }
  return {get id(){return id;},confirm,draw,dispose:()=>text.remove()};
}

async function loadBootView(renderer,version) {
  const view=stageView(renderer);
  let rig;
  try {
    await view.loadRigs(["logo"],version,"../../data/web/boot/",bank=>{
      if (bank.schema!=="odin-sphere-port/boot@1") throw Error("启动资源版本不符");
      rig=bank;
      bank.clips.current={tracks:[{length:1,loop:-1,keys:[[0,bank.poses.length,0]]}]};
      bank.poses.push([]);
    });
  } catch (error) {
    console.warn("启动演出加载失败，直接进入标题",error);
    view.dispose();
    return null;
  }
  function draw(clip,local) {
    const pose=rig.poses.at(-1);
    pose.length=0;
    for (const track of rig.clips[clip].tracks) appendPose(rig,track,local,pose);
    view.paint([["logo","current",0]]);
  }
  function dispose() {
    view.dispose();
    rig=null;
  }
  const live={
    draw:t=>draw("RE_TITLE_2",t),
    tone(previous,time) {
      if (rig.tone && previous<rig.tone.frame && time>=rig.tone.frame)
        playCue(rig.tone.cue,.25*rig.tone.level/100);
    },
    dispose
  };
  return {view,rig,draw,live};
}

export async function loadTitleLoop(renderer,version) {
  return (await loadBootView(renderer,version))?.live;
}

export async function createBoot({renderer,version,stage,controls,finish,hasSave}) {
  if (new URLSearchParams(location.search).get("boot")==="0") return null;
  const bank=await loadBootView(renderer,version);
  if (!bank) return null;
  const {view,rig,draw,live}=bank;
  const duration=name=>{
    const clip=rig.clips[name];
    return clip.tracks[clip.main].length;
  };
  const publisherAt=duration("RE_LOGO"), titleAt=publisherAt+duration("RE_TITLE");
  const end=titleAt+titleHandoff;
  const button=document.createElement("button");
  button.id="skipBoot";
  button.className="hotspot";
  button.style.inset="0";
  button.disabled=true;
  button.setAttribute("aria-label","快进制作组标志");
  button.onclick=()=>skip();
  controls.append(button);
  let notice=await saveCheck({rig,view,duration,controls,button,version,hasSave});
  button.disabled=!!notice;
  stage.dataset.page="boot";
  let time=0,active=true,music=false,fastLogo=false,shortTrack=false;
  function complete(proceed,skipped=false) {
    if (!active || document.body.classList.contains("rotate")) return;
    active=false;
    button.remove();
    notice?.dispose();
    notice=null;
    delete stage.dataset.clip;
    delete stage.dataset.bootFrame;
    // Keep the exact star rotation and flower positions through the
    // handoff and the title fade. A direct link has no running view.
    if (skipped) live.dispose();
    finish({live:skipped?null:live,clock:skipped?0:time-titleAt,
      proceed,quick:skipped,titleBgm:skipped || shortTrack?"BGM63":"BGM40",
      musicFrames:skipped?0:time-(shortTrack?titleAt:publisherAt)});
  }
  function skip(code) {
    if (!active || document.hidden || document.body.classList.contains("rotate")) return;
    if (code==="Escape") return complete(false,true);
    if (notice) {
      if (!code || ["Space","Enter","NumpadEnter","KeyC","KeyJ","KeyK","KeyF"].includes(code))
        notice.confirm();
      return;
    }
    // UI 55 has its own player. A confirm edge sets that player to 4x
    // exactly once. The publisher skip belongs to UI 11, substate 0.
    if (time<publisherAt) { fastLogo=true;return; }
    if (time<titleAt) {
      shortTrack=true;
      time=titleAt;
      setMusicScene({library:true,titleBgm:"BGM63"});
      return frame(0);
    }
    if (time>=titleAt+1) complete(true);
  }
  function frame(dt) {
    if (!active || document.hidden || document.body.classList.contains("rotate")) return;
    if (notice) {
      dt=notice.draw(dt);
      if (dt===null) {
        stage.dataset.clip="CommonMsg"+notice.id;
        return;
      }
      notice=null;
      button.setAttribute("aria-label","快进制作组标志");
    }
    const previous=time;
    const accelerated=fastLogo && time<publisherAt ? Math.min(dt,(publisherAt-time)/4):0;
    time+=dt+3*accelerated;
    live.tone(previous-titleAt,time-titleAt);
    if (!music && time>=publisherAt) {
      music=true;
      warmCues(rig.tone?[rig.tone.cue,"TITLE_0701"]:["TITLE_0701"]);
      setMusicScene({library:true,titleBgm:"BGM40"});
    }
    if (time>=end) return complete(false);
    const clip=time<publisherAt?"RE_LOGO":time<titleAt?"RE_TITLE":"RE_TITLE_2";
    const local=time-(time<publisherAt?0:time<titleAt?publisherAt:titleAt);
    if (clip!==stage.dataset.clip && time>=publisherAt)
      button.setAttribute("aria-label",time<titleAt?"跳过发行标志":"按任意键");
    stage.dataset.clip=clip;
    stage.dataset.bootFrame=String(Math.floor(time));
    draw(clip,local);
  }
  return {frame,skip,get active(){return active;}};
}
