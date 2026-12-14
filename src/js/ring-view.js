// Optional Refined ITEMRING artwork. loot.js owns every button and inventory mutation.
import {current} from "./input-mode.js";
import {drawPanel,loadPanels} from "./recipe-view.js";
const base = new URL("../../data/web/ring/",import.meta.url);
const category = {
  seed:"SEED", mandragora:"MANDRAGORA", food:"FOOD", ingredient:"OTHER",
  material:"MATERIAL", potion:"MAGICMIX", equipment:"ACCESSORY"
};
const groups=["FOOD","MAGICMIX","MATERIAL","OTHER","ACCESSORY","MANDRAGORA","SEED"];
export {groups as ringGroups};
export function categoryIndex(item) {
  return groups.indexOf(category[item.kind] || "OTHER");
}

// Os2UI_ItemRing uses separate lists, each pointing into the inventory.
// Retain slot identity, including potion points, instead of grouping by ID.
export function ringPages(items,gate=false) {
  if (gate) return [{group:-1,indices:items.map((_,i)=>i)}];
  const byGroup=groups.map(()=>[]);
  // 0x81438ed0 initializes sl once, before the inventory scan. Potion,
  // material and equipment slots lower the ceiling for all later slots.
  let limit=10;
  items.forEach((item,index)=>{
    const group=categoryIndex(item),pages=byGroup[group];
    if (group===1 || group===2 || group===4) limit=8;
    if (!pages.length || pages.at(-1).indices.length>=limit) pages.push({group,indices:[]});
    pages.at(-1).indices.push(index);
  });
  for (const group of [5,6]) if (!byGroup[group].length) byGroup[group].push({group,indices:[]});
  return byGroup.flat();
}

// Paged screen-space adaptation of the native 360 / group length rotation.
export function ringPoint(p,batch,offset,count) {
  const a=(p.ITEMRING_DEG-360*offset/count)*Math.PI/180;
  const radius=batch?130:140;
  return [(batch?268:398)+radius*p.ITEMRING_RATE_X*Math.cos(a),
    264+radius*p.ITEMRING_RATE_Y*(Math.sin(a)+p.ITEMRING_SHIER_Y*Math.cos(a))];
}
// Constrain square hit targets to the closest pair along the sheared ellipse.
export function ringSide(p,batch,count) {
  let side=70;
  for (let i=0;i<count && count>1;i++) {
    const [x,y]=ringPoint(p,batch,i,count),[u,v]=ringPoint(p,batch,i+1,count);
    const scale=1+(i===0 || i===count-1 ? p.ICON_ADD_SCALE_SELECT+p.ICON_ADD_SCALE : 2*p.ICON_ADD_SCALE)/2;
    side=Math.min(side,Math.max(Math.abs(x-u),Math.abs(y-v))/scale);
  }
  return Math.floor(side);
}
let pending, revision;
export function bagGrid(items) {
  const ordinary=[],cells=[];
  for (const [index,item] of items.entries()) {
    if (item.kind==="seed") cells.push({row:4,col:item.id-1});
    else if (item.kind==="mandragora") cells.push({row:5,col:item.id-245});
    else {
      const n=ordinary.push(index)-1;
      cells.push({row:Math.floor(n/8)%4,col:n%8,sheet:Math.floor(n/32)});
    }
  }
  const sheets=Math.max(1,Math.ceil(ordinary.length/32));
  const visible=sheet=>cells.map((cell,i)=>i).filter(i=>cells[i].sheet==null || cells[i].sheet===sheet)
    .sort((a,b)=>cells[a].row-cells[b].row || cells[a].col-cells[b].col);
  function next(index,sheet,step) {
    const list=visible(sheet);
    if (Math.abs(step)===1) return list[(list.indexOf(index)+step+list.length)%list.length];
    const {row,col}=cells[index];
    for (let k=1;k<6;k++) {
      const group=list.filter(i=>cells[i].row===(row+k*Math.sign(step)+6)%6);
      if (group.length) return group.sort((i,j)=>Math.abs(cells[i].col-col)-Math.abs(cells[j].col-col))[0];
    }
    return index;
  }
  return {ordinary,cells,sheets,visible,next};
}
export {drawRecipeList} from "./recipe-view.js";

