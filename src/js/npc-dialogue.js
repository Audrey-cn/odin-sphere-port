// DramaSwitch uses the switch's X, not either actor's origin (docs/41).
import {drawText,textWidth,wrapLines,loadFont} from "./font.js";
import {audioStatus,narrate,stopVoice} from "./sfx.js";
import {preferences} from "./settings.js";

let palette, pending, sampleFont;
function loadPalette(version="") {
  return pending ||= fetch("../../data/web/text/dialogue.json"+version).then(async r=>{
    if (!r.ok) return;
    const data=await r.json();
    if (data.schema==="odin-sphere-port/dialogue@1" && data.choices?.length===5)
      palette=data;
  }).catch(()=>{}); // old local bakes retain a readable caption
}
const basic={ink:"#fff2d5",shadow:"#000",fill:"#0b101e",edge:"#413f4b",accent:"#ddbd79"};
const clamp=(x,a,b)=>Math.min(b,Math.max(a,x));

// 81425e7c selects the frame and 8142e16a selects one of two ink/shadow
// pairs. Tint the original glyph masks, including the missing-glyph fallback.
function letter(ctx,font,lines,scale,y,ink,shadow,shift) {
  const glyphs=document.createElement("canvas");
  glyphs.width=ctx.canvas.width;
  glyphs.height=ctx.canvas.height;
  const mask=glyphs.getContext("2d");
  lines.forEach((ln,i)=>{
    const left=Math.round((glyphs.width-textWidth(font,ln,scale))/2);
    drawText(mask,font,ln,left,y+i*font.map.metrics.line_height*scale,scale);
  });
  mask.globalCompositeOperation="source-in";
  mask.fillStyle=ink;
  mask.fillRect(0,0,glyphs.width,glyphs.height);
  ctx.save();
  ctx.shadowColor=shadow;
  ctx.shadowOffsetX=shift[0]*scale;
  ctx.shadowOffsetY=shift[1]*scale;
  ctx.drawImage(glyphs,0,0);
  ctx.restore();
}

// 8142cb82 and 8142ce2c build a strip from pairs of lower/upper points.
// A long line adds two intermediate pairs. Match the game's integer PRNG
// so a redraw (including a late audio load) never changes a line's shape.
function strip(ctx,x,y,w,h,s,seed,long) {
  const next=n=>{
    seed=((Math.imul(seed,0x343fd)+0x269ec3)>>>16)&0x7fff;
    return seed%n;
  };
  const rnd=()=>next(15)*s;
  const mid=()=>next(Math.max(1,Math.floor(w*.25/s)))*s;
  const a=[x-rnd(),y+h], b=[x-rnd(),y];
  const c=[x+w/2-mid(),y+h], d=[x+w/2+mid(),y];
  const e=[x+w+rnd(),y+h], f=[x+w+rnd(),y];
  const bottom=()=>y+h+7*s+rnd(), top=()=>y-7*s-rnd();
  let points;
  if (long) {
    const ab=[(a[0]+c[0])/2,bottom()], bt=[(b[0]+d[0])/2,top()];
    const ce=[(c[0]+e[0])/2,bottom()], df=[(d[0]+f[0])/2,top()];
    c[1]+=6*s; d[1]-=6*s;
    points=[a,b,bt,d,df,f,e,ce,c,ab];
  } else {
    c[1]=bottom(); d[1]=top();
    points=[a,b,d,f,e,c];
  }
  ctx.moveTo(...points[0]);
  for (const p of points.slice(1)) ctx.lineTo(...p);
}

// Primary dialogue uses a strip, replies use the curved fan path. Keep
// the text inset and palette independent of the Web-only advance button.
function panel(ctx,colors,control,cue,scale,preview) {
  const {width:w,height:h}=ctx.canvas;
  ctx.beginPath();
  if (cue?.[0]===1) {
    const s=Math.min(1.4,scale);
    const x=3+14*s, y=3+21*s;
    const width=w-2*x;
    const seed=Math.trunc(cue[2]*cue[3]);
    strip(ctx,x,y,width,h-2*y,s,seed,width-6*s>control.FONT_SIZE_X*11*s);
  } else {
    const r=preview?9:Math.min(h*.46,w*.19);
    ctx.moveTo(r,3);
    ctx.quadraticCurveTo(3,3,3,r);
    ctx.lineTo(3,h-r);
    ctx.quadraticCurveTo(3,h-3,r,h-3);
    ctx.lineTo(w-r,h-3);
    ctx.quadraticCurveTo(w-3,h-3,w-3,h-r);
    ctx.lineTo(w-3,r);
    ctx.quadraticCurveTo(w-3,3,w-r,3);
  }
  ctx.closePath();
  ctx.lineJoin="round";
  ctx.lineWidth=5;
  ctx.strokeStyle=colors.shadow;
  ctx.stroke();
  ctx.globalAlpha=control?.ALPHA??.9;
  ctx.fillStyle=colors.fill;
  ctx.fill();
  ctx.globalAlpha=1;
  ctx.lineWidth=3;
  ctx.strokeStyle=colors.edge;
  ctx.stroke();
  ctx.lineWidth=1;
  ctx.strokeStyle=colors.accent;
  ctx.stroke();
}

