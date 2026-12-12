# 23 — eboot 放置反汇编（Os2SceneMan / Os2StageMan 追踪）

> 目标：从 `data/dump/vpk/eboot.bin` 找出 stage→scene 放置变换的真值。
> 结论：**SELF 提取与静态映射已闭合；管理器类已恢复；放置公式未定位。** 这是一份负结论 + 已确认证据，
> 不是猜测。所有地址均为重定位后的 vaddr（seg1 = `0x81000000`，seg2 = `0x81800000`）。
>
> ⚠ **地址修正（2026-12）**：本文件最初用 SELF 0xA0 处的 shadow ELF 解析，段基址差 `0x1000`。
> §1–§4 的段位置、entry、字符串与代码地址已过时；以 **§9** 为准（§3 的 vtable vaddr 本身仍正确）。

## 0. TL;DR

| 项目 | 结果 |
|---|---|
| 两段 PT_LOAD 提取 | ✅ 成功，SHA-256 见 §1 |
| entry | raw `0x005D10EC` → vaddr `0x815D10AC`（ARM stub） |
| `Os2SceneMan` 方法地址 | ❌ 未找到（无 vtable/typeinfo，仅字符串表 1 处引用） |
| `Os2StageMan` 方法地址 | ❌ 未找到（字符串存在，**零引用**） |
| placement 公式 | ❌ 未建立（无常量、无管理器代码可达） |
| Area30 验证 | 手工 rigid2d：残差 0.0 / 0.0 / 0.5 px，但**不可由 eboot 常量导出** |
| Area01_01 / Area03_03 | 无一致刚体/相似变换（各轴异性 7.43× / 12.47×） |
| 还差 | 管理器 vtable（可能被剥离/间接调用），或运行时 trace，或重定位表格式 |

## 1. SELF → ELF 提取与自证

工具：`tools/eboot_extract.py`（只读 `data/`，产物写 `data/work/`）。

```bash
python3 tools/eboot_extract.py --selftest --objdump
```

关键结构（实测）：

| 项 | 值 |
|---|---|
| magic / version | `SCE\0` / 3 |
| ELF 内嵌偏移 | `0xA0`；phdr `0xE0` |
| seg1 | file `0xE0`，vaddr `0x81000000`，filesz `0x7FF004`，RX |
| seg2 | file `0x7FF100`，vaddr `0x81800000`，filesz `0x07A1A0`，memsz `0x345770`，RW |
| entry | raw `0x005D10EC` → `0x815D10AC` |

两段 SHA-256（由提取后的 ELF 内容计算）：

```
seg1 0adc1a838bf8648efb5a6d4df6542f3d94754b1339e23c359c5069117a6b9be2
seg2 12c41db9f8455c3c0cc3684dafdd8bbd26b0145c27d09aff911ebc8fe5689d54
```

文件↔vaddr 映射经内部数据指针自证：字符串 `Os2SceneMan` 位于 file `0x665520`，
其 vaddr `0x81665440` 作为 u32 恰好出现在 file `0x667DA0`（全文件唯一）。
因此：

```
seg1: vaddr = 0x81000000 + (file - 0xE0)
seg2: vaddr = 0x81800000 + (file - 0x7FF100)
```

entry 处字节 `00 00 e0 e3` = ARM `mvn r0,#0`，下一条 `bx lr`（`1e ff 2f e1`）；
`xcrun llvm-objdump --triple=armv7` 反汇编通过。重建 ELF 落在
`data/work/placement/eboot_rebuilt.elf`（不入库）。

## 2. Os2SceneMan / Os2StageMan：找到字符串，没找到代码

| 字符串 | vaddr | u32 字面引用 | movw/movt 引用 | vtable/typeinfo |
|---|---|---|---|---|
| `Os2SceneMan` | `0x81665440` | 1 处 @ `0x81667CC0`（file `0x667DA0`） | 0 | 无 |
| `Os2StageMan` | `0x81668A70` | **0** | 0 | 无 |
| `Os2StageManTask` | `0x81668A98` | 0 | 0 | 无 |
| `Os2RoundMan` | `0x81665308` | 0 | 0 | 无 |

