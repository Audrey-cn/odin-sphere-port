# HISTORY · 奥丁领域 Web 移植考古

> 给后来者的总时间线。详细论述在 `docs/`，逐次尝试与错误在 `logs/`，原始输出在 `artifacts/`。
> 本仓库的长期目标不只是这一个游戏：所有 PSV / PS 系列镜像的移植探索，都按同一套「取证 → 尝试 → 留证」协议归档。

## 阶段 0 · 资产取证（2026-12-11）

- 输入：本机 PSV 日版 `PCSG00524`（Refined 版）VPK + 补丁；`eboot.bin` 与 6 个 CPK。
- 容器：CRIWARE CPK + CRILAYLA；加密/压缩边界与体积账单。
- 结论：**3.318 GB / 9,748 个文件**，按类别/语言/格式的分解与容器大小 0 差异。
- 图形：`FTEX`（2,613 个，99.6% DXT5，Morton 扭纹）；quad 渲染模型；`MBS` 动画（1,518 个）；`ODB` 演出（1,986 个）。
- 证据：[体积账单](docs/02-体积账单.md)、[CPK](docs/03-CPK解析笔记.md)、[FTEX/ODB](docs/04-FTEX与ODB格式笔记.md)、[FMBS](docs/05-FMBS格式笔记.md)、[对齐复审](docs/11-对齐复审.md)、[资产分类](docs/13-资产分类.md)。

## 阶段 1 · 可玩切片（2026-12-11 至 12-12）

- three.js 运行时：场景、角色、动画、输入、HUD、存档。
- 单角色待机与行走、一刀；Vita3K 仅覆盖首段对照（外部依赖仍缺）。
- 证据：[可玩切片与运行时](docs/06-可玩切片与运行时.md)、[场景包契约](docs/07-场景包契约.md)、[OSB 拼装](docs/08-osb关卡拼装.md)。

## 阶段 2 · 战斗与手感（2026-12-12 至 12-13）

- 连击、格挡、回避、受击、空中动作、敌人 AI、物理、评级。
- 道具环、下蹲拾取、进食/喝药动作与声音；地面体宽挤压与贴身命中；菜单键位与旧存档迁移。
- 证据：[动作与演出验收](docs/45-动作与演出验收.md)、[防御动作](docs/126-防御动作.md)、[连击与命中](docs/127-连击与命中判定.md)、[道具动作](docs/128-道具动作数据.md)、[近身碰撞](docs/129-近身碰撞与命中.md)、[菜单与键位](docs/130-菜单与键位.md)。

## 阶段 3 · 整关、剧情与据点（2026-12-13）

- 路线图 909 Node / 902 对门、35 章 ORB、世界图、据点、钥匙门、商店、种植、料理、终焉选角与两份片尾。
- 证据：[整卷走查](docs/76-整卷走查.md)、[启动至终焉验收](docs/59-启动至终焉验收.md)、[据点出发与钥匙门](docs/98-据点出发与钥匙门验收.md)、[战场出入口](docs/102-战场出入口.md)、[检查点](docs/104-检查点.md)、[战场地图](docs/105-战场地图.md)。

## 阶段 4 · 连续新档走查与终焉（2026-12-13，本轮）

目标：按 HANDOFF 的下一轮建议，用**同一个新档**连续走完五卷与终焉，再独立审计；沿途问题随手修复并留证。

- 基线：`accept_playable` **58/58**；只读组（体宽/连击/烘焙/菜单）全绿。
- 连续链结果：Gwen 97 房、Cornelius 132 房、Mercedes 99 房、Oswald 118 房、Velvet 90 房全部 `PASS`；
  终焉 5 轮 25 战 + 两份片尾；`PASS story 204 unique scene records, all 30 ending flags`。
- 运行时修复 1 处：`area08_14/18/19` 的分段接缝面被误当实体墙（详见 [docs/131](docs/131-连续走查与回归修复.md)）。
- 测试工具修复 11 处：进食收招、盾/血量下限、野外波穿越、回避门槛与周期、旧滑翔越过巡逻、落穴进度与容差、近战突刺 reach、封门战预算、低弹上限、KO 进度复位。
- 逐次失败、根因与复测见 [`logs/2026-12-13-continuous-run.md`](logs/2026-12-13-continuous-run.md)；原始输出在 `artifacts/logs/`。

## 阶段 6.5 · 移动端零瑕疵封板（2026-12-14，v2.3）

总工程师目视抽查 v2.2 截图后抓出 4 处自动化不报错但玩家一眼可见的残留瑕疵，已全部收干净：

