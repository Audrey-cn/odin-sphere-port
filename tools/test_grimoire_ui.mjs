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

// Synthetic geometry/atlas IDs only: no BYOG material. Chrome, lettering
// and the active lamp intentionally live in distinct parts of the rig.
function interfaceFixture(missing=false) {
  const quad=(tex,x,w=9,y=-8,h=16)=>({tex,uv:[[0,0],[2,0],[2,3],[0,3]],
    color:"#b4c0dbff",blend:0,dst:[[x,y],[x+w,y],[x+w,y+h],[x,y+h]]});
  const chrome=()=>[quad("bar",-85,170,-13,26),quad("top",-85,170,-13,2),
    quad("bottom",-85,170,11,2),quad("cap",74,11,-13,26)];
  const track=(...poses)=>({length:99,loop:-1,keys:poses.map((p,i)=>[i*10,p,0])});
  const poses=[[quad("status",0),quad("fill",0),quad("edge",0)],[quad("status",0),quad("fill",0)]];
  const add=q=>poses.push(q)-1;
  const clips=new Proxy({}, {get:(o,k)=>missing&&k==="LIST_G1"?undefined:
    o[k]??=({tracks:[track(0,1),track(0,1)]})});
  for(let i=0;i<=12;i++) {
    if(missing&&i===1) continue;
    const body=chrome(), letters=[..."OPTION"].map((c,j)=>quad(c,-34+12*j,c==="I"?4:9));
    const p=add([...body,...letters]), q=add([...chrome(),...letters].map(
      z=>({...z,dst:z.dst.map(([x,y])=>[x+7,y])})));
    const lamp=add([quad("jewel",76,6)]);
    clips["LIST_G"+i]={tracks:[track(p,q),...(i===3||i===4?[track(lamp)]:[])]};
  }
  clips.LIST_B1={tracks:[track(add([...chrome(),...[..."EQUIPMENT"].map((c,j)=>quad(c,-45+11*j))]))]};
  clips.LIST_F1={tracks:[track(add([...chrome(),...[..."STORY"].map((c,j)=>quad(c,-29+12*j))]))]};
  clips.MULTI_F_7_2={tracks:[track(add([quad("panel",-205,410,-153,306)]))]};
  return {clips,poses,pause:{PAUSEMENU:{TAG_POS_X:-340,TAG_POS_Y:-190,TAG_SIZE_Y:48,MENUBASE_ITEM_SIZE_Y:38},
    KEYCONFIG:{KEYCONFIG_LIST_POS_X:0},options:new Proxy({},{get:(_o,i)=>"Option "+i}),
    PLAYERINFO:new Proxy({},{get:()=>0}),names:["SKILL","EQUIPMENT","RETRY","HOME","TEXT","STORY","OPTION","SYSTEM"],help:[]}};
}

