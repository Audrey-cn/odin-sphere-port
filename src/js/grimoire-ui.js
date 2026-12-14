// B · Browser controls, not a recreation of an Interface atlas. Paper and
// embossing are original 2D decorations. Neither text nor targets enter GL.
import {current,modalScope} from "./input-mode.js";
import {preferences as prefs,setPreference,keySettings,getQuality,setQuality} from "./settings.js";
import {canBind,keyLabel} from "./options.js";

// A single nine-patch master and a single backing sheet, reused across opens.
// 4*(256*192 + 576*352)*scale² bytes fits 1/2/4 MiB; never retain old tiers.
let master,sheet,engraved=0,painted="";
function engrave(ctx,scale) {
  const {width:w,height:h}=ctx.canvas;
  const ink=ctx.createImageData(w,h);
  let seed=0x5e7a;
  const hash=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296-.5)*2;
  const grain=Array.from({length:34*26},hash);
  const lerp=(a,b,t)=>a+(b-a)*t;
  for (let y=0;y<h;y++) for (let x=0;x<w;x++) {
    const u=x/(scale*8),v=y/(scale*8),i=Math.floor(u)+34*Math.floor(v);
    const top=lerp(grain[i],grain[i+1],u%1),bottom=lerp(grain[i+34],grain[i+35],u%1);
    // Seeded low-frequency grain, ±4 of 255; slight tool grain above it.
    const d=4*lerp(top,bottom,v%1)+.65*hash();
    const edge=Math.min(x,w-x-1,y,h-y-1);
    const j=4*(x+y*w),p=ink.data;
    const emboss=Math.max(0,1-edge/(14*scale))*17;
    p[j]=42+d+emboss;p[j+1]=23+d+emboss*.65;p[j+2]=27+d+emboss*.2;
    p[j+3]=255*Math.min(1,(edge+.5)/.7); // 0.7 source texel feather
  }
  ctx.putImageData(ink,0,0);
  ctx.save();ctx.scale(scale,scale);
  // Scribed lines and reflected leaf tips stay inside the unsliced corners.
  for (const [inset,color] of [[3,"#160B13"],[4,"#B99760"],[8,"#160B13"],[9,"#876540"]]) {
    ctx.strokeStyle=color;ctx.lineWidth=.8;ctx.setLineDash(inset===9?[2,3]:[]);
    ctx.strokeRect(inset,inset,256-2*inset,192-2*inset);
  }
  ctx.setLineDash([]);
  for (const x of [0,256]) for (const y of [0,192]) {
    ctx.save();ctx.translate(x,y);ctx.scale(x?-1:1,y?-1:1);
    ctx.beginPath();ctx.moveTo(4,30);ctx.bezierCurveTo(19,28,7,9,30,4);
    ctx.moveTo(15,15);ctx.bezierCurveTo(27,9,27,20,15,15);
    ctx.bezierCurveTo(9,27,20,27,15,15);
    ctx.strokeStyle="#EBCD8B";ctx.stroke();
    ctx.translate(9,9);ctx.rotate(Math.PI/4);ctx.fillStyle="#822F35";
    ctx.fillRect(-3,-3,6,6);ctx.strokeRect(-3,-3,6,6);ctx.restore();
  }
  ctx.restore();
}

function decorate(frame) {
  const scale={eco:1,balanced:1.375,storybook:2}[getQuality()]||1;
  const w=Math.round(Math.min(576,frame.clientWidth)*scale);
  const h=Math.round(Math.min(352,frame.clientHeight)*scale);
  const key=[scale,w,h].join(":");
  if (w<64*scale||h<64*scale) return;
  try {
    if (!master) {
      master=document.createElement("canvas");
      sheet=document.createElement("canvas");
      sheet.setAttribute("aria-hidden","true");
    }
    if (key!==painted) {
      painted="";
      sheet.width=w;sheet.height=h;
      const a=master.getContext("2d"),b=sheet.getContext("2d");
      if (!a||!b) {sheet.remove();engraved=0;return;}
      if (engraved!==scale) {
        engraved=0;
        master.width=256*scale;master.height=192*scale;
        engrave(a,scale);
        engraved=scale;
      }
      const m=32*scale;
      const sx=[0,m,master.width-m,master.width],sy=[0,m,master.height-m,master.height];
      const dx=[0,m,w-m,w],dy=[0,m,h-m,h];
      for (let i=0;i<3;i++) for (let j=0;j<3;j++)
        b.drawImage(master,sx[i],sy[j],sx[i+1]-sx[i],sy[j+1]-sy[j],dx[i],dy[j],dx[i+1]-dx[i],dy[j+1]-dy[j]);
      painted=key;
    }
    // Reparent the sheet, never the hidden master. Remove it before closing
    // so the module-level cache cannot keep detached controls/listeners alive.
    if (sheet.parentNode!==frame) frame.prepend(sheet);
  } catch { sheet?.remove();painted=""; } // CSS binding survives a denied canvas.
}

