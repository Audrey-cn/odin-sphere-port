// Cloud/offline Chromium. Same CHROME_PATH and NODE_PATH as test_touch_layout.
// Tiny synthetic atlas exercises the *painted* category + crystal paths. No BYOG.
import {test,before,after} from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
const require=createRequire(import.meta.url);
let chromium,browser;
try {({chromium}=require("playwright"));}
catch {({chromium}=require("playwright-core"));}
before(async()=>{browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined});});
after(async()=>{await browser?.close();});
const read=path=>readFileSync(new URL("../src/"+path,import.meta.url),"utf8");
const frame=[0,0,8,8,-4,-4,1],categories=["FOOD","MAGICMIX","MATERIAL","OTHER","ACCESSORY","MANDRAGORA","SEED"];
const manifest={
  ring:{schema:"odin-sphere-port/ring@1",categories,nameIntro:{frames:4,scale:.8},
    frames:Object.fromEntries(["ITEM_HELP_2","RINGICON_CURSOR","R_ITEM_NAME_BASE","CATEGORY_CURSOR",
      ...categories.map(c=>"CATEGORY_"+c),...Array.from({length:8},(_,i)=>"R_ITEM_NAME_"+(i+1))].map(k=>[k,frame])),
    params:{ITEMRING_DEG:90,ITEMRING_RATE_X:1,ITEMRING_RATE_Y:1,ITEMRING_SHIER_Y:0,
      ICON_ADD_SCALE:0,ICON_ADD_SCALE_SELECT:.15,CATEGORY_OFFSET_X:0,CATEGORY_ICON_OFFSET_X:64,
      CATEGORY_ICON_OFFSET_Y:0,CATEGORY_ICON_SCALE:1,CATEGORY_ICON_OFF_COLOR:120,
      CATEGORY_TEXT_POS_X:0,CATEGORY_TEXT_POS_Y:50,CATEGORY_TEXT_WIDTH:132,
      CATEGORY_TEXT_FONT_SIZE:18,CATEGORY_TEXT_SCALE:1,RINGFOG_BASEVALUE:100,RINGFOG_TIME:2}},
  "skill-ring":{schema:"odin-sphere-port/skill-ring@1",themes:["A"],limit:6,frames:{glyph:frame},
    params:{CENTER_X:40,CENTER_Y:-110,RADIUS_X:350,RADIUS_Y:420,START_D:184,ADD_D:-6},
    clips:Object.fromEntries("baseA baseB lineA lineB focusA focusB ppA ppB pow slider".split(" ").map(k=>
      [k,{duration:10,enterFrames:4,enterScale:.8,frames:[{start:0,groups:[["glyph",false]]}]}]))}
};

