// RE spacing profiles from actor +534 → +58 → +2c. Verify with
// python3 -B tools/probe_bodies.py --verify. Units are full widths.
export const WIDTHS = {
  "player":80,
  "byClass": {
    "24":[130,130],"25":[80],"26":[120],"27":[250],"28":[40],
    "29":[180],"30":[190,190],"31":[40],"32":[80],"33":[60],
    "34":[35],"35":[160],"36":[250,40,40,40,40,30,60],"37":[50],"38":[300,300,150,150,150,150,50,50,50,50,50],
    "39":[300,120,300,300,300,300,300,300,150],"40":[150],"41":[90],"42":[90],"43":[80],
    "44":[80],"45":[30],"46":[85,85,51],"47":[600,40,40],"48":[40],
    "49":[70],"50":[120],"51":[70],"52":[100],"53":[400,400,400],
    "54":[120],"55":[60,60,60,60,60,30,30,30],"56":[80,60,120],"57":[160],"58":[100,100,100],
    "59":[130,130],"60":[40,80],"61":[90],"62":[30,30,30],"63":[60,60,60,60],
    "64":[60,60],"65":[80,80,80,80,80,80],"66":[20,20,20,20,40,40],"67":[40],"68":[75],
    "69":[30],"70":[30,30],"71":[60,60],"72":[60,60],"73":[60,60],
    "74":[50,50],"75":[60],"76":[60,60],"77":[60,90],"78":[80,80,80],
    "79":[40,40],"80":[50],"81":[40],"82":[40,40,40],"83":[40],
    "84":[40],"85":[30,30,60],"86":[50,50],"87":[50],"88":[50],
    "89":[50],"90":[80,80,80,80],"91":[20,20],"92":[60,90],"93":[60,60],
    "94":[50],"95":[50],"96":[60,60],"97":[50],"98":[60],
    "99":[60],"100":[60],"101":[600,40],"102":[40,40],"103":[40],
    "104":[60],"105":[60,60]
  },
  "byName": {
    "axeknight":90,"berserker":70,"boss_axeknight":90,
    "boss_belial":190,"boss_brigand":180,"boss_bugbear":120,
    "boss_cauldron":250,"boss_darkover":300,"boss_galon":300,
    "boss_leavanthan":150,"boss_leavanthanegg":35,"boss_mercedes":60,
    "boss_odet":120,"boss_onyx":250,"boss_ordyne":130,
    "boss_oswald":80,"boss_penitente":50,"boss_skulldy":40,
    "boss_velbet":80,"boss_verdo":40,"boss_wagner":160,
    "boss_wraith":100,"brigand":180,"elfhunter":60,
    "elfknight":80,"extra_alrune":90,"extra_battleship":600,
    "extra_bee":40,"extra_beehive":40,"extra_beholder":80,
    "extra_berserker":70,"extra_boltergeist":120,"extra_bugbear":120,
    "extra_creeps":30,"extra_dwarf":40,"extra_elfcaster":60,
    "extra_elfcaster2":60,"extra_elfcaster3":60,"extra_elfhunter":60,
    "extra_elfknight":80,"extra_frogg":30,"extra_frostben":400,
    "extra_gargoyle":40,"extra_geist":75,"extra_geistlady":30,
    "extra_ghoul_bird":60,"extra_ghoul_dog":60,"extra_ghoul_fish":60,
    "extra_goblin":60,"extra_griffon":60,"extra_grizzly":50,
    "extra_grizzly2":50,"extra_gyrodwarf":40,"extra_haunt":50,
    "extra_kingooze":85,"extra_mage":40,"extra_manticora":160,
    "extra_myconid_l":120,"extra_myconid_m":60,"extra_myconid_s":80,
    "extra_ooze":30,"extra_paladin":80,"extra_penitente":50,
    "extra_phenixrider":100,"extra_redcaps":60,"extra_salamander":60,
    "extra_salamander2":90,"extra_sorsal":40,"extra_steelarmor00":80,
    "extra_steelarmor01":80,"extra_steelarmor02":80,"extra_toad":60,
    "extra_troll":50,"extra_trolls":40,"extra_unicornknight":130,
    "extra_valkyie":80,"extra_valkyie_light":80,"extra_volcane":50,
    "extra_vulcan":70,"extra_warrior":90,"extra_wizerdeye":40,
    "extra_wraith":100,"gargoyle":40,"geist":75,
    "grizzly":50,"mage":40,"valkyie":80,
    "warrior":90
  }
};

