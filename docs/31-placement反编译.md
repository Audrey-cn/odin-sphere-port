# 31 — stage↔rig placement：反编译 + OSB kind9 实例公式

> 2026-12-12。本会话走"反编译"路线（不是线性手扫汇编）：用 Ghidra 12.2 headless 对
> `data/work/placement/eboot_rebuilt.elf` 做 ARMv7 Thumb-2 全量分析，再反查
> Os2SceneMan / Os2StageMan / OsmItem 体系与 MAPSTAGE 消费点。
>
> **结论先行：stage↔rig placement 不在 Os2SceneMan/MAPSTAGE 的数学里。**
> 它是 **OSB payload kind9 的逐实例数据**：每条 kind9 = 一个 mbs 对象实例，
> `stage = mbs 对象局部矩形 * scale + (x, y)`，并带 mbs 资源表索引与 mbs 对象索引。
> 三场景 679/679 对象索引合法；Area30 三实例残差 ≤11 px，且 docs/22 的
> `tx=497.375` 被**精确复现到 0.000 px**——它本来就是 CHAIR 实例的节点变换。
> 引擎侧"Mone 类 ↔ kind9"的字节级喂入仍未静态闭合，标为推断（见 §6）。

## 0. TL;DR

| 问题 | 结论 | 证据等级 |
|---|---|---|
| 1. MAPSTAGE rect 如何与 rig 局部坐标合成 | **不合成**。rect 只定义舞台/地图区域；rig 放置来自 OSB kind9 每实例 `(scale, x, y)` | 数据 **实测**；代码 **负结论** |
| 2. 变换在哪个函数 | 没有"stage→scene"总变换函数。世界矩阵在 item 基类 `+0xD0..+0x108`，由 `0x813F92B6` / `0x813F93B2` 做 `world = parent × local`，local pose 来自 item 数据（OSB kind9 的 scale/pos） | **实测**（伪代码） |
| 3. 公式与残差 | `world = obj_rect * scale + (x,y)`；Area30 椅子底边贴地 0.50 px，两套 docs/22 拟合的 77.244 px 分歧被解释为"两个不同 rig 的节点变换" | **实测**（`tools/stage_placement_check.py --selftest` PASS） |
| MAPSTAGE rect 是否被 f32 读取 | Ghidra listing 全代码（18,034 函数）中 `+0x1A/+0x1E/+0x22/+0x26` 的 **4 字节 / vldr / vstr 访问 0 次**（`+0x1A` 的字节/半字访问 139 处，含 item 代码里的 `ldrh/strh/ldrsh`，均非 f32 负载）；全库 `add #0x1a` 仅 11 处，均在音频/其它模块 | **实测**（Ghidra 指令索引） |

## 1. 分析配置（REA 不可用 → 本地 Ghidra headless）

REA MCP 的四个 provider 全部不可用（`provider_unavailable`）：

- ghidra：`GHIDRA_INSTALL_DIR` 未设、`java` 不在 PATH；
- hopper：`/Applications/Hopper Disassembler.app` 不存在；
- ida：`REA_IDA_MCP_CONFIG` 未配置；
- kuna：`REA_KUNA_COMMAND` 未配置。

本机已有可用组合（来自 `dqb-port` 的工具目录，只读引用，不改动）：

```
Ghidra 12.2  /Users/audrey/项目/dqb-port/.tools/ghidra
JDK 25       /Users/audrey/项目/dqb-port/.tools/jdk/Contents/Home
项目目录      /tmp/odin_ghidra_proj（临时；不进仓库）
```

复现命令（脚本 `tools/ghidra_scripts/Rec.java`，Ghidra 自带 javac 编译）：

```bash
G=/Users/audrey/项目/dqb-port/.tools/ghidra
J=/Users/audrey/项目/dqb-port/.tools/jdk/Contents/Home
export JAVA_HOME="$J"
W=$PWD/data/work/placement/ghidra
mkdir -p "$W/scripts" /tmp/odin_ghidra_proj
cp tools/ghidra_scripts/Rec.java "$W/scripts/"

# 首次：导入 + 全量分析（约 8 分钟；ARM:LE:32:v7，18,034 个函数）
"$G/support/analyzeHeadless" /tmp/odin_ghidra_proj OdinEboot \
  -import "$PWD/data/work/placement/eboot_rebuilt.elf" \
  -processor "ARM:LE:32:v7" -analysisTimeoutPerFile 900 \
  -scriptPath "$W/scripts" -postScript Rec.java "$W/out.txt" decomp 0x813E3690

# 之后：直接对已分析项目跑脚本（秒级）
"$G/support/analyzeHeadless" /tmp/odin_ghidra_proj OdinEboot \
  -process eboot_rebuilt.elf -noanalysis -scriptPath "$W/scripts" \
  -postScript Rec.java "$W/out.txt" vtable 0x817E8FEC 40
```

