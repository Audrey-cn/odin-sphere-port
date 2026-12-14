// Offline Chromium: NODE_PATH=<Playwright node_modules> CHROME_PATH=<chromium>
// node --test tools/test_touch_layout.mjs. All browser requests are fulfilled
// from the pinned code tree or rejected. No server, network or BYOG required.
import {test,before,after} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
let chromium;
try {({chromium}=require("playwright"));}
catch {({chromium}=require("playwright-core"));}
const read=file=>readFileSync(new URL("../src/"+file,import.meta.url),"utf8");
let browser;
before(async()=>{browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined});});
after(async()=>{await browser?.close();});

async function fixture(t,width=844,height=390) {
  const page=await browser.newPage({viewport:{width,height},hasTouch:true,reducedMotion:"reduce"});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  t.after(async()=>{await page.close();assert.deepEqual(errors,[]);});
  await page.route("**/*",route=>{
    const url=new URL(route.request().url()), path=url.pathname.slice(1);
    if (url.origin!=="https://offline.test") return route.abort();
    if (path==="") return route.fulfill({contentType:"text/html",body:`
      <meta charset="utf-8"><meta name="viewport" content="width=device-width">
      <link rel="stylesheet" href="/game.css"><link rel="stylesheet" href="/hud.css">
      <link rel="stylesheet" href="/menu.css"><link rel="stylesheet" href="/skill-ring.css">
      <div id="hud"></div><div id="touch"></div><div id="overlay" hidden><button id="under">resume</button></div>`});
    if (/^(?:(?:js|vendor)\/[\w.-]+\.js|[\w-]+\.css)$/.test(path))
      return route.fulfill({contentType:path.endsWith(".js")?"text/javascript":"text/css",body:read(path)});
    return route.fulfill({status:404,body:"no assets"});
  });
  await page.goto("https://offline.test/");
  await page.evaluate(async()=>{
    const [{mountTouchPad},{createContextActions},mode]=await Promise.all([
      import("/js/touch-pad.js"),import("/js/context-actions.js"),import("/js/input-mode.js")]);
    window.mode=mode;window.events=[];
    window.pad=mountTouchPad({accept:()=>true,onKey:(c,b,id,cancel)=>events.push([c,b,!!cancel])});
    window.caps=createContextActions();
    window.combat=emit=>pad.setContextualCombat({canAbsorb:true,canEmit:emit,combat:true,
      canRage:true,skill:{name:"技",cost:"PP1",ready:true}});
    combat(false);
  });
  return page;
}

for (const [w,h] of [[568,320],[844,390]]) for (const preset of ["fan","compact","left"]) {
  test(w+"×"+h+" "+preset+": active seals + 3 capsules are on-screen and centre-hittable",async t=>{
    const page=await fixture(t,w,h);
    const problems=await page.evaluate(preset=>{
      pad.applyPreset(preset);
      caps.setTargets([{id:"a",x:0,y:0,label:"世界地圖"},{id:"b",x:1,y:1,label:"商店"}]);
      caps.setHeal({label:"芒果 +50HP"});
      const problems=[];
      for (const emit of [false,true]) {
        combat(emit);
        const buttons=[...document.querySelectorAll("#touch .tbtn:not(.dir),.ctx-action")];
        if (buttons.length!==11) problems.push("missing controls: "+buttons.length);
        const boxes=[];
        for (const el of buttons) {
          const r=el.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
          const id=el.id||el.textContent;
          if (!r.width || !r.height || r.x<0 || r.y<0 || r.right>innerWidth || r.bottom>innerHeight)
            problems.push(id+" off-screen");
          if (document.elementFromPoint(x,y)?.closest("button")!==el) problems.push(id+" occluded");
          for (const [other,b] of boxes) {
            const dx=Math.min(r.right,b.right)-Math.max(r.left,b.left);
            const dy=Math.min(r.bottom,b.bottom)-Math.max(r.top,b.top);
            if (dx>5 && dy>5) problems.push(id+" overlaps "+other);
          }
          boxes.push([id,r]);
        }
        if (phozonKey.dataset.key!==(emit?"KeyB":"KeyV")) problems.push("wrong phozon command");
      }
      return problems;
    },preset);
    assert.deepEqual(problems,[]);
  });
}

