# 14 — OEB（EnemyArrange）与 ORB（Round）解析

> 2026-12-11。对 `data/dump/cpk/` 全部 **1,087 个 `.oeb`**（738,333 B）与
> **52 个 `.orb`**（824,372 B）做逐字段解析；OEB 记录遍历与 ORB 引用解析
> **零失败**。产物在 `data/work/enemy_arrange/`（不入库）。
>
> 工具：`tools/enemy_arrange.py`。本文件是**新结论**；docs/13 §4.1/4.2 的
> 头部实测被完整复现，其中两处推断（“24 字节记录表”“0x14/0x18 是记录表
> 尺寸”）在本次被实测修正，见 §3.1。

## 一、结论

1. `.oeb` = 回合内**敌/弹/角色出场编排**：n 条 EventTxt ODB 引用 + 129 字节
   prelude + 定长记录序列。记录只有两种：
   - unit **152 字节**（tag `0x13/0x88`），一条 = 一个出场实体（敌人、NPC、
     宝箱、弹幕/特效指令）；
   - wave **65 字节**（tag `0x12/0x31`），一条 = 下一波，`+0x0c` 是这波的
     unit 数，`+0x26` 是波类型（1=普通，20/21=宝箱）。
   1087/1087 文件按 `unit/wave` 步长精确铺满到文件尾 + 4 字节尾字段。

2. unit 的引擎可用字段已经确定：
   - `+0x27` u8 **class id**（实测 93 种取值，1–105）。1–39 与角色/敌人名
     一一对应（`elfknightA`、`vendor_goblin`…），91/92/95 是弹幕/特效指令
     （`BULLET`/`FIREBREATH`/`SCROLLSPD`/`VULCAN_APPEAR01`…）。
   - `+0x31` f32 **x**、`+0x35` f32 **y**（舞台全局空间；0,0 = 无位置）。
     3,429 个 unit 中 2,532 个有位置，全部为有限浮点，无解析异常。
   - `+0x42` u16 **delay_frames**：实测值 0/10/20/30/50/60/120/180/240/360/600，
     与 60 fps 帧数吻合（中置信，见 §5.3）。
   - `+0x82` u8 serial（文件内递增序号，可作去重/排序键）。
   - 名字槽（NUL 结尾 ASCII）：`+0x71` 角色/NPC、`+0x84` 指令、`+0x14`
     宝箱/物件；397/3429 个 unit 有名字（97 种）。

3. `.orb` = **按剧情顺序排列的场景播放列表**：路径表 + 路径池；每个场景由
   `.osd`（源路径）+ `.osb`（舞台）+ 1..n 个 `.oeb`（敌配置变体）+
   `.mbs/.ftx` 资源组成。52 个 ORB 共 1029 条 OEB 引用、880 条 OSB 引用，
   按相对路径解析**全部命中**（0 缺失）。ORB 的二进制 payload 是舞台图
   （MAPSTAGE/PORTAL + 浮点），本次未逐字段解析。

4. 坐标系：OEB 的 x/y 是**舞台空间（stage space）**，与 OSB 的 stage_rect /
   地面线同域；但 OEB 允许把出场点放在舞台矩形外（空投/上下场/弹幕），
   所以“落在矩形内”不是全称判据。量化见 §6。

## 二、复现与产物

```bash
python3 -I tools/enemy_arrange.py
# 或显式：python3 -I tools/enemy_arrange.py data/dump/cpk data/work/enemy_arrange
```

产物（`data/work/enemy_arrange/`，不入库）：

| 文件 | 内容 |
|---|---|
| `index.json` | 全库统计、class id→观测名、每个 OEB 的 unit/wave 数、引用缺失清单、OSB 坐标校验 |
| `oeb/<章节>/<name>.oeb.json` | 每个 OEB 的 paths / prelude / units / waves（1033 份，RE 与 PATCH1 同名同内容只留一份） |
| `rounds/<章节>/<name>.orb.json` | 每个 ORB 的路径表与场景链（51 份；PATCH1 的 VEL/5_Elrit 与 RE 覆盖同路径） |
| `scene_spawns.json` | 按 round+scene+oeb 汇总的出生点/波次草案（1007 条） |