async function fixture(t,w=844,h=390) {
  const page=await browser.newPage({viewport:{width:w,height:h},hasTouch:true});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("console",m=>{if(m.type()==="error" && !m.text().includes("Failed to load resource"))errors.push(m.text());});
  t.after(async()=>{await page.close();assert.deepEqual(errors,[]);});
  await page.route("**/*",route=>{
    const {origin,pathname}=new URL(route.request().url()),path=pathname.slice(1);
    if(origin!=="https://offline.test")return route.abort();
    if(!path)return route.fulfill({contentType:"text/html",body:`<meta charset="utf-8">
      <meta name="viewport" content="width=device-width">
      ${["game","hud","menu","skill-ring","archive"].map(k=>'<link rel="stylesheet" href="/'+k+'.css">').join("")}
      <div id="touch"></div><button id="trigger">道具</button>`});
    if (/^(?:(?:js|vendor)\/[\w.-]+\.js|[\w-]+\.css)$/.test(path)) {
      const probe=path==="js/input-mode.js"?"\nexport const subscriptions=()=>listeners.size;":"";
      return route.fulfill({contentType:path.endsWith(".js")?"text/javascript":"text/css",body:read(path)+probe});
    }
    const kind=path.match(/^data\/web\/(skill-ring|ring)\/manifest\.json$/)?.[1];
    if(kind)return route.fulfill({json:manifest[kind]});
    if(path.endsWith(".webp"))return route.fulfill({contentType:"image/svg+xml",
      body:'<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><circle cx="4" cy="4" r="3" fill="gold"/></svg>'});
    return route.fulfill({status:404,body:"no assets"});
  });
  await page.goto("https://offline.test/");
  await page.evaluate(async()=>{
    const [{mountTouchPad},{createContextActions},mode,{itemRing},{skillRing}]=await Promise.all([
      import("/js/touch-pad.js"),import("/js/context-actions.js"),import("/js/input-mode.js"),
      import("/js/loot.js"),import("/js/skill-ring.js")]);
    window.mode=mode;window.events=[];window.allow=true;
    window.pad=mountTouchPad({accept:code=>allow||code!=="KeyK",onKey:(k,v)=>events.push([k,v])});
    window.caps=createContextActions();
    pad.setContextualCombat({combat:true,canAbsorb:true,canRage:true,skill:{name:"技",ready:true,cost:"PP1"}});
    const ids=[1,2,3,4,5,6,7];
    window.openItems=()=>itemRing({source:{},carried:{1:1,2:1},equipped:[],
      item:id=>({id:+id,slot:id,name:"物"+id,icon:"test.webp",kind:id==="1"?"food":"seed"})},
      "",()=>{},()=>{},{});
    window.openSkills=()=>skillRing({current:1,order:ids,pp:7,maxPP:9,pow:5,
      skills:new Map(ids.map(i=>[i,{name:"技"+i,levels:[{pp:1}]}])),
      ranks:ids.map(()=>1).concat(1),clips:ids.map(()=>true).concat(true)},"",()=>{},()=>{},()=>{});
    window.ready=async el=>{
      for(let i=0;i<100&&el.dataset.ring==="loading";i++)await new Promise(resolve=>setTimeout(resolve,10));
      if(el.dataset.ring!=="ready")throw Error(el.id+": "+el.dataset.ring);
    };
  });
  return page;
}

test("only the gesture closes the rim; interrupted and rejected holds extinguish immediately",async t=>{
  const p=await fixture(t);
  const result=await p.evaluate(()=>{
    const original=window.setTimeout,queue=[];
    window.setTimeout=fn=>{queue.push(fn);return 0;};
    const down=()=>evadeKey.onpointerdown({preventDefault(){},pointerId:7,timeStamp:performance.now()});
    const state=()=>[evadeKey.getAttribute("aria-pressed"),
      getComputedStyle(evadeKey.querySelector(".shield-edge")).opacity];
    try {
      down();const pending=state();queue.shift()();const held=state();
      pad.cancelEvade();const off=state();
      down();allow=false;queue.shift()();const rejected=state();
      down();pad.setOverlaySuspended(true);queue.shift()();
      return [pending,held,off,rejected,state(),events,queue.length];
    } finally {window.setTimeout=original;}
  });
  assert.deepEqual(result,[["false","0.65"],["true","1"],["false","0"],["false","0"],["false","0"],
    [["KeyK",true],["KeyK",false]],0]);
});

test("dark gold stick notches only during touch; cancel and blur do not leave a hot pad",async t=>{
  const p=await fixture(t);
  const states=await p.evaluate(()=>{
    const fire=(type,pointerType="touch")=>dispatchEvent(new PointerEvent(type,{pointerId:3,buttons:1,pointerType,clientX:95,clientY:135}));
    const lit=()=>getComputedStyle(stick.querySelector(".stick-ring"),"::before").content!=="none";
    const a=[lit()];fire("pointerdown","mouse");a.push(lit());fire("pointerup","mouse");
    fire("pointerdown");a.push(lit());fire("pointercancel");a.push(lit());
    fire("pointerdown");dispatchEvent(new Event("blur"));a.push(lit());
    return a;
  });
  assert.deepEqual(states,[false,false,true,false,false]);
});

