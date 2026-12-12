# HANDOFF — 接力交接文稿（Odin Sphere Leifthrasir PSV → Web）

> 更新于 2026-12-12（原地切关 + 纹理去重之后）。给下一个接手的 Agent / 协作者。
> **先读本文件，再读 `AGENTS.md`、`README.md`、`docs/00-讨论日志.md`。**
> 目标：把已经跑通五条路线的可玩移植，继续推向"完整关卡 + 剧情 + 音频"。

---

## 0. 一句话现状

**五名主角、五条路线、773 步关卡链已在浏览器里连续可玩**：真实 kind9 整关场景
（467 场景 / 469 目录）、平台/出生点/门线、场景层动画、敌人波次、连击/跳跃/格挡、
K.O. 演出、章首剧情字幕全部接入。验收 `accept_playable.mjs` **57/57 PASS**；
五路线端到端走查 **773/773 步**；最近一次完整 Gwen 路线在**原地切关**代码下
**139/139（131 唯一场景，698s）**。

当前 main 顶点：

- `c16f58b` feat: 路线原地切关（过关不再整页重载）
- `9911c3f` chore: 跨场景纹理硬链接去重（-1.97 GiB）

工作区 clean；`data/` 全部未跟踪（符合纪律）。**没有任何远端 remote**，提交只在本机。

**正在进行 / 未归档**：Cornelius / Mercedes / Oswald / Velvet 四条路线正在
用原地切关代码后台复跑（日志 `/tmp/routes_rest_inplace.log`，任务 id
`bnbqjwqbi`）。若四条约 773 步都通过，把数字补进 `docs/32 §4` 和
`.log/changes.log`；若某条中途 STOP，先看该步日志（场景 id + URL），
按 §7.6 的切关重试链路排查。

引擎仍缺：剧情事件触发（只有章首字幕）、每关 objective 文案（路线模式是
「关卡 n/N：向右走到出口」兜底）、AT9 音频解码（目前 WebAudio 合成占位）。
Vita3K 逐帧基线素材仍是外部依赖。

---

## 1. 五分钟上手

```bash
cd /Users/audrey/项目/odin-sphere-port

# 前置：data/ 已在本机重建好（不入库，新机器要按 §3 重建）
python3 -m http.server 8765      # 必须从仓库根起服务（/src 与 /data 都要可达）

# 验收：需 8765 + 9222 可调试浏览器（启动命令见 §6）
node tools/accept_playable.mjs          # 期望 ACC: 57/57 checks passed

# 路线走查（例：Gwen 前 20 步；300 会一直走到终点）
node tools/route_walk.mjs 20 gwen
node tools/route_walk.mjs 300 velvet
```

浏览器入口：`http://127.0.0.1:8765/src/index.html`
- `?route=gwen&step=0`（或 cornelius / mercedes / oswald / velvet）
- `?scene=Area01_01`、`?scene=none`、`?browse=1`（469 场景浏览，Q/E 切换）
- `?foes=full|all`、`?story=msgsheet/DramaMsg_GWE4`、`?char=oswald`
- 操作：`←→/AD` 走　`J/Z/X` 三段连击　`空格` 跳　`K/Shift` 格挡　`T` 翻字幕页

---

## 2. 环境事实（别重新摸索）

| 项 | 事实 |
|---|---|
| 机型 | macOS Apple Silicon；Python 3.9（系统），所有脚本纯标准库（无 Pillow/ffmpeg） |
| 浏览器 | ZCode IAB 内嵌浏览器无 WebGL；用系统 Edge/Safari，或 headless Edge + SwiftShader |
| 无头验证 | Edge + SwiftShader，软件光栅是唯一瓶颈；逻辑 3.3 ms/帧，rAF ~11–15 fps 正常 |
| 时钟 | 沙箱 `performance.now()/Date.now()` 被虚拟化扭曲 → 一切玩法验证走确定性 `__test.advance(n)` |
| 端口 | 8765 静态服务；9222 Edge CDP（多工具共用，**脚本一律 PUT /json/new 自建 tab**） |
| 数据版本 | `game.js` 固定 `?v=20261212`；重烘焙/重建 data 后**必须改这个版本号**，否则浏览器吃旧缓存 |

---

## 3. 数据管线与产物（当前形态）

```
data/dump/cpk/<包>/…（9748 文件 / 3.3 GB，已解包）
   └─ tools/osb_stage_scene.py --all --workers 6
        → data/work/stage_scenes/<id>/scene.json + tex*.png   （467 场景，JSON 合计 ~454 MB）
   └─ tools/stage_library.py
        → data/web/scenes/k9_<id>/（硬链接）+ stage_manifest.json（469 场景）
   └─ tools/build_routes.py
        → data/web/scenes/routes.json（5 主角 773 步，含 chapter 字段）
   └─ tools/dedupe_textures.py
        → 同内容 PNG 跨场景硬链接（14,816 文件 → 799 种内容，纹理物理 0.12 GiB）
```

