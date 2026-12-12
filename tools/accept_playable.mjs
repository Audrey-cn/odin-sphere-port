#!/usr/bin/env node
/*
 * 可玩性验收（确定性逐帧，不依赖真实时钟）
 *
 * 前置：
 *   1) 仓库根目录起服务：python3 -m http.server 8765
 *   2) 起一个可调试浏览器（SwiftShader 软件渲染即可）：
 *      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" --headless=new \
 *        --disable-gpu --enable-unsafe-swiftshader --use-gl=angle --use-angle=swiftshader \
 *        --disable-background-timer-throttling --disable-renderer-backgrounding \
 *        --disable-backgrounding-occluded-windows --disable-features=CalculateNativeWinOcclusion \
 *        '--remote-allow-origins=*' --remote-debugging-port=9222 --window-size=1280,720 about:blank
 *   3) node tools/accept_playable.mjs
 *
 * 覆盖（57 项）：待机推进 / 双向行走+朝向 / 三段连段 / 水晶计分 / 跳跃与落地 /
 *        跳跃高度·禁二段跳·重力落地 / 场景边界与镜头钳制 / 平台落地与走出平台 /
 *        敌人受伤·击破·加分·重生 / 玩家被击伤 / 格挡减伤 / 可击碎物件 / HUD /
 *        敌人巡逻 / 受击后退 / 包夹上限 / 投射物生成·命中·格挡 /
 *        跨动作交叉淡入·淡入结束无残留 / 击破特效·震屏·音效 / K.O. 演出与重生 /
 *        整关场景加载 ×2 / M1 纵镜跟随 / Area30 目标·延迟出生·出口触发
 *        M1 过关演出 / 波次清场 / 投射物阻挡 / hitbox 数据接入 / 多主角（Oswald）/ 新增敌人 / 触屏按钮 / 全场景浏览 / 文本字幕 / 训练场全敌名单
 *        kind11 门线出口 / 场景层动画 / 五主角路线链 / 路线章首字幕 / 路线连续推进
 * 退出码：全过 0，否则 1。截图写入 /tmp/ref/game/（非仓库）。
 */
const base="http://127.0.0.1:9222";
// 自建专用标签页，避免与其它自动化工具抢同一个 page target
const URL0 = "http://127.0.0.1:8765/src/index.html?acc=" + Date.now();
const tab = await (await fetch(
  base + "/json/new?" + encodeURIComponent(URL0), { method: "PUT" })).json();
const ws=new WebSocket(tab.webSocketDebuggerUrl);
let id=0;const pending=new Map();
const send=(m,p={})=>new Promise((res,rej)=>{const i=++id;pending.set(i,{res,rej});ws.send(JSON.stringify({id:i,method:m,params:p}));});
await new Promise(r=>ws.addEventListener("open",r));
ws.addEventListener("message",e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);m.error?p.rej(new Error(JSON.stringify(m.error))):p.res(m.result);}});
const raw=async ex=>{
  const p=send("Runtime.evaluate",{expression:ex,returnByValue:true,awaitPromise:true});
  const t=new Promise((_,rej)=>setTimeout(()=>rej(new Error("CDP timeout: "+ex)),20000));
  t.catch(()=>{});
  const r=await Promise.race([p,t]);
  if(r.exceptionDetails) throw new Error("eval failed: "+ex+" :: "+
    (r.exceptionDetails.exception?.description||r.exceptionDetails.text));
  return r;
};
const ev=async ex=>(await raw(ex)).result.value;
const sleep=ms=>new Promise(r=>setTimeout(r));
await send("Page.enable"); await send("Network.enable");
await send("Network.setCacheDisabled",{cacheDisabled:true});
await send("Emulation.setDeviceMetricsOverride",{width:1280,height:720,deviceScaleFactor:1,mobile:false});
for(let i=0;i<80;i++){
  try{
    if(await ev("window.__ready===true && document.readyState==='complete'")) break;
  }catch(e){}
  await sleep(200);
}
for(let i=0;i<50;i++){
  try{ if(await ev("typeof window.__test==='object'")) break; }catch(e){}
  await sleep(200);
}
// 偶发页面初始化卡住：重载一次再等（清掉旧上下文/连接占满的情况）
let hasTest=false;
try{ hasTest = (await ev("typeof window.__test")) === "object"; }catch(e){}
if(!hasTest){
  await send("Page.reload",{ignoreCache:true});
  for(let i=0;i<100;i++){
    try{ if(await ev("window.__ready===true && typeof window.__test==='object'")) break; }catch(e){}
    await sleep(250);
  }
}
const run=async e=>ev("window.__test."+e);
const results=[];
const check=(name,cond,detail)=>{results.push({name,pass:!!cond,detail});console.log((cond?"PASS":"FAIL")+"  "+name+"  "+(detail||""));};
const hasKind=(r,k)=>r.enemies.some(e=>e.kind===k);
const {writeFileSync}=await import("node:fs");
const shot=async(n)=>{const p=await send("Page.captureScreenshot",{format:"png",clip:{x:0,y:0,width:1280,height:720,scale:1}});writeFileSync("/tmp/ref/game/acc_"+n+".png",Buffer.from(p.data,"base64"));};

