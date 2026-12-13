# tools — 解包 / 转换 / 分析脚本

从仓库根运行。优先 `python3 -I tools/xxx.py`。基础解析为 Python 标准库。注册表复核和新角色烘焙另需 Capstone，音频转码使用 vgmstream-cli 和 FFmpeg。C 校验器可选。浏览器脚本使用 Node 22 以上，macOS 的 WKWebView 检查使用 Swift。

日常启动用 `python3 -I tools/play.py --open`。构建顺序、专用浏览器启动和环境变量见 [HANDOFF](../HANDOFF.md)，最新验收见 [docs/59](../docs/59-启动至终焉验收.md)，先前范围见 [docs/34](../docs/34-章节模式与平台验收.md)。

## 章节版工具

| 脚本 | 职责 |
|---|---|
| `bake_book_lessons.py`、`bake_valkyrie_lesson.py`、`bake_difficulty.py` | 序章课程、训练条件、文字与难度面板 |
| `probe_attack_rates.py`、`probe_damage.py`、`check_damage.mjs` | 原攻击记录、攻防、难度与保命概率 |
| `accept_lessons.mjs`、`accept_plant_lesson.mjs`、`accept_tutorial_oswald.mjs` | 逐间授课、种植读档与实战狂暴 |
| `accept_arrows.mjs`、`accept_arrow_audio.mjs` | 四类弩箭、技能连射和命中声音 |
| `bake_drama_ui.py`、`bake_dialogue.py` | 原版过场书页和暂停，ODB 说话者与颜色表 |
| `accept_drama_ui.mjs`、`accept_pause.mjs`、`accept_settings.mjs` | 序章幕卡、暂停、设置、实测混音链路和按键读回 |
| `bake_arrivals.py`、`bake_battle_locks.py`、`check_camera.mjs` | 门与教学出生坐标、封门、镜头跟随 |
| `accept_field.mjs`、`accept_field_drops.mjs --browser` | 开放战斗、陷阱、蛋、掉落和读档 |
| `bake_village.py`、`bake_cafe.py`、`bake_village_art.py` | 世界地图、村口、两店的料理与演出 |
| `bake_battle_pay.py`、`bake_ranks.py`、`bake_reward_chest.py`、`bake_locks.py` | 战斗钱币、连段、结算、评级箱与钥匙门 |
| `check_village.mjs`、`check_battle_pay.mjs`、`check_reward_chest.mjs`、`check_keys.mjs` | 对照本机输入、库存、开箱、重打和逐门可达性 |
| `accept_village.mjs`、`accept_village_audio.mjs`、`accept_rating.mjs`、`accept_gates.mjs` | 电脑浏览器实战、进村点餐、声音、评级与开门回读 |
| `playtest_departure.mjs`、`playtest_keychest.mjs` | 从据点出发经过世界图、普通宝箱取钥匙 |
| `bake_phozons.py`、`bake_skill_ring.py` | 魔素和魔晶技能列表 |
| `probe_garden.py`、`bake_garden.py`、`bake_seed_pallet.py` | 种植参数、场上动作和一并种植面板 |
| `check_garden.mjs`、`check_garden_animals.mjs` | 七类种子、生长、挂果与羊鸡行为 |
| `accept_garden.mjs`、`accept_planting.mjs` | 浏览器播种、击落、存读、野生花、孵鸡和五人放手帧 |
| `bake_item_use.py`、`bake_item_actions.py` | 提取道具用途、时序、手持轨迹与分级瓶身，先于动作声音烘焙 |
| `accept_item_motion.mjs`、`accept_item_effects.mjs`、`accept_menu_keys.mjs` | 五人下蹲/食用/药剂动作，THROW/DUMP 八类药瓶效果（释放帧扣物、伤害/状态、视觉音效与清理），菜单方向及翻页改键 |
| `remote_sv1_browser.mjs`、`accept_remote_suite.mjs`、`run_final5_remote.mjs` | sv1-win 远端硬解浏览器（SSH 反向服务 + CDP 转发，Intel Iris Xe/D3D11）；专项套件与 final5 全量收口 |
| `probe_bodies.py`、`accept_bodies.mjs` | 地面角色体宽、挤压、近身命中和脱身 |
| `bake_mix.py`、`bake_cooking.py`、`bake_transmute.py` | 调合、料理、地面掉落物变换 |
| `bake_attic_audio.py`、`bake_action_audio.py`、`bake_surfaces.py` | 声音注册表、动作时间线、脚下材质 |
| `accept_attic_audio.mjs`、`accept_surfaces.mjs` | 阁楼音符及地面切换 |
| `accept_crates.mjs`、`accept_mix.mjs`、`accept_potions.mjs`、`accept_transmute.mjs` | 木箱、调合、药效与变换 |
| `accept_cooking.mjs`、`accept_dining.mjs`、`accept_phozons.mjs`、`accept_saves.mjs` | 料理教学、五人餐厅、魔素收支及存档 |
| `audit_reading.mjs <走查目录>` | 独立复核新档连续走查的过门、飞行、战斗、结局与档案 |
| `walk_reading.mjs --all-books`、`walk_ending.mjs` | 空白隔离档实际选书、战斗、过门、剧情拖动和结局 |
| `walk_reading.mjs --hero=<name>` | 单卷独立跑（开发期回归，不带终焉） |
| `walk_books_parallel.mjs --seed=<complete.json>` | 五卷五上下文并发回归（默认 5 并）；`--seed` 用已完成存档解锁书架，只删目标卷存档/教学/剧情。最终验收仍用串行 `--all-books` |
| `bake_boot.py`、`probe_attic.py`、`bake_archive.py` | 启动、阁楼程序状态和文本资料库 |
| `bake_story_flow.py`、`bake_finale.py` | 教学和终焉 ORB、演出条件、终焉角色 |
| `bake_flight_stages.py`、`bake_shooters.py` | 梅赛德丝两张飞行关的滚屏、出场、角色、攻击与判定 |
| `accept_aerial.mjs`、`accept_flight.mjs` | 异空间、链跳、长时飞行与飞行关结算读档 |
| `accept_climb.mjs`、`playtest_height.mjs` | 高差门的输入规划和实测，见 [跨层过门](../docs/84-跨层过门.md) |
| `bake_techniques.py`、`probe_movement.py` | 五人特殊动作、命中段与原始位移参数 |
| `bake_foes_extra.py`、`bake_levels.py` | 增补敌人、等级、首候和重复出场间隔 |
| `bake_loot.py`、`bake_ring.py`、`bake_growth.py` | 箱罐、掉落、道具环、技能树和人物属性 |
| `check_attic.mjs`、`check_archive.mjs`、`check_story_flow.mjs` | 本地状态、文献和剧情分支核查 |
| `accept_boot.mjs`、`accept_tutorial.mjs`、`accept_techniques.mjs` | 启动与教学、战斗动作、过门和进度交接 |
| `accept_loot.mjs`、`accept_growth.mjs` | 开箱、食用、升级、装备、技能和旧存档迁移 |
| `accept_finale.mjs`、`accept_history.mjs` | 终焉战斗与分歧、回顾和片尾谢幕 |
| `play.py` | 回环地址本地服务、gzip、缓存验证、音频 Range 与启动器 |
| `build_routes.py` | 旧场景清单和 `--graph` 房间图，支持 `--verify` |
| `audit_routes.py` | 从源记录交叉核查章节连接和旧表误差 |
| `enemy_registry.py` | 核验普通和 NPC 注册表及资源绑定 |
| `stage_motion.py` | 视差、地面、镜像、演员位置、色彩和补充动画 |
| `stage_affine.py`、`accept_snow.mjs` | [场景静态变换](../docs/90-场景静态变换.md)，从 OSB 复算旋转与斜切并复测雪山遮挡 |
| `stage_tracks.py` | stage_motion 后重建 FMBS 副轨与首轨补充数据，`--verify` 按源复算 |
| `bake_menu.py`、`bake_hud.py` | 标题、阁楼、暂停、战斗量表和雷达 |
| `bake_footwork.py`、`check_footwork.mjs` | 角色转身、停步辅包和脚下位移验证 |
| `bgm_map.py` | 从本地源表生成或复核章节配乐 |
| `accept_menu.mjs`、`accept_hud.mjs`、`accept_stages.mjs` | 标题至读档、界面跟随和场景前后景的浏览器检查 |
| `accept_footwork.mjs`、`accept_bgm.mjs --rooms` | 冷页面动作采样提交、BGM 与 AMB 双轨实播、过章和切歌 |
| `story_events.py` | 按房间导出事件、触发点与字幕索引 |
| `audio_export.py` | 本机音频转码、时序混合和 `--verify --check-lengths` |
| `bake_heroes.py` | 五主角多轨动作与判定，`--foes` 构建敌方包 |
| `drama_export.py` | 从 SSB、ODB、ARD、FMBS 构建或校验剧场 |
| `accept_motion.mjs` | 冲刺、连击、图层和渲染抽样 |
| `accept_audio.mjs` | 原音效索引、浏览器混音及降级 |
| `accept_cinema.mjs` | 书架、章末连播、跳过及原地切章 |
| `accept_drama.mjs` | 剧场播放与字幕，`--all` 逐场抽验 |
| `bake_bosses.py` | 烘焙章节末尾角色和多轨动作 |
| `bake_npcs.py` | NPC 待机、商人动作、交货锚点和同名事件映射 |
| `bake_shops.py`、`bake_prices.py`、`bake_shop_ui.py` | 从本机资源生成货单、道具箱、退让动作、价格、商店面板与音效引用。先烘货单，再烘道具和价格 |
| `check_shops.mjs`、`accept_shops.mjs`、`accept_shop_storage.mjs` | [商店专项](../docs/89-商人交易与道具箱.md)，涵盖离线、固定步长和自然时钟 |
| `verify_crilayla.c` | 供 `verify_alignment.py --native` 使用的 C 解压复核器 |
| `check_campaign.mjs` | 按角色、舞台与 OEB 核对章节数据和覆盖 |
| `check_map.mjs` | 核验 35 张章节地图、连线与推荐方向 |
| `check_rooms.mjs` | 关键门、支撑高度、单向平台和章末映射回归 |
| `audit_terrain.mjs` | 重读 OSB，量化地形投影跳变和门高差 |
| `playtest_browser.mjs` | Node 22 以上的 CDP 隔离上下文与截图工具 |
| `check_browser_isolation.mjs` | 检查存储隔离、页面标识与测试上下文回收 |
| `accept_campaign.mjs` | 入口、门、续玩、触控对白和旋转 |
| `accept_desktop.mjs` | 真实时钟键鼠走查、原地切换和纹理复用 |
| `accept_controls.mjs` | 触摸、键盘、模拟手柄、对白语音与音乐 |
| `accept_levels.mjs` | 高台不可隔层交谈，下穿后可触发对应字幕 |
| `accept_recovery.mjs` | 断网、缺清单、存档受限和据点往返 |
| `accept_webkit.swift` | 独立 macOS WKWebView 五人首章冒烟测试 |
| `walk_campaign.mjs` | 按键推进战斗和实际门，`--cinema` 查自动演出，`--branches` 查岔路，`--homes` 查据点邻居 |

