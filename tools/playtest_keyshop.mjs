// branch_paths.py shop task. Operates on the caller's frozen campaign tab.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {readJsonDisk} from "./lib/disk-json.mjs";

const read=name=>readJsonDisk(new URL("../data/web/"+name+".json",import.meta.url));
const shops=read("shops/stock");
const sellers=Object.values(shops.rooms).flat();

// Use the merchant's actual quotes. Prefer the fewest consumables, then
// the smallest excess. Never sell equipment, quest items or stored goods.
function offer(rows,bag,short) {
  const items=Object.assign(read("loot/manifest").items,read("mix/manifest").itemOverrides,
    read("cooking/manifest").itemOverrides);
  const stacks=new Set(["seed","mandragora"]);
  const eligible=new Set([...stacks,"ingredient","food","material","potion"]);
  const limit=read("shops/prices").sellLimit;
  const plans=new Map([[0,[]]]);
  for (const [id,price] of rows) {
    const item=items[id];
    if (!price || !eligible.has(item?.kind) || item.skillId!=null || item.archiveId!=null) continue;
    // The shop ring exposes IDs only. Skip ambiguous grades instead of
    // selecting a different bottle with the same label.
    const slots=Object.keys(bag.carried).filter(k=>Number(k.split("@")[0])===id);
    if (slots.length!==1) continue;
    const slot=slots[0];
    for (let n=0;n<Math.min(limit,bag.carried[slot]);n++) {
      for (const [total,plan] of [...plans]) {
        if (total>=short || plan.length===limit) continue;
        const value=total+price;
        if ((plans.get(value)?.length??Infinity)>plan.length+1)
          plans.set(value,[...plan,{id,price,slot,stack:stacks.has(item.kind)}]);
      }
    }
  }
  return [...plans].filter(([value])=>value>=short)
    .sort(([a,x],[b,y])=>x.length-y.length || a-b)[0];
}