那唯一一处引用落在**数据表的第 3 个字**，不是代码调用。该区域是 12 字节重复记录：

```
[shared_ptr, name_ptr, small_u32]
例：0x81667CC0: 0x81664998 0x81665440 0x00000065
```

记录里**只有数据指针 + 小整数，没有任何代码指针**；名字指针甚至不总是字符串起点。
它是字符串/名称别名表，不是类 RTTI，也不能导出管理器 vtable。

管理器调试串同样零引用（`SceneMan` `0x81659AD0`、`Round %d %s` `0x81659AE4`、
`Stage %d %s` `0x81659AF4`）——说明管理器对象没有走到静态字面量路径，极可能通过
**全局注册表 + 间接调用**（或该 PSV 构建把这些类剥离进了别的模块）。

## 3. 顺带确认的类元数据系统（OsmItem_*）

seg1 rodata `0x817EA140..0x817EA7F0` 有 9 个重复单元：

```
[ASCII 类名][0 padding][vtable1: N 个指针][0xFFFFFFF0][0][vtable2: 12 个指针]
```

| 类 | vtable1 | N | vtable2 | 构造后 vptr |
|---|---|---|---|---|
| OsmItem_MapPortal | `0x817EA15C` | 23 | `0x817EA1C0` | `0x817EA1C8` |
| OsmItem_Stage | `0x817EA208` | 23 | `0x817EA26C` | `0x817EA274` |
| OsmItem_Lane | `0x817EA2B4` | 24 | `0x817EA31C` | `0x817EA324` |
| OsmItem_Layer | `0x817EA364` | 23 | `0x817EA3C8` | `0x817EA3D0` |
| OsmItem_Floor | `0x817EA410` | 24 | `0x817EA478` | `0x817EA480` |
| OsmItem_Mone | `0x817EA4C0` | 27 | `0x817EA534` | `0x817EA53C` |
| OsmItem_Portal | `0x817EA57C` | 25 | `0x817EA5E8` | `0x817EA5F0` |
| OsmItem_AI | `0x817EA6D4` | 23 | `0x817EA738` | `0x817EA740` |
| OsmItem_Scroll | `0x817EA780` | 23 | `0x817EA7E4` | `0x817EA7EC` |

`vptr = vtable2 + 8` 由构造函数实测确认：`0x815B08C8` 处
`movw r1,#0xA26C; movt r1,#0x817E; adds r1,#8; str r1,[r0]`（同型站点 `0x813FDF62`
写 `[r4+0x16C]`）。表内多数条目是 **Thumb 标记的 this 调整 thunk**，例如
`0x815A09B4`：

```
movw ip, #0x10BC
sub.w r0, r0, ip
movw ip, #0xE479
movt ip, #0x8159
bx ip            ; -> 0x8159E479
```

但表内也有若干条目（`0x813937B9` / `0x813937D5` / `0x813937E3` / `0x813937C7`）
在线性 Thumb 解码下落在函数体中段，说明**函数边界没有可靠恢复**；
因此本文件不声称任何单个 slot 的方法名。

同族构造函数（已确认真实代码）：

| 地址 | 作用 |
|---|---|
| `0x815AE93C` | 多 vtable 对象：`[0]=0x817E8FEC`，`+0x10=0x817E906C`，`+0x500=0x817E45F0`，`+0x700=0x817E4638`，`+0x738=0x8172E2C0` |
| `0x8146D5C8` | 场景/资源 item：`[0]=0x817FB740`，`+0x3E8=0x817FB798`，`+8=0x816C7F00` |
| `0x8146E0FA` | `[0]=0x817FB9B8`，含 `"Maps00.ftx"` 指针 `0x816C7F24` |
| `0x813937A0` 起 | 浮点字段初始化：vptr `0x817E2EBC` / `+0x10=0x817E3110`；字段 `+0x84..+0x160`；哨兵 100000.0 / -100000.0 / 100.0 |

`0x813937A0` 这段是**最像 placement 预处理**的代码（把 `[r0]`、`[r0+4]` 两个 float
写进 `+0xD0..+0xDC`、`+0x140..+0x14C`，并配 ±100000 边界哨兵），但没有任何
证据表明它消费 MAPSTAGE 或输出世界矩阵；**不能据此宣称公式**。

