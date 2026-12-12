# ghidra_placement — 复现记录（stage↔rig placement 反编译）

> 配套 `docs/28-placement反编译.md`。本文件只给**可复制命令、脚本语义、地址链和限制**，
> 不含 eboot/反汇编全文。目标 ELF：`data/work/placement/eboot_rebuilt.elf`
> （不入库；由 `tools/eboot_extract.py` 生成）。

## 0. 为什么不是 REA MCP

REA 的四个 provider 均不可用：ghidra 未配置（`GHIDRA_INSTALL_DIR` 未设、无 `java`）、
Hopper 未安装、IDA/Kuna 未配置。本机可复用的组合（只读引用，来自 `dqb-port`）：

```
Ghidra 12.2   /Users/audrey/项目/dqb-port/.tools/ghidra
Temurin JDK 25 /Users/audrey/项目/dqb-port/.tools/jdk/Contents/Home
```

已知限制：

- 路径含非 ASCII 会让 Ghidra 的 log4j 配置解析失败（`No logging configuration`）；
  分析照常进行，但脚本 `println` 会丢失 → `tools/ghidra_scripts/Rec.java` 一律写文件。
- Ghidra 的 ARM Thumb 函数边界有漏建（本项目 18,034 个函数中，若干 vtable 目标落在
  函数中段）。`Rec.java` 的 `mkdecomp` 模式会 `clearListing` → 置 `TMode=1` →
  `createFunction` 后反编译；这是**修补**，不是原始分析。
- 导入用 `-processor ARM:LE:32:v7`；SELF 的 entry 是 ARM stub，Thumb 目标靠
  vtable 指针（奇数地址）识别。

## 1. 命令

```bash
G=/Users/audrey/项目/dqb-port/.tools/ghidra
J=/Users/audrey/项目/dqb-port/.tools/jdk/Contents/Home
export JAVA_HOME="$J"
W=$PWD/data/work/placement/ghidra
mkdir -p "$W/scripts" /tmp/odin_ghidra_proj
cp tools/ghidra_scripts/Rec.java "$W/scripts/Rec.java"
```

首次导入（项目在 `/tmp`，避免仓库内 `data/` 之外写入；约 8 分钟、18,034 函数）：

```bash
"$G/support/analyzeHeadless" /tmp/odin_ghidra_proj OdinEboot \
  -import "$PWD/data/work/placement/eboot_rebuilt.elf" \
  -processor "ARM:LE:32:v7" -analysisTimeoutPerFile 900 \
  -scriptPath "$W/scripts" \
  -postScript Rec.java "$W/decomp_seed.txt" decomp 0x813E3690
```

之后用已分析项目（秒级；`-noanalysis`）：

```bash
run() { "$G/support/analyzeHeadless" /tmp/odin_ghidra_proj OdinEboot \
  -process eboot_rebuilt.elf -noanalysis -scriptPath "$W/scripts" \
  -postScript Rec.java "$@"; }

# 反编译（Ghidra 漏边界的函数用 mkdecomp）
run "$W/decomp_item.txt" decomp 0x813E3690 0x813EF324 0x813F6076
run "$W/decomp_mone.txt" mkdecomp 0x81390670 0x81390386 0x81390956

# vtable（地址, 槽数）
run "$W/vt.txt" vtable 0x817E8FEC 40

# 全库 MOVW/MOVT 目标扫描（工厂/字符串等间接引用）
run "$W/mm.txt" mmrefs 0x813F6077 0x81664440 0x81667A70

# 指令扫偏移/立即数（负结论用）
run "$W/off.txt" off '#0xd0'
run "$W/imm.txt" imm 0x1a
```

`Rec.java` 模式：

| 模式 | 参数 | 作用 |
|---|---|---|
| `decomp` | 地址… | 对函数容器反编译（奇数地址自动减 1） |
| `mkdecomp` | 地址… | 漏建边界时先建 Thumb 函数再反编译 |
| `refs` | 地址 | 打印引用并反编译调用者 |
| `funcs` | lo hi | 列函数 |
| `vtable` | 地址 槽数 | 打印槽与目标函数名 |
| `asm` | lo hi | 反汇编文本 |
| `mmrefs` | 值… | 全代码 MOVW/MOVT 目标匹配 |
| `off` | 子串 | 指令文本含子串的站点（如 `#0xd0`） |
| `imm` | 值 | `add/adds` 立即数匹配 |
| `scalar` | 值 | 任意标量操作数匹配 |

