# 12 — OSB 表后 payload 解析：道具 / 灯光 / 传送点

> 状态：P0-1 补完（表后 payload 解析）。结论均来自 590 个 RE Stage `.osb` 的全库实测。
> 工具：`tools/osb_payload.py`；产物：`data/work/osb_payload/<scene>.json`（不入库）。
> 前置：`docs/08-osb关卡拼装.md`（引用表解析 + scene@1 拼装）。

## 一、结论

1. `.osb` 表后 payload 不是自由格式的字节块，而是**连续铺满到文件末尾的定长节点序列**。
   590/590 个文件按节点步长严格对齐，无剩余字节、无越界。

2. 节点结构固定：

   ```
   u32 kind              节点类型（实测 2..16）
   u32 size              body 字节数
   body[size]
   8 bytes               固定尾字段（计入步进，不是下一个节点头）
   ```

   节点步长 = `16 + size`，首节点从 `0x10+table_size` 开始。

3. 具名记录的**名字槽固定在 body+0x08 的 16 字节**（NUL 结尾）；
   **坐标字段固定在 body+0x1a 起**，按 kind 解释。全库 163,743 个节点中
   有 3,095 个具名记录（153 个不同名字），其中 1,819 个带坐标。

4. `kind 11` 是传送点（PORTAL*），坐标是**一条门线** `(x1,y1)-(x2,y2)`；
   `kind 9` 是道具（DOOR/CHAIR/PHONO…），坐标是 `(scaleX, scaleY, x, y)`；
   `kind 8` 是地面/碰撞折线，15495 条线段首尾相接，构成整关的可行走地面。

5. 坐标属于**舞台全局空间（stage space）**，不是 `scene.json` 里各 mbs
   局部包围盒的并集。全库 92.2% 的 PORTAL 有一个端点精确落在同 x 的
   `kind 8` 地面上（差值 ≤0.01），说明传送点/地面/道具在同一坐标系且语义正确。

6. payload **没有**各 mbs rig 的放置变换。名字中没有 mbs/ftx 引用，
   节点里也没有可对应到引用表 23 个条目的索引。因此：
   - PORTAL 可作为**舞台空间出生点/门**；
   - 道具可作为**舞台空间物件**；
   - 但不能直接写进当前 `scene@1` 的 `spawns[]/props[]`，因为缺少
     stage ↔ scene（各 rig 局部坐标）的映射。

## 二、节点布局

### 2.1 通用

| body 偏移 | 内容 | 说明 |
|---|---|---|
| +0x00 | 8 字节 | kind 6/7/8/9/10/11 实测为 0；kind 6/7 有 subtype |
| +0x08 | char[16] | 名字，NUL 结尾；1..15 字符，无 NUL 视为无名 |
| +0x18 | 2 字节 | 坐标前的对齐/保留（实测 0） |
| +0x1a | float[] | 坐标字段，按 kind 解释 |
| 其余 | — | 尾字段（u16 id、颜色、`0xff` 填充等），语义见 §6 |

名字槽是固定的 16 字节，较短名字用 0 补齐；长于 16 字节的名字未观测到。

### 2.2 各 kind

| kind | 数量 | 含义 | 具名数 | 坐标（body+0x1a 起） | 置信度 |
|---|---|---|---|---|---|
| 2 | 590 | 文件头（每文件恰好 1 个） | 0 | 无（尾部是本文件矩形） | — |
| 5 | 590 | 舞台头（每文件恰好 1 个） | 0 | `x1,y1,x2,y2` 舞台矩形 | 中 |
| 6 | 9883 | 环境/光照对象（EN01、TAIYOU、KAGE…） | 320 | 3 个标量，**无坐标对** | 低 |
| 7 | 14670 | 特效/氛围（FOG、ISEKI、LIGHT、CHIRI…） | 956 | **无坐标**，仅 subtype | — |
| 8 | 15495 | 地面/碰撞折线 | 21 | `x1,y1,x2,y2` 线段 | 高 |
| 9 | 114153 | 场景道具（DOOR、CHAIR、PHONO、MONE…） | 170 | `scaleX, scaleY, x, y` | 高 |
| 10 | 6195 | 事件/层锚点（STORKEVENT、LAYER_1_TO_2） | 16 | 点列，步长 20（每点 x,y） | 中 |
| 11 | 1601 | 传送点（PORTAL*、FLATPORTAL*） | 1601 | `x1,y1,x2,y2` 门线 | 高 |
| 12–16 | 566 | 容器/引用/复合节点 | 11（均 kind15） | kind15 同 kind9；其余无 | 中/低 |

`kind 5` 的舞台矩形只对部分文件覆盖全部物件：590 个文件中有 163 个
PORTAL 落在矩形外（多为隔层/远端子关卡），故置信度标“中”。

