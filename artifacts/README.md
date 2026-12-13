# Artifacts · 证据归档

> 只存**证据**，不存游戏资产。默认只提交文本；截图/录像仅本机保留、不发布。

## 目录

| 路径 | 内容 | 入库 |
|---|---|---|
| `logs/` | 命令原始 stdout/stderr 全文 | 是（`*.log` 已加白名单） |
| `evidence/<日期>-<RUN_ID>/` | `events.jsonl`、`latest.json`、各卷/终焉快照（运行状态，不含资产） | 是 |
| `patches/` | 改动文件补丁（untracked 用 `git diff --no-index`） | 是 |
| `screenshots/` | 截图/录像，内部对照用 | **否**（`.gitignore`） |

## 命名

- 日志：`artifacts/logs/<YYYYMMDD>-<RUN_ID>-<名称>.log`
- 证据：`artifacts/evidence/<YYYYMMDD>-<RUN_ID>/`
- 补丁：`artifacts/patches/<YYYYMMDD>-<文件>.patch`

## 规则

1. 失败日志不覆盖；重跑用新 RUN_ID。
2. 关键产物不能只留在 `/tmp`；用 `scripts/03_archive_run.sh` 归档。
3. 不提交 `data/`、资产、截图、密钥；发布方法论前先脱敏路径与用户名。
4. 证据要能被 `HISTORY.md` / `logs/` / `docs/` 指回。
