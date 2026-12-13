#!/usr/bin/env node
// Static integration checks for the local PCSG00524 campaign. Does not run
// movement, combat AI, audio decoding or WebGL. No CDP or server required.
import assert from "node:assert/strict";
import {existsSync, readFileSync, statSync} from "node:fs";
import {basename} from "node:path";
import {guide, encounter, floorMap, terrain} from "../src/js/campaign.js";
import {readJsonDisk} from "./lib/disk-json.mjs";

const data = new URL("../data/", import.meta.url);
const web = path => new URL("web/" + path, data);
const json = path => readJsonDisk(web(path), "utf8");
function source(path) {
  const patch = new URL("dump/cpk/Odin2_PATCH1_RE/" + path, data);
  return readFileSync(existsSync(patch) ? patch : new URL("dump/cpk/Odin2_RE/" + path, data));
}

const routes = json("scenes/route_graph.json").chars;
const library = new Map(json("scenes/stage_manifest.json").scenes.map(s => [s.id, s]));
const motion = json("scenes/stage_motion.json").scenes;
const stories = json("text/story_events.json").chapters;
const audio = json("audio/runtime.json");
const bosses = json("foes/manifest.json");
const cues = new Map(json("audio/decoded/audio_manifest.json").cues
  .filter(c => c.container === "npc_re").map(c => [c.name,c]));
const rigs = new Map(bosses.characters.map(c => [c.id,c.dir]));

const total = {nodes:0, connected:0, edges:0, chapters:0, preferred:0, endings:0,
  battles:0, actors:0, preferredBattles:0, preferredActors:0,
  storyRooms:0, events:0, lines:0, voiced:0, connectedEvents:0, preferredEvents:0,
  homes:0,homeBranches:0,homeSideRooms:0,homeEvents:0,homeSideEvents:0,homeLines:0,homeSideLines:0};
const campaign = {battles:0,actors:0,preferredBattles:0,preferredActors:0,leadBosses:0,ordinaryAdds:0};
const notes = {tiedGuides:0, sharedDoorX:0, boundaryFinish:0,
  resizedRooms:0, projectedDoors:0, bossNoWalk:[],
  multiUnitRecords:0, doorGaps:0, actorGaps:0, silent:[], silentPauses:[], noDie:[]};
const kinds = new Set(), eventIds = new Set(), tables = new Map();

// Independent byte reads. Match by stage and portal names rather than graph
// array position, and never use chapter.path or route.recommended as an oracle.
const cstr = (b, p) => b.toString("ascii", p, b.indexOf(0,p));
const pool = (b,i) => cstr(b,16+b.readUInt32LE(24+4*i)).replaceAll("\\","/");
function rawChapter(code, chapter) {
  const b = source("Round/"+code+"/"+chapter+".orb");
  assert.equal(cstr(b,0),"ORB");
  const stages = new Map();
  let current;
  for (let p=16+b.readUInt32LE(20); p<b.length; p+=16+b.readUInt32LE(p+4)) {
    const body = p+8;
    if (b.readUInt32LE(p) === 21) {
      const base = body+44+2*b[body+43];
      const ref = offset => b.readUInt16LE(base+offset);
      current = {name:cstr(b,body+8), entry:!!b[base+1], home:!!b[base+2],
        goal:b.readUInt32LE(base+29)===4 && b.readUInt32LE(base+33)===2,
        osb:basename(pool(b,ref(23))), oeb:pool(b,ref(25)),
        table:ref(27)===65535 ? null : pool(b,ref(27)).slice(0,-4), doors:new Map()};
      assert(!stages.has(current.name));
      stages.set(current.name,current);
    } else if (b.readUInt32LE(p) === 22) {
      current.doors.set(cstr(b,body+36),{stage:cstr(b,body+52),peer:cstr(b,body+68),flags:b.readUInt16LE(body+84)});
    }
  }
  return stages;
}

// All-pairs relaxation over source portal names, independent of guide's BFS.
function distances(stages) {
  const d = new Map();
  for (const [name,s] of stages) {
    const peers = new Set([...s.doors.values()].map(p=>p.stage));
    d.set(name,new Map([...stages.keys()].map(v=>[v,name===v ? 0 : peers.has(v) ? 1 : Infinity])));
  }
  for (const [k,row] of d) for (const a of d.values()) for (const [v,kv] of row) {
    if (a.get(k)+kv<a.get(v)) a.set(v,a.get(k)+kv);
  }
  return d;
}