async function fixture(t,w=844,h=390,mode="touch",fallback=false,native=false,origin="https://offline.test") {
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
    if (url.origin!==origin) return route.abort();
    if (!path) return route.fulfill({contentType:"text/html",body:src("index.html").replace(/<script.*?<\/script>/g,"")});
    if (path==="bridge.js") return route.fulfill({contentType:"text/javascript",body:`
      import {mountTouchPad} from "./js/touch-pad.js";
      import * as InputMode from "./js/input-mode.js";
      import {openGrimoire} from "./js/grimoire-ui.js";
      ${native?'import {pauseScreen} from "./js/menu.js";':""}
      const $=id=>document.getElementById(id),clearInput=()=>{},refreshKeyHints=()=>window.refreshed++,menuDirection=code=>code;
      const campaign=true,choicePanel=false,readingArchive=false,viewingDrama=false,portrait=false,
        dining=false,story=false,state={},waveState=null,complete=false;
      let paused=false,pauseUI;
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
      ${native?`
        pauseUI=pauseScreen("",{mountControls:showPadSettings});
        showPause(true);
        pauseUI.open({id:"gwen",hero:"Gwen",hp:10,maxHp:10,score:0,playFrames:10,totalFrames:20});
        window.usingNative=true;
      `:`
      const stage=document.createElement("div");
      stage.className="game-stage pause-stage drawn";
      const paper=$("overlay").querySelector(".paper");
      paper.classList.add("display-status");stage.append(paper);$("overlay").append(stage);
      const legacy=document.createElement("button");
      legacy.id="padSettingsBtn";
      legacy.textContent="操作設定";
      Object.assign(legacy.style,{position:"absolute",top:"7px",right:"10px",display:"block",pointerEvents:"auto",
        minWidth:"132px",minHeight:"44px"});
      paper.querySelector(".row").append(legacy);
      legacy.onclick=()=>{const dispose=showPadSettings(null,()=>dispose());};
      `}
      addEventListener("keydown",e=>{
        if (padCardOpen) return padSettingsKey(e);
        if(pauseUI&&(pauseUI.subpage||e.code.startsWith("Arrow"))) {e.preventDefault();pauseUI.key(e.code);}
      });
      InputMode.note("${mode}");showPause(true);
    `});
    if (native&&path==="js/menu.js") {
      // Run real pauseScreen code with a synthetic Interface rig and record
      // renderer commands. No game files, textures, WebGL or network needed.
      const code=src(path).replace(/(export function pauseScreen[\s\S]*?)const renderer=new THREE.WebGLRenderer\([^;]+;\s*const view=rigView\(renderer,version\);/, `$1
        const renderer={domElement:document.createElement("canvas")};
        const rig=window.syntheticInterface=(${interfaceFixture.toString()})(${native==="missing"});
        renderer.domElement.width=800;renderer.domElement.height=450;
        const paint=renderer.domElement.getContext("2d");
        const view={rigs:new Map([["Interface",rig]]),load:async()=>{},paint(tracks){
          window.paintTracks=tracks;
          paint.clearRect(0,0,800,450);
          for (const [,clip,,x,y,sx,sy,,tint] of tracks) if (clip==="MULTI_F_7_2") {
            paint.fillStyle="rgba(3,7,13,"+((tint?parseInt(tint.slice(-2),16)/255:1)*.96)+")";
            paint.fillRect(400+x-205*sx,225+y-153*sy,410*sx,306*sy);
          }
        }};`);
      return route.fulfill({contentType:"text/javascript",body:code});
    }
    if (native&&path==="vendor/three.module.js")
      return route.fulfill({contentType:"text/javascript",body:src(path)});
    if (/^(?:js\/[\w.-]+\.js|[\w-]+\.css)$/.test(path)&&existsSync(file(path)))
      return route.fulfill({contentType:path.endsWith(".js")?"text/javascript":"text/css",body:src(path)});
    return route.fulfill({status:404,body:"offline"});
  });
  await page.goto(origin+"/");
  await page.evaluate(async ({fallback,native})=>{
    await import("/bridge.js");
    window.counts={listeners:0,blobs:0,slices:0,canvases:[]};
    for (const node of [window,document]) for (const name of ["addEventListener","removeEventListener"]) {
      const original=node[name];
      node[name]=function(...args){
        // Native pointer input can lazily initialize Chromium's DOM harness;
        // only count page lifecycle handlers in this integration fixture.
        if (!native||(args[0]==="resize"&&args[1]?.name==="draw"))
          counts.listeners+=name==="addEventListener"?1:-1;
        return original.apply(this,args);
      };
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
  },{fallback,native});
  if (native) await page.waitForFunction(()=>window.paintTracks);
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
    const controls=[padSettings,padHeading,action,padClose,...padSettings.querySelectorAll("button,summary,kbd,td,label,output")];
    return {label:action.innerText,visible:hit(action)&&!document.querySelector("#padReturn"),min:Math.min(...controls.map(contrast))};
  },selector);
  assert.ok(result.visible&&result.label.includes(text),JSON.stringify(result));
  assert.ok(result.min>=4.5,"lowest contrast "+result.min);
});

