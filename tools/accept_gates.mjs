#!/usr/bin/env node
// The key selection and write failure cases need precise stocks. Inject only
// those stocks in a disposable storage context. Movement and unlocking are live.
import assert from "node:assert/strict";
import {openGame} from "./playtest_browser.mjs";
import {activateDoor} from "./playtest_door.mjs";
const b=await openGame({freezeAtStart:true}),{ev,send,wait,resize,go,shot}=b;
const bag=()=>ev("__test.inventory()");
const route=()=>ev("__test.route()");
const input=(code,down)=>send("Input.dispatchKeyEvent",{type:down?"keyDown":"keyUp",code,key:code});
const tap=async code=>{await input(code,true);await input(code,false);};
const interact=async()=>{
  await input("ArrowUp",true);await tap("KeyF");await input("ArrowUp",false);
};
const use=()=>ev("document.querySelector('#itemRing .ring-use').click()");
const info=()=>ev("document.querySelector('#itemRing .ring-info')?.textContent");
try {
  await resize(960,540);
  for(const [hero,n,count,flag] of [["mercedes",126,2,139],["oswald",167,4,209]]) {
    const root="?campaign="+hero+"&reading=1";
    const at=async()=>{
      await activateDoor(b,"PORTAL02",{approachOnly:true});
      assert((await route()).actions.find(a=>a.id==="PORTAL02").lock);
    };
    const stock=async(amount,legacy=false)=>{
      await ev(`{const k="odin.room.1.${hero}",s=JSON.parse(localStorage.getItem(k));
        s.inventory.carried[631]=${amount};s.inventory.keyRing[s.chapter]=1;
        if(${legacy}){delete s.inventory.gates;s.visited.push(${hero==="oswald"?172:132});}
        localStorage.setItem(k,JSON.stringify(s))}`);
      await go(root+"&resume=1");
    };
    await go(root+"&node="+n);
    await stock(count-1);
    await at();await tap("KeyF");assert(!await info());
    await interact();await wait('document.querySelector("#itemRing[data-ring=ready]")');
    await tap("KeyF");assert.match(await info(),/不足/);
    await tap("ArrowRight");await tap("KeyF");assert.match(await info(),/不符/);
    await tap("KeyK");
    assert.equal((await bag()).carried[631],count-1);
    await stock(count);
    await at();await interact();
    await wait('document.querySelector("#itemRing[data-ring=ready]")');
    await shot("key-ring-"+hero);
    await ev(`window.originalSet=Storage.prototype.setItem;
      Storage.prototype.setItem=function(k,v){
        if (k==="odin.room.1.${hero}") throw new DOMException("quota","QuotaExceededError");
        return originalSet.call(this,k,v)
      }`);
    await use();
    await ev("Storage.prototype.setItem=originalSet");
    assert.match(await info(),/存檔失敗/);
    assert.equal((await bag()).carried[631],count);
    assert(!(await bag()).gates[flag]);
    await use();
    assert.equal(await info(),undefined);
    assert((await bag()).gates[flag]);
    assert(!(await bag()).carried[631]);
    await go(root+"&resume=1");
    assert.equal((await route()).step,n);
    assert(!(await route()).actions.find(a=>a.id==="PORTAL02").lock);
    assert((await bag()).gates[flag]);
    assert(!(await bag()).carried[631]);
    await stock(1,true);
    assert((await bag()).gates[flag],"legacy visit did not restore gate");
    assert.equal((await bag()).carried[631],1);
    console.log("PASS",hero,flag,"insufficient, wrong key, cancel, quota rollback, spend",count,"reload and migrate");
  }
  assert.deepEqual(b.errors,[]);
} finally {await b.close();}
