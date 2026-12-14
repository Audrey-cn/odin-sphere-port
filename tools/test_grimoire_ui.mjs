// B · offline browser adapter. Same Playwright/CHROME_PATH as test_touch_layout.
// Supply only the paused scene shell, not the BYOG renderer or its textures.
import {test,before,after} from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {existsSync,readFileSync} from "node:fs";
const require=createRequire(import.meta.url);
let chromium,browser;
try {({chromium}=require("playwright"));}
catch {({chromium}=require("playwright-core"));}
before(async()=>{browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined});});
after(async()=>{await browser?.close();});
const file=path=>new URL("../src/"+path,import.meta.url);
const src=path=>readFileSync(file(path),"utf8");

async function fixture(t,w=844,h=390,mode="touch",fallback=false) {
  const page=await browser.newPage({viewport:{width:w,height:h},hasTouch:true});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  t.after(async()=>{await page.close();assert.deepEqual(errors,[]);});
  // Run game.js's actual settings bridge, including its suspend/return policy.
  const game=src("js/game.js");
  const bridge=game.slice(game.indexOf("// ---- Control settings"),game.indexOf("// Menu navigation"));
  assert.match(bridge,/function showPadSettings/);
  await page.route("**/*",route=>{
    const url=new URL(route.request().url()),path=url.pathname.slice(1);
    if (url.origin!=="https://offline.test") return route.abort();
    if (!path) return route.fulfill({contentType:"text/html",body:src("index.html").replace(/<script.*?<\/script>/g,"")});
    if (path==="bridge.js") return route.fulfill({contentType:"text/javascript",body:`
      import {mountTouchPad} from "./js/touch-pad.js";
      import * as InputMode from "./js/input-mode.js";
      import {openGrimoire} from "./js/grimoire-ui.js";
      const $=id=>document.getElementById(id),clearInput=()=>{},refreshKeyHints=()=>window.refreshed++;
      const campaign=true,choicePanel=false,readingArchive=false,viewingDrama=false,portrait=false,
        dining=false,story=false,state={},waveState=null,complete=false;
      let paused=false;
      const touchPad=window.pad=mountTouchPad({onKey:()=>{throw Error("combat action in settings");}});
      const syncTouchUI=()=>touchPad.setOverlaySuspended(paused||padCardOpen);
      const showPause=v=>{
        paused=v;overlay.hidden=!v;document.body.classList.toggle("paused",v);syncTouchUI();
      };
      ${bridge}
      window.refreshed=0;
      window.controller=code=>padCard?.command(code);
      $("loading").hidden=true;
      $("overlay").classList.add("original");
      const stage=document.createElement("div");
      stage.className="game-stage pause-stage drawn";
      const paper=$("overlay").querySelector(".paper");
      paper.classList.add("display-status");stage.append(paper);$("overlay").append(stage);
      $("padSettingsBtn").onclick=showPadSettings;
      addEventListener("keydown",e=>{if (padCardOpen) padCard.key(e);});
      InputMode.note("${mode}");showPause(true);
    `});
    if (/^(?:js\/[\w.-]+\.js|[\w-]+\.css)$/.test(path)&&existsSync(file(path)))
      return route.fulfill({contentType:path.endsWith(".js")?"text/javascript":"text/css",body:src(path)});
    return route.fulfill({status:404,body:"offline"});
  });
  await page.goto("https://offline.test/");
  await page.evaluate(async fallback=>{
    await import("/bridge.js");
    window.counts={listeners:0,blobs:0,slices:0,canvases:[]};
    for (const node of [window,document]) for (const name of ["addEventListener","removeEventListener"]) {
      const original=node[name];
      node[name]=function(...args){counts.listeners+=name==="addEventListener"?1:-1;return original.apply(this,args);};
    }
    const create=document.createElement.bind(document);
    document.createElement=(name,...rest)=>{
      const el=create(name,...rest);
      if (name==="canvas") {
        counts.canvases.push(el);
        if (fallback) el.getContext=()=>null;
      }
      return el;
    };
    const url=URL.createObjectURL;
    URL.createObjectURL=(...args)=>{counts.blobs++;return url(...args);};
    const p=CanvasRenderingContext2D.prototype,draw=p.drawImage;
    p.drawImage=function(...args){if(args.length===9) counts.slices++;return draw.apply(this,args);};
    window.hit=el=>{
      const r=el.getBoundingClientRect();
      return r.width>=44&&r.height>=44&&r.top>=0&&r.bottom<=innerHeight&&r.left>=0&&r.right<=innerWidth&&
        el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    };
    window.readPad=()=>localStorage.getItem("odin.touchpad.1");
  },fallback);
  return page;
}

