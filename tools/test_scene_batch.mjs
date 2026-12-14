// node --test tools/test_scene_batch.mjs · synthetic rows only; no BYOG assets.
import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "../src/vendor/three.module.js";
import {loadScene} from "../src/js/scene-loader.js";
import {createAtmosphere} from "../src/js/atmosphere.js";
import {loadSealSkin, clearSealSkin} from "../src/js/skin.js";

const square = [[0,0],[2,0],[2,2],[0,2]];
const quad = {dst:square, uv:square, tex:0, blend:0, color:"#ffffff80"};
const layer = n => ({name:"room_"+n, quads:[structuredClone(quad)]});
function animated(n, tex = 0, blend = 0) {
  const shape = [[0,0],[2,0],[3,2],[0,2]];
  return {...layer(n), anim:{
    keys:[[[square,square,tex,blend,"#ffccaa80"]], [[shape,square,tex,blend,"#ffffff70"]]],
    trans:[[0,0,0,1,1],[3,5,.2,1,.7]], place:{sx:1,sy:1,x:n,y:0},
    times:[[0,0,2],[1,1,3]], fog:["#ffffffff","#ff00aa88"], interp:[[0],[2]],
  }};
}
const motion = {groups:[[0,.8,.8,0],[30,.2,1,50]], wrap:[false,true], actorAt:10,
  mirrors:{2:[true,false,0,0]}, tints:{3:["ffffffff","aaff9988"]}};
let data;
globalThis.fetch = async path => ({
  ok:true, async json() {
    if (path.includes("/scene.json")) return structuredClone(data);
    if (path.includes("stage_motion")) return {scenes:{room:motion}};
    return {scenes:{}};
  }
});
THREE.TextureLoader.prototype.loadAsync = async file => {
  const texture = new THREE.Texture({width:2,height:2});
  texture.name = file;
  return texture;
};
async function build(rows, flags = "") {
  globalThis.location = {search:flags};
  data = {stage:{rect:[0]},id:"room",layers:rows,textures:[{file:"a"},{file:"b"}]};
  const s = await loadScene("room", "");
  s.update(0);
  s.root.updateMatrixWorld(true);
  return s;
}
function visible(s) {
  const meshes = [];
  s.root.traverseVisible(o => { if (o.isMesh) meshes.push(o); });
  return meshes.sort((a,b)=>a.renderOrder-b.renderOrder);
}
test("static and animated runs stop before an actorAt boundary", async () => {
  for (const fn of [layer, animated]) {
    const s = await build([fn(1),fn(2),fn(10),fn(11)], "?quads=1&animbatch=1");
    const list = visible(s);
    assert.equal(list.length, 2);
    assert.ok(list[0].renderOrder < 0 && list[1].renderOrder >= 100000);
    s.dispose();
  }
});
test("adjacent visible runs only; A/A/B/A/additive; warped grids, colours & clocks survive reset", async () => {
  const rows = [animated(1),animated(2),animated(3,1),animated(4),animated(5,0,1)];
  // At key 1 the B run becomes A, and an inactive layer leaves no gap.
  rows[2].anim.keys[1][0][2] = 0;
  const legacy = await build(rows), s = await build(rows, "?animbatch=1");
  assert.equal(visible(legacy).length,5);
  const batch = visible(s)[0];
  assert.equal(visible(s).length, 1);
  assert.deepEqual(batch.geometry.groups.map(g=>g.count), [12,6,6,6]);
  assert.deepEqual(batch.geometry.groups.map(g=>batch.material[g.materialIndex].map.name.slice(-1)), ["a","b","a","a"]);
  assert.equal(batch.material.at(-1).blending, THREE.AdditiveBlending);
  for (const dt of [2/60, .5/60, .5/60]) {
    for (const room of [legacy,s]) { room.update(5,dt); room.root.updateMatrixWorld(); }
    const plain = visible(legacy);
    assert.deepEqual(batch.geometry.groups.map(g=>g.count), [4*384,384]);
    for (const attr of ["position","uv","stageFog","color"]) {
      const expected = plain.flatMap(m=>Array.from(m.geometry.attributes[attr].array));
      assert.deepEqual(Array.from(batch.geometry.attributes[attr].array.slice(0,expected.length)),expected);
    }
    const camera = new THREE.OrthographicCamera(-10,10,10,-10);
    camera.position.x=2.5; camera.updateMatrixWorld();
    batch.onBeforeRender({},null,camera);
    const shader = {uniforms:{},vertexShader:"#include <project_vertex>",fragmentShader:""};
    batch.material[0].onBeforeCompile(shader);
    assert.match(shader.vertexShader,/stageModelView\[int\(stagePose\)\]/);
    assert.deepEqual(shader.uniforms.stageModelView.value.slice(0,5).map(m=>m.elements),
      plain.map(m=>new THREE.Matrix4().multiplyMatrices(camera.matrixWorldInverse,m.matrixWorld).elements));
  }
  s.animReset(); s.root.updateMatrixWorld();
  assert.deepEqual(batch.geometry.groups.map(g=>g.count), [12,6,6,6]);
  s.layers[2].group.visible=false;
  s.root.updateMatrixWorld();
  assert.deepEqual(batch.geometry.groups.map(g=>g.count), [18,6]);
  let releases=0;
  batch.geometry.addEventListener("dispose",()=>releases++);
  for (const m of batch.material) m.addEventListener("dispose",()=>releases++);
  s.dispose(); s.dispose(); legacy.dispose();
  assert.equal(releases,1+batch.material.length);
});
test("fallback: static barriers, period clones, and incompatible singletons keep native meshes", async () => {
  const s = await build([animated(1),layer(2),animated(3),animated(30),animated(31)],"?animbatch=1");
  assert.ok(visible(s).length>=5 && visible(s).every(m=>!Array.isArray(m.material)));
  s.dispose();
});
test("eco releases last room, and static grouping preserves haze bands", async () => {
  const room = [layer(1),layer(2),layer(3),layer(30)];
  const plain = await build(room), batch = await build(room,"?quads=1");
  const a = createAtmosphere(new THREE.Scene(),new THREE.OrthographicCamera());
  const expected = a.update({layers:plain.layers}).bands;
  assert.deepEqual(a.update({layers:batch.layers}).bands,expected);
  a.setQuality("eco");
  assert.equal(a.haze().strength,0);
  assert.deepEqual(a.info().bands,{far:.6,mid:.6,near:.6});
  a.dispose(); plain.dispose(); batch.dispose();
});
test("room texture array releases every associated material exactly once", async () => {
  globalThis.document = {createElement:()=>({getContext:()=>({clearRect(){},drawImage(){},
    getImageData:()=>({data:new Uint8Array(16)})})})};
  const other = layer(3); other.quads[0].blend = 1;
  const s = await build([layer(1),layer(2),other],"?quads=1&array=1");
  const meshes = visible(s);
  assert.equal(meshes.length,2);
  const array = meshes[0].material.map;
  assert.ok(array.isDataArrayTexture);
  let releases = 0;
  for (const obj of [array, ...meshes.map(m=>m.material)]) obj.addEventListener("dispose",()=>releases++);
  s.dispose(); s.dispose();
  assert.equal(releases,3);
});
test("skin version, partial failures, concurrent loads and clearing retire only owned Blob URLs", async t => {
  const live = new Set();
  let made=0, fail=-1;
  globalThis.Image = class { set src(v){queueMicrotask(()=>this.onload());} };
  globalThis.ImageData = class {};
  globalThis.document = {createElement:()=>({getContext:()=>({drawImage(){},putImageData(){},
    getImageData:()=>({data:new Uint8Array(4)})}),toBlob(cb){cb(made===fail?null:{});}})};
  t.mock.method(URL, "createObjectURL", ()=>{ const id = "blob:" + ++made; live.add(id); return id; });
  t.mock.method(URL, "revokeObjectURL", id=>assert.ok(live.delete(id)));
  t.mock.method(console,"warn",()=>{});
  const first = await loadSealSkin("a");
  assert.equal(first,await loadSealSkin("a"));
  assert.equal(live.size,10);
  const second = await loadSealSkin("b");
  assert.ok(second && !live.has(first.ring) && live.size===10);
  fail=made+3;
  assert.equal(await loadSealSkin("bad"),null);
  assert.equal(live.size,10); // Previous successful skin remains until replacement.
  fail=-1;
  const [stale,active] = await Promise.all([loadSealSkin("old"), loadSealSkin("new")]);
  assert.equal(stale,null);
  assert.ok(active && live.size===10);
  const pending = loadSealSkin("next");
  clearSealSkin();
  assert.equal(await pending,null);
  assert.equal(live.size,0);
});