test("179/180/181ms classified by pointer timestamps even when timeout starves",async t=>{
  const page=await fixture(t);
  const result=await page.evaluate(()=>[179,180,181].map(elapsed=>{
    events.length=0;
    evadeKey.onpointerdown({pointerId:1,timeStamp:10,preventDefault(){}});
    evadeKey.onpointerup({pointerId:1,timeStamp:10+elapsed});
    return events.slice();
  }));
  for (const [i,key] of ["KeyL","KeyK","KeyK"].entries())
    assert.deepEqual(result[i],[[key,true,false],[key,false,false]]);
});
test("interrupts cancel a pending tap and release an active shield exactly once",async t=>{
  const page=await fixture(t);
  const result=await page.evaluate(async()=>{
    const down=()=>evadeKey.onpointerdown({pointerId:1,timeStamp:performance.now(),preventDefault(){}});
    const wait=()=>new Promise(r=>setTimeout(r,230));
    down();dispatchEvent(new Event("blur"));await wait();
    evadeKey.onpointerup({pointerId:1,timeStamp:performance.now()});
    const first=events.splice(0);
    down();await wait();
    pad.cancelEvade();pad.cancelEvade();pad.setOverlaySuspended(true);
    evadeKey.onpointerup({pointerId:1,timeStamp:performance.now()});
    return [first,events];
  });
  assert.deepEqual(result,[[],[["KeyK",true,false],["KeyK",false,true]]]);
});
test("minimap uses a direct logical action before and after remapping M to attack",async t=>{
  const page=await fixture(t);
  const result=await page.evaluate(async()=>{
    const {miniMap}=await import("/js/hud-map.js");
    const {keySettings,controlCode}=await import("/js/settings.js");
    let count=0;const keys=[];
    mode.note("touch");
    addEventListener("keydown",e=>keys.push(controlCode(e.code)));
    miniMap(x=>x,()=>{},()=>{},null,null,()=>count++);
    minimapButton.click();
    keySettings.bind("attack","KeyM");
    minimapButton.click();
    return [count,keys,mode.current()];
  });
  assert.deepEqual(result,[2,[],"touch"]);
});
test("gamepad mode follows physical rising edges, not a held stick or jitter",async t=>{
  const page=await fixture(t);
  const got=await page.evaluate(()=>{
    const sample=mode.padEdgeTracker(),pad={buttons:[{pressed:false}],axes:[.31,.5,0,0]};
    const steps=[];
    const poll=()=>{sample(pad,false);steps.push(mode.current());};
    mode.note("touch");poll();
    pad.axes[0]=.4;poll();
    mode.note("keyboard");poll();
    pad.buttons[0].pressed=true;poll();
    mode.note("touch");poll();
    pad.buttons[0].pressed=false;poll();
    pad.axes[0]=-.4;poll();
    return steps;
  });
  assert.deepEqual(got,["touch","gamepad","keyboard","gamepad","touch","touch","gamepad"]);
});
test("edit works during a real suspension; no key escapes and the hidden-HUD pause target stays 44px",async t=>{
  const page=await fixture(t,568,320);
  const result=await page.evaluate(()=>{
    document.body.classList.add("paused");
    overlay.hidden=false;overlay.inert=true;
    pad.setOverlaySuspended(true);
    pad.setEdit(true);
    const b=attackKey.getBoundingClientRect();
    const active=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)?.closest("button")===attackKey;
    attackKey.onpointerdown({pointerId:3,clientX:b.x+10,clientY:b.y+10,preventDefault(){}});
    dispatchEvent(new PointerEvent("pointermove",{pointerId:3,clientX:b.x-40,clientY:b.y+10}));
    dispatchEvent(new PointerEvent("pointerup",{pointerId:3}));
    const moved=attackKey.getBoundingClientRect().x-b.x;
    pad.setEdit(false);
    const hidden=!attackKey.getClientRects().length||getComputedStyle(attackKey).visibility==="hidden";
    document.body.classList.remove("paused");overlay.hidden=true;
    hud.innerHTML='<button id="pauseClasp" class="fallback">選單 · 設定</button>';
    const r=pauseClasp.getBoundingClientRect();
    return {active,moved,hidden,events,pause:r.width>=44&&r.height>=44&&document.elementFromPoint(r.x+22,r.y+22)===pauseClasp};
  });
  assert.deepEqual(result,{active:true,moved:-50,hidden:true,events:[],pause:true});
});

