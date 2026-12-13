// The theatre has a seekable 60 Hz clock. Sample every track from that clock,
// including tracks whose intro and loop are different from the actor's main one.
import * as THREE from "../vendor/three.module.js";
import {heroes} from "./campaign.js";
import {menuDirection} from "./settings.js";
import {loadFont, drawText, textWidth} from "./font.js";
import {narrate, stopVoice, audioStatus, unlockAudio, toggleAudio, routeSpeech} from "./sfx.js";
import {dramaPause} from "./drama-ui.js";
export {showDramaCard} from "./drama-ui.js";

const base = "../../data/web/drama/";
const books = {A:heroes.gwen,B:heroes.cornelius,C:heroes.mercedes,D:heroes.oswald,E:heroes.velvet};
let current;
export const dramaActive = () => !!current;
const clamp = x => Math.max(0,Math.min(1,x));
const mix = (a,b,t) => a + (b-a)*t;
const wrap = (x,w) => x-Math.round(x/w)*w;
const last = (rows,t) => rows.findLast(r => r[0] <= t);
const time = t => Math.floor(t/3600)+":"+String(Math.floor(t/60)%60).padStart(2,"0");

async function read(path,V) {
  const res=await fetch(base + path + ".json" + V);
  if (!res.ok) throw Error(path+" ("+res.status+")");
  return res.json();
}

function keys(track,t) {
  const {length,loop,keys} = track;
  if (t>=length) t = loop<0 || loop>=length ? length-1 : loop+(t-loop)%(length-loop);
  const i=keys.findLastIndex(k=>k[0]<=t);
  const [start,pose,ink]=keys[i];
  if (!ink || i===0) return [pose,pose,1];
  const p=clamp((t-start)/((keys[i+1]?.[0]??length)-start));
  return [keys[i-1][1],pose,ink===2?p*p*(3-2*p):p];
}