for (const [w,h] of [[844,390],[873,393],[1280,720]]) test(w+"×"+h+" · native pause ribbons and in-page Controls",async t=>{
  const p=await fixture(t,w,h,"touch",false,true);
  const ready=await p.evaluate(()=>{
    const tabs=[...document.querySelectorAll(".pause-stage .pause-item")];
    const boxes=tabs.map(tab=>tab.getBoundingClientRect());
    return {count:tabs.length,nonoverlap:boxes.every((r,i)=>r.top>=0&&r.bottom<=innerHeight&&(!i||boxes[i-1].bottom<=r.top)&&
        tabs[i].contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))),
      inColumn:tabs.includes(padSettingsBtn),visible:!document.querySelector(".status-fields").hidden};
  });
  assert.deepEqual(ready,{count:9,nonoverlap:true,inColumn:true,visible:true},JSON.stringify(await p.locator(".pause-item").evaluateAll(tabs=>tabs.map(b=>[b.id,b.getBoundingClientRect().y,b.offsetHeight,getComputedStyle(b).height]))));
  const ribbon=async()=>p.evaluate(()=>{
    const i=window.paintTracks.find(([,clip])=>/^LIST_I[134]$/.test(clip));
    const g=window.paintTracks.find(([,clip])=>/^LIST_G[134]$/.test(clip));
    return {clip:i?.[1],sameProjection:!!i&&!!g&&i[3]===g[3]&&i[5]===g[5]&&i[6]===g[6],
      plain:padSettingsBtn.children.length===0&&getComputedStyle(padSettingsBtn).color==="rgba(0, 0, 0, 0)",
      label:padSettingsBtn.getAttribute("aria-label")};
  });
  assert.deepEqual(await ribbon(),{clip:"LIST_I1",sameProjection:true,plain:true,label:"INPUT · 操作設定"});
  await p.tap("#padSettingsBtn");
  assert.match((await ribbon()).clip,/^LIST_I[34]$/);
  assert.ok(await p.evaluate(()=>{
    const stage=document.querySelector(".pause-stage");
    const rect=stage.querySelector("#grimoire").getBoundingClientRect(),canvas=stage.querySelector("canvas");
    const screen=canvas.getBoundingClientRect();
    const plate=window.paintTracks.find(([,clip])=>clip==="MULTI_F_7_2");
    if (!plate) return false;
    const [,,,x,y,sx,sy]=plate;
    const projected=[screen.left+(400+x-205*sx)*screen.width/800,
      screen.top+(225+y-153*sy)*screen.height/450,
      410*sx*screen.width/800,306*sy*screen.height/450];
    const tabs=[...stage.querySelectorAll(".pause-item")];
    return stage.classList.contains("controls-native-frame")&&!stage.querySelector("#grimoire canvas")&&
      tabs.every(el=>el.getBoundingClientRect().right<projected[0])&&
      projected.every((value,j)=>Math.abs(value-[rect.left,rect.top,rect.width,rect.height][j])<1);
  }));
  if (w===1280) assert.ok(await p.evaluate(()=>{
    const panel=padSettings.getBoundingClientRect();
    const footer=document.querySelector("#grimoire>.pad-fade")?.getBoundingClientRect();
    const style=getComputedStyle(padSettings);
    return footer&&footer.top>=panel.bottom&&parseFloat(style.paddingInlineStart)>=17&&parseFloat(style.bottom)>=24;
  }));
  const open=async()=>p.evaluate(()=>{
    const stage=document.querySelector(".pause-stage");
    const right=padSettings.getBoundingClientRect();
    const tabs=[...stage.querySelectorAll(".pause-item")];
    return [stage.contains(padSettings),stage.querySelector(".status-fields").hidden,
      !stage.querySelector(".paper").classList.contains("display-status"),
      tabs.every(tab=>tab.getBoundingClientRect().right<right.left),!overlay.inert,
      window.paintTracks.every(([,clip])=>!/^S_(STATUS|ITEMS|DATA)_/.test(clip))];
  });
  assert.deepEqual(await open(),[true,true,true,true,true,true]);
  assert.ok(await p.evaluate(()=>!overlay.inert && document.querySelector("#library").inert));
  assert.equal(await p.locator("#grimoire header button").count(),0);
  await p.focus("#padEdit");await p.keyboard.press("Shift+Tab");
  assert.ok(await p.evaluate(()=>document.activeElement.classList.contains("pause-item")));
  await p.tap("#padEdit");
  assert.ok(await p.evaluate(()=>pad.editing&&getComputedStyle(overlay).visibility==="hidden"&&hit(padCancel)));
  await p.tap("#padCancel");
  assert.deepEqual(await open(),[true,true,true,true,true,true]);
  // A click on the surface is not a backdrop click.
  await p.locator("#padHeading").click();
  assert.deepEqual(await open(),[true,true,true,true,true,true]);
  const heading=await p.locator("#padHeading").boundingBox();
  await p.mouse.move(heading.x+heading.width/2,heading.y+heading.height/2);
  await p.mouse.down();await p.mouse.move(w-2,Math.round(h/2));await p.mouse.up();
  assert.deepEqual(await open(),[true,true,true,true,true,true]);
  await p.mouse.click(w-2,Math.round(h/2));
  const restored=async()=>p.evaluate(()=>!document.querySelector("#padSettings")&&
    !document.querySelector(".status-fields").hidden&&!overlay.inert&&
    overlay.querySelector(".paper").classList.contains("display-status")&&
    window.paintTracks.some(([,clip])=>clip.startsWith("S_STATUS_")));
  assert.equal(await restored(),true);
  assert.equal(await p.evaluate(()=>document.activeElement.id),"padSettingsBtn");
  await p.click("#padSettingsBtn");await p.click("#list-4");
  assert.ok(await p.evaluate(()=>!document.querySelector("#grimoire")&&!help.hidden&&
    document.querySelector("#list-4").getAttribute("aria-current")==="true"));
  await p.click("#padSettingsBtn");await p.click("#list-6");
  assert.ok(await p.evaluate(()=>!document.querySelector("#grimoire")&&
    document.querySelector("#gameOptions")?.dataset.page==="menu"));
  await p.keyboard.press("Escape");
  assert.equal(await restored(),true);
  await p.click("#padSettingsBtn");await p.evaluate(()=>controller("KeyK"));
  assert.equal(await restored(),true);
  await p.click("#padSettingsBtn");await p.keyboard.press("Escape");
  assert.equal(await restored(),true);
  assert.equal(await p.evaluate(()=>document.activeElement.id),"padSettingsBtn");
  assert.equal(await p.evaluate(()=>document.querySelector("#library").inert),false);
  await p.keyboard.press("ArrowDown");
  assert.equal(await p.getAttribute("#list-6","aria-current"),"true");
  assert.deepEqual(await p.evaluate(()=>[counts.listeners,counts.blobs]),[0,0]);
});