// Independent fixture for the baked subset of the local ordinary-unit
// resource table checked by enemy_registry.py. Never use manifest class_id.
const classes = {
  29:["brigand",1],41:["axeknight",1],49:["berserker",1],61:["warrior",1],
  64:["elfhunter",2],65:["elfknight",6],67:["gargoyle",1],68:["geist",1],
  74:["grizzly",2],77:["salamander",2],79:["mage",1],90:["valkyie",2],
};
// Lead actor registry fixture from PCSG00524, docs/39. The same class key
// can be ordinary in a non-exit room or a second record in an exit room.
const leadClasses = {
  "24:0":"ordyne", "24:1":"ordyne", "25:0":"oswald", "26:0":"odet", "27:0":"onyx",
  "28:0":"skulldy", "29:0":"brigand", "30:0":"belial", "31:0":"verdo", "32:0":"velbet",
  "33:0":"mercedes", "34:0":"leavanthanegg", "35:0":"wagner", "38:0":"darkover", "58:1":"wraith",
};
const leads = new Set(), bossKinds = new Set();
function sourceUnits(path,goal) {
  const b = source(path), actors = [], mapped = [], events = new Set();
  const positions=[];
  let nest=false;
  assert.equal(cstr(b,0),"OEB");
  let wave = 0, count = 0;
  for (let p=16+b.readUInt32LE(20)+129; p<b.length-4; p+=16+b.readUInt32LE(p+8)) {
    if (b.readUInt32LE(p+4)===18) { ++wave; continue; }
    assert.equal(b.readUInt32LE(p+4),19);
    count++;
    const event = b.readUInt16LE(p+105);
    if (event!==65535) events.add(basename(pool(b,event),".ODB"));
    const cls = b.readUInt32LE(p+39), variant=b.readUInt32LE(p+43), spec=classes[cls];
    const ordinary=event===65535 && !b[p+129] && spec && variant<spec[1];
    if (cls===92 && !variant && !b[p+129]) nest=true;
    if (ordinary || (goal && count===1)) positions.push({
      cls,fixed:!!b[p+57],x:b.readFloatLE(p+49),y:b.readFloatLE(p+53)
    });
    if (ordinary) {
      if (b[p+48]>1) notes.multiUnitRecords++;
      actors.push([spec[0],wave]);
    }
    if (goal && count===1) {
      const key=cls+":"+variant;
      assert(event===65535 && !b[p+129] && leadClasses[key],path+" unexpected leading unit "+key);
      leads.add(key);
      mapped.push(["boss_"+leadClasses[key],wave]);
    } else if (ordinary) mapped.push([spec[0],wave]);
  }
  return {actors,mapped,events,count,positions,nest};
}

function checkRig(kind) {
  if (kinds.has(kind)) return;
  kinds.add(kind);
  const dir = rigs.get(kind), boss=kind.startsWith("boss_");
  assert.equal(dir,"foes/"+kind,"foe absent from loader manifests: "+kind);
  const rig = json(dir+"/"+kind+".json");
  assert.equal(rig.src.toLowerCase(),kind.replace(/^boss_/,"resd_")+".mbs");
  const actions=["IDLE","ATTACK","HURT","WALK"];
  if (boss) {
    bossKinds.add(kind);
    if (kind==="boss_darkover" || kind==="boss_wraith") {
      actions.pop();
      if (!rig.anims.WALK) notes.bossNoWalk.push(kind);
    }
    actions.push("DIE");
  }
  for (const action of actions) {
    const a = rig.anims[action];
    assert(a?.frames>0 && a.segs.some(seg=>seg.layers.length),kind+" "+action);
    assert.equal(a.segs.reduce((n,s)=>n+s.f,0),a.frames);
    for (const seg of a.segs) for (const layer of seg.layers) assert(rig.textures[layer.tex]);
  }
  if (!rig.anims.DIE) notes.noDie.push(kind);
  for (const t of rig.textures.filter(Boolean)) {
    const png = readFileSync(web(dir+"/"+t.file));
    assert.equal(png.readUInt32BE(0),0x89504e47);
    assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[t.w,t.h]);
  }
}

