// A key in a regular OEB chest, independent of the post-battle reward.
// The caller owns a frozen playtest_browser context in a room with no battle lock.
import {readFileSync} from "node:fs";
import {heightScript} from "./playtest_height.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";

const read=name=>readJsonDisk(new URL("../data/web/"+name+".json",import.meta.url));
const routes=read("scenes/route_graph").chars;
const loot=read("loot/manifest");

export async function collectKeyChest(b,id) {
  const {ev,send}=b;
  const {route,bag,wave,blocked,bounds}=await ev(`({
    route:__test.route(),bag:__test.inventory(),wave:__test.wave(),bounds:__test.bounds(),
    blocked:!window.__frozen || !!(__test.story() || __test.rating()?.showing || __test.flight())
  })`);
  const room=routes[route?.name]?.scenes[route?.step];
  const error=message=>Error(`key chest ${route?.name}/${route?.step} #${id}: ${message}`);
  if (!room || room.id!==route.scene || !bag || route.switching || route.paused || blocked || wave && !wave.done && (!wave.field || wave.locked))
    throw error("expected a frozen, playable, unlocked campaign room");
  if (!Number.isInteger(id) || loot.items[id]?.kind!=="key") throw error("invalid key item");
  const specs=(loot.rooms[room.oeb]||[]).filter(row=>row.kind==="chest" && !row.locked &&
    row.drops.some(d=>d.id===id && d.count>0));
  if (specs.length!==1) throw error("expected one unlocked chest with this fixed drop");
  const [spec]=specs;
  const key=spec.saveFlag==null?room.oeb+"#"+spec.unitIndex:"flag"+spec.saveFlag;
  // The flight stage loads its chest at the authored landing platform.
  // Match the persistent source instead of the pre-scroll coordinate.
  const chest=bag.objects.find(o=>o.kind==="chest" && !o.reward && !o.locked && o.key===key);
  if (!chest) throw error("missing chest "+key);
  const stock=inv=>(id===632?inv.keyRing[room.chapter]:inv.carried[id])||0;
  const left=inv=>inv.opened[key]?.find(d=>d.id===id)?.count||0;
  const before=stock(bag);
  if (chest.opened && !left(bag)) {
    if (!before) throw error("key already collected and spent");
    return {id,key,steps:0,count:before,opened:false,already:true};
  }

  let steps=0;
  const tick=async n=>{
    steps+=n;
    return ev("__test.advance("+n+",false)");
  };
  const hold=async(code,action)=>{
    const key=code==="KeyJ"?"j":code;
    await send("Input.dispatchKeyEvent",{type:"keyDown",code,key});
    try {return await action();}
    finally {await send("Input.dispatchKeyEvent",{type:"keyUp",code,key});}
  };
  let pos=await tick(12);
  // Walk on the current surface first. Read back each tick in the page so
  // movement speed, food effects and room slopes do not change the endpoint.
  async function walk(x) {
    const sign=Math.sign(x-pos.x);
    if (Math.abs(x-pos.x)<=4) return;
    const frames=await hold(sign>0?"ArrowRight":"ArrowLeft",()=>ev(`(()=>{
      for (let i=0;i<3000;i++){
        if ((${x}-__test.advance(0,false).x)*${sign}<=4) return i;
        __test.advance(1,false);
      }
      return 3000;
    })()`));
    steps+=frames;
    pos=await tick(12);
    if (Math.abs(x-pos.x)>30) throw error("walk stopped at x="+pos.x+" heading to "+x);
  }
  if (!chest.opened) {
    // Approach from the near side, leave room for the opening swing.
    let dir=pos.x<=chest.x?1:-1;
    if (chest.x-95<bounds.x1+40) dir=-1;
    if (chest.x+95>bounds.x2-40) dir=1;
    if ((chest.x-pos.x)*dir<88) await walk(chest.x-dir*96);
    await walk(chest.x-dir*58);
    if (Math.abs(pos.y-chest.y)>80) {
      const climb=await ev(`(async()=>{
        ${heightScript}
        return approachHeight(__test,{x:${chest.x},height:${chest.y}},__test.route(),false);
      })()`);
      steps+=climb?.steps||0;
      pos=await tick(4);
      await walk(chest.x-dir*96);
      await walk(chest.x-dir*58);
    }
    if (!pos.grounded || pos.facing!==dir || Math.abs(pos.y-chest.y)>80)
      throw error("out of reach "+JSON.stringify({pos,chest}));
    await hold("KeyJ",()=>tick(6));
    pos=await tick(spec.releaseFrame+65);
    if (route.name==="mercedes" && !(await ev("__test.inventory()")).opened[key]) {
      // A projectile from the uphill side can fly over the lid. Try
      // Mercedes's own charged low shot, then approach from the other side.
      await hold("ArrowDown",()=>hold("KeyJ",()=>tick(65)));
      pos=await tick(spec.releaseFrame+65);
      if (!(await ev("__test.inventory()")).opened[key]) {
        await walk(chest.x+dir*98);
        await walk(chest.x+dir*50);
        await hold("KeyJ",()=>tick(6));
        pos=await tick(spec.releaseFrame+65);
      }
    }
  } else {
    pos=await tick(spec.releaseFrame+36);
  }
  const open=await ev("__test.inventory()");
  if (!left(open)) throw error("target did not release the key");
  // The first drop lands 44 units to the right. Walk to the chest so the
  // game's 74-unit pickup range covers either side, including clipped drops.
  await walk(chest.x);
  await hold("ArrowDown",()=>tick(8));
  const after=await ev("__test.inventory()");
  if (left(after) || stock(after)!==before+left(open))
    throw error("key not picked up "+JSON.stringify({pos,chest,drops:after.opened[key]}));
  return {id,key,steps,count:stock(after),opened:!chest.opened,already:false};
}