test("INPUT synthesizes all 13 states without altering OPTION letters, ribbon chrome or jewel tracks",async()=>{
  const {synthesizeInputRibbons}=await import("../src/js/pause-interface.js");
  const rig=interfaceFixture(),before=JSON.stringify(rig.poses);
  assert.equal(synthesizeInputRibbons(rig),true);
  assert.equal(JSON.stringify(rig.poses.slice(0,JSON.parse(before).length)),before);
  for(let i=0;i<=12;i++) {
    const input=rig.clips["LIST_I"+i],option=rig.clips["LIST_G"+i];
    assert.ok(input);
    assert.deepEqual(input.tracks.slice(1),option.tracks.slice(1));
    input.tracks[0].keys.forEach(([t,k,ink],j)=>{
      const [ot,ok,oi]=option.tracks[0].keys[j],q=rig.poses[k];
      assert.deepEqual([t,ink],[ot,oi]);
      assert.deepEqual(q.slice(0,4),rig.poses[ok].slice(0,4));
      assert.deepEqual(q.slice(4).map(x=>x.tex),[..."INPUT"]);
      for (const [k,n] of q.slice(4).entries()) {
        const src=rig.poses[rig.clips.LIST_G1.tracks[0].keys[0][1]];
        const source=k===3?rig.poses[rig.clips.LIST_B1.tracks[0].keys[0][1]][6]:src[[7,9,5,0,6][k]];
        assert.deepEqual(n.uv,source.uv);
        assert.equal(n.color,source.color);
        assert.deepEqual(n.dst.map(([x,y])=>[x-n.dst[0][0],y]),source.dst.map(([x,y])=>[x-source.dst[0][0],y]));
      }
    });
  }
  const absent=interfaceFixture(true),count=absent.poses.length;
  assert.equal(synthesizeInputRibbons(absent),false);
  assert.equal(absent.poses.length,count);
  assert.equal(Object.hasOwn(absent.clips,"LIST_I1"),false);
});

