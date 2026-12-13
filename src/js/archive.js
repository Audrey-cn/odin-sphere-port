// ArchiveListBookShelf is indexed by save slot. An amended manuscript replaces
// the earlier pages, so only the latest acquired edition belongs on the shelf.
import {loadFont, textWidth, drawText} from "./font.js";
import {seenScenes} from "./scenario.js";
import {actionKey,panelCode} from "./settings.js";
const shelf = "Archive_00", root = "../../data/web/archive/";
const categories = ["预言","魔药","笔记","甜点","料理"];
const section = id => id<6 ? 0 : id<32 ? 1 : id<102 ? 2 : id<128 ? 3 : 4;
const milestones = [
  ["A7_6_3",0,1],["A7_6_3",1,1], // The documents name Gwen's book, no earlier act.
  ["E0_2_2",2,1],["E5_6_2",2,2],["E1_4_1",3,1],["E6_6_2",3,2],
  ["E7_6_2",4,1],["E7_6_2",5,1],["D6_6_1",41,1],
];
export function archiveLevels(scenes=typeof window==="undefined"?[]:seenScenes(), unlocked={}) {
  const seen = new Set(scenes), levels = {};
  for (const [scene,id,level] of milestones) {
    if (seen.has(scene)) levels[id] = Math.max(level,levels[id]||0);
  }
  for (const [key,value] of Object.entries(unlocked)) {
    const id = Number(key);
    if (String(id)===key && Number.isInteger(id) && (id>=0 && id<55 || id>=102 && id<162) &&
        Number.isInteger(value) && value>0 && value<=4) levels[id] = Math.max(levels[id]||0,value);
  }
  return levels;
}
export const hasArchive = () => Object.keys(archiveLevels()).length>0;
export function availableBooks(books, levels, debug=false) {
  return books.filter(b=>debug || levels[b.id]).map(b=>({
    ...b, category:section(b.id), level:debug?b.docs.length:Math.min(levels[b.id],b.docs.length)
  }));
}

function element(parent,tag,cls,label="") {
  const el = document.createElement(tag);
  el.className = cls;
  el.textContent = label;
  parent.append(el);
  return el;
}
function button(host,text,run,cls="") {
  const b = element(host,"button",cls,text);
  b.type = "button";
  b.onclick = () => { b.blur(); run(); };
  return b;
}
const keyMap = {
  ArrowLeft:"left",KeyA:"left",ArrowRight:"right",KeyD:"right",ArrowUp:"up",KeyW:"up",ArrowDown:"down",KeyS:"down",
  PageUp:"left",PageDown:"right",KeyQ:"left",KeyE:"right",Escape:"back",Backspace:"back",KeyK:"back",
  Enter:"ok",NumpadEnter:"ok",KeyJ:"ok",Space:"ok",KeyF:"ok"
};
function padInput() {
  const pad = Array.from(navigator.getGamepads?.() || []).find(Boolean);
  if (!pad) return "";
  for (const [n,code] of [[1,"back"],[9,"back"],[0,"ok"],[2,"ok"],[3,"ok"],
    [12,"up"],[13,"down"],[14,"left"],[15,"right"],[4,"left"],[5,"right"]]) {
    if (pad.buttons[n]?.pressed) return code;
  }
  const [x,y] = pad.axes;
  return Math.abs(x)>.55 ? (x<0?"left":"right") : Math.abs(y)>.55 ? (y<0?"up":"down") : "";
}

// The source positions the plus and the quantity in a second line via @y.
// Keep each operand attached to the correct quantity in both reading views.
function formula(text) {
  return text.replace(/原質溶液[　 ]+([^\n]+)\n＋[　 ]*(×[２３])?$/,"原質溶液 ＋ $1$2");
}

