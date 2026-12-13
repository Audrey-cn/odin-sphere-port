// ORB anchors and ConPt bends use paper coordinates. Players and PORTAL
// positions must first be projected out of the individual stage's StageBox.
import {guide} from "./campaign.js";

const WIDTH = 600, HEIGHT = 202, PAD = 19;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// Scale the original positions into the panel. Only move points where two
// symbols crowd each other or a line could be mistaken for a third connection.
function arrange(points, edges) {
  for (const [axis, size] of [["x",WIDTH], ["y",HEIGHT]]) {
    const values = points.map(p=>p[axis]);
    const lo = Math.min(...values), hi = Math.max(...values);
    for (const p of points)
      p[axis] = hi === lo ? size/2 : PAD + (p[axis]-lo) * (size-2*PAD)/(hi-lo);
  }
  for (let pass=0; pass<50; pass++) {
    let crowded = false;
    for (const p of points) {
      for (const q of points) {
        if (p.id >= q.id) continue;
        const dy = p.y-q.y, dx = p.x-q.x || (dy===0 ? 1 : 0), d = Math.hypot(dx,dy);
        if (d >= 30) continue;
        const k = (30-d) / (2*d);
        p.x += k*dx; p.y += k*dy;
        q.x -= k*dx; q.y -= k*dy;
        crowded = true;
      }
      for (const {a,b} of edges) {
        if (p === a || p === b) continue;
        const vx=b.x-a.x, vy=b.y-a.y;
        const t=clamp(((p.x-a.x)*vx+(p.y-a.y)*vy)/(vx*vx+vy*vy),0,1);
        let dx=p.x-a.x-t*vx, dy=p.y-a.y-t*vy;
        if (!dx && !dy) {
          const length=Math.hypot(vx,vy);
          dx=-vy/length; dy=vx/length;
        }
        const d=Math.hypot(dx,dy);
        if (d >= 18) continue;
        const k = (18-d)/(d*(1+(1-t)**2+t*t));
        p.x += k*dx; p.y += k*dy;
        a.x -= (1-t)*k*dx; a.y -= (1-t)*k*dy;
        b.x -= t*k*dx; b.y -= t*k*dy;
        crowded = true;
      }
    }
    if (!crowded) break;
    for (const p of points) {
      p.x = clamp(p.x,PAD,WIDTH-PAD);
      p.y = clamp(p.y,PAD,HEIGHT-PAD);
    }
  }
}

export function chapterMap(route, node, visited, won, advice) {
  const {chapter, index, doors, remaining} = guide(route,node);
  const start = chapter.start, goal = chapter.goal;
  const next = advice ? advice.target : doors.find(p=>p.preferred && !p.finish)?.target;
  const rooms = new Map();
  route.scenes.forEach((s,id)=>{
    if (s.chapter !== chapter.chapter) return;
    const [x,y] = s.anchor || [];
    rooms.set(id, {id,x,y,home:s.home,entry:s.entry,goal:id===goal,current:id===node,next:id===next,
      visited:id===node || visited.has(id),won:won.has(id)});
  });
  const points = [...rooms.values()];
  if (!points.every(p=>Number.isFinite(p.x) && Number.isFinite(p.y))) return null;
  const edges = [];
  for (const a of points) {
    for (const {target} of route.scenes[a.id].portals) {
      const b = rooms.get(target);
      // Both directions are present in route_graph. The finish action and
      // pause-menu shortcuts are not in the ORB and must not create lines.
      if (!b || a.id>=b.id) continue;
      edges.push({a,b,preferred:a.current && b.next || b.current && a.next});
    }
  }
  arrange(points,edges);
  return {width:WIDTH,height:HEIGHT,points,edges,chapter:index+1,start,goal,next,remaining:advice?.remaining??remaining,
    seen:points.filter(p=>p.visited).length, exits:doors.filter(p=>!p.finish).length};
}