test("door, dialogue, pickup and red wax seals retain the live icon, name and input lane",async t=>{
  const p=await fixture(t,568,320);
  const issues=await p.evaluate(()=>{
    const issues=[],icon='<svg class="ctx-glyph" viewBox="0 0 20 20"><circle cx="10" cy="10" r="7"/></svg>';
    document.documentElement.style.setProperty("--bottom","23px");
    for(const preset of ["fan","left","compact"]) {
      pad.applyPreset(preset);
      for(const [kind,stamp] of [["door","gate"],["map","gate"],["talk","voice"],["shop","voice"],["pickup","gem"],["chest","gem"]]) {
        caps.setTargets([{id:"a",label:"交談",kind,x:2,y:3,icon},{id:"b",kind:"map",x:30,y:35,label:"世界地圖",icon}]);
        caps.setHeal({label:"蘋果 +50HP",icon});
        const a=contextActions.querySelector('[data-target=a]');
        if(a.dataset.stamp!==stamp || !a.querySelector(".ctx-icon svg") ||
           !getComputedStyle(a).backgroundImage.slice(0,60).includes("42, 23, 27")) issues.push(kind);
        const wax=contextActions.querySelector(".heal");
        if(wax.dataset.stamp!=="wax" || !getComputedStyle(wax,"::before").backgroundImage.includes("130, 47, 53"))issues.push("wax");
        for(const b of contextActions.children) {
          const r=b.getBoundingClientRect();
          if(r.height<44||r.bottom>innerHeight-23||r.left<0||r.right>innerWidth||
            document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest("button")!==b) issues.push("hit");
          for(const el of document.querySelectorAll("#touch .tbtn:not(.dir)")){
            const q=el.getBoundingClientRect();
            if(Math.min(q.right,r.right)>Math.max(q.left,r.left)&&Math.min(q.bottom,r.bottom)>Math.max(q.top,r.top))
              issues.push("overlap "+el.id);
          }
        }
      }
    }
    return issues;
  });
  assert.deepEqual(issues,[]);
});

test("two painted rings: hot-swap glyphs and accessible shortcuts without replacing or refocusing any slot",async t=>{
  const p=await fixture(t);
  const got=await p.evaluate(async()=>{
    mode.note("keyboard");
    const bag=openItems();await ready(itemRing);
    const back=itemRing.querySelector(".ring-close"),category=itemRing.querySelector(".ring-category"),art=itemRing.querySelector(".ring-art");
    category.focus();
    const keys=()=>[back.dataset.key,back.getAttribute("aria-keyshortcuts"),document.activeElement===category,
      itemRing.querySelector(".ring-art")===art];
    const result=[keys()];
    mode.note("gamepad");result.push(keys());
    mode.note("touch");result.push([back.textContent,getComputedStyle(back,"::before").content,keys()[2]]);
    mode.note("keyboard");result.push(keys());
    bag.key("Escape");
    const ring=openSkills();await ready(skillRing);
    const arc=skillRing.querySelector(".skill-arc"),slots=[...skillRing.querySelectorAll(".skill-slot")];
    const button=skillRing.querySelector(".skill-close"),cap=button.querySelector(".skill-keycap");
    slots[2].focus();
    for(const m of ["touch","gamepad","keyboard"]) {
      mode.note(m);result.push([button.textContent,cap!==null&&button.querySelector(".skill-keycap")===cap,
        document.activeElement===slots[2],skillRing.querySelector(".skill-arc")===arc,slots.length]);
    }
    ring.close();return result;
  });
  const keyboard=["K","K",true,true];
  assert.deepEqual(got,[keyboard,["B",null,true,true],["點擊返回","none",true],keyboard,
    ["點擊返回",true,true,true,6],["B　返回",true,true,true,6],["Esc　返回",true,true,true,6]]);
});

