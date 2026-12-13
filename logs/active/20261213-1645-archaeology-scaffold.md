# RUN 20261213-1645-archaeology-scaffold

- **goal**：参照 `月之民` 项目的脚手架，为本仓库补考古层：时间线、RUN/失败记录、原始证据、环境清单、方法论、复现脚本。
- **inputs**：仓库 `main` @ `013f272`；本轮全部走查日志与 `/tmp` 运行目录。
- **env**：见 `manifests/env-versions.txt`。
- **plan**：
  1. 建 `HISTORY.md`、`logs/`、`artifacts/`、`manifests/`、`methodology/`、`scripts/`。
  2. 归档本轮关键 stdout、运行事件/快照、改动补丁。
  3. 更新 `AGENTS.md`、`README.md`、`INDEX.md`、`.gitignore`。
  4. 用新脚本 `scripts/02_continuous_reading.sh` 跑正式 fresh + 审计。
- **expected evidence**：`artifacts/logs/`、`artifacts/evidence/`、`artifacts/patches/`、`HISTORY.md`。
- **git**：工作区大量未跟踪文件（本轮进度）；不执行 `git clean`/硬重置。

## Steps

1. 参考 `项目/月之民` 的 `AGENTS.md` / `HISTORY.md` / `logs/` / `methodology/` / `scripts/` 组织方式。
   - 结果：采用同名分层，但保留本仓库 `docs/NN-*.md` 编号体系。
2. 写 `logs/2026-12-13-continuous-run.md`（18 项失败 + 8 项否决路径）。
   - log：`artifacts/logs/20261213-*`
3. 归档运行证据与补丁。
   - `artifacts/evidence/20261213-continuous-final/`（636K）
   - `artifacts/evidence/20261213-fresh-attempt/`（104K）
   - `artifacts/patches/20261213-*.patch`
4. 生成 `manifests/env-versions.txt`、`data-layout.md`、`tools.md`、`runs.tsv`。
5. 新增复现脚本并 `chmod +x`。
6. 用 `scripts/02_continuous_reading.sh` 起正式 fresh + 审计。

## Failures

| 现象 | 根因 | 处理 |
|---|---|---|
| `diag-cauldron.log` 仅 93 字节 | 该诊断成功，只打印 choices/film/RESULT | 保留为成功证据 |
| 会话 stdout 分散在多个临时目录 | harness 每个后台任务一个文件 | 按 RUN 语义重命名归档，不合并覆盖 |

## Outcome

- done：考古层、归档、脚本、索引与协议更新。
- not verified：正式 fresh 审计结果（正在跑）。
- artifacts：见上。
- next：审计全绿后把结果追加到本文件与 `HISTORY.md`，并刷新 `HANDOFF.md`。
