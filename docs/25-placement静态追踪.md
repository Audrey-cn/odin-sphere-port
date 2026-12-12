# 25 — placement 静态追踪：Osm 项注册表 / 工厂 / MapStage / 变换管线

> 2026-12-12，第三轮静态下钻（承接 docs/23 §9–10、docs/24 §6）。
> 结论：**Osm 项注册表与工厂已完整恢复；`OsmItem_MapStage` 构造函数已定位，但它是
> 地图画面 item，不消费 ORB MAPSTAGE 矩形；eboot 里唯一的变换数学是“item 局部 4×4
> 矩阵 × 父矩阵”的通用复合，不含 stage→scene 项。** 这是精确负结论，不是猜测。
> 工具：`tools/osm_registry_disasm.py`（自检覆盖本篇全部地址）；
> 证据：`data/work/placement/osm_registry.json`、`osm_transform.json`、`osm_rect_scan.json`。

## 0. TL;DR

| 问题 | 结果 | 证据 |
|---|---|---|
| Osm 项工厂 | ✅ `0x813F6076`，类型 1..22，TBH 表 `0x813F608A` | §2 |
| 工厂注册 | ✅ `0x813F3B3C` → 全局函数指针 `0x81836218` | §2.3 |
| `OsmItem_MapStage` 构造 | ✅ `0x813F3A90`（工厂 type 21，alloc `0x950`） | §3 |
| MapStage 是否消费 ORB MAPSTAGE 矩形 | ❌ 否；它是地图画面的 stage item（`Maps00..07.ftx` 同编译单元） | §3 |
| body+0x1a 的 4×f32 消费点 | ❌ **全 seg1 0 处 word/float 访问** | §5 |
| stage→scene 变换数学 | ❌ 不存在；只有 item 局部矩阵 × 父矩阵 | §4 |
| Area30 残差 | 仍为 handfit `0/0/0.5 px`；矩形原点/中心两种朴素规则被否证 | §6 |

地址口径：对 `data/work/placement/eboot_rebuilt.elf` 的 objdump vaddr **就是运行地址**
（docs/24 §5.1）。本篇所有地址可直接在 objdump / Vita3K 内存中对照。

## 1. 命名与地址修正（先读）

- 类名字符串有两组，**不要混用**：
  - 运行 item 名 `0x816C6EEC..`：`OsmItem_Chara`(0x816C6EEC)、`OsmItem_StageChara`
    (0x816C6EFC)、`OsmItem_MapStage`(0x816C6F10)。
  - 9 类元数据块 `0x817E9140..0x817E97E4`：MapPortal/Stage/Lane/Layer/Floor/Mone/
    Portal/AI/Scroll。docs/23 §3 的 `0x817EA140..` 是旧影子帧（+0x1000），**实际在
    `0x817E9140`**；但 §3 表里的 slot 数（23/23/24/23/24/27/25/23/23）实测仍成立。
- 对象 vtable 本体在另一处（`0x817EA2xx` / MapStage 的 `0x817E8FEC`），与元数据块
  的 `table2` 不是同一张表。构造函数写的是对象 vtable；元数据块是类描述（§2.4）。

## 2. Osm 项注册表与工厂

### 2.1 工厂函数

```
813f6076: push.w {r4,r5,r6,r7,r8,sb,sl,lr}
813f607a: subs   r1, r0, #1          ; 类型 1..22
813f607c: cmp    r1, #0x15
813f6082: bhi.w  #0x813f6a02         ; 越界 -> 返回 0
813f6086: tbh    [pc, r1, lsl #1]    ; 表 0x813F608A，22 项，目标=pc+2*offset
```

解码出的类型表（完整 22 行见 `osm_registry.json`；下表列非 default 的全部行）：