function paint(canvas,font,text,{cue,mode,preview=false,footer="",maxW,scale}) {
  const choice=palette?.choices[mode], control=palette?.controls;
  const colors=choice?.[cue?.[0]===2?"secondary":"primary"]||basic;
  const pad=preview?13:Math.ceil(21*scale);
  const lines=wrapLines(font,text,maxW-2*pad,scale);
  const w=Math.max(...lines.map(s=>textWidth(font,s,scale)));
  const lh=font.map.metrics.line_height*scale;
  const inset=cue?.[0]===1 ? 3+21*Math.min(scale,1.4) : 0;
  canvas.width=Math.ceil(Math.min(maxW,Math.max(w+2*pad,footer?180:0)));
  const padY=inset ? inset+6*scale : preview?4:12;
  canvas.height=Math.ceil(lines.length*lh+2*padY+(footer?15:0));
  canvas.dataset.message=String(choice?.slot??0);
  canvas.dataset.style=String(cue?.[0]??1);
  canvas.setAttribute("aria-label",lines.join(" "));
  const ctx=canvas.getContext("2d");
  if (choice?.slot!==5) {
    panel(ctx,colors,control,cue,scale,preview);
    letter(ctx,font,lines,scale,padY,colors.ink,colors.shadow,choice?.shift||[2,2]);
  }
  if (footer) {
    // In voice-only mode the caption is transparent. Leave the advance
    // control visible and tappable even on the last line of a shop greeting.
    ctx.fillStyle=choice?.slot===5?"white":colors.ink;
    ctx.shadowColor="#000";
    ctx.shadowBlur=choice?.slot===5?4:0;
    ctx.font="12px system-ui";
    ctx.textAlign="center";
    ctx.fillText(footer,canvas.width/2,canvas.height-padY+1);
  }
}

export function messagePreview(canvas,mode) {
  if (mode===4) return;
  Promise.all([loadPalette(),sampleFont ||= loadFont()]).then(([,font])=>{
    if (!palette || !canvas.isConnected) return;
    paint(canvas,font,palette.preview,{mode,preview:true,maxW:248,scale:1});
  }).catch(()=>{sampleFont=null;});
}

function currentMode(voice) {
  if (preferences.message!==4) return preferences.message;
  const a=audioStatus();
  // A missing track, a muted browser mix or an unvoiced event must not
  // turn the confirmation screen into an invisible input trap.
  return voice && a.enabled && preferences.voice>0 && voice===a.voiceId && Number.isFinite(a.duration) &&
    (a.playing || a.ended) ? 4:0;
}

const displays=new WeakMap();
// ODB type 2 stores the top left of the text, relative to the speaker's
// feet. 8142d7ba adds the live position before the frame is expanded.
function anchor(canvas,event,index,projectSpeaker,high=false) {
  const cue=palette?.cues[event?.id]?.[index];
  const actor=cue && projectSpeaker?.(event.lines[index].speaker,event.id);
  if (!actor || actor.x<0 || actor.x>innerWidth || actor.y<0 || actor.y>innerHeight) {
    if (canvas.dataset.anchor!=="screen" || !!high!==(canvas.style.bottom==="auto")) {
      canvas.dataset.anchor="screen";
      canvas.style.left="";
      canvas.style.bottom=high?"auto":"";
      canvas.style.top=high?"max(7vh,env(safe-area-inset-top))":"";
    }
    return;
  }
  const {x,y,scale}=actor;
  const half=canvas.width/2;
  const left=x+cue[2]*scale-(cue[0]===1 ? 21*scale:16);
  const cx=clamp(left+half,half+8,innerWidth-half-8);
  // The footer needs its own room. Keep it out of the speaking actor's
  // face and such that mobile pause and movement controls stay available.
  const maxY=Math.min((high ? .39:.77)*innerHeight,y-212*scale);
  const top=clamp(y+(cue[3]-6)*scale-(cue[0]===1?22*scale:6),8,maxY-canvas.height);
  if (canvas.dataset.anchor!=="speaker") canvas.dataset.anchor="speaker";
  canvas.style.left=Math.round(cx)+"px";
  canvas.style.bottom="auto";
  canvas.style.top=Math.round(top)+"px";
}

