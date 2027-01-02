---
name: xiaojiang
description: 管理 Antigravity 桌面悬浮小江挂件（dsh2agy-xiaojiang v1.3.0）：查看 5 小时/本周双环额度与今日词元、打开双栏实时同步设置页（4 列方格预览）、调整点击刷新冷却、58 张 WebP 皮肤（含 8 帧耳机律动动图）与 24 帧表情联动、可自定义眼色「异瞳」皮肤、左右摇摆/原版上下弹律动样式与 10 秒 BPM 重采样、全局 30 秒摸鱼 / 60 秒打盹、子代理计数牌、独立猫骑江叠层、带档位信号条的 Gemini 元素发夹、00–04 双段 MP3 音效及气泡自定义。
---

# 小江挂件使用指南

- `xiaojiang_balance_status`：查询实时 5 小时/本周额度、今日词元（支持 `词元` / `toks`）与挂件挂载状态。
- `xiaojiang_open_widget`：打开双栏实时同步设置页（`< 50 KB`，右侧 4 列方格预览，通过 `/xiaojiang/state-wait.json` 与后台服务推送即时更新）并获取完整配置快照。
- 挂件数据目录默认位于 `~/.gemini/antigravity/plugin_data/dsh2agy-xiaojiang`。
- 内置皮肤共 58 张 RGBA WebP（`默认` 24 帧表情联动 + `default_music_anim.webp` 8 帧无缝耳机律动动图、`异瞳` 24 帧且支持左/右眼自定义配色、`yo` 5 帧、`猫骑江` 兼容底图、独立 `gemini_cat_overlay.webp` 叠层及前后景切片，约 `5.09 MB`）；内置音效库为 `00–04` 5 组双段 MP3（`00 默认`、`01 卡林巴`、`02 卵石`、`03 轻扣`、`04 马林巴`），并支持自定义音频上传裁剪与建组。
- 音乐律动支持 `rhythmStyle`（默认 `'sway'` 左右摇摆播放 8 帧 `music_anim` 动图且不叠加旋转，`'bounce'` 保持原版上下弹与 `music_l`/`music_r`）与每 10 秒周期非阻塞 BPM 重采样（高置信度切换、抗噪声与倍频/半频误切）；全局无操作 30 秒端茶摸鱼（`chill`），60 秒安静打盹（`sleep`）并开启低频轻呼吸。
- 右键菜单精简为 7 项高频操作与「更多设置（打开面板）」；Gemini 元素发夹附带思考档位信号条（Orchestrator 金色标识）。
- 联动层「猫骑江」通过 `any2agy-manager` 事件总线 `onPilotDispatch` 接收状态（兼容旧版 `dsh2agy-native-panels` 目录），使用独立猫叠层骑在角色上方并复用底层表情切换；实时子代理计数优先读取只读渲染桥 `__xiaojiangReadLiveState`，缺失时回退至 `transcript.jsonl`。
- 版本遵循 TCB 规则，Agent 仅可自动递增 `patch` 位；变更后运行 `npm run check && npm test`。
