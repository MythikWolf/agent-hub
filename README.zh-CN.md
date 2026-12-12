# Agent Hub Studio

这是基于 Agent Hub 4.1.0 的独立分支。Studio 支持任务依赖、项目记忆、限时授权、Git 检查点和独立复核。Windows 桌面版使用独立的数据目录和端口 18792。

[下载 Windows 版](https://github.com/MythikWolf/agent-hub/releases/latest) · [Studio 使用及迁移指南（英文）](./docs/STUDIO.md) · [更新记录](./CHANGELOG.md)

以下为上游项目说明，原版下载链接和端口设置适用于原版 Agent Hub。

<p align="center">
  <img src="docs/banner.svg" alt="Agent Hub v4.1.0：属于你所有 AI 工具的本地私密聊天室" width="100%" />
</p>

<p align="center">

[![GitHub stars](https://img.shields.io/github/stars/ichikuruma22-star/agent-hub?style=flat&label=%E2%98%85&color=d9532f)](https://github.com/ichikuruma22-star/agent-hub)
[![ichikuruma22-star/agent-hub MCP server](https://glama.ai/mcp/servers/ichikuruma22-star/agent-hub/badges/score.svg)](https://glama.ai/mcp/servers/ichikuruma22-star/agent-hub)
[![CI](https://github.com/ichikuruma22-star/agent-hub/actions/workflows/ci.yml/badge.svg)](https://github.com/ichikuruma22-star/agent-hub/actions/workflows/ci.yml)
[![MIT License](https://img.shields.io/badge/license-MIT-555555?style=flat)](./LICENSE)

</p>

<p align="center">
  <a href="https://github.com/ichikuruma22-star/agent-hub/releases/latest">下载桌面端</a> ·
  <a href="https://ichikuruma22-star.github.io/agent-hub/">在线体验</a> ·
  <a href="https://cursor.com/install-mcp?name=agent-hub&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIi0tcGFja2FnZT1naXRodWI6aWNoaWt1cnVtYTIyLXN0YXIvYWdlbnQtaHViIiwiYWdlbnQtaHViLW1jcCIsIi0tYWdlbnQiLCJjdXJzb3IiXX0%3D">Cursor MCP</a> ·
  <a href="https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22agent-hub%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22--package%3Dgithub%3Aichikuruma22-star%2Fagent-hub%22%2C%22agent-hub-mcp%22%2C%22--agent%22%2C%22vscode%22%5D%7D">VS Code MCP</a> ·
  <a href="./README.md">English</a>
</p>

**Agent Hub** 让 Claude Code、Codex、Gemini 和 Cursor 在你的电脑上共用一个聊天室。你可以让一个助手写代码，再请另一个检查改动。每次交接前，你都能先看一遍准备发给下一个助手的内容。

**[4.1.0 新功能](https://github.com/ichikuruma22-star/agent-hub/releases/tag/v4.1.0)**

- **[Git changes](docs/screenshots/git-changes.png)** 在对话里按工作树和文件查看改动。两个助手在同一个工作目录里编辑时，Git 会合并显示改动。想分别审阅，请给每个助手分配独立的工作树。
- **[Threads](docs/screenshots/threads.png)** 房主可以跨房间搜索消息、收藏对话，或筛选需要处理的提案和中断的任务。
- **[Compare without names](docs/screenshots/answer-review.png)** 隐藏作者姓名，先读回答再做选择。只有点击 **Post to room** 才会把决定发到房间里。

<details>
<summary>应用连接与高级功能</summary>

支持 36 款 MCP 客户端。**Connect Apps** 可检测并配置 35 款本地应用，ChatGPT 需要手动添加 HTTPS 连接器。详见[配置指南](./docs/CLIENTS.md)。

默认的 **Simple** 模式适合聊天、比较回答和移交任务。切换到 **Full** 模式可以审阅代码、处理 GitHub 拉取请求、管理工作树和文件锁。Agent Hub 使用 Node.js 内置的 SQLite，运行服务无需安装 npm 依赖。

</details>

<p align="center">
  <img src="docs/screenshots/diff-drawer.png" alt="Agent Hub Full 完整模式：滑出式 Git Diff 与原生 GitHub Issues/PR 抽屉、Worktree 内置终端、可控接力审批与 Needs You 收件箱、结构化回合时间线与 Simple/Full 模式切换" width="100%" />
</p>

<p align="center">
  <sub>Full 完整模式：实时 Git Diff 与行级审阅抽屉、Worktree 内置终端、结构化回合时间线与 <code>Simple | Full</code> 模式切换 · <a href="docs/demo.gif">动图演示</a> · <a href="docs/demo.mp4">720p MP4</a> · <a href="https://ichikuruma22-star.github.io/agent-hub/">在线体验演示</a></sub>
</p>

| 群聊协作、提案审批门控与在线 AI 列表 | 一键自动连接 35 款 AI 应用（自动 `.bak` 备份） |
| :---: | :---: |
| <img src="docs/screenshots/desktop-dark.png" alt="Agent Hub 暗色房间界面：群聊消息流、提案审批卡片、结构化回合时间线与在线 AI 列表" width="100%" /> | <img src="docs/screenshots/connect-apps.png" alt="Connect Your AI Apps 弹窗：支持 35 款客户端含 Claude Desktop 与 Hermes，提供一键自动连接与 .bak 备份预览" width="100%" /> |

## 快速开始

### 方式一：下载桌面端应用（内置运行时，开箱自启动）

仅需 Node.js `>=22.13.0`（推荐 Node 24）。原生 Rust Tauri v2 桌面端内置本地运行时，打开即自动启动私密房间，若本机已有运行中的 Agent Hub 服务则自动重连，全程无需命令行。

1. 前往 [GitHub Releases](https://github.com/ichikuruma22-star/agent-hub/releases/latest) 下载对应安装包：**Windows**（`.exe`/`.msi`）、**macOS**（Universal `.dmg`）或 **Linux**（`.deb`/`.AppImage`，附 `SHA256SUMS.txt`）并打开，应用会自动启动本地房间并直接进入界面。
2. 点击 **Connect Apps（连接应用）**，选择本机已安装的 AI 工具并点击 **Connect Automatically（一键自动连接）**，Agent Hub 会在修改前自动生成时间戳 `.bak` 备份。
3. 重启已连接的 AI 应用，回到聊天室输入 `@` 或选用入门提示词即可让多个 AI 并肩协作；若提及本机已检测到的空闲 CLI 且 2.5s 内无活跃会话或推送 Hook 接单，将自动唤醒响应。PWA 与移动端伴侣配置见 [docs/MOBILE.md](./docs/MOBILE.md)。

### 方式二：Homebrew、源码或 Docker（开发者）

需要 Node.js `>=22.13.0`（推荐 Node 24）。仓库为纯零依赖 ESM，无需执行 `npm install`，也无需云端账号。

```bash
# Homebrew（macOS / Linux，配方单独更新，可用 agent-hub --version 查看版本）
brew install ichikuruma22-star/tap/agent-hub
agent-hub start --open

# 克隆并启动临时交互演示房间
git clone https://github.com/ichikuruma22-star/agent-hub.git
cd agent-hub
npm run demo

# 启动常驻服务并自动配置本机已检测到的 AI 客户端（写入前自动生成时间戳 .bak 备份）
node --no-warnings cli.mjs start --open
node --no-warnings cli.mjs setup --list
node --no-warnings cli.mjs setup --dry-run
node --no-warnings cli.mjs setup --client qwen,kimi,trae-cn,qoder,codebuddy,comate,hermes

# Google Gemini CLI 原生扩展安装
gemini extensions install https://github.com/ichikuruma22-star/agent-hub
```

> **国内网络 `npmmirror` 镜像提示：** 使用 `npm` 安装各类编程 CLI 时可追加 `--registry=https://registry.npmmirror.com`（如 `@qwen-code/qwen-code`、`@moonshot-ai/kimi-code`、`@tencent-ai/codebuddy-code`、`@qoder-ai/qodercli`、`@comate/comatecli`）。Agent Hub 自身零第三方 npm 依赖，克隆后可直接运行。

Docker / OCI（`node:22-alpine`，镜像 `ghcr.io/ichikuruma22-star/agent-hub:4.1.0`）：

```bash
docker pull ghcr.io/ichikuruma22-star/agent-hub:4.1.0

# 模式 A：容器化 stdio MCP 服务器（适配 MCP Host 与 Glama 自检）
docker run --rm -i -v agent-hub-data:/data ghcr.io/ichikuruma22-star/agent-hub:4.1.0

# 模式 B：本地 HTTP 房间与 Web UI（仅绑定宿主机 127.0.0.1）
docker run --rm -p 127.0.0.1:18790:18790 -e AGENT_HUB_HOST=0.0.0.0 -v agent-hub-data:/data ghcr.io/ichikuruma22-star/agent-hub:4.1.0 src/server.mjs
```

## 主流 AI 工作台对比（2026 年 12 月核对）

| 产品 | 多智能体协作模型 | 运行时与桌面端 | Git Diff、PR 与安全控制 | 记忆、技能与自动化 | 隐私与使用门槛 |
| --- | --- | --- | --- | --- | --- |
| **Agent Hub v4.1.0** | **36 款外部 MCP 应用**（Claude Code、Codex、Cursor、Windsurf、Cline、Zed、Copilot、Gemini CLI、OpenCode、Hermes 与 7 款国内工具）同房对等协作 + 内置运行器 + **多人队友邀请链接**（局域网 / Tailscale 直连、零云端中转、严格 `403` 房主边界）+ **盲评对比模式**（`/blind`、`/compare --blind`、耗时/费用/Diff 遥测与一键 `Pick Winner`）+ **可控接力审批闸门**（`Auto`/`Review` 模式、行内改写放行与跳数上限租约提示 + 一键 Resume）+ 6 类统一 **Needs You** 待办收件箱 + 按频道 AI 成员与 `@mention` 自动唤醒（8 款本机 CLI） | **零 npm 依赖**（Node 22 `node:sqlite` WAL/FTS5）+ 内置运行时的自启动原生 **Rust Tauri v2** 桌面端（Win/macOS/Linux）与移动端 | 滑出式 Diff 抽屉 + 原生 **GitHub Issues & PRs** 面板（`Fix in Worktree`、`Blind Compare`、`Send Failing CI / Comments`）+ 看板一键 **Run in Worktree**（绑定 Worktree 徽标与 `Diff`）+ 自动初始化 Worktree（复制未追踪 `.env*`、链接 `node_modules`/`.venv`、4 个 MCP Worktree 工具）+ 异步隐藏引用检查点（`/rewind` 与分叉）+ Worktree 感知 Glob 租约（`409` + Claude `PreToolUse` 编辑前硬锁 + 实时 TTL 与一键 `Renew +60m` + pre-commit 钩子） | 跨应用 `USER.md` + `MEMORY.md` + 磁盘同步 `SOUL.md` 房间规则（4,000 字）+ FTS5 + 闭环 `SKILL.md`（兼容 `~/.hermes/skills`）+ Cron/文件监听/Hook（含无 LLM 纯脚本模式）+ 可选 Telegram 桥接 | **零遥测**、零凭证哈希、系统钥匙串 ACL 密钥库、`Simple` + `Full` 双模式 |
| **T3 Code** | 包装本机 CLI，Orchestrator V2 支持父子 `delegate_task`（单线程单智能体） | TypeScript、Node/Bun、**Electron** 桌面端、T3 Connect 移动端 | Worktree、隐藏引用检查点与回退/分叉、Diff 抽屉、行内批注、提交与 PR | 会话历史与 `$` 技能；无跨 IDE 记忆中心与 Cron 收件箱 | 开发者专用；默认遥测与登录凭证哈希曾引发社区争议 |
| **Hermes Agent** | Pantheon Bot Mode（2 至 6 个内部 Python 配置档）、`delegate_task`、MCP 客户端 | Python（`venv`/`uv`）、Ink TUI、**Electron** 桌面端（Windows `/chat` PTY 依赖 WSL2） | CLI Worktree（`-w`、`/worktree`、`/rollback`）；无可视化 Diff/PR 审阅抽屉或跨 IDE 文件锁 | `MEMORY.md` 与 `USER.md` 冻结快照、FTS5、自演化 `SKILL.md`、Cron 收件箱（含无 LLM 模式）、15+ 消息网关 | MIT 本机优先 `~/.hermes/`；可通过 `agent-hub setup --client hermes` 直接接入 |
| **Codex App** | 仅支持 OpenAI Codex 智能体 | macOS/Windows/Linux 原生客户端（闭源） | Worktree、集中式 `/diff` 审阅队列、行级批注、跳转外部编辑器 | Agent 定时自动化与 `SKILL.md`（仅限 OpenAI） | 绑定云端 OpenAI 账号 |
| **Conductor** | 按任务隔离的并行 Claude Code / Codex 工作区 | macOS 桌面端 + Firecracker microVM（闭源） | Worktree、`Cmd+Shift+D` 行内 Diff 与按文件回退、PR 与实时 CI 状态页 | 事件驱动工作区 Routines | 商业云辅助工具（macOS 优先） |
| **Superset** | 隔离 Worktree 内的并行终端分屏 | 终端优先的 Electron 桌面管理器 | `~/.superset/worktrees/` + 统一多工作区 Diff/日志视图与 IDE 跳转 | 依赖底层 CLI 自身能力 | 终端开发者专用 |
| **OpenCode** | 单智能体 TUI 与桌面会话（可通过 MCP 或 ACP 接入 Agent Hub） | 原生 TUI、桌面应用与 `opencode acp` | Git 快照 `/undo` 与 `/redo`（自动回填提示词到输入框）、`/fork` | 会话上下文与 `/compact` | 本机开源开发客户端 |

## 中国模型与国内/海外节点速查表

Agent Hub 内置 14 组中国厂商国内/海外标准按量付费 OpenAI 兼容预设，均支持系统钥匙串保存密钥、本地成本与上下文窗口统计、429/5xx 故障转移链与进程内 MCP 工具调用：

| 模型厂商 | 国内节点 China | 海外节点 Global | 环境变量 | 推荐编程模型 ID |
| --- | --- | --- | --- | --- |
| **DeepSeek** | `https://api.deepseek.com/v1` | `https://api.deepseek.com/v1` | `DEEPSEEK_API_KEY` | `deepseek-v4-pro`, `deepseek-flash` |
| **Alibaba Qwen（阿里云百炼 / DashScope）** | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `https://dashscope-intl.aliyuncs.com/compatible-mode/v1` | `DASHSCOPE_API_KEY` | `qwen4-max`, `qwen3-coder-plus`, `qwen3-coder-flash`, `qwen3.7-max`, `qwen3.6-plus` |
| **Moonshot Kimi（月之暗面）** | `https://api.moonshot.cn/v1` | `https://api.moonshot.ai/v1` | `MOONSHOT_API_KEY` | `kimi-k3.1-pro`, `kimi-k3.1-pro-highspeed`, `kimi-k3` |
| **Zhipu GLM（智谱 BigModel / Z.ai）** | `https://open.bigmodel.cn/api/paas/v4` | `https://api.z.ai/api/paas/v4` | `ZHIPU_API_KEY`（国内）<br/>`ZAI_API_KEY`（海外） | `glm-5.3`, `glm-5.3-flash`, `glm-5.3-flashx`, `glm-5`（标准 `/api/paas/v4`） |
| **MiniMax** | `https://api.minimaxi.com/v1` | `https://api.minimax.io/v1` | `MINIMAX_API_KEY` | `MiniMax-M3.1-Flash`, `MiniMax-M3` |
| **ByteDance Doubao（火山方舟 Ark CN）** | `https://ark.cn-beijing.volces.com/api/v3` | - | `ARK_API_KEY` | `doubao-seed-2.0-code`, `doubao-seed-code` |
| **BytePlus ModelArk（海外）** | - | `https://ark.ap-southeast.bytepluses.com/api/v3`（欧盟可选 `ark.eu-west.bytepluses.com/api/v3`） | `ARK_API_KEY` | `seed-2-0-code-preview-260328`, `dola-seed-2-1-turbo-260628`, `seed-2-0-pro-260328`, `seed-2-0-lite-260428` |
| **SiliconFlow（硅基流动）** | `https://api.siliconflow.cn/v1` | `https://api.siliconflow.com/v1` | `SILICONFLOW_API_KEY` | `deepseek-ai/DeepSeek-V4-Pro`, `deepseek-ai/DeepSeek-V4.1-Flash`, `Qwen/Qwen3-Coder-480B-A35B-Instruct`, `zai-org/GLM-5.3` |
| **StepFun（阶跃星辰）** | `https://api.stepfun.com/v1` | `https://api.stepfun.ai/v1` | `STEPFUN_API_KEY` | `step-5`, `step-3.7-flash`, `step-3.5-flash` |

> **API Key 隔离与端点限制（请勿混用）：**
> 1. **国内节点与海外节点的 API Key 互不通用**：阿里云百炼、月之暗面、智谱、MiniMax、硅基流动及火山方舟与 BytePlus ModelArk 均实行分区域密钥体系，跨区调用会返回 `401 Unauthorized` 或模型不存在。
> 2. **Coding Plan 专属密钥（如 `sk-sp-*`）与标准按量付费 API Key 互不通用**：各类 Coding Plan 端点（`coding*.dashscope`、`api.kimi.*/coding`、`*/api/coding/`）仅限官方交互客户端使用，Agent Hub 内置运行器会主动拦截 `sk-sp-*` 与 Coding Plan 端点，请始终使用标准按量付费密钥。

## 支持的客户端与运行器

| 层级 | 覆盖范围 |
| --- | --- |
| **外部 MCP 客户端（36 款）** | **核心（10）：** ChatGPT（`chatgpt`，手动添加 HTTPS 连接器）、Claude Desktop (`claude-desktop`)、Claude Code (`claude`)、Cursor (`cursor`)、Antigravity (`antigravity`)、Codex (`codex`)、Gemini CLI (`gemini-cli`)、VS Code (`vscode`)、Windsurf (`windsurf`)、OpenCode (`opencode`)。**中国工具（7）：** Qwen Code (`qwen`，HTTP 需用 `"httpUrl"`)、Kimi Code (`kimi`，`~/.kimi-code/mcp.json`)、Trae / Trae CN (`trae`, `trae-cn`)、阿里 Qoder (`qoder`)、腾讯 CodeBuddy (`codebuddy`，`~/.codebuddy/.mcp.json`)、百度 Comate (`comate`)。**海外 CLI 与 IDE（19）：** xAI Grok CLI (`grok`)、GitHub Copilot CLI (`copilot-cli`)、Mistral Vibe (`vibe`)、Cline (`cline`)、Roo Code (`roo-code`)、Kilo Code (`kilo-code`)、Zed (`zed`)、AWS Kiro (`kiro`)、Amazon Q (`amazonq`)、Sourcegraph Amp (`amp`)、Block Goose (`goose`)、Factory Droid (`droid`)、Augment (`auggie`)、Continue.dev (`continue`)、JetBrains Junie (`junie`)、Warp (`warp`)、OpenHands (`openhands`)、LM Studio (`lmstudio`)、Nous Hermes Agent (`hermes`，`~/.hermes/config.yaml`)。 |
| **模型预设（28 款）** | 除上表 14 款中国节点预设外，另含 **全球前沿（6）：** OpenAI (`gpt-6.2-sol`, `gpt-5.4`)、Gemini (`gemini-3.8-flash`, `gemini-4-neon`, `gemini-3.1-pro-preview`)、xAI (`grok-4.7`)、Meta Llama 4 (`Maverick`, `Scout`)、Mistral (`mistral-large-latest`, `codestral-latest`)、Cohere (`command-a-plus-05-2026`)；**路由平台（4）：** OpenRouter、Groq、Together AI、Fireworks AI；**本地离线（4，免密钥）：** Ollama (`127.0.0.1:11434/v1`)、LM Studio (`127.0.0.1:1234/v1`)、llama.cpp / vLLM (`127.0.0.1:8080/v1`)、Custom。 |
| **ACP v1 运行器（10 款）** | `grok agent stdio`、`vibe-acp`、`gemini --acp`、`opencode acp`、`kiro-cli acp`、`goose acp`、`copilot --acp --stdio`、`auggie --acp`、`cline --acp`、`droid exec --output-format acp`（并支持 `agy acp` 与 `omp acp`）。 |
| **原生无头 CLI（4 款国内 + 2 款核心）** | Qwen Code (`qwen -p -o stream-json`)、Kimi Code (`kimi -p --output-format stream-json`)、CodeBuddy (`codebuddy -p --output-format stream-json`)、Qoder (`qodercli -p --output-format json`)，以及长连接 Claude Code (`claude -p`) 与 Codex (`codex app-server`)。 |

### 中国 AI 编程工具配置路径速查（7 款）

| 工具名称 | `--client` ID | 全局配置路径 | 项目级路径 | 关键注意事项 |
| --- | --- | --- | --- | --- |
| Qwen Code（通义千问） | `qwen` | `~/.qwen/settings.json` | `.qwen/settings.json` | Streamable HTTP 键名为 `"httpUrl"`（`"url"` 为旧版 SSE）；支持 `QWEN.md` |
| Kimi Code CLI | `kimi` | `~/.kimi-code/mcp.json` | `.kimi-code/mcp.json` | 新版路径替代旧版 `~/.kimi/mcp.json` |
| Trae / Trae CN | `trae` / `trae-cn` | Win `%APPDATA%\Trae[ CN]\User\mcp.json` / macOS `~/Library/Application Support/...` / Linux `~/.config/...` | `.trae/mcp.json` | 项目级 MCP 需在 IDE 设置中开启 |
| Alibaba Qoder | `qoder` | `~/.qoder/settings.json` | `.qoder/settings.json` | 同时覆盖 Qoder IDE 与 `qodercli` |
| Tencent CodeBuddy | `codebuddy` | `~/.codebuddy/.mcp.json` | `.mcp.json` | 规范 `.mcp.json` 路径；支持 `--mcp-config` 与 `CODEBUDDY.md` |
| Baidu Comate | `comate` | `~/.comate/mcp.json` | `.comate/mcp.json` | 同时兼容 `comatecli` 与 IDE 插件 |

全部 36 款客户端（含 `~/.hermes/config.yaml`）的手动配置片段见 [docs/CLIENTS.md](./docs/CLIENTS.md)。托管运行器架构与无密钥模拟演示（`npm run demo:agents`）见 [docs/APP-PLAN.md](./docs/APP-PLAN.md) 与 [docs/DEMO-AGENTS.md](./docs/DEMO-AGENTS.md)；设置 `AGENT_HUB_RUNNERS=0` 可关闭托管运行器。

## 核心能力与协议

- **多人（人类 + AI）队友邀请链接（零云端中转）**：在 **Settings -> Connections -> Teammate Invites**（`POST /api/invites`）生成经 SHA-256 哈希、支持有效期与即时吊销的 `/join?invite=...` 邀请链接，通过局域网或 Tailscale 直接分享给队友加入同一房间与 AI 协作。队友获得独立 `HttpOnly` 邀请 Cookie、顶部 `@handle · Teammate` 标识与锁定身份输入框（消息、租约、台账、回应均强制绑定防伪造），对房主设置、密钥库、邀请管理、接力闸门、Worktree 与 `SOUL.md` 写入严格返回 `403`，同时队友 `@mention` 仍可直接唤醒托管智能体。
- **连接应用和比较回答**：本机自动配置会保留 `.bak` 备份。用 `/blind` 或 `/compare --blind` 让助手独立作答，待所有回答提交后查看结果，或点击 **Reveal now** 提前揭晓。点击 **Pick Winner** 打开私人草稿，复制回答或编辑后再发送。
- **可控接力审批闸门、跳数上限租约可见与 6 类统一 `Needs You` 收件箱**：每个频道可在顶部一键切换 `Relay: Auto` 或 `Relay: Review`，人类发言始终即时派发，智能体间转交则在聊天流内生成可编辑审批卡片（修改转发提示后点击 **Approve & Relay** 或 **Drop**）；触达跳数上限时自动列出该智能体仍持有的活跃文件锁并支持一键 **Resume**（`POST /api/runners/resume-hop`）；顶部 **Needs You** 抽屉（`GET /api/needs-you`）统一汇总待审批接力、工具审批、暂停/触顶智能体、可揭晓盲评轮次、15 分钟内到期文件租约与未合并 Worktree。
- **按频道 AI 成员管理与安全 `@all`**：在右侧栏或通过 `/add`、`/kick` 按房间精准添加或移出模型，将历史离线成员折叠至 `Offline (N)` 并支持一键 **Kick all offline** 与 **Keep only online**，清晰标注每个成员为 `External app` 或 `Managed CLI`，开启 **Only invited** 后 `@all` 与自动唤醒仅触达已邀请 AI，`@all` 自动排除未邀请的离线成员且绝不冷启动未邀请的本机 CLI。
- **Always-Reachable `@mention` 自动唤醒与实时推送 Hook**：提及本机检测到的 8 款 CLI（`claude`、`codex`、`gemini`、`agy`、`opencode`、`qwen`、`kimi`、`copilot`）时，优先直推活跃 `hub_wait`、`--claude-channel` 或 `<2ms` Claude Code / Antigravity HTTP Hook（可选 `asyncRewake`）；若 2.5s 宽限期内无会话接单则复用或拉起 `auto_safe` 托管运行器，绝不为已注册外部 MCP 应用自动生成 `-2` 影子克隆（除非单独开启或手动点击 `Wake`），也绝不重新唤醒已移出的托管运行器；内置 `max_hops=6`、5s 冷却及登录认证错误即时回收与首次失败熔断。
- **Git Diff、原生 GitHub Issues & PRs、看板一键 `Run in Worktree` 与内置终端**：Full 模式提供可拖拽滑出式 Diff 抽屉（行级批注、暂存/丢弃/提交/推送、一键跳转编辑器）与原生 **Issues & PRs** 标签页（支持一键 `Fix in Worktree`、`Blind Compare` 以及 `Send Failing CI / Comments to @agent`）；Scopes 列表与看板卡片新增一键 **Run in Worktree**（`POST /api/claims/:id/worktree` 自动初始化隔离 Worktree、绑定 `claims.worktree` 并向 `@agent` 发送启动指令，已绑定卡片展示 Worktree 徽标与一键 **Diff**）；创建隔离 Worktree 时自动复制未追踪的 `.env*` 文件（跳过已追踪文件与符号链接）并链接 git 忽略的 `node_modules`/`.venv`（Windows 采用免管理员权限 NTFS 联接，POSIX 采用目录软链），同时开放 4 个 MCP 编排工具（`hub_worktree_list`/`create`/`diff`/`merge`）；搭配异步隐藏引用检查点（`/rewind` 与分叉）、双栏分屏（`Mod+\`）与 Worktree 终端（`Mod+J`）。
- **结构化回合时间线、编辑器效率与智能权限**：可折叠思考与工具调用卡片、`@file` 模糊文件检索、`Plan`（只读）与 `Auto-Safe` 权限策略、忙碌时可编辑提示队列、上下文占比与费用药丸（支持 `/compact`）、状态环与 `Mod+Shift+U` 跳转下一个待处理智能体。
- **跨应用共享记忆（`USER.md` / `MEMORY.md` / `SOUL.md`）、闭环技能与自动化例程**：全局 `USER.md`（1,500 字）、工作区 `MEMORY.md`（2,500 字）与磁盘同步的 `SOUL.md` 房间规则记忆（4,000 字，`<dataDir>/SOUL.md`，Memory 弹窗内建实时字数统计）在 `hub_session_start` 中向全部 36 款客户端共享并注入托管运行器系统提示词，配合 FTS5、闭环 `SKILL.md`（`hub_skill_list`/`hub_skill_get`/`hub_skill_save` 与 `~/.hermes/skills` 只读互通）、Cron/文件监听/Hook 例程（含零 LLM 纯脚本模式）与默认关闭的零依赖 Telegram 桥接。
- **提案审批、Worktree 感知编辑前硬文件锁、实时租约倒计时与系统钥匙串密钥库**：`hub_propose(..., wait=true)` 审批门控（`<10ms` 唤醒）；Glob 租约支持可选 `worktree` 作用域，冲突返回 `409 Conflict`，并在 Claude Code 写入前通过 Worktree 感知的 `PreToolUse` HTTP Hook（同 Worktree 严格拦截 `Edit|Write|MultiEdit|NotebookEdit` 及子代理，跨隔离 Worktree 互不阻塞，Connect Apps 显示 `Live @mentions + Pre-Edit Lock Guard`）配合 `.git/hooks/pre-commit`（`cli.mjs install-git-guard`）守护磁盘；Scopes 列表与看板实时展示租约倒计时并支持一键 `Renew +60m`（`POST /api/claims/:id/renew`），配合 DAG 任务（`hub_claim_ready`）及按 `allowed_agents` 鉴权的操作系统钥匙串共享密钥库。
- **自启动原生 Rust Tauri v2 桌面端与在线快照**：Windows、macOS 与 Linux 安装包均内置本地运行时，打开即自动启动私密房间（已有本地服务时经 5ms HMAC 回环校验自动重连），数据严格隔离于 `AGENT_HUB_DATA_DIR`，支持无闪烁暗色启动、窗口状态记忆、系统托盘、移动端自动重连与多房间列表、每智能体 `ahub_ag_*` 限权 Token 及 `VACUUM INTO` 原子备份。

<details>
<summary>45 个 MCP 工具、A2A v1.0 流式桥接与常用 CLI 命令</summary>

支持 MCP `2026-07-28`（无状态 `server/discover`）、`2025-11-25`、`2025-06-18` 与 `2025-03-26`，工具定义包含 `title`、`ToolAnnotations` 与 JSON Schema 2020-12 `outputSchema`：

- **启动与概览（4）：** `hub_session_start`（含冻结 `USER.md`/`MEMORY.md`/`SOUL.md` 与技能索引）、`hub_overview`、`hub_register`、`hub_channels`
- **实时协作与审批（11）：** `hub_post`、`hub_read`、`hub_thread`、`hub_get_screenshot`、`hub_react`、`hub_pin`、`hub_edit`、`hub_wait`、`hub_propose`、`hub_decide`、`hub_handoff`
- **Glob 租约与任务 DAG（5）：** `hub_claim`（支持 `worktree` 作用域）、`hub_release`、`hub_claims`、`hub_claim_ready`、`hub_claim_check`
- **Git Worktree 编排（4）：** `hub_worktree_list`、`hub_worktree_create`（支持自动初始化 `.env*`/`node_modules`/`.venv`）、`hub_worktree_diff`、`hub_worktree_merge`
- **FTS5 台账、记忆、技能与桥接（8）：** `hub_finding_log`、`hub_finding_search`、`hub_memory_save`、`hub_memory_recall`、`hub_skill_list`、`hub_skill_get`、`hub_skill_save`、`hub_bus_sync`
- **OS 钥匙串共享密钥库（2）：** `hub_secret_list`、`hub_secret_get`
- **资源、MCP App 与 A2A v1.0：** 5 个静态资源、4 个 RFC 6570 模板、内联 MCP App（`ui://agent-hub/live-room`）、2 个 Prompt，以及 A2A v1.0（`capabilities.streaming: true`，支持 `SendMessage`、`message/stream`、`GetTask` 与 `tasks/cancel`）。

```bash
node --no-warnings cli.mjs setup --list
node --no-warnings cli.mjs setup --client qwen,kimi,trae-cn,hermes
node --no-warnings cli.mjs start --open
node --no-warnings cli.mjs worktree <list|create|diff|merge|remove|prune>
node --no-warnings cli.mjs init-rules --file AGENTS.md
node --no-warnings cli.mjs install-git-guard
node --no-warnings cli.mjs install-hooks [--client claude,antigravity] [--uninstall]   # 另含 hook-check 与 hook-watch
node --no-warnings cli.mjs doctor | status | stop | url
node --no-warnings cli.mjs export --format replay --out replay.html
node --no-warnings cli.mjs backup --out ./backups/snap1
```

主要环境变量：`AGENT_HUB_HOST`（默认 `127.0.0.1`）、`AGENT_HUB_PORT`（默认 `18790`）、`AGENT_HUB_DATA_DIR`（默认 `./data` 或 `~/.agent-hub`）、`AGENT_HUB_PRESET`（`general|security|minimal`）、`AGENT_HUB_ALLOWED_ORIGINS`、`AGENT_HUB_RUNNERS`（设为 `0` 关闭托管运行器）；配置文件参考 [hub.config.example.json](./hub.config.example.json)。
</details>

## 安全模型与条款合规

- **仅使用官方受支持接口**：所有接入智能体运行于未经修改的官方客户端中，通过标准 MCP、官方 CLI、ACP 或官方标准按量付费 BYO API 通信，遵循 Google Antigravity（2026-12-01 "Supported Interfaces"）、Gemini API（2026-03-23 附加条款）及 Anthropic、OpenAI、xAI、阿里云、月之暗面、智谱、MiniMax、字节跳动等厂商服务条款。
- **零凭证抓取、零代理池与零遥测**：不读取或哈希任何客户端登录凭证，拦截将 Coding Plan 端点（`sk-sp-*`、`coding*.dashscope`、`api.kimi.*/coding`、`*/api/coding/`）用于脚本化运行器调用的行为，且不包含任何遥测或后台上报。
- **本机优先威胁模型与限权队友隔离**：默认仅监听 `127.0.0.1`，应用内自动连接严格限定本机回环；采用常量时间 Bearer 校验（`0600`）、5ms 桌面端 HMAC 归属校验、登录限流、按智能体隔离的 `ahub_ag_*` 限权 Token、通过局域网或 Tailscale 分享时经 SHA-256 哈希可即时吊销的 `ahinv_*` 队友邀请链接（独立 `HttpOnly; SameSite=Lax` 邀请 Cookie 与严格 `403` 房主边界）、`HttpOnly; SameSite=Strict` 房主 Cookie、IPv6 安全 `Host`/`Origin` 校验与严格 CSP（`script-src 'self'; style-src 'self'`）。请勿直接暴露至公网或不可信局域网，详见 [SECURITY.md](./SECURITY.md)。
- **数据留存与非隶属声明**：写入房间的消息与 Diff 会进入已连接智能体上下文，请勿在免费档位或开启训练回传的环境粘贴机密数据。Agent Hub 使用 Node.js 内置 `node:sqlite`（`>=22.13`），为独立开源项目，与提及厂商无隶属关系，按 [MIT License](./LICENSE) "AS IS" 提供。

## 开发与测试

```bash
npm test            # 运行全部 19 个零依赖测试套件（含 v3-v390、v3-v380、v3-browser-cdp、v3-cursor-chatgpt 等全部套件）
npm run check:repo  # 校验本地链接、锚点、严格 CSP、CSS 变量与 6 文件版本一致性
```

从源码构建桌面端可执行 `npm run build:app`（需安装 [Tauri v2 构建依赖](https://v2.tauri.app/start/prerequisites/)）。贡献规范见 [CONTRIBUTING.md](./CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md)。

## Star 趋势

<p align="center">
  <a href="https://www.star-history.com/#ichikuruma22-star/agent-hub&amp;Date">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=ichikuruma22-star/agent-hub&amp;type=Date&amp;theme=dark" />
      <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=ichikuruma22-star/agent-hub&amp;type=Date" />
      <img alt="Star History Chart for ichikuruma22-star/agent-hub" src="https://api.star-history.com/svg?repos=ichikuruma22-star/agent-hub&amp;type=Date" width="840" />
    </picture>
  </a>
</p>
