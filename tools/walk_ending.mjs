// Continuation of walk_reading.mjs, in the same private tab. No fixture saves.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {activateDoor} from "./playtest_door.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";

// A standing Mercedes bolt clears the cauldron's low eye. Release down + J
// after the first charge threshold to fire LOW_SHOT from farther back.
async function lowShots(b) {
  return b.ev(`(()=>{
    const t=__test,key=(code,value)=>t.setKey(code,value);
    let state=t.advance(0,false),steps=0,shots=0;
    const advance=n=>{state=t.advance(n,false);steps+=n;};
    // One LOW_SHOT cycle is ~80 ticks. The cauldron has 9,919 HP, so a
    // 12,000-step cap stops 85% short; fund the full health bar.
    const cap=Math.max(12000,2000+(state.enemies[0]?.maxHp??0)*10);
    while (!t.wave().done && steps<cap) {
      const foe=state.enemies.find(e=>e.hp>0);
      if (!foe || !state.grounded || t.fx().ko || state.state==="HURT") {advance(10);continue;}
      const dx=foe.x-state.x;
      if (Math.abs(dx)>370 || state.facing!==Math.sign(dx)) {
        const dir=dx>0?"ArrowRight":"ArrowLeft";
        key(dir,true);advance(Math.abs(dx)>370?12:2);key(dir,false);
        continue;
      }
      key("ArrowDown",true);key("KeyJ",true);advance(22);
      key("KeyJ",false);key("ArrowDown",false);advance(2);
      if (state.state==="LOW_SHOT") shots++;
      advance(58);
    }
    if (!t.wave().done || !shots) throw Error("low shots failed "+JSON.stringify({state,shots,steps}));
    return {shots,steps};
  })()`);
}

export async function finishBooks({b,flow,openBook,films,storage,click,tick,tap,page,history,checkpoint,log,position}) {
  const {ev,wait}=b;
  const f=flow.finale;
  const bosses=readJsonDisk(new URL("../data/web/finale/manifest.json",import.meta.url));
  // Read the ordinary epilogue after fulfilling the prophecy. Then rotate
  // the line-up to cover all 25 hero / encounter pairs, including variants
  // sharing a single flag, before reading the complete epilogue.
  assert.equal(new Set(f.prophecy).size,5);
  const rounds=f.prophecy.map((_,n)=>[...f.prophecy.slice(n),...f.prophecy.slice(0,n)]);
  const savedBooks=()=>ev("Object.fromEntries(Object.entries(localStorage).filter(([k])=>k.startsWith('odin.room.1.')))");
  const original=await savedBooks();
  assert.equal(Object.keys(original).length,5);
  for (const save of Object.values(original)) assert.ok(JSON.parse(save).complete);
  const progress=async()=>await storage("odin.ragnarok.1")||{won:[]};
  const missing=()=>Object.entries(f.completeFlags).filter(([,ids])=>!ids.some(id=>history.includes(id))).map(([flag])=>flag);
  const menu=async name=>{
    await wait("window.__ready && window.__frozen");
    await page(name);
    await tick(5);
  };
  async function challenge(round,order) {
    const first=(await progress()).won;
    assert.deepEqual(first,order.slice(0,first.length));
    await openBook("ragnarok");
    if (!first.length) await films(f.prologue);
    for (let i=first.length;i<order.length;i++) {
      const id=order[i],row=f.battles[i],unit=row.units[0];
      await menu("selection");
      assert.equal(await ev("document.querySelectorAll('.choose-hero').length"),5-i);
      assert.deepEqual((await progress()).won,order.slice(0,i));
      await checkpoint("latest",{round,phase:"selection"});
      await click("choose-"+id);
      await films([row.before[id]]);
      await wait("window.__ready && window.__frozen && window.__test?.route()?.stage==="+JSON.stringify(row.stage)+
        " && __test.wave()?.alive>0 && !__test.motion().viewingDrama");
      const route=await ev("__test.route()");
      assert.equal(route.name,id);
      assert.equal(route.scene,row.id);
      assert.deepEqual(await progress(),{won:order.slice(0,i),next:id});
      const start=await tick(2);
      const kind=bosses.byClass[unit.classId+":"+unit.variant];
      assert.equal(start.enemy.kind,kind);
      const low=id==="mercedes" && kind==="boss_cauldron" ? await lowShots(b) : null;
      const result=await activateDoor(b,"finish");
      assert.ok(result.steps && result.battle);
      await films([row.after[id]]);
      log("Ragnarok",round+1,i+1,id,kind,result,low);
    }
    await films(round===0?f.ending:f.failed);
    await menu("attic");
    assert.deepEqual(await progress(),{won:[]});
    assert.deepEqual(await savedBooks(),original);
    assert.ok(await ev("!!document.getElementById('book-epilogue')"));
    log("PASS Ragnarok",round+1,"missing flags",missing());
  }
  async function epilogue(full) {
    await openBook("epilogue");
    if (full) {
      assert.deepEqual(missing(),[]);
      await page("ending");
      assert.equal(await ev("document.querySelector('.question').textContent"),flow.text[1778]);
      assert.equal(await ev("document.querySelector('.menu-input [aria-current=true]').id"),"answerYes");
      await tap("Enter");
    }
    const roll=full?"StaffRollComplete":"StaffRollTrue";
    await films([...(full?f.complete:f.credits),roll,...f.curtain]);
    await wait("document.querySelector('.game-stage')?.dataset.phase==='seated' && !__test.audio().drama");
    assert.deepEqual(await savedBooks(),original);
    log("PASS",roll,"curtain",f.curtain,"missing flags",missing());
    if (!full) {
      await tap("ArrowDown");await tick(450);
      await page("attic");
    }
  }
  for (let round=position?.round??0;round<rounds.length;round++) {
    if (position?.phase!=="epilogue" || round!==position.round) await challenge(round,rounds[round]);
    const next={round:round+1,phase:"start"};
    if (!round || round===rounds.length-1) {
      const atEnd={round,phase:"epilogue"};
      await checkpoint("ragnarok-"+(round+1),atEnd);
      await checkpoint("latest",atEnd);
      await epilogue(!!round);
      await checkpoint(round?"complete":"true",next);
    } else await checkpoint("ragnarok-"+(round+1),next);
    await checkpoint("latest",next);
  }
  assert.deepEqual(missing(),[]);
  const allScenes=new Set([
    ...Object.values(flow.books).flatMap(book=>[...book.prologue,...book.afterTutorial,
      ...book.chapters.flatMap(ch=>[...ch.start,...ch.boss,...ch.end])]),
    ...f.prologue,...f.battles.flatMap(row=>[...Object.values(row.before),...Object.values(row.after)]),
    ...f.ending,...f.failed,...f.credits,...f.complete,...f.curtain
  ]);
  assert.deepEqual(new Set(history),allScenes);
  assert.deepEqual(await storage("odin.story.1"),history);
  assert.deepEqual(await savedBooks(),original);
  log("PASS story",history.length,"unique scene records, all",Object.keys(f.completeFlags).length,"ending flags");
}
