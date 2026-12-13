import {actionKey} from "./settings.js";

// Growth is determined by cumulative experience, never the training score.
export function progressAt(data,hero,xp,foodHP=0) {
  const level=data.levels.findLast(row=>row.exp<=xp);
  if (!level) throw Error("未找到等级资料");
  return {
    level:level.level, xp, prev:level.exp, next:data.levels[level.level]?.exp,
    ap:data.levels.slice(0,level.level).reduce((sum,row)=>sum+row.ap,0),
    maxHp:data.heroes[hero].hp[level.level-1]+foodHP,
  };
}
// Only charge points for abilities with a runtime effect. Follow the directed
// OAB lines until the original eligibility routine is fully documented.
const effects=new Set(["FAST","SPRI","SPEE","ACCE","STRA","CURE","COUN","ARIA","BACK","DRAI",
  "ENER","TERA","INTE","REVI","MADN","BULL","A_RI","GOUR","WOND","CHAR"]);
export class Abilities {
  constructor(hero,earned,saved) {
    this.nodes=hero.nodes.filter(n=>n.kind==="ability");
    this.earned=earned;
    this.learned=new Set();
    this.spent=0;
    if (Array.isArray(saved)) for (const id of saved) this.learn(id);
  }
  get points() {return this.earned()-this.spent;}
  status(node) {
    if (this.learned.has(node.id)) return "已習得";
    if (!effects.has(node.code) && node.id!==164) return "預覽";
    const parent=this.nodes.find(n=>n.links.includes(node.id));
    if (parent && !this.learned.has(parent.id)) return "需先習得　"+parent.name;
    return this.points<node.cost?"AP 不足":"習得";
  }
  learn(id) {
    const node=this.nodes.find(n=>n.id===id);
    if (!node || this.status(node)!=="習得") return false;
    this.learned.add(id);
    this.spent+=node.cost;
    return true;
  }
  value(code,i=0) {
    if (!this.learned.size) return 0;
    return this.nodes.find(n=>n.code===code && this.learned.has(n.id))?.levels[0].params[i]||0;
  }
}

// 81402970 / 81837624. A more distant straight move can beat a near
// diagonal. Within a band keep the closest point, preserving OAB ties.
const cones=[
  [600,.984786,.939673,.865984,.500022,.173695],
  [1000,.984786,.939673,.865984,.766036,.500022],
  [1200,.500022,0]
];
export function skillNeighbor(nodes,origin,x,y) {
  const magnitude=Math.hypot(x,y);
  if (!magnitude) return origin;
  let best=origin,band=Infinity,distance=Infinity;
  for (const node of nodes) {
    const dx=node.x-origin.x,dy=node.y-origin.y,d=Math.hypot(dx,dy);
    if (d<50) continue;
    const dot=(dx*x+dy*y)/(magnitude*d);
    let i=0;
    for (const row of cones) {
      for (let j=1;j<row.length;j++,i++) {
        if (i>band) break;
        if (d<row[0] && dot>row[j] && (i<band || d<distance)) {
          best=node; band=i; distance=d;
        }
      }
      if (i>band) break;
    }
  }
  return best;
}

const directions={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1],
  KeyA:[-1,0],KeyD:[1,0],KeyW:[0,-1],KeyS:[0,1]};
