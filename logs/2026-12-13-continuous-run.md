# RUN 20261213-连续新档五卷与终焉

> 本文件记录 2026-12-13 这一轮「连续新档」的全部尝试、失败与修正。原始 stdout 已归档到
> `artifacts/logs/`，运行事件/快照在 `artifacts/evidence/`。

## 目标

按 [HANDOFF](../HANDOFF.md) 的下一轮建议 1：用**同一个新档**从标题一路走完五卷与终焉，
再用 `audit_reading.mjs` 独立审计。走查中暴露的问题随手修复并留下证据。

## 输入与环境

- 分支 `main`；起点提交 `013f272`；工作区 39 个已跟踪修改 + 356 个未跟踪文件（本轮工作在其上）。
- 数据：`data/dump/cpk/`、`data/dump/vpk/eboot.bin`、`data/web/` 已在本机；`data/` 不入库。
- 服务：`python3 -I tools/play.py`，只监听 8765 回环。
- 浏览器：Microsoft Edge 159.0.4402.55 `--headless=new`，一次性 `--user-data-dir`，CDP 19327。
- 逻辑帧 60 Hz；所有浏览器验收均在隔离上下文；未连接手机、未碰日常浏览器。

## 命令

```sh
python3 -IB tools/play.py --selftest
node tools/check_browser_isolation.mjs
node tools/accept_playable.mjs                       # 58/58
node tools/accept_menu_keys.mjs --unit
node tools/accept_bodies.mjs --offline
python3 -B tools/probe_bodies.py --verify
python3 -IB tools/probe_combo.py --verify
python3 -IB tools/bake_item_actions.py --verify
python3 -IB tools/bake_action_audio.py --verify
python3 -IB tools/verify_bake.py data/web/item-actions --strict
python3 -I tools/play.py &                           # 或后台
# 专用浏览器（略）
reading_root="$(mktemp -d /tmp/odin-reading-XXXXXX)"
ODIN_OUTPUT="$reading_root" node tools/walk_reading.mjs --all-books &&
  node tools/audit_reading.mjs "$reading_root"/odin-reading-*
```

继续排查时使用 `--resume-from=<Test directory>/latest.json`；审计只认 `fresh` 起点。

## 失败与修正时间线

下表按出现顺序记录。**每一步都先留现场（错误 JSON/事件日志），再改，再复测。**