脚本自检（不满足即抛错，因此下面所有“成功”都有断言支撑）：
- OEB 路径池不越界；prelude 版本/tag 固定；记录步长精确铺满；4 字节尾；
- prelude `0x2a` = 总波数、`0x4c` = 第 0 波 unit 数，两者与记录遍历互证；
- 每条 wave 的 `count` = 其后同类 unit 数；
- ORB 的 n 条路径偏移可读完且不越过声明的池尾；
- 所有 OEB 引用按 `EnemyArrange/…` 相对路径唯一解析。

## 三、OEB 结构

### 3.1 头与路径池

```
+0x00 "OEB\0"
+0x04 u32 = 4         +0x08 u32 = 0        +0x0c u32 = 0
+0x10 u32 n           EventTxt ODB 路径数（全库 n=0..8）
+0x14 u32 pool_end    路径池结束偏移，相对 0x10
+0x18 u32[n]          每条路径相对 0x10 的偏移；n=0 时没有这一项
0x10+off             char[] 路径（如 EventTxt/D3_1_6.ODB），NUL 结尾
```

- **修正 docs/13**：`0x14 = 8 + 24·n` 与 `0x18 = 8 + 4·n` 只是本库路径
  长度恰好都为 20 时成立的巧合公式；真实语义是“池尾偏移”和“首个路径
  偏移”（首路径偏移 = 8 + 4·n）。n=0 时池尾 = 0x18，0x18 起即 prelude。
- 路径池之后是 **129 字节 prelude**（`pool_end_abs = 0x10 + pool_end`）。

### 3.2 prelude（129 字节，实测字段）

| 偏移 | 值 / 分布 | 判读 |
|---|---|---|
| +0x00 | 恒 4 | 版本 |
| +0x04 | 恒 18 (0x12) | 序列化 tag |
| +0x08 | 恒 1 | 固定项 |
| +0x22 | 恒 17 (0x11) | tag |
| +0x26 | 恒 18 (0x12) | tag |
| +0x2a | 1(854)/2(202)/3(29)/4(2) | **总波数**（wave 0 + wave 记录数），与记录遍历 1087/1087 一致 |
| +0x44 | 恒 18 (0x12) | tag |
| +0x48 | 恒 49 (0x31) | tag |
| +0x4c | 0..27 | **第 0 波 unit 数**，与记录遍历一致 |
| +0x66 | 0(496)/1(542)/9(48)/19(1) | 未解（与文件名 HOME/ARRANGE/REST 无关） |
| 其余 | 0；21 个文件在 +0x6a..+0x7b 有非零值 | 未解，疑似可选参数块 |

### 3.3 记录序列

记录从 `pool_end_abs + 129` 开始；每条先读 `u32 @ +4`：

| tag (+4/+8) | 长度 | 数量（1087 文件 / 1033 唯一相对路径） | 含义 |
|---|---:|---:|---|
| `0x13/0x88` | 152 | 3,578 / 3,429 | unit：一个出场实体 |
| `0x12/0x31` | 65 | 266 / 253 | wave：下一波的头 |

文件尾恒 4 字节：1085 个文件为 0，2 个文件是 `0x1e`（未解；两文件内容相同）。

**docs/13 的“24 字节记录”不成立**：24 只出现在上面那条路径长度巧合里，
实际记录是 152/65。按 152/65 步长遍历，1087/1087 精确到达 `len-4`。

### 3.4 unit 字段（相对 unit 起点）

| 偏移 | 类型 | 字段 | 证据 / 置信度 |
|---|---|---|---|
| +0x04 | u32 | 恒 0x13 | 标签；高 |
| +0x08 | u32 | 恒 0x88 | 标签；高 |
| +0x26 | u8 | mode ∈ {0,1,2} | 语义未定（疑似变体/条件）；低 |
| +0x27 | u8 | **class id** | 1–105；与名字/DRG 列表交叉验证；高 |
| +0x31 | f32 | **x** | 舞台空间；有限值 3,429/3,429；高 |
| +0x35 | f32 | **y** | 同上；高 |
| +0x39 | u8 | 0/1 标志 | 未定；低 |
| +0x42 | u16 | **delay_frames** | 0..600，几乎全为 10/30 的倍数；中 |
| +0x44 | f32 | extra_x | 仅 effect 类常有值，与 x 同量级；中低 |
| +0x71 | char[] | 角色/NPC 名 | 298 个 unit；高 |
| +0x82 | u8 | serial | 同文件内递增（69,70,71…）；高（序号，语义未定） |
| +0x84 | char[] | 指令名 | 68 个 unit（BULLET/SCROLLSPD…）；高 |
| +0x14 | char[] | 物件名 | 31 个 unit（TREASURE/OBJ/EGG）；高 |
| 其余 | — | 0 / `0xffff…` 参数区 | 未解；低 |

