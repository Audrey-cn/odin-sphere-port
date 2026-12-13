#!/usr/bin/env node
// Exercise the shipped inventory and trade modules against local campaign data.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {terrain} from "../src/js/campaign.js";
import {Inventory} from "../src/js/loot.js";
import {goods,heldItems,quote,trade,transfer} from "../src/js/trade.js";
import {readJsonDisk} from "./lib/disk-json.mjs";

const read=name=>readJsonDisk(new URL("../data/web/"+name+".json",import.meta.url));
const loot=read("loot/manifest"),stock=read("shops/stock"),prices=read("shops/prices");
Object.assign(loot,{prices,mix:read("mix/manifest"),cooking:read("cooking/manifest")});
Object.assign(loot.items,loot.mix.itemOverrides,loot.cooking.itemOverrides);
const groups=Object.entries(stock.rooms);
const sellers=groups.flatMap(([oeb,list])=>list.map(store=>({store,oeb}))).sort((a,b)=>a.store.index-b.store.index);
const equal=assert.deepEqual,yes=()=>true,no=()=>false;
const bagOf=save=>new Inventory(loot,save);
const snapshot=bag=>JSON.parse(JSON.stringify(bag.snapshot()));
const reload=bag=>bagOf(snapshot(bag));
const order=(key,n=1)=>new Map([[key,n]]);
function at(index,bag) {
  const {store,oeb}=sellers[index];
  bag.beginRound(store.chapter);
  return {store,oeb,bag,hasBox:!!stock.boxes[oeb],ground:()=>0,landing:(s,v)=>[s.x+v,-s.y],save:yes};
}
function reject(ctx,mode,cart,total,error) {
  const before=snapshot(ctx.bag);
  equal(trade(ctx,mode,cart,total),{error});
  equal(snapshot(ctx.bag),before);
}

equal(groups.length,106);
equal(Object.keys(stock.boxes).length,104);
equal(groups.filter(([,list])=>list.length>1).map(([,list])=>list.map(s=>s.index)),[[27,28],[31,32],[41,42],[54,55],[85,86,87]]);
equal(sellers.map(s=>s.store.index),Array.from({length:112},(_,i)=>i));
equal(prices.discountAbility,[124,140,156,172,188]);

// Keep the OEB position, the talk marker and the floor projection together.
// ground() picks the lower envelope. support() also tests raised platforms.
function checkPositions() {
  const routes=read("scenes/route_graph").chars;
  const stages=new Map(read("scenes/stage_manifest").scenes.map(s=>[s.id,s]));
  const motion=read("scenes/stage_motion").scenes;
  const events=read("text/story_events").chapters,rigs=read("npcs/manifest").byEvent;
  const raised=[];
  let merchants=0,boxes=0;
  for (const [oeb,stores] of groups) {
    const {hero,node}=stores[0],room=routes[hero].scenes[node];
    equal(room.oeb,oeb);
    const m=motion[room.id.toLowerCase()];
    const t=terrain(m,stages.get(room.id).bounds,room.portals);
    const scene=events[oeb.split("/")[1]][room.chapter][room.stage];
    equal(scene.id,room.id,oeb);
    const box=stock.boxes[oeb];
    for (const spec of box?[...stores,box]:stores) {
      const tag=oeb+"#"+spec.unit,u=room.units[spec.unit];
      const {x,y}=spec;
      equal([spec.hero,spec.node,spec.chapter],[hero,node,room.chapter],tag);
      equal([u.npc,u.fixed,u.classId,u.variant,u.x,u.y],
        [true,true,spec.classId,spec.variant,x,y],tag);
      if (spec===box) {
        equal(u.classId,34,tag);
        boxes++;
      } else {
        const matches=scene.events.filter(e=>e.id===spec.event && e.trigger===spec.trigger);
        equal(matches.length,1,tag);
        equal(rigs[spec.event],spec.rig,tag);
        assert(Math.abs(matches[0].x-x)<.01,tag+" talk marker");
        merchants++;
      }
      assert(x>=t.bounds.x1+40 && x<=t.bounds.x2-40,tag+" player bounds");
      const h=t.support(x,-y),ground=t.ground(x);
      // A nearest endpoint outside the actor's span is not a standing surface.
      assert(m.floors.some(([a,b,c,d],i)=>
        (m.floorTypes[i]&3)<2 && c-a>=1 && Math.abs(b-d)<=1.5*(c-a) &&
        a<=x && x<=c && Math.abs(h+b+(x-a)*(d-b)/(c-a))<.001),tag+" floor");
      assert(Number.isFinite(ground) && h>=ground,tag+" height");
      if (h-ground>.001)
        raised.push([hero,node,room.id,spec.index??"box",x,+h.toFixed(3),+ground.toFixed(3)]);
    }
  }
  equal([merchants,boxes],[112,104]);
  equal(raised,[
    ["oswald",103,"Area52_b_08",80,535.265,1026.147,-28.933],
    ["oswald",103,"Area52_b_08","box",378.194,1056,15.945],
    ["velvet",109,"Area52_b_19",101,605.468,464.187,.15],
    ["velvet",109,"Area52_b_19","box",429.841,508.8,56],
  ]);
  console.log("PASS shop positions",{merchants,boxes,raised:raised.length});
}
checkPositions();

