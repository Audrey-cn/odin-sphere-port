// Browser-side helper for playtest_door. Predict a route on the same floor
// segments as the game. Only key presses and fixed simulation steps move the
// player. The observed position after each landing overrides our prediction.
async function read(name) {
  const res=await fetch(new URL("../data/web/"+name+".json",document.baseURI));
  if (!res.ok) throw Error(name+" HTTP "+res.status);
  return res.json();
}

const second=26,maxFrames=180,bodyRadius=60;
function atDoor(p,g) { return Math.abs(p.x-g.x)<60 && Math.abs(p.y-g.height)<=95; }
function clamp(x,min,max) { return Math.max(min,Math.min(max,x)); }

// Both jump impulses are one tick long, from neutral. At the second launch
// horizontal velocity resets. In between, releasing coasts and reversing brakes.
function predict(start,target,map,p,chain) {
  const cap=p.JUMP_START_MINSPD_X, acc=p.JUMP_ADD_SPD_X;
  const {x1,x2}=map.bounds;
  const bound=v=>clamp(v,x1+bodyRadius+.01,x2-bodyRadius-.01);
  const keys=[];
  let {x,y}=start, vx=0, vy=0;
  for (let n=0;n<maxFrames;n++) {
    const oldX=x;
    let dir=0;
    const hanging=chain && n>=chain.hook && n<chain.release;
    if (n===0 || n===second) {
      vy=(n===0?p.JUMP_START_SPD_Y_LAND:p.JUMP_START_SPD_Y_AIR)*60;
      vx=0;
    } else if (chain) {
      dir=chain.keys[n]??0;
      if (n<chain.hook) vx=clamp(vx+dir*acc,-cap,cap);
      else if (hanging) {
        // Entry easing until the first frame when releasing is allowed.
        vy=vy>0 ? vy*.9-42 : vy*.1-30;
      } else if (n===chain.release) {
        vx=chain.face*p.CHAINMOVE_END_SPD_X;
        vy=-p.CHAINMOVE_END_SPD_Y*60;
      } else if (n>=chain.avoid-2 && n<chain.avoid) {
        vx=clamp(vx+dir*acc,-cap,cap);
      } else if (n>=chain.avoid) {
        if (n===chain.avoid) vy=p.AVOID_AIR_SPD_Y*60;
        vx=-chain.dodgeFace*p.AVOID_AIR_SPD_X*(1-p.AVOID_LAND_FLC)**(n-chain.avoid);
      }
      x=bound(x+vx);
    } else {
      const distance=target-x;
      dir=Math.sign(distance);
      if (dir*vx>0 && Math.abs(distance)<vx*vx/(2*acc)) dir=-dir;
      if (Math.abs(distance)<.51) dir=-Math.sign(vx);
      vx=clamp(vx+dir*acc,-cap,cap);
      x=bound(x+vx);
    }
    keys.push(dir);
    const previous=y;
    if (!hanging) vy-=(vy>0?p.JUMP_RISE_GRV:p.JUMP_FALL_GRV)*3600/60;
    y+=vy/60;
    // Same two finite-face tests as the game's airborne movement and
    // landing. Slide the projected position without cancelling momentum.
    const wanted=x;
    x=bound(map.slide(oldX,wanted,y,bodyRadius,previous));
    if (vy>0) continue;
    const floor=map.support(x,previous);
    if (y<=floor) {
      y=Math.min(previous+14,floor);
      x=bound(map.slide(oldX,wanted,y,bodyRadius,previous));
      return {x,y:Math.min(previous+14,map.support(x,previous)),keys,chain};
    }
  }
}

// Velvet can clear a larger lip by releasing her chain immediately, then
// cancelling the recovery and dodging at its apex. Fit the lateral run-up
// to the actual shelf. The second jump brakes to a stop facing the shelf.
function chainJump(start,x,map,p,face,turn) {
  const hook=second+Math.round(p.JUMP_START_SPD_Y_AIR/p.JUMP_RISE_GRV);
  const release=hook+p.CHAINMOVE_START_TIMING+1;
  const avoid=release+Math.floor(-p.CHAINMOVE_END_SPD_Y/p.JUMP_RISE_GRV);
  // Turn during the two free ticks before the dodge to clear a lip
  // from the inside. Braking reduces travel by one then two units.
  const dodgeFace=turn?-face:face;
  const carry=(avoid-release)*p.CHAINMOVE_END_SPD_X-(turn?3*p.JUMP_ADD_SPD_X:0)
    -face*dodgeFace*p.AVOID_AIR_SPD_X/p.AVOID_LAND_FLC;
  const need=(x-start.x)*face-carry;
  let distance=0;
  for (let ticks=0;ticks<second;ticks++) {
    distance+=Math.min(ticks*p.JUMP_ADD_SPD_X,p.JUMP_START_MINSPD_X);
    for (const side of [-1,1]) {
      const coast=Math.round((side*distance-need)/p.JUMP_ADD_SPD_X);
      if (coast<1 || second+1+coast>=hook) continue;
      const keys=Array(avoid).fill(0);
      keys.fill(side*face,second-ticks,second);
      keys[second+1]=-face;
      keys[second+1+coast]=face;
      if (turn) keys.fill(dodgeFace,avoid-2);
      return predict(start,x,map,p,{keys,face,dodgeFace,hook,release,avoid});
    }
  }
}

