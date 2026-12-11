# 08 — OSB 关卡布局：资源引用表取证与整关拼装

> 状态：P0-1 完成（引用表解析 + 多 rig 合并）。结论均来自实测，
> 复现命令在文末。工具：`tools/osb_probe.py`、`tools/osb_assemble.py`。

## 一、头部取证

`.osb` 文件头为 `"OSB\0"`，随后是固定 12 字节，再跟一张资源引用表：

| 偏移 | 类型 | 含义 | 实测值/说明 |
|---|---|---|---|
| 0x00 | char[4] | magic | `"OSB\0"` |
| 0x04 | u32 | 版本/常量 | 590/590 个文件均为 `4` |
| 0x08 | u32 | 保留 | 全为 `0` |
| 0x0C | u32 | 保留 | 全为 `0` |
| 0x10 | u32 | 引用条目数 `count` | Area01_01=23；全库 3..25，中位 9 |
| 0x14 | u32 | 表总长 `size` | 表区间 `[0x10, 0x10+size)` |
| 0x18 | u32[count] | 字符串偏移，**相对 0x10** | 严格升序 |
| 0x10+8+4*count | char[] | 字符串本体，NUL 结尾 | 仅 `.mbs` / `.ftx` |
| 0x10+size | bytes | 关卡道具/灯光记录 | 与引用条目**无显式索引对应**（见第四节） |

**偏移基址 = 0x10**（不是文件头 0、也不是 0x18）。首个字符串的绝对位置
= `0x10 + offset[0]`；对 Area01_01，`0x10+0x64=0x74` 正是
`Radar/Area01_01.ftx` 的首字节。

全库不变量（590 个 RE `.osb` 全部成立，`tools/osb_probe.py` 的解析口径）：

- 偏移严格升序（590/590），无重复字符串（590/590）。
- `size == 8 + 4*count + Σ(len(string)+1)`（590/590）——说明表内没有
  额外字段，字符串紧接偏移数组。
- 字符串扩展名只有 `.mbs`（2350 条）与 `.ftx`（2940 条）。
- 条目本身**没有**位置、缩放、旋转、分组或父级字段；表就是
  “路径 + 原始书写顺序”。

Area01_01 的 23 条引用（`osb_probe.py` 实测）：

```
idx 0   ftx  Radar/Area01_01.ftx      <- 小地图，非场景层
idx 1   mbs  Area/RE_area01_a00.mbs
idx 2   ftx  Area/area01_a00.ftx
idx 3   mbs  Area/RE_area01_a01.mbs
...
idx 21  mbs  Area/RE_area01_a07.mbs
idx 22  ftx  Area/area01_a07.ftx
```

11 个 `.mbs` 成对带同名 `.ftx`；`Radar/*.ftx` 是雷达/小地图贴图，不参与
场景拼装。`Area03_03` 为 7 个 mbs（15 条引用），`Area04_12_R` 为 3 个
mbs（7 条引用），结构一致。

## 二、引用顺序与层序

- 偏移严格升序，因此“条目索引顺序”是文件里唯一可用的顺序信息。
- 拆分 23 条 = 1 个 Radar ftx + 11 组 `(mbs, ftx)`；mbs 的先后即
  `a00, a01, a05, a06, a04, a02, a0b, a03, 10, a0a, a07`。
- docs/07 的假设“引用顺序很可能就是层序”在本阶段按“rig 块序”落地：
  各 rig 的层整体按 mbs 条目顺序拼接。由于没有空间偏移，无法判断
  不同 rig 的层之间是否还应交错；不做排序臆测。

## 三、mbs / ftx 的实际落点

OSB 里的路径不能直接当文件系统路径用：

- 引用名 `Area/RE_area01_a00.mbs` 在 dump 中对应
  `Odin2_ORSD/area01_a00.mbs`（去 `RE_` 前缀 + 小写），
  同时在 `Odin2_RE/Area/RESD_area01_a00.mbs` 有一份变体。
- 部分 mbs 只存在于 `Odin2_RE/Area/RESD_*.mbs`（如 `area01_10`、
  `Area51`），其 ftx 可能只存在于 `Odin2_ORSD/`（如 `area01_10.ftx`）。

`osb_assemble.py` 的配对规则：

1. 文件名规范化：小写、去掉 `RE_` / `RESD_` 前缀；
2. mbs 优先取 `Odin2_ORSD/`，否则 `Odin2_RE/Area/`；
3. 同名 ftx 按同一规范化名在 `data/dump` 内全量搜索；
4. 在临时目录里以规范化名建立 mbs+ftx 配对，再交给
   `scene_extract.export_scene` 解析（后者假定同名 ftx 与 mbs 相邻）。

覆盖验证：590 个 OSB 共 204 个唯一 mbs 引用，**204/204** 能配到 mbs
与 ftx；2350 条 mbs 引用按文件去重后无缺失。

## 四、表后 payload（已解析，见 docs/12）

