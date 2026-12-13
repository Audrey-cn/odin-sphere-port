// Refined, ordinary positive hits. See docs/122 for the instruction ranges.
const f=Math.fround;
const norm=f(1/255),percent=f(.01);
const modes=["SWEET","NORMAL","EXPERT","HELL"];

// Powers.attributes includes the level row plus all accumulated bonuses.
// The two player-specific switches are off in the supplied RE database.
export function combatAttributes(growth,hero,level,attributes) {
  const rows=growth.heroes[hero].otherStats;
  const current=rows[level-1];
  const adjusted=attributes.slice(0,6);
  adjusted[4]+=rows[0][4]-current[4];
  adjusted[5]-=current[5];
  return adjusted;
}

// 81495f6e uses 15 random bits and both interval endpoints.
function uniform(random,lo,hi) {
  const bits=Math.min(32767,Math.floor(random()*32768));
  return f(f(lo)+f(f(bits/32767)*f(f(hi)-f(lo))));
}

function survival(luck,n,mode) {
  let chance=f(50+f(f(luck*50)/128));
  chance=f(chance*f([1.5,1,.8,.8][mode]));
  const decay=f([.9,.8,.7,.7][mode]);
  for (let i=0;i<n && chance>1;i++) chance=f(chance*decay);
  return Math.max(1,Math.trunc(chance));
}

// Pass the enemyStats() result as foe. For player damage taken, supply
// hp, maxHp and the previous success count n. The caller owns that state.
// bonus is the product of any external modifiers, e.g. a back attack.
export function damage(growth,hero,level,attributes,foe,{
  incoming=false,rate=1,bonus=1,difficulty="NORMAL",hp,maxHp,n=0,
  guard=false,random=Math.random,quarterDefense=false,expertDouble=false,
}={}) {
  const mode=typeof difficulty==="number"?difficulty:modes.indexOf(difficulty);
  if (!modes[mode] || !Number.isInteger(mode)) throw RangeError("difficulty");
  if (!Number.isFinite(rate) || rate<0 || !Number.isFinite(bonus) || bonus<0)
    throw RangeError("ordinary attack rate");
  if (incoming && (!(hp>0) || !(maxHp>=hp) || !Number.isSafeInteger(n) || n<0))
    throw RangeError("player health or survival count");
  const player=combatAttributes(growth,hero,level,attributes);
  const enemy=growth.foes.otherStats[foe.level-1];
  const attacker=incoming?enemy:player, target=incoming?player:enemy;
  const atkRate=incoming?f(foe.attackRate*percent):1;
  const defRate=incoming?1:f(foe.defenseRate*percent);
  if (!(atkRate>0 && defRate>0)) throw RangeError("class rates");
  // VMLA.F32 here rounds the product before the sum.
  let a=f(f(200*f(attacker[0]*norm))+f(250*f(attacker[4]*norm)));
  let d=f(f(150*f(target[1]*norm))+f(100*f(target[5]*norm)));
  if (incoming && mode===0) a=f(a*.75);
  if (incoming && quarterDefense) d=f(d*.25);
  let value=f(f(f(a-d)*atkRate)/defRate);
  value=f(f(value*uniform(random,.95,1.05))*f(rate));
  if (incoming) value=f(value*f(1.35));
  if (rate>0) value=Math.max(1,value);
  value=f(value*f(bonus));
  let saved=false;
  if (incoming) {
    value=f(value*(mode===0?f(.4):mode===1?1:expertDouble?4:2));
    const threshold=Math.max(1,Math.trunc(f(maxHp*f(.1))));
    const remain=Math.max(1,Math.trunc(f(f(maxHp*uniform(random,.5,3))*percent)));
    const roll=Math.min(99,Math.floor(random()*100));
    if (roll<survival(player[3],n,mode) && hp>threshold && hp<=value) {
      value=hp-remain;
      n++;
      saved=true;
    }
  }
  if (guard) value=f(value*f(.1));
  if (rate>0) value=Math.max(1,value);
  if (guard) {
    if (!(hp>0)) throw RangeError("guarded target HP");
    value=Math.min(hp-1,value);
  }
  return {amount:rate===0?0:Math.trunc(value),n,saved};
}