const bindings={attack:"攻擊",jump:"跳躍",skill:"快捷技",guard:"格擋",rage:"狂暴化",dodge:"迴避",
  absorb:"吸收",emit:"釋放",bag:"道具環",list:"魔晶技",map:"地圖",pageLeft:"上一頁",pageRight:"下一頁"};
const chapters={touch:"觸屏",gamepad:"手把",keyboard:"鍵盤"};
const plate=(kind,labels)=>Object.entries(labels).map(([id,text])=>
  `<button data-${kind}="${id}">${text}</button>`).join("");
function pages(mode,touch) {
  const presets=plate("preset",{fan:"扇形",compact:"緊湊",left:"左手",reset:"重置"});
  const quality=`<div class="pad-row pad-quality"><b>畫質</b>
    ${plate("quality",{eco:"省電",balanced:"均衡",storybook:"繪本極致"})}</div>`;
  const touchPage=touch?`<div class="pad-touch">
    <div class="pad-row pad-edit-row"><b>觸控鍵位</b>
      <button id="padEdit" aria-pressed="false">編輯位置</button>
      <button id="padCancel">取消</button><button id="padReset">重置</button>${presets}</div>
    ${mode==="touch"?quality:""}
    <div class="pad-dials">
      <label class="pad-slider">大小<input id="padSize" type="range" min="65" max="150"><output for="padSize"></output></label>
      <label class="pad-slider">透明<input id="padAlpha" type="range" min="25" max="100"><output for="padAlpha"></output></label>
      <label class="pad-toggle"><input id="padFloat" type="checkbox">浮動搖桿</label>
    </div>
    ${mode==="touch"?`<div class="pad-intro"><b>觸屏操作</b>
      <p>拖動搖桿移步，同向雙擊長按衝刺。點「閃」迴避，長按格擋，鬆手收盾。</p>
      <p>點血條開道具環，點魔晶開技能環，點小地圖展開全圖。</p></div>`:""}
    </div>`:"";
  const padPage=`<details class="pad-map-wrap"${mode==="touch"?"":" open"}><summary>手把按鍵 · Xbox</summary>
    <div class="pad-rumble">
      <label class="pad-toggle"><input id="padVibe" type="checkbox"${prefs.vibration?" checked":""}>手把震動</label>
      <label class="pad-slider">強度<input id="padStrength" type="range" min="0" max="100" value="${prefs.padStrength}"><output for="padStrength"></output></label>
    </div>
    <table class="pad-map"><tbody>
      <tr><td>A</td><td>跳躍</td><td>B</td><td>格擋</td></tr>
      <tr><td>X</td><td>攻擊</td><td>Y</td><td>互動</td></tr>
      <tr><td>LB</td><td>道具環</td><td>RB</td><td>迴避</td></tr>
      <tr><td>LT</td><td>魔晶技能列表</td><td>RT</td><td>快捷技能</td></tr>
      <tr><td>Back</td><td>地圖</td><td>Start</td><td>暫停</td></tr>
      <tr><td>L3</td><td>吸收魔素</td><td>R3</td><td>釋放魔素</td></tr>
      <tr><td colspan="2">RB + Y</td><td colspan="2">狂暴化</td></tr>
    </tbody></table>
  </details>`;
  const keys=`<details class="pad-keys"${mode==="keyboard"?" open":""}><summary>鍵盤配置</summary>
    <p class="pad-note" role="status">選擇動作，再按新鍵。Esc 取消。</p>
    <div class="pad-bindings">${keySettings.keys.map(({action})=>
      `<button data-rebind="${action}">${bindings[action]} <kbd></kbd></button>`).join("")}
    <button id="padKeysReset">還原鍵盤</button></div></details>`;
  if (mode==="touch"&&touch) return touchPage+padPage+keys;
  return (mode==="gamepad"?padPage+quality+keys:keys+quality+padPage)+touchPage;
}

