# 奥丁领域 Web 移植工程复盘、硬核排障实录与可复用方法论

> 本文沉淀了 `odin-sphere-port` 从能跑通到达到「PS4 原生质感 + 移动端无感融合 + 90 项自动化门禁全绿」的完整工程路径、6 个最具代表性的反直觉排障案例，以及可直接迁移到其他主机游戏移植项目的可复用方法论与 AI Agent Skills。

---

## 一、演进主线：从「能玩」到「像原生主机版」

1. **v1.x–v2.3（底层跑通与全书 playable）**：完成 5 本书主线、终局 Boss、基础 WebGL 渲染、三态输入与移动端触控雏形。
2. **v2.4（工程地基与反假绿加固 · PR #1–#3）**：
   - 修复 `play.py` 的 `Accept-Encoding` q-weight 协商、`Vary`、RFC 9110 `HEAD Range` 与 `O_NOFOLLOW` 符号链接逃逸防护；
   - 修复 `accept_scene_batch` 假绿、补齐 3 处内存/Blob URL/纹理数组泄漏、引入 30 步长程 `check_scene_memory` 零泄漏门禁；
   - 落地三态存档恢复（防坏档吞进度、保留已开启宝箱）、事件时间戳 180ms 轻点闪避/长按格挡、模态焦点隔离。
3. **v2.5（PS4 质感渲染 + 100% 原版图集 UI · PR #4–#10）**：
   - **渲染 R1–R4**：60/90/120Hz 显示插值与逻辑坐标彻底解耦、修正反向 GLSL `smoothstep`、真实 `actorAt` 空气透视、边缘保护 5-tap CAS 锐化、重击顿帧与武器轨迹带；
   - **原生 UI U1–U3**：从原版 `Interface` 骨骼实时合成第 9 枚 `INPUT` 铁带、四角暗铁宝石扣通透宝蓝无框设定页（隐藏 PC 滚动条 + 浅金菱形呼吸下箭）、红蜡急救章与青铜皮革短签、道具环/技能轮原位键帽热切。

---

## 二、六个最具价值的反直觉排障案例

### 案例 1：原版暂停菜单标签并非写死整图——100% 原版图集实时合成 `INPUT`
- **现象**：新增「操作设定」标签时，无论 CSS 怎么仿画铁艺边框与系统字体，放在 `SKILL / EQUIPMENT / ... / OPTION / SYSTEM` 旁边总有一丝“高分网页贴片感”。
- **拆包真相**：检查 `data/web/menu/Interface/rig.json.br` 发现，`LIST_G1`（`OPTION` 6 字母）有 10 个 quad，`LIST_F1`（`STORY` 5 字母）有 9 个 quad——**差值恰好等于字母数**！原来所有标签都是「4 个固定原版铁带/渐变/宝石座底块 + 逐字母原版点阵贴图块 + 独立 `track 1` 发光宝石动画」。
- **解法**：`I / N / P / U / T` 5 个原版点阵字母在 `LIST_B1`（`EQUIPMENT`）与 `LIST_G1`（`OPTION`）里全部现成存在！运行时直接克隆 `LIST_G0..G12` 合成 `LIST_I0..LIST_I12` 走同一条 `view.paint()` 管线，零 CSS 仿画、零系统字体，视觉与原版 100% 一致。

### 案例 2：为什么 `60/90/120Hz` 插值会导致弹道与碰撞判定漂移（R1）
- **根因**：早期显示插值直接改写了角色/弹道节点上的逻辑世界坐标，导致不同刷新率下下一帧物理判定读取到插值后的中间位置。
- **解法**：建立双缓冲 ID / generation 渲染快照，彻底隔离「逻辑仿真坐标」与「显示插值坐标」。离线单测验证 600 帧在 60Hz / 90Hz / 120Hz 下逻辑状态逐字节完全一致。

