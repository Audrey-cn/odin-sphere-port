# src — three.js quad 渲染运行时（Phase 1 PoC）

播放 Vanillaware 的 FMBS 动画：MBS 数据已由 `tools/web_bake.py` 烘焙成
`data/web/<对象>/<对象>.json + tex*.png`，本目录负责渲染与时间线推进。

## 运行

```bash
# 从仓库根起服务（页面在 /src，数据在 /data，根服务两者都能取到）
python3 -m http.server 8765
# 浏览器打开
open http://127.0.0.1:8765/src/index.html
```

操作：`←→/AD` 行走，`J/Z/X` 三段连击，`空格` 跳跃，`K/Shift` 格挡。
`?scene=none` 关闭场景包（用程序化天幕）；`?route=gwen` 按 routes.json 走五主角关卡链；`?foes=full` 追加第二个 ElfKnight 与远程 salamander。
测试钩子 `window.__test`（freeze/advance/reset/place/setPlatforms/spawnEnemy/clearEnemies/animFade/fx/sfx）。

## 数据准备

```bash
python3 tools/web_bake.py data/dump/cpk/Odin2_ORSD/Gwendlyn.mbs \
  --anims IDLE=STAND_A WALK=WALK ATTACK=ATTACK_1_1 ATTACK2=ATTACK_2_1 \
         ATTACK3=ATTACK_3_1 HURT=KNOCKBACK JUMP=JUMP_1 GUARD=GUARD_A \
  -o data/web/gwen --name gwen
# → data/web/gwen/{gwen.json,tex*.png}；敌人与场景见 data/web/manifest.json / scenes/
```

## 模块

| 文件 | 职责 |
|---|---|
| `js/anim-player.js` | 通用 FMBS 播放器：96 槽位 24×24 细分网格双线性 quad、姿态切换、inKey 0/1/2 插值、s7 move/scale、flip、渲染层基址；跨动作 6 帧交叉淡入 + 逐层形变匹配（同纹理按质心配对） |
| `js/enemy.js` | 敌人 AI 与状态机：巡逻/追击/挥击/受击后退/击破重生；远程型射击；包夹上限由 game.js 发放 |
| `js/projectile.js` | 投射物：复用 salamander `FIRE_SHOT` 烘焙动画，命中外放 `BREAK` |
| `js/targets.js` | Phozon 水晶靶（世界坐标判定盒）、命中粒子、计分 |
| `js/world.js` | 程序化夜空（星/月/地平雾）、地面、软阴影 |
| `js/scene-loader.js` | 真实场景包加载（stage_manifest.json → k9_* 目录 / 旧目录，见 docs/32），失败回退天幕；相邻同纹理 quad 合批 |
| `js/game.js` | 主循环（固定 60fps 累加器）、玩家状态机（连段/跳跃/格挡/受击/K.O.）、垂直物理、场景 bounds/镜头钳制、多敌人与投射物调度、击破粒子/闪屏/震屏、HUD、测试钩子；`?char=` 选主角、`?foes=all` 训练场 |
| `js/hitbox.js` | MBS s5 命中盒 → 世界 AABB：同一动画段 move/scale、镜像翻转、受击侧 hurt 分区 + body 盒并集 |
| `js/font.js` | SD_Font 图集文本：glyph_map charmap 逐格绘制、自动换行、缺字系统字体兜底 |
| `js/sfx.js` | WebAudio 合成音效占位（hit/kill/hurt/guard/ko）；`sfx()` 钩子返回触发计数 |
| `vendor/three.module.js` | three.js r160（MIT） |

## 坐标约定

数据（MBS）：dst 像素空间、脚底锚点、y 向下为正；UV 纹素坐标、左上原点。
渲染：three.js y 向上（位置 y 取反）；纹理 `flipY=false`，UV 直用。

## 设计前提（来自 docs/01，PoC 已落地的部分）

- 渲染单位是 **quad**：24×24 细分网格双线性映射，避免两三角形仿射扭曲。
- 混合三批：普通 / 1/4 加法 / 加法（blend id 0/1/2；6 待定）。
- 每图层一个 mesh（22 图层 = 22 draw call，PoC 可接受；后续 InstancedMesh 合批）。

## 已知简化（后续要补）

- 逐段按序号映射图层，每层 UV/dst 都从 JSON 重算（不再假定 UV 恒定）；
  跨动作切换用 6 帧交叉淡入 + 逐层形变匹配（同纹理按质心最近配对，220px 阈值）；
  层身份/UV 级别的形变匹配仍是后续工作。
- inKey 0/1/2 已按阶跃/线性/smoothstep 分支实现。
- 未做 s7 旋转矩阵、sa 跳转（flags 0x024）、hitbox、顶点色/fog、colorize、blend id 6。
- 无 mip（PoC 阶段 LinearFilter 即可）。

Phase 1 验收目标：与 Vita3K 同帧截图逐帧比对（待补基线截图）。