// The catch floor in Area53_11 is 704 units below its lowest ledge. A
// Cornelius double jump reaches only 430. Choose a real intermediate shelf
// reachable in one rising spin, aiming for the door itself on the last hop.
function spinTarget(start,goal,scene,map) {
  const {x1,x2}=map.bounds;
  const targets=[];
  const add=(x,height)=>{
    if (height-start.y<420 || height-start.y>920 || height>goal.height+60 ||
        Math.abs(x-start.x)>5400 || Math.abs(map.support(x,height+3)-height)>3) return;
    targets.push({x,height});
  };
  add(goal.x,goal.height);
  scene.floors.forEach(([a,b,c,d],i)=>{
    const left=Math.max(a,x1+40),right=Math.min(c,x2-40);
    if ((scene.floorTypes[i]&3)>1 || right-left<72) return;
    const x=(left+right)/2;
    add(x,-b-(x-a)*(d-b)/(c-a));
  });
  return targets.sort((a,b)=>Math.abs(a.x-goal.x)-Math.abs(b.x-goal.x))[0];
}

// A bounded best-first search. An edge is the first surface actually struck
// on descent, even if a different shelf was being aimed at. Quantise only
// the visited set, never the simulated positions or the physical segments.
function findPath(start,goal,map,p,shelves) {
  const queue=[{...start,path:[],cost:0}], seen=new Set();
  for (let i=0;queue.length && i<190;) {
    queue.sort((a,b)=>b.cost-a.cost);
    const here=queue.pop();
    if (atDoor(here,goal)) return here.path;
    const key=Math.round(here.x/42)+"/"+Math.round(here.y/28);
    if (seen.has(key) || here.path.length>=18) continue;
    seen.add(key);
    i++;
    const xs=new Set([clamp(goal.x,map.bounds.x1+40,map.bounds.x2-40),here.x]);
    for (let dx=60;dx<=720;dx+=60) {
      if (here.x-dx>=map.bounds.x1) xs.add(here.x-dx);
      if (here.x+dx<=map.bounds.x2) xs.add(here.x+dx);
    }
    const hits=Array.from(xs,x=>predict(here,x,map,p));
    for (const [x,y] of shelves) {
      if (Math.abs(x-here.x)>380 || y-here.y<420 || y-here.y>700) continue;
      const dir=Math.sign(x-here.x)||1;
      for (const [face,turn] of [[dir,false],[dir,true],[-dir,true]]) {
        const hit=chainJump(here,x,map,p,face,turn);
        if (hit && Math.abs(hit.y-y)<3) {hits.push(hit);break;}
      }
    }
    for (const hit of hits) {
      if (!hit || Math.abs(hit.y-here.y)>1600) continue;
      const path=here.path.concat(hit);
      if (atDoor(hit,goal)) return path;
      const cost=path.length+Math.abs(hit.y-goal.height)/235+Math.abs(hit.x-goal.x)/560;
      queue.push({x:hit.x,y:hit.y,path,cost});
    }
  }
}