await run("freeze(true)"); await run("reset()");

// 1 待机播放推进
let r=await run("advance(0)"); let p0=r.progress;
r=await run("advance(30)");
check("IDLE 帧推进", r.state==="IDLE" && r.progress!==p0, `progress ${p0.toFixed(2)}→${r.progress.toFixed(2)}`);

// 2 双向行走 + 朝向
await run("setKey('ArrowLeft',true)"); r=await run("advance(30)");
check("行走(左)+朝向", r.state==="WALK" && r.facing===-1 && r.x<-600, `x=${Math.round(r.x)} facing=${r.facing}`);
await run("setKey('ArrowLeft',false)");
await run("setKey('ArrowRight',true)"); r=await run("advance(96)");
check("行走(右)+朝向", r.state==="WALK" && r.facing===1 && r.x<-400, `x=${Math.round(r.x)} facing=${r.facing}`);
await run("setKey('ArrowRight',false)");
await shot("walk");

// 3 三段连击
await run("reset()");
await run("setKey('KeyJ',true)");
r=await run("advance(15)"); const s1=r.state;
r=await run("advance(12)"); // 中段排队
r=await run("advance(22)"); const s2=r.state;
check("连段 1→2", s1==="ATTACK" && s2==="ATTACK2", `${s1}→${s2}`);
await run("setKey('KeyJ',false)");
r=await run("advance(60)");
check("连段结束回 IDLE", r.state==="IDLE", r.state);

// 4 击碎水晶（水晶在 -40；真实 hitbox 攻击盒前移，站到 -80 让其进入刺出范围）
await run("reset()"); await run("place(-80)");
await run("setKey('KeyJ',true)"); r=await run("advance(20)");
check("水晶命中计分", r.score>0, `score=${r.score}`);

// 5 跳跃（远离敌人，避免被打断）
await run("setKey('KeyJ',false)"); await run("advance(40)");
await run("reset()"); await run("place(700)");
await run("setKey('Space',true)"); r=await run("advance(4)");
check("跳跃状态", r.state==="JUMP", r.state);
await run("setKey('Space',false)");
r=await run("advance(30)");
check("落地回 IDLE", r.state==="IDLE", r.state);

// 5b 垂直物理（P0-2）：跳跃有高度、重力回落、禁二段跳
await run("reset()"); await run("place(200)");
await run("setKey('Space',true)"); r=await run("advance(10)");
const jumpY=r.y, jumpState=r.state;
r=await run("advance(2)");                 // 到约第 12 帧，仍在上升
check("跳跃有高度", jumpState==="JUMP" && jumpY>40, `state=${jumpState} y=${jumpY.toFixed(1)}`);
await run("setKey('Space',false)"); await run("advance(1)");
await run("setKey('Space',true)"); r=await run("advance(6)");   // 空中再按不应重置上升速度
check("禁止二段跳", r.vy<=0 && r.y<120, `vy=${r.vy.toFixed(1)} y=${r.y.toFixed(1)}`);
await run("setKey('Space',false)");
r=await run("advance(40)");
check("重力落地", r.grounded===true && Math.abs(r.y)<0.01 && r.state==="IDLE",
  `grounded=${r.grounded} y=${r.y.toFixed(2)} state=${r.state}`);

// 5c 场景边界与镜头钳制（area04 bounds x -1206.562..308）
await run("reset()"); await run("place(-9999)"); r=await run("advance(30)");
check("场景左边界钳制玩家", Math.abs(r.x+1166.5625)<1, `x=${r.x.toFixed(2)}`);
check("镜头左边界钳制", r.camX>-807, `camX=${r.camX.toFixed(2)}`);
await run("place(9999)"); r=await run("advance(30)");
check("场景右边界钳制玩家", Math.abs(r.x-268)<1, `x=${r.x.toFixed(2)}`);

