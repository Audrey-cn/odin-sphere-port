# HANDOFF — 接力交接文稿（Odin Sphere Leifthrasir PSV → Web）

> 写于 2026-12-11。给下一个接手的 Agent / 协作者。
> **先读本文件，再读 `AGENTS.md`、`README.md`、`docs/00-讨论日志.md`。**
> 目标：在不重复踩坑的前提下，继续把"可玩垂直切片"往"完整关卡"推进。

---

## 0. 一句话现状

**Phase 0 取证全部完成；Phase 1/2 的可玩垂直切片已跑通**：浏览器里能操控 Gwen
走位、三段连击、跳跃、格挡，与真实敌人（ElfKnight）交战、掉血、击破/重生，
击碎 Phozon 水晶与可互动物件（Beehive），背景是真实场景包（area04_a04 城堡遗迹）。

数据校验 `verify_bake --strict` **14 目录 PASS**（其中 8 个 bundle 与源 MBS
全字段对齐，docs/11；2026-12-12 新增 4 主角 + 10 敌人，docs/28）；
玩法验收 `accept_playable.mjs` **46/46 PASS**（含 hitbox 运行时接入、过关演出、
波次清场、投射物阻挡；docs/06）；逻辑耗时 **3.3 ms/帧**（SwiftShader，2026-12-11 实测）。

P0-2 已落地（2026-12-11）：**重力/跳跃物理、地面与单向平台碰撞、场景 bounds
钳制玩家与镜头**。跳跃不再纯动画：`y/vy` + 重力，平台契约 `scene.json.platforms[]`
（现有导出场景尚未带该字段）。

P0-3 已落地（2026-12-11）：**敌人巡逻、受击后退、包夹上限（同时 ATTACK ≤2）、
salamander 远程投射物**（复用烘焙的 `FIRE_SHOT`）；`?foes=full` 演示三敌人。

P1-4 已落地（2026-12-11）：**跨动作 6 帧交叉淡入 + 逐层形变匹配**（旧姿态快照按
同纹理/质心最近配对到新姿态层，淡入期间同步位移；超过 220px 不配对、只淡出）。

P1-5 已落地（2026-12-11）：**击破粒子/闪屏/确定性震屏、WebAudio 合成音效占位
（hit/kill/hurt/guard/ko）、K.O. 演出（淡出黑屏→1s 回起点重生→淡出恢复）**；

2026-12-12 扩容（主控）：**5 名主角全部可玩（`?char=`）、docs/28 的 12 名敌人
可生成（`?foes=all`）、16 角色 `hitbox.json`（1,227 盒）**；accept 57/57。
**kind9 整关场景管线**（docs/32）：467/467 场景按 OSB kind9 组装，平台/出生/
kind11 门线导出，`stage_manifest.json` + 五主角 773 步 `routes.json`；Area30
保留手工关；五条路线均连续走查至终点（773/773 步，`tools/route_walk.mjs`）。
引擎仍缺剧情事件、AT9 解码；场景层动画见 docs/33；objective 文案仅 Area30 手工 +
路线模式兜底。
新钩子 `fx()` / `sfx()` / `route()` / `bounds()` / `renderInfo()`。

**已提交 git**：main 顶点 `0b2fccd`（docs 18–24 + 数据工具 + 运行时目标/纵镜），
工作区 clean；`data/` 全部未跟踪（符合纪律）。

---

## 1. 五分钟上手