const ink="#0d1725", gold="#edc480", paper="#fff2d5", teal="#8bcaba", dim="#8a99ad";
const circle = (r,fill,stroke=fill,w=1.7) =>
  `<circle r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${w}"/>`;

function symbol(p) {
  const halo = p.current ? circle(13,ink,paper,2) : p.next ?
    `<circle r="12" fill="${ink}" stroke="${gold}" stroke-width="2.5" stroke-dasharray="5.3 4.125"/>` : "";
  const fill = p.current ? paper : p.next ? gold : p.visited ? teal : ink;
  const stroke = p.current ? paper : p.next ? gold : p.visited ? teal : dim;
  let center = circle(6.5,fill,stroke,2);
  if (p.goal) {
    center = `<path d="M0 -9.5L9.5 0 0 9.5 -9.5 0Z" fill="${fill}" stroke="${gold}" stroke-width="2"/>`
      + circle(2,p.current || p.next || p.visited ? ink : gold);
  } else if (p.home) {
    center = `<path d="M-7 0L0 -6.5 7 0V6H2V1H-2V6H-7Z" fill="${fill}" stroke="${stroke}" stroke-width="2" stroke-linejoin="round"/>`;
  } else if (p.won) {
    center += `<path d="M-3.5 0L-1 2.5 4 -3" stroke="${ink}" stroke-width="2" fill="none" stroke-linecap="round"/>`;
  }
  return halo + center;
}

function hintFor(map, room, returning) {
  if (room.home) return returning ? "当前在据点，可选择「返回原房间」。" : "当前在据点，可选择「返回章首」。";
  if (map.remaining == null) return returning ? "据点支路 · 经据点返回原房间" : "据点支路 · 经据点返回章首";
  if (map.remaining === 0) return "已抵达章末";
  return (map.exits > 2 ? "岔路 · " : "") + "距章末 "+map.remaining+" 道门";
}

export function renderMap(host, route, node, visited, won, returning=false, revealed=true, advice, options={}) {
  const map = chapterMap(route,node,visited,won,advice);
  if (!map) {
    host.textContent = "当前路线缺少地图坐标，请更新本机路线数据。";
    return;
  }
  const hint = hintFor(map,route.scenes[node],returning);
  const title = "第 "+map.chapter+" 章　已探索 "+map.seen+" / "+map.points.length;
  const edges=revealed?map.edges:map.edges.filter(({a,b})=>a.visited || b.visited);
  const known=new Set(edges.flatMap(({a,b})=>[a.id,b.id]));
  const active=new Set(options.checkpoints);
  const points=map.points.filter(p=>revealed || p.visited || known.has(p.id) || active.has(p.id));
  const attributes = id => `data-node="${id}"` +
    (active.has(id)?` data-checkpoint="${id}"`:"") + (id===options.selected?' data-selected="true"':"");
  const bind = () => {
    if (!options.onSelect) return;
    for (const g of host.querySelectorAll("[data-checkpoint]")) {
      g.style.cursor="pointer";
      g.addEventListener("click",()=>options.onSelect(Number(g.dataset.checkpoint)));
    }
  };
  function native(data) {
    const model=battleMap(route,points,edges,data,options);
    if (!model) return false;
    draw(host,model,options,title,hint,attributes);
    bind();
    return true;
  }
  // The compact map also works for tutorial / finale routes without a map
  // sheet, in offline graph tests and while the local image pack is loading.
  if (host.ownerDocument && artwork && native(artwork)) return;
  const links = edges.map(({a,b,preferred})=>{
    const color = preferred ? gold : a.visited && b.visited ? teal : "#63748b";
    return `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${color}" stroke-width="${preferred?4:2}"/>`;
  });
  const nodes = points.map(p=>{
    const kind = p.home ? "据点" : p.goal ? "章末" : p.id===map.start ? "入口" : "房间";
    const state = p.current ? "当前位置" : p.next ? "下一步" : p.won ? "已清场" : p.visited ? "已探索" : "未探索";
    const c=active.has(p.id)?'<text y="4" fill="#fff" stroke="#111" stroke-width="2" paint-order="stroke" text-anchor="middle" font-size="12">C</text>':"";
    return `<g transform="translate(${p.x} ${p.y})" ${attributes(p.id)}><title>${kind} · ${state}</title>${symbol(p)}${c}${p.id===options.selected?circle(14,"none",gold):""}</g>`;
  });
  const labels = [
    ["当前位置",{current:true}], ["下一步",{next:true}], ["已探索",{visited:true}],
    ["已清场",{visited:true,won:true}], ["章末",{goal:true}], ["据点",{home:true}],
  ].map(([label,p])=>`
    <span style="display:inline-flex;align-items:center;gap:2px">
      <svg width="16" height="16" viewBox="-15 -15 30 30" aria-hidden="true">${symbol(p)}</svg>${label}
    </span>`);
  // Only numbers and fixed UI strings are interpolated into the markup.
  host.innerHTML = `
    <div style="width:100%;max-width:640px;margin:12px auto;color:${paper};font:13px/1.5 system-ui,sans-serif">
      <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:2px 8px">
        <strong style="font-weight:500;color:${gold}">${title}</strong><span>${hint}</span>
      </div>
      <svg role="img" aria-label="${title}。${hint}" viewBox="0 0 ${map.width} ${map.height}"
           style="display:block;width:100%;height:auto;margin:6px 0;background:linear-gradient(135deg,#0c1624,#142232);border-block:1px solid #ddbd793b">
        ${links.join("")}${nodes.join("")}
      </svg>
      <div style="display:flex;justify-content:space-between;gap:3px 6px;flex-wrap:wrap;color:#dbd8cb;font-size:12px">
        ${labels.join("")}
      </div>
    </div>`;
  if (!host.ownerDocument) return;
  bind();
  const placeholder=host.firstElementChild;
  if (!artwork) loadArtwork(options.version).then(data=>{
    if (data && host.firstElementChild===placeholder) native(data);
  });
}