function checkStory(row,raw,room,events,onRoute,connected) {
  const expected = [...events];
  assert.deepEqual((row?.events || []).map(e=>e.id).sort(),expected.sort(),room.oeb);
  if (!row) return;
  total.storyRooms++;
  assert.equal(row.id,room.id);
  assert.equal(row.table,raw.table);
  for (const event of row.events) {
    const path=event.trigger==="vendor_pooka" && /^G6_1_[24]$/.test(event.id) ?
      "msgsheet/DramaMsg_GLOBAL" : raw.table;
    assert.equal(event.table??row.table,path);
    if (!tables.has(path)) tables.set(path,json("text/re/"+path+".json").entries);
    const table=tables.get(path);
    total.events++;
    eventIds.add(event.id);
    if (onRoute) total.preferredEvents++;
    if (connected) total.connectedEvents++;
    else if (raw.home) { total.homeEvents++; total.homeLines+=event.lines.length; }
    else { total.homeSideEvents++; total.homeSideLines+=event.lines.length; }
    assert(room.units.some(u=>u.name===event.trigger && Math.abs(u.x-event.x)<0.02),event.id);
    const b = source("EventTxt/"+event.id+".ODB"), lines = [];
    for (let p=0x50; b.toString("ascii",p,p+4)==="ODBT"; p+=b.readUInt32LE(p+8)) {
      for (let i=0; i<b.readUInt16LE(p+16); ++i) {
        const at=p+64+i*128;
        if (b.readUInt16LE(at)===2) lines.push({speaker:cstr(b,p+40),id:b.readInt16LE(at+6),
          frame:b.readUInt16LE(at+2),dur:b.readUInt16LE(at+4)});
      }
    }
    assert.deepEqual(event.lines,lines.sort((a,b)=>a.frame-b.frame),event.id);
    assert(lines.length && lines.every(l=>table[l.id]?.text?.length && l.dur>0),event.id);
    total.lines+=lines.length;
    const cue = cues.get(event.id), file = audio.npc[event.id];
    assert.equal(file,cue?.file,event.id);
    if (!file) { notes.silent.push(event.id); continue; }
    const clip = readFileSync(web("audio/"+file));
    assert(clip.length>128 && (clip.toString("ascii",0,3)==="ID3" || clip[0]===255),file);
    for (const line of lines) {
      if (line.frame*1000/60 < cue.length_ms) continue;
      // ODB can retain a silent reaction after a complete spoken cue.
      assert.match(table[line.id].text,/^[\s‧.…]+$/,event.id+" unmapped audible line");
      notes.silentPauses.push(event.id+"#"+line.id);
    }
    total.voiced++;
  }
}