async function load(version) {
  const response = await fetch(new URL("manifest.json",base).href+version);
  if (!response.ok) throw Error("ring manifest HTTP "+response.status);
  const data = await response.json();
  if (data.schema!=="odin-sphere-port/ring@1") throw Error("ring schema");
  const image = new Image();
  image.src = new URL("atlas.webp",base).href+version;
  await image.decode();
  const names = ["ITEM_HELP_2","RINGICON_CURSOR","R_ITEM_NAME_BASE","CATEGORY_CURSOR",
    ...data.categories.map(c=>"CATEGORY_"+c),...Array.from({length:8},(_,i)=>"R_ITEM_NAME_"+(i+1))];
  for (const name of names) {
    const [x,y,w,h,,,r] = data.frames[name];
    if (!(x>=0 && y>=0 && w>0 && h>0 && r>0 && x+w<=image.width && y+h<=image.height))
      throw Error("ring atlas bounds: "+name);
  }
  return {data,image};
}

// Hot swapping controls must not rerun the atlas paint, steal pointer capture,
// change keyboard focus or announce a gamepad button as a keyboard shortcut.
export function syncShortcut(button,key) {
  if (current()==="keyboard" && key) button.setAttribute("aria-keyshortcuts",key==="Esc"?"Escape":key);
  else button.removeAttribute("aria-keyshortcuts");
}

export function disposeRing(box) {
  // A quick cancel can beat the opening animations or the crystal spin.
  // Drop only the transient plates, never the decoded shared atlas.
  for (const a of box.getAnimations?.({subtree:true})||[]) a.cancel();
  for (const c of box.querySelectorAll("canvas")) c.width=0;
  box.replaceChildren();
  box.remove();
}

// Keep a single 960 × 540 coordinate system for artwork, text and hit targets.
// CSS resolves these units again on rotation, without a listener on each dialog.
const size = n => "calc(var(--ring-px) * "+n+")";
const center = n => "calc(50% + "+size(n)+")";
function place(el,x,y,style) {
  if (el) Object.assign(el.style,{left:center(x-480),top:center(y-270)},style);
}