const root="../../data/web/battle-map/";
const cacheKey=v=>/^\?v=[-a-zA-Z0-9_.]+$/.test(v)?v:"";
let artwork, loading;
function loadArtwork(version) {
  return loading??=fetch(root+"manifest.json"+cacheKey(version))
    .then(async response=>{
      if (!response.ok) throw Error("HTTP "+response.status);
      const data=await response.json();
      if (data.schema!=="odin-sphere-port/map-icons@1") throw Error("map schema");
      return artwork=data;
    }).catch(error=>{ console.warn("Map icons",error); loading=null; });
}

const vec=(angle,x,y=x)=>[x*Math.cos(angle*Math.PI/180), y*Math.sin(angle*Math.PI/180)];
const add=([a,b],[x,y])=>[a+x,b+y];

// 81397086 projects onto the inside of the border. Loop stages wrap through
// 360 degrees, with a screen-space Y flip applied to the sine component.
function project(info,[x,y]) {
  const [l,t,r,b]=info.rect,[w,h]=info.size;
  if (info.frame<3 || info.frame===9)
    return vec(90+(1-x/(r-l))*360+info.rotate,w,-w);
  return [w*((x-l)/(r-l)-.5),h*((y-t)/(b-t)-.5)];
}

// Convert the same route, active checkpoint set and bag used in the world.
// The first-clear item is tied to slot zero. ORB OedDropNum / save flags
// independently govern the ordinary chests; a cleared battle isn't a pickup.
export function battleMap(route,points,edges,data,{inventory:bag,player,selected,checkpoints}) {
  const active=new Set(checkpoints), rooms=new Map(), links=[];
  for (const p of points) {
    const s=route.scenes[p.id], key=s.oeb, info=data.rooms[key];
    if (!info) return null;
    const {frame,flags,size,ports,treasure}=info;
    const open=active.has(p.id);
    const passed=p.visited || p.won || open || !!bag?.rewards?.[key];
    if (info.hidden && !passed) continue;
    const rank="SABCD"[bag?.bestRanks?.[key]] || "";
    const stars=frame<3?s.typeRaw+1:0;
    const base=frame+(passed?10:0);
    const extra=s.levelRaw===1?(passed?21:20):s.levelRaw===3?22:null;
    const chests=Math.min(2,flags.filter(id=>!Object.hasOwn(bag?.opened||{},"flag"+id)).length);
    const award=info.item && !p.won && !bag?.rewards?.[key]?info.item:0;
    const item=award && (bag?.item?.(award) || bag?.source?.items?.[award]);
    const icon=/^loot\/icons\/[\w.-]+\.webp$/.test(item?.icon)?item.icon:null;
    const [w,h]=size;
    const tip=frame<3?vec(treasure,w+16):vec(treasure,w/2+24,(w/2+24)*h/w);
    const plate=frame<3?vec(treasure,w+80):add(tip,vec(treasure,64));
    const door=s.portals.find(d=>d.flags===3);
    const checkpoint=door?project(info,ports[door.id][0]):null;
    const here=p.current?(info.origin && Number.isFinite(player?.x)&&Number.isFinite(player.y)?
      project(info,add(info.origin,[player.x,player.y])):[0,0]):null;
    const heading=here && (frame<3 || frame===9?
      Math.atan2(here[1],here[0])*180/Math.PI-(player?.facing<0?0:180):
      (player?.facing<0?-90:90));
    const focus=p.id===selected && open && checkpoint || here || [0,0];
    rooms.set(p.id,{...p,xy:s.anchor,base,extra,info,rank,stars,tip,plate,chests,award,icon,
      checkpoint,here,heading,focus,open,selected:p.id===selected});
  }
  for (const {a,b,preferred} of edges) {
    const from=rooms.get(a.id),to=rooms.get(b.id);
    if (!from || !to) continue;
    const d=route.scenes[a.id].portals.find(p=>p.target===b.id);
    const [src,...via]=from.info.ports[d.id], [dst,...back]=to.info.ports[d.targetPortal];
    const start=add(from.xy,project(from.info,src)),end=add(to.xy,project(to.info,dst));
    links.push({preferred,points:[start,...via,...back.reverse(),end]});
  }
  const shown=[...rooms.values()];
  return {shown,links,focus:rooms.get(selected) || shown.find(r=>r.current)};
}