脚本模式：`decomp` / `mkdecomp`（对 Ghidra 漏建边界的 Thumb 函数先 `clearListing` +
置 TMode 再 `createFunction`）/ `refs` / `funcs` / `vtable` / `asm` / `mmrefs`
（MOVW/MOVT 目标扫描）/ `off` / `imm` / `scalar`。

**地址口径**：`eboot_rebuilt.elf` 的 vaddr 就是运行地址（phdr0 file `0x1000`→
`0x81000000`，phdr1 file `0x800020`→`0x81800000`）；本文全部为 vaddr。
注意：若要用 `file` 偏移，`file = 0x1000 + (vaddr - 0x81000000)`（不是 eboot.bin 的 0x10E0）。

Ghidra 的两个环境噪声（不影响分析）：路径含非 ASCII（"项目"）使 log4j 配置解析失败、
`No logging configuration`；脚本输出因此一律写文件（`println` 会丢）。

## 2. 引擎侧结构（全部为伪代码实测）

### 2.1 OSM item 工厂：`FUN_813F6076(type)` → 类

`FUN_813F6076` 按 item type 分配并构造对象。**type 编号与 OSB/ORB payload 的
节点 kind 完全同域**（OSB kind 2..16、ORB kind 1/20/21/22 都能落到 case）：

| type/kind | 分配 | 构造/名字 | vptr（vtable1/vtable2） |
|---:|---|---|---|
| 1 | 0x30E8 | `FUN_813E11D4`，`"Os2RoundMan"` | `0x817E84BC` |
| 2 | 0x3D8 | `FUN_813EF324`，`"Os2StageMan"` | `0x817E8D58` / +0x10 `0x817E8DD4` |
| 4 | 0x304 | `FUN_813B84BA` | — |
| 5 | 0x1C0 | `OsmItem_Stage` | `0x817E915C` / `0x817E91C0` |
| 6 | 0x110 | `OsmItem_Lane` | `0x817E9208` / `0x817E926C` |
| 7 | 0xA0 | `OsmItem_Layer` | `0x817E92B4` / `0x817E931C` |
| 8 | 0x15C | `OsmItem_Floor` | `0x817E9364` / `0x817E93C8` |
| **9** | **0x830** | **`OsmItem_Mone`** | `0x817E9410` / `0x817E9478` |
| 0xB | 0x380 | `OsmItem_Portal` | `0x817E94C0` / `0x817E9534` |
| 0xE | 0x148 | `OsmItem_AI` | `0x817E9620` / `0x817E9690` |
| 0xF | 0x2F8 | `FUN_813F396A`（`OsmItem_StageChara`） | `0x817E2D74` |
| 0x12 | 0xAC | `OsmItem_Scroll` | `0x817E96D4` / `0x817E9738` |
| 0x13 | 300 | `OsmItem_Chara` | `0x817E9780` / `0x817E97E4` |
| 0x14 | 300 | `OmeItem_Round` | `0x817E8F4C` / `0x817E8FB4` |
| **0x15** | **0x950** | **`OsmItem_MapStage`**（`FUN_813F3A90`） | `0x817E8FEC` / `0x817E906C` |
| 0x16 | 0x298 | `OmeItem_MapPortal` | `0x817E3744` / `0x817E37B0` |

伪代码节选（case 9）：

```c
case 9:
  puVar2 = (undefined4 *)FUN_81492d84(0x830);
  if (puVar2 != 0) {
    FUN_81390670(puVar2);
    *puVar2 = &PTR_LAB_815adba0_1_817e9410;
    puVar2[4] = &PTR_LAB_815adea4_1_817e9478;
    puVar2[5] = "OsmItem_Mone";
  }
```

**工厂没有静态调用者**：它的 Thumb 地址 `0x813F6077` 只被注册函数
`0x813F3B3C → 0x813F3B42` 用 MOVW/MOVT 写进全局 `0x81836218`（setter
`0x81393468`；getter `0x81393474` 只有 2 处调用）。也就是说 item 构造是
**函数指针间接调度**，这正是静态 xref 看不到"节点解析器"的原因。

