# INDEX — odin-sphere-port 结构索引

> 结构变更后更新本文件。给 agent 快速定位用。

## 启动、教学、全卷与终焉

[电脑端验收范围](docs/59-启动至终焉验收.md) 汇总证据与保留差异。原版首段观察见 [109](docs/109-原版首流程对照.md)。

- [序章教学](docs/114-序章教学.md) 使用 `src/js/scenario.js`、`message-strip.js`、`valkyrie-lesson.js`。时间、提示和练习条件由 `tools/bake_story_flow.py`、`bake_book_lessons.py`、`bake_valkyrie_lesson.py` 与 `bake_dialogue.py` 导出。难度页见 [120](docs/120-难度选择.md)。
- [狂暴](docs/118-狂暴化.md)、[弩箭](docs/121-梅赛德丝射击.md) 与 [攻防](docs/122-伤害结算.md) 分别见 `berserk.js`、`ice.js`、`damage.js`。查表与验算用 `tools/probe_attack_rates.py`、`probe_damage.py` 和 `check_damage.mjs`。射击音效见 [123](docs/123-梅赛德丝射击声音.md)。
- [剧情暂停](docs/112-剧情暂停与过渡.md) 和 [NPC 对话](docs/113-对话框.md) 各自维护输入、演出时长和回放。
- `src/js/drama-ui.js`、`tools/bake_drama_ui.py` 处理过场书页与暂停。正文、演示和回放的跳过范围不同。
- `src/js/settings.js`、`options.js`、`sfx.js` 处理本机按键、显示和声音输出。选项检验见 `tools/accept_pause.mjs`、`accept_settings.mjs`。
- `src/js/camera.js` 和 `tools/check_camera.mjs` 处理镜头跟随。门和战斗另见 [106](docs/106-入口高度.md) 至 [108](docs/108-沿途敌人掉落.md)，相关脚本为 `bake_battle_locks.py`、`accept_field.mjs`、`accept_field_drops.mjs`，运行时为 `field.js`、`field-drops.js`。
- `src/js/npc-dialogue.js` 和 `tools/bake_dialogue.py` 处理对话事件的文字、框线和配色。

- `src/js/boot.js`、`menu.js`、`attic.js`、`archive.js`、`src/archive.css` 负责标志和标题、书房动作、已阅回顾、文献和暂停。
- `src/js/scenario.js`、`story-flow.js`、`drama.js`、`finale.js` 负责教学、剧情选择、制作名单和独立终焉存档。
- `src/js/footwork.js`、`techniques.js`、`growth.js`、`powers.js`、`ice.js`、`loot.js`、`ring-view.js` 负责步态、动作、成长与道具。房间等级、波次和胜利结算由 campaign.js 与 game.js 消费。
- `src/js/phozons.js`、`skill-ring.js`、`src/skill-ring.css` 负责吸收、释放和技能选择。`src/js/mix.js`、`cooking.js` 负责调合、曼陀罗草及莫瑞餐厅。`src/js/loot.js` 负责药效、变换与存档。
- `src/js/action-audio.js` 和 `sfx.js` 按动作帧、地面和角色查音符。见 [声音](docs/72-动作声音.md)。
- `tools/stage_affine.py` 从 OSB 提取旋转和斜切，`src/js/scene-loader.js` 应用到顶点和动画，`tools/accept_snow.mjs` 复测两处遮挡。见[场景静态变换](docs/90-场景静态变换.md)。
- `src/js/world-map.js`、`village.js`、`village-dining.js`、`village-menu.js` 处理[世界地图、进村、点餐和演出](docs/96-普卡村与战斗结算验收.md)。`rating.js` 计算战斗分数与奖励，`rank-hud.js` 绘制评价与连段。`keys.js`、`gates.js` 负责[门锁、物品条件和折返路线](docs/98-据点出发与钥匙门验收.md)。
- `src/js/shop.js` 处理商店和道具箱，`shop-view.js`、`shop-ring.js` 绘制本机界面，`trade.js` 计算价格并提交交易。数据提取、验证和操作见[商人交易与道具箱](docs/89-商人交易与道具箱.md)。
- `src/js/techniques.js` 接入异空间、链跳和普通飞行。`tools/playtest_height.mjs` 负责跨层走查的输入规划。见 [80](docs/80-异空间移动.md)、[81](docs/81-飞行与锁链.md)、[84](docs/84-跨层过门.md)。
- `src/js/flight-stage.js` 消费 `tools/bake_flight_stages.py` 与 `tools/bake_shooters.py` 导出的飞行战数据。角色、舞台及验证见 [82](docs/82-飞行关角色.md)、[83](docs/83-飞行关编排.md)、[85](docs/85-空中动作与飞行关验收.md)。
- `src/js/garden.js`、`garden-animals.js`、`ring-view.js` 负责种植、动物与批量面板。源数据由 `tools/probe_garden.py`、`bake_garden.py` 和 `bake_seed_pallet.py` 提取。见 [种植](docs/77-种植.md) 至 [批量播种](docs/79-批量播种.md)。
- 本机复看目录 `data/work/review-20261212/attic/` 保留展示页、截图、录像和隔离走查日志。该目录不在 Git 内。
- [整卷走查](docs/76-整卷走查.md) 覆盖 `tools/walk_reading.mjs`、`walk_ending.mjs` 与 `audit_reading.mjs` 的用法、证据和未覆盖部分。
- [工具索引](tools/README.md) 和 [HANDOFF](HANDOFF.md) 给出本机刷新步骤与各专项浏览器验收。转换产物与快照均保留在忽略目录内。