### 2.3 名字与坐标示例（Area30）

```
kind 9  CHAIR      body+0x1a = 1.0, 1.0, 530.0, 160.0
kind 9  PHONO      body+0x1a = 1.0, 1.0, 711.8169, -23.6363
kind 11 PORTAL00   body+0x1a = 76.2078, 145.1260, 0.01, 160.0
```

`CHAIR` 的 `(530,160)` 正落在同文件 kind8 地面线段
`(0,160)-(836.33,160)` 上；`PORTAL00` 的 `(0.01,160)` 端点也落在该地面上。

## 三、590 文件覆盖

工具输出（全库）：

```
files: 590   payload bytes: 14789087
status: ok=589  ok_no_named=1
failed: 0
named records: 3095   with coordinates: 1819
named by kind: kind6=320  kind7=956  kind8=21  kind9=170  kind10=16  kind11=1601  kind15=11
floor segments: 15495
```

- `ok=589`：解析成功且至少 1 个具名记录。
- `ok_no_named=1`：`Endelphia/Area01_b_00_R.osb`，payload 13988 字节 / 154 节点
  （kind9=114 但全部无名、kind8=18），结构正常，归入“可解释的无名变体”，不是失败。
- 失败 0。

全库节点类型分布：

```
kind 2=590   5=590    6=9883   7=14670  8=15495
     9=114153 10=6195  11=1601  12=188   13=47
     14=292   15=36    16=3     合计 163743
```

## 四、抽样坐标核对

场景 bounds 来自 `data/web/scenes/<scene>/scene.json`；
Area30 无现成 scene，用 `tools/osb_assemble.py` 重新拼到
`data/work/osb_check/Area30/` 做对照（未改 `data/web/`）。

| 场景 | stage 矩形 | scene.json bounds | 具名记录 | 落在 scene bounds | 说明 |
|---|---|---|---|---|---|
| Area01_01 | x 8099..17000, y -694..224 | x -759..798, y -700..493 | 2 PORTAL + 1 LIGHT | **0/2 坐标记录** | 两个门线 x=16521/8681，均远在 bounds 外；但都精确落在地面线 |
| Area03_03 | x -1435..12689.8, y -1000..224 | x -562..1380, y -1747..352 | 6 DOOR + 7 PORTAL + 3 特效 | **3/13 坐标记录**（DOOR_A04/05、PORTAL00） | 其余门/传送点 x=3205…12690，超出 scene bounds；7/7 门线落在地面 |
| Area30 | x 0..835.3, y -258.3..244.7 | x -532.4..532.4, y -306.6..301.4 | CHAIR + PHONO + PORTAL00 | **2/3** | CHAIR/PORTAL 在内且 PORTAL 落地面；PHONO x=711.8 超出 scene x 上限 532.4，但在 stage 矩形内 |

三个场景的关键事实：

- 所有被核对的 PORTAL 门线端点，与同 x 的 kind8 地面线差值均为 0.000；
- `Area03_03` 的地面折线从 -1436 连续铺到 12690.8，与 stage 矩形一致，
  而 scene.json 的 x 只到 1380——payload 描述的是比“各 rig 局部并集”更宽的整关；
- `Area30` 的 mbs 并集与 stage 空间几乎重合，说明**部分单房间关卡**里
  两套坐标恰好一致，但这不是全库成立的关系。

全库 PORTAL 与地面贴合统计（1601 条）：

| 判定 | 数量 | 占比 |
|---|---|---|
| 端点距地面 ≤0.01 | 1476 | 92.2% |
| ≤1.0 | 2 | 0.1% |
| >1.0 | 54 | 3.4% |
| 同 x 没有地面线段 | 69 | 4.3% |

另有 28 条零长度 PORTAL（`a == b`，点触发）。不贴地的 123 条多位于
无地面/隔层子关卡，未逐条人工判定。

## 五、与引用表的关系

- payload 的具名记录里**没有** `.mbs` / `.ftx` 字符串（全库 payload 扫描
  0 命中），也没有能指向引用表 `idx 0..22` 的字段；`kind 14` 容器里的
  u32（实测有 0x41、0x42）疑为内部 id，未证明等于引用表索引。
- 因此 payload **不提供**每个 rig 的整关位移；docs/08 的“无空间布局”
  结论不变。
- 但 payload 补上了另一层信息：整关的**舞台空间地板折线、门线、道具坐标**。
  它与各 mbs rig 的局部坐标之间缺少一份 placement 表（可能在别的格式里，
  本阶段未找到）。

## 六、字段表与 scene@1 扩展草案

### 6.1 可直接使用的字段

