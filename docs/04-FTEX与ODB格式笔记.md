# 04 — FTEX 与 ODB 格式笔记（实测）

> 2026-12-11。对 `data/dump/cpk/` 全部 2613 个 `.ftx`（含 11321 条内嵌纹理）
> 与 1986 个 `.ODB`（11412 个对象 / 191335 条记录）实测。
> 参照实现：rufaswan/Web2D_Games `riptools/rip-vanillaware/`（GPL-3.0），
> 已用其公开样本 `vit odin area21.ftx`、`vit drag bg14a_01.ftx` 交叉验证。

---

## 一、FTEX 纹理容器

### 1.1 外层头（0x80 起）

| 偏移 | 类型 | 含义 |
|---|---|---|
| 0x00 | char[4] | `"FTEX"` |
| 0x04 | u32 | payload_size：从 0x80 起的全部 FTX0 块总长 |
| 0x08 | u32 | header_size = `round_up16(0x20 + 0x30·n, 0x40)` |
| 0x0C | u32 | n = 内嵌纹理数（实测 1–60） |
| 0x20 | entry[n] | 目录项，每条 **0x30**：`char name[32]` + u32 保留(0) + u32 gxt_size + u64 tag |

- name 最长 31 字节，超长被截断（`SD_ArchiveFrame00_arranged011.gxt` → `…011.gx`）。
- tag 8 字节疑似构建工具的时间戳/哈希，同文件内重复，不影响解码。
- 块序列紧跟目录，块后有 16 字节零尾。

### 1.2 FTX0 块

```
+0x00 "FTX0"
+0x04 u32 sz1   内嵌 GXT 总长（= GXT headerSize + dataSize）
+0x08 u32 sz2   = 0x40，块保留头长度，也是 GXT 起点偏移
+0x40 内嵌 GXT
```

下一块步进 `sz1 + sz2`（**不是** GXT 头里的尺寸；dummy 槽 GXT 只有
16 字节数据，两者不等）。

### 1.3 内嵌 GXT（Sce GXT v3，单纹理）

Vanillaware 用官方导出器的"解包字段"写法（不是运行时 SceGxmTexture
控制字，vitasdk 2015 初版头把这 20 字节误标成 `controlWords[4]`）：

| GXT 偏移 | 类型 | 含义 |
|---|---|---|
| 0x00 | char[4] | `"GXT\0"`，version = 0x10000003 |
| 0x08 | u32 | numTextures = 1 |
| 0x0C | u32 | headerSize = 0x40 |
| 0x10 | u32 | dataSize |
| 0x20 | u32 | dataOffset（相对 GXT 头起点，=0x40） |
| 0x24 | u32 | dataSize（同 0x10） |
| 0x28 | s32 | paletteIndex（全部为 -1） |
| 0x2C | u32 | flags（0） |
| 0x30 | u32 | **type**：0=SWIZZLED，0xA0000000=SWIZZLED_ARBITRARY |
| 0x34 | u32 | **format**（见下） |
| 0x38 | u16 | width　0x3A u16 height |
| 0x3C | u8 | mipCount（全部 = 1，无 mip 链） |

格式实测分布：

| format | 名称 | 条数 | 占比 | 说明 |
|---|---|---:|---:|---|
| 0x87000000 | UBC3 / **DXT5(BC3)** | 11303 | 99.6% | 全部美术 |
| 0x0C001000 | U8U8U8U8_ARGB | 10 | — | 字节序 B,G,R,A（Alice 等） |
| 0x85000000 | UBC1 / **DXT1(BC1)** | 8 | — | HIDE_00/01 遮罩 |

全库无调色板格式（P4/P8）、无 DXT3、无 mip。

- 非二次幂（34 条，type=SWIZZLED_ARBITRARY，如 HIDE 120×540）存储按
  向上二次幂补齐（128×1024）。**解码保持 padded 尺寸，不裁回声明尺寸**：
  MBS 的 UV 在 padded 像素空间，裁切会破坏采样。
- 4×4 纹理实测 **7188 条**，全部是合法 `GXT\0`；**dummy slot（缺 GXT 头的槽）
  修复后为 0**。旧版把它们整体称作“dummy/哨兵”是把“4×4 小纹理”与
  “缺 GXT 的占位槽”混为一谈；是否存在真正的占位槽需另行按数据判定。

### 1.4 Morton 去扭纹

PSV swizzled 纹理像素（BCn 则是 4×4 块）按 Morton 序存放：

