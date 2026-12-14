// Pause settings. All decorations are native Interface MULTI, VOLUME and
// SLIDER objects. Values and changes belong to the running game's settings.
import {messagePreview} from "./npc-dialogue.js";
const bindings=["attack","jump","skill","guard","rage","dodge","absorb","emit","bag","list","map"];
const volumes=["bgm","se","voice","drama"];
const levels=["SWEET","NORMAL","EXPERT"];
const names=["menu","game","keys","display"];
const headings=[636,638,640,639];
export const canBind=(action,code)=>code==="Space" || code==="KeyM" && action==="map" ||
  /^(Key[A-Z]|Digit[0-9])$/.test(code) && !/^Key[WASDFMPT]$/.test(code);
export const keyLabel=code=>code==="Space"?"SPACE":code?.replace(/^(Key|Digit)/,"")||"—";

export function openOptions({stage,summary,view,sound,close,web}) {
  const api=summary.settings;
  const rig=view.rigs.get("Interface");
  const {options:msg,PAUSEMENU:layout,KEYCONFIG}=rig.pause;
  const root=document.createElement("section");
  root.id="gameOptions";
  root.setAttribute("role","dialog");
  root.setAttribute("aria-modal","true");
  root.tabIndex=-1;
  stage.append(root);
  root.focus({preventScroll:true});
  let page=0,index=0,top=0,capture,feedback,drag;
  const choice=(key,n,label,values,labels,initial=values[0])=>({
    key, name:msg[n], help:msg[label], values, labels, initial
  });
  const toggle=(key,n,label,on=true)=>choice(key,n,label,[false,true],[msg[566],msg[567]],on);
  const visibility=(key,n)=>choice(key,n,n+7,[false,true],[msg[619],msg[618]],true);
  const game=[
    choice("difficulty",536,548,levels,levels.map((_,i)=>msg[560+i]),summary.difficulty||"NORMAL"),
    choice("output",537,549,["STEREO","MONO"],[msg[564],msg[565]]),
    ...volumes.map((key,i)=>({key,name:msg[538+i],help:msg[550+i],volume:true,initial:100})),
    choice("message",542,554,[0,1,2,3,4],[msg[573],msg[574],msg[575],msg[576],msg[577]]),
    choice("category",543,555,[0,1,2,3,4,5,6,7],Array.from({length:8},(_,i)=>msg[578+i]),7),
    toggle("fixedCamera",544,556,false),
    choice("zoom",545,557,[0,1,2],[msg[568],msg[569],msg[570]],1),
    toggle("dropThrough",546,558,false)
  ];
  const display=[visibility("hud",604),visibility("radar",605),visibility("minimap",606),
    choice("gauges",607,614,[0,1,2,3],Array.from({length:4},(_,i)=>msg[620+i])),
    visibility("exp",608),visibility("tips",609),toggle("simpleMap",610,617,false)];
  const keys=bindings.map((action,i)=>({action,name:msg[641+i],help:msg[653+i]}))
    .filter(r=>api?.keys?.some(k=>k.action===r.action));
  for (const [action,name] of [["pageLeft","上一頁"],["pageRight","下一頁"]])
    if (api?.keys?.some(k=>k.action===action))
      keys.push({action,name,help:"切換道具類別、商店和餐廳頁面、世界地圖章節及書櫃頁面。"});
  if (api?.reset) keys.push({name:msg[652],help:msg[664],action:"reset"});
  const main=[0,1,2].map(i=>({name:msg[528+i],help:msg[532+i]}));
  const pages=[main,game,keys,display];
  const current=()=>pages[page][index];
  const value=r=>api?.get(r.key)??r.initial;
  function fixed(r) {
    if (!r.key) return false;
    if (r.key==="difficulty" && (summary.tutorial || document.querySelector("#levelSetting")?.disabled)) return true;
    return api?.get(r.key)==null;
  }
  function description(r) {
    if (feedback) return feedback;
    if (r.key==="message" && !fixed(r)) return msg[599+value(r)];
    if (capture) return "請按下要指派的按鍵　Esc 取消";
    if (r.key==="difficulty") {
      if (summary.tutorial) return msg[631];
      if (document.querySelector("#levelSetting")?.disabled) return msg[630];
    }
    const note=fixed(r)?"　（目前無法變更）":"";
    return r.help.replace("@#(34)","↓")+note;
  }
  function format(r) {
    if (r.action==="reset") return "";
    if (r.action) return capture===r.action?"…":keyLabel(api.keys.find(k=>k.action===r.action)?.code);
    if (r.volume) return value(r)+"%";
    return r.labels?.[r.values.indexOf(value(r))]||"";
  }
  function draw() {
    const rows=pages[page], count=Math.min(7,rows.length);
    const gap=layout.MENUBASE_ITEM_SIZE_Y, sy=225/224;
    const title=-gap*(count-1)/2-44;
    const cx=page===0?0:page===2?KEYCONFIG.KEYCONFIG_LIST_POS_X:layout.GAMESETTING_LIST_POS_X;
    const tracks=[];
    function layer(name,t,x,y,sx=1,scaleY=1) {
      tracks.push(["Interface",name,t,x,y*sy,sx,sy*scaleY]);
    }
    layer("MULTI_F_1_2",0,0,title);
    layer("MULTI_F_"+count+"_2",0,0,0);
    root.dataset.page=names[page];
    root.setAttribute("aria-label",msg[headings[page]]);
    const focus=root.contains(document.activeElement);
    root.replaceChildren();
    function add(tag,cls,text,x,y) {
      const el=document.createElement(tag);
      el.className=cls;
      el.textContent=text;
      if (x!=null) Object.assign(el.style,{left:50+x/8+"%",top:50+y/4.48+"%"});
      root.append(el);
      return el;
    }
    const heading=add("h2","option-title",msg[headings[page]],0,title);
    heading.setAttribute("aria-live","polite");
    for (let i=0;i<count;i++) {
      const n=top+i,r=rows[n], y=(i-(count-1)/2)*gap;
      const selected=n===index;
      layer("MULTI_B_2_"+(selected?3:2),0,cx,y);
      const button=add("button","option-name",r.name,cx,y);
      button.setAttribute("aria-current",String(selected));
      button.setAttribute("aria-disabled",String(fixed(r)));
      button.dataset.setting=r.key||r.action||names[i+1];
      button.onclick=()=>{ select(n); confirm(); };
      if (!page) continue;
      const val=add("button","option-value",format(r),180,y);
      val.setAttribute("aria-label",r.name+" "+format(r));
      val.setAttribute("aria-disabled",String(fixed(r)));
      val.dataset.settingValue=button.dataset.setting;
      if (r.key==="message" && value(r)!==4) {
        // 81448a58 places a live sample of #633 at the centre of this row.
        const sample=document.createElement("canvas");
        sample.className="message-preview";
        sample.setAttribute("aria-hidden","true");
        val.append(sample);
        messagePreview(sample,value(r));
      }
      if (r.volume) {
        // 8144866e scales the entire 100-frame track by 0.7.
        layer(selected?"VOLUME_A":"VOLUME_B",Math.round(value(r)*.99),180,y,.7,.7);
        val.classList.add("volume");
        val.onpointerdown=e=>{
          e.preventDefault();
          select(n);
          drag={id:e.pointerId,which:r};
          root.setPointerCapture(e.pointerId);
          slide(e);
        };
      } else {
        val.onclick=e=>{
          const box=val.getBoundingClientRect();
          select(n);
          if (r.action) confirm();
          else change(e.clientX<box.left+box.width/2?-1:1);
        };
      }
    }
    if (rows.length>count) {
      layer("SLIDER_A",99*top/(rows.length-count),349,0,1,.68);
      for (const [dir,y] of [[-1,-94],[1,94]]) {
        const b=add("button","option-scroll",dir<0?"▲":"▼",349,y);
        b.onclick=()=>move(dir);
      }
    }
    add("p","pause-label",description(current())).setAttribute("aria-live","polite");
    add("button","option-back","返回", -347,195).onclick=back;
    if (!page) add("button","option-browser","網頁設定",335,195).onclick=web;
    view.paint(tracks);
    if (focus) root.focus({preventScroll:true});
  }
  function select(next) {
    if (index!==next) sound("select");
    feedback=capture=null;
    index=next;
    top=Math.max(0,Math.min(index,Math.max(top,index-6)));
  }
  function move(delta) {
    const len=pages[page].length;
    select((index+delta+len)%len);
    draw();
  }
  function change(delta,absolute) {
    const r=current();
    if (r.key && !fixed(r)) {
      const next=r.volume?Math.max(0,Math.min(100,absolute??value(r)+delta*10)):
        r.values[(r.values.indexOf(value(r))+delta+r.values.length)%r.values.length];
      if (next!==value(r) && api.set(r.key,next)!==false) {
        sound("select");
        if (r.key==="difficulty") summary.difficulty=next;
      }
    }
    draw();
  }
  function slide(e) {
    if (!drag || drag.id!==e.pointerId || current()!==drag.which) return;
    const rect=root.getBoundingClientRect();
    const x=800*((e.clientX-rect.left)/rect.width-.5);
    // VOLUME_* diamond centre travels from -115 to +145 before scale.
    change(0,10*Math.round(10*(x-99.5)/182));
  }
  function confirm() {
    if (!page) {
      if (!pages[index+1].length) { feedback="目前無法調整按鈕設定"; draw(); return; }
      page=index+1;
      index=top=0;
      feedback=null;
    } else if (page===2) {
      if (current().action==="reset") api.reset();
      else capture=current().action;
    } else { change(1); return; }
    sound("confirm");
    draw();
  }
  function back() {
    sound("cancel");
    if (capture) capture=feedback=null;
    else if (page) { index=page-1; top=page=0; feedback=null; }
    else { close(); return; }
    draw();
  }
  function key(code) {
    if (capture) {
      if (code==="Escape" || code==="Backspace") back();
      else if (canBind(capture,code) && api.bind(capture,code)!==false) {
        capture=feedback=null;
        sound("confirm");
        draw();
      } else {
        feedback=capture.startsWith("page")?"無法指派此按鍵　請選未使用的字母或數字　Esc 取消":"無法指派此按鍵　Esc 取消";
        draw();
      }
      return true;
    }
    if (["Escape","KeyK","Backspace"].includes(code)) back();
    else if (code==="ArrowUp" || code==="ArrowDown") move(code==="ArrowDown"?1:-1);
    else if (code==="ArrowLeft" || code==="ArrowRight") {
      if (!page) web();
      else if (page!==2) change(code==="ArrowRight"?1:-1);
    } else if (["KeyJ","KeyF","Enter","Space","NumpadEnter"].includes(code)) confirm();
    return true;
  }
  root.onpointermove=slide;
  root.onlostpointercapture=root.onpointerup=root.onpointercancel=()=>{drag=null;};
  root.onwheel=e=>{if (e.deltaY && !capture) move(Math.sign(e.deltaY));};
  draw();
  return {key,dispose(){root.remove();}};
}
