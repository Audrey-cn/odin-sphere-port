# Agent 2026-12-13 · 敌方 AI 静态取证（第一轮）

## 任务

从本机 eboot/PATCH1 数据里提取敌方 AI 的可对齐参数，用于替换 `src/js/enemy.js` 的网页近似值（105/720/1.5s/52）。

## 结论摘要

- **183 条 × 112 字节的角色属性记录里没有 AI 参数**（`0x815aae50` 构造，`0x815aae7c` 写 `+0x2c` 体宽）；字段是属性 type、hp/atk/def 百分比、rate、宽度、缩放。
- 原程序 AI 参数在 **PATCH1 `DbReg.drg` 的物种段**：`RANGE_SS/S/M/L`、`IDLETIME_DEFAULT`、`MOVE_SPEED`、`DASH_SPEED`、`QUICKMOVE_SPEED_X` 等。
- 四个样本原值：
  - `extra_goblin` → GOBLIN(3538)：RANGE 30/200/400/800；QUICKMOVE 30、DASHSLASH 20、BACKSTEP 10（每帧）。
  - `extra_haunt` → HAUNT(4655)：RANGE 100/300/600/800；MOVE 1.5、DASH 25、QUICKMOVE 45。
  - `extra_elemental_b` → ELEMENTAL(3257)：MOVE 3、DASH 6、DASH_USEDIST 600；无 RANGE 键，vtable 常量 50/100/300/600（推断）。
  - `boss_cauldron` → CAULDRON(5360)：RANGE 100/200/400/700；IDLETIME_DEFAULT 30；EYE/ENGINE 180；ARM_ATTACK_START_WAIT 150。
- RANGE 确为距离阈值：Brigand `0x811f09b8..0x811f0a22` 调 `0x812cf82e` 后比较 `RANGE_S=287`、`RANGE_M=600`。
- 网页对照：105 不是任何敌人参数；720 不是距离（是帧/宽度键）；52 不是移动参数；400 多为 `RANGE_M`；1.5 是 Haunt/Warrior 的 `MOVE_SPEED`（每帧），不是冷却秒数。

## 证据位置

- 参数读取链：`0x81191f94 → 0x81479eae → 0x81479ee8`。
- Getter：Goblin `0x8122c438/444/450/45c`；Haunt `0x81237650/5c/68/74`；Elemental `0x81207b74`；Cauldron `0x811f711e..7142`。
- vtable：Goblin `0x81764020`（RANGE 槽 `+0xb4..+0xc0`）、Haunt `0x8176ad08`、Elemental `0x8174f7bc`。

## 未证明

- SS/S/M/L → 攻击/追击/索敌的语义（只有数值递增与 Brigand 局部比较）。
- 冷却：Haunt/Elemental 连 `IDLETIME_DEFAULT` 都没有；网页 1.5s 无同义键。
- classId → AI vtable 的静态链接未找到。
- 每帧原值 → 网页速度的尺度换算（玩家 9.2/帧 vs 网页）。

## 下一步

- 全物种 `DbReg` 导出（用户已拍板）。
- Vita3K 断点动态证明 RANGE 语义（另一 Agent）。
- 运行时先接能被证实的 `MOVE_SPEED/DASH/QUICKMOVE` 与 `RANGE_L`，其余标 A−/TODO。
