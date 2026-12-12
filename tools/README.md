# tools — 解包 / 转换 / 分析脚本

全部纯 Python 3 标准库（运行未验证代码请用 `python3 -I tools/xxx.py …`，
数据路径作参数传入，不在 `data/` 内起解释器）。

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
| `audio_export.py [--dry-run/--selftest]` | 音频导出：cue→子流→`data/web/audio` 与 `audio_manifest.json`（VAG 可解，AT9 待外部解码器；见 docs/30） |
| `text_probe.py <path> [--out <root>]` | `.txt/.fms` 编码识别与结构化导出（纯标准库） |
| `build_manifest.py data/web` | 从烘焙产物重建角色/物件清单（帧数与纹理从 JSON 实算） |
| `classify_assets.py data/dump/cpk` | 全库 magic 聚簇（22 类）与 TOC 字节对账（9748/9748，unknown 0） |
| `enemy_arrange.py <path> [--out <root>]` | `.oeb/.orb` 解析：unit/wave 记录、舞台坐标、OEB↔OSB 引用、`scene_spawns.json` |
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
| `build_routes.py` | 五主角线性关卡链 `routes.json`（ORB 章号顺序） |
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
| `accept_playable.mjs` | 可玩性验收：57 项确定性逐帧检查（连段/跳跃物理/边界/平台/敌人 AI/投射物/交叉淡入+形变匹配/击破特效/震屏/音效/K.O. 演出/整关场景加载/门线出口/场景层动画/路线章首字幕/路线链与连续推进/HUD），退出码 0/1 |
| `route_walk.mjs` | 路线端到端走查：`node tools/route_walk.mjs 300 <角色>` 连续走完 `?route=` 全链（右边界过关 → 下一页重载），退出码 0 = 到终点 |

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
