# AGENTS.md — odin-sphere-port 开发约定

> 给人类开发者与 AI agent 共用。**先读 README + docs/00-讨论日志.md，再动手。**

## 项目概述

**odin-sphere-port** — 把《奥丁领域 Leifthrasir》的资产解开并用 three.js 在 Web 上重新实现。

- 平台 / 语言：macOS (Apple Silicon) + 浏览器；工具链 Python 3，运行时 JS（three.js）
- 关键依赖：Python 3 / CriPakTools 或 CriFsV2Lib / three.js
- 当前阶段：Phase 0 取证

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
python3 tools/classify_assets.py data/dump/   # 资产分类统计（待实现）
python3 -m http.server 8765 --directory src  # 本地预览
```

## 验收标准（每个阶段）

- Phase 0：拿到"按类别 / 按语言 / 按格式"的体积分解表，总计与容器大小对齐（误差 <1%）
- Phase 1：单角色（Gwen）待机动画在 three.js 中与 Vita3K 截图逐帧比对一致
- Phase 2：同一角色的行走 + 一刀，手感可辨认
