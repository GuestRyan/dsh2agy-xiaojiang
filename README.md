# dsh2agy-xiaojiang（小江挂件 `v1.2.0`）

一个放在桌面角落、给 Google Antigravity 用的悬浮小挂件。不用装任何第三方依赖，单独装上就能跑，配合 `any2agy-manager` 也能直接收进原生面板里管理。

作者：`GuestRyan`

## 核心功能

- **一眼看清额度和词元**：底部状态条每 30 秒刷新一次 5 小时剩余额度、本周剩余额度和今日词元用量（可在「词元」和 `K/M/B toks` 之间切换）。外环看 5 小时、内环看本周，5 小时数字加粗，百分比会随剩余量从绿、蓝、黄一路变红，低于 5% 时轻轻闪烁提醒。
- **点一下就能强刷**：点击角色本体或底部状态条可以立刻刷新额度，刷新时状态条会柔和闪烁提示。默认有 15 秒冷却时间，防止手滑连点；你可以在 0–300 秒之间自己调。
- **会跟着干活节奏换表情，还能报子代理数**：内置 20 张透明 WebP 皮肤，总量不到 2.0 MB。「默认」皮肤有 13 帧表情，覆盖待机、思考、流式打字、干饭执行、等待确认、后台托腮、蜂群子代理计数、上下文压缩整理、网络重试、额度耗尽、伤心报错、完成后开心与轻戳；子代理或蜂群成员运行时会在右下小白牌实时显示数量（超过 99 显示 `99+`），而且所有帧都与底部额度条居中校准，切换不跳位置；`yo` 皮肤有 5 帧。按下去有 Q 弹回弹手感，透明区域和滚轮都直接穿透，不挡你点后面的东西。
- **发夹能看出当前模型和思考档位**：Gemini 系列模型会在小江头上挂出对应的元素发夹（`H` / `He` / `C` / `Ne` / `Ar`），旁边带上思考档位信号条；切到 Orchestrator 模式时文字会变成金色。任务进行时锁定发夹显示，避免误切下拉框导致画面乱跳。
- **解耦版「猫骑江」叠层联动**：如果同时装了 `any2agy-manager`，派发子任务时独立的 Gemini 猫叠层会自动骑到小江头上，底层的 13 帧表情照常切换；没装面板也没关系，安静待着就是。
- **音效和气泡都能自己折腾**：内置 5 组按压/抬起双段 MP3 音效（`00 默认`、`01 卡林巴`、`02 卵石`、`03 轻扣`、`04 马林巴`），也能上传自己的 WAV/MP3/OGG 来裁剪、建组、置顶或删除。常驻思考泡泡、文案和配图都留着自由编辑的入口（内置气泡图默认留空）。
- **好找又跟主题的设置页**：右键菜单只留 7 项常用的和「更多设置」，菜单、弹窗和双栏设置页都会自动跟着 Antigravity 的明暗主题走。改完设置后，挂件和设置页会立刻同步。

## 安装方式

1. 将本仓库完整复制到 Antigravity 插件目录（Windows 下通常为 `%USERPROFILE%\.gemini\config\plugins\dsh2agy-xiaojiang`，其他系统为 `~/.gemini/config/plugins/dsh2agy-xiaojiang`）。
2. 确保本地 Node.js 版本不低于 `20`，重启 Antigravity 或重载插件服务即可看到挂件。
3. 运行时数据默认放在 `~/.gemini/antigravity/plugin_data/dsh2agy-xiaojiang`，如需换位置，设置环境变量 `AGY_XIAOJIANG_DATA_DIR`。
4. 如果你装了 `any2agy-manager`，插件会自动读取仓库里的 `native-panel.json` 并接入面板管理。

## 开发者对接

主要目录：

```text
plugin.json                   插件清单（v1.2.0）
native-panel.json             原生面板注册信息（id: xiaojiang）
mcp_config.json               MCP 启动配置
assets/skins/                 20 张 WebP 皮肤（含猫叠层）与 roles.json
assets/media/                 00–04 双段 MP3 音效（共 10 个文件）
assets/fonts/                 离线 Google Sans Flex 字体
assets/xiaojiang-widget-core.js  悬浮挂件核心脚本
lib/                          额度、词元、事件监听、路由与桌面悬浮窗口逻辑
dist/mcp-server.mjs           MCP 服务（3 个工具与设置页资源）
dist/native-rpc-bridge.mjs    本机回环共享 JSON-RPC 桥
dist/xiaojiang-app.html       双栏实时同步设置页（< 50 KB）
sidecars/xiaojiang/           后台悬浮服务（无网页界面）
tests/                        单元与集成测试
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