unit 位置为 0,0 时表示“无位置”（多出现在 class ≥40 的调度/空投记录），
不是世界原点出生点。

### 3.5 wave 字段（65 字节）

| 偏移 | 类型 | 字段 | 实测 |
|---|---|---|---|
| +0x04 | u32 | 恒 0x12 | 标签 |
| +0x08 | u32 | 恒 0x31 | 标签 |
| +0x0c | u32 | **count** | 这波 unit 数；与后续 unit 记录数 253/253 一致 |
| +0x26 | u8 | **wave kind** | 1=209、20=17、4=10、9=7、2=5、0=4、21=1 |
| +0x33 | char[] | 名字 | TREASURE(18)、OBJ(3)、EGG(2)、OBJ1/2 |

wave 记录本身是“下一波”的头：记录顺序 = `wave0 units… [wave rec + units]…`。
即读法为：先读若干 unit（第 0 波），遇到 wave 记录则进入下一波，其 count
是紧随其后的 unit 数。`0x14`/`0x15`（20/21）类波是宝箱/奖励遭遇。

### 3.6 class id 与观测名

1–39 与角色/敌人名对应（同一 OEB 内名字槽交叉验证；这些名字同时出现在
OR 的 `.ssb/.ODB` 与 DRG 的 Chr 注册表，拼写一致，如 `elfknightA`、
`vendor_goblin`）。

| id | unit | 有位置 | 观测名（节选） |
|---:|---:|---:|---|
| 1 | 19 | 19 | dramaSwitch(_A/_B/_C), switch |
| 2 | 1 | 1 | axeknightA |
| 3 | 1 | 1 | berserkerA |
| 4 | 3 | 3 | brigand |
| 5 | 5 | 5 | blom |
| 6 | 5 | 5 | creutz |
| 7 | 228 | 228 | TREASURE, dwarf(A/B/C…) |
| 8 | 26 | 26 | elfhunter(A/B), elfcaster(A/B) |
| 9 | 4 | 4 | elfknightA |
| 10 | 3 | 3 | yngwie, froggerA |
| 11 | 1 | 1 | goblin_npc |
| 12 | 951 | 951 | geistA/giestB/geistC/giestD, OBJ/EGG/A01 物件 |
| 13 | 1 | 1 | grizelda |
| 14 | 50 | 50 | gwendolyn |
| 15 | 9 | 9 | vendorA/B/C, npc01/02 |
| 16 | 91 | 91 | matthew, lilipat(A/B) |
| 17 | 1 | 1 | melvin |
| 18 | 4 | 4 | mercedes |
| 19 | 17 | 17 | milis, meril |
| 20 | 1 | 1 | oswald |
| 21 | 66 | 66 | revenantA |
| 22 | 72 | 72 | — |
| 23 | 16 | 16 | pookaA/B |
| 24 | 7 | 2 | pookaA |
| 25 | 3 | 1 | verdo |
| 26 | 6 | 3 | psypher |
| 27 | 5 | 2 | gwendlyn, oswald |
| 28 | 7 | 5 | sorcerer(A) |
| 29 | 13 | 8 | unicorn(A/B) |
| 30 | 9 | 1 | valentineking |
| 31 | 19 | 16 | valkyrie(A/B), walkyrieA, valkyrie_npc |
| 32 | 3 | 2 | — |
| 33 | 10 | 8 | warrior(A/B) |
| 34 | 112 | 110 | —（未解，量最大的角色类） |
| 35 | 22 | 17 | vendor_vendor_a, vendor_name |
| 36 | 15 | 13 | vendor_ghost |
| 37 | 24 | 24 | vendor_goblin |
| 38 | 33 | 30 | vendor_npc01/02 |
| 39 | 38 | 36 | vendor_pooka02, vendor_pooka, pookaA |
| 91 | 70 | 70 | BULLET, SINMOVE |
| 92 | 22 | 22 | FIREBREATH, RUNNER |
| 95 | 18 | 18 | SCROLLSPD, VULCAN_APPEAR01–03, LAVA_SHOT |

