import {selectSlot} from "./playtest_ring.mjs";
// Exercise the same control edges as a player. The step labels are observations,
// never commands to change the lesson or award a kill.
export async function practice(b,log=()=>{},until=null) {
  const ev=b.ev;
  const run=async until=>{
    const t=__test;
    const route=t.route(), seen=[],clips=new Set();
    let steps=0,state=t.advance(0,false),loadTime=0,trace="";
    const down=(key,on)=>t.setKey(key,on);
    const reset=()=>{
      for (const key of ["ArrowDown","ArrowUp","ArrowRight","ArrowLeft","Space","KeyL","KeyK","KeyJ","KeyR"]) down(key,false);
    };
    const press=(n,...keys)=>{
      reset();
      for (const k of keys) down(k,true);
      for (let i=0;i<n;i++) {
        state=t.advance(1,false);steps++;
        clips.add(t.motion().name);
        if (!t.wave()?.drill || t.lesson()?.manual) break;
      }
      reset();
    };
    const nearest=()=>state.enemies.filter(e=>e.hp>0)
      .sort((a,b)=>Math.abs(a.x-state.x)-Math.abs(b.x-state.x))[0];
    const fail=()=>{throw Error("training "+JSON.stringify({step:t.lesson(),state,motion:t.motion().name,seen,clips:[...clips]}));};
    function fight(forceCharge=false) {
      const foe=nearest();
      if (!foe) return press(12);
      const dx=foe.x-state.x;
      const dir=dx>0?"ArrowRight":"ArrowLeft";
      // A grounded fighter now stops at the combined body radii.
      const gap=Math.abs(dx)-Math.max(50,foe.contact||0);
      if (gap>13) return press(Math.min(30,Math.max(1,Math.floor(gap/11))),dir);
      if (state.facing*dx<0) press(3,dir);
      if (forceCharge) {press(71,"ArrowDown","KeyJ");press(42);}
      else {press(25,"KeyJ");press(6);}
    }
    while (t.wave()?.drill) {
      if (steps>45000 || loadTime>2400) fail();
      const view=t.lesson();
      if (trace!==view.waiting) {
        trace=view.waiting;seen.push([trace,steps,...(route.name==="oswald"?[state.state,state.hp,t.rage().value]:[])]);
      }
      if (until && view.waiting===until) break;
      if (view.pending) {
        await new Promise(resolve=>setTimeout(resolve,8));
        loadTime++;state=t.advance(0,false);continue;
      }
      if (view.manual) {
        if (view.age>=68) {
          for (const type of ["keydown","keyup"])
            document.body.dispatchEvent(new KeyboardEvent(type,{code:"Enter",key:"Enter",bubbles:true}));
        }
        state=t.advance(10,false);steps+=10;continue;
      }
      if (t.fx().ko || state.state==="HURT") {press(12);continue;}
      if (["332:action","333:action","low-shot"].includes(trace) &&
          (!state.grounded || !["IDLE","WALK","RUN"].includes(state.state))) {press(8);continue;}
      if (trace==="324:action") press(125,"KeyJ");
      else if (trace==="326:action" && view.id===326) {press(4,"ArrowDown","KeyJ");press(42);}
      else if (trace==="327:action") press(42,"KeyK");
      else if (trace==="328:action") {press(6,"KeyL");press(36);}
      else if (trace==="329:action") {press(80,"ArrowDown","KeyJ");press(52);}
      else if (trace==="330:action") {press(24,state.x<2000?"ArrowRight":"ArrowLeft","KeyJ");press(44);}
      else if (trace==="331:action") {press(10,"ArrowUp","KeyJ");press(64);}
      else if (trace==="332:action") {press(10,"Space");press(8,"ArrowDown","KeyJ");press(45);}
      // Glide persists after release. A new Space press cancels it.
      else if (trace==="333:action") {press(24,"Space");press(10,"KeyJ");press(80);}
      else if (trace.includes(":clear") || trace==="334:clear") fight();
      else if (trace==="first-shot" || trace==="second-shot") fight(true);
      else if (trace==="low-shot") {press(80,"ArrowDown","KeyJ");press(38);}
      else if (trace==="charged-shot") {press(3,"KeyJ");press(12);}
      else if (trace==="rage-299") {press(1,"KeyR");press(14);}
      else if (trace.startsWith("rage-")) fight();
      else press(12);
    }
    reset();
    return {steps,seen,clips:[...clips],hero:route.name};
  };
  const result=await ev("("+run+")("+JSON.stringify(until)+")");
  log("practice",result);
  return result;
}

export async function harvest(b,log=()=>{},visit) {
  const {ev,send,wait}=b;
  const tap=async code=>{
    for (const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,code,key:code});
  };
  const advance=async(n,key)=>ev(`(()=>{
    const t=__test,k=${JSON.stringify(key??null)};
    if (k) t.setKey(k,true);
    try {return t.advance(${n},false);} finally {if(k)t.setKey(k,false);}
  })()`);
  const walk=x=>ev(`(()=>{
    const t=__test;let s=t.advance(0,false);
    for (let i=0;i<350 && Math.abs(s.x-${x})>5;i++) {
      const key=s.x<${x}?"ArrowRight":"ArrowLeft";
      t.setKey(key,true);s=t.advance(1,false);t.setKey(key,false);
    }
    return t.advance(16,false).x;
  })()`);
  const use=async slot=>{
    const name=await ev('fetch("../data/web/loot/manifest.json").then(r=>r.json()).then(m=>m.items['+slot+'].name)');
    await tap("KeyI");await wait('document.querySelector("#itemRing[data-ring=ready]")');
    const title=await selectSlot(ev,tap,slot);
    if (title!==name) throw Error("expected "+name+", found "+title);
    await tap("KeyF");
    await wait('!document.querySelector("#itemRing")');
  };
  const seen=[];
  for (let count=0;count<360;count++) {
    const {s,bag}=await ev(`(()=>{const t=__test,b=t.inventory();return {s:t.lesson(),bag:{items:b.carried,
      lights:b.floating,stored:b.powers.phozons,plants:Object.values(b.gardens).flat()}}})()`);
    if (!s.locked) return seen;
    const task=s.waiting;
    if (seen.at(-1)!==task) {
      seen.push(task);
      log(task,JSON.stringify(bag));
    }
    if (visit && await visit(s,bag)) continue;
    if (s.manual) {
      if(s.age>=68) await tap("Enter");
      await advance(18);
    } else if (task==="seed:absorb") await advance(65,"KeyV");
    else if (task==="seed:plant") {await use(1);await advance(90);}
    else if (task==="seed:grow") {
      await advance(90,"KeyB");await advance(245);
    } else if (task==="fruit:harvest") {
      const at=bag.plants.find(p=>p.phase==="fruit");
      if (!at) {await advance(26);continue;}
      const offset=count%2===0?145:20;
      await walk(at.x-offset);await advance(2,"ArrowRight");await advance(2);
      await advance(21,"KeyJ");await advance(74);
    } else if (task==="fruit:pickup") {
      const p=bag.plants.find(p=>p.drop?.id===8);
      if (!p) {await advance(10);continue;}
      await walk(p.x);await advance(5,"ArrowDown");
    } else if (task==="fruit:eat") {await use(8);await advance(200);}
    else await advance(38);
  }
  throw Error("stuck planting "+JSON.stringify(seen)+" "+JSON.stringify(await ev("[__test.lesson(),__test.inventory().gardens]")));
}
