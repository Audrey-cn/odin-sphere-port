# 工具清单（考古常用）

| 组 | 工具 | 用途 |
|---|---|---|
| 启动/服务 | `tools/play.py` | 回环静态服务；只开放 `src/`、`data/web/` |
| 解包 | `tools/classify_assets.py`、`tools/*cpk*` 相关 | 容器分类与体积账单 |
| 场景 | `tools/osb_stage_scene.py`、`stage_library.py`、`stage_motion.py`、`stage_affine.py`、`stage_tracks.py`、`build_routes.py` | kind9 组装、路图、轨道、门线 |
| 角色/敌人 | `bake_heroes.py`、`bake_characters.py`、`bake_bosses.py`、`bake_npcs.py`、`bake_foes_extra.py` | 角色与敌方动画/命中框 |
| 道具/动作 | `bake_item_actions.py`、`bake_action_audio.py`、`bake_loot.py`、`bake_prices.py` | 道具表、动作、音符、掉落 |
| 音频 | `audio_export.py`、`audio_probe.py`、`bgm_map.py`、`drama_export.py` | 波形/索引/演出音频 |
| 文本/UI | `bake_dialogue.py`、`bake_drama_ui.py`、`bake_menu.py`、`bake_hud.py`、`bake_font.py` | 字幕/剧卡/菜单/HUD |
| 玩法 | `bake_growth.py`、`bake_techniques.py`、`bake_powers.py`、`bake_skill_ring.py`、`bake_mix.py`、`bake_cooking.py`、`bake_garden.py` | 成长/技能/调合/料理/种植 |
| 验收（离线） | `probe_bodies.py`、`probe_combo.py`、`verify_alignment.py`、`verify_bake.py`、`audit_routes.py` | 只读核验 |
| 验收（浏览器） | `accept_playable.mjs`、`accept_*.mjs`、`check_*.mjs` | 隔离 CDP 专项 |
| 连续走查 | `walk_reading.mjs`、`walk_ending.mjs`、`walk_campaign.mjs`、`audit_reading.mjs` | 新档五卷+终焉、审计 |
| 脚手架 | `scripts/00_env_check.sh` 等 | 复现入口（见 `scripts/README.md`） |

完整列表与参数见 `tools/README.md`、`HANDOFF.md`。