其余 51 个 id（40–90、96、101、102、104、105）未解：1,418 个 unit，其中
566 个带位置；名字槽为空，delay_frames 频出 180/60/120，形态更像
“出场调度/机关/特效槽”而不是有名字的敌人。**不要把 40+ 当成角色 id 使用**，
除非后续找到引擎枚举。

## 四、ORB 结构

### 4.1 路径表

与 OEB 共用一个容器头：`0x10 n`、`0x14 pool_end`（相对 0x10）、
`0x18 u32[n]` 偏移（相对 0x10），随后 NUL 结尾路径池。52/52 池尾校验通过。
路径池后是舞台图 payload（448–18,966 字节），含 `MAPSTAGE00…`/`PORTAL00…`
名字、浮点与 0x07…0x0b 的递增 id；本次**未逐字段解析**，只记录其存在与长度。

全库 52 个 ORB 共 5,309 条路径，扩展名分布：

```
.mbs 1204  .ftx 1204  .oeb 1029  .osb 880  .osd 865  .fms 79  .oed 48
```

- `.oed`（EnemyArrange 定义源）在 48 个 ORB 中出现，**本 dump 不含该文件**；
  OEB 是它的编译产物。
- `.osd` 是 Windows 源路径，`.osb` 是实际舞台文件；15 条 `.osb` 没有配对的
  `.osd`（同一场景的第二舞台变体）。
- 全部 1,029 条 `.oeb` 引用按相对路径存在；54 条引用有 RE/PATCH1 两个候选，
  实测 54/54 内容逐字节相同（PATCH 只是重打包）。

### 4.2 场景链

按路径顺序切分：`.osd` 起一个场景，随后 `.osb` 定舞台，紧随其后的
`.oeb` 都归属该舞台（可多个：不同剧情/battle 变体），`.mbs/.ftx/.fms`
是资源。示例（`COR/1_Endelphia.orb` 第 67–71 条）：

```
Area01_03_R.osd
Area01_03_R.osb
  EnemyArrange/COR/1_Endelphia_ARRANGE11.oeb
  EnemyArrange/COR/1_Endelphia_ARRANGE12.oeb
  EnemyArrange/COR/1_Endelphia_REST07_2.oeb
Area51_16.osd …
```

51 个唯一 round（PATCH1 的 `VEL/5_Elrit.orb` 与 RE 同路径同内容）共
862 个场景段、1007 个 (round, scene, oeb) 组合。回合“顺序”即 ORB 内路径
顺序 + 文件名章节号（`COR/1_Endelphia` … `7_Titania`）；`RoundInfoList.ril`
仍未解，不作为顺序真源。

## 五、与 ODB / OSB / DRG 的关系

1. **OEB 头部的 `.ODB` 不是敌人对象库**：全部是 `EventTxt/*.ODB`（事件文本
   演出），与 docs/04 的 ODB 对象表同一容器但用途不同。docs/13 曾写
   “引用的 ODB 数 = n”，正确但不要据此把 ODB 对象名当敌人名。
2. **名字交叉验证**走的是另一条链：OEB unit 名字（`elfknightA`、
   `vendor_goblin`、`matthew`…）与 OR 的 `.ssb/.ODB`、`DbRegDb.drg` 的
   `Chr/*.txt` 注册标签一致（如 ELFKNIGHT、GOBLIN、MATTHEW），且拼写
   连大小写变体（`walkyrieA`）都能对上。id 1–39 的语义因此可信。
3. **坐标同域 OSB**：OSB payload 的 stage_rect / 地面线来自 docs/12，同为
   舞台空间。OEB 不需要 stage↔scene 变换即可用于“舞台空间出生点”；但要
   写进当前 `scene@1` 的 local spawns 仍需该变换（docs/12 已指出缺失）。
4. **DRG 与 class id 不是同一套编号**：DRG 的 entry index（0..126，按注册表
   顺序）与 OEB class id 不对齐（例如 DRG 的 AxeKnight index=24，OEB 里
   axeknightA=2）。只借用 DRG 的**标签文本**做交叉验证，不要套编号。

## 六、坐标校验（抽样 + 全库）

