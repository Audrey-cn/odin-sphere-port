#!/usr/bin/env node
// Compare two OSB channel orders and the historical blend-1 alpha at identical
// poses using the actual scene loader. Output goes only to a local temp folder.
import assert from "node:assert/strict";
import {mkdirSync,readFileSync,writeFileSync,appendFileSync} from "node:fs";
import {openGame} from "./playtest_browser.mjs";

const root=new URL("../",import.meta.url);
const read=path=>readFileSync(new URL(path,root),"utf8");
const stages=JSON.parse(read("data/web/scenes/stage_motion.json")).scenes;
const out=process.env.ODIN_OUTPUT || "/tmp/odin-stage-colors";
const args=process.argv.slice(2), ids=args.filter(a=>!a.startsWith("--"));
const list=ids.length?ids:Object.keys(stages).sort();
for(const id of list) assert.ok(Object.hasOwn(stages,id),id);
mkdirSync(out,{recursive:true});
const log=out+"/colors.jsonl";
if (args.includes("--report")) {
  report();
  process.exit(0);
}
// PCSG00524. Color/Fog share the serializer. Text fields are R,G,B,A,
// the binary reader explicitly swaps byte zero and two after the copy.
const image=readFileSync(new URL("data/dump/vpk/eboot.bin",root));
for(const [offset,bytes] of [
  [0x657bf4,Buffer.from("Color\0\0\0Fog\0")],
  [0x6586fc,Buffer.from("%sR\0%sG\0%sB\0%sA\0")],
  [0x3903f6,Buffer.from("47f6f43115f11802201cc8f265110bf06df947f6fc3115f11c02201cc8f265110bf064f9","hex")],
  [0x38bb2a,Buffer.from("13f8010b01390ef8010bf9d1","hex")],
  [0x39b840,Buffer.from("f068211c0422f0f75ff92078a1782170a070","hex")],
]) assert.ok(image.subarray(0x10e0+offset,0x10e0+offset+bytes.length).equals(bytes),offset.toString(16));
if(args.includes("--native")) {
  console.log("OK: OSB Color and Fog binary channel order");
  process.exit(0);
}
writeFileSync(log,"");

function report() {
  const rows=readFileSync(log,"utf8").trim().split("\n").map(v=>JSON.parse(v));
  const vals=rows.flatMap(r=>r.samples.map(p=>({...p,id:r.id})));
  const mean=f=>+(vals.reduce((s,r)=>s+f(r),0)/vals.length).toFixed(5);
  const count=f=>rows.filter(f).length;
  assert.equal(new Set(rows.map(r=>r.id)).size,rows.length);
  assert.equal(vals.length,3*rows.length);
  for (const r of rows) {
    for (const p of r.samples) {
      assert.ok(Number.isFinite(p.old.light) && Number.isFinite(p.now.light),r.id);
      if (!r.channels.any && !r.additive) assert.equal(p.diff,0,r.id+" unexpected difference");
    }
  }
  console.log(rows.length,"scenes,",vals.length,"paired samples");
  for (const key of [...Object.keys(rows[0].channels),"additive","front"]) {
    const n=r=>r.channels[key]??r[key];
    console.log(key,rows.reduce((s,r)=>s+n(r),0),"in",count(n),"scenes");
  }
  console.log("either",count(r=>r.additive||r.channels.any),
    "changed",count(r=>r.samples.some(p=>p.diff>0)));
  for (const key of Object.keys(vals[0].old)) {
    const versions=["old","addOnly","swapOnly","now"].filter(v=>vals[0][v]);
    console.log(key,Object.fromEntries(versions.map(v=>[v,mean(p=>p[v][key])])));
  }
  const loss=p=>p.old.actor>100 ? 1-p.now.actor/p.old.actor : 0;
  for (const [name,f] of Object.entries({white:p=>p.now.white,whiter:p=>p.now.white-p.old.white,
    bright:p=>p.now.bright,clipped:p=>p.now.clipped-p.old.clipped,
    lighter:p=>p.now.light-p.old.light,darker:p=>p.old.light-p.now.light,loss})) {
    const ordered=vals.slice().sort((a,b)=>f(b)-f(a));
    console.log(name,ordered.slice(0,4).map(p=>[p.id,p.t,+f(p).toFixed(5)]));
  }
  console.log("actor baseline <=100",vals.filter(p=>p.old.actor<=100).length,
    "actor loss >20%",vals.filter(p=>loss(p)>.2).length,
    "near-white >10%",vals.filter(p=>p.now.white>.1).length);
}

