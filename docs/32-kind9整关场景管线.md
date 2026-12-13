# 32 — kind9 整关场景管线

> 2026-12-12 更新。下文 773 步是旧文件列表和边界加载回归。章内有 443 次跳转确定不相邻。实际门图见 [路线核查](37-路线核查.md)。 最新验收见 [章节模式](34-章节模式与平台验收.md)。

> 结论：旧 `bake_all` 把每个 rig 的局部层叠在原点，多 rig 场景会错位；改用
> **OSB kind9 逐实例 `(scale, pos)`**（docs/31）后，467 个场景一次组装成舞台
> 世界坐标，同时导出 kind8 平台、OEB 出生点、kind11 门线。运行时经
> `stage_manifest.json` 解析场景目录，`routes.json` 提供五主角线性关卡链。

## 1. 流程

```bash
python3 -I tools/osb_stage_scene.py --all --workers 6   # data/work/stage_scenes/
python3 -I tools/stage_library.py                       # k9 目录硬链接 + stage_manifest
python3 -I tools/stage_library.py --verify
python3 -I tools/build_routes.py                        # 五主角 routes.json
python3 -I tools/build_routes.py --verify
```

产物：

| 路径 | 内容 | 入库 |
|---|---|---|
| `data/work/stage_scenes/<id>/` | scene@2 + 纹理 | 否 |
| `data/web/scenes/k9_<id>/` | 硬链接的运行时场景 | 否 |
| `data/web/scenes/stage_manifest.json` | 469 条运行时场景条目 | 否 |
| `data/web/scenes/routes.json` | 5 主角 × 139–170 步关卡链 | 否 |
| `data/work/stage_scenes/build_report.json` | 每场景 kind9/层/quad/平台/出生统计 | 否 |

**非破坏**：不覆盖原有 469 个场景目录（其中 464 个与 `data/work/bake_all`
硬链接）；Area30 保留手工 scene@2（唯一带 objective/exits 的关）。

## 2. 坐标约定

- 几何：`scene = obj_rect * scale + instance_pos − stage.x1`；y 以场景内
  **最低的水平可行走地面**归零（`floor_y = max(kind8 水平段)`），向下为正。
  这样所有水平地面在运行时的 `top` 都 ≥ 0，从下往上都能跳达。
- 平台：kind8 水平段 → `platforms[].top`（场景 y，运行时取反成离地高度）。
- 出生：OEB 与 OSB 同为舞台坐标、y 向下为正；`spawn.y` 相对 datum，
  ±60 px 贴地差归零，低于地面/高得离谱（画外）也归零。见 docs/14 §6.2。
- 门线：kind11 `line` 为舞台坐标；`exits[]` 按门的 x 与该 x **每一层
  可行走地面**各给一条 y 触发带（门自身 y 与地面线不同域时不再依赖它）。
  玩家出生点自动避开门线。路线模式另有“走到右边界即过关”兜底。

## 3. 运行时接线

- `src/js/game.js`：`?scene=<id|dir>` 经 `stage_manifest.json` 解析到 `k9_`
  目录；未收录的 id 回退旧目录（Area30）。
- `?route=gwen|cornelius|mercedes|oswald|velvet&step=N` 走 `routes.json`
  线性关卡链；过关后保留 `route` 并 `step+1`。`routes.json` 按章号
  1..7 拼接 ORB 的 `scenes` 顺序，同一场景可在不同章接不同下一关。
- 路线切关**不重载整页**：过关 → 黑屏加载下一场景（3 次重试）→ 移除并
  `dispose()` 旧场景（几何/材质/纹理）→ 清敌人/投射物/物件/待出生 →
  `applySceneData` 重排出生点、边界、平台、出口、HUD → 更新 URL
  （`history.replaceState`）与下一关纹理预热。加载失败保留当前场景，
  1.2s 后自动重试。非路线模式仍整页跳转（`?scene=`/`next_scene`）。
- 路线模式场景无 objective 时，HUD 显示「关卡 n/N：向右走到出口」；
  走到右边界或门线即触发过关。路线跨章的第一步自动显示该章 RE 繁中字幕
  （`msgsheet/DramaMsg_<CODE><N>`，T 翻页、末页关闭）。
- `?browse=1` 的 469 个场景列表同样取 `stage_manifest.json`。
- `src/js/scene-loader.js`：相邻同纹理/同混合 quad 合并为一次 draw call
  （Area01_01 1933 quad → 511 批，调用数 4561→791）。

## 4. 验收（2026-12-12）

- `osb_stage_scene --selftest`：3 场景 PASS（Area30 kind9 3/3、CHAIR 中心
  ≈497.375 handfit）。
- 全量：`--all --workers 6` → **467/467 场景、0 失败**；89,776 层 /
  655,132 quad / 5,003 纹理 / 2,855 平台 / 1,024 出生点（约 10m56s）。
- `stage_library`：**469 场景**（466 kind9 + 3 旧场景保留），89,905 层 /
  656,012 quad / 1,026 出生 / 2,858 平台；`--verify` 唯一 id、纹理齐全、
  旧 469 id 全覆盖。
- 场景层动画（docs/33）：465/466 个 kind9 场景含 `layers[].anim`（50,880 /
  89,773 层，56.7%），scene.json 总量 159→454 MB；帧 0 与静态 quad 逐角一致。
- `build_routes --verify`：5 主角 773 步（GWE 139 / COR 170 / MER 149 /
  OSW 151 / VEL 164），全部场景 id 命中库。
- 运行时手工探针：`?scene=Area01_01` 417 层；`?route=gwen&step=0` 加载
  `Area54_a_18`，走到右边界后原地切到 step1 `Area54_a_00`（3.5s，无整页重载）。
- **路线端到端**：五条路线全部连续走到终点（右边界过关 → step+1 切下一场景）：
  Gwen **139/139**（131 唯一场景，995s）、Cornelius **170/170**（164，1129s）、
  Mercedes **149/149**（146，1203s）、Oswald **151/151**（149，1222s）、
  Velvet **164/164**（144，967s）。取数瞬时失败由 `fetchJSON`（3 次）与
  `loadScene`（3 次）重试兜底，`?v` 固定数据版本 + 下一关纹理预热复用 HTTP 缓存。
- 原地切关抽查 `node tools/route_walk.mjs 12 gwen`：12 步 / 13 唯一场景，
  70s 跑通，逐关 URL 与 objective 同步更新；随后整条 Gwen 路线复跑
  **139/139**（131 唯一场景，698s，含加载失败自动重试）。
- 复现：`node tools/route_walk.mjs 300 gwen`（同理 cornelius / mercedes /
  oswald / velvet；前置与 accept_playable 相同）。
- `accept_playable`：**57/57**（含 kind11 门线、场景层动画、五主角路线首步、路线章首字幕与连续推进）。

## 5. 未做 / 限制

- 没有剧情触发；objective 仅 Area30 手工数据 + 路线模式兜底文案（「关卡 n/N：向右走到出口」）。
- OEB 只映射已烘焙角色 class_id；TREASURE/机关等 class 跳过。
- stage_rect 只覆盖主战斗层，跨房间/上下层出生点可能被 bounds 限制。
- 门线 y 与地面线在部分舞台不同域：出口按门的 x + 该 x 的平台层生成；
  仍对不上的场景用“路线模式右边界兜底”过关。
- 纹理按场景独立导出，`tools/dedupe_textures.py` 按 sha256 把同内容 PNG
  硬链接成一份（799 种内容 / 14,816 个文件，释放 1.97 GiB；物理占用
  data/web/scenes 纹理 0.12 GiB）。scene.json 仍按场景一份（合计约 454 MB）。