OSB 矩形来自 `data/work/osb_payload/<scene>.json` 的 `stage_rect`
（docs/12 标“中置信”；部分文件矩形只覆盖主层）。

| 判据 | 带位置 spawn | 落在矩形内 | 比例 |
|---|---:|---:|---:|
| 配对 stage_rect（scene 对应 osb） | 2,532 | 1,756 | **69.35%** |
| 同 round 所有 stage 矩形的并集 | 2,532 | 2,079 | **82.11%** |

- 按类：角色类配对 66.3% / 并集 79.2%；弹幕类 83.6% / 89.1%；
  其余特效 75.2% / 89.7%。
- 超出矩形的 453 个里，**442 个只是 y 高于矩形上沿**（385 角色 + 57 特效），
  x 越界仅 4 个。与 `VULCAN_APPEAR`（y=-845，低于舞台）和 `SCROLLSPD`
  （y=592..830，高于舞台）这类“从画外上下场”的指令语义一致；角色类高
  y 值多为上层平台/空投点，OSB 的 stage_rect 与地面线只覆盖主战斗层。
  因此 x/y 本身可信（有限、同域、可解释），矩形外不等于坐标错。

### 6.1 三组 round → oeb → enemy 人工核对

**A. VEL/5_Elrit.orb → Area12_00 → VEL/5_Elrit_HOME05.oeb（7/7 在矩形内）**

| class | name | x | y |
|---:|---|---:|---:|
| 33 | warriorA | 120.0 | 174.7 |
| 31 | walkyrieA | 1017.0 | 151.0 |
| 19 | milis | 1987.3 | 151.7 |
| 4 | brigand | 3193.0 | 158.0 |
| 35 | vendor_vendor_a | 4725.5 | 177.8 |
| 14 | gwendolyn | 4416.6 | 159.4 |
| 34 | — | 4869.5 | -44.5 |

Area12_00 的矩形 x 16..5619、y -763..224；7 条全部在内，且前 6 条 y≈150
与 OSB 地面线 y=142 相差 9–36（角色站面/略抬），与 docs/12 “舞台空间”结论一致。

**B. MER/6_Volkenon.orb → Area58_17 → MER/6_Volkenon_ARRANGE21.oeb（40 单元，32/40 在矩形内）**

40 条全是 effect 指令：BULLET×36 中的一部分、FIREBREATH×4、RUNNER×2、
SINMOVE×4、SCROLLSPD×3、VULCAN_APPEAR01–03、LAVA_SHOT。矩形 x 0..12960、
y -611..123；8 条越界全部是 VULCAN/SCROLLSPD 的 y（-845、592、702、753、
830…），即画外上下场，不是坐标错。x 全部在 0..14,315 内。

**C. VEL/5_Elrit.orb → Area06_a_00 → VEL/5_Elrit_ARRANGE21.oeb（2 波）**

```
wave 0: 3 units — id42 (0,0, delay=180s?) ; id83 (1652.3,-491.3) ; id83 (2902.3,-481.3)
wave 1: 1 unit  — id84 (0,0)
```

矩形 x 54..5947、y -834..222；两个有位置的 unit 均在内。此链验证
`wave 记录 + count=1` 的读法与 `delay_frames=180` 的波级时间戳形态。
同场景还存在 `VEL/5_Elrit_ARRANGE19.oeb`（1 unit id76），说明一个场景可挂
多个 OEB 变体。

**D. 多 OEB + 宝箱波（补充证据）**
`COR/1_Endelphia.orb → Area01_03_R.osb` 下挂 ARRANGE11 / ARRANGE12 /
REST07_2 三个 OEB。`ARRANGE12` 读到 wave0（5 units：TREASURE + geist ×3 +
id21）与 wave1（kind=21、name=TREASURE、1 unit id88），即 docs/13 提到的
宝箱遭遇；坐标 x≈14,484..15,090 超出该 stage_rect 的 x2=12000，属跨房间/
远端平台（round 并集上限更高），故不作为坐标反例。

### 6.2 y 方向与场景坐标换算（2026-12 实测）

OEB 与 OSB 同为舞台坐标、**y 向下为正**。地面敌人 y 集中在地面线 ±60 内
（Area12：floor=142，warrior/valkyrie y≈116–174）；Geist 的 y=685–932 在
Area01_01 主地面层之下，属于舞台矩形未覆盖的下层/画外点，不能据此翻 y 方向。