### 教学房与暂停菜单

- `campaign.js` 与 `game.js` 处理侧墙和角色落地。`growth.js` 负责 Skill 导航，`menu.js` 与 `menu.css` 负责原界面图层和屏幕边界。专项脚本为 `tools/accept_wall_edges.mjs`、`accept_skill_edges.mjs` 和 `accept_pause_edges.mjs`。原程序依据与验证范围见 [124](docs/124-教学房碰撞与技能菜单.md)。

### 转场与连续操作

- [房间与章节过渡](docs/125-转场与战斗操作.md) 由 `tools/bake_drama_ui.py`、`src/js/portal-wipe.js` 和 `game.js` 处理。检查实际遮罩和失败重试用 `tools/accept_portal_wipe.mjs`，剧情用 `accept_cinema.mjs`。
- `commands.js` 和 `techniques.js` 解释点按、组合和突刺。`tools/bake_guard.py` 提取[防御](docs/126-防御动作.md)，`guard.js` 控制姿态。`tools/probe_combo.py` 核验 `combo.js` 的[连段与命中](docs/127-连击与命中判定.md)。对应验收为 `accept_commands.mjs`、`accept_guard.mjs` 和 `accept_combo.mjs`。

### 道具、碰撞与菜单

- [道具动作数据](docs/128-道具动作数据.md) 由 `tools/bake_item_use.py`、`bake_item_actions.py` 和 `bake_action_audio.py` 提取。`src/js/item-motion.js` 控制下蹲与使用动作，`loot.js` 和 `game.js` 负责库存和施效。`tools/accept_item_motion.mjs` 逐步检查五位角色的手持物、声音与读档。
- [近身碰撞与命中](docs/129-近身碰撞与命中.md) 由 `tools/probe_bodies.py` 核验数据。`src/js/bodies.js`、`enemy.js` 处理地面间距和墙角，`tools/accept_bodies.mjs` 检查近身攻击、挤压和脱身。
- [菜单与键位](docs/130-菜单与键位.md) 由 `src/js/settings.js`、`options.js` 管理输入和保存。验收用 `tools/accept_menu_keys.mjs` 和 `accept_levels.mjs`。
- [连续走查与回归修复](docs/131-连续走查与回归修复.md) 记录 fresh 五卷+终焉走查暴露的问题。`src/js/campaign.js` 排除 `area08_14/18/19` 的接缝面；`tools/walk_reading.mjs`、`playtest_farm.mjs`、`playtest_door.mjs`、`walk_ending.mjs` 修正进食收招、盾/回避/落穴、近战突刺距离与低弹上限。
- [敌方 AI 数据](docs/132-敌方AI数据与取证明细.md) 由 `tools/probe_enemy_ai.py` 从 PATCH1 `DbReg` 导出 `data/web/enemy-ai.json`；RANGE 语义与冷却仍待静态/动态证明。
- [投掷与特殊道具](docs/133-投掷与特殊道具效果.md) 汇总 THROW/DUMP 分派、脱手帧与待取证的效果表。
- [切房内存与显存](docs/134-切房内存与显存.md) 记录 `check_scene_memory.mjs` 的 30 场景基线、`sfx.js` 音频缓存上限与测量限制。
- [三态输入与扇形触控](docs/135-三态输入与扇形触控.md) v1.5 输入层：键盘/触控/手柄状态机、右拇指扇形布局、拖拽编辑器、竖屏轻提示、震动。
- [原生手游触控交互](docs/136-原生手游触控交互.md) v1.6 默认交互：隐形浮动摇杆、4 战斗键、情境键、悬浮交互胶囊、世界直点与非战斗态全面挂起；验收 `tools/accept_mobile_native_ux.mjs`。
- [v1.5 资产瘦身](docs/v1.5-compression-report.md) 2326→612 MiB：WebP/AAC/gzip_static 口径、抽样 PSNR/SSIM、编解码选择证据与复现命令。