// Original inline ornament: no atlas copy, requests, or lifecycle hooks.
const pauseOrnaments=`<div class="pad-ornaments" aria-hidden="true">
  <span class="pad-clasp"></span><span class="pad-clasp"></span>
  <span class="pad-clasp"></span><span class="pad-clasp"></span>
  <svg class="pad-watermark" viewBox="0 0 144 18" fill="none" stroke="currentColor" focusable="false">
    <path d="M2 9c18 0 21-5 37-5 10 0 17 2 24 5-7 3-14 5-24 5C23 14 20 9 2 9zm140 0c-18 0-21-5-37-5-10 0-17 2-24 5 7 3 14 5 24 5 16 0 19-5 37-5zM72 1l8 8-8 8-8-8z"/>
    <path d="M72 5l4 4-4 4-4-4zM45 9h15m24 0h15"/>
  </svg>
</div>`;
const pauseCredit=`<footer class="pad-credit">
  <span class="pad-credit-mark" aria-hidden="true">A</span>
  <span>Audrey-cn · BYOG Research Port</span>
  <span class="pad-credit-repo">github.com/Audrey-cn/odin-sphere-port</span>
</footer>`;

export function openGrimoire({touchPad,refreshKeyHints,host,close}) {
  const mode=current();
  const frame=document.createElement("div");
  frame.id="grimoire";
  if (host) frame.classList.add("grimoire-native-pause");
  frame.setAttribute("role",host?"region":"dialog");
  frame.setAttribute("aria-labelledby","padHeading");
  frame.innerHTML=`${host?pauseOrnaments:""}<div id="padSettings">
    <header><span>${chapters[mode]}之章</span><h2 id="padHeading">操作設定</h2></header>
    ${pages(mode,touchPad)}
    <div class="pad-row end"><button id="padClose">完成</button></div>
    ${host?pauseCredit:""}</div><div class="pad-fade" aria-hidden="true"></div>`;
  (host||document.body).append(frame);
  const ui=frame.querySelector("#padSettings");
  const get=id=>ui.querySelector("#"+id);
  // Keep the live game out of the page's tab order without trapping focus
  // inside the page or taking the sibling pause ribbons out of circulation.
  const touch=document.getElementById("touch");
  const lower=host?[...document.body.children].filter(el=>!el.contains(host)&&el!==touch&&!el.inert):[];
  for (const el of lower) el.inert=true;
  let focus;
  const scope=()=>{
    frame.setAttribute("role","dialog");
    frame.setAttribute("aria-modal","true");
    focus=modalScope(frame,touch);
  };
  if (!host) scope();
  function move(delta) {
    if (focus) return focus.move(delta);
    const controls=[...ui.querySelectorAll("button,summary,input")].filter(el=>!el.disabled&&el.getClientRects().length);
    const i=controls.indexOf(document.activeElement);
    controls[i<0?0:(i+delta+controls.length)%controls.length]?.focus();
  }
  let scroll=0,capture=null;
  const note=ui.querySelector(".pad-note");
  const rebinds=[...ui.querySelectorAll("[data-rebind]")];
  function syncKeys(active=null,message="選擇動作，再按新鍵。Esc 取消。") {
    capture=active;
    note.textContent=message;
    for (const {action,code} of keySettings.keys) {
      const button=rebinds.find(b=>b.dataset.rebind===action);
      button.setAttribute("aria-pressed",String(capture===action));
      button.querySelector("kbd").textContent=capture===action?"…":keyLabel(code);
    }
  }
  syncKeys();
  for (const b of rebinds) b.onclick=()=>capture===b.dataset.rebind?syncKeys():
    syncKeys(b.dataset.rebind,"請按新鍵。Esc 取消。");
  get("padKeysReset").onclick=()=>{keySettings.reset();refreshKeyHints();syncKeys();};
  const fade=()=>ui.classList.toggle("can-scroll",ui.scrollTop+ui.clientHeight<ui.scrollHeight-2);
  ui.onscroll=fade;
  ui.addEventListener("focusin",e=>{if (capture&&e.target.dataset.rebind!==capture) syncKeys();});
  for (const d of ui.querySelectorAll("details")) d.ontoggle=()=>{
    if (!d.open&&d.classList.contains("pad-keys")) syncKeys();
    fade();
  };
  function draw() {
    if (!touchPad?.editing) {if (!host) decorate(frame);fade();}
  }
  const quality=[...ui.querySelectorAll("[data-quality]")];
  function syncQuality() {
    for(const b of quality) b.setAttribute("aria-pressed",String(b.dataset.quality===getQuality()));
    draw();
  }
  for (const b of quality) b.onclick=()=>{setQuality(b.dataset.quality);syncQuality();};
  function sliderInk(input) {
    const value=input.valueAsNumber,min=Number(input.min),max=Number(input.max);
    input.nextElementSibling.textContent=input.value+"%";
    input.style.setProperty("--gauge-fill",100*(value-min)/(max-min)+"%");
  }
  const slider=(id,update)=>{
    const input=get(id);
    input.oninput=()=>{sliderInk(input);update(input.valueAsNumber);};
    sliderInk(input);
  };
  get("padVibe").onchange=e=>setPreference("vibration",e.target.checked);
  slider("padStrength",n=>setPreference("padStrength",n));
  function syncTouch() {
    const state=touchPad.state;
    for (const [id,n] of [["padSize",state.size],["padAlpha",state.opacity]]) {
      const input=get(id);
      input.value=Math.round(n*100);
      sliderInk(input);
    }
    get("padFloat").checked=state.stickMode==="float";
    for(const b of ui.querySelectorAll("[data-preset]"))
      b.setAttribute("aria-pressed",String(b.dataset.preset===state.preset));
  }
  function edit(on,cancel=false) {
    if (on) {scroll=ui.scrollTop;syncKeys();}
    touchPad.setEdit(on,{cancel});
    ui.classList.toggle("editing",on);frame.classList.toggle("editing",on);
    const button=get("padEdit");
    button.setAttribute("aria-pressed",String(on));
    button.textContent=on?"完成":"編輯位置";
    if (host) {
      // Editing alone leaves the page: the pause canvas and tabs are hidden
      // while the narrow edit toolbar and the live touch layout stay usable.
      if (on) {
        document.body.append(frame);
        scope();
      } else {
        focus?.release();
        focus=null;
        frame.removeAttribute("aria-modal");
        frame.setAttribute("role","region");
        host.append(frame);
        host.dispatchEvent(new Event("controls-layout"));
      }
    }
    if (!on) {syncTouch();draw();}
    button.focus({preventScroll:true});
    ui.scrollTop=on?0:scroll;
    fade();
  }
  if (touchPad) {
    get("padEdit").onclick=()=>edit(!touchPad.editing);
    get("padCancel").onclick=()=>edit(false,true);
    get("padReset").onclick=()=>touchPad.reset();
    for (const b of ui.querySelectorAll("[data-preset]"))
      b.onclick=()=>{touchPad.applyPreset(b.dataset.preset);syncTouch();};
    slider("padSize",n=>touchPad.setSize(n/100));
    slider("padAlpha",n=>touchPad.setOpacity(n/100));
    get("padFloat").onchange=e=>touchPad.setFloat(e.target.checked);
    syncTouch();
  }
  function back() {
    if (capture) syncKeys();
    else if (touchPad?.editing) edit(false,true);
    else close();
  }
  function key(e) {
    if (e.code==="Escape"||e.code==="Backspace") {
      e.preventDefault();if (!e.repeat) back();
    } else if (e.code==="Tab") {
      syncKeys();
      if (focus) {e.preventDefault();move(e.shiftKey?-1:1);}
    } else if (capture&&!e.ctrlKey&&!e.altKey&&!e.metaKey) {
      e.preventDefault();
      if (e.repeat) return;
      if (canBind(capture,e.code)&&keySettings.bind(capture,e.code)) {
        refreshKeyHints();syncKeys();
      } else syncKeys(capture,"此按鍵已保留，請換鍵。Esc 取消。");
    }
  }
  function command(code) {
    if (code==="Escape"||code==="KeyK") return back();
    const el=document.activeElement;
    if (code.startsWith("Arrow")) {
      const dir=code==="ArrowLeft"||code==="ArrowUp"?-1:1;
      if ((code==="ArrowLeft"||code==="ArrowRight")&&ui.contains(el)&&el.matches("input[type=range]")) {
        if (dir>0) el.stepUp();else el.stepDown();
        el.dispatchEvent(new Event("input"));
      } else move(dir);
    } else if (code==="Space"&&ui.contains(el)) el.click();
  }
  get("padClose").onclick=close;
  const first=mode==="touch"?get("padEdit"):mode==="gamepad"?get("padVibe"):rebinds[0];
  first?.focus({preventScroll:true});ui.scrollTop=0;
  syncQuality();
  window.addEventListener("resize",draw);
  return {key,command,dispose(){
    window.removeEventListener("resize",draw);
    if (touchPad?.editing) touchPad.setEdit(false,{cancel:true});
    if (!host) sheet?.remove();
    frame.remove();focus?.release();
    for (const el of lower) el.inert=false;
  }};
}
