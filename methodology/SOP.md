# SOP · 边做边写

> 适用于本仓库以及未来所有 PSV / PS 系列镜像的移植探索。

## 1. 开工

1. 读 `AGENTS.md` → `HISTORY.md` → `logs/README.md` → `methodology/PIPELINE.md` / `GATES.md`。
2. 建 `logs/active/<RUN_ID>.md`：目标、输入、环境、计划命令、预期证据、`git status`。
3. 明确边界：哪些数据只读、哪些目录可改、是否需要副本。

## 2. 执行

- 每条构建/运行命令都落 `artifacts/logs/`（`tee` 或重定向），记录命令原文、exit code、时间。
- 关键中间结论写回 `docs/`；不要在会话末尾一次性补。
- 失败先留现场（日志、state、错误 JSON），再修复；不覆盖旧日志。
- 改动前若有未提交进度，先做快照/补丁；禁止 `git reset --hard`、`git clean`、`rm -rf`。
- 运行时改动与测试脚本改动分开记录：**不能为了过测试改游戏语义**。

## 3. 收尾

- 运行 `scripts/03_archive_run.sh <run_dir>` 把 `/tmp` 产物复制进 `artifacts/`。
- 更新 `logs/active/<RUN_ID>.md` 的 Outcome、未验证项、下一步。
- 若产生决策，追加 `logs/decisions.md`（新编号，不复用）。
- 若结构变化，更新 `INDEX.md`、`README.md`、`HISTORY.md`。
- 明确「完成」= 代码/命令 + 日志 + 证据 + 文档。缺一不算完成。

## 4. 考古纪律

- 失败路径与死胡同同样记录（`logs/active/` 的 Failures 表）。
- 被推翻的假设进 `HISTORY.md` 的「被推翻 / 修正的假设」。
- 结论必须能指回日志/证据；没有证据标「未验证」。
- 不把关键证据只留在 `/tmp`。

## 5. 发布边界

- 不提交/外发 ISO、PKG、CPK、解包资产、截图与录像。
- 对外只分享工具、解析代码、统计与方法论；发布前先脱敏本地路径与用户名。

## 6. 对齐优先与证据分级

- 问题优先回原镜像/解包数据找答案（参数表、OSB/OEB、MBS、levels、route_graph），
  其次用原机 trace 佐证；最后才考虑网页适配。
- 每条改动标 A（原数据可证，写文件+字段+数值）/ B（网页导航或适配策略，写边界）/
  C（无依据，禁止合入）。
- 测试机器人里的周期、半径、预算等一律是 B，不能写成原版行为。
- 数据不足以裁决或有两种解释时，停止并询问用户；拍板结论进 `logs/decisions.md`。
