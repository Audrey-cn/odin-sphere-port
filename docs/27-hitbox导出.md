# 27 — MBS 命中盒导出与运行时契约（Gwen / ElfKnight）

> 2026-12-12。工具 `tools/hitbox_bake.py`（只读 `data/dump`、`data/web`，
> 产物落 `data/work/hitbox/`）。本文件记录 s5/s3 的实测语义、与动画帧的
> 对齐方式、校验数字，以及引擎接入建议。**本轮不改 `src/`**；现有固定盒
> 继续作为 fallback。

## 一、结论先行

- `s5`（命中盒引用，8B，0x08 记录）已在全库 1518 个 MBS、90,662 条上复验：
  `s3_id(u16) + b02(u8) + b03(u8) + flags(u32)`。`b03` 全库 90,630/90,662
  为 0（31 条为 2、1 条为 1），本任务两个角色全为 0，按保留字段处理。
- `s3`（碰撞四边形，0x50B）**不是 4 个 f32**：是 **8 个 f32 四角**
  （`p0..p3`，每点 x,y；0x10..0x20 一段此前 `mbs_dump.py` 未取），后接
  4×3 角法线。实测 `p0=-38.5,-190.5`、`p2=25.5,-126.5` 等构成矩形；
  文档 05 的 “4×f32 矩形” 口径需按本文件修正。
- 关键帧 `s6.hit_set/hit_no` 选取 `s5` 的连续区间；`s8` 时间线按
  `frames` 推进该关键帧。一个动画段（s8 记录）内盒表恒定：导出动作
  `s8.in_hit` 全为 0（Gwendlyn 全文件仅 1 条为 1 且不在导出动作内，ElfKnight
  全 0），本契约不需要段内插值。全库确有 9,537 / 6,327 条 `in_hit=1/2`，
  留给后续动作按 s8 插值语义处理。
- 已导出 `data/web/gwen/hitbox.json`（8 动作 / 78 段 / 526 帧 / 78 条
  s5 引用、50 唯一记录）与 `data/web/elfknight/hitbox.json`（4 动作 /
  40 段 / 201 帧 / 69 条 s5 引用、57 唯一记录），逐段与既有烘焙动画的
  `frames/keyRect` 100% 对齐。

## 二、s5 / s3 字段语义（实测 + 推断）

### 2.1 s5

| 偏移 | 字段 | 观测 |
|---:|---|---|
| 0x00 | `s3_id` u16 | 指向 s3 碰撞四边形，0 ≤ id < s3 count |
| 0x02 | `b02` u8 | 碰撞盒挂点/用途索引；Gwen 0–3、ElfKnight 0–2，全库 0–20+ |
| 0x03 | `b03` u8 | 全库 99.97% 为 0；仅少数 RESD 敌人为 2。保留 |
| 0x04 | `flags` u32 | 位掩码，实测位：0x001/2/4/10/20/40/80/200，存在组合值 |

`flags` 全库分布（90,662 条）：2=39,187、32=21,628、1=9,024、16=6,055、
64=3,381、512=3,241、128=2,661、0=1,830，其余为组合。由此按位解释：

| 位 | 标签 | 依据（实测） |
|---:|---|---|
| 0x001 | `sweep` | 仅出现在攻击中段，四边形为大范围扫掠/特效包络（ElfKnight ATTACK_A seg5–6） |
| 0x002 | `body` | 每个姿态都有的实体碰撞盒；`b02=1` 时随武器移动（Gwen 刺击 seg5–7 从 x≈-14 移到 25..56） |
| 0x004 | `shot` | 远程/投射物角色（Onyx）集中出现 |
| 0x010 | `item` | 手部高度 21×13 小盒，出现在 ITEM/EAT/DRINK/THROW |
| 0x020 | `hurt` | 多为 64×64 身体分区（头 -190..-126、胸 -116..-52、腿 -48..15） |
| 0x040/0x080 | 未解 | 全库 3,381 / 2,661 条，本任务两角色未引用 |
| 0x200 | `wave` | 脚底高度的宽扁条带（ATTACK_4_2 的 x -69..119 / y -32..32） |

