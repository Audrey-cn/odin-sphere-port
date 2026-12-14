// Room numbers are graph indices, not positions in the old OSB path list.
export const heroes = {
  gwen:"关德琳", cornelius:"柯涅利乌斯", mercedes:"梅赛德丝", oswald:"奥斯瓦德", velvet:"薇尔贝特",
};

function saveKey(name,route) {
  return (route.chapters[0]?.chapter==="Tutorial"?"odin.tutorial.1.":"odin.room.1.")+name;
}

// B: a failed read must never be treated as permission to start a blank
// campaign. Keep readSave's projection for the title and the other books.
const record=v=>v!==null && typeof v==="object" && !Array.isArray(v);
function decodeSave(raw,route) {
  if (raw===null) return {status:"missing",raw,save:null};
  const corrupt={status:"corrupt",raw,save:null};
  let save;
  try {save=JSON.parse(raw);} catch {return corrupt;}
  const room=Number.isInteger(save?.node) && route.scenes[save.node];
  // A scene mismatch can be an incompatible graph. Never guess which room.
  if (!room || save.chapter!==room.chapter || save.stage!==room.stage || save.id!==room.id) return corrupt;
  let status="ok";
  function repair(object,key,value) {
    status="recovered";
    object[key]=value;
  }
  for (const key of ["won","visited"]) {
    const ids=Array.isArray(save[key])?save[key]:[];
    const valid=ids.filter(i=>Number.isInteger(i) && !!route.scenes[i]);
    if (save[key]!==ids || valid.length!==ids.length) repair(save,key,valid);
  }
  for (const key of ["explore","complete","chefHere"])
    if (key in save && typeof save[key]!=="boolean") repair(save,key,false);
  for (const key of ["score","playFrames","hp"])
    if (key in save && (!Number.isSafeInteger(save[key]) || save[key]<0)) repair(save,key,undefined);
  if ("inventory" in save && !record(save.inventory)) repair(save,"inventory",{});
  const bag=save.inventory;
  if (bag) {
    for (const key of ["bags","pending","equipped","fieldKills","learned"])
      if (key in bag && !Array.isArray(bag[key])) repair(bag,key,[]);
    for (const key of ["opened","powers","carried","box","gates","purchases","rewards","chests","fieldChests","gardens"])
      if (key in bag && !record(bag[key])) repair(bag,key,{});
    for (const key of ["money","xp","foodHP"])
      if (key in bag && (!Number.isSafeInteger(bag[key]) || bag[key]<0)) repair(bag,key,0);
    const kills=new Set(bag.fieldKills);
    for (const field of ["chests","fieldChests"]) {
      for (const [key,chest] of Object.entries(bag[field]||{})) {
        if (!Array.isArray(chest?.drops) || chest.drops.some(d=>!Number.isSafeInteger(d?.count) || d.count<0) ||
            (chest.opened===true && !(field==="chests"?bag.rewards?.[key]:kills.has(key))))
          status="recovered"; // Inventory validates against the manifest and repairs the paid marker.
      }
    }
    // Inventory checks item ids against the actual manifest later. Keep a
    // tombstone even if every row is broken: missing key means unopened.
    for (const [key,rows] of Object.entries(bag.opened||{})) {
      if (!Array.isArray(rows)) { repair(bag.opened,key,[]);continue; }
      const valid=rows.filter(d=>Number.isSafeInteger(d?.count) && d.count>=0 && Number.isSafeInteger(d.id));
      if (valid.length!==rows.length) repair(bag.opened,key,valid);
      for (const d of valid) if ("where" in d && !(Array.isArray(d.where) && d.where.length===2 && d.where.every(Number.isFinite)))
        repair(d,"where",undefined);
    }
  }
  return {status,raw,save};
}

export function inspectSave(name,route) {
  try {return decodeSave(localStorage.getItem(saveKey(name,route)),route);}
  catch {return {status:"read_error",save:null};}
}
export function readSave(name,route) {
  return inspectSave(name,route).save;
}