const grades=[0,0,0,0,0],flags=new Map(),ids=new Set(),keys=new Set();
let gated=0,overrides=0,direct=0;
for (const {store} of sellers) {
  const {index,stock:lines}=store,bag=bagOf();
  equal(goods(bag,store).map(r=>+r.key),lines.flatMap((r,k)=>r.requiresOwned?[]:[k]));
  for (const r of lines) if (r.requiresOwned) {
    gated++;
    equal(bag.pickup({id:r.id,count:1}),1);
    assert(transfer(bag,String(r.id),true,yes));
  }
  const rows=goods(bag,store),charm=goods(bag,store,20),second=goods(bag,store,0,true);
  equal(rows.length,lines.length);
  for (const [k,r] of lines.entries()) {
    const {id,flag}=r,{item,key,limit,price}=rows[k],g=r.grade-1,p=prices.byItem[id];
    ids.add(id);grades[g]++;if (r.buy) overrides++;
    assert(item.name && item.icon && item.dir && item.idle && price>0);
    equal([+key,item.id,item.grade,limit],[k,id,g,flag<0?9:1]);
    const base=p.buy+Math.floor(prices.grades.slice(0,g+1).reduce((a,b)=>a+b)/10);
    equal([price,charm[k].price,second[k].price],[r.buy||base,Math.floor(price*4/5),r.buyExtra||base]);
    if (flag>=0) {
      flags.set(flag,(flags.get(flag)||0)+1);
      assert(!goods(bagOf({shopFlags:{[flag]:1},obtained:bag.obtained}),store).some(v=>v.key===key));
    }
    // One real purchase per authored row. A full bag still accepts direct grants.
    const ctx=at(index,bagOf({money:price,obtained:bag.obtained,carried:p.direct?{8:32}:{}}));
    const result=trade(ctx,"buy",order(key),price);
    equal([result.total,ctx.bag.money],[price,0],index+"/"+key);
    const saved=reload(ctx.bag);
    if (p.direct) {
      direct++;
      equal([result.drops,saved.size,saved.shopFlags[flag]],[[],32,1]);
      if (id===615 || item.kind==="recipe") {
        equal(id===615?saved.maps[store.chapter]:saved.archive[item.archiveId],1);
        const unlocked=bagOf({maps:saved.maps,archive:saved.archive});
        assert(!goods(unlocked,store).some(r=>r.key===key));
      } else {
        keys.add(id);
        equal(saved.carried[id],1);
        assert(!heldItems(saved).some(v=>v.item.id===id));
        assert(!transfer(saved,String(id),true,yes));
      }
      assert(quote({...ctx,bag:saved},"buy",order(key)).error);
    } else {
      const drops=saved.purchases[ctx.oeb];
      equal(drops,result.drops);
      equal([drops.length,drops[0].id,drops[0].grade],[1,id,g]);
      equal(saved.pickup(drops[0]),1);
      const [sale]=heldItems(saved);
      equal([sale.key,sale.price],[item.slot,p.sell+Math.floor(prices.cumulative[g]/40)]);
      equal(reload(saved).purchases,{});
    }
  }
}
equal(grades,[1124,93,102,18,1]);
equal([ids.size,gated,overrides,direct,flags.size],[128,132,104,109,55]);
equal([...flags.values()].filter(n=>n===2).length,54);
equal([...keys].sort(),[617,625,629]);

