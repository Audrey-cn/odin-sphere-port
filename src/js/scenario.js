import {isManualMessage,messageStrip} from "./message-strip.js";
import {valkyrieLesson} from "./valkyrie-lesson.js";
import {actionKey} from "./settings.js";
// Only regular story progression unlocks scenes. Previewing the full theatre
// from the debug launcher never adds entries. Unknown future keys survive.
const seenKey="odin.story.1";
export function seenScenes() {
  try {
    const ids=JSON.parse(localStorage.getItem(seenKey));
    if (Array.isArray(ids)) return new Set(ids.filter(id=>typeof id==="string"));
  } catch {}
  return new Set();
}
export function rememberScenes(ids) {
  const list=seenScenes();
  for (const id of ids) list.add(id);
  try { localStorage.setItem(seenKey,JSON.stringify([...list])); } catch {}
}
export function timeline(flow,seen=seenScenes()) {
  const rows=[];
  for (const [id,key] of Object.entries(flow.titleIds).sort((a,b)=>a[1]-b[1])) {
    if (!seen.has(id)) continue;
    const title=flow.text[key];
    if (!title) continue;
    let row=rows.at(-1);
    if (row?.key!==key) {
      const [book,chapter,part]=title.split("\n");
      row={book,chapter,part,key,summary:flow.text[key+210],ids:[]};
      rows.push(row);
    }
    row.ids.push(id);
  }
  return rows;
}
export function playback(rows,selected,toEnd) {
  const chapter=rows[selected];
  if (!chapter) return [];
  const ids=[...chapter.ids];
  for (let n=selected+1;toEnd && rows[n]?.book===chapter.book;n++) ids.push(...rows[n].ids);
  return ids;
}

// Separate route and storage for the pre-chapter tutorial. Its level IDs
// overlap the first chapter but its portals, order and encounters differ.
export function tutorialRoute(flow,hero) {
  const scenes=flow.tutorials[hero].map((s,i)=>({
    ...s,exit:false,lesson:i,portals:s.portals.map(p=>({...p})),
  }));
  const chapter={chapter:"Tutorial",start:0,goal:scenes.length-1,path:scenes.map((s,i)=>i)};
  return {scenes,chapters:[chapter]};
}
const buttons={
  ITEMRING:"bag",AVOID:"dodge",JUMP:"jump",ATTACK:"attack",GUARD:"guard",
  PHOZON_EMIT:"emit",PHOZON_ABSORB:"absorb",BERSERK:"rage"
};
const terms={MALBERRY_C:"桑椹",MALBERRY_SEED_C:"桑椹種子",PHOZON_C:"魔素"};
function lessonText(flow,id) {
  return flow.text[id].replace(/##\((\w+)\)/g,(token,key)=>
    buttons[key]?" "+actionKey(buttons[key])+" ":terms[key]??token)
    .replaceAll("@#(4)@#(5)"," "+actionKey("pageLeft")+"／"+actionKey("pageRight")+" ");
}

// A yielded instruction occupies exactly one fixed simulation step. Waiting
// for a menu, renderer or browser round trip never advances a lesson.
function* pause(n,label) {for (let i=0;i<n;i++) yield label;}
function* instructions(hero,n,s,api) {
  const {notice,hint,has,spawn,battle,won,rules:r}=api;
  const show=row=>notice(row.message,row.hold,row.delay);
  if (won() && (hero!=="gwen" || n!==3)) return;
  if (!won()) yield* show(s);
  if (hero==="gwen") {
    if (n===3) return yield* valkyrieLesson(api);
    if (s.wait) yield* pause(s.wait+1,"hint-delay");
    hint(s.hint);
    if (n===2) {
      // Actor +358 is a world ordinate, positive downwards.
      while (!api.state.grounded || api.room.origin[1]-api.state.y<=-50) yield "platform";
      yield* pause(361,"continue");
      hint(322);
    }
    return;
  }
  const next=s.subsequent;
  if (hero==="mercedes" && !n) return hint(s.hint);
  if (hero==="cornelius") yield* show(next[0]);
  if (hero==="mercedes") {
    const [frog]=r.spawnClasses;
    const summon=()=>{if (!has(frog)) spawn(frog,0);};
    hint(s.hint);
    yield* pause(r.firstSpawnAfter+1,"shoot");
    summon();
    while (has(frog)) yield "first-shot";
    hint(289);
    while (!api.clip().startsWith("LOW_SHOT")) {summon();yield "low-shot";}
    while (api.clip().startsWith("LOW_SHOT")) yield "low-shot-release";
    yield* show(next[0]);
    yield* pause(r.clearAfter+1,"second-shot");
    while (has(frog)) yield "second-shot";
    api.resetArrow();
    yield* show(next[1]);
    while (!api.charged()) {summon();yield "charging";}
    hint(next[1].hint);
    while (api.charged()) {summon();yield "charged-shot";}
    yield* show(next[2]);
  }
  if (hero==="oswald") {
    const [small,large]=r.spawnClasses;
    function* practice(id,foe,until) {
      hint(id);
      while (!until()) {
        if (foe && !has(foe)) spawn(foe,0);
        yield "rage-"+id;
      }
    }
    yield* show(next[0]);
    const bar=api.rage;
    if (!bar) throw Error("請更新奧茲華德動作資料 · bake_techniques.py");
    yield* practice(296,small,()=>bar.ratio>r.buildAbove);
    yield* practice(298,large,()=>bar.ratio>=1 || bar.active);
    yield* show(next[1]);
    yield* practice(299,null,()=>bar.active);
    yield* practice(300,large,()=>bar.ratio<r.firstBelow || !bar.active);
    yield* practice(301,large,()=>bar.ratio<r.secondBelow || !bar.active);
    yield* practice(302,null,()=>bar.ratio<r.lastBelow || !bar.active);
    yield* show(next[2]);yield* show(next[3]);
  }
  if (r.finishAfter) yield* pause(r.finishAfter+1,"start-battle");
  battle();
}

