#!/usr/bin/env node
/*
 * 可玩性验收（确定性逐帧，不依赖真实时钟）
 *
 * 前置：
 *   1) 仓库根目录起服务：python3 -I tools/play.py --port 8765
 *   2) 起一个可调试浏览器（SwiftShader 软件渲染即可）：
 *      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" --headless=new \
 *        --user-data-dir="$(mktemp -d)" --no-first-run \
 *        --enable-unsafe-swiftshader --use-gl=angle --use-angle=swiftshader \
 *        --disable-background-timer-throttling --disable-renderer-backgrounding \
 *        --disable-backgrounding-occluded-windows --disable-features=CalculateNativeWinOcclusion \
 *        --remote-debugging-port=9222 --window-size=1280,720 about:blank
 *   3) node tools/accept_playable.mjs。ODIN_CDP、ODIN_ORIGIN、ODIN_OUTPUT 可覆盖默认值。
 *
 * 覆盖（58 项）：待机推进 / 双向行走+朝向 / 三段连段 / 水晶计分 / 跳跃与落地 /
 *        跳跃高度·二段跳与第三次输入·重力落地 / 场景边界与镜头钳制 / 平台落地与走出平台 /
 *        敌人受伤·击破·加分·重生 / 玩家被击伤 / 格挡减伤 / 可击碎物件 / HUD /
 *        敌人巡逻 / 受击后退 / 包夹上限 / 投射物生成·命中·格挡 /
 *        跨动作交叉淡入·淡入结束无残留 / 击破特效·震屏·音效 / K.O. 演出与重生 /
 *        整关场景加载 ×2 / M1 纵镜跟随 / Area30 目标·延迟出生·出口触发
 *        M1 过关演出 / 波次清场 / 投射物阻挡 / hitbox 数据接入 / 多主角（Oswald）/ 新增敌人 / 触屏按钮 / 全场景浏览 / 文本字幕 / 训练场全敌名单
 *        kind11 门线出口 / 场景层动画 / Gwen 线性回放 / 路线房间字幕 / 原地切场景
 * 退出码：全过 0，否则 1。截图写入 /tmp/ref/game/（非仓库）。
 */
