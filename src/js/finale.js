// The five regular saves must survive attempts at Ragnarok, including failure.
// Keep permanent story flags separate from the in-progress selection.
import {heroes} from "./campaign.js";
const key="odin.ragnarok.1";
const valid=hero=>Object.hasOwn(heroes,hero);
export function progress() {
  try {
    const p=JSON.parse(localStorage.getItem(key));
    if (Array.isArray(p?.won) && p.won.length<=5 && new Set(p.won).size===p.won.length &&
        p.won.every(valid) && (!p.next || (valid(p.next) && !p.won.includes(p.next)))) return p;
  } catch {}
  return {won:[]};
}
export function storeFinale(p) {
  try {localStorage.setItem(key,JSON.stringify(p));return true;}
  catch {return false;}
}
export function chooseHero(hero) {
  const p=progress();
  if (!valid(hero) || p.won.includes(hero)) return false;
  return storeFinale({...p,next:hero});
}
export function finishBattle(choices) {
  const p=progress();
  if (choices.join()!==[...p.won,p.next].join()) return false;
  return storeFinale({won:choices});
}
export function battleRoute(flow,choices) {
  const s=flow.finale.battles[choices.length-1];
  if (!s || new Set(choices).size!==choices.length || !choices.every(valid)) throw Error("終焉出場順序錯誤");
  const chapter={chapter:s.chapter,start:0,goal:0,path:[0]};
  // The two thresholds have no room-graph edge. Use the left as entrance.
  // The last arena has only one threshold, which doubles as the exit.
  const portals=s.portals.toSorted((a,b)=>a.x-b.x).map((p,i,all)=>({...p,flags:i<all.length-1?1:4}));
  return {scenes:[{...s,exit:true,portals,finalBattle:choices.length-1,
    prophecy:choices.every((hero,i)=>flow.finale.prophecy[i]===hero)}],chapters:[chapter]};
}
