// Both the campaign tour and the targeted resident checks enter the switch
// from outside. A passive conversation deliberately has no action button.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {readJsonDisk} from "./lib/disk-json.mjs";

export const {switches}=readJsonDisk(new URL("../data/web/npcs/manifest.json",import.meta.url));

export async function approachSwitch(b,event) {
  const {id,x}=event, spec=switches[id];
  const result=await b.ev(`(()=>{
    const id=${JSON.stringify(id)},x=${x},t=__test;
    const button=()=>[...document.querySelectorAll("#actions button")].find(b=>b.dataset.id===id);
    let r=t.advance(1,false);
    const move=(direction,done)=>{
      const key=direction>0?"ArrowRight":"ArrowLeft";
      t.setKey(key,true);
      try {
        for (let n=0;n<2400;n++) {
          r=t.advance(1,false);
          if (done()) return;
        }
        throw Error(id+" approach stuck at "+r.x+" for "+x);
      } finally {t.setKey(key,false);}
    };
    if (Math.abs(r.x-x)<210) {
      const {x1,x2}=t.bounds();
      move(x-x1>x2-x?-1:1,()=>Math.abs(r.x-x)>=216);
      r=t.advance(20,false);
    }
    const direction=Math.sign(x-r.x);
    let early=false, outside=false;
    move(direction,()=>{
      if (Math.abs(r.x-x)<180) return true;
      outside=true;
      if (button() || t.ambient()?.id===id) early=true;
    });
    t.advance(0);
    return {outside,early,distance:Math.abs(r.x-x),facing:r.facing===direction,
      button:!!button(),marker:t.route().actions.some(m=>m.id===id),
      passive:t.ambient()?.id===id};
  })()`);
  assert.ok(result.distance>=169 && result.distance<180,id+" threshold "+JSON.stringify(result));
  assert.deepEqual(result,{outside:true,early:false,distance:result.distance,facing:true,
    button:!spec.auto,marker:!spec.auto,passive:spec.auto},id);
  assert.equal(await b.ev("__test.story()"),null,id);
}

export async function hearAll(b,event,table) {
  const {id,lines}=event, {frames}=switches[id];
  const first=await b.ev("__test.ambient()");
  assert.deepEqual([first?.id,first?.table,first?.count,first?.index],[id,table,lines.length,0],id);
  const pages=await b.ev(`(()=>{
    const t=__test,pages=[];
    for (const frame of ${JSON.stringify(lines.map(l=>l.frame))}) {
      const current=t.ambient();
      if (!current) break;
      if (frame>current.frame) t.advance(frame-current.frame,false);
      const line=t.ambient();
      if (line?.id!==${JSON.stringify(id)} || !line.text || document.getElementById("overheard")?.hidden!==false) break;
      pages.push(line.index);
    }
    t.advance(${frames}-(t.ambient()?.frame||0)+30,false);
    return pages;
  })()`);
  assert.deepEqual(pages,lines.map((_,i)=>i),id);
  assert.ok(await b.ev("!__test.story() && !__test.ambient() && document.getElementById('overheard').hidden"),id);
  return pages.length;
}
