# 《奥丁领域 Leifthrasir》Web 移植交接

更新于 2026-12-14，适用于这台 Mac 的本地工作区。接手先读本页，再读 [开发约定](AGENTS.md)、[README](README.md) 和 [讨论日志](docs/00-讨论日志.md)。

**v2.3（2026-12-14）**：移动端零瑕疵封板（`docs/139` §7）。修 4 处 v2.2 目视抽查残留：
① 三端隔离——HUD 直点 / 书签扣 / 小地图触摸时 `InputMode.note("touch")`，道具环/技能轮/
暂停关闭按 mode 分派（touch=點擊返回、keyboard=Esc 返回、gamepad=手柄图标），PC 键帽不再
泄露到手机端（补自动化断言防回流）；② 操作设定弹窗——底缘 padding 34px + 动态滚动渐隐、
backdrop blur 14px 消除背板透字、触屏模式首屏触屏说明 + 畫質 + 触控键位、Xbox 键表收
折叠 `<details>`；③ 胶囊绘本化——暖黑羊皮纸 + 金丝描边 + 单色描金 SVG 线描图标，去 emoji。
五卷并发走 SV1 远程（`ODIN_REMOTE_HOST=sv1-win`）。截图 `artifacts/screenshots/v2.3-mobile-polish/`。

**v2.2（2026-12-14）**：香草社原版魔素星環印章与零遮挡 HUD（`docs/139`）。触控战斗章
不再用素圆汉字：运行时从 `data/web/menu/SKILL_COMMON/0.webp` 一次性预裁切（Canvas，
blob URL，**0 新增入库图片**）出 360° 雕花 PSYPHER 环、四色原版魔环（格温青/科尼利厄斯金/
梅塞德丝翠/薇尔薇特与奥斯瓦尔德洋红）与手绘双剑/羽翼/骑士盾/宝箱/魔导书。黑底魔环按亮度
转真 alpha 并加圆形羽化。右上角彻底解放：旧 `#pause` 黑块隐藏、`⚙` 与 `物/術` 素圆移除、
小地图按 800×448 原面完整可见且本体直点开全图；`物/術` 保留 id 改为底缘 42–44px
宝箱/魔导书微章。LV 盾徽正下方新增 `◆ 選單 · 設定` 书签扣（44px 命中带），进入原生暂停，
画质三档与键位在「操作設定」页（该标签此前被 `pointer-events:none` 挡住，触摸不可达，已修）。
HP 血条 / PP 魔晶区改为 HUD 实体直点（命中框来自 hud.js 实测绘制矩形）。`閃/擋` 合一：
<180ms 无敌闪避、≥180ms 持盾、松手收盾（网页适配 B；键盘/手柄不变）。新增
`tools/accept_seal_hud.mjs`；原生 UX/touchpad/mobile/hud/quality/playable 58/58/finale 5/5/
village_audio 全绿，五卷并发结果见 STATUS。截图 `artifacts/screenshots/v2.2-grimoire-hud/`。

**v2.1（2026-12-14）**：极限瘦身与绘本光影（`docs/138`）。先修阻断缺陷：提交版
`tools/play.py` 丢失 v1.5 的 gzip_static，新进程下 1769 个 gz-only JSON 全 404；
现为 raw→`.json.br`（br）→`.json.gz`（gzip），selftest 覆盖。1769 个动画/场景 JSON 全部转
brotli q11/lgwin24，**字节级全等 1769/1769**，121.42→56.11 MiB；`data/web` **552.69→488.45 MiB
（-11.6%）**。音频与 WebP **均未动**（用户拍板零音质/画质损失；≤230 MiB 因音频 11.44 h/315.84 MiB
需 ~19 kbps 而不可达）。新增 `atmosphere.js`：balanced/storybook 的 8 路上限光池 + 角色柔光 +
屏幕空间空气透视 + 单 DrawCall 粒子，总 +2 draw，P95 16.8 ms，eco 零开销。
DrawCalls 归因修正：战斗房 541 层中 117 层是动画层，静态合批默认**不改变行为**
（与 HEAD 逐像素 0 差异）；`?quads=1`/`?array=1` 仅实验入口，`<55` 需另做动画层合批。
门禁 touchpad/controls/mobile 60.2fps/native UX/playable 58/58/finale 5/5/village_audio/
scene_memory/五卷 5/5 全绿。

**v2.0（2026-12-14）**：渲染降载与绘本画质（`docs/137`）。`anim-player` 材质池化 +
动态 Sprite Quad 合批（战斗 10 敌 DrawCalls **438→171，-61%**；子代理同环境 326→40），
60Hz 逻辑不变、90/120Hz 渲染插值（`render-interp`）+ eco 空闲跳绘；新增
RCAS + 暖调 bloom 后处理与 `eco/balanced/storybook` 三档（`odin.quality.1`，
`resize` 按档位 DPR 1.25/1.5/2.0）；右上恢复 `⚙` 入口，`操作設定` 卡片首行切画质，
打开自动暂停。触控精装为金丝琉璃 + 五主角魔晶色（`book-theme`）、真实技能/水果图标、
书签胶囊。A/B：pass-through 99.807% 像素一致，storybook 高频 +17.4%；全量门禁
native UX/controls/playable 58/58/finale 5/5/village_audio/mobile 60.1fps/五卷 5/5 全绿。