| type | case | alloc | ctor | 说明 |
|---:|---|---:|---|---|
| 1 | `0x813F60CC` | 0x30E8 | `0x813E11D4` | 最大对象（场景/存档级管理器） |
| 2 | `0x813F60B6` | 0x3D8 | `0x813EF324` | Os2StageMan（docs/23 §9.3） |
| 4 | `0x813F60E2` | 0x304 | `0x813B84BA` | — |
| **5** | `0x813F6578` | 0x1C0 | `0x8138E25C` | **OsmItem_Stage**（name `0x817E91F0`） |
| **6** | `0x813F65AA` | 0x110 | `0x8138E6DA` | **OsmItem_Lane**（name `0x817E929C`） |
| **7** | `0x813F65DC` | 0x0A0 | `0x8138F70E` | **OsmItem_Layer**（name `0x817E934C`） |
| **8** | `0x813F660C` | 0x15C | `0x8138D7F2` | **OsmItem_Floor**（内联初始化） |
| **9** | `0x813F6786` | 0x830 | `0x81390670` | **OsmItem_Mone**（name `0x817E94A8`） |
| **11** | `0x813F67B8` | 0x380 | `0x81392398` | **OsmItem_Portal**（name `0x817E9564`） |
| 15 | `0x813F67FA` | 0x2F8 | `0x813F396A` | OsmItem_StageChara（name `0x816C6EFC`） |
| 18 | `0x813F6942` | 0x0AC | `0x81395984` | OsmItem_Scroll（name `0x817E9768`） |
| 19 | `0x813F698A` | 0x12C | `0x81395CE4` | OsmItem_Chara（name `0x816C6EEC`，内联写名） |
| 14 | `0x813F680E` | 0x148 | `0x8138D7F2` | 0x817E3140 族（无名 item） |
| 20 | `0x813F60F8` | 0x12C | `0x8138D7F2` | name `0x817E32A4`（`OmeItem_Round` 族） |
| 22 | `0x813F61B2` | 0x298 | `0x8138D7F2` | vtable `0x817E373C`（无名 item） |
| **21** | `0x813F619C` | 0x950 | `0x813F3A90` | **OsmItem_MapStage** |
| 3/10/12/13/16/17 | `0x813F6A02` | — | — | 无 item（switch default） |

关键点：**类型 5..9、11 与 `.osb` payload 的节点 kind 5..11 一一对应**
（Stage/Lane/Layer/Floor/Mone/Portal）。这解释了为什么 590 个 OSB 的节点 kind
分布是 5..16：payload 就是 Osm 项树的序列化，kind 即 item type id。
（docs/12 把 kind 6/7 猜作“环境/特效”，与本表冲突；语义以本表为准，见 §7 限制。）

### 2.2 工厂被谁调用

工厂本身没有直接 `BL` 调用者（注册式间接调用）：

```
813f3b3c: push {r4,lr}
813f3b3e: bl   #0x81393458
813f3b42: movw r0, #0x6077
813f3b46: movt r0, #0x813f        ; 工厂地址 0x813F6077（Thumb）
813f3b4a: bl   #0x81393468
```

setter/getter：

```
81393468: movw r1,#0x6218 ; movt r1,#0x8183 ; str r0,[r1] ; bx lr   ; [0x81836218]=factory
81393474: movw r0,#0x6218 ; movt r0,#0x8183 ; ldr r0,[r0] ; bx lr   ; getter
```

getter 的调用点：

| 调用点 | 作用 |
|---|---|
| `0x81394008` | `0x81394002`：按 `[owner+0x54]` 的 type 创建子 item |
| `0x81394286` | `0x8139425E`：创建 item，随后按 type 5..22 做二次初始化（TBH `0x813942AA`） |

`0x8139425E` 的调用点只有 `0x81394DB8`（在 `0x81394D84` 内）；`0x81394D84`
自身又被 `0x81394DD0`、`0x81395112` 调用。该链输入是一个带 16 字节头
（type + 计数）的 reader，属于**通用对象流反序列化**（属性按名字读取，见
`0x8139B4E4` 里的 `%sX/%sY/%sR..` 键拼接），不是 `.osb` 的二进制节点流。
它是工厂的消费者之一，但不是 placement 真源。

### 2.3 类元数据块（9 类）

`0x817E9140` 起每类：`name[16..20]` + pad + `table1`（N 个指针）+ `0xFFFFFFF0`
+ `0` + `table2`（12 个指针）。实测：

| 类 | name | table1 | slots | table2 |
|---|---|---|---:|---|
| OsmItem_MapPortal | `0x817E9140` | `0x817E915C` | 23 | `0x817E91C0` |
| OsmItem_Stage | `0x817E91F0` | `0x817E9208` | 23 | `0x817E926C` |
| OsmItem_Lane | `0x817E929C` | `0x817E92B4` | 24 | `0x817E931C` |
| OsmItem_Layer | `0x817E934C` | `0x817E9364` | 23 | `0x817E93C8` |
| OsmItem_Floor | `0x817E93F8` | `0x817E9410` | 24 | `0x817E9478` |
| OsmItem_Mone | `0x817E94A8` | `0x817E94C0` | 27 | `0x817E9534` |
| OsmItem_Portal | `0x817E9564` | `0x817E957C` | 25 | `0x817E95E8` |
| OsmItem_AI | `0x817E96C0` | `0x817E96D4` | 23 | `0x817E9738` |
| OsmItem_Scroll | `0x817E9768` | `0x817E9780` | 23 | `0x817E97E4` |

对象 vtable（构造函数写入的）单独存在，例如 `OsmItem_Stage`：
primary slot 起点 `0x817EA284`（+0x00 dtor `0x813FCEC1`），secondary
`0x817EA274`（`[obj+0x16C]`）。**元数据 table2 不是对象 vptr**。

