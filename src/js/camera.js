// Ordinary player camera, one update per 60 Hz step. See docs/110.
// Follow the actor's physical origin in Y-up world units, independently of
// the viewport. Clamp the *displayed* camera afterwards, never this state.
const EPS=2**-23;
const clamp=(x,min,max)=>Math.max(min,Math.min(max,x));
const flatFloor=()=>0;
const linearX=(_,x)=>x;
const none=[];

export function reset(p,settled=true) {
  const x=Number.isFinite(p.x)?p.x:0;
  const y=Number.isFinite(p.y)?p.y:0;
  // Native room setup starts at the player (0x813b4140). Our direct room
  // entry can skip the lead-in during which the standing height settles.
  return {x,y:y+(settled?150:0),last:x,mode:-1,dir:0,face:0,
    lead:0,from:0,to:0,t:0,boost:1,prevGround:false,hold:0,eta:0,mix:0};
}

function ease(t,T,A,D) {
  // 0x813c8c30. Normalize the integral of a trapezoidal velocity profile.
  if (t<=0) return 0;
  if (t>=T) return 1;
  const k=1/(2*T-A-D);
  if (t<=A) return t*t*k/A;
  if (t<=T-D) return (2*t-A)*k;
  return 1-(T-t)**2*k/D;
}

function changed(c,p,face,vx,enemies,near) {
  // 0x81323240..37e4. Enter target mode for a close enemy or when
  // approaching a distant one. Prefer the nearest two priority actors.
  if (c.mode<0) { c.mode=0; return true; }
  let left=false,right=false,farLeft=false,farRight=false;
  let first,second,d1=Infinity,d2=Infinity;
  for (const e of enemies) {
    if (!Number.isFinite(e?.x) || e.hp<=0 || e.anim?.group?.visible===false) continue;
    const dx=near(p.x,e.x)-p.x;
    if (e.priority??e.boss) {
      const dy=Number.isFinite(e.y) ? e.y-p.y : 0;
      const d=dx*dx+dy*dy;
      if (d<d1) { d2=d1; second=first; d1=d; first=dx; }
      else if (d<d2) { d2=d; second=dx; }
    }
    if (Math.abs(dx)>2000) continue;
    if (dx>1000) farRight=true;
    else if (dx>0) right=true;
    else if (dx< -1000) farLeft=true;
    else left=true;
  }
  if (!c.mode) {
    if (left || right || (farLeft && vx<0) || (farRight && vx>0)) {
      c.mode=1;
      return true;
    }
    return face*c.face<0;
  }
  if (!left && !right && !farLeft && !farRight) {
    c.mode=0;
    return true;
  }
  let dir=0;
  if (second!==undefined) {
    if (Math.abs(first)<1000 && Math.abs(second)<1000)
      dir=first>0 && second>0 ? 1 : first<=0 && second<=0 ? -1 : 0;
  } else if (first!==undefined && Math.abs(first)<1000) dir=first>0?1:-1;
  else if (left!==right) dir=left?-1:1;
  else if (!left && farLeft!==farRight) dir=farLeft?-1:1;
  const moved=c.dir!==dir;
  c.dir=dir;
  return moved;
}

function landing(p,vx,vy,support) {
  // 0x81322fc6. Predict a fall from the current height even on the way up.
  let x=p.x,y=p.y,down=Math.max(0,-vy);
  for (let i=0;i<38;i++) {
    down+=.7;
    const ground=support(x,y);
    if (Number.isFinite(ground) && Math.abs(y-ground)<down) return i;
    x+=vx;
    y-=down;
  }
  return -1;
}

function height(c,p,vx,vy,zoom,support) {
  // 0x8132397e..3bce. Don't point farther down on a transient gap or
  // when the character is already descending toward a previous floor.
  if (p.grounded) c.eta=c.hold=0;
  else {
    const n=landing(p,vx,vy,support);
    if (c.hold<180 && (n===-1 || (vy<0 && n>c.eta))) c.hold++;
    else { c.hold=0; c.eta=n; }
  }
  const delta=(c.eta<0?1:c.eta/38)-c.mix;
  const limit=c.prevGround ? .005 : .2;
  if (Math.abs(.99*delta)>=EPS) c.mix+=clamp(.99*delta,-limit,limit);
  return 150*(1-c.mix)+100*(clamp(zoom,.7,1)-.7)*c.mix;
}

// p.vy is world units per second. vx, if supplied, is per step. A wrapped
// map supplies near(origin,x), returning the image of x closest to origin.
export function follow(c,p,{zoom=1,mercedes=false,noRange=false,noLead=false,
  advance=false,instant=false,vx,wall=false,support=flatFloor,enemies=none,
  near=linearX,action7=false}={}) {
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return c;
  if (!Number.isFinite(zoom) || zoom<EPS) zoom=1;
  const face=Math.sign(p.facing)||c.face||1;
  const dx=p.x-near(p.x,c.last),speed=Math.abs(dx);
  const vy=Number.isFinite(p.vy)?p.vy/60:0;
  if (!Number.isFinite(vx)) vx=dx;
  c.last=p.x;

  const amp=(mercedes && !noRange ? 220 : 88)/zoom;
  if (changed(c,p,face,vx,enemies,near)) {
    c.from=c.lead;
    c.t=0;
    c.boost=1;
    c.to=amp*(c.mode===1?c.dir:face);
  }
  c.face=face;
  if (noLead) c.to=0;
  const w=mercedes ? ease(c.t,300,2,250) : ease(c.t,200,2,196);
  c.lead=c.from*(1-w)+c.to*w;
  c.boost+=speed*.01;
  if (c.t<EPS || (dx*face>0 && speed>=4) || advance) c.t+=1+c.boost;
  c.boost*=.98;

  // 0x81323cd6..3ea0. During a reversal do not chase a remote target
  // in the opposite direction to travel. 'instant' only snaps X.
  const x=near(p.x,c.x),ex=near(p.x,p.x+c.lead)-x;
  let k=.045;
  if (speed>=EPS && dx*ex>0) k=speed<1 ? .1 : Math.min(1,.1+.045*speed);
  if (Math.abs(ex)>60) k=Math.abs(ex)>amp && dx*ex<0 ? 0 : .1;
  if (action7) k=.1;
  c.x=near(p.x,x+(instant?ex:k*ex));

  // 0x81323ea0..402c. The minimum step is 0.45, limited by remaining
  // distance. In the air do not move against the vertical velocity.
  const ey=p.y+height(c,p,wall?0:vx,vy,zoom,support)-c.y;
  let ky=vy<0 ? .1 : .045;
  if (Math.abs(vy)>=EPS && vy*ey>0) ky=vy>0 ? .15 : Math.min(.4,.15-.25*vy/8);
  const step=Math.sign(ey)*Math.min(Math.abs(ey),Math.max(.45,Math.abs(ky*ey)));
  if (c.prevGround || step*vy>=0) c.y+=step;
  c.prevGround=!!p.grounded;
  return c;
}