const clamp=(x,a,b)=>Math.min(b,Math.max(a,x));
const svg="http://www.w3.org/2000/svg";
const clean=s=>(s||"").replace(/@c\(\d+\)|@\/c|@Z|@\/Z/g,"");
export function skillTree(host,summary,version,sound,close,redraw) {
  const {chart:hero,abilities,learn,bag,powers,choosePower,upgradePower,showAbilities}=summary;
  const nodes=hero.nodes.filter(n=>showAbilities || n.kind!=="ability");
  const shown=new Set(nodes.map(n=>n.id));
  const lines=hero.lines.filter(l=>shown.has(l.from) && shown.has(l.to));
  const panel=document.createElement("section");
  panel.id="skills";
  panel.setAttribute("aria-label","魔晶技能與能力");
  host.append(panel);
  const part=(parent,tag,cls,text)=>{
    const el=document.createElement(tag);
    el.className=cls;
    if (text) el.textContent=text;
    parent.append(el);
    return el;
  };
  const windowBox=part(panel,"div","skill-window");
  const plane=part(windowBox,"div","skill-plane");
  const wires=document.createElementNS(svg,"svg");
  wires.setAttribute("width","100%");
  wires.setAttribute("height","100%");
  wires.setAttribute("preserveAspectRatio","none");
  wires.setAttribute("viewBox","0 0 1920 1080");
  plane.append(wires);
  for (const {points} of lines) {
    const line=document.createElementNS(svg,"polyline");
    line.setAttribute("points",points.map(p=>p.join(",")).join(" "));
    wires.append(line);
  }
  const pointer=part(plane,"div","skill-pointer");
  const name=part(panel,"h2","skill-name");
  name.setAttribute("aria-live","polite");
  const cost=part(panel,"p","skill-cost");
  const detail=part(panel,"section","skill-detail");
  const icon=part(panel,"img","skill-emblem");
  const change=part(panel,"button","skill-swap");
  const back=part(panel,"button","skill-back","返回");
  const less=part(panel,"button","skill-minus","−");
  const more=part(panel,"button","skill-plus","＋");
  change.hidden=!showAbilities;
  const expand=part(panel,"button","skill-expand","全圖");
  const label=part(panel,"span","skill-caption");
  const nav=part(panel,"div","skill-nav");
  for (const code of ["ArrowLeft","ArrowUp","ArrowDown","ArrowRight"]) {
    const b=part(nav,"button","",({ArrowUp:"↑",ArrowDown:"↓",ArrowLeft:"←",ArrowRight:"→"})[code]);
    b.onclick=()=>{b.blur();move(...directions[code]);};
  }
  let scale=1.15,target=nodes[0],rank=0,asking=false,expanded=false,fit=true;
  const xs=nodes.map(n=>n.x),ys=nodes.map(n=>n.y);
  const x1=Math.min(...xs)-1400,x2=Math.max(...xs)+1400;
  const y1=Math.min(...ys)-800,y2=Math.max(...ys)+680;
  const buttons=nodes.map(node=>{
    const b=part(plane,"button","skill-node");
    b.dataset.id=node.id;
    b.style.left=node.x/19.2+"%";
    b.style.top=node.y/10.8+"%";
    b.setAttribute("aria-label",node.name);
    b.title=node.name;
    if (node.icon) {
      const img=part(b,"img","");
      img.src="../../data/web/"+node.icon+version;
      img.alt="";
    } else part(b,"span","",node.name);
    b.onclick=()=>{b.blur();focus(node);};
    return b;
  });
  function position() {
    // 814056dc. OAB uses a 1920 x 1080 stage, with y increasing down.
    // The detail card displaces the cursor by 425 screen units.
    const wide=expanded?1920:1050;
    const group=nodes.filter(n=>expanded || n.kind===target.kind);
    const minX=Math.min(...group.map(n=>n.x)),maxX=Math.max(...group.map(n=>n.x));
    const minY=Math.min(...group.map(n=>n.y)),maxY=Math.max(...group.map(n=>n.y));
    const z=fit ? Math.min((wide-44)/(maxX-minX+270),930/(maxY-minY+580)) :
      Math.max(1920/(x2-x1),1080/(y2-y1),scale);
    const cx=clamp(target.x+(expanded?0:425)/z,x1+960/z,x2-960/z);
    const cy=clamp(target.y-120,y1+540/z,y2-540/z);
    // In the web overview keep the branch stationary, so one press
    // visibly moves the cursor, including on short landscape displays.
    const left=fit ? (wide-(minX+maxX)*z)/2 : 960-cx*z;
    const top=fit ? (970-(minY+maxY-300)*z)/2 : 540-cy*z;
    panel.classList.toggle("fit",fit);
    plane.style.transform="translate("+left/19.2+"%,"+top/10.8+"%) scale("+z+")";
    pointer.style.left=target.x/19.2+"%";
    pointer.style.top=target.y/10.8+"%";
    const visible=new Set();
    for (const [i,b] of buttons.entries()) {
      const n=nodes[i],x=left+n.x*z,y=top+n.y*z;
      // Do not leave a half hit target across the gilded card or the footer.
      b.hidden=fit ? !expanded && n.kind!==target.kind :
        n!==target && (x<80*z || x>wide-80*z || y<195*z || y>970-65*z);
      if (!b.hidden) visible.add(n.id);
      b.tabIndex=n===target?0:-1;
    }
    for (const [i,line] of lines.entries()) {
      const a=visible.has(line.from),b=visible.has(line.to);
      wires.children[i].style.display=(fit ? a && b : a || b) ? "" : "none";
    }
    more.disabled=!fit && scale===1.6;
    less.disabled=fit;
    panel.dataset.zoom=fit?"fit":String(scale);
    label.textContent=target.name;
  }
  function focus(node,level=0) {
    if (node!==target || level!==rank) sound("select");
    target=node;
    asking=false;
    rank=(level+node.levels.length)%node.levels.length;
    const ability=node.kind==="ability",row=node.levels[rank];
    position();
    for (const [i,b] of buttons.entries()) {
      b.setAttribute("aria-current",String(nodes[i]===node));
      b.classList.toggle("learned",!!abilities?.learned.has(nodes[i].id) || !!powers?.ranks[nodes[i].id]);
      b.classList.toggle("acquired",!!bag?.prisms[nodes[i].id]);
      const owned=powers?.ranks[nodes[i].id] || Number(!!abilities?.learned.has(nodes[i].id));
      b.dataset.seat=owned ? (owned===nodes[i].levels.length ? 3 : 2) : bag?.prisms[nodes[i].id] ? 1 : 0;
    }
    change.textContent=ability?"魔晶技能":"能力";
    name.textContent=clean(node.name);
    icon.hidden=!node.icon;
    if (node.icon) {icon.src="../../data/web/"+node.icon+version;icon.alt="";}
    cost.textContent=ability?"AP　× "+row.cost+(abilities?"　　 剩餘　"+abilities.points:""):"Lv. "+(rank+1)+" / "+node.levels.length+
      (row.cost?"　　 魔素　× "+row.cost:"");
    detail.replaceChildren();
    detail.scrollTop=0;
    part(detail,"strong","",node.english);
    part(detail,"p","",clean(row.description || node.description));
    if (row.upgrade) part(detail,"p","skill-upgrade",clean(row.upgrade));
    const owned=!!powers?.ranks[node.id];
    if (!ability && abilities && powers?.clips[node.id] && (owned || bag.prisms[node.id])) {
      const action=part(detail,"button","skill-learn cast-learn",owned?
        (powers.current===node.id?"已設定　 ":"設定　 ")+actionKey("skill"):"習得　 魔素虹晶 × "+node.levels[0].aux);
      action.onclick=()=>{
        action.blur();
        if (!owned && !asking) {asking=true;action.textContent="確定習得？";return;}
        if (choosePower(node.id)) {sound("confirm");focus(node);}
        else sound("cancel");
      };
    } else if (!ability && bag?.prisms[node.id]) part(detail,"p","skill-upgrade","已取得魔素虹晶");
    const next=owned && node.levels[powers.ranks[node.id]];
    if (abilities && next && (powers.clips[node.id] || node.id===powers.weapon)) {
      const button=part(detail,"button","skill-learn enhance",
        "強化　Lv. "+next.level+"　魔素 "+powers.phozons+" / "+next.cost);
      button.disabled=powers.phozons<next.cost;
      button.onclick=()=>{
        button.blur();
        if (asking!=="enhance") {asking="enhance";button.textContent="確定強化？";return;}
        if (upgradePower(node.id)) {sound("confirm");focus(node,powers.ranks[node.id]-1);}
        else sound("cancel");
      };
    }
    if (row.pp || row.powRaw) part(detail,"p","skill-upgrade",row.pp?"PP　"+row.pp:"POW　"+row.powRaw/100+"％");
    if (node.hint) part(detail,"p","skill-hint",clean(node.hint));
    if (ability && abilities) {
      const status=abilities.status(node);
      const action=part(detail,"button","skill-learn",status);
      action.disabled=status!=="習得";
      action.onclick=()=>{
        action.blur();
        if (!asking) {asking=true;action.textContent="確定習得？";return;}
        if (learn(node.id)) {sound("confirm");focus(node);}
      };
    }
    if (node.levels.length>1) {
      const levels=part(detail,"div","skill-levels");
      for (const [i,l] of node.levels.entries()) {
        const b=part(levels,"button","",l.level);
        b.setAttribute("aria-current",String(i===rank));
        b.onclick=()=>{b.blur();focus(node,i);};
      }
    }
  }
  function zoom(dir) {
    if (fit && dir>0) {fit=false;scale=1.15;}
    else if (!fit && dir<0 && scale===.74) fit=true;
    else if (!fit) scale=clamp(Math.round((scale+dir*.1)*100)/100,.74,1.6);
    position();
  }
  expand.onclick=()=>{
    expanded=!expanded;
    fit=true;
    expand.textContent=expanded?"詳情":"全圖";
    panel.classList.toggle("expanded",expanded);
    redraw();
    expand.blur();
    position();
  };
  more.onclick=()=>zoom(1);less.onclick=()=>zoom(-1);
  windowBox.onwheel=e=>{e.preventDefault();zoom(-Math.sign(e.deltaY));};
  back.onclick=close;
  change.onclick=()=>{if (showAbilities) focus(nodes.find(n=>n.kind!==target.kind));};
  function move(x,y) {
    const node=skillNeighbor(nodes,target,x,y);
    if (node!==target) focus(node);
  }
  // Repeat only navigation. The browser's key repeat must never spend AP,
  // choose a second upgrade, or leak a held key back into gameplay.
  const held=new Map();
  let timer;
  function release() {clearTimeout(timer);held.clear();}
  function steer(code,down,source) {
    if (!Object.hasOwn(directions,code)) return false;
    const id=source+code;
    if (held.has(id)===down) return true;
    if (down) held.set(id,directions[code]);
    else held.delete(id);
    clearTimeout(timer);
    if (!held.size) return true;
    let dx=0,dy=0;
    for (const [x,y] of held.values()) {dx+=x;dy+=y;}
    if (dx || dy) {
      const step=()=>move(Math.sign(dx),Math.sign(dy));
      if (down) step();
      const repeat=()=>{step();timer=setTimeout(repeat,185);};
      timer=setTimeout(repeat,330);
    }
    return true;
  }
  function key(code) {
    if (["KeyK","Escape","Backspace"].includes(code)) {
      if (asking) focus(target);
      else close();
    }
    else if (code==="KeyV" || (expanded && ["Enter","Space","KeyJ"].includes(code))) expand.click();
    else if (code==="KeyI" || code==="KeyF") change.click();
    else if (code==="Tab" || code==="KeyL") focus(target,rank+1);
    else if (code==="Equal" || code==="Minus") zoom(code==="Equal"?1:-1);
    else if (code==="Enter" || code==="KeyJ" || code==="Space") {
      const enhance=detail.querySelector(".enhance:not(:disabled)");
      const select=detail.querySelector(".skill-learn:not(.enhance):not(:disabled)");
      if (enhance && (!select || code==="KeyJ" || asking==="enhance")) enhance.click();
      else if (select) select.click();
      else focus(target,rank+1);
    }
    else if (Object.hasOwn(directions,code)) move(...directions[code]);
    else return false;
    return true;
  }
  // Start on the first usable unlearned prism. Keep the rest of the
  // chart navigable even when this lesson has an outstanding purchase.
  const acquired=nodes.find(n=>bag?.prisms[n.id] && !powers?.ranks[n.id] && powers?.clips[n.id]);
  focus(acquired||target);
  return {key,steer,release,get expanded(){return expanded;},dispose(){release();panel.remove();}};
}

