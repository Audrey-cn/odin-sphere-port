<p align="center">
  <a href="https://github.com/Audrey-cn">
    <img src="https://github.com/Audrey-cn.png?size=128" width="76" height="76" style="border-radius: 50%;" alt="Audrey-cn" />
  </a>
</p>

<h1 align="center">Odin Sphere: Leifthrasir — WebGL Native Port Research</h1>

<p align="center">
  <strong>《奥丁领域：里普特拉西尔》WebGL / Three.js 跨平台移植与原生主机交互研究（v2.5）</strong><br/>
  <sub>Maintained by <a href="https://github.com/Audrey-cn">@Audrey-cn</a> · Non-Commercial Educational &amp; Preservation Research · Strict BYOG</sub>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Engine-WebGL%20%2F%20Three.js-2b4c7e?style=flat-square&logo=threedotjs&logoColor=white" alt="Three.js" />
  <img src="https://img.shields.io/badge/Refresh-60%E2%80%93120Hz%20Decoupled-3d6b99?style=flat-square" alt="60-120Hz" />
  <img src="https://img.shields.io/badge/Input-Touch%20%7C%20Gamepad%20%7C%20Keyboard-5a4b81?style=flat-square" alt="3-Mode Input" />
  <img src="https://img.shields.io/badge/Asset%20Model-Strict%20BYOG-1f6f54?style=flat-square" alt="BYOG" />
  <img src="https://img.shields.io/badge/Offline%20Tests-90%2F90%20PASS-2e7d32?style=flat-square" alt="Tests" />
</p>

<p align="center">
  <img src="docs/showcase/01_storybook_desktop.webp" alt="Odin Sphere WebGL Storybook Desktop Render" width="92%" />
</p>

---

> [!IMPORTANT]
> **开源学习与研究声明（Open-Source Study & Research Disclaimer）**
> - 本项目仅为**非商业性的 WebGL 渲染管线、2D 骨骼动画解析、60–120Hz 逻辑与渲染解耦插值、原生主机 UI 复刻与移动端触控交互研究项目**。
> - **本仓库不包含任何原版游戏 ROM / ISO / PKG、贴图、骨骼数据、音频、字库或其他受版权保护的资产，也不提供任何原版游戏数据包的下载链接。**
> - 《奥丁领域：里普特拉西尔》（*Odin Sphere: Leifthrasir*）及相关商标、角色、美术与音视频内容之全部知识产权均归 **ATLUS / Vanillaware** 所有。
> - 运行本项目必须遵循 **BYOG（Bring Your Own Game）** 原则：仅限使用者从**本人合法拥有的正版 PS Vita / PS4 拷贝**中自行提取数据并在本地浏览器运行。

---

## 实机视觉画廊（Visual Showcase · Real BYOG）

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/showcase/02_mobile_combat_seals.webp" alt="Mobile Combat Seals" width="100%" /><br/>
      <sub><strong>移动端战斗态 HUD</strong> · 蚀刻金纹 Psypher 印章 + 盾缘真格挡微光 + 零遮挡书签栏</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/showcase/05_red_wax_emergency_heal.webp" alt="Red Wax Emergency Heal" width="100%" /><br/>
      <sub><strong>动态语境交互</strong> · 低血量红蜡急救章 + 皮革短签 + 场景出口青铜印章</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/showcase/03_pause_native_input_tab.webp" alt="Native Interface INPUT Ribbon" width="100%" /><br/>
      <sub><strong>100% 原版图集复用</strong> · 运行时从 <code>Interface</code> 骨骼合成第 9 枚 <code>INPUT</code> 铁带与原版点阵字母</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/showcase/04_controls_sapphire_plaque.webp" alt="Sculpted Sapphire Controls Plaque" width="100%" /><br/>
      <sub><strong>主机级通透宝蓝设定页</strong> · 四角暗铁宝石角扣 + 无框列表 + 5px 发光滑块 + 无 PC 滚动条</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/showcase/06_village_shop_folio.webp" alt="Village Shop Unified Folio" width="100%" /><br/>
      <sub><strong>统一魔导书装帧</strong> · 村庄商店 / 道具环 / 技能轮 / 读档 / 地图全界面视觉收敛</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/showcase/01_storybook_desktop.webp" alt="Storybook Desktop Render" width="100%" /><br/>
      <sub><strong>Storybook 绘本极致渲染</strong> · 真实 <code>actorAt</code> 空气透视 + 边缘保护 5-tap CAS + 分级各向异性过滤</sub>
    </td>
  </tr>
</table>

---

## 核心技术特性（v2.5 Highlights）

