// ITEMRING in the vendor's left pane. The controller owns the order, current
// row and sale marks, including distinct copies with the same inventory key.
import {categoryIndex,loadRing,ringGroups} from "./ring-view.js";
import {displayItem} from "./trade.js";

const packs=new WeakMap();
function artwork(view) {
  if (!packs.has(view)) {
    packs.set(view,null);
    loadRing(view.version).then(pack=>{
      if (!pack || !view.el.isConnected) return;
      packs.set(view,pack);
      view.draw();
    });
  }
  return packs.get(view);
}

export function drawSellRing(view,rows,index) {
  const pack=artwork(view),c=view.c,s=view.shop;
  const p=pack?.data.params,frames=pack?.data.frames;
  const {SELLBAG_POS_X,SELLBAG_SCALE}=view.ui.params;
  const cx=400+SELLBAG_POS_X,cy=221,scale=SELLBAG_SCALE;
  const selected=rows[index],gold="#ffd778";
  function sprite(id,x,y,sx=1,sy=sx) {
    if (!pack) return;
    const [u,v,w,h,dx,dy,r]=frames[id];
    c.drawImage(pack.image,u,v,w,h,x+dx*sx,y+dy*sy,w/r*sx,h/r*sy);
  }
  if (pack && selected) {
    const first=new Map();
    rows.forEach(({item},i)=>{
      const k=categoryIndex(item);
      if (!first.has(k)) first.set(k,i);
    });
    const shown=ringGroups.flatMap((_,k)=>first.has(k)||k>=5?[k]:[]);
    const current=categoryIndex(selected.item);
    shown.forEach((k,i)=>{
      const start=Math.max(205,cx-(shown.length-1)*p.CATEGORY_ICON_OFFSET_X/2);
      const x=start+i*p.CATEGORY_ICON_OFFSET_X;
      const y=35+p.CATEGORY_ICON_OFFSET_Y;
      c.save();
      if (k===current) {
        c.globalCompositeOperation="lighter";
        sprite("CATEGORY_CURSOR",x,y);
        c.globalCompositeOperation="source-over";
      } else c.globalAlpha*=p.CATEGORY_ICON_OFF_COLOR/255;
      sprite("CATEGORY_"+ringGroups[k],x,y,p.CATEGORY_ICON_SCALE);
      c.restore();
      if (first.has(k) && k!==current)
        view.zone(x,y,p.CATEGORY_ICON_OFFSET_X,36,()=>s.selectRing(first.get(k)));
    });
  }

  // Fit the eight visible positions between the header and footer. Offset the
  // upper slot leftwards to leave space for the right-extending nameplate.
  const rx=162*scale*(p?.ITEMRING_RATE_X??1.1);
  const ry=150*scale*(p?.ITEMRING_RATE_Y??.9);
  const offset=(p?.CURSOR_POS_X??60)*scale;
  for (let i=0;i<rows.length;i++) {
    const distance=(i-index+rows.length)%rows.length;
    const d=distance>rows.length/2?distance-rows.length:distance;
    if (d< -3 || d>4) continue;
    const row=rows[i],t=d*Math.PI/4;
    const x=cx+rx*Math.sin(t)-offset*Math.cos(t),y=cy-ry*Math.cos(t);
    const size=54*(1+(d?(p?.ICON_ADD_SCALE??0):(p?.ICON_ADD_SCALE_SELECT??.2)));
    if (!d) sprite("RINGICON_CURSOR",x,y,scale);
    view.item(row.item,x,y,size);
    if (row.worn) {
      const [ex,ey]=view.ui.equipOffset;
      view.sprite("EQU",x+ex,y+ey);
    } else {
      const count=s.cart.get(row.key)||0;
      if (!row.ordinal) view.text("×"+row.limit,x+25,y+17,15,gold,"right");
      if (count && (!row.ordinal || s.marked(row)))
        view.text(row.ordinal?"✓":"−"+count,x-27,y-18,17,gold);
    }
    view.zone(x,y,size+8,size+8,()=>s.selectRing(i));
  }

  const title=selected?displayItem(selected.item):"背包是空的";
  const font=(p?.CATEGORY_TEXT_FONT_SIZE??20)*(p?.CATEGORY_TEXT_SCALE??.8);
  const labelY=selected?cy-ry+74:cy;
  let textX=cx,width=206;
  if (pack) {
    c.save();
    c.font='bold '+font+'px "Songti TC","Noto Serif CJK TC","STSong",serif';
    const needed=c.measureText(title).width+16;
    c.restore();
    const zoom=.72;
    let plate=1;
    while (plate<8) {
      const f=frames["R_ITEM_NAME_"+plate];
      if (f[2]/f[6]*zoom>=needed) break;
      plate++;
    }
    const id="R_ITEM_NAME_"+plate,[,,w,,dx,,res]=frames[id];
    const span=w/res*zoom;
    const x=selected?cx-offset:cx-dx*zoom-span/2;
    textX=x+dx*zoom+span/2;
    width=span-12;
    const backing=frames.R_ITEM_NAME_BASE;
    sprite("R_ITEM_NAME_BASE",textX,labelY,(span+16)*backing[6]/backing[2],zoom);
    sprite(id,x,labelY,zoom);
  }
  view.text(title,textX,labelY,font,gold,"center",width);
  if (rows.length>8) view.text((index+1)+" / "+rows.length,cx,cy+6,15,undefined,"center");
}
