# v2.1 Wave1 Subagent 1 — 静态场景合批

- 目标：降低静态场景/视差 quad DrawCalls；战场 10 敌 <55；像素 0 错层。
- 环境：19328 headless Edge Metal，873×393 DPR2.75，storybook，冻结帧；8765 新 play.py（br→gz）。
- 写域：`src/js/scene-loader.js`、`tools/bench_v21_scene.mjs`、`tools/accept_scene_batch.mjs`、本日志。
- 结论分级：合批与纹理数组均为 **B（网页渲染适配）**；未达标主因是 k9 场景动画层（A 数据事实，保持独立）。

## 取证
- 实际加载的是 `k9_` 场景（`__test.stageInfo` 与 scene.json.br）：
  | 房间 | k9 层数 | anim 层 | quads | 纹理 |
  |---|---|---|---|---|
  | Area04_05_R (battle) | 539 | 115 | 1569 | 4 |
  | Area06_a_23 (village) | 403 | 351 | 2683 | 8 |
  | Area51_a_04_R (swamp) | 91 | 80 | 905 | 5 |
  | Area12_01_R (oswald) | 189 | 20 | 901 | 13 |
- 每层 run 数 ≈ 层数；同名 band 内材质（纹理/混合/solid）频繁交替，故不能跨 run 保序合并。
- 命令：`ODIN_CDP=... node tools/bench_v21_scene.mjs --tag=... --frames=120`，输出 `artifacts/logs/bench_v21_*.json`。

## 实现（已保留，默认关闭）
- `buildGeometry` / `mergeGeometries`：逐 run 生成原始顶点，再按同 band、同材质键、原始 index 顺序拼接；逐顶点/UV/GRID 完全原样复制。
- 批组统一用递增 `renderOrder`，原绘制顺序不变；wrap 层使用 union center/radius 与周期平移。
- `applyFog`：静态 fog 在拼接前按 applyColor 同式烘焙。
- Test-only `?quaddbg=1` 导出 `__sceneDebug`。
- 纹理数组实验：room 级 `DataArrayTexture`（边缘复制 padding + 归一 UV 缩放）曾把 battle 降到 90、swamp 123、oswald 89；但冻结帧出现黑色块状错绘（array 采样/mip 未验证），已改为 `?array=1` 实验开关，默认关闭。
- 开关语义：默认 = HEAD 原路径；`?quads=1` 启用几何合批；`?noquads=1` 强制原路径（与默认等价）。

## 量化结果（renderer.info.render.calls，含 postfx 5 pass）
| 房间 | before | 几何合批 `quads=1` | 纹理数组实验 | 目标 |
|---|---|---|---|---|
| battle | 167 | 124 | 90 | <55 |
| village | 257 | 255 | 236 | 同等下降 |
| swamp | 215 | 209 | 123 | 同等下降 |
| oswald | 160 | 132 | 90 | 同等下降 |

- 战场未达 <55。理论下限：k9 battle 有 115 个独立 anim 层 + 5 postfx，单帧至少 ~120 draw（每 anim 层当前 1 mesh）；若不合并/烘焙动画层，<55 不可达。本轮未改 anim 语义。

## 像素与滚动验证
- 同会话 battle 冻结帧 + 3 机位（x=0/-600/0/600）：`quads=1` vs `noquads=1` 逐像素 diff 5379–5550 / 2,595,481（0.21%），max 通道差 83；差异集中在 wrap 层的 union center/radius 改变整数周期相位（±P），不满足“0 错层”，故不作默认。
- 与 `before-battle-goblin.png` 冻结帧对比差异大（2.2M px），该基线来自旧服务/状态，仅作参考，不作为判据。
- `node tools/accept_scene_batch.mjs` → PASS（calls 下降断言通过；像素差异以 `[risk]` 记录）。

## 失败与止损
1. `materialFor` 收到纹理索引（WeakMap key 报错）→ 存纹理对象。
2. Texture2DArray 默认启用后画面黑块错绘（最大 diff 253）→ 立即回退为 `array=1` 实验，不默认。
3. wrap 合批 union 相位导致 0.2% 像素差 → 不默认；若后续按“同 center/radius 才合并”可望归零但几乎无 draw 收益。

## 未覆盖与风险
- 动画层（makeAnimLayer）未合批；这是 <55 的主因，需另立任务（同 track/同 transform 的 key 合批）。
- 纹理数组 mipmap/采样正确性未验证（黑块），已关闭。
- 视差滚动仅 3 机位、2 个房间变体（battle）；其他房间未逐像素。
- 默认路径未改变，风险限于 `?quads=1` 实验入口。

## 证据
- `artifacts/logs/bench_v21_before_20261214-054857.json`（167/257/210/157）
- `artifacts/logs/bench_v21_scene_after.log`、`bench_v21_after_20261214-061107.json`（90/236/123/89 array2）
- `artifacts/logs/bench_v21_scene_smoke2.log`（124/254/209/131 几何合批）
- `artifacts/logs/accept_scene_batch.log`、`accept_scene_batch.json`
- 截图：`artifacts/screenshots/v2.1-ultra/s1-battle-{freeze,batch-x0..3,noquads-x0..3}.png`

## 可合入判断
- 默认零行为变化（HEAD 等价），`?quads=1` 实验可留作后续继续攻关动画层与 wrap 同相位合并；不建议按当前数字写“达标”。
