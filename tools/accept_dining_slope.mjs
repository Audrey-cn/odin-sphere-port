#!/usr/bin/env node
// Regression for the dish disappearing behind the Valentine foreground.
// Only the fresh save in this disposable context receives ingredients.
import assert from "node:assert/strict";
import {mkdtempSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openGame} from "./playtest_browser.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";

const read=name=>readJsonDisk(new URL("../data/web/"+name+".json",import.meta.url));
const routes=read("scenes/route_graph").chars;
const motion=read("scenes/stage_motion").scenes;
const {params:p,recipes,first}=read("cooking/manifest");
const dish=recipes[693];
const rooms=[];
for (const [hero,{scenes}] of Object.entries(routes)) {
  for (const [node,room] of scenes.entries()) {
    if (!room.id.startsWith("Area54_a_") || !room.oeb?.includes("_REST")) continue;
    const bell=room.units.find(u=>u.classId===16 && !u.npc && !u.variant);
    if (bell) rooms.push({hero,node,id:room.id,bell});
  }
}
assert.equal(rooms.length,7);
assert(rooms.some(r=>r.hero==="gwen" && r.node===5 && r.id==="Area54_a_19"));

// Each fixture has a single continuous type-0 floor below the furniture.
// Interpolate directly from kind 8 independently of the in-game support code.
function ground(id,x) {
  const {floors,floorTypes}=motion[id.toLowerCase()];
  const ys=floors.flatMap(([a,b,c,d],i)=>!(floorTypes[i]&3) && a<=x && x<=c ?
    [-b-(x-a)*(d-b)/(c-a)] : []);
  assert(ys.length && Math.max(...ys)-Math.min(...ys)<0.01,`${id} ambiguous at ${x}`);
  return ys[0];
}
const near=(a,b)=>assert(Math.abs(a-b)<.01,`${a} != ${b}`);

// Evaluate on the frozen WebGL frame. Leave every foreground layer enabled.
// Compare with the dish removed and restore it before returning or throwing.
function measure(x,y,potX,potY,plateX,plateY) {
  const at=(x,y)=>__scene.children.filter(o=>o.visible &&
    Math.abs(o.position.x-x)<.01 && Math.abs(o.position.y-y)<.01);
  const plates=at(plateX,plateY);
  if (plates.length!==1) throw Error("dish misplaced");
  const field=document.querySelector("body > canvas:not([id])");
  const c=document.createElement("canvas");
  c.width=field.width;c.height=field.height;
  const g=c.getContext("2d",{willReadFrequently:true});
  const frame=()=>{
    __test.advance(0);
    g.drawImage(field,0,0);
    return g.getImageData(0,0,c.width,c.height).data;
  };
  let count=0,foreground=0;
  __scene.getObjectByName("scene").traverseVisible(o=>{
    if (o.isMesh && o.renderOrder>=100000) foreground++;
  });
  const a=frame();
  try {
    plates[0].visible=false;
    const b=frame();
    for (let i=0;i<a.length;i+=4)
      if (Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2])>24) count++;
  } finally {
    plates[0].visible=true;
    __test.advance(0);
  }
  return {count,foreground,seat:at(x,y).length,pot:at(potX,potY).length};
}

process.env.ODIN_CDP||="http://127.0.0.1:19327";
process.env.ODIN_OUTPUT=mkdtempSync(join(tmpdir(),"odin-slope-"));
console.log("Screenshots",process.env.ODIN_OUTPUT);
const b=await openGame({freezeAtStart:true});
const {go,ev,send,wait,shot}=b;
const key=(code,down)=>send("Input.dispatchKeyEvent",{type:down?"keyDown":"keyUp",code,key:code});
const tap=async()=>{await key("KeyF",true);await key("KeyF",false);};
const tick=(n,draw=false)=>ev(`__test.advance(${n},${draw})`);
const kitchen=()=>ev("__test.inventory().kitchen");