### 门牌、检查点和出生

- `src/js/portal-hud.js` 选择原门牌轨道，`gate-lights.js` 将光柱画在主角后面。`checkpoints.js` 与 `map.js` 负责登记、方向、地图与点击。`campaign.js` 的 entryPose 与 reachesFall 负责进场和落穴。
- `tools/bake_camera.py`、`bake_portal_art.py`、`bake_checkpoints.py`、`bake_map_icons.py`、`bake_arrivals.py` 取证见 [102](docs/102-战场出入口.md) 至 [106](docs/106-入口高度.md)。验收分别用 `accept_portal_art.mjs`、`accept_checkpoints.mjs`、`check_map_icons.mjs --browser` 与 `accept_arrivals.mjs`。
- `tools/branch_paths.py` 和 `accept_key_sources.mjs` 为 46 个锁安排分章走查。`check_title_timing.py` 核实标题时序，`accept_npc_groups.mjs` 检查对话与人物站位。

### 考古与记录

- [HISTORY.md](HISTORY.md) — 阶段时间线与被推翻/修正的假设，接手先读。
- [logs/](logs/README.md) — `decisions.md`（编号决策）、`active/`（RUN 记录）、`agents/`（Agent 记录）、`YYYY-MM-DD-*.md`（阶段叙事）。
- [artifacts/](artifacts/README.md) — `logs/`（命令原文）、`evidence/`（事件/快照）、`patches/`（改动补丁）；截图不入库。
- [manifests/](manifests/env-versions.txt) — 环境版本、数据布局、工具清单、运行索引 `runs.tsv`。
- [methodology/](methodology/PIPELINE.md) — `SOP.md`、`PIPELINE.md`、`GATES.md`、`CHECKLIST.md`。
- [scripts/](scripts/README.md) — `00_env_check.sh`、`01_baseline_accept.sh`、`02_continuous_reading.sh`、`03_archive_run.sh`、`04_patch_snapshot.sh`。

## 顶层

- `启动游戏.command` — macOS 双击启动本机游戏

- `README.md` — 门面：定位、事实基线、三条路线、法律边界
- `HANDOFF.md` — **接力交接文稿**：现状、数据重建、工具、架构、验收、坑、下一步
- `AGENTS.md` — 开发约定与硬性纪律
- `PROJECT_PANORAMA.md` — 路线图与进度
- `docs/` — 设计文档（编号 `NN-标题.md`）+ `decisions/` ADR
- `tools/` — 解包 / 转换 / 分析脚本
- `src/` — three.js 运行时
- `data/` — **不入库**：pkg / dump / 解包产物
- `.log/changes.log` — 变更日志

## 文档