| 模块 | 工程与体验亮点 |
| :--- | :--- |
| **高帧率与渲染管线（R1–R4）** | **60 / 90 / 120Hz 显示插值与逻辑判定彻底隔离**（600 帧逐字节确定性一致）；修正反向 GLSL `smoothstep`、真实 `actorAt` 层级远景雾效、边缘保护 5-tap CAS 锐化与 `eco / balanced / storybook` 三档实时热切；重击顿帧、武器轨迹带、逐层动作交叉淡入与镜头阻尼 |
| **100% 原生主机 UI（U1–U3）** | 运行时拆分并复用原版 `Interface` 骨骼底框与逐字母点阵贴图合成 `INPUT` 铁带；四角宝石扣通透宝蓝无框设定页（零网页弹窗感、隐藏 PC 滚动条、浅金菱形呼吸下箭）；道具环/技能轮原位键帽热切换（不丢焦点不重建画布） |
| **三态无感输入** | **触屏 / Xbox 手柄 / 键鼠**自动识别热切换：触屏扇形/紧凑/左手三预设 + 浮动摇杆 + 可视化拖拽编辑持久化 + 180ms 事件时间戳轻点闪避/长按格挡；手柄支持震动强度调节与完整键位映射 |
| **完整流程与防损坏存档** | 支持 5 主角（关德琳、科尼利厄斯、梅赛德斯、奥斯瓦尔德、薇尔贝特）全流程与 5 终局 Boss；三态存档恢复与防覆写护栏；30 步长程场景切换零纹理/几何体/Blob URL 内存泄漏 |
| **轻量 HTTP 服务与门禁** | 零依赖 `tools/play.py`（支持 Brotli/Gzip q-weight 协商、RFC 9110 Range、符号链接逃逸防护）；90 项离线自动化单测 + 9 项真实 BYOG Metal Headless Edge 门禁全覆盖 |

---

## BYOG 本地快速启动

> 运行前请确保已从本人合法拥有的正版拷贝中提取并生成本地 `data/web/` 目录（仓库不包含 `data/`）。

```bash
# 1. 启动本地零依赖静态服务（支持 Brotli / Gzip 与 Range）
python3 tools/play.py --port 8765

# 2. 在支持 WebGL2 的现代浏览器（Chrome / Edge / Safari）中打开：
#    http://127.0.0.1:8765/?quality=storybook
```

### 默认操作速查（三态自动适配）

| 动作 | 键盘 | 手柄（Xbox 布局） | 触屏 |
| :--- | :--- | :--- | :--- |
| 移动 / 冲刺 | `W A S D` / 方向键 | 左摇杆 | 左半屏浮动摇杆（同向双击按住冲刺） |
| 连击 / 跳跃 | `J` / `Space` | `X` / `A` | 右下 Psypher 金纹印章 |
| 闪避 / 格挡 | `L` / `K` | `RB` / `B` | `閃/擋` 合一键（轻点闪避，按住格挡） |
| 快捷技 / 狂暴 | `C` / `R` | `RT` / `RB + Y` | 战斗态动态浮现印章 |
| 道具环 / 魔晶技 | `I` / `Q` | `LB` / `LT` | 右下魔导书 / 宝箱快捷钮 |
| 暂停 / 操作设定 | `Esc` | `Start` | 左上角 `◆ 選單 · 設定` 书签条 → `INPUT` |

---

## 工程复盘与可复用 AI 技能（Engineering & Reusable Skills）

本仓库不仅包含移植实现，还完整沉淀了从 0 到主机级 1.0 的排障实录与可迁移方法论，供同好直接学习与复用：

- **深度工程复盘**：[`docs/engineering/porting-retrospective.md`](docs/engineering/porting-retrospective.md) — 收录 v1→v2.5 架构演进、6 个反直觉真实排障案例、**帧率提升/渲染增强/画质优化/极限体积压缩全景实战**与云地分离协作范式。
- **开箱即用 Agent Skills（3 套）**（可直接放入 Claude Code / Codex / Antigravity 技能目录）：
  - [`skills/game-port-perf-visual-compression/SKILL.md`](skills/game-port-perf-visual-compression/SKILL.md) — **帧率稳帧、渲染画质增强与极限体积压缩技能**（60–120Hz 插值隔离 · CAS/空气透视/分级 AF · WebP/Opus/Brotli/Meshopt/Zstd-19 VFS/HEVC 硬解 · 反假绿门禁）
  - [`skills/retro-console-ui-craft/SKILL.md`](skills/retro-console-ui-craft/SKILL.md) — **原生主机菜单复刻与做旧融合技能**（拆包复用优先 · 分辨率/柔化对齐 · 去网页表单化铁律 · 真资产终审）
  - [`skills/console-to-touch-ux/SKILL.md`](skills/console-to-touch-ux/SKILL.md) — **主机移植移动端三态触控与动态语境交互技能**（触屏 / 手柄 / 键鼠三态无感切换 · 拇指人体工学 · 动态交互胶囊）

---

## 技术交流与联系（Contact）

欢迎对 **WebGL / Three.js 2D 骨骼渲染、复古主机 UI 复刻、跨平台触控/手柄交互工程** 感兴趣的同好通过 [GitHub Issues](https://github.com/Audrey-cn/odin-sphere-port/issues) 或 GitHub 主页 [@Audrey-cn](https://github.com/Audrey-cn) 交流讨论。

<p align="center">
  <sub>Crafted by <a href="https://github.com/Audrey-cn">Audrey-cn</a> · For technical research, preservation study, and personal educational use only.</sub>
</p>
