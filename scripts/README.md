# scripts · 复现入口

薄封装，不复制 `tools/` 的逻辑；只负责把命令、日志、证据和命名固定下来。

| 脚本 | 作用 |
|---|---|
| `00_env_check.sh` | 环境自检：版本、数据存在、`play.py --selftest`、`git ls-files data` |
| `01_baseline_accept.sh` | 跑 `accept_playable`，日志进 `artifacts/logs/` |
| `02_continuous_reading.sh` | fresh `walk_reading --all-books` + `audit_reading`，日志进 `artifacts/logs/` |
| `03_archive_run.sh <run_dir>` | 把运行目录的事件/快照复制到 `artifacts/evidence/` |
| `04_patch_snapshot.sh <file...>` | 为改动文件生成补丁快照（含 untracked） |

## 前置

- `python3 -I tools/play.py` 已在 8765 运行（`00` 只做自检，不常驻）。
- 浏览器以一次性配置启动，CDP 在 19327；环境变量 `ODIN_CDP`、`ODIN_ORIGIN`。
- 不连接手机、不碰日常浏览器。

示例：

```sh
scripts/00_env_check.sh
scripts/01_baseline_accept.sh
scripts/02_continuous_reading.sh                 # 生成 RUN_ID
scripts/03_archive_run.sh /tmp/odin-reading-...  # 归档
scripts/04_patch_snapshot.sh src/js/campaign.js tools/playtest_door.mjs
```
