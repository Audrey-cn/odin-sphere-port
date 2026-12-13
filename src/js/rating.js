// ScoreParam.bin is indexed by story progress. Difficulty is one of four
// counters, independent of the room's MAPSTAGE reward tier. See docs/94–95.
const f=Math.fround;
const chainMilestones=[20,50,75,100,200];
export class BattleRating {
  constructor(data,oeb,chapter,difficultyIndex) {
    this.data=data;
    this.oeb=oeb;
    this.chapter=chapter;
    const p=data.params;
    this.limit=Math.trunc(f(f((data.seconds[oeb]+p.keepSec)*p.timeRatio[difficultyIndex])*60));
    this.decay=f(1/(60*p.zeroSec));
    this.hits=this.chainLeft=this.chainAge=this.elapsed=this.taken=this.burst=0;
    this.window=new Float64Array(120);
    this.values=new Float32Array(24);
    this.values[15]=this.values[16]=this.values[18]=this.values[20+difficultyIndex]=1;
  }
  step() {
    const i=++this.elapsed%120;
    this.burst-=this.window[i];
    this.window[i]=0;
    if (this.chainLeft>0) {
      this.chainAge++;
      if (--this.chainLeft===0) this.hits=this.chainAge=0;
    }
    if (this.elapsed>this.limit) this.values[18]=Math.max(0,this.values[18]-this.decay);
  }
  record(index) {this.values[index]++;}
  hit(damage,hpBefore,classKey) {
    if (!this.hits) this.chainAge=0;
    this.chainLeft=160;
    this.hits=Math.min(999,this.hits+1);
    this.values[0]=Math.max(this.values[0],this.hits);
    const n=chainMilestones.indexOf(this.hits);
    if (n>=0) this.record(n+1);
    this.burst+=damage;
    this.window[this.elapsed%120]+=damage;
    this.values[6]=Math.min(99999,Math.max(this.values[6],this.burst));
    if (hpBefore>0 && damage>hpBefore*3 && !this.data.noOverkill.includes(classKey)) this.record(7);
  }
  hurt(damage,maxHp,flinch=true) {
    if (damage<=0) return;
    this.values[15]=0;
    if (flinch) this.hits=this.chainLeft=0;
    this.taken=f(this.taken+f(damage/maxHp));
    const p=this.data.params;
    const penalty=f(f(f(this.taken*100)-p.damagedKeep)/p.damagedDec);
    this.values[16]=Math.min(1,Math.max(0,f(1-penalty)));
  }
  result(hp,maxHp) {
    const {chapter,data,oeb,values}=this;
    const ratio=f(hp/maxHp);
    values[14]=f(ratio*100);
    values[17]=Number(ratio<=f(.3));
    // Slot 19 is not a flat one-minute bonus. Keep its source default.
    let sum=0;
    for (let i=0;i<values.length;i++)
      sum=f(sum+f(data.weights[chapter][i]*Math.min(data.caps[i],values[i])));
    const score=Math.trunc(sum);
    let index=data.thresholds[chapter].findIndex(t=>score>=t);
    if (index<0) index=data.ranks.length-1;
    const pay=data.directOnly?.includes(oeb)?[]:data.pay[chapter][data.byOeb[oeb]]?.[index]||[];
    const coins=pay.flatMap((count,i)=>count?[{id:data.coins[i],count}]:[]);
    return {score,index,rank:data.ranks[index],values:Array.from(values),coins};
  }
  repeat(rows,random=Math.random) {
    const keep=this.data.repeat[this.oeb];
    if (!keep) return [];
    const out=keep.map(i=>rows[i]);
    const count=rows.slice(0,3).filter(row=>row.id>0).length;
    const table=this.data.exchange[Math.max(0,this.chapter-1)];
    while (out.length<count)
      out.push(table.find(row=>Math.floor(random()*100)<row.chance)||table.at(-1));
    return out;
  }
}