// 5d 平台碰撞：顶面在 data y=-60（高 60），可跳上去；走出边缘会落回地面
await run("reset()");
await run("setPlatforms([{x1:-1100,x2:-1000,top:-60}])");
await run("place(-1050)");
await run("setKey('Space',true)"); await run("advance(4)"); await run("setKey('Space',false)");
r=await run("advance(60)");
check("平台落地", r.grounded===true && Math.abs(r.y-60)<0.5, `grounded=${r.grounded} y=${r.y.toFixed(1)}`);
await run("setKey('ArrowRight',true)"); r=await run("advance(50)"); await run("setKey('ArrowRight',false)");
check("走出平台落回地面", r.grounded===true && Math.abs(r.y)<0.01 && Math.abs(r.x+912.5)<2,
  `grounded=${r.grounded} y=${r.y.toFixed(1)} x=${r.x.toFixed(1)}`);
await run("setPlatforms([])");

// 6 击杀敌人（敌人 x=-180, hp2）
await run("reset()"); await run("place(-235)");
await run("setKey('KeyJ',true)");
r=await run("advance(16)"); const e1=r.enemy;      // 第一击命中
r=await run("advance(70)");                         // 连段接第二击
await run("setKey('KeyJ',false)");
const e2=r.enemy;
check("敌人被击伤", e1.hp<2, `hp ${e1.hp}`);
check("敌人被击破", e2.state==="DEAD", e2.state);
check("击破加分", r.score>=3, `score=${r.score}`);
await shot("kill");

// 7 敌人重生
r=await run("advance(320)");
check("敌人重生", r.enemy.state!=="DEAD" && r.enemy.hp===2, `${r.enemy.state}/hp${r.enemy.hp}`);

// 8 被敌人打掉血（玩家站原地不格挡）
await run("reset()"); await run("place(-235)");
r=await run("advance(200)");
check("玩家可被击伤", r.hp<3 || r.x===-600, `hp=${r.hp} x=${Math.round(r.x)}`);
await shot("hurt");

// 9 格挡不掉血
await run("reset()"); await run("place(-235)");
await run("setKey('KeyK',true)");
r=await run("advance(260)");
check("格挡减免", r.hp===3, `hp=${r.hp}`);
await shot("guard");
await run("setKey('KeyK',false)");

// 10 可互动物件（Beehive @ x=-120）：站到 -60 攻击
await run("reset()"); await run("place(-60)");
r=await run("advance(0)");
await run("setKey('KeyJ',true)");
const beforeProp = r.score;
r=await run("advance(90)");
await run("setKey('KeyJ',false)");
check("可互动物件被击碎/计分", r.score > beforeProp, `score ${beforeProp}→${r.score}`);
await shot("prop");

// 11 HUD 同步
const hud=await ev("JSON.stringify({s:document.getElementById('state').textContent,h:document.getElementById('hp').textContent,n:document.getElementById('score').textContent})");
const hudObj=JSON.parse(hud);
check("HUD 同步", !!hudObj.s && !!hudObj.h && hudObj.n!=="", hud);

// 12 P0-3：敌人 AI（巡逻 / 受击后退 / 包夹上限 / 投射物）
await run("reset()"); await run("place(-1166)");
r=await run("advance(180)");
check("敌人巡逻（玩家在警戒范围外）", r.enemy.state==="WALK" && r.enemy.x>-100,
  `state=${r.enemy.state} x=${r.enemy.x.toFixed(1)}`);

await run("reset()"); await run("place(-235)");
await run("setKey('KeyJ',true)"); r=await run("advance(20)"); await run("setKey('KeyJ',false)");
check("受击后退", r.enemy.hp===1 && r.enemy.x>-172, `x=${r.enemy.x.toFixed(1)} hp=${r.enemy.hp}`);

await run("reset()"); await run("place(-235)");
await run("spawnEnemy('elfknight',-60)");
await run("spawnEnemy('elfknight',-400)");
let maxAtt=await run("maxAttackers(240)");
check("包夹上限（同时攻击≤2）", maxAtt>0 && maxAtt<=2, `maxAttackers=${maxAtt}`);