// Keep one copy of the atlas. A pattern's viewBox crops each MPD frame
// without expanding its bounding box to include the rest of the atlas.
function draw(host,{shown,links,focus},options,title,hint,attributes) {
  const v=cacheKey(options.version), sheet=focus.info.texture;
  const patterns=new Map();
  const slot=(rect,x,y,atlas="paper",scale=1,attrs="")=>{
    const [u,t,w,h,l,b,res=1]=rect, k=scale/res;
    const id=`map-${atlas}-${u}-${t}`;
    if (!patterns.has(id)) patterns.set(id,`<pattern id="${id}" width="1" height="1" viewBox="${u} ${t} ${w} ${h}"><use href="#map-${atlas}"/></pattern>`);
    return `<rect x="${x+l*scale}" y="${y+b*scale}" width="${w*k}" height="${h*k}" fill="url(#${id})" ${attrs}/>`;
  };
  const sprite=(id,x=0,y=0,scale=1)=>slot(artwork.frames[id],x,y,"paper",scale,`data-icon="${id}"`);
  const marker=(key,[x,y])=>{
    // The inner cursor key would cover the C when reduced to the compact
    // panel. Pulse from the outer key instead, keeping the middle readable.
    const cursor=key==="CURSOR", i=cursor?1:0;
    const layer=blend=>slot(artwork.markers[`M_${key}_${i}_${blend}`],0,0,"marks",cursor?1.14:1.2,
      blend?'style="mix-blend-mode:screen;mix-blend-mode:plus-lighter"':"");
    return `<g transform="translate(${x} ${y})"><g>${layer(0)}${layer(1)}
      <animateTransform attributeName="transform" type="scale" values="${cursor?"1;.9;1":"1;1.1;1"}" dur="1s" repeatCount="indefinite"/></g></g>`;
  };
  const decorations=[],indicators=[];
  const nodes=shown.map(p=>{
    const {xy,base,extra,rank,stars,chests,plate,tip,icon,checkpoint,open}=p;
    const move=`translate(${xy.join(" ")})`;
    const label=[p.home?"据点":p.goal?"章末":extra===22?"休息区":extra!=null?"中头目":stars?"战斗":"房间",
      p.current?"当前位置":p.next?"下一步":p.won?"已清场":p.visited?"已探索":"未探索",
      stars && stars+" 星",rank && "评价 "+rank,chests && "未开宝箱",checkpoint && (open?"检查点":"未启用检查点")]
      .filter(Boolean).join(" · ");
    let art=sprite(base);
    if (extra!=null) art+=sprite(extra);
    if (p.entry) art+=sprite(55);
    if (rank) art+=sprite(39-"SABCD".indexOf(rank),0,-3);
    if (stars) art+=sprite(29+stars,0,20);
    if (p.next) art+=`<circle r="${Math.max(...p.info.size)/2+21}" fill="none" stroke="${gold}" stroke-dasharray="5 6" stroke-width="3"/>`;
    if (chests || icon) {
      const [x,y]=plate,n=chests+(icon?1:0);
      let items=sprite(29,...tip);
      items=`<g transform="rotate(${p.info.treasure-90} ${tip.join(" ")})">${items}</g>`+sprite(27,x,y);
      for (let i=0;i<chests;i++) items+=sprite(28,x+(2*i-n+1)*16,y+2);
      if (icon) items+=`<image href="../../data/web/${icon}${v}" x="${x+(n-1)*16-28}" y="${y-50}" width="56" height="56"/>`;
      decorations.push(`<g transform="${move}">${items}</g>`);
    }
    if (checkpoint) art+=sprite(52,...checkpoint);
    // A finger can tap anywhere within the checkpoint's room.
    if (open) art+=`<circle cx="${checkpoint?.[0]||0}" cy="${checkpoint?.[1]||0}" r="49" fill="transparent"/>`;
    if (p.here) indicators.push(`<g transform="translate(${add(xy,p.here).join(" ")}) rotate(${p.heading})">${marker("MARKER",[0,0])}</g>`);
    if (p.selected) indicators.push(marker("CURSOR",add(xy,p.focus)));
    return `<g transform="${move}" ${attributes(p.id)} data-stars="${stars}" data-rank="${rank}" data-chests="${chests}" data-award="${p.award}"><title>${label}</title>${art}</g>`;
  });
  const routes=links.map(({points,preferred})=>{
    const [x,y]=points[0],[a,b]=points.at(-1);
    const segment=points.length===2?`line x1="${x}" y1="${y}" x2="${a}" y2="${b}"`:
      `polyline points="${points.map(p=>p.join(",")).join(" ")}"`;
    return `<${segment} stroke="#180f08" stroke-width="10"/><${segment} stroke="${preferred?gold:"#a47851"}" stroke-width="4"/>`;
  });
  const joins=links.map(({points})=>sprite(23,...points[0])+sprite(23,...points.at(-1))).join("");
  const [mw,mh]=artwork.atlasSize;
  host.innerHTML=`<div style="display:flex;align-items:center;justify-content:space-between;gap:.3em;color:${gold}">
      <span>${title}　${hint}</span>
      <span style="display:flex;gap:.25em;white-space:nowrap">
        <button type="button" aria-label="缩小地图" data-zoom="-1">−</button><button type="button" data-zoom="0">全图</button><button type="button" aria-label="放大地图" data-zoom="1">＋</button>
      </span>
    </div>
    <svg data-battle-map="${sheet}" role="img" aria-label="${title}。${hint}" preserveAspectRatio="xMidYMid meet"
      style="display:block;width:100%;height:20cqw;max-height:none;margin:.4cqw 0;cursor:grab;touch-action:none;background:#09060470;border-block:1px solid #c7a07766">
      <defs><image id="map-paper" href="${root}${sheet}.webp${v}" width="1024" height="512"/><image id="map-marks" href="${root}markers.webp${v}" width="${mw}" height="${mh}"/>${[...patterns.values()].join("")}</defs>
      <svg overflow="visible" fill="none" stroke-linejoin="round" pointer-events="none">${routes.join("")}</svg>
      ${nodes.join("")}
      <svg overflow="visible" pointer-events="none">${joins}${decorations.join("")}${indicators.join("")}</svg>
    </svg>`;
  viewport(host,shown,focus,links);
}