for (const [w,h] of [[568,320],[844,390]]) test(w+"×"+h+" · pause, save drag, undo reset, return to same page",async t=>{
  const p=await fixture(t,w,h);
  assert.ok(await p.evaluate(()=>hit(padSettingsBtn)&&padSettingsBtn.offsetWidth>=120));
  await p.tap("#padSettingsBtn");
  assert.ok(await p.evaluate(()=>{
    const c=padSettings,d=c.querySelector(".pad-map-wrap");
    return overlay.inert&&c.querySelector(".pad-intro")&&!d.open&&d.querySelectorAll("tr").length===7&&
      parseFloat(getComputedStyle(c).paddingBottom)>=30&&/0\.9[4-9]/.test(getComputedStyle(c).backgroundColor)&&
      c.querySelectorAll("[data-quality]").length===3&&c.querySelectorAll("[data-preset]").length===4&&
      [...c.querySelectorAll("[data-quality],#padEdit")].every(hit)&&[padSize,padAlpha,padFloat].every(el=>el.getBoundingClientRect().bottom<c.getBoundingClientRect().bottom);
  }));
  await p.tap('[data-quality="storybook"]');
  assert.equal(await p.getAttribute('[data-quality="storybook"]',"aria-pressed"),"true");
  const scroll=await p.evaluate(()=>{padSettings.scrollTop=23;return padSettings.scrollTop;});
  assert.ok(scroll>0);
  await p.tap("#padEdit");
  assert.ok(await p.evaluate(()=>[padEdit,padCancel,padReset,attackKey].every(hit)&&pad.editing&&overlay.inert&&
    [...padSettings.querySelectorAll("button,input,summary")].filter(b=>b.getClientRects().length).length===3));
  const {x,y,width,height}=await p.locator("#attackKey").boundingBox();
  await p.mouse.move(x+width/2,y+height/2);await p.mouse.down();
  await p.mouse.move(x+width/2-64,y+height/2-36);await p.mouse.up();
  const saved=await p.evaluate(()=>readPad());
  assert.ok(JSON.parse(saved).custom.attackKey);
  await p.tap("#padEdit");
  assert.deepEqual(await p.evaluate(()=>[padSettings.scrollTop,pad.editing,document.activeElement.id]),[scroll,false,"padEdit"]);
  await p.tap("#padEdit");await p.tap("#padReset");
  assert.deepEqual(await p.evaluate(()=>pad.state.custom),{});
  await p.tap("#padCancel");
  assert.deepEqual(await p.evaluate(()=>[readPad(),pad.state,padSettings.scrollTop]),[saved,JSON.parse(saved),scroll]);
  assert.ok(await p.evaluate(()=>{
    const c=padSettings,ok=c.classList.contains("can-scroll");
    c.scrollTop=c.scrollHeight;c.dispatchEvent(new Event("scroll"));
    return ok&&!c.classList.contains("can-scroll")&&hit(padClose);
  }));
  await p.tap("#padClose");
  assert.ok(await p.evaluate(()=>!overlay.inert&&!overlay.hidden&&!document.querySelector("#padSettings")&&pad.suspended));
});

test("keyboard: actual rebind + Esc cancels capture before closing; gamepad: rumble, map, back",async t=>{
  const k=await fixture(t,568,320,"keyboard");
  await k.click("#padSettingsBtn");
  assert.ok(await k.evaluate(()=>document.querySelector(".pad-map-wrap").open&&!document.querySelector(".pad-intro")&&hit(document.querySelector("[data-rebind=attack]"))));
  await k.click("[data-rebind=attack]");await k.keyboard.press("U");
  assert.deepEqual(await k.evaluate(()=>[JSON.parse(localStorage.getItem("odin.settings.1")).keys.attack,refreshed]),["KeyU",1]);
  await k.click("[data-rebind=attack]");
  await k.click("[data-quality=balanced]");await k.keyboard.press("Y");
  assert.equal(await k.evaluate(()=>refreshed),1);
  await k.click("[data-rebind=attack]");await k.keyboard.press("Escape");
  assert.ok(await k.evaluate(()=>overlay.inert&&refreshed===1));
  await k.keyboard.press("Escape");assert.ok(await k.evaluate(()=>!overlay.inert));
  const g=await fixture(t,568,320,"gamepad");
  await g.click("#padSettingsBtn");
  assert.ok(await g.evaluate(()=>document.querySelector(".pad-map-wrap").open&&padVibe.getBoundingClientRect().top>0&&padStrength.getBoundingClientRect().bottom<innerHeight));
  assert.ok(await g.evaluate(()=>{padVibe.focus();controller("Space");controller("Escape");return !overlay.inert&&!overlay.hidden&&!JSON.parse(localStorage.getItem("odin.settings.1")).vibration;}));
});

