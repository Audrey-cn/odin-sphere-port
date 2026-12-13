#!/usr/bin/env node
// Real item-ring inputs in cleared campaign rooms, one fresh profile per
// run. The only injected state is a single mulberry seed in each inventory.
import assert from "node:assert/strict";
import {mkdtempSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openGame} from "./playtest_browser.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";

const read=name=>readJsonDisk(new URL("../data/web/"+name+".json",import.meta.url));
const garden=read("garden/manifest"),seed=read("loot/manifest").items[1];
const routes=read("scenes/route_graph").chars;
const cases={gwen:17,cornelius:52,mercedes:3,oswald:15,velvet:17};
const idle=garden.rules?.[1]?.motions[0][0];
assert.equal(seed.kind,"seed");
assert.equal(garden.objects[idle],"ML_TREE_0_IDLE","rebuild garden/manifest.json including rules");
process.env.ODIN_CDP||="http://127.0.0.1:19327";
process.env.ODIN_OUTPUT=mkdtempSync(join(tmpdir(),"odin-planting-"));
console.log("Screenshots",process.env.ODIN_OUTPUT);
const b=await openGame({freezeAtStart:true});
const {ev,send,wait,go,shot}=b;
const tick=n=>ev(`__test.advance(${n})`);
const bag=()=>ev("__test.inventory()");
const motion=()=>ev("__test.motion()");
const key=(code,down)=>send("Input.dispatchKeyEvent",{type:down?"keyDown":"keyUp",code,key:code});
const tap=async code=>{await key(code,true);await key(code,false);};

async function ring() {
  await tap("KeyI");
  await wait("document.querySelector('#itemRing[data-ring=ready] .ring-slot[aria-current=true] img')?.naturalWidth>0");
  assert.equal(await ev("document.querySelector('#itemRing .ring-title').textContent"),seed.name);
  assert.equal(await ev("document.querySelector('#itemRing .ring-use').textContent"),"種植");
}

// Several clearings start at the very left edge of the room. Walk in far
// enough to keep the entire hand pose and the seed inside the viewport and
// clear of the planting margin. Repeat on reload from the same entrance.
async function enter() {
  const start=await tick(25);
  if (start.x-start.camX < -200) {
    await key("ArrowRight",true);
    await ev(`{
      for(let t=0;t<420;t++) {
        const s=__test.advance(1,false);
        if(s.x>=s.camX-15)break;
      }
    }`);
    await key("ArrowRight",false);
  }
  const state=await tick(40);
  assert(state.grounded && !state.enemies.length);
  assert(Math.abs(state.x-state.camX)<250);
}

// Detect a restored actor as well as a restored row. A successful JSON
// round trip by itself does not prove the scene reattached the animation.
function actorAt(x,y) {
  return `__scene.children.some(o=>{
    if(!o.visible || Math.abs(o.position.x-(${x}))>.01 || Math.abs(o.position.y-(${y}))>.01) return false;
    let meshes=0;
    o.traverseVisible(p=>{if(p.isMesh)meshes++});
    return meshes>0;
  })`;
}

// Isolate what the sprout contributes to the normal composited scene.
// Do this after the guest has walked past it so their legs cannot mask it.
function sproutPixels(x,y) {
  const plants=__scene.children.filter(o=>o.visible &&
    Math.abs(o.position.x-x)<.01 && Math.abs(o.position.y-y)<.01);
  if (plants.length!==1) throw Error("missing or duplicated sprout");
  const field=document.querySelector("body > canvas:not([id])");
  const canvas=document.createElement("canvas");
  canvas.width=field.width;canvas.height=field.height;
  const g=canvas.getContext("2d",{willReadFrequently:true});
  const capture=()=>{
    __test.advance(0);
    g.drawImage(field,0,0);
    return g.getImageData(0,0,canvas.width,canvas.height).data;
  };
  let n=0;
  const a=capture();
  try {
    plants[0].visible=false;
    const b=capture();
    for (let i=0;i<a.length;i+=4)
      if (Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2])>24) n++;
  } finally {
    plants[0].visible=true;
    __test.advance(0);
  }
  return n;
}