// Render coloured, bilinearly warped FMBS quads. The same geometry is reused
// across frames and cast changes. Mesh slots are allocated only for visible ink.
const grid=8;
const weights=[];
const indices=[];
for (let j=0;j<=grid;j++) for (let i=0;i<=grid;i++) {
  const p=i/grid,q=j/grid,k=j*(grid+1)+i;
  weights.push([(1-p)*(1-q),p*(1-q),p*q,(1-p)*q]);
  if (i<grid && j<grid) indices.push(k,k+grid+1,k+1,k+1,k+grid+1,k+grid+2);
}
function rgba(hex="ffffffff") {
  if (hex.startsWith("#")) hex=hex.slice(1);
  return [0,2,4,6].map(i=>parseInt(hex.slice(i,i+2),16)/255);
}
function colorAt(rows,t) {
  if (!rows) return;
  const channels=[255,255,255,255];
  for (const [start,dt,...to] of rows) {
    if (t<start) break;
    const p=dt?clamp((t-start)/dt):1;
    for (let i=0;i<4;i++) channels[i]=mix(channels[i],to[i],p);
  }
  return channels.map(x=>Math.round(x).toString(16).padStart(2,"0")).join("");
}
function slot() {
  const geo=new THREE.BufferGeometry();
  geo.setIndex(indices);
  for (const [name,n] of [["position",3],["uv",2],["color",4]]) {
    geo.setAttribute(name,new THREE.BufferAttribute(new Float32Array(weights.length*n),n));
  }
  const material=new THREE.MeshBasicMaterial({transparent:true,depthTest:false,depthWrite:false,
    vertexColors:true,side:THREE.DoubleSide,forceSinglePass:true});
  const mesh=new THREE.Mesh(geo,material);
  mesh.frustumCulled=false;
  return mesh;
}
function geometry(mesh,tex,q,from,f,tint) {
  const attrs=mesh.geometry.attributes;
  const material=mesh.material;
  const map = q.solid ? null : tex;
  if (!!material.map !== !!map) material.needsUpdate=true;
  material.map=map;
  material.blending=q.blend===0 || q.blend===6 ? THREE.NormalBlending : THREE.AdditiveBlending;
  if (q.credits && q.blend===2) {
    // FRONT has transparent red corners. Subtract source * alpha, leaving
    // the destination unchanged at alpha zero.
    material.blending=THREE.CustomBlending;
    material.blendEquation=THREE.ReverseSubtractEquation;
    material.blendSrc=THREE.SrcAlphaFactor;
    material.blendDst=THREE.OneFactor;
    material.blendEquationAlpha=THREE.AddEquation;
    material.blendSrcAlpha=THREE.ZeroFactor;
    material.blendDstAlpha=THREE.OneFactor;
  }
  material.opacity=q.blend===1 && !q.fullAdd ? .25 : 1;
  if (mesh.from===from && mesh.pose===q && mesh.f===f && mesh.tint===tint) return;
  mesh.from=from;
  mesh.pose=q;
  mesh.f=f;
  mesh.tint=tint;
  const mult=rgba(tint), fog=rgba(q.tint);
  const source=(Array.isArray(q.color)?q.color:Array(4).fill(q.color));
  const color=source.map(c=>rgba(c).map((v,i)=>v*mult[i]*fog[i]));
  if (q.stage && from!==q && f<1 && (q.color!==from.color || q.tint!==from.tint)) {
    const oldFog=rgba(from.tint);
    for (let k=0;k<4;k++) {
      const old=rgba(Array.isArray(from.color)?from.color[k]:from.color);
      for (let i=0;i<4;i++) color[k][i]=mix(old[i]*mult[i]*oldFog[i],color[k][i],f);
    }
  }
  if (q.credits) {
    // FMBS credits use display-space colour. Without this conversion the
    // dark masks behind FIN2's pen strokes appear on a light grey field.
    for (const c of color) for (let i=0;i<3;i++)
      c[i]=c[i]<=.04045 ? c[i]/12.92 : ((c[i]+.055)/1.055)**2.4;
  }
  const dst=q.dst.map(([x,y],i)=>[mix(from.dst[i][0],x,f),-mix(from.dst[i][1],y,f)]);
  const uv=q.uv.map(([x,y])=>[x/tex.image.width,y/tex.image.height]);
  for (const [a,values,n] of [[attrs.position,dst,2],[attrs.uv,uv,2],[attrs.color,color,4]]) {
    const out=a.array;
    for (let k=0;k<weights.length;k++) {
      const w=weights[k];
      for (let j=0;j<n;j++) out[k*a.itemSize+j]=
        values[0][j]*w[0]+values[1][j]*w[1]+values[2][j]*w[2]+values[3][j]*w[3];
    }
    a.needsUpdate=true;
  }
}
export function stageView(renderer) {
  const scene=new THREE.Scene(),camera=new THREE.OrthographicCamera(-400,400,225,-225,1,200);
  camera.position.z=100;
  const meshes=[],textures=new Set(),rigs=new Map();
  let offset=0,disposed=false;
  async function load(drama, V) {
    const set=await read(drama.area,V);
    const names=new Set([...set.groups.flatMap(g=>g.parts.map(p=>p[0])),...drama.actors.map(a=>a.rig)]);
    await loadRigs(names,V,base,rig=>{
      if (rig.source==="RESD_op_press_start.mbs") {
        // FMBS stores outgoing tweens. Convert the 48/12/48/8 pulse for
        // the incoming interpolation used by this player.
        const track=rig.clips.PRESS.tracks[0],keys=track.keys;
        track.keys=[[0,keys[0][1],0],...keys.map(([t,pose,ink],i)=>[t,keys[i+1]?.[1]??pose,ink])];
      }
      // Bit 2 uses vertex colour without a texture. Sampling the atlas
      // borders here would cut vertical black bands into Area77's sky.
      for (const pose of rig.poses) for (const q of pose) {
        q.stage=true;
        if (q.flags&4) q.solid=true;
      }
    });
    return set;
  }
  // Image decode can remain pending indefinitely in a starved/headless GPU
  // process (observed as CVDisplayLink -6670 and no __ready). Retry the image
  // load a few times with a hard timeout instead of hanging the title forever.
  // Web-only robustness; marked B in docs/44.
  async function loadTexture(url,tries=3) {
    let last;
    for (let i=0;i<tries;i++) {
      try {
        return await Promise.race([
          new THREE.TextureLoader().loadAsync(url),
          new Promise((_,reject)=>setTimeout(()=>reject(Error("texture timeout "+url)),8000)),
        ]);
      } catch (error) {
        last=error;
        await new Promise(r=>setTimeout(r,150));
      }
    }
    throw last;
  }
  async function loadRigs(names,V="",root=base,prepare) {
    await Promise.all([...names].map(async name=>{
      if (rigs.has(name)) return;
      const res=await fetch(root+name+"/rig.json"+V);
      if (!res.ok) throw Error("缺少动画 "+name);
      const rig=await res.json();
      prepare?.(rig);
      await Promise.all(Object.entries(rig.textures).map(async ([i,row])=>{
        const tex=await loadTexture(root+name+"/"+row.file+V);
        if (disposed) { tex.dispose(); return; }
        tex.flipY=false;
        tex.colorSpace=THREE.SRGBColorSpace;
        textures.add(tex);
        rig.textures[i]=tex;
      }));
      rigs.set(name,rig);
    }));
  }
  function draw(rigID,name,t,x=0,y=0,sx=1,sy=1,rz=0,tint,variant=0,scenery=false) {
    const rig=rigs.get(rigID),clip=rig.clips[name];
    const cos=Math.cos(rz),sin=Math.sin(rz);
    const left=400/camera.zoom,top=225/camera.zoom;
    for (const track of clip.tracks) {
      if (track.hideEnd && t>=track.length) continue;
      const [before,now,p]=keys(track,t);
      const pose=rig.poses[now],old=rig.poses[before];
      for (let i=0;i<pose.length;i++) {
        // Some GUI tracks multiplex alternative book covers on one skeleton.
        const q=pose[i];
        if (q.variant!=null && q.variant!==variant) continue;
        const same=old.length===pose.length && old[i]?.tex===q.tex &&
          old[i].uv.every(([u,v],k)=>u===q.uv[k][0] && v===q.uv[k][1]);
        const from=same?old[i]:q;
        // A full revolution of Area77 spans 1,024 instances. Cull rotated
        // scenery in screen space before allocating WebGL mesh slots.
        if (scenery) {
          let outside=15;
          for (let i=0;i<4 && outside;i++) {
            const dx=sx*mix(from.dst[i][0],q.dst[i][0],p),dy=sy*mix(from.dst[i][1],q.dst[i][1],p);
            const u=x+dx*cos-dy*sin,v=y+dx*sin+dy*cos;
            outside&=(u>left?1:u< -left?2:0)|(v>top?4:v< -top?8:0);
          }
          if (outside) continue;
        } else if (!rz && (q.dst.every(([dx],k)=>sx*mix(from.dst[k][0],dx,p)+x>left+250) ||
                           q.dst.every(([dx],k)=>sx*mix(from.dst[k][0],dx,p)+x< -left-250))) continue;
        if (!meshes[offset]) { meshes[offset]=slot();scene.add(meshes[offset]); }
        const mesh=meshes[offset];
        mesh.renderOrder=offset++;
        mesh.visible=true;
        mesh.scale.set(sx,sy,1);
        mesh.position.set(x,-y,0);
        mesh.rotation.z=-rz;
        geometry(mesh,rig.textures[q.tex],q,from,same?p:1,tint);
      }
    }
  }
  function show(drama,set,t) {
    const w=set.width;
    let cx=0,cy=0,zoom=1;
    for (const [start,dt,cmd,x,y,a,b,c] of drama.camera) {
      if (start>t) continue;
      const progress=dt?clamp((t-start)/dt):1;
      const p=cmd.endsWith("2") ? eased(progress,dt,cmd==="MOVE2"?a:b,cmd==="MOVE2"?b:c) : progress;
      if (cmd==="INIT") { cx=x;cy=y; }
      else if (cmd.startsWith("MOVE")) { cx+=wrap(x-cx,w)*p;cy=mix(cy,y,p); }
      else if (cmd.startsWith("SCALE") && a>0) zoom=mix(zoom,a/100,p);
    }
    camera.zoom=zoom;
    camera.updateProjectionMatrix();
    offset=0;
    function plane(group) {
      const {px,py,parts}=group;
      for (const [rig,name,x,y,sx,sy,rz,tint] of parts) {
        // ARD places instances in unprojected coordinates. A row of 15 tiles
        // 400 units apart on the .8 plane is drawn at 320 unit intervals.
        // Zero horizontal parallax pins the backdrop to the screen. Its ARD
        // world X may be hundreds or thousands of pixels beyond the viewport.
        const dx=wrap(x-cx,w)*px;
        const dy=py===0?y:(y-cy)*py;
        const period=Math.abs(px*w);
        draw(rig,name,t,dx,dy,sx,sy,rz,tint,0,true);
        if (period>0 && period<1800) {
          for (let d=period; d<900+Math.abs(dx) && d<=8*period; d+=period) {
            draw(rig,name,t,dx+d,dy,sx,sy,rz,tint,0,true);
            draw(rig,name,t,dx-d,dy,sx,sy,rz,tint,0,true);
          }
        }
      }
    }
    const split=set.actorPlane??set.groups.length;
    for (let i=0;i<split;i++) plane(set.groups[i]);
    const visible=[],actors=[];
    for (const actor of drama.actors) {
      let [x,y]=actor.pos;
      let face=1,name,frame=0,depth=0,visibleHere=false;
      for (const [start,dt,typ,xx,yy,flags,a,b,accel=0,brake=0] of actor.actions) {
        if (start>t) continue;
        if (typ===9) { visibleHere=false; continue; }
        if (typ===3) { x=xx;y=yy;visibleHere=!!a;depth=flags&32?-1:flags&16?1:0; }
        if (typ===4 || typ===5 || typ===6) {
          const progress=dt?clamp((t-start)/dt):1;
          const p=typ===6?eased(progress,dt,accel,brake):progress;
          x+=wrap(xx-x,w)*p;
          y=mix(y,yy,p);
        }
        if (a) {
          visibleHere=true;
          name=a;
          frame=t-start;
          face=flags&1 ? -1 : 1;
          const first=rigs.get(actor.rig).clips[a].length;
          if (b && frame>=first) { name=b; frame-=first; }
        }
      }
      if (visibleHere && name) actors.push({actor,name,frame,x,y,face,depth});
    }
    function renderActor({actor,name,frame,x,y,face},overlay) {
      const before=offset;
      const tint=colorAt(actor.colors,t);
      if (tint?.endsWith("00")) return;
      if (overlay) {
        draw(actor.rig,name,frame,x/zoom,y/zoom,face/zoom,1/zoom,0,tint);
      }
      else draw(actor.rig,name,frame,wrap(x-cx,w),y-cy,face,1,0,tint);
      if (offset>before) visible.push(actor.owner+"/"+name);
    }
    const overlays=[];
    for (const row of actors.sort((a,b)=>a.depth-b.depth)) {
      if (row.actor.rig==="staff" || row.actor.rig==="op_press_start") overlays.push(row);
      else renderActor(row,false);
    }
    for (let i=split;i<set.groups.length;i++) plane(set.groups[i]);
    for (const row of overlays) renderActor(row,true);
    for (let i=offset;i<meshes.length;i++) meshes[i].visible=false;
    renderer.render(scene,camera);
    return {visible,low:actors.filter(a=>(a.y-cy)*zoom>235).map(a=>a.actor.owner)};
  }
  function dispose() {
    disposed=true;
    for (const m of meshes) { m.geometry.dispose();m.material.dispose(); }
    for (const tex of textures) tex.dispose();
    scene.clear();
  }
  // Menu objects also carry their own origins in the 800 × 450 design space.
  function paint(items) {
    offset=0;
    for (const item of items) draw(...item);
    for (let i=offset;i<meshes.length;i++) meshes[i].visible=false;
    renderer.render(scene,camera);
  }
  return {load,loadRigs,paint,show,dispose};
}