await run("reset()"); await run("clearEnemies()"); await run("clearProps()"); await run("place(-235)");
await run("spawnEnemy('salamander',100)");
const maxProj = await run("maxProjectiles(120)");
check("投射物生成", maxProj > 0, `maxProjectiles=${maxProj}`);
r=await run("advance(120)");
check("投射物命中扣血", r.hp<3, `hp=${r.hp}`);

await run("reset()"); await run("clearEnemies()"); await run("clearProps()"); await run("place(-235)");
await run("spawnEnemy('salamander',100)");
await run("setKey('KeyK',true)");
r=await run("advance(260)");
await run("setKey('KeyK',false)");
check("格挡投射物", r.hp===3, `hp=${r.hp}`);

// 13 P1-4：跨动作交叉淡入（旧姿态快照淡出，新姿态淡入）
await run("reset()"); await run("advance(20)");
await run("setKey('ArrowRight',true)"); r=await run("advance(1)");
let fadeInfo=await ev("window.__test.animFade()");
check("动作切换交叉淡入", r.state==="WALK" && fadeInfo.fade<1 && fadeInfo.ghosts>0 && fadeInfo.matched>0,
  `fade=${fadeInfo.fade.toFixed(2)} ghosts=${fadeInfo.ghosts} matched=${fadeInfo.matched}`);
r=await run("advance(12)"); await run("setKey('ArrowRight',false)");
fadeInfo=await ev("window.__test.animFade()");
check("淡入结束无残留", fadeInfo.fade===1 && fadeInfo.ghosts===0,
  `fade=${fadeInfo.fade.toFixed(2)} ghosts=${fadeInfo.ghosts}`);

// 14 P1-5：击破特效 / 震屏 / 音效 / K.O. 演出
await run("reset()"); await run("clearEnemies()"); await run("place(-235)");
await run("spawnEnemy('elfknight',-180)");
const sfx0=await ev("window.__test.sfx()");
await run("setKey('KeyJ',true)");
let dead=false;
for(let i=0;i<30;i++){
  r=await run("advance(5)");
  if(r.enemy.state==="DEAD"){ dead=true; break; }
}
await run("setKey('KeyJ',false)");
let fx=await ev("window.__test.fx()");
const sfx1=await ev("window.__test.sfx()");
check("击破特效与震屏", dead && fx.shake>0 && fx.particles>0,
  `dead=${dead} shake=${fx.shake.toFixed(2)} particles=${fx.particles}`);
check("击破/命中音效触发", (sfx1.kill||0)>(sfx0.kill||0) && (sfx1.hit||0)>(sfx0.hit||0),
  JSON.stringify(sfx1));

await run("reset()"); await run("clearEnemies()"); await run("place(-235)");
await run("spawnEnemy('elfknight',-180)");
let koSeen=false;
for(let i=0;i<60;i++){
  r=await run("advance(10)");
  if(r.state==="KO"){ koSeen=true; break; }
}
fx=await ev("window.__test.fx()");
check("K.O. 演出触发", koSeen && fx.ko && fx.fade>0,
  `state=${r.state} fade=${fx.fade.toFixed(2)}`);
r=await run("advance(130)");
fx=await ev("window.__test.fx()");
check("K.O. 黑屏后重生", r.state==="IDLE" && r.hp===3 && Math.abs(r.x+600)<1 && !fx.ko && fx.fade===0,
  `state=${r.state} hp=${r.hp} x=${r.x.toFixed(1)} fade=${fx.fade}`);

// 等指定场景加载完成：用 __sceneLoaded 精确匹配，避免旧页面 __ready 造成的竞态
async function waitScene(expect) {
  for (let i = 0; i < 100; i++) {
    try {
      if (await ev("window.__ready===true && window.__sceneLoaded===" + JSON.stringify(expect))) return expect;
    } catch (e) {}
    await sleep(200);
  }
  return null;
}

// 导航并等条件成立；init 偶发卡死（资源竞争）时换 acc 重新导航，返回条件值或 null
async function navReady(path, cond, tries = 3) {
  let v = null;
  for (let a = 0; a < tries; a++) {
    await send("Page.navigate", { url: "http://127.0.0.1:8765/src/index.html" + path + "&acc=" + a + "_" + Date.now() });
    await sleep(500);
    for (let i = 0; i < 120; i++) {
      try { v = await ev(cond); if (v) return v; } catch (e) {}
      await sleep(250);
    }
  }
  return null;
}