// Preserve the FMBS text regions and original glyphs in the book itself.
// The larger transcript beside it also works on small screens and with a
// screen reader. The ink uses a uniform size, without script kerning effects.
function printPage(canvas,font,page,clip,scale) {
  const ctx=canvas.getContext("2d");
  ctx.clearRect(0,0,canvas.width,canvas.height);
  for (const [i,text] of page.frames.entries()) {
    const box=clip.boxes?.[page.frameIds[i]];
    if (!box || !text) continue;
    const [[x,y],[bx,by],,[rx,ry]]=box;
    const w=Math.hypot(rx-x,ry-y),h=Math.hypot(bx-x,by-y),lines=formula(text).split("\n");
    const rowHeight=font.map.metrics.line_height;
    const size=Math.min(.63,w/Math.max(...lines.map(l=>textWidth(font,l))),h/(rowHeight*lines.length));
    ctx.save();
    ctx.scale(canvas.width/800,canvas.height/450);
    ctx.translate(209,225);
    ctx.scale(scale,scale);
    ctx.transform((rx-x)/w,(ry-y)/w,(bx-x)/h,(by-y)/h,x,y);
    const center=page.template[1].startsWith("PAPER_1");
    const recipe=page.art.some(a=>a[0]==="ArchiveFrame01");
    const y0=recipe && i===0 ? h*.46 : 0;
    const step=Math.min((h-y0)/lines.length,rowHeight*size*1.2);
    lines.forEach((line,j)=>drawText(ctx,font,line,center?(w-textWidth(font,line,size))/2:0,y0+j*step,size));
    ctx.restore();
  }
  ctx.globalCompositeOperation="source-in";
  ctx.fillStyle="#4f2814";
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.globalCompositeOperation="source-over";
}