const staffName=id=>id==="StaffRollTrue" || id==="StaffRollComplete";
const twoDigits=n=>String(n).padStart(2,"0");
function showStaff(view,cast,t) {
  const {lines,scrollFrames,finish,fin}=cast;
  // Native layout advances every TXT line by 40 and scrolls to the end
  // over the remaining song. @A and @f fire as their line enters at y=288.
  const line=lines.length*t/scrollFrames;
  const items=[["staffroll","BG",t]];
  const visible=[];
  for (let i=Math.max(0,Math.ceil(line-576/40));i<=line && i<lines.length;i++) {
    const row=lines[i],y=288+40*(i-line);
    if (row.image!=null) items.push(["staffroll","IMAGE"+twoDigits(row.image),0,0,y]);
    for (const [font,frame,x,scale] of row.glyphs || [])
      items.push(["staffroll","FONT_"+twoDigits(font),frame,x,y,scale]);
  }
  const index=lines.findLastIndex((row,i)=>i<=line && row.animation!=null);
  if (index>=0) {
    const clip="ANIME_"+twoDigits(lines[index].animation);
    items.push(["staffroll",clip,t-index*scrollFrames/lines.length]);
    visible.push(clip);
  }
  items.push(["staffroll","FRONT",0]);
  if (t>=finish) {
    items.push([fin,fin.toUpperCase(),t-finish]);
    visible.push(fin.toUpperCase());
  }
  view.paint(items);
  return ["staffroll/BG",...visible];
}

