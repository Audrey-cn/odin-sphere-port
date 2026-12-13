# 24 — Vita3K 运行时 trace（进行中）

> 目标：用 Vita3K 实机运行抓 stage→scene/per-rig placement 真值（docs/19 的判定 c）。
> 状态：**环境打通、内存可取**；加载中的关卡尚未识别，placement 字段未定位。

## 1. 环境

- 宿主：macOS arm64；Vita3K 持续构建（`~/Applications/Vita3K.app`）。
- **固件**：官方 3.74 PUP（133,834,240 B）经 `--firmware` 安装到
  `~/Library/Application Support/Vita3K/Vita3K/fs/`（os0/vs0 等齐全）。
  没有固件时游戏停在首个 `module_start`，CPU ≈1%，窗口 0×0。
- 游戏：`fs/ux0/app/PCSG00524`（1.4 GB，VPK 解压）。
- 启动：`Vita3K --frontend sdl -r PCSG00524 -l 1`（SDL 前端，无 GUI）。

## 2. 输入

- 键盘映射来自 Vita3K `config/config.h` 默认值：**Cross = X，Start = Enter，
  Circle = C，方向 = 方向键**（`keyboard-button-*`）。
- 输入只在窗口**真正 frontmost** 时生效：`press_key(delivery_mode=foreground)`
  会"前移-发键-立刻还原"，SDL 轮询常错过；可靠做法是
  `bring_to_front` 保持前台，再发 `delivery_mode=background` 键。

## 3. gdbstub（Vita3K 内建，端口 2159）

源码 `vita3k/gdbstub/src/gdb.cpp`（2026-12 master）实测要点：

| 事实 | 说明 |
|---|---|
| 单连接 | 断开即 `server_close`，监听 socket 关闭，**必须重启模拟器**才能再连 |
| 世界挂起 | 未 attach 时游戏停在首个 module_start；attach 后须发 `vCont;c` 才跑 |
| 继续/单步 | `c`/`s` 是空操作；用 `vCont;c`、`vCont;s:<tid>` |
| 线程选择 | `Hg<tid>`（**不能有空格**，否则 stub 静默忽略），`g`/`p` 才可用 |
| 寄存器 | `g` 返回**大端** hex；core 序 r0..r12,sp,lr,pc,cpsr |
| 断点 | `Z0,addr,kind`；kind 2/3 = Thumb 16/32 位，4 = ARM |
| 断点写入 | 实测 `Z0` 把首半字改成 `00 be`（Thumb BKPT），读回验证 |
| 阻塞语义 | `vCont;c` 内 stub 等待断点命中，**期间不处理任何其它包**；读内存只能在暂停时做 |
| 模块地址 | firmware/子模块基址**每次启动随机化**；eboot 固定 `0x81000000` |

`tools/vita3k_trace.py` 是该协议的客户端（probe/threads/mem/bp/trace/selftest）。

**负结论**：在标题/菜单/序章里对己方候选函数下断点均未命中；`SceLibc`
module_start 探针因基址随机化而失效。断点机制本身已由 BKPT 写入确认，
但尚未拿到一次真实命中（`vCont;c` 会一直阻塞）。

## 4. guest 内存映射与全量 dump

- guest 地址 → 宿主地址：**host = guest + 0x7000000000**
  （用 eboot 代码签名 `70472de9f0499bb0…` 在 host `0x7081000000`
  ↔ guest `0x81000000` 验证；字符串 `Odin2_RE.CPK`、`Os2SceneMan`
  两处独立确认）。
- guest RAM 视窗 `0x80000000–0xA0000000`（512 MB），经 lldb
  `SBProcess.ReadMemory` 分 1 MB 取回，尾部有未提交空洞（0x9F900000 起）。
- 一次 dump 落 `/tmp/guest.bin`（**不入库**，含游戏内存）。
- 该方法可在游戏任意时刻 attach 读取，不受 gdbstub 单连接/阻塞限制；
  attach 期间游戏暂停，detach 后继续。

## 5. 运行中的对象图（城堡过场加载时）

| 对象 | 地址 | 证据 |
|---|---|---|
| Os2VM task | `0x85540240` | "TASK" 字面量 + ro 指针 `0x816c6ee4`→"Os2VM" |
| Os2StageManTask | `0x85541200` | name 指针→`0x81667a98` "Os2StageManTask" |
| Os2EnemyTreeTask | `0x85541270` | name 指针→`0x81658b18` "Os2EnemyTreeTask" |
| Os2ObjMan | `0x855412e0` | name 指针→`0x81659d60` "Os2ObjMan" |
| Os2SceneMan | `0x85540340` | vptr `0x817e8688`；name 指针→"Os2SceneMan"；+0x164 起 "MSGSHEET" |
| Os2StageMan | `0x8211eb40` | vptr `0x817e8d58`；name 指针→"Os2StageMan" |
| FMBS 消息表对象 | `0x8821d1f0` | 头部 `46 4d 53 42` "FMSB"，+0x14=0x36 项 |

