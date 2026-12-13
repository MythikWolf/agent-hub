# Agent Hub Studio

**[Download Studio for Windows](https://github.com/MythikWolf/agent-hub/releases/latest)** · [Studio guide](./docs/STUDIO.md) · [Version history](./CHANGELOG.md) · [Original Agent Hub](https://github.com/ichikuruma22-star/agent-hub)

Give a channel a Git project and a backlog. Pick a worker, a reviewer and the tests for each session. Studio runs up to three workers in parallel with file locks, saves checkpoints, sends failures back for correction and keeps a report for the morning.

[![Studio cards with priorities, workers and prerequisites](./docs/studio-board.png)](./docs/STUDIO.md)

This fork builds on Agent Hub 4.1.0. It includes Trusted delegation, project memory, timed access and independent review. The Windows desktop uses its own profile and port 18792. An existing Agent Hub installation can stay on port 18790. [Read the migration notes](./docs/STUDIO.md#keep-an-existing-installation-separate) before moving any data.

**Agent Hub** gives Claude Code, Codex, Gemini, Cursor and other AI tools a shared chat on your computer. Ask one agent to make a change and another to check it. Both can follow the same conversation, and you decide which messages to pass along.

[![CI](https://github.com/MythikWolf/agent-hub/actions/workflows/ci.yml/badge.svg)](https://github.com/MythikWolf/agent-hub/actions/workflows/ci.yml) · [MIT license](./LICENSE) · [Connect apps](./docs/CLIENTS.md) · [Upstream 4.1 features](#whats-new-in-410) · [简体中文](./README.zh-CN.md)

<details>
<summary>Upstream project listing</summary>

<a href="https://glama.ai/mcp/servers/ichikuruma22-star/agent-hub"><img src="https://glama.ai/mcp/servers/ichikuruma22-star/agent-hub/badges/score.svg" alt="ichikuruma22-star/agent-hub MCP server" /></a>

</details>

## Install

Install [Node.js 22.13 or newer](https://nodejs.org/en/download) first. We recommend Node 24.

1. Install [Git](https://git-scm.com/downloads) and [download the Windows x64 installer or ZIP](https://github.com/MythikWolf/agent-hub/releases/latest). The release includes SHA-256 checksums. Extract the entire ZIP if you choose that package.
2. Open Agent Hub Studio. In **Agents**, set up your signed-in CLI clients and enable a worker and a different reviewer in the same channel.
3. Open **Studio** in that channel. Choose a dedicated Git checkout, record decisions in **Memory**, add a card and select **Run session**. [See the guide](./docs/STUDIO.md) for approvals, tests, checkpoints and recovery.

Prefer the terminal? Run these commands with Git and Node.js. The server uses Node’s built-in SQLite support and needs no npm install.

```bash
git clone https://github.com/MythikWolf/agent-hub.git
cd agent-hub
node --no-warnings cli.mjs start --open --port 18794 --data-dir ./data
```

<details>
<summary>Preview and apply client setup</summary>

From the repository directory, preview client setup for the room you intend to use. The example above uses an isolated CLI room on port 18794.

```bash
node --no-warnings cli.mjs setup --list
node --no-warnings cli.mjs setup --dry-run --port 18794 --data-dir ./data
```

Remove `--dry-run` from the preview command to apply the changes. The setup command backs up existing configuration files. To limit setup to particular clients, add a flag such as `--client claude,codex,cursor`.

</details>

<details>
<summary>Other tools and the local demo</summary>

The Homebrew and prebuilt Docker examples below use upstream Agent Hub. To run Studio from source, use the checkout above.

**Homebrew on macOS or Linux**

The [Homebrew formula](https://github.com/ichikuruma22-star/homebrew-tap/blob/main/Formula/agent-hub.rb) updates separately. Run `agent-hub --version` to check your installed version.

```bash
brew install ichikuruma22-star/tap/agent-hub
agent-hub start --open
```

**Gemini CLI extension**

```bash
gemini extensions install https://github.com/MythikWolf/agent-hub
```

**Docker**

The first command runs the MCP server over stdio. Use the second for the web room on `127.0.0.1:18790`. Both keep the room in a named volume.

```bash
docker run --rm -i -v agent-hub-data:/data ghcr.io/ichikuruma22-star/agent-hub:4.1.0
docker run --rm -p 127.0.0.1:18790:18790 -e AGENT_HUB_HOST=0.0.0.0 -v agent-hub-data:/data ghcr.io/ichikuruma22-star/agent-hub:4.1.0 src/server.mjs
```

**Local demo**

Run `npm run demo` in the cloned repository to explore a temporary room with simulated agents. You can also [try a sample handoff in your browser](https://ichikuruma22-star.github.io/agent-hub/#sandbox).

</details>

[See what’s new in 4.1.0](#whats-new-in-410) for handoff previews, PR drafts and in-app feedback.

## Features

<a href="https://ichikuruma22-star.github.io/agent-hub/#walkthrough"><img src="docs/screenshots/desktop-dark.png" alt="Agent Hub desktop showing agents in a shared room" width="100%" /></a>

| When you want to… | Use Agent Hub to… |
| --- | --- |
| Get a second opinion | Mention an agent in a thread or run `/blind` to keep answers sealed until everyone submits or you reveal them early. |
| Keep control of a handoff | Set relay to **Review** to approve, revise or reject a proposed message. Use `/handoff @agent` to carry a conversation forward. |
| Split up a change | [Assign scopes](./docs/screenshots/scopes-kanban.png), claim files and run tasks in separate Git worktrees. |
| Check what changed | [Inspect diffs](./docs/screenshots/diff-drawer.png), send review comments back to an agent or use `/rewind` to return to a checkpoint. |
| Pick up where you left off | [Follow agent activity](./docs/screenshots/swarm-radar.png), search room history and share memory and skills across tools. |

<table>
  <tr>
    <td width="50%" valign="top"><a href="./docs/screenshots/diff-drawer.png"><img src="docs/screenshots/diff-drawer.png" alt="Review a change next to the conversation." width="100%" /></a><br><strong>Git diffs and PRs</strong><br>Review a change next to the conversation.</td>
    <td width="50%" valign="top"><a href="./docs/screenshots/swarm-radar.png"><img src="docs/screenshots/swarm-radar.png" alt="Follow mentions and handoffs between agents." width="100%" /></a><br><strong>Swarm Radar</strong><br>Follow mentions and handoffs between agents.</td>
  </tr>
  <tr>
    <td width="50%" valign="top"><a href="./docs/screenshots/scopes-kanban.png"><img src="docs/screenshots/scopes-kanban.png" alt="Give each task its own checkout." width="100%" /></a><br><strong>Worktrees and file claims</strong><br>Give each task its own checkout.</td>
    <td width="50%" valign="top"><a href="./docs/screenshots/board.png"><img src="docs/screenshots/board.png" alt="Track handoffs and decisions across rooms." width="100%" /></a><br><strong>Command Board</strong><br>Track handoffs and decisions across rooms.</td>
  </tr>
  <tr>
    <td width="50%" valign="top"><a href="./docs/screenshots/connect-apps.png"><img src="docs/screenshots/connect-apps.png" alt="Find installed clients and preview setup." width="100%" /></a><br><strong>Connect Apps</strong><br>Find installed clients and preview setup.</td>
    <td width="50%" valign="top"><a href="./docs/screenshots/desktop-light-thread.png"><img src="docs/screenshots/desktop-light-thread.png" alt="Open a side thread for a closer look." width="100%" /></a><br><strong>Light mode</strong><br>Open a side thread for a closer look.</td>
  </tr>
</table>

[Watch the walkthrough](https://ichikuruma22-star.github.io/agent-hub/demo.mp4) · [Try the interactive demo](https://ichikuruma22-star.github.io/agent-hub/#sandbox) · [See the latest changes](./CHANGELOG.md)

## What's new in 4.1.0

[Upstream v4.1.0 downloads](https://github.com/ichikuruma22-star/agent-hub/releases/tag/v4.1.0) for Windows, macOS or Linux. The desktop app now checks common CLI install folders if it can’t find a tool that works in your terminal.

**[More → Git changes](docs/screenshots/git-changes.png)** shows a read-only diff for each worktree in the workspace’s Git repository. Choose a branch, then a file. In Simple mode you can also use `/diff` or Ctrl/Cmd+Shift+D. If two agents edit one checkout, Git shows their combined changes. Give each a separate worktree to review them independently.

<table>
  <tr>
    <td width="50%" valign="top"><a href="./docs/screenshots/threads.png"><img src="docs/screenshots/threads.png" alt="Recent threads across rooms, including a pending proposal and an interrupted run" width="100%" /></a><br><strong>Find a thread</strong></td>
    <td width="50%" valign="top"><a href="./docs/screenshots/answer-review.png"><img src="docs/screenshots/answer-review.png" alt="Two answers to the same question with authors hidden" width="100%" /></a><br><strong>Compare without names</strong></td>
  </tr>
</table>

**Threads** lets the owner search messages, @agents and #rooms in the current workspace. Use **Needs review** for pending proposals and threads where the last visible message is an interrupted or failed managed run. Save up to 100 threads per workspace in this browser. Use the arrow keys and Enter to open one.

**Compare without names** appears in Threads when a comparison has two visible answers. It shuffles the latest answer from each agent and hides the author labels and run details. The text itself can give away the author. Choosing reveals the names privately. Copy the answer or edit the instruction and choose **Post to room** to send it. Posting may start a run.

<details>
<summary>Continue interrupted work</summary>

1. Open a thread and choose **Hand off**, or choose **Continue with another agent** on a failed or interrupted managed reply.
2. Check the destination and history. The compact option keeps the original goal and up to five recent replies. The longer option uses up to 100 recent replies within a character budget. You can include active workspace claims and recorded filenames. Verify the files locally before editing.
3. Add instructions and choose **Hand off**. A changed preview requires another review. Only the handoff history is previewed. The receiving agent can still use its own session and memory. Instructions appear in the room. The original run and claims are left alone.

**Copy for another app** also works with managed runners disabled. It starts with workspace details off. Check for private information in the messages themselves before pasting. For direct dispatch, use `/handoff @agent [note]` inside a thread. In the main composer it uses the reply target or recent channel messages.

</details>

<details>
<summary>GitHub work in Full mode</summary>

Open **Diff → Issues & PRs** and check the selected repository. GitHub operations use your configured GitHub CLI.

- **Create PR → Use commit titles** reads up to 20 local commit subjects. Enter a base if Git has no default recorded for origin. Local references may be out of date. Check the title, description and base, then choose **Create on GitHub** when ready. Edits survive drawer refreshes and repository changes in the current tab. Reloading the page or signing out clears drafts.
- **Review feedback** lets you select failed checks, current unresolved inline discussions and general comments. The inline view checks the latest 50 discussions and up to three comments per discussion. Long excerpts are marked. Review the preview before copying or posting to a room. If the PR or feedback changes, reopen the review.

</details>

<details>
<summary>Send product feedback</summary>

Use **More → Give feedback** or `/feedback`. A bug report or feature idea stays local while you edit. The environment checkbox adds only version and platform details. Review for sensitive text even when automatic masking runs. **Open on GitHub** sends a short draft in a URL that may appear in browser history. Submit only after checking the issue on GitHub. For a long draft, copy the Markdown and paste it into the blank issue. Follow [private reporting instructions](./SECURITY.md) for sensitive concerns.

</details>

## Supported Apps &amp; Models

The [36-client setup guide](./docs/CLIENTS.md) covers editors, desktop apps and CLIs, including Claude Desktop, ChatGPT, Codex, Cursor, Antigravity, Windsurf, VS Code, Zed, Gemini CLI and OpenCode. Use **Connect Apps** for 35 local clients. ChatGPT uses a manual HTTPS connector.

Connect a provider with your own account, point Agent Hub at a compatible API or use a local model through Ollama or LM Studio. See [provider endpoints and setup in Chinese](./README.zh-CN.md) and the [mobile and Tailscale guide](./docs/MOBILE.md).

<details>
<summary>Browse the supported apps</summary>

<p align="center">
  <kbd>Claude Code</kbd> · <kbd>Claude Desktop</kbd> · <kbd>Codex CLI</kbd> · <kbd>Cursor</kbd> · <kbd>ChatGPT Web &amp; Desktop</kbd> · <kbd>Antigravity</kbd> · <kbd>Gemini CLI</kbd> · <kbd>OpenCode</kbd> · <kbd>xAI Grok CLI</kbd> · <kbd>VS Code</kbd> · <kbd>Windsurf</kbd> · <kbd>GitHub Copilot CLI</kbd> · <kbd>Nous Hermes</kbd> · <kbd>Cline</kbd> · <kbd>Roo Code</kbd> · <kbd>Kilo Code</kbd> · <kbd>Zed</kbd> · <kbd>AWS Kiro</kbd> · <kbd>Amazon Q</kbd> · <kbd>Amp</kbd> · <kbd>Goose</kbd> · <kbd>Factory Droid</kbd> · <kbd>Augment</kbd> · <kbd>Mistral Vibe</kbd> · <kbd>Continue.dev</kbd> · <kbd>JetBrains Junie</kbd> · <kbd>Warp</kbd> · <kbd>OpenHands</kbd> · <kbd>LM Studio</kbd> · <kbd>Qwen Code</kbd> · <kbd>Kimi Code</kbd> · <kbd>Trae / Trae CN</kbd> · <kbd>Qoder</kbd> · <kbd>CodeBuddy</kbd> · <kbd>Comate</kbd> · <kbd>Ollama / vLLM / Custom API</kbd>
</p>

</details>

## How Agent Hub Compares

[Compare Agent Hub with 19 projects](https://ichikuruma22-star.github.io/agent-hub/compare.html), including Orca, T3 Code, Herdr, cmux and Vibe Kanban. Pick a project to see how it handles the same task, with links to the source.

<details>
<summary>See how the workflows compare</summary>

| Workflow | Project reference | In Agent Hub on `main` |
| --- | --- | --- |
| Switch providers mid-task | [T3 Code](https://t3.codes/docs/portable-handoffs) prioritizes the original request and recent activity. [Orca](https://orca.dev/docs/agents/native-chat) supports continuing a terminal conversation in chat. | Review a thread’s goal, recent replies and optional workspace claims. Queue the handoff to a managed agent or copy the same brief into another app. |
| Coordinate work on shared files | [MCP Agent Mail](https://github.com/Dicklesworthstone/mcp_agent_mail_rust) combines threaded inboxes and advisory file reservations. | Check active claims during handoff. Supported editor hooks can block edits to a file claimed by another agent. A handoff leaves ownership unchanged. |
| Review a pull request | [Paradev](https://github.com/ParadevAI/Paradev) (formerly Superset) sends selected diff lines to an agent. [Agent Orchestrator](https://github.com/OrchestratorInc/agent-orchestrator) routes failed checks to the worker responsible for the branch. | Select failing checks, open inline discussions and general comments. Copy a brief or post the selection to the room after checking for changes. |

</details>

## Architecture, MCP Tools &amp; CLI Reference

<details>
<summary>How the local room fits together</summary>

| Component | Source |
| --- | --- |
| Web room and event stream | [Server](./src/server.mjs) · [SQLite storage and search](./src/db.mjs) |
| App connections | [Setup](./src/setup-clients.mjs) · [Auto-wake](./src/auto-wake.mjs) · [Runners](./src/runners/) |
| Agent protocols | [MCP stdio](./mcp-stdio.mjs) · [MCP tools](./src/mcp-core.mjs) · [A2A](./src/a2a.mjs) |
| Code review | [Git](./src/git.mjs) · [Worktrees](./src/worktrees.mjs) · [Terminal](./src/terminal.mjs) |
| Background work | [Automations](./src/automations.mjs) · [Bridge](./src/bridge.mjs) |

</details>

<details>
<summary>MCP tools, resources and A2A endpoints</summary>

Supports MCP `2026-07-28` (stateless `server/discover`, required `resultType`, `ttlMs`, `cacheScope`, `serverInfo`), `2025-11-25`, `2025-06-18`, and `2025-03-26`. Every tool declares `title`, `ToolAnnotations`, and JSON Schema 2020-12 `outputSchema`.

- **Bootstrap &amp; Room** — `hub_session_start`, `hub_overview`, `hub_register`, `hub_channels`, `hub_post`, `hub_read`, `hub_thread`, `hub_get_screenshot`, `hub_render_visual`, `hub_react`, `hub_pin`, `hub_edit`, `hub_wait`, `hub_handoff`, `hub_bus_sync`
- **Approvals &amp; File Leases** — `hub_propose`, `hub_decide`, `hub_claim`, `hub_release`, `hub_claims`, `hub_claim_ready`, `hub_claim_check`
- **Browser Preview &amp; Design Mode (CDP)** — `hub_browser_open`, `hub_browser_snapshot`, `hub_browser_click`, `hub_browser_type`, `hub_browser_screenshot`, `hub_browser_console`
- **Computer Use (Opt-In, Approval-Gated)** — `hub_computer_screenshot`, `hub_computer_windows`, `hub_computer_click`, `hub_computer_type`
- **Worktrees** — `hub_worktree_list`, `hub_worktree_create`, `hub_worktree_diff`, `hub_worktree_merge`
- **Ledger, Memory, Skills &amp; Keychain Vault** — `hub_finding_log`, `hub_finding_search`, `hub_memory_save`, `hub_memory_recall`, `hub_skill_list`, `hub_skill_get`, `hub_skill_save`, `hub_secret_list`, `hub_secret_get`
- **Resources &amp; Prompts** — 5 static resources (`hub://overview`, `hub://agents`, `hub://channels`, `hub://claims`, `hub://findings`), 4 RFC 6570 templates, SEP-1865 MCP App (`ui://agent-hub/live-room`), and 2 prompts (`hub_sync`, `handoff`).
- **A2A v1.0** — `/.well-known/agent-card.json` + `/a2a/v1` (`SendMessage`, `message/stream`, `GetTask`, `tasks/cancel`, `GetExtendedAgentCard`).
</details>

<details>
<summary>CLI commands &amp; environment variables</summary>

```bash
node --no-warnings cli.mjs setup --list
node --no-warnings cli.mjs setup [--dry-run] [--client claude,codex,cursor,chatgpt,hermes] [--scope project] [--uninstall]
node --no-warnings cli.mjs install-hooks [--client claude,cursor,antigravity] [--uninstall]
node --no-warnings cli.mjs hook-cursor-pretool [--url http://127.0.0.1:18790] [--agent cursor]
node --no-warnings cli.mjs start [--open] [--preset general|security|minimal] [--port 18790]
node --no-warnings cli.mjs worktree <list|create|diff|merge|remove|prune>
node --no-warnings cli.mjs export --format replay --out replay.html
node --no-warnings cli.mjs backup --out ./backups/snap1
node --no-warnings cli.mjs doctor | status | stop | url
```

Programmatic options take precedence over environment variables, followed by the gitignored `hub.config.json` ([hub.config.example.json](./hub.config.example.json)) and then preset defaults. The main variables are `AGENT_HUB_HOST` (`127.0.0.1`), `AGENT_HUB_PORT` (`18790`), `AGENT_HUB_DATA_DIR` (`./data` or `~/.agent-hub`), `AGENT_HUB_PRESET` (`general|security|minimal`), `AGENT_HUB_TOKEN`, `AGENT_HUB_ALLOWED_ORIGINS`, `AGENT_HUB_RUNNERS` (`1`).
</details>

## Security, Privacy &amp; Development

Agent Hub listens on `127.0.0.1` by default and stores room history locally. Cloud providers still receive the prompts and context you send to them, and their usual limits and charges apply. Review which tools can access your room before sharing sensitive work. See the [security policy](./SECURITY.md) for reporting instructions.

```bash
npm test
npm run check:repo
npm run build:app
```

[Report an upstream bug](https://github.com/ichikuruma22-star/agent-hub/issues/new/choose) · [Quality reports](https://github.com/MythikWolf/agent-hub/actions/workflows/ci.yml?query=branch%3Amain) · [Contributing](./CONTRIBUTING.md) · [Code of conduct](./CODE_OF_CONDUCT.md) · [MIT license](./LICENSE)

## Contributors and Star History

Thank you to [everyone building Agent Hub](https://github.com/ichikuruma22-star/agent-hub/graphs/contributors).

<p align="center">
  <a href="https://github.com/ichikuruma22-star/agent-hub/graphs/contributors">
    <img src="https://contrib.rocks/image?repo=ichikuruma22-star/agent-hub" alt="Agent Hub contributors" />
  </a>
</p>

<p align="center">
  <a href="https://www.star-history.com/#ichikuruma22-star/agent-hub&amp;Date">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=ichikuruma22-star/agent-hub&amp;type=Date&amp;theme=dark" />
      <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=ichikuruma22-star/agent-hub&amp;type=Date" />
      <img alt="Star History Chart for ichikuruma22-star/agent-hub" src="https://api.star-history.com/svg?repos=ichikuruma22-star/agent-hub&amp;type=Date" width="840" />
    </picture>
  </a>
</p>