function fadeOpacity(cast,frame) {
  const fade=cast.effects.findLast(q=>q[0]<=frame && q[2]==="FADE" && (q[6]===128 || !q[6]));
  if (!fade) return 0;
  const amount=fade[1]<=1?1:clamp((frame-fade[0])/fade[1]);
  return fade[6]===128?amount:1-amount;
}

// op_drama.ssb and op_drama_[a-e].ssb, in the order used by 0x8113035a.
// The title player never records a story scene as read.
const titleReels=["OP_0_0","A0_0_0","B0_0_0","C0_0_0","D0_0_0","E0_0_0"];
export async function loadTitleReel({renderer,version="",index=0}) {
  const cast=await read(titleReels[index%titleReels.length],version);
  const view=stageView(renderer);
  let set,opacity,translation,font,sub,caption;
  try {
    if (cast.audio) {
      // The five SSBs also create the prompt. Only OP's ODB scripts
      // additional fades on it. Keep this out of normal story playback.
      cast.actors.push({owner:"op_press_start",rig:"op_press_start",pos:[0,0],
        actions:[[0,0,3,0,0,16,"PRESS",""]],colors:[]});
      translation=(await read("subtitles",version).catch(()=>null))?.scenes?.[cast.id];
      if (!translation) font=await loadFont(version).catch(()=>null);
    }
    set=await view.load(cast,version);
  } catch (e) {
    view.dispose();
    throw e;
  }
  const style=renderer.domElement.style;
  return {
    id:cast.id,audio:cast.audio,frames:cast.frames,
    show(t) {
      opacity??=style.opacity;
      const frame=Math.max(0,Math.min(cast.frames,t));
      style.opacity=String(1-fadeOpacity(cast,frame));
      const shot=view.show(cast,set,frame);
      if (cast.audio) {
        if (!sub) {
          sub=document.createElement("canvas");
          sub.className="reel-captions";
          sub.width=960;sub.height=108;
          Object.assign(sub.style,{position:"absolute",pointerEvents:"none",width:"100%",height:"auto"});
          renderer.domElement.parentNode?.append(sub);
        }
        const cue=last(cast.cues,frame);
        const active=cue && frame<cue[0]+cue[1];
        const zh=active && translation?.[cue[3]];
        const text=active ? zh||cue[4] : "";
        sub.style.inset=active && shot.low.includes(cue[2]) ? "4% 0 auto":"auto 0 10%";
        if (caption!==text) {
          captions(sub,font,text,!!zh);
          caption=text;
        }
      }
      return shot;
    },
    dispose() {
      sub?.remove();
      if (opacity!=null) style.opacity=opacity;
      view.dispose();
    }
  };
}