**v1.7（2026-12-14）**：触控层动态情境与人机工学终版（`docs/136` §5）。
魔素 `吸/灌` 合一为 1 颗 44–52 px 槽（无目标 0 占位）；战斗房出现双行快捷技能球
（简称 + PP/`%`）与满槽琥珀 `狂`；安全村落/无敌人房自动卸载 `挡/闪/技`，
仅留 `攻/跳`、`物/術`、世界直点与胶囊；HP<35% 且背包有食物时右侧浮现
`🍎 芒果 +50HP` 救急胶囊，单点走真实进食路径。键位改为 `跳` 282°（`攻` 正上方）、
`闪` 225°、`挡` 185°，`攻` 距右/底 26–44/22–38 px 内缩；全部 ≥44 px。
材质改为暗玻璃 + 羽化淡金边 + 常态 0.61 透明度，按下泛金光。
`BERSERK` 键位提示随 `InputMode` 显示 `狂`（触屏）/`RB + Y`（手柄）/`R`（键盘）。
验收 `accept_mobile_native_ux` 扩展并全绿；controls/playable 58/58/finale 5/5/
village_audio/mobile 25 房 60.1 fps/五卷并发全 PASS。

**v1.6（2026-12-14）**：触控层改为原生手游范式——左手隐形浮动摇杆、右手 4 战斗键、
`吸/放/狂` 情境显隐、右上只留 `術/物`（暂停用原生 HUD）；非战斗态统一
`setOverlaySuspended` 零遮挡；世界实体直点 + 悬浮交互胶囊（`docs/136`）。
`accept_finale`（5/5 场）与 `accept_village_audio` 两项遗留红测转绿；新增
`tools/accept_mobile_native_ux.mjs`。`data/web` 仍为 601 MiB（不再压缩音频、角色贴图 q92）。

**v1.5（2026-12-14）**：三态输入（键盘/触控/手柄）与右拇指扇形触控、可拖拽自定义键位（`docs/135`）；
`data/web` 由 2326 MiB 压到 **612 MiB**（-73.7%）：PNG→WebP、WAV/MP3→AAC、大 JSON→`json.gz`
gzip_static、转换后重建硬链接（`docs/v1.5-compression-report.md`）。五卷并发回归
97/132/99/118/90 房 **5/5 PASS**；移动仿真 25 房 60.2 fps。

**v1.0 准毕业（2026-12-14）**：sv1-win Intel Iris Xe/D3D11 硬解 Edge 完成 final5 串行 + audit：536 房 / 226 战 / `lifts: []` / 204 独立剧情 / 30 结局；五卷并发 5/5 PASS；专项套件覆盖投掷药瓶、道具、存档、菜单、战斗与种植。Vita3K 原版对照仍只覆盖首段。