| 路径 | 职责 |
|---|---|
| `docs/00-讨论日志.md` | 决策链与断点续接 |
| `docs/01-资产管线.md` | 五层解包计划与验证信号 |
| `docs/02-体积账单.md` | Phase 0 交付物：3.318 GB 的格式分解 |
| `docs/03-CPK解析笔记.md` | CPK / UTF 表 / CRILAYLA 的实测与坑 |
| `docs/04-FTEX与ODB格式笔记.md` | FTEX/GXT/DXT/Morton 实测解码 + ODB 演出时间线结构 |
| `docs/05-FMBS格式笔记.md` | FMBS(.mbs) quad 动画库：10 节结构、字段表、坐标约定、端到端验证 |
| `docs/06-可玩切片与运行时.md` | 可玩切片：操作、数据管线、运行时模块、42 项验收证据、已知限制 |
| `docs/07-场景包契约.md` | scene.json 契约（含 platforms[]）、运行时行为、已导出场景、限制 |
| `docs/08-osb关卡拼装.md` | `.osb` 引用表语义（590/590 实测）与多 rig 整关拼装 |
| `docs/09-音频格式笔记.md` | `.awb/.acb` 数量/体积、ATRAC9/VAG、可解码性、CPK 16 字节缺陷 |
| `docs/10-文本格式笔记.md` | `.txt/.fms` 编码/容器结构、660 文件 27,578 条条目、汉化可行性（含位移更正） |
| `docs/11-对齐复审.md` | 逐字对齐复审：6 CPK/9748 条、8 烘焙产物、4 场景、文本/音频，0 差异 |
| `docs/12-osb-payload解析.md` | `.osb` 表后 payload：590/590 节点、传送点/道具/地面折线（stage 坐标） |
| `docs/13-资产分类.md` | 全库 magic 聚簇：22 类、9748/9748、unknown 0 |
| `docs/14-oeb与orb解析.md` | OEB 敌/弹/角色出场编排与 ORB 回合播放列表（1087/52 零失败） |
| `docs/15-剩余任务边界.md` | 轨道所有权、P0-P3 剩余任务与依赖（可派发表） |
| `docs/16-场景s7变换与重导.md` | s7 旋转矩阵修复、4 场景重导与独立校验 |
| `docs/17-独立复parse-MBS与ODB.md` | 第二实现逐字节复核 MBS/ODB：0 结构差异、6 处字段/结构修正 |
| `docs/18-总工复审.md` | 整体移植完成度、Phase 3 阻塞链、全游戏差距、里程碑与决策点 |
| `docs/19-舞台与世界坐标.md` | ORB payload 逐字节结构；placement 判定 c（需反汇编 Os2SceneMan） |
| `docs/20-全场景烘焙管线.md` | 467 场景批量烘焙、源哈希锁定、独立矩阵校验 |
| `docs/22-Area30单关数据包.md` | scene@2 单关样本：平台/出生/门/出口与拟合误差 |
| `docs/21-字体与字形索引.md` | 主图集 3,723 格索引、验证与中文缺口 |
| `docs/23-eboot放置反汇编.md` | SELF 提取、类元数据与 placement 负结论 |
| `docs/24-Vita3K运行时trace.md` | gdbstub/内存映射打通；过场不载 MAPSTAGE 的负结果与地址映射修正 |
| `docs/25-placement静态追踪.md` | Osm 项注册表/工厂/MapStage 反汇编；placement 精确负结论 |
| `docs/26-全场景接线.md` | 467 场景硬链接进 data/web/scenes；清单/哈希锁/HTTP 校验 |
| `docs/27-hitbox导出.md` | MBS s3/s5 命中盒契约；Gwen/ElfKnight 导出与对账 |
| `docs/28-角色与敌人烘焙.md` | 4 主角 + 10 战斗敌人烘焙；`verify_bake --strict` 14/14 |
| `docs/29-字体与文本导出.md` | 字体图集/字形映射与 RE 繁中文本运行时契约 |
| `docs/30-音频导出.md` | 早期音频导出记录，已由 docs/36 更正 |
| `docs/31-placement反编译.md` | OSB kind9 逐实例放置公式；Area30 CHAIR handfit 吻合 |
| `docs/32-kind9整关场景管线.md` | 467 场景 kind9 组装、平台/出生/门线、stage_manifest 与五主角路线 |
| `docs/33-场景层动画.md` | MBS 时间线动画契约/运行时/限制（`layers[].anim`，50,880 层） |
| `docs/34-章节模式与平台验收.md` | 当前入口、进度和验收边界，35 章推荐路径桌面走查 |
| `docs/35-剧情索引.md` | ORB / OEB / ODB / FMS 关联，249 处对白、777 句 |
| `docs/36-音频接入.md` | HE-VAG、ATRAC9 与 ACB 时序，2,722 个输出文件时长验证通过 |
| `docs/37-路线核查.md` | 旧路线纠偏、门与敌人注册表，909 个节点、902 对连接 |
| `docs/38-舞台视差.md` | kind6 循环与视差、地形、旋转轨道，466 幅、63 个补充动画层 |
| `docs/39-章尾角色.md` | 章末 OEB 对应 RE 多轨角色，17 套角色、82 个动作 |
| `docs/40-地形核查.md` | 门高、断层、支撑与可达性，11,853 段地形 |
| `docs/41-NPC待机.md` | 按触发者与注册表匹配待机造型，200 个交互位置、29 套角色 |
| `docs/42-主角动作.md` | 角色合轨、判定与循环，5 套主角和 30 套敌方 |
| `docs/43-动作音效.md` | ACB 时序与游戏事件，109 条命名 cue |
| `docs/44-剧情演出.md` | ODB、FMBS、原声和本地字幕，187 个条目 |
| `docs/45-动作与演出验收.md` | 多轨、冲刺、翻译及章节衔接，电脑实测与限制 |
| `docs/46-BGM.md` | 原始配乐表、环境声、过场切换和音频回归 |
| `docs/47-步态与脚步.md` | 动作帧、步长、脚掌支撑和 Web Audio 时序 |
| `docs/48-战斗界面.md` | 原包量表、图标、雷达与回退范围 |
| `docs/49-标题阁楼与暂停菜单.md` | 标题、进度、阁楼、暂停及操作映射 |
| `docs/50-场景多轨.md` | 额外轨道、纯色面片、调度与校验 |
| `docs/51-场景分层与画面验收.md` | 镜像、演员位置、视差、抽帧检查及未验证项 |
| `docs/decisions/0001-源版本与路线选择.md` | 为什么选 Web + PSV `PCSG00524` |
| `docs/decisions/0002-完整移植与本地化音频策略.md` | 完整移植、繁中与可选语音 |

