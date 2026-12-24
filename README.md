<div align="center">

# OmniPage Bridge

**多模态 F12 浏览器 AI 侧边栏助手 & 本地桌面端 / CLI Agent 桥接器**

*视觉画面 + 按需 F12 DOM 空间对齐 —— 让本地前沿 AI 客户端直接「看见」并操作你正在浏览的网页*

[![Version](https://img.shields.io/badge/version-v0.2.2-blue)](https://github.com/Jaxmy/omni-browser-bridge/releases)
[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11-0078D6)](https://github.com/Jaxmy/omni-browser-bridge/releases)
[![Browser](https://img.shields.io/badge/browser-Edge%20%7C%20Chrome-4285F4)](https://github.com/Jaxmy/omni-browser-bridge)
[![MCP](https://img.shields.io/badge/MCP-Streamable%20HTTP%20%2B%20Stdio-orange)](https://modelcontextprotocol.io/)

</div>

---

## 目录

- [简介](#简介)
- [功能特性](#功能特性)
- [组件构成](#组件构成)
- [关键技术](#关键技术)
- [环境依赖](#环境依赖)
- [安装](#安装)
- [使用方法](#使用方法)
- [注意事项与限制](#注意事项与限制)
- [测试结果](#测试结果)
- [当前版本与路线图](#当前版本与路线图)
- [参与贡献](#参与贡献)
- [许可证](#许可证)

## 简介

**OmniPage Bridge** 是面向 **Microsoft Edge** 与 **Google Chrome**（Chromium MV3）的开源多模态 AI 浏览器插件与本地桥接守护进程。

它将浏览器当前页面的**实时视觉画面、F12 按需 DOM/AXTree 结构、鼠标光标/自由圈选/划词上下文**进行像素级空间对齐，通过本地安全守护进程（`127.0.0.1:18971`）与 **MCP（Model Context Protocol）** 桥接至你本机运行的桌面端 AI 客户端、CLI Agent 或通用多模态 API：

- **复用已有订阅**：直接桥接本机已登录的 **Antigravity 桌面端 / CLI**、**Claude Code**、**Codex 桌面端 / CLI**，无需重复购买昂贵 API；
- **通用多模态 API**：也支持直连 **Google Gemini API**（含 Gemini 3.8 Live 实时语音）、**OpenAI API**（GPT-4o / Audio）及任意 **OpenAI 兼容多模态端点**（Qwen-Omni、OpenRouter 等）；
- **双向实时读写页面**：不仅能在侧边栏提问、解读圈选区域、生成带原文锚点的交互式思维导图，还可由 AI 通过 12 个 `browser_*` MCP 工具按需高亮元素、跳转原文、原地修改（支持一键撤销）、归档快照与受控模拟交互。

## 功能特性

| 能力 | 说明 |
|---|---|
| 双模式后台桥接 | 支持 **本地直连**（Antigravity 桌面端/CLI、Claude Code、Codex 桌面端/CLI）与 **多模态 API**（Gemini / OpenAI / 兼容端点），首次通过全屏下拉向导选定并自动拉起服务，配置永久记忆 |
| 动态模型同步 | 可选模型列表自动与后台 API（`/v1beta/models`、`/models`）或本机桌面端/CLI 配置同步更新，支持手动一键刷新 |
| 历史对话与上下文去重 | 在 `⚙` 下拉菜单中内置历史对话管理（查看/切换恢复/删除/新建）；默认延续同一对话上下文，同会话不再重复发送系统提示词与冗余整页 DOM，大幅节省 Token |
| 视觉 + F12 按需权限 | 三级按需挂载（`Level 0` 无提示条 DOM/视觉对齐 → `Level 1` 按需挂载 `chrome.debugger` 空闲自动释放 → `Level 2` 与原生 F12 开发者工具安全共存） |
| 悬浮球一键圈选与语音 | **短按悬浮球**开启/停止语音交互；**长按 0.3s（环形进度）或右键**直接进入无灰色滤镜、无顶部遮挡条的自由圈选模式 |
| 完整桌面端级排版 | 侧边栏内置完整 GFM 渲染引擎：表格（含对齐与横向滚动）、嵌套有序/无序列表、引用块、GitHub Alerts、带一键复制的代码块及可交互 `[E1]` 原文引用胶囊 |
| 网页主色自适应 UI | 基于 OKLCH 色彩空间实时采样当前网页主色，自动合成护眼防眩光深/浅色侧边栏，消除深色网页配纯白侧边栏的视觉割裂 |
| Windows 零弹窗静默运行 | 内置编译为 Windows GUI 子系统（`/target:winexe`）的静默 Native Host 启动器，彻底杜绝打开侧边栏时反复闪现黑色命令行窗口 |

## 组件构成

```text
omni-browser-bridge/
├── packages/
│   └── shared/                 # 跨端共享协议、12 个 browser_* 工具 Zod Schema、OKLCH 配色与安全鉴权
├── apps/
│   ├── bridge-daemon/          # 本地守护进程（127.0.0.1:18971）：WS Hub、MCP Server、会话存储、动态模型同步
│   │   ├── src/agents/         #   Antigravity 桌面端 / agy / Claude Code / Codex 适配器
│   │   ├── src/mcp/            #   Streamable HTTP (/mcp) + Stdio Proxy
│   │   ├── src/models/         #   后台 API / 本地客户端动态模型同步
│   │   └── src/voice/          #   通用多模态 API / Gemini 3.8 Live / Windows 本地语音引擎
│   └── extension/              # Chromium MV3 浏览器扩展（Edge + Chrome）
│       ├── src/background/     #   Service Worker、按需 CDP 管理器、MV3 长连接保活
│       ├── src/content/        #   Closed Shadow DOM 悬浮球、无滤镜圈选器、4 元组容错定位与 UndoStack
│       ├── src/offscreen/      #   16kHz 麦克风降采样 / 24kHz 语音播放 / Set-of-Mark 视觉叠加
│       └── src/sidepanel/      #   1:1 Antigravity 风格侧边栏、GFM 渲染器、交互式思维导图、引导向导
├── scripts/
│   ├── NativeHostLauncher.cs   # Windows 零弹窗静默 Native Host 启动器源码
│   ├── install-native-host.ps1 # 源码仓开发态安装脚本
│   ├── package-win-release.ps1 # Windows 独立发布包打包脚本（输出至 release/）
│   └── sync-antigravity-ls.mjs # Antigravity 桌面端端口自动同步 Hook
└── tests/                      # Vitest 单元测试 + Playwright 真实扩展 E2E 测试
```

## 关键技术

1. **视觉与 DOM 空间联合对齐**：Content Script 采集视口可见交互元素并生成 `[E1]..[En]` 编号与 DPR 归一坐标，结合 `captureVisibleTab` 与 Offscreen Canvas 生成 Set-of-Mark 视觉叠加图与圈选裁剪图，使模型同时具备像素级视觉感知与精确 DOM 引用能力。
2. **三级按需 F12 权限（On-Demand CDP）**：日常阅读与高亮走 `Level 0`（零黄色调试提示条）；仅在需要深层 AXTree / MHTML 快照 / 真实鼠标键盘模拟时按需挂载 `Level 1` 并在空闲后自动释放；若用户已打开原生 F12 开发者工具则自动降级至 `Level 2` 共存而不抢占焦点。
3. **纵深安全边界**：
   - 本地桥接强制绑定 `127.0.0.1` + 64 位随机 Bearer Token + 严格扩展 `Origin` 白名单，防止网页 DNS Rebinding 或本地端口探测；
   - 网页内容统一包裹在 `<UNTRUSTED_PAGE_CONTENT>` 隔离边界内防 Prompt Injection；
   - 支付/银行/核心登录域与密码输入框强制拦截自动模拟交互，普通页面交互操作需用户显式二次确认，所有 DOM 修改支持 `UndoStack` 一键回滚。
4. **MV3 防休眠保活**：侧边栏打开期间维持 `sidepanel-keepalive` 长连接端口与 18 秒心跳，配合 `chrome.storage.session` 毫秒级热重连，避免 Chromium MV3 Service Worker 30 秒空闲休眠导致的追问断联。

## 环境依赖

- **操作系统**：Windows 10 / Windows 11（x64，当前发布包针对 Windows 制作）
- **浏览器**：Microsoft Edge 或 Google Chrome（支持 MV3 SidePanel）
- **Node.js**：[Node.js 18+](https://nodejs.org/)（需确保 `node` 已加入系统 `PATH`）
- **AI 后台（任选其一即可）**：
  - 本机已安装并登录的 **Antigravity 桌面端** / **Claude Code** / **Codex**；
  - 或任意支持多模态的 **Gemini / OpenAI / OpenAI 兼容 API Key**。

## 安装

### 方式一：使用 Windows 独立发布包（推荐）

1. 前往 [Releases](https://github.com/Jaxmy/omni-browser-bridge/releases) 下载最新的 `OmniPage-Bridge-v0.2.2-win-x64.zip`；
2. 解压到一个**固定目录**（例如 `D:\Tools\OmniPage-Bridge`，**安装后请勿随意移动或删除该目录**）；
3. 双击目录中的 **`一键安装.bat`**（或在 PowerShell 中执行 `.\scripts\install-win.ps1`）：
   - 自动安装静默 Native Host 启动器至 `%USERPROFILE%\.omni-bridge\`；
   - 为 Edge 与 Chrome 注册本地消息通道；
   - 自动写入 Antigravity / Claude / Codex 的 MCP 配置与桌面端同步 Hook；
   - 静默启动本地 Bridge Daemon（`127.0.0.1:18971`）；
4. 加载浏览器扩展：
   - 在 Edge 打开 `edge://extensions`（或在 Chrome 打开 `chrome://extensions`）；
   - 开启 **「开发人员模式」**；
   - 点击 **「加载解压缩的扩展」**，选择解压目录下的 **`extension`** 文件夹即可。

### 方式二：从源码构建

```powershell
git clone https://github.com/Jaxmy/omni-browser-bridge.git
cd omni-browser-bridge

# 安装依赖并全量编译（PowerShell 建议使用 npm.cmd）
npm.cmd install
npm.cmd run build

# 注册本地 Native Host 与 MCP
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/install-native-host.ps1

# 如需自行打包 Windows 独立发布包（输出至 release/）
npm.cmd run package:win
```

随后在 Edge / Chrome 扩展页加载 `apps/extension/dist` 目录即可。

## 使用方法

### ① 首次引导：选择后台与模型
点击浏览器工具栏中的 **OmniPage Bridge** 图标打开右侧边栏：
- 顶部切换 **「本地直连」** 或 **「多模态 API」**；
- 在下拉选单中选择后台服务与默认模型（支持点击 `↻ 同步模型` 实时拉取最新模型列表）；
- 点击 **「确认并连接进入对话」**。若所选桌面端未启动，插件将自动尝试拉起；链路验证通过后进入聊天窗口并永久记住该配置。

### ② 常用交互与快捷键

| 操作 / 快捷键 | 功能说明 |
| :--- | :--- |
| 鼠标划选网页任意文本 | 输入框上方实时显示 `已划选` 上下文胶囊，直接输入问题即可精准解读选中内容 |
| **悬浮球短按** / `Alt + V` | 开启或关闭实时语音输入 |
| **悬浮球长按 0.3s 或右键** / `Alt + Q` | 一键开启无滤镜自由圈选，松手后联合截图与 DOM 发起解读 |
| 对话中直接下达任务 | 如「生成思维导图」「高亮并解释核心术语」「把这段翻译并原地替换」，由模型自动调用对应工具 |
| 点击回答中的 `[E1]` 胶囊 | 悬停高亮页面对应元素，点击自动滚动定位至原文位置 |
| 右上角 **`+`** | 保存当前对话至历史记录，并开启全新会话 |
| 右上角 **`⚙`** | 历史对话记录管理（切换/续聊/删除）、切换后台、配置 API Key、重新打开全屏引导页、一键撤销页面修改、保存页面离线快照 |

### ③ 卸载清理
- 双击发布包中的 **`卸载清理.bat`**（或执行 `scripts/uninstall-win.ps1`）停止后台进程并移除浏览器 Native Host 注册表项；
- 在浏览器扩展页移除 **OmniPage Bridge**；
- 如需彻底删除本地历史会话、认证 Token 与快照，手动删除 `%USERPROFILE%\.omni-bridge` 目录即可。

## 注意事项与限制

- **解压目录请保持固定**：Native Messaging Host 与 MCP 配置指向解压目录中的 `daemon/` 路径；如移动了目录，请重新双击一次 `一键安装.bat`。
- **浏览器系统受限页不可读写**：`chrome://`、`edge://`、扩展商店页受 Chromium 安全沙箱保护，无法注入悬浮球与读取 DOM（PDF/重 Canvas 页面圈选时会自动降级为截图选区模式）。
- **Antigravity 桌面端首次连接**：请确保本机已打开并登录 Antigravity 桌面端（若自动启动后未检测到本地端口，在桌面端打开任意对话触发一次同步 Hook 后点击「重试连接」即可）。
- **语音权限**：首次使用麦克风时会弹出扩展授权标签页，点击「允许」并确认系统默认麦克风未静音即可；中文实时听写依赖浏览器语音识别或已配置的多模态 API。
- **隐私与本地安全**：所有 API Key、会话历史、页面截图与认证 Token 均仅保存在本机 `%USERPROFILE%\.omni-bridge\` 目录，不经过任何第三方中转服务器；请勿将 `%USERPROFILE%\.omni-bridge\auth.json` 分享给他人。
- **跨平台说明**：当前 v0.2.0 发布包与静默启动器优先针对 Windows 10/11 优化，macOS / Linux 一键安装包将在后续版本提供。

## 测试结果

- **类型检查**：`packages/shared`、`apps/bridge-daemon`、`apps/extension` 全量 `tsc --noEmit` 零错误通过；
- **单元测试**：`npm.cmd run test:unit` 共 **17/17** 项全部通过（覆盖 OKLCH 配色对比度、安全鉴权 Origin/Bearer 校验、高危域拦截、4 元组元素定位、Daemon HTTP/WS 路由、MCP 工具调用与跨重启 `page-bindings.json` 页面绑定持久化）；
- **独立发布包冒烟**：已验证 `OmniPage-Bridge-v0.2.0-win-x64` 脱离源码仓与 `devDependencies` 后独立启动 `/health`、`OPTIONS 204` CORS 预检、`/api/backend/ensure-ready`、`/api/sessions`、`/api/models` 全部正常。

## 当前版本与路线图

**当前版本：v0.2.2**

已实现：Edge/Chrome MV3 侧边栏与按需显隐悬浮球、发光六边形科技感 Logo UI、三级按需 F12 CDP、Antigravity 桌面端自愈重连（`PreInvocation` 实时端口同步 + 官方 `agy` 共享引擎无缝兜底）、CLI 极速应答优化（按需视觉截屏 + 禁用冗余技能展开 + 精简上下文）、通用 `page-bindings.json` 跨重启网页-历史对话绑定与手动切换记忆、动态模型同步、完整 GFM 表格与嵌套列表渲染、Windows 零弹窗静默独立发布包。

**后续规划：**

| 版本 | 计划 |
|---|---|
| v0.3.0 | macOS / Linux 一键安装与静默启动器支持；更多本地 Agent 客户端接入 |
| v0.4.0 | 跨标签页多页面联合对比分析；思维导图导出（Markdown / PNG / XMind） |
| v0.5.0 | 离线会话全文检索；自定义快捷键与提示词模板管理 |

## 参与贡献

欢迎提交 Issue 与 Pull Request。提交前请确保：

1. `npm.cmd run build`、`npm.cmd run typecheck`、`npm.cmd run test:unit` 全部通过；
2. 不提交任何密钥、`.env`、本地路径或运行态产物（`.gitignore` 已覆盖）。

## 许可证

本项目基于 [MIT License](LICENSE) 开源。

---

<div align="center">

**OmniPage Bridge** —— 让本地 AI 直接「看见」并协作操作你的浏览器 · [Issues](https://github.com/Jaxmy/omni-browser-bridge/issues) · [Releases](https://github.com/Jaxmy/omni-browser-bridge/releases)

</div>