test("20 open/close cycles release subscriptions, modal focus, canvases and transient timers",async t=>{
  const p=await fixture(t);
  await p.evaluate(async()=>{
    trigger.focus();
    window.countBefore=mode.subscriptions();
    window.refs=[];
    for(let i=0;i<20;i++) {
      const bag=openItems();await ready(itemRing);
      refs.push(new WeakRef(itemRing),new WeakRef(itemRing.querySelector(".ring-art")));
      mode.note(i%2?"touch":"keyboard");bag.key("Escape");
      const ring=openSkills();await ready(skillRing);
      refs.push(new WeakRef(skillRing),new WeakRef(skillRing.querySelector(".skill-arc")));
      mode.note("gamepad");ring.close();
      if(document.activeElement!==trigger || trigger.inert || mode.subscriptions()!==countBefore)
        throw Error("scope not released after cycle "+i);
    }
    caps.dispose();
  });
  const cdp=await p.context().newCDPSession(p);
  await cdp.send("HeapProfiler.collectGarbage");
  await p.evaluate(()=>new Promise(r=>setTimeout(r,50)));
  await cdp.send("HeapProfiler.collectGarbage");
  assert.deepEqual(await p.evaluate(()=>[refs.filter(ref=>ref.deref()).length,document.querySelectorAll("canvas").length,
    document.querySelectorAll("#itemRing,#skillRing").length,window.__contextActions==null]),[0,0,0,true]);
});

test("return and disabled states share the folio ink without softening labels or hiding hits",async t=>{
  const p=await fixture(t);
  const got=await p.evaluate(async()=>{
    const shell=document.createElement("div");
    shell.innerHTML='<section id="library" class="original"><button class="gui-back">返回</button><button class="save-row" disabled>封印</button></section>'+
      '<section id="equipment"><button class="skill-back">返回</button></section>'+
      '<div id="worldAtlas"><section><nav><button>決定</button><button>返回根據地</button></nav></section></div>'+
      '<div id="archive"><button class="archive-back">返回</button><button disabled>下一頁</button></div>';
    document.body.append(shell);
    const values=[...shell.querySelectorAll("button:not(:disabled)")].map(b=>{
      const s=getComputedStyle(b);return [s.color,s.filter,s.pointerEvents,s.getPropertyValue("--leaf-feather").trim()];
    });
    const disabled=[...shell.querySelectorAll("button:disabled")].map(b=>getComputedStyle(b).color);
    const {ShopView}=await import("/js/shop-view.js");
    const actions=[];
    const view=new ShopView({key:code=>actions.push(code),main:0},{ui:{lighter:[]}});
    view.zones=[];view.footer("main");
    const zone=view.zones.at(-1);zone.run();view.close();
    return [values,disabled,actions,zone.y,zone.h];
  });
  assert.deepEqual(got,[Array(5).fill(["rgb(244, 231, 202)","none","auto","0.7px"]),
    Array(2).fill("rgb(206, 188, 158)"),["Escape"],432,44]);
});

test("custom drag across the old emergency lane relocates all three tags, also on the left",async t=>{
  const p=await fixture(t,568,320);
  const issues=await p.evaluate(()=>{
    const issues=[];
    for(const preset of ["fan","left"]){
      pad.applyPreset(preset);
      caps.setTargets([{id:"1",x:0,y:1,label:"世界地圖"},{id:"2",x:0,y:0,label:"寶箱"}]);
      caps.setHeal({label:"芒果 +50HP"});
      const heal=contextActions.firstElementChild.getBoundingClientRect();
      const move=(el,x,y)=>{
        const r=el.getBoundingClientRect();
        el.onpointerdown({pointerId:8,clientX:r.x+r.width/2,clientY:r.y+r.height/2,preventDefault(){}});
        dispatchEvent(new PointerEvent("pointermove",{pointerId:8,clientX:x,clientY:y}));
        dispatchEvent(new PointerEvent("pointerup",{pointerId:8}));
      };
      pad.setEdit(true);
      move(attackKey,heal.x+heal.width/2,heal.y+22);
      move(jumpKey,preset==="left"?370:198,258);
      pad.setEdit(false);
      for(const b of contextActions.children) {
        const r=b.getBoundingClientRect();
        if(r.width<44||r.height<44||r.x<0||r.right>innerWidth||r.y<64||r.bottom>innerHeight-14||
          document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest("button")!==b) issues.push(preset+" hit");
        for(const el of document.querySelectorAll("#touch .tbtn:not(.dir)")){
          const q=el.getBoundingClientRect();
          if(Math.min(q.right,r.right)>Math.max(q.left,r.left)&&Math.min(q.bottom,r.bottom)>Math.max(q.top,r.top))
            issues.push(preset+" overlap "+el.id);
        }
      }
    }
    return issues;
  });
  assert.deepEqual(issues,[]);
});