## 代码

| 路径 | 职责 |
|---|---|
| `src/index.html`、`src/game.css` | 书架、暂停、横屏触控和旋转提示 |
| `src/js/game.js`、`src/js/anim-player.js`、`src/js/hitbox.js` | 输入、战斗、多轨姿态和碰撞 |
| `src/js/drama.js`、`src/drama.css`、`src/js/sfx.js` | 剧场、字幕和声音调度 |
| `src/js/campaign.js` | 房间图、门、进度、地面和出场 |
| `src/js/map.js` | 章节 SVG 地图 |
| `tools/play.py` | 回环地址本地服务、gzip、缓存验证、音频 Range 与启动器 |
| `tools/build_routes.py` | 旧场景清单和 `--graph` 房间图，支持 `--verify` |
| `tools/audit_routes.py` | 从源记录交叉核查章节连接和旧表误差 |
| `tools/enemy_registry.py` | 核验普通和 NPC 注册表及资源绑定 |
| `tools/stage_motion.py` | 视差、地面、主层、镜像、实例色和纹理哈希 |
| `tools/stage_tracks.py` | 按房间导出副轨、首轨时序、标记与颜色 |
| `tools/bake_powers.py`、`tools/probe_gauges.py` | 主角魔晶技能、弹体、逐级数值及战斗量表 |
| `tools/check_rewards.mjs`、`tools/accept_powers.mjs` | 首通奖励与虹晶对照、教学存读和技能施放 |
| `tools/bake_menu.py`、`src/js/menu.js`、`src/menu.css` | FMBS 标题、阁楼、存档与暂停 |
| `tools/bake_hud.py`、`src/js/hud.js`、`src/hud.css` | HUD 和雷达 |
| `tools/bake_footwork.py`、`src/js/footwork.js` | 主角步态与脚步 |
| `tools/bgm_map.py` | 生成与验证 BGM/AMB 选择表 |
| `tools/check_footwork.mjs` | 原足部图层接地点核查 |
| `tools/accept_menu.mjs`、`accept_stages.mjs`、`accept_bgm.mjs`、`accept_hud.mjs`、`accept_footwork.mjs` | 入口、场景渲染、声音、仪表与步态回归 |
| `tools/story_events.py` | 按房间导出事件、触发点与字幕索引 |
| `tools/audio_export.py` | 本机音频转码、时序混合和 `--verify --check-lengths` |
| `tools/bake_heroes.py` | 五主角多轨动作与判定，`--foes` 构建敌方包 |
| `tools/drama_export.py` | 从 SSB、ODB、ARD、FMBS 构建或校验剧场 |
| `tools/accept_motion.mjs` | 冲刺、连击、图层和渲染抽样 |
| `tools/accept_audio.mjs` | 原音效索引、浏览器混音及降级 |
| `tools/accept_cinema.mjs` | 书架、章末连播、跳过及原地切章 |
| `tools/accept_drama.mjs` | 剧场播放与字幕，`--all` 逐场抽验 |
| `tools/bake_bosses.py` | 烘焙章节末尾角色和多轨动作 |
| `tools/bake_npcs.py` | NPC 动作、交货锚点和同名事件映射 |
| `tools/bake_village.py`、`bake_village_art.py`、`bake_cafe.py` | [世界图与村](docs/91-普卡村入口.md)、[两店动作](docs/93-普卡村演出.md)、[菜单](docs/92-普卡村料理.md) |
| `tools/bake_battle_pay.py`、`bake_ranks.py`、`bake_reward_chest.py`、`bake_locks.py` | [战斗奖励](docs/94-战斗钱币.md)、[评价图](docs/95-战斗评价.md)、[评级箱](docs/97-评价宝箱.md)及[门锁](docs/99-钥匙门.md) |
| `tools/bake_shops.py`、`bake_prices.py`、`bake_shop_ui.py` | [商店货单](docs/86-商店货单.md)、[价格](docs/87-商品价格.md)、[界面](docs/88-商店界面.md) |
| `tools/check_shops.mjs`、`accept_shops.mjs`、`accept_shop_storage.mjs` | 逐行结算、游戏操作、存档回滚与音频检查 |
| `tools/verify_crilayla.c` | 供 `verify_alignment.py --native` 使用的 C 解压复核器 |
| `tools/check_campaign.mjs` | 按角色、舞台与 OEB 核对章节数据和覆盖 |
| `tools/check_map.mjs` | 核验 35 张章节地图、连线与推荐方向 |
| `tools/check_rooms.mjs` | 关键门、支撑高度、单向平台和章末映射回归 |
| `tools/audit_terrain.mjs` | 重读 OSB，量化地形投影跳变和门高差 |
| `tools/playtest_browser.mjs` | Node 22 以上的 CDP 隔离上下文与截图工具 |
| `tools/check_browser_isolation.mjs` | 检查存储隔离、页面标识与测试上下文回收 |
| `tools/accept_campaign.mjs` | 入口、门、续玩、触控对白和旋转 |
| `tools/accept_desktop.mjs` | 真实时钟键鼠走查、原地切换和纹理复用 |
| `tools/accept_controls.mjs` | 触摸、键盘、模拟手柄、对白语音与音乐 |
| `tools/accept_levels.mjs` | 奥斯瓦德与薇尔贝特的跨层交谈及下穿回归 |
| `tools/accept_recovery.mjs` | 断网、缺清单、存档受限和据点往返 |
| `tools/accept_webkit.swift` | 独立 macOS WKWebView 五人首章冒烟测试 |
| `tools/walk_campaign.mjs` | 按键推进战斗和实际门，记录章末战、升降，`--cinema` 查自动演出，`--branches` 查岔路，`--homes` 查据点邻居 |
| `tools/cpk_extract.py` | CPK 解析：`--list` / `--stats` / `--extract`；含 UTF 表解密与 CRILAYLA 解压 |
| `tools/ftex_probe.py` | FTEX 全量取证：格式/尺寸/type 分布、补丁变体 |
| `tools/ftex_decode.py` | FTEX → PNG：DXT1/3/5 + BGRA8888 + Morton 去扭纹（纯标准库） |
| `tools/odb_probe.py` | ODB 全量取证：记录类型/对象名/指令词统计 |
| `tools/odb_dump.py` | ODB → 文本/JSON 演出时间线 |
| `tools/mbs_dump.py` | FMBS(.mbs) 全节解析 → JSON（quad/图层/关键帧/时间线/对象） |
| `tools/mbs_preview.py` | MBS + FTEX 单帧光栅化（双线性逆映射，quad 组装链路验证） |
| `tools/props_probe.py` | 可互动物件普查（文件名/对象名两路）与烘焙候选 |
| `tools/web_bake.py` | MBS 对象 + FTEX → data/web（PNG + timeline.json）供运行时播放 |
| `tools/scene_extract.py` | area MBS → `data/web/scenes/<id>/scene.json`（scene@1 契约） |
| `tools/osb_probe.py` | `.osb` 资源引用表解析与全库取证 |
| `tools/osb_assemble.py` | 按 `.osb` 引用顺序合并多个 mbs rig → 整关 scene@1 包 |
| `tools/audio_probe.py` | `.awb/.acb` 音频容器普查（编码/cue/时长） |
| `tools/text_probe.py` | `.txt/.fms` 编码识别与结构化导出（27,578 条，纯标准库） |
| `tools/verify_alignment.py` | 逐字对齐复审：CPK↔dump（6 包/9748 条）、烘焙↔MBS、场景↔rig、文本、音频 |
| `tools/osb_payload.py` | `.osb` 表后 payload 解析（传送点/道具/地面折线，stage 坐标） |
| `tools/classify_assets.py` | 全库 magic 聚簇与 TOC 对账（Phase 0 分类交付） |
| `tools/enemy_arrange.py` | `.oeb/.orb` 敌群编排与回合解析（unit/wave 记录、舞台坐标、spawns 导出） |
| `tools/fmbs_reparse.py` | FMBS 独立第二实现（`--selftest`：1518 头/计数/blend 断言） |
| `tools/odb_reparse.py` | ODB 独立第二实现（`--selftest`：1986 头/对象/记录/变体断言） |
| `tools/orb_payload.py` | ORB payload 逐字节解析（3842 节点，`--selftest`） |
| `tools/stage_map.py` | stage↔scene 变换候选与匹配评分 |
| `tools/bake_all.py` | 467 场景几何烘焙（rig 哈希缓存 + manifest） |
| `tools/verify_bake_all.py` | 全场景结构/独立矩阵校验 |
| `tools/onelevel_check.py` | 单关数据包（平台/出生/门/出口）校验 |
| `tools/font_map.py` | 字体图集网格与字符索引（`--selftest`） |
| `tools/eboot_extract.py` | PSV SELF → 可分析 ELF（双段 SHA） |
| `tools/placement_disasm.py` | 类元数据/引用扫描与 ARM 反汇编辅助 |
| `tools/eboot_reloc.py` | SCE_RELA 解码/校验/应用与引用扫描（`--selftest`） |
| `tools/scene_placement.py` | MAPSTAGE 锚点/槽对照与 placement 假设验证 |
| `tools/verify_bake.py` | 烘焙产物校验（frames/UV/dst/层数，`--strict`） |
| `tools/bake_characters.py` | 批量烘焙 4 主角 + 10 敌人（`--selftest`） |
| `tools/font_export.py` | 字体图集/字形映射导出运行时契约（`--selftest`） |
| `tools/text_export.py` | RE 繁中文本导出运行时索引（`--selftest`） |
| `tools/osm_registry_disasm.py` | Osm 注册表/工厂/MapStage 反汇编与引用扫描 |
| `tools/hitbox_bake.py` | MBS s3/s5 命中盒导出（Gwen/ElfKnight，`--selftest`） |
| `tools/hitbox_check.mjs` | 命中盒契约自检（16 角色 / 段数/范围/翻转，无需浏览器） |
| `tools/accept_playable.mjs` | 可玩性确定性逐帧验收（58 项，含触屏/hitbox/多主角/新敌人/过关演出/波次/投射物阻挡/kind9 整关/场景层动画/旧回放字幕/旧回放连续推进） |
| `tools/route_walk.mjs` | 旧资源回放，通过定位到右边界检查原地切换 |
| `src/` | three.js 运行时：quad 动画、玩家、敌人 AI、物理与场景包（见 src/README.md） |
