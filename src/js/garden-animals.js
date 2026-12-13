// OnMemory object numbers and state handlers are documented in docs/78.
// Persistent fields live on the garden row. A claimed drop belongs to one
// actor in this room only. It is looked up again by item and point on load.
const claims=new WeakMap();
const clip=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
const pose=(p,sheep,chick,hen)=>p.lamb?sheep:p.adult?hen:chick;
const ended=(p,a)=>p.time>=(a.anim.endFrame||a.anim.frames);

function roll(g,weights) {
  let n=Math.floor((g.random||Math.random)()*weights.reduce((sum,x)=>sum+x,0));
  for (let i=0;i<weights.length;i++) if ((n-=weights[i])<=0) return i;
  return weights.length-1;
}

function rest(g,p) {
  p.vx=p.vy=0;
  g.show(p,pose(p,150,73,83),"rest");
}

function walk(g,p) {
  g.show(p,pose(p,151,74,90),"walk");
}

function turn(g,p) {
  p.dir=-p.dir;
  if (p.chick) p.vx=0;
  g.show(p,pose(p,152,78,91),"turn");
}

function jump(g,p) {
  const c=g.cfg.params;
  p.vx=p.dir*Math.max(Math.abs(p.vx),p.lamb?c.sheepJumpX:c.chickenJumpX);
  p.vy=-(p.lamb?c.SHEEP_JUMP_Y:c.CHICKEN_JUMP_Y);
  g.show(p,pose(p,153,80,88),"jump");
}

function bounded(room,x) {
  const {x1,x2}=room.bounds;
  return x2-x1<=80?(x1+x2)/2:clip(x,x1+40,x2-40);
}

// The web terrain is piecewise linear. Walk slopes up to its 1.5 threshold,
// without snapping to a platform above or walking through a cliff.
function stepX(room,p,dx) {
  const x=bounded(room,p.x+dx),rise=Math.abs(x-p.x)*1.5+1;
  const y=room.support(x,p.y+rise);
  if (Math.abs(y-p.y)>rise) return false;
  p.x=x;p.y=y;
  return true;
}

function release(p,a) {
  if (a.food) claims.delete(a.food);
  delete a.food;
  delete p.goal;
}

function food(g,p,a) {
  const {room}=g;
  const valid=m=>m.drop.count>0 && m.drop.id>=1 && m.drop.id<=7 &&
    (!claims.has(m) || claims.get(m)===p);
  const same=m=>m.x===p.goal.x && m.y===p.goal.y && m.drop.id===p.goal.id;
  if (a.food) return valid(a.food) && same(a.food)?a.food:null;
  let best,dist=Infinity;
  for (const m of room.drops) {
    if (!valid(m) || (p.goal && !same(m))) continue;
    // +0xec8 in the original is a ground-layer check. With web floors
    // reject markers vertically separated from the walkable projection.
    const dx=Math.abs(p.x-m.x);
    if (Math.abs(p.y-m.y)>dx*1.5+1 ||
        Math.abs(room.support(m.x,p.y+dx*1.5+1)-m.y)>1) continue;
    const d=Math.hypot(dx,m.y-p.y);
    if (d<dist) {dist=d;best=m;}
  }
  if (best) {
    p.goal={id:best.drop.id,x:best.x,y:best.y};
    a.food=best;
    claims.set(best,p);
  }
  return best;
}

function feed(g,p,a,marker) {
  const c=g.cfg.params;
  if (!marker || p.time>=c.chaseLimit) {
    release(p,a);
    return rest(g,p);
  }
  const dx=marker.x-p.x;
  if (dx*p.dir<0) {
    p.vx=0;
    return turn(g,p);
  }
  if (p.phase!=="walk") walk(g,p);
  if (Math.abs(dx)<c.feedDistance) {
    p.vx=0;
    return g.show(p,p.adult?85:79,"pick");
  }
  const max=p.adult?c.chickenSpeed:c.chickSpeed;
  p.vx=clip(dx,-max,max);
  if (!stepX(g.room,p,p.vx)) {
    release(p,a);
    rest(g,p);
  }
}