test("partial native rig: missing OPTION sample degrades to an accessible INPUT hotspot",async t=>{
  const p=await fixture(t,844,390,"touch",false,"missing");
  assert.ok(await p.evaluate(()=>getComputedStyle(padSettingsBtn).color!=="rgba(0, 0, 0, 0)"&&padSettingsBtn.textContent==="INPUT"));
  await p.click("#padSettingsBtn");
  assert.ok(await p.evaluate(()=>getComputedStyle(padSettings).visibility==="visible"&&
    document.querySelector(".status-fields").hidden));
});

test("native settings palette is legible and releases its 20 repeated pages/listeners",async t=>{
  const p=await fixture(t,1280,720,"touch",false,true);
  const result=await p.evaluate(()=>{
    const color=s=>s.match(/[\d.]+/g).map(Number);
    const lum=rgb=>rgb.slice(0,3).map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4)
      .reduce((x,v,i)=>x+v*[.2126,.7152,.0722][i],0);
    const blend=(fore,back)=>back.map((v,i)=>v*(1-(fore[3]??1))+fore[i]*(fore[3]??1));
    const art=()=>document.querySelector(".pause-stage>canvas").getContext("2d");
    const values=[];
    for(let i=0;i<20;i++) {
      padSettingsBtn.click();
      const px=[...art().getImageData(525,225,1,1).data];
      const bg=blend(px.slice(0,3).concat(px[3]/255),[255,255,255]);
      for(const el of padSettings.querySelectorAll("header>*,button,summary,label,b,td,output,kbd")) {
        const ink=lum(color(getComputedStyle(el).color));
        const ancestors=[];
        for(let node=el;node!==grimoire;node=node.parentElement) ancestors.unshift(node);
        // Include the lightest sapphire and highlight stops over both the
        // synthetic plate and the worst case: a clear patch over white.
        for(let result of [bg,[255,255,255]]) {
          for(const node of [grimoire,...ancestors]) {
            const cs=getComputedStyle(node);
            result=blend(color(cs.backgroundColor),result);
            const stops=[...cs.backgroundImage.matchAll(/rgba?\([^)]*\)/g)].map(([v])=>blend(color(v),result));
            if(stops.length) result=stops.sort((a,b)=>lum(b)-lum(a))[0];
          }
          const base=lum(result);
          values.push((Math.max(ink,base)+.05)/(Math.min(ink,base)+.05));
        }
      }
      if (i%2===0) {padEdit.click();padCancel.click();}
      padClose.click();
      if (overlay.inert||document.querySelector("#grimoire")||!document.querySelector(".paper").classList.contains("display-status"))
        throw Error("leaked page or hidden data");
    }
    return {min:Math.min(...values),listeners:counts.listeners,canvases:counts.canvases.length,blobs:counts.blobs};
  });
  assert.ok(result.min>=4.5,JSON.stringify(result));
  assert.deepEqual([result.listeners,result.canvases,result.blobs],[0,0,0]);
});


