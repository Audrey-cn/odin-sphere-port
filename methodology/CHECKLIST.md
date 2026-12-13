# CHECKLIST

## 开工前

- [ ] 读 `AGENTS.md` / `HISTORY.md` / `logs/README.md` / `methodology/GATES.md`
- [ ] `git status --short --branch --untracked-files=all`
- [ ] `git log -1 --oneline`
- [ ] `git ls-files data` 无输出
- [ ] `python3 -IB tools/play.py --selftest`
- [ ] `node tools/check_browser_isolation.mjs`
- [ ] 8765/19327 空闲；浏览器使用一次性 `--user-data-dir`
- [ ] 建 `logs/active/<RUN_ID>.md`

## 走查中

- [ ] 每条命令 `tee artifacts/logs/...`
- [ ] 失败先保存错误 JSON / events.jsonl / latest.json，再改
- [ ] 运行时改动与测试脚本改动分开提交/记录
- [ ] 不覆盖旧日志；重跑用新 RUN_ID

## 收尾

- [ ] `accept_playable` / 相关专项复测
- [ ] `scripts/03_archive_run.sh <run_dir>`
- [ ] `events.jsonl`、`latest.json` 进 `artifacts/evidence/<日期>-<RUN_ID>/`
- [ ] 改动文件进 `artifacts/patches/`（untracked 用 `git diff --no-index`）
- [ ] 更新 `logs/active/<RUN_ID>.md` Outcome
- [ ] 每个改动/结论标 A/B/C；C 不得合入
- [ ] 更新 `logs/decisions.md`（如需）
- [ ] 更新 `docs/`、`INDEX.md`、`README.md`、`HISTORY.md`（如结构变化）
- [ ] 确认没有把 `data/`、资产、截图提交进 git