test("nine slices, bounded memory per tier, no new canvases/blobs/global listeners after warm-up ×20",async t=>{
  const p=await fixture(t,1366,768);
  const result=await p.evaluate(()=>{
    padSettingsBtn.click();
    const sizes=[];
    for (const q of ["eco","balanced","storybook"]) {
      const before=counts.slices;
      padSettings.querySelector("[data-quality="+q+"]").click();
      sizes.push([counts.slices-before,counts.canvases.reduce((n,c)=>n+4*c.width*c.height,0)]);
    }
    padClose.click();
    const cold=counts.canvases.length,draws=counts.slices;
    for(let i=0;i<20;i++) {
      padSettingsBtn.click();padEdit.click();padCancel.click();padClose.click();
      if (overlay.inert||document.querySelector("#padSettings")) throw Error("leaked modal");
    }
    return {cold,warm:counts.canvases.length,redraws:counts.slices-draws,blobs:counts.blobs,listeners:counts.listeners,sizes};
  });
  for (const [i,[n,size]] of result.sizes.entries()) {
    assert.equal(n,9);assert.ok(size>0&&size<=(1<<i)*1024*1024);
  }
  assert.equal(result.warm,result.cold);assert.equal(result.redraws,0);
  assert.equal(result.blobs,0);assert.equal(result.listeners,0);
});

test("2D unavailable: CSS fallback is legible; skill tree never positions a touch cost",async t=>{
  const p=await fixture(t,568,320,"touch",true);
  await p.click("#padSettingsBtn");await p.click("#padEdit");
  assert.deepEqual(await p.evaluate(()=>{
    const tree=document.createElement("div");tree.id="skills";
    tree.innerHTML='<p class="skill-cost">10</p>';document.body.append(tree);
    return [getComputedStyle(tree.firstChild).position,getComputedStyle(skillKey.querySelector(".skill-cost")).position,hit(padCancel)];
  }),["absolute","static",true]);
  await p.click("#padReset");await p.keyboard.press("Escape");
  assert.ok(await p.evaluate(()=>!pad.editing&&overlay.inert&&hit(padEdit)&&readPad()===null));
});

for (const [mode,selector,text] of [
  ["touch","#padEdit","編輯位置"],
  ["keyboard","[data-rebind=attack]","攻擊"],
  ["gamepad",".pad-map-wrap summary","手把按鍵"],
]) test(mode+" · legible first page, ≥4.5:1 text contrast with decorative canvas denied",async t=>{
  const p=await fixture(t,568,320,mode,true);
  await p.click("#padSettingsBtn");
  const result=await p.evaluate(selector=>{
    const rgba=s=>s.match(/[\d.]+/g).map(Number);
    const luminance=rgb=>{
      const [r,g,b]=rgb.map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4);
      return .2126*r+.7152*g+.0722*b;
    };
    const contrast=el=>{
      const fg=luminance(rgba(getComputedStyle(el).color));
      let bg=[0,0,0],left=1;
      for(let n=el;n&&left;n=n.parentElement) {
        const color=rgba(getComputedStyle(n).backgroundColor),a=color[3]??1;
        bg=bg.map((v,i)=>v+left*a*color[i]);
        left*=1-a;
      }
      const backing=luminance(bg);
      return (Math.max(fg,backing)+.05)/(Math.min(fg,backing)+.05);
    };
    const action=document.querySelector(selector);
    const controls=[padSettings,padHeading,action,padReturn,padClose,...padSettings.querySelectorAll("button,summary,kbd,td,label,output")];
    return {label:action.innerText,visible:hit(action)&&hit(padReturn),min:Math.min(...controls.map(contrast))};
  },selector);
  assert.ok(result.visible&&result.label.includes(text),JSON.stringify(result));
  assert.ok(result.min>=4.5,"lowest contrast "+result.min);
});