### 2.2 Os2SceneMan / Os2StageMan 构造（不消费 MAPSTAGE rect）

`FUN_813E3690`（SceneMan ctor，body `0x813E3690..0x813E3991`）：

```c
FUN_814b5066();                                  // 共享基类
*param_1 = &PTR_FUN_813e39b2_1_817e8688;         // vptr 0x817E8688
param_1[0x14] = 0; param_1[0x16] = 0;
puVar2 = param_1 + 0x17;  ... 8× 初始化一组子对象 ...  // +0x5C 起 8 组
```

`FUN_813EF324`（StageMan ctor）：

```c
FUN_813a1522();
param_1[5] = "Os2StageMan";
param_1[4] = &PTR_LAB_815ad124_1_817e8dd4;
*param_1   = &PTR_LAB_815ad064_1_817e8d58;
iVar2 = FUN_814a1fda(DAT_8183911c,DAT_818362ac);   // 资源表
param_1[0xec] = *(undefined4 *)(iVar2 + 0xa8);
param_1[0xed] = (uint)(*(uint *)(iVar2 + 0xb4) * DAT_813ef390 >> 0x23);
```

两者都只做子对象/资源初始化；**没有矩形、锚点或 4×4 写入**。

`FUN_813E11D4`（type 1 = Os2RoundMan，0x30E8 B）初始化两组 64 条 12 字节状态槽
（`puVar2[8..0xb]`）后写 `"Os2RoundMan"`，同样是状态/资源，不是几何。

### 2.3 MAPSTAGE item（type 21）在做什么

`FUN_813F3A90`（`OsmItem_MapStage` ctor，0x950 B）：

```c
FUN_81396f14();
*param_1 = &PTR_LAB_815ad890_1_817e8fec;
param_1[4] = &PTR_LAB_815adde4_1_817e906c;
FUN_813CB218(param_1 + 0x140);      // +0x500 子对象
FUN_813F0FEA(param_1 + 500);        // +0x7D0 子对象
param_1[5] = "OsmItem_MapStage";
*(undefined1 *)((int)param_1 + 0x946) = 0;
param_1[0x250] = 0;
*(undefined1 *)(param_1 + 0x251) = 0xff;
...
param_1[0x163] = 0x3e99999a;        // 0.3
param_1[0x164] = 0x3e99999a;        // 0.3
param_1[0x165] = 0x3f800000;        // 1.0
FUN_8149c04a(0x3f333333,...);       // 0.7
```

它的 vtable 方法与 `OmeItem_Round`（type 20）一起被反编译后全部落在
**舞台推进/地图 UI**：

- `0x813F3DF0`：读 `+0x4D4` 标志、经 `0x813F2B54`/`0x813F2A2A` 拿 round、
  用 `0x81199B22` 查状态；
- `0x813F3E6C`：读 item 的 `+0xA8/+0xAC`（两个 float 位置）与 `+0x940`、
  `+0x946`，把状态码 `0x23..0x27` 写进 UI 结构 `+0x4BC..`；
- `0x813F3F42`：遍历 `+0x8D` 个 `u16` id，调 `0x81199BC6` 计数；
- `0x813F3F78`：`0x813E29A0(round, +0x4D0)` 判定；
- `OmeItem_Round` slot 23（`0x813F3B8D`）加载 `GUI/Maps00.ftx..Maps07.ftx`
  与 `GUI/HD_Maps.mpd`；`FUN_813E1BD6` 用 round×9 表返回 `ROUND/*.ORB` 路径；
  `FUN_813E1C36` 返回 `round[+0x1E4] + (round*9+slot)*0x48 + stage*8` 的状态表，
  其调用点（`0x8146EBEE`、`0x8146F08A`）把入口当 `u32 状态 + u16 id` 使用。

**所以 MAPSTAGE 是"舞台图/地图节点"，不是关卡美术的变换载体。**
`0x813E6D92`（docs/23 §10.2 已证为推进状态机）本轮复核结论不变。

### 2.4 item 世界矩阵在哪合成

基类/派生类的 4×4 在 **item `+0xD0..+0x108`**（docs/23 §10.3 的 8-float 块
是其 2×4 子集）。合成函数实测：

`FUN_813F92B6`（子 → 父）与 `FUN_813F93B2`（父 → 子）都把 `parent+0xD0..0x100`
的 4×4 与自己的局部矩阵相乘：