function checkRoom(route,i,distancesToGoal,raw,onRoute,arrival) {
  const room=route.scenes[i], info=guide(route,i), stage=library.get(room.id);
  const distance=distancesToGoal.get(room.stage);
  const connected=Number.isFinite(distance);
  total.nodes++;
  if (connected) total.connected++;
  else if (raw.home) total.homes++;
  else total.homeSideRooms++;
  assert.deepEqual([room.osb,room.oeb,room.entry,room.exit,room.home],
    [raw.osb,raw.oeb,raw.entry,raw.goal,raw.home],room.stage);
  assert.equal(info.chapter.chapter,room.chapter);
  assert.equal(info.remaining,connected ? distance : undefined,room.stage);
  assert.equal(stage.source,raw.osb);
  assert(statSync(web("scenes/"+stage.dir+"/scene.json")).size>0);
  const m=motion[room.id.toLowerCase()];
  assert(m?.groups.length>0 && m.groups.length===m.wrap.length && m.floors.length===m.floorTypes.length);
  const rows=m.floors.filter((_,j)=>(m.floorTypes[j]&3)!==2);
  const {ground:height,bounds,portalX}=terrain(m,stage.bounds,room.portals);
  assert(bounds.x2-bounds.x1>80);
  if (bounds.x1!==stage.bounds.x1 || bounds.x2!==stage.bounds.x2) notes.resizedRooms++;
  const clamp=x=>Math.max(bounds.x1+40,Math.min(bounds.x2-40,x));
  const surface=(x,key)=>{
    assert(Number.isFinite(x) && Number.isFinite(height(x)),room.id);
    if (!rows.some(([a,b,c,d])=>a<=x+.01 && x<=c+.01 && c-a>=1 && Math.abs(b-d)<=1.5*(c-a))) notes[key]++;
  };
  assert.equal(room.portals.length,raw.doors.size);
  const doorX=[];
  for (const p of room.portals) {
    const ref=raw.doors.get(p.id);
    assert.equal(ref.flags,p.flags);
    assert(p.x>=stage.bounds.x1 && p.x<=stage.bounds.x2);
    const x=portalX(p);
    assert(x>=bounds.x1-1 && x<=bounds.x2+1,room.id+" "+p.id+" outside projected bounds");
    if (x!==p.x) {
      assert.equal(x,p.rawX);
      notes.projectedDoors++;
    }
    if (!ref.stage) { assert.equal(p.target,null); continue; }
    total.edges++;
    const dest=route.scenes[p.target];
    assert.deepEqual([dest.chapter,dest.stage,p.targetPortal],[room.chapter,ref.stage,ref.peer]);
    const back=guide(route,p.target).doors.find(q=>q.id===ref.peer);
    assert(back?.target===i && back.targetPortal===p.id,room.stage+" "+p.id+" return");
    const door=info.doors.find(q=>q.id===p.id);
    assert.equal(door.target,p.target);
    assert.equal(door.preferred,connected && distancesToGoal.get(dest.stage)===distance-1);
    assert.equal(portalX(door),x);
    doorX.push(clamp(x));
    surface(clamp(x),"doorGaps");
  }
  if (doorX.length!==new Set(doorX).size) notes.sharedDoorX++;
  const preferred=info.doors.filter(d=>d.preferred), next=preferred[0];
  assert.equal(!!next,connected,room.stage);
  if (preferred.length>1) notes.tiedGuides++;
  if (raw.goal) {
    assert(next.finish);
    if (!Number.isFinite(next.x)) notes.boundaryFinish++;
  }
  const src=sourceUnits(raw.oeb,raw.goal);
  assert.equal(room.units.length,src.count);
  const origin=room.portals.find(p=>arrival ? p.id===arrival : p.flags===1);
  if (onRoute) assert(origin,"missing arrival "+room.stage+" "+arrival);
  const from=clamp(portalX(origin || room.portals[0]));
  const end=next && Number.isFinite(next.x) ? portalX(next) :
    next?.finish && from>(bounds.x1+bounds.x2)/2 ? bounds.x1 : bounds.x2;
  const actors=encounter(room,from,clamp(end),height,bounds);
  assert.deepEqual(actors.map(e=>[e.kind,e.wave]),src.actors,raw.oeb);
  if (actors.length) {
    total.battles++;
    total.actors+=actors.length;
    if (onRoute) { total.preferredBattles++; total.preferredActors+=actors.length; }
  }
  const mapped=encounter(room,from,clamp(end),height,bounds,bosses.byClass);
  assert.deepEqual(mapped.map(e=>[e.kind,e.wave]),src.mapped,raw.oeb);
  if (raw.goal) {
    assert(mapped[0]?.kind.startsWith("boss_") && onRoute,raw.oeb);
    campaign.leadBosses++;
    campaign.ordinaryAdds+=mapped.length-1;
  } else assert.deepEqual(mapped,actors);
  if (mapped.length) {
    campaign.battles++;
    campaign.actors+=mapped.length;
    if (onRoute) { campaign.preferredBattles++; campaign.preferredActors+=mapped.length; }
  }
  for (const a of actors) checkRig(a.kind);
  const shaft=room.portals.some(p=>p.portalType===3);
  let originStage;
  for (const [j,a] of mapped.entries()) {
    checkRig(a.kind);
    assert.equal(a.x,clamp(a.x));
    // The lowest floor of a shaft is a catch plane. Verify a fixed
    // gargoyle or nest unit against its OEB point, including height.
    const u=src.positions[j];
    const flying=shaft && u.fixed && u.cls===67;
    const fixed=room.typeRaw!==3 && src.nest && u.fixed && u.cls===77;
    assert.equal(!!a.airborne,flying);
    assert.equal(!!a.fixedFloor,fixed);
    if (flying || fixed) {
      originStage??=json("scenes/"+stage.dir+"/scene.json").stage;
      assert(Math.abs(a.x-clamp(u.x-originStage.rect[0]))<.002,raw.oeb);
      assert(Math.abs(a.y-((originStage.floor_y||0)-u.y))<.002,raw.oeb);
    } else {
      assert.equal(a.y,height(a.x));
      surface(a.x,"actorGaps");
    }
  }
  checkStory(stories[route.code][room.chapter][room.stage],raw,room,src.events,onRoute,connected);
}

