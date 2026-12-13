#!/usr/bin/env node
// Drive the real Game Setting menu and both kinds of NPC speech. All
// preference changes are confined to the disposable browser context.
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";
import {approachSwitch} from "./playtest_npc.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";

const read=path=>readJsonDisk(new URL("../data/web/"+path+".json",import.meta.url));
const {choices,preview}=read("text/dialogue");
const dialogue=read("text/story_events").chapters;
const rooms=read("scenes/route_graph").chars;
const b=await openGame({freezeAtStart:true});
const {go,ev,send,wait,resize,shot}=b;
async function tap(...keys) {
  for (const code of keys) for (const type of ["keyDown","keyUp"])
    await send("Input.dispatchKeyEvent",{type,code,key:code});
}
const advance=n=>ev("__test.advance("+n+")");
const story="document.getElementById('story')";
const previewCanvas="document.querySelector('.message-preview')";
const messageButton="document.querySelector('[data-setting-value=message]')";
async function options(i) {
  await tap("Escape");
  await wait("document.querySelector('.pause-stage.drawn') && !document.getElementById('overlay').hidden");
  await tap("ArrowUp","ArrowUp","Enter");
  await wait("document.querySelector('#gameOptions')?.dataset.page==='menu'");
  await tap("Enter",...Array(6).fill("ArrowDown"));
  if (i) await tap("ArrowRight");
  assert.equal(await ev(messageButton+".textContent"),choices[i].label);
  assert.equal(await ev("document.querySelector('#gameOptions .pause-label').textContent"),choices[i].help);
  if (i<4) {
    await wait(previewCanvas+"?.dataset.message==="+JSON.stringify(String(i+1)));
    assert.equal(await ev(previewCanvas+".getAttribute('aria-label')"),preview);
  } else assert.ok(await ev("!"+previewCanvas));
  if (i===2) await shot("dialogue-options");
  await tap("Escape","Escape","Escape");
  await wait("!__test.route().paused");
  if (i) assert.equal(await ev("JSON.parse(localStorage.getItem('odin.settings.1')).message"),i);
}

async function inspect(which,i,style=1) {
  const ref="document.getElementById("+JSON.stringify(which)+")";
  await wait(ref+".dataset.message==="+JSON.stringify(String(i+1))+" && "+ref+".dataset.anchor==='speaker'",6000);
  const colors=choices[i][style===1?"primary":"secondary"];
  const pixels=await ev(`(()=>{
    const c=${ref}, rect=c.getBoundingClientRect();
    const a=c.getContext("2d").getImageData(0,0,c.width,c.height).data;
    let fill=0,ink=0,visible=0;
    const toRgb=s=>parseInt(s.slice(1,7),16);
    const matches=(p,c)=>Math.max(...[0,1,2].map(k=>Math.abs(a[p+k]-((c>>(16-k*8))&255))))<=2;
    const f=toRgb("${colors.fill}"),t=toRgb("${colors.ink}");
    for(let p=0;p<a.length;p+=4) if(a[p+3]) {
      visible++;
      if(matches(p,f)) fill++;
      if(matches(p,t)) ink++;
    }
    return {visible,ink,fill,area:c.width*c.height,style:+c.dataset.style,label:c.getAttribute("aria-label"),
      x:rect.x+rect.width/2,y:rect.y+rect.height/2,inside:rect.left>=0 && rect.right<=innerWidth &&
      rect.top>=0 && rect.bottom<=innerHeight && (c.id!=="story" || document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)===c)};
  })()`);
  assert.equal(pixels.style,style);
  assert.ok(pixels.inside && pixels.label,JSON.stringify(pixels));
  if (i<4) {
    assert.ok(pixels.fill>pixels.area*.15 && pixels.ink>10,JSON.stringify(pixels));
  } else {
    assert.ok(pixels.visible>0 && pixels.visible<pixels.area*.08,"only advance hint remains");
    assert(await ev("__test.audio().playing && __test.audio().voiceId==='A1_3_2'"));
  }
  return {x:pixels.x,y:pixels.y};
}

async function talk(i) {
  await tap("KeyF");
  await wait("__test.story()?.count===3");
  await advance(18);
  const pt=await inspect("story",i);
  await shot("dialogue-"+(i+1));
  if (i===1) {
    await send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[pt]});
    await send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
    await wait("__test.story()?.index===1");
  } else await tap("KeyT");
  await tap("KeyT");
  assert.equal(await ev("__test.story()?.index"),2);
  const end=await inspect("story",i,2);
  assert.ok(pt.x>end.x+20,"reply should follow the heroine");
  if (i===2) await shot("dialogue-reply");
  await tap("KeyF");
  await wait("!__test.story()");
  console.log("PASS",choices[i].label,"NPC / player",pt,end);
}

async function passing(hero,node,id) {
  const {chapter,stage}=rooms[hero].scenes[node];
  const event=dialogue[rooms[hero].code][chapter][stage].events.find(e=>e.id===id);
  await go("?campaign="+hero+"&node="+node+"&mode=explore");
  await approachSwitch(b,event);
  await advance(3);
  await wait("(__test.advance(1),document.getElementById('overheard').dataset.message==='1')");
  await inspect("overheard",0);
  assert(!await ev("__test.story()"));
  await shot("dialogue-"+id);
}
try {
  await resize(960,544);
  await go("?campaign=gwen&node=0&mode=explore");
  // This fixture only skips the approach. NPC interaction, settings changes,
  // line advances and all checked pixels go through the running game.
  await ev(`(()=>{const t=__test,m=t.route().actions.find(m=>m.id==="A1_3_2");
    t.place(m.x-100,m.height); t.advance(8);})()`);
  for (let i=0;i<5;i++) {
    if (i===1) await resize(844,390,true);
    if (i===2) await resize(1280,720);
    await options(i);
    await talk(i);
  }
  await resize(844,390,true);
  await passing("oswald",77,"D3_1_4"); // missing speech in the local bank
  assert.equal(await ev("__test.audio().voiceId"),null);
  await ev("localStorage.setItem('odin.audio','off')");
  await passing("gwen",6,"A1_1_1");
  assert.equal(await ev("__test.audio().enabled"),false);
  assert.deepEqual(b.errors,[]);
  console.log("PASS voice-only reload, missing and muted voice fallbacks, touch and desktop");
} finally {await b.close();}