## 4. 放置公式：负结论与已排除项

已排除：

1. 管理器类无 vtable、无 typeinfo、无 code ref → 静态不可达。
2. `-497.375`（Area30 tx）在 eboot 中 **0 次** float 命中；`-420.131`、`77.244`、
   `-420.6`、`-100.9` 同样 0 次。（`-160.0` 有 9 次命中，但均为通用值，无法归因。）
3. `data/` 侧已穷尽：ORB 的 MAPSTAGE rect/anchor、OSB kind2/5/6/7/8/9/10/11、OEB、
   MBS 头都不含 stage→scene 矩阵（见 docs/19）。
4. ph2/ph3 的 12 字节元数据（type `0x200` 为主）尝试按 `{A,type,B}` 解码，
   在多种基址约定下匹配率 ≤0.5%，**不足以恢复缺失指针**。

因此：**没有全局 stage→scene 公式**。Area30 的可用变换是人工锚定拟合
（docs/22），Area01/03 连单一相似变换都不成立。更可能的事实是：
per-rig / per-object placement 由运行时逻辑（或场景资源实例）给出，引擎只做
局部拼接；管理器代码被间接调度或不在本 eboot 的可静态追踪路径上。

## 5. 三场景数值校验（与 samples 对齐）

| 场景 | stage_rect | scene_bounds | 平移拟合 | 各轴异性 | per-rig 相似 scale | 结论 |
|---|---|---|---|---|---|---|
| Area30 | `(0,-258.308)-(835.333,244.659)` | `(-532.375,-306.625)-(532.438,301.438)` | 4/4 在框内，max 0 | 1.05 | 0.7854 / 0.9844 / — | 手 fit rigid2d 可用 |
| Area01_01 | `(8099,-694)-(17000,224)` | `(-759,-700.062)-(798,493)` | 2/4，max 6865.34 px | 7.43 | 0.5583..2.4958（11 rig） | 无一致变换 |
| Area03_03 | `(-1435,-1000)-(12689.76,224)` | `(-562.188,-1746.875)-(1379.938,351.625)` | 2/20，max 12182.63 px | 12.47 | 0.5504..2.3415（7 rig） | 无一致变换 |

Area30 的手 fit（runtime 当前使用）：

```
scene = stage + (-497.375, -160.0)     # scale = 1
锚：kind8 floor y=160 -> ground_y=0      残差 0.0 px
    CHAIR (530,160) x -> MID_CHAIR 底边中心 x=32.625   残差 0.0 px
    CHAIR (530,160) y -> 椅子 sprite 底边 y=-0.5        残差 0.5 px
```

备选拟合（stage rect center ↔ BG quad center）`tx=-420.131`，与主拟合相差
**77.244 px**——说明同一场景内不同 rig 的 placement 不同，单一变换无法同时覆盖。

## 6. 还差哪一段 / 下一步

- **运行时 trace（最直接）**：Vita3K 断在场景加载，抓 stage 坐标 → 最终模型矩阵，
  或 hook 管理器构造函数。静态侧已证明字面量路径不可达。
- **带边界的反汇编/反编译**：当前只有线性 Thumb 解码，无法可靠恢复
  `0x813937A0`、`0x817EA274` 等表中的函数边界；需要 Ghidra/IDA 或自写递归下降。
- **ph2/ph3 重定位表**：若格式解开，可恢复当前为 0/异常的指针，可能接通管理器注册表。

## 7. 复现

```bash
python3 tools/eboot_extract.py --selftest --objdump
python3 tools/placement_disasm.py --selftest
python3 tools/placement_disasm.py --vtables -o data/work/placement/vtables.json
python3 tools/placement_disasm.py --refs 0x81665440,0x81668A70
python3 tools/placement_disasm.py --disasm 0x815AE93C --len 0xA0
```

## 8. 落盘

