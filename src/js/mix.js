// The native formula lookup is sequential. Each material changes the
// identity, internal grade and remainder used for the following material.
const f=Math.fround;
export function blend(table,base,ingredients,bonus=0) {
  let {id,grade,points=0}=base;
  const levels=table.thresholds;
  const factor=f(1+f(bonus*f(.01)));
  for (const it of ingredients) {
    const result=table.rules[id]?.[it.id],row=table.items[it.id];
    if (!result || !row) return;
    let value=row.points;
    if (row.graded) {
      value+=it.points||0;
      for (let i=0;i<=it.grade;i++) value+=levels[i];
    }
    let scale=1;
    if (grade+1<=row.target) scale=f(1+f(f(row.target-f((grade+1)*f(.8)))*f(.115)));
    const penalty=result!==it.id && [3,6].includes(row.kind)?.5:1;
    points+=Math.trunc(f(f(f(value*factor)*scale)*penalty));
    while (grade<8 && points>=levels[grade+1]) points-=levels[++grade];
    if (grade===8) points=0;
    id=result;
  }
  return {id,grade,points,count:1};
}

// Keep different remainders in separate slots. A cancelled preview never
// removes ingredients, and a partial result is never committed to a save.
export function prepareMix(bag,table,base,ingredients,bonus,lesson) {
  if (!ingredients.length || ingredients.length>(table.maxMaterials??12)) return;
  const remaining={...bag.carried};
  for (const item of [base,...ingredients]) {
    if (!(remaining[item.slot]>bag.equipped.filter(k=>k===item.slot).length)) return;
    if (!--remaining[item.slot]) delete remaining[item.slot];
  }
  const result=blend(table,base,ingredients,bonus);
  if (!result) return;
  const {id,grade,points}=result;
  if (lesson && (id!==lesson.result.id || base.id!==lesson.base.id ||
      ingredients.length!==lesson.materials[0].count ||
      !ingredients.every(m=>m.id===lesson.materials[0].id))) return;
  const key=String(id)+(grade||points?"@"+grade:"")+(points?"+"+points:"");
  const product=bag.item(key);
  if (!product?.icon || grade && !product.gradeIcon?.[grade]) return;
  remaining[key]=(remaining[key]||0)+1;
  return {remaining,product};
}

// 0x8143eff2 maps the same cursor to a product (+375) and to its
// formula scroll (+704). Manual mixing is independent of recipe discovery.
export function searchRecipes(bag,table,base,bonus=0) {
  if (!table?.recipes || !base || !bag.carried[base.slot]) return [];
  const stock=Object.keys(bag.carried).map(key=>bag.item(key)).filter(it=>table.items[it?.id]);
  const free={...bag.carried};
  for (const key of bag.equipped) if (key) free[key]--;
  free[base.slot]--;
  const match=(item,token)=>token===item.id || token===844 && item.id>=16 && item.id<=19 ||
    table.groups[token]===table.items[item.id]?.kind;
  function plan([b,...recipe],out) {
    const slots=recipe.slice(0,3).filter(Boolean);
    const display=slots.map(token=>stock.find(it=>match(it,token))||bag.item(token));
    const source=b===841 ? base : bag.item(b);
    const row={source,display};
    if (free[base.slot]<0 || (b!==base.id && !(b===841 && (base.id===244 || match(base,b))))) return row;
    // The rows describe targets. Validate the actual result through the
    // ordinary ordered pair lookup, including any intermediate bottles.
    const materials=[];
    function find(depth) {
      if (depth===slots.length) {
        const result=prepareMix(bag,table,base,materials,bonus);
        if (result?.product.id===out) return {source:base,display:[...materials],product:result.product};
        return;
      }
      // Equal materials have equal transitions. Never spend a worn copy.
      const token=slots[depth],seen=new Set();
      for (const item of stock) {
        if (!free[item.slot] || !match(item,token) || seen.has(item.id)) continue;
        seen.add(item.id);
        free[item.slot]--;
        materials.push(item);
        const found=find(depth+1);
        materials.pop();
        free[item.slot]++;
        if (found) return found;
      }
    }
    return find(0)||row;
  }
  return Array.from({length:26},(_,index)=>{
    const id=index+375,scroll=bag.item(index+704);
    const known=!!bag.archive[scroll?.archiveId];
    const recipes=known?table.recipes.filter(r=>r[4]===id).map(row=>plan(row,id)):[];
    return {id,known,item:known?bag.item(id):null,recipes};
  });
}

