# src — three.js 运行时（待建）

## 设计前提（来自 docs/01-资产管线.md）

- 渲染单位是 **quad**，不是帧：每帧是一组有序四边形，各自带 UV 矩形 + 四角坐标 + flip/scale/rotate。
- 批渲染优先：一个角色/一层用一个 draw call，四边形走 `InstancedMesh` 或自建 vertex buffer。
- 混合模式只有三种：普通、1/4 加法、加法 → 三种材质/三个批次。
- 图集按 CPK 分区做加载单元，控制手机内存驻留。

## 待定的架构问题

- [ ] 四边形变换在顶点着色器做，还是 CPU 预计算矩阵上传？
- [ ] 动画播放器的时间基准：固定 60 fps 步进 vs 真实时间驱动
- [ ] 图层排序与 alpha 半透明的正确性（掩码不总在最后）
- [ ] 逐帧比对工具：与 Vita3K 截图并排（`tools/compare_frames.py`）

## 目录预期

```
src/
├── main.js          入口
├── core/            渲染器、时间、图集管理
├── quad/            quad 数据结构与批渲染
├── anim/            动画数据播放
├── stage/           场景与相机
└── ui/              HUD（后期）
```