// The map may be wider than the pause sheet. Follow a changed selection,
// including a newly unlocked start that has never been visited in this save.
let observer;
function viewport(host,shown,focus,links) {
  const svg=host.querySelector("[data-battle-map]");
  const points=shown.flatMap(p=>p.chests || p.icon?[p.xy,add(p.xy,p.plate)]:[p.xy]);
  for (const link of links) points.push(...link.points.slice(1,-1));
  const bounds=i=>[Math.min(...points.map(p=>p[i]))-106,Math.max(...points.map(p=>p[i]))+106];
  const [left,right]=bounds(0),[top,bottom]=bounds(1);
  const [fx,fy]=add(focus.xy,focus.focus);
  let full,aspect,fit,width,cx,cy,drag;
  function paint() {
    const limit=(x,l,r,w)=>w>=r-l?(l+r)/2:clamp(x,l+w/2,r-w/2);
    const height=width/aspect;
    cx=limit(cx,left,right,width);
    cy=limit(cy,top,bottom,height*(full?450/540:1));
    svg.setAttribute("viewBox",[cx-width/2,cy-height/2-(full?5*height/540:0),width,height].join(" "));
  }
  function resize() {
    const mode=!!svg.closest(".field-map");
    const ratio=svg.clientHeight?svg.clientWidth/svg.clientHeight:(mode?960/540:2.5);
    if (mode===full && ratio===aspect) return;
    full=mode;
    aspect=ratio;
    fit=Math.max(right-left,(bottom-top)*aspect*(full?540/450:1));
    width=full?960:clamp(fit,600,1120);
    cx=fx;cy=fy;
    paint();
  }
  function zoom(step) {
    width=step?clamp(width*Math.pow(1.45,-step),400,Math.max(fit,960)):Math.max(fit,400);
    paint();
  }
  for (const button of host.querySelectorAll("[data-zoom]")) button.onclick=()=>{
    button.blur();zoom(Number(button.dataset.zoom));
  };
  svg.addEventListener("wheel",e=>{e.preventDefault();zoom(-Math.sign(e.deltaY));},{passive:false});
  svg.addEventListener("map-pan",({detail:{dx,dy}})=>{
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    cx+=dx*width/960;
    cy+=dy*width/960;
    paint();
  });
  // Work in SVG space so the same gestures also work under CSS rotation.
  svg.onpointerdown=e=>{
    if (!e.isPrimary || e.button!==0) return;
    const inverse=svg.getScreenCTM()?.inverse();
    if (inverse) drag={inverse,id:e.pointerId,x:e.clientX,y:e.clientY,cx,cy};
  };
  svg.onpointermove=e=>{
    if (drag?.id!==e.pointerId) return;
    const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
    if (Math.hypot(dx,dy)<4 && !drag.moved) return;
    drag.moved=true;
    svg.setPointerCapture(e.pointerId);
    const {a,b,c,d}=drag.inverse;
    cx=drag.cx-a*dx-c*dy;
    cy=drag.cy-b*dx-d*dy;
    paint();
  };
  svg.onpointerup=svg.onpointercancel=e=>{if (drag?.id===e.pointerId) drag=null;};
  resize();
  observer?.disconnect();
  observer=new ResizeObserver(resize);
  observer.observe(svg);
}