export function saveRoom(name, route, node, arrival, won, visited, explore, complete = false, stats={},expected) {
  const {chapter,stage,id} = route.scenes[node];
  const key=saveKey(name,route);
  try {
    const raw=localStorage.getItem(key);
    if (expected && expected.raw!==raw) return false;
    const slot=expected || decodeSave(raw,route);
    if (slot.status==="corrupt" || slot.status==="read_error") return false;
    const next=JSON.stringify({
      ...stats,chapter,stage,id,node,arrival,explore,complete,won:[...won],visited:[...visited],
    });
    if (slot.status==="recovered") {
      // No write until the full inventory has hydrated, serialized and
      // survived validation. Keep the original bytes even across a reload.
      if (!expected || !record(stats.inventory) || decodeSave(next,route).status!=="ok") return false;
      // Bounded, non-destructive: retain two distinct originals, then stop
      // rather than evicting either backup or growing localStorage forever.
      const names=[key+".recovery",key+".recovery.2"];
      const backup=names.find(k=>localStorage.getItem(k)===raw) ?? names.find(k=>localStorage.getItem(k)===null);
      if (!backup) return false;
      if (localStorage.getItem(backup)===null) localStorage.setItem(backup,raw);
      if (localStorage.getItem(backup)!==raw || localStorage.getItem(key)!==raw) return false;
    }
    localStorage.setItem(key,next);
    return true;
  } catch { return false; }
}

// Reverse breadth-first search. Only follow edges that actually exist.
export function guide(route, node) {
  const room = route.scenes[node];
  const index = route.chapters.findIndex(c => c.chapter === room.chapter);
  const chapter = route.chapters[index], goal = chapter.goal;
  const queue = [goal], distance = new Map([[goal,0]]);
  for (const i of queue) {
    for (const {target} of route.scenes[i].portals) {
      if (Number.isInteger(target) && !distance.has(target)) {
        distance.set(target, distance.get(i)+1);
        queue.push(target);
      }
    }
  }
  const doors = room.portals.filter(p => Number.isInteger(p.target)).map(p => ({
    ...p, preferred:distance.get(p.target) === distance.get(node)-1,
  }));
  // Match build_routes.py on equal-length paths. Keep both branches
  // selectable, even when one is the far side of a vertical opening.
  doors.sort((a,b)=>Number(a.portalType===4)-Number(b.portalType===4));
  if (node === goal) {
    const last = route.chapters[index+1]?.start;
    const exit = room.portals.find(p => p.target === null && p.flags !== 1);
    doors.push({...exit, id:"finish", x:exit?.x, target:last, finish:true, preferred:true});
  }
  return {index, chapter, doors, remaining:distance.get(node)};
}

// Scripted placements stay fixed. The exact positioning routine for dynamic
// spawns is still unknown, so distribute these along the route to the door.
export function encounter(room, from, to, floorAt, bounds, bosses, additional, timing) {
  const units = room.units || [];
  const placed = new Map(room.spawns.map(sp=>[sp.unitIndex,sp]));
  const shaft=room.portals?.some(p=>p.portalType===3);
  // In a one-portal branch the recommended exit is also the entrance.
  // Spread unplaced units towards the longer side of the floor, never on the player.
  const left = from-bounds.x1-40, right = bounds.x2-40-from;
  const span = Math.abs(to-from) >= 210 ? to-from :
    (left > right ? -1 : 1) * Math.min(1000,Math.max(0,left,right));
  const actors = [];
  // 92:0 also occurs in a non-scrolling shaft (MER 131). It shares the
  // 77:0 mesh and atlas, but has its own stats. Append these actors so
  // prior fieldKills ordinals of the original entries stay valid.
  const late=[];
  const nest=room.typeRaw!==3 && units.some(u=>u.classId===92 && u.variant===0 && !u.npc);
  for (const [index,unit] of units.entries()) {
    // Two chapter endings have two RoundClearBoss records.
    const primary=timing?(timing.flags[index]&4)!==0:index===0;
    const lead = room.exit && primary && bosses?.[unit.classId+":"+unit.variant];
    const sh=nest && unit.classId===92 && unit.variant===0;
    const kind = lead || additional?.[sh?"77:0":unit.classId+":"+unit.variant] || unit.kind;
    if (!kind || unit.npc || unit.event != null) continue;
    if (["extra_beehive","extra_penitente"].includes(kind) && unit.fixed) {
      actors.push({kind,x:unit.x,y:-unit.y,space:"height",optional:true});
      continue;
    }
    const pos = placed.get(index);
    const count=timing?Math.max(1,unit.count):1;
    const wait=timing?.waitFrames[index]??Math.min(180,unit.delay_frames||0);
    const interval=timing?.effectiveIntervalFrames[index]??0;
    for (let i=0;i<count;i++) {
      // The lowest surface in a shaft is the exit trigger's catch plane.
      // The flying units in these rooms have explicit OEB positions.
      const airborne=!!shaft && unit.fixed && ["gargoyle","extra_gargoyle","extra_gyrodwarf","extra_elemental_b","extra_elemental_f"].includes(kind);
      const fixedFloor=nest && unit.fixed && (sh || unit.classId===77);
      const x = Math.max(bounds.x1+40, Math.min(bounds.x2-40,
        airborne || fixedFloor ? unit.x : pos?.x ?? from+span*(0.37+0.09*(actors.length%4))));
      (sh?late:actors).push({kind,x,y:airborne||fixedFloor?-unit.y:floorAt(x),
        airborne,...(fixedFloor?{fixedFloor:true}:{}),space:"height",wave:unit.wave,
        classKey:unit.classId+":"+unit.variant,level:timing?.units[index],
        delay_frames:wait+i*(interval?interval+1:0)});
    }
  }
  return actors.concat(late);
}

