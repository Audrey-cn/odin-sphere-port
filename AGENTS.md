# AGENTS.md — odin-sphere-port 开发约定

> 给人类开发者与 AI agent 共用。**接手/接力时先读 `HANDOFF.md`，再读 README + docs/00-讨论日志.md，再动手。**

## 项目概述

**odin-sphere-port** — 把《奥丁领域 Leifthrasir》的资产解开并用 three.js 在 Web 上重新实现。

- 平台 / 语言：macOS (Apple Silicon) + 浏览器；工具链 Python 3，运行时 JS（three.js）
- 关键依赖：Python 3 标准库（CPK/FTEX/FMBS/ODB 解析均自研）/ three.js
- 当前阶段：Phase 1/2 可玩切片已跑通，Phase 3（整关/剧情）起步

## 硬性纪律

1. **`data/` 与一切游戏文件永不入库。** `.gitignore` 已拦截；不要用 `git add -f` 绕过。
   参照：`dqb-port` 曾把 557MB RAR + 4.3GB zip 提交进 git，是反面教材。
2. **先取证再实现。** 每层的结论要有实测输出（文件清单、magic 分布、字节分解），不接受"据说"。
3. **不公开发布任何资产或转换产物。** 只分享工具与解析代码。
4. **文档跟着结论走。** 重要发现写进 `docs/`，结构变更更新 `INDEX.md`。
5. **改动分级**：顺手小错直接改并汇报；仓库初始化之外的结构重排、批量删除、外发先问。

## 目录约定

```
odin-sphere-port/
├── README.md              门面 + 定位 + 法律边界
├── AGENTS.md              本文件
├── INDEX.md               结构索引
├── PROJECT_PANORAMA.md    路线图与进度
├── docs/                  设计文档（NN-标题.md）
│   └── decisions/         ADR（一条决策一个文件）
├── tools/                 解包 / 转换 / 分析脚本
├── src/                   three.js 运行时
├── data/                  【不入库】pkg / dump / 解包产物
└── .log/changes.log       变更日志
```

## 数据落点

| 类型 | 路径 | 是否入库 |
|---|---|---|
| 原始 PKG | `data/pkg/` | 否 |
| 解密/解包产物 | `data/dump/` | 否 |
| 纹理/音频/视频转换中间件 | `data/work/` | 否 |
| Web 可用资产（转换后） | `data/web/` | 否（体积+版权） |
| 解析代码、格式说明、统计报告 | `tools/`、`docs/` | 是 |

## 常用命令

```bash
python3 tools/classify_assets.py data/dump/cpk   # 资产分类统计（22 类、unknown 0）
python3 -m http.server 8765                 # 从仓库根起服务（页面 /src、数据 /data 都要可达）
```

## 验收标准（每个阶段）

- Phase 0：拿到"按类别 / 按语言 / 按格式"的体积分解表，总计与容器大小对齐（误差 <1%）
  —— **已完成**：9748/9748、3318.3 MB、0 差异（docs/02、docs/13、docs/11）。
- Phase 1：单角色（Gwen）待机动画在 three.js 中与 Vita3K 截图逐帧比对一致
  —— 运行时已跑通；Vita3K 基线素材仍缺（外部依赖）。
- Phase 2：同一角色的行走 + 一刀，手感可辨认
  —— **已交付并扩展**：三段连击/跳跃/格挡/敌人 AI/物理/K.O.，accept 42/42（docs/06）。
- Phase 3：一张地图端到端（start→objective→exit）—— 起步中：osb 拼装与 payload
  已解析（docs/08、docs/12）；Area30 scene@2（平台/出生/目标/出口）与运行时消费已落地，
  缺 stage↔rig placement（需反汇编 Os2SceneMan）与剧情触发。