## 3. `OsmItem_MapStage`：构造已定位，但它不是关卡放置 item

### 3.1 构造

工厂 type 21 → `0x813F619C`：`movs.w r0,#0x950; bl 0x81492D84; …; bl 0x813F3A90`。

```
813f3a90: push {r4,r5,r6,lr}
813f3a94: bl   #0x81396f14                  ; 基类构造
813f3a98: movw r0, #0x8fe4
813f3a9c: movt r0, #0x817e
813f3aa0: adds r1, r0, #8
813f3aa4: str  r1, [r4]                      ; vptr primary = 0x817E8FEC
813f3aa6: adds r0, #0x88
813f3aa8: str  r0, [r4, #0x10]               ; vptr secondary = 0x817E906C
813f3aaa: add.w r5, r4, #0x500
813f3ab0: bl   #0x813cb218                   ; +0x500 子对象
813f3ab4: add.w r0, r4, #0x7d0
813f3ab8: bl   #0x813f0fea                   ; +0x7d0 子对象
813f3abc: movw r0, #0x6f10
813f3ac0: movt r0, #0x816c
813f3ac4: str  r0, [r4, #0x14]               ; item name = "OsmItem_MapStage"
813f3af0: 0x3e99999a -> [r4+0x58C], [r4+0x590]   ; 0.3f
813f3afc: 0x3f800000 -> [r4+0x594]               ; 1.0f
813f3b1a: 0xB4       -> [r4+0x59B]
```

对象大小 `0x950`，字段是图标/相机参数（0.3/0.3/1.0、状态字节），**没有矩形字段**。

### 3.2 为什么它是“地图画面” item

1. 类名就是 `MapStage`（ORB 的 MAPSTAGE 也是世界地图舞台图节点）。
2. 同编译单元紧邻的虚方法 `0x813F3B8C` 构造 `Maps00..Maps07.ftx` 的 8 项指针数组
   （字面量 `0x816C6F24..0x816C6F78`，`Maps/%02d` 形态），并按下标取图；
   MapStage primary vtable 的 slot `+0x30`（`0x817E901C`）= `0x813F3C8F` →
   方法 `0x813F3C8E`，与图集加载同一族。
3. **没有任何 ORB/MAPSTAGE 解析点引用 `0x813F3A90`**。`find_callers` 只有：
   - `0x813F3C88`：`0x813F3A90` 的构造 thunk（`push {r4,lr}; bl ctor`）；
   - `0x813F61A8`：工厂 type 21 分支。
4. MAPSTAGE 名字串（`MAPSTAGE_LAST/38/39/32`）的引用点（`0x813E6E2A`、
   `0x813E7890`、`0x813E9B2A..`）全部落在舞台推进/状态机区域，没有一处连到
   `0x813F3A90`。

因此：**MAPSTAGE 矩形不会被 `OsmItem_MapStage` 消费**。这一条否证了父会话
“从 MapStage 找 body+0x1a 消费点”的假设。

## 4. 唯一的变换数学：item 局部矩阵 × 父矩阵

item 的 `+0xd0..+0x10c` 是 **16 个 f32 = 4×4 矩阵**（`0x813F92B6`）：

```
813f92d8: vldr d16,[r4,#0xd0] ... vldr d23,[r4,#0x108]   ; this 矩阵
813f92f8: vldr d24,[r1,#0xd0] ... vldr d27,[r1,#0x108]   ; parent 矩阵
813f9328: vmul.f32 q10,q12,d0[0]
813f9334: vmla.f32 q10,q8,d1[0]
813f933c: vadd.f32 q10,q10,q11
813f9348: vstr d20,[r4,#0xd0]                            ; 写回 this
```

`0x813F93B2` 是同一复合的另一入口（带 `[r0+0x88]`/`[r1+0x88]` 的 type 47 继承）。
`0x813F8DC0` / `0x813F8E86` 负责**取位置/缩放并生成矩阵**：

```
813f8de8: ldr r1,[r4]        ; vtable
813f8dec: ldr r1,[r1,#0x44]  ; 虚拟 getter
813f8dee: blx r1             ; s0 = 位置 x
813f8df4: ldr r1,[r1,#0x48]  ; s0 = 位置 y（随后 s16 = y-1）
813f8e9a: ldr r1,[r1,#0x4c]  ; 0x813F8E86：scale x
813f8e9e: ldr r1,[r1,#0x50]  ; scale y
```

输入来自 item 自身的虚拟 getter（item 字段/MBS s7），**没有 MAPSTAGE 矩形、
没有 stage 空间项、没有缩放常量表**。结论：eboot 只做“局部→父”的层级拼接；
关卡世界坐标不在这一段代码里。

## 5. 精确负结论：rect 偏移没有任何 f32 访问