```bash
cd /Users/audrey/项目/odin-sphere-port

# (1) 数据必须本地重建（data/ 不入库；原包在 data/dump/vpk/*.CPK）
python3 -I tools/cpk_extract.py data/dump/vpk/Odin2_ORSD.CPK --stats   # 先看清单
python3 -I tools/cpk_extract.py data/dump/vpk/Odin2_ORSD.CPK --extract data/dump/cpk/Odin2_ORSD
# 其余 5 个包同理：Odin2_OR / Odin2_RE / Odin2_BOOT / Odin2_PATCH1_OR / Odin2_PATCH1_RE
# 本机已有解包结果（data/dump/cpk/<包名>/…），可直接跳过这一步。

# (2) 烘焙（角色 / 物件 / 场景），然后重建清单并校验
python3 -I tools/web_bake.py data/dump/cpk/Odin2_ORSD/Gwendlyn.mbs \
  --anims IDLE=STAND_A WALK=WALK ATTACK=ATTACK_1_1 ATTACK2=ATTACK_2_1 \
         ATTACK3=ATTACK_3_1 HURT=KNOCKBACK JUMP=JUMP_1 GUARD=GUARD_A \
  -o data/web/gwen --name gwen
python3 -I tools/web_bake.py data/dump/cpk/Odin2_ORSD/ElfKnight.mbs \
  --anims IDLE=IDLE_A WALK=MOVE_A ATTACK=ATTACK_A HURT=KNOCKBACK_A \
  -o data/web/elfknight --name elfknight
python3 -I tools/web_bake.py data/dump/cpk/Odin2_ORSD/Beehive.mbs \
  --anims IDLE=IDLE_1_C WAKE=WAKE BREAK=DIE -o data/web/props/Beehive --name Beehive
python3 -I tools/web_bake.py data/dump/cpk/Odin2_ORSD/Salamander.mbs \
  --anims IDLE=FIRE_SHOT BREAK=FIRE_SHOT_BREAK \
  -o data/web/projectiles/fire_shot --name fire_shot
python3 -I tools/build_manifest.py data/web
python3 -I tools/verify_bake.py data/web --strict     # 期望 RESULT: PASS

# (3) 起服务并从**仓库根**打开（页面 /src、数据 /data 都要可达）
python3 -m http.server 8765
open http://127.0.0.1:8765/src/index.html

# (4) 玩法验收（需要 8765 服务 + 9222 可调试浏览器，见 §6）
node tools/accept_playable.mjs                        # 期望 ACC: 42/42
```

操作：`←→/AD` 走　`J/Z/X` 三段连击　`空格` 跳　`K/Shift` 格挡。
`?scene=none` 关场景包；`?scene=area10_05` 换场景。

---

## 2. 环境事实（别重新摸索）

| 项 | 事实 |
|---|---|
| 机型 | macOS Apple Silicon；Python 3.9（系统），`.venv` **无 Pillow**，全部脚本纯标准库 |
| 浏览器 | **ZCode IAB 内嵌浏览器没有 WebGL**（`Error creating WebGL context`），必须用系统浏览器或 Edge |
| 无头验证 | 用 Microsoft Edge + SwiftShader（命令见 §6），**软件光栅是唯一瓶颈** |
| 时钟 | 本机/沙箱的 `performance.now()` 与 `Date.now()` 会被虚拟化扭曲（1.5s 只走 37ms）→ **实时速率不可信**，一律用确定性 `__test.advance(n)` |
| 端口 | 8765 = HTTP 静态服务；9222 = Edge CDP（多个自动化工具会共用，注意别抢 page target） |
| 数据 | `data/dump/cpk/`（9748 文件，3.3 GB）、`data/web/`（烘焙产物，~几 MB） |

---

## 3. 数据管线与产物

```
PKG/VPK ──cpk_extract──► data/dump/cpk/<pkg>/…（.ftx/.mbs/.odb/.osb/.txt…）
            │
            ├─ftex_decode─► PNG（DXT1/3/5 + BGRA8888 + Morton 去扭纹）
            ├─mbs_dump───► 节结构（quad/图层/关键帧/时间线/对象/轨道）
            └─web_bake───► data/web/<id>/<id>.json + tex*.png
                            ├─ data/web/manifest.json       （角色清单）
                            ├─ data/web/props/manifest.json （物件清单）
                            └─ data/web/scenes/<id>/scene.json（场景契约，docs/07）
```

当前已有产物（本机 `data/web/`）：

| 类别 | 内容 |
|---|---|
| 角色 4 | `gwen`（8 动作：IDLE/WALK/ATTACK/ATTACK2/ATTACK3/HURT/JUMP/GUARD）、`brigand`、`elfknight`、`salamander`（各 4 动作） |
| 场景 4 | `area01_01`、`area03_03`、`area04_a04`（默认，城堡遗迹）、`area10_05`（云海） |
| 物件 3 | `Beehive`（IDLE/WAKE/BREAK）、`area08_sikake`、`Onyx` |
| 投射物 1 | `projectiles/fire_shot`（IDLE=FIRE_SHOT 90 帧 / BREAK=29 帧） |

**烘焙 JSON 契约**（每个角色/物件一份）：