// MOVE2 includes acceleration and braking frame counts in its command payload.
function eased(p,length,a,b) {
  if (a<0 || b<0 || a+b>length || !length) return p;
  const t=p*length, total=length-(a+b)/2;
  if (t<a) return t*t/(2*a*total);
  if (t>length-b) return 1-(length-t)**2/(2*b*total);
  return (t-a/2)/total;
}
function captions(canvas,font,text,translated) {
  const ctx=canvas.getContext("2d");
  const {width,height}=canvas;
  ctx.clearRect(0,0,width,height);
  canvas.setAttribute("aria-label",text);
  if (!text) return;
  const rows=text.split("\n");
  const y=height/2-rows.length*15;
  ctx.shadowBlur=4;
  ctx.shadowColor="black";
  ctx.fillStyle="#080916d9";
  ctx.fillRect(0,y-6,width,rows.length*30+12);
  rows.forEach((line,i)=>{
    if (!font || translated) {
      ctx.font='500 23px "Songti SC",serif';
      ctx.fillStyle="#fff0d5";
      ctx.textAlign="center";
      ctx.fillText(line,width/2,y+i*30+22,width-30);
    } else {
      const s=Math.min(1,(width-32)/textWidth(font,line));
      drawText(ctx,font,line,(width-textWidth(font,line,s))/2,y+i*30,s);
    }
  });
}