- **三端隔离清零键帽泄露**：HUD 直点 / 书签扣 / 小地图触摸时补 `InputMode.note("touch")`；
  道具环/技能轮/暂停关闭按 mode 分派（touch=點擊返回、keyboard=Esc 返回、gamepad=手柄图标）。
  根因：v2.2 的 HUD 直点不经过 `touch-pad.js`，body 保持 `input-keys`，PC 键帽 B/F/J/L/K/Esc
  泄露到手机端。补自动化断言防回流。
- **操作设定弹窗**：底缘 padding 34px + 动态滚动渐隐（到顶/到底自动隐藏）；backdrop blur 14px
  消除背板透字；触屏模式首屏触屏说明 + 畫質 + 触控键位，Xbox 键表收折叠 `<details>`。
- **胶囊绘本化**：暖黑羊皮纸 + 金丝描边 + 单色描金 SVG 线描图标（`ctxGlyph`），去 emoji。
- **五卷并发走 SV1 远程**（`ODIN_REMOTE_HOST=sv1-win`），本机资源释放。
- 证据：`docs/139` §7、`artifacts/screenshots/v2.3-mobile-polish/`（10 张）。

## 阶段 6 · 原版魔素星环与零遮挡 HUD（2026-12-14，v2.2）

触控战斗章从“素圆汉字”升级为原版美术复用，并修掉两处长期被测试掩盖的布局/可达性问题。

- 美术：`data/web/menu/SKILL_COMMON/0.webp` 运行时 Canvas 预裁切（blob URL，0 新增入库图片）：
  360° 雕花 PSYPHER 环 100×100、四色原版魔环、双剑/羽翼/盾/宝箱/魔导书；黑底魔环按亮度
  转 alpha + 圆形羽化，环四边 alpha 实测 0（`docs/139`）。
- HUD：`#pause` 黑块隐藏、`⚙` 与右上 `物/術` 素圆移除；小地图按 800×448 原面（`POS_Y=148`）
  完整可见并直点开全图；`ringKey/listKey` 保留 id 改为底缘 42–44px 龟箱/魔导书微章；
  LV 正下方 `◆ 選單 · 設定` 书签扣统一暂停；HP/PP 血条与魔晶区改为 HUD 实体直点；
  `閃/擋` 合一（tap<180ms=无敌闪避、hold=格挡、松手收盾，B）。
- 被测试掩盖的问题：v2.0 的「操作設定」标签是 `pointer-events:none` 且被原生 hotspot 覆盖，
  真触摸从未可达（旧测试用 `.click()`）；小地图旧锚点 `h-224sy` 把它推到屏幕上方被裁。
- 回归：`accept_seal_hud` PASS（60.2 fps）；native UX/touchpad/mobile/hud/quality；
  playable 58/58、finale 5/5、village_audio；五卷并发见 `logs/STATUS.md`。
- 证据：[文档 139](docs/139-v2.2-魔素星环印章与零遮挡HUD.md)、`artifacts/screenshots/v2.2-grimoire-hud/`。

## 阶段 5 · 原生手游触控与两项红测清零（2026-12-14，v1.6）

目视审查 v1.5 触控截图后，总工拍板放弃“模拟器按键铺满屏”，改为现代 ARPG 手游交互。

- 触控：默认隐形浮动摇杆 + 4 战斗键 + `吸/放/狂` 情境键；右上只留 `術/物`（暂停用原生 HUD）；
  世界实体直点 + 悬浮交互胶囊；非战斗态统一 `setOverlaySuspended`，确认框/对白/环/商店/
  料理/地图/暂停/阁楼/结算期间战斗键可见数为 0（`docs/136`）。
- 红测：`accept_finale` 根因是测试夹具缺 `inventory.xp`（1 级打 50 级 boss），种入成长后 5/5；
  `accept_village_audio` 双行是测量窗口跨到上一动作的延迟 source，加 `pendingSamples` 同步后 PASS。
- 回归：五卷并发 **5/5 PASS**；`accept_mobile` 25 房 60.1 fps（min 59.3）；`accept_playable` 58/58；
  新增 `tools/accept_mobile_native_ux.mjs`。
- 证据：[文档 136](docs/136-原生手游触控交互.md)、`logs/agents/v16-s1..s3.md`、
  `artifacts/logs/v16/`、`artifacts/screenshots/v1.6-mobile-ux/`（截图不入库）。

## 阶段 5 · AI 对齐、回归提速与内存（2026-12-13 后段）

- `tools/probe_enemy_ai.py` 从 PATCH1 `DbReg` 导出 86 条敌方 AI 映射到
  `data/web/enemy-ai.json`；静态反汇编确认 RANGE_S/L 是中心距离阈值、`MOVE_SPEED`
  每帧、`MOVE_SCALE=1.0`、`IDLETIME` 不是攻击冷却（docs/132）。
