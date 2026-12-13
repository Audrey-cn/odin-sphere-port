// Execute directional input and the room's own interaction in a fixed-step browser.
import {practice,harvest} from "./playtest_lessons.mjs";
import {collectKeyChest} from "./playtest_keychest.mjs";
import {heightScript} from "./playtest_height.mjs";

export async function activateDoor(b,id,{collectRewards=false,approachOnly=false,chestId=0,visitHarvest,afterBattle}={}) {
  const drills=collectRewards && await b.ev("!!__test.wave()?.drill") ? await practice(b) : null;
  const result=await b.ev(`(async()=>{
      const t=window.__test;
      const route=t.route(), goal=route.actions.find(m=>m.id===${JSON.stringify(id)});
      if (!goal) throw Error("unknown door "+JSON.stringify(route));
      const shooter=route.name==="mercedes";
      let prevDir=0,overshot=false,dropping=false;
      const move=(dir,attack=false,drop=false)=>{
        // Down + attack is a sustained charge. Release attack before dropping
        // through a platform, and release down before starting the next swing.
        if (!attack) t.setKey("KeyJ",false);
        t.setKey("KeyS",drop && !attack);
        if (dropping || (drop && !attack && t.onPlatform())) {
          dropping=drop && !attack;
          t.setKey("Space",dropping);
        }
        if (!attack && dir && prevDir!==dir) {
          const key=dir>0?"ArrowRight":"ArrowLeft";
          t.setKey("ArrowRight",false); t.setKey("ArrowLeft",false);
          t.setKey(key,true); t.setKey(key,false);
        }
        prevDir=dir;
        t.setKey("ArrowRight",dir>0); t.setKey("ArrowLeft",dir<0);
        if (attack) t.setKey("KeyJ",true);
      };
      let r=t.advance(0,false), steps=0, climb, flight, checkedEntrance=false;
      const battle=!!t.wave() && !t.wave().field;
      const shaft=route.actions.find(m=>m.fall);
      let gapMap,gapMovement,defend=false,wallJumps=0;
      ${heightScript}
      // A fresh character entering a later chapter may need hundreds of
      // hits per enemy. Scale the cap for large groups without changing the
      // independent no-progress guard, damage, level or room-clear checks.
      const spawns=t.objective().spawns;
      // At minimum damage, a 583 HP soldier needs 583 separate contacts.
      // Allow one 60-tick attack cycle per point for a group of 600 HP foes.
      // A passable field wave can still KO the hero: the respawn point may be
      // thousands of units back, so fund the walk by the room's own span.
      const span=Math.abs(goal.x-r.x);
      // A loop-stage gate at level 35 runs many waves; the 600 HP baseline
      // under-funded it and the last elemental survived at 283/1444.
      // BOT_BUDGET (B): each KO costs a full return walk; fund that instead
      // of a fixed multiple of the room span.
      const budget=18000+2400*spawns+(battle?Math.max(360000,1200*60*spawns):Math.floor(span*3));
      const koWalk=Math.floor(span*2);
      let lastProgress=0, signature="", nearest=Infinity, goalNearest=Infinity,
        nextDodge=0, nextGuard=0, dodgeX=null,
        fallNearest=Infinity, missed=0, loading=0, kos=0, wasKo=false;
      // Each KO adds one return walk, capped so a genuinely stuck loop still
      // fails; the base budget is not inflated for ordinary rooms.
      const limit=()=>budget+Math.min(kos,8)*koWalk;
      const trace=[];
      const stuck=reason=>Error(reason+" "+JSON.stringify({steps,budget,lastProgress,r,wave:t.wave(),route:t.route(),
        motion:t.motion(),hit:t.hitbox(),trace}));
      while (steps<limit()) {
        if (shaft && !goal.fall && t.route().switching) throw stuck("missed ledge");
        if (goal.fall && t.route().switching) {
          return {steps,battle,lift:false,fall:true,hp:r.hp,score:r.score};
        }
        const wave=t.wave();
        const lesson=route.chapter==="Tutorial" && t.lesson();
        if (lesson?.manual) {
          move(0);
          if (lesson.age>=68) for (const type of ["keydown","keyup"])
            document.body.dispatchEvent(new KeyboardEvent(type,{code:"Enter",key:"Enter",bubbles:true}));
          r=t.advance(20,false);steps+=20;continue;
        }
        if (wave?.failed) throw Error("wave load failed");
        if (wave?.done && t.rating()?.showing) {
          move(0);
          t.advance(180,false);t.advance(125,false);
          const confirm=document.getElementById("stageReward");
          if (!confirm) throw stuck("missing result");
          confirm.click();
          for (let i=0;i<800 && confirm.isConnected;i++) await new Promise(resolve=>setTimeout(resolve,10));
          if (confirm.isConnected) throw stuck("result did not close");
          r=t.advance(1,false);steps+=306;lastProgress=steps;
          if (${!!collectRewards}) {
            const chest=()=>t.inventory().objects.find(o=>o.reward);
            const box=chest();
            if (!box && !lesson) {if (${!!afterBattle}) return {steps,battle,provision:true,flight};continue;}
            if (!box) throw stuck("missing reward chest");
            const press=(key,n)=>{
              t.setKey(key,true);r=t.advance(n,false);t.setKey(key,false);steps+=n;
            };
            const walk=x=>{
              // One continuous walk. Repeated one-frame taps start a run
              // and can overshoot the chest or face away at the last tick.
              const step=Math.sign(x-r.x),code=step>0?"ArrowRight":"ArrowLeft";
              t.setKey(code,true);
              try {
                for (let n=0;n<900 && step*(x-r.x)>3;n++) {r=t.advance(1,false);steps++;}
              } finally {t.setKey(code,false);}
              r=t.advance(10,false);steps+=10;
            };
            walk(box.x+(box.x>r.x?-66:66));
            if ((box.x-r.x)*r.facing<0) press(box.x>r.x?"ArrowRight":"ArrowLeft",1);
            press("KeyJ",5);
            r=t.advance(84,false);steps+=84;
            if (!chest()?.opened && shooter) {
              t.setKey("KeyS",true);press("KeyJ",3);
              r=t.advance(8,false);t.setKey("KeyS",false);
              r=t.advance(55,false);steps+=63;
            }
            if (!chest()?.opened && !lesson) {if (${!!afterBattle}) return {steps,battle,provision:true,flight};continue;}
            if (!chest().opened) throw stuck("missed chest at "+JSON.stringify(box));
            walk(box.x-100);
            press("ArrowDown",4);
            t.setKey("ArrowDown",true);
            try {walk(box.x+100);} finally {t.setKey("ArrowDown",false);}
            lastProgress=steps;
            if (${!!afterBattle}) return {steps,battle,provision:true,flight};
          }
          continue;
        }
        const air=t.flight();
        if (air) {
          flight=air;
          // Delay firing to exercise the entire source timeline in long runs.
          const attack=air.boss?.hp>0 && air.at===air.total;
          const align=attack ? (air.boss.y1+air.boss.y2)/2-r.y-87 : 425-r.y;
          const n=1;
          t.setKey("KeyJ",!!attack);
          t.setKey("KeyW",align>16);
          t.setKey("KeyS",align< -16);
          r=t.advance(n,false);
          steps+=n;
          lastProgress=steps;
          if (!t.flight()) {
            t.setKey("KeyJ",false);t.setKey("KeyW",false);t.setKey("KeyS",false);
          }
          continue;
        }
        // Delayed spawns need simulation time. Once due, allow actual loads
        // to settle even if another enemy is alive. Otherwise a synchronous
        // test can accidentally postpone an entire group until the first kill.
        if (wave?.pending>t.objective().pending) {
          if (++loading>800) throw stuck("wave load timeout");
          await new Promise(resolve=>setTimeout(resolve,10));
          r=t.advance(0,false);
          continue;
        }
        // Take a clear exit past a patrol. The old glide-over heuristic was
        // preempting the avoid-frame crossing for Gwen/Cornelius and landing
        // inside the pack; the dodge run below replaces it.
        const lookingForChest=${Number(chestId)} || route.advice?.task?.kind==="chest";
        // A passable field wave is crossed with avoid frames, not farmed. The
        // old proximity trigger stopped the hero to trade with five goblins
        // and lost the whole health bar before reaching a fall door.
        if (wave?.field && !shaft) defend=!!lookingForChest;
        const free=wave?.field && !wave.locked && (!defend || !wave.alive && !wave.pending);
        const foe=free?null:r.enemies.filter(e=>e.hp>0 && !["extra_beehive","extra_penitente"].includes(e.kind)).sort((a,b)=>Math.abs(a.x-r.x)-Math.abs(b.x-r.x))[0];
        const dx=(foe?.x??goal.x)-r.x, distance=Math.abs(dx);
        const dy=foe ? foe.y-r.y : 0;
        // Avoid frames only matter next to a live enemy; dodging an empty
        // stretch overshoots the door and the hero cannot walk back.
        // 600 lets the crossing start before the pack's attack range; it is
        // still far below the thousands-of-units distance in the Mercedes
        // door room, so it does not dodge an empty stretch.
        const threat=r.enemies.some(e=>e.hp>0 && Math.abs(e.x-r.x)<600);
        // A new wave, spawn, hit, or best approach counts. Walking in
        // circles and repeated KOs do not keep a failed route alive.
        const key=[wave?.index,wave?.pending,wave?.alive,wave?.done,r.score].join("/");
        if (key!==signature) {signature=key;nearest=Infinity;missed=0;}
        if (distance<nearest) {nearest=distance;lastProgress=steps;}
        // A field wave you may walk past is not the progress metric: after a
        // KO the respawn can be thousands of units from the last enemy. Closing
        // on the door counts, and the respawn resets that best approach.
        if (r.state==="KO") {
          if (!wasKo) kos++;
          wasKo=true;
          goalNearest=Infinity;nearest=Infinity;fallNearest=Infinity;
        } else wasKo=false;
        if (free && !goal.fall) {
          const goalDistance=Math.abs(goal.x-r.x);
          if (goalDistance<goalNearest) {goalNearest=goalDistance;lastProgress=steps;}
        }
        if (steps-lastProgress>(wave?.pending && !wave.alive ? 12000:4800))
          throw stuck("no progress");
        const clear=(!wave || free || wave.done) && !t.fx().ko;
        // A telegraphed melee swing is much cheaper to block than to trade:
        // the front guard keeps only 10% of the hit. Hold the guard through
        // the active window, then resume attacking in the cooldown gap.
        // Without the health floor a guarding hero at 1 HP takes 0 forever.
        // Below 45 HP spend the remaining life attacking, then respawn full.
        // Guard when the foe's own attack reach covers us. attackRange comes
        // from enemy-ai (RANGE_S, docs/132); fall back to body contact+95.
        if (!clear && foe && foe.state==="ATTACK" &&
            distance<(foe.attackRange??((foe.contact??0)+95))+20 &&
            r.hp>=45 && r.grounded && steps>=nextGuard &&
            ["IDLE","WALK","RUN","GUARD"].includes(r.state) && !t.fx().ko) {
          move(0);
          t.setKey("KeyK",true);
          for (let n=0;n<26;n++) {r=t.advance(1,false);steps++;}
          t.setKey("KeyK",false);
          // Leave a window for the counter attack. A foe that stays in its
          // attack pose would otherwise be blocked forever at 0 damage.
          nextGuard=steps+30;
          continue;
        }
        if (clear && lesson?.locked) {move(0);return {steps,battle,plant:true};}
        if (clear && lookingForChest) {
          move(0);
          return {steps,battle,collect:${Number(chestId)}||route.advice.task.id};
        }
        if (clear && goal.fall) {
          // Drop through ledges in the real input path. No synthetic click.
          const end=goal.fall, dx=end.x-r.x;
          if (!gapMap) {
            const [motion,{terrain}]=await Promise.all([read("scenes/stage_motion"),
              import(new URL("./js/campaign.js",document.baseURI))]);
            gapMap=terrain(motion.scenes[route.scene.toLowerCase()],t.bounds());
          }
          // Approaching the opening is progress. The ordinary enemy/goal
          // meters do not cover this branch, so measure it here.
          const holeDistance=Math.abs(dx);
          if (holeDistance<fallNearest) {fallNearest=holeDistance;lastProgress=steps;}
          // This branch runs before the ordinary crossing code, so a passable
          // pack on the way to the hole needs its own avoid-frame run.
          if (wave?.field && !wave.locked && threat && holeDistance>180) {
            // Same AVOID_CANCEL_TIMING=4 cadence as the ordinary crossing.
            if (steps>=nextDodge && (dodgeX===null || Math.abs(r.x-dodgeX)>=20)) {
              move(Math.sign(dx));
              t.setKey("KeyL",true);
              r=t.advance(1,false);steps++;
              t.setKey("KeyL",false);
              nextDodge=steps+4;
              dodgeX=r.x;
              continue;
            }
            if (steps<nextDodge) {move(Math.sign(dx));r=t.advance(1,false);steps++;continue;}
          }
          // end.param is a broad authored tolerance (688 here). Walking to
          // the hole centre first is required; only then trust the support
          // probe, or the loop stands still 450 units away from the opening.
          const inside=Math.abs(dx)<=Math.min(40,end.param??40) &&
            gapMap.support(r.x,r.y+1,true)<=-end.y;
          move(inside?0:Math.sign(dx),false,inside);
          r=t.advance(8,false);steps+=8;
          if (inside && r.grounded && r.y> -end.y && !t.route().switching) {
            t.setKey("Space",true);r=t.advance(1,false);steps++;
            t.setKey("Space",false);
          }
          continue;
        }
        // In a shaft the base floor immediately leaves the room. Keep to
        // the shelves when the desired exit is across the gap. Aim for a
        // supported landing, allowing airborne patrols to move into reach.
        if (shaft && !goal.fall && !t.fx().ko) {
          if (!gapMap) {
            const [motion,movement,{terrain}]=await Promise.all([read("scenes/stage_motion"),read("movement"),
              import(new URL("./js/campaign.js",document.baseURI))]);
            gapMap=terrain(motion.scenes[route.scene.toLowerCase()],t.bounds());
            gapMovement={...movement.player,...movement.heroes[route.name],...movement.native?.[route.name]};
          }
          const shaftReach=Math.max(65,(foe?.contact??0)+4);
          if (foe && distance<=shaftReach) {
            move(0);
            if (Math.abs(dy)<110 && r.grounded) {
              move(Math.sign(dx),true);
              r=t.advance(5,false);
              move(0);
              r=t.advance(22,false);steps+=27;
            } else {r=t.advance(6,false);steps+=6;}
            continue;
          }
          if (distance>shaftReach && (!clear || Math.abs(r.y-goal.height)>95 || Math.abs(r.x-goal.x)>180)) {
            move(0);
            if (!r.grounded || r.state!=="IDLE") {
              r=t.advance(5,false);steps+=5;continue;
            }
            const options=[];
            for(let span=45;span<=780;span+=15){
              const hit=predict(r,r.x+span*Math.sign(dx),gapMap,gapMovement);
              if (!hit || hit.y<=-shaft.fall.y+100) continue;
              const safe=[-45,45].every(d=>gapMap.support(hit.x+d,hit.y+60)>hit.y-82);
              const gap=Math.abs((foe?.x??goal.x)-hit.x);
              if (safe && gap<distance-10) options.push({hit,gap});
            }
            if (!options.length && foe && distance<530 && route.name==="cornelius") {
              // The Gyrodwarves can fire from above a gap. Spin out from
              // the last safe ledge and steer back before releasing attack.
              const base=r.x, floor=r.y, acc=gapMovement.GLIDE_ADDMOVE_X??.25;
              const steer=dir=>{t.setKey("ArrowRight",dir>0);t.setKey("ArrowLeft",dir<0);};
              let vx=0,returning=false,spun=false;
              for(let i=0;i<360;i++){
                t.setKey("Space",i===0);
                if (i===11) {steer(Math.sign(dx));t.setKey("KeyJ",true);}
                if(t.motion().name==="SPIN") {
                  spun=true;
                  if(i>112 || r.score!==+key.split("/").at(-1)) returning=true;
                  const target=returning ? base : foe.x;
                  steer(Math.sign(target-r.x-vx*Math.abs(vx)/(2*acc))||1);
                  t.setKey("KeyW",r.y<floor+78);
                  if(returning && Math.abs(base-r.x)<10 && Math.abs(vx)<2) break;
                } else if (spun || i>34) break;
                const prior=r.x;
                r=t.advance(1,false);steps++;
                vx=r.x-prior;
              }
              move(0);t.setKey("Space",false);t.setKey("KeyW",false);
              r=t.advance(40,false);steps+=40;
              continue;
            }
            if(options.length) {
              const {hit}=options.sort((a,b)=>a.gap-b.gap)[0];
              for(let i=0;i<maxFrames;i++) {
                const dir=hit.keys[i]||0;
                t.setKey("ArrowRight",dir>0);t.setKey("ArrowLeft",dir<0);
                t.setKey("Space",i===0 || i===second);
                r=t.advance(1,false);steps++;
                if (r.grounded) break;
              }
              t.setKey("Space",false);move(0);
              r=t.advance(8,false);steps+=8;
              continue;
            }
          }
        }
        // The actor centre stops one radius + 0.01 before a side wall.
        const near=Math.abs(goal.x-r.x)<=bodyRadius+.01+1e-6;
        const vertical=!climb && Number.isFinite(goal.height) && Math.abs(goal.height-r.y)>100;
        const early=!checkedEntrance && !near && route.name==="velvet" && r.grounded &&
          goal.height-r.y>430 && r.state==="IDLE";
        // Take off from the foot of an overhang if a side face stops
        // Mercedes before she can walk directly under the upper door.
        const flyUp=shooter && r.grounded && goal.height>r.y && distance<=720 && steps-lastProgress>30;
        // A long wall jump that gains no ground means the door is on another
        // tier: let the predicted height route (drop or shelf hop) take over.
        const stuckRise=!checkedEntrance && wallJumps>0 && r.grounded && r.state==="IDLE" &&
          steps-lastProgress>120;
        if (clear && vertical && (near || early || flyUp || stuckRise)) {
          move(0);
          checkedEntrance=true;
          climb=await approachHeight(t,goal,route,early);
          if (climb) {
            steps+=climb.steps;
            r=t.advance(0,false);
            // Reacquire the door by walking if a jump missed. If the route
            // ended on another tier, allow another plan from the new spot
            // instead of clicking into the game's assisted transit.
            lastProgress=steps;
            nearest=Infinity;
            if (Number.isFinite(goal.height) && Math.abs(goal.height-r.y)>95) climb=null;
            continue;
          }
        }
        // Never click a door while standing on another tier: the game would
        // perform an assisted vertical transition (audit: lifts must be 0).
        const doorLevel=!Number.isFinite(goal.height) || Math.abs(goal.height-r.y)<=95;
        if (clear && near && doorLevel) {
          move(0);
          const action = [...document.querySelectorAll("#actions button")].find(b=>b.dataset.id===goal.id);
          if (!action && r.y>goal.height+100) {
            move(0,false,true);
            r=t.advance(10,false);
            move(0);
            steps+=10;
            continue;
          }
          if (!action) throw Error("door unavailable");
          if (climb) Object.assign(climb,{endY:Math.round(r.y),gap:goal.height-r.y,grounded:r.grounded});
          if (${!!approachOnly}) return {steps,battle,lift:false};
          const gate=t.route().actions.find(a=>a.id===goal.id)?.gate;
          const locked=gate && !t.inventory().gates[gate.flag];
          action.click();
          if (locked) {
            const ring=document.querySelector("#itemRing[data-lock]");
            if (!ring || +ring.dataset.selected!==gate.id) throw stuck("missing key "+gate.id);
            const use=ring.querySelector(".ring-use");
            if (!use) throw stuck("missing key action");
            use.click();
            if (!t.inventory().gates[gate.flag]) throw stuck("unlock failed");
            const door=[...document.querySelectorAll("#actions button")].find(a=>a.dataset.id===goal.id);
            if (!door) throw stuck("unlocked door unavailable");
            door.click();
          }
          const lift=t.route().transit;
          if (lift) {
            for (let n=0;n<200 && t.route().transit;n++) { t.advance(1,false); steps++; }
            if (t.route().transit) throw Error("vertical transition stuck");
          }
          return {steps,battle,lift,unlocked:locked?gate.flag:undefined,hp:r.hp,score:r.score,climb,flight,wallJumps:wallJumps||undefined};
        }
        if (foe && distance<95 && dy>90 && shooter && !t.fx().ko) {
          move(0);
          t.setKey("KeyS",false);
          if (r.grounded) {
            if (r.state!=="IDLE") {r=t.advance(8,false);steps+=8;continue;}
            t.setKey("Space",true);r=t.advance(32,false);t.setKey("Space",false);steps+=32;
          }
          t.setKey("ArrowUp",true);
          const rise=Math.max(1,Math.min(96,Math.round((foe.y-r.y)/6)));
          r=t.advance(rise,false);steps+=rise;
          t.setKey("ArrowUp",false);
          continue;
        }
        // Aiming straight ahead cannot reach a high weak point. Attack
        // during an ordinary jump instead of repeatedly hitting the feet.
        // The jump trick is a fallback: current hitboxes let ordinary ground
        // attacks reach the frostben's upper hurt box, so only jump when the
        // normal approach has stopped making progress.
        if (foe && ["extra_battleship","extra_frostben"].includes(foe.kind) &&
            distance<Math.max(90,(foe.contact??0)+14) && r.grounded && !t.fx().ko &&
            steps-lastProgress>90 && ["WALK","RUN","IDLE"].includes(r.state)) {
          move(0);
          // Stay under the weak point. A horizontal air attack now
          // carries the player beyond it before the first active box.
          t.setKey("Space",true);r=t.advance(2,false);t.setKey("Space",false);steps+=2;
          move(0,true);
          r=t.advance(20,false);steps+=20;
          move(0);
          for (let n=0;n<90 && !r.grounded;n++) {r=t.advance(1,false);steps++;}
          continue;
        }
        // Walk across a ledge even when the target is only a few pixels
        // away horizontally. After repeated misses, close the remaining
        // gap on slopes so a horizontal shot cannot fly over a short enemy.
        // Against low enemies an ordinary horizontal shot can pass over
        // every hurt box even at point-blank range. Charge a low shot.
        if (shooter && foe && missed>=96 && distance<160 && r.grounded && !t.fx().ko) {
          move(0);
          r=t.advance(18,false);steps+=18;
          t.setKey(dx>0?"ArrowRight":"ArrowLeft",true);
          t.setKey("KeyS",true);t.setKey("KeyJ",true);
          r=t.advance(64,false);steps+=64;
          move(0);r=t.advance(27,false);steps+=27;
          missed=0;
          continue;
        }
        if (foe && dy< -75 && distance<12 && steps-lastProgress>180) {
          // Cross the edge before turning back to a foe on the lower tier.
          // Reversing at its exact X can oscillate forever on a steep face.
          move(Math.sign(dx)||1,false,true);
          r=t.advance(12,false);steps+=12;
          move(0,false,true);
          r=t.advance(22,false);steps+=22;
          continue;
        }
        // For a pair of grounded actors, the closest reachable centre is
        // their actual side contact. Keep the old point approach for flyers.
        const contact=foe?.contact??0;
        // The point-blank shrink is for ranged aiming. A melee lunge slides
        // the hero forward, so attacking from body contact can overshoot a
        // narrow weak point (Cornelius vs the cauldron eye).
        const reach=missed>=144 && shooter ? Math.max(6,contact+2) : Math.max(84,contact+14);
        const attack=!!foe && distance<reach && Math.abs(dy)<=75;
        // Running into a type-2 side face leaves the hero idle even with a
        // direction held. Confirm contact with the game's own terrain test
        // (60 is BODY_RADIUS), then tap jump without releasing the direction.
        const dir=Math.sign(dx);
        if (trace.length>=40) trace.shift();
        trace.push({steps,x:Math.round(r.x),y:Math.round(r.y),state:r.state,attack,defend,dir,missed,
          nearest:Math.round(nearest),lastProgress,wallJumps,prevDir,grounded:r.grounded});
        if (!shaft && !attack && dir && prevDir===dir && r.grounded && r.state==="IDLE" && !t.fx().ko) {
          if (!gapMap) {
            const [motion,{terrain}]=await Promise.all([read("scenes/stage_motion"),
              import(new URL("./js/campaign.js",document.baseURI))]);
            gapMap=terrain(motion.scenes[route.scene.toLowerCase()],t.bounds());
          }
          const blocked=()=>gapMap.slide(r.x,r.x+dir,r.y,bodyRadius)!==r.x+dir;
          if (blocked()) {
            move(dir);
            for (let tap=0;tap<2 && blocked();tap++) {
              t.setKey("Space",true);r=t.advance(1,false);steps++;
              t.setKey("Space",false);r=t.advance(second-1,false);steps+=second-1;
              wallJumps++;
              if (r.grounded || r.state!=="JUMP") break;
            }
            continue;
          }
        }
        // A fast run can cross the whole interaction interval in one
        // batch. When we have crossed a clear exit, shorten the next runs
        // instead of double-tapping back and forth across the same door.
        if (clear && !foe && prevDir && prevDir!==Math.sign(dx)) overshot=true;
        // A passable field wave should be crossed, not farmed. Avoid frames
        // make the run survive the chasing pack; fighting four level-39
        // haunts costs the whole health bar.
        // Keep the last stretch to the door on the ordinary approach: dodging
        // next to a ledge interrupts the wall jump / height handling.
        // The same crossing applies before a fall door: the hole's x is the
        // action x, and the last 180 units hand back to the fall branch.
        // A door on another tier (Area06_a_05: ~500) must not disable the
        // crossing for the whole room. The height gate only matters once the
        // ordinary height planner is needed near the door.
        const goalHeightGap=Math.abs((goal.height??r.y)-r.y);
        if (wave?.field && !wave.locked && !defend && threat && distance>180 &&
            (goalHeightGap<240 || distance>1000)) {
          // Original cancel gate: a new DODGE may start once the current one
          // has run AVOID_CANCEL_TIMING (4) ticks. Tapping at that cadence
          // keeps the 20-tick invulnerability window continuously covered.
          if (steps>=nextDodge && (dodgeX===null || Math.abs(r.x-dodgeX)>=20)) {
            move(dir);
            t.setKey("KeyL",true);
            r=t.advance(1,false);steps++;
            t.setKey("KeyL",false);
            nextDodge=steps+4;
            dodgeX=r.x;
            continue;
          }
          // Advance one tick at a time so the next press lands on the gate.
          if (steps<nextDodge) {move(dir);r=t.advance(1,false);steps++;continue;}
          nextDodge=steps+40;
        }
        if (attack && !shooter) {
          // Close melee calls for repeated taps. Holding the approach
          // direction with attack for 13 ticks commits to a long dash.
          // Repeated directional strikes carry a fighter past a nearby
          // target. Once facing the target, follow with a neutral strike.
          move(r.facing===dir && r.state.startsWith("ATTACK") ? 0 : dir);
          t.setKey("KeyJ",true);
          t.setKey("KeyJ",false);
          r=t.advance(1,false);
          move(0);
          r=t.advance(9,false);
          steps+=10; missed+=10;
          continue;
        }
        move(dir,attack,dy< -75);
        // Stop on the approach side of a high doorway. Running past the
        // end of the lower floor can select the upper floor's extension.
        const frames=attack?24:foe?Math.max(1,Math.min(120,Math.floor((distance-50)/9))):
          wave?.field && free ? Math.min(18,Math.max(2,Math.floor(distance/10))) : wave && !clear ? 18 : vertical ? Math.min(180,Math.max(1,Math.floor((distance-42)/14))) :
          Math.min(360,Math.max(2,Math.floor(distance/(overshot?16:7))));
        if (attack) missed+=frames;
        r=t.advance(frames,false);
        steps+=frames;
      }
      throw stuck("room budget exceeded");
    })()`);
  if (drills) {result.steps+=drills.steps;result.training=drills.clips;}
  if (result.provision) {
    await afterBattle();
    const next=await activateDoor(b,id,{collectRewards,approachOnly,chestId});
    return {...next,battle:result.battle,steps:result.steps+next.steps,flight:result.flight||next.flight};
  }
  if (result.plant) {
    const harvestSteps=await harvest(b,undefined,visitHarvest);
    const next=await activateDoor(b,id,{collectRewards,approachOnly});
    return {...next,steps:result.steps+next.steps,battle:result.battle,training:result.training,harvest:harvestSteps};
  }
  if (result.collect) {
    const key=await collectKeyChest(b,result.collect);
    if (await b.ev("__test.route().advice?.task?.id==="+key.id))
      throw Error("key collection did not update guidance");
    const next=await activateDoor(b,id,{collectRewards,approachOnly});
    return {...next,battle:result.battle,steps:result.steps+key.steps+next.steps,key};
  }
  return result;
}
