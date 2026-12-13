// 60 Hz. Generated constants verified by tools/probe_combo.py --verify.
// [sB 1 impulse, sB 0 cancel, 0x2000 stop, speed, deceleration, neutral speed]
export const WINDOWS = {
  "inputWait": 10,
  "dashStart": 13,
  "rageBrake": [9,0.3],
  "velvetPost": [4,5,1,1,45,4],
  "gravity": {
    "gwen": [0.5,0.4],
    "cornelius": [0.6,0.45],
    "oswald": [0.7,0.55],
    "B_oswald": [0.7,0.55],
    "velvet": [0.7,0.55]
  },
  "gwen": {
    "ATTACK": [3,26,43,10,0.93,0],
    "ATTACK2": [6,33,51,10,0.93,0],
    "ATTACK3": [6,33,49,10.2,0.93,0],
    "AIR_ATTACK": [5,23,31,14.5,0.6,0],
    "AIR_ATTACK2": [8,30,37,14.5,0.6,0],
    "AIR_ATTACK3": [6,33,41,14.5,0.6,0],
    "ATTACK4": [11,42,62,10.4,0.93,0],
    "AIR_ATTACK4": [11,42,50,14.5,0.6,0]
  },
  "cornelius": {
    "ATTACK": [4,32,47,13,0.49,0],
    "ATTACK2": [4,34,49,13,0.49,0],
    "ATTACK3": [4,36,53,13,0.49,0],
    "AIR_ATTACK": [2,25,36,16.5,0.6,0],
    "AIR_ATTACK2": [2,25,36,16.5,0.6,0],
    "AIR_ATTACK3": [2,25,36,16.5,0.6,0],
    "ATTACK4": [2,44,55,13,0.49,0],
    "AIR_ATTACK4": [7,26,37,16.5,0.6,0]
  },
  "mercedes": {
    "ATTACK": [null,22,38,0,0,0],
    "ATTACK2": [null,22,38,0,0,0],
    "ATTACK3": [null,22,38,0,0,0],
    "AIR_ATTACK": [null,16,26,0,0,0],
    "AIR_ATTACK2": [null,16,26,0,0,0],
    "AIR_ATTACK3": [null,16,26,0,0,0]
  },
  "oswald": {
    "ATTACK": [5,23,32,18,0.9,0],
    "ATTACK2": [4,25,32,17,0.9,0],
    "ATTACK3": [5,29,39,16,0.9,0],
    "AIR_ATTACK": [4,30,46,16.5,0.6,0],
    "AIR_ATTACK2": [4,26,42,16.5,0.6,0],
    "AIR_ATTACK3": [4,26,42,16.5,0.6,0],
    "ATTACK4": [12,52,56,0,0,0],
    "AIR_ATTACK4": [12,41,58,16.5,0.6,0],
    "B_ATTACK": [4,18,24,25,0.1,0],
    "B_ATTACK2": [2,18,24,25,0.5,0],
    "B_ATTACK3": [2,18,24,25,0.5,0],
    "B_AIR_ATTACK": [4,19,40,16.5,0.6,0],
    "B_AIR_ATTACK2": [4,20,38,16.5,0.6,0],
    "B_AIR_ATTACK3": [4,20,38,16.5,0.6,0],
    "B_ATTACK4": [5,26,32,25,0.5,0],
    "B_AIR_ATTACK4": [3,29,41,16.5,0.6,0]
  },
  "velvet": {
    "ATTACK": [0,18,47,12.5,0.38,0],
    "ATTACK2": [2,27,55,12.5,0.38,0],
    "ATTACK3": [4,50,79,9.2,0.6,0],
    "AIR_ATTACK": [2,20,37,11,0.18,4.5],
    "AIR_ATTACK2": [6,24,42,11,0.18,4.5],
    "AIR_ATTACK3": [6,31,57,7.8,2.2,1],
    "ATTACK4": [4,67,84,10,0.38,0],
    "AIR_ATTACK4": [6,60,72,16.3,0.4,5.8],
    "ATTACK4_B": [6,50,67,0,0,0]
  }
};

export class Combo {
  begin(hero,clip,step,dir=0) {
    const [move,cancel,end,speed,brake,neutral]=WINDOWS[hero][clip];
    Object.assign(this,{hero,clip,step,move,cancel,end,speed,brake,neutral});
    this.vx=0;
    this.impulse=false;
    this.hitAt=null;
    this.until=-1;
    this.air=clip.includes("AIR_");
    this.direction=dir;
    this.gravity=this.air?WINDOWS.gravity[clip.startsWith("B_")?"B_"+hero:hero]:null;
    if (!step) this.chain={};
  }

  canCancel(frame) { return frame>=this.cancel; }

  // A separate press may link directly on contact. Holding attack is a
  // port convenience, repeated only on the authored recovery marker.
  request(frame,pressed,held) {
    const velvet=this.hero==="velvet", post=WINDOWS.velvetPost;
    const reserve=velvet && !this.air && this.step===2;
    if (pressed) {
      this.until=frame+(reserve?post[5]:WINDOWS.inputWait)-1;
      if (reserve && this.hitAt!==null && frame>post[4]-post[5] && frame<=post[4])
        this.until=post[4]+1;
    }
    if (this.canCancel(frame)) return held || frame<=this.until;
    if (frame>this.until || this.hitAt===null) return false;
    if (!velvet) return true;
    if (this.step<2) return frame>=this.hitAt+post[this.step+(this.air?2:0)];
    return reserve && frame>post[4];
  }

  connect(frame) {
    this.hitAt??=frame;
  }

  // These authored speeds are in world units / tick, not pixels / second.
  delta(frame,facing,dir) {
    if (this.move===null || frame<this.move) return 0;
    if (!this.impulse) {
      this.impulse=true;
      this.vx=this.direction || dir?this.speed:this.neutral;
    }
    const dx=facing*this.vx;
    const [switchAt,after]=WINDOWS.rageBrake;
    const brake=this.clip==="B_ATTACK" && frame>=switchAt?after:this.brake;
    if (this.hero==="gwen" && !this.air) this.vx*=brake;
    else this.vx=Math.max(0,this.vx-brake);
    return dx;
  }
}
