// ScreenEffect_PortalWipe, 811b1686. All four FMBS clips consist of
// black quads and a single textured cutout. No extra WebGL context needed.
import {appendPose} from "./boot.js";

const base=new URL("../../data/web/drama-ui/wipe/",import.meta.url);
let cache,canvas,active;

async function load(version,signal) {
  const res=await fetch(new URL("rig.json"+version,base),{signal});
  if (!res.ok) throw Error("portal wipe HTTP "+res.status);
  const rig=await res.json();
  if (rig.schema!=="odin-sphere-port/drama-ui@1" || rig.bank!=="wipe") throw Error("portal wipe data");
  const atlas=new Image();
  atlas.src=new URL(rig.textures[1].file+version,base).href;
  await atlas.decode();
  // The baker checks the shared source rectangle and the black tint.
  const [[u,v],,[right,top]]=rig.poses[0][0][1];
  const mask=document.createElement("canvas");
  mask.width=right-u;
  mask.height=v-top;
  const c=mask.getContext("2d");
  c.drawImage(atlas,u,top,mask.width,mask.height,0,0,mask.width,mask.height);
  c.globalCompositeOperation="source-in";
  c.fillRect(0,0,mask.width,mask.height);
  return {rig,mask};
}

function overlay() {
  if (!canvas) {
    canvas=document.createElement("canvas");
    canvas.id="portal-wipe";
    canvas.width=1600;
    canvas.height=900;
    canvas.setAttribute("aria-hidden","true");
    Object.assign(canvas.style,{position:"fixed",inset:"0",width:"100%",height:"100%",
      objectFit:"cover",zIndex:"52",touchAction:"none"});
    document.body.append(canvas);
  }
  return canvas.getContext("2d");
}

function draw(ctx,art,clip,type,out,frame,end) {
  canvas.dataset.frame=String(frame);
  ctx.setTransform(2,0,0,2,800,450);
  ctx.globalAlpha=1;
  ctx.clearRect(-400,-225,800,450);
  if (!clip || frame===0 || frame===end) {
    // Even at a non-native aspect ratio the held frame must hide every
    // pixel of the room being replaced, including its controls.
    ctx.globalAlpha=out?frame/end:1-frame/end;
    ctx.fillRect(-400,-225,800,450);
    return;
  }
  if (type===2) ctx.scale(-1,1);
  for (const [i,track] of clip.tracks.entries()) {
    const quads=[];
    // B mirrors the entire strip, including its translation. The baker
    // verifies that tracks 2 and 3 are the reflected copies of 0 and 1.
    appendPose(art.rig,i<2?track:clip.tracks[i-2],frame,quads);
    ctx.save();
    if (i>=2) ctx.scale(-1,-1);
    ctx.beginPath();
    for (const q of quads) {
      const [[x,y],,[u,v]]=q.dst;
      ctx.globalAlpha=parseInt(q.tint.slice(-2),16)/255;
      if (q.solid) {
        ctx.moveTo(x,y);
        for (let k=1;k<4;k++) ctx.lineTo(...q.dst[k]);
        ctx.closePath();
      } else {
        ctx.save();
        ctx.scale(-1,1);
        ctx.drawImage(art.mask,-x,v,x-u,y-v);
        ctx.restore();
      }
    }
    ctx.fill();
    ctx.restore();
  }
}

export function clearWipe() {
  active?.abort();
  active=undefined;
  canvas?.remove();
  canvas=undefined;
}

// out=true holds an opaque frame while the next room loads. Incoming
// and outgoing directions are selected separately by their own portal.
export async function portalWipe(type,out,{instant=false,version=""}={}) {
  active?.abort();
  const task=active=new AbortController();
  const ctx=overlay();
  const name=type==null?"fade":"FADE_"+(out?"OUT_":"IN_")+(type===1||type===2?"A":"B");
  canvas.dataset.clip=name;
  const duration=type==null?10:20;
  if (instant) {
    if (out) draw(ctx,null,null,type,true,duration,duration);
    else clearWipe();
    return;
  }
  draw(ctx,null,null,type,out,0,duration);
  if (type!=null && !cache) {
    // A stalled atlas decode must not hold up a room change or an
    // emergency clear. Cache only the successfully decoded art.
    const request=new AbortController();
    const cancel=()=>request.abort();
    const timer=setTimeout(cancel,3000);
    task.signal.addEventListener("abort",cancel,{once:true});
    try {
      const art=await Promise.race([load(version,request.signal),
        new Promise(resolve=>request.signal.addEventListener("abort",()=>resolve(null),{once:true}))]);
      if (art && !task.signal.aborted) cache=art;
    } catch {
      // Missing art falls back to the plain ten-frame fade.
    } finally {
      clearTimeout(timer);
      task.signal.removeEventListener("abort",cancel);
    }
  }
  if (task.signal.aborted) return;
  const clip=type==null?null:cache?.rig.clips[name],end=clip?clip.tracks[clip.main].length-1:10;
  if (!clip) canvas.dataset.clip="fade";
  await new Promise(resolve=>{
    let raf,previous=performance.now(),time=0,last=0;
    function tick(now) {
      const paused=document.hidden || document.body.classList.contains("rotate");
      if (!paused) time+=Math.min(100,Math.max(0,now-previous))*60/1000;
      previous=now;
      const frame=Math.min(end,Math.floor(time));
      if (frame!==last) draw(ctx,cache,clip,type,out,frame,end);
      last=frame;
      if (frame===end) resolve();
      else raf=requestAnimationFrame(tick);
    }
    task.signal.addEventListener("abort",()=>{cancelAnimationFrame(raf);resolve();},{once:true});
    raf=requestAnimationFrame(tick);
  });
  if (!task.signal.aborted && !out) clearWipe();
}