- `tools/eboot_extract.py`（SELF→ELF、双段 SHA、自检）
- `tools/placement_disasm.py`（类元数据解析、字面量/movw-movt 引用、反汇编）
- `tools/eboot_reloc.py`（SCE_RELA 解码 / 校验 / 应用 / 管理器引用扫描，自检）
- `data/work/placement/eboot_rebuilt.elf`（不入库）
- `data/work/placement/reloc_summary.json`（重定位格式、覆盖、管理器引用）
- `data/work/placement/placement_disasm_summary.json`（结构化的地址与负结论）
- `data/work/placement/stage_to_scene.json`（`status: unresolved` + 三场景实测）
- 本文件（只含地址/片段/结论，不含 eboot 或反汇编全文）

## 9. 重定位：格式已确定（本§取代 §0–§4 的旧地址）

### 9.1 真实 ELF 与修正后的映射

SELF 头里的 `header_len = 0x1000`。**0x1000 处才是真 ELF（含 phdr）；0xA0 处是影子副本
（phdr 0xE0）**，它比真实布局早 `0x1000` 字节，早期解析因此把段基址取成 `0xE0 / 0x7FF100`，
所有字符串与代码 vaddr 随之偏移（entry 只差 `0xA0`）。修正后（`tools/eboot_extract.py` 自检）：

| 项 | 值 |
|---|---|
| ELF base | `0x1000`（影子 `0xA0`，phdr `0xE0`，不得用于映射） |
| seg1 RX | file `0x10E0`，vaddr `0x81000000`，filesz `0x7FF004` |
| seg2 RW | file `0x800100`，vaddr `0x81800000`，filesz `0x7A1A0`，memsz `0x345770` |
| rela1 | file `0x87A2A0`，size `0x3F50DC`（目标 seg1） |
| rela2 | file `0xC6F380`，size `0x14238`（目标 seg2） |
| entry | e_entry `0x005D10EC` 是 **ELF 文件内偏移** → file `0x5D20EC` → vaddr `0x815D100C` |

```
seg1: vaddr = 0x81000000 + (file - 0x10E0)
seg2: vaddr = 0x81800000 + (file - 0x800100)
```

segment 内容 SHA-256（实测）：

```
seg1 9de5b11f44008addd9746912ff96c5539a3e2e02b1c0aefb2cdb3144be6133d3
seg2 46ee4346c1c7f135a5080a38f8d23f03b87a67d92d53e164aa0cd9e641d6a73b
rela1 27ae6612e8fd71b28922d031f6edd5d47b9780e42818490fe2d183154ceea8b5
rela2 37ddeb4b24aad74de1a0c569ab7af0e5d1d0cece9b1c32acfed4c226913f6d97
```

修正后的关键地址：

| 对象 | vaddr | file |
|---|---|---|
| `Os2SceneMan` 字符串 | `0x81664440` | `0x665520` |
| `Os2StageMan` 字符串 | `0x81667A70` | `0x668B50` |
| Os2SceneMan 构造函数 | `0x813E3690` | `0x3E4770` |
| SceneMan vtable1（对象 +8 存 `0x817E8688`） | `0x817E8680` | `0x7E9768` |
| SceneMan vtable2（共享 Os2 管理器基类；对象 +0x940 存 `0x817E870C`） | `0x817E8704` | `0x7E97EC` |
| Os2StageMan 注册/资源函数 | `0x813EF324` / `0x813EF394` | `0x3F0404` / `0x3F0474` |
| StageMan vtable（vptr `0x817E8D58`） | `0x817E8D50` | `0x7E9E30` |
| OsmItem_Stage vtable2（vptr `0x817EA274`） | `0x817EA26C` | `0x7EB34C` |

§3 的 9 个 `OsmItem_*` vtable vaddr 与重定位 addend 一致，可保留；但 §3 引用的构造函数/站点
地址（如 `0x815B08C8`、`0x813FDF62`）在旧 shadow 帧下，修正值为 **减 `0x1000`**
（`0x815AF8C8`、`0x813FCF62`，已由 `tools/placement_disasm.py --selftest` 断言）。

### 9.2 PT_SCE_RELA 格式（100% 站点验证）

12 字节/条，字段序 **`info, addend, offset`**（大端读出会全错；小端 `<III` 正确）：

