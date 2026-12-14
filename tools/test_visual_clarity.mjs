// node --test tools/test_visual_clarity.mjs · synthetic OSB rows, no BYOG files.
import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "../src/vendor/three.module.js";
import {createPostFX} from "../src/js/postfx.js";
import {createAtmosphere} from "../src/js/atmosphere.js";
import {getPreset} from "../src/js/quality.js";
import {loadScene, setTextureQuality} from "../src/js/scene-loader.js";

const camera = () => new THREE.OrthographicCamera(-80,80,45,-45);
function fakeRenderer() {
  return {
    isWebGLRenderer:true, capabilities:{isWebGL2:true,getMaxAnisotropy:()=>6},
    outputColorSpace:THREE.SRGBColorSpace, getDrawingBufferSize(v){v.set(160,90);},
    setRenderTarget(){}, render(){this.draws++;}, draws:0,
  };
}

test("ordered smoothstep bounds in the actual light, particle and fullscreen shaders", () => {
  const scene=new THREE.Scene(), a=createAtmosphere(scene,camera()), p=createPostFX(fakeRenderer());
  const materials=[...scene.children.map(m=>m.material),...Object.values(p.materials)];
  let checked=0;
  for (const m of materials) {
    for (const [,lo,hi] of m.fragmentShader.matchAll(/smoothstep\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,/g)) {
      assert.ok(+lo < +hi, "unordered smoothstep " + lo + ", " + hi);
      checked++;
    }
  }
  assert.ok(checked>=6);
  p.dispose(); a.dispose();
});