```c
/* FUN_813F92B6 */
(**(code **)(*param_1 + 0xa8))();
iVar3 = param_1[6];                      // parent
if (iVar3 != 0) {
  auVar5 = *(undefined1 (*) [16])(iVar3 + 0xd0);   // parent row0
  auVar7 = *(undefined1 (*) [16])(iVar3 + 0xe0);
  auVar8 = *(undefined1 (*) [16])(iVar3 + 0xf0);
  auVar2 = *(undefined1 (*) [16])(iVar3 + 0x100);
  ... FloatVectorMultiplyAccumulate / FloatVectorAdd ...
  *(longlong *)(param_1 + 0x34) = auVar4._0_8_;    // item +0xD0
}
```

`FUN_813F93B2` 同型，另外把 RGBA（`+0xBC..+0xBF`）按 `(a*b+1)>>16` 相乘。

局部 pose 的来源是虚拟接口：`FUN_813F8DC0` 调 vtable `+0x44/+0x48`（取两个 float），
`FUN_813F8E86` 调 `+0x4C/+0x50`（旋转/比例）并用 NEON 组装 basis。
**这些输入是 item 自己的字段，不是 MAPSTAGE rect。**

### 2.5 OsmItem_Mone（type 9）的字段（强相关，但见 §6 限制）

`FUN_81390386(mone+0x78, reader)` 的命名读取序列：

| 字段名 | 目标偏移 | 备注 |
|---|---|---|
| `Scale` | +0x08 | 比例 |
| （名字在 `0x81657BC8/CC`）| +0x00 / +0x20 | 位置/旋转类 |
| `MbsResID` | +0x10 (u16) | **mbs 资源 id** |
| `FtxResID` | +0x12 (u16) | **同名 ftx 资源 id** |
| `Color` | +0x18 | RGBA |
| `ReverseX` / `ReverseY` | +0x28 / +0x29 | 镜像 |
| `Anime` | +0x2C | 条件字段，动画/对象 |

`FUN_81390956`（Mone 主体反序列化）另有 `AnimeWait`(+0x4C4)、
`SyncStageScrollVal`(+0x4C8)、`LightColor`(+0x4CC)、`ColCheck/ColFloor/ColRideFloor`
(+0x4D0..0x4D2)。

**这与 OSB kind9 的字段语义一一对应**：kind9 body 里正好有
资源表索引对（`+0x32/+0x34`）与对象索引（`+0x44`），而且 `+0x02` 类字段与
`ReverseX/Y` 也吻合。限制：这些读取器用的是"按名取字段"的 reader，而 OSB
原始节点里没有这些字符串（全 dump 只有 eboot 含这些名字），所以
**"OSB kind9 → Mone 字节流"的具体喂入函数本轮没有静态闭合**（§6）。

## 3. 指令级负结论：MAPSTAGE rect 没有 f32 读取路径

在 Ghidra listing 的**全量已反汇编代码**上（18,034 个函数）：

- `+0x1A` 的精确访问 139 处，**全部是 `strb/strh/ldrh/ldrsh`**（字节/半字，含
  item 代码 `0x8138B73A` 的 `ldrh`）；`+0x1A/+0x1E/+0x22/+0x26` 的 4 字节
  `ldr/str`、`vldr/vstr`：**0 处**；
- 全库 `add(s) #0x1A` 只有 **11 处**，逐一反编译后没有一处属于场景/舞台代码：
  最像的 `0x814F28F0` 是 CriAtom 音频参数块（含
  `"E2013102377:Number of parameter blocks is not enough..."` 字符串），
  其余在 `0x810E/8110/8124/8143/8151` 的通用模块；
- 因此 docs/23 §10.4 的结论（锚点 `+0x0B/+0x0F` 没有被直接 f32 读取）在
  "带函数边界的反编译"下仍然成立。

这也解释了为什么数据侧怎么拟合都不对：**rect 根本不参与每 rig 的世界变换**。

## 4. 数据侧正结论：OSB kind9 = 逐实例放置表

### 4.1 字段布局（三场景 679 节点实测）

```
body+0x00  u32       subtype
body+0x08  char[16]  名字（游戏道具名；常空）
body+0x18  u16       0（对齐）
body+0x1A  4×f32     scaleX, scaleY, x, y      ← stage 空间
body+0x2A  u32 0 ; +0x2E u16 0,0
body+0x32  u16       OSB 资源表索引（.mbs 条目，奇数）
body+0x34  u16       索引+1（同名 .ftx）
body+0x36/+0x38 u16  0
body+0x3A  4×u8      RGBA
body+0x42  u16       标志
body+0x44  u16       mbs 对象表索引             ← 关键
body+0x46..+0x4C     0
tail 8 字节          0x00000000 ff000000
```