方法：capstone（`detail=True, skipdata=True`）线性覆盖 seg1
`0x81000000..0x817FF004`，共 **5,390,690** 条指令；筛选 4 字节 word/float
访问（`ldr/str/ldrd/strd/vldr/vstr`）在 MAPSTAGE body 矩形/锚点偏移
`+0x1a/+0x1e/+0x22/+0x26`、锚点 `+0x0b/+0x0f` 上：

```
instructions       5,390,690
word/float 访问    0
byte/halfword 访问 14,951（均为 ldrb/ldrh/strb/strh，不是 f32）
```

证据：`osm_rect_scan.json`。含义：

1. 不存在“`ldr/vldr float [node+0x1a]`”这种直接矩形读取；
2. `body+0x1a` 的 4 个 float 只能通过整块 memcpy/向量批量搬运进入别的结构，
   或根本不在 eboot 里消费；
3. 与 §3 一致：MapStage item 不读它。

## 6. 三场景残差检验（本轮没有新公式）

本轮**没有提出新的 stage→scene 公式**，因此没有新的拟合残差可报；现有真值仍是
docs/22 handfit：Area30 `scene = stage + (-497.375, -160)`，残差 **0.0 / 0.0 / 0.5 px**。
作为反证，两个“从 kind5 矩形可导出”的朴素规则被数值否证（Area30）：

| 候选规则 | 预测 | 实测 handfit | 残差 |
|---|---|---|---|
| `scene = stage - (x1,y1)` | CHAIR x: 530→530；地面 y: 160→418.308 | 32.625 / 0 | **497.375 px / 418.308 px** |
| `scene = stage - center` | center `(417.666, 6.8255)`；CHAIR x→112.33；地面 y→166.83 | 32.625 / 0 | **79.71 px / 166.83 px** |

`-497.375` 在 eboot 中 0 次 f32 命中（docs/23 §4），与上表一致：handfit 偏移来自
CHAIR/地面锚，不是矩形字段。

## 7. 判定与下一步

**判定：静态 eboot 路线的 placement 段不存在。** 已恢复的是 Osm 项注册表/工厂、
类元数据、MapStage 构造、层级矩阵复合；未恢复的是“每个 mbs rig 的初始世界变换”。
“MapStage 矩形 → 世界坐标”这一候选**已被否证**（§3、§5）。

可行的下一步（按成本）：

1. **运行时取证（最直接）**：进入真实关卡后 dump，在 item `+0xd0..+0x10c`
   被写入处设写断点（ARM 写 watchpoint 或 Z0 覆盖写指令），抓写入来源；
   同时读 MapStage/Stage item 的字段，确认 MAPSTAGE 矩形是否整块被搬运。
2. **MBS/OSB 边界复核**：本轮确认 OSB 节点 kind 5..11 = Osm item type；应重新检查
   kind 6（Lane）的 `ScrollX/ScrollY` 与 kind 7（Layer）的 `Pos/Scale/RotZ`
   是否在别的字节布局里（docs/12 的“无坐标”可能只覆盖了部分变体）。
3. **带类型的反编译**：对 `0x8139425E` 的二次初始化（type 5..22 TBH）和
   `0x8146EAEA..` 的 stage item 工厂做 pseudo-C，确认节点字段落到哪些 item 偏移。
4. **ORB 消费者定位**：MAPSTAGE 矩形若被整块搬运，需找 `memcpy`/`vldm` 类
   批量路径，而不是 f32 直接读。

## 8. 复现

```bash
python3 tools/osm_registry_disasm.py --selftest
python3 tools/osm_registry_disasm.py --registry --evidence-out data/work/placement
python3 tools/osm_registry_disasm.py --disasm 0x813F3A90 --len 0xA0
python3 tools/osm_registry_disasm.py --refs 0x816C6F10,0x817E8FA0
python3 tools/osm_registry_disasm.py --word-accesses   # 0 命中；全 seg1 约 30 s
```

自检断言（任一失败非零退出）：工厂地址/类型表、注册链、type 21→MapStage、
MapStage vptr/name、9 类元数据、4 个矩阵函数、全 seg1 rect 偏移 0 个 word 访问。

## 9. 限制

- 工厂 type 3/10/12/13/16/17 无 item，原因未定（可能是容器/黑名单类型）。
- `0x8139425E` 的属性 reader 属于通用对象流（含压缩标题栏/状态存档风格），
  本文只说它调用工厂，不声称它就是 OSB 解析器。
- kind 6/7 的坐标字段：本轮只确证 type id 对应关系，未重解其 body 布局；
  docs/12 的“无坐标”结论可能需修正。
- rect 扫描只覆盖“直接 word/float 寻址”；整块 memcpy/vldm 搬运不在覆盖内。
