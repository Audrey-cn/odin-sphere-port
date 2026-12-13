// Door labels are local to each section. Save bits, unlike labels, are
// unique across all chapter registries. See docs/99.
import {keyRoute} from "./keys.js";

export function migrateGates(route,hero,locks,bag,visited) {
  // In the old graph the far end of every locked edge is unreachable
  // without crossing that edge. Keep completed crossings on old saves.
  for (const rows of Object.values(locks.doors[hero]))
    for (const lock of Object.values(rows)) if (visited.has(lock.target)) bag.gates[lock.flag]=true;
  // Previous saves delivered key items immediately. Restore only documented
  // grants, never uncollected chest contents or guessed inventory.
  const earned={};
  for (const [node,rows] of Object.entries(locks.sources[hero])) {
    const room=route.scenes[node];
    for (const s of rows) {
      const key=s.saveFlag==null?room.oeb+"#"+s.unitIndex:"flag"+s.saveFlag;
      if (s.kind==="reward" && bag.rewards[room.oeb] ||
          s.kind==="chest" && bag.opened[key]?.some(r=>r.id===s.id && r.count===0)) {
        earned[s.id]=(earned[s.id]||0)+s.count;
      }
    }
  }
  for (const [id,n] of Object.entries(earned)) bag.carried[id]=Math.max(n,bag.carried[id]||0);
}

export function routeAdvice(route,hero,node,locks,bag) {
  const walk=keyRoute(route,hero,node,locks,bag);
  if (!walk) return {blocked:true};
  const task=walk.take.find(r=>r.node===node && r.kind!=="reward");
  return {target:walk.path[1],remaining:walk.path.length-1,task};
}

export function gateMessage(lock,bag,messages) {
  const {id,count}=lock;
  const ready=bag.carried[id]>=count;
  const text=messages[count>1?ready?742:741:ready?740:724+id-617];
  return text.replace("%s",bag.item(id).name).replace("%d",count)
    .replace("@#(33)","↑").replace("@#(0)","F");
}
