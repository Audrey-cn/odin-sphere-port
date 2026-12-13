// Deterministic strip fixture. Pass --browser to also exercise the published
// font, FMBS textures, the DOM fallback, and a real mouse click on localhost.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {isManualMessage,messageFrame,messageStrip} from "../src/js/message-strip.js";
import {openGame} from "./playtest_browser.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";

const read=name=>readJsonDisk(new URL("../data/web/"+name+".json",import.meta.url));
const {strip:rig}=read("text/dialogue"),{text,firstStage}=read("story-flow");
assert.deepEqual(rig.title,[197,284,294,312]);
assert.deepEqual(rig.center,[206,208,290,291,299,303,335,336,340]);
assert.equal(Object.keys(rig.clips).length,24);
const expand=t=>t.replaceAll("##(ATTACK)"," J ").replaceAll("##(JUMP)"," Space ");
for (const [i,{message:id,hold}] of firstStage.entries()) {
  const lookup=age=>messageFrame(id,age,hold,expand(text[id]));
  const total=[151,115,162,169][i];
  assert.equal(lookup(0).total,total);
  assert.equal(lookup(0).clip,["MULTI_F_1_1","MULTI_F_1_1","MULTI_F_2_1","TUTORIAL_STAGE"][i]);
  assert.equal(lookup(total-1).done,false);
  assert.equal(lookup(total).done,true);
  assert.equal(lookup(total-1).alpha,0);
  assert.equal(lookup(18).progress,id===312?Infinity:0);
}
for (const id of [197,199,206,208,211,281,283,284,285,290,291,293,294,295,299,303,304,
                 311,312,313,316,318,334,335,336,337,338,340]) {
  assert(text[id]);
  assert.equal(isManualMessage(id),rig.center.includes(id));
  for (const age of [0,17,18,40,68,130,500]) {
    const frame=messageFrame(id,age,60,expand(text[id]));
    assert.deepEqual(frame,messageFrame(id,age,60,expand(text[id]),rig));
    assert(frame.clip in rig.clips);
    assert.equal(frame.done,age>=frame.total);
  }
}
const moduleTest=messageStrip(new EventTarget());
const tick=age=>moduleTest.update(335,age,120,text[335]);
assert(!tick(67));
assert(!moduleTest.confirm());
assert(!tick(68));
assert(moduleTest.confirm());
assert(!moduleTest.confirm());
assert(!tick(85));
assert(tick(86));
assert(!tick(500));
await moduleTest.ready;
moduleTest.clear();
assert(!moduleTest.confirm());
console.log("PASS 24 FMBS clips, 28 message IDs, glyph timing and confirmation without art");

if (process.argv.includes("--browser")) {
  const b=await openGame({freezeAtStart:true});
  try {
    await b.resize(960,544);
    await b.go("?campaign=gwen&tutorial=1&cinema=1&reading=1");
    const step=n=>b.ev(`(__test.advance(${n}),__test.lesson())`);
    assert.equal((await step(49)).mode,"wait");
    assert.equal((await step(1)).age,0);
    await b.wait('document.querySelector("#lesson canvas")?.dataset.clip==="MULTI_F_1_1"');
    assert.equal((await step(85)).id,313);
    await b.shot("strip-intro");
    assert.equal((await step(65)).age,150);
    assert.equal((await step(1)).mode,"wait");
    assert.equal((await step(11)).id,314);
    assert(await b.ev('!document.querySelector("#lesson canvas")'));
    await b.ev(`(async()=>{
      const {gameHint}=await import("./js/scenario.js");
      const {messageStrip}=await import("./js/message-strip.js");
      const el=document.getElementById("lesson");
      const initial=el.style.cssText,strip=messageStrip(el);
      el.hidden=false;
      el.classList.add("story-lesson","lesson-intro");
      const messages=${JSON.stringify(text)};
      window.stripTest={
        update(id,age) {
          const line=messages[id].replaceAll("##(ATTACK)"," J ").replaceAll("##(JUMP)"," Space ");
          gameHint(el,line);
          return strip.update(id,age,id===312?80:60,line);
        },
        stats(){
          const c=el.querySelector("canvas");
          if (!c) return {cleared:el.style.cssText===initial};
          const rgba=c.getContext("2d").getImageData(0,0,c.width,c.height).data;
          let white=0,yellow=0;
          for (let i=0;i<rgba.length;i+=4) if(rgba[i]>200 && rgba[i+1]>200 && rgba[i+3]>150) {
            if (rgba[i+2]>200) white++;
            if (rgba[i+2]<60) yellow++;
          }
          return {clip:c.dataset.clip,white,yellow};
        }
      };
      await strip.ready;
    })()`);
    const sample=async(id,age,shot)=>{
      const info=await b.ev(`(stripTest.update(${id},${age}),stripTest.stats())`);
      if (shot) await b.shot("strip-"+shot);
      return info;
    };
    const empty=await sample(313,18),partial=await sample(313,35,"typing"),full=await sample(313,80,"full");
    assert.equal(empty.clip,"MULTI_F_1_2");
    assert(partial.white>empty.white && full.white>partial.white,JSON.stringify({empty,partial,full}));
    assert((await sample(318,90,"attack")).yellow>50);
    assert.equal((await sample(312,36,"opening")).clip,"TUTORIAL_STAGE");
    assert.equal((await sample(312,110,"title")).clip,"TUTORIAL_STAGE_1");
    assert.equal((await sample(312,151)).clip,"TUTORIAL_STAGE_2");
    const click=async()=>{
      for (const type of ["mousePressed","mouseReleased"])
        await b.send("Input.dispatchMouseEvent",{type,x:480,y:272,button:"left",clickCount:1});
    };
    await sample(335,67);
    await click();
    assert.equal((await sample(335,500,"manual")).clip,"MULTI_F_3_2");
    await click();
    assert.equal((await sample(335,517)).clip,"MULTI_F_3_3");
    assert.equal((await sample(335,518)).cleared,true);
    await b.resize(844,390,true);
    assert((await sample(281,155,"wide")).yellow>50);
    assert.deepEqual(b.errors,[]);
    console.log("PASS local FMBS strips, typing, highlighted glyphs, title and click",empty.white,partial.white,full.white);
  } finally { await b.close(); }
}
