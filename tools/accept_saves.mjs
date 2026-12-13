#!/usr/bin/env node
import {openGame} from "./playtest_browser.mjs";
import assert from "node:assert/strict";
const b=await openGame({freezeAtStart:true});
const {ev,go,wait,send,shot,resize}=b;
const tap=async code=>{for (const type of ["keyDown","keyUp"]) await send("Input.dispatchKeyEvent",{type,code,key:code})};
const tick=n=>ev("__test.advance("+n+")");
const page=id=>wait('document.querySelector(".game-stage")?.dataset.page==="'+id+'"');
try {
  await resize(960,540);
  for (const test of ["tutorial","regular","clear"]) {
    const training=test==="tutorial";
    const key="odin."+(training?"tutorial":"room")+".1.gwen";
    const read=()=>ev('localStorage.getItem("'+key+'")');
    await go("?campaign=gwen&node=2"+(training?"&tutorial=1":"&mode=explore"));
    await ev(`{
      const key="${key}",save=JSON.parse(localStorage.getItem(key));
      save.inventory.carried={"382@1+2":2};save.complete=${test==="clear"};
      localStorage.removeItem("odin.${training?"room":"tutorial"}.1.gwen");
      localStorage.setItem(key,JSON.stringify(save));
    }`);
    const before=await read();
    await go("?menu=0&boot=0");await tap("Enter");await tap("Enter");await page("attic");
    await tick(300);
    await ev("document.getElementById('book-gwen').click()");
    await tick(232);await tap("ArrowUp");await tick(310);await page("ask");
    await tap("Enter");await tick(10);
    assert.match(await ev("document.querySelector('.question')?.textContent"),/覆蓋/);
    assert.equal(await ev("document.getElementById('answerNo').getAttribute('aria-current')"),"true");
    if (training) await shot("save-warning");
    await tap("Enter");await tick(160);
    assert.equal(await read(),before);
    assert(!await ev("document.querySelector('#theatre')?.dataset.id"));
    console.log("PASS cancel overwrite",test);
  }
  assert.deepEqual(b.errors,[]);
} finally {await b.close();}
