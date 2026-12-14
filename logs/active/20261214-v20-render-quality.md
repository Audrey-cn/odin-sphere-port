# RUN 20261214-v20 · 渲染降载 / 120Hz 插值 / RCAS+Bloom / 金丝琉璃触控

## 基线
- HEAD `74f775c` clean；v1.7 全绿。
- Metal Edge（19327，临时 profile），873×393 DPR2.75，`?campaign=gwen&node=4` + 8×`extra_elfknight`。
- **Before**：DrawCalls **438** / Triangles 57,602 / Script **2.751 ms/帧** / Task **3.233 ms/帧**
  / rAF avg 16.67 / P95 16.8 / max 33.3 ms / textures 7 / geometries 505。
- 证据：`artifacts/logs/bench_v20_baseline.log`；
  截图 `artifacts/screenshots/v2.0-storybook/v20-baseline-battle.png`、`v20-baseline-village.png`。

## Wave 1（并行 Subagent，严格独占写域）
1. 性能引擎：`anim-player.js` / `sprite-batcher.js`(新) / `render-interp.js`(新) / `bench_v20_perf.mjs`(新)
2. 画质：`postfx.js`(新) / `quality.js`(新) / `scene-loader.js`(纹理采样)
3. 触控美术：`touch-pad.js` / `context-actions.js` / `book-theme.js`(新) / `game.css`

主会话独占：`game.js`、`settings.js`、`logs/`、docs、最终回归与 commit。

## Wave 2（主会话）
- renderer `antialias:false, powerPreference:"high-performance"`；接入 interp/skipIdleRender；
- 接入 postfx/quality；`#padSettings` 新增画质三档直点；
- `applyBookTheme(currentHero)` 随书卷切换；syncTouchUI 脏检查；
- 小 JSON gzip_static 评估；bench After + A/B 截图 + 全量门禁。

## 环境 / 纪律
- 不碰 `data/dump`、`data/pkg`；`data/` 不入库；不 push；不碰 ADB/marble。
- Subagent 浏览器端口：1→19328、2→19329、3→19330；19327 归主会话量化。
- 2 轮止损。

## 结果
（待填）

## 结果（2026-12-14）

### 三线
- 性能：`anim-player.js` 材质池化 + 内联动态合批；`render-interp.js`；`tools/bench_v20_perf.mjs`。
  未新建 `sprite-batcher.js`（合批与 slot/ghost 强耦合，统一内联，`?nobatch=1` 回退）。
- 画质：`postfx.js`（RCAS/bloom/vignette，5 pass，dispose 归零）、`quality.js`（3 档）、
  `scene-loader.js` 各向异性 2/4/8。
- 触控：`book-theme.js`、touch-pad 金丝 SVG/真实 atlas/脏标记、context-actions 书签胶囊
  + `iconSrc`、game.css 金丝材质/画质选中态。

### 主会话接线
- renderer `antialias:false, powerPreference:"high-performance"`；`paint()` 统一 postfx；
  resize 按档位 DPR 且 `interp.reset()`；frame 每步 capture + 120Hz apply + eco 跳绘；
  `applyBookTheme(charId)`；`⚙` 入口 + 画质首行 + 打开暂停；heal `iconSrc` 真实水果。
- `#padSettings` 按钮/卡片同 id 冲突修复（按钮 `padSettingsBtn`），画质按钮 44px。
- `settings.js` re-export quality，避免双存储。

### 量化（同房 10 敌，873×393，300 帧）
| | Before | After |
|---|---|---|
| DrawCalls | 438 | **171 (-61.0%)** |
| Script/Task | 2.751/3.233 ms | **2.097/2.547 ms** |
| rAF max | 33.3 ms | **16.8 ms** |
| textures/geometries | 7/505 | 10/209 |
- 子代理同环境 326→40；冻结帧像素签名 100% 相同；`?nobatch=1` 同。
- PostFX：pass-through 99.807% 像素一致；storybook 高频 +17.4%；eco/storybook
  canvas 1091/1746，5 pass；dispose 后 targets/textures 回落。

### 验收
- `accept_mobile_native_ux` PASS（4c/4t，村落 settingsKey 保留）
- `accept_touchpad` PASS（已更新 phozonKey/58px 地板断言）
- `accept_controls` PASS；`accept_playable` 58/58；`accept_finale` 5/5 + 阁楼
- `accept_village_audio` PASS；`accept_mobile` 25 房 60.1/min 59.2 fps，textures 23、heap 326MB
- `walk_books_parallel --jobs=5` 5/5 PASS
- `accept_v20_quality` PASS（按钮 44px；eco 1091 vs storybook 1746；5 passes；关闭恢复）

### 失败/止损
1. v2.0 A/B 初次两张截图为非同一帧 → 改为 `freeze(true)+advance(0,true)` 同帧。
2. `#padSettings` 按钮与卡片 id 冲突 + 暂停布局隐藏按钮 → 重命名按钮、恢复齿轮；
   卡片打开自动暂停，关闭恢复。
3. `accept_touchpad` 仍断言 v1.6 `absorbKey/emitKey` 与 compact 收缩 → 按 v1.7/v2.0
   契约更新（phozonKey/skillKey、58px 地板），非运行时退化。
4. 画质卡在 393px 高度需滚动到「完成」→ 测试补 scrollIntoView（真实用户路径）。

### 体积
- 剩余明文 JSON 1411 个 / 43.8MB，磁盘 gzip 可省 ~36MB；但 `play.py` 按请求动态 gzip，
  不读磁盘 `.gz`，加 gzip_static 不会被服务使用，且可能影响离线工具 → 保持 601 MiB。