function paint(box,title,selected,{data,image},turn,view,atlas) {
  const {params:p,frames} = data;
  const canvas = document.createElement("canvas");
  canvas.className = "ring-art";
  canvas.setAttribute("aria-hidden","true");
  const res = Math.min(innerWidth,innerHeight*16/9)*devicePixelRatio>960 ? 2 : 1;
  canvas.width = 960*res;
  canvas.height = 540*res;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(res,res);
  function draw(id,x,y,sx=1,sy=sx,target=ctx) {
    const [u,v,w,h,dx,dy,r] = frames[id];
    target.drawImage(image,u,v,w,h,x+dx*sx,y+dy*sy,w/r*sx,h/r*sy);
  }

  const opening=!box.dataset.entered;
  box.dataset.entered="true";
  const animate=!matchMedia("(prefers-reduced-motion: reduce)").matches;
  draw("ITEM_HELP_2",480,270);
  const batch=box.classList.contains("batch");
  const {grid,foods=[],preview,pallet,sheet,stats}=view;
  const views=pallet?.views;
  const gx=batch?247:340,gy=292;
  const panelAt=(key,x,y,scale=1)=>drawPanel(ctx,atlas,views,box.dataset.hero,key,x,y,scale);
  function icon(it,x,y,side) {
    if (!it?.icon) return;
    const pic=document.createElement("img");
    pic.alt="";
    pic.src="../../data/web/"+it.icon+view.version;
    place(pic,x,y,{width:size(side),height:size(side),objectFit:"contain",pointerEvents:"none"});
    box.append(pic);
  }
  function label(text,x,y,width,font=17) {
    const node=document.createElement("div");
    node.className="ring-panel-label";node.textContent=text;
    place(node,x,y,{width:size(width),fontSize:size(font),pointerEvents:"none"});
    box.append(node);
  }
  if (grid) {
    panelAt("bag",gx,gy);
    const p=views.bag;
    label(view.size,gx+p.ITEM_NUM_POS_X-13,gy+p.ITEM_NUM_POS_Y,27,15);
    label(view.capacity,gx+p.ITEM_NUM_POS_X+15,gy+p.ITEM_NUM_POS_Y,27,15);
    if (grid.sheets>1) label((sheet+1)+" / "+grid.sheets,gx+142,gy-190,90);
  }
  if (foods.length) {
    panelAt("food",618,260);
    foods.forEach((it,i)=>{
      const [x,y]=pallet.food.slots[i];
      icon(it,618+x,260+y,40);
    });
  }
  if (preview && views) {
    const {base,materials,product}=preview,p=views.mix;
    const x=618,y=291;
    panelAt("mix",x,y);
    icon(base,x+p.BASE_ICON_POS_X,y+p.BASE_ICON_POS_Y,68*p.BASE_ICON_SCALE);
    icon(product,x+p.ANS_ICON_POS_X,y+p.ANS_ICON_POS_Y,68*p.ANS_ICON_SCALE);
    const name=product?product.name+" "+(product.grade+1):pallet.messages[1060];
    label(name,x+p.ANS_NAME_POS_X,y+p.ANS_NAME_POS_Y,185);
    const details=stats && product?pallet.messages[1059]+" "+(base.grade+1)+" → "+(product.grade+1):"";
    label(details,x+p.ANS_EXPLANATION_POS_X,y+p.ANS_EXPLANATION_POS_Y+6,191,15);
    materials.forEach((it,i)=>icon(it,x+p.MAT_POS_X+(i%6)*p.MAT_OFFSET_X,
      y+p.MAT_POS_Y+Math.floor(i/6)*p.MAT_OFFSET_Y,25));
  }
  const shown=Array.from(box.querySelectorAll(".ring-category"));
  const cx=grid?gx:(batch?336:480)+p.CATEGORY_OFFSET_X,cy=46;
  const panelIndex=Math.max(0,Math.min(3,shown.length-5));
  const panel=data.panels?.[box.dataset.hero]?.[panelIndex];
  const touchScale=matchMedia("(max-height: 430px)").matches ? 1.4 : 1;
  const layers=[];
  if (shown.length && panel) {
    for (let i=0;i<2;i++) {
      const id=panel+"_"+i;
      if (!opening || !animate) {draw(id,cx,cy,touchScale,1);continue;}
      const [u,v,w,h,dx,dy,r]=frames[id];
      const layer=document.createElement("canvas");
      layer.setAttribute("aria-hidden","true");
      layer.width=w;layer.height=h;
      layer.getContext("2d").drawImage(image,u,v,w,h,0,0,w,h);
      place(layer,cx+(dx+w/(2*r))*touchScale,cy+dy+h/(2*r),{
        width:size(w/r*touchScale),height:size(h/r),pointerEvents:"none"
      });
      layer.animate?.([data.bindings[id].start,1].map(k=>({
        transform:"translate(-50%,-50%) scaleX("+k+")"
      })),data.panelFrames*1000/60);
      layers.push(layer);
    }
  }
  const unit=Math.min(innerWidth/960,innerHeight/540)||1;
  const coarse=matchMedia("(any-pointer:coarse)").matches;
  const gapBase=touchScale*Math.min(p.CATEGORY_ICON_OFFSET_X,266/shown.length);
  // Touch category targets must be 44 px in both axes. Keep the painted
  // icon row at its authored y; the transparent button shifts up just
  // enough that its enlarged bottom stops above the category caption.
  const gap=gapBase;
  const catHeight=coarse?Math.max(39,Math.ceil(44/unit)):39;
  const categoryNameY=cy+p.CATEGORY_TEXT_POS_Y+(coarse?10:0);
  // Fit the enlarged hit row between the viewport top and the caption.
  // maxY uses the caption's projected centre and a 2 px gap.
  const minY=270+(24-innerHeight/2)/unit;
  const captionCenter=innerHeight/2+unit*(categoryNameY-270);
  const maxY=270+(captionCenter-30-innerHeight/2)/unit;
  const catY=coarse?Math.min(maxY,Math.max(minY,cy+p.CATEGORY_ICON_OFFSET_Y)):
    cy+p.CATEGORY_ICON_OFFSET_Y;
  shown.forEach((button,i)=>{
    const name=groups[button.dataset.group];
    const x=cx+(i-(shown.length-1)/2)*gap,y=cy+p.CATEGORY_ICON_OFFSET_Y;
    place(button,x,catY,{width:size(gap),height:size(catHeight)});
    if (button.getAttribute("aria-current")==="true") {
      ctx.globalCompositeOperation = "lighter";
      draw("CATEGORY_CURSOR",x,y,touchScale);
      ctx.globalCompositeOperation = "source-over";
    } else ctx.globalAlpha=button.disabled?.38:p.CATEGORY_ICON_OFF_COLOR/255;
    draw("CATEGORY_"+name,x,y,Math.min(p.CATEGORY_ICON_SCALE*touchScale,gap/30));
    ctx.globalAlpha = 1;
  });

  const nav=Math.max(126,shown.length*gap/2+37);
  place(box.querySelector(".ring-prev"),cx-nav,cy,{width:size(70),height:size(60),fontSize:size(23)});
  place(box.querySelector(".ring-next"),cx+nav,cy,{width:size(70),height:size(60),fontSize:size(23)});
  place(box.querySelector(".ring-view"),822,46,{width:size(230),height:size(58),fontSize:size(18),padding:0});
  place(box.querySelector(".ring-category-name"),cx+p.CATEGORY_TEXT_POS_X,categoryNameY,{
    width:size(p.CATEGORY_TEXT_WIDTH+12),fontSize:size(p.CATEGORY_TEXT_FONT_SIZE*p.CATEGORY_TEXT_SCALE)});
  const [x,y]=ringPoint(p,batch,0,1);
  const text = title.textContent;
  const font = p.CATEGORY_TEXT_FONT_SIZE;
  ctx.font = 'bold '+font+'px "Songti TC","Noto Serif CJK TC",serif';
  const width = ctx.measureText(text).width+24;
  let plate = 1;
  while (plate<8 && frames["R_ITEM_NAME_"+plate][2]/frames["R_ITEM_NAME_"+plate][6]<width) plate++;
  const id = "R_ITEM_NAME_"+plate;
  const [, ,w, ,dx, ,r] = frames[id];
  const textX=selected || grid?(batch?838:718):480;
  const labelX=textX-dx-w/(2*r);
  const labelY=selected || grid?(batch?123:151):240;
  if (selected && !grid) draw("RINGICON_CURSOR",x,y);
  // Keep the nameplate and its text on one transform during the six-frame entrance.
  const plateArt = document.createElement("canvas");
  const plateWidth = w/r+32;
  plateArt.width = plateWidth*res;
  plateArt.height = 54*res;
  plateArt.setAttribute("aria-hidden","true");
  Object.assign(plateArt.style,{
    position:"absolute",left:"50%",top:"50%",width:size(plateWidth),height:size(54),
    transform:"translate(-50%,-50%)",zIndex:-1
  });
  const plateCtx = plateArt.getContext("2d");
  if (!plateCtx) return;
  plateCtx.scale(res,res);
  const backing = frames.R_ITEM_NAME_BASE;
  draw("R_ITEM_NAME_BASE",plateWidth/2,27,plateWidth*backing[6]/backing[2],1,plateCtx);
  draw(id,plateWidth/2+labelX-textX,27,1,1,plateCtx);
  title.prepend(plateArt);

  box.style.setProperty("--ring-px","min(100vw / 960, 100vh / 540)");
  const fog="rgba(27,16,26,"+p.RINGFOG_BASEVALUE/255+")";
  box.style.background=fog;
  if (opening && animate) {
    box.animate?.([{backgroundColor:"transparent"},{backgroundColor:fog}],p.RINGFOG_TIME*1000/60);
    canvas.animate?.([{opacity:0},{opacity:1}],(data.helpFrames??8)*1000/60);
  }
  place(canvas,480,270,{width:size(960),height:size(540),pointerEvents:"none"});
  box.prepend(...layers,canvas);
  const slots = Array.from(box.querySelectorAll(".ring-slot"));
  const baseSide=ringSide(p,batch,slots.length);
  const active = slots.findIndex(el=>el.getAttribute("aria-current")==="true");
  // The visible run wraps once. Use DOM order, never item names or IDs, so
  // multiple grades of one potion can be selected independently.
  slots.forEach((slot,i)=>{
    if (grid) {
      const p=views.bag;
      const {col,row}=grid.cells[slot.dataset.index];
      const x=gx+p.LIST_POS_X+(row<4?col*p.ITEM_POS_INTERVAL_X:col*p.STACKITEM_POS_INTERVAL_X+(row===4?5:-5));
      const y=gy+p.LIST_POS_Y+Math.min(4,row)*p.ITEM_POS_INTERVAL_Y+(row===5?p.LIST_SEED_SIZE_Y:0)+
        (row===4?11:row===5?7:0);
      const side=row<4?45:42;
      place(slot,x,y,{width:size(side),height:size(side),background:"none",border:"0",fontSize:size(13)});
      if (i===active) panelAt("bagCursor",x,y,p.CURSOR_SCALE);
      return;
    }
    let offset = (i-active+slots.length)%slots.length;
    if (offset>slots.length/2) offset -= slots.length;
    const scale = 1+(offset ? p.ICON_ADD_SCALE : p.ICON_ADD_SCALE_SELECT);
    const [left,top]=ringPoint(p,batch,offset,slots.length);
    const side=baseSide*scale;
    place(slot,left,top,{
      width:size(side),height:size(side),background:"none",border:"0",
      filter:"none",fontSize:size(18),textShadow:"0 1px 2px black, 1px 1px 3px black"
    });
    if (animate && turn) {
      const path=[0,.25,.5,.75,1].map(t=>{
        const [u,v]=ringPoint(p,batch,offset+turn*(1-t),slots.length);
        return {left:center(u-480),top:center(v-270)};
      });
      slot.animate?.(path,{duration:100,easing:"ease-out"});
    }
  });
  const actions=[".ring-use",".ring-combine",".ring-search",".ring-discard"].flatMap(s=>[...box.querySelectorAll(s)]);
  // Keep a 44 px action row at phone-landscape sizes without overlapping
  // the next row. The authored 61-unit pitch is 40.7 px at 640×360.
  const actionStep=Math.max(61,Math.ceil(50/unit));
  const actionHeight=Math.max(54,Math.ceil(44/unit));
  actions.forEach((button,i)=>place(button,batch?859:718,(batch?228:219)+i*actionStep,{
    fontSize:size(batch?17:20),width:size(batch?166:220),height:size(actionHeight),padding:0
  }));
  box.querySelectorAll(".ring-equip").forEach((button,i)=>place(button,718,219+i*actionStep,{
    fontSize:size(19),width:size(285),height:size(actionHeight),padding:0
  }));
  place(title,textX,labelY,{
    width:size(w/r-12),fontSize:size(Math.min(font,font*(w/r-12)/(width-24))),whiteSpace:"nowrap",pointerEvents:"none"
  });
  const {frames:duration,scale} = data.nameIntro;
  if (animate)
    title.animate?.([{opacity:0,transform:"translate(-50%,-50%) scale("+scale+")"},
                     {opacity:1,transform:"translate(-50%,-50%) scale(1)"}],duration*1000/60);
  place(box.querySelector(".ring-info"),480,484,{
    width:size(594),maxHeight:size(94),overflowY:"auto",touchAction:"pan-y",fontSize:size(18)
  });
  place(box.querySelector(".ring-close"),855,484,{width:size(136),height:size(70),fontSize:size(20),padding:0});
  // loot.js owns the buttons, but the painted ring is the only place that
  // knows every control has settled. Fill in accessible names for the
  // canvas-backed actions whose visible text is a key + label pair, and
  // mirror the native key hints through aria-keyshortcuts.
  for (const button of box.querySelectorAll("button")) {
    if (!button.getAttribute("aria-label")) {
      const label=String(button.textContent||"").replace(/[‹›]/g," ").replace(/\s+/g," ").trim();
      if (label) button.setAttribute("aria-label",label);
    }
    if (button.dataset.key) syncShortcut(button,button.dataset.key);
  }
  box.dataset.ring = "ready";
}