const sceneOk = {};
// 15 整关场景冒烟：area01_01 / area03_03（kind9 stage 组装，经 stage_manifest 解析）
for (const [sid, expect] of [["area01_01","Area01_01:417"], ["area03_03","Area03_03:259"]]) {
  let got = null, diag = "";
  for (let attempt = 0; attempt < 3 && !got; attempt++) {
    await send("Page.navigate", { url: "http://127.0.0.1:8765/src/index.html?scene=" + sid +
      "&acc_scene=" + sid + "_" + attempt + "_" + results.length });
    await sleep(500);
    got = await waitScene(expect);
    if (!got) {
      try { diag = await ev("JSON.stringify({ready:window.__ready,sc:window.__sceneLoaded,rs:document.readyState,url:location.href})"); }
      catch (e) { diag = "eval:" + e.message; }
      console.log("scene retry diag", sid, diag);
    }
  }
  sceneOk[sid] = got === expect;
  check(`整关场景 ${sid} 加载`, got === expect, `sceneLoaded=${got}${diag ? " diag=" + diag : ""}`);
  if (sid === "area01_01") {
    let exits = null;
    try { exits = await ev("window.__test.objective().exits.length"); } catch (e) {}
    check("kind11 门线出口", exits > 0, `exits=${exits}`);
    // 场景层动画：MBS 时间线导出的 anim 层应随确定性帧推进
    let a0 = null, a1 = null;
    try {
      await run("freeze(true)"); await run("reset()");
      a0 = await ev("window.__test.sceneAnim()");
      await run("advance(60)");
      a1 = await ev("window.__test.sceneAnim()");
    } catch (e) {}
    check("场景层动画", !!a0 && a0.layers > 0 && !!a1 && a1.moved > a0.moved,
      `layers=${a0 ? a0.layers : "-"} moved=${a0 ? a0.moved : "-"}→${a1 ? a1.moved : "-"}`);
  }
}

// 16 M1：镜头纵向跟随（area03_03 纵向约 2098px；place 到高处后应抬镜）
if (sceneOk.area03_03) {
  await run("freeze(true)"); await run("reset()");
  await run("place(0, 400)");
  r = await run("advance(2)");
  check("镜头纵向跟随", r.camY > 100, `camY=${r.camY.toFixed(1)}`);
} else {
  check("镜头纵向跟随", false, "area03_03 未加载");
}

// 16b 五主角路线链：?route=gwen&step=0 应解析到 routes.json 首关
let rt = null;
for (let attempt = 0; attempt < 2 && !(rt && rt.scene); attempt++) {
  await send("Page.navigate", { url: "http://127.0.0.1:8765/src/index.html?route=gwen&step=0&acc_route=" + attempt });
  await sleep(500);
  for (let i = 0; i < 100; i++) {
    try { rt = await ev("window.__ready && window.__test ? window.__test.route() : null"); } catch (e) {}
    if (rt && rt.scene) break;
    await sleep(200);
  }
}
check("五主角路线链", rt && rt.name === "gwen" && rt.step === 0 && rt.total > 100 && !!rt.scene && !!rt.next,
  JSON.stringify(rt));

// 16b2 路线章首字幕：step0 属第 1 章 → RE 繁中 DramaMsg_GWE1 显示
const chStory = await ev("JSON.stringify(window.__test.story())");
const storyShown = await ev("document.getElementById('story').style.display");
let chOk = false;
try {
  const s = JSON.parse(chStory || "null");
  chOk = !!s && /DramaMsg_GWE1/.test(s.table) && s.count > 0 && storyShown === "block";
} catch (e) {}
check("路线章首字幕", chOk, `story=${chStory} canvas=${storyShown}`);

// 16c 路线连续推进：走到右边界后应切到 step1 并加载下一场景
let rt2 = null;
if (rt && rt.scene) {
  try {
    const b = await ev("window.__test.bounds()");
    await ev(`window.__test.place(${b.x2 - 41}, 0)`);
    await ev("window.__test.freeze(false)");
  } catch (e) {}
  for (let i = 0; i < 120; i++) {
    try {
      const x = await ev("window.__ready && window.__test ? window.__test.route() : null");
      if (x && x.step === 1 && x.scene) { rt2 = x; break; }
    } catch (e) {}
    await sleep(250);
  }
}
check("路线连续推进", !!rt2 && rt2.scene !== rt.scene, rt2 ? `step=${rt2.step} ${rt2.scene}` : "no transition");