关键数字（2026-12-12 实测）：

- 场景：`--all` **467/467 成功**；89,776 层 / 655,132 quad / 5,003 纹理 /
  2,855 平台 / 1,024 出生点。
- 库：466 kind9 + 3 旧场景 = **469 目录**；`stage_library --verify` 全过。
- 路线：GWE 139 / COR 170 / MER 149 / OSW 151 / VEL 164 = **773 步**，
  `build_routes --verify` 全命中。
- 动画：465/466 场景含 `layers[].anim`（50,880 / 89,773 层），契约见 `docs/33`。
- 纹理去重后 `data/web/scenes` 总体约 749 MB（大头是 scene.json，不是纹理）。

重建命令（改生成器后按顺序跑，最后升 `?v=`）：

```bash
python3 -I tools/osb_stage_scene.py --all --workers 6
python3 -I tools/stage_library.py && python3 -I tools/stage_library.py --verify
python3 -I tools/build_routes.py && python3 -I tools/build_routes.py --verify
python3 -I tools/dedupe_textures.py        # 自带残留自检，退出码必须 0
```

角色/敌人/物件烘焙（`web_bake.py`、`build_manifest.py`、`verify_bake.py`）见
旧版流程与 `docs/28`；`verify_bake --strict` 期望 PASS（14 目录）。

---

## 4. 文档索引（先读最新的）

| 文档 | 内容 |
|---|---|
| `docs/06-可玩切片与运行时.md` | 运行时架构、操作、验收 57 项、限制 |
| `docs/07-场景包契约.md` | scene.json 契约与视差语义 |
| `docs/32-kind9整关场景管线.md` | **整关管线**：kind9 组装公式、平台/出生/门线、路线、原地切关、验收 |
| `docs/33-场景层动画.md` | MBS 时间线 → `layers[].anim` 契约与运行时矩阵 |
| `docs/26-全场景接线.md` | 469 场景接入、清单/哈希/HTTP 校验 |
| `docs/27-hitbox导出.md`、`docs/28-角色与敌人烘焙.md` | 命中盒与 5 主角 / 12 敌人 |
| `docs/29-字体与文本导出.md` | SD_Font 图集、msgsheet 路径、剧情表 |
| `docs/30-音频导出.md` | VAG 已导出 WAV；AT9 受解码器阻塞 |
| `docs/31-placement反编译.md`、`docs/23/24/25` | placement 取证链（kind9 已绕开该阻塞） |
| `docs/14-oeb与orb解析.md` | OEB/ORB、出生波次、路线顺序来源 |
| `docs/00-讨论日志.md` | 决策链与踩坑记录 |

---

## 5. 运行时架构（`src/js/`）

| 文件 | 职责 |
|---|---|
| `game.js` | 固定 60fps 累加器、玩家状态机、路线模式、原地切关、字幕、HUD、`window.__test` |
| `scene-loader.js` | 读 scene.json；静态层合批；`layers[].anim` 每 key 合批 + 确定性换帧；`dispose()` |
| `anim-player.js` | 角色动画：96 槽位、双线性 quad、inKey 插值、交叉淡入/形变匹配 |
| `enemy.js` | 敌人 AI：巡逻/追击/挥击/射击/受击后退/击破重生/重力 |
| `projectile.js` / `props.js` / `targets.js` | 投射物、可互动物件、水晶计分 |
| `sfx.js` | WebAudio 合成音效占位（AT9 未解） |
| `font.js` | SD_Font 图集字幕（剧情表、章首字幕） |
| `world.js` | 无场景包时的程序化夜空回退 |

**路线模式的核心（本段是最新代码，别按旧文档理解）**

- `?route=<char>&step=N` 经 `routes.json` 定位场景；无 objective 时 HUD 兜底
  文案「关卡 n/N：向右走到出口」；走到右边界（或 kind11 门线）即过关。
- 过关 1.2s 后 `switchRouteScene(nextScene)`：**不重载整页** → 黑屏 →
  `loadScene`（3 次重试）→ `scene.remove` + `dispose()` 旧场景（几何/材质/纹理）
  → 清敌人/投射物/物件/待出生 → `applySceneData()` 重排 bounds/平台/出生/出口/HUD
  → `routeStep++` → 跨章时加载章首字幕 → `history.replaceState` 更新 URL →
  预热下一关纹理。失败保留当前场景，1.2s 后自动重试。
- 非路线模式仍走整页跳转（`?scene=` / `next_scene`），这条路径没改。
- URL 里的 `route/step/scene` 由 `replaceState` 维护；`?v=` 等其余参数原样保留。

**坐标约定（最容易错）**

