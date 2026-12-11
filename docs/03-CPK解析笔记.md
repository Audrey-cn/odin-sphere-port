# CPK 解析笔记（实测记录）

> 这一页是给未来的自己看的：格式怎么长的、坑踩在哪、怎么绕过去。
> 实现见 `tools/cpk_extract.py`（自研，不依赖第三方工具）。

## 一、容器结构

`Odin2_*.CPK` 是 CRIWARE 的 CPK（File Majik）。它不是"头 + 数据"两段式，而是**帧序列**：

每个帧固定 16 字节头：

```
offset 0:  类型串（如 "CPK " / "TOC\0" / "CRILAYLA"），最多到第 3 字节为 0 的 4 字节组
offset 4/8/12: 其中紧跟类型串后的是一个 uint32 LE 长度
```

实测：`CPK` 帧长度字段 = **0x350**（848），恰好是整个头部区大小。

帧的顺序：`CPK`（含 TocOffset/ContentOffset/Files）→ `TOC` → 数据帧。

## 二、两个必须知道的坑

### 1. 类型名不能用 `str.strip()`

上游 Python 2 实现写的是 `header[:i*4+3].strip()`。但 `\0` **不是空白字符**，`strip()` 去不掉它，返回的是 `"CPK \0\0\0"`。靠 `startswith('CPK')` 才碰巧能用。

本项目的做法：`raw.rstrip(b"\x00").strip(b" ")`。

### 2. CPK 头与 TOC 的 UTF 表是加密的

以 `1F 9E F3 F5` 开头的 UTF 表需要先解密：按 `c=0x5f, m=0x15` 的密钥流逐字节异或（每字节用完后 `c = c * m & 0xFF`）。

这一步不做，读到的就是一片"看起来像随机哈希"的字节——我一开始就是这么被误导的。

## 三、UTF 表要点

- 大端（`>`）序列化，与 CPK 帧头的 LE 长度字段相反，容易混。
- 表头 0x18 字节：`rows_off, str_off, data_off, name_off, ncols, row_width, nrows`。
- 列定义 `>BL`（typeid + 名字偏移）：高 4 位是存储方式（0x50 逐行 / 0x30 常量 / 0x10 零），低 4 位是类型。
- **常量 + 字符串列**（typeid `0x3a`）的值是一个偏移，必须再查字符串池才是真值。忘了这一步，`DirName` 会显示成整数——我第一次跑就是这么崩的。

实测本项目 TOC 的列：`DirName, FileName, FileSize, ExtractSize, FileOffset, ID, UserString`，`row_width` 由列宽累加决定。

## 四、CRILAYLA 解压

三段式载荷：

```
+0x00  16 字节   "CRILAYLA" + uint32 uncompressed_size + uint32 datasize
+0x10  datasize 压缩位流
+...   0x100 字节 原始头（原样保留，拼在解压数据前面）
```

校验关系（实测全部成立）：

```
datasize + 0x100 = FileSize - 0x10
uncompressed_size + 0x100 = ExtractSize
```

位流特性：
- 数据是**倒序存储**的：`indata[::-1]` 后按 MSB→LSB 读。
- 控制位 0 = 字面量（后面跟 8 位一个字节）；1 = 反向引用。
- 引用：偏移 = 13 位 + 3；长度 = 3 + 分级累加，**分级序列是 2/3/5/8 之后无限 8**。

### 最大的坑：无限分级

我把"之后一直 8"写成了固定 12 个 8。小文件（几 KB）碰巧全对，1 MB 的纹理立刻炸——长匹配需要第 13 级以后，序列被截断 → 位流错位 → 后续偏移变成 8194 这种不可能的越界值。

**症状**：`CRILAYLA 反向引用越界`，且在小文件上不复现。
**判定方法**：用上游 `bitarray` 实现复刻同一文件，能解就是自己的 bug，不能解就是格式问题。

## 五、文件格式线索

| 扩展名 | magic | 判读 |
|---|---|---|
| `.ftx` | `FTEX` | Vanillaware 纹理：头 + 0x100 字节元数据 + 压缩像素块 |
| `.mbs` | `FMBS` | 位图表（UI 框体/书页/卡片） |
| `.odb` | `ODBT` | 数据表（`A0_0_0.ODB` 里含 `AREA` 相关字段，疑为布局/动画） |
| `.txt` | UTF 表或裸文本 | 台词/档案；Shift-JIS 或 UTF-8 |
| `.awb` / `.acb` | CRI | 音频包与其索引 |

## 六、复现

```bash
.venv/bin/python tools/cpk_extract.py data/dump/vpk/Odin2_OR.CPK --list
.venv/bin/python tools/cpk_extract.py data/dump/vpk/Odin2_OR.CPK --stats
.venv/bin/python tools/cpk_extract.py data/dump/vpk/Odin2_OR.CPK --extract data/dump/cpk/OR
```
