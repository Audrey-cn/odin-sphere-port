#!/usr/bin/env node
// Independent examples from SSB branch targets, SystemMsg, and Tutorial.orb.
import assert from "node:assert/strict";
import {readFileSync,statSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {resolve} from "node:path";
import {storyQueue,finaleQueue,completeEnding} from "../src/js/story-flow.js";
import {readJsonDisk} from "./lib/disk-json.mjs";

const root=process.argv[2]||fileURLToPath(new URL("../data/web/",import.meta.url));
const read=name=>readJsonDisk(resolve(root,name+".json"),"utf8");
const flow=read("story-flow");
const manifest=read("drama/manifest");
const bank=read("audio/runtime").event;
const messages=read("text/re/msgsheet/SystemMsg").entries;
for (const [id,line] of Object.entries(flow.text)) assert.equal(line,messages[id].text);
assert.equal(flow.titleIds.A0_2_3,1133);
assert.equal(flow.titleIds.A4_3_1,1150);
assert.equal(flow.titleIds.F6_2_4,1341);
assert.equal(flow.titleIds.B0_2_4,flow.titleIds.B0_6_1);
for(const id of [102,104,123,144,145,161,408,409,846,847,877,878,1764,1765,1766,1767,1768,1778])
  assert(flow.text[id]);
const openings=[
  ["gwen",      "A0_2_3 A0_2_2 A0_2_4","A0_6_1",        "Area04_09 Area54_a_30 Area54_a_31 Area04_11_R","01 02 04 09"],
  ["cornelius", "B0_2_2 B0_2_4 B0_6_1","B0_2_3",        "Area01_00_R","11"],
  ["mercedes",  "C0_2_2",              "C0_6_1 C0_6_2", "Area56_11 Area06_a_03_R","07 08"],
  ["oswald",    "D0_2_2",              "D0_6_1 D0_6_2", "Area02_a_05_R","13"],
  ["velvet",    "E0_2_2",              "E0_6_1",        "Area06_a_02_R","15"],
];
const heroes=openings.map(r=>r[0]);
const linked=[];
for (const [hero,before,after,ids,arrangements] of openings) {
  const letter=before[0];
  assert.equal(storyQueue(flow,hero,0,"prologue").join(" "),before);
  assert.equal(storyQueue(flow,hero,1,"afterTutorial").join(" "),after);
  assert.deepEqual(storyQueue(flow,hero,2,"prologue"),[]);
  assert.equal(flow.books[hero].next,heroes[heroes.indexOf(hero)+1]||"finale");
  const tutorial=flow.tutorials[hero];
  assert.equal(tutorial.map(r=>r.id).join(" "),ids);
  assert.equal(tutorial.map(r=>r.oeb.match(/^EnemyArrange\/Tutorial_ARRANGE(\d+)\.oeb$/)[1]).join(" "),arrangements);
  for (const [i,stage] of tutorial.entries()) {
    if (i>0) assert(stage.portals.some(p=>p.target===i-1));
    if (i<tutorial.length-1) assert(stage.portals.some(p=>p.target===i+1));
    for (const p of stage.portals) {
      assert(p.points.flat().every(Number.isFinite) && Number.isFinite(p.x+p.y));
    }
  }
  assert(flow.lessonIds[hero].every(i=>flow.text[i]));
  linked.push(...before.split(" "),...after.split(" "),...storyQueue(flow,hero,1));
  for(let ch=1;ch<=7;ch++){
    for (const group of ["start","boss","end"]) {
      const actual=storyQueue(flow,hero,ch,group==="end"?"outro":group);
      const core=actual.filter(id=>id.startsWith(letter+ch+"_") && id!=="A4_3_1");
      assert.deepEqual(core,manifest.chapters[letter+ch][group]);
    }
    const next=storyQueue(flow,hero,ch,"end");
    assert.deepEqual(next,[...storyQueue(flow,hero,ch,"outro"),...(ch<7?storyQueue(flow,hero,ch+1):[])]);
    linked.push(...storyQueue(flow,hero,ch,"boss"),...next);
  }
}
assert.deepEqual(storyQueue(flow,"gwen",4),["A4_2_1","A4_2_2","A4_3_1"]);
assert.deepEqual(storyQueue(flow,"cornelius",1,"outro"),["B1_6_1","G0_2_1"]);
assert.deepEqual(storyQueue(flow,"mercedes",6,"outro"),["G0_3_1","C6_6_1"]);
assert.deepEqual(storyQueue(flow,"oswald",3,"outro"),["G0_4_1","D3_6_1","D3_6_2"]);
assert.deepEqual(storyQueue(flow,"velvet",4,"outro"),["E4_6_1","G0_5_1"]);
assert.equal(linked.length,156);
assert.equal(new Set(linked).size,156);
const prologue=finaleQueue(flow,[],"prologue");
assert.deepEqual(prologue,["F0_1_1","F0_1_2","F0_1_3","F0_1_4","F0_1_5"]);
linked.push(...prologue);
const suffixes=["12315","12141","12342","12345","12222"];
for (const [n,mask] of suffixes.entries()) {
  const stage=flow.finale.battles[n];
  assert.equal(stage.units[0].classId,[38,39,27,36,40][n]);
  for (const [j,hero] of heroes.entries()) {
    const chosen=[...heroes.filter(h=>h!==hero).slice(0,n),hero];
    for (const side of ["before","after"]) {
      const expected="F"+(n+1)+"_"+(side==="before"?1:2)+"_"+mask[j];
      assert.deepEqual(finaleQueue(flow,chosen,side),[expected]);
      linked.push(expected);
    }
  }
}
function* orders(left,chosen=[]) {
  if(!left.length) {yield chosen;return;}
  for(const hero of left) yield* orders(left.filter(h=>h!==hero),[...chosen,hero]);
}
let permutations=0,fulfilled=0;
for (const chosen of orders(heroes)) {
  const success=chosen.join()==="cornelius,oswald,mercedes,velvet,gwen";
  assert.deepEqual(finaleQueue(flow,chosen,"ending"),[success?"F6_1_2":"F6_1_1"]);
  assert.deepEqual(finaleQueue(flow,chosen,"credits"),success?["F6_2_1","F6_2_2_A"]:[]);
  assert.deepEqual(finaleQueue(flow,chosen,"complete"),success?["F6_2_1","F6_2_2_B","F6_2_3"]:[]);
  assert.deepEqual(finaleQueue(flow,chosen,"curtain"),success?["F6_2_4"]:[]);
  for (const group of ["ending","credits","complete","curtain"]) linked.push(...finaleQueue(flow,chosen,group));
  permutations++;
  if(success) fulfilled++;
}
assert.equal(permutations,120);
assert.equal(fulfilled,1);
assert.throws(()=>storyQueue(flow,"invalid",1));
assert.throws(()=>storyQueue(flow,"gwen",8));
assert.throws(()=>finaleQueue(flow,["invalid"],"before"));
assert.throws(()=>finaleQueue(flow,["gwen","gwen"],"before"));
assert.deepEqual(finaleQueue(flow,heroes.slice(0,4),"ending"),[]);
// Independent samples from outcome SETs in the five SSB pairs. The second
// boss has three different aftermaths but only two opening groups. The first
// four protagonists share both flags at the cauldron despite different ODBs.
const outcomes=[
  "F1_1_1 F1_1_2 F1_1_3 F1_1_5 F1_2_1 F1_2_2 F1_2_3 F1_2_5",
  "F2_1_1 F2_1_2 F2_2_1 F2_2_2 F2_2_4",
  "F3_1_1 F3_1_2 F3_1_3 F3_1_4 F3_2_1 F3_2_2 F3_2_3 F3_2_4",
  "F4_1_1 F4_1_5 F4_2_1 F4_2_5 F5_1_1 F5_1_2 F5_2_1 F5_2_2 F6_2_1"
].join(" ").split(" ");
assert.equal(outcomes.length,30);
assert(completeEnding(flow,new Set(outcomes)));
for(const id of outcomes) assert(!completeEnding(flow,outcomes.filter(item=>item!==id)),id);
const other={"F2_1_2":"F2_1_4","F4_1_1":"F4_1_3","F4_2_1":"F4_2_4"};
assert(completeEnding(flow,outcomes.map(id=>other[id] || id)));
assert(!completeEnding(flow,["F1_1_2","F1_2_2","F2_1_4","F2_2_4","F3_1_3",
  "F3_2_3","F4_1_5","F4_2_5","F5_1_1","F5_2_1","F6_2_1"]));
const titleReels=["A","B","C","D","E"].map(book=>book+"0_0_0");
assert.deepEqual([...new Set(linked)].sort(),manifest.scenes.map(r=>r.id).filter(id=>!titleReels.includes(id)).sort());
assert.equal(manifest.scenes.length,209);
for(const id of new Set(linked)) {
  const d=read("drama/"+id);
  assert.equal(d.id,id);
  assert.equal(d.audio,["F6_2_2_A","F6_2_2_B"].includes(id)?id:id+"_0");
  assert(statSync(resolve(root,"audio",bank[d.audio])).size>0);
  for (const map of Object.values(d.castVariants||{})) assert(read("drama/"+map.playcha+"/rig").clips.CORPSE.length>0);
}
console.log("PASS 5 books, 9 tutorial rooms, 35 chapters, 50 finale branches, 120 orders, 30 ending flags, 204 narrative scenes + 5 title reels");