### 案例 3：1 个不匹配图集层清空整组动作交叉淡入（R4）
- **现象**：PR #7 上线后，离线单测全绿，但本机真 BYOG 门禁 `accept_playable` 报错 `动作切换交叉淡入 fade=1.00 ghosts=0 matched=0`。
- **根因**：动作从 `IDLE` 切到 `WALK` 时，只要有 1 个图集层不匹配，旧逻辑就直接清空了整组 locomotion ghost，导致交叉淡入完全失效。
- **解法**：改为逐层保留匹配的 ghost、仅对切换图集的层执行硬切，真 BYOG 复测恢复 `fade=0.44 ghosts=25 matched=23` → 结束 `ghosts=0`。

### 案例 4：`showPause(false)` 异步 RAF 延迟导致的触控模式竞态
- **现象**：关闭暂停菜单瞬间，测试检测到 `#touch` 仍带着 `pad-suspended` 类，直到下一帧 `requestAnimationFrame` 才清除。
- **解法**：在 `showPause(false)` 与 `closePadSettings()` 出口同步调用 `syncTouchUI()`，消除状态切换的 1 帧空窗。

### 案例 5：隔离 Worktree 挂载 BYOG 数据为什么不能用 Symlink
- **现象**：在 `/tmp` 建临时 worktree 验证 PR 时，如果用 `ln -s` 软链主仓的 `data/web`，`play.py` 会直接返回 `404`。
- **根因**：`play.py` 严格启用了 `O_NOFOLLOW` 符号链接逃逸防护（防止路径穿越安全漏洞）。
- **解法**：在 macOS APFS 上改用零额外磁盘占用的 CoW 克隆（`cp -cR data/web <worktree>/data/web`），既瞬间完成又不破坏安全边界。

### 案例 6：反假绿门禁与「真资产肉眼终审」原则
- **教训**：纯云端/离线合成夹具测的是逻辑与边界，但**永远替代不了真实油画背景 + 真实原版图集的视觉融合审查**。例如 `--control-face-x` 重复减去 400 把标签推出屏幕左侧、以及右侧面板在真实紫色森林背景上显得过黑/过平面，全都是在真实 BYOG 双端截图中一眼揪出来的。
- **固化铁律**：任何 UI 改动必须过「离线单测 + 真 BYOG 自动化门禁 + `844×390` 与 `1280×720` 真机实拍肉眼审图」三道关，缺一不可。

---

## 三、帧率提升、渲染增强、画质优化与极限体积压缩全景实战

这一部分总结我们在奥丁领域（WebGL / Three.js）及同期多端移植中验证有效的四套硬核工程打法：

### 3.1 帧率提升与 60–120Hz 稳帧
1. **显示插值与逻辑坐标彻底解耦（R1）**：采用双缓冲 ID / generation 渲染快照，让角色/弹道/物理判定恒定运行在固定逻辑步长，显示层平滑插值至 60 / 90 / 120Hz；通过 600 帧三刷新率逐字节一致性测试，杜绝高刷下的弹道偏移与 RNG 污染。
2. **零 GC 热路径与合批架构（R2）**：渲染光源固定 8 槽复用池、骨骼 ghost 几何体复用（100 次动作切换零新建几何体）、粒子单批绘制（80 碎片占 1 batch）；场景静态/动态层按材质合批且严格在 `actorAt` 深度边界冲刷（A/B 7 帧逐像素 `diff=0`）。
3. **零泄漏长程稳态**：房间切换、皮肤切换与 UI 反复开关严格销毁 WebGL Geometry、TextureArray Material、Offscreen Canvas 与 `Blob` URL；以 30 步长程路由回归门禁（`check_scene_memory.mjs`）锁死显存与堆上限。

