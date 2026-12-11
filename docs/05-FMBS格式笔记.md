# 05 — FMBS（.mbs）quad 动画库格式笔记（实测）

> 2026-12-11。全部 1518 个 `.mbs` 全头解析零错误（原记录的 4 个“短头”是
> CPK 16 字节前移假象，修复后 short-header = 0），
> 共 2,343,000 个 quad、3,534,841 个图层、99,991 个对象、1,057,437 条
> 时间线记录。节表与字段移植自 rufaswan/Web2D_Games（GPL-3.0）
> `rip-vanillaware/vanillaware.inc` 的 vit_odin(ver72-m) 列，并逐项对照
> 本库真实数据与 `vit odin area21.mbs` 公开样本（数据节逐字节同源）。

## 一、它是什么

MBS = Vanillaware 的精灵动画库（FMBS 容器）。一个文件通常对应一套
角色/部件（如 `Gwendlyn.mbs` 配 `Gwendlyn.ftx`，由 `.osb` 绑定）。
层级关系：

```
对象 s9（STAND_A / WALK / …，含名字与包围矩形）
 └─轨道 sa（时间线段区间）
    └─时间线 s8（逐帧：关键帧 id + 变换 id + 持续帧数 + 循环/跳转/音效）
       ├─关键帧 s6（图层集 s4 + hitbox 集 s5 + 本帧包围矩形）
       │   └─图层 s4（纹理 id、quad id、blend、flags、colorize id）
       └─变换 s7（move/rotate/scale + fog 顶点色）
quad s0s1s2（0x78 合并记录：dst 四角 + src UV 四角 + 四角色）
```

## 二、头与节表

头 0x120 字节，`"FMBS"` + u16 version @0x14 = **0x72**。
每节：头内 p 偏移处的 u32 是数据绝对偏移，c 偏移处是 count
（u16 或 u32），记录定长 k。vit_odin 实测表：

| 节 | p | count@ | k | 含义 |
|---|---:|---:|---:|---|
| s3 rect | 0xC8 | 0x5A u16 | 0x50 | 4×f32 矩形 + 四角 xyz 法线（z=0） |
| s4 layer | 0xD0 | 0x50 **u32** | 0x10 | 图层元素 |
| s5 hit | 0xD8 | 0x5C u16 | 0x08 | hitbox 引用 |
| s6 key | 0xE0 | 0x62 u16 | 0x1C | 关键帧 |
| s7 trans | 0xE8 | 0x5E u16 | 0x24 | 变换 |
| s8 time | 0xF0 | 0x60 u16 | 0x20 | 帧时序 |
| s9 obj | 0xF8 | 0x64 u16 | 0x30 | 对象 |
| sa track | 0x100 | 0x66 u16 | 0x18 | 轨道 |
| sb | 0x108 | 0x6A u16 | 0x14 | 未解析（6142 条） |
| quad | 0x118 | 0x6E u16 | 0x78 | 合并 s0 色 / s1 dst / s2 src |

自动识别与参照一致：u32@0xC8 或 @0xE0 == 0x120。

**更正记录：所谓“短头变体”是提取事故**：旧版记录
`PATCH1_RE/GUI/RESD_*.mbs`（4 个）前 0x10 字节被剥、version 落在 0x04。
修复 CPK 提取的 16 字节前移后重建，实测 **1518/1518 全部为 full header，
version 在 0x14，short-header = 0**。`mbs_dump.py` 的短头分支已是
防御性死代码。

## 三、记录字段（关键节）

- **quad 0x78**（30 个 f32）：dst 四角 = f[5,6]/[10,11]/[15,16]/[20,21]，
  src(UV) 四角 = f[8,9]/[13,14]/[18,19]/[23,24]；四角色 @0x1C/0x30/0x44/
  0x58（四色相同折叠单色）。角序 c0 左上、c1 左下、c2 右下、c3 右上；
  四边形可任意变形（梯形实测）。