test("production presets: direct eco, protected five taps, stable dark grain and explicit bypass", () => {
  const r=fakeRenderer(), p=createPostFX(r);
  for (const [name, amount] of [["balanced",.4],["storybook",.5],["eco",0]]) {
    p.setQuality(getPreset(name)); r.draws=0; p.render(new THREE.Scene(),camera());
    assert.equal(p.materials.composite.uniforms.uRcas.value,amount);
    assert.equal(r.draws,amount ? 5 : 1);
    if (!amount) assert.equal(p.targets.main,null);
  }
  const frag=p.materials.composite.fragmentShader;
  assert.doesNotMatch(frag,/uHaze|uTime/);
  assert.match(frag,/gl_FragCoord\.xy/);
  assert.match(frag,/inkGuard/);
  assert.match(frag,/clamp\(sharp, mn, mx\)/);
  assert.equal((frag.slice(frag.indexOf("if (uRcas"),frag.indexOf("color = sharpen")).match(/texture2D\(tScene/g)||[]).length,5);
  p.setQuality({...getPreset("balanced"),rcasStrength:0});
  assert.equal(p.materials.composite.uniforms.uRcas.value,0);
  p.dispose();
});

const rect=(x,y,w,h)=>[[x,y],[x+w,y],[x+w,y+h],[x,y+h]];
const face=rect(0,0,32,32), slope=[[0,0],[32,2],[45,26],[3,22]], cell=rect(4,6,32,32);
function row(id,tex,dst=face,uv=cell,blend=0,animate=false) {
  const layer={name:"art_"+id,quads:[{dst,uv,tex,blend,color:"#ffffffff"}]};
  if (animate) layer.anim={keys:[[[dst,uv,tex,blend,"#ffffffff"]]],times:[[0,0,2]],
    trans:[[0,0,0,1,1]],place:{sx:1,sy:1,x:id,y:0}};
  return layer;
}
async function load(t,rows,flags="") {
  const motion={groups:[[0,0,0,0],[3,.45,.45,0],[6,.95,1,0],[10,0,0,0]],wrap:[],actorAt:10};
  globalThis.location={search:flags};
  t.after(()=>{delete globalThis.location;});
  t.mock.method(globalThis,"fetch",async path=>({ok:true,async json(){
    if (path.includes("/scene.json")) return structuredClone({
      stage:{rect:[0]},id:"light",layers:rows,textures:[{file:"a"},{file:"b"}],
    });
    if (path.includes("stage_motion")) return {scenes:{light:motion}};
    return {scenes:{}};
  }}));
  t.mock.method(THREE.TextureLoader.prototype,"loadAsync",async()=>new THREE.Texture({width:64,height:64}));
  const s=await loadScene("light","");
  s.update(0); s.root.updateMatrixWorld(true);
  t.after(()=>s.dispose());
  return s;
}
function meshes(room) {
  const result=[];
  room.root.traverseVisible(o=>{if (o.isMesh) result.push(o);});
  return result.sort((a,b)=>a.renderOrder-b.renderOrder);
}

test("oblique AF follows 2/4/8 and actual GPU limits, while front-facing atlas cells stay isolated",async t=>{
  setTextureQuality("balanced",fakeRenderer());
  const s=await load(t,[row(1,0,slope),row(2,1),row(3,1,rect(0,0,200,240),rect(6,8,18,18),6)]);
  const [plane,front,tiny]=meshes(s), angled=plane.material.map, sheet=front.material.map;
  for (const [tier,max,value] of [["eco",16,2],["balanced",16,4],["storybook",16,8],["storybook",fakeRenderer(),6],["storybook",0,1]]) {
    assert.equal(setTextureQuality(tier,max),value);
    await Promise.resolve();
    assert.equal(angled.anisotropy,value);
    assert.equal(angled.minFilter,THREE.LinearMipmapLinearFilter);
    assert.equal(sheet.anisotropy,1);
    assert.equal(sheet.minFilter,THREE.LinearFilter);
    assert.equal(sheet.generateMipmaps,false);
  }
  assert.deepEqual(Array.from(front.geometry.attributes.uv.array,v=>v*64),
    [4.5,6.5,35.5,6.5,4.5,37.5,35.5,37.5]);
  assert.deepEqual(Array.from(tiny.geometry.attributes.uv.array,v=>v*64),
    [7.5,9.5,22.5,9.5,7.5,24.5,22.5,24.5]);
  assert.deepEqual(s.data.layers[1].quads[0].uv,cell,"do not shrink authored UVs repeatedly");
});

for (const flags of ["","?quads=1&animbatch=1"]) {
  test("sky, middle, ground and post-actor foreground have real stage depth "+(flags||"legacy"),async t=>{
    const s=await load(t,[row(1,0),row(3,0,face,cell,0,true),row(6,0,face,cell,0,true),row(10,0)],flags);
    const list=meshes(s);
    assert.deepEqual(list.flatMap(m=>Array.from(m.geometry.attributes.stageBand.array)),[0,1,2,2].flatMap(n=>[n,n,n,n]));
    const a=createAtmosphere(new THREE.Scene(),camera()),r=fakeRenderer(),p=createPostFX(r);
    const input={layers:s.layers,family:"1_Valentine",hero:{x:0,y:0}};
    a.update(input); p.setHaze(a.haze());
    const weights=a.info().bands;
    assert.deepEqual(weights,{far:.8,mid:.8,near:1},"one far, one mid and two near authored layers");
    const shader={uniforms:{},vertexShader:THREE.ShaderLib.basic.vertexShader,fragmentShader:THREE.ShaderLib.basic.fragmentShader};
    list[0].material.onBeforeCompile(shader,r);
    const colors=shader.uniforms.stageAir.value;
    assert.ok(colors[3]>colors[7] && colors[7]>colors[11] && colors[11]>0);
    const original=Array.from(colors);
    input.hero.y=300; a.update(input); p.setHaze(a.haze());
    assert.deepEqual(Array.from(colors),original,"jumping should not recolour the scene");
    a.setEnabled(false); p.setHaze(a.haze());
    assert.equal(colors[3]+colors[7]+colors[11],0);
    a.setEnabled(true); a.update(input); p.setHaze(a.haze());
    assert.ok(colors[3]>0);
    p.setQuality(getPreset("eco"));
    assert.equal(colors[3]+colors[7]+colors[11],0);
    p.dispose(); a.dispose();
  });
}

test("eight bounded lights: category before strength before distance; drop offscreen/invalid rows",()=>{
  const scene=new THREE.Scene(), a=createAtmosphere(scene,camera());
  const sources=Array.from({length:30},(_,x)=>({kind:"phozon",x,y:1}));
  sources.push({kind:"shot",x:210,y:1},{kind:"skill",x:300,y:1},
    {kind:"skill",x:310,y:1,strength:.4},{kind:"skill",x:10000,y:1},{kind:"shot",x:NaN,y:1});
  const frame={viewW:800,viewH:450,cameraX:0,cameraY:0,sources};
  const info=a.update(frame), g=scene.children[0].geometry;
  assert.equal(info.lights,8);
  assert.equal(g.attributes.aCenter.count,8);
  assert.deepEqual(Array.from(g.attributes.aCenter.array).filter((_,i)=>!(i%2)),[310,300,210,0,1,2,3,4]);
  const energy=g.attributes.aStrength.array.reduce((sum,x)=>sum+x,0);
  assert.ok(energy>0 && energy<=.56*.7+1e-6);
  sources.length=0;
  a.update(frame);
  assert.equal(g.instanceCount,0);
  assert.equal(scene.children[0].visible,false);
  a.dispose();
});

test("warm light selection reuses buffers and frame stats; no candidate-array creation, slicing or sort",()=>{
  const scene=new THREE.Scene(), a=createAtmosphere(scene,camera());
  const input={hero:{x:1,y:0},family:"1_Valentine",viewW:800,viewH:450,cameraX:0,cameraY:0,sources:
    Array.from({length:48},(_,i)=>({kind:"skill",x:i,y:0}))};
  const attrs=scene.children[0].geometry.attributes;
  const center=attrs.aCenter.array, stats=a.update(input);
  const {sort,slice,map,push}=Array.prototype;
  let calls=0, reused=true;
  function forbid(){calls++;throw Error("created or sorted per-frame candidates");}
  try {
    Array.prototype.sort=Array.prototype.slice=Array.prototype.map=Array.prototype.push=forbid;
    for(let i=0;i<600;i++){
      input.cameraX=i%40;
      reused = a.update(input)===stats && attrs.aCenter.array===center && reused;
    }
  } finally {
    Object.assign(Array.prototype,{sort,slice,map,push});
  }
  assert.equal(calls,0);
  assert.ok(reused);
  assert.equal(center[0],39);
  a.dispose();
});

test("visual quality changes and family transitions never consume gameplay RNG",t=>{
  const a=createAtmosphere(new THREE.Scene(),camera());
  t.mock.method(Math,"random",()=>{throw Error("gameplay RNG consumed");});
  for (const name of ["balanced","storybook","eco","balanced"]) {
    a.setQuality(name);
    for (const family of ["1_Valentine","2_Elrit"]) {
      const result=a.update({family});
      assert.equal(result.haze,name==="eco"?0:3);
      assert.ok(result.drawCalls<=2);
    }
  }
  a.dispose();
});

test("array shaders resolve r160 map chunks as sampler2DArray without changing plain sheets",async t=>{
  globalThis.document={createElement:()=>({getContext:()=>({clearRect(){},drawImage(){},
    getImageData:()=>({data:new Uint8Array(64*64*4)})})})};
  t.after(()=>{delete globalThis.document;});
  setTextureQuality("storybook",6);
  const room=await load(t,[row(1,0,slope),row(3,1,face,cell,0,true)],"?quads=1&array=1");
  const [batched,plain]=meshes(room);
  assert.ok(batched.material.map.isDataArrayTexture);
  const compile = material=>{
    const shader={uniforms:{},vertexShader:THREE.ShaderLib.basic.vertexShader,fragmentShader:THREE.ShaderLib.basic.fragmentShader};
    material.onBeforeCompile(shader,fakeRenderer());
    return shader.fragmentShader
      .replace("#include <map_pars_fragment>",THREE.ShaderChunk.map_pars_fragment)
      .replace("#include <map_fragment>",THREE.ShaderChunk.map_fragment);
  };
  const array=compile(batched.material),base=compile(plain.material);
  assert.ok(array.includes("uniform highp sampler2DArray map;"));
  assert.ok(array.includes("texture( map, vec3( vMapUv, vTexLayer ) )"));
  assert.doesNotMatch(array,/uniform sampler2D map;/);
  assert.match(base,/uniform sampler2D map;/);
  assert.ok(base.includes("texture2D( map, vMapUv )"));
  assert.equal(batched.material.map.anisotropy,6);
  setTextureQuality("eco",16);
  assert.equal(batched.material.map.anisotropy,2);
  room.dispose(); setTextureQuality("storybook",8);
  assert.equal(batched.material.map.anisotropy,2,"released arrays must leave the quality pool");
});