### 3.2 渲染增强、画质清晰度与 PS4 动作质感（R3–R4）
1. **三档实时画质热切（`eco` / `balanced` / `storybook`）**：`eco` 零后处理直出保续航；`storybook` 开启完整后处理与高 DPR 绘本渲染；切换不重置逻辑 RNG、不泄漏渲染目标。
2. **Shader 正确性与油画通透度**：
   - 全量清查 GLSL `smoothstep(a, b, x)` 反向边界（修复 Metal / ANGLE / Adreno 驱动未定义行为）；
   - **真实 `actorAt` 层级空气透视**：按场景真实景深分层叠加远景雾效，人物前景通透立体、远景建筑自然退远；
   - **边缘保护 5-tap CAS 锐化 + 暗部微颗粒**：提亮香草社手绘笔触清晰度，同时抑制暗线白边振铃与 8-bit 色带；
   - **分级斜向各向异性过滤（2× / 4× / 8×）**：仅对地面/斜坡开启并钳位至 GPU 实际 `maxAnisotropy`，正面 2D 角色图集严格隔离防 mip 渗色。
3. **PS4 级动作手感反馈**：逐层保留匹配的动作交叉淡入（单层切换图集不再清空整组 ghost）、仅确认重击触发视觉顿帧（绝不卡住逻辑判定窗口）、世界空间武器刀光轨迹带与 `prefers-reduced-motion` 镜头阻尼。

### 3.3 极限体积压缩与传输优化
1. **Web 端离线无损/近无损管线**：
   - **贴图 WebP 化 + 音频 Opus 化**：将原版多 GB 原始解包压缩至约 `506 MB` 级 Web 运行时资产（`data/web`），在保持油画画质与清晰语音的前提下大幅削减体积与首屏流量；
   - **Brotli-11 静态预压（`.br`）+ 轻量 HTTP 服务**：`rig.json.br` 等骨骼/场景清单离线极限预压，`tools/play.py` 支持 RFC 9110 `Accept-Encoding` q-weight 协商、`Vary` 与 `HEAD Range` 分段加载，首屏与切图零冗余传输。
2. **多端通用压缩经验（详见随仓 `game-port-perf-visual-compression` 技能）**：在 3D Web 移植中结合 Meshopt 网格量化与 Opus-only 构建；在原生 Android 移植中采用可定位 1 MiB 块 Zstd-19 VFS 归档（`.zpsarc`）+ 720p HEVC 硬解视频重封（`-75%` 视频体积）+ R8 混淆裁剪（APK 减半）。

---

## 四、可复用的协作范式：Cloud-Primary + Local Verify-Only

本项目在 v2.4–v2.5 完整跑通了一套高效的云地分离协作工作流：
1. **云端主力研发与审查**：复杂架构设计、多文件改造、离线测试与 Draft PR 全部在云端独立分支完成，严禁直推 `main`。
2. **本机只做隔离验收与视觉把关**：本机在临时 worktree 中用真实 BYOG 数据 + Metal Headless Edge 跑真机门禁并人工审图；发现问题只回传精确复现证据给云端分支修复，确认 100% 达标后再合并 `main` 并回收临时分支。

---

## 五、随仓沉淀的可复用 AI Agent Skills

本仓库 `skills/` 目录直接收录了从本项目与同期多端移植实战中提炼出的**三份**通用方法论技能，可直接复制进你的 Claude Code / Codex / Antigravity / Gemini 技能目录复用：

1. **[`skills/game-port-perf-visual-compression/SKILL.md`](../../skills/game-port-perf-visual-compression/SKILL.md)** — 游戏移植**帧率稳帧（60–120Hz/合批/零泄漏）、渲染画质增强（CAS/空气透视/分级 AF/三档画质）与极限体积压缩（WebP/Opus/Brotli/Meshopt/Zstd-19 VFS/HEVC 硬解）**全景方法论。
2. **[`skills/retro-console-ui-craft/SKILL.md`](../../skills/retro-console-ui-craft/SKILL.md)** — 原生主机菜单与标签复刻四步法：拆包复用优先 → 分辨率/做旧对齐 → 去网页表单化铁律 → 真资产双端视觉终审。
3. **[`skills/console-to-touch-ux/SKILL.md`](../../skills/console-to-touch-ux/SKILL.md)** — 主机/PC 游戏移植移动端的三态输入（触屏 / 手柄 / 键鼠）、人体工学扇形/紧凑布局与动态语境交互规范。