async function run(hero,node) {
  const room=routes[hero].scenes[node],oeb=room.oeb,slot="odin.room.1."+hero;
  assert(oeb && !room.exit && !room.home && !room.units.length && !room.spawns.length && !garden.wild[oeb]);
  const anim=garden.heroes[hero],clip=read("garden/"+hero).anims.PLANT;
  assert.equal(clip.frames,anim.frames);
  assert.equal(anim.hold.at(-1).end,anim.release);
  const resume=`?campaign=${hero}&mode=explore&resume=1&bgm=off`;
  const saved=()=>ev(`JSON.parse(localStorage.getItem("${slot}"))`);
  function unspent(inv) {
    assert.deepEqual(inv.carried,{1:1});
    assert(!inv.gardens?.[oeb]?.length);
  }
  function planted(inv) {
    assert.deepEqual(inv.carried,{});
    assert.deepEqual(Object.keys(inv.gardens),[oeb]);
    assert.equal(inv.gardens[oeb].length,1);
    const p=inv.gardens[oeb][0];
    assert.deepEqual([p.seed,p.clip,p.phase,p.stage,p.received],[1,idle,"idle",0,0]);
    assert(Number.isFinite(p.x) && Number.isFinite(p.y));
    return p;
  }
  await go(`?campaign=${hero}&mode=explore&node=${node}&bgm=off`);
  const initial=await saved();
  assert(initial.explore && initial.node===node && initial.inLesson==null);
  initial.inventory.carried={1:1};
  await ev(`localStorage.setItem("${slot}",${JSON.stringify(JSON.stringify(initial))})`);
  await go(resume);
  const route=await ev("__test.route()");
  assert.equal(route.step,node);
  assert.equal(route.mode,"campaign");
  assert.equal(route.interlude,undefined);
  assert.equal(await ev("__test.story()"),null);
  unspent(await bag());
  await enter();
  await key("Space",true);
  const airborne=await tick(4);
  await key("Space",false);
  assert(!airborne.grounded);
  await ring();
  await tap("KeyF");
  assert.match(await ev("document.querySelector('#itemRing .ring-info')?.textContent||''"),/站穩/);
  assert.notEqual((await motion()).name,"PLANT");
  unspent(await bag());unspent((await saved()).inventory);
  await tap("Escape");
  const standing=await tick(100);
  assert(standing.grounded && standing.state==="IDLE");
  unspent(await bag());

  await ring();
  await shot(hero+"-ring");
  await tap("KeyF");
  assert.equal(await ev("!!document.querySelector('#itemRing')"),false);
  const first=await motion();
  assert.equal(first.name,"PLANT");
  assert.equal(first.frame,0);
  assert.equal(first.frames,clip.frames);
  unspent(await bag());
  const mark=anim.hold[0];
  await wait(actorAt(standing.x+standing.facing*mark.x,standing.y-mark.y),12000);
  await tick(1);
  await shot(hero+"-hand");
  await tick(anim.release-2);
  const last=await motion();
  assert.equal(last.name,"PLANT");
  assert.equal(last.frame,anim.release-1);
  await shot(hero+"-plant");
  unspent(await bag());unspent((await saved()).inventory);
  const release=await tick(1);
  assert.equal((await motion()).frame,anim.release);
  const row=planted(await bag());
  assert(Math.abs(row.x-(release.x+release.facing*anim.x))<.01);
  assert(await ev(actorAt(row.x,row.y)));
  const committed=planted((await saved()).inventory);
  assert.equal(committed.x,row.x);assert.equal(committed.y,row.y);
  await shot(hero+"-release");
  const finish=await tick(clip.frames-anim.release+12);
  assert(finish.grounded && finish.state==="IDLE");
  planted(await bag());

  await go(resume);
  assert.equal(await ev("__test.route().step"),node);
  const restored=planted(await bag());
  assert.equal(restored.x,row.x);assert.equal(restored.y,row.y);
  await enter();
  assert(await ev(actorAt(row.x,row.y)));
  await key("ArrowRight",true);
  await ev(`{
    for(let n=0;n<240;n++)if(__test.advance(1,false).x>=${row.x+105})break;
  }`);
  await key("ArrowRight",false);
  const beside=await tick(30);
  assert(beside.x>=row.x+100);
  const pixels=await ev(`(${sproutPixels})(${row.x},${row.y})`);
  assert(pixels>20,`sprout covered, ${pixels} pixels`);
  planted(await bag());planted((await saved()).inventory);
  assert.deepEqual(b.errors,[]);
  await shot(hero+"-resume");
  console.log("PASS",hero,node,room.id,"airborne rejected, PLANT release",anim.release,"single debit, resume",pixels,"pixels");
}

try {
  await b.resize(960,540);
  await send("Page.addScriptToEvaluateOnNewDocument",{source:"localStorage.setItem('odin.audio','off')"});
  for(const [hero,node] of Object.entries(cases)) {
    try {await run(hero,node);}
    catch(error) {
      console.error(hero,await ev("[__test.route(),__test.advance(0,false),__test.motion(),__test.inventory()?.carried]"));
      await shot(hero+"-failed");
      throw error;
    }
  }
} finally {await b.close();}