`0x85540240` 是 Os2VM task（vptr `0x817e8ec8`、+4 "TASK"、+8 name→"Os2VM"），
不是独立的 SceneMan 任务；原表曾重复列出，已删。

rodata 字符串池（`0x816c6ee4`）给出类名：`Os2VM`、`OsmItem_Chara`、
`OsmItem_StageChara`、`OsmItem_MapStage`。

**未识别**：当前加载的是哪个 `Area*`。`Area40.osb`、`Area06_a_*` 等
字符串只是 rodata/CPK 索引表，未找到指向它们的活对象。

### 5.1 地址映射修正（重要）

实测 eboot.bin：

```
file 0x0E0:  01000000 e0000000 ...   (SELF 段表：offset 字段 0xE0，相对 ELF base)
file 0x10E0: 70472de9 f0499bb0 ...   (seg1 代码，= guest 0x81000000)
```

SELF 的 seg1 是 **file 0x10E0 → guest 0x81000000**，故
`seg1: guest = 0x81000000 + (file − 0x10E0)`。docs/23 §1–§4 的旧字符串地址
（如 `Os2SceneMan` 0x81665440）按影子 ELF（phdr 0xE0）算，比运行地址高
0x1000；docs/23 §9 已修正（0x81664440）。`Odin2_RE.CPK` 旧算 0x81659A64，
运行时实测 0x81658A64，同样差 0x1000。

**对 `data/work/placement/eboot_rebuilt.elf` 做 readelf/llvm-objdump 得到的
vaddr 就是运行地址，不要再减 0x1000**：其 phdr0 是 file 0x1000 → 0x81000000，
而 file 0x1000 对应 eboot.bin 的 0x10E0（实测 CPK 字符串 vaddr 0x81658A64 =
运行时）。只有引用 docs/23 旧表（§1–§4）时才需要减 0x1000；§9 的表直接用。


### 5.2 负结果：序章过场不载入 MAPSTAGE 数据

在城堡过场（`PRESS ANY BUTTON` 提示处）取 512 MB dump 后：

- 全部 590 个 `data/work/osb_payload/*.json` 的 payload 原始字节
  （`payload.start + 0x40` 起 32 字节）在 dump 中 **590/590 无命中**
  （`mmap.find` 逐条扫描，非抽样）。
- 抽样的 12 个 MAPSTAGE 矩形 `(x1,y1)` 对在 dump 中命中 38 处，逐处检查
  邻接 4 float **无一**是完整的 `x1,y1,x2,y2`（都是巧合）；未逐条扫描全部 590。
- 指向 `Area40.osb` / `OsmItem_MapStage` 等 rodata 字符串的活指针 **0 个**
  （仅 `Os2StageMan` 的 name 指针 1 个）。

结论：**这棵过场/剧情场景没有加载关卡舞台图**（or 已解析后释放原始
payload 并重排为其它结构）。想抓 placement，必须让游戏真正进入一个
*关卡*（有 MAPSTAGE 的场景），或在静态侧继续追 Osm 项注册表。

## 6. 下一步

1. **进关卡**：续玩到第一段可玩战斗（目前卡在长序章/开场演出），
   再在关卡内 dump，找 MAPSTAGE item 与 scene 变换字段。
2. **静态侧**：`0x813f3xxx`–`0x814fffff`（docs/23 §9 的地址，已是运行地址；
   rebuilt ELF 的 objdump 同）是 Osm 项注册/工厂密集区，已见对
   `0x816c6edc/0x6ee4/0x6eec/0x6f10`
   等 rodata 池的 movw/movt 引用；从这里找 `OsmItem_MapStage` 的构造
   与矩形（body+0x1a）消费点，可能直接给出变换或字段语义。
3. 把真值与 `data/work/placement/stage_to_scene.json` 对照，补全 placement 规则。

## 后续实机画面对照

[2026-12-13 的首流程观察](109-原版首流程对照.md) 用单独的模拟器资料目录运行到教学。其间没有开启调试服务。这次得到的是画面与操作顺序参照，不能替代本篇要找的逐帧内存轨迹。
