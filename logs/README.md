# Logs · 记录协议

> 边做边写，禁止会话末尾一次性补记。失败与走错的路径同样要留。

## 目录

| 路径 | 用途 |
|---|---|
| `logs/decisions.md` | 编号决策（D1、D2…），含理由与状态 |
| `logs/YYYY-MM-DD-<主题>.md` | 阶段/门禁叙事：目标、时间线、命令、结果、未验证项 |
| `logs/active/<RUN_ID>.md` | 单次运行的活动记录；`_TEMPLATE.md` 复制后填写 |
| `logs/agents/<日期>-<角色>.md` | 每个 Agent/SubAgent 的独立记录；`_TEMPLATE.md` |
| `artifacts/logs/<日期>-<RUN_ID>-<名称>.log` | 原始 stdout/stderr 全文，只增不删 |
| `artifacts/evidence/<日期>-<RUN_ID>/` | 运行时事件、快照、审计输入（不含游戏资产） |
| `artifacts/patches/<日期>-<描述>.patch` | 代码改动；untracked 文件用 `git diff --no-index /dev/null <file>` |
| `artifacts/screenshots/` | 仅本机证据，默认不入库、不外发 |

## 规则

1. **每个门禁/阶段必须有叙事日志 + 原始输出**；只写「通过了」不算。
2. 记录 **命令原文、exit code、时间、环境**；环境快照见 `manifests/env-versions.txt`。
3. **失败也必须保留**：不覆盖上一次输出；重跑用新 `RUN_ID`。
4. 不把关键产物只留在 `/tmp`；运行结束用 `scripts/03_archive_run.sh` 归档。
5. **不提交游戏数据、密钥、完整解包资产**；`data/` 一律不入库。
6. 日志若包含本机绝对路径或用户名，对外提炼方法论前先脱敏。
7. 结论必须能指回日志/证据；没有证据的结论标「未验证」。

## RUN_ID

`<YYYYMMDD>-<HHMM>-<短名>`，例如 `20261213-2140-continuous-reading`。