function pick(g,p,a) {
  const c=g.cfg.params;
  if (p.goal) {
    const m=food(g,p,a);
    if (!m) {release(p,a);return rest(g,p);}
    if (p.time<(p.adult?c.chickenPick:c.chickPick)) {
      const x=m.x-p.dir*(p.adult?c.chickenBeak:c.chickBeak);
      stepX(g.room,p,clip(x-p.x,-1,1));
      return;
    }
    // Mutate the shared inventory/opened or garden drop, just as pickup
    // does. Saving the consumed count and cleared target together avoids
    // eating twice when reloading in the latter half of the peck.
    if (!--m.drop.count) {
      m.actor?.dispose();
      m.actor=null;
    }
    release(p,a);
    p.feeds=(p.feeds||0)+1;
    g.dirty=true;
  }
  if (!ended(p,a)) return;
  if (p.feeds<c.feeds) return rest(g,p);
  if (p.adult) g.show(p,86,"lay");
  else g.show(p,82,"molt");
}

function move(g,p,a) {
  const c=g.cfg.params;
  if (p.phase==="fall" || p.phase==="jump") {
    const x=bounded(g.room,p.x+p.vx);
    if (x!==p.x+p.vx) p.vx=0;
    p.x=x;
    const floor=g.room.support(x,p.y);
    p.y+=p.vy;
    p.vy-=p.lamb?c.SHEEP_JUMP_GRV:c.CHICKEN_JUMP_GRV;
    if (p.y<=floor && p.vy<0) {
      p.y=floor;p.vy=0;
      if (p.phase==="fall") rest(g,p);
      else walk(g,p);
    }
    return;
  }
  if (p.phase==="turn") {
    p.vx*=c.turnDrag;
    if (!stepX(g.room,p,p.vx)) p.vx=0;
    if (ended(p,a)) walk(g,p);
    return;
  }
  if (p.braking) {
    // 0x812a7a64. Hens and chicks decelerate before a roaming turn.
    // Facing a seed in state 100 uses its own immediate turn instead.
    p.vx*=c.turnDrag;
    if (!stepX(g.room,p,p.vx) || Math.abs(p.vx)<=.5) {
      delete p.braking;
      turn(g,p);
    }
    return;
  }
  if (p.chick && (p.goal || p.phase==="rest" || p.time>=c.walkMin)) {
    const m=food(g,p,a);
    if (m || p.goal) return feed(g,p,a,m);
  }
  if (p.phase==="rest") {
    if (p.time>=c.animalWait) {
      if (p.chick && roll(g,c.edgeRoll)===1) turn(g,p);
      else walk(g,p);
    }
    return;
  }
  if (p.chick && p.time<=(p.adult?c.chickenStart:c.chickStart)) return;
  const speed=pose(p,c.sheepSpeed,c.chickSpeed,c.chickenSpeed);
  p.vx=clip(p.vx+p.dir,-speed,speed);
  const x=p.x+p.vx;
  if (bounded(g.room,x)!==x || !stepX(g.room,p,p.vx)) {
    p.vx=0;
    return roll(g,c.edgeRoll)?jump(g,p):turn(g,p);
  }
  if (p.time>=c.walkMin && p.time%c.walkPeriod===0) {
    const choice=roll(g,c.walkRoll);
    if (p.chick && !choice) p.braking=true;
    else [turn,jump,rest][choice](g,p);
  }
}

export function animal(g,p,a) {
  const c=g.cfg.params;
  p.dir=p.dir===1?1:-1;
  p.vx??=0;p.vy??=0;
  if (p.phase==="egg") {
    if (p.time>=c.eggWait) g.show(p,g.cfg.rules[212].motions[0][1],"hatch");
  } else if (p.phase==="hatch" || p.phase==="molt") {
    if (ended(p,a)) {
      p.adult=p.phase==="molt";
      if (!p.adult) p.dir=-1;
      p.feeds=0;
      rest(g,p);
      g.dirty=true;
    }
  } else if (p.phase==="lay") {
    if (p.time===c.layFrame && p.feeds>=c.feeds) {
      p.feeds=0;
      g.drop({y:p.y+c.layY},212,p.x-p.dir*c.layX);
      g.dirty=true;
    }
    if (ended(p,a)) rest(g,p);
  } else if (p.phase==="pick") pick(g,p,a);
  else if (p.phase!=="end") move(g,p,a);
  a.setFlip(p.dir);
  a.group.position.set(p.x,p.y,0);
}

export function hitAnimal(g,p,a) {
  // 0x812a76c2 + 0x812dffea keep the chick at 1 HP on lethal contact.
  // Only fully grown hens and lambs yield meat.
  if (p.done || p.phase==="end" || !(p.lamb || (p.chick && p.adult))) return false;
  release(p,a);
  g.drop(p,g.cfg.rules[p.seed].item,p.x);
  g.show(p,p.lamb?154:89,"end");
  return true;
}