export function teach(node,flow,hero,n,version,api) {
  const s=(hero==="gwen"?flow.firstStage:flow.bookLessons[hero])[n];
  const strip=messageStrip(node,version);
  let age=0,last=null,waiting=null,done=false,frame=0,hold=0,content;
  function display(id,mode,refresh=false) {
    if (last?.id===id && last.mode===mode && !refresh) return;
    if (last?.mode==="intro" && !refresh) strip.clear();
    last={id,mode};
    node.hidden=mode==="wait";
    node.dataset.lesson=id??"";
    node.dataset.phase=mode;
    content=id==null?"":lessonText(flow,id);
    node.classList.add("story-lesson");
    node.classList.toggle("long-lesson",content.split("\n").length>2);
    node.classList.toggle("lesson-intro",mode==="intro");
    gameHint(node,content);
  }
  api.hint=id=>display(id,id?"hint":"wait");
  api.notice=function*(id,duration,delay) {
    display(id,"wait");
    yield* pause(delay,"delay-"+id);
    display(id,"intro");
    hold=duration;
    for (age=0;!strip.update(id,age,hold,content);age++) yield "message-"+id;
    api.hint(null);
  };
  const manual=()=>last?.mode==="intro" && isManualMessage(last.id);
  const course=instructions(hero,n,s,api);
  function advance() {
    const tick=course.next();
    done=tick.done;
    waiting=tick.value??null;
  }
  // Clicking a prompt must never erase the only instruction to unlock a gate.
  node.onclick=null;
  advance();
  return {
    refresh(){
      if (!last) return;
      display(last.id,last.mode,true);
      if (last.mode==="intro") strip.update(last.id,age,hold,content);
    },
    manual,confirm:()=>strip.confirm(),
    step(){frame++;if (!done) advance();},
    status(){return {frame,waiting,done,...last,age,manual:manual(),locked:api.locked(),pending:api.pending(),charged:api.charged()};},
    dispose(){strip.clear();course.return();}
  };
}


// Keep the readable key in the DOM for assistive technologies. The icon
// uses the same local Interface page as BUTTON48..51, UV (0,75)–(29,102).
const directions={"33":"↑","34":"↓","35":"→","36":"←"};
export function gameHint(node,text) {
  if (node.dataset.message===text) return;
  node.dataset.message=text;
  node.replaceChildren();
  let parent=node;
  for (const token of text.split(/(@c\(\d+\)|@\/c|@#\(\d+\)|[↑↓←→])/)) {
    if (!token) continue;
    if (token==="@/c") { parent=node;continue; }
    if (token.startsWith("@c(")) {
      parent=document.createElement("span");
      parent.className=token==="@c(9)"?"poison":"emphasis";
      node.append(parent);
      continue;
    }
    const glyph=token.startsWith("@#(")?directions[token.slice(3,-1)]:token;
    if (glyph?.length===1 && "→↓←↑".includes(glyph)) {
      const icon=document.createElement("span");
      icon.className="direction-icon";
      icon.style.setProperty("--turn",("→↓←↑".indexOf(glyph)*90)+"deg");
      icon.textContent=glyph;
      parent.append(icon);
    } else parent.append(glyph??"↵");
  }
}
