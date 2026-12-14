// A prism marks a skill as acquired. Only a separate purchase in the skill
// menu spends it and changes the learned rank (0x81337cde / 0x811b8dd4).
export class Powers {
  constructor(data,hero,clips,bag,abilities,record={}) {
    if (!record || typeof record!=="object" || Array.isArray(record)) record={};
    this.chart=data.heroes[hero];
    this.g=data.gauges;
    this.clips=clips||{};
    this.bag=bag;
    this.abilities=abilities;
    this.skills=new Map(this.chart.nodes.filter(n=>n.kind==="psypher").map(n=>[n.id,n]));
    this.ranks={};
    this.weapon=this.chart.nodes[0].id;
    this.ranks[this.weapon]=1;
    for (const [id,rank] of Object.entries(record.ranks||{})) {
      if (Number.isInteger(rank) && rank>=1 && rank<=this.skills.get(Number(id))?.levels.length)
        this.ranks[id]=rank;
    }
    this.current=Number.isInteger(record.current) && this.ranks[record.current] && this.clips[record.current]?record.current:null;
    this.pow=Number.isFinite(record.pow)?Math.max(0,Math.min(this.g.powMax,record.pow)):this.g.powMax;
    this.pp=Number.isFinite(record.pp)?Math.max(0,Math.min(this.maxPP,record.pp)):0;
    this.delay=0;
    this.damage=0;
    this.accelerated=0;
    this.claimed=Object.fromEntries(Object.entries(record.claimed||{}).filter(([key,count])=>
      key.includes(".oeb#") && Number.isSafeInteger(count) && count>0));
    this.phozons=Number.isSafeInteger(record.phozons)&&record.phozons>0?record.phozons:0;
    this.order=Array.isArray(record.order)?[...new Set(record.order.filter(id=>
      Number.isInteger(id) && this.ranks[id] && this.clips[id]))]:[];
  }
  attributes(level) {
    const raw=this.chart.otherStats[level-1];
    const values=raw.slice(0,6);
    [22,23,25,24].forEach((code,i)=>values[i]+=this.bag.bonus(code));
    for (const [id,n] of Object.entries(this.ranks))
      for (let i=0;i<n;i++) values[4]+=this.skills.get(Number(id)).levels[i].atkBonus||0;
    values[5]+=this.bag.defense;
    return values;
  }
  get maxPP() {
    let sum=this.g.ppBase+this.bag.bonus(19);
    for (const [id,n] of Object.entries(this.ranks))
      for(let i=0;i<n;i++) sum+=this.skills.get(Number(id)).levels[i].ppBonus;
    return Math.min(this.g.ppCap,sum);
  }
  snapshot() {
    return {ranks:this.ranks,current:this.current,phozons:this.phozons,claimed:this.claimed,order:this.order,pp:Math.floor(this.pp),pow:this.pow};
  }
  get row(){return this.skills.get(this.current)?.levels[this.ranks[this.current]-1];}
  get count(){return Object.values(this.bag.prisms).reduce((sum,n)=>sum+n,0);}
  learn(id) {
    const node=this.skills.get(id);
    if (!node || !this.clips[id] || this.ranks[id] || !this.bag.prisms[id]) return false;
    const cost=node.levels[0].aux;
    if (this.count<cost) return false;
    // Do not spend another skill's acquisition flag. Until the separate
    // currency source for a multi-prism cost is mapped, require own copies.
    if (this.bag.prisms[id]<cost) return false;
    if (!(this.bag.prisms[id]-=cost)) delete this.bag.prisms[id];
    this.ranks[id]=1;
    this.current=id;
    return true;
  }
  select(id) {
    if (!this.clips[id] || !this.ranks[id]) return false;
    this.current=id;
    return true;
  }
  upgrade(id) {
    const rank=this.ranks[id],next=this.skills.get(id)?.levels[rank];
    if (!rank || !next || this.phozons<next.cost || id!==this.weapon && !this.clips[id]) return false;
    this.phozons-=next.cost;
    this.ranks[id]++;
    return true;
  }
  absorb(max,difficulty,hp,cap) {
    this.accelerated=this.g.phozonTicks;
    this.pp=Math.min(this.maxPP,this.pp+this.g.phozonPP*(1+this.bag.bonus(2)/100));
    if (this.phozons<cap) this.phozons++;
    if (difficulty==="EXPERT") return 0;
    if (difficulty==="SWEET" && hp<=max*.3) return Math.trunc(max*.03);
    return this.g.phozonHP;
  }
  boosted(value) {
    value+=Math.trunc(value*(this.bag.effect?.(391)||0)/100);
    const bonus=this.bag.bonus(1);
    return bonus?Math.trunc(value*(1+bonus/100)):value;
  }
  add(value){this.pow=Math.min(this.g.powMax,Math.fround(this.pow+this.boosted(value)));}
  hurt(amount,limit) {
    const threshold=Math.max(1,Math.trunc(limit*this.g.powDamagePercent/100));
    this.damage+=amount;
    while (this.damage>threshold) {
      this.damage-=threshold;
      this.add(this.g.powDamage);
    }
  }
  recover(level,difficulty) {
    if (this.accelerated) this.accelerated--;
    if (this.delay) {this.delay--;return;}
    if (this.pow>=this.g.powMax) return;
    let gain=this.g.powRecovery[difficulty==="SWEET"?0:1];
    gain=this.boosted(gain);
    gain+=Math.trunc(gain*this.abilities.value("BULL")/100);
    const f=Math.fround,dex=this.chart.otherStats[level-1][2]+this.bag.bonus(25);
    gain=f(gain*f(1+f((dex-10)*this.g.powScale)));
    if (this.accelerated) gain+=Math.trunc(gain*this.g.phozonBoostPercent/100);
    this.pow=Math.min(this.g.powMax,f(this.pow+gain));
  }
  powerCost(raw) {
    return Math.trunc(raw*(100-(this.bag.effect?.(391,1)||0))/100);
  }
  cost(id) {
    const row=this.skills.get(id)?.levels[this.ranks[id]-1];
    return row && {...row,usesPP:!!row.pp,pp:this.bag.effect?.(400)?0:row.pp,powRaw:this.powerCost(row.powRaw)};
  }
  check(grounded,id=this.current) {
    const power=this.clips[id],row=this.cost(id);
    const clip=grounded?power?.ground:power?.air;
    if (!clip || !row) return {error:"無法使用"};
    if (this.pp<row.pp) return {error:"PP 不足"};
    if (Math.trunc(this.pow)<row.powRaw) return {error:"POW 不足"};
    return {clip,power,row};
  }
  use(grounded,id=this.current) {
    const result=this.check(grounded,id);
    if (result.error) return result;
    const {row}=result;
    this.pp-=row.pp;
    this.pow-=row.powRaw;
    if (row.powRaw) this.delay=this.g.powWait;
    return result;
  }
}