export function loadRing(version="") {
  if (!pending || revision!==version) {
    revision = version;
    pending = load(version).catch(error=>{
      console.warn("道具环资源未加载",error);
      return null;
    });
  }
  return pending;
}

export async function drawItemRing(box,version="",items,current,turn=0,view={}) {
  const title = box.querySelector(".ring-title");
  if (!title) return;
  box.dataset.ring = "loading";
  const needsPanels=view.pallet?.views && (view.grid || view.preview || view.foods?.length);
  const [pack,atlas]=await Promise.all([loadRing(version),needsPanels?loadPanels(version):null]);
  // The player can change selection or leave while a cold atlas is decoding.
  if (!box.isConnected || title.parentNode!==box) return;
  if (pack) paint(box,title,items[current],pack,turn,{...view,version},atlas);
  else box.dataset.ring = "fallback";
}

// The pallet stores a preview. Repaint only the currently attached list
// after loading the common frame atlas and the selected seed icons.
export async function drawPallet(box,version,table,seeds,hero,stored) {
  const canvas=document.createElement("canvas");
  canvas.width=600;canvas.height=402;
  canvas.className="seed-pallet";
  canvas.setAttribute("role","img");
  const required=seeds.reduce((sum,it)=>sum+(table.costs[it.id]||0),0);
  const label=table.messages[160]||"所需魔素數量";
  canvas.setAttribute("aria-label",label+" "+required);
  place(canvas,405+table.offsetX,261,{width:size(300),height:size(201),pointerEvents:"none"});
  box.append(canvas);
  const ctx=canvas.getContext("2d");
  ctx.scale(2,2);ctx.translate(150,100);
  function loadImage(path) {
    const img=new Image();
    img.src="../../data/web/"+path+version;
    return img.decode().then(()=>img,()=>null);
  }
  const [art,...icons]=await Promise.all([loadImage("seed-pallet/atlas.webp"),...seeds.map(it=>loadImage(it.icon))]);
  if (!canvas.isConnected) return;
  function draw(frame,x=0,y=0) {
    if (!art || !frame) return;
    const [u,v,w,h,dx,dy,r]=frame;
    ctx.drawImage(art,u,v,w,h,x+dx,y+dy,w/r,h/r);
  }
  draw(table.frames[table.heroes[hero]]);
  draw(table.frames.MULTI_B_1_2,0,70);
  icons.forEach((image,i)=>{
    if (!image) return;
    const [x,y]=table.slots[i],side=44*table.iconScale;
    ctx.drawImage(image,x-side/2,y-side/2,side,side);
  });
  ctx.font='bold 16px "Songti SC",serif';
  ctx.textAlign="center";ctx.textBaseline="middle";
  ctx.fillStyle="#fff5d4";ctx.shadowColor="#120b06";ctx.shadowBlur=4;
  ctx.fillText(label,-14,73,96);
  ctx.fillStyle=required>stored?"#ff6959":"#fff5d4";
  ctx.fillText(String(required),50,73);
  canvas.dataset.ready=String(seeds.length);
}