表结束后仍有大块数据（Area01_01 为 48296 字节，Area03_03 为 35925
字节）。`docs/12-osb-payload解析.md` 已将 590/590 个 RE `.osb` 的 payload
解析为定长节点序列：`kind 11` 传送点门线、`kind 9` 道具坐标、
`kind 8` 地面/碰撞折线（15495 条）。这些坐标属于**舞台全局空间**，
与引用表的 23 个条目仍没有显式索引对应；payload 里也没有各 mbs rig
的放置变换。因此本阶段仍不解析出整块位移，也不引入 `chunks[]`；
舞台坐标以 sidecar（`data/work/osb_payload/*.json`）保留，待拿到
stage ↔ rig 变换后再接入场景契约。

## 五、拼装规则

`tools/osb_assemble.py`：

1. 用 `osb_probe.parse_table` 读引用表，筛出 `.mbs` 条目，保持索引顺序；
2. 对每个 mbs：配对 mbs/ftx → 复用 `scene_extract`（FTX 解码、空槽
   去重、视差估计、BG/FG 判定）；
3. 层拼接：`<rig_stem>_<原层名>`，按 OSB 顺序追加，保留 `parallax`、
   `animated`、quad 的 `dst/uv/blend/color`；
4. 纹理：每 rig 的局部 `tex` 索引重映射到合并后的 `textures[]`，
   PNG 以 `texNNN.png` 拷入输出目录；不可用槽合并为单个 `null` 槽
   （运行时遇 null 跳过该 quad）；
5. bounds：各 rig 包围盒的并集（`x1/y_top/x2/y_bottom`），不引入平移；
6. 写出 `data/web/scenes/<osb 文件名小写>/scene.json`（目录小写，`scene.json.id`
   保留 `Area01_01` 原始大小写），并调用
   `scene_extract.check_scene` 做 PNG/尺寸/bounds/quad 面积/纹理索引自检。

## 六、实测输出

### Area01_01（11 rig）

```
refs mbs 11, rigs merged 11, skipped 0
  [ 1] area01_a00.mbs  layers= 4      [13] area01_a0b.mbs  layers= 1
  [ 3] area01_a01.mbs  layers=11      [15] area01_a03.mbs  layers= 2
  [ 5] area01_a05.mbs  layers= 5      [17] area01_10.mbs   layers= 4
  [ 7] area01_a06.mbs  layers= 4      [19] area01_a0a.mbs  layers= 4
  [ 9] area01_a04.mbs  layers= 4      [21] area01_a07.mbs  layers= 5
  [11] area01_a02.mbs  layers=15
total layers=59 quads=240 textures=12
bounds: x -759.0 .. 798.0   y -700.1 .. 493.0   (1557.0x1193.1)
```

产物：`data/web/scenes/area01_01/scene.json` + `tex000.png`…`tex011.png`，
`scene_extract.check_scene` 自检通过。

### Area03_03（7 rig，验证通用性）

```
refs mbs 7, rigs merged 7, skipped 0
total layers=59 quads=497 textures=9
bounds: x -562.2 .. 1379.9   y -1746.9 .. 351.6   (1942.1x2098.5)
```

## 七、可复现命令

```bash
python3 -I tools/osb_probe.py data/dump/cpk/Odin2_RE/Stage/Endelphia/Area01_01.osb
python3 -I tools/osb_assemble.py data/dump/cpk/Odin2_RE/Stage/Endelphia/Area01_01.osb -o data/web/scenes
python3 -I tools/osb_assemble.py data/dump/cpk/Odin2_RE/Stage/Nebulapolis/Area03_03.osb -o data/web/scenes
python3 -I tools/scene_extract.py report data/dump/cpk/Odin2_ORSD/area01_01.mbs   # 回归
```

## 八、限制与不确定性

1. **无空间布局。** OSB 引用表不含每条 rig 的位置/缩放；拼装结果是
   各 rig 在各自坐标系下按顺序叠加，bounds 为并集。整关的宏观拼接
   （哪块接在哪块右边）尚缺证据，不要据此判断“关卡世界坐标”。
2. **层间交错未知。** 按 rig 块序拼接；同一 rig 内部沿用
   `scene_extract` 的视差排序。若实际渲染需要跨 rig 按 parallax
   重排，会改变画面遮挡关系，需等 payload/引擎证据。
3. **payload 未解析。** 道具/灯光记录（PORTAL/LIGHT/CHAIR…）与
   mbs 引用无显式对应；是否存在按 rig 的变换块，尚未证实。
4. **版本歧义。** 同一 mbs 可能同时存在于 `Odin2_ORSD` 与
   `Odin2_RE/Area/RESD_*`，字节不同（例：area01_a00 为 60992 vs
   60592 字节）。当前优先 ORSD，与既有烘焙一致；两者内容差异未核对。
5. **只覆盖 RE 的 Stage `.osb`**（590 个）。其他容器里的同类文件与
   `_R` 变体未逐一比对；`Radar/*.ftx` 明确排除在场景层之外。
6. **运行时已验证（2026-12-11）**：`?scene=area01_01` / `?scene=area03_03` 均在
   `src/` 浏览器运行时加载成功（各 59 层，`__sceneLoaded=Area01_01:59`），
   截图确认层拼接可见；宏观世界坐标仍受限第 1 条。
