# Agent 2026-12-13 · 敌方 AI 语义静态取证（纯反汇编）

- **任务**：静态确定原程序 `RANGE_SS/S/M/L` 的控制语义与冷却机制，
  并标定原版每帧速度到网页 `units/s` 的系数。
- **范围/边界**：只读 `data/dump/vpk/eboot.bin` 与 `data/web/*`、
  `src/js/*`；不启动 Vita3K、不启动浏览器、不改 `src/`/`tools/`。
  只允许写 `docs/132`（追加一节）与本日志。
- **输入**：`data/dump/vpk/eboot.bin`（PCSG00524 PATCH1 现场）、
  `data/web/enemy-ai.json`、`data/web/movement.json`、
  `src/js/game.js`、`src/js/enemy.js`。
- **工作目录**：`/Users/audrey/项目/odin-sphere-port`（仓库根）。
- **命令与结果**：
  - `python3 /tmp/odin_static/dump_vt.py` → vtable `+b4..c0` 指针。
  - `python3 /tmp/odin_static/scan_calls.py` → `BL/BLX → 0x812cf82e`
    共 36 个直接调用点。
  - `python3 /tmp/odin_static/catalog_getters.py` → 5914 个
    `movw r0,#idx; bl 0x81191f94` 候选，含 36 个物种的
    `IDLETIME_DEFAULT` getter。
  - `python3 /tmp/odin_static/map_idx.py` → 补丁索引到段/键。
  - `python3 /tmp/odin_static/dump_range.py ...` → 逐段指令。
  - `grep -rn "WALK_SPEED\|MOVE_SPD_MAX" src/js` → 速度用法。
- **改动文件**：
  - `docs/132-敌方AI数据与取证明细.md`（追加“静态语义”一节）。
  - 本日志。
- **证据**：
  - RANGE getter 索引：Goblin 3564..3567、Haunt 4671..4674、
    Cauldron 5361..5364；Elemental 仍是常量 50/100/300/600。
  - Goblin/Haunt vtable 的 `+b4..c0` 指针分别指向上述 getter；
    Cauldron 指针表 `0x81745eb0` 的 `+b4..c0` 指向
    `0x811f711f/712b/7137/7143`。
  - Brigand 构造函数 `0x81559dec` 存 vptr `0x8174075c`
    （块 `0x81740754`+8），其 RANGE 指针在 `0x81740804..10`，
    相对 vptr 是 `+a8..+b4`；槽号不能跨物种硬套。
  - 距离函数 `0x812cf82e`：读 `+0x354` 计算二维距离；`r2=0` 时
    不减半宽（`0x812cf87a`），Brigand 调用正是 `r2=0,r3=2`。
  - Brigand 动作 4 区间：`0x811f09b8` 距离 → `0x811f09c0` 读
    RANGE_S=287、`0x811f09cc` 读 RANGE_M=600 → 区间成立时
    `0x811f0a20` `r2=4` 并 `blx [r5+0x3b8]+0x70`。
  - Brigand 四档：`0x811f2614..2634` 读 4444..4447；
    `0x811f266e` 距离 vs S 分近/远；`0x811f26ee` 距离 > L 放弃远距；
    `0x811f27b8/27ca` 用 M/FARHEIGHT 限制动作 0x6c/0x6b；
    SS 读入但本路径未比较。
  - IDLETIME：Brigand getter `0x811ef60c` 读 4375=90 或
    4376=30；Goblin `0x8122c408` 读 3570=60，否则
    `0x81215300` 读 2509=0；Cauldron vtable 槽用的是
    5369 EYE_IDLETIME=180，body `IDLETIME_DEFAULT=5365` 无 getter。
  - 唯一对象 `vptr+0x5f0` 读取 `0x81210ac4`：idle 非零时用
    `+0x5f4/+0x5f8` 更新 `[r4+0x14]` 位移/计时，不是冷却。
  - `ENEMY.INTERRUPT_INTERVAL=20` 在 `0x81211072..82` 作为递减
    计时器的重装值，是全局周期检查，不是已验证的攻击冷却。
  - `game.js:2302` 用 `physics.MOVE_SPD_MAX*60` 作跑速上限；
    `WALK_SPEED=165` 是硬编码常量（`game.js:1219`），
    165/552=0.2989 是玩法比例，不是世界尺度。
- **未验证 / 未覆盖**：
  - 无 Goblin/Haunt/Cauldron “RANGE getter → 距离比较”的静态调用者；
    36 个距离点中只有 Brigand 两处直接比较 RANGE。
  - Goblin/Haunt vptr 基址未由构造函数证明（题设 `0x81764020/0x8176ad08`）。
  - `0x81210a6e` 的对象类属与 `+0x5f4` ABI 未证明。
  - 未做动态断点、未录两次攻击间隔。
- **下一步 / 风险**：
  - 动态断在 `0x8122c438/0x81237650/0x811f711e`，抓调用栈与比较值；
    或在 `0x81191f94` 条件断点过滤 3564..3567/4671..4674/5361..5364。
  - 静态下一步是找“构造函数把 RANGE 复制到对象字段”的代码，再追
    字段比较；当前不要把 SS/S/M/L 写成唯一语义。
  - 冷却保持网页值；`MOVE_SCALE` 建议 1.0，基础追走只用
    `MOVE_SPEED*60`，`QUICKMOVE/DASH` 只作爆发。