// Import a private instance with extra exports. The material cache is
// shared by the A/B pair, so toggle opacity only around the reference draw.
async function init(src,width) {
  const three=new URL("./vendor/three.module.js",location.href).href;
  const code=src.replace("../vendor/three.module.js",three)+"\nexport {readRoom,assemble,matCache,stageColor};";
  const url=URL.createObjectURL(new Blob([code],{type:"text/javascript"}));
  const {readRoom,assemble,matCache,stageColor}=await import(url);
  URL.revokeObjectURL(url);
  if (stageColor("6aa3d547").map(v=>Math.round(255*v)).join()!=="213,163,106,71")
    throw Error("OSB channel mismatch");
  const T=await import(three);
  const {terrain}=await import("./js/campaign.js");
  const {AnimPlayer}=await import("./js/anim-player.js");
  const path="../../data/web/heroes/gwen/";
  const data=await (await fetch(path+"gwen.json")).json();
  const tex=await Promise.all(data.textures.map(async t=>{
    const texture=await new T.TextureLoader().loadAsync(path+t.file);
    texture.flipY=false;
    texture.colorSpace=T.SRGBColorSpace;
    return texture;
  }));
  const hero=new AnimPlayer(data,tex,100);
  hero.play("IDLE",{frame:5});
  const w=width,h=Math.round(w*.56),n=w*h;
  const camera=new T.OrthographicCamera(-400,400,224,-224,-200,200);
  const renderer=new T.WebGLRenderer({antialias:false});
  renderer.setSize(w,h,false);
  const stage=new T.Scene();
  stage.add(hero.group);
  const canvas=document.createElement("canvas");
  canvas.width=w;canvas.height=h;
  const ctx=canvas.getContext("2d",{willReadFrequently:true});
  function pixels(actor) {
    hero.group.visible=actor;
    renderer.render(stage,camera);
    ctx.drawImage(renderer.domElement,0,0);
    return ctx.getImageData(0,0,w,h).data;
  }
  function measure(bg,full) {
    let white=0,clipped=0,black=0,bright=0,actor=0,light=0,run=0,maxRun=0;
    for(let i=0;i<bg.length;i+=4) {
      const r=bg[i],g=bg[i+1],b=bg[i+2];
      light+=.2126*r+.7152*g+.0722*b;
      if(i%(w*4)===0)run=0;
      if(Math.min(r,g,b)>=250) {white++;maxRun=Math.max(maxRun,++run);}
      else run=0;
      if(Math.min(r,g,b)>215)bright++;
      if(Math.max(r,g,b)===255)clipped++;
      if(Math.max(r,g,b)<6)black++;
      if(Math.abs(r-full[i])+Math.abs(g-full[i+1])+Math.abs(b-full[i+2])>24)actor++;
    }
    return {white:white/n,bright:bright/n,clipped:clipped/n,black:black/n,light:light/n,actor,maxRun};
  }
  const reverse=hex=>hex.slice(4,6)+hex.slice(2,4)+hex.slice(0,2)+hex.slice(6);
  let pending;
  window.compareRoom=async (id,next,save,split)=>{
    const dir="k9_"+id;
    const room=await (pending||readRoom(dir,""));
    pending=next?readRoom("k9_"+next,""):null;
    const {motion,framing}=room;
    if(!motion || !framing)throw Error(id+" missing metadata");
    const tints=Object.entries(motion.tints||{});
    const original=assemble(dir,{...room,slots:[],data:structuredClone(room.data),
      tracks:structuredClone(room.tracks),extra:structuredClone({[id]:room.extra[id]}),
      motion:{...motion,tints:Object.fromEntries(tints.map(([i,t])=>[i,t.map(reverse)]))}});
    const actual=assemble(dir,room);
    try {
      const mats=new Set(room.textures.flatMap(t=>{
        const m=matCache.get(t);
        return [m?.[1],m?.[9]];
      }).filter(Boolean));
      for (const m of mats) if (m.opacity!==1 || m.blending!==T.AdditiveBlending)
        throw Error("expected blend 1 with full alpha");
      let additive=0,front=0;
      actual.root.traverse(o=>{
        if(mats.has(o.material)) {additive++;if(o.renderOrder>=100000)front++;}
      });
      const changes=([,pair],i)=>pair[i].slice(6)!=="00" && pair[i]!==reverse(pair[i]);
      const channels={};
      for (const [name,i] of [["mul",0],["fog",1],["any",-1]]) {
        const rows=tints.filter(t=>i<0?(changes(t,0)||changes(t,1)):changes(t,i));
        channels[name]=rows.length;
        channels[name+"Front"]=rows.filter(([j])=>+j>=motion.actorAt).length;
      }
      const [left,bottom,right,top]=framing.limit??framing.bounds;
      const inset=framing.limitInset??framing.inset??(framing.loop?0:16);
      const z=framing.factor??1,hw=400/z,hh=224/z;
      camera.left=-hw;camera.right=hw;camera.top=hh;camera.bottom=-hh;camera.updateProjectionMatrix();
      const map=terrain(motion,{x1:left,x2:right});
      const samples=[];
      const clamp=(v,a,b)=>b<a?(a+b)/2:Math.max(a,Math.min(b,v));
      const draw=(obj,alpha,cx,cy,dt)=>{
        for (const m of mats)m.opacity=alpha;
        obj.update(cx,dt,cy,hw*2);
        stage.add(obj.root);
        const bg=pixels(false), full=pixels(true);
        stage.remove(obj.root);
        return {bg,metrics:measure(bg,full),png:save?canvas.toDataURL().split(",")[1]:null};
      };
      let prev=0;
      for(const [u,t] of [[.13,5],[.5,80],[.87,170]]){
        const x=left+u*(right-left),y=map.ground(x);
        const cx=clamp(x,left+hw+inset,right-hw-inset),cy=clamp(y+150,bottom+hh,top-hh);
        camera.position.set(cx,cy,0);
        hero.group.position.set(x,y-3,0);
        const a=draw(original,.25,cx,cy,(t-prev)/60);
        const components=split ? {addOnly:draw(original,1,cx,cy,0).metrics,
          swapOnly:draw(actual,.25,cx,cy,(t-prev)/60).metrics} : {};
        const b=draw(actual,1,cx,cy,split?0:(t-prev)/60);
        let diff=0;
        for(let i=0;i<a.bg.length;i+=4)if(Math.abs(a.bg[i]-b.bg[i])+Math.abs(a.bg[i+1]-b.bg[i+1])+Math.abs(a.bg[i+2]-b.bg[i+2])>24)diff++;
        samples.push({x,y,cx,cy,z,t,diff:diff/n,old:a.metrics,now:b.metrics,...components,
          ...(save?{png:[a.png,b.png]}:{})});
        prev=t;
      }
      return {id,additive,front,channels,samples};
    } finally {original.dispose();actual.dispose();}
  };
}

const browser=await openGame({freezeAtStart:true});
try {
  await browser.resize(960,544);
  await browser.go("?campaign=gwen");
  const src=read("src/js/scene-loader.js");
  const save=args.includes("--save"),split=args.includes("--split");
  await browser.ev("("+init+")("+JSON.stringify(src)+","+(save?960:320)+")");
  for(const [i,id] of list.entries()){
    const row=await browser.ev("compareRoom(..."+JSON.stringify([id,list[i+1]??null,save,split])+")");
    for(const p of row.samples) if(p.png){
      for(const [j,data] of p.png.entries())
        writeFileSync(out+"/"+id+"-"+p.t+"-"+(j?"now":"old")+".png",Buffer.from(data,"base64"));
      delete p.png;
    }
    appendFileSync(log,JSON.stringify(row)+"\n");
    if(i%25===0||list.length<20)console.log(i+1,id,row.samples.map(p=>[p.now.white,p.now.light,p.now.actor].map(v=>v.toFixed(3))));
  }
  assert.deepEqual(browser.errors,[]);
} finally {await browser.close();}
console.log("Wrote",list.length,"paired stage samples to",log);
report();
