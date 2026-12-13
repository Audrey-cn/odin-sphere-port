// Outside loop stages an actor can be alive without sealing the exits.
// OEB conditions belong to the spawn group. A chest opening or crossing a
// point can release a group while earlier actors are still on screen.
export class FieldGroups {
  constructor(spec,groups,x) {
    this.x=x;
    this.locked=false;
    this.waiting=[];
    for (const [index,entries] of groups.entries()) {
      if (entries?.length) this.waiting.push({index,entries,rule:spec.waves[index]});
    }
  }
  step(x,opened,wave,spawn) {
    const last=this.x;
    this.x=x;
    for (const group of this.waiting) {
      const {rule,index,entries}=group;
      if (group.sent || rule.unresolved) continue;
      if (rule.flags&2 && Math.min(last,x)<=rule.crossX && rule.crossX<=Math.max(last,x)) group.crossed=true;
      if (rule.flags&2 && !group.crossed) continue;
      if (rule.flags&4 && !Object.hasOwn(opened,"flag"+rule.saveFlag)) continue;
      if (rule.flags&1 && wave.alive+wave.pending>rule.enemyNum) continue;
      group.sent=true;
      if (rule.startLock) this.locked=true;
      wave.index=index;
      for (const entry of entries) spawn(entry);
    }
    const empty=!wave.alive && !wave.pending;
    if (empty && !wave.failed) {
      this.locked=false;
      wave.done=this.waiting.every(group=>group.sent);
    }
  }
}

export function battleLocked(wave) {
  if (!wave) return false;
  return wave.field ? wave.field.locked : !wave.done || !!wave.showResult;
}