**角色分类是数据侧推断，不是引擎反汇编结论**：`role` 按
`flags&0x20 → hurt`；`flags&(0x01|0x04|0x200) → hit`；
`flags&0x02 → b02==1 为 hit（武器碰撞），否则 hurt`；其余 `other`。
受击动作（HURT）中 `b02=1` 的武器盒按 hurt 导出，避免运行时误当攻击盒。
该映射在样例动作上与几何一致；引擎侧仍应以自身状态机决定盒子何时生效。

### 2.2 坐标与变换

- 单位：纹理像素；原点=角色脚底 `(0,0)`；`+x` = 作者朝向（默认右）；
  `y` 向下（头顶为负）。Gwen 站姿盒约 x -60..42 / y -188..27。
- 网格与图层同源：动画段把 s7 `move/scale` 作用在整组（`anim-player.js`
  用 `-y` 翻转到 three.js y-up）。命中盒必须使用**同一段**的 `move/scale`，
  否则武器盒与贴图错位。
- 运行时代换（flip=±1，feet=角色脚底世界坐标）：

```
wx = charX + flip * (move[0] + scale[0] * box.x)
wy = feet  -       (move[1] + scale[1] * box.y)     # 数据 y 向下 → 世界 y 向上
```

- s7 的 `rotate`（Gwen 603/695 条非零、ElfKnight 19/31 条非零）当前运行时
  未消费；本契约与动画一致地忽略旋转，仅保留 move/scale。后续接入旋转时
  盒四角需一起旋转（本文件输出保留 `poly` 四角，不只 AABB）。

### 2.3 帧索引对齐

`action = s9 对象的一条 sa 轨道`，轨道内第 i 段 = s8 记录 i：

```
action.frames = Σ segs[i].f
frame f 属于 segs[i] ⇔ segs[i].start ≤ f < segs[i].start + segs[i].f
segs[i].boxes = s5[ key(segs[i]).hit_set .. +hit_no ]
```

导出结构与 `data/web/<char>/<char>.json` 的 `anims[action].segs[]` **同索引、
同 `f`**，脚本逐段校验 `f` 与 `keyRect`（误差 <1e-3），不一致即报错退出。
运行时可直接用 `anim.segIndex` 取盒，无需按进度百分比猜测。

动作 ↔ MBS 对象映射（由烘焙 JSON 的段签名反查，脚本内固化并校验）：

| 角色 | 动作 | MBS 对象 | 段 | 帧 |
|---|---|---|---:|---:|
| gwen | IDLE | STAND_A | 9 | 159 |
| gwen | WALK | WALK | 15 | 68 |
| gwen | ATTACK | ATTACK_1_1 | 12 | 38 |
| gwen | ATTACK2 | ATTACK_2_1 | 10 | 36 |
| gwen | ATTACK3 | ATTACK_3_1 | 11 | 37 |
| gwen | HURT | KNOCKBACK | 8 | 23 |
| gwen | JUMP | JUMP_1 | 5 | 12 |
| gwen | GUARD | GUARD_A | 8 | 153 |
| elfknight | IDLE | IDLE_A | 7 | 79 |
| elfknight | WALK | MOVE_A | 14 | 54 |
| elfknight | ATTACK | ATTACK_A | 11 | 47 |
| elfknight | HURT | KNOCKBACK_A | 8 | 21 |

## 三、契约（`odin-sphere-port/hitbox@1`）