| # | 场景 | 首次现象 | 根因 | 修正 | 复测 |
|---|---|---|---|---|---|
| 1 | Gwen 1-2 `Area04_11_R` 后补给 | `AssertionError: 桑椹`：吃掉后 2 帧 XP 未变 | 进食在 `EAT_1` 标记帧才施效；旧脚本按「按键即结算」 | `walk_reading.provisions` 推进到 `itemMotion().applied` | 桑椹 +30 XP |
| 2 | Gwen 1-4 `Area04_05_R` | `no XP after eating 8` | 同上；`playtest_farm.use` 也只 tick 4 | `playtest_farm.use` 等提交 | 农场恢复 |
| 3 | 农场种植 | `farm refused ... no bite`，种子不再播种 | 上一修把「需要 `itemMotion`」套到种子/玫瑰；它们环内即时结算 | 只有存在 `itemMotion` 时才等待提交 | 每处 2 果、+60 XP |
| 4 | Gwen 2-35 `Area06_a_10_R` | `Timeout #itemRing[data-ring=ready]`（loading 文本是默认文案，非加载中） | 上一件的 `EAT_1` 只等到 `applied`，`EAT_END` 未放完，冻结态按 I 开不出环 | 两处都推进到 `itemMotion` 返回 `null` | 该房通过 |
| 5 | Gwen 3-46 `Area02_a_15_R` | `no progress`，敌人 `extra_frostben` 1,535 血不降 | 旧特判对 frostben 一律跳起空砍（y≈269，弱点 y123–199）；地面 `KeyJ` 实测 18–31 伤害有效 | 特判改为「地面打不动才跳劈」 | 12 击 1,535→1,298 后转地面模式 |
| 6 | Gwen 3-53 `Area02_a_14_R` | hp=1、GUARD 永动，`no progress` | 格挡在 hp=1 时把伤害钳到 0（`Math.min(hp-1,value)`），只挡不打 | 盾加反击窗口 + hp<45 放弃格挡强攻；KO 重生继续 | 三只 Lv14 巨魔 29,663 步通过 |
| 7 | Gwen 7-144 `Area01_01` | 4 只 Lv39 幽灵野外波；KO 后长距离回场被判 `no progress` | 门接近不喂进度；KO 不复位最近距离 | 门接近计入进度；KO 复位三个基准；非封门预算按跨度；跑动+回避穿越 | 582→8414 全程无 KO、掉 171 血 |
| 8 | Gwen 7-145 `Area51_11_R` | 重生回场被判 `no progress` | 同上（`nearest` 历史最小值不复位） | 同 #7 | 5512 步通过 |
| 9 | Cornelius 5-109 `Area54_a_16` | x=6513 门口 75 处原地 DODGE，`no progress` | 回避每 32 帧打断墙跳/高度处理 | 离门 <180 与竖井不下回避 | 通过 |
| 10 | Mercedes 2-39 `Area57_01` | 高差 800 竖井内原地 DODGE | 回避未看高差 | 与门高差 ≥240 禁回避 | 通过 |
| 11 | Oswald 2-50 `Area54_a_36` | 贴墙原地 DODGE | 回避没有「确实前进」检查 | 自上次回避前进 <20 则不回避 | 通过 |
| 12 | Oswald 7-181 `Area08_19` | 墙前墙跳 100 次，最高 y≈465；向前门不可达 | **运行时缺陷**：分段接缝的 type-2 面被当实体墙 | `campaign.js terrain()` 排除同 x 正反零厚面 | 181→169 通过 |
| 13 | Oswald 7-172 `Area58_29` | 离落穴 448 处站住，`no progress` | `fall.param=688` 过宽；落穴分支不记进度 | 洞上判定 `min(40,param)`；接近洞口算进度 | 88 步落穴→174 |
| 14 | 终焉 3-4 Cornelius vs cauldron | 单条 `Runtime.evaluate` 150s 超时；boss 9,919 血不动 | `missed>=144` 把近战 reach 缩到 `contact+2`；突刺前滑 81 越过 21 宽弱点 | 贴身收缩只给射手；近战固定 `max(84,contact+14)` | 39,395 步取胜（score 251） |
| 15 | 终焉 5-4 Mercedes vs cauldron | `low shots failed`：145 发、boss 8,043/9,919 | `lowShots` 步数上限 12,000 | 上限按 `maxHp` 放大 | 815 发 / 67,068 步通过 |
| 16 | fresh Cornelius 6-139 `Area58_13` | 5 只哥布林野外波，反复 KO 至预算耗尽 | 「贴近 60 帧即开打」把穿越停掉 | 可穿过野外波一律穿越；落穴分支内也跑动回避 | 通过（后续 148/150） |
| 17 | Cornelius 6-160 `Area58_a_00_R` | `loopStage` Lv35：凤凰骑士 + 8 元素，最后一只 283/1444 时耗尽 440,400 步 | 封门战预算按 600 HP 基线 | 改为 `max(360,000, 1200×60×spawns)` | 通过（hp 474） |
| 18 | Mercedes 5-94 `Area01_10` | 门口 87 处仍连按回避，冲过门 200+ 回不来 | 无威胁也回避；门已近仍回避 | 仅「附近有活敌」才回避（半径暂 600，B，待 RANGE 对齐） | 通过 |
| 19 | Gwen 7-144（正式 fresh） | 51,120 步预算耗尽；墙角反复 KO | 旧「跳跃/滑翔越过巡逻」块先于回避执行，Gwen 滑翔落进幽灵群 | 删除该块；回避周期 32→20；保留威胁/位移闸门 | 144 通过；gwen 间隔 32→59 KO，20/12→0 KO |

