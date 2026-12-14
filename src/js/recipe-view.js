import {modeKey} from "./input-mode.js";
// Inventory subpanels share the local MM_* atlas. Keep it out of the initial
// download for the normal ring and retain controls if an image fails.
const atlas=new URL("../../data/web/seed-pallet/panels.webp",import.meta.url);
let pending,revision;
export function loadPanels(version="") {
  if (!pending || revision!==version) {
    const image=new Image();
    revision=version;
    image.src=atlas.href+version;
    pending=image.decode().then(()=>image,()=>null);
  }
  return pending;
}
export function drawPanel(ctx,image,views,hero,key,x,y,scale=1) {
  if (!image) return;
  const id=(views.heroes[hero]||views.heroes.gwen)[key]||key;
  const [u,v,w,h,dx,dy,r]=views.frames[id];
  ctx.save();
  if (views.bindings[id].blend) ctx.globalCompositeOperation="lighter";
  ctx.drawImage(image,u,v,w,h,x+dx*scale,y+dy*scale,w/r*scale,h/r*scale);
  ctx.restore();
}
const px=n=>"calc(var(--ring-px) * "+n+")";
function place(el,x,y,width,height,font) {
  Object.assign(el.style,{left:"calc(50% + "+px(x-480)+")",top:"calc(50% + "+px(y-270)+")",
    width:px(width),height:px(height),fontSize:px(font)});
}
export function drawRecipeList(box,table,choices,version,api) {
  const {messages:m,views}=table;
  const p=views.mix;
  let stage="answers",index=choices.findIndex(o=>o.recipes.some(r=>r.product)),row=0;
  if (index<0) index=Math.max(0,choices.findIndex(o=>o.known));
  const active=()=>choices[index];
  const recipe=()=>active().recipes[row];
  const make=(tag,cls,text,x,y,w,h,font=19)=>{
    const el=document.createElement(tag);
    el.className=cls;
    el.textContent=text;
    place(el,x,y,w,h,font);
    box.append(el);
    return el;
  };
  function icon(host,it,size) {
    if (!it?.icon) {
      host.append(" "+m[1055]+" ");
      return;
    }
    const pic=document.createElement("img");
    pic.alt=it.name;
    pic.src="../../data/web/"+it.icon+version;
    pic.style.width=pic.style.height=px(size);
    host.append(pic);
  }
  function confirm() {
    if (stage==="answers") {
      if (!active().known) return api.play("cancel");
      stage="recipes";
      row=Math.max(0,active().recipes.findIndex(r=>r.product));
    } else if (stage==="recipes") {
      if (!recipe()?.product) return api.play("cancel");
      stage="confirm";
    } else {
      if (!api.confirm(recipe())) {api.play("cancel");stage="recipes";render();}
      return;
    }
    api.play("confirm");render();
  }
  function cancel() {
    if (stage==="answers") return api.close();
    stage=stage==="confirm"?"recipes":"answers";
    api.play("cancel");render();
  }
  function render() {
    box.replaceChildren();
    box.dataset.search=stage;
    box.dataset.ring="loading";
    box.dataset.result=active().known?active().id:"";
    const canvas=make("canvas","ring-art","",480,270,960,540);
    canvas.width=960;canvas.height=540;
    canvas.setAttribute("aria-hidden","true");
    const cx=318,cy=286,answers=stage==="answers";
    loadPanels(version).then(image=>{
      if (!canvas.isConnected) return;
      const ctx=canvas.getContext("2d");
      const draw=(type,x,y)=>drawPanel(ctx,image,views,box.dataset.hero,type,x,y);
      draw(answers?"answers":"recipes",cx,cy);
      if (!answers) draw("recipeCursor",cx,cy+row*p.RL_RECIPE_ICON_SIZE_Y);
      box.dataset.ring="ready";
    });
    make("h2","ring-finder-title",m[831],cx,61,420,44,25);
    const which=answers?index:row;
    const list=answers?choices:active().recipes;
    list.forEach((option,i)=>{
      const x=answers?cx+p.RL_ANSWER_ICON_POS_X+(i%7)*p.RL_ANSWER_ICON_SIZE_X:cx;
      const y=answers?cy+p.RL_ANSWER_ICON_POS_Y+Math.floor(i/7)*p.RL_ANSWER_ICON_SIZE_Y:
        cy-128+i*p.RL_RECIPE_ICON_SIZE_Y;
      const b=make("button","ring-result","",x,y,answers?58:414,answers?59:64,16);
      b.setAttribute("aria-current",String(i===which));
      b.disabled=stage==="confirm";
      if (answers) {
        b.dataset.known=String(option.known);
        b.dataset.available=String(option.recipes.some(r=>r.product));
        icon(b,option.item,48);
      } else {
        const parts=[option.source,...option.display];
        parts.forEach((it,j)=>{if (j) b.append("＋");icon(b,it,48);});
        b.append(" → ");icon(b,active().item,48);
        b.dataset.available=String(!!option.product);
      }
      b.onclick=()=>{
        if (i===which) return confirm();
        if (answers) index=i;
        else row=i;
        api.play("select");render();
      };
    });
    const item=active().item;
    const prompt=answers?m[1050]:stage==="confirm"?m[1056]:m[1051];
    const valid=answers?active().known:!!recipe()?.product;
    const title=item?.name||m[1055];
    make("h2","ring-result-title",title,728,134,338,38,23);
    make("p","ring-result-info",prompt,728,224,334,90,20);
    if (valid) {
      const choose=make("button","ring-use",stage==="confirm"?m[829]:m[797].split("@#(0)")[1],728,332,215,60);
      choose.dataset.key=modeKey("interact","F");choose.onclick=confirm;
    } else make("p","ring-result-info",m[answers?1054:1052],728,332,290,55);
    const desc=answers?title:[recipe()?.source,...(recipe()?.display||[])].map(it=>it?.name||m[1055]).join(" ＋ ")+
      "　→　"+title+(valid?" "+(recipe().product.grade+1):"");
    make("p","ring-info",desc,439,482,640,68);
    const back=make("button","ring-close",m[769].split("@#(1)")[1],855,482,136,65);
    back.onclick=cancel;back.dataset.key=modeKey("guard",api.back);
  }
  render();
  return {key(code) {
    if (["KeyI","KeyK","Escape","Backspace","KeyV"].includes(code)) return cancel();
    if (["Space","KeyF","Enter"].includes(code)) return confirm();
    const delta=({ArrowLeft:-1,KeyA:-1,ArrowRight:1,KeyD:1,ArrowUp:-7,ArrowDown:7})[code];
    if (!delta || stage==="confirm") return;
    if (stage==="answers") index=(index+choices.length+delta)%choices.length;
    else row=(row+active().recipes.length+Math.sign(delta))%active().recipes.length;
    api.play("select");render();
  }};
}
