# Odin Sphere（奥丁领域）Web 移植与复活

> 个人游玩 + 个人研究项目。**不发行、不分发游戏文件、不对外发布资产。**

## 一句话定位

把 2016 年《奥丁领域 Leifthrasir》的资产完整解开，用 three.js 在浏览器里复活它的**画面与手感**；逻辑层自己写，不搬游戏二进制。

## 事实基线（已核实，2026-12-11）

| 项 | 结论 |
|---|---|
| 原作 | 2007 年 PS2《Odin Sphere》，Vanillaware 开发，Atlus 发行 |
| 本项目源 | 2016 年重制版《Leifthrasir》，同时出在 PS3 / PS4 / PSV |
| 官方 PC 版 / 任天堂版 | **从未发行**（这是本项目成立的前提） |
| 我玩过的版本 | PSV 繁体中文，编号 `PCSH00218` |
| PS4 繁体中文版 | `CUSA03873`（香港），另有亚洲版（多韩文档案） |
| PS4 版解包体量 | 约 3.3 GB |
| PS2 版 CVM 解包体量 | 约 3.22 GB（社区实测） |
| 中间件 | CRIWARE：CPK 归档容器 + ADX/AT9 音频 + USM 视频 |
| 渲染模型 | Vanillaware 自研 **quad rendering**：只存四角坐标 + 翻转/缩放/旋转，不存帧 |
| 纹理格式 | PS4 = GNF，PSV = GXT；内部编码 DXT3/DXT5 |
| 混合模式 | 归约后三种：普通混合、1/4 加法混合、加法混合 |

## 三条路线（已评估，选 C）

| 路线 | 形态 | 结论 |
|---|---|---|
| A 模拟 | Vita3K（有 macOS Apple Silicon 原生构建） | 用于**基线取证**：跑一遍记下它坏在哪，作为金标准参照 |
| B 现成移植 | `saulob/odin-sphere-leifthrasir-pc`（PS4 静态重编译，Windows/Linux） | 参考架构；macOS 不跑（要 `VK_KHR_push_descriptor` 等 MoltenVK 缺的扩展） |
| **C 本项目** | 资产解包 + three.js 重写 | **当前选择**：一次性产物，电脑手机通用 |

## 全链路的四个判断（决定项目边界）

1. **资产可近乎完整复活**，包括美术、动画、剧情、数值。
2. **逻辑不可移植**：战斗判定、连招取消帧、AI、流程状态机在机器码里，只能照玩逆写。
3. **体积不是主要瓶颈**：3.3 GB 大头是视频 + 三语言语音 + 多语言冗余；中文单语 + webm/opus 后核心可玩资产预期几百 MB 量级（**待实测**）。
4. **现实目标是垂直切片**：一个角色的完整战斗手感 + 一张地图 + 一段剧情。全游戏重写是数人年级别。

## 当前阶段

**Phase 0 — 取证。** 等待 PS4 港中版（`CUSA03873`）PKG 到位，然后跑资产分类统计，产出「3.3 GB 到底由什么构成」的真实账单。

## 目录

```
odin-sphere-port/
├── README.md              门面（本文件）
├── AGENTS.md              开发环境与规范（agent 必读）
├── INDEX.md               结构索引
├── PROJECT_PANORAMA.md    路线图与进度
├── docs/
│   ├── 00-讨论日志.md      决策链与断点
│   ├── 01-资产管线.md      五层解包计划
│   └── decisions/          ADR
├── tools/                 解包/转换/分析脚本
├── src/                   three.js 运行时（待建）
└── data/                  **不入库**：pkg、dump、解包产物
```

## 法律边界（写死在仓库里）

- 素材来源：**我自己购买并本地解密的副本**，仅个人研究。
- 本仓库**不含任何游戏资产**，也不含解密后的可再分发内容。
- **不公开发布**素材、转换产物、或重编译二进制。
- 如对外分享，只分享**工具与解析代码**（不含数据），并保留原作者与发行方署名。
- 灰线可以擦，红线不碰：Vanillaware 的著作权、Atlus 的发行权。

## 参考

- `saulob/odin-sphere-leifthrasir-pc` — PS4 静态重编译，架构参考（GPL-2.0）
- `rufaswan/Web2D_Games` — Vanillaware sprite 在 WebGL/Three.js 中的重组工具链，最相关先例
- `esperknight/cripaktools` — CRI CPK 解包
- Vita3K 兼容条目 #763（`PCSE00899`）/ #1161（`PCSH00218`）