- **s4 layer 0x10**：+0x04 color_id、+0x05 flags（0x02 空 rect）、
  +0x06 blend、+0x07 tex（FTEX 内纹理序号 0–59）、+0x08 attrib、
  +0x0E quad id（vit_odin 上 s0/s1/s2 三者同 id）。
  **blend 实测只有 0/1/2/6**（全量 1518 文件、3,534,841 层）：
  3,199,870 / 275,588 / 48,418 / 10,965。旧表 3,185,371 / 258,422 /
  47,424 / 10,548 是排除 4 个 PATCH1_RE 文件后的子集，口径已更正。
- **s6 key 0x1C**：4 f32 包围矩形；u32 layer_set @0x10；u16 hit_set @0x14；
  u16 layer_no @0x16（图层数）；u8 hit_no @0x18；u8 flags @0x19。
- **s7 trans 0x24**：move xyz @0x00，rotate xyz @0x0C，scale xy @0x18，
  fog RGBA @0x20（c4 原始字节）。矩阵序：scale→rotZ→rotY→rotX→move，
  flip 时 scale 取负（参照实现，运行时再验证）。
- **s8 time 0x20**：u16 key@0、u16 trans@4、u16 frames@6、u32 flags@8、
  u16 loop@0xC；插值字节 @0x0E..0x12；sfx mute @0x1A、sfx id @0x1C。
  flags 常见 0x020（末帧）、0x024（跳转）、0x004、0x800 系列。
- **s9 obj 0x30**：4 f32 矩形；char[24] 名 @0x10（STAND_A/WALK/TURN/
  IMPACT/KNOCKBACK/STAGENAME…）；u16 track_id @0x28、u8 track_no @0x2A、
  u8 main @0x2B；u16 sb_id @0x2C。
- **sa track 0x18**：u16 time_id @0、u16 time_no @2、u32 time_sum @4
  （轨道总帧数）、s32 @0x08/@0x0C、u8 time_start @0x13。
  Gwendlyn STAND_A 实测：9 段 s8，time_sum=156（呼吸待机循环 2.6s）。

## 四、坐标约定（实测）

- dst：**像素空间**，单位 = 纹理像素，角色锚点在脚底 (0,0)，y 向上为负。
  Gwendlyn 站姿矩形约 -60..42 / -188..27（约 102×216 px）。
- src UV：纹理像素坐标，原点左上，全程不超过 2048（纹理上限）。
- 非矩形 quad 必须做**双线性逆映射**（解二次方程求 p,q），两个三角形
  仿射会有可见扭曲——这正是参照实现说的 tessellation 问题。
  `tools/mbs_preview.py` 已实现逐像素逆映射 + 2×2 超采样。

## 五、验证（端到端）

1. `area21.mbs`：与公开样本数据节逐字节同源（仅头部 18 字节名字差）。
   单 quad（dst 归一化坐标、uv 0..82/0..50）叠加 FTEX 纹理，输出与参照
   `area21.0.gxt.png` 形状一致。
2. `Gwendlyn.mbs` STAND_A 第一姿态（key 71，22 图层、tex 0、blend 0）
   经 layer→quad→FTEX 全链组装，王冠/紫裙/魔晶枪位置正确、层级正确，
   角色清晰可辨（见会话记录；命令可复现）：
   ```bash
   python3 tools/mbs_preview.py data/dump/cpk/Odin2_ORSD/Gwendlyn.mbs --obj STAND_A
   ```

## 六、工具

| 脚本 | 职责 |
|---|---|
| `tools/mbs_dump.py` | 全节解析 → 文本 / JSON |
| `tools/mbs_preview.py` | MBS+同名 FTEX 单帧光栅化（双线性逆映射、normal/加法混合） |

## 七、留给运行时（src/）的事

- s8 时间线推进与 s6/s7/quad 三通道插值（in_* 字节：0 阶跃 / 1 线性）。
- sa 循环解析（跟 s8 链、遇 0x024 跳转、回边记 loop_id）。
- s7 变换矩阵合成与 flip。
- blend id 6 的公式（参照只映射了 0；PS2 时代是 (A-B)*C+D 六式之一）。
- colorize（s4.color_id 对灰度图 HSV 换色）与 fog 顶点色应用。
- sb 节 0x14 记录含义（6142 条，疑似背景/插槽参数）。