```json
{"src","fps":60,
 "textures":[{"file","w","h"}|null],
 "anims":{"IDLE":{"frames":159,"timeSum":156,
   "segs":[{"f","inKey","flags","move":[3],"scale":[2],"keyRect":[4],
            "layers":[{"tex","blend","flags","uv":[4][2],"dst":[4][2]}]}]}}}
```

三条硬规则（都有校验器兜底）：

1. `frames = Σseg.f`（**不是** MBS 头的 `time_sum`；brigand IDLE 头写 170，实际 340）；
2. 四角面积 ≤0.5 的"隐藏槽"不导出；整段皆隐藏时 `layers` 为空，运行时该段不绘制；
3. UV 四角必须落在纹理尺寸内、dst 不能退化。

---

## 4. 格式文档索引（结论都在文档里，不要重推）

| 文档 | 内容 |
|---|---|
| `docs/02-体积账单.md` | 3.318 GB / 9748 文件的格式分解 |
| `docs/03-CPK解析笔记.md` | CPK 帧、UTF 表 5f/15 解密、CRILAYLA |
| `docs/04-FTEX与ODB格式笔记.md` | FTEX→GXT→DXT/Morton；ODB=演出时间线（不是动画） |
| `docs/05-FMBS格式笔记.md` | FMBS 10 节结构、字段表、坐标约定 |
| `docs/06-可玩切片与运行时.md` | **运行时架构、操作、验收证据、限制** |
| `docs/07-场景包契约.md` | scene.json 契约与视差语义 |
| `docs/08-osb关卡拼装.md` | `.osb` 引用表语义与多 rig 整关拼装 |
| `docs/09-音频格式笔记.md` | AWB/ACB 容器、ATRAC9/VAG 编码、时长普查 |
| `docs/10-文本格式笔记.md` | `.txt/.fms` 编码/结构/汉化可行性 |
| `docs/11-对齐复审.md` | 逐字/逐字节对账：CPK、烘焙、场景、文本、音频 0 差异 |
| `docs/12-osb-payload解析.md` | `.osb` 表后 payload：传送点/道具/地面折线（stage 坐标） |
| `docs/13-资产分类.md` | 全库 magic 聚簇（22 类，unknown 0）；`.oeb/.orb` 语义 |
| `docs/14-oeb与orb解析.md` | OEB（1087）敌/弹/角色出场编排、ORB（52）回合播放列表与 spawns 导出 |
| `docs/15-剩余任务边界.md` | 轨道所有权、P0-P3 剩余任务与依赖（派发表） |
| `docs/16-场景s7变换与重导.md` | s7 旋转矩阵修复、4 场景重导与独立校验 |
| `docs/17-独立复parse-MBS与ODB.md` | 第二实现复核：MBS 0 差异；ODB 2 结构 + 4 字段修正（FEOC 尾/TEST1 变体） |
| `docs/18-总工复审.md` | 整体完成度、Phase 3 阻塞链（placement XL）、全游戏差距与里程碑 |
| `docs/19-舞台与世界坐标.md` | ORB payload 结构；placement 不在容器内（需反汇编） |
| `docs/20-全场景烘焙管线.md` | 467/467 场景烘焙、197 rig 哈希缓存、独立校验 0 差异 |
| `docs/22-Area30单关数据包.md` | Area30 scene@2：4 平台/2 出生/1 门/1 出口 |
| `docs/21-字体与字形索引.md` | 主图集 3,723 格；中文覆盖 87.7%，≥95% 不可达 |
| `docs/23-eboot放置反汇编.md` | SELF/ELF 提取；Os2SceneMan 无 vtable/代码引用，placement 负结论 |
| `docs/24-Vita3K运行时trace.md` | Vita3K 固件/启动、gdbstub 协议、guest RAM dump（+0x7000000000）、运行中对象图；过场不载 MAPSTAGE 负结论；rebuilt ELF 的 vaddr 即运行地址（docs/23 旧表高 0x1000） |
| `docs/26-全场景接线.md` | 467 场景硬链接进 data/web/scenes；469 可加载目录、清单/哈希锁/HTTP 校验 PASS |
| `docs/27-hitbox导出.md` | MBS s3/s5 命中盒契约；Gwen/ElfKnight 导出、逐段对齐与引用对账 |
| `docs/00-讨论日志.md` | 决策链与踩坑记录（含何时应重议） |

---

## 5. 运行时架构（`src/`）

