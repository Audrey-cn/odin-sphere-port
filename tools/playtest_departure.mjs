// Start at the actual HomePoint and follow the one- or two-room path to
// the atlas. No pause shortcut, teleport, chapter URL or injected saves.
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {keyRoute} from "../src/js/keys.js";
import {activateDoor} from "./playtest_door.mjs";
import {readJsonDisk} from "./lib/disk-json.mjs";
const read=name=>readJsonDisk(new URL("../data/web/"+name+".json",import.meta.url));
const routes=read("scenes/route_graph").chars;
export const locks=read("village/locks");
export const {world}=read("village/route");
export function fieldPath(hero,index) {
  const {start,path}=routes[hero].chapters[index];
  const first=world.first[hero][index+1]??start;
  assert(path.includes(first));
  return keyRoute(routes[hero],hero,first,locks).path;
}
export async function depart(b,hero,chapter,log=console.log) {
  const {scenes,chapters}=routes[hero],ch=chapters[chapter-1];
  let n=scenes.findIndex(s=>s.chapter===ch.chapter && s.home);
  for (let i=0;i<2;i++) {
    const room=scenes[n];
    await b.wait(`window.__ready && window.__test?.route()?.name==="${hero}" &&
      __test.route().step===${n} && __test.route().chapter===${JSON.stringify(ch.chapter)} &&
      !__test.route().switching && !__test.motion().viewingDrama`);
    const {arrival,opening,actions}=await b.ev("__test.route()");
    assert.equal(opening,chapter);
    if (!i) assert.equal(arrival,world.spawn[hero][n]);
    const gate=s=>s.portals.find(p=>p.flags===1 && p.target==null);
    const door=gate(room)||room.portals.find(p=>Number.isInteger(p.target)&&gate(scenes[p.target]));
    assert(door && actions.some(a=>a.id===door.id && a.preferred),hero+" "+n+" has no world door");
    const result=await activateDoor(b,door.id);
    assert(!result.lift && !result.battle);
    log("departure",hero,ch.chapter,n,room.id,door.id,result);
    if (door.flags===1) break;
    n=door.target;
  }
  const confirm=async()=>{
    for (const type of ["keyDown","keyUp"]) await b.send("Input.dispatchKeyEvent",{type,code:"KeyF",key:"f"});
  };
  await b.wait('document.querySelector("#travelQuestion") || document.querySelector("#worldAtlas")');
  if (await b.ev('!!document.querySelector("#travelQuestion")')) await confirm();
  await b.wait('document.querySelector("#worldAtlas section")?.dataset.chapter==="'+chapter+'"');
  await b.ev("__test.advance(105)");
  const {round}=await b.ev('({...document.querySelector("#worldAtlas section").dataset})');
  assert.equal(world.chapters[hero][chapter][+round-1],2);
  log("atlas",hero,chapter,+round);
  await confirm();
}
