# 本机数据布局（不入库）

> 只记录路径、体积与数量，不记录资产内容。`data/` 已被 `.gitignore` 拦截。

| 路径 | 内容 | 本机体积 |
|---|---|---|
| `data/pkg/` | 原始 VPK/补丁（PSV `PCSG00524` Refined） | ≈1.3 GB |
| `data/dump/vpk/` | `eboot.bin` 等解开结果 | 含于 dump |
| `data/dump/cpk/` | 6 个 CPK 解包（7 个顶层目录） | ≈5.8 GB |
| `data/web/` | 运行时资产（场景/角色/音频/文本/资料包） | ≈2.3 GB，64 个顶层条目 |
| `data/work/` | 转换中间件与复核目录 | ≈3.4 GB |

## 关键清单

- 源记录 **9,748 / 9,748**，3318.3 MB，0 差异（`docs/02`、`docs/13`、`docs/11`）。
- kind9 场景 **469** 幅可加载（466 幅清单启用 + Area30/area04_a04/area10_05）。
- 路由图：**909 舞台 / 902 对门**；keyed 路线审计口径 **536 房**。
- 音频：解码 **2,704** 个波形；对白引用 249 处、语音 245 处、角色 200 处。

## 复核

```sh
git ls-files data            # 必须无输出
python3 -I tools/verify_alignment.py --native --check bake
python3 -IB tools/verify_bake.py data/web --strict
```

## 注意

- 任何资产、截图、录像不得提交或外发；只保留工具、解析代码、统计与日志。
- 数据目录缺失时无法从空目录直接重建，需按 `docs/26`、`docs/32` 等基础构建流程先恢复 `data/dump`。