// The three sockets on the left and the eight visible rows come from
// Interface.EQUIPMENT_2*. Carried counts include worn items.
export function equipment(host,summary,version,sound,close) {
  const {bag}=summary;
  const panel=document.createElement("section");
  panel.id="equipment";
  panel.setAttribute("aria-label","裝備");
  host.append(panel);
  const items=bag?Object.keys(bag.carried).map(key=>bag.item(key)).filter(it=>it.kind==="equipment"):[];
  const slots=bag?.equipped||[null,null,null];
  let index=0,slot=0,right=!!items.length;
  function choose(n) {
    if (right && n===index) {
      if (update(items[n].slot)) right=false;
    } else {
      right=true;index=n;sound("select");
    }
    render();
  }
  function update(key) {
    const status=summary.equip(slot,key);
    if (status) {Object.assign(summary,status);sound("confirm");}
    else sound("cancel");
    return status;
  }
  function select(n) {
    if (!right && slot===n && slots[n]) update(null);
    else {slot=n;right=false;sound("select");}
    render();
  }
  function render() {
    panel.replaceChildren();
    function row(item,n,active,fn,hand) {
      const b=document.createElement("button");
      b.className="equip-row "+(hand?"worn":"carried");
      b.style.top=((hand?17.5:18)+n*(hand?9.3:8.45))+"%";
      b.setAttribute("aria-current",String(active));
      b.onclick=fn;
      const img=document.createElement("img");
      img.alt="";
      if (item) img.src="../../data/web/"+item.icon+version;
      b.append(img,item?.name||"—");
      panel.append(b);
    }
    slots.forEach((k,i)=>row(bag?.item(k),i,!right && i===slot,()=>select(i),true));
    const first=Math.min(Math.max(0,index-4),Math.max(0,items.length-8));
    items.slice(first,first+8).forEach((it,i)=>row(it,i,right && first+i===index,()=>choose(first+i),false));
    const item=right?items[index]:bag?.item(slots[slot]);
    const note=document.createElement("div");
    note.className="equip-details";
    note.textContent=summary.hero+"　 HP "+summary.hp+" / "+summary.maxHp+"\n\n"+
      (item?item.name+"　 DEF "+(item.defense||0)+"\n"+clean(item.description):items.length?"選擇裝備":"沒有可裝備的道具");
    panel.append(note);
    const back=document.createElement("button");
    back.className="skill-back";
    back.textContent="返回";
    back.onclick=close;
    panel.append(back);
  }
  const move=delta=>{
    if (right) index=(index+delta+items.length)%items.length;
    else slot=(slot+delta+3)%3;
    sound("select");render();
  };
  render();
  panel.onwheel=e=>{e.preventDefault();move(Math.sign(e.deltaY));};
  return {key(code) {
    if (["KeyK","Escape","Backspace"].includes(code)) close();
    else if (code==="ArrowRight" || code==="ArrowLeft") {
      right=code==="ArrowRight" && !!items.length;
      render();
    } else if (code==="ArrowUp" || code==="ArrowDown") move(code==="ArrowDown"?1:-1);
    else if (["KeyJ","Space","Enter","KeyF"].includes(code)) {
      if (right) choose(index);
      else if (slots[slot]) select(slot);
      else if (items.length) {right=true;render();}
    } else return false;
    return true;
  },dispose:()=>panel.remove()};
}