```json
{
  "schema": "odin-sphere-port/hitbox@1",
  "source": "Gwendlyn.mbs",
  "fps": 60,
  "space": { "units": "texture px", "anchor": "feet (0,0)",
             "x": "+x = authored facing",
             "y": "down (+y below feet); runtime y-up uses -y",
             "transform": "同一动画段的 s7 move/scale；镜像时 x 取反；段内恒定" },
  "flagsLegend": { "0x1": "sweep", "0x2": "body", "0x20": "hurt", "…": "…" },
  "actions": {
    "ATTACK": {
      "object": "ATTACK_1_1", "frames": 38, "timeSum": 36,
      "segs": [
        { "i": 0, "f": 1, "start": 0, "key": 3,
          "boxes": [
            { "role": "hit",  "tags": ["body"], "flags": 2,
              "b02": 1, "b03": 0, "hit": 2, "s3": 2,
              "poly": [[-13.979,-155.915],[-5.479,-9.431],
                       [22.814,-43.931],[10.814,-155.915]],
              "aabb": [-13.979,-155.915,22.814,-9.431] },
            { "role": "hurt", "tags": ["hurt"], "flags": 32,
              "b02": 2, "b03": 0, "hit": 3, "s3": 3, "…": "…" }
          ] }
      ]
    }
  }
}
```

- `hit` / `s3` 是原始 s5 / s3 记录索引，用于回溯到 `mbs_dump.py --json`。
- `aabb` 为数据空间轴对齐包围盒；`poly` 是四角原值（变形四边形必需）。
- `role` 只有 `hit|hurt|other`；`tags` 保留 flags 位解释。`b02/b03/flags`
  原样保留，避免契约把未定语义固化。
- `timeSum` 是 sa 轨道的 `time_sum`；与 `frames` 不一致是 MBS 已知现象
  （尾段/跳转少算），运行时以 `frames`（Σf）为准。

## 四、验证数字

### 4.1 对账

| 项 | Gwendlyn | ElfKnight |
|---|---:|---:|
| s5 hit 记录（文件全量） | 525 | 248 |
| s3 碰撞四边形 | 251 | 142 |
| s6 关键帧 | 887 | 206 |
| 被导出动作引用（含重复） | 78 次 / 50 唯一 | 69 次 / 57 唯一 |
| 被全部命名对象引用 | 375 | 248 |
| 从未被任何 s6 引用 | 150 | 0 |
| 所有 `hit_set+hit_no` 越界 | 0 | 0 |
| 所有 s3_id 越界 | 0 | 0 |

Gwendlyn 的 150 条未引用记录（b02=2 flags=32 55 条、b02=1 flags=1 39 条等）
是文件内未被任何轨道挂载的残留/编辑用盒；不影响导出。ElfKnight 的 248
条全部有引用。

### 4.2 每动作盒数（引用次数 / hit / hurt / other）

| 角色·动作 | 盒 | hit | hurt | other | AABB（数据空间） |
|---|---:|---:|---:|---:|---|
| gwen IDLE | 18 | 9 | 9 | 0 | -38.5,-190.5 .. 25.5,-9.4 |
| gwen WALK | 2 | 1 | 1 | 0 | 同 IDLE |
| gwen ATTACK | 13 | 12 | 1 | 0 | -38.5,-190.5 .. 56.3,-9.4 |
| gwen ATTACK2 | 10 | 10 | 0 | 0 | -25.0,-179.9 .. 95.6,-29.0 |
| gwen ATTACK3 | 11 | 11 | 0 | 0 | -11.5,-179.2 .. 73.7,-29.9 |
| gwen HURT | 10 | 0 | 10 | 0 | -115.5,-190.5 .. 25.5,-9.4 |
| gwen JUMP | 6 | 5 | 1 | 0 | -38.5,-190.5 .. 34.2,-3.7 |
| gwen GUARD | 8 | 8 | 0 | 0 | -15.5,-152.4 .. 46.3,-24.8 |
| elfknight IDLE | 14 | 7 | 7 | 0 | -13.0,-154.7 .. 95.7,-18.0 |
| elfknight WALK | 28 | 14 | 14 | 0 | -30.5,-193.6 .. 107.3,-2.5 |
| elfknight ATTACK | 15 | 13 | 2 | 0 | -36.8,-180.8 .. 209.9,6.0 |
| elfknight HURT | 12 | 0 | 10 | 2 | -53.0,-181.8 .. 95.7,-17.3 |

