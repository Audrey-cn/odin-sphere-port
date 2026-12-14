import {earnedExperience} from "./growth.js";
import {actionKey} from "./settings.js";
import {modeKey,subscribe,modalScope,isPad} from "./input-mode.js";
// One inventory per route save. Save the rolled contents with each opened
// object, so leaving before crouching cannot destroy or duplicate a drop.
import {AnimPlayer} from "./anim-player.js";
import {hurtBoxes,union} from "./hitbox.js";
import {play,playCue} from "./sfx.js";
import {floorMaterial} from "./action-audio.js";
import {mixing,Mandrake} from "./mix.js";
import {drawItemRing,categoryIndex,drawPallet,ringPages,bagGrid,drawRecipeList,syncShortcut,disposeRing} from "./ring-view.js";
import {rollFieldDrop} from "./field-drops.js";

export const capacity=32;
export const edible=item=>!!item?.effect && (item.kind==="food" || item.kind==="ingredient");
const timed=new Map([[379,1],[389,1],[390,1],[391,2],[395,0],[399,1],[400,0]]);
// THROW/DUMP potions are dispatched by item id (docs/133 §3). The row is the
// 9-grade tuple from the bottle table at 0x81822ba8 +0x1c+12*grade. This marker
// makes the item ring treat them as implemented; the runtime release path in
// game.js consumes them, never Inventory.eat().
const thrown=new Map([[376,"THROW"],[377,"DUMP"],[378,"THROW"],[387,"THROW"],
  [393,"THROW"],[394,"THROW"],[396,"DUMP"],[403,"THROW"]]);