```
info   bits 0–7   flags：bit 0x10 选值基址（0x81800000），否则 0x81000000
info   bits 8–15  ARM 重定位类型：2=ABS32，47=THM_MOVW_ABS_NC，48=THM_MOVT_ABS
info   bits 16–31 符号索引（本文件实测 0 与 0x2300/8960，均按 addend 语义即可）
offset            站点相对**目标段内容起点**的偏移
                  rela1 目标 seg1（file 0x10E0）；rela2 目标 seg2（file 0x800100）
value = value_base + addend
```

应用规则：type 2 写 4 字节；47 补 MOVW 立即数低 16 位；48 补 MOVT 立即数高 16 位
（`h1=(h1&0xFBF0)|(i<<10)|imm4`，`h2=(imm3<<12)|(h2&0x0F00)|imm8`，imm16=imm4:i:imm3:imm8）。
未识别类型直接跳过并计数（本文件未出现）。

| 表 | 条目 | ABS32 | MOVW | MOVT | 其它 | 站点已等于 value |
|---|---|---|---|---|---|---|
| rela1 → seg1 | 345,789 | 246,557 | 73,994 | 25,238 | 0 | **100%** |
| rela2 → seg2 | 6,874 | 6,874 | 0 | 0 | 0 | **100%** |

两表大小均为 12 字节整数倍，无尾部残留。**全部站点在当前镜像中已持有最终值**：
`--apply` 改写 0 字节，重定位后的 ELF 与 `eboot_rebuilt.elf` 完全一致。即
**“镜像还没重定位、指针为 0/异常”不是缺失环节**——§4 中“按 `{A,type,B}` 解码 ≤0.5%”的尝试
读的是 `0x8792A0/0xC6E380` 的影子表，真表在 `0x87A2A0/0xC6F380`。

### 9.3 管理器引用：已恢复（旧“1 处 u32 / 零引用”结论作废）

重定位表里指向管理器目标的记录共 **133 条**：

| 目标 | 记录数 | 说明 |
|---|---|---|
| `0x817E8704` 共享 Os2 管理器基类 vtable2 | 108 | 多个 Os2* 类共用（样例构造类名 `Os2UIMan`）；不是场景类专用 |
| `0x817EA26C` OsmItem_Stage vtable2 | 11 | Stage item 的 vptr |
| `0x817E8D50` StageMan vtable | 6 | 注册与析构样代码 |
| `0x81667A70` StageMan 字符串 | 4 | 注册函数 |
| `0x817E8680` SceneMan vtable1 | 2 | 主构造函数 |
| `0x81664440` SceneMan 字符串 | 2 | 主构造函数 |

关键站点（vaddr，`--selftest` 覆盖）：

```
SceneMan  ctor  0x813E369C vtable1 / 0x813E395C+0x813E3964 vtable2
                0x813E3972 MOVW + 0x813E397A MOVT  -> "Os2SceneMan"
StageMan  reg   0x813EF332/0x813EF33E "Os2StageMan"，0x813EF33A/0x813EF344 vtable
                0x813EF3A2/0x813EF3AE "Os2StageMan"，0x813EF3AA/0x813EF3B4 vtable
StageMan  dtor  0x815AD066 / 0x815AD09E vtable
OsmItem_Stage   0x813FCF62/0x813FCF6A，0x8145EF5E/0x8145EF6A，0x815AF8C8/0x815AF8CE …
```

这些是 **MOVW/MOVT 立即数对**（或数据区 vptr 写入），u32 字面量扫描看不见，所以旧结论
“零引用 / 仅 1 处 u32”是扫描方法造成的假阴性；`0x81667CC0` 处的字在修正映射下也不落在
`Os2SceneMan` 上。管理器确实经 `this` 对象 + vtable 间接调度。

### 9.4 placement 仍不成立

已恢复：两个管理器的构造函数/注册函数、vtable、StageMan 的资源文件列表
（`OTHER/MANDRA.MGT`、`MSGSHEET/…`、`OTM/Effect.otm`，表 `0x818362AC`）与浮点参数表
`0x8183911C`（`0x3F35C28F`≈0.71、`1.0`）。仍未定位：stage→scene 的变换数学。