| 文件 | 职责 |
|---|---|
| `src/index.html` | 游玩入口（HUD + 模块加载） |
| `js/anim-player.js` | **核心**：96 槽位、24×24 细分网格双线性 quad；按姿态切 UV/dst；inKey 0/1/2 插值；s7 move/scale；flip；`baseOrder` 渲染层 |
| `js/enemy.js` | 敌人 AI：巡逻/追击/挥击/射击/受击后退/击破重生；包夹上限由 game.js 发放 |
| `js/projectile.js` | 投射物：复用 salamander `FIRE_SHOT` 动画，命中/出界播 BREAK |
| `js/props.js` | 可互动物件：IDLE→被击→破坏动画→消失→8s 重生 |
| `js/targets.js` | 水晶靶判定/粒子/计分 |
| `js/world.js` | 程序化夜空/地面/软阴影（无场景包时的回退） |
| `js/scene-loader.js` | 读 `scene.json`，8×8 双线性、视差、渲染层 |
| `js/game.js` | 固定 60fps 累加器（`performance.now`）、玩家状态机、击破粒子/闪屏/震屏、K.O. 演出、HUD、`window.__test` |
| `js/sfx.js` | WebAudio 合成音效占位（AT9 未解码）；`sfx()` 钩子返回触发计数 |
| `vendor/three.module.js` | three.js r160（MIT） |

**坐标约定（最容易错，务必记）**
- MBS dst：像素、脚底锚点、**y 向下为正** → three 里位置 y 取反；
- UV：纹素坐标、左上原点 → 纹理 `flipY = false`；
- 场景 rig：`data y = 0` 就是地面线，**不做纵向平移**；
- `scene.json` 的 `parallax` 是"远近度"（大=近），运行时用 `k = 1 - parallax`。

**渲染层（transparent 通道内按 renderOrder）**
`-1000` 天空 → `-800..`（场景）→ `-60` 地面 → `-5` 阴影 → `-4..-2` 水晶 →
`10..` 敌人 → `200..` 玩家 → `320` 粒子。

**测试钩子**（自动化/回归的唯一可靠入口）

```js
window.__test = {
  freeze(bool), place(x, y=0), reset(), setPlatforms([{x1,x2,top}]),
  spawnEnemy(kind, x) -> Promise<count>, clearEnemies(), clearProjectiles(), animFade() -> {fade, ghosts, matched},
  fx() -> {fade, flash, shake, ko, particles}, sfx() -> 各音效触发计数,
  setKey(code, bool),
  advance(n) -> {state,x,facing,score,progress,hp,y,vy,grounded,camX,enemy,enemies,projectiles}
};
window.__game_x, window.__dbg{frames,steps}, window.__ready, window.__sceneLoaded
```

---

## 6. 验收与回归（可复现命令）

```bash
# 起可调试浏览器（SwiftShader；flag 必须带，否则 rAF 被节流）
"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" --headless=new \
  --disable-gpu --enable-unsafe-swiftshader --use-gl=angle --use-angle=swiftshader \
  --disable-background-timer-throttling --disable-renderer-backgrounding \
  --disable-backgrounding-occluded-windows --disable-features=CalculateNativeWinOcclusion \
  '--remote-allow-origins=*' --remote-debugging-port=9222 --window-size=1280,720 about:blank &

node tools/accept_playable.mjs      # 42 项：走位/朝向/连段/水晶/跳跃物理/边界镜头/平台/AI 巡逻·后退·包夹·投射物/交叉淡入/击破特效·震屏·音效/K.O. 演出/整关场景加载/敌人/格挡/物件/HUD
python3 -I tools/verify_bake.py data/web --strict
node tools/bench_runtime.mjs        # 逻辑 ms/帧 + rAF fps（SwiftShader 下 ~14fps 属正常）
python3 -I tools/frame_compare.py a.png b.png   # 像素比对回归（同帧渲染应 0.000%）
```

`accept_playable.mjs` 会自建专用 tab（PUT `/json/new`）并关闭它，**不要改回"选第一个 tab"**——
9222 上常有多工具并发的多个 page target。

---

## 7. 踩坑清单（现象 → 修法，别再踩一遍）

