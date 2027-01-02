# 小江挂件 Release Notes（v1.3.0）

作者：`GuestRyan`

## 重点更新

### 1. 独立桌面模式与跨屏拖拽体验大升级
- **原地长按 0.5 秒进入桌面**：无需拖到角落，在 Antigravity 窗口内任意位置按住小江 0.5 秒即可弹出到独立桌面；按住期间本体平滑线性虚化，进度直接覆盖在角色上方。
- **跨屏异形 DPI 零闪跳拖拽**：基于目标屏幕真实 `GetDpiForMonitor` 缩放比重建逻辑视口，并引入 `DWMWA_CLOAK` 在跨屏完成首帧绘制后再显现，彻底消除 16:9（1.0×）与 16:10（1.5×）等异形副屏拖拽时的瞬移和单帧闪现。
- **大面积回归区与可靠松手检测**：拖回 Antigravity 的锚点升级为覆盖下半屏输入区的大面积玻璃区域，悬停 0.5 秒即吸回窗口；底层增加 `VK_LBUTTON` 状态轮询与幽灵拖拽清理，彻底解决松手后回归区卡住的问题。
- **修复误报与桌面日常操作体验**：优化切入独立桌面时的状态核对时序，消除明明切换成功却弹出「切换独立桌面失败」误报的问题；启动时按原显示器与屏内位置恢复坐标；右键菜单支持按 `Esc` 关闭；「更多设置」可直接打开设置页而无需退出独立桌面；弹窗点击后立即获得焦点；独立桌面同步追踪当前活跃对话状态。

### 2. 8 帧无缝耳机律动动图、律动样式切换、10 秒周期 BPM 重采样与慢歌优化
- **新增 8 帧无缝循环耳机律动动图（`default_music_anim.webp`）**：`610×610` RGBA、总时长 `820ms`（内置皮肤合计 58 张 WebP，约 `5.09 MB`）。默认「左右摇摆」样式下直接播放该动图且不再叠加重复旋转（仅保留轻柔跟拍呼吸）；同时保留 `default_music_l.webp` 与 `default_music_r.webp` 供「原版上下弹」模式与自定义角色回退使用。
- **新增 `rhythmStyle` 律动样式切换（左右摇摆 / 原版上下弹）**：设置页新增行内分段胶囊，可随时在平滑动图摇摆与原版垂直弹性压扁间切换并即时持久化。
- **内置弹窗视觉升级（明暗双主题玻璃面板）**：重写「提示与音效设置」等弹窗样式，解决暗色模式下字色与底色相近的问题，并换用自定义圆角复选框。
- **设置页预览图无破损占位与淡入**：加载期展示柔和微光占位，图片完成解码后再挂载淡入，并缓存已加载的皮肤标签避免切换闪烁。
- **独立平滑律动动画（无生硬回弹）**：使用独立连续相位与指数缓动层驱动摇摆、起伏与 4/4 小节强弱拍压扁，节拍过渡平滑自然，不再出现生硬回弹。
- **每 10 秒周期非阻塞 BPM 重采样**：每 10 秒在后台非阻塞评估候选节拍，仅在高置信度、多候选或周期证据支持且拟合度显著优于当前节拍时才无缝切换，有效抵抗噪声误切与倍频/半频误翻。
- **慢歌不再误翻倍与静音自动衰减**：将本地节拍引擎下限从 `86 BPM` 放宽至 `54 BPM`，减弱 `117 BPM` 先验偏移，并加入低频鼓点奇偶拍能量消歧，慢歌与抒情曲可稳定锁定真实 1× 节拍；WASAPI 音频无声时自动衰减回落。
- **新增 `0.5× / 1× / 2×` 节拍倍率与跨更新持久化**：设置页新增节拍倍率下拉切换并写入 `rhythm-config.json`，即时生效并同步刷新显示的 BPM；插件更新或重载时自动恢复 `rhythm-config.json` 与其他设置，不再将音乐律动显示为关闭。