test("A/B fails closed on missing probes, identical path, clock/camera drift, pixels and >=60 calls", async () => {
  const {validatePair}=await import("./accept_scene_batch.mjs");
  const probe={legacy:8,staticEnabled:false,animatedEnabled:false,staticRuns:0,staticDraws:0,
    animatedRuns:0,animatedDraws:0,camera:[0,1,1,-1,1,1,-1]};
  const plain={probe,scene:"room",quality:"storybook",calls:83,clock:20,foes:10,anim:{layers:3,idx:[1]},passes:5};
  const batch={...plain,calls:59,probe:{...probe,legacy:0,staticEnabled:true,animatedEnabled:true,
    staticRuns:4,staticDraws:2,animatedRuns:4,animatedDraws:1}};
  const pixels={same:true,diff:0,max:0,pixels:100};
  const check=(b=batch,p=pixels)=>validatePair(plain,b,p,true);
  assert.doesNotThrow(()=>check());
  for (const bad of [plain,{...batch,probe:null},{...batch,calls:60},{...batch,anim:null},
    {...batch,clock:21},{...batch,probe:{...batch.probe,camera:[1,1,1,-1,1,1,-1]}},
    {...batch,probe:{...batch.probe,animatedDraws:0}},{...batch,probe:{...batch.probe,staticDraws:0}}])
    assert.throws(()=>check(bad));
  for (const bad of [null,{...pixels,same:false},{...pixels,diff:1},{...pixels,pixels:0}])
    assert.throws(()=>check(batch,bad));
});
test("memory gate rejects missing draws, different camera, and one retained resource per cycle", async () => {
  const {validateReturns}=await import("./check_scene_memory.mjs");
  const a={step:0,scene:"A",camera:[0,1,1,-1,1,1,-1],frame:1,calls:10,textures:10,geometries:70,
    gpuTextures:11,buffers:30,programs:3,canvases:5,canvasPixels:30,blobUrls:2,blobBytes:100,heap:200};
  const samples=[a,{...a,step:1,scene:"B",frame:2,textures:300},{...a,frame:3}];
  assert.doesNotThrow(()=>validateReturns(samples));
  const bad=delta=>validateReturns([...samples.slice(0,2),{...samples[2],...delta}]);
  for (const key of ["textures","geometries","gpuTextures","buffers","programs","canvases",
    "canvasPixels","blobUrls","blobBytes"]) assert.throws(()=>bad({[key]:a[key]+1}),new RegExp(key));
  for (const delta of [{camera:[2,1,1,-1,1,1,-1]},{frame:1},{calls:0},{scene:"C"},{canvases:undefined}])
    assert.throws(()=>bad(delta));
  assert.throws(()=>validateReturns([a]));
});