- `src/js/enemy.js` 接入 `attackRange=RANGE_S`、`chaseRange=RANGE_L`、
  `chaseSpeed=MOVE_SPEED×60`；冷却保留网页值并标 `web-TODO`。
- 回归提速：`walk_reading --hero=` 单卷、`--seed` 解锁书架、`walk_books_parallel`
  五卷并发（本次 5/5 PASS，实际约 20 分钟）。
- 内存：`switchStep` 钩子 + 30 场景检查通过（textures 24、geometries 216、
  GC 后 heap 154→160 MB）；`sfx.js` 解码缓存加 64 条上限（docs/134）。
- 野外波战斗专项：Area01_01/Area06_a_05 各 4 杀，+400/+4 XP；fieldChest 随机未生成。
- 道具效果：item id 分派、参数行、持续帧/生成数量/威力字段已取证；投掷物生成与
  最终伤害公式仍缺，THROW/DUMP 保持提示且不扣物（docs/133、D32）。

## 被推翻 / 修正的假设（防返工）

| 假设 | 结果 | 记录 |
|---|---|---|
| 吃食物按键即结算，等 2 帧即可断言 XP | **错**；在 `EAT_1` 标记帧才施效，且还有 `EAT_END` | docs/128、logs/2026-12-13 |
| `area08_14/18/19` 的全高 type-2 面是实体墙 | **错**；同 x 正反零厚、对齐 stage rect 边界，是分段接缝 | docs/131 |
| 近战打到贴身（contact+2）更容易命中 | **错**；突刺前滑会越过窄弱点（cauldron 眼 21 宽） | docs/131 |
| 野外波贴近就该停下开打 | **错**；可穿过的波应跑动+回避穿越 | docs/131 |
| 墙跳可以越过 663 高的接缝墙 | **错**；最高只到 y≈465，必须按区域边界处理 | docs/131 |
| `lowShots` 12,000 步足够打完 cauldron | **错**；145 发只打掉 1876/9919 血 | docs/131 |
| 封门战 180,000 步预算足够所有章节 | **错**；Lv35 `loopStage` 多波房最后一只元素 283/1444 耗尽 | docs/131 |
| 一次 fresh 走查就能干净通过 | **错**；首轮 fresh 连续暴露 11 处（含运行时 1 处） | logs/2026-12-13 |
| 网页 105/720/1.5s/52 可继续当敌方 AI | **错**；改为 RANGE_S/L + MOVE_SPEED×60，冷却保留 web-TODO | docs/132 |
| 3.85 GB 是每房强引用泄漏 | **错（30 房样本）**；GC 后仅 +6 MB，主要是未回收垃圾/驱动缓存 + 无界音频缓存 | docs/134 |
| THROW/DUMP 已可安全接入 | **错**；投掷物生成/落地与 `+0xd44` 伤害公式缺失，保持提示不扣物 | docs/133 |
| `kind5` 四个 float 是 `x,y,w,h`，接缝对齐 stage rect 右界 | **错**；是 `CamLimitMin/Max`，`CameraWallOff=0`，右界证据作废 | logs/agents/2026-12-13-seam-osb |
| `enemy.js` 的 105/720/1.5s/52 是原版 AI 参数 | **错**；原值在 PATCH1 `DbReg.drg` 物种段（RANGE/IDLETIME/MOVE_SPEED）；105/720/52 均非对应键 | logs/agents/2026-12-13-enemy-ai-static |
| 野外波在原版必然追上并打死跑动玩家 | **错（数据倾向）**；原版 MOVE_SPEED 1.5–3/帧、哥布林 30，玩家 9.2/帧；动态证明仍待 Vita3K | logs/decisions.md D29 |
| 小地图必须锚在 `#ringKey.top-4` 之上、移动端再整体上移 | **错**；旧锚点 `h-224sy` 把地图推出屏幕上缘。改按 800×448 面 `POS_Y=148` 复原，实测 0 覆盖 | docs/139、accept_seal_hud |
| 暂停「操作設定」标签可直接触摸 | **错**；`pointer-events:none` 且 `#list-4` hotspot 在其上，旧断言用 `.click()` 掩盖 | docs/139 |
| v1.7 的 `闪`/`挡` 必须各占一枚触控钮 | **web 适配改动**；v2.2 合一（180ms 阈值），键盘/手柄保持原两键 | docs/139 |

## 考古入口

| 类型 | 位置 |
|---|---|
| 逐次尝试/RUN 记录 | `logs/active/`、`logs/YYYY-MM-DD-*.md` |
| 决策 | `logs/decisions.md`、`docs/decisions/` |
| 原始命令输出 | `artifacts/logs/` |
| 运行证据（事件/快照） | `artifacts/evidence/` |
| 代码改动补丁 | `artifacts/patches/` |
| 环境与数据清单 | `manifests/` |
| 方法论 | `methodology/` |
| 复现脚本 | `scripts/` |