import {mkdirSync,writeFileSync} from "node:fs";
import {setTimeout as sleep} from "node:timers/promises";
import {openGame} from "./playtest_browser.mjs";
const out = process.env.ODIN_OUTPUT || "/tmp/ref";
mkdirSync(out + "/game", {recursive:true});
const results=[];
let browser;
try {
browser = await openGame({freezeAtStart:true});
const {send,ev,wait,go,resize,loader,errors} = browser;
await resize(1280,720);
await go("?practice=1");
const run=async e=>ev("window.__test."+e);
const check=(name,cond,detail)=>{results.push({name,pass:!!cond,detail});console.log((cond?"PASS":"FAIL")+"  "+name+"  "+(detail||""));};
const hasKind=(r,k)=>r.enemies.some(e=>e.kind===k);

const shot=async(n)=>{const p=await send("Page.captureScreenshot",{format:"png",clip:{x:0,y:0,width:1280,height:720,scale:1}});writeFileSync(out + "/game/acc_"+n+".png",Buffer.from(p.data,"base64"));};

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
r=await run("advance(51)");
check("落地回 IDLE", r.state==="IDLE", r.state);

// 5b 垂直物理（P0-2）：跳跃有高度、重力回落、二段跳与第三次输入
await run("reset()"); await run("place(200)");
await run("setKey('Space',true)"); r=await run("advance(10)");
const jumpY=r.y, jumpState=r.state;
r=await run("advance(2)");                 // 到约第 12 帧，仍在上升
check("跳跃有高度", jumpState==="JUMP" && jumpY>40, `state=${jumpState} y=${jumpY.toFixed(1)}`);
await run("setKey('Space',false)"); await run("advance(1)");
await run("setKey('Space',true)"); r=await run("advance(6)");   // SystemMsg 317 明确第二次起跳
check("二段跳", r.vy>0 && r.y>jumpY+30, `vy=${r.vy.toFixed(1)} y=${r.y.toFixed(1)}`);
const secondVy=r.vy;
await run("setKey('Space',false)");await run("advance(2)");
await run("setKey('Space',true)");r=await run("advance(1)");
check("关德琳不能无限跳",r.vy<secondVy && r.y>jumpY+30,`vy=${r.vy.toFixed(1)}`);
await run("setKey('Space',false)");
r=await run("advance(58)");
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

async function navReady(query, cond) {
  await go(query);
  return ev(cond);
}

const sceneOk = {};
// 15 整关场景冒烟：area01_01 / area03_03（kind9 stage 组装，经 stage_manifest 解析）
// Count base placements separately from visible sibling tracks.
for (const [sid,base,extra] of [["area01_01",417,326],["area03_03",259,25]]) {
  await go("?scene="+sid);
  const got = await ev("window.__sceneLoaded");
  const info = await ev("window.__test.stageInfo()");
  const total=base+extra;
  sceneOk[sid] = got === "A"+sid.slice(1)+":"+total && info?.extra===extra && info.layers===total;
  check(`整关场景 ${sid} 加载`, sceneOk[sid], `sceneLoaded=${got} base=${info.layers-info.extra} extra=${info.extra}`);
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

// 16b 旧路径池首步与下一场景。此处不声称验证章节可通行性。
await go("?route=gwen&step=0");
await run("freeze(true)");
const rt = await run("route()");
check("Gwen 线性场景回放", rt?.name === "gwen" && rt.mode === "linear" && rt.step === 0 &&
  rt.total === 139 && rt.scene === "Area54_a_18" && rt.next === "Area54_a_00", JSON.stringify(rt));

// 16b2 路线房间字幕：step0 是 MAPSTAGE07，战士 A1_3_1 对应 REST1 的 0..2 行
const chStory = await ev("JSON.stringify(window.__test.story())");
const storyShown = await ev("document.getElementById('story').style.display");
let chOk = false;
try {
  const s = JSON.parse(chStory || "null");
  chOk = !!s && s.table === "msgsheet/DramaMsg_GWE_REST1" && s.count === 3 && storyShown === "block";
} catch (e) {}
check("路线房间字幕", chOk, `story=${chStory} canvas=${storyShown}`);

// 16c 只检验旧路径池模式的边界触发和原地切换，等待完整装载。
const beforeLoader = await loader();
await run("place(__test.bounds().x2 - 41,0)");
await run("advance(180)");
await wait("window.__ready && __test.route().step === 1 && !__test.route().switching");
const rt2 = await run("route()");
const inPlace = await loader() === beforeLoader;
check("线性回放原地切换", inPlace && await ev("window.__frozen") && rt2.name === rt.name &&
  rt2.scene === rt.next && await ev('new URLSearchParams(location.search).get("step")==="1"'),
  `step=${rt2.step} ${rt2.scene} inPlace=${inPlace}`);

// 17 M1：Area30 scene@2——加载 / 目标 / 出生（含 delay） / 出口触发
await go("?scene=area30");
const got30 = await ev("window.__sceneLoaded");
const o30 = await run("objective()");
check("Area30 场景与目标数据", o30 && got30 === "Area30:123" && !!o30.text && o30.exits.length === 1 && o30.spawns === 2,
  `scene=${got30} exits=${o30 ? o30.exits.length : "-"} spawns=${o30 ? o30.spawns : "-"}`);
// 素材异步加载期间停钟。60 帧计时器逐帧减 1/60，浮点误差容许到第 61 帧。
await wait("__test.wave()?.alive===1");
const early = await run("advance(59,false)");
await run("advance(2,false)");
await wait("__test.wave()?.alive===2");
r = await run("advance(0,false)");
check("Area30 出生（含延迟）", early.enemies.length===1 && hasKind(early,"brigand") &&
  r.enemies.length===2 && hasKind(r,"elfknight") && hasKind(r,"brigand"),
  `59f=${early.enemies.length} 61f=${r.enemies.map(e=>e.kind).join(",")}`);
// 只靠走和攻击清场，再步行到门。径直向左会在第三次受击后重生。
r = await ev(`(()=>{
 const t=__test;
 let r=t.advance(0,false);
 let frames=0;
 while (!r.objectiveDone && frames<1200) {
    const foe=r.enemies.filter(e=>e.hp>0).sort((a,b)=>Math.abs(a.x-r.x)-Math.abs(b.x-r.x))[0];
    const dx=(foe?.x??-400)-r.x;
    t.setKey("ArrowRight",dx>0);t.setKey("ArrowLeft",dx<=0);
    // Strike inside the first FMBS sweep (+163), before trying to walk
    // through the opponent. Holding direction + attack would dash past
    // both targets and into the exit, violating this clean-sweep test.
    if (foe && Math.abs(dx)<140) {
      t.setKey("KeyJ",true);
      t.setKey("KeyJ",false);
    }
    r=t.advance(4,false);
    frames+=4;
 }
 for(const code of ["ArrowLeft","ArrowRight","KeyJ"]) t.setKey(code,false);
 return {frames,wave:t.wave(),...t.advance(0)};
})()`);
const oAfter = await ev("window.__test.objective()");
check("Area30 出口目标触发", r.wave.done && r.hp>0 && oAfter.done === true && r.x >= -506 && r.x <= -335,
  `done=${oAfter.done} x=${r.x.toFixed(1)} hp=${r.hp} frames=${r.frames}`);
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
// Area30's final swing may also have destroyed the prop by the gate.
// Restore the fixtures and stand clear of the target's contact distance.
await run("reset()");
await run("setSpawns([{kind:'elfknight',x:200,y:0,wave:0}])");
await run("place(340)");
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
// RE N_ATTACK1 has one box on frames 7..24, including several sprite changes.
await run("reset()"); await run("setKey('KeyJ',true)");
const samples=await ev(`(()=>{
  const t=window.__test;
  return [6,1,17,1].map(n=>{
    const r=t.advance(n,false), a=t.hitbox().attack;
    return a ? [a.x1-r.x,a.x2-r.x] : null;
  });
})()`);
await run("setKey('KeyJ',false)");
check("hitbox 数据接入", (await run("hitbox()")).player.includes("ATTACK") &&
  samples[0]===null && samples[3]===null &&
  samples.slice(1,3).every(b=>b && Math.abs(b[0]+13)<0.1 && Math.abs(b[1]-163)<0.1),
  JSON.stringify(samples));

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
await send("Emulation.setDeviceMetricsOverride",{width:844,height:390,deviceScaleFactor:2,mobile:true});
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

if (errors.length) throw Error(errors.join("\n"));
} catch (e) {
  results.push({name:"验收中断",pass:false,detail:e.message});
  console.error(e);
} finally {
  try { await browser?.close(); }
  catch (e) { results.push({name:"关闭测试上下文",pass:false,detail:e.message}); }
}
const passCount=results.filter(x=>x.pass).length;
console.log(`\nACC: ${passCount}/${results.length} checks passed`);
writeFileSync(out + "/acceptance.json",JSON.stringify(results,null,1));
process.exitCode=passCount===58 && results.length===58 ? 0 : 1;