async function run({hero,node,id,bell}) {
  const slot="odin.room.1."+hero;
  await go(`?campaign=${hero}&mode=explore&node=${node}&bgm=off`);
  await ev(`{
    const save=JSON.parse(localStorage.getItem("${slot}"));
    Object.assign(save.inventory,{archive:{${dish.archiveId}:1},carried:{212:1}});
    localStorage.setItem("${slot}",JSON.stringify(save));
  }`);
  await go(`?campaign=${hero}&resume=1&bgm=off`);
  assert.equal(await ev("__test.route().step"),node);
  const k=await kitchen();
  assert.equal(k.phase,"bell");
  near(k.x,bell.x);near(k.y,ground(id,k.x));
  const x=k.x-p.PLAYER_SIT_POS_X,y=ground(id,x),potX=k.x+p.DEFAULT_POS_X;
  assert(Math.abs(y-k.y)>20);
  await ev(`__test.place(${k.x-80},${k.y+8})`);
  await key("ArrowRight",true);await tick(2);await key("ArrowRight",false);
  await tick(16);
  if (hero==="mercedes") {
    await key("Space",true);await tick(3);await key("Space",false);
  }
  await key("KeyJ",true);await tick(25);await key("KeyJ",false);
  const summon=await kitchen();
  assert.equal(summon.phase,"arrival");
  near(summon.seatX,x);near(summon.seatY,y);
  await tick(310,true);
  assert.equal((await kitchen()).phase,"ready");
  await tap();
  for(const _ of first[hero]) await tap();
  assert.equal(await ev("document.getElementById('cookMenu')?.getAttribute('aria-label')"),dish.name);
  await tap();await tap();
  await wait("document.body.classList.contains('dining')");
  const walk=await ev(`(()=>{
    const out=[];
    for(let i=0;i<220;i++){
      const {x,y}=__test.advance(1,false);
      const k=__test.inventory().kitchen;
      if(k.phase==="chew")break;
      if(!k.pose)out.push([x,y]);
    }
    return out;
  })()`);
  assert(walk.length>5);
  // terrain.support snaps to endpoints within 2 units of each seam.
  // The fixture slopes are ±1/4, hence a half-unit vertical tolerance.
  for(const [wx,wy] of walk) assert(Math.abs(wy-ground(id,wx))<=.501,`off slope at ${wx},${wy}`);
  const bite=await kitchen();
  assert.equal(bite.phase,"chew");
  assert.equal(bite.bite,0);
  assert.equal(bite.pose,"HT_EAT_A2");
  const state=await tick(24,true);
  await shot(hero+"-"+node);
  assert.equal((await kitchen()).dish,dish.bites[0]);
  near(state.x,x);near(state.y,y);
  const args=[x,y,potX,ground(id,potX),x+p.DISH_ADD_POS_X,y-p.DISH_ADD_POS_Y];
  const result=await ev(`(${measure})(${args.join(",")})`);
  assert.equal(result.seat,3); // seated actor, chair, table
  assert.equal(result.pot,1);
  assert(result.foreground>0);
  assert(result.count>1000,`dish contributes only ${result.count} pixels`);
  await key("KeyF",true);
  await ev(`{
    for(let t=0;t<800 && __test.inventory().kitchen.phase!=="ready";t++)
      __test.advance(1,false);
  }`);
  await key("KeyF",false);
  assert.equal((await kitchen()).phase,"ready");
  const end=await tick(1);
  assert(end.grounded);
  near(end.y,ground(id,end.x));
  await ev(`localStorage.removeItem("${slot}")`);
  assert.deepEqual(b.errors,[]);
  console.log("PASS",hero,node,id,"seat Δy",(y-k.y).toFixed(2),"dish pixels",result.count);
}

try {
  await b.resize(960,540);
  await send("Page.addScriptToEvaluateOnNewDocument",{source:"localStorage.setItem('odin.audio','off')"});
  for(const r of rooms) {
    try {await run(r);}
    catch(error) {console.error(r.hero,r.node,await kitchen());throw error;}
  }
} finally {await b.close();}