### 3. 全量物理微动效、24 帧表情体系、全局 60 秒打盹、自定义眼色「异瞳」皮肤与四列展示
- **全局无操作 30 秒摸鱼 / 60 秒打盹**：在窗口与桌面模式下统一监听点击、按键、滚轮与光标移动；全局无操作满 30 秒自动切入端茶摸鱼（`chill`），满 60 秒切入安静打盹（`sleep`）并开启低频轻呼吸，任意交互即时唤醒。
- **律动与互动微动效**：支持 4/4 小节强弱拍分层压扁与弱拍左右歪头、首次锁拍入拍小跳与头顶极简音符粒子、猫叠层按强弱缩放晃动、发夹 30ms 滞后微弹、拖曳横向速度惯性摆角、进入桌面落桌缓冲、吸回读条缩放预览、13 频段全系统打字左右重心微倾、情绪切帧轻弹、思考气泡缩小并带原点轻弹出现，以及桌面长时间空闲低频轻呼吸。
- **新增 8 张透明 WebP 差分帧**：新增被拎起（`dragged`）、下落着陆（`fall`）、听歌左右摇（`music_l` / `music_r`）、端茶摸鱼（`chill`）、摸头享受（`pat`）、≥15 连击飙码（`typing_combo`）与安静打盹（`sleep`）。
- **「异瞳」皮肤升级并开放自定义眼色**：更名为「异瞳」，默认改为左紫（`#8B5CF6`）/ 右蓝（`#3B82F6`），通过独立双通道眼部遮罩图集实现左右眼色分开配置与实时无溢出换色，在设置页提供取色器与一键重置；既有运行目录中的旧名称「粉金异瞳」会自动迁移为「异瞳」。
- **严格锁定「开心」触发条件**：移除连戳与 `yo` 皮肤摸头回退到「开心」的分支，并将工具返回等待模型响应、`USER_INPUT` 提交及同步工具调用识别为运行中，扩大转录尾部读取窗口至 `262144` 字节，确保「开心」仅在任务真正完成时触发。
- **设置页四列方格动画展示与 Prompt 校验**：保持动画立绘 `80×80` 大小不变，将右侧展示网格调整为紧凑 4 列近似方形格子，消除横向留白；修正 `assets/skin-prompt-presets.json` 中 8 处文件名与实际资源保持一致，并修正触发时机描述。
- **既有立绘全量去边与位置校准**：重绘并校准打字双手抬起帧（`default_typing.webp`），清除全部既有帧白边/半透明杂边并统一头身与发丝基准位置。

### 4. 构建与维护优化
- `desktop-tauri` 默认 `release` 编译切换为 `thin LTO` 并行构建，增量编译耗时减半；新增 `--profile dist` 档位用于发布前极限体积压缩。Windows 本地推荐使用 MSVC 工具链编译静态单文件：`cargo +stable-x86_64-pc-windows-msvc build --manifest-path desktop-tauri/Cargo.toml --release`（避免外部 `WebView2Loader.dll` 依赖）。

## 安装与升级说明

1. 确认本机 Node.js 版本不低于 `20`，并检查三端 `DevToolsActivePort` 是否存在（Windows：`%APPDATA%\Antigravity\DevToolsActivePort`；macOS：`~/Library/Application Support/Antigravity/DevToolsActivePort`；Linux：`${XDG_CONFIG_HOME:-~/.config}/Antigravity/DevToolsActivePort`）；首次缺失时须以 `--remote-debugging-port=0` 启动 Antigravity。
2. 复制更新插件目录文件（Windows：`%USERPROFILE%\.gemini\config\plugins\dsh2agy-xiaojiang`；其他系统：`~/.gemini/config/plugins/dsh2agy-xiaojiang`），排除 `.git`、`node_modules` 与 `desktop-tauri/target`，原有个人配置与自定义素材会自动保留。
3. 在 Antigravity 插件管理页确认启用（严禁手改 `config.json`）。若配合 `any2agy-manager` 使用，请按「先安装并启用 `any2agy-manager` 并停用旧名 `dsh2agy-native-panels` → 再安装并启用 `dsh2agy-xiaojiang` → 重载插件服务」的顺序执行。
4. Windows 独立桌面用户请从 Release 附件下载 `xiaojiang-desktop.exe`（或按 MSVC 命令本地编译后复制 `desktop-tauri/target/release/xiaojiang-desktop.exe`），替换到插件目录下的 `bin/xiaojiang-desktop.exe`。
5. 验活：确认 `~/.gemini/antigravity/plugin_data/dsh2agy-xiaojiang/sidecar-endpoint.json` 已生成（勿打印其中令牌），本机 `/healthz` 返回 `200` 且 `version` 为 `"1.3.0"`，配合面板时 `/api/panels` 包含 `"xiaojiang"`，界面出现挂件与侧栏入口。
