#!/usr/bin/env node
import {openGame} from "./playtest_browser.mjs";
import assert from "node:assert/strict";
const b=await openGame({freezeAtStart:true});
try {
  for(const hero of ["gwen","cornelius","mercedes","oswald","velvet"]){
    await b.go("?practice=1&scene=none&char="+hero);
    const seen=await b.ev(`(()=>{
      const t=__test,seen=[];
      function reset(){t.reset();t.clearEnemies();t.clearProps();t.place(-200);t.advance(1,false)}
      const hold=(code,v=true)=>t.setKey(code,v);
      const advance=n=>t.advance(n,false);
      const check=(...allowed)=>{
        let m=t.motion();
        if (!allowed.includes(m.name) || m.layers<1 || m.hidden) throw Error(JSON.stringify([allowed,m]));
        seen.push(m.name);
      };
      reset();
      hold("Space");advance(9);hold("Space",false);advance(2);hold("Space");
      advance(3);check("DOUBLE_JUMP");
      hold("Space",false);advance(2);hold("Space");advance(2);
      if ("${hero}"==="velvet") check("CHAIN_JUMP");
      reset();
      hold("KeyL");const after=advance(12);
      check("DODGE");
      if (after.x===-200) throw Error("stationary dodge");
      hold("KeyL",false);advance(70);check("IDLE");
      reset();
      hold("Space");advance(5);hold("KeyL");advance(2);check("AIR_DODGE");
      reset();
      hold("ArrowDown");hold("KeyJ");advance(3);hold("KeyJ",false);advance(6);
      check("SLIDE");
      let contact=t.motion().hit;
      for(let k=0;k<15;k++){advance(1);contact+=t.motion().hit}
      if (!contact) throw Error("missing slide contact");
      reset();
      if ("${hero}"!=="mercedes") {
        hold("ArrowUp");hold("KeyJ");advance(6);check("UP_ATTACK");
        reset();
        hold("ArrowDown");hold("KeyJ");advance(82);check("CHARGE_START");
        hold("KeyJ",false);advance(3);check("CHARGE","CHARGE2","CHARGE3");
      }
      reset();
      if (["gwen","oswald","cornelius"].includes("${hero}")) {
        hold("ArrowRight");hold("KeyJ");advance(19);check("DASH_ATTACK");
      }
      if ("${hero}"==="mercedes") {
        t.place(-600);hold("Space");advance(55);check("FLY_IDLE");
        hold("ArrowRight");advance(6);check("FLY_MOVE");
        hold("KeyJ");advance(1);check("FLY_ATTACK");
        if (!t.motion().bolts) throw Error("missing air projectile");
      }
      if ("${hero}"==="gwen") {
        reset();hold("Space");advance(22);check("GLIDE_START","GLIDE");
        hold("KeyJ");advance(4);check("GLIDE_ATTACK_START");
      }
      if ("${hero}"==="cornelius") {
        reset();hold("Space");advance(21);check("GLIDE");hold("Space",false);advance(10);check("GLIDE");hold("ArrowRight");hold("KeyJ");advance(16);check("SPIN");
      }
      return seen;
    })()`);
    console.log("PASS",hero,seen.join(" "));
  }
  assert.deepEqual(b.errors,[]);
} finally {await b.close();}