function addTitles(select, entries, translations, flow) {
  const groups=new Map();
  const position=id=>flow?.titleIds?.[id]??Infinity;
  const sameTitle=new Map();
  entries=[...entries].sort((a,b)=>position(a.id)-position(b.id));
  for (const {id,script} of entries) {
    const [book,part,line]=id.split("_");
    const title=books[book[0]]||(book==="G0" ? "幕间" : position(id)>=1338 && position(id)<Infinity ? "生与死的齿轮" : "终焉");
    const opening=script.startsWith("op_drama");
    const label=opening?"标题演示 · 含后续剧情":title+" · 含后续剧情";
    if (!groups.has(label)) {
      const group=document.createElement("optgroup");
      group.label=label;
      groups.set(label,group);
      select.append(group);
    }
    const chapter=book[1]==="0"?"序章":"第"+book[1]+"章";
    const stage=book[0]==="F"?"第"+part+"幕":
      ({2:"开篇",3:"途中",4:"决战",6:"尾声"})[part]||"第"+part+"幕";
    const source=flow?.text?.[position(id)];
    const occurrence=1+(sameTitle.get(source)||0);
    sameTitle.set(source,occurrence);
    const suffix=id.endsWith("_A")?" A":id.endsWith("_B")?" B":occurrence>1?" · "+occurrence:"";
    const caption=source ? source.split("\n").slice(1).join(" ")+suffix :
      opening?title+" · 标题演示":book==="G0"?books[script[0]]+" · 第"+script[1]+"章":
      title+" · "+chapter+" "+stage+" "+line+(id.endsWith("_A")||id.endsWith("_B")?suffix:"");
    const dialogue=book!=="G0" && id!=="A0_2_3";
    groups.get(label).append(new Option(caption+(translations[id]?"　中日":dialogue?"　日":""),id));
  }
}