async function approachHeight(t,goal,route,early) {
  let r=t.advance(0,false);
  const stats={steps:0,jumps:0,drops:0,flights:0,startY:Math.round(r.y)};
  const tick=()=>{
    stats.steps++;
    r=t.advance(1,false);
  };
  const key=(code,down)=>t.setKey(code,down);
  const steer=dir=>{key("ArrowLeft",dir<0);key("ArrowRight",dir>0);};
  const release=()=>{steer(0);key("Space",false);key("KeyS",false);key("KeyW",false);key("KeyJ",false);};
  const flying=()=>/^FL(Y|IGHT)/.test(t.motion().name);
  const settle=()=>{
    release();
    for (let n=0;n<maxFrames;n++) {
      const y=r.y;
      tick();
      if (r.grounded && r.state==="IDLE" && r.y===y) return;
    }
  };
  try {
    // A post-battle hover or a walk off an edge can leave the player above
    // the marker. Let the landing play out before choosing a jump.
    if (!early && (route.name!=="mercedes" || !flying())) {
      if (!r.grounded) stats.falls=1;
      settle();
    }
    if (route.name==="mercedes" && !atDoor(r,goal) && (goal.height>r.y || flying())) {
      if (!flying() && r.grounded) {
        key("Space",true);
        for (let n=0;n<32;n++) tick();
        key("Space",false);
      }
      if (flying()) {
        stats.flights++;
        const up=goal.height>r.y;
        key(up?"KeyW":"KeyS",true);
        for (let n=0;n<900 && flying() && (up?r.y<goal.height+12:r.y>goal.height+25);n++) tick();
        release();
        // An inclined side can push a vertical flight out from under
        // the upper shelf. Move over its lip before dropping out of flight.
        for (let n=0;up && n<180 && flying() && Math.abs(goal.x-r.x)>24;n++) {
          steer(Math.sign(goal.x-r.x));
          tick();
        }
        release();
        if (flying()) {key("Space",true);tick();}
        settle();
      }
    }
    if (r.grounded && r.y>goal.height+100) {
      stats.drops++;
      key("KeyS",true);
      key("Space",true);
      tick();
      key("Space",false);
      for (let n=0;n<maxFrames && !r.grounded && r.y>goal.height+50;n++) tick();
      settle();
    }
    if (r.grounded && !atDoor(r,goal)) {
      const [motion,movement,{terrain}]=await Promise.all([read("scenes/stage_motion"),read("movement"),
        import(new URL("./js/campaign.js",document.baseURI))]);
      const scene=motion.scenes[route.scene.toLowerCase()];
      const p={...movement.player,...movement.heroes[route.name],...movement.native?.[route.name]};
      const map=scene && terrain(scene,t.bounds());
      // Plan before walking off an isolated starting ledge, where walking
      // towards the door first would leave no route back from the catch floor.
      if (early && (!map || r.y-map.ground(r.x)<100)) return;
      const shelves=[];
      if (p.CHAINMOVE_END_SPD_X && scene) {
        scene.floors.forEach(([a,b,c,d],i)=>{
          if ((scene.floorTypes[i]&3)>1 || c-a<10 || Math.abs(b-d)>1.5*(c-a)) return;
          for (const x of [a+4,(a+c)/2,c-4]) shelves.push([x,-b-(x-a)*(d-b)/(c-a)]);
        });
      }
      for (let attempt=0;map && attempt<3 && !atDoor(r,goal);attempt++) {
        const path=findPath(r,goal,map,p,[]) || (shelves.length && findPath(r,goal,map,p,shelves));
        if (!path && !early && route.name==="cornelius" && stats.jumps<24) {
          const target=spinTarget(r,goal,scene,map);
          if (!target) break;
          const start=r.y,acc=p.GLIDE_ADDMOVE_X??.25;
          let vx=0,spinning=false;
          for (let i=0;i<second+24+(p.GLIDE_LIMIT_TIME??600);i++) {
            key("Space",i===0 || i===second);
            // Start a directional aerial attack 15 frames before the apex.
            // Holding Up before SPIN would select the upward slash instead.
            if (i===second+9) {
              steer(Math.sign(target.x-r.x)||1);
              key("KeyJ",true);
            }
            if (t.motion().name==="SPIN") {
              if (!spinning) stats.spins=(stats.spins||0)+1;
              spinning=true;
              key("KeyW",true);
              if (r.y>=target.height+8 && Math.abs(target.x-r.x)<16) break;
              steer(Math.sign(target.x-r.x-vx*Math.abs(vx)/(2*acc))||1);
            } else if (spinning || i>second+30) break;
            const x=r.x;
            tick();
            vx=r.x-x;
            if (i===0 && !r.grounded) stats.jumps++;
          }
          settle();
          if (!r.grounded || r.y<start+100) break;
          continue;
        }
        if (!path) break;
        if (early && !stats.steps) settle();
        for (const hit of path) {
          if (!r.grounded || stats.jumps>=24) break;
          const chain=hit.chain;
          for (let i=0;i<maxFrames;i++) {
            steer(hit.keys[i]??0);
            key("Space",i===0 || i===second || i===chain?.hook || i===chain?.release);
            if (chain) key("KeyL",i===chain.avoid-2 || i===chain.avoid);
            tick();
            if (i===0 && !r.grounded) stats.jumps++;
            if (i===chain?.hook && t.motion().name==="CHAIN_JUMP") stats.chains=(stats.chains||0)+1;
            if (i===chain?.avoid && t.motion().name==="AIR_DODGE") stats.dodges=(stats.dodges||0)+1;
            if (r.grounded) break;
          }
          settle();
          if (atDoor(r,goal) || Math.abs(hit.x-r.x)>1 || Math.abs(hit.y-r.y)>1) break;
        }
        if (!r.grounded || stats.jumps>=24) break;
      }
    }
    if (stats.steps) return stats;
  } finally {release();key("KeyL",false);}
}

// The local server serves /src and /data/web only. Include these helpers
// with the other scripted key presses in the isolated CDP evaluation.
export const heightScript=`const second=${second},maxFrames=${maxFrames},bodyRadius=${bodyRadius};\n`+
  [read,atDoor,clamp,predict,chainJump,spinTarget,findPath,approachHeight].join("\n");