// 17 M1：Area30 scene@2——加载 / 目标 / 出生（含 delay） / 出口触发
let got30 = null;
for (let attempt = 0; attempt < 3 && !got30; attempt++) {
  await send("Page.navigate", { url: "http://127.0.0.1:8765/src/index.html?scene=area30&acc_m1=" + attempt });
  await sleep(500);
  got30 = await waitScene("Area30:123");
}
if (!got30) {
  console.error("FAIL Area30 page load after 3 attempts");
  process.exit(1);
}
let o30 = null;
for (let i = 0; i < 30 && !o30; i++) {
  o30 = await ev("window.__test ? window.__test.objective() : null");
  if (!o30) await sleep(200);
}
if (!o30) { console.error("FAIL Area30 __test.objective unavailable"); process.exit(1); }
check("Area30 场景与目标数据", o30 && got30 === "Area30:123" && !!o30.text && o30.exits.length === 1 && o30.spawns === 2,
  `scene=${got30} exits=${o30 ? o30.exits.length : "-"} spawns=${o30 ? o30.spawns : "-"}`);await run("freeze(true)");
// 先推进到延迟出生点（60 帧），再轮询等待异步角色资源加载完成
r = await run("advance(70)");
for (let i = 0; i < 20 && r.enemies.length < 2; i++) {
  await sleep(200);
  r = await run("advance(5)");
}
check("Area30 出生（含延迟）", r.enemies.length >= 2,
  `enemies=${r.enemies.map(e => e.kind).join(",")}`);
await run("setKey('ArrowLeft', true)");
r = await run("advance(300)");
await run("setKey('ArrowLeft', false)");
const oAfter = await ev("window.__test.objective()");
check("Area30 出口目标触发", oAfter.done === true && r.x >= -506 && r.x <= -335,
  `done=${oAfter.done} x=${r.x.toFixed(1)}`);
// 18 M1：过关演出（淡黑→STAGE CLEAR），不再只是置标志
r = await run("advance(120)");
check("Area30 过关演出", r.clearDone === true && (await ev("window.__stageClear===true")),
  `clearDone=${r.clearDone}`);
// 19 M1：波次清场——第 0 波死光后推进第 1 波
await run("setSpawns([{kind:'elfknight',x:-100,y:0,wave:0},{kind:'brigand',x:0,y:0,wave:1}])");
r = await run("advance(5)");
for (let i = 0; i < 20 && r.enemies.length < 1; i++) {
  await sleep(200); r = await run("advance(5)");
}
const killRes = await run("killEnemy(0)");
r = await run("advance(120)");
let w = await run("wave()");
for (let i = 0; i < 12 && !hasKind(r, "brigand"); i++) {
  await sleep(200); r = await run("advance(5)");
  w = await run("wave()");
}
check("波次清场推进", killRes === "kill" && w && w.index === 1 && hasKind(r, "brigand"),
  `kill=${killRes} wave=${w ? w.index : "-"} enemies=${r.enemies.map(e => e.kind).join(",")}`);
// 20 M1：投射物阻挡——先把敌人固定在 200，避免与物件/台面重叠
await run("setSpawns([{kind:'elfknight',x:200,y:0,wave:0}])");
await run("place(200)");
r = await run("advance(5)");
for (let i = 0; i < 20 && r.enemies.length < 1; i++) {
  await sleep(200); r = await run("advance(5)");
}
const blkEnemy = await ev("window.__test.projectileBlock(200,10)");
const blkProp = await ev("window.__test.projectileBlock(-420,10)");
const blkPlat = await ev("window.__test.projectileBlock(80,16.5)");
const blkNone = await ev("window.__test.projectileBlock(700,10)");
check("投射物阻挡判定", blkEnemy === "enemy" && blkProp === "prop" && blkPlat === "platform" && blkNone === null,
  `enemy=${blkEnemy} prop=${blkProp} platform=${blkPlat} none=${blkNone}`);
// 21 M1：MBS hitbox 数据接入（攻击盒随段移动，不再固定）
await run("reset()"); await run("setKey('KeyJ',true)");
r = await run("advance(8)");
const hbA = await run("hitbox()");
r = await run("advance(12)");
const hbB = await run("hitbox()");
await run("setKey('KeyJ',false)");
check("hitbox 数据接入", !!hbA.player && hbA.player.includes("ATTACK") &&
  hbA.attack.x1 !== hbB.attack.x1,
  `src=${hbA.player ? hbA.player.length : 0} x1 ${hbA.attack.x1.toFixed(1)}→${hbB.attack.x1.toFixed(1)}`);