// RE 0x8119000a. The normal first-playthrough branch uses a single precision
// factor per enemy type. 46:1 and 46:2 only yield a fraction of a type-8 kill.
// 81326ab6 applies the timed experience status and Gourmet separately.
export function earnedExperience(base,tonic=0,gourmet=0) {
  const f=Math.fround;
  return Math.round(f(f(base*f(1+tonic/100))*f(1+gourmet/100)));
}

export function killExperience(data,player,enemy,field=false) {
  const next=data.levels[player];
  if (!next || !enemy.type) return 0;
  const f=Math.fround,delta=next.exp-data.levels[player-1].exp;
  const [a,b]=field?[150,50]:({5:[90,30],6:[60,20],7:[120,40],8:[4,2],9:[1,.5]})[enemy.type]??[150,50];
  const div=enemy.classKey==="46:1"?2:enemy.classKey==="46:2"?4:1;
  const low=f(delta*f(1/a/div)),high=f(delta*f(1/b/div));
  const d=enemy.level-player;
  const x=f(f(.05)*d)*(d<0?2:1);
  return Math.floor(Math.max(1,Math.min(high,f(low+f(f(high-low)*x)))));
}

export function enemyStats(data,classKey,level,difficulty) {
  const stats=data.foes.byClass[classKey];
  if (!stats || !Number.isInteger(level)) return;
  const hp=data.foes.tables[stats.type].hp[level-1];
  if (!hp) throw Error("无效的敌方等级 "+level);
  const elite=stats.type>=8;
  const rate=difficulty==="SWEET"?(elite?.5:.66):difficulty==="EXPERT"?(elite?1.5:2):1;
  const baseHp=Math.max(1,Math.floor(hp*stats.hpRate/100));
  return {...stats,classKey,level,baseHp,maxHp:Math.max(1,Math.floor(baseHp*rate))};
}