- 位掩码 x = `0xAAAAAA`、y = `0x555555`（y 在低位，pattern r,d,r,d）；
- 非方形按 `min(w,h)` 见方分带，带间行主序；
- DXT：先在块网格 `(w/4, h/4)` 上做块序 Morton，块内 4×4 行主序。

### 1.5 更正记录：所谓“补丁零头变体”是提取事故

旧版（2026-12-11 早）记录 `Odin2_PATCH1_RE/GUI/SD_*.ftx` 为“外层前 16 字节
被清零、无 FTEX magic、FEOC 尾”的补丁变体。修复 `cpk_extract.py` 非
CRILAYLA 分支丢前 16 字节后重建，实测 **2613/2613 全部以 `FTEX` 开头，
outer variants = {normal: 2613}，patch 变体 0 个**。旧观察是 16 字节前移
造成的假象，`ftex_decode.py` 与 `ftex_probe.py:53` 中对应的零头分支均已
无样本（死代码），不应再作为格式依据。

### 1.6 验证

- `area21.ftx`（参照作者同文件样本）：alpha **逐像素全等**；RGB 仅差
  RGB565 扩展约定（他用截断 `<<3/<<2`，本工具用 GPU 标准高位复制，
  差 ≤7/255），按截断比较 **0 差异**。
- Dragon's Crown `bg14a_01.ftx`：结构完全正确，不透明像素色差 ≤14
  （他的导出 PNG 量化到 243 色调色板所致）。
- 本库实测：标题图集 `SD_title`、Gwendlyn 武器、HIDE 雕花板、Alice
  均正确成图。

工具：`tools/ftex_decode.py`（纯标准库，DXT1/3/5 + BGRA + Morton + PNG）。

> 对拍范围：`area21.ftx` 与 Dragon's Crown 样本是**单样本、参考件未入库**，
> 不能作为全库 11321 条纹理的像素级保证；全库只做了成图目检（docs/11 §8）。

---

## 二、ODB 演出数据库

ODB **不是** quad 动画格式（quad 在 `.mbs` / FMBS 里），而是一场戏的
**舞台调度时间线**：对象（角色、camera、dramaman 旁白剪影、特效）+
按帧的关键帧/指令。ODB 内没有任何文件名引用；资源绑定在 `.osb`
（内含 `.ftx/.mbs` 路径串），名字表在 `.ssb`。

### 2.1 chunk 布局

```
ODB0  16B：magic, f1(尾载荷大小), f2=0x20, f3=1（`TEST1.ODB` 为 2）；
      后接 16B（u16=4,u16=3）
ODBP  16B：magic, f1(尾载荷大小), f2=0x30, f3=ODBT 个数
      32B 元数据表（加 ODBP 头到 ODBT 共 48B；字段未完全定性）
ODBT[n]：
  +0x00 "ODBT"  +0x08 u32 span（到下一 chunk 的偏移）
  +0x10 u16 count   +0x12 u16 flags（16 种值，全为 0x100 倍数；无 -1）
  +0x18 f32 initX   +0x1C f32 initY
  +0x28 char[16] 对象名
  count 条 0x80 记录，从 +0x40 起
末尾 16B：FEOC 块（1986/1986，非全零）
```

记录 0x80 布局：

| 偏移 | 类型 | 字段 | 证据 |
|---|---|---|---|
| 0x00 | u16 | type（见 2.3） | |
| 0x02 | u16 | **frame** 帧号 | 同对象内单调递增，范围 0–16530（275s@60fps） |
| 0x04 | u16 | **duration** 持续帧数 | 全量 0–9403（早期示例 90/120/180 只是一类） |
| 0x06 | s16 | seq：动作序列 id | type2 上 0,1,2,4,5 递增；type1/3/5 也有 ≥0；其余 -1 |
| 0x10 | f32 | x | |
| 0x14 | f32 | y | 地面对象恒为 142 |
| 0x20 | char | 命令名 | FADE/MOVE2/PHOZON/...（可空，最长 ~15） |
| 0x3C | u32 | flags/参数 | 0xFF 见 type0x0B 1068 条与 type0x0C 4 条；0x0C 多为浮点参数 |

### 2.2 更正记录：所谓“短头变体”是提取事故

旧版记录 64 个 ODB “无 ODB0 前 16 字节、ODBP 在 0x10” 的短头变体。
修复 CPK 提取的 16 字节前移后重建，实测 **1986/1986 全部以 `ODB0` 开头，
short-header = 0**。旧变体是 raw 条目（RE 267 + BOOT 11 中的 ODB）前移
16 字节造成的假象；因此对象名计数各少 64（dramaman 1950→2014、
camera 1858→1918）。