## 现有脚本

| 脚本 | 职责 |
|---|---|
| `cpk_extract.py` | CPK 解析：`--list` / `--stats` / `--extract`；UTF 表 5f/15 解密 + CRILAYLA 解压（非 CRILAYLA 分支的 16 字节前移已修） |
| `ftex_probe.py <root>` | FTEX 全量取证：外层变体/格式/尺寸/type 分布（补丁分支已废弃） |
| `ftex_decode.py <file.ftx>` | FTEX → PNG：DXT1/3/5 + BGRA8888 + Morton 去扭纹；自动处理多纹理/dummy/补丁变体 |
| `odb_probe.py <root>` | ODB 全量取证：记录类型/对象名/指令词/字段范围统计 |
| `odb_dump.py <file.ODB> [--json]` | ODB 演出时间线导出（文本或 JSON） |
| `mbs_dump.py <file.mbs> [--json]` | FMBS quad 动画库全节解析（rect/layer/hit/key/trans/time/obj/track/sb/quad） |
| `mbs_preview.py <file.mbs> --obj/--key` | MBS + 同名 FTEX 单帧光栅化（双线性逆映射，normal/加法混合） |
| `props_probe.py scan [--all]` | 可互动物件普查（文件名/对象名两路）并输出烘焙候选 |
| `web_bake.py <file.mbs> --anims IDLE=STAND_A ...` | MBS 多动作 + FTEX → data/web/<id>（<id>.json + PNG），配合 manifest 供 src/ 播放 |
| `scene_extract.py report/export <area.mbs>` | area MBS 取证 / 导出 `data/web/scenes/<id>/scene.json`（scene@1 契约） |
| `osb_probe.py <file.osb>` | `.osb` 资源引用表解析：头、基址、条目、mbs/ftx 分类 |
| `osb_assemble.py <file.osb> -o <root>` | 按 `.osb` 引用顺序合并多个 mbs rig → 整关 scene@1 包 |
| `osb_payload.py <file.osb...> -o <root>` | `.osb` 表后 payload 解析：传送点/道具/地面折线（stage 坐标，590/590） |
| `audio_probe.py <path>` | `.awb/.acb` 音频容器普查（编码/cue/时长） |
| `text_probe.py <path> [--out <root>]` | `.txt/.fms` 编码识别与结构化导出（纯标准库） |
| `build_manifest.py data/web` | 从烘焙产物重建角色/物件清单（帧数与纹理从 JSON 实算） |
| `classify_assets.py data/dump/cpk` | 全库 magic 聚簇（22 类）与 TOC 字节对账（9748/9748，unknown 0） |
| `enemy_arrange.py [dump_root] [out_root]` | `.oeb/.orb` 解析：unit/wave 记录、舞台坐标、OEB↔OSB 引用、`scene_spawns.json` |
| `fmbs_reparse.py <dump> --selftest` | MBS 独立第二实现：1518 头、quad/layer/obj/time、blend 分布断言 |
| `odb_reparse.py <dump> [--ftx] --selftest` | ODB 独立第二实现：1986 头、对象/记录/类型/字段与 FEOC 尾断言 |
| `orb_payload.py <orb...> --selftest` | ORB payload 逐字节解析：MAPSTAGE/PORTAL 节点与门户对账 |
| `stage_map.py` | stage↔scene 变换候选、匹配评分与置信度 |
| `bake_all.py` | 467 场景几何烘焙：rig 哈希缓存、场景 manifest、体积/耗时报告 |
| `verify_bake_all.py` | 全场景结构自检 + 独立 4×4 矩阵校验 |
| `scene_library.py --verify` | 467 场景接入 data/web/scenes：硬链接、清单/哈希锁、HTTP 冒烟 |
| `osb_stage_scene.py --all --workers 6` | kind9 逐实例整关组装：scene@2 + 平台/出生/门线，`--selftest` 三场景 |
| `stage_library.py` | kind9 场景接入 `data/web/scenes/k9_*` + `stage_manifest.json`（非破坏） |
| `dedupe_textures.py` | 跨场景同内容 PNG 硬链接去重（默认 work/stage_scenes + web/scenes，自带残留自检） |
| `hitbox_bake.py --selftest` | MBS s3/s5 命中盒导出：默认 Gwen/ElfKnight，可传其余已烘焙角色（复用 bake_characters 映射） |
| `hitbox_check.mjs` | 命中盒契约自检：覆盖全部含 hitbox.json 的角色（段数对齐、盒范围有限、镜像翻转） |
| `bake_characters.py --selftest` | 批量烘焙 4 主角 + 10 战斗敌人（14 rig，调用 web_bake） |
| `font_export.py --selftest` | 字体图集 + 3,723 格字形映射导出到 `data/web/font/` |
| `text_export.py --selftest` | 660 文件 / 27,578 条文本导出到 `data/web/text/` |
| `osm_registry_disasm.py --selftest` | Osm 项注册表/工厂/MapStage 反汇编与引用扫描 |
| `onelevel_check.py <scene_dir>` | 单关数据包校验：平台/出生/门/出口越界与覆盖 |
| `font_map.py --selftest` | 字体图集网格 + 字符索引（3,723 格，覆盖率报表） |
| `eboot_extract.py --selftest` | PSV SELF → ELF 重建（两段 SHA、入口与映射自证） |
| `placement_disasm.py --selftest` | eboot 类元数据/字符串引用扫描与反汇编摘要 |
| `eboot_reloc.py --selftest` | SCE_RELA 12 字节重定位：解码、覆盖校验、应用与 133 条管理器引用 |
| `scene_placement.py --selftest` | MAPSTAGE 锚点/槽记录对照与 placement 假设验证 |
| `verify_bake.py <path> [--strict]` | 烘焙产物校验：段帧总和=frames、UV 在纹理内、dst 不退化、纹理文件存在 |
| `verify_alignment.py [--all/--check ...]` | 逐字对齐复审：CPK↔dump、烘焙↔MBS、场景↔rig、文本、音频（0 差异基线） |
| `frame_compare.py <ref.png> <test.png>` | 像素比对（白底 flatten），diff>2% 退出码 1 |
| `bench_runtime.mjs` | CDP 连 9222 无头浏览器，测运行时逻辑耗时与 rAF 帧率 |
| `accept_playable.mjs` | 可玩性验收：57 项确定性逐帧检查（连段/跳跃物理/边界/平台/敌人 AI/投射物/交叉淡入+形变匹配/击破特效/震屏/音效/K.O. 演出/整关场景加载/门线出口/场景层动画/回放字幕/旧回放连续推进/HUD），退出码 0/1 |
| `route_walk.mjs` | 旧线性清单回放。`node tools/route_walk.mjs 5 gwen` 直接放到边缘检查原地切换。通关验证请用 `walk_campaign.mjs` |

格式细节见 `docs/03`（CPK）与 `docs/04`（FTEX/ODB）。

## 计划中

| 脚本 | 职责 | 阶段 |
|---|---|---|
| `dds2ktx2.py` | DXT 直通 KTX2（浏览器运行时，不二次有损） | Phase 4 |

## 工具落点

外部工具不进仓库，装在 `data/work/tools/` 或系统 PATH，由脚本按需调用并在输出里记录版本与哈希。

## 纪律

- 每个脚本执行后必须打印**输入体积 / 输出体积 / 处理数量**，便于对账。
- 破坏性操作（覆盖、删除）一律先 `--dry-run`。
- 参照外部实现时在文件头注明来源与许可证。