1. **`time_sum` 少算尾段** → 烘焙一律 `frames = Σseg.f`（brigand 170 vs 340）。
2. **退化槽**（隐藏姿态四角全 0）→ 烘焙丢弃面积 ≤0.5 的层；整段空则不绘制。
3. **FTEX 补丁变体**（历史假象，重建 dump 后消失，见 docs/04 §1.5）：`PATCH1_RE/GUI/SD_*.ftx` 外层前 16 字节被清零、尾带 `FEOC`。
4. **MBS 补丁变体**（同上，见 docs/05）：`PATCH1_RE/GUI/RESD_*.mbs` 前 0x10 被剥（version 落在 0x04）。
5. **浏览器模块缓存**：改 JS 后页面仍跑旧代码 → 测试时 `Network.setCacheDisabled(true)`；
   数据请求用 `?v=<数据版本>`（`game.js` 固定为 `20261212`，重烘焙后升版本；临时绕缓存加 `?v=xxx`），JSON 另带 `{cache:"no-store"}`。
6. **透明层压在不透明地面上**：three 先画 opaque 再画 transparent，renderOrder 跨通道无效
   → 地面/亮线设 `transparent:true` 并放 `-60/-55`。
7. **状态机回调串线**：旧 ATTACK 的 `onEnd` 会把已死亡敌人拉回 IDLE 继续攻击
   → `play()` 清 `onEnd` + `transition(from,to)` 守卫（`anim-player`/`enemy`/`game` 都已做）。
8. **槽位不足**：Brigand 图层可达 49+，原上限 40 会崩 → 已提到 96，并加边界 break。
9. **双线性逆映射系数**：角序是 c0 左上 / c1 左下 / c2 右下 / c3 右上，
   抄 iquilez 的 p10/p01 约定会横向拉花（`mbs_preview.py` / `scene-loader.js` 的写法是对的）。
10. **多 page target**：CDP 脚本抢到别人的 bench 页 → 自建 tab（见 §6）。
11. **IAB 无 WebGL**、**浏览器扩展头像会出现在 CDP 截图右下**（不是我们的绘制）。
12. **CPK 提取丢前 16 字节**：`cpk_extract.py` 非 CRILAYLA 分支读完探测头后没
    `seek(foff)` → 已修并用修复后的工具全量重建 `data/dump` 四个受影响包
    （OR / PATCH1_RE / RE / BOOT，2026-12-11）。从 CPK 重导时直接用修复后的工具。

---

## 8. 已知限制（当前切片的边界）

- ~~跳跃是**动画驱动**，没有重力/平台碰撞；没有地面高度变化。~~ **已物理化**：
  重力 + 单向平台碰撞 + 场景 bounds/镜头钳制（P0-2）。平台数据仅 Area30
  导出 4 条，其余场景仍缺。
- 关卡已能按 `.osb` 引用拼装并在运行时加载（area01_01/area03_03 各 59 层，
  docs/08）；但**没有 stage ↔ rig 的 placement**，拼装只是各 rig 局部坐标系
  按块序叠加，宏观世界坐标仍未解。payload（docs/12）提供了 stage 空间的
  传送点/道具/地面折线，同样缺这层映射。静态侧（docs/23）与 Vita3K 运行时
  取证（docs/24）均未取到：序章/城堡过场不加载 MAPSTAGE 数据，需进入真实
  关卡后 dump 或静态追 Osm 项注册。
- 默认 1 个 ElfKnight；`?foes=full` 追加第二个 ElfKnight + 远程 salamander。
  巡逻/受击后退/包夹上限/投射物已实现；投射物只与玩家/场景边界判定、命中接粒子池，
  不与台基/其他敌人碰撞，敌人之间不互伤。
- 玩家死亡进入 K.O. 演出（淡黑 → 1s 回起点满血 → 淡出），震屏已接入；
  K.O. 为原地重置而非关卡重载，震屏未做冲击方向/衰减调校。
- 跨动作切换已加 6 帧交叉淡入 + 逐层形变匹配；层身份/UV 级别的形变未做，极快连切可能短暂双影。
- `color`（顶点色/fog 色）未应用；`animated:true` 的场景层取第 0 帧。
- 场景 `parallax` 是几何启发式估计。
- 实时 60fps 未在真机 GPU 验证（本环境只有软件光栅）。

---

## 9. 下一步优先级（建议）