场景坐标换算为相对 **最低水平可行走地面** 的 datum：
`scene_y = oeb_y − floor_y`。±60 px 贴地差归零；低于 datum 或高得离谱
（画外）也归零，避免敌人悬空。`tools/osb_stage_scene.py` 按此导出
`spawns[].y`，运行时 `sceneSpawnHeight`（`groundY - y`）再换算成离地高度。

## 七、scene@1 扩展草案

`data/work/enemy_arrange/scene_spawns.json` 每条：

```json
{
 "round": "VEL/5_Elrit.orb",
 "scene": "Area12_00",
 "osb": "Area12_00.osb",
 "oeb": "EnemyArrange/VEL/5_Elrit_HOME05.oeb",
 "space": "stage",
 "spawns": [{
   "x": 120.0, "y": 174.6647, "has_position": true,
   "class_id": 33, "mode": 1, "name": "warriorA",
   "delay_frames": 0, "wave": 0,
   "space": "stage",
   "confidence": {"x":"high","y":"high","class_id":"high",
                  "mode":"low","name":"high","delay_frames":"medium"}
 }],
 "encounters": [{"wave":0,"kind":null,"name":null,"spawns":[0,1,2,3,4,5,6]}]
}
```

接入 `scene@1` 的建议：

- 新增 `spawns[]`：`{x,y,classId,name?,delayFrames?,wave?,space:"stage"}`。
  当前引擎敌人仍是硬编码（ElfKnight x=560），可直接把 A 链 7 个 spawns 当
  第一批数据；`space` 必须保留，因为尚无 stage→local 变换。
- 新增 `encounters[]`：`{wave,kind,name?,spawnIdxs[]}`。只把 wave kind=1
  （普通）当战斗波；20/21 是宝箱奖励，建议单独渲染。
- class id 1–39 可映射到现有角色/敌人资源名；40+ 先不要实例化，用作
  机关/调度占位（1,418 条里只有 566 条有位置）。
- 置信度标注已经逐字段写入导出；引擎侧应把 `mode`/`delay_frames`/`name`
  当作可选，缺失时回退。

## 八、限制与未解

1. ORB payload（舞台图）未解析：MAPSTAGE/PORTAL、浮点、0x07..0x0b 递增 id
   的字段布局仍是黑盒；它可能包含 OEB→具体舞台位置的二次变换，值得后续
   对照 docs/08/12。
2. unit 的 `+0x58..+0x7f` 参数区（大量 `0xffff` 哨兵）、`mode`、`+0x39`、
   `+0x2b`、`extra_x`、prelude `+0x66` 的语义未定。
3. class id 40–90/96/101/102/104/105 的枚举表未找到（DRG 编号不对齐）；
   目前只能按“调度/机关/特效槽”使用。
4. delay_frames 证据是取值全为 10/30 倍且最大 600（10 s @60fps），但尚未用
   Vita3K 录像逐帧验证；按帧数使用前先做一次实机对照。
5. wave kind 4/9/2/0 的含义未定；20/21 有 TREASURE 名字与 wave0 宝箱 unit
   双重证据，置信最高。
6. 无 `RoundInfoList.ril` 的回合顺序解析；ORB 文件名/路径顺序是当前真源。

## 九、验收对账

| 项 | 结果 |
|---|---|
| `.oeb` 文件 | 1,087 / 1,087 解析成功；0 失败；1,033 唯一相对路径（54 条 PATCH 与 RE 逐字节相同） |
| unit / wave 记录 | 3,578 / 266（按 1087 文件）；3,429 / 253（唯一相对路径） |
| 坐标 | 3,429/3,429 有限浮点；2,532 条非 (0,0) |
| `.orb` 文件 | 52 / 52 解析成功；51 唯一相对路径 |
| OEB 引用 | 1,029 条，0 缺失；写入 1,007 个 (round,scene,oeb) 组合 |
| OSB 引用 | 880 条，0 缺失；862 个场景段 |
| 名字 | 397 个 unit 有名字（97 种）；class id 1–39 交叉验证成立 |
| 坐标校验 | 配对矩形 69.35%，round 并集 82.11%；越界 442/453 为 y 高于上沿 |
| 数据落点 | `data/work/enemy_arrange/`（不入库） |
