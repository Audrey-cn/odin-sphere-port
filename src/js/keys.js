// Search chapter portals in their actual direction. The mask represents
// opened gates and claimed one-off sources, not visited rooms. A new key can
// make the same crossroads useful again. Nothing here mutates a live save.
function available(source,room,bag) {
  if (source.kind==="reward") return bag.rewards?.[room.oeb]?0:source.count;
  if (source.kind==="shop") return bag.shopFlags?.[source.flag]?0:source.count;
  if (source.kind!=="chest") return 0; // Optional breakables have separate collection routes.
  const key=source.saveFlag==null?room.oeb+"#"+source.unitIndex:"flag"+source.saveFlag;
  if (!Object.hasOwn(bag.opened||{},key)) return source.count;
  // An opened box may still have its key lying on the floor.
  const rows=bag.opened[key];
  if (!Array.isArray(rows)) return 0;
  return Math.min(source.count,rows.reduce((n,row)=>n+(row.id===source.id?row.count:0),0));
}

export function keyRoute(route,hero,node,locks,bag={}) {
  bag??={};
  const room=route.scenes[node];
  const chapter=room && route.chapters.find(c=>c.chapter===room.chapter);
  if (!chapter || !Number.isInteger(chapter.goal)) return null;
  if (node===chapter.goal) return {path:[node],take:[]};
  const doors=locks?.doors?.[hero]||{}, sources=locks?.sources?.[hero]||{};
  const arrivals=locks?.appearOnly?.[hero]||{};
  const bits=new Map(), edges=new Map(), need={};
  function bit(tag) {
    if (!bits.has(tag)) bits.set(tag,1n<<BigInt(bits.size));
    return bits.get(tag);
  }
  const main=chapter.path||[];
  for (let i=0;i<route.scenes.length;i++) {
    const here=route.scenes[i];
    if (here.chapter!==room.chapter) continue;
    const pos=main.indexOf(i), forward=pos<0?null:main[pos+1];
    const out=[];
    for (const p of here.portals) {
      if (!Number.isInteger(p.target) || route.scenes[p.target]?.chapter!==room.chapter ||
          arrivals[i]?.includes(p.id)) continue;
      const d=doors[i]?.[p.id];
      if (d && d.target!==p.target) continue;
      let mask=0n;
      if (d && !bag.gates?.[d.flag]) {
        const tag="gate:"+d.flag;
        if (!bits.has(tag)) need[d.id]=(need[d.id]||0)+d.count;
        mask=bit(tag);
      }
      out.push({to:p.target,door:d,mask,order:p.target===forward?-1:Number(p.portalType===4)});
    }
    edges.set(i,out.sort((a,b)=>a.order-b.order));
  }
  // Ignore stock and sources unrelated to closed gates in this chapter.
  // Shared shop flags must not become a second purchase at another vendor.
  const stock={}, offers=new Map();
  for (const id in need) stock[id]=bag.carried?.[id]||0;
  let shops=false;
  for (const [i] of edges) {
    const here=route.scenes[i];
    for (const src of sources[i]||[]) {
      if (!(stock[src.id]<need[src.id])) continue;
      const {id,kind}=src,count=available(src,here,bag);
      if (!(count>0)) continue;
      const shop=kind==="shop";
      const price=shop?src.buy:0;
      if (shop && !(price>=0 && price<=bag.money)) continue;
      shops||=shop;
      const tag=shop?"shop:"+src.flag:kind==="reward"?"reward:"+i+":"+src.slot:
        "chest:"+(src.saveFlag??here.oeb+"#"+src.unitIndex)+":"+id;
      if (!offers.has(i)) offers.set(i,[]);
      offers.get(i).push({id,count,kind,price,mask:bit(tag)});
    }
  }

  function search(allowShop,stayOnPath=false) {
    const queue=[{path:[node],take:[],mask:0n,held:stock,money:bag.money||0}];
    const seen=new Set();
    for (const state of queue) {
      const i=state.path.at(-1);
      if (i===chapter.goal) return {path:state.path,take:state.take};
      // The first-clear grant occurs before any exit can be taken. Search
      // the no-pick choice first so optional, unused keys don't become tasks.
      const choices=[state];
      for (const src of offers.get(i)||[]) {
        const {id,count,kind,price,mask}=src;
        if (!allowShop && kind==="shop") continue;
        for (const s of choices.slice()) {
          if ((s.mask&mask) || s.money<price || s.held[id]>=need[id]) continue;
          choices.push({...s,mask:s.mask|mask,money:s.money-price,
            held:{...s.held,[id]:s.held[id]+count},take:[...s.take,{node:i,id,kind}]});
        }
      }
      for (const s of choices) {
        const key=i+":"+s.mask;
        if (seen.has(key)) continue;
        seen.add(key);
        for (const {to,door,mask,order} of edges.get(i)) {
          if (stayOnPath && order!==-1) continue;
          let held=s.held;
          if (mask && !(s.mask&mask)) {
            if (held[door.id]<door.count) continue;
            held={...held,[door.id]:held[door.id]-door.count};
          }
          queue.push({...s,path:[...s.path,to],mask:s.mask|mask,held});
        }
      }
    }
    return null;
  }
  // A key awarded in the current room may fund a preferred doorway even
  // when an equally short unlocked bypass would enter the BFS queue first.
  if (main.includes(node)) {
    const straight=search(false,true);
    if (straight) return straight;
  }
  return search(false) || (shops?search(true):null);
}
