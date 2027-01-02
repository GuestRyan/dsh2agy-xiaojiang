# dsh2agy-xiaojiang（小江挂件 `v1.2.0`）

一个放在窗口或桌面角落、给 Google Antigravity 用的悬浮小挂件。不需要装第三方依赖，单独装上就能跑；配合 `any2agy-manager` 也能直接放进侧边栏里统一管理。

作者：`GuestRyan`

## 核心功能

- **一眼看清额度和词元**：底部状态条每 30 秒刷新一次 5 小时剩余额度、本周剩余额度和今日词元用量（可以在「词元」和 `K/M/B toks` 之间切换）。外环看 5 小时、内环看本周，5 小时数字加粗显示，百分比会跟着剩余量从绿、蓝、黄一路变红，低于 5% 时轻轻闪烁提醒。
- **点一下就能马上刷新**：点击角色本体或底部状态条可以立刻刷新额度，刷新时状态条会柔和闪烁提示。默认有 15 秒冷却时间，防止手滑连点；你可以在 0–300 秒之间自己调。
- **13 帧互动表情、4 帧打字和子代理计数**：内置 25 张透明 WebP 皮肤，总量约 2.1 MB。「默认」皮肤有 13 帧表情，覆盖待机、思考、4 帧连续打字、干饭执行、等待确认、后台托腮、蜂群子代理计数、上下文压缩整理、网络重试、额度耗尽、出错伤心、完成后开心与轻戳；子代理或蜂群成员运行时，右下角小白牌会实时显示数量（超过 99 显示 `99+`）；`yo` 皮肤有 5 帧。按下去有 Q 弹回弹手感，透明区域和滚轮都直接穿透，不挡你点后面的东西。
- **双层「猫骑江」叠层效果**：打开猫骑江或配合 `any2agy-manager` 派发子任务时，猫咪头部和小爪子会自然搭在小江女仆头饰上，长发和裙摆留在小江身后，不会挡住旗帜、思考泡和电池等表情道具。思考气泡也抬到了猫耳上方不挡脸；点或拖猫咪身上任意不透明的位置都能互动、拖动，透明角落照样穿透。
- **Windows 独立桌面悬浮与音乐律动**：在 Windows 上可以把小江弹出到系统桌面，第一次打开会自动停在主屏工作区右下角，支持直接拖动并记住位置；如果桌面窗口异常退出，会自动退回窗口模式。同时支持跟随系统声音做轻量律动反馈。
- **好用的玻璃风格右键菜单**：右键菜单做成紧凑的半透明玻璃卡片，可以直接拖动滑块调整挂件大小和 20%–100% 不透明度，常用开关用点按芯片切换，带清晰的悬停和按压回弹手感。
- **模型元素发夹与档位信号条**：Gemini 系列模型会在小江头上挂出对应的元素发夹（`H` / `He` / `C` / `Ne` / `Ar`），旁边带上思考深度信号条；切到 Orchestrator 模式时文字会变成金色。任务进行时自动锁定发夹显示，避免误切下拉框导致画面乱跳。
- **音效、气泡都能自定义**：内置 5 组按压/抬起双段 MP3 音效（`00 默认`、`01 卡林巴`、`02 卵石`、`03 轻扣`、`04 马林巴`），也能上传自己的 WAV/MP3/OGG 来裁剪、建组、置顶或删除。常驻思考泡泡、文案和配图都留有自由编辑入口（内置气泡图默认留空）。
- **状态切换更准确**：改进了上下文压缩、工具报错和重试恢复的判断顺序；正在干活或压缩上下文时，不会再因为先前的工具报错而误切到哭哭表情。

## 安装方式

1. 确认本机 Node.js 版本不低于 `20`。
2. 将本仓库完整复制到 Antigravity 插件目录：Windows 下为 `%USERPROFILE%\.gemini\config\plugins\dsh2agy-xiaojiang`，其他系统为 `~/.gemini/config/plugins/dsh2agy-xiaojiang`。
3. 重启 Antigravity 或重载插件服务即可看到挂件。运行时数据默认保存在 `~/.gemini/antigravity/plugin_data/dsh2agy-xiaojiang`，如需换位置可设置环境变量 `AGY_XIAOJIANG_DATA_DIR`。
4. **配合原生面板管理（推荐）**：安装并启用 `any2agy-manager` 后，它会自动读取 `native-panel.json`，你可以在侧边栏直接打开小江的双栏设置页，改完后挂件和设置页会立刻同步。
5. **开启 Windows 独立桌面悬浮模式（可选）**：前往 GitHub Release 下载 `xiaojiang-desktop.exe`，放到插件目录下的 `bin/` 文件夹里，再在设置页或右键菜单点「进入桌面」即可。

> **给 AI Agent 的安装提示**：在替用户安装本插件时，请先检查本地 Antigravity 插件目录（`~/.gemini/config/plugins/any2agy-manager`）是否已安装 `any2agy-manager`（原生管理器，仓库：`https://github.com/GuestRyan/any2agy-manager`）。若本地尚未安装，**必须先向用户提问确认是否一起安装 `any2agy-manager`**，获得同意后再一并安装，不要跳过询问也不要私自静默安装。

## 开发者对接

主要目录：

```text
plugin.json                     插件清单（v1.2.0）
native-panel.json               原生面板注册信息（id: xiaojiang）
mcp_config.json                 MCP 启动配置
assets/skins/                   25 张透明 WebP 皮肤（含双层猫叠层）与 roles.json
assets/media/                   00–04 双段 MP3 音效（共 10 个文件）
assets/fonts/                   离线 Google Sans Flex 字体
assets/xiaojiang-widget-core.js 悬浮挂件核心脚本
assets/xiaojiang-rhythm.js      音乐律动控制脚本
lib/                            额度、词元、事件监听、桌面悬浮管理与本地路由逻辑
desktop-tauri/                  Windows 独立桌面悬浮窗口工程
dist/mcp-server.mjs             MCP 服务（3 个工具与设置页资源）
dist/native-rpc-bridge.mjs      本机回环 JSON-RPC 通信桥
dist/xiaojiang-app.html         双栏实时同步设置页（< 64 KB）
sidecars/xiaojiang/             后台悬浮服务（无网页界面）
tests/                          单元与集成测试
```

提供的 MCP 工具：

- `xiaojiang_open_widget`：打开小江挂件设置页，并返回当前状态快照。
- `xiaojiang_balance_status`：查询 5 小时与本周额度、今日词元和挂件运行状态。
- `xiaojiang_http_bridge`：供设置页通过 MCP 访问本机 `/xiaojiang/*` 接口（只放行这个前缀）。

常用校验命令：

```powershell
npm run check
npm test
```

版本与许可：日常小改动只递增最后一位 `patch`；改动 `minor` 或 `major` 需要先确认。本项目使用 **MIT + NO CLAUDE License (MITNC-1.0)**（SPDX: `LicenseRef-MITNC-1.0`），完整条款见 [LICENSE](LICENSE)。