// 22 多主角：切到 Oswald 重新加载，确认动作/攻击可用
const osw = await navReady("?char=oswald",
  "location.search.indexOf('char=oswald')>=0 && document.readyState==='complete' && window.__ready===true && typeof window.__test==='object'");
if (!osw) {
  check("多主角加载（Oswald）", false, "page init failed");
  check("新增敌人生成", false, "page init failed");
  check("触屏按钮", false, "page init failed");
} else {
await run("freeze(true)"); await run("reset()");
r = await run("advance(20)");
await run("setKey('KeyJ',true)"); const atk = await run("advance(10)"); await run("setKey('KeyJ',false)");
const title = await ev("document.title");
check("多主角加载（Oswald）", /oswald/i.test(title) && r.state === "IDLE" && atk.state === "ATTACK",
  `title=${title} state=${r.state}→${atk.state}`);

// 23 docs/28 新增敌人：至少两种可生成并进入战斗
await run("clearEnemies()"); await run("place(-235)");
await run("spawnEnemy('axeknight',-180)");
await run("spawnEnemy('mage',300)");
r = await run("advance(30)");
check("新增敌人生成", hasKind(r, "axeknight") && hasKind(r, "mage"),
  `enemies=${r.enemies.map(e => e.kind).join(",")}`);

// 24 触屏：粗指针下显示按钮，按下 J 触发攻击
await send("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:2,mobile:true});
await send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:5});
await run("reset()");
const touchDisplay = await ev("getComputedStyle(document.getElementById('touch')).display");
const touchState = await ev("(()=>{const b=document.querySelector('#touch .tbtn[data-key=KeyJ]');" +
  "b.dispatchEvent(new PointerEvent('pointerdown',{pointerId:1,bubbles:true}));" +
  "return window.__test.advance(10).state;})()");
check("触屏按钮", touchDisplay === "flex" && touchState === "ATTACK",
  `display=${touchDisplay} state=${touchState}`);
await send("Emulation.clearDeviceMetricsOverride");
await send("Emulation.setTouchEmulationEnabled",{enabled:false});
}

// 25 全场景浏览：?browse=1 载入 469 场景清单并在 HUD 显示序号
const browseHud = await navReady("?browse=1",
  "location.search.indexOf('browse=1')>=0 && window.__ready===true && (()=>{const h=document.getElementById('objective');return h && /场景 \\d+\\/469/.test(h.textContent) ? h.textContent : null})()");
check("全场景浏览", /场景 \d+\/469/.test(browseHud || ""), browseHud);

// 26 文本字幕：SD_Font 图集渲染 RE 繁中剧情表
const stReady = await navReady("?story=msgsheet%2FDramaMsg_GWE4",
  "window.__ready===true && typeof window.__test==='object' && !!window.__test.story()");
const st = stReady ? await run("story()") : null;
const storyCanvas = stReady ?
  await ev("(()=>{const c=document.getElementById('story');return c?c.style.display:'none'})()") : "none";
check("文本字幕（SD_Font）", !!st && st.count > 0 && storyCanvas === "block",
  `table=${st ? st.table : "-"} n=${st ? st.count : 0} canvas=${storyCanvas}`);

// 27 训练场：?foes=all 生成 docs/28 的全部 10 名敌人
const foesReady = await navReady("?foes=all",
  "location.search.indexOf('foes=all')>=0 && window.__ready===true && typeof window.__test==='object'");
const roster = ["axeknight","berserker","valkyie","warrior","grizzly","elfhunter","geist","mage","gargoyle","redcaps"];
let missing = roster;
let foeN = 0;
if (foesReady) {
  r = await run("advance(5)");
  missing = roster.filter(k => !hasKind(r, k));
  foeN = r.enemies.length;
}
check("训练场全敌名单", !missing.length, `missing=${missing.join(",") || "-"} n=${foeN}`);

const passCount=results.filter(x=>x.pass).length;
console.log(`\nACC: ${passCount}/${results.length} checks passed`);
writeFileSync("/tmp/ref/acceptance.json",JSON.stringify(results,null,1));
try { await fetch(base + "/json/close/" + tab.id); } catch (e) {}
ws.close();process.exit(passCount===results.length?0:1);