现有的最强线索是消费 `MAPSTAGE_LAST` 的函数 `0x813E6D92`（file `0x3E7E72`；
引用点 `0x813E6E2A` / `0x813E7890`），其下游调用 `0x813E708E` / `0x813E519A` / `0x813E6310`
尚未逐一反编译；该函数目前只见 8 个浮点指令（常量对 `0x81B1CA60`），没有矩形/矩阵运算。
放置仍只能按 docs/22 的人工锚定使用（Area30 误差 0–0.5 px；Area01_01 / Area03_03 无一致变换）。

### 9.5 复现

```bash
python3 tools/eboot_extract.py --selftest --objdump
python3 tools/eboot_reloc.py --selftest
python3 tools/eboot_reloc.py --apply --summary data/work/placement/reloc_summary.json
python3 tools/placement_disasm.py --selftest
python3 tools/placement_disasm.py --vtables -o data/work/placement/vtables.json
```

## 10. 锚点假设检验与 MAPSTAGE 消费链（2026-12-12 二轮）

### 10.1 数据假设：`scene = stage - anchor` —— **不成立**

对三张已拼场景，取其 OSB 对应 ORB 的 MAPSTAGE 记录（按矩形 x 匹配；Area30 在
`Alice.orb` 是唯一无名 stage，subtype 1）：

| 场景 | MAPSTAGE | ORB rect | OSB stage_rect 差 | 锚点 (+0x0b/+0x0f) | 拟合隐含锚点 | 锚差 | 槽 7..0b |
|---|---|---|---|---|---|---|---|
| Area30 | `(unnamed)` | `(0,-258.308,835.333,160)` | y2 −84.659 | `(116.335,-42.441)` | `(497.375,160)` | `(−381.040,−202.441)` | 全 0 |
| Area01_01 | `MAPSTAGE02` | `(8100,-580,17000,95)` | x1 +1, y1 +114, y2 −129 | `(411.223,25.663)` | 无拟合 | — | 全 0 |
| Area03_03 | `MAPSTAGE37` | `(-1435,-1000,12689.764,96)` | y2 −128 | `(47.383,1007.390)` | 无拟合 | — | 全 0 |

结论：

1. **Area30 直接否证**：若规则是 `scene = stage − anchor`，地面 y=160 会落到
   scene y=`160−(−42.441)=202.441`，而不是 0；实测拟合偏移 `(497.375,160)` 与锚点
   差 `(−381.04,−202.44)`。`497.375` 在 `Alice.orb` 中出现 **0 次**，`160` 只作为
   rect 的 y2 出现——拟合偏移来自 CHAIR 局部坐标与地面锚（docs/22 §2.1），
   不是 MAPSTAGE 字段。
2. **Area01/03 锚点在 rect 外**（411.2 对 x1=8100；1007.39 对 y≤96），不可能是
   stage 全局原点；更像局部/镜头标记。
3. **矩形只差 y 向**：三例 x 边完全吻合（±1 px），ORB y2 比 OSB `stage_rect` 少
   84.659 / 129 / 128 px。ORB 矩形是可行走区，OSB 矩形另含高度/镜头余量，二者
   不能互相替代。
4. **5 条槽记录不承载 per-rig 数据**：三例槽 7..0b 全部 `(ref=0, flags=0)`。
5. 尾部 `ids` 是连续成对的小整数：Area30 `(2,3)…(6,7)`、Area01
   `(4,5)…(28,29)`、Area03 `(75,76)…(87,88)`；对数 3/13/7 与 OSB 的 mbs 数
   3/11/7 两例相等、Area01 不等，**只能说相关，不足以断言 per-rig 索引**。

### 10.2 `0x813E6D92` 不是 placement，是舞台推进状态机

边界内反汇编（`tools/scene_placement.py --fn 0x813E6D92`）：

- 413 条 Thumb 指令，`push {r4-r7,lr}` 起，跨度 `0x813E6D92..0x813E7236`，
  2 个返回点，26 个直接 `BL`。