| 字段 | 来源 | 类型 | 置信度 | 引擎用途 |
|---|---|---|---|---|
| `name` | body+0x08 | string | 高 | 物件/门 id |
| `portal.line` | kind11 body+0x1a..0x29 | 2×vec2 | 高 | 传送触发线；出生点取站立端点 |
| `prop.transform` | kind9 body+0x1a..0x29 | vec2 scale + vec2 pos | 高 | 道具摆放 |
| `floor.segment` | kind8 body+0x1a..0x29 | 2×vec2 | 高 | 可行走地面/碰撞折线 |
| `stage.rect` | kind5 body+0x1a..0x29 | vec4 | 中 | 整关包围（不保证覆盖全部子层） |
| `event.points` | kind10 body+0x1a + 20·i | vec2[] | 中 | 事件锚点，语义未定 |
| `raw_offset` | 节点绝对偏移 | int | 高 | 追溯原文件 |

不建议直接使用：kind6 的三个标量、kind7 的 subtype、kind9 尾部
u16/颜色字段、kind10 每点后的 12 字节填充、kind14 容器 id。

### 6.2 扩展草案（不修改现有 scene.json）

**推荐：旁挂 sidecar，不把 stage 坐标混进 scene@1。**

`data/work/osb_payload/<scene>.json`（本阶段产物；未来若随 Web 资产发布，再决定落点）：

```json
{
  "schema": "osb-payload@1",
  "id": "Area03_03",
  "source": {"osb": "Nebulapolis/Area03_03.osb", "payload_offset": 405},
  "coordinate_space": "stage",
  "stage": {
    "rect": {"x1": -1435, "y1": -1000, "x2": 12689.8, "y2": 224},
    "floor": [
      {"a": [-1436, -96], "b": [-928, -96]},
      {"a": [-928, -96], "b": [-736, -64]}
    ]
  },
  "spawns": [
    {
      "id": "PORTAL00",
      "kind": "portal",
      "line": [[882.57, -53.43], [882.57, 32.0]],
      "foot": [882.57, 32.0],
      "raw_offset": 17746,
      "confidence": "high"
    }
  ],
  "props": [
    {
      "name": "DOOR_A04",
      "scale": [1.0, 1.0],
      "pos": [882.48, -28.61],
      "raw_offset": 12627,
      "confidence": "high"
    }
  ]
}
```

**若要并入 scene@1**，必须新增显式的坐标空间与变换，且变换未知前应留空：

```json
{
  "schema": "scene@2",
  "stage": { "rect": {...}, "floor": [...], "coordinate_space": "stage" },
  "stage_to_scene": null,
  "spawns": [{ "id": "PORTAL00", "space": "stage", "line": [...], "foot": [...] }],
  "props":  [{ "name": "DOOR_A04", "space": "stage", "pos": [...], "scale": [...] }]
}
```

`stage_to_scene: null` 是刻意的：在拿到 per-rig placement 之前，引擎不应
把 stage 坐标当作 scene 坐标渲染；否则错误的平移比“不画”更糟。

## 七、置信度与限制

1. **高**：节点框架、名字槽、kind8/9/11 坐标字段、PORTAL 门线语义
   （92.2% 端点精确落在地面）。
2. **中**：kind5 舞台矩形（有 163 个 PORTAL 在矩形外）；kind10 点列语义；
   kind15 容器坐标（样本少）。
3. **低/未知**：kind6 三标量的含义；kind7 subtype；所有节点尾部字段；
   kind14 容器 id 与引用表的关系。
4. **坐标空间未闭环**：payload 是 stage 空间，scene.json 是各 rig 局部
   并集；没有证明两者之间的平移/缩放。`Area30` 恰好接近，`Area01_01`
   相差约一个数量级，不能推广。
5. **未覆盖**：只解析 `Odin2_RE/Stage` 下 590 个 `.osb`；其他容器/变体未比对。
   `kind 14/15` 容器内还嵌有子对象名引用（如 `PORTAL01`、`DOOR_A00`），
   它们指向已导出的顶层记录，本阶段未解引用、也未当作独立记录导出。
6. **未实现**：未把 payload 接入 `src/` 运行时；本阶段只做数据侧。

## 八、可复现命令

```bash
# 单文件
python3 -I tools/osb_payload.py data/dump/cpk/Odin2_RE/Stage/Endelphia/Area01_01.osb -o data/work/osb_payload

# 全库（590/590）
python3 -I tools/osb_payload.py $(find data/dump/cpk/Odin2_RE/Stage -name "*.osb" | sort) -o data/work/osb_payload

# 对照 Area30 的 scene bounds（产物落在 data/work，不改 data/web）
python3 -I tools/osb_assemble.py data/dump/cpk/Odin2_RE/Stage/Alice/Area30.osb -o data/work/osb_check
```

输出 JSON 结构见 `tools/osb_payload.py` 文件头；每个场景一份
`data/work/osb_payload/<scene>.json`（不入库）。
