# odin-sphere-port 项目全景

## 当前状态

- **Phase 0 取证完成**：CPK 解析 + 体积账单 + FTEX 解码 + ODB 演出时间线 + FMBS quad 动画库
  （1518 文件零错误）。逐字对齐复审（docs/11）覆盖 6 个 CPK/9748 条、8 个烘焙产物、
  4 个场景、文本与音频，**0 差异**。
- **Phase 1/2 可玩切片跑通**：走位 + 三段连击 + 跳跃 + 格挡 + 敌人交战 + 掉血/K.O.；
  物理、多敌人 AI、投射物、交叉淡入+逐层形变匹配已落地；`accept_playable` **56/56**。
- **Phase 3 已起步**：OSB kind9 逐实例组装 **467/467** 场景（89,776 层 / 655,132
  quad / 2,855 平台 / 1,024 出生点，docs/32），经 `stage_manifest` 加载；5 主角
  线性关卡链 `?route=`（773 步）；469 场景可浏览（`?browse=1` Q/E）、12 敌人可生成、
  SD_Font 字幕；Area30 单关保留目标/出口/纵镜/延迟出生（accept 56/56）。
  五条路线均连续走查至终点（Gwen 139 / Cornelius 170 / Mercedes 149 /
  Oswald 151 / Velvet 164，773/773 步，`tools/route_walk.mjs`）。
- 未完成：剧情事件/objective 文案、AT9 音频解码、Vita3K 同帧基线、场景纹理跨场景去重。
  场景层动画已落地（docs/33：465/466 场景、50,880/89,773 层）；stage↔rig placement
  已由 kind9 实证（docs/31）。

## 工程骨架

```text
odin-sphere-port/
├── README.md
├── AGENTS.md
├── INDEX.md
├── PROJECT_PANORAMA.md
├── docs/
│   ├── 00-讨论日志.md
│   ├── 01-资产管线.md
│   └── decisions/
├── tools/
├── src/
└── data/            ← 不入库
```

## 路线图

| 阶段 | 目标 | 验收 | 状态 |
|---|---|---|---|
| Phase 0 | 取证：build 确认 + 五层解包前四层跑通 + 体积分解表 + 纹理解码 | 分类表总计与容器体积对齐（误差 <1%） | **完成**（9748/9748，0 差异；docs/11 对齐复审） |
| Phase 1 | PoC：Gwen 待机动画在 three.js 跑起来 | 与 Vita3K 截图逐帧比对一致 | PoC 已播；基线对比缺素材 |
| Phase 2 | 单角色战斗：行走 + 连段 + 跳跃/格挡 + 受击 | 手感可辨认，帧率 ≥ 60 | 玩法闭环已通；场景/物理/AI/特效已落地。注意：Logic 3.3 ms/帧，但 SwiftShader 软件光栅 rAF 仅 ~14fps，真实 GPU 未测（docs/18） |
| Phase 3 | 单场景可玩：一张地图 + 敌人 + 剧情触发 | 端到端可通关一小段 | **已起步**：osb 拼装 + payload；缺 stage↔rig placement |
| Phase 4 | 体积优化与移动端适配 | 手机上真实设备跑通、首屏加载可接受 | 待开始 |

## 关键风险

| 风险 | 影响 | 触发条件 | 应对 |
|---|---|---|---|
| PKG 拿不到 | 阻塞 | 用户手上只有 PSV dump | 源切 PCSH00218，多一道 GXT 转换 |
| quad 数据无法解析 | 项目终止 | Phase 1 两周内拿不到正确动画 | 退回模拟器路线，或改为"静态画廊"降级形态 |
| 体积远超预期 | 形态缩水 | 核心资产 > 1.5 GB | 只做单章节 + 流式加载 |
| 忠实度漂移 | 性质变化 | 开始"顺便改战斗手感" | 明确分叉：移植版 / 我的版本，二选一记录 |

## 文档导航

- 决策链与断点：`docs/00-讨论日志.md`
- 技术管线：`docs/01-资产管线.md`
- 对齐复审：`docs/11-对齐复审.md`
- 关卡拼装与 payload：`docs/08-osb关卡拼装.md`、`docs/12-osb-payload解析.md`
- ADR：`docs/decisions/`
- 法律边界：`README.md` 末节
