// DOM events can both start and end between two 60 Hz samples. Latch the
// leading edge of a logical button, not each alias or each physical owner.
const groups={
  attack:["KeyJ","KeyZ","KeyX"],guard:["KeyK","ShiftLeft","ShiftRight"],
  jump:["Space"],dodge:["KeyL"],down:["ArrowDown","KeyS"]
};
const action=new Map(Object.entries(groups).flatMap(([name,codes])=>codes.map(c=>[c,name])));
export class Commands {
  constructor(keys) {
    this.keys=keys;
    this.clear();
  }
  clear() {
    this.edges={};
    this.pending={};
    this.nextJump=null;
  }
  held(name) {return groups[name].some(code=>this.keys[code]);}
  set(code,down,cancelled,dir,vertical) {
    const name=action.get(code);
    if (name && down && !this.held(name)) this.pending[name]={dir,vertical};
    this.keys[code]=down;
    if (name && cancelled && !this.held(name)) delete this.pending[name];
  }
  steer(dir,vertical) {
    // A modifier may arrive second and be released before the next tick.
    for (const [name,edge] of Object.entries(this.pending)) {
      if (this.held(name)) Object.assign(edge,{dir,vertical});
    }
  }
  sample() {
    this.edges=this.pending;
    this.pending={};
  }
  afterSwing(remaining,limit,cast) {
    // Port convenience. A late jump may wait for the authored release
    // marker of this stroke. Never replay it after a new stroke or modal.
    const fresh=this.edges;
    if (fresh.attack || fresh.dodge || fresh.guard || cast || remaining>=limit) this.nextJump=null;
    else if (remaining>0 && fresh.jump) this.nextJump=fresh.jump;
    if (remaining<=0 && this.nextJump) {
      fresh.jump??=this.nextJump;
      this.nextJump=null;
    }
  }
  pressed(name) {return !!this.edges[name];}
  active(name) {return this.held(name) || this.pressed(name);}
  consumeAttack() {
    const edge=this.edges.attack;
    if (!edge || edge.consumed) return false;
    edge.consumed=true;
    return true;
  }
  // Prefer live direction, including a second key pushed in the same tick.
  // Opposite directions held together are neutral. If a chord was already
  // released, use the direction that accompanied its leading edge.
  axes(dir,vertical) {
    const edge=this.edges.attack || this.edges.jump || this.edges.dodge || this.edges.guard;
    const k=this.keys;
    return {
      dir:k.KeyA || k.KeyD || k.ArrowLeft || k.ArrowRight?dir:edge?.dir??0,
      vertical:k.KeyW || k.KeyS || k.ArrowUp || k.ArrowDown?vertical:edge?.vertical??0
    };
  }
}