## 试过但无效 / 已否决的路径

| 尝试 | 结果 | 保留价值 |
|---|---|---|
| 在普通关卡 `__test.spawnEnemy("boss_cauldron")` | `Error: unknown foe`；finale 包不在 campaign foe 表 | 说明 finale 敌人只能从终焉流程进入 |
| 直接 `?campaign=cornelius&ragnarok=1` 打开终焉 | `加载失败 · 請從《終焉》選擇出場角色` | 终焉必须经阁楼选书 → 选角 |
| 对 frostben 使用跳劈（原特判） | 全程 0 伤害；跳攻 y≈269 高于弱点 199 | 证明该特判在当前判定框下失效 |
| 只加「贴近举盾」不加血量下限 | hp=1 时伤害钳 0，永远打不死也死不了 | 血量下限必须存在 |
| 只加回避不加「前进 20」检查 | 贴墙/竖井原地 DODGE | 位移检查必须存在 |
| 只加「接近门算进度」 | 让 `obstructed` 永不触发，野外波只挨打 | 门进度与近敌进度必须分开计数 |
| 把接缝面当实体墙尝试墙跳/跳劈 | 最高 465，墙面 663 高，不可越 | 必须按数据形态排除 |
| 150s CDP 超时 | 战斗被截断，拿不到真实 stuck | 长战改 600s |

## 证据

- 基线：`artifacts/logs/20261213-baseline-accept-58of58.log`（两次 58/58）。
- 首次 fresh 失败：`artifacts/logs/20261213-fresh-cornelius-139.log`。
- 续跑链（五卷+终焉）：`artifacts/logs/20261213-resume-final-pass.log`。
- 终焉 cauldron：`artifacts/logs/20261213-diag-cauldron.log`。
- 运行事件/快照：`artifacts/evidence/20261213-continuous-final/`。
- 代码改动：`artifacts/patches/20261213-*.patch`。
- 结论文档：[docs/131](../docs/131-连续走查与回归修复.md)。

## 结果

- 五卷：Gwen 97 / Cornelius 132 / Mercedes 99 / Oswald 118 / Velvet 90 房全部 `PASS`。
- 终焉：5 轮 25 战 + 两套片尾；`PASS story 204 unique scene records, all 30 ending flags`。
- 基线：`accept_playable` 58/58；只读组全绿。
- **未完成**：正式 `fresh` 起点 + `audit_reading` 的最终盖章（见「下一步」）。

## 未验证 / 下一步

1. 用本轮全部修正重跑一次 `fresh --all-books`，接 `audit_reading`；审计要求以
   `PASS five books and ending continuous` 结尾。
2. 同帧 Vita3K 对照仍缺；脚步并发、矩形命中近似、剧情触发条件仍属近似。
3. 未来 PSV/PS 系列镜像的探索按 `methodology/PIPELINE.md` 执行，所有尝试进 `logs/active/`。

## 追加：final3 审计锁绿（2026-12-13）

- 修复两处辅助升降：`mercedes 6-131` 与 `oswald 5-107` 在纵向未到门高时点击，
  游戏走了辅助升降。`playtest_door` 增加「到门高度才点击」闸门（±95）并允许
  高度规划失败后再次规划；靶向复测两者 `lift:false`。
- 完整串行 fresh：`PASS five books and ending continuous`；审计 `lifts: []`。
- 审计口径：536 房 / 226 战 / 27 解锁 / 6 钥匙箱 / 48 据点 / 35 世界图 / 223 剧卡 /
  245 片 / 204 剧情记录 / 终焉 25；用时 2,065 秒。
- 原始日志：`artifacts/logs/20261213-final3-walk-reading.log`（副本
  `20261213-baseline-final3-audit-pass.log`）。
