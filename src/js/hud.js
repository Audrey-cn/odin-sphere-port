import {preferences as prefs} from "./settings.js";
// v1.7: the berserk gauge hint follows the live input mode, so a finger UI
// never shows the keyboard letter "R" under the gauge.
import {label as inputLabel} from "./input-mode.js";
import {appendPose} from "./boot.js";
// Refined interface. All offsets within a sprite come from its FMBS track.
import { GROUND_Y } from "./world.js";
import {createRankHud} from "./rank-hud.js";
import {portalRenderer} from "./portal-hud.js";
import {miniMap} from "./hud-map.js";

const loadImage = src => new Promise((resolve,reject)=>{
  const image = new Image();
  image.onload = ()=>resolve(image);
  image.onerror = ()=>reject(Error("HUD texture: " + src));
  image.src = src;
});

// A missing optional restoration pack leaves the original DOM readout in place.
export function createHud({version="",onPortals,onOpenMap}={}) {
  const root = document.getElementById("hud");
  const base = new URL("../../data/web/hud/",import.meta.url);
  const url = path => new URL(path,base).href+version;
  let latest, painting, pending,rank,loading,portals;
  function start() {
    if (onPortals) Promise.all([
      fetch(url("../village/portal-art/manifest.json")).then(r=>r.json()),
      loadImage(url("../village/portal-art/atlas.webp"))
    ]).then(([data,image])=>{
      portals=portalRenderer(data,image);
      latest.portals=portals;
      onPortals(data,image);
      root.classList.add("has-signs");
      painting?.(latest);
    }).catch(e=>console.warn("出入口圖層",e));
    pending = Promise.all([
      fetch(url("manifest.json")).then(r=>{
        if (!r.ok) throw Error("HUD manifest: HTTP "+r.status);
        return r.json();
      }),
      loadImage(url("atlas.webp")),
    ]).then(([data,atlas])=>{
      if (data.schema!=="odin-sphere-port/hud@1") throw Error("HUD schema");
      const canvas = document.createElement("canvas");
      canvas.id = "battleHud";
      canvas.setAttribute("aria-hidden","true");
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const paint = renderer(canvas,ctx,data,atlas,url,()=>painting?.(latest),onOpenMap);
      paint(latest);
      root.append(canvas);
      root.classList.add("has-gauges");
      painting = paint;
    }).catch(e=>console.warn("战斗界面资源未加载", e));
  }
  return model=>{
    if (!root || document.body.classList.contains("menu")) return;
    latest = model;
    model.portals=portals;
    if ((model.live || model.final) && !loading) {
      loading=Promise.all([fetch(url("../village/ranks.json")).then(r=>r.json()),
        loadImage(url("../village/ranks.webp"))]).then(([data,image])=>{
        if (data.schema!=="odin-sphere-port/ranks@1") throw Error("rank schema");
        rank=createRankHud(data,image);
        latest.rank=rank;
        painting?.(latest);
      }).catch(e=>console.warn("評價圖層",e));
    }
    model.rank=rank;
    if (!model.live && !model.final) rank?.reset();
    if (!pending) start();
    else painting?.(model);
  };
}