// This controller shares the gameplay item ring and its focus/navigation.
export function mixing(bag,settings) {
  const {table,lesson,bonus,done}=settings;
  let base,materials=[];
  const eligible=it=>!!it && table.rules[it.id] && (!lesson || it.slot===String(lesson.base.id));
  const preview=items=>prepareMix(bag,table,base,items,bonus,lesson);
  const left=it=>(bag.carried[it.slot]||0)-(base?.slot===it.slot?1:0)-
    materials.filter(m=>m.slot===it.slot).length;
  function more(it) {
    if (!it || left(it)<=bag.equipped.filter(k=>k===it.slot).length || materials.length>=(table.maxMaterials??12)) return false;
    if (lesson && (it.slot!==String(lesson.materials[0].id) || materials.length>=lesson.materials[0].count))
      return false;
    const row=blend(table,base,[...materials,it],bonus);
    return row && bag.source.items[row.id] && (!row.grade || bag.source.items[row.id].gradeIcon?.[row.grade]);
  }
  return {
    get active(){return !!base;},
    get count(){return materials.length;},
    preview(it) {
      const selected=materials.length?materials:[it];
      return {base,materials,product:preview(selected)?.product};
    },
    search(){return lesson?[]:searchRecipes(bag,table,base,bonus);},
    apply(row) {
      if (!base || lesson || !row?.product) return false;
      const found=searchRecipes(bag,table,base,bonus).find(o=>o.id===row.product.id);
      const selected=found?.recipes.find(r=>r.product?.slot===row.product.slot &&
        r.display.length===row.display.length && r.display.every((it,i)=>it.slot===row.display[i].slot));
      if (!selected) return false;
      const old=materials;
      materials=selected.display;
      if (this.commit()) return true;
      materials=old;
      return false;
    },
    canStart:eligible,
    preferred(items){return lesson?Math.max(0,items.findIndex(eligible)):0;},
    add(it,items) {
      if (!base) {
        if (!eligible(it)) return;
        base=it;
        const index=settings.preferred?.(items,more);
        return index>=0?index:Math.max(0,items.findIndex(more));
      }
      if (more(it)) materials.push(it);
    },
    commit(it) {
      if (lesson && !materials.length && (it.slot!==String(lesson.materials[0].id))) return false;
      const result=preview(materials.length?materials:[it]);
      if (!result) return false;
      bag.carried=result.remaining;
      if (lesson) {
        bag.extra=0;
        const item=result.product;
        if (bag.size>bag.capacity) {
          if (!--bag.carried[item.slot]) delete bag.carried[item.slot];
          bag.pending.push({id:item.id,grade:item.grade,count:1,points:item.points});
        }
      }
      bag.claim();
      done(result.product);
      return true;
    },
    describe(it) {
      const test=preview(materials.length?materials:[it]);
      const name=test?test.product.name+" "+(test.product.grade+1):"";
      const count=lesson?.materials[0].count;
      const status=materials.length?" × "+materials.length+(count?" / "+count:""):"";
      return base.name+" ＋ "+(materials.length?materials.map(m=>m.name).join(" ＋ "):it.name)+
        (name?"　→　"+name:"")+status;
    },
    cancel() {
      if (materials.length) materials.pop();
      else base=null;
    }
  };
}

// The tutorial uses a live class 18 actor. A buried hit starts the emergence
// clip. A separate attack after emergence creates a persistent ingredient.
export class Mandrake {
  constructor(room,actor,spec,key,unit,bounds) {
    this.room=room;
    this.spec=spec;
    this.unit=unit;
    this.bounds=bounds;
    this.obj={...actor,key,spec:{kind:"mandrake",drops:[{id:spec.itemId,count:1,grade:0}]}};
    this.face=1;
    this.home();
  }
  home() {
    this.obj.x=this.unit.x;
    this.obj.y=this.room.support(this.obj.x,-this.unit.y);
    this.escape=0;
    this.play("buried");
    this.draw();
  }
  draw(){
    const {actor,x,y}=this.obj;
    actor.group.position.set(x,y,0);
    actor.setFlip(this.face);
  }
  play(phase,frames) {
    this.phase=phase;
    const name=this.spec.actions[phase];
    this.wait=frames??this.spec.frames[name];
    this.obj.actor.play(name,{loop:["buried","move","idle"].includes(phase),restart:true});
  }
  hit(fromX) {
    const {obj,spec}=this;
    if (this.phase==="buried") {
      this.face=fromX>obj.x?-1:1;
      this.play("emerge");
    } else if (["idle","move","turn"].includes(this.phase)) {
      obj.opened=true;
      this.play("impact");
      this.room.bag.open(obj.key,obj.spec)[0].where=[obj.x,obj.y];
      this.room.save();
      this.room.scatter(obj);
    } else return false;
    return true;
  }
  frame(state) {
    const {obj,spec,bounds}=this;
    if (!obj.actor.group.visible) return;
    obj.actor.update(1);
    if (this.phase==="buried" && !state.grounded && state.vy<0 &&
        Math.abs(state.x-obj.x)<35 && Math.abs(state.y-obj.y)<40) this.hit(state.x);
    if (this.phase==="buried") return;
    if (this.phase==="impact") {
      if (--this.wait<=0) obj.actor.group.visible=false;
      return;
    }
    if (this.phase==="emerge" || this.phase==="hide") {
      if (--this.wait<=0) {
        if (this.phase==="hide") this.home();
        else this.play("idle",spec.idleFrames);
      }
      return;
    }
    if (++this.escape>=spec.escapeFrames) return this.play("hide");
    if (--this.wait<=0) {
      if (this.phase==="move") this.play("idle",spec.idleFrames);
      else this.play("move",spec.moveMinFrames+Math.floor(Math.random()*(1+spec.moveMaxFrames-spec.moveMinFrames)));
    }
    if (this.phase==="move") {
      obj.x+=this.face*spec.speed;
      if (obj.x<bounds.x1+30 || obj.x>bounds.x2-30) {
        this.face*=-1;
        obj.x+=this.face*spec.turnSpeed;
        this.play("turn");
      }
      obj.y=this.room.support(obj.x,obj.y+12);
      this.draw();
    }
  }
}