- MBS dst：像素、脚底锚点、**y 向下为正** → three 里位置 y 取反；
- UV：纹素坐标、左上原点 → 纹理 `flipY = false`；
- scene 数据 y 向下为正；运行时离地高度 = `-y`；平台 `top` 取反成高度；
- `parallax` 是"远近度"（大=近），运行时 `k = 1 - parallax`。

**测试钩子**（自动化唯一可靠入口）

```js
window.__test = {
  freeze(bool), advance(n), place(x,y), reset(), setKey(code,bool),
  bounds(), objective(), wave(), route(), sceneAnim(), story(),
  spawnEnemy(kind,x,height), clearEnemies(), clearProps(), clearProjectiles(),
  setSpawns(list), animFade(), fx(), sfx(), hitbox(), renderInfo(),
  killEnemy(i), projectileBlock(x,y), maxAttackers(n), maxProjectiles(n)
};
window.__ready, window.__sceneLoaded, window.__stageClear, window.__game_x
```

`advance(n)` 返回 state/x/y/hp/camX/camY/enemy/enemies/projectiles 等；
场景动画验证：`freeze(true); reset(); sceneAnim()` → `advance(60)` → `moved` 增加。

---

## 6. 验收与回归（可复现命令）

```bash
# 起可调试浏览器（SwiftShader；这些 flag 缺一个 rAF/计时就会被节流）
"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" --headless=new \
  --disable-gpu --enable-unsafe-swiftshader --use-gl=angle --use-angle=swiftshader \
  --disable-background-timer-throttling --disable-renderer-backgrounding \
  --disable-backgrounding-occluded-windows --disable-features=CalculateNativeWinOcclusion \
  '--remote-allow-origins=*' --remote-debugging-port=9222 --window-size=1280,720 about:blank &

node tools/accept_playable.mjs               # 57 项，期望 57/57；退出码 0
node tools/route_walk.mjs 12 gwen            # 12 步快速抽查（原地切关）
node tools/route_walk.mjs 300 gwen           # 整条路线到终点（约 11–12 分钟）
python3 -I tools/verify_bake.py data/web --strict
node tools/bench_runtime.mjs                 # 逻辑 ms/帧；SwiftShader 下 ~11–15fps 属正常
```

`accept_playable.mjs` 自建专用 tab（PUT `/json/new`）并关闭它；**不要改成"选第一个 tab"**。
场景加载偶发失败：`waitScene` 每场景 3 次重试（2026-12-12 加），失败会打印
`scene retry diag`（ready/sceneLoaded/readyState/url）。若首轮偶发 FAIL，
先单独 `node /tmp/probe_scene.mjs area03_03` 之类探针确认不是真回归。

---

## 7. 踩坑清单（现象 → 修法）

1. **`time_sum` 少算尾段** → 烘焙一律 `frames = Σseg.f`。
2. **退化槽**（隐藏姿态四角全 0）→ 烘焙丢弃面积 ≤0.5 的层。
3. **浏览器模块缓存**：测试一律 `Network.setCacheDisabled(true)`；数据固定 `?v=20261212`，
   JSON 另带 `{cache:"no-store"}`；重烘焙后升版本号。
4. **透明层压在不透明地面**：地面/亮线设 `transparent:true`，renderOrder `-60/-55`。
5. **CDP 多 page target**：脚本自建 tab；`Page.reload` 轮询会和旧 `__ready` 竞态，
   导航后按 URL/新上下文重新等。
6. **路线切关偶发取数失败**：`fetchJSON` 与 `loadScene` 各有 3 次重试；切关 catch
   会恢复“过关态”并 1.2s 后重试。若固定卡在某个场景，先看服务端是否 404、
   再确认 `stage_manifest.json` 有该 id、`k9_` 目录纹理齐全（`stage_library --verify`）。
7. **`reset()` 会把玩家 x 钳到 `BOUNDS_MARGIN=40`**，而 camera 要到下一帧才更新；
   截帧对比前先 `advance(1)`，否则会误判动画把场景挪了。
8. **场景层动画只在 `layers[].anim` 上**：帧 0 应与静态 quad 逐角一致；比较用
   `frame_compare.py`。`rotX/rotY ≠ 0` 的轨道未导出（只支持 2D）。
9. **scene.json 很大（454 MB / 89k 层）**：浏览器加载与 JSON parse 是主要耗时；
   已做固定版本缓存 + 下一关纹理预热（`prefetchScene`），改数据版本会清掉预热收益。
10. **IAB 无 WebGL**；浏览器扩展头像会出现在 CDP 截图右下（不是我们的绘制）。
11. **CPK 提取丢前 16 字节**：已修（`cpk_extract.py` 非 CRILAYLA 分支补 `seek(foff)`）；
    从 CPK 重导直接用修复后的工具。

---