- 读取对象字段 `+0x18`（ldr/str）、`+0x38`（ldrh）、`+0x54`、`+0x5c`、`+0x6c`，
  并把 `+0x810` 与 `0xa` 比较；随后以 `0x8138DF9A` 对字符串
  `MAPSTAGE_LAST`（`0x8166444C`）做比较。
- 没有矩形/锚点运算：全函数只从 BSS 零对 `0x81B1CA60` 取 `(0.0,0.0)` 初始化，
  无 `vadd/vsub/vmul`；没有 `+0xb/+0xf` 或 rect `+0x1a..0x26` 的访问。
- 因此它是“当前舞台是否为 `MAPSTAGE_LAST`、进入下一阶段”的分派逻辑，不是
  stage→scene 变换。

对父会话给出的下游地址的修正：

| 给定地址 | 实际 |
|---|---|
| `0x813E708E` | 在 `0x813E6D92` 函数体内部（不是新函数） |
| `0x813E519A` | 在 `0x813E511C` 函数体内部 |
| `0x813E6310` | 在 `0x813E62A4` 的收尾/字符串释放路径上 |

### 10.3 已确认的相邻链路（仍缺 placement 段）

- **ORB 路径表** `0x81836804`：按 round×9 个 stage 存 `.ORB` 路径；解析器
  `0x813E1BD6` / `0x813E1C36`（参数：round 对象、stage 序号）返回路径字符串，
  说明运行时确实加载 ORB。
- **舞台 item 工厂** `0x8146EAEA..0x8146Fxxx`：通过全局 round 对象 `+0x91c`
  的 ORB 句柄调用上述解析器，按 stage 序号创建 item；`+0x340/+0x344` 的初值
  以 BSS 零对 `(0,0)` 为参数交给 `0x813CBB52` 再写回，**没有出现 stage 矩形
  或锚点常量**。
- **OsmItem 变换块**：item 的 `+0xd0..+0x108` 是 8 个 float（2×4 或两个二维
  变换）；`0x813F92B6` / `0x813F93B2` 用 `vldr` 读入两块后用
  `vmul.f32/vadd.f32` 复合；`0x813F8DC0` / `0x813F8E86` 用虚调用
  （vtable `+0x44/+0x48/+0x4c/+0x50`）取位置/缩放写回该块。输入是 item 自身
  的 s7/虚函数变换，不是 MAPSTAGE 数据。
- **标签修正**：`0x817E8704` 是共享的 Os2 管理器基类 vtable（构造函数
  `0x813FD654` 把它写到 `+0x50`，自身类名 `Os2UIMan`），不是“场景类 vtable”；
  §9 的 108 条引用应理解为共享基类引用。

### 10.4 还缺哪一段

数据侧已排除（rect/anchor/slots/OSB 引用均不含 per-rig placement）；代码侧
已确认的只是“ORB 装载 → stage item → 通用 item 变换复合”。仍未找到
**把 MAPSTAGE 的 rect（或 stage 序号）变成每个 rig 世界变换的那段代码**：

1. 需要带函数边界/类型的反编译（Ghidra/IDA）来跟 `0x8146EAEA` 工厂的
   vtable 调用与 ORB 节点遍历；
2. 或运行时 trace：在 ORB 装载后抓 item `+0xd0..+0x108` 的写入与来源；
3. 全局扫描已证明没有任何 Thumb 代码以 `LDR.W` 读 `+0xb/+0xf`（68 个非对齐
   `+0xb/+0xf` 访问全是字节/半字/符号扩展），所以锚点即使被使用也不是
   直接 f32 读取路径。

因此 `stage_to_scene` 仍为 `unresolved`；本轮的锚点假设与三条候选调用链均
不闭合，但字段与代码边界已确认如上。

### 10.5 本轮落盘

- `tools/scene_placement.py`（MAPSTAGE 表、边界反汇编、BL 调用者、数据字扫描）
- `data/work/placement/anchor_table.json`（三场景 rect/anchor/slots/ids/mbs 对照）
- `data/work/placement/callchain.json`（`0x813E6D92` 深度 2：44 函数 / 44 边）
- `data/work/placement/callchain_d1.json`（深度 1 明细）
- 本节（只含地址/数值/结论）
