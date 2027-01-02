# 小江挂件规则 (`dsh2agy-xiaojiang` `1.3.0`)

- 本插件可脱离 `any2agy-manager` 独立运行：额度直连 Antigravity Language Server RPC 与渲染层快照（点击强刷默认 `15s` 冷却，`0–300s` 可配置，刷新期间状态条线性模糊闪烁），词元统计读取原生 `transcript.jsonl` 当日记录，不包含 7 天账本、定价估算或自动续跑。
- 查询 5 小时额度、本周额度或今日词元时调用 `xiaojiang_balance_status`；打开设置页或修改挂件开关时调用 `xiaojiang_open_widget`。
- 联动层「猫骑江」通过 `any2agy-manager` 的 `/api/events/onPilotDispatch` 事件总线触发（兼容旧版 `dsh2agy-native-panels` 目录），使用独立叠层 `gemini_cat_overlay.webp` 骑在角色上方，底层继续复用全部 24 帧表情。
- 内置音效库统一为 `00–04` 5 组双段 MP3（`00 默认`、`01 卡林巴`、`02 卵石`、`03 轻扣`、`04 马林巴`，共 10 个音频），支持用户自定义上传裁剪音效与自定义气泡文案/图片；内置皮肤使用 58 张 RGBA WebP（`默认` 24 帧 + `default_music_anim.webp` 8 帧无缝耳机律动动图、`异瞳` 24 帧且支持左/右眼自定义配色、`yo` 5 帧、`猫骑江` 兼容底图、`gemini_cat_overlay.webp` 叠层及前后景切片，约 `5.09 MB`）。
- 音乐律动支持 `rhythmStyle`（默认 `'sway'` 左右摇摆播放 8 帧 `music_anim` 动图且不叠加旋转，仅保留轻柔呼吸；`'bounce'` 原版上下弹保留 `music_l`/`music_r` 垂直弹性压扁）与每 10 秒周期非阻塞 BPM 重采样（高置信度切换、抗噪声与倍频/半频误切）；全局无操作 30 秒切入端茶摸鱼（`chill`），60 秒切入安静打盹（`sleep`）并开启低频轻呼吸，任意交互即时唤醒。
- 设置页右侧采用 4 列近方形网格展示全部动作预览，并支持「异瞳」左/右眼取色与一键重置。
- 蜂群计数帧（`default_swarm.webp`）实时在右下小白牌显示运行中子代理数量（`99+` 封顶），优先读取只读渲染桥 `__xiaojiangReadLiveState`，缺失时回退至 `transcript.jsonl`。
- 发夹支持 Gemini 元素标识与基于 `GetUserStatus` `modelEffortTiers` 的思考档位信号条（Orchestrator 模式显示金色文字）；底部状态条与双栏设置页顶栏均使用同心双环 SVG（外环 5 小时 / 内环本周），通过 `/xiaojiang/state-wait.json` 与后台服务推送实现双向实时同步。
- 严格遵循 TCB 版本规则：Agent 只能自行递增最后一位 `patch`，`minor` 与 `major` 变更必须经用户批准。
- 严禁读取、打印或回显任何 CSRF 凭据、会话令牌或环境变量密钥。