## 8. 已知限制 / 剩余缺口（按影响排序）

1. **剧情事件未触发**：只有每章第一步自动显示 `msgsheet/DramaMsg_<CODE><N>`
   （GWE/COR/MER/OSW/VEL × 1..7；REST 表已导出但未接线）。场景内事件/对话触发
   还缺 OSD 脚本/事件表的解析结论。
2. **objective 文案**：仅 Area30 手工目标 + 路线模式兜底文案；文本库里没有
   区域/关卡名表，不要凭空编。
3. **音频**：VAG 1,179 条已导出 WAV；AT9 1,525 条无本机解码器（无 ffmpeg/PyAV），
   运行时用 WebAudio 合成占位。接真音频是外部解码依赖问题（docs/30）。
4. **Vita3K 逐帧基线**仍缺（`frame_compare.py` 就绪，缺截图素材）。
5. **场景层动画只覆盖 2D 轨道**；`rotX/rotY ≠ 0` 的轨道被跳过（465/466 场景、
   56.7% 层有动画）。层 `flags/colorize`、`sa` 跳转未做。
6. **placement**：kind9 管线已经用 `obj_rect*scale + instance_pos - stage.x1` 解决
   整关摆放；docs/23–25/31 的 stage↔rig placement 反编译负结论仍成立，别再重复推。
7. **投射物**不与台基/其他敌人碰撞；敌人不互伤；包夹上限 ATTACK ≤2 是设计近似。
8. **K.O.** 为原地重置（非关卡重载），震屏未做方向/衰减调校。
9. **真实 GPU 60fps 未验证**（本环境只有软件光栅）。
10. **纹理去重**：已验证硬链接去重可行且已执行；重建场景后记得再跑一次
    `dedupe_textures.py`，否则物理占用会回升。

---

## 9. 下一步优先级（建议）

**P0（把路线变成"有目标/有事件的关卡"）**
1. 剧情事件触发：找 OSD/事件表里 per-scene 的 DramaMsg/演出调度；没有结论前
   不要把 REST 表硬塞进路线（时序会错）。
2. objective 文案：优先从可证实的数据（场景 exits/spawns/ORB 章名）生成，
   不要编地名。
3. 音频：先确认外部解码器方案（AT9 → opus/wav），再谈接入；VAG 已可用。

**P1（内容与手感）**
4. 场景层动画补 `rotX/rotY` 轨道（先扩 `scene_extract.animation_of`，
   再改运行时矩阵；`docs/33` 有契约与验证法）。
5. 逐场景 objective/事件回归脚本：把 `route_walk` 扩成"每步截帧 + 断言
   scene id / objective / 敌人数量"，防止切关静默回退。
6. 纹理去重自动化：在 `stage_library` 之后自动跑，或 CI 校验 inode 数。

**P2（系统）**
7. 按章节切分流式加载（scene.json 454 MB 是移动端瓶颈）。
8. 真机 GPU 性能基线；SwiftShader 数字不能当交付指标。

**并发边界（经验证可行）**
- 数据侧（`tools/` + `data/`）可多 Agent 并行（烘焙/场景/音频/文本）。
- 引擎侧（`src/`）**必须单线**，同一批文件由一人主控。
- 校验工具与探针脚本可并行；文档最后统一收，避免多人抢同一文件。
- 后台长任务（路线走查）会占 9222 的 tab 与 CPU；与验收不要同时跑。

---

## 10. 纪律提醒（来自 AGENTS.md）

1. `data/` 与一切游戏文件**永不入库**；不要 `git add -f` 绕过。
2. **先取证再实现**：结论必须有实测输出（文件清单/magic/字节分解），不写"据说"。
3. 不公开发布任何资产或转换产物，只分享工具与解析代码。
4. 文档跟着结论走：新发现进 `docs/`，结构变更更新 `INDEX.md`。
5. 改动分级：顺手小错直接改并汇报；结构重排、批量删除、外发先问。
6. 提交信息附 `Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>`；本仓库没有 remote，
   不要假设能 push。

---

## 11. 接力第一天建议动作（按顺序）

- [ ] 读 `AGENTS.md` / `README.md` / `docs/00` / 本文件。
- [ ] 起 8765 与 9222，跑 `accept_playable.mjs`（确认 **57/57** 基线绿）。
- [ ] `route_walk.mjs 12 gwen` 抽查原地切关；再打开浏览器亲手玩 30 秒。
- [ ] 看 `/tmp/routes_rest_inplace.log`（若仍在跑）或复跑一条其余角色路线，
      确认 773/773 在切关新代码下成立，把结果补进 docs/32 与 changelog。
- [ ] `git log --oneline -5` 对齐当前顶点（`c16f58b` / `9911c3f`）。
- [ ] 从 §9 的 P0 选一件，先写探针取证，再动代码。