export async function openArchive({host,version="",debug=false,unlocked={}}) {
  const levels = archiveLevels(seenScenes(),unlocked);
  const dialog = element(host,"section","archive");
  dialog.id = "archive";
  dialog.tabIndex = -1;
  dialog.setAttribute("role","dialog");
  dialog.setAttribute("aria-modal","true");
  dialog.setAttribute("aria-label","文本资料库");
  const oldFocus = document.activeElement;
  dialog.focus();
  const stage = element(dialog,"div","archive-stage");
  const ink=element(stage,"canvas","archive-ink");
  ink.width=1600;
  ink.height=900;
  ink.hidden=true;
  const header = element(stage,"header","archive-head");
  element(header,"strong","",debug?"文本资料库 · 调试":"文本资料库");
  const nav = element(header,"nav","archive-tabs");
  const counter = element(header,"span","archive-count");
  const list = element(stage,"div","archive-list");
  const page = element(stage,"article","archive-page");
  const title = element(page,"h2","");
  const editions = element(page,"div","archive-editions");
  const body = element(page,"div","archive-copy");
  body.lang = "zh-Hant";
  const foot = element(stage,"footer","archive-foot");
  const prev = button(foot,"‹ 上一页",()=>stepPage(-1));
  const index = element(foot,"span","archive-status","翻找书目…");
  index.setAttribute("aria-live","polite");
  const next = button(foot,"下一页 ›",()=>stepPage(1));
  const leave = button(foot,"返回",()=>act("back"),"archive-back");
  const artwork = button(stage,"",()=>read(),"archive-pick");
  list.hidden = page.hidden = artwork.hidden = next.hidden = prev.hidden = true;
  const request = new AbortController();
  let finish;
  const done = new Promise(resolve=>{ finish = resolve; });
  let view, renderer, animation, play=()=>{}, active=true, catalog=[], groups=[], buttons=[];
  let group=0, row=0, all=[], available=new Set(), doc, sheet=0, ready=false;
  let paintTime=0, lastTime=0, lastPad=padInput(), repeatAt=0;
  const loaded = new Map();
  let font,templates;
  function load(bank) {
    if (!loaded.has(bank)) {
      const prepare=rig=>{
        if (rig.bank==="ArchiveFrame00") {
          templates=rig.clips;
          // Full-screen vignettes shrink to a visible rectangle when a page
          // is shown alongside a transcript. The outer stage already dims it.
          rig.poses=rig.poses.map(p=>p.some(q=>(q.flags&4)&&q.dst.some(([x])=>Math.abs(x)>=680)) ? [] : p);
        }
        for (const pose of rig.poses) for (const q of pose) if (q.flags&4) q.solid=true;
      };
      const attempt=()=>view.loadRigs([bank],version,root,prepare);
      const p=attempt().catch(async error=>{
        if (!active) throw error;
        await new Promise(resolve=>setTimeout(resolve,160));
        if (active) await attempt();
      });
      loaded.set(bank,p);
      p.catch(()=>{loaded.delete(bank);});
    }
    return loaded.get(bank);
  }
  function close() {
    if (!active) return;
    active = false;
    cancelAnimationFrame(animation);
    request.abort();
    window.removeEventListener("keydown",key,true);
    view?.dispose();
    renderer?.dispose();
    renderer?.forceContextLoss();
    dialog.remove();
    if (oldFocus?.isConnected) oldFocus.focus({preventScroll:true});
    finish();
  }
  function startPaint() { paintTime=performance.now(); lastTime=0; }
  function render(t) {
    if (!ready || !catalog.length) return;
    const [x,y] = catalog[row].at;
    const center = [-1210,-600,8,622,622][groups[group]]+186;
    const items = [[shelf,"BOOKSHELF",0,-center]];
    for (const book of all) {
      if (Math.abs(book.at[0]-center)>440 || book.id===catalog[row].id) continue;
      items.push([shelf,"SLOT_"+book.id,available.has(book.id)?1:0,-center]);
    }
    items.push([shelf,"ORNAMENTS",0,-center]);
    if (doc) {
      const p=doc.pages[sheet];
      const name=p.template[1];
      const scale=name==="PAPER_10" ? .386 : /^(BOOK|ANNOTATION|PAPER_01B)/.test(name) ? .414 : .56;
      const item=(bank,clip,dx=0,dy=0)=>items.push([bank,clip,t,-191+dx*scale,dy*scale,scale,scale]);
      item(...p.template);
      if (t>=16) for (const [bank,clip,dx,dy,how] of p.art) {
        // MONE is relative to a text cursor. Only OVERLAP uses the page origin.
        if (how==="MONE_OVERLAP") item(bank,clip,dx,dy);
      }
      if (t>=30 && font && ink.hidden) {
        printPage(ink,font,p,templates[name],scale);
        ink.hidden=false;
      }
    } else {
      items.push([shelf,catalog[row].clip,t,x-center,y]);
    }
    view.paint(items);
  }
  function tick(now) {
    if (!active) return;
    animation=requestAnimationFrame(tick);
    const pad=padInput();
    if (document.hidden || document.body.classList.contains("rotate")) { lastPad=pad; return; }
    if (pad!==lastPad) {
      lastPad=pad; repeatAt=now+390;
      if (pad) act(pad);
    } else if (["up","down"].includes(pad) && now>=repeatAt) {
      act(pad); repeatAt=now+112;
    }
    if (!active || !ready) return;
    const t=(now-paintTime)*.06;
    if (now-lastTime>=1000/30 && (t<160 || !lastTime)) {
      lastTime=now;
      render(Math.max(0,t));
    }
  }
  function choose(n,sound=true) {
    if (!catalog.length) return;
    const nextRow=(n+catalog.length)%catalog.length;
    if (nextRow!==row && sound) play("select");
    row=nextRow;
    buttons.forEach((b,i)=>b.setAttribute("aria-current",String(i===row)));
    buttons[row].scrollIntoView({block:"nearest"});
    index.textContent=actionKey("pageLeft")+" / "+actionKey("pageRight")+" 切换分类　↑ ↓ 选书　确定阅读";
    artwork.setAttribute("aria-label","阅读"+catalog[row].title);
    startPaint();
  }
  function showGroup(n,newRow=0) {
    if (!groups.length) return;
    doc=undefined;
    group=(n+groups.length)%groups.length;
    catalog=all.filter(b=>available.has(b.id) && b.category===groups[group]);
    [...nav.children].forEach((b,i)=>b.setAttribute("aria-current",String(i===group)));
    ink.hidden=page.hidden=next.hidden=prev.hidden=true;
    list.hidden=artwork.hidden=false;
    leave.textContent="返回";
    list.replaceChildren();
    buttons=catalog.map((book,i)=>{
      const b=button(list,book.title,()=>{choose(i,false); read();});
      b.dataset.slot=book.id;
      b.onfocus=()=>choose(i,false);
      return b;
    });
    ready=true;
    choose(newRow,false);
  }
  function read() {
    if (!ready || !catalog.length) return;
    play("confirm");
    const book=catalog[row];
    doc=book.docs[book.level-1];
    title.textContent=book.title;
    editions.replaceChildren();
    if (debug && book.docs.length>1) book.docs.forEach((entry,i)=>{
      button(editions,"版本 "+(i+1),()=>{doc=entry;sheet=0;displayPage();});
    });
    list.hidden=artwork.hidden=true;
    page.hidden=false;
    leave.textContent="合上";
    sheet=0;
    displayPage();
  }
  async function displayPage() {
    ink.hidden=true;
    const p=doc.pages[sheet], size=doc.pages.length;
    [...editions.children].forEach((b,i)=>b.setAttribute("aria-current",String(doc===catalog[row].docs[i])));
    prev.hidden=next.hidden=size<2;
    prev.disabled=sheet===0;
    next.disabled=sheet===size-1;
    index.textContent=(sheet+1)+" / "+size;
    body.replaceChildren();
    for (const text of p.frames) if (text) element(body,"p","",formula(text));
    if (!body.children.length) element(body,"p","archive-cover","〔封面〕");
    body.scrollTop=0;
    ready=false;
    try {
      await Promise.all([p.template,...p.art].map(([bank])=>load(bank)));
      if (!active || doc?.pages[sheet]!==p) return;
      ready=true;
      startPaint();
    } catch (error) {
      if (active) console.warn("Archive illustration",error);
      if (active && doc?.pages[sheet]===p) index.textContent+="　插图加载失败";
    }
  }
  function stepPage(dir) {
    if (!doc || !doc.pages[sheet+dir]) return;
    sheet+=dir;
    play("select");
    displayPage();
  }
  function act(code) {
    if (code==="back") {
      play("cancel");
      if (doc) showGroup(group,row);
      else close();
    } else if (doc) {
      if (code==="up" || code==="down") body.scrollTop+=(code==="up"?-1:1)*body.clientHeight*.65;
      else if (code==="ok" && body.scrollTop+body.clientHeight<body.scrollHeight-2) body.scrollTop+=body.clientHeight*.8;
      else stepPage(code==="left"?-1:1);
    } else if (catalog.length) {
      if (code==="left" || code==="right") {play("select");showGroup(group+(code==="left"?-1:1));}
      else if (code==="ok") read();
      else choose(row+(code==="up"?-1:1));
    } else if (code==="ok") close();
  }
  function key(e) {
    if (e.altKey || e.metaKey || e.ctrlKey || !active) return;
    e.stopImmediatePropagation();
    if (e.code==="Tab") {
      e.preventDefault();
      const options=[...stage.querySelectorAll("button:not(:disabled)")].filter(b=>b.getClientRects().length);
      const i=options.indexOf(document.activeElement);
      options[(i+(e.shiftKey?-1:1)+options.length)%options.length]?.focus();
      return;
    }
    const code=keyMap[panelCode(e.code,true)];
    if (!code) return;
    e.preventDefault();
    if (e.repeat && ["ok","back"].includes(code) || document.body.classList.contains("rotate")) return;
    if (code==="ok" && e.target.matches?.("#archive button:focus-visible")) e.target.click();
    else { dialog.focus({preventScroll:true}); act(code); }
  }
  window.addEventListener("keydown",key,true);
  animation=requestAnimationFrame(tick);
  async function init() {
    if (!debug && !Object.keys(levels).length) {
      index.textContent="尚未取得文献";
      element(stage,"p","archive-empty","旅途中收集的文献会保存在这里。");
      return;
    }
    const [res,THREE,{stageView},audio]=await Promise.all([
      fetch(root+"index.json"+version,{signal:request.signal}),
      import("../vendor/three.module.js"),import("./drama.js"),import("./sfx.js")
    ]);
    if (!res.ok) throw Error("书目 "+res.status);
    const data=await res.json();
    if (!active) return;
    play=audio.play;
    all=data.books;
    const unlockedBooks=availableBooks(all,levels,debug);
    available=new Set(unlockedBooks.map(b=>b.id));
    groups=[...new Set(unlockedBooks.map(b=>b.category))];
    all=all.map(b=>unlockedBooks.find(v=>v.id===b.id)||b);
    renderer=new THREE.WebGLRenderer({alpha:false,antialias:true});
    renderer.setSize(1280,720,false);
    stage.prepend(renderer.domElement);
    // Portraits and their ingredients are printed as colour negatives in
    // ArchiveFrame01. Apply their blend against the page below each quad.
    view=stageView({render(scene,camera) {
      for (const mesh of scene.children) if (mesh.visible && mesh.pose?.blend===2) {
        mesh.material.blending=THREE.SubtractiveBlending;
      }
      renderer.render(scene,camera);
    }});
    loadFont(version).then(f=>{font=f; if (active && doc) lastTime=0;}).catch(()=>{});
    await load(shelf);
    if (!active) return;
    counter.textContent=available.size+" / "+all.length;
    groups.forEach((category,i)=>button(nav,categories[category],()=>{play("select");showGroup(i);}));
    showGroup(0);
  }
  init().catch(e=>{
    if (!active) return;
    console.warn("Archive",e);
    index.textContent="书柜加载失败，请返回后重试";
  });
  return done;
}