// Synthetic strata include negative world heights and a steep boundary.
const floor=floorMap([[0,20,100,70],[0,-40,100,-40],[50,200,50,300]]);
assert.deepEqual([floor(0),floor(50),floor(100)],[-20,-45,-70]);
for (const [name,code] of Object.entries({gwen:"GWE",cornelius:"COR",mercedes:"MER",oswald:"OSW",velvet:"VEL"})) {
  const route=routes[name];
  assert.equal(route.code,code);
  assert.equal(route.chapters.length,7);
  let current=route.chapters[0].start;
  const visited=new Set(), arrivals=new Map();
  for (const [n,chapter] of route.chapters.entries()) {
    total.chapters++;
    assert(chapter.chapter.startsWith((n+1)+"_"));
    const stages=rawChapter(code,chapter.chapter), all=distances(stages);
    const start=route.scenes[current], goal=route.scenes[chapter.goal];
    assert.equal(current,chapter.start);
    assert.equal(start.chapter,chapter.chapter);
    assert.equal(goal.chapter,chapter.chapter);
    assert(stages.get(start.stage).entry && stages.get(goal.stage).goal);
    assert.equal(start.portals.filter(p=>p.flags===1).length,1);
    const distance=new Map([...all].map(([key,row])=>[key,row.get(goal.stage)]));
    assert(Number.isFinite(distance.get(start.stage)));
    // Each chapter has a separate HOME network. The menu connects the
    // networks; only the links within each one are backed by ORB portals.
    const homes=[...stages.values()].filter(x=>x.home);
    assert.equal(homes.length,1);
    const home=homes[0].name;
    const sides=[];
    for (const [key,row] of all) {
      if (Number.isFinite(distance.get(key))) assert.equal(row.get(home),Infinity);
      else if (key!==home) {
        assert.equal(row.get(home),1);
        assert.equal(all.get(home).get(key),1);
        sides.push(key);
      }
    }
    assert([0,1,3].includes(sides.length));
    if (sides.length) total.homeBranches++;
    const before=visited.size;
    for (;;) {
      assert(!visited.has(current),"cycle via preferred door in "+name);
      visited.add(current);
      const room=route.scenes[current];
      assert.equal(room.chapter,chapter.chapter);
      const door=guide(route,current).doors.find(d=>d.preferred);
      assert(door,room.stage+" lacks preferred door");
      current=door.target;
      if (door.finish) { assert.equal(room.stage,goal.stage); break; }
      arrivals.set(current,door.targetPortal);
      assert.equal(stages.get(room.stage).doors.get(door.id).stage,route.scenes[current].stage);
    }
    assert.equal(visited.size-before,distance.get(start.stage)+1);
    const ids=route.scenes.flatMap((s,i)=>s.chapter===chapter.chapter?[i]:[]);
    assert.equal(new Set(ids.map(i=>route.scenes[i].stage)).size,stages.size);
    assert.equal(ids.length,stages.size);
    for (const i of ids) {
      const key=route.scenes[i].stage;
      checkRoom(route,i,distance,stages.get(key),visited.has(i),arrivals.get(i));
    }
  }
  assert.equal(current,undefined,name+" final door");
  total.preferred+=visited.size;
  total.endings++;
  console.log(code,route.scenes.length,"nodes,",visited.size,"on guide, final door OK");
}
assert.deepEqual([total.nodes,total.connected,total.edges,total.chapters,total.preferred,total.endings],
  [909,845,1804,35,399,5]);
assert.deepEqual([total.homes,total.homeBranches,total.homeSideRooms,total.homeEvents,total.homeSideEvents],
  [35,13,29,150,13]);
assert.equal(total.connected+total.homes+total.homeSideRooms,total.nodes);
assert.deepEqual(notes.silent,["D3_1_4","G6_1_4","G6_1_4","G6_1_4"]);
assert.equal(kinds.size-bossKinds.size,12);
assert.deepEqual([...leads].sort(),Object.keys(leadClasses).sort());
assert.deepEqual([campaign.leadBosses,bossKinds.size],[35,14]);
assert.equal(total.events,Object.values(stories).flatMap(Object.values).flatMap(Object.values)
  .reduce((n,row)=>n+row.events.length,0));
console.log("STATIC PASS (ordinary mapping)", {...total, distinctEvents:eventIds.size, enemyRigs:kinds.size-bossKinds.size});
console.log("Campaign with exit leads", {...campaign,bossRigs:bossKinds.size});
console.log("Coverage limits",notes);

// Cornelius 45. The room has a wide catch floor below the actual box.
{
  const t=terrain(motion.area53_11,{x1:-1040,x2:9872});
  assert.equal(t.support(3733.666,1164),960);
  assert(t.support(3733.666,880)===0);
  assert(t.support(3733.666,965,true)===0);
}
