// State 17 covers startup, idle, turn and release. State 18 supplies the
// impact clip. The bake cuts non-looping phases at the FMBS 0x2000 marker.
import {rumble} from "./input-mode.js";
const phase = (s,key) => (s.grounded?"":"AIR_")+key;
function once(a,s,key,then=()=>a.play(phase(s,"GUARD"))) {
  a.play(key,{loop:false,restart:true});
  a.onEnd=()=>{
    if (s.name==="GUARD" && a.animName===key) then();
  };
}

export function startGuard(a,s) {
  const key=phase(s,"GUARD_START");
  if (a.anims[key]) once(a,s,key);
  else a.play("GUARD"); // An older or missing optional technique pack.
}

export function holdGuard(a,s,held,dir,exit) {
  const key=a.animName;
  if (!a.anims.GUARD_START) return held;
  if (key.endsWith("GUARD_HIT")) return true;
  const ending=key.endsWith("GUARD_END") || key==="GUARD_LAND_END";
  if (!held) {
    if (dir && s.grounded) return false;
    if (!ending) once(a,s,phase(s,"GUARD_END"),exit);
  } else if (ending || key.startsWith("AIR_")===s.grounded) {
    // New press on a release frame must replace that frame's exit callback.
    startGuard(a,s);
  } else if (s.grounded && dir && dir!==s.facing && key!=="GUARD_TURN") {
    s.facing=dir;
    once(a,s,"GUARD_TURN");
  }
  return true;
}

export function landGuard(a,s,exit) {
  if (a.animName==="AIR_GUARD_END") {
    if (a.anims.GUARD_LAND_END) once(a,s,"GUARD_LAND_END",exit);
    else exit();
  } else if (a.anims.GUARD_LAND) once(a,s,"GUARD_LAND");
  else {
    a.onEnd=null;
    a.play("GUARD");
  }
}

export function blockHit(a,s,source,projectile,powers,drain) {
  // Normal RE accepts a rear hit. Face the source for the recoil pose.
  const direction=projectile?.vx ? -projectile.vx : source?.x-s.x;
  if (Number.isFinite(direction) && direction) {
    s.facing=Math.sign(direction);
    a.setFlip(s.facing);
  }
  if (projectile && powers && drain>0) powers.pp=Math.min(powers.maxPP,powers.pp+drain);
  rumble("block");
  const key=phase(s,"GUARD_HIT");
  if (a.anims[key]) once(a,s,key);
}