test("unselected native console rows are unboxed; focused rows wash and gauges stay operable",async t=>{
  const p=await fixture(t,1280,720,"keyboard",false,true);
  await p.click("#padSettingsBtn");
  await p.keyboard.press("Tab");
  const appearance=await p.evaluate(()=>{
    const row=document.querySelector("[data-rebind=attack]"),cs=getComputedStyle(row);
    const header=getComputedStyle(document.querySelector(".pad-keys summary"));
    const frame=grimoire.getBoundingClientRect(),stage=document.querySelector(".pause-stage").getBoundingClientRect();
    const plate=window.paintTracks.find(([,clip])=>clip==="MULTI_F_7_2");
    return {quiet:cs.backgroundImage==="none"&&cs.backgroundColor==="rgba(0, 0, 0, 0)"&&cs.borderTopWidth==="0px"&&
      cs.borderInlineStartWidth==="0px"&&cs.borderRadius==="0px"&&header.backgroundColor==="rgba(0, 0, 0, 0)",
      breathing:frame.top>stage.top+14&&stage.right-frame.right>18,
      midtone:getComputedStyle(grimoire).backgroundImage.includes("gradient")&&
        parseInt(plate[8]?.slice(-2),16)<95};
  });
  assert.deepEqual(appearance,{quiet:true,breathing:true,midtone:true});
  await p.locator("[data-rebind=attack]").focus();
  assert.ok(await p.evaluate(()=>{
    const row=document.activeElement;
    return getComputedStyle(row).backgroundImage.includes("gradient")&&getComputedStyle(row,"::before").content.includes("◆");
  }));
  const gauge=await p.evaluate(()=>{
    document.querySelector(".pad-map-wrap").open=true;
    padStrength.focus();
    const h=padStrength.getBoundingClientRect().height;
    const start=Number(padStrength.value);
    controller("ArrowLeft");
    return [h,Number(padStrength.value)===start-1,
      padStrength.style.getPropertyValue("--gauge-fill")===padStrength.value+"%"];
  });
  assert.ok(gauge[0]>=44);
  assert.deepEqual(gauge.slice(1),[true,true]);
  assert.match(src("game.css"),/slider-runnable-track[^{]*\{[^}]*height:5px/);
});


test("sapphire accents sit behind the page; the signed footer is local-only on loopback",async t=>{
  const origin="http://127.0.0.1:8765";
  const p=await fixture(t,844,390,"touch",false,true,origin);
  const external=[];
  p.on("request",r=>{if(new URL(r.url()).origin!==origin)external.push(r.url());});
  await p.click("#padSettingsBtn");
  const art=await p.evaluate(()=>{
    const deco=grimoire.querySelector(".pad-ornaments");
    if (!deco) return null;
    const css=getComputedStyle(deco);
    const mark=getComputedStyle(deco.querySelector(".pad-watermark"));
    const head=[getComputedStyle(padHeading,"::before"),getComputedStyle(padHeading,"::after")];
    return [deco.getAttribute("aria-hidden"),css.pointerEvents,deco.querySelectorAll(".pad-clasp").length,
      Number(mark.opacity),head.every(style=>style.display!=="none"&&style.clipPath!=="none"),
      getComputedStyle(grimoire).backgroundImage.includes("rgba(12, 28, 58, 0.72)"),hit(padEdit)];
  });
  assert.ok(art, "ornament layer absent");
  assert.deepEqual(art,["true","none",4,.075,true,true,true]);
  const signed=p.locator("#padSettings>footer.pad-credit");
  await signed.scrollIntoViewIfNeeded();
  const credit=await signed.evaluate(el=>{
    const emblem=el.querySelector(".pad-credit-mark"),r=emblem.getBoundingClientRect();
    const view=padSettings.getBoundingClientRect(),footer=el.getBoundingClientRect();
    return {mark:emblem.textContent.trim(),size:[r.width,r.height],text:el.textContent.replace(/\s+/g," ").trim(),
      last:padSettings.lastElementChild===el,visible:footer.top>=view.top&&footer.bottom<=view.bottom,
      live:el.querySelectorAll("a,button,img,[src],[href],[tabindex]").length};
  });
  assert.deepEqual(credit,{mark:"A",size:[16,16],
    text:"A Audrey-cn · BYOG Research Port github.com/Audrey-cn/odin-sphere-port",
    last:true,visible:true,live:0});
  await p.click("#padEdit");
  assert.ok(await p.evaluate(()=>pad.editing&&getComputedStyle(document.querySelector(".pad-credit")).display==="none"&&
    getComputedStyle(document.querySelector(".pad-ornaments")).display==="none"));
  await p.click("#padCancel");await p.keyboard.press("Escape");
  assert.equal(await p.locator(".pad-credit,.pad-ornaments").count(),0);
  assert.deepEqual(external,[]);
});

test("native settings hide the scrollbar but keep wheel, keyboard and touch scrolling; cue only while more remains",async t=>{
  const p=await fixture(t,844,390,"touch",false,true);
  await p.emulateMedia({reducedMotion:"no-preference"});
  await p.click("#padSettingsBtn");
  const shape=()=>p.evaluate(()=>{
    const cue=padSettings.nextElementSibling;
    const arrow=getComputedStyle(cue,"::after");
    return {bar:getComputedStyle(padSettings).scrollbarWidth,
      webkit:getComputedStyle(padSettings,"::-webkit-scrollbar").display,
      overflow:padSettings.scrollHeight>padSettings.clientHeight,
      visible:getComputedStyle(cue).opacity==="1",inert:getComputedStyle(cue).pointerEvents==="none",
      arrow:arrow.clipPath!=="none"&&parseFloat(arrow.width)>=12,
      motion:arrow.animationName!=="none"};
  });
  assert.deepEqual(await shape(),{bar:"none",webkit:"none",overflow:true,visible:true,inert:true,arrow:true,motion:true});

  const box=await p.locator("#padSettings").boundingBox();
  const x=Math.round(box.x+4),y=Math.round(box.y+box.height*.65);
  await p.mouse.move(x,y);
  await p.mouse.wheel(0,115);
  await p.waitForFunction(()=>padSettings.scrollTop>0);

  await p.focus("#padEdit");
  await p.keyboard.press("End");
  await p.waitForFunction(()=>!padSettings.classList.contains("can-scroll")&&
    Math.abs(padSettings.scrollHeight-padSettings.clientHeight-padSettings.scrollTop)<=2);
  assert.equal((await shape()).visible,false);
  await p.keyboard.press("Home");
  await p.waitForFunction(()=>padSettings.scrollTop===0&&padSettings.classList.contains("can-scroll"));
  assert.equal((await shape()).visible,true);

  const cdp=await p.context().newCDPSession(p);
  await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x,y}]});
  for(let offset=18;offset<=108;offset+=18)
    await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x,y:y-offset}]});
  await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
  await p.waitForFunction(()=>padSettings.scrollTop>0);
  await p.keyboard.press("Home");
  await p.waitForFunction(()=>padSettings.scrollTop===0&&padSettings.classList.contains("can-scroll"));

  await p.emulateMedia({reducedMotion:"reduce"});
  assert.equal((await shape()).motion,false);
  assert.equal((await shape()).visible,true);
});