// Vendors in one room append to a shared pile, even after a reload between visits.
for (const [oeb,list] of groups.filter(([,list])=>list.length>1)) {
  let bag=bagOf({money:10000});
  const pile=[];
  for (const store of list) {
    const ctx=at(store.index,bag),row=goods(bag,store).at(-1);
    pile.push(...trade(ctx,"buy",order(row.key),row.price).drops);
    bag=reload(bag);
    equal(bag.purchases[oeb],pile);
  }
  equal(pile.length,list.length);
}

// Shared chapter flags, per-unit rounding, stale quotes, ground and save failures.
const c=at(1,bagOf({money:100})),cart=new Map([["0",1],["1",3]]);
reject(at(1,bagOf({money:16})),"buy",cart,17,139);
reject({...c,ground:()=>30},"buy",order("1",3),12,140);
reject(c,"buy",order("1",10),40,143);
reject(c,"buy",order("0",2),10,143);
reject({...c,discount:20},"buy",cart,17,143);
reject({...c,save:no},"buy",cart,17,"save");
const result=trade({...c,discount:20},"buy",cart,13);
equal([result.total,result.drops.length,c.bag.money],[13,3,87]);
const next=at(2,reload(c.bag));
assert(!goods(next.bag,next.store).some(r=>r.flag===110));
equal(next.bag.purchases[c.oeb],result.drops);
equal(next.bag.purchases[next.oeb],undefined);
equal(trade({...next,ground:()=>23},"buy",order("1",9),45).drops.length,9);

// Three equipped copies cannot be sold or stored. Reserve slots ignore regular capacity.
const sale=at(1,bagOf({carried:{262:4,8:15,9:13},equipped:["262","262","262"]}));
equal(heldItems(sale.bag).find(r=>r.key==="262").limit,1);
assert(transfer(sale.bag,"262",true,yes));
assert(!transfer(sale.bag,"262",true,yes));
reject(sale,"sell",order("262"),7,143);
const twenty=new Map([["8",15],["9",5]]),total=30+prices.byItem[9].sell*5;
reject(sale,"sell",new Map([["8",15],["9",6]]),total,143);
reject({...sale,save:no},"sell",twenty,total,"save");
equal(trade(sale,"sell",twenty,total).total,total);
equal(sale.bag.carried,{262:3,9:8});
reject({...sale,hasBox:false},"sellBox",order("262"),7,143);
equal(trade(sale,"sellBox",order("262"),7).total,7);
equal([sale.bag.money,sale.bag.box],[total+7,{}]);

const home=at(1,bagOf({carried:{8:32},box:{9:127},pending:[{id:11,count:1}]})),bag=home.bag;
const before=snapshot(bag);
assert(!transfer(bag,"8",true,no));
equal(snapshot(bag),before);
assert(transfer(bag,"8",true,yes));
equal([bag.size,bag.carried[11],bag.pending.length],[32,1,0]);
assert(!transfer(bag,"8",true,yes));
assert(!transfer(bag,"9",false,yes));
for (const id of [...prices.grid.seeds,...prices.grid.mandragoras]) {
  equal(bag.pickup({id,count:10}),9);
  const stack=bagOf({carried:{[id]:2},box:{8:128,[id]:98}});
  assert(transfer(stack,String(id),true,yes));
  assert(!transfer(stack,String(id),true,yes));
  equal(stack.box[id],99);
}
equal(bag.size,32);
const away=at(3,reload(bag));
assert(home.hasBox && away.hasBox && away.oeb!==home.oeb && away.bag.round!==bag.round);
away.bag.eat("8");
assert(transfer(away.bag,"9",false,yes));
equal([away.bag.carried[9],away.bag.box[9]],[1,126]);
const foreign={8:1};
assert(!transfer(away.bag,"9",true,no,foreign));
equal(foreign,{8:1});
assert(transfer(away.bag,"9",true,draft=>draft[9]===1,foreign));
equal([foreign,away.bag.box[9]],[{8:1,9:1},126]);
const leveled=at(1,bagOf({carried:{"382@1+10":1}}));
equal(trade(leveled,"sell",order("382@1+10"),9).total,9);

const purse=bagOf();
for (const id of [414,415,416,417,418]) equal(purse.pickup({id,count:2}),2);
equal([purse.money,reload(purse).coins,purse.size],[22,{415:2,417:2,418:2},0]);
equal(purse.pickup({id:415,count:1000}),997);
equal(purse.pickup({id:415,count:1}),0);
purse.pickup({id:416,count:100000});
equal(purse.money,999999);
console.log("PASS shops",{merchants:sellers.length,rows:grades.reduce((a,b)=>a+b),grades,gated,direct,flags:flags.size});