## 2026-12-14 · v1.0 准毕业（远端硬解收口）

- 新增 sv1-win 远端硬解浏览器通道：Mac `tools/play.py` 提供零拷贝服务，单条 SSH
  同时 `-R 8765` 与 `-L 9300..`；远端 Edge 由**交互式计划任务**拉起（SSH session 0
  无 DirectComposition 权限会导致 ANGLE/D3D11 设备丢失、GPU 进程反复退出），
  使用 Intel Iris Xe D3D11。
- 五卷并发（单 Edge 多上下文，jobs=3）：**gwen 97 / cornelius 132 / mercedes 99 /
  oswald 118 / velvet 90 房全部 PASS**（`PASS 5/5 books`）。
- final5 串行 + audit：**536 房 / 226 战 / `lifts: []` / 204 独立剧情 / 223 幕卡
  / 245 影片 / 25 终焉战 / 30 结局**，audit exit 0。
- 触屏模式去掉交互提示的键盘前缀（`F 世界地圖` → `世界地圖`），教学提示把键名
  换成屏幕按钮名；`accept_mobile` 增加无键位断言与点击截图。

## 2026-12-14 · v1.7 动态情境与隐融材质

- 魔素 `吸/放` 合并为 1 颗 44–52 px 情境槽：幼苗在 260 px 内且有魔素 → `灌`，
  否则有游离魔素 → `吸`，皆无 → 0 占位；战斗房出现双行快捷技能球，满槽出现 `狂`。
- 安全村落/无敌人房卸载 `挡/闪/技`；HP<35% 且背包有食物时右侧救急胶囊，
  单点走真实进食路径。
- 键位重排：`攻` 右下内缩 26–44/22–38 px，`跳` 282° 正上方，`闪` 225°，`挡` 185°；
  全部 ≥44 px，手机/平板零重叠。材质改为暗玻璃 + 羽化淡金边 + 0.61 常态透明度。
- **推翻的假设**：v1.6 用 `hidden` 属性隐藏情境小圆点无效——`.tbtn{display:grid}`
  是作者样式，压过 UA `[hidden]{display:none}`，旧的 24–32 px 吸/放点其实一直在屏上。
  改为 `.is-hidden{display:none!important}`，同时保留属性供 `hud-map.js` 做锚点。
- 修正 `menu.css` 全局 `.skill-cost{position:absolute}` 泄漏到触控技能球，导致
  「鳥喙」与「30%」横向叠字；`BERSERK` 键位提示改随 `InputMode` 显示 `狂`。
- 验收：`accept_mobile_native_ux` 扩展并通过；controls/playable 58/58/finale 5/5/
  village_audio/mobile 25 房 60.1 fps/五卷并发全 PASS。

## 2026-12-14 · v2.0 渲染降载与绘本画质

- 性能：材质池化 + 动态 Sprite Quad 合批内联到 `anim-player.js`；同房间 10 敌
  DrawCalls **438→171（-61%）**，Script 2.75→2.10ms，Task 3.23→2.55ms，rAF 最坏帧
  33.3→16.8ms；子代理同环境对照 326→40（-87.7%），冻结帧像素签名 100% 一致。
- 插值：`render-interp.js` 60Hz 逻辑 + 90/120Hz 渲染快照插值；切房/瞬移 reset；
  eco 档空闲跳绘。判定与连招仍 60Hz。
- 画质：`postfx.js` RCAS + 暖色 bloom + 轻暗角；`quality.js` 三档热切换
  （`odin.quality.1`，DPR 1.25/1.5/2.0）。pass-through 与直出 99.807% 像素一致；
  storybook 高频能量 +17.4%，暗部不被 bloom 抬亮。
- 渲染器关闭 MSAA；场景纹理各向异性 2/4/8（WebGL2 无负 LOD bias，锐度交给 RCAS）。
- 触控：`book-theme` 五主角魔晶色、金丝琉璃 SVG、真实技能/水果图标、书签胶囊、
  脏标记 0 重建；右上恢复 `⚙` 入口，画质卡首行直点，打开自动暂停。
- 推翻/修正：v1.6 移除齿轮导致 `操作設定` 无可见入口，且 `#padSettings` 按钮与卡片
  同 id 造成布局冲突；改为按钮 `padSettingsBtn` + 卡片保留 id，恢复齿轮。
- 验收：native UX PASS、touchpad PASS（断言按 v1.7/v2.0 契约更新）、controls PASS、
  playable 58/58、finale 5/5、village_audio PASS、mobile 25 房 60.1fps/min 59.2、
  五卷并发 5/5、quality switch PASS（eco/storybook canvas 1091/1746，5 passes）。
