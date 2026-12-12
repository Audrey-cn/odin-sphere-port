# Odin Sphere（奥丁领域）Web 移植与复活

> 个人游玩 + 个人研究项目。**不发行、不分发游戏文件、不对外发布资产。**

## 一句话定位

把 2016 年《奥丁领域 Leifthrasir》的资产完整解开，用 three.js 在浏览器里复活它的**画面与手感**；逻辑层自己写，不搬游戏二进制。

## 事实基线（已核实，2026-12-11）

| 项 | 结论 |
|---|---|
| 原作 | 2007 年 PS2《Odin Sphere》，Vanillaware 开发，Atlus 发行 |
| 本项目源 | 2016 年重制版《Leifthrasir》**PSV 版**，`PCSG00524`（日版基底 + 3DM 汉化补丁，VPK 未加密） |
| 官方 PC 版 / 任天堂版 | **从未发行**（这是本项目成立的前提） |
| 我玩过的版本 | PSV 繁体中文 `PCSH00218`；手上这个包是 `PCSG00524` |
| PS4 繁体中文版 | `CUSA03873`（香港），另有亚洲版 — 本次未使用 |
| PSV 版解包体量 | **3.318 GB / 9748 个文件**（实测，见 `docs/02-体积账单.md`） |
| PS2 版 CVM 解包体量 | 约 3.22 GB（社区实测，仅作参照） |
| **汉化现状** | 「CHS」包实为 RE（Refined）版：系统 UI 有 7,989 条繁中 `fms`，剧情短句/摘要 797 条；OR 主线 5,851 行中仅 762 行有对应中文，主线剧情未完成汉化 |
| 中间件 | CRIWARE：CPK 容器 + CRILAYLA 压缩 + ADX/AT9 音频；本作无预渲染 USM 视频（op/ending 为 ODB 引擎内演出） |
| 渲染模型 | Vanillaware 自研 **quad rendering**：只存四角坐标 + 翻转/缩放/旋转，不存帧 |
| 纹理格式 | `FTEX`（`.ftx`，2613 个，2.1 GB）：外壳 + FTX0 块内嵌 PSV GXT；**99.6% DXT5**（11303 条），另有 DXT1×8、BGRA8888×10，无 mip/无调色板，Morton 扭纹（详见 `docs/04`） |
| 演出格式 | `.odb`（1986 个）= 剧情舞台调度时间线（对象+按帧指令 MOVE2/PHOZON/FADE…），**不是** quad 动画 |
| 动画格式 | `.mbs`（FMBS，1518 个 / 398 MB）= quad 动画库：对象→轨道→s8 时间线→关键帧→图层→0x78 quad（dst/src 四角+顶点色），blend 仅 0/1/2/6（详见 `docs/05`） |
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
3. **体积结构已实测**：3.318 GB 中纹理 `.ftx` 占 63.5%（2.1 GB）、音频 `.awb` 占 22.4%（742 MB），文本只有 1.3 MB。砍语音是最有效的一刀，纹理按章节分区加载即可。
4. **现实目标是垂直切片**：一个角色的完整战斗手感 + 一张地图 + 一段剧情。全游戏重写是数人年级别。

## 当前阶段

**Phase 0 取证完成**：CPK 解析器（9748 条 TOC，CRILAYLA 解压）、
FTEX 解码器（2613 文件 / 11321 纹理，DXT1/3/5 + BGRA + Morton）、
ODB 演出时间线（1986 文件零错误）、FMBS quad 动画库解析
（1518 文件零错误）均在 `tools/`；逐字对齐复审（docs/11）0 差异。
**Phase 1/2 可玩切片已跑通**：`src/index.html` 里 Gwen 可走位、三段连击、
跳跃、格挡，击碎水晶并与真实敌人（ElfKnight，取自 MBS）交战、掉血、K.O.；
数据侧已批烘 Gwendlyn（8 动作）+ 3 个敌人 rig（brigand/elfknight/salamander），
`verify_bake --strict` 全 PASS，玩法验收 42/42。
**Phase 3 已起步**：`.osb` 多 rig 拼装（area01_01/area03_03 各 59 层）与表后
payload（传送点/道具/地面折线，docs/12）已解析并在运行时加载。
详见 `docs/06-可玩切片与运行时.md`、`docs/08`、`docs/12`。

本地预览：`python3 -m http.server 8765` → http://127.0.0.1:8765/src/index.html
（`?scene=<关卡>` 看单关，`?route=gwen` 走五主角线性关卡链，`?browse=1` Q/E 浏览全部场景）

## 目录

```
odin-sphere-port/
├── README.md              门面（本文件）
├── HANDOFF.md             接力交接文稿（现状/重建/验收/踩坑/下一步）
├── AGENTS.md              开发环境与规范（agent 必读）
├── INDEX.md               结构索引
├── PROJECT_PANORAMA.md    路线图与进度
├── docs/
│   ├── 00-讨论日志.md      决策链与断点
│   ├── 01-资产管线.md      五层解包计划
│   ├── 02…16             取证/运行时/对齐/关卡/payload/分类/任务边界/场景变换
│   └── decisions/          ADR
├── tools/                 解包/转换/分析脚本
├── src/                   three.js 运行时（动画/玩家/敌人/物理/场景/音效）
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
