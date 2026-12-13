// Source pose frame, distance (world pixels) since the previous pose, foot plant.
// Only the gait clock is retimed. The art, hit frame indices and the simulation
// rate stay unchanged. The second list repeats from the clip's own loopStart.
// See docs/47 for the sole measurements and the differences from type 23 boxes.
const profiles = {
  gwen: {
    WALK: [[[9,14]], [[14,8,1],[43,47,1],[67,39]]],
    RUN: [[[4,14,1],[17,51],[21,14,1],[39,65],[43,18,1],[47,10]],
          [[59,65],[67,31,1],[79,61],[83,20,1],[87,10]]],
  },
  cornelius: {
    WALK: [[[6,14,1]], [[33,52,1],[60,46,1]]],
    RUN: [[[16,69,1],[25,40],[38,54,1],[47,44],[50,15]],
          [[66,61,1],[69,26],[72,22],[75,11],[88,51,1],[91,10],[94,22],[97,27],[100,14]]],
  },
  mercedes: {
    // The first WALK pose holds a planted foot for 24 source frames.
    WALK: [[], [[24,12],[32,18],[35,9,1],[41,11]]],
    RUN: [[[17,56,1],[30,49],[44,54,1],[57,51],[63,22]],
          [[71,32,1],[84,50],[98,54,1],[111,51],[117,22]]],
  },
  oswald: {
    WALK: [[[21,42,1],[26,8]], [[51,50,1],[81,57,1],[86,8]]],
    RUN: [[[8,32,1],[23,65],[32,36,1],[43,75]],
          [[52,35,1],[63,66],[72,36,1],[83,75]]],
  },
  velvet: {
    WALK: [[[10,16],[18,11]], [[33,41,1],[41,30],[49,12]]],
    RUN: [[[3,10,1],[15,68],[27,48,1],[45,99],[54,34,1],[69,94],[75,16]],
          [[84,27,1],[96,95],[111,42,1],[123,94],[129,16]]],
  },
};

// A full clip can have many identical strides (hair, wings and cloak vary).
// Expand only the timing marks, never restart the whole animation each stride.
export function gait(hero, name, clip) {
  const [lead, cycle] = profiles[hero][name];
  const period = cycle.at(-1)[0] - clip.loopStart;
  if (period <= 0 || (clip.frames - clip.loopStart) % period)
    throw Error("动作循环不匹配 " + hero + "/" + name);
  const marks = lead.slice();
  for (let offset = 0; offset < clip.frames - clip.loopStart; offset += period) {
    for (const [frame, pixels, plant] of cycle) marks.push([frame+offset,pixels,plant]);
  }
  return (frame, pixels) => {
    const from = frame;
    let plant = false;
    // A single fixed step can cross a contact or the loop seam. Carry the
    // unused distance forward, without accumulating a second footstep clock.
    while (pixels > 1e-7) {
      const i = marks.findIndex(([end]) => end > frame);
      const [end, distance, contact] = marks[i];
      const rate = (end - (i ? marks[i-1][0] : 0)) / distance;
      const remaining = (end - frame) / rate;
      if (pixels < remaining - 1e-7) {
        frame += pixels * rate;
        break;
      }
      pixels -= remaining;
      frame = end === clip.frames ? clip.loopStart : end;
      if (contact) plant = true;
    }
    return {delta:frame - from + (frame < from ? clip.frames-clip.loopStart : 0),plant};
  };
}

export class Footwork {
  constructor(hero, anim, sound) {
    this.anim = anim;
    this.sound = sound;
    this.walk = gait(hero,"WALK",anim.anims.WALK);
    this.run = gait(hero,"RUN",anim.anims.RUN);
    // Oswald MOVE_1A contains a whole running loop after the 8-frame lead.
    // Its f8 body pose is the same as MOVE_2 f0. Do not replay that loop.
    this.lead = hero === "oswald" ? 8 : anim.anims.RUN_START.frames;
  }

  enter(name, previous, turn) {
    const a = this.anim;
    if (name === "IDLE") {
      const stop = previous === "RUN" ?
        (a.animName === "RUN" && a.anims.RUN_BRAKE ? "RUN_BRAKE" : "RUN_END") :
        previous === "WALK" && a.anims.WALK_END ? "WALK_END" : null;
      if (!stop) { a.play("IDLE"); return; }
      a.play(stop,{loop:false});
      a.onEnd = () => a.play("IDLE");
    } else if (turn && a.anims.TURN) {
      // TURN starts facing away and ends facing forward. The parent mirrors
      // the entire turn once, using the *destination* direction.
      a.play("TURN",{loop:false,restart:true});
      a.onEnd = () => this.enter(name,previous,false);
    } else if (name === "RUN") {
      a.play("RUN_START",{loop:false,restart:true});
      if (!a.soundTrack) this.sound("dash");
    } else a.play("WALK");
  }

  speed(walk, run) {
    const a = this.anim;
    if (a.animName === "TURN") return walk * .25;
    if (a.animName === "RUN_START") {
      const t = Math.min(1, a.frame / this.lead + .5/8);
      return walk + (run-walk)*t*t*(3-2*t);
    }
    return a.animName === "RUN" ? run : walk;
  }

  update(frames, pixels) {
    const a = this.anim, name = a.animName;
    if (a.anim===a.anims.B_RUN) {
      // B_MOVE_2 is a different gait (contact at 6, 18, 30, …, 78).
      // Its 15..78 loop cannot use MOVE_2's 43..83 distance table.
      const step=pixels/26;
      const start=a.frame;
      a.update(step);
      if (step>0) for (let at=18;at<=78;at+=12) {
        if (start<at && start+step>=at) a.soundTrack?.(name,5,6);
      }
      return;
    }
    if (a.anim===a.anims.B_RUN_START) {
      // The first 16 frames of B_MOVE_1A precede the B_MOVE_2 cycle.
      if (a.frame+frames>=16) a.play("RUN");
      else a.update(frames);
      return;
    }
    if (name === "WALK" || name === "RUN") {
      const sprint = name === "RUN";
      const {delta, plant} = (sprint ? this.run : this.walk)(a.frame,pixels);
      a.update(delta);
      if (!a.soundTrack && plant) this.sound(sprint ? "run" : "step");
    } else if (name === "RUN_START") {
      const delta = frames * this.lead / 8;
      if (a.frame + delta >= this.lead) a.play("RUN");
      else a.update(delta);
    } else if (name === "TURN") {
      a.update(frames * a.anim.frames / 6);
    } else if (name === "WALK_END" || name === "RUN_BRAKE") {
      a.update(frames * a.anim.frames / (name === "WALK_END" ? 9 : 16));
    } else a.update(frames);
  }
}