export async function buyKey(b,row,{sell=false}={}) {
  const {ev,send,wait}=b;
  const {merchant,node,id,flag,buy}=row;
  const seller=sellers.find(s=>s.index===merchant);
  const item=seller?.stock.find(s=>s.flag===flag && s.id===id);
  const tag="shop "+merchant+" at "+node+" key "+id;
  assert(row.kind==="shop" && id>=617 && id<=631 && row.count===1 &&
    flag>=0 && buy>0 && item?.buy===buy && seller.node===node,tag);
  const route=await ev("__test.route()");
  assert(route.name===seller.hero && route.step===node && !route.switching && !route.paused &&
    await ev("window.__frozen && !__test.shop() && !__test.story() && !__test.wave()"),tag);
  const vendor=route.actions.find(a=>a.id===seller.event);
  assert(vendor,tag+" missing dialogue");
  const box=route.actions.find(a=>a.id==="item-box");
  const dest=vendor.x+(box?.x<vendor.x?80:-80);
  const state=()=>ev("__test.inventory()");
  const before=await state();
  assert(!before.shopFlags[flag],tag+" already sold");
  let steps=0;
  const tick=n=>{steps+=n;return ev("__test.advance("+n+",false)");};
  const key=(code,type)=>send("Input.dispatchKeyEvent",{type,code,
    key:code.startsWith("Key")?code.slice(3).toLowerCase():code});
  const tap=async code=>{await key(code,"keyDown");await key(code,"keyUp");};
  const ui=()=>ev("({...document.querySelector('#shop')?.dataset})");
  async function visit() {
    let p=await tick(15);
    if (Math.abs(p.x-dest)>5) {
      const dir=Math.sign(dest-p.x), code=dir>0?"ArrowRight":"ArrowLeft";
      await key(code,"keyDown");
      try {
        steps+=await ev(`(()=>{
          for(let i=1;i<=3000;i++)
            if ((${dest}-__test.advance(1,false).x)*${dir}<=5) return i;
          throw Error("vendor approach timed out");
        })()`);
      } finally {await key(code,"keyUp");}
      p=await tick(18);
    }
    assert(p.grounded && Math.abs(p.x-dest)<32 && Math.abs(p.y-vendor.height)<=100,
      tag+" unreachable "+JSON.stringify({p,vendor}));
    assert.equal(await ev("document.querySelector('#actions [aria-pressed=true]')?.dataset.id"),seller.event,tag);
    await tap("KeyF");
    const dialogue=await wait("__test.story()",10000);
    for(let i=0;i<dialogue.count;i++) {
      assert.equal(await ev("__test.story()?.index"),i,tag);
      await tap("KeyF");
    }
    await wait("document.querySelector('#shop')?.dataset.mode==='main'",10000);
    assert.equal((await ui()).store,String(merchant),tag);
    await tick(30);
    await tap("KeyF");
    assert.equal((await ui()).mode,"buy",tag);
    return ev("__test.shop()");
  }
  const {rows,discount}=await visit();
  const index=rows.findIndex(([n])=>n===id);
  assert(index>=0,tag+" missing from stock");
  const price=Math.trunc(Math.fround(buy*Math.fround(1-discount/100)));
  assert.equal(rows[index][1],price,tag);
  const short=price-before.money;
  let proceeds=0,sold=[];
  if (short>0) {
    assert(sell===true,tag+" short "+short+" G");
    await tap("Escape");await tap("ArrowDown");await tap("KeyF");
    assert.equal((await ui()).mode,"sell",tag);
    const sale=offer(await ev("__test.shop().rows"),before,short);
    assert(sale,tag+" short "+short+" G, insufficient saleable consumables");
    [proceeds,sold]=sale;
    await tap("KeyC");
    const remaining=sold.slice(), seen=new Set();
    let total=0;
    while (remaining.length) {
      const {display,selected,item}=await ui();
      assert(display==="ring" && !seen.has(selected),tag+" missing sale slot "+JSON.stringify(remaining));
      seen.add(selected);
      let i;
      while ((i=remaining.findIndex(r=>r.id===Number(item)))>=0) {
        const [unit]=remaining.splice(i,1);
        await tap("KeyJ");
        total+=unit.price;
        assert.equal(Number((await ui()).total),total,tag+" unexpected sale quote");
        if (!unit.stack) break;
      }
      if (remaining.length) await tap("ArrowRight");
    }
    await tap("KeyF");
    const confirm=await ui();
    assert(confirm.mode==="confirm" && Number(confirm.total)===proceeds,tag+" review sale");
    await tap("KeyF");
    const paid=await state();
    assert.equal(paid.money,before.money+proceeds,tag+" sale proceeds");
    assert.deepEqual(paid.equipped,before.equipped,tag);
    assert.deepEqual(paid.box,before.box,tag);
    assert.equal((await ui()).mode,"main",tag);
    await tap("ArrowUp");await tap("KeyF");
    assert.equal((await ui()).mode,"buy",tag);
    assert.deepEqual(await ev("__test.shop().rows"),rows,tag);
  }
  for(let n=0;n<index;n++) await tap("ArrowDown");
  assert.equal((await ui()).item,String(id),tag);
  await tap("KeyF");
  const prompt=await ui();
  assert(prompt.mode==="confirm" && Number(prompt.total)===price,tag+" "+JSON.stringify(prompt));
  await tap("KeyF");
  assert.equal((await ui()).mode,"closing",tag);
  await tick(100);
  assert(await ev("!__test.shop() && !document.body.classList.contains('shopping')"),tag);
  // The three merchant keys are direct purchases. No toss or down-to-pick
  // is expected, even with a full equipment bag. Verify the persisted copy.
  const after=await state();
  const count=(before.carried[id]||0)+1;
  const saved=await ev("JSON.parse(localStorage.getItem('odin.room.1."+seller.hero+"')).inventory");
  for (const inv of [after,saved]) {
    assert.equal(inv.money,before.money+proceeds-price,tag);
    assert.equal(inv.shopFlags[flag],1,tag);
    assert.equal(inv.carried[id],count,tag);
    assert.deepEqual(inv.purchases,before.purchases,tag);
  }
  assert(!await ev("__test.groundItems().some(d=>d.id==="+id+")"),tag+" duplicate ground key");
  assert(!(await visit()).rows.some(([n])=>n===id),tag+" still offered after purchase");
  await tap("Escape");await tap("Escape");await tick(18);
  assert(await ev("!__test.shop() && !__test.story() && !__test.route().paused && !document.querySelector('#shop')"),tag);
  return {id,merchant,flag,count,price,money:after.money,steps,sold,proceeds};
}
