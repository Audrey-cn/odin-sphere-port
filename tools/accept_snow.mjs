#!/usr/bin/env node
// Compare the same two Winterhorn viewpoints with and without the OSB
// affine sidecar. The missing-file control is local to our disposable tab.
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";

const cases = [
  {hero:"velvet", node:109, scene:"Area52_b_19", x:606.375, y:463.7335,
    box:[680,40,175,220], probe:[747,160], fill:43, fillIndex:33, trunk:35},
  {hero:"oswald", node:103, scene:"Area52_b_08", x:535.125, y:1026.175,
    box:[610,435,250,105], probe:[652,515], fill:37, fillIndex:78, trunk:81},
];

async function inspect(c) {
  const T = await import("./vendor/three.module.js");
  const view = document.querySelector("canvas[data-engine]");
  const context = document.createElement("canvas").getContext("2d");
  context.canvas.width = 960;
  context.canvas.height = 540;
  const state = __test.advance(0);
  context.drawImage(view,0,0,960,540);
  const pixels = context.getImageData(...c.box).data;
  let black = 0;
  for (let i=0; i<pixels.length; i+=4)
    if (!(pixels[i] | pixels[i+1] | pixels[i+2]) && pixels[i+3]===255) black++;

  const root = __scene.getObjectByName("scene");
  const fill = root.getObjectByName("scene:RE_area02_a1_MID_RE_"+c.fill+"_"+c.fillIndex);
  const trunk = root.getObjectByName("scene:RE_Area52_b_00_BG_RE_13_"+c.trunk);
  const [px,py] = c.probe;
  const blackAtProbe=context.getImageData(px,py,1,1).data.slice(0,3).every(v=>!v);
  // Both source rooms fix the 800 × 448 camera at 0.7 (docs/103).
  const zoom=Math.min(960/800,540/448)*.7;
  const origin = new T.Vector3(state.camX+(px+.5-480)/zoom,state.camY-(py+.5-270)/zoom,800);
  const ray = new T.Raycaster(origin,new T.Vector3(0,0,-1));
  const hits = group => {
    const meshes = [];
    group.traverseVisible(o=>{if(o.isMesh) meshes.push(o);});
    return ray.intersectObjects(meshes,false);
  };
  const backing = hits(fill).find(h=>!h.object.material.map);
  let covered = false;
  for (const hit of hits(trunk)) {
    const image = hit.object.material.map?.image;
    if (!image || !backing || hit.object.renderOrder<=backing.object.renderOrder) continue;
    context.clearRect(0,0,1,1);
    context.drawImage(image,-Math.floor(hit.uv.x*image.width),-Math.floor(hit.uv.y*image.height));
    if (context.getImageData(0,0,1,1).data[3]===255) covered = true;
  }
  return {black,blackAtProbe,covered,backing:!!backing,cam:[state.camX,state.camY],
          skew:fill.children[0].matrix.elements[1]};
}

const b = await openGame({freezeAtStart:true});
try {
  await b.resize(960,540);
  for (const c of cases) {
    let before;
    for (const control of [true,false]) {
      const label = control ? "before" : "after";
      await b.send("Network.setBlockedURLs",{urls:control?["*/scenes/stage_affine.json*"]:[]});
      await b.go("?campaign="+c.hero+"&mode=explore&node="+c.node);
      assert.equal(await b.ev("__test.route().scene"),c.scene);
      await b.ev(`__test.place(${c.x},${c.y}); __test.advance(130)`);
      const result = await b.ev(`(${inspect})(${JSON.stringify(c)})`);
      console.log(c.hero,label,result);
      assert(result.backing,"solid backing removed");
      assert.equal(result.blackAtProbe,control,"probe must hit the exposed and corrected wedge");
      assert.equal(result.covered,!control);
      if (control) {
        assert(result.black>300,"control did not reproduce the wedge");
        before=result.cam;
      } else {
        assert.deepEqual(result.cam,before);
        assert.equal(result.black,0,"exposed black backing");
        if (c.hero==="velvet") assert(Math.abs(result.skew+.2)<.00001,"animated skew missing");
      }
      for (const type of ["keyDown","keyUp"])
        await b.send("Input.dispatchKeyEvent",{type,code:"KeyF",key:"f"});
      await b.wait("__test.story()");
      const apart=await b.ev("__test.advance(60)");
      assert(Math.abs(apart.x-c.x)>95,"player still overlapping merchant");
      await b.shot(c.hero+"-dialogue-"+label);
    }
  }
  assert.deepEqual(b.errors,[]);
} finally {
  await b.close();
}