export function drawDialogue(c,story,plainText,{touch,version,projectSpeaker}={}) {
  const {font,entries,event,index}=story, entry=entries[index];
  const voice=event?.id||entry.voice;
  const high=!!story.group && (innerHeight<580 || touch);
  const scale=Math.round(clamp(Math.min(innerHeight/544,innerWidth/960),.8,1.85)*20)/20;
  const maxW=Math.min(high?Math.max(innerWidth-150,innerWidth*.6):innerWidth*.92,750);
  const visible=()=>displays.get(c)===draw && c.style.display!=="none";
  let mode;
  function draw() {
    mode=currentMode(voice);
    const cue=palette?.cues[event?.id]?.[index];
    paint(c,font,plainText(entry.text),{cue,mode,maxW,scale,
      footer:(index+1)+"/"+entries.length+"  ·  "+(touch?"轻触":"T")+" 继续"});
    anchor(c,event,index,projectSpeaker,high);
  }
  c.style.display="block";
  displays.set(c,draw);
  draw();
  if (!palette) loadPalette(version).then(()=>{ if (palette && visible()) draw(); });
  if ((event && projectSpeaker) || (preferences.message===4 && voice)) {
    function check() {
      if (!visible()) return;
      if (currentMode(voice)!==mode) draw();
      else anchor(c,event,index,projectSpeaker,high);
      requestAnimationFrame(check);
    }
    requestAnimationFrame(check);
  }
}

export function atSwitch(event,state) {
  const dx=event.x-state.x;
  return Math.abs(dx)<180 && (event.switch.auto || dx*state.facing>=0);
}

// A conversation without a player track is heard in passing. It owns
// neither the modal story canvas nor any of the movement controls.
export function overhear(host,talks,plainText,version,projectSpeaker) {
  const caption=document.createElement("canvas");
  caption.id="overheard";
  caption.setAttribute("role","status");
  loadPalette(version);
  caption.hidden=true;
  host.append(caption);
  let active, frame=0, index=-1, width=0;

  let mode;
  function draw() {
    const {font,entries,event}=active;
    const cue=palette?.cues[event.id]?.[index];
    mode=currentMode(event.id);
    paint(caption,font,plainText(entries[index].text),{cue,mode,
      maxW:Math.min(innerWidth*.85,670),scale:innerHeight<500 || innerWidth<600 ? .75:1});
    caption.hidden=false;
    width=innerWidth;
    anchor(caption,event,index,projectSpeaker);
  }
  function stop() {
    if (active && !caption.hidden) stopVoice();
    caption.hidden=true;
  }
  function step(state) {
    const next=!state.ko && talks.find(({event})=>atSwitch(event,state));
    if (next!==active) {
      stop();
      active=next;
      if (!active) return;
      frame=0;
      index=0;
      narrate(active.event.id);
      draw();
      return;
    }
    if (!active || caption.hidden) return;
    const {event}=active;
    // The game clock works even before the first audio gesture, when
    // muted or if the bank lacks a cue (D3_1_4). Catch up to live speech.
    const audio=audioStatus();
    frame++;
    if (audio.playing && audio.voiceId===event.id && Number.isFinite(audio.voice))
      frame=Math.max(frame,Math.floor(audio.voice*60));
    if (frame>=event.switch.frames) {
      stop(); // stay latched until the player leaves this switch
      return;
    }
    const before=index;
    while (event.lines[index+1]?.frame<=frame) index++;
    if (before!==index || width!==innerWidth || mode!==currentMode(event.id) ||
        (palette && caption.dataset.message==="0")) draw();
    else anchor(caption,event,index,projectSpeaker);
  }
  return {step,stop,
    dispose() {stop();caption.remove();},
    snapshot() {
      if (caption.hidden) return null;
      const {event,entries}=active;
      return {id:event.id,table:event.table,count:entries.length,index,frame,text:entries[index].text};
    }};
}