## 2. 地址链（全部为 rebuilt ELF 的 vaddr = 运行地址）

```
osb/orb 节点 kind
  └─ 工厂 FUN_813F6076(type)                 # 无直接 xref；经函数指针调度
       ├─ 注册 FUN_813F3B3C → FUN_813F3B42   # MOVW/MOVT 0x813F6077
       │    └─ setter FUN_81393468 → 全局 0x81836218
       ├─ getter FUN_81393474                # 仅 2 处调用
       │    └─ FUN_81394002(holder)          # 按 holder+0x54 的 type 建 item
       │         └─ FUN_81394286            # 创建失败时的兜底 + 挂树
       └─ case 表（type → 类）：见 docs/28 §2.1
            9  → OsmItem_Mone  ctor 0x81390670  vptr 0x817E9410
            21 → OsmItem_MapStage ctor 0x813F3A90 vptr 0x817E8FEC
            20 → OmeItem_Round  vptr 0x817E8F4C（地图/推进 UI）
```

```
场景管理器（不碰 placement）：
  FUN_813E3690 Os2SceneMan ctor   vptr 0x817E8688
  FUN_813EF324 Os2StageMan ctor   vptr 0x817E8D58
  FUN_813E11D4 Os2RoundMan ctor   vptr 0x817E84BC
  FUN_813E6D92 舞台推进状态机（非放置）
```

```
item 世界矩阵：
  +0xD0..+0x108 4x4
  FUN_813F92B6  子矩阵 × parent(param_1[6]) +0xD0..+0x100
  FUN_813F93B2  父矩阵(param_2) +0xD0..+0x100 × 子
  FUN_813F8DC0  读 vtable +0x44/+0x48（两个 float）
  FUN_813F8E86  读 vtable +0x4C/+0x50，NEON 组装 basis
```

```
OsmItem_Mone 字段（命名 reader，见 docs/28 §2.5 / §6）：
  FUN_81390386: "Scale"→+0x08, "MbsResID"→+0x10, "FtxResID"→+0x12,
                "Color"→+0x18, "ReverseX/Y"→+0x28/29, "Anime"→+0x2C
  FUN_81390956: "AnimeWait"→+0x4C4, "SyncStageScrollVal"→+0x4C8,
                "LightColor"→+0x4CC, "ColCheck/ColFloor/ColRideFloor"→+0x4D0..0x4D2
```

## 3. 负结论证据（可复核）

- 全库 `off '#0x1a'` 无 `ldr/vldr/str/vstr` 命中（rect 的 4×f32 没有被直接读）；
  `imm 0x1a` 仅 11 处，反编译后为音频/通用模块，见 docs/28 §3。
- `mmrefs` 对 `0x813F6077` 只有注册站点 `0x813F3B42`；工厂的调用方全部是间接
  （`blx` 从全局指针），所以静态 xref 找不到"节点解析器"。

## 4. 数据侧自检（不需要 Ghidra）

```bash
python3 -I tools/stage_placement_check.py            # 三场景统计 + Area30 残差
python3 -I tools/stage_placement_check.py --selftest # RESULT: PASS
```

断言内容：三场景 kind9 的 `+0x44` 对象索引 100% 落在 RE/RESD mbs 对象表内；
Area30 CHAIR 底边与地面线差 ≤1 px；CHAIR 中心 x 与 docs/22 handfit `497.375`
差 ≤0.1 px；两 rig 偏移差与 docs 的 77.244 px 差 ≤2 px。

## 5. 未闭合项

见 docs/28 §6：kind9→Mone 的字节级喂入、非 1 scale 的绕原点语义、
实例的 stage/round 过滤字段、以及未经实机对照。不要把"数据公式"扩写成
"引擎代码已证"。