// Only ground units participate. In particular a flying actor can have
// y=0 while its rig is deliberately raised above the floor.
const floating=/^(?:extra_)?(?:bee|beehive|battleship|elemental_[bf]|ghoul_(?:bird|fish)|gargoyle|gyrodwarf|geist|wizerdeye)$/;

export function enemyRadius(e) {
  if (!e.groundAt || e.airborne || e.vy || e.held || e.hp<=0 || !e.anims.ATTACK ||
      e.kind==="boss_cauldron" || floating.test(e.kind)) return 0;
  const key=e.stats?.classKey?.split(":");
  const width=(key && WIDTHS.byClass[key[0]]?.[key[1]]) ?? WIDTHS.byName[e.kind];
  return width ? width*.5*e.anim.group.scale.y : 0;
}

export function canPress(s,moves) {
  return s.grounded && !s.ko && !s.clearing && !moves.invulnerable &&
    !moves.weightless && !moves.victim && !moves.flying && !moves.warping &&
    !/^(?:DODGE|SLIDE|DASH_ATTACK|CHAIN_JUMP)/.test(moves.name);
}

const chord=(d,y)=>Math.sqrt(Math.max(0,d*d-y*y));

export function contactDistance(e,y,r=enemyRadius(e)) {
  return r ? chord(Math.min(WIDTHS.player/2+r,e.ai.attackRange),y-e.y) : 0;
}

// Resolve only the part of horizontal travel that would penetrate a
// standing unit. Bodies can yield; do not force a teleport on a spawn
// stack, press the hero off an edge, or redirect a dodge in mid-stride.
export function spaceBodies(s,from,enemies,solid,slide) {
  const bodies=[];
  for (const e of enemies) {
    const r=enemyRadius(e);
    if (!r) continue;
    const side=Math.sign(e.x-from) || s.facing;
    // A large sprite must remain able to enter its own AI attack band.
    const gap=contactDistance(e,s.y,r);
    bodies.push({e,r,side,gap});
  }
  bodies.sort((a,b)=>Math.abs(a.e.x-from)-Math.abs(b.e.x-from));
  for (const {e,r,side,gap} of bodies) {
    if (solid && gap>0) {
      const into=(s.x-from)*side;
      const overlap=gap-(e.x-s.x)*side;
      if (overlap>0) {
        // Yield half the incoming travel. Resolve pre-existing penetration
        // gradually in case several reinforcements used the same anchor.
        const yieldBy=Math.min(gap/4,overlap-Math.min(overlap,Math.max(0,into))/2);
        const moved=e.nudge(side*yieldBy,r,slide)*side;
        s.x-=side*Math.min(Math.max(0,into),Math.max(0,overlap-moved));
      }
    }
  }
  // Inner foes retain their attack position. Followers fan out away
  // from the hero. Stable sorting also resolves exact spawn ties.
  // If the outermost enemy reached a wall, run the pressure back in
  // the opposite direction, stopping short of the hero.
  if (spread(bodies,1,s.x,slide)) spread(bodies.reverse(),-1,s.x,slide);
}

function spread(bodies,sign,x,slide) {
  let blocked=false;
  for (let i=1;i<bodies.length;i++) {
    const {e,r,side,gap}=bodies[i], dir=side*sign;
    let need=0;
    for (let j=0;j<i;j++) {
      const p=bodies[j];
      if (p.side!==side) continue;
      const d=chord(r+p.r,e.y-p.e.y);
      if (d>0) need=Math.max(need,d-(e.x-p.e.x)*dir);
    }
    const step=Math.min(need,r/2,sign<0?(e.x-x)*side-gap:Infinity);
    if (step>0 && e.nudge(dir*step,r,slide)*dir<step-.01) blocked=true;
  }
  return blocked;
}