判定依据：把 `+0x44` 当对象索引，对 OSB 里写的 **RE 变体** mbs 解析，
三场景 **679/679 全部落在对象表范围内，0 越界**：

| 场景 | kind9 | 索引合法 | 具名 | 名字=对象名 |
|---|---:|---:|---:|---|
| Area01_01 | 417 | **417** | 0 | — |
| Area03_03 | 259 | **259** | 6 | 6（DOOR_A00→`door2_1` 等，语义相符） |
| Area30 | 3 | **3** | 2 | 1（CHAIR→`CHAIR` 精确；PHONO→`RECORD_1`） |

对象索引必须对 **RE/RESD 变体**才对：Alice 的 `CHAIR` 在
`Odin2_RE/Character/RESD_Alice.mbs` 是 `#113`（`BOOK6` 在 ORSD 版同名索引，
两版对象表不同；ORSD 版还是水平镜像的）。docs/08 的烘焙用 ORSD 优先，
所以 scene 导出的局部坐标与引擎的 RE 版互为镜像，但原点一致。

### 4.2 公式

```
world_stage(p) = node.scale ⊙ obj_rect(p) + node.pos
scene_local(p) = (world_stage(p) - node.pos) / node.scale     # 即 obj_rect(p)
```

也就是：**mbs 对象局部矩形就是 rig 的 scene 局部坐标；每个实例的 `(x,y)` 是它
在 stage 空间的原点平移，`(scaleX,scaleY)` 是绕原点的比例。**
`MAPSTAGE rect` 与 `Os2SceneMan/Os2StageMan` 不参与这个式子。

### 4.3 Area30 残差（`tools/stage_placement_check.py`）

stage rect = `(0,-258.308)-(835.333,244.659)`，地面线 y=160。

| 实例 | node pos | mbs 对象（RE） | 映射后 stage 矩形 | 残差 |
|---|---|---|---|---|
| （无名） | (423.9,-22.0) | `RESD_Area30` #1 `BG01` (-427.3,-241.6,422.3,265.0) | (-3.34,-263.57)-(846.27,243.05) | 左 3.3 / 右 10.9 / 上 5.3 / 下 1.7 px |
| CHAIR | (530,160) | `RESD_Alice` #113 `CHAIR` (-117.8,-152.0,52.5,-0.5) | (412.25,8.00)-(582.50,**159.50**) | 底边贴地 **0.50 px** |
| PHONO | (711.8,-23.6) | `RESD_Area30_2` #2 `RECORD_1` | (632.87,-38.97)-(844.56,212.27) | 在 stage rect 内 |

**docs/22 两套拟合的和解（关键验证）**：

```
CHAIR 实例中心 x = 530 + (-117.8+52.5)/2 = 530 - 32.625 = 497.375
docs/22 主拟合 tx                                                = 497.375   差 0.000 px
BG01 实例中心 x  = 423.9 + (-427.3+422.3)/2 = 421.464
docs/22 备选拟合 tx                                              = 420.131   差 1.333 px
两拟合间距：模型 75.911 / docs 77.244，差 1.333 px
```

docs/22 的 77.244 px 分歧不是"美术没对齐"，而是**两个不同 rig 的节点变换**：
主拟合恰好等于 CHAIR 实例的 `node.pos + 对象矩形中心`，备选拟合是把 BG 中心
硬贴到 stage rect 中心（比引擎的 `node.pos` 少 1.3 px）。同一场景不可能用
一条变换覆盖三 rig，正是 docs/22 观测到的现象。

`--selftest` 断言（当前 PASS）：

```
Area01_01.osb  kind9=417  obj索引合法=417
Area03_03.osb  kind9=259  obj索引合法=259
Area30.osb     kind9=  3  obj索引合法=  3
CHAIR 中心 x = 497.375（docs/22 handfit tx=497.375，差 0.000）
RESULT: PASS（对象索引 100% 合法；Area30 椅子贴地 0.50 px；两拟合解释 77.24 px）
```

### 4.4 Area01/03 的实例结构

- Area01 group 5（`RE_area01_a05` #2）70 个节点，x 等距 ~517 px（
  170.8, 727.3, 1264.2, …）→ 同一对象的**平铺实例**；