function renderer(canvas,ctx,{sprites,maps,layout,tutorial,motions,rage:rig},atlas,url,repaint,onOpenMap) {
  let current, image, epoch=0;
  const cockpit=layout?.COCKPIT ?? {CLASSIC_POS_X:-300,CLASSIC_POS_Y:-165,PXP_POS_X:370,PXP_POS_Y:-180,
    RADAR_POS_X:118,RADAR_POS_Y:-170,RADAR_WIDTH:400,RADAR_HEIGHT:173,RADAR_SCALE:.095};
  const stageMap=miniMap(url,loadImage,repaint,tutorial,layout?.STAGEMAP,onOpenMap);
  const coarse=matchMedia("(any-pointer:coarse)");
  const touch=matchMedia("(any-pointer:coarse), (max-width:680px)");
  const clip = (x,y,w,h)=>{
    ctx.beginPath();
    ctx.rect(x,y,w,h);
    ctx.clip();
  };
  function sprite(id,x=0,y=0,scale=1) {
    const row = sprites[id];
    if (!row) return;
    const [u,v,w,h,dx,dy,res] = row;
    ctx.drawImage(atlas,u,v,w,h,x+dx*scale,y+dy*scale,w/res*scale,h/res*scale);
  }
  // Keep empty and full keys from the same source animation. Clip just the
  // changing fill to the exact gameplay fraction, including at zero health.
  function bar(key,x,y,start,span,fraction) {
    if (key==="hp") mark("hp",spriteBox("hpEmpty",x,y));
    sprite(key+"Empty",x,y);
    if (fraction<=0) return;
    ctx.save();
    clip(x+start,y-16,span*Math.min(1,fraction),32);
    sprite(key+"Full",x,y);
    ctx.restore();
  }
  // v2.2 diegetic HUD taps: record the painted rectangles in CSS pixels so
  // game.js can drop transparent buttons exactly over the original HP bar and
  // PP crystal row (tap HP → item ring, tap PP → skill wheel). The transform
  // already carries the device-pixel ratio, so dividing by canvas.width /
  // innerWidth converts device coordinates back to CSS px.
  const hits = {};
  function cssBox(local) {
    const m = ctx.getTransform();
    const pts = [[local.x,local.y],[local.x+local.w,local.y],
      [local.x,local.y+local.h],[local.x+local.w,local.y+local.h]];
    let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
    for (const [x,y] of pts) {
      const px=m.a*x+m.c*y+m.e, py=m.b*x+m.d*y+m.f;
      x0=Math.min(x0,px);y0=Math.min(y0,py);x1=Math.max(x1,px);y1=Math.max(y1,py);
    }
    const ratio=canvas.width/(innerWidth||1)||1;
    return {x:x0/ratio,y:y0/ratio,w:(x1-x0)/ratio,h:(y1-y0)/ratio};
  }
  function spriteBox(id,x=0,y=0,scale=1) {
    const row=sprites[id];
    if (!row) return null;
    const [u,v,w,h,dx,dy,res]=row;
    return {x:x+dx*scale,y:y+dy*scale,w:w/res*scale,h:h/res*scale};
  }
  function mark(key,local) {
    if (!local) return;
    const next=cssBox(local), prev=hits[key];
    hits[key]=prev?{x:Math.min(prev.x,next.x),y:Math.min(prev.y,next.y),
      w:Math.max(prev.x+prev.w,next.x+next.w)-Math.min(prev.x,next.x),
      h:Math.max(prev.y+prev.h,next.y+next.h)-Math.min(prev.y,next.y)}:next;
  }
  if (typeof window!=="undefined") window.__hudHits=hits;
  function gauge({hero,state,maxHp,powers,level}) {
    const hp = Math.max(0,state.hp);
    sprite("crest");
    mark("crest",spriteBox("crest",0,0));
    sprite("weapon_"+hero);
    // Both PP crystals use eight 8-frame poses plus the loop endpoint.
    const crystal = hero==="gwen" || hero==="cornelius" ? "Blue" : "Red";
    const crystalFrame = Math.floor((window.__dbg?.steps??0)/8)%8;
    sprite("crystal"+crystal+crystalFrame);
    // The crystal gem is part of the PP zone: tapping it opens the skill wheel.
    mark("pp",spriteBox("crystal"+crystal+crystalFrame,0,0));
    bar("hp",0,0,-33,120,hp/maxHp);
    if (powers) {
      const fraction=powers.pow/powers.g.powMax;
      if (fraction<1) {
        ctx.save();
        clip(-31+120*fraction,-27,120*(1-fraction),10);
        sprite("pow");
        ctx.restore();
      }
      sprite("powEnd");
      const digits=String(level);
      for (let i=0;i<digits.length;i++) sprite("level"+digits[i],(i-(digits.length-1)/2)*13);
      sprite("ppSlash");
      mark("pp",spriteBox("ppSlash",0,0));
      const pp=String(Math.floor(powers.pp)),cap=String(powers.maxPP);
      for (let i=0;i<pp.length;i++) {
        const x=(i+1-pp.length)*12;
        sprite("pp"+crystal+pp[i],x);
        mark("pp",spriteBox("pp"+crystal+pp[i],x));
      }
      for (let i=0;i<cap.length;i++) {
        sprite("limit"+crystal+cap[i],i*9);
        mark("pp",spriteBox("limit"+crystal+cap[i],i*9));
      }
    } else sprite("pow");
    const value = String(hp).slice(-4), limit = String(maxHp).slice(-4);
    for (let i=0;i<value.length;i++) {
      const x=(i+1-value.length)*10;
      sprite("current"+value[i],x);
      mark("hp",spriteBox("current"+value[i],x));
    }
    for (let i=0;i<limit.length;i++) {
      const x=i*9;
      sprite("limit"+limit[i],x);
      mark("hp",spriteBox("limit"+limit[i],x));
    }
  }

  // Oswald. FMBS 244 draws the dial. Object 245 draws the frame and
  // lettering, with a different animated track when full or transformed.
  let readyAt,wasFull=false,actor;
  const toned=new Map();
  function rageQuad({dst,tex,blend,tint,color}) {
    const [u,v,w,h]=sprites[tex];
    const rgba=[1,3,5,7].map(i=>parseInt(color.slice(i,i+2),16)*parseInt(tint.slice(i,i+2),16)/255);
    if (rgba[3]===0) return;
    let cached=toned.get(tex);
    if (!cached) {
      const tile=document.createElement("canvas");
      tile.width=w;
      tile.height=h;
      const c=tile.getContext("2d",{willReadFrequently:true});
      c.drawImage(atlas,u,v,w,h,0,0,w,h);
      const pixels=c.getImageData(0,0,w,h);
      cached={tile,c,pixels,original:pixels.data.slice(),rgb:"255,255,255"};
      toned.set(tex,cached);
    }
    const rgb=rgba.slice(0,3).map(Math.round).join(",");
    if (cached.rgb!==rgb) {
      const {pixels,original,c}=cached;
      for (let i=0;i<original.length;i+=4) {
        for (let j=0;j<3;j++) pixels.data[i+j]=original[i+j]*rgba[j]/255;
      }
      c.putImageData(pixels,0,0);
      cached.rgb=rgb;
    }
    const [origin,down,,right]=dst;
    ctx.save();
    ctx.globalAlpha=rgba[3]/255;
    if (blend===1) ctx.globalCompositeOperation="lighter";
    ctx.transform(right[0]-origin[0],right[1]-origin[1],
      down[0]-origin[0],down[1]-origin[1],origin[0],origin[1]);
    ctx.drawImage(cached.tile,0,0,1,1);
    ctx.restore();
  }
  function rageGauge({rage,state,body},anchored,sx,sy,w,h,zoom) {
    const tick=window.__dbg?.steps??0;
    const ratio=Math.max(0,Math.min(1,rage.ratio));
    const full=!rage.active && ratio===1;
    if (actor!==rage) {
      actor=rage;
      readyAt=undefined;
      wasFull=full;
    }
    if (full && !wasFull) readyAt=tick;
    wasFull=full;
    const burst=rig.clips.N_GAUGE_OSWALD_2;
    if (readyAt>tick || tick-readyAt>=burst.tracks[burst.main].length) readyAt=undefined;
    if (!prefs.hud || cockpit.DISP_OFF_BERSERKGAUGE) return;
    anchored((400+cockpit.BERSERKGAUGE_POS_X)*sx,(224+cockpit.BERSERKGAUGE_POS_Y)*sy);
    sprite("rageDisk");
    // 8141729e divides the integer percentage by 100/(26-1), then sets
    // the selected key and its remaining time. Durations include 5f keys.
    const percent=Math.floor(100*ratio),slot=Math.floor(percent/4);
    const a=rig.paths[slot],b=rig.paths[Math.min(slot+1,25)];
    const t=Math.max(0,1-(4-percent%4)/a.frames);
    for (const [i,sector] of a.sectors.entries()) {
      ctx.save();
      if (sector.blend===1) ctx.globalCompositeOperation="lighter";
      ctx.fillStyle=sector.color;
      ctx.beginPath();
      ctx.moveTo(0,0);
      for (const [j,[x,y]] of sector.points.entries()) {
        const [x1,y1]=b.sectors[i].points[j];
        ctx.lineTo(x+t*(x1-x),y+t*(y1-y));
      }
      ctx.fill();
      ctx.restore();
    }
    const pose=[];
    const frame=rig.clips.N_GAUGE_OSWALD_1;
    appendPose(rig,frame.tracks[0],tick,pose);
    if (rage.active || full) appendPose(rig,frame.tracks[rage.active?2:1],tick,pose);
    for (const q of pose) rageQuad(q);
    if (full) {
      ctx.save();
      ctx.globalAlpha=(50+205*Math.abs(Math.sin(tick/30)))/255;
      ctx.font="bold 14px sans-serif";
      ctx.textAlign="center";
      ctx.textBaseline="middle";
      ctx.lineWidth=3;
      ctx.strokeStyle="#000";
      ctx.fillStyle="#fff";
      const key=inputLabel("rage");
      ctx.strokeText(key,0,15);
      ctx.fillText(key,0,15);
      ctx.restore();
    }
    // 814174d0 spawns 246 once when the meter becomes full. Attachment
    // flag 4 -> 811a7888 -> 812d3010 -> 812e1c58, centre of actor box 1.
    if (readyAt!==undefined) {
      pose.length=0;
      for (const track of burst.tracks) appendPose(rig,track,tick-readyAt,pose);
      const box=body?.();
      const x=box?(box.x1+box.x2)/2:state.x;
      const y=box?(box.y1+box.y2)/2:GROUND_Y+state.y;
      anchored(w/2+(x-state.camX)*zoom,h/2+(state.camY-y)*zoom);
      for (const q of pose) rageQuad(q);
    }
  }

  // 812db4ca copies the actor frame into its Icon_RE object. Some icon
  // cycles are shorter than the main rig, including Gwen's walk (43/67).
  function playerIcon(hero,pose,t) {
    const clip=motions?.[hero]?.[pose];
    if (!clip) return "actor_"+hero;
    const {keys,frames,loop}=clip;
    if (t>=frames && loop>=0 && loop<frames) t=loop+(t-loop)%(frames-loop);
    let i=0, end=keys.length;
    while (i+1<end) {
      const j=(i+end)>>1;
      if (keys[j][0]<=t) i=j;
      else end=j;
    }
    return keys[i][1];
  }

  function radar({hero,pose,poseFrame=0,state,sceneId,markers=[],enemies=[],motion,loop}) {
    const key = sceneId?.toLowerCase(), map = maps[key];
    if (key!==current) {
      current=key;
      image=null;
      const token=++epoch;
      if (map) loadImage(url("radar/"+map.file)).then(tex=>{
        if (token!==epoch) return;
        image=tex;
        repaint();
      }).catch(e=>console.warn("雷达纹理未加载",e));
    }
    // The radar is a second view of the camera, not a player-centred strip.
    const {RADAR_WIDTH:w,RADAR_HEIGHT:h,RADAR_SCALE:k}=cockpit;
    const midX=state.camX, midY=state.camY-GROUND_Y;
    const x=wx=>(wx-midX)*k, y=wy=>(midY-wy)*k;
    const span=loop && state.bounds?.x2-state.bounds?.x1;
    const near=wx=>x(span>0?wx+span*Math.round((midX-wx)/span):wx);
    const icon=10*k*(layout?.RADAR.ICON_SCALE_RATIO??1);
    ctx.save();
    clip(-w/2,-h/2,w,h);
    const rx = map && state.x/5+map.x, ry = map && map.y-state.y/5;
    ctx.globalAlpha=layout?.RADAR.BG_ALPHA??.25;
    if (image && rx>=0 && ry>=0 && rx<image.width && ry<image.height) {
      const left=x(-map.x*5), step=span>0?span*k:0;
      const a=step?Math.floor((-w/2-left)/step):0, b=step?Math.floor((w/2-left)/step):0;
      for (let i=a;i<=b;i++) ctx.drawImage(image,left+i*step,y(map.y*5),image.width*k*5,image.height*k*5);
    } else if (motion?.floors) {
      ctx.beginPath();
      for (const [a,b,c,d] of motion.floors) {
        ctx.moveTo(x(a),y(-b));
        ctx.lineTo(x(c),y(-d));
      }
      ctx.strokeStyle="#fff";
      ctx.lineWidth=1;
      ctx.stroke();
    }
    ctx.globalAlpha=1;
    for (const m of markers) {
      if (m.fall || m.portalType===3 || m.portalType===4) continue;
      const a=near(m.anchorX??m.x), b=y(m.height??-(m.y??0));
      if (!m.event && sprites.doorA) {
        // 8145983a. Flags here are ORB destinations, independent of OSB type.
        sprite(m.flags?"doorB":m.lock?"doorC":"doorA",a,b);
      } else {
        ctx.fillStyle="#e0bc74";
        ctx.fillRect(a-1.5,b-(m.event?4:14),3,m.event?4:14);
      }
    }
    for (const e of enemies) if (e.hp>0) {
      const a=near(e.x), b=y(e.y);
      if (sprites["actor_"+e.kind]) sprite("actor_"+e.kind,a,b,icon);
      else {
        ctx.fillStyle="#ff8070";
        ctx.fillRect(a-2,b-8,4,8);
      }
    }
    ctx.save();
    ctx.translate(near(state.x),y(state.y));
    ctx.scale(state.facing<0?-1:1,1);
    sprite(playerIcon(hero,pose,poseFrame),0,0,icon);
    ctx.restore();
    const frameScale=state.viewW*k/140;
    ctx.scale(frameScale,frameScale);
    sprite("radar");
    ctx.restore();
  }

  return model=>{
    const {state,enemies=[]}=model;
    const w=innerWidth,h=innerHeight;
    if (!(w && h && state.viewW && state.viewH)) return;
    const d=Math.min(devicePixelRatio||1,2,Math.sqrt(2400000/(w*h)));
    if (canvas.width!==Math.round(w*d) || canvas.height!==Math.round(h*d)) {
      canvas.width=Math.round(w*d);
      canvas.height=Math.round(h*d);
    }
    const scale=Math.min(w/960,h/544);
    ctx.setTransform(d,0,0,d,0,0);
    ctx.clearRect(0,0,w,h);
    for (const key in hits) delete hits[key];
    const zoom=w/state.viewW;
    model.portals?.paint(ctx,model,zoom);
    if (!(prefs.gauges&1)) for (const e of enemies) if (e.hp>0 && e.maxHp>0) {
      const ax=w/2+(e.x-state.camX)*zoom, by=h/2+(state.camY-GROUND_Y-e.y)*zoom;
      ctx.setTransform(scale*d,0,0,scale*d,ax*d,by*d);
      bar("enemy",0,8,-26,52,e.hp/e.maxHp);
    }
    if (!(prefs.gauges&2) && (state.hp<model.maxHp || state.invuln>0)) {
      const ax=w/2+(state.x-state.camX)*zoom, by=h/2+(state.camY-GROUND_Y-state.y)*zoom;
      ctx.setTransform(scale*d,0,0,scale*d,ax*d,by*d);
      bar("player",0,8,-26,48,Math.max(0,state.hp)/model.maxHp);
    }
    const boss=enemies.find(e=>e.boss && e.hp>0);
    if (prefs.hud && boss) {
      ctx.setTransform(scale*d,0,0,scale*d,w*d/2,(h-74*scale)*d);
      bar("boss",0,0,-277,554,boss.hp/boss.maxHp);
    }
    // Refined uses an 800 x 448 UI plane centred at (0,0). On wider
    // displays keep the corner widgets pinned to their respective edges.
    const sx=scale*960/800, sy=scale*544/448;
    const anchored=(x,y)=>ctx.setTransform(d*sx,0,0,d*sy,d*x,d*y);
    anchored((400+cockpit.CLASSIC_POS_X)*sx,(224+cockpit.CLASSIC_POS_Y)*sy);
    if (prefs.hud) gauge(model);
    if (rig && model.hero==="oswald" && model.rage) rageGauge(model,anchored,sx,sy,w,h,zoom);
    if (prefs.hud && model.powers && sprites.phozonFrame1) {
      const digits=String(Math.min(999999,Math.max(0,Math.floor(model.powers.phozons))));
      // Manual p.15, #5. Reserve the touch pause target on small screens.
      const inset=(400-cockpit.PXP_POS_X)*sx;
      anchored(w-(coarse.matches?Math.max(65,inset):inset),(224+cockpit.PXP_POS_Y)*sy);
      sprite("phozonFrame"+digits.length);
      for (let i=0;i<digits.length;i++) sprite("phozon"+(7-digits.length+i)+"_"+digits[i]);
    }
    if (prefs.radar && (model.sceneId || enemies.length)) {
      anchored(w/2+cockpit.RADAR_POS_X*sx,(224+cockpit.RADAR_POS_Y)*sy);
      radar(model);
    }
    if (prefs.minimap && model.chapter && !model.final) {
      // v2.2: the top-right touch column is gone, so the clipped stage map is
      // no longer anchored on #ringKey. Its native 800×448 slot is translated
      // from the plane's top (y=0) and nudged left only as far as needed to
      // keep the whole 336×329 clipping box on screen. Nothing overlaps it:
      // the phozon counter keeps its own slot above the map's top edge.
      let dx=0,dy=0;
      if (layout?.STAGEMAP) {
        const s=layout.STAGEMAP;
        const boxW=s.SCI_W*s.SCALE*sx, boxH=s.SCI_H*s.SCALE*sy;
        const left=w-400*sx+sx*(s.POS_X-s.SCI_W*s.SCALE/2);
        const top=sy*(s.POS_Y-s.SCI_H*s.SCALE/2);
        dx=Math.min(0,(w-8)-boxW-left);
        dy=Math.max(0,8-top);
      }
      anchored(w-400*sx+dx,dy);
      stageMap(ctx,model);
    }
    if (model.rank && (model.live || model.final)) {
      ctx.setTransform(scale*d,0,0,scale*d,(w/2-480*scale)*d,(h/2-270*scale)*d);
      model.rank.draw(ctx,model.live,model.final,model.age);
    }
  };
}
