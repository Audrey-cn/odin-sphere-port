// The Pooka town button is not part of the directional graph (round 9).
import {stageView} from "./drama.js";
import {play,playCue} from "./sfx.js";
import {canVisit} from "./village.js";
import {actionKey} from "./settings.js";

const confirm=key=>["Enter","Space","KeyF","NumpadEnter"].includes(key);
const back=key=>["Escape","KeyK","Backspace"].includes(key);
const arrows=["ArrowUp","ArrowDown","ArrowLeft","ArrowRight"];
function tag(parent,kind,label,fn) {
  const el=document.createElement(kind);
  el.textContent=label;
  if (fn) el.onclick=fn;
  parent.append(el);
  return el;
}
export function askTravel(message,after) {
  const root=document.createElement("div");
  root.id="travelQuestion";root.setAttribute("role","dialog");
  document.body.append(root);
  tag(root,"p",message);
  let yes=true,done=false;
  const options=["是","否"].map((label,i)=>tag(root,"button",label,()=>answer(!i)));
  function draw(){options.forEach((el,i)=>el.setAttribute("aria-pressed",String(yes===!i)));}
  function answer(value){
    if (done) return;
    done=true;
    root.remove();play(value?"confirm":"cancel");after(value);
  }
  draw();
  return {key(code){
    if (arrows.includes(code)) {yes=!yes;play("select");draw();}
    else if (confirm(code) || code==="KeyJ") answer(yes);
    else if (back(code)) answer(false);
  }};
}

const sounds={gwen:[10,"GWENDLYN_0191"],cornelius:[7,"POOKA01_0237"],mercedes:[10,"MERCEDES_0290"],
  oswald:[6,"OSWALD_0357"],velvet:[13,"VELBET_0395"]};

export async function openWorldMap(renderer,version,data,hero,chapter,highest,finish) {
  const view=stageView(renderer),names=[];
  try {
    await view.loadRigs(["worldmap"],version,"../../data/web/menu/",rig=>{
      for (const pose of rig.poses) for (const q of pose) if (q.flags&4) q.solid=true;
      for (const [key,clip] of Object.entries(rig.clips)) names[clip.id]=key;
    });
  } catch (e) {view.dispose();throw e;}
  const {world,messages}=data;
  const overlay=document.createElement("div");
  overlay.id="worldAtlas";
  const board=tag(overlay,"section","");
  const labels=tag(board,"p","");
  const nav=tag(board,"nav","");
  let p,main,active,status,town,targets=[],elapsed=0,changed=0,prompt=null,closed=false;
  let pan=0;
  const label=q=>q.round===1 && chapter>=world.alternateWhen[hero]?world.altLabel:q.label;
  function selectChapter(next) {
    chapter=next;
    status=world.chapters[hero][chapter];
    active=world.points.filter(q=>q.round<9 && status[q.round-1]);
    p=main=active.find(q=>status[q.round-1]===2);
    town=canVisit(data,hero,chapter);
    nav.replaceChildren();
    targets.forEach(el=>el.remove());
    targets=active.map(q=>{
      const el=tag(board,"button","",()=>{if (p===q) key("Enter");else choose(q);});
      el.setAttribute("aria-label",label(q));el.dataset.round=q.round;
      el.style.left=50+100*q.x/800+"%";
      return el;
    });
    if (highest>1) {
      tag(nav,"button",actionKey("pageLeft")+" ‹",()=>key("KeyQ"));
      tag(nav,"span","第 "+chapter+" 章");
      tag(nav,"button","› "+actionKey("pageRight"),()=>key("KeyE"));
    }
    tag(nav,"button","F　決定",()=>key("Enter"));
    tag(nav,"button","K　返回根據地",()=>key("KeyK"));
    if (town) tag(nav,"button","J　"+messages[812].split("@#(2)").pop(),()=>key("KeyJ"));
    changed=elapsed;
    pan=panTo();
    draw(0);
  }
  function panTo(){return Math.min(91,Math.max(-92,-p.y));}
  document.body.append(overlay);
  function choose(next) {
    if (prompt || closed || !next || p===next) return;
    p=next;changed=elapsed;
    playCue("ON_MEMORY_0804");
    draw(0);
  }
  function draw(delta) {
    const [at,cue]=sounds[hero];
    if (elapsed<at && elapsed+delta>=at) playCue(cue);
    elapsed+=delta;
    pan+=(panTo()-pan)*(1-Math.exp(-delta/7));
    const parts=[];
    function put(k,t,x=0,y=0,s=1){parts.push(["worldmap",names[k],t,x,y,s,s]);}
    put(0,elapsed,0,pan);
    for (const q of active) put(main===q?world.flags.main:world.flags.open,elapsed,q.x,q.y+pan);
    put(world.marker[hero],elapsed-changed,p.x,p.y+pan);
    put(1,elapsed);
    view.paint(parts);
    targets.forEach((el,i)=>{
      const y=active[i].y+pan;
      el.hidden=y< -175 || y>210;
      el.style.top=50+100*y/450+"%";
      el.setAttribute("aria-current",String(active[i]===p));
    });
    const line=(p===main?"【目的地】":"")+label(p)+"　 Lv. "+world.levels[hero][chapter][p.round-1];
    if (labels.textContent!==line) labels.textContent=line;
    board.dataset.round=p.round;board.dataset.chapter=chapter;
  }
  function done(target) {
    if (closed) return;
    closed=true;
    overlay.remove();
    view.dispose();
    finish(target,chapter);
  }
  function ask(id,target) {
    prompt=askTravel(messages[id],answer=>{prompt=null;if (answer) done(target);});
  }
  function key(code) {
    if (prompt) return prompt.key(code);
    if (highest>1 && (code==="KeyQ" || code==="KeyE")) {
      playCue("ON_MEMORY_0804");
      return selectChapter(1+(chapter-1+highest+(code==="KeyE"?1:-1))%highest);
    }
    if (back(code)) return ask(125,"home");
    if (code==="KeyJ") return town?ask(135,"town"):playCue("ON_MEMORY_0809");
    if (code==="KeyM") return done("back");
    if (confirm(code)) {
      playCue("ON_MEMORY_0805");
      return done({round:p.round});
    }
    const i=arrows.indexOf(code);
    if (i<0) return;
    const seen=new Set([p.round]);
    for (let q=p;;) {
      const next=q.directions[i];
      if (!next || seen.has(next)) break;
      seen.add(next);
      q=world.points[next-1];
      if (active.includes(q)) return choose(q);
    }
    playCue("ON_MEMORY_0809");
  }
  selectChapter(chapter);
  return {key,frame:draw,world:true,paging:true};
}