test("settings own focus and keep the lower pause screen inert until closed",async t=>{
  const page=await fixture(t);
  const got=await page.evaluate(()=>{
    overlay.hidden=false;under.focus();
    const dialog=document.createElement("div");
    dialog.innerHTML='<button id="first">One</button><button id="last">Two</button>';
    document.body.append(dialog);
    const modal=mode.modalScope(dialog);
    under.focus();
    const before=[document.activeElement.id,overlay.inert];
    modal.move(-1);
    const after=document.activeElement.id;
    modal.release();dialog.remove();
    return [before,after,overlay.inert,document.activeElement.id];
  });
  assert.deepEqual(got,[["first",true],"last",false,"under"]);
});

test("item and skill ring prompts follow mode changes without replacing a pointer target",async t=>{
  const page=await fixture(t);
  const got=await page.evaluate(async()=>{
    const {skillRing}=await import("/js/skill-ring.js");
    const {itemRing,Inventory}=await import("/js/loot.js");
    mode.note("keyboard");
    const bag=itemRing(new Inventory({items:{}}),"",()=>{},()=>{},{});
    const cancel=document.querySelector(".ring-close");
    mode.note("touch");
    const first=[cancel.isConnected,cancel.textContent];
    mode.note("gamepad");
    const second=cancel.dataset.key;
    bag.key("Escape");
    const ring=skillRing({skills:new Map(),ranks:{},clips:{},order:[]},"",()=>{},()=>{},()=>{});
    const button=document.querySelector(".skill-actions button:last-child");
    const padHint=button.textContent;
    mode.note("touch");
    const touchHint=button.textContent;
    mode.note("keyboard");
    const keyHint=button.textContent;
    ring.close();
    return [first,second,padHint,touchHint,keyHint];
  });
  assert.deepEqual(got,[[true,"點擊返回"],"B","B　返回","點擊返回","Esc　返回"]);
});

test("guard cancellation during impact waits for recoil then plays GUARD_END once",async t=>{
  const page=await fixture(t);
  const result=await page.evaluate(async()=>{
    const {Commands}=await import("/js/commands.js");
    const {startGuard,holdGuard,blockHit}=await import("/js/guard.js");
    const commands=new Commands({}),clips=[];
    const s={grounded:true,name:"GUARD",x:0,facing:1};
    const a={anims:{GUARD_START:true,GUARD_HIT:true},setFlip(){},
      play(key){this.animName=key;clips.push(key);}};
    const sample=()=>{
      for (const [key,down,cancel] of events.splice(0)) commands.set(key,down,cancel,0,0);
      commands.sample();
      return commands.active("guard");
    };
    evadeKey.onpointerdown({pointerId:7,timeStamp:performance.now(),preventDefault(){}});
    await new Promise(r=>setTimeout(r,210));
    if (!sample()) throw Error("no guard");
    startGuard(a,s);
    blockHit(a,s,{x:1});
    pad.cancelEvade();
    let exits=0;
    const tick=()=>holdGuard(a,s,sample(),0,()=>exits++);
    tick();a.onEnd(); // hit recoil is not itself interrupted
    tick();tick();a.onEnd();
    return [clips,exits,sample()];
  });
  assert.deepEqual(result,[["GUARD_START","GUARD_HIT","GUARD","GUARD_END"],1,false]);
});
