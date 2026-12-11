# INDEX — odin-sphere-port 结构索引

> 结构变更后更新本文件。给 agent 快速定位用。

## 顶层

- `README.md` — 门面：定位、事实基线、三条路线、法律边界
- `AGENTS.md` — 开发约定与硬性纪律
- `PROJECT_PANORAMA.md` — 路线图与进度
- `docs/` — 设计文档（编号 `NN-标题.md`）+ `decisions/` ADR
- `tools/` — 解包 / 转换 / 分析脚本
- `src/` — three.js 运行时
- `data/` — **不入库**：pkg / dump / 解包产物
- `.log/changes.log` — 变更日志

## 文档

| 路径 | 职责 |
|---|---|
| `docs/00-讨论日志.md` | 决策链与断点续接 |
| `docs/01-资产管线.md` | 五层解包计划与验证信号 |
| `docs/02-体积账单.md` | Phase 0 交付物：3.318 GB 的格式分解 |
| `docs/03-CPK解析笔记.md` | CPK / UTF 表 / CRILAYLA 的实测与坑 |
| `docs/decisions/0001-源版本与路线选择.md` | 为什么选 Web + PSV `PCSG00524` |

## 代码

| 路径 | 职责 |
|---|---|
| `tools/cpk_extract.py` | CPK 解析：`--list` / `--stats` / `--extract`；含 UTF 表解密与 CRILAYLA 解压 |
| `src/` | three.js quad 渲染运行时（待建） |