export async function openDrama({version="",id="A1_2_1",autoClose=false,hero}={}) {
  if (current) return current;
  const root=document.createElement("section");
  root.id="theatre";
  root.setAttribute("role","dialog");
  root.setAttribute("aria-modal","true");
  root.setAttribute("aria-label","剧情剧场");
  root.innerHTML=`
    <div class="screen"><canvas class="film"></canvas><div class="shade"></div>
      <canvas class="captions" width="960" height="108" role="img"></canvas></div>
    <div class="bar top"><select aria-label="选择演出"></select>
      <span class="spacer"></span><button class="lang" hidden>中文字幕</button>
      <button class="mute"></button><button class="leave">返回</button></div>
    <div class="bar bottom"><button class="play">暂停</button>
      <input type="range" min="0" step="1" value="0" aria-label="剧情进度">
      <output></output></div>
    <div class="message" role="status">正在布置舞台…</div>`;
  const previous=document.activeElement;
  document.body.append(root);
  const $=q=>root.querySelector(q);
  const film=$(".film"), sub=$(".captions"), select=$("select"), range=$("input"), msg=$(".message");
  const play=$(".play"),mute=$(".mute"),lang=$(".lang");
  if (autoClose) {
    root.classList.add("story");
    select.hidden=true;
    $(".leave").textContent="跳过";
  }
  const lifetime=new AbortController();
  const {signal}=lifetime;
  let resolve;
  current=new Promise(done=>resolve=done);
  const closing=current;
  let renderer,view,cast,set,font,raf,generation=0,frame=0,stamp=0,stalled=0,caption,translation,score;
  let playing=false,scrub=false,translated=true,busy=true,pause=null;
  // A seek far ahead of the decoded voice (or a headless/blocked audio clock
  // that never advances) must still let the picture reach the cut. Web-only
  // fallback; marked B in docs/24.
  let voiceFallback=false;
  const portrait=()=>document.body.classList.contains("rotate") || matchMedia("(orientation:portrait) and (any-pointer:coarse)").matches;
  const active=()=>playing && !pause && !scrub && !busy && !portrait() && !document.hidden;
  function render() {
    if (!cast || busy) return;
    root.dataset.frame=String(Math.floor(frame));
    range.value=String(Math.floor(frame));
    $("output").textContent=time(frame)+" / "+time(cast.frames);
    if (staffName(cast.id)) {
      $(".shade").style.opacity="0";
      root.dataset.cast=showStaff(view,cast,frame).join(" ");
      return;
    }
    const {visible,low}=view.show(cast,set,frame);
    root.dataset.cast=visible.join(" ");
    // Japanese intertitles are already drawn by G_Word. A translated caption
    // uses the matching paragraph's FMBS reveal time without duplicating it.
    const cue=last(translated && translation && cast.intertitles || cast.cues,frame);
    const activeCue=cue && frame<cue[0]+cue[1];
    const zh=translated && activeCue && translation?.[cue[3]];
    const text=activeCue ? zh||cue[4] : "";
    const staff=visible.some(part=>part.startsWith("staff/N_"));
    sub.classList.toggle("above",!!activeCue && (staff || low.includes(cue[2])));
    if (caption!==text) {
      captions(sub,font,text,!!zh);
      caption=text;
    }
    $(".shade").style.opacity=fadeOpacity(cast,frame);
  }
  function sync() {
    stopVoice();
    score?.pause();
    if (active() && cast && (!cast.scrollFrames || frame<cast.scrollFrames)) {
      narrate(cast.audio,frame+(cast.audioOffset||0),"event");
      if (score && audioStatus().enabled) {
        score.currentTime=frame/60;
        score.play().catch(()=>{});
      }
    }
    stamp=performance.now();
    stalled=0;
    voiceFallback=false;
    play.textContent=playing?"暂停":cast && frame>=cast.frames?"重播":"播放";
    mute.textContent=audioStatus().enabled?"静音":"开声音";
    root.dataset.playing=String(active());
  }
  function tick(now) {
    if (active() && cast) {
      const elapsed=Math.max(0,now-stamp);
      const a=audioStatus();
      // Follow the decoded track. A silent user preference, a blocked autoplay
      // or a shorter voice track must still let the picture reach the last cue.
      if (a.playing && a.voiceId===cast.audio && !a.ended && a.voice>0) {
        const voiceFrame=a.voice*60-(cast.audioOffset||0);
        // Dramatic seeks can be much later than the voice clock (a blocked
        // autoplay keeps it near zero). Do not pull the picture back.
        if (frame>voiceFrame+600) voiceFallback=true;
        if (voiceFallback) frame+=elapsed*.06;
        else {
          frame=Math.max(0,voiceFrame);
          if (score && Math.abs(score.currentTime-a.voice)>.15) score.currentTime=a.voice;
        }
        stalled=0;
      } else if (!a.enabled || a.ended || !a.playing || (stalled+=elapsed)>1500) {
        frame+=elapsed*.06;
      }
      if (frame>=cast.frames) {
        if (autoClose) { close("end"); return; }
        frame=cast.frames;
        playing=false;
        sync();
      }
      render();
    }
    stamp=now;
    raf=requestAnimationFrame(tick);
  }
  function toggle() {
    if (busy || pause) return;
    if (frame>=cast.frames) frame=0;
    playing=!playing;
    unlockAudio();
    sync();
  }
  function pauseMenu() {
    if (busy || pause || portrait()) return;
    unlockAudio();
    pause=dramaPause(root,version,font,reason=>{
      if (reason!=="cancel") {close(reason);return;}
      pause.dispose();
      pause=null;
      root.focus({preventScroll:true});
      sync();
    });
    sync();
  }
  function close(reason) {
    if (signal.aborted) return;
    lifetime.abort();
    ++generation;
    cancelAnimationFrame(raf);
    stopVoice();
    score?.pause();
    pause?.dispose();
    view?.dispose();
    renderer?.dispose();
    renderer?.forceContextLoss();
    root.remove();
    previous?.focus({preventScroll:true});
    current=null;
    resolve(reason==="end" || reason==="next"?reason:"skip");
  }
  function fail(e) {
    playing=false;
    sync();
    msg.hidden=false;
    msg.textContent="演出载入失败 · "+e.message;
  }
  async function selectFilm() {
    const token=++generation;
    const eid=select.value;
    busy=play.disabled=range.disabled=true;
    playing=scrub=false;
    sync();
    msg.hidden=false;
    msg.textContent="正在布置舞台…";
    root.dataset.id="";
    view?.dispose();
    view=stageView(renderer);
    cast=set=null;
    score=null;
    try {
      const data=await read(eid,version);
      if (token!==generation) return;
      if (staffName(eid)) {
        if (data.schema!=="odin-sphere-port/staff-roll@1") throw Error("片尾格式不兼容");
        await view.loadRigs(["staffroll",data.fin],version,base,rig=>{
          const pen=rig.clips.FIN2?.tracks.at(-1);
          if (pen) {
            // The pen progressively reveals "fin" with small black masks.
            // Its final hold leaves these outside the lettering. Do not
            // draw the spent masks over the charcoal background.
            const end=pen.keys.at(-1)[1];
            rig.poses[end]=rig.poses[end].filter(q=>!((q.flags&4) && q.color==="#000000ff"));
          }
          for (const pose of rig.poses) for (const q of pose) {
            q.stage=q.credits=true;
            if (q.flags&4) q.solid=true;
          }
        });
      } else {
        const variant=data.castVariants?.[hero];
        for (const actor of data.actors) {
          const alternate=variant?.[actor.owner];
          if (alternate) actor.rig=alternate;
        }
        root.dataset.playcha=data.actors.find(a=>a.owner==="playcha")?.rig || "";
        const stage=await view.load(data,version);
        if (token!==generation) return;
        set=stage;
        if (eid==="F6_2_2_A") {
          // This scene starts slot 111 separately from the voice track.
          // The same song continues under StaffRollTrue.
          const runtime=await read("../audio/runtime",version).catch(()=>null);
          if (token!==generation) return;
          const file=runtime?.event?.OS_M111_RE;
          if (file) {
            score=new Audio(base+"../audio/"+file+version);
            routeSpeech(score);
          }
        }
      }
      if (token!==generation) return;
      cast=data;
      translation=translations[eid];
      lang.hidden=!translation;
      frame=0;
      caption=null;
      range.max=String(cast.frames);
      busy=play.disabled=range.disabled=false;
      msg.hidden=true;
      render();
      playing=true;
      root.dataset.id=eid;
      sync();
    } catch(e) {
      if (token===generation) fail(e);
    }
  }
  function seek(t) {
    if (busy) return;
    frame=Math.max(0,Math.min(t,cast.frames));
    if (frame===cast.frames) {
      if (autoClose && !scrub) { close("end"); return; }
      playing=false;
    }
    render();
    sync();
  }
  $(".leave").onclick=close;
  play.onclick=toggle;
  film.onclick=autoClose?pauseMenu:toggle;
  mute.onclick=()=>{toggleAudio();sync();};
  lang.onclick=()=>{
    translated=!translated;
    lang.textContent=translated?"中文字幕":"日文字幕";
    render();
  };
  range.oninput=()=>{scrub=true;seek(+range.value);};
  range.onchange=()=>{scrub=false;seek(+range.value);};
  range.onpointercancel=()=>{scrub=false;sync();};
  select.onchange=selectFilm;
  root.addEventListener("drama-pad",e=>{
    if (portrait() || document.hidden) return;
    const code=e.detail;
    if (pause) pause.key(code,false);
    else if (code==="Escape") pauseMenu(); // gamepad Start
    else if (code==="KeyK") close();
    else if (code==="Space") toggle();
  },{signal});
  window.addEventListener("keydown",e=>{
    if (e.altKey || e.metaKey || e.ctrlKey) return;
    if (portrait() || document.hidden) return;
    const code=menuDirection(e.code);
    if (pause) pause.key(code,e.repeat);
    else if (e.code==="Escape") close();
    else if ((e.code==="Enter" || e.code==="NumpadEnter") && e.target!==select &&
             !(e.target.tagName==="BUTTON" && root.contains(e.target))) {
      if (!e.repeat) pauseMenu();
    }
    else if (e.target===select || e.target===range || e.target.tagName==="BUTTON" && e.code==="Enter") return;
    else if (e.code==="Space") { if (!e.repeat) toggle(); }
    else if (code==="ArrowRight" || code==="ArrowLeft") seek(frame+(code==="ArrowRight"?300:-300));
    else return;
    e.preventDefault();
    e.stopPropagation();
  },{capture:true,signal});
  let rotated=portrait();
  function rotate() {
    if (portrait()===rotated) return;
    rotated=portrait();
    sync();
  }
  window.addEventListener("resize",rotate,{signal});
  matchMedia("(orientation:portrait) and (any-pointer:coarse)").addEventListener("change",rotate,{signal});
  document.addEventListener("visibilitychange",sync,{signal});
  root.tabIndex=-1;
  root.focus({preventScroll:true});
  let translations={};
  async function begin() {
   try {
    renderer=new THREE.WebGLRenderer({canvas:film,alpha:false,antialias:false});
    renderer.setSize(1280,720,false);
    renderer.setClearColor(0x090c18);
    const manifest=await read("manifest",version);
    if (signal.aborted) return closing;
    if (manifest.subtitles) {
      // Translation is a local overlay. Missing overlays must not block the chapter.
      try { translations=(await read(manifest.subtitles,version)).scenes || {}; }
      catch (e) { console.warn("本地字幕未读到，使用原文", e); }
    }
    font=await loadFont(version).catch(()=>null);
    if (signal.aborted) return closing;
    let flow;
    if (!autoClose) {
      try { flow=await read("../story-flow",version); }
      catch (e) { console.warn("未读到本机剧目标题，使用章节编号",e); }
      if (signal.aborted) return closing;
    }
    addTitles(select,manifest.scenes,translations,flow);
    if (!autoClose && id.endsWith("0_0_0")) {
      id=id[0]==="A"?"A1_2_1":id[0]+"0_2_2";
    }
    if (autoClose && staffName(id)) select.append(new Option("演职人员",id));
    else if (!manifest.scenes.some(q=>q.id===id)) throw Error("找不到指定演出");
    select.value=id;
    raf=requestAnimationFrame(tick);
    selectFilm();
   } catch(e) { if (!signal.aborted) fail(e); }
  }
  begin();
  return closing;
}
