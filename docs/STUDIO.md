# Agent Hub Studio

Studio is the local owner's project board in the [MythikWolf fork](https://github.com/MythikWolf/agent-hub). Each channel has its own cards, access settings and run history. Project notes follow the project folder. Start with one small card in a disposable Git checkout.

[Download the Windows build and checksums](https://github.com/MythikWolf/agent-hub/releases/latest) • [Release history](../CHANGELOG.md) • [Original Agent Hub](https://github.com/ichikuruma22-star/agent-hub)

![Example Studio board with four synthetic cards, priorities and dependencies](studio-board.png)

## Get started

1. Install Git and Node.js 24. Install and sign in to the CLI clients you want to use. The Windows x64 installer contains the Studio runtime and expects Node on the machine. For the ZIP, extract the entire folder before launching `agent-hub-desktop.exe`. Keep the adjacent `runtime` folder. The ZIP uses the same Studio profile as the installer.
2. Start **Agent Hub Studio**. Under **Agents**, enable a worker with editing access and a separate reviewer for the same channel. Use managed Claude Code, Codex app-server, or an ACP client such as Antigravity. A connected chat participant alone cannot run a card.
3. Open a channel and choose **Studio** in the top bar or the command palette. Confirm the top-level Git folder for that channel. Keep Hub source and room data outside the project. Worktrees are supported. Choose the correct checkout before adding cards.
4. Use **Memory** to record short decisions, architecture constraints, art direction, naming conventions or lessons. Revise outdated notes or archive them. The newest 12 active project notes, up to 6,000 characters total, are captured when a session begins. The same context goes to the worker and reviewer.
5. Choose **New card**. Describe one verifiable outcome, list editable files and read-only context separately (up to 12 project-relative paths total) and select the worker and reviewer. Use **Wait for** for prerequisites. An optional third agent can take over a worker's quota failure. Read-only agents can review.
6. Choose **Run session**, confirm the included cards, worker limit, time limit, file approvals, verification command and retry count. **Approve and start** authorizes that batch. Studio remembers the previous check choice for the project. File approvals start at **Ask** every time.

For a first example, ask a worker to preserve a visitor ID across a reload and have a different agent review the patch. Make the welcome message depend on that card. A high-priority dependent card will wait until the ID change passes. Other ready cards can proceed.

## Overnight use

The owner can approve up to 50 cards for 1, 4, 8 or 12 hours. Keep the Hub running and the host awake. Closing the Studio panel leaves the session running. **Stop session** revokes Studio approvals and interrupts the assigned work. It leaves the files in place for inspection. An expired or interrupted session requires a new approval before continuing.

Choose one, two or three workers per session. One is the default. Studio selects the highest priority ready cards with distinct workers, breaking ties in board order and skipping conflicts. Each editable file is reserved exclusively. Several workers can read the same context file. A writer waits until every reader has finished. Older cards reserve all listed files until you move shared paths into **Read-only context**.

Studio reserves a group before starting any workers. After all writers finish, it checks the combined changes against the reserved files, checks each card’s own patch and runs the selected project test once on the combined checkout. Each reviewer sees only their card’s patch and check results. A shared test failure goes back to each affected worker. Corrections and quota handoffs keep the original scope. The next group starts after verification and corrections finish.

File locks coordinate assignments and permission requests inside Studio. Parallel sessions and cards with read-only context reject requests outside the supported single-file operations, including shell requests. Keep the checkout dedicated to the session. Local tools, ordinary chats and clients acting without asking the Hub can still write directly. Git catches changes outside the group’s scope but cannot identify which process wrote a reserved file.

- Studio takes a local Git checkpoint before work and after each attempt. A reserved backup can continue from the working tree after a quota error. A worker and its backup must both be different from the reviewer.
- Git checks the patch against the approved filenames and checks whitespace. Missing changes, failed checks and actionable review findings can go back to the worker, with zero to two retries per card. A blocked prerequisite holds its dependents. Independent cards remain eligible.
- Optional tests run locally after the Git check. The separate reviewer receives the task, project notes, patch and check results. It must return a clear pass or request changes with an explanation. The Hub rejects tool permission requests from the reviewer.
- Studio stops for unexpected changes to the branch, staged changes, out-of-scope changes, large or binary patches, edits during verification, unavailable agents or an ambiguous review. Changes stay in the working tree. Check the report before requeuing.
- A brief completion message appears in the channel. Open **Studio → Reports** to see the most recent 20 sessions. Expand an entry for worker replies, checks, review evidence, Hub file approvals and Git references. Use **Copy summary** for a handoff or **Download** for the detailed JSON. Treat both as private project information.

## Verification and file permissions

| Selection | What Studio runs |
| --- | --- |
| Git whitespace check only | Git checks the patch. No project test suite runs. |
| Node | `node --test` |
| npm | `npm test` |
| Python | `python -m unittest discover` using Python 3 |
| Project check script | `python tests/run_checks.py` using Python 3 |
| Rust | `cargo test --locked` |

The selection comes from a fixed list in the owner's approval screen. A project check can execute code that the agent just edited, including package scripts. Use a trusted project and isolate its test data. Tests run as the local user with a limited inherited environment and a 15-minute timeout. They can still reach local files and the network. Studio does not create an OS sandbox.

Studio's optional approvals apply only to permission requests forwarded by the client. Clients can perform some operations under their own settings. Git compares the resulting project changes after each attempt. It cannot see everything a process does elsewhere. Use a dedicated worktree or a disposable machine for unfamiliar code.

- **Ask** keeps forwarded requests in **Needs You**. **Read** and **Edit** can grant up to 24 matching requests per worker turn. Supported operations include Claude file tools, unambiguous one-time ACP requests and Codex app-server reads and updates to individual existing files.
- With Read or Edit selected, a Codex app-server worker gets the `studio_read_file` tool. Use the exact relative path from the card. It reads text files up to 512 KiB, redacts recognized credential patterns, and records the file grant in the Studio report. The tool is unavailable to reviewers and outside the assigned turn. It does not approve commands.
- On Windows, independent Codex CLI workers no longer inherit the parent desktop session’s registered-core marker. The worker still uses its own Codex sandbox and the configured project permissions.
- Paths must be ordinary source files inside the chosen folder. The Hub excludes hidden and sensitive paths, links, ambiguous requests and pinned read-only folders. New files can be listed, but a first write requires normal review when the client requests permission. Shell commands, deletes, moves and root grants never qualify for a Studio file grant.
- Session authority stays in memory. A saved card, room message, participant token or restart cannot restore it. **Project & access** also shows the separate, time-limited **Trusted delegation** grant for a scoped Codex client sending a direct assignment to Claude or Gemini. Use **Connect apps** to configure that grant or revoke it from Studio.
- A worker's status and reply appear in the channel. The owner-only report includes local paths and verification output. Review project notes, patches and test output for sensitive content before sending work to any provider. Provider limits and fees apply.

## Inspect and recover

Git checkpoints are local references under `refs/agent-hub/checkpoints/`. They use a temporary index and include tracked files and untracked files Git can see, including pre-existing edits. Exclude private files with the project's ignore rules. Copy the start and end references from the report. Replace the example placeholders in these inspection commands.

```sh
git for-each-ref --format="%(refname)" refs/agent-hub/checkpoints/
git diff <start-ref> <end-ref> --
git show <start-ref>:src/example.js
```

The Hub leaves the working branch and real index alone. It never pushes Studio checkpoints. Inspect the working tree after a stop or restart. Use **Return to queue** only after reviewing the files. Keep a separate backup of any valuable work, including ignored assets.

## Keep an existing installation separate

| Instance | Default loopback port | Windows data directory |
| --- | --- | --- |
| Original desktop | 18790 | `%LOCALAPPDATA%\dev.agenthub.desktop\room\data` |
| Studio desktop | 18792 | `%LOCALAPPDATA%\dev.mythikwolf.agenthub.studio\room\data` |
| Studio with `--sandbox` | 18793 | `%LOCALAPPDATA%\dev.mythikwolf.agenthub.studio.sandbox\room\data` |

The Studio desktop starts with its own profile. Launching the command-line server from source retains the traditional 18790 default. Pass an unused `--port` and a separate `--data-dir` for a parallel CLI room. Check client setup previews before redirecting any existing MCP connection.

To rehearse an upgrade, take a fresh database snapshot using the CLI for the old installation. Example in PowerShell from a checkout, with a new destination for each snapshot.

```powershell
$source = Join-Path $env:LOCALAPPDATA 'dev.agenthub.desktop\room\data'
$backup = Join-Path $env:LOCALAPPDATA ('AgentHubBackups\before-studio-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
node --no-warnings cli.mjs backup --data-dir $source --out $backup --json
```

Check the reported integrity result and keep the snapshot private. A database backup covers room records, including runner settings. Preserve external assets such as screenshots and any required configuration separately. The default backup omits the master token.

To transfer the room, use a copy of the snapshot in an empty Studio profile while its server is stopped. Keep the original intact. Avoid running duplicate automations, hooks and managed agents from two copies of the same room. Confirm that existing sessions have stopped and connections point to the desired instance. Never point an older Hub at an upgraded database.

## Develop and release

```sh
npm run test:studio
npm test
npm run check:quality
npm run check:repo
npm run studio:version
```

Use `npm run studio:version -- X.Y.Z` to preview a stable version. Add `--write` to update the 12 files together. Update the changelog, run the checks and rebuild the packages. Use an annotated `studio-vX.Y.Z` tag at the tested commit. The `studio-` prefix separates this fork's releases from inherited `v*` registry workflows. Publish only the tested packages and SHA-256 checksums. Keep profiles, databases, agent settings, logs and test fixtures with local paths out of release assets.

## Windows x64 packaging

Build on Windows with the Rust MSVC toolchain, Visual Studio C++ build tools, WebView2, Git, Node 24 and PowerShell 7. Use a clean checkout at the tested revision. From the repository root run the following commands.

```powershell
node scripts/prepare-desktop.mjs
node scripts/stage-desktop-runtime.mjs
$env:CARGO_ENCODED_RUSTFLAGS = "--remap-path-prefix=$env:USERPROFILE=/build" + [char]31 + "-C" + [char]31 + "strip=symbols"
cargo test --release --locked --manifest-path desktop/Cargo.toml
cargo clippy --release --locked --manifest-path desktop/Cargo.toml --all-targets -- -D warnings
Push-Location desktop
try {
    npx.cmd --yes @tauri-apps/cli@2.13.0 build --bundles nsis
} finally {
    Pop-Location
}
./scripts/package-studio.ps1
```

Stop on any error. The packaging script checks the product name, version and staged files. It writes the installer, ZIP and `SHA256SUMS.txt` to `desktop/target/studio-vX.Y.Z` and refuses to replace an existing release. Compare the digest of a downloaded file with the checksum list using `Get-FileHash -Algorithm SHA256`. Windows may warn about an unsigned installer.