// Kind 8 is stored at sub-pixel precision. A door can be slightly outside
// its segment. Use the endpoint, never extrapolate a slope beyond it.
function nearestFloor(lines,x,ceiling=Infinity) {
    let ground = 0, nearest = Infinity;
    for (const [a,b,c,d] of lines) {
      const u = Math.max(a,Math.min(c,x));
      const distance = Math.abs(u-x);
      if (distance > nearest) continue;
      const h = -b-(u-a)*(d-b)/(c-a);
      // Never project an adjacent cliff onto empty space below its lip.
      if (distance>2 && h>ceiling) continue;
      ground = distance === nearest ? Math.min(ground,h) : h;
      nearest = distance;
    }
    return ground;
}
export function floorMap(rows) {
  const lines = rows.filter(([a,b,c,d]) => c-a >= 1 && Math.abs(b-d) <= 1.5*(c-a));
  return x=>nearestFloor(lines,x);
}

export function terrain({floors,floorTypes}, bounds, portals=[],arrivals) {
  const base = floors.filter(([a,b,c,d],i) => (floorTypes[i]&3)===0 &&
    c-a>=1 && Math.abs(b-d)<=1.5*(c-a));
  const ground = floorMap(base.length ? base : floors.filter((_,i)=>(floorTypes[i]&3)===1));
  // Some non-looping rooms have a walkable span outside the viewport rect.
  // Only override the projection if the raw point lands on that span.
  const anchored = p => Number.isFinite(p.rawX) && base.some(([a,b,c,d]) =>
    p.rawX>=a-1 && p.rawX<=c+1 && Math.abs(p.y-b-(p.rawX-a)*(d-b)/(c-a))<2);
  const portalX = p => arrivals?.[p.id]?.x ?? (anchored(p) ? p.rawX : p.x);
  if (portals.some(anchored)) {
    const x1=Math.min(...base.map(r=>r[0])), x2=Math.max(...base.map(r=>r[2]));
    if (x2-x1>80 && portals.every(p=>portalX(p)>=x1-1 && portalX(p)<=x2+1)) bounds={x1,x2};
  }
  // Camera bounds may stop short of the final sloped face. Only expand
  // for a projected, supported entrance from this stage (e.g. Volkenon).
  if (arrivals) for (const p of Object.values(arrivals)) {
    if (p.type>2 || p.floor==null || p.rawX!=null) continue;
    if (p.x<bounds.x1 || p.x>bounds.x2)
      bounds={x1:Math.min(bounds.x1,p.x),x2:Math.max(bounds.x2,p.x)};
  }
  // Kind 8 type 2 is a side face (813a6e84), never a ramp. Resolve
  // horizontal travel before asking which floor supports the new foot.
  // Screen Y runs downwards. The face normal is (d-b, a-c), so a wall
  // rising to the right blocks rightward motion. Do not shrink the camera
  // rectangle or block a jump that clears the top of a short wall.
  // Volkenon Area08_14/18/19 export the camera-section seam as two type-2
  // faces at the same x, stored in opposite directions with zero thickness.
  // They cover the whole stage height and cut an otherwise continuous floor,
  // so they are region boundaries, not physical walls.
  // Exact signature: kind8 flags 0x12 = Wall(bit1)+RadarOff(bit4), mirrored
  // pair at the same x. In the original OSB these sit next to the only named
  // kind14 "Y01" container (Area08_14/18/19); plain walls are 0x02.
  const seams=new Set(), vertical=[];
  for (let i=0;i<floors.length;i++) {
    const [a,b,c,d]=floors[i];
    if ((floorTypes[i]&3)===2 && (floorTypes[i]&0x13)===0x12 &&
        Math.abs(c-a)<1 && Math.abs(d-b)>400) vertical.push(i);
  }
  for (const i of vertical) for (const j of vertical) {
    if (i>=j) continue;
    const [a,b,,d]=floors[i], [a2,b2,,d2]=floors[j];
    if (Math.abs(a-a2)<1 && Math.abs(b-d2)<1 && Math.abs(d-b2)<1) {seams.add(i);seams.add(j);}
  }
  const walls=[];
  for (const [i,[a,b,c,d]] of floors.entries()) {
    if ((floorTypes[i]&3)!==2 || seams.has(i)) continue;
    const dx=c-a,dy=d-b,length=Math.hypot(dx,dy);
    if (Math.abs(dy)<=Math.abs(dx)) continue;
    walls.push({a,b,nx:dy/length,ny:-dx/length,length});
  }
  // 812dc97a, 813a4fa6. Test the body circle against the finite face,
  // then solve along X at the requested height. Never modify foot Y.
  function slide(from,to,height,radius,oldHeight=height) {
    if (!walls.length) return to;
    for (let attempt=0;attempt<3;attempt++) {
      const before=to;
      for (const {a,b,nx,ny,length} of walls) {
        const x=to-a,y=-height-radius-b;
        const dist=nx*x+ny*y,along=nx*y-ny*x;
        if (dist>radius || along<0 || along>length) continue;
        if (nx*(from-a)+ny*(-oldHeight-radius-b)<0) continue;
        to+=(radius-dist)/nx+Math.sign(nx)*.01;
      }
      if (to===before) break;
    }
    return to;
  }
  const platforms = floors.filter(([a,b,c,d],i)=>(floorTypes[i]&3)===1 &&
    c-a>=1 && Math.abs(b-d)<=1.5*(c-a));
  // A factory floor and the catch floor below it can both be type 0.
  // Select the highest face reachable from above, keeping ground() as
  // the lower envelope for spawning at unknown heights and dropping down.
  const lines = [...base,...platforms];
  const support = (x,previous,drop=false) => {
    const lower = base.length ? nearestFloor(base,x,previous+0.5) : ground(x);
    if (drop) return lower;
    // An extrapolated cliff top can be higher than a genuine platform
    // below the player. Prefer an actual supporting segment (OSW 172).
    let h = -Infinity;
    for (const [a,b,c,d] of lines) {
      if (x<a-2 || x>c+2) continue;
      const y = -b-(Math.max(a,Math.min(c,x))-a)*(d-b)/(c-a);
      if (previous>=y-0.5 && y>h) h=y;
    }
    return h===-Infinity ? lower : h;
  };
  const doorHeight = p => {
    const x=portalX(p);
    if (!Number.isFinite(x) || !Number.isFinite(p.y)) return null;
    // Only use the original vertical coordinate when a floor supports it.
    const found=lines.some(([a,b,c,d])=>x>=a-2 && x<=c+2 &&
      Math.abs(p.y-b-(Math.max(a,Math.min(c,x))-a)*(d-b)/(c-a))<=2);
    const row=arrivals?.[p.id];
    return found ? -p.y : row?.type<=2 ? row.floor : null;
  };
  return {ground,bounds,portalX,doorHeight,support,slide,hasPlatforms:platforms.length>0};
}


// OSB CheckPos uses screen Y. Simulation heights are positive upwards.
export function entryPose(row,clamp) {
  const airborne=row.type===4;
  return {x:clamp(row.x+row.dx), y:airborne?-row.y:row.floor, facing:row.face, airborne};
}
export function reachesFall(row,x,height,loopWidth=0) {
  if (!row || row.type!==3 || height> -row.y) return false;
  let dx=Math.abs(x-row.x);
  if (loopWidth>0) {dx%=loopWidth;dx=Math.min(dx,loopWidth-dx);}
  return dx<=row.param;
}
