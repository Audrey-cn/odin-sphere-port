// B / 网页适配: present two 60 Hz samples, never integrate display values.
// Only numbers survive in the snapshots. Three.Object3D.id identifies the
// drawable, not the spell/type id. A new owner of a recycled drawable gets a
// fresh birth number. Weak maps never keep dead actors or old rooms alive.
export const DEFAULT_STEP_HZ = 60;

const ID=0, BIRTH=1, X=2, Y=3, FROM=4, STRIDE=5;

export function createInterp({sample,stepHz=DEFAULT_STEP_HZ}={}) {
  if (typeof sample!=="function") throw TypeError("createInterp requires sample(track)");
  const births=new WeakMap(), slots=new WeakMap(), positions=[];
  let generation=0, count=0, previousCount=0, steps=0, lastAlpha=null;
  let prev=new Float64Array(STRIDE*16),curr=new Float64Array(prev.length);
  let changed=new Uint32Array(curr.length/STRIDE);
  let drawing=false;

  function track(owner,node) {
    if (count*STRIDE===curr.length) {
      const larger=new Float64Array(curr.length*2);
      larger.set(curr);
      curr=larger;
      if (changed.length<count*2) changed=new Uint32Array(count*2);
    }
    let birth=births.get(owner);
    if (birth===undefined) births.set(owner,birth=++generation);
    const i=count*STRIDE, old=slots.get(node);
    const pos=positions[count++]=node.position;
    curr[i+ID]=node.id;
    curr[i+BIRTH]=birth;
    curr[i+X]=pos.x;
    curr[i+Y]=pos.y;
    // Index is only a hint: survivors may move, arrays can swap members
    // without changing length, and a slot can already belong to a new birth.
    curr[i+FROM]=old!==undefined && old<previousCount*STRIDE &&
      prev[old+ID]===node.id && prev[old+BIRTH]===birth ? old : -1;
    slots.set(node,i);
  }

  function capture() {
    if (drawing) throw Error("cannot sample a display pose");
    const swap=prev; prev=curr; curr=swap;
    previousCount=count;
    count=0;
    sample(track);
    positions.length=count;
    steps++;
  }

  function reset() {
    if (drawing) throw Error("cannot reset during presentation");
    // Room changes and warps may precede the next assignment to the actor's
    // model. Do not sample that stale model; snap the first new capture.
    positions.length=count=steps=0;
    lastAlpha=null;
  }

  function render(acc,draw) {
    if (drawing) throw Error("nested interpolation");
    const alpha=Math.max(0,Math.min(1,acc*stepHz));
    lastAlpha=alpha;
    steps=0;
    let n=0;
    drawing=true;
    try {
      for (let j=0;j<count;j++) {
        const i=j*STRIDE,old=curr[i+FROM];
        if (old<0) continue;
        const pos=positions[j];
        // A resize/teleport between capture and presentation wins.
        if (pos.x!==curr[i+X] || pos.y!==curr[i+Y]) continue;
        changed[n++]=j;
        pos.x=prev[old+X]+(curr[i+X]-prev[old+X])*alpha;
        pos.y=prev[old+Y]+(curr[i+Y]-prev[old+Y])*alpha;
      }
      draw();
    } finally {
      // Synchronous transaction: restore exact doubles even when drawing
      // or parallax throws, before the next fixed step or input callback.
      while (n) {
        const j=changed[--n],i=j*STRIDE,pos=positions[j];
        pos.x=curr[i+X];
        pos.y=curr[i+Y];
      }
      drawing=false;
    }
  }

  return {capture,reset,render,state() {
    return {steps,alpha:lastAlpha,alphaReady:lastAlpha!==null,stepHz};
  }};
}