[启动和操作](#从本机启动) · [最近修复](#最近修复与验收) · [下一轮建议](#下一轮建议) · [历史记录](#既有流程和历史验收) · [数据维护](#数据维护) · [只读检查](#只读检查) · [浏览器验收](#浏览器验收)

## 先确认工作区

- 当前分支 `main`，最新提交 `013f272` 是 **12 月 12 日的交接**。12 月 13 日交接时有 39 个已跟踪文件修改、356 个未跟踪文件，暂存区为空。本文本身也在工作区。单独检出这个提交会丢失后续进度，单看 `git diff` 也会漏掉新增模块、测试和文档。保留现场，不要执行 `git clean` 或硬重置。
- 本机来源为用户提供的 PSV 日版 `PCSG00524` Refined 版 VPK 和补丁。`data/dump/vpk/eboot.bin`、六个 CPK 的解包结果 `data/dump/cpk/` 及 Web 数据 `data/web/` 已在本机。没有单独的 PKG 供哈希比对。版本依据与原版实测见 [109](docs/109-原版首流程对照.md)。
- `data/`、游戏文件、转换产物、画面、音频和第三方工具均不入库、不外发。仓库重排、批量删除和外发先问。保持原版界面、菜单层级与交互意图，单独说明网页键位和辅助操作。
- **电脑优先，手机只支持横屏。** 竖屏显示旋转提示并阻断玩法与声音。手机与手柄目前只有浏览器模拟记录，未做真机验收。本次不连接手机。

```sh
git status --short --branch --untracked-files=all
git log -1 --oneline
git diff --stat
git ls-files data
```

最后一条应无输出。若缺少 `src/js/item-motion.js`、`src/js/bodies.js`、`tools/accept_menu_keys.mjs` 或 [130](docs/130-菜单与键位.md)，先确认工作区是否完整。

## 从本机启动

在仓库根运行下列命令，或双击 `启动游戏.command`。使用支持 WebGL 的浏览器。本机数据齐全时无需重建。

```sh
python3 -I tools/play.py --open
```

1. 保留服务终端，打开[本机入口](http://127.0.0.1:8765/src/)。启动器只监听回环地址，可复用同版本服务，结束时用 Ctrl+C。不要假定旧的 8765 或调试浏览器仍在运行。
2. 看启动动画，按 Enter 进入标题，选 NEW GAME。阁楼按 ↓ 拿书或抱猫，左右走动，按 ↑ 回椅子坐下确认。书开启对应故事，猫打开已见剧情回顾。取消回顾后仍坐着抱猫，按 ↓ 放猫，再按 ↓ 起身。
3. 首次读书先播开篇，进入教学、战斗、采果和难度选择。首间 SKILL 按原版锁定。首次从门进入章末房间播放战前演出。读书过章先播尾声，再到据点，选定世界图主目的地后播下一章开篇。剧情中 Enter 打开跳过选项，Esc 跳过当前连播组。
4. LOAD 按角色选进度，回阁楼拿书继续。全角色选章、自由探索、练习和场景浏览在[调试书架](http://127.0.0.1:8765/src/?menu=1)。调试时用隔离浏览器，直接选章可能改变该角色进度。主机名、端口、浏览器配置不同会使用不同的存档空间。

### 当前默认键位

| 场景 | 键盘操作 |
| --- | --- |
| 移动与冲刺 | 方向键或 WASD。同向 250 毫秒内按两次，第二次按住才冲刺 |
| 战斗 | J 攻击，空格跳跃，K 或 Shift 格挡，L 回避。Q 看技能列表，C 施放已设置的技能 |
| 拾取与平台 | S 或 ↓ 下蹲拾取，金币自动收取。按住下方向再加空格下穿单向平台 |
| 道具环 | I 开环，Q/E 切换非空类别，F 使用或确认，K 取消。支持批量操作时 J 追加 |
| 互动和暂停 | W/S 或 ↑/↓ 切换目标，F 互动或过门。Esc 暂停，↑ 两次到 OPTION |
| 正式菜单 | 方向键和 WASD 均可导航，单列用上下。支持翻页的菜单默认 Q/E，可在 OPTION 改键 |

本机说明书第 10、30 页使用 L/R 翻页。Q/C 来自旧网页映射，现已拆开战斗与菜单绑定。旧存档若把 E 设为攻击，优先保留攻击，翻页键看实际提示。`odin.settings.1` 下的 `keys` 和 `pages` 分开保存，房间和教学分别用 `odin.room.1.<hero>`、`odin.tutorial.1.<hero>`。调试浏览器 `?browse=1` 仍用原快捷键。完整键表与参数见 [运行时说明](src/README.md) 和 [130](docs/130-菜单与键位.md)。

## 最近修复与验收

下表为 12 月 13 日开发记录。专项会使用隔离档、指定房间或调整初始背包，覆盖边界见各条链接。运行时代码均在 `src/js/` 下。

| 玩家反馈 | 当前行为与复测证据 | 实现与依据 |
| --- | --- | --- |
| 教学房两端被顶起，SKILL 不响应或越界，暂停左边漏底 | 修正侧墙与地面判定、技能树导航及说明框、暂停背景与点击区。四间教学房走过 4,204 个移动步，另测小尺寸横屏和热缩放 | `game.js`、[124](docs/124-教学房碰撞与技能菜单.md)、[125](docs/125-转场与战斗操作.md) |
| 进出房间与章节衔接 | 进出分别取转场轨道，四组共 12 轨。复测慢载、失败恢复、五人序章和关德琳第四章 76 至 83 的十房钥匙支路 | `portal-wipe.js`、[125](docs/125-转场与战斗操作.md) |
| 连击、格挡和组合输入 | 核过五人 47 条攻击记录，补 54 个防御片段。区分点按、长按和方向组合。再次按下可触发命中提前接招，长按自动续段和 F 过门是网页保留操作 | `commands.js`、`combo.js`、`guard.js`、[126](docs/126-防御动作.md)、[127](docs/127-连击与命中判定.md) |
| 缺少拾取、食用与喝药的动作和声音 | 下蹲、转身、起身、道具环、进食、饮用、举瓶和手持物已接入。五人专项检查扣物、血量、保存、声音和施效前重载 | `item-motion.js`、`loot.js`、`action-audio.js`、[128](docs/128-道具动作数据.md) |
| 地面敌人重叠、贴身挥空 | 读出 183 条体宽记录，按体宽处理地面间距。薇尔贝特与骑士同坐标或差 5 可命中，远距仍会落空。挤压与攻击框分别计算 | `bodies.js`、`enemy.js`、`techniques.js`、[129](docs/129-近身碰撞与命中.md) |
| 菜单 WASD 失效、翻页与技能冲突 | 复测键位冲突、改键后重载、装备、音量、道具环、商店和书柜。奥斯瓦德与薇尔贝特实测单按 S 留在原层，加跳跃可下穿 | `settings.js`、`options.js`、[130](docs/130-菜单与键位.md) |
| 连续新档走查中断：进食/盾/野外波/落穴/突刺/预算 | 五卷 97/132/99/118/90 房 `PASS`；终焉 5 轮 25 战与两份片尾；`PASS story 204 / 30 flags`。resume 链已验，正式 fresh + 审计复跑中 | `tools/walk_reading.mjs`、`playtest_farm.mjs`、`playtest_door.mjs`、`walk_ending.mjs`、[131](docs/131-连续走查与回归修复.md) |
| Volkenon Area08 分段接缝被当实体墙，Oswald 第七章唯一向前的门不可达 | 只排除「同 x、正反重复、零厚、全高」成对 type-2 面；181→169 通过，`area08_14/18` 同类结构一并处理 | `src/js/campaign.js`、[131](docs/131-连续走查与回归修复.md) |
| 敌方 AI 仍用网页近似 105/720/1.5s | PATCH1 `DbReg` 导出 86 条；`attackRange=RANGE_S`、`chaseRange=RANGE_L`、`chaseSpeed=MOVE_SPEED×60`（MOVE_SCALE=1.0）；冷却保留 web-TODO。五卷并发 5/5 PASS | `tools/probe_enemy_ai.py`、`src/js/enemy.js`、[132](docs/132-敌方AI数据与取证明细.md) |
| 连续切房 RSS 涨到 3.85 GB | 30 场景检查：textures 24、geometries 216、GC 后 heap 154→160 MB；`sfx.js` 解码缓存加 64 条上限 | `src/js/sfx.js`、`tools/check_scene_memory.mjs`、[134](docs/134-切房内存与显存.md) |
| 野外波只穿越，战斗/经验无覆盖 | 新增 `accept_field_battle.mjs`：Area01_01 4 杀 +400 XP、Area06_a_05 4 杀 +4 XP；fieldChest 随机未生成 | [131](docs/131-连续走查与回归修复.md) |
| THROW/DUMP 道具无法使用 | item id 分派、subtype 参数、持续时间/数量/威力字段已取证；投掷物生成与 `+0xd44` 伤害公式仍缺，保持提示且不扣物 | [133](docs/133-投掷与特殊道具效果.md)、`logs/decisions.md` D32 |

**沿途战斗看 [129](docs/129-近身碰撞与命中.md) 的后续结果。** [124](docs/124-教学房碰撞与技能菜单.md) 中旧自动打法失败，更新测试输入后，关德琳 31 → 30 清掉 5 只，柯涅利乌斯 129 → 130 清掉 10 只，均验过重载及实际出口。梅赛德丝 131 仅验破蛋、增援、掉落、读档和出口，未测全灭。一级直接进后期地图的耗时不能代表沿卷成长。

### 本轮证据怎么读

- `node tools/accept_playable.mjs` 本轮多次复跑均为 **58/58**（最近一次在 AI/内存改动后）。`python3 -IB tools/verify_alignment.py --native --check bake` 为 **1/1**，仅覆盖烘焙项。下方完整命令清单用于按需复测，不能据此认定 `--all` 已在最新版本通过。
- **连续新档已两次锁绿**：`20261213-final3` 与 `20261213-final4`（进行中/见日志）均为 536 房、226 战、27 锁、6 箱、48 据点、35 世界图、`lifts: []`、终焉 25、`PASS story 204 / 30 flags`。原始日志在 `artifacts/logs/`，事件在 `artifacts/evidence/`。
- 本次交接重新跑过启动器自检、菜单键位单测、离线碰撞、体宽与连击探针、道具和动作音频核验。五位角色共 110 个道具动作、9,181 帧，22 种瓶身共 174 份变体包。严格检查覆盖 174 份瓶身动画包，五个角色 JSON 另由 `bake_item_actions.py --verify` 比对。物品表的 98 条分派记录包含占位项，不能当作可用道具数。
- 喝药先过开瓶第 27 帧，再等 45 帧，牛奶等 90 帧。专项在开瓶第 26 帧重载，核对库存和血量未变。开瓶声验 Web Audio 实际启动，拾取与角色音符验事件计数，未做扬声器听感对比。本机可打开 `data/work/review-20261213/items/index.html` 看十张对照图。
- 逻辑帧为 60 Hz。`window.__test` 下可查 `itemMotion()`、`inventory()`、`sfx()`、`audio()` 和 `advance(1,false).enemies` 中的 `contact`。`advance` 会推进游戏，取证时用隔离档。旧数据若喝药瞬间结算，先看[数据维护](#数据维护)。

## 下一轮建议

1. **连续新档（已完成，等待 final4 复核）。** `node tools/walk_reading.mjs --all-books` + `node tools/audit_reading.mjs "<目录>"` 已两次通过，要求 `PASS five books and ending continuous` 且 `lifts: []`。`--resume-from` 只用于续跑定位，恢复档单独记录。
2. **补尚未接入的道具效果（证据已到一半，运行时阻塞）。** item id 分派、subtype 参数、持续帧/数量/威力字段已取证（[133](docs/133-投掷与特殊道具效果.md)）；投掷物生成/落地与 `+0xd44` 的最终伤害公式仍缺。当前 THROW/DUMP 保持提示且不扣物（D32）。下一步追投掷物构造点，或先做可复用的 Vita3K 战场存档再动态断点。
3. **做同帧、同输入、同场景的原版对照。** 优先测转场选择、受击和破防、近身与空中回避、群体挤压、首领叠层、人物与场景融合、脚步和 BGM。当前仍有矩形命中近似及网页衔接选择。脚步音量并发测试曾漏测首步，单跑两次通过，原因未定。再看落穴、飞行追击、早期伤害、剧情与对白、存档槽和二周目交易。
4. 可将场景、文本、音频和角色数据分开核验。运行时同一文件由一人整合，回收各专项的命令、观察结果和剩余差异。更新对应 `docs/`，有结构变化再更新 `INDEX.md`。

## 既有流程和历史验收

以下数字对应不同阶段，不可累加。**773 步是资源顺序，909 个舞台是房间图，469 幅是场景清单，536 次进房含折返。** 先按需要选择相应记录。

- 新档教学已接入练习、战斗、采果和难度选择。具体顺序与存档见 [114](docs/114-序章教学.md)，对话和动画分别见 [112](docs/112-剧情暂停与过渡.md) 与 [113](docs/113-对话框.md)。
- 弩箭、狂暴和新攻防结算见 [118](docs/118-狂暴化.md) 至 [123](docs/123-梅赛德丝射击声音.md)。整卷通过记录早于这次数值改动。直接指定后期关卡会以低等级进场，飞行专项在隔离档用关卡等级，和自然成长的全书走查分开记录。
- [旧版整卷走查](docs/76-整卷走查.md) 与 [后续启动至终焉验收](docs/59-启动至终焉验收.md) 分属不同阶段。后一次的连续新档通过 536 次进房、226 场封门战斗、27 处锁、6 处钥匙箱和两版片尾。终焉另计 25 场，剧情验证起播并拖至末段。五卷 46 扇锁用隔离分章另测。旧五卷房间存档按血量比例升级。
- [战斗封门](docs/107-战斗封门.md) 和 [沿途敌人](docs/108-沿途敌人掉落.md) 区分沿途遭遇、触发战与入场即封门。旧版 306 场的计数含 80 次额外封门。19 处落穴均允许直接下落，其中 7 处有敌人。首关和另外 8 个教学房使用 Tutorial.orb 另取的 17 条入口。
- 新镜头与菜单见 [110](docs/110-玩家镜头.md)、[111](docs/111-暂停和选项.md)。旧进度独立于 `odin.settings.1`，浏览器级音量、键位和显示的验收用 `accept_settings.mjs`。
- 战场按 M、P、方向、F 选点传送，K 取消。站在亮起的绿门边可按 ↑。原包 192 个检查点和 2,379 条门记录的复核见 [104](docs/104-检查点.md)、[105](docs/105-战场地图.md)、[106](docs/106-入口高度.md)。19 个落穴自动过门。用 `?guide=1` 可常显导航文字。
- [据点出发与钥匙门](docs/98-据点出发与钥匙门验收.md)。正式读书模式使用原章首入口、据点、世界图和门锁。按住 ↑ 再按 F 开钥匙环，确认后再按 F 过门。旧档保留已访问的房间。
- [普卡村与战斗结算](docs/96-普卡村与战斗结算验收.md)。清场确认评级，再攻击宝箱。世界图通过入口或两次 M 进入，J 选择已开放的普卡村。进店坐下，F 确认，K 选择离开。
- [场景静态变换](docs/90-场景静态变换.md)。从 466 个 kind9 场景的 OSB 补回 381 个场景、15,300 个实例的旋转或斜切。两处雪山黑楔用 Web 版同机位开关变换复查，仍缺原机同帧基准。
- [商人交易与道具箱](docs/89-商人交易与道具箱.md)。按 F 与商人交谈，翻完对白进入商店。普通商品交到地面后按 ↓ 拾取。道具箱可单独打开，五卷读完可跨卷存取。
- [种植](docs/77-种植.md)、[生长和动物](docs/78-种植规则.md)、[道具环与播种](docs/79-批量播种.md) 已接入房间存档。用 I 开环，Q/E 切类别，F 单播，J 追加，K 撤回，F 确认。落地后用 B 释放魔素。若已有本机采集结果，直接打开 `data/work/review-20261212/attic/index.html` 查看三段视频与 44 张图。该目录不随仓库分发。
- [菜单](docs/49-标题阁楼与暂停菜单.md) 与 [分层验收](docs/51-场景分层与画面验收.md)。先读 [配乐](docs/46-BGM.md)、[步态](docs/47-步态与脚步.md)、[战斗界面](docs/48-战斗界面.md)、[场景多轨](docs/50-场景多轨.md) 再动相关模块。重建场景后要刷新舞台分层、轨道分片和雷达。旧图层数仅含主轨。
- [此前验收与差异](docs/45-动作与演出验收.md)。五位主角、13 套普通敌人、17 套章末角色改用多轨，109 条动作和交互音效。旧剧场 187 个条目，现增至 209 个，另有标题待机演出与两套片尾。本机可选简中字幕未入库，缺失时用日文。
- 之前交接的 773 步按资源列表排列。章内 738 个相邻跳转里 443 个没有直达门。`?route=` 和 `route_walk.mjs` 仅用于回放与资源切换回归。
- `?campaign=` 读取 35 章的 ORB 房间图，909 个舞台、902 对门相互连接。845 个舞台可从对应入口沿门抵达，另有 35 个 HOME 通过暂停页往返。另 29 个为 13 个据点的直接邻居，均有具名回程门。按房间取 OEB，不再混入同图其他章节的敌人。
- 据点出发及门锁接入前的桌面五卷走查为 399 个主线路线房间、244 场战斗（含 35 场章末与 2 场滚屏飞行战），推荐路线未触发辅助过门。空中操作、过门变更和读档证据见 [docs/85](docs/85-空中动作与飞行关验收.md)。另有 9 个教学房、5 次插入教学与 5 轮终焉。剧情先检查实际起播，再拖至末尾。下列旧数据仍留作历史对照。
- 早期桌面自动走查五条推荐路线，从各自首章到第七章完成页，399 次进房、131 场战斗含 35 场章末战。26 次高差过大时经辅助升降。使用游戏固定步长、键位与门按钮，无直接定位、击杀。扩展走查覆盖 845 个章内节点、35 个据点、29 个据点邻居，合计 909 个舞台，262 场试验战斗、75 次辅助升降。两轮数值不能相加。分项证据与限制见 [docs/34](docs/34-章节模式与平台验收.md)。
- 249 处 NPC 事件引用、777 句对白、245 处有语音，200 处已有对应角色。章末由 OEB RoundClearBoss 位指定。敌人数量、等级、HP 和击杀经验已读表，部分位置、AI、伤害和章节衔接仍有适配。原机逐帧基线仍缺。
- 早期还做过常速键鼠、存档故障、输入和旋转测试。macOS WKWebView 五人首章进入及移动通过，软件光栅结果不能作为真机帧率。

## 数据维护

### 旧库更新与缓存

如果只缺本轮道具动作，先确认五人角色、拾取、种植和原声音索引已经生成，再依次执行以下两步。缺包时旧目录会走即时结算，容易被误判为动作代码失效。若还缺防御动作和转场，先按下方清单刷新 `bake_drama_ui.py` 和 `bake_techniques.py`，最后再做动作音频。

```sh
python3 -IB tools/bake_item_actions.py
python3 -IB tools/bake_action_audio.py
```

接着用下方只读检查核对。`src/js/game.js` 当前默认数据版本 `20261213-item3`。重新生成数据后同步更新 `V`，再强制刷新页面。临时绕缓存可用 `?v=…`，已有参数时追加 `&v=…`。

### 按依赖刷新已有库

先确认 `data/dump/cpk/`、`data/dump/vpk/eboot.bin` 与 `data/web/` 的基础角色、场景、物件和字体。基础构建见 docs/06、26、27、28、29、32。下列为已有本机库上的分层刷新，不能从空目录直接运行。先做只读核验，按改动范围重建。

```sh
# 仅修改 kind9 场景生成器时重建基础库，耗时较长
python3 -I tools/osb_stage_scene.py --all --workers 6
python3 -I tools/stage_library.py
python3 -I tools/dedupe_textures.py
python3 -I tools/build_routes.py

# 在已有场景和文本基础上补充章节数据
python3 -I tools/stage_library.py --refresh-portals
python3 -I tools/stage_motion.py
python3 -IB tools/stage_affine.py
python3 -IB tools/bake_surfaces.py
python3 -I tools/stage_tracks.py
python3 -I tools/build_routes.py --graph
python3 -I tools/story_events.py
python3 tools/bake_bosses.py --workers 4
python3 tools/bake_npcs.py
python3 -I tools/bake_heroes.py
python3 -I tools/bake_heroes.py --foes
python3 -I tools/bake_footwork.py
python3 -I tools/bake_hud.py
python3 -I tools/bake_menu.py
python3 -IB tools/bake_drama_ui.py
python3 -IB tools/bake_dialogue.py
python3 -IB tools/bake_difficulty.py
python3 -I tools/bake_boot.py
python3 -I tools/bake_archive.py
python3 -I tools/probe_movement.py
python3 -I tools/bake_finale.py
python3 tools/bake_foes_extra.py --jobs 4
python3 tools/bake_growth.py
python3 -IB tools/probe_attack_rates.py
python3 -IB tools/bake_flight_stages.py
python3 -IB tools/bake_shooters.py
python3 -I tools/bake_techniques.py
python3 -IB tools/bake_powers.py
python3 -IB tools/bake_phozons.py
python3 -IB tools/bake_skill_ring.py
python3 -IB tools/bake_shops.py
python3 -I tools/bake_loot.py
python3 -IB tools/bake_prices.py
python3 -I tools/bake_ring.py
python3 -IB tools/bake_mix.py
python3 -IB tools/bake_transmute.py
# 以下需要先完成 docs/36 的音频导出
python3 -I tools/audio_export.py --reindex
python3 -IB tools/bake_shop_ui.py
python3 -IB tools/bake_cooking.py
python3 -IB tools/bake_garden.py
python3 -IB tools/bake_item_actions.py
python3 -IB tools/bake_seed_pallet.py
python3 -IB tools/bake_attic_audio.py
python3 -IB tools/bake_action_audio.py
python3 -I tools/bgm_map.py
python3 -I tools/drama_export.py --workers 4
python3 -I tools/bake_story_flow.py
python3 -IB tools/bake_village.py
python3 -IB tools/bake_cafe.py
python3 -IB tools/bake_village_art.py
python3 -IB tools/bake_battle_pay.py
python3 -IB tools/bake_ranks.py
python3 -IB tools/bake_reward_chest.py
python3 -IB tools/bake_locks.py
python3 -IB tools/bake_camera.py
python3 -IB tools/bake_portal_art.py
python3 -IB tools/bake_checkpoints.py
python3 -IB tools/bake_map_icons.py
python3 -IB tools/bake_arrivals.py
python3 -IB tools/bake_battle_locks.py
python3 -I tools/bake_levels.py
```

- 本机首批曾烘 467 幅，清单实际启用 466 幅 kind9，加保留的 Area30、area04_a04、area10_05 共 469 幅。保留原库，补充视差、地面、纹理哈希和 63 条旋转轨道。整库重烘后补充轨道可能内联，旧混合出生记录也会变化。
- 章末与 NPC 烘焙器读取本机注册表，需 Capstone。音频另按 [docs/36](docs/36-音频接入.md) 运行，依赖 vgmstream-cli 和 FFmpeg，运行时只需浏览器。现有文件普通核验可用 Python 标准库。
- `tools/play.py` 只开放 `src/` 和 `data/web/`，支持 gzip、条件请求与音频 Range。无需把 dump、工具和整个仓库暴露为静态站。`scene-loader.js` 对当前场景与一个预读目标按纹理哈希复用引用，退出释放。单一场景的 JSON 仍须完整解析。
- `enemy_arrange.py` 的接口是两个位置参数，不能传 `--selftest`。旧脚本曾将误参数当成空目录，覆盖两个中间索引。已恢复并复核。当前版本拒绝未知参数和空来源，复测返回 2 且两个文件的 SHA-256 不变。

## 只读检查

本次交接复核了下面这组命令。`probe_bodies.py` 需要当前 Python 环境能导入 Capstone。其余命令可按排查对象分开跑。

```sh
python3 -IB tools/play.py --selftest
node tools/accept_menu_keys.mjs --unit
node tools/accept_bodies.mjs --offline
python3 -B tools/probe_bodies.py --verify
python3 -IB tools/probe_combo.py --verify
python3 -IB tools/verify_bake.py data/web/item-actions --strict
python3 -IB tools/bake_item_actions.py --verify
python3 -IB tools/bake_action_audio.py --verify
```

全库与其他专项按需选跑。只核对烘焙时将 `--all` 换成 `--check bake`。

```sh
python3 -I tools/verify_alignment.py --native --all
python3 -I tools/verify_bake.py data/web --strict
python3 -I tools/stage_library.py --verify
python3 -I tools/stage_motion.py --verify
python3 -IB tools/stage_affine.py --verify
python3 -I tools/stage_tracks.py --verify
python3 -I tools/bake_footwork.py --verify
python3 -I tools/bake_hud.py --verify
python3 -I tools/bake_menu.py --verify
python3 -I tools/bgm_map.py --verify
node tools/check_footwork.mjs
python3 -I tools/build_routes.py --verify
python3 -I tools/build_routes.py --graph --verify
python3 -I tools/audit_routes.py
python3 -I tools/story_events.py --verify
python3 -I tools/bake_bosses.py --verify
python3 -I tools/bake_npcs.py --verify
python3 -I tools/bake_heroes.py --verify
python3 -I tools/bake_heroes.py --verify --foes
python3 -I tools/drama_export.py --verify --workers 4
python3 -I tools/audio_export.py --verify
node tools/check_campaign.mjs
node tools/check_village.mjs
node tools/check_battle_pay.mjs
node tools/check_reward_chest.mjs
node tools/check_keys.mjs
node tools/check_map_icons.mjs
node tools/accept_arrivals.mjs --offline
python3 -IB tools/check_title_timing.py
node tools/check_shops.mjs
node tools/check_map.mjs
node tools/check_rooms.mjs
node tools/audit_terrain.mjs
node tools/hitbox_check.mjs
```

`--native` 在临时目录用 cc 构建仓库中的 CRILAYLA 复核器。省略该选项走较慢的 Python 校验。`--verify --registry` 可在有 Capstone 时重读角色绑定。核验音频实际时长另加 `--check-lengths` 并配置 FFmpeg。

## 浏览器验收

终端一保持 `tools/play.py` 运行。终端二用专用临时配置目录启动浏览器。以下为 macOS Edge 示例，先确认 19327 空闲，换端口时同步改 `ODIN_CDP`。测试后在此终端用 Ctrl+C 结束该进程。

```sh
"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" --headless=new \
  --user-data-dir="$(mktemp -d)" --no-first-run --remote-debugging-port=19327 \
  --enable-unsafe-swiftshader --use-gl=angle --use-angle=swiftshader \
  --disable-background-timer-throttling --disable-renderer-backgrounding \
  --disable-backgrounding-occluded-windows about:blank
```

终端三在仓库根运行。CDP 脚本需要 Node 22 以上，自建一次性浏览器上下文，保留用户标签和存档。失败截图只存临时目录。不要复用日常浏览器的调试端口。

```sh
export ODIN_CDP=http://127.0.0.1:19327 ODIN_ORIGIN=http://127.0.0.1:8765
export ODIN_OUTPUT="$(mktemp -d)"
node tools/check_browser_isolation.mjs
node tools/accept_playable.mjs
node tools/accept_item_motion.mjs
node tools/accept_ring.mjs
node tools/accept_menu_keys.mjs
node tools/accept_levels.mjs
node tools/accept_bodies.mjs
node tools/accept_field.mjs
```

### 整卷连续走查

沿用终端三的浏览器和服务地址。以下命令为本次走查新建临时目录，成功后只审计本轮产生的子目录。保留首行 `Test directory` 的路径，便于单独复查。

```sh
(
  reading_root="$(mktemp -d)" || exit 1
  ODIN_OUTPUT="$reading_root" node tools/walk_reading.mjs --all-books &&
    node tools/audit_reading.mjs "$reading_root"/odin-reading-*
)
```

若中断，保留 `events.jsonl`、已生成的 `latest.json`、错误输出和现场截图，记录首个卡点与按键。若走查完成而审计失败，先检查 [审计脚本](tools/audit_reading.mjs) 的固定断言。走钥匙支路时脚本要求 536 次进房、27 次开锁和 6 个钥匙箱。先对照实际路线与事件，确认差异来自游戏逻辑、操作脚本还是统计口径，再决定是否更新预期。

### 其他浏览器专项

沿用相同环境，按改动范围选跑。先单独测声音和帧时序，避免并行任务干扰。

```sh
node tools/accept_wall_edges.mjs
node tools/accept_skill_edges.mjs
node tools/accept_pause_edges.mjs
node tools/check_message_strip.mjs --browser
node tools/accept_key_sources.mjs 80
node tools/accept_rating.mjs
node tools/accept_village.mjs
node tools/accept_village_audio.mjs
node tools/accept_gates.mjs
node tools/accept_shops.mjs
node tools/accept_snow.mjs
node tools/accept_shop_storage.mjs
node tools/accept_desktop.mjs
node tools/accept_boot.mjs
node tools/accept_menu.mjs
node tools/check_attic.mjs
node tools/check_archive.mjs
node tools/check_story_flow.mjs
node tools/accept_history.mjs
node tools/accept_techniques.mjs
node tools/accept_aerial.mjs
node tools/accept_climb.mjs
node tools/accept_climb.mjs --ringford
node tools/accept_flight.mjs
node tools/accept_lessons.mjs
node tools/accept_tutorial.mjs
node tools/accept_plant_lesson.mjs
node tools/accept_tutorial_oswald.mjs
node tools/accept_difficulty.mjs
node tools/check_berserk.mjs
node tools/accept_arrows.mjs
node tools/accept_arrow_audio.mjs
node tools/check_damage.mjs
node tools/accept_loot.mjs
node tools/accept_growth.mjs
node tools/accept_crates.mjs
node tools/accept_phozons.mjs
node tools/accept_mix.mjs
node tools/accept_saves.mjs
node tools/accept_potions.mjs
node tools/accept_cooking.mjs
node tools/accept_dining.mjs
node tools/accept_dining_slope.mjs
node tools/check_garden.mjs
node tools/check_garden_animals.mjs
node tools/accept_garden.mjs
node tools/accept_planting.mjs
node tools/accept_transmute.mjs
node tools/accept_surfaces.mjs
node tools/accept_attic_audio.mjs
node tools/check_rewards.mjs
node tools/accept_powers.mjs
node tools/accept_finale.mjs
node tools/accept_finale.mjs --alternate
node tools/accept_bgm.mjs --rooms
node tools/accept_stages.mjs
node tools/accept_hud.mjs
node tools/accept_pause.mjs
node tools/accept_settings.mjs
node tools/accept_drama_ui.mjs
node tools/check_camera.mjs
node tools/check_attic_cat.mjs
node tools/accept_field_drops.mjs --browser
node tools/accept_footwork.mjs
node tools/accept_stride_audio.mjs
node tools/accept_portal_art.mjs
node tools/accept_checkpoints.mjs
node tools/check_map_icons.mjs --browser
node tools/accept_arrivals.mjs
node tools/accept_npc_groups.mjs
node tools/accept_motion.mjs
node tools/accept_commands.mjs
node tools/accept_combo.mjs
node tools/accept_guard.mjs
node tools/accept_portal_wipe.mjs
node tools/accept_audio.mjs
node tools/accept_cinema.mjs
node tools/accept_drama.mjs --all
node tools/accept_campaign.mjs
node tools/accept_controls.mjs
node tools/accept_recovery.mjs
for hero in gwen cornelius mercedes oswald velvet; do
  node tools/walk_campaign.mjs "$hero" 1 7 --desktop --cinema || break
done
# 分支和据点扩展检查，时间较长
for hero in gwen cornelius mercedes oswald velvet; do
  node tools/walk_campaign.mjs "$hero" 1 7 --desktop --branches || break
  node tools/walk_campaign.mjs "$hero" 1 7 --desktop --homes || break
done
swift tools/accept_webkit.swift --port 8765
```

`walk_campaign` 的两个数字是起始章和章数，省略 `--desktop` 使用触控尺寸，`--explore` 跳过战斗。`--cinema` 由书架启动，按清单验证连播次序，将进度条拖到各片段末尾再继续。`--branches` 在七章间连续走访入口能抵达的所有房间，并逐章访问一次据点。`--homes` 单独逐章从暂停菜单进入据点、访问全部邻接房间并走原路返回。两组都点击 NPC 并核对翻页，数据有重叠。`accept_desktop` 使用浏览器自然时钟。`__test.advance(n,false)` 跳过中间绘制，适合逻辑走查。`__test.place` 和 `killEnemy` 仅用于专项用例。滚动和动画截图先走一帧，`reset()` 经 `clampPlayerX()` 限制玩家中心。非循环战役房间距边界至少 60.01，其他情况通常为 40。地形边距与角色挤压半径分开计算。