注意：IDLE/GUARD 等非攻击动作也有 `b02=1 flags=2` 的武器碰撞盒，它是几何
碰撞体而非“当前生效的攻击窗”；何时参与判定由引擎状态机决定（见 §五）。

### 4.3 样例（完整见 `data/work/hitbox/<char>-samples.txt`）

Gwen ATTACK（38 帧）的武器盒从起手 x≈-14 移到刺出 x 25.5..56.3
（seg5–7，共 13 帧），再回收到 x -25..17（seg11）。这一前移在旧的
“进度 0.3–0.72 固定盒”里完全丢失。

Gwen GUARD（153 帧）全程同一防守盒 x -15.5..46.3 / y -152..-24.8。

ElfKnight ATTACK 在 seg5–6 追加 `sweep` 大盒（x 93..210 / -36.8..210），
与挥剑特效同步；`hurt` 盒只在首尾姿态出现。

## 五、引擎接入建议（保留固定盒 fallback）

1. 加载角色时并行取 `<char>/hitbox.json`；缺失或动作无条目 → 原
   `attackHitbox()` / `attackBox()` 不变。**先不做判定替换**，等视觉对拍。
2. 用 `anim.segIndex`（AnimPlayer 已维护）取当前段盒；删除/停用
   `p >= 0.3 && p <= 0.72` 的进度启发式。每段每盒只判定一次，沿用
   `hitDone` 的“一段一次”语义即可（同段盒恒等）。
3. 盒 → 世界 AABB：按 §2.2 公式把四角变换后取 min/max；AABB 足够用于
   当前轴对齐的 `takeHit`/`targets.hitCheck`，`poly` 留给后续精确 SAT。
4. 攻击侧只取 `role=="hit"`，受击侧取 `role=="hurt"`（+ 现有 `hitbox()`
   fallback）。`role=="other"`（item/shot 等）不参与近战。
5. 段内盒恒定；若以后遇到 `in_hit != 0` 的文件，按 s8 的 0/1/2 插值语义
   在相邻 key 盒之间插值（当前 1518 文件仅 1 条，不在本任务范围）。

## 六、未做 / 风险

- 2026-12-12 运行时已接入（主控）：`src/js/hitbox.js` 按同一动画段的 `move/scale`
  变换；攻击侧取 `role=hit`，受击侧并集 `hurt` 分区 + `b02=1` body 盒（否则
  只有头部分区、攻击打不到躯干）；敌人脚底线用 `GROUND_Y`。accept 50/50，
  含“hitbox 数据接入”一项。同一映射已扩到 docs/28 的 14 个角色（共 16 个
  `hitbox.json`，`hitbox_check.mjs` 1,227 盒 bad=0）。以下原始边界仍成立。
- 未改 `web_bake.py`、`manifest.json`；未做运行时目视对拍。
- `role` 与 flags 位语义是数据推断，未经 eboot 反汇编确认；`0x40/0x80`
  含义未知。若后续反汇编推翻映射，只需改 `hitbox_bake.py` 的
  `role_of/tags_of` 并重跑，契约结构不变。
- 忽略 s7 `rotate`（与现有动画播放器一致）；盒四角已保留，接入旋转时无需
  重新导出。
- Gwendlyn 150 条未被引用记录未导出；如需“全库 s5 清单”，可用
  `mbs_dump.py --json` 直接取。
- 数据目录不入库；`hitbox.json` 与 `data/work/hitbox/*` 均为 `data/` 产物，
  本任务提交只含 `tools/hitbox_bake.py` 与本文件。