function bottle(id,row) {
  if (!row) return;
  if (thrown.has(id)) return {potion:{id,mode:thrown.get(id),values:row}};
  if (id===384) return {transform:row[0]};
  if (id===382) return {hp:row[0]};
  if (id===392) return {pp:row[0]};
  if (id===398) return {phozons:row[0]};
  if (timed.has(id)) return {hp:id===379?row[0]:id===399?row[2]:0,
    status:{id,frames:60*row[timed.get(id)],values:row}};
}
const positive=n=>Number.isSafeInteger(n)&&n>0;
// Seed and mandragora stacks have slots of their own (0x812aa9a4).
export const dedicated=id=>(id>=1 && id<=7) || (id>=245 && id<=249);
export const packedSize=items=>Object.entries(items).reduce((sum,[k,n])=>sum+(dedicated(+k) || +k>=617 && +k<=632?0:n),0);
const slotKey=({id,grade,points})=>positive(points)?id+"@"+grade+"+"+points:positive(grade)?id+"@"+grade:String(id);
export class Inventory {
  constructor(source,save={}) {
    if (!save || typeof save!=="object" || Array.isArray(save)) save={};
    this.source=source;
    this.extra=save.extra===3?3:0;
    this.keyRing={};
    this.round=typeof save.round==="string"?save.round:"";
    for (const [chapter,n] of Object.entries(save.keyRing||{}))
      if (positive(n)) this.keyRing[chapter]=n;
    this.carried={};
    const money=source.prices;
    this.coins={};
    for (const {id,gold,limit} of money?.coins||[]) if (!gold && positive(save.coins?.[id]))
      this.coins[id]=Math.min(limit,save.coins[id]);
    // Earlier releases did not distinguish restaurant coins. Preserve their
    // recorded G balance instead of guessing a split during migration.
    this.money=positive(save.money)?save.money:0;
    this.box={};
    this.obtained={};
    this.shopFlags={};
    this.maps={};
    this.purchases={};
    for (const [key,n] of Object.entries(save.obtained||{}))
      if (n && this.item(key)?.kind==="equipment") this.obtained[key]=1;
    for (const [key,v] of Object.entries(save.shopFlags||{}))
      if (v && /^\d+$/.test(key)) this.shopFlags[key]=1;
    for (const [key,v] of Object.entries(save.maps||{}))
      if (v && /^[1-7]_\w+$/.test(key)) this.maps[key]=1;
    for (const [key,n] of Object.entries(save.box||{})) {
      const it=this.item(key);
      if (!it || !positive(n) || it.kind==="key" || it.kind==="coin") continue;
      this.box[key]=n;
      if (it.kind==="equipment") this.obtained[it.id]=1;
    }
    for (const [oeb,drops] of Object.entries(save.purchases||{})) {
      if (!Array.isArray(drops) || !oeb.startsWith("EnemyArrange/")) continue;
      const live=drops.filter(r=>positive(r?.count) && this.item(slotKey(r)) &&
        Array.isArray(r.where) && r.where.length===2 && r.where.every(Number.isFinite));
      if (live.length) this.purchases[oeb]=live;
    }
    this.metMaury=save.metMaury===true;
    this.gardens={};
    for (const [key,rows] of Object.entries(save.gardens||{})) {
      if (!Array.isArray(rows)) continue;
      const valid=rows.filter(p=>Number.isFinite(p?.x) && Number.isFinite(p.y) &&
        (p.drop ? positive(p.drop.count) && this.item(slotKey(p.drop)) : p.chick && p.seed===212 ? source.garden?.rules[212] : source.garden?.seeds[p.seed]));
      if (valid.length) this.gardens[key]=valid;
    }
    this.meals={};
    for (const [key,n] of Object.entries(save.meals||{}))
      if (source.cooking?.recipes[key] && positive(n)) this.meals[key]=n;
    this.archive={};
    this.prisms={};
    this.rewards={...save.rewards};
    this.gates={};
    for (const [flag,on] of Object.entries(save.gates||{}))
      if (on===true && /^\d+$/.test(flag)) this.gates[flag]=true;
    this.chests={};
    for (const [oeb,r] of Object.entries(save.chests||{})) {
      const pay=source.battlePay;
      if (pay?.byOeb[oeb]==null || pay.directOnly.includes(oeb) || !r) continue;
      // Payment outlives the chest's visual/drop rows. A damaged opened
      // chest must not become a second first-clear, even if rewards was lost.
      if (r.opened===true) this.rewards[oeb]=true;
      if (!pay.ranks.includes(r.rank) || !Number.isFinite(r.x) || !Number.isFinite(r.y) || !Array.isArray(r.drops)) continue;
      const drops=r.drops.filter(d=>positive(d?.count) && !pay.directItems.includes(+d.id) && this.item(slotKey(d)));
      if (drops.length) this.chests[oeb]={rank:r.rank,x:r.x,y:r.y,opened:r.opened===true,drops};
    }
    this.bestRanks={};
    for (const [oeb,r] of Object.entries(save.bestRanks||{}))
      if (Number.isInteger(r) && r>=0 && r<=4 && source.battlePay?.byOeb[oeb]!=null)
        this.bestRanks[oeb]=r;
    this.pending=[];
    this.bags=[];
    this.effectsLeft={};
    for (const [key,v] of Object.entries(save.effectsLeft||{})) {
      const item=this.item(v?.slot),status=item?.effect?.status;
      if (status && String(status.id)===key && positive(v.frames))
        this.effectsLeft[key]={...status,slot:v.slot,frames:Math.min(status.frames,v.frames)};
    }
    for (const id of Array.isArray(save.bags)?save.bags:[]) if ((typeof id==="number" || typeof id==="string") && source.items[id]?.kind==="bag" && !this.bags.includes(+id)) this.bags.push(+id);
    for (const [id,n] of Object.entries(save.archive||{}))
      if (positive(n) && n<=4 && Number(id)>=0 && Number(id)<163) this.archive[id]=n;
    for (const [id,n] of Object.entries(save.prisms||{}))
      if (positive(n) && Number(id)>=0 && Number(id)<110) this.prisms[id]=n;
    for (const [id,count] of Object.entries(save.carried||{})) {
      const item=this.item(id);
      if (!item || !positive(count)) continue;
      if (this.collect(item,count)) continue;
      // Old saves may already have more than nine of one seed. Extra
      // units remain usable, but new pickups respect the native cap.
      if (item.kind==="equipment") this.obtained[item.id]=1;
      const held=dedicated(item.id)?count:Math.min(count,this.capacity-this.size);
      if (held) this.carried[id]=held;
      if (held<count) this.pending.push({id:item.id,grade:item.grade,points:item.points,count:count-held});
    }
    if (Array.isArray(save.pending)) this.pending.push(...save.pending.filter(row=>positive(row?.count)&&this.item(slotKey(row))));
    this.xp=positive(save.xp)?save.xp:0;
    this.foodHP=positive(save.foodHP)?save.foodHP:0;
    // Preserve count===0: gate migration uses it as evidence of pickup.
    // Empty arrays are deliberate tombstones, including for the mandrake.
    this.opened=Object.fromEntries(Object.entries(save.opened||{}).map(([key,rows])=>{
      const valid=[];
      if (Array.isArray(rows)) for (const row of rows) {
        if (!Number.isSafeInteger(row?.count) || row.count<0 ||
            !Number.isSafeInteger(row.id) || !this.item(slotKey(row))) continue;
        const drop={...row};
        if (!Array.isArray(drop.where) || drop.where.length!==2 || !drop.where.every(Number.isFinite))
          delete drop.where;
        valid.push(drop);
      }
      return [key,valid];
    }));
    this.fieldKills=new Set(Array.isArray(save.fieldKills)?save.fieldKills.filter(k=>typeof k==="string" && /#\d+$/.test(k)):[]);
    this.fieldChests={};
    for (const [key,r] of Object.entries(save.fieldChests||{})) {
      if (r?.opened===true && /#\d+$/.test(key)) this.fieldKills.add(key);
      if (!this.fieldKills.has(key) || !Number.isFinite(r?.x) || !Number.isFinite(r.y) || !Array.isArray(r.drops)) continue;
      const drops=r.drops.filter(d=>positive(d?.count) && this.item(slotKey(d)));
      if (drops.length) this.fieldChests[key]={x:r.x,y:r.y,opened:r.opened===true,drops};
    }
    this.equipped=[null,null,null];
    this.effects={};
    for (const [i,key] of (Array.isArray(save.equipped)?save.equipped.slice(0,3):[]).entries())
      if (key) this.equip(i,key);
  }
  item(key) {
    const match=/^(\d+)(?:@([0-8])(?:\+([1-9]\d{0,2}))?)?$/.exec(key);
    if (!match) return;
    const [,id,g=0,remainder=0]=match,grade=Number(g),points=Number(remainder);
    const item=this.source.items[id];
    if (!item || (grade && item.grades && !item.grades[grade])) return;
    return {...item,grade,points,dir:item.gradeDir?.[grade]??item.dir,slot:String(key),icon:item.gradeIcon?.[grade]??item.icon,
      idle:item.gradeIdle?.[grade]??item.idle,description:item.descriptions?.[grade]??item.description,
      effect:bottle(item.id,item.grades?.[grade])??item.effect};
  }
  equip(index,key) {
    if (![0,1,2].includes(index)) return false;
    if (key!=null) {
      key=String(key);
      if (this.item(key)?.kind!=="equipment" || !this.carried[key] ||
          this.equipped.filter((e,i)=>i!==index && e===key).length>=this.carried[key]) return false;
    }
    this.equipped[index]=key;
    this.effects={};
    for (const id of this.equipped) {
      for (const {code,value} of this.item(id)?.bonuses||[])
        this.effects[code]=(this.effects[code]||0)+value;
    }
    return true;
  }
  get defense(){return this.equipped.reduce((sum,k)=>sum+(this.item(k)?.defense||0),0);}
  bonus(code){return this.effects[code]||0;}
  revive() {
    const index=this.equipped.findIndex(k=>this.item(k)?.bonuses?.some(b=>b.code===17));
    if (index<0) return 0;
    const key=this.equipped[index];
    const heal=this.item(key).bonuses.find(b=>b.code===17).value;
    this.equip(index,null);
    if (!--this.carried[key]) delete this.carried[key];
    return heal;
  }
  has(id){return this.equipped.some(k=>this.item(k)?.id===id);}
  get capacity(){return this.bags.reduce((size,id)=>size+((this.source.prices?.bag.add??{371:6,372:7,373:9,374:10})[id]||0),capacity+this.extra);}
  get size(){return packedSize(this.carried);}
  space(item) {
    if (dedicated(item.id)) return Math.max(0,(this.source.prices?.byItem[item.id]?.limit||9)-(this.carried[item.id]||0));
    return Math.max(0,this.capacity-this.size);
  }
  snapshot(){
    const {money,xp,foodHP,carried,opened,equipped,archive,prisms,rewards,pending,bags}=this;
    const gardens={};
    for (const [key,rows] of Object.entries(this.gardens)) {
      const alive=rows.filter(p=>p.drop?p.drop.count>0:p.wild || !p.done);
      if (alive.length) gardens[key]=alive;
    }
    const purchases={};
    for (const [oeb,rows] of Object.entries(this.purchases)) {
      const live=rows.filter(r=>r.count>0);
      if (live.length) purchases[oeb]=live;
    }
    const liveChests=boxes=>Object.fromEntries(Object.entries(boxes).flatMap(([key,box])=>{
      const drops=box.drops.filter(r=>r.count>0);
      return drops.length?[[key,{...box,drops}]]:[];
    }));
    const chests=liveChests(this.chests), fieldChests=liveChests(this.fieldChests);
    return {money,xp,foodHP,carried,opened,equipped,archive,prisms,rewards,pending,bags,gardens,chests,
      purchases,fieldKills:[...this.fieldKills],fieldChests,box:this.box,coins:this.coins,shopFlags:this.shopFlags,maps:this.maps,obtained:this.obtained,gates:this.gates,
      bestRanks:this.bestRanks,meals:this.meals,metMaury:this.metMaury,effectsLeft:this.effectsLeft,extra:this.extra,round:this.round,keyRing:this.keyRing};
  }
  beginRound(chapter) {
    if (!chapter) return;
    if (!this.round && this.keyRing[""]) {
      this.keyRing[chapter]=(this.keyRing[chapter]||0)+this.keyRing[""];
      delete this.keyRing[""];
    }
    this.round=chapter;
  }
  get keys(){return this.keyRing[this.round]||0;}
  openGate(lock,id,save) {
    if (this.gates[lock.flag]) return true;
    if (id!==lock.id || !positive(lock.count) || !(this.carried[id]>=lock.count)) return false;
    const {carried,gates}=this;
    this.gates={...gates,[lock.flag]:true};
    this.carried={...carried};
    if (!(this.carried[id]-=lock.count)) delete this.carried[id];
    let ok=false;
    try {ok=save()===true;}
    catch {ok=false;}
    if (!ok) Object.assign(this,{carried,gates});
    return ok;
  }
  recoverKey(rule) {
    if (!rule || this.keys) return;
    if (rule.rewardOeb && this.rewards[rule.rewardOeb] ||
        rule.saveFlag!=null && this.opened["flag"+rule.saveFlag])
      this.keyRing[this.round]=1;
  }
  unlock(key,spec) {
    const rule=spec.unlock;
    if (Object.hasOwn(this.opened,key) || rule?.id!==632 || this.keys<rule.count) return false;
    this.keyRing[this.round]-=rule.count;
    if (!this.keys) delete this.keyRing[this.round];
    return true;
  }
  collect(item,count) {
    if (item.id===615 && this.round) {
      this.maps[this.round]=1;
    } else if (item.id===632) {
      this.keyRing[this.round]=this.keys+count;
    } else if (item.id>=617 && item.id<632) {
      this.carried[item.slot]=(this.carried[item.slot]||0)+count;
    } else if (item.archiveId!=null) {
      this.archive[item.archiveId]=Math.max(1,this.archive[item.archiveId]||0);
    } else if (item.skillId!=null) {
      this.prisms[item.skillId]=(this.prisms[item.skillId]||0)+count;
    } else if (item.kind==="bag") {
      if (!this.bags.includes(item.id)) this.bags.push(item.id);
    } else return false;
    return true;
  }
  // Keep the first-clear award in the same snapshot as the win. In a full
  // inventory only the excess consumables wait for space.
  clearRoom(oeb,rating,result,location) {
    const slots=this.source.rewardSlots?.[oeb]||[];
    const rows=[];
    if (this.rewards[oeb]) {
      if (!rating || !result || !this.source.battlePay.repeat[oeb]) return [];
      rows.push(...rating.repeat(slots));
    } else {
      rows.push(...slots.filter(r=>r.slot<3 && r.id>0));
      for (const spec of this.source.sources[oeb]||[]) {
        for (const drop of spec.drops)
          if (this.source.items[drop.id]?.skillId!=null) rows.push(drop);
      }
    }
    if (result && rating && this.source.battlePay.byOeb[oeb]!=null) {
      this.bestRanks[oeb]=Math.min(result.index,this.bestRanks[oeb]??4);
      rows.push(...result.coins);
    }
    if (!rows.length) return [];
    const given=[],drops=[];
    for (const row of rows) {
      const drop={id:row.id,grade:row.grade,count:row.count};
      const item=this.item(slotKey(drop));
      if (!item || !positive(drop.count)) continue;
      given.push({...item,count:row.count});
      if (location && !this.source.battlePay.directItems.includes(item.id)) drops.push(drop);
      else {
        this.pickup(drop);
        if (drop.count && item.kind!=="coin") this.pending.push(drop);
      }
    }
    if (location) {
      // Keep any uncollected rewards on a replay, including a partial stack.
      for (const d of this.chests[oeb]?.drops||[]) if (d.count) {
        const same=drops.find(row=>slotKey(row)===slotKey(d));
        if (same) same.count+=d.count;
        else drops.push(d);
      }
      this.chests[oeb]={...location,rank:result.rank,opened:false,drops};
    }
    this.rewards[oeb]=true;
    return given;
  }
  open(key,spec,random=Math.random) {
    if (Object.hasOwn(this.opened,key)) return this.opened[key];
    const drops=[...spec.drops];
    for (const list of spec.rolls||[]) {
      let roll=random()*100;
      for (const row of list) {
        roll-=row.chance;
        if (roll<0) {drops.push(row);break;}
      }
    }
    return this.opened[key]=drops.filter(d=>positive(d.count)&&this.source.items[d.id])
      .map(({id,count,grade})=>({id,count,grade}));
  }
  pickup(drop) {
    const item=this.item(slotKey(drop));
    if (!item || !positive(drop.count)) return 0;
    if (this.collect(item,drop.count)) {
      const count=drop.count;
      drop.count=0;
      return count;
    }
    const prices=this.source.prices;
    const coin=prices?.coins.find(c=>c.id===item.id);
    let count=drop.count;
    if (item.kind==="coin") {
      if (coin && !coin.gold) {
        count=Math.min(count,coin.limit-(this.coins[item.id]||0));
        if (count<=0) return 0;
        this.coins[item.id]=(this.coins[item.id]||0)+count;
      } else {
        const cap=prices?.maxGold??999999;
        this.money=Math.max(this.money,Math.min(cap,this.money+(coin?.gold??item.value)*count));
      }
    } else {
      count=Math.min(count,this.space(item));
      if (!count) return 0;
      this.carried[item.slot]=(this.carried[item.slot]||0)+count;
      if (item.kind==="equipment") this.obtained[item.id]=1;
    }
    drop.count-=count;
    return count;
  }
  claim() {
    for (const drop of this.pending) this.pickup(drop);
    this.pending=this.pending.filter(row=>row.count);
  }
  tickEffects() {
    let expired=false;
    for (const id in this.effectsLeft) if (--this.effectsLeft[id].frames<=0) {
      delete this.effectsLeft[id];
      expired=true;
    }
    return expired;
  }
  effect(id,i=0) {return this.effectsLeft[id]?.values[i]??0;}
  eatMany(items,xpBonus=0) {
    if (!Array.isArray(items) || !items.length || items.length>(this.source.pallet?.food?.capacity??10)) return;
    // Validate the whole selection against stock before eating. A returned
    // core or pending drop from one bite cannot pay for another bite.
    const left={...this.carried};
    for (const chosen of items) {
      const slot=chosen?.slot;
      if (!(left[slot]>0) || !edible(this.item(slot))) return;
      left[slot]--;
    }
    const rows=items.map(({slot})=>this.eat(slot,xpBonus));
    const sum=k=>rows.reduce((n,row)=>n+(row[k]||0),0);
    return {xp:sum("xp"),hp:sum("hp"),maxHp:sum("maxHp"),rows};
  }
  eat(id,xpBonus=0) {
    const item=this.item(id);
    if (!this.carried[id] || !item?.effect || !(edible(item) || item.kind==="potion")) return;
    if (!--this.carried[id]) delete this.carried[id];
    const e={...item.effect};
    if (e.next && this.item(e.next)) {
      const next={id:e.next,count:1};
      if (!this.pickup(next)) this.pending.push(next);
    }
    if (e.status) this.effectsLeft[item.id]={...e.status,slot:item.slot};
    if (e.xp && edible(item)) e.xp=earnedExperience(e.xp,this.effect(399),xpBonus);
    this.xp+=e.xp||0;
    this.foodHP=Math.min(9999,this.foodHP+(e.maxHp||0));
    this.claim();
    return edible(item)?{...e,hp:Math.floor((e.hp||0)*(100+this.bonus(20))/100)}:e;
  }
}

const touches=(a,b)=>a && b && a.x1<=b.x2 && a.x2>=b.x1 && a.y1<=b.y2 && a.y2>=b.y1;
export class LootRoom {
  constructor(inventory,load,scene,save,notify,support) {
    this.support=support;
    this.bag=inventory;
    this.load=load;
    this.scene=scene;
    this.save=save;
    this.notify=notify;
    this.rigs=new Map();
    this.objects=[];
    this.drops=[];
    this.debris=[];
    this.active=true;
  }
  rig(dir) {
    if (!this.rigs.has(dir)) {
      // All bottle grades use the exact same three OnMemory textures.
      const atlas=dir.startsWith("item-actions/bottles/")?this.rig("loot/treasure"):null;
      const task=this.load(dir,atlas);
      this.rigs.set(dir,task);
      task.catch(()=>this.rigs.delete(dir));
    }
    return this.rigs.get(dir);
  }
  async spawn(dir,clip,x,y,order=320) {
    const ch=await this.rig(dir);
    if (!this.active) return;
    const actor=new AnimPlayer(ch.data,ch.textures,order);
    actor.play(clip);
    actor.group.position.set(x,y,0);
    this.scene.add(actor.group);
    return {actor,x,y,hitbox:ch.hitbox};
  }
  async enter(room,bounds,sources=[]) {
    const mix=this.bag.source.mix;
    const lesson=mix?.lessons[room.oeb];
    this.bounds=bounds;
    this.bag.extra=(lesson || room.stage==="MAURY_COOKING")?3:0;
    if (lesson?.mandrakeIndex!=null) {
      const unit=room.units[lesson.mandrakeIndex],spec=mix.mandrakes[lesson.variant];
      const key=room.oeb+"#"+lesson.mandrakeIndex;
      const y=this.support(unit.x,-unit.y);
      if (this.bag.opened[key]) {
        const [x1,y1]=this.bag.opened[key][0]?.where||[unit.x,y];
        await this.scatter({key,x:x1,y:y1});
      } else {
        const plant=await this.spawn(spec.dir,spec.actions.buried,unit.x,y,340);
        this.plant=new Mandrake(this,plant,spec,key,unit,bounds);
      }
    }
    this.bag.beginRound(room.chapter);
    this.oeb=room.oeb;
    this.fieldPaid=new Set([...this.bag.fieldKills].filter(k=>k.startsWith(room.oeb+"#")));
    if (this.bag.source.fieldDrops)
      await Promise.all([...this.fieldPaid].map(k=>this.showFieldChest(k)));
    await Promise.all((this.bag.purchases[room.oeb]||[]).map(d=>this.placeDrop(d,...d.where,40,{contact:0})));
    const {rooms,crates}=this.bag.source;
    const objects=[...(rooms[room.oeb]||[]),...(crates?.[room.oeb]||[])];
    const egg=this.bag.source.fieldDrops?.egg;
    if (egg) for (const row of this.bag.source.sources[room.oeb]||[]) {
      if (row.classId===12 && row.variant===29 && row.saveFlag!=null) objects.push({...row,...egg});
    }
    // Four OEB sources are nonstandard destructibles. The invisible pair
    // have a damage region but no visible rig. Never turn them into chests.
    for (const row of sources) if (row.special?.trigger==="hit") {
      objects.push({...row,...row.special});
    }
    await Promise.all(objects.map(async spec=>{
      const unit=room.units[spec.unitIndex];
      if (spec.locked && !spec.unlock || !unit || !Number.isFinite(unit.x) || !Number.isFinite(unit.y)) return;
      const key=spec.saveFlag==null?room.oeb+"#"+spec.unitIndex:"flag"+spec.saveFlag;
      const opened=Object.hasOwn(this.bag.opened,key);
      if (opened && spec.kind!=="chest" && !this.bag.opened[key].some(d=>d.count)) return;
      // OEB spawn points can be above a walkable platform or under a
      // slope. Resolve against the same one-way surfaces used by the hero.
      const x=spec.special?.x??unit.x;
      const floor=spec.special && !spec.snapToFloor ? -spec.y : this.support(x,-unit.y);
      const record=spec.dir ? await this.spawn(spec.dir,spec.idle,x,floor) : {x,y:floor};
      if (!record) return;
      if (record.actor) record.actor.group.position.y-=spec.offsetZ||0;
      if (spec.sound) this.openingCue(record.actor,spec.open,spec.sound);
      if (!opened) this.bag.recoverKey(spec.unlock?.recoverAfter);
      const obj={...record,key,spec,opened};
      this.objects.push(obj);
      if (opened) {
        if (spec.kind==="chest") obj.actor.play(spec.open,{loop:false,frame:obj.actor.anims[spec.open].frames-1});
        else if (obj.actor) obj.actor.group.visible=false;
        await this.scatter(obj);
      }
    }));
  }
  async scatter(obj) {
    const rows=obj.field?.drops??obj.reward?.drops??this.bag.opened[obj.key];
    await Promise.all(rows.map(async(drop,n)=>{
      if (!drop.count) return;
      const item=this.bag.item(slotKey(drop));
      if (!item) return;
      const aim=obj.x+((n+1)%2?1:-1)*(44+Math.floor(n/2)*48);
      const x=Math.max(this.bounds.x1+40,Math.min(this.bounds.x2-40,aim));
      const y=obj.spec?.special?this.support(x,obj.y):obj.reward||obj.field?this.support(x,obj.y+100):obj.y;
      await this.placeDrop(drop,x,y);
    }));
  }
  fieldDrop(enemy,progress,random) {
    const key=enemy.ordinal;
    if (!this.active || !this.bag.fieldKills.has(key) || !key.startsWith(this.oeb+"#") ||
        this.fieldPaid.has(key) || !Number.isFinite(enemy.x) || !Number.isFinite(enemy.y)) return;
    this.fieldPaid.add(key);
    const drops=rollFieldDrop(this.bag,this.oeb,enemy,progress,random);
    if (!drops.length) return;
    const x=Math.max(this.bounds.x1+40,Math.min(this.bounds.x2-40,enemy.x));
    // Save the roll synchronously with fieldKills, before any texture I/O.
    this.bag.fieldChests[key]={x,y:this.support(x,enemy.y),opened:false,drops};
    return this.showFieldChest(key).catch(e=>console.warn("field chest",key,e));
  }
  async showFieldChest(ordinal) {
    const field=this.bag.fieldChests[ordinal];
    if (!field?.drops.some(d=>d.count)) return;
    const {x,y}=field, spec=this.bag.source.fieldDrops.box;
    if (field.opened) return this.scatter({x,y,field});
    const record=await this.spawn(spec.dir,spec.idle,x,y,330);
    if (!record) return;
    this.openingCue(record.actor,spec.open,this.bag.source.fieldDrops.sound);
    this.objects.push({...record,key:"field:"+ordinal,spec,field,opened:false});
  }
  openingCue(actor,open,note) {
    actor.soundTrack=(clip,lo,hi)=>{
      if (note && clip===open && note.frame>lo && note.frame<=hi)
        playCue(note.cue,.24*note.level/100);
    };
  }
  async showReward(oeb,audio) {
    const reward=this.bag.chests[oeb];
    if (!reward || this.objects.some(o=>o.reward===reward)) return;
    const {x,y,rank,opened}=reward;
    const record=await this.spawn("village/reward-chest","IDLE_"+rank,x,y,330);
    if (!record) return;
    const {actor}=record;
    const surface=floorMaterial(audio?.motion,audio?.columns,x,y);
    actor.soundTrack=(clip,lo,hi)=>{
      for (const [frame,id,cue,level,stop] of actor.data.sounds[clip]||[]) {
        if (frame>lo && frame<=hi && !stop && cue)
          playCue(id===30?actor.data.surfaceCues[surface]||cue:cue,.24*level/100);
      }
    };
    const spec={kind:"chest",open:"OPEN_"+rank,releaseFrame:actor.data.releaseFrame};
    const obj={...record,key:"clear:"+oeb,spec,reward,opened};
    this.objects.push(obj);
    if (opened) {
      actor.play(spec.open,{loop:false,frame:actor.anims[spec.open].frames-1});
      await this.scatter(obj);
    }
  }
  async placeDrop(drop,x,y,age=0,toss=null) {
    const item=this.bag.item(slotKey(drop));
    if (!item || !drop.count || !this.active) return;
    const marker={drop,x,y,age,toss};
    this.drops.push(marker);
    await this.paintDrop(marker,item);
  }
  async paintDrop(marker,item) {
    const serial=marker.serial=(marker.serial||0)+1;
    marker.actor?.dispose();
    marker.actor=null;
    try {
      const obj=await this.spawn(item.dir,item.idle,marker.x,marker.y,470);
      if (obj && marker.drop.count && serial===marker.serial) {
        marker.actor=obj.actor;
        const pos=marker.toss?.path?.[Math.max(0,marker.age-1)];
        if (pos) marker.actor.group.position.set(pos[0],pos[1],0);
      }
      else obj?.actor.dispose();
    } catch(e) {console.warn("item",item.id,e);}
  }
  canTransform(grade) {
    const tables=this.bag.source.transmute?.byItem;
    return this.active && this.drops.some(({drop})=>drop.count && tables?.[drop.id]?.[grade]!=null);
  }
  transform(grade,random=Math.random) {
    const spec=this.bag.source.transmute;
    if (!spec || !this.active) return 0;
    const changes=[];
    for (const marker of this.drops) {
      const {id,count}=marker.drop;
      const entry=spec.byItem[id]?.[grade];
      if (!count || entry==null) continue;
      // 0x81495f32 returns (rand & 32767) / 32767. Exactly 100 is possible.
      const f=Math.fround;
      let roll=f(f(Math.floor(random()*32768)/32767)*100);
      const row=spec.tables[entry].find(r=>{
        if (roll<r.chance) return true;
        roll=f(roll-r.chance);
        return false;
      });
      const item=row && this.bag.item(slotKey(row));
      if (!row || item) changes.push({row,item,marker});
    }
    // Preserve the object shared with opened[key], including its position.
    // A reload must show the roll that was already paid for.
    for (const {row,item,marker} of changes) {
      if (!row) {
        marker.drop.count=0;
        marker.actor?.dispose();
        marker.actor=null;
        continue;
      }
      Object.assign(marker.drop,{id:row.id,count:row.count,grade:row.grade});
      delete marker.drop.points;
      Object.assign(marker,{prompted:false,full:false,age:40});
      this.paintDrop(marker,item);
    }
    return changes.length;
  }
  splinter(obj,dir) {
    const {debris:d,fragments}=obj.spec,rad=Math.PI/180;
    for (let i=0;i<d.count;i++) {
      const angle=(90-dir*d.angle-d.angle+i*2*d.angle/d.count+(Math.random()-.5)*4.5)*rad;
      const speed=d.speed+d.speedMinAdd+Math.random()*(d.speedMaxAdd-d.speedMinAdd);
      const vx=speed*Math.cos(angle),vy=speed*Math.sin(angle),radius=10+Math.random()*20;
      const actor=new AnimPlayer(obj.actor.data,obj.actor.textures,485+i);
      actor.play(fragments[Math.floor(Math.random()*fragments.length)]);
      actor.group.position.set(obj.x+Math.cos(i*Math.PI/2)*radius+vx,
        obj.y-Math.sin(i*Math.PI/2)*radius*3+vy,0);
      this.scene.add(actor.group);
      this.debris.push({actor,vx,vy,spin:18*rad,life:300});
    }
  }
  updateDebris(state) {
    for(let i=this.debris.length-1;i>=0;i--) {
      const p=this.debris[i],{actor}=p,pos=actor.group.position;
      actor.update(1);
      pos.x+=p.vx;
      const floor=this.support(pos.x,pos.y);
      pos.y+=p.vy;
      p.vy-=.7;
      actor.group.rotation.z+=p.spin;
      if (pos.y<floor && p.vy<0) {
        if (p.vy>-5) p.life=0;
        pos.y=floor;
        p.vy*=-.5;
        if (Math.hypot(p.vx,p.vy)<15) actor.group.rotation.z=p.spin=0;
      }
      if (--p.life<=0 || Math.abs(pos.x-state.camX)>state.viewW/2+64) {
        actor.dispose();
        this.debris.splice(i,1);
      }
    }
  }
  open(obj,dir=1) {
    const {actor,spec,key}=obj;
    if (!this.active || obj.opened) return;
    if (spec.locked && !this.bag.unlock(key,spec)) {
      this.notify("鑰匙孔相當小，一般鑰匙不可能合用。");
      play("cancel");
      return;
    }
    obj.opened=true;
    if (spec.debris) this.splinter(obj,dir);
    actor?.play(spec.open,{loop:false});
    if (spec.special?.rig==="penitente") {
      // #10 is a separate effect, anchored at the same origin one draw
      // group in front of #9. The body's 60-frame fade does not affect it.
      const fx=obj.candle=new AnimPlayer(actor.data,actor.textures,actor.baseOrder+actor.data.maxLayers+1);
      fx.group.position.copy(actor.group.position);
      this.scene.add(fx.group);
      fx.play("CANDLESTICK",{loop:false});
      fx.onEnd=()=>{fx.dispose();obj.candle=null;};
    }
    if (obj.reward) obj.reward.opened=true;
    else if (obj.field) obj.field.opened=true;
    else {
      if (!spec.sound) play(spec.kind==="chest"?"open":"break");
      this.bag.open(key,spec);
    }
    this.save();
    if (spec.special && !spec.releaseFrame) this.scatter(obj);
    else obj.wait=spec.releaseFrame||0;
    if (actor && spec.kind!=="chest") actor.onEnd=()=>{
      if (spec.special && obj.wait!=null) this.release(obj);
      if (obj.fading==null) actor.group.visible=false;
    };
  }
  release(obj) {
    delete obj.wait;
    if (obj.spec.special?.rig==="penitente") obj.fading=60;
    if (obj.field) obj.fading=obj.spec.fade;
    this.scatter(obj);
  }
  lockAt(state) {
    return this.objects.find(o=>o.spec.locked && !o.opened &&
      Math.abs(o.x-state.x)<115 && Math.abs(o.y-state.y)<=100);
  }
  hit(box,fromX) {
    let hit=false;
    if (this.plant && !this.plant.obj.opened) {
      const {actor:a,x,y,hitbox}=this.plant.obj;
      const body=union(hurtBoxes(hitbox,a.animName,a.segIndex,a.anim.segs[a.segIndex],x,y,this.plant.face));
      if (touches(box,body)) hit=this.plant.hit(fromX);
    }
    for (const obj of this.objects) {
      if (obj.opened || obj.spec.locked) continue;
      const {actor:a,x,y,hitbox}=obj;
      const origin=obj.spec.kind==="egg"?a.group.position.y:y;
      let body=a && union(hurtBoxes(hitbox,a.animName,a.segIndex,a.anim.segs[a.segIndex],x,origin,1));
      if (!body && obj.spec.special) {
        const [l,t,r,b]=obj.spec.special.hurt;
        body={x1:x+l,x2:x+r,y1:y-b,y2:y-t};
      }
      if (!touches(box,body)) continue;
      this.open(obj,x<fromX?-1:1);
      hit=true;
    }
    return hit;
  }
  step(state,down) {
    let picked=false;
    this.plant?.frame(state);
    if (this.debris.length) this.updateDebris(state);
    for (const obj of this.objects) {
      obj.candle?.update(1);
      if (obj.fading>0) {
        obj.actor.setOpacity(--obj.fading/60);
        if (!obj.fading) obj.actor.group.visible=false;
      }
      if (obj.actor?.group.visible) obj.actor.update(1);
      if (obj.wait!=null && --obj.wait<=0) this.release(obj);
    }
    for (const m of this.drops) {
      if (!m.drop.count) continue;
      m.age++;
      if (m.actor) {
        if (m.toss) {
          const pos=m.toss.path?.[m.age-1];
          if (pos) m.actor.group.position.set(pos[0],pos[1],0);
          else m.actor.group.position.set(m.x,m.y+20,0);
        } else m.actor.group.position.y=m.y+20+Math.max(0,4*m.age-.1*m.age*m.age);
        m.actor.update(1);
      }
      if (m.toss ? m.age<m.toss.contact || Math.hypot(m.x-state.x,m.y-state.y)>130
                 : m.age<36 || Math.abs(m.x-state.x)>74 || Math.abs(m.y-state.y)>80) continue;
      const item=this.bag.item(slotKey(m.drop));
      if (!down && item.kind!=="coin") {
        if (!m.prompted) {this.notify("↓　"+item.name);m.prompted=true;}
        continue;
      }
      const count=this.bag.pickup(m.drop);
      if (!count) {
        if (!m.full) {this.notify("背包已滿");m.full=true;}
        continue;
      }
      if (!m.drop.count) {m.actor?.dispose();m.actor=null;}
      this.notify(item.name+"　× "+count,item.icon);
      if (item.kind!=="coin") picked=true;
      const cue=this.pickupCues?.[item.kind==="coin"?"coin":"item"];
      if (!cue || !playCue(cue,.26)) play("confirm");
      this.save();
    }
    return picked;
  }
  dispose() {
    this.active=false;
    this.plant?.obj.actor.dispose();
    for (const obj of this.objects) obj.candle?.dispose();
    for (const obj of [...this.objects,...this.drops,...this.debris]) obj.actor?.dispose();
    for (const ch of this.rigs.values()) ch.then(r=>{if (!r.shared) r.textures.forEach(t=>t?.dispose());},()=>{});
  }
}

// Manual p.30 and the ITEMRING prompts use a separate action from pause.
// A modal owns the same physical keys, so using food cannot start a combo.
const lastCategory=new WeakMap();
const lastView=new WeakMap();
export function itemRing(bag,version,use,close,options) {
  // SystemMsg 578–584 follow ringGroups. Gate keys and scripted lessons
  // take priority over the user's general-purpose starting category.
  const preferred=(items,eligible=()=>true)=>{
    if (options?.lesson || options?.gate) return -1;
    const category=options?.category<7 ? options.category : lastCategory.get(bag);
    return items.findIndex(it=>categoryIndex(it)===category && eligible(it));
  };
  const mix=options?.table?.rules?mixing(bag,{...options,preferred}):null;
  const pallet=bag.source.pallet,msg=pallet?.messages||{};
  // v2.3 three-mode isolation: a finger tap opens the ring through the HUD
  // (HP bar / chest cameo), so keycaps are gone and the close action reads as
  // a touch button instead of "取消".
  const labels=pallet?.categoryIds||[712,713,714,716,715,717,718];
  const categoryName=group=>msg[labels[group]]||["食物","魔藥","原質溶液","食材‧其他","裝備","曼陀羅草","種子"][group];
  // Older local builds only baked the seed strings. Retain usable buttons
  // when loading an older manifest or a fixture without a pallet.
  const fallback={827:"使用",828:"調合",829:"執行",830:"添加",831:"搜尋調合",832:"種植",833:"一併種植",
    834:"裝備",835:"卸除",839:"食用",840:"一併食用"};
  // v2.3: the keycap follows the live input mode (F→Y on pad, R3 for the
  // backpack view); touch hides the keycap entirely via CSS.
  const miniKeys={823:"interact",824:"attack",825:"absorb"};
  const command=(cls,id,handler,suffix="")=>{
    const b=add("button",cls,(msg[id]||fallback[id])+suffix);
    b.dataset.ringAction=miniKeys[pallet?.controls?.[id]]||(cls==="ring-combine"?"attack":"interact");
    b.onclick=handler;
  };
  const box=document.createElement("section");
  box.id="itemRing";
  box.setAttribute("role","dialog");
  box.setAttribute("aria-label",msg[649]||"道具環");
  box.dataset.hero=options?.hero||"gwen";
  document.body.append(box);
  const add=(tag,cls,text)=>{
    const e=document.createElement(tag);
    e.className=cls;
    e.textContent=text;
    box.append(e);
    return e;
  };
  let current=0;
  const gate=options?.gate;
  const items=Object.keys(bag.carried).map(id=>bag.item(id)).filter(i=>!gate || options.ids.includes(i.id));
  if (gate && bag.keys) items.push(bag.item(632));
  if (gate) {
    box.dataset.lock=gate.flag;
    box.setAttribute("aria-label","使用鑰匙");
  }
  const seeds=[],foods=[];
  const sow=options?.garden && !options.lesson;
  const pages=ringPages(items,!!gate);
  const selection=pages.map(page=>page.indices[0]);
  const views=pallet?.views && !gate && !options?.lesson;
  const grid=bagGrid(items);
  let page=0,equipSlot=null,packed=views && !!lastView.get(bag),sheet=0,search=null,stats=false;
  function switchView() {
    if (!views || seeds.length || foods.length || equipSlot!==null || search) return;
    if (mix?.active) stats=!stats;
    else {packed=!packed;lastView.set(bag,packed);}
    play("select");choose(current);
  }
  const batchable=it=>views && options.eatBatch && edible(it);
  const canEquip=it=>!gate && !mix?.active && !options?.lesson && options?.equip && it?.kind==="equipment";
  function equipAction(item) {
    const worn=bag.equipped.indexOf(item.slot);
    if (worn>=0) return equip(worn,null);
    const free=bag.equipped.indexOf(null);
    if (free>=0) return equip(free,item.slot);
    equipSlot=0;
    choose(current);
  }
  function equip(index,slot) {
    if (!options.equip(index,slot)) return play("cancel");
    equipSlot=null;
    play("confirm");
    choose(current);
  }
  const available=it=>it.id===632?bag.keys:bag.carried[it.slot]-
    (foods.length?foods:seeds).filter(s=>s.slot===it.slot).length;
  const notice=message=>{
    play("cancel");
    const description=box.querySelector(".ring-info");
    if (description) description.textContent=message;
  };
  function addSeed() {
    const it=items[current];
    if (!sow || it?.kind!=="seed") return;
    if (!available(it)) return notice("已選取這種種子的全部數量。");
    if (seeds.length>=bag.source.pallet.capacity) return notice(bag.source.pallet.messages[143]||"無法再追加更多。");
    if (seeds.length+options.garden.size>=bag.source.pallet.limit) return notice(bag.source.pallet.messages[746]||"已無法再播種。");
    seeds.push(it);
    play("select");
    choose(current);
  }
  function addFood() {
    const it=items[current];
    if (!batchable(it) || !available(it) || foods.length>=pallet.food.capacity) return notice(msg[143]);
    foods.push(it);
    play("select");choose(current);
  }
  function plant(it,discard=false) {
    const result=options.sow((seeds.length?seeds:[it]).map(s=>s.slot),discard);
    if (result!==true) return notice(result);
    play("confirm");leave();
  }
  let closed=false;
  function leave(){
    if (closed) return;
    closed=true;
    unsubscribe();
    disposeRing(box);
    scope.release();
    close();
  }
  function combine() {
    if (!mix || !items.length) return;
    const index=mix.add(items[current],items);
    if (mix.active) {play("select");choose(index??current);}
  }
  function cancel() {
    if (equipSlot!==null) {equipSlot=null;play("cancel");choose(current);return;}
    if (seeds.length || foods.length) {
      (foods.length?foods:seeds).pop();play("cancel");choose(current);
      return;
    }
    if (!mix?.active) return leave();
    mix.cancel();
    if (!mix.active) stats=false;
    choose(current);
  }
  function findRecipe() {
    if (!views || !mix?.active || search) return;
    const choices=mix.search();
    if (!choices.length) return;
    search=drawRecipeList(box,pallet,choices,version,{
      back:actionKey("guard"),
      close(){search=null;play("cancel");choose(current);},
      confirm(row){
        if (!mix.apply(row)) return false;
        play("confirm");leave();return true;
      },
      play
    });
  }
  function selectCategory(i) {
    if (i===page || seeds.length || equipSlot!==null || !pages[i]?.indices.length) return;
    play("select");choose(selection[i]);
  }
  function changeCategory(step) {
    if (packed) {
      if (grid.sheets>1 && !seeds.length && equipSlot===null) {
        const next=(sheet+step+grid.sheets)%grid.sheets;
        play("select");choose(grid.ordinary[next*32]);
      }
      return;
    }
    for (let n=1;n<pages.length;n++) {
      const i=(page+step*n+pages.length)%pages.length;
      if (pages[i].indices.length) return selectCategory(i);
    }
  }
  function move(step) {
    if (!items.length) return;
    if (equipSlot!==null) {
      equipSlot=(equipSlot+step+bag.equipped.length)%bag.equipped.length;
      play("select");choose(current);return;
    }
    if (packed) {
      const next=grid.next(current,sheet,step);
      if (next!==current) {play("select");choose(next);}
      return;
    }
    const list=pages[page].indices;
    if (list.length<2) return;
    play("select");choose(list[(list.indexOf(current)+step+list.length)%list.length],step);
  }
  function useAt(i) {
    if (equipSlot!==null) return equip(equipSlot,items[current].slot);
    if (i!==current) {choose(i);return;}
    const item=items[i];
    if (foods.length) {
      const result=options.eatBatch(foods.slice());
      if (result===true) {play("confirm");leave();}
      else notice(result);
      return;
    }
    if (seeds.length) return plant(item);
    if (gate) {
      if (!item) return;
      const result=use(item);
      if (result===true) {play("confirm");leave();}
      else notice(result);
      return;
    }
    if (mix?.active) {
      if (mix.commit(item)) {play("confirm");leave();}
      else play("cancel");
      return;
    }
    if (options?.lesson) {
      if (mix?.canStart(item)) combine();
      return;
    }
    if (canEquip(item)) return equipAction(item);
    if (sow && (item?.kind==="seed" || item?.id===212)) return plant(item);
    if (item?.kind==="potion" && !item.effect)
      return notice("此魔藥的效果尚未實裝，已保留在背包中。");
    if (!item?.effect || !(edible(item) || item.kind==="potion")) return;
    const result=use(item);
    if (result===true) {play("confirm");leave();}
    else if (result) notice(result);
  }
  function choose(index,turn=0) {
    current=(index+items.length)%(items.length||1);
    delete box.dataset.search;
    delete box.dataset.result;
    page=Math.max(0,pages.findIndex(group=>group.indices.includes(current)));
    selection[page]=current;
    box.replaceChildren();
    const item=items[current];
    options?.focus?.(item);
    box.dataset.selected=item?.id??"";
    box.dataset.slot=item?.slot??"";
    if (packed) sheet=grid.cells[current]?.sheet??sheet;
    box.dataset.page=String(packed?sheet:page);
    box.dataset.view=packed?"bag":"ring";
    box.dataset.category=String(pages[page].group);
    if (item && !gate && !options?.lesson) lastCategory.set(bag,pages[page].group);
    if (!gate) {
      const active=pages[page].group;
      const caption=add("p","ring-category-name",item?categoryName(active):msg[711]||"無");
      caption.setAttribute("aria-live","polite");
      for (const [i,row] of (packed?[]:pages).entries()) {
        const control=add("button","ring-category","");
        control.dataset.group=String(row.group);
        control.disabled=!row.indices.length || seeds.length>0 || equipSlot!==null;
        control.setAttribute("aria-label",categoryName(row.group)||String(row.group));
        control.setAttribute("aria-current",String(!!item && i===page));
        control.onclick=()=>selectCategory(i);
      }
      if (!seeds.length && equipSlot===null && (packed?grid.sheets>1:pages.filter(g=>g.indices.length).length>1)) {
        add("button","ring-prev","").onclick=()=>changeCategory(-1);
        add("button","ring-next","").onclick=()=>changeCategory(1);
      }
      if (views && !seeds.length && !foods.length && equipSlot===null) {
        const label=mix?.active?msg[stats?796:795]:msg[packed?773:772];
        const button=add("button","ring-view",label.split("@#(23)")[1]);
        button.dataset.ringAction="emit";button.onclick=switchView;
      }
    }
    if (item) {
      const visible=packed?grid.visible(sheet):pages[page].indices;
      const selected=visible.indexOf(current);
      visible.forEach((idx,n)=>{
        const it=items[idx],offset=n-selected;
        const el=add("button","ring-slot","");
        el.style.left=50+32*Math.sin(offset*2*Math.PI/visible.length)+"%";
        el.style.top=50-32*Math.cos(offset*2*Math.PI/visible.length)+"%";
        el.disabled=equipSlot!==null;
        el.dataset.index=idx;
        el.setAttribute("aria-label",it.name);
        el.setAttribute("aria-current",String(selected===n));
        const icon=document.createElement("img");
        icon.src="../../data/web/"+it.icon+version;
        icon.alt="";
        el.append(icon);
        const count=document.createElement("span");
        count.textContent=bag.equipped.includes(it.slot)?msg[834]||"裝備":"×"+available(it);
        el.append(count);
        el.onclick=()=>useAt(idx);
      });
    }
    add("h2","ring-title",item?item.name+(item.kind==="potion"?" "+(item.grade+1):""):msg[711]||"無");
    if (item) {
      const desc=item.description?.replace(/@c\(\d+\)|@\/c/g,"").replace(/@#\(\d+\)/g,"")||"";
      if (mix?.active || (!seeds.length && !foods.length && mix?.canStart(item))) command("ring-combine",mix.active?830:828,combine);
      if (views && mix?.active) command("ring-search",831,findRecipe);
      add("p","ring-info",mix?.active?mix.describe(item):desc);
      if (gate) command("ring-use",827,()=>useAt(current));
      else if (mix?.active) command("ring-use",829,()=>useAt(current));
      else if (foods.length) {
        command("ring-use",839,()=>useAt(current)," ×"+foods.length);
        if (edible(item)) command("ring-combine",840,addFood);
      } else if (seeds.length) {
        command("ring-use",832,()=>plant(item)," ×"+seeds.length);
        if (item.kind==="seed") command("ring-combine",833,addSeed);
      } else if (!options?.lesson) {
        if (equipSlot!==null) {
          bag.equipped.forEach((slot,i)=>{
            const b=add("button","ring-equip",(i+1)+"　"+bag.item(slot).name);
            b.setAttribute("aria-current",String(i===equipSlot));
            b.onclick=()=>equip(i,item.slot);
          });
        } else if (canEquip(item)) {
          command("ring-use",bag.equipped.includes(item.slot)?835:834,()=>equipAction(item));
        }
        if (sow && item.kind==="seed") {
          command("ring-use",832,()=>plant(item));
          command("ring-combine",833,addSeed);
        }
        if (sow && item.id===212) command("ring-use",827,()=>plant(item));
        if (sow && !seeds.length && equipSlot===null && options.garden.canDrop(item)) {
          const discard=add("button","ring-discard",msg[770]?.split("@#(34)")[1]?.split(" @#")[0]||"丟棄在腳邊");
          discard.dataset.ringAction="dodge";
          discard.onclick=()=>plant(item,true);
        }
        if (edible(item)) {
          command("ring-use",839,()=>useAt(current));
          if (batchable(item)) command("ring-combine",840,addFood);
        }
        if (item.kind==="potion" && item.effect) command("ring-use",827,()=>useAt(current));
      }
    }
    const back=add("button","ring-close","");
    back.dataset.ringAction="guard";
    back.onclick=cancel;
    syncHints();
    box.classList.toggle("batch",!!(seeds.length || foods.length || mix?.active));
    if (seeds.length) drawPallet(box,version,bag.source.pallet,seeds,options.hero,options.stored);
    drawItemRing(box,version,items,current,turn,{pallet,foods,grid:packed?grid:null,
      sheet,size:bag.size,capacity:bag.capacity,stats,preview:mix?.active?mix.preview(item):null});
  }
  function syncHints() {
    const finger=document.body.classList.contains("input-touch");
    const back=box.querySelector(".ring-close");
    if (back) {
      back.textContent=finger?"點擊返回":(msg[769]?.split("@#(1)")[1]||"取消");
      back.setAttribute("aria-label",back.textContent);
    }
    const prev=box.querySelector(".ring-prev"),next=box.querySelector(".ring-next");
    // Panel navigation uses LT / RT and Back in itemRing.pad(), not the
    // shoulder pair and R3 used by ordinary combat actions.
    for(const [button,name,key,pad] of [[prev,"左","pageLeft","LT"],[next,"右","pageRight","RT"]]) {
      if (!button) continue;
      const glyph=isPad()?pad:actionKey(key);
      button.textContent=finger?name:button===prev?"‹ "+glyph:glyph+" ›";
      button.setAttribute("aria-label",button===prev?"上一頁":"下一頁");
      syncShortcut(button,glyph);
    }
    // Recipe search supplies its own .ring-use / .ring-close, without
    // data-ring-action. Include them when the input changes mid-search.
    for (const b of box.querySelectorAll("[data-ring-action],.ring-close,.ring-use")) {
      const action=b.dataset.ringAction||(b===back?"guard":"interact");
      b.dataset.key=isPad() && action==="emit"?"Back":
        isPad() && action==="absorb" && mix?.active?"Y":
        modeKey(action,action==="interact"?"F":actionKey(action));
      syncShortcut(b,b.dataset.key);
    }
  }
  const scope=modalScope(box);
  const unsubscribe=subscribe(syncHints);
  const start=gate?items.findIndex(item=>item.id===gate.id):preferred(items);
  choose(start>=0?start:mix?.preferred(items)??0);
  function key(code) {
    if (closed) return;
    if (search) return search.key(code);
    if (code==="KeyI") leave();
    else if (code==="KeyB") switchView();
    else if (code==="KeyV") findRecipe();
    else if (["Escape","KeyK","Backspace"].includes(code)) cancel();
    else if (code==="KeyL" && sow && !seeds.length && !foods.length && !mix?.active && equipSlot===null &&
        options.garden.canDrop(items[current])) plant(items[current],true);
    else if (code==="KeyJ" && !mix?.active && (foods.length || !seeds.length && batchable(items[current]))) addFood();
    else if (code==="KeyJ" && sow && !mix?.active && items[current]?.kind==="seed") addSeed();
    else if (code==="KeyJ" && seeds.length) return;
    else if (!seeds.length && (code==="KeyQ" || code==="KeyE")) changeCategory(code==="KeyQ"?-1:1);
    else if (code==="KeyJ" && (mix?.active || mix?.canStart(items[current]))) combine();
    else if (["KeyJ","Space","Enter","KeyF"].includes(code)) useAt(current);
    else if (packed && (code==="ArrowUp" || code==="ArrowDown")) move(code==="ArrowUp"?-8:8);
    else if (["ArrowRight","KeyD","ArrowDown"].includes(code)) move(1);
    else if (["ArrowLeft","KeyA","ArrowUp"].includes(code)) move(-1);
  }
  return {key,paging:true,pad(code) {
    if (code==="KeyM") key("KeyB");
    else if (code==="KeyC") key("KeyE"); // RT, paired with LT (KeyQ)
    else if (code==="KeyF" && mix?.active) key("KeyV");
    else key(code);
  }};
}
