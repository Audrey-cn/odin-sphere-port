// 8146217a: live, clipped view on the same ORB paper as the field map.
import {battleMap} from "./map.js";

function neighbourhood({route,node,visited,won,checkpoints,revealed}) {
  const known=new Set(checkpoints), points=[], edges=[];
  const here=route.scenes[node];
  if (!here) return null;
  for (const [id,s] of route.scenes.entries()) {
    if (s.chapter!==here.chapter || !s.anchor) continue;
    const seen=id===node || visited.has(id);
    if (seen || revealed) {
      known.add(id);
      for (const p of s.portals) if (Number.isInteger(p.target)) known.add(p.target);
    }
    points.push({id,current:id===node,visited:seen,won:won.has(id)});
  }
  const visible=points.filter(p=>known.has(p.id));
  const byId=new Map(visible.map(p=>[p.id,p]));
  for (const a of visible) {
    for (const d of route.scenes[a.id].portals) {
      const b=byId.get(d.target);
      if (b && a.id<b.id && (revealed || a.visited || b.visited)) edges.push({a,b});
    }
  }
  return {visible,edges};
}

export function miniMap(url,loadImage,repaint,tutorial,layout) {
  let assets,loading,cache;
  const sheets=new Map();
  const path=name=>url("../battle-map/"+name);
  // The live minimap is painted into the aria-hidden battle canvas, so a
  // transparent native button over the same rect is the touch/mouse entry
  // to the atlas. It mirrors the manual's map key without covering the
  // title/pause controls or the new top-right status strip.
  let mapButton,hideTimer;
  if (typeof document!=="undefined") {
    mapButton=document.createElement("button");
    mapButton.id="minimapButton";
    mapButton.type="button";
    mapButton.setAttribute("aria-label","打開地圖");
    mapButton.setAttribute("aria-keyshortcuts","M");
    mapButton.tabIndex=-1;
    mapButton.hidden=true;
    Object.assign(mapButton.style,{position:"fixed",zIndex:"4",margin:"0",padding:"0",
      border:"0",background:"transparent",opacity:"0",cursor:"pointer",touchAction:"manipulation"});
    mapButton.onclick=e=>{
      e.stopPropagation();
      mapButton.hidden=true;
      mapButton.blur();
      dispatchEvent(new KeyboardEvent("keydown",{code:"KeyM",key:"m",bubbles:true,cancelable:true}));
    };
    document.body.append(mapButton);
  }
  function mapButtonRect() {
    if (!layout || !mapButton) return null;
    const w=innerWidth,h=innerHeight;
    if (!w || !h) return null;
    const scale=Math.min(w/960,h/544), sx=scale*960/800, sy=scale*544/448;
    let origin=h-224*sy;
    if (matchMedia("(any-pointer:coarse), (max-width:680px)").matches) {
      const rage=document.getElementById("rageKey");
      const button=rage && !rage.hidden?rage:document.getElementById("ringKey");
      const top=button?.getBoundingClientRect().top;
      if (top) origin=Math.min(origin,top-4-(layout.POS_Y+layout.SCI_H*layout.SCALE/2)*sy);
    }
    const rect={
      left:w-400*sx+sx*(layout.POS_X-layout.SCI_W*layout.SCALE/2),
      top:origin+sy*(layout.POS_Y-layout.SCI_H*layout.SCALE/2),
      width:layout.SCI_W*layout.SCALE*sx,
      height:layout.SCI_H*layout.SCALE*sy
    };
    if (rect.left>=0 && rect.top>=0) return rect;
    // v1.6 top-bar pair (y≈108) pins the clipped map's origin above the
    // screen. The painted map is still visible in the right corner above
    // the pair, so give that region a tappable 44px+ box that leaves the
    // native #pause untouched.
    const ringTop=document.getElementById("ringKey")?.getBoundingClientRect().top;
    const pause=document.getElementById("pause")?.getBoundingClientRect();
    const right=Math.max(44,(pause && pause.width>1?pause.left:w)-8);
    return {
      left:Math.max(0,right-210),
      top:6,
      width:Math.max(44,right-Math.max(0,right-210)),
      height:Math.max(44,(ringTop??h*.3)-14)
    };
  }
  function placeMapButton() {
    if (!mapButton || !layout) return;
    const overlay=document.getElementById("overlay");
    const blocked=!overlay?.hidden || document.body.classList.contains("paused") ||
      document.body.classList.contains("menu") || document.body.classList.contains("dining") ||
      document.getElementById("theatre") || document.getElementById("drama-card");
    const rect=!blocked && mapButtonRect();
    if (!rect || rect.left<0 || rect.top<0) {mapButton.hidden=true;return;}
    Object.assign(mapButton.style,{left:Math.max(0,rect.left)+"px",top:Math.max(0,rect.top)+"px",
      width:Math.max(44,rect.width)+"px",height:Math.max(44,rect.height)+"px"});
    mapButton.hidden=false;
    clearTimeout(hideTimer);
    hideTimer=setTimeout(()=>{mapButton.hidden=true;},400);
  }
  function start() {
    loading=Promise.all([fetch(path("manifest.json")).then(r=>r.json()),loadImage(path("markers.webp"))])
      .then(([data,markers])=>{
        if (data.schema!=="odin-sphere-port/map-icons@1") throw Error("map icons");
        Object.assign(data.rooms,tutorial);
        assets={data,markers};
        repaint();
      }).catch(e=>console.warn("小地圖資源",e));
  }
  function sheet(id) {
    if (!sheets.has(id)) {
      sheets.set(id,null);
      loadImage(path(id+".webp")).then(img=>{
        sheets.set(id,img);
        repaint();
      }).catch(e=>console.warn("小地圖圖集",e));
    }
    return sheets.get(id);
  }
  return (ctx,{chapter,state,blocked})=>{
    if (!layout) return;
    if (!assets) { if (!loading) start(); return; }
    const {route,node,visited,won,revealed,checkpoints}=chapter;
    const {data,markers}=assets;
    const stamp=[node,visited.size,won.size,revealed,checkpoints?.size].join("/");
    if (cache?.route!==route || cache.stamp!==stamp || cache.visited!==visited) {
      const graph=neighbourhood(chapter);
      const map=graph && battleMap(route,graph.visible,graph.edges,data,chapter);
      cache={route,stamp,visited,map,here:graph?.visible.filter(p=>p.current)};
    }
    const {map,here}=cache;
    if (!map?.focus) return;
    // Room links, revealed markers and ranks stay put between room or
    // clear-state changes. Only project the current actor on each tick.
    const focus=battleMap(route,here,[],data,{...chapter,player:{x:state.x,y:-state.y,facing:state.facing}})?.focus;
    if (!focus) return;
    const tex=sheet(focus.info.texture);
    if (!tex) return;
    const {POS_X:x,POS_Y:y,SCALE:k,SCI_W:w,SCI_H:h}=layout;
    const sprite=(img,[u,v,tw,th,dx,dy,res=1],a,b)=>ctx.drawImage(img,u,v,tw,th,a+dx,b+dy,tw/res,th/res);
    const draw=(id,a,b)=>sprite(tex,data.frames[id],a,b);
    const [cx,cy]=focus.xy, [mx,my]=focus.here;
    ctx.save();
    ctx.translate(x,y);
    ctx.scale(k,k);
    ctx.beginPath();
    ctx.rect(-w/2,-h/2,w,h);
    ctx.clip();
    // Outside a locked battle the anchor follows the projected player,
    // leaving a further 25 UI units to the right for adjacent rooms.
    ctx.translate(-cx-(blocked?0:mx+25/k),-cy-(blocked?0:my));
    ctx.globalAlpha=192/255;
    for (const {points} of map.links) {
      ctx.beginPath();
      for (const [a,b] of points) ctx.lineTo(a,b);
      ctx.strokeStyle="#180f08";ctx.lineWidth=10;ctx.stroke();
      ctx.strokeStyle="#a47851";ctx.lineWidth=4;ctx.stroke();
    }
    for (const p of map.shown) {
      const [a,b]=p.xy;
      draw(p.base,a,b);
      if (p.extra!=null) draw(p.extra,a,b);
      if (p.rank) draw(39-"SABCD".indexOf(p.rank),a,b-3);
      if (p.stars) draw(29+p.stars,a,b+20);
      if (p.checkpoint) draw(52,a+p.checkpoint[0],b+p.checkpoint[1]);
    }
    for (const {points} of map.links) {
      draw(23,...points[0]);draw(23,...points.at(-1));
    }
    ctx.translate(cx+mx,cy+my);
    ctx.rotate(focus.heading*Math.PI/180);
    ctx.scale(1.2,1.2);
    sprite(markers,data.markers.M_MARKER_0_0,0,0);
    ctx.globalCompositeOperation="lighter";
    sprite(markers,data.markers.M_MARKER_0_1,0,0);
    ctx.restore();
    placeMapButton();
  };
}