### 2.3 记录类型（13 种，191335 条统计）

| type | n | 定性 | 依据 |
|---|---:|---|---|
| 0x01 | 84154 | 位移关键帧 | f2=帧、x/y 目标值、f3 缓动/时长；少量带名 MOVE/IDLE |
| 0x0C | 46717 | 演出指令 | 命令名都在这里：MOVE2(10396)、PHOZON(6684)、SCALE2(5380)、TALK_START/END、SHAKE、FADE… |
| 0x02 | 24406 | 动作播放 | seq 递增、duration 90–300；偶发名 MOVE/BLOWDOWN |
| 0x03 | 11564 | 初始状态/相机指令 | f2=0 带初始动作名（BLOWDOWN…）；camera 上叫 MOVE2 |
| 0x04 | 6282 | 轨道 4（疑似第二条位移/参数轨） | MOVE2 |
| 0x00 | 5252 | 未定性 | 同样带 x/y |
| 0x09 | 4570 | 开关指令 | f3 ∈ 0..5：ARROW / BACKLIGHT_OFF / ZANZOUON（残像） |
| 0x05/06 | 5604 | 未定性参数轨 | |
| 0x0B | 1866 | 未定性（flags=0xFF 出现于此） | |
| 0x0A | 720 | 未定性 | |
| 0x08 | 160 | 未定性 | |
| 0x07 | 40 | 特殊一次性事件 | 帧号 2521–2600 集中，v2 出现 -1207 |

### 2.4 语义已证实的点

- **坐标系是屏幕像素**：`A0_0_0.ODB` 与 `A0_0_0_16x9.ODB` 仅边侧
  valkyrie 对象 x 不同（+100 / −50），其余记录逐字节一致——宽屏取景
  只挪边缘角色。
- 对象名就是引擎对象：dramaman(2014)、camera(1918)、player(954)、
  gwendolyn(144)/gwendlyn(108)、cornelius、mercedes、oswald、velbet、
  oswald、valkyie_a/b/c（引擎拼写）、robin、vendor_*、effect、dummy。
- 指令词表：MOVE / MOVE2 / PHOZON（吸晶）/ SCALE2 / TALK(_START/_END) /
  SHAKE / FADE / FADE2 / SLOWFOCUS / SHOCKWAVE / BLUR_ON/OFF / FLASH /
  BLOWDOWN / CROSSFADE / FOLLOWCAMERA / SPOTLIGHT(2) / AURAON/OFF /
  ZANZOUON/OFF（残像）/ ARROW。
- gwendolyn 首场戏（A0_0_0）：init 位置 (102,142) 动作 BLOWDOWN，
  type1 关键帧从屏外 x≈6102 走到 x≈83，type2 在帧 97/197/540… 切动作。

### 2.5 工具

- `tools/odb_probe.py`：全量统计（类型/对象名/指令词/字段范围）。
- `tools/odb_dump.py <file> [--json]`：导出可读时间线 / JSON。
- 全部 1986 个文件解析零错误。
- **2026-12-12 第二实现复核**（docs/17）：结构数字全部复现；修正了本篇
  4 处字段描述（variant/seq/flags/duration）与 2 处结构口径（文件尾实为
  `FEOC` 块、`TEST1.ODB` 双 ODBP），并列出 6 段文档未覆盖的非零字节区。

### 2.6 未解（留给后续）

- type 0x00/04/05/06/07/08/0A/0B 的轨道含义（需要对着 eboot 或
  Vita3K 录屏逐帧核对）；f3 在位移轨上是缓动曲线 id 还是时长。
- ODBP 48 字节元数据表字段（总帧数？默认缩放？）。
- type2 的 seq 与 `.mbs` 内动画/动作名的对应关系（MBS 侧 s9 对象
  名记录待对照）。

---

## 三、相邻格式（顺带取证）

| 后缀 | 容器 | 实测 |
|---|---|---|
| `.osb`（590，RE） | `"OSB\0"` + 偏移表 | 场景资源绑定，内含路径串如 `Radar/Area58_29.ftx`、`Area/RE_Area58.mbs` |
| `.ssb`（OR） | 0x30 定长记录 | 符号/名字表，如 `grizelda` / `grizelda_a` / `_b` + u32=2 |
| `.mbs`（1518） | `"FMBS"` | quad 动画库；参照实现已逆出 vit_odin(ver0x72) 全部节偏移，见讨论日志 |
