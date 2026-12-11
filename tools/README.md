# tools — 解包 / 转换 / 分析脚本

**当前为空骨架，等真实数据再实现。** 不写未验证的代码。

## 计划中的脚本

| 脚本 | 职责 | 阶段 |
|---|---|---|
| `classify_assets.py` | 扫目录，按 magic + 扩展名聚簇，输出「格式 × 数量 × 字节 × 占比」表，并按 `BT/OR/RE/CN` 分区拆分 | Phase 0 |
| `cpk_extract.py` | 调 CriPakTools / CriFsV2Lib 的统一封装，失败时回落到自研解析 | Phase 0 |
| `gnf2dds.py` / `gxt2dds.py` | 纹理容器转 DDS | Phase 0 |
| `dds2ktx2.py` | DXT 直通 KTX2（不二次有损压缩） | Phase 0 |
| `quad_dump.py` | 从资源表里导出 quad 动画数据为 JSON | Phase 1 |

## 工具落点

外部工具不进仓库，装在 `data/work/tools/` 或系统 PATH，由脚本按需调用并在输出里记录版本与哈希。

## 纪律

- 每个脚本执行后必须打印**输入体积 / 输出体积 / 处理数量**，便于对账。
- 破坏性操作（覆盖、删除）一律先 `--dry-run`。
