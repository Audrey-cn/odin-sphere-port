# INDEX — odin-sphere-port 结构索引

> 结构变更后更新本文件。给 agent 快速定位用。

## 顶层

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
| `docs/30-音频导出.md` | VAG 1,179 条导出 WAV + audio_manifest；AT9 缺解码器阻塞 |
| `docs/31-placement反编译.md` | OSB kind9 逐实例放置公式；Area30 CHAIR handfit 吻合 |
| `docs/32-kind9整关场景管线.md` | 467 场景 kind9 组装、平台/出生/门线、stage_manifest 与五主角路线 |
| `docs/33-场景层动画.md` | MBS 时间线动画契约/运行时/限制（`layers[].anim`，50,880 层） |
| `docs/decisions/0001-源版本与路线选择.md` | 为什么选 Web + PSV `PCSG00524` |

## 代码

| 路径 | 职责 |
|---|---|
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
| `tools/accept_playable.mjs` | 可玩性确定性逐帧验收（57 项，含触屏/hitbox/多主角/新敌人/过关演出/波次/投射物阻挡/kind9 整关/场景层动画/路线章首字幕/路线连续推进） |
| `tools/route_walk.mjs` | 路线端到端走查：连续走完 `?route=<角色>` 全链（右边界过关 → 下一页重载） |
| `src/` | three.js 运行时：quad 动画、玩家、敌人 AI、物理与场景包（见 src/README.md） |