**P0（把切片变成"一关"）**
1. `.osb` 布局解析：引用表 → 多 rig 拼装已完成（docs/08），运行时也已加载
   area01_01/area03_03（各 59 层）。表后 payload 已解析（docs/12）：590/590，
   含 stage 空间的传送点门线/道具坐标/15495 条地面折线。**仍缺** stage ↔
   各 rig 局部坐标的 placement（payload 无 rig 放置变换）；拿到前不引入
   `chunks[]`，也不把 stage 坐标当 scene 坐标渲染。
2. ~~平台/地面碰撞 + 重力。~~ **已完成**；剩余：`platforms[]` 标注。
   docs/12 的地面折线是 stage 空间，接入前同样缺 stage ↔ scene 映射。
3. ~~敌人 AI 深化。~~ **已完成**；投射物命中/出界已接粒子池。剩余：
   投射物与台基/其他敌人碰撞、敌人编组与出生点数据化（spawns 契约）。

**P1（内容与手感）**
4. ~~跨动作交叉淡入。~~ **已完成**，并补上逐层形变匹配（2026-12-11）。
   仍缺：s7 完整旋转矩阵、sa 跳转、层身份/UV 级 morph、层 flags/colorize。
5. **已完成**：多敌人编组演示、击破粒子/闪屏/震屏、K.O. 演出、合成音效占位。
6. 帧比对基线：Vita3K 同帧截图 vs 运行时截帧（`frame_compare` 已就绪，缺基线素材）。

**P2（系统）**
7. 音频：`.awb/.acb` → opus（体积 22.4%，见 docs/02）。
8. 文本：`.txt/.fms` 剧情 → 结构化 + 中文（汉化真相见 docs/02 第四节）。
9. 打包：角色/场景按章节切分流式加载（移动端）。

**并发边界（已验证可行）**
- 数据侧（`tools/` + `data/`）：可以在多个 Agent 间并行（角色烘焙、场景导出、音频、文本）。
- 引擎侧（`src/`）：**必须单线**（同一批文件），由一人主控。
- 校验工具（`tools/` 新文件）：可并行。
- 文档（`docs/`、根目录簿记）：最后统一收，避免多人抢同一文件。

---

## 10. 纪律提醒（来自 AGENTS.md）

1. `data/` 与一切游戏文件**永不入库**；不要 `git add -f` 绕过。
2. **先取证再实现**：结论必须有实测输出（文件清单/magic/字节分解），不写"据说"。
3. 不公开发布任何资产或转换产物，只分享工具与解析代码。
4. 文档跟着结论走：新发现进 `docs/`，结构变更更新 `INDEX.md`。
5. 改动分级：顺手小错直接改并汇报；结构重排、批量删除、外发先问。

---

## 11. 接力第一天建议动作（按顺序）

- [ ] 读 `AGENTS.md` / `README.md` / `docs/00` / 本文件。
- [ ] `verify_bake --strict` + `accept_playable`（确认基线绿）。
- [ ] 浏览器打开 `src/index.html` 亲手玩 30 秒（走位/连段/格挡/击破）。
- [x] P0-2（物理碰撞/重力/边界/镜头）已完成（主控，2026-12-11）。
- [x] P0-3（敌人巡逻/受击后退/包夹上限/投射物）已完成（主控，2026-12-11）。
- [x] P0-1（.osb 拼装 + payload）与 P2-7/8 已完成（数据侧，2026-12-11）。
- [x] `docs/11-对齐复审.md`：6 CPK/9748 条、8 烘焙产物、4 场景、文本/音频 0 差异。
- [x] `docs/13-资产分类.md`：22 类 / 9748 / unknown 0；`.oeb`/`.orb` 已识别。
- [x] `docs/14-oeb与orb解析.md`：1087/1087 `.oeb` + 52/52 `.orb` 零失败；
  unit/wave 记录、class id、舞台坐标与 `scene_spawns.json` 已导出（数据侧，2026-12-11）。
- [ ] 数据侧产物回收后：platforms[] 标注；stage↔rig placement 未解，暂不合并 chunks。
- [x] P1-4（交叉淡入 + 逐层形变匹配）已完成（主控，2026-12-11）。
- [x] P1-5（击破特效/音效、K.O. 演出、震屏）已完成（主控，2026-12-11）。
- [ ] 下一个引擎侧候选：多主角/敌人接入（data/web 已有 5 主角 + 12 敌人，
  docs/28）、字体/文本渲染（docs/29 契约）、next_scene 关卡流程。
