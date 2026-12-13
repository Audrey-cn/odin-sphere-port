import {earnedExperience} from "./growth.js";
// Round 9 is a separate ORB. Keep the chapter's node, entry and return
// path intact. Its local scene numbers must never enter the campaign sets.
export function canVisit(route,hero,chapter) {
  return route?.unlock[hero]?.includes(chapter)===true;
}
export function townScene(route,hero,base,side,origin) {
  if (!route || !side || !Number.isInteger(side.node)) return;
  const gate=route.gates[hero].find(g=>g.node===origin && g.portal===side.gate);
  if (side.gate?!gate:!canVisit(route,hero,parseInt(base.chapter))) return;
  const node=route.scenes[side.node];
  if (!node || !node.portals.some(p=>p.id===side.arrival)) return;
  return {...node,chapter:base.chapter,units:node.units||[],spawns:[],village:true};
}
export function townDoors(room,route) {
  return room.portals.map(p=>({...p,town:true,world:room.home && p.id===route.entrance}));
}
export function townStores(extra,oeb,chapter) {
  return (extra.rooms[oeb]||[]).flatMap(s=>{
    const index=s.progressIndices?.[chapter-1];
    const stock=extra.stock[index];
    return stock?[{...s,index,stock}]:[];
  });
}
export function restaurantMenu(data,service,chapter) {
  return data.menus[service].filter(id=>data.recipes[id].gate<=chapter);
}
// Coins are three separate counts, not denominations of Gold. Quotes are
// repeated after asset loads so a stale choice can't spend twice.
export function quoteMeal(bag,service,chapter,id) {
  const data=bag.source.dishes;
  if (!data || !restaurantMenu(data,service,chapter).includes(id)) return {error:992};
  const row=data.recipes[id];
  const recipe=bag.source.cooking.recipes[id];
  if (Object.entries(row.cost).some(([coin,count])=>(bag.coins[coin]||0)<count)) return {error:991};
  if (recipe.takeout && !bag.space(bag.item(recipe.item))) return {error:743};
  return {row,recipe};
}
export function payMeal(bag,service,chapter,id,boost,write) {
  const {row,recipe,error}=quoteMeal(bag,service,chapter,id);
  if (error) return {error};
  const {coins,carried,xp,foodHP}=bag;
  const result={id,name:recipe.name,takeout:recipe.takeout};
  let stored=false;
  try {
    bag.coins={...coins};
    for (const [coin,n] of Object.entries(row.cost)) {
      if (!(bag.coins[coin]-=n)) delete bag.coins[coin];
    }
    if (recipe.takeout) {
      bag.carried={...carried,[recipe.item]:(carried[recipe.item]||0)+1};
      if (row.gift && bag.space(bag.item(row.gift))>0) {
        result.gift=row.gift;
        bag.carried[row.gift]=(bag.carried[row.gift]||0)+1;
      }
    } else {
      result.xp=earnedExperience(row.exp,bag.effect(399),boost);
      result.maxHp=Math.max(0,Math.min(row.maxHp,9999-bag.foodHP));
      result.heal=row.heal;
      bag.xp+=result.xp;
      bag.foodHP+=result.maxHp;
    }
    stored=write(result)===true;
    return stored?result:{error:"save"};
  } finally {
    if (!stored) Object.assign(bag,{coins,carried,xp,foodHP});
  }
}