- group 7（`a06` #2）44 个节点等距 ~517 px；group 21（`a07` #0）26 个节点等距 ~1157 px；
- 所有 `+0x44` 都落在对应 mbs 的对象表内（§4.1），说明这些不是噪声坐标，
  而是"每实例挑一个 mbs 对象 + 舞台位置"。
- 坐标可以超出 OSB kind5 的 stage rect（如 Area01 到 x=16921、起点 0）：
  stage rect 是可行走/镜头区域，背景视差层可以落在区域外，这与视差因子
  （scene 导出的 parallax 估计）一致。

## 5. 对三个问题的回答

1. **如何合成？** 不合成。MAPSTAGE 的 rect/anchor 不进入世界变换；
   放置是 OSB kind9 的逐实例 `(scale, x, y)` + mbs 对象索引，作用在
   mbs 对象局部矩形上（§4.2）。
2. **变换在哪个函数？** 没有场景级函数。逐 item 的世界矩阵在
   `+0xD0..+0x108`，由 `0x813F92B6`（子取父）和 `0x813F93B2`（父取子）
   做 4×4 相乘；局部 pose 经 vtable `+0x44/+0x48/+0x4C/+0x50` 与
   `0x813F8DC0/0x813F8E86` 组装。输入字段是 item 数据（§4），不是 rect。
3. **公式与残差？** §4.2/§4.3，Area30 三实例全部落位，椅子贴地 0.50 px，
   docs/22 的 tx 精确复现。

## 6. 负结论与不确定项（不要当成已证）

1. **字节级喂入未闭合**：工厂 `FUN_813F6076` 只经全局函数指针
   `0x81836218` 调度，OSB/ORB 的节点流解析函数没有静态 xref 到它；
   `OsmItem_Mone` 的命名读取器（`0x81390386/0x81390956`）与 OSB kind9
   字段语义吻合，但 OSB 没有字段名，无法证明就是同一 reader。
   → "kind9 → OsmItem_Mone" 是**推断**；"kind9 是放置表"是**数据实测**。
2. **scale 的符号/镜像**：Area30 三实例 scale=1，无法验证非 1 时的
   绕原点语义；Area01/03 的实例 scale 在 0.8–1.3 之间，本轮未做逐实例
   与导出美术的像素比对。
3. **region 归属**：kind9 的 group 字段是资源表索引（实测 679/679 合法），
   但没有找到"按 stage/round 过滤实例"的运行时字段；同一 OSB 的所有实例
   很可能属于同一关卡。
4. **未改 src/ 与既有文档**：scene.json 仍按 docs/22 的 handfit 运行；
   要换成真值，需按 §4.2 逐 rig/逐实例重算 `stage_to_scene`（下一会话）。
5. **地址说明**：docs/23 §1–§4 的旧表仍高 0x1000；本文全部用修正口径。

## 7. 下一步

1. **把 kind9 用于导出**（已完成，见 docs/32）：`tools/osb_stage_scene.py`
   按 `stage = rect*scale + node.pos` 组装 467 场景，运行时经
   `stage_manifest.json` 加载；Area30 保留手工 scene@2。
2. **闭合 Mone reader**：在 `FUN_8139B330/B4E4` 的 reader 实现里确认
   "按名"是否会退化为"按序"（若是二进制 reader，则 OSB 布局可直接套
   `FUN_81390386` 的字段序——但字段序与 kind9 偏移目前对不上）。
3. **实机验证**：进关卡后在 Os2StageMan 的 item 树里 dump 一个
   `OsmItem_Mone` 的 `+0xD0..+0x108` 与 `+0x10/+0x12`，与本表对照。
4. **ORB MAPSTAGE rect**：只用于舞台图/地图 UI 与推进；与 docs/19 的
   "门/地面同属 stage 空间"不冲突，但与美术放置无关。

## 8. 复现

```bash
python3 -I tools/stage_placement_check.py            # 三场景统计 + Area30 残差
python3 -I tools/stage_placement_check.py --selftest # 断言（期望 RESULT: PASS）

# Ghidra（见 §1；首次导入约 8 分钟）
bash tools/ghidra_placement.md 内的命令               # 逐条可复制
```

## 9. 落盘

- `tools/stage_placement_check.py`（kind9 解析 + 对象索引/Area30 自检）
- `tools/ghidra_scripts/Rec.java`（Ghidra headless 分析脚本）
- `tools/ghidra_placement.md`（复现命令、地址链、限制）
- `data/work/placement/ghidra/`（反编译文本/中间产物，不入库）
- 本文件
