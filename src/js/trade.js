// RE shop rules. See docs/86–87. Every cart is re-quoted on confirmation.
// Prices are computed per piece and rounded before multiplication.
import {dedicated,packedSize} from "./loot.js";

const amount=n=>Number.isSafeInteger(n) && n>0;
const remove=(stock,key,n)=>{
  stock[key]-=n;
  if (!stock[key]) delete stock[key];
};
export const displayItem=it=>it.name+((it.grades || it.id===244)?"　Lv."+(it.grade+1):"");

export function goods(bag,store,discount=0,extra=false) {
  const prices=bag.source.prices;
  const rows=[];
  for (const [line,r] of store.stock.entries()) {
    if (r.flag!==-1 && bag.shopFlags[r.flag]) continue;
    if (r.requiresOwned && !bag.obtained[r.id]) continue;
    const slot=String(r.id)+(r.grade>1?"@"+(r.grade-1):"");
    const item=bag.item(slot);
    if (!item) throw Error("Missing ItemList entry "+slot);
    if (item.archiveId!=null && bag.archive[item.archiveId] ||
        item.id===615 && bag.maps[store.chapter]) continue;
    const {direct,buy}=prices.byItem[r.id];
    const base=(extra?r.buyExtra:r.buy)||buy+prices.buyBonus[r.grade-1];
    const price=Math.trunc(Math.fround(base*Math.fround(1-discount/100)));
    rows.push({key:String(line),item,price,direct,flag:r.flag,limit:r.flag<0?prices.lineLimit:1});
  }
  return rows;
}

export function heldItems(bag,box=null) {
  return Object.entries(box||bag.carried).flatMap(([key,n])=>{
    const item=bag.item(key);
    if (!item || item.kind==="key" || item.kind==="coin") return [];
    const limit=n-(box?0:bag.equipped.filter(k=>k===key).length);
    if (!limit) return [];
    const p=bag.source.prices;
    const price=Math.trunc(p.byItem[item.id].sell+(p.cumulative[item.grade]+item.points)/p.sellDivisor);
    return [{item,key,limit,price}];
  });
}

// Draft only the mutable fields. Existing ground drops and animations keep
// their object identity. Failed writes cannot leave a half-paid transaction.
function atomic(bag,write,change) {
  const prev={};
  for (const k of ["money","carried","obtained","archive","maps","shopFlags","box","purchases","pending","coins","bags","keyRing","prisms"]) {
    prev[k]=bag[k];
    if (k==="pending") bag[k]=bag[k].map(d=>({...d}));
    else if (Array.isArray(bag[k])) bag[k]=bag[k].slice();
    else if (k!=="money") bag[k]={...bag[k]};
  }
  let stored=false;
  try {
    change();
    stored=write()===true;
    return stored;
  } finally {
    if (!stored) Object.assign(bag,prev);
  }
}

export function canTransfer(bag,item,toBox,box=bag.box) {
  if (!item || item.kind==="key" || item.kind==="coin") return false;
  if (!toBox) return box[item.slot]>0 && bag.space(item)>0;
  if (!(bag.carried[item.slot]>bag.equipped.filter(k=>k===item.slot).length)) return false;
  const cfg=bag.source.prices.box;
  return dedicated(item.id)?(box[item.slot]||0)<cfg.limit:packedSize(box)<cfg.base;
}

// An optional foreign box is enabled only once book six is unlocked.
// The caller owns persistence of both save records.
export function transfer(bag,key,toBox,write,foreign=null) {
  const item=bag.item(key),box=foreign||bag.box;
  if (!canTransfer(bag,item,toBox,box)) return false;
  const draft={...box};
  const ok=atomic(bag,()=>write(foreign?draft:null),()=>{
    if (toBox) {
      remove(bag.carried,key,1);
      draft[key]=(draft[key]||0)+1;
      bag.claim();
    } else {
      remove(draft,key,1);
      bag.carried[key]=(bag.carried[key]||0)+1;
      if (item.kind==="equipment") bag.obtained[item.id]=1;
    }
    if (!foreign) bag.box=draft;
  });
  if (ok && foreign) {
    if (!draft[key]) delete foreign[key];
    else foreign[key]=draft[key];
  }
  return ok;
}

export function quote(ctx,mode,cart) {
  const {bag,store,discount}=ctx,prices=bag.source.prices,buying=mode==="buy";
  if (!buying && mode!=="sell" && mode!=="sellBox" || mode==="sellBox" && !ctx.hasBox) return {error:143};
  const rows=buying?goods(bag,store,discount):heldItems(bag,mode==="sellBox"?bag.box:null);
  const lines=[];
  let total=0,count=0;
  for (const [key,n] of cart) {
    const row=rows.find(r=>r.key===key);
    if (!row || !amount(n) || n>row.limit) return {error:143};
    total+=n*row.price;
    count+=n;
    lines.push({...row,n});
  }
  if (!count || !Number.isSafeInteger(total) || total<0) return {error:143};
  if (buying) {
    if (bag.money<total) return {error:139};
    if (ctx.ground()+count>prices.groundLimit) return {error:140};
  } else if (count>prices.sellLimit) return {error:143};
  return {total,lines};
}

export function trade(ctx,mode,cart,expected) {
  const q=quote(ctx,mode,cart);
  if (q.error || expected!==q.total) return {error:q.error||143};
  const {bag,store,oeb,save}=ctx,prices=bag.source.prices;
  const drops=[];
  const paid=atomic(bag,save,()=>{
    if (mode!=="buy") {
      for (const r of q.lines) remove(mode==="sellBox"?bag.box:bag.carried,r.key,r.n);
      bag.money=Math.max(bag.money,Math.min(prices.maxGold,bag.money+q.total));
      if (mode==="sell") bag.claim();
      return;
    }
    bag.money-=q.total;
    for (const {item,n,direct,flag} of q.lines) {
      if (flag>=0) bag.shopFlags[flag]=1;
      if (direct) {
        if (!bag.collect(item,n)) throw Error("Direct purchase has no recipient: "+item.id);
        continue;
      }
      for (let i=0;i<n;i++) {
        const {x,step,choices}=prices.drop;
        const speed=x+step*Math.floor(Math.random()*choices);
        drops.push({id:item.id,count:1,grade:item.grade,where:ctx.landing(store,speed)});
      }
    }
    if (drops.length) {
      const prior=(bag.purchases[oeb]||[]).filter(d=>d.count);
      bag.purchases[oeb]=prior.concat(drops);
    }
  });
  if (paid) return {drops,total:q.total};
  return {error:"save"};
}
