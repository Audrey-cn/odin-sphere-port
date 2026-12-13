// Ordinary field enemies have their own item registry. Neither the roll nor
// the physical box below belongs to the scored reward for clearing a stage.
const f=Math.fround;
function rate(bag) {
  // 0x812ac61e adds only each lucky stone's excess above 1.0, in slot order.
  let gear=1;
  for (const slot of bag.equipped) if (slot) {
    for (const {code,value} of bag.item(slot)?.bonuses||[])
      if (code===3) gear=f(gear+f(f(value)-1));
  }
  const status=f(bag.effect(386,1)||1);
  return f(status+f(gear-1));
}

export function rollFieldDrop(bag,oeb,enemy,progress,random=Math.random) {
  const field=bag.source.fieldDrops, key=enemy.stats?.classKey;
  const [,hero,chapter]=/^EnemyArrange\/([A-Z]+)\/([1-7])_/.exec(oeb)||[];
  const columns=field?.columns[hero+"/"+chapter];
  const column=columns?.[progress??Number(chapter)];
  if (column==null || !key) return [];
  // Only one authored override occurs in field combat. Unit 0 starts
  // at ordinal 0, even though later units can spawn multiple actors.
  const fixed=bag.source.sources[oeb]?.find(s=>s.unitIndex===0 && key===s.classId+":"+s.variant);
  if (fixed && enemy.ordinal===oeb+"#0") return fixed.drops.map(d=>({...d}));
  const groups=field.tables[field.byClass[key]?.[column]];
  if (!groups) return [];
  const multiplier=rate(bag), drops=[];
  for (const group of groups) {
    const total=group.reduce((n,row)=>f(n+row.chance),0);
    const scale=total?f(Math.min(100,f(total*multiplier))/total):1;
    let roll=f(f(Math.floor(random()*32768)/32767)*100);
    for (const {id,count,grade,chance} of group) {
      if (roll<f(chance*scale)) {
        drops.push({id,count,grade});
        break;
      }
      // 0x812cac44 subtracts the original weight, even with a bonus.
      roll=f(roll-chance);
    }
  }
  return drops;
}
