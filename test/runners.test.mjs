import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildAcpArgs, pickAcpPermissionOption } from '../src/runners/adapters/acp.mjs';
import { buildClaudeArgs, claudePermissionMode } from '../src/runners/adapters/claude.mjs';
import { buildCodexAppServerArgs, codexApprovalPolicy, codexSandboxPolicy } from '../src/runners/adapters/codex-app-server.mjs';
import { buildAgyArgs, buildCodexArgs, codexUnisolatableServers, codexUserMcpServers } from '../src/runners/adapters/per-turn.mjs';
import { summarizeUnifiedDiff } from '../src/runners/diff.mjs';
import { extractMentions } from '../src/config.mjs';
import { claudeProtectedDenyRules, protectedReason } from '../src/runners/protected.mjs';
import { buildChildEnv, resolveCommand } from '../src/runners/env.mjs';
import { looksLikeSecret, normalizeAgentConfig, redactSecrets } from '../src/runners/schema.mjs';
import { createHubServer } from '../src/server.mjs';
import { startMockAnthropic } from './fixtures/mock-anthropic.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = path.join(__dirname, 'fixtures', 'fake-claude.mjs');
const FAKE_CODEX = path.join(__dirname, 'fixtures', 'fake-codex.mjs');
const FAKE_ACP = path.join(__dirname, 'fixtures', 'fake-acp.mjs');
const TOKEN = 'ahub_test_token_runner_0123456789abcdef0123456789';

// ---------------- Unit: schema ----------------

test('normalizeAgentConfig applies defaults and validates per-provider options', () => {
  const c = normalizeAgentConfig({ id: 'CC', provider: 'claude' });
  assert.equal(c.id, 'cc');
  assert.equal(c.approvalMode, 'ask');
  assert.equal(c.speed, 'standard');
  assert.equal(c.context, 'default');
  assert.equal(c.hubTools, true);
  assert.equal(c.inheritUserMcp, false);
  assert.deepEqual(c.channels, []);

  assert.throws(() => normalizeAgentConfig({ id: 'x', provider: 'claude', effort: 'ludicrous' }), /invalid effort/);
  assert.throws(() => normalizeAgentConfig({ id: 'human' }), /reserved/);
  assert.throws(() => normalizeAgentConfig({ id: '9lives' }), /id must be/);
  assert.equal(normalizeAgentConfig({ id: 'cx', provider: 'codex', approvalMode: 'ask', effort: 'ultra' }).effort, 'ultra');
  assert.equal(normalizeAgentConfig({ id: 'cx', provider: 'codex', approvalMode: 'yolo', confirmYolo: true }).approvalMode, 'yolo');
  assert.throws(() => normalizeAgentConfig({ id: 'cx', provider: 'codex', approvalMode: 'auto' }), /invalid approvalMode/);
  assert.throws(() => normalizeAgentConfig({ id: 'cx', provider: 'codex', transport: 'exec', approvalMode: 'yolo', confirmYolo: true }), /app-server/);
  assert.throws(() => normalizeAgentConfig({ id: 'ag', provider: 'antigravity', approvalMode: 'auto' }), /invalid approvalMode/);
  assert.equal(normalizeAgentConfig({ id: 'ag', provider: 'antigravity', approvalMode: 'ask' }).approvalMode, 'ask');
  assert.throws(() => normalizeAgentConfig({ id: 'a1', provider: 'acp' }), /command is required/);
  assert.equal(normalizeAgentConfig({ id: 'o1', provider: 'omp' }).approvalMode, 'ask');
  assert.equal(normalizeAgentConfig({ id: 'cx', provider: 'codex' }).role, 'codex');
  assert.equal(normalizeAgentConfig({ id: 'byo', provider: 'openai-compat', model: 'm', baseUrl: 'http://127.0.0.1:1/v1' }).role, 'byo');
  assert.equal(normalizeAgentConfig({ id: 'cx', uid: 'ins_attackerchosen1' }).uid, null, 'uid never comes from input');
  assert.throws(() => normalizeAgentConfig({ id: 'byo', provider: 'openai-compat', model: 'm' }), /baseUrl/);
  assert.equal(normalizeAgentConfig({ id: 'byo', provider: 'openai-compat', model: 'm', baseUrl: 'http://127.0.0.1:1234/v1' }).approvalMode, 'read-only');
  assert.throws(() => normalizeAgentConfig({ id: 'a', autocompact: 5000 }), /autocompact/);
  assert.equal(normalizeAgentConfig({ id: 'a', autocompact: 200000 }).autocompact, 200000);
});

test('normalizeAgentConfig refuses secrets and gates yolo behind explicit confirmation', () => {
  assert.equal(looksLikeSecret('sk-ant-api03-abcdefghijklmnopqrstuvwxyz'), true);
  assert.equal(looksLikeSecret('claude-opus-5-5'), false);
  const red = redactSecrets('key sk-ant-api03-abcdefghijklmnopqrstuvwxyz and ghp_abcdefghijklmnopqrstuvwxyz123456 done');
  assert.ok(!red.includes('abcdefghijklmnopqrstuvwxyz'), red);
  assert.match(red, /\[redacted sk-a…\].*\[redacted ghp_…\] done/);
  assert.throws(() => normalizeAgentConfig({ id: 'a', systemPrompt: 'use key sk-ant-api03-abcdefghijklmnopqrstuvwx' }), /looks like a secret/);
  assert.throws(() => normalizeAgentConfig({ id: 'a', apiKeyEnv: 'sk-live-123' }), /apiKeyEnv must be an environment variable NAME/);
  assert.throws(() => normalizeAgentConfig({ id: 'a', env: { MY_API_KEY: 'whatever' } }), /looks like a credential/);
  assert.throws(() => normalizeAgentConfig({ id: 'a', env: { AGENT_HUB_TOKEN: 'x' } }), /cannot be overridden/);
  assert.throws(() => normalizeAgentConfig({ id: 'a', approvalMode: 'yolo' }), /confirmYolo/);
  const yolo = normalizeAgentConfig({ id: 'a', approvalMode: 'yolo', confirmYolo: true, yoloMinutes: 30 });
  assert.equal(yolo.approvalMode, 'yolo');
  const left = Date.parse(yolo.yoloExpiresAt) - Date.now();
  assert.ok(left > 29 * 60_000 && left <= 30 * 60_000, 'yolo is time-limited');
  assert.equal(normalizeAgentConfig({ yoloExpiresAt: '2999-01-01T00:00:00Z' }, yolo).yoloExpiresAt, yolo.yoloExpiresAt, 'expiry cannot be extended from input');
  // Re-saving an agent that is already yolo does not need the confirmation again.
  assert.equal(normalizeAgentConfig({ model: 'opus' }, yolo).approvalMode, 'yolo');
  assert.throws(() => normalizeAgentConfig({ id: 'b' }, yolo), /id cannot be changed/);
});

// ---------------- Unit: argument building ----------------

test('buildClaudeArgs maps approval mode, model, effort, speed, context and hub tools', () => {
  assert.equal(claudePermissionMode('ask'), 'default');
  assert.equal(claudePermissionMode('auto-edits'), 'acceptEdits');
  assert.equal(claudePermissionMode('read-only'), 'dontAsk');
  assert.equal(claudePermissionMode('yolo'), 'bypassPermissions');

  const base = normalizeAgentConfig({ id: 'cc', model: 'opus', effort: 'high', context: '1m', speed: 'fast', autocompact: 300000 });
  const args = buildClaudeArgs(base, { mcpConfigFile: 'E:/x/mcp.json', systemPrompt: 'be brief', resumeSessionId: 'abc' });
  const after = (flag) => args[args.indexOf(flag) + 1];
  assert.ok(args.includes('-p'));
  assert.equal(after('--input-format'), 'stream-json');
  assert.equal(after('--output-format'), 'stream-json');
  assert.equal(after('--permission-prompt-tool'), 'stdio', 'approvals only reach the host with the stdio prompt tool');
  assert.equal(after('--permission-mode'), 'default');
  assert.equal(after('--model'), 'opus[1m]');
  assert.equal(after('--effort'), 'high');
  assert.deepEqual(JSON.parse(after('--settings')), { fastMode: true, fastModePerSessionOptIn: true });
  assert.equal(after('--autocompact'), '300000');
  assert.equal(after('--append-system-prompt'), 'be brief');
  assert.equal(after('--mcp-config'), 'E:/x/mcp.json');
  assert.ok(args.includes('--strict-mcp-config'));
  assert.match(after('--allowedTools'), /mcp__agent-hub/);
  assert.equal(after('--resume'), 'abc');
  assert.ok(!args.includes('--allow-dangerously-skip-permissions'));

  const yolo = buildClaudeArgs(normalizeAgentConfig({ id: 'y', approvalMode: 'yolo', confirmYolo: true, inheritUserMcp: true }));
  assert.ok(yolo.includes('--allow-dangerously-skip-permissions'));
  const deny = yolo[yolo.indexOf('--disallowedTools') + 1];
  assert.match(deny, /Bash\(git push:\*\)/);
  assert.match(deny, /Bash\(cast send:\*\)/);
  assert.ok(!args.includes('--disallowedTools'), 'ask mode asks instead of denying');
  assert.equal(yolo[yolo.indexOf('--permission-mode') + 1], 'bypassPermissions');
  assert.ok(!yolo.includes('--strict-mcp-config'));
  assert.ok(!yolo.includes('--model'));
});

test('codex and antigravity args follow their CLIs (verified flags)', () => {
  const cx = buildCodexArgs(normalizeAgentConfig({ id: 'cx', provider: 'codex', model: 'gpt-x', effort: 'high', approvalMode: 'auto-edits' }));
  assert.deepEqual(cx.slice(0, 3), ['exec', '--json', '--skip-git-repo-check']);
  assert.ok(cx.includes('model_reasoning_effort="high"'));
  assert.ok(cx.includes('sandbox_mode="workspace-write"'));
  assert.ok(cx.includes('sandbox_workspace_write.network_access=false'));
  assert.ok(!cx.includes('--dangerously-bypass-approvals-and-sandbox'));
  assert.equal(cx[cx.length - 1], '-');
  const cxResume = buildCodexArgs(normalizeAgentConfig({ id: 'cx', provider: 'codex' }), { resumeId: 'thread-1' });
  assert.deepEqual(cxResume.slice(0, 2), ['exec', 'resume']);
  assert.equal(cxResume[cxResume.length - 2], 'thread-1');

  const toml = `model = "x"\n[mcp_servers.agent-hub]\ncommand = 'node'\n[mcp_servers.agent-hub.env]\nA = "1"\n[mcp_servers."quoted name"]\n[mcp_servers.context7]\n[profiles.fast]\n`;
  assert.deepEqual(codexUserMcpServers(toml), ['agent-hub', 'quoted name', 'context7']);
  const isolated = buildCodexArgs(normalizeAgentConfig({ id: 'cx', provider: 'codex' }), {
    disableMcp: ['agent-hub', 'quoted name'],
    hubMcp: { command: 'C:\\node.exe', args: ['E:\\hub\\mcp-stdio.mjs', '--agent', 'cx'] },
  });
  assert.ok(isolated.includes('mcp_servers.agent-hub.enabled=false'));
  assert.ok(!isolated.some((a) => a.includes('quoted name')), 'names that are not bare keys are skipped, never injected');
  assert.ok(isolated.includes("mcp_servers.agent_hub_runner.command='C:\\node.exe'"));
  assert.ok(isolated.includes("mcp_servers.agent_hub_runner.args=['E:\\hub\\mcp-stdio.mjs', '--agent', 'cx']"));

  const agy = buildAgyArgs(normalizeAgentConfig({ id: 'ag', provider: 'antigravity', approvalMode: 'plan', effort: 'low' }), 'hello', { resumeId: 'conv-9' });
  assert.ok(!agy.includes('--settings'), 'no pre-approval unless Agent Hub wrote the hub entry');
  const agyHub = buildAgyArgs(normalizeAgentConfig({ id: 'ag', provider: 'antigravity' }), 'hi', { allowHubMcp: true });
  assert.deepEqual(JSON.parse(agyHub[agyHub.indexOf('--settings') + 1]), { permissions: { allow: ['mcp(agent-hub/*)'] } });
  assert.deepEqual(agy.slice(0, 4), ['-p', 'hello', '--output-format', 'stream-json']);
  assert.equal(agy[agy.indexOf('--conversation') + 1], 'conv-9');
  assert.equal(agy[agy.indexOf('--mode') + 1], 'plan');
});

test('protected actions: git -C/compound push, shell tool variants, no false positive on read-only RPC', () => {
  const bash = (command) => protectedReason('Bash', { command });
  assert.ok(bash('git push origin main'));
  assert.ok(bash('git -C repo push origin main'), 'git -C <dir> push');
  assert.ok(bash('git -c core.sshCommand=x push'), 'git -c k=v push');
  assert.ok(bash('cd repo && git push'), 'compound');
  assert.ok(bash('git.exe push'), 'Windows git.exe');
  assert.ok(bash('forge script S.s.sol --rpc-url x --broadcast'));
  assert.ok(bash('cast send 0xabc "f()" --rpc-url http://127.0.0.1:8545'), 'transactions are protected whatever the RPC');
  assert.equal(bash('git -C repo status'), '');
  assert.equal(bash('cast call 0xabc "f()" --rpc-url https://eth-mainnet.example'), '', 'read-only mainnet call is fine');
  assert.equal(bash('forge test --fork-url https://eth-mainnet.example'), '');
  assert.ok(protectedReason('exec_command', { cmd: ['git', 'push'] }), 'codex-style shell tool with argv array');
  assert.ok(protectedReason('mcp__github__create_pull_request', {}));
  const rules = claudeProtectedDenyRules();
  for (const r of ['Bash(git push:*)', 'Bash(* git push*)', 'Bash(git -C * push*)', 'Bash(forge script * --broadcast*)']) assert.ok(rules.includes(r), r);
  assert.deepEqual(codexUnisolatableServers(['agent-hub', 'my.hub', 'with space', 'ok_1']), ['my.hub', 'with space']);
  const cx = buildCodexArgs(normalizeAgentConfig({ id: 'cx', provider: 'codex' }), { disableMcp: ['agent-hub', 'my.hub'] });
  assert.ok(cx.includes('mcp_servers.agent-hub.enabled=false'));
  assert.ok(!cx.some((a) => a.includes('my.hub')), 'never emit a key codex would misparse');
});

test('extractMentions: @role#instance resolves only to a matching instance, never falls back to @role', () => {
  const known = [
    { id: 'codex', metadata_json: '{}' },
    { id: 'astra', metadata_json: JSON.stringify({ role: 'codex', instance_uid: 'ins_abc123def456' }) },
    { id: 'other', metadata_json: JSON.stringify({ role: 'claude', instance_uid: 'ins_zzz999yyy888' }) },
  ];
  const ex = (t) => extractMentions(t, [], { knownAgents: known });
  assert.deepEqual(ex('@codex#astra hi').mentions, ['astra']);
  assert.deepEqual(ex('@codex#ins_abc123def456 hi').mentions, ['astra']);
  const typo = ex('@codex#astar hi');
  assert.deepEqual(typo.mentions, [], 'typo reaches nobody');
  assert.deepEqual(typo.unresolved, ['codex#astar']);
  assert.deepEqual(ex('@codex#other hi').unresolved, ['codex#other'], 'instance must have that role');
  assert.deepEqual(ex('@codex#554 see that').mentions, ['codex'], 'numeric suffix stays a #seq reference');
  assert.deepEqual(ex('@astra plain').mentions, ['astra']);
});

// ---------------- Unit: child env & command resolution ----------------

test('buildChildEnv strips host-session vars only when nested inside an agent host', () => {
  const nested = buildChildEnv(
    { EXTRA: '1' },
    {
      PATH: '/bin',
      CLAUDECODE: '1',
      CLAUDE_CODE_ENTRYPOINT: 'desktop',
      CLAUDE_CODE_SESSION_ID: 's',
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_AGENT_SDK_VERSION: '9',
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:9/host-proxy',
      HOME: '/home/x',
    },
  );
  assert.equal(nested.CLAUDECODE, undefined);
  assert.equal(nested.CLAUDE_CODE_SESSION_ID, undefined);
  assert.equal(nested.CLAUDE_AGENT_SDK_VERSION, undefined);
  assert.equal(nested.ANTHROPIC_BASE_URL, undefined);
  assert.equal(nested.CLAUDE_CODE_USE_BEDROCK, '1', 'user provider selection survives');
  assert.equal(nested.HOME, '/home/x');
  assert.equal(nested.EXTRA, '1');

  const standalone = buildChildEnv({}, { PATH: '/bin', ANTHROPIC_BASE_URL: 'https://gateway.example', CLAUDE_CODE_SESSION_ID: 'mine' });
  assert.equal(standalone.ANTHROPIC_BASE_URL, 'https://gateway.example');
  assert.equal(standalone.CLAUDE_CODE_SESSION_ID, 'mine');

  // Windows case-insensitive alias replacement & deletion (Path vs PATH)
  const winEnv = buildChildEnv(
    { PATH: 'C:\\custom\\bin', SECRET_KEY: null },
    { Path: 'C:\\Windows\\System32', secret_key: 'old-val', KeepMe: 'ok' },
    { platform: 'win32' },
  );
  assert.equal(winEnv.PATH, 'C:\\custom\\bin');
  assert.equal(Object.hasOwn(winEnv, 'Path'), false, 'must replace mixed-case Path alias on win32');
  assert.equal(Object.hasOwn(winEnv, 'secret_key'), false, 'null extra must remove differently-cased alias on win32');
  assert.equal(winEnv.KeepMe, 'ok');
});

test('resolveCommand finds absolute executables and refuses unknown names', () => {
  const node = resolveCommand(process.execPath);
  assert.equal(node.file, process.execPath);
  assert.equal(resolveCommand('definitely-not-a-real-cli-xyz', { env: { PATH: os.tmpdir() } }), null);

  // GUI-launched desktop fallback: finds codex in %APPDATA%\npm / ~/.npm-global/bin even when PATH is bare
  const fakeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-path-fallback-'));
  try {
    const winAppData = path.join(fakeRoot, 'appdata');
    const winNpm = path.join(winAppData, 'npm');
    const winCodexPkg = path.join(winNpm, 'node_modules', '@openai', 'codex', 'bin');
    fs.mkdirSync(winCodexPkg, { recursive: true });
    const fakeJs = path.join(winCodexPkg, 'codex.js');
    fs.writeFileSync(fakeJs, '#!/usr/bin/env node\nconsole.log("ok");\n', 'utf8');
    fs.writeFileSync(path.join(winNpm, 'codex.cmd'), '@ECHO off\r\nnode "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n', 'utf8');
    const foundWin = resolveCommand('codex', { env: { PATH: '', APPDATA: winAppData }, platform: 'win32' });
    assert.ok(foundWin, 'must resolve codex.cmd from %APPDATA%\\npm even when GUI PATH is empty');
    assert.equal(foundWin.file, process.execPath);
    assert.equal(foundWin.prefixArgs[0], fakeJs);

    // Also resolves Windows quoted PATH entries ("C:\dir")
    const quotedDir = path.join(fakeRoot, 'quoted-bin');
    fs.mkdirSync(quotedDir, { recursive: true });
    const fakeExe = path.join(quotedDir, 'mycli.exe');
    fs.writeFileSync(fakeExe, Buffer.from([0x4d, 0x5a, 0x00, 0x00]));
    const foundQuoted = resolveCommand('mycli', { env: { PATH: `"${quotedDir}"` }, platform: 'win32' });
    assert.deepEqual(foundQuoted, { file: fakeExe, prefixArgs: [] });

    // POSIX (macOS/Linux GUI): finds codex under ~/.npm-global/bin even when Finder PATH is /usr/bin:/bin
    const posixHome = path.join(fakeRoot, 'posix-home');
    const posixNpmBin = path.join(posixHome, '.npm-global', 'bin');
    fs.mkdirSync(posixNpmBin, { recursive: true });
    const fakePosixCodex = path.join(posixNpmBin, 'codex');
    fs.writeFileSync(fakePosixCodex, '#!/usr/bin/env node\n', 'utf8');
    const foundPosix = resolveCommand('codex', { env: { PATH: '/usr/bin:/bin', HOME: posixHome }, platform: 'darwin' });
    assert.deepEqual(foundPosix, { file: fakePosixCodex, prefixArgs: [] });
  } finally {
    fs.rmSync(fakeRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  }
});

// ---------------- E2E: managed agent through HTTP + SSE with the fake CLI ----------------

function sseCollector(url) {
  const events = [];
  const waiters = [];
  const ac = new AbortController();
  const ready = (async () => {
    const res = await fetch(`${url}/events`, { headers: { Authorization: `Bearer ${TOKEN}` }, signal: ac.signal });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n\n')) !== -1) {
            const chunk = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            const ev = /^event: (.+)$/m.exec(chunk)?.[1];
            const data = /^data: (.+)$/m.exec(chunk)?.[1];
            if (!ev || !data) continue;
            const item = { event: ev, data: JSON.parse(data) };
            events.push(item);
            for (const w of [...waiters]) {
              if (w.pred(item)) {
                waiters.splice(waiters.indexOf(w), 1);
                w.resolve(item);
              }
            }
          }
        }
      } catch {
        /* aborted */
      }
    })();
  })();
  return {
    events,
    ready,
    close: () => ac.abort(),
    waitFor(pred, timeoutMs = 15000, label = 'event') {
      const hit = events.find(pred);
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve, reject) => {
        const w = { pred, resolve };
        waiters.push(w);
        setTimeout(() => {
          const i = waiters.indexOf(w);
          if (i >= 0) {
            waiters.splice(i, 1);
            reject(new Error(`timed out waiting for ${label}; saw: ${events.map((e) => e.event).slice(-15).join(', ')}`));
          }
        }, timeoutMs).unref?.();
      });
    },
  };
}

async function startHub(extra = {}) {
  const base = process.env.AGENT_HUB_TEST_TMP || os.tmpdir();
  const tmpDir = fs.mkdtempSync(path.join(base, 'ahub-runner-'));
  // Mock turns must not checkpoint the developer's checkout when run in a linked worktree.
  const rootDir = fs.mkdtempSync(path.join(tmpDir, 'project-'));
  const hub = createHubServer({ host: '127.0.0.1', port: 0, dataDir: tmpDir, rootDir, token: TOKEN, seed: true, bridgeEnabled: false, runnerApiAdmin: true, ...extra });
  const { url } = await hub.listen();
  const headers = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' };
  const call = async (method, p, body) => {
    const res = await fetch(`${url}${p}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  };
  // The owner's browser session (cookie), which is what approvals and human-only triggers require.
  const login = await fetch(`${url}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  const owner = async (method, p, body) => {
    const res = await fetch(`${url}${p}`, { method, headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  };
  return { hub, url, call, owner, tmpDir, cleanup: async () => { await hub.close(); fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } };
}

test('Recent working folders are checked on demand and exclude protected subtrees and their aliases', async () => {
  const root = fs.mkdtempSync(path.join(process.env.AGENT_HUB_TEST_TMP || os.tmpdir(), 'ahub-picker-'));
  let cleanup;
  try {
    const allowed = path.join(root, 'project-other');
    const restricted = path.join(root, 'project');
    const child = path.join(restricted, 'child');
    const alias = path.join(root, 'shortcut');
    const file = path.join(root, 'sample.txt');
    fs.mkdirSync(allowed);
    fs.mkdirSync(child, { recursive: true });
    fs.symlinkSync(restricted, alias, process.platform === 'win32' ? 'junction' : 'dir');
    fs.writeFileSync(file, 'sample');
    const configPath = path.join(root, 'hub.config.json');
    fs.writeFileSync(configPath, JSON.stringify({ runners: { protectedFolders: ['project'] } }));
    const fixture = await startHub({ configPath });
    cleanup = fixture.cleanup;
    const endpoint = '/api/runner/recent-folders/check';
    const folders = [child, allowed, file, restricted, path.join(root, 'missing'), path.join(alias, 'child'), allowed];
    assert.equal((await fixture.call('POST', endpoint, { folders })).status, 403);
    const result = await fixture.owner('POST', endpoint, { folders });
    assert.equal(result.status, 200);
    assert.deepEqual(result.json.folders, [fs.realpathSync.native(allowed)]);
    assert.equal((await fixture.owner('POST', endpoint, { folders: Array(9).fill(allowed) })).status, 400);
    if (process.platform === 'win32') {
      const mixedCase = await fixture.owner('POST', endpoint, { folders: [child.toUpperCase()] });
      assert.deepEqual(mixedCase.json.folders, []);
    }
  } finally {
    try { await cleanup?.(); }
    finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
  }
});

test('E2E: managed Claude agent streams, asks for approval, can be interrupted, and hands off with a hop limit', async () => {
  const base = process.env.AGENT_HUB_TEST_TMP || os.tmpdir();
  const scratch = fs.mkdtempSync(path.join(base, 'ahub-fake-'));
  const argsFile = path.join(scratch, 'args.jsonl');
  const promptsFile = path.join(scratch, 'prompts.jsonl');
  const runnerEnv = { ...process.env, CLAUDECODE: '1', FAKE_CLAUDE_ARGS_FILE: argsFile, FAKE_CLAUDE_PROMPTS_FILE: promptsFile };
  const { url, call, owner, cleanup } = await startHub({ runnerEnv, runnerMaxHops: 3 });
  const sse = sseCollector(url);
  await sse.ready;
  const fakeCmd = [process.execPath, FAKE_CLAUDE];
  const lastMessageFrom = async (sender) => {
    const r = await call('GET', `/api/messages?channel=general&sender=${sender}&limit=1&mark_read=false`);
    return r.json.messages[r.json.messages.length - 1];
  };
  try {
    // Providers are described with capability metadata.
    const prov = await call('GET', '/api/runner/providers');
    assert.equal(prov.status, 200);
    assert.ok(prov.json.providers.some((p) => p.id === 'claude' && p.interactiveApprovals === true));
    assert.ok(prov.json.approvalModes.ask);

    // Validation errors come back as 400 and nothing is stored.
    assert.equal((await call('POST', '/api/runner/agents', { id: 'bad', systemPrompt: 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz' })).status, 400);
    assert.equal((await call('POST', '/api/runner/agents', { id: 'openai' })).status, 400, 'alias ids are refused');

    const created = await call('POST', '/api/runner/agents', {
      id: 'cc',
      display_name: 'Claude (managed)',
      provider: 'claude',
      command: fakeCmd,
      model: 'opus',
      effort: 'high',
      approvalMode: 'ask',
      hubTools: false,
      contextMessages: 5,
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.equal((await call('POST', '/api/runner/agents', { id: 'cc', command: fakeCmd })).status, 409);
    const agents = await call('GET', '/api/agents');
    const row = agents.json.agents.find((a) => a.id === 'cc');
    assert.equal(row.metadata.managed, true);
    assert.equal(row.client, 'agent-hub');

    // Memory notes are injected into the next turn.
    assert.equal((await call('POST', '/api/runner/agents/cc/memory', { content: 'Prefer pnpm over npm in this repo' })).status, 201);

    // 1. @mention -> streamed reply posted as one message, threaded to the trigger.
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: 'context line before the ask' });
    const trig = await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@cc hello managed world' });
    const trigSeq = trig.json.message.seq;
    const started = await sse.waitFor((e) => e.event === 'run_started' && e.data.run.agent === 'cc', 15000, 'run_started');
    await sse.waitFor((e) => e.event === 'run_delta' && e.data.run_id === started.data.run.run_id, 15000, 'run_delta');
    const fin = await sse.waitFor((e) => e.event === 'run_finished' && e.data.run_id === started.data.run.run_id, 15000, 'run_finished');
    assert.equal(fin.data.status, 'done');
    let reply = await lastMessageFrom('cc');
    assert.equal(reply.seq, fin.data.message_seq);
    assert.equal(reply.reply_to, trigSeq);
    assert.match(reply.body, /^Echo \(opus\/default\):/);
    assert.equal(reply.meta.managed, true);
    assert.equal(reply.meta.status, 'done');
    assert.ok(reply.meta.cost_usd > 0);

    const firstArgs = JSON.parse(fs.readFileSync(argsFile, 'utf8').trim().split('\n')[0]);
    const after = (flag) => firstArgs.argv[firstArgs.argv.indexOf(flag) + 1];
    assert.equal(after('--permission-prompt-tool'), 'stdio');
    assert.equal(after('--model'), 'opus');
    assert.equal(after('--effort'), 'high');
    assert.equal(firstArgs.hasHostVar, false, 'host session variables must not leak into the child');
    const firstPrompt = JSON.parse(fs.readFileSync(promptsFile, 'utf8').trim().split('\n')[0]).text;
    assert.match(firstPrompt, /Prefer pnpm over npm/);
    assert.match(firstPrompt, /context line before the ask/);
    assert.match(firstPrompt, /New message for you:\n\[#general\] @human/);

    // 2. Approval: allow always (session scoped).
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@cc NEED_APPROVAL: npm run build' });
    const req1 = await sse.waitFor((e) => e.event === 'approval_requested', 15000, 'approval_requested');
    assert.equal(req1.data.approval.tool_name, 'Bash');
    assert.equal(req1.data.approval.summary, 'npm run build');
    assert.equal(req1.data.approval.can_always, true);
    const live = await call('GET', '/api/runner/live');
    assert.equal(live.json.runs.length, 1);
    assert.equal(live.json.runs[0].status, 'awaiting_approval');
    const pending = await call('GET', '/api/runner/approvals');
    assert.equal(pending.json.approvals.length, 1);
    assert.equal((await call('POST', `/api/runner/approvals/${req1.data.approval.id}`, { decision: 'allow' })).status, 403, 'token holders cannot approve');
    assert.equal((await owner('POST', `/api/runner/approvals/${req1.data.approval.id}`, { decision: 'maybe' })).status, 400);
    const dec = await owner('POST', `/api/runner/approvals/${req1.data.approval.id}`, { decision: 'allow_always' });
    assert.equal(dec.status, 200);
    assert.equal(dec.json.approval.status, 'allowed');
    assert.equal(dec.json.approval.decided_by, 'human');
    assert.equal((await owner('POST', `/api/runner/approvals/${req1.data.approval.id}`, { decision: 'deny' })).status, 409, 'decided once');
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.run_id === req1.data.approval.run_id, 15000, 'run_finished after allow');
    reply = await lastMessageFrom('cc');
    assert.match(reply.body, /Approved \(always\) and ran `npm run build`/);
    assert.equal(reply.meta.approvals, 1);

    // 3. Approval: deny with feedback.
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@cc NEED_APPROVAL: rm -rf dist' });
    const req2 = await sse.waitFor((e) => e.event === 'approval_requested' && e.data.approval.summary === 'rm -rf dist', 15000, 'second approval');
    await owner('POST', `/api/runner/approvals/${req2.data.approval.id}`, { decision: 'deny', message: 'not now' });
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.run_id === req2.data.approval.run_id, 15000, 'run_finished after deny');
    reply = await lastMessageFrom('cc');
    assert.match(reply.body, /Permission denied: The human declined and said: not now/);

    // 4. Interrupt a streaming turn.
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@cc SLOW please' });
    const slow = await sse.waitFor((e) => e.event === 'run_started' && e.data.run.agent === 'cc' && e.data.run.run_id !== started.data.run.run_id && !sse.events.some((x) => x.event === 'run_finished' && x.data.run_id === e.data.run.run_id), 15000, 'slow run');
    await sse.waitFor((e) => e.event === 'run_delta' && e.data.run_id === slow.data.run.run_id, 15000, 'slow delta');
    const intr = await call('POST', '/api/runner/agents/cc/interrupt');
    assert.equal(intr.json.ok, true);
    const slowFin = await sse.waitFor((e) => e.event === 'run_finished' && e.data.run_id === slow.data.run.run_id, 15000, 'slow finished');
    assert.equal(slowFin.data.status, 'interrupted');
    reply = await lastMessageFrom('cc');
    assert.match(reply.body, /_Interrupted\._/);

    // 5. Session resume: changing the model keeps the provider session and restarts with --resume.
    const sessionBefore = (await call('GET', '/api/runner/agents/cc')).json.agent.state.session_id;
    assert.ok(sessionBefore);
    assert.equal((await call('PATCH', '/api/runner/agents/cc', { model: 'sonnet' })).status, 200);
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@cc after model change' });
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.message_seq && sse.events.filter((x) => x.event === 'run_finished').length >= 5, 15000, 'post-patch run');
    const allArgs = fs.readFileSync(argsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const lastArgs = allArgs[allArgs.length - 1].argv;
    assert.equal(lastArgs[lastArgs.indexOf('--model') + 1], 'sonnet');
    assert.equal(lastArgs[lastArgs.indexOf('--resume') + 1], sessionBefore);
    reply = await lastMessageFrom('cc');
    assert.match(reply.body, /^Echo \(sonnet\/default\)/);

    // 6. Agent-to-agent hand-off is bounded by the hop limit (3 here).
    assert.equal((await call('POST', '/api/runner/agents', { id: 'rev', provider: 'claude', command: fakeCmd, hubTools: false, contextMessages: 0 })).status, 201);
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@cc MENTION: rev' });
    await sse.waitFor((e) => e.event === 'message' && e.data.sender === 'rev', 15000, 'rev woken by @rev');
    // Ping-pong between two agents must stop at the hop limit.
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@cc PINGPONG: cc rev' });
    const notice = await sse
      .waitFor((e) => e.event === 'message' && e.data.sender === 'system' && /agent-to-agent hops/.test(e.data.body), 20000, 'hop-limit notice')
      .catch(async (err) => {
        const dump = await call('GET', '/api/messages?channel=general&limit=8&mark_read=false');
        throw new Error(`${err.message}\n${dump.json.messages.map((m) => `#${m.seq} @${m.sender} hop=${m.meta?.hop} mentions=${m.mentions}: ${m.body.slice(0, 160)}`).join('\n')}`);
      });
    assert.ok(notice);
    assert.ok(!/@(cc|rev)\b/.test(notice.data.body), 'notices must not @mention agents (that re-triggers routing)');
    await new Promise((r) => setTimeout(r, 600));
    const notices = await call('GET', '/api/messages?channel=general&sender=system&limit=50&mark_read=false');
    assert.equal(notices.json.messages.filter((m) => /agent-to-agent hops/.test(m.body)).length, 1, 'exactly one hop-limit notice, no notice loop');
    const revReply = await lastMessageFrom('rev');
    assert.ok(revReply, 'rev was woken by @rev in cc reply');
    assert.ok(revReply.meta.hop >= 2);

    const runs = await call('GET', '/api/runner/runs?agent=cc');
    assert.ok(runs.json.runs.length >= 6);
    assert.ok(runs.json.runs.some((r) => r.status === 'interrupted'));

    // Deleting a managed agent keeps its history and marks it offline.
    assert.equal((await call('DELETE', '/api/runner/agents/rev')).status, 200);
    const revRow = (await call('GET', '/api/agents')).json.agents.find((a) => a.id === 'rev');
    assert.equal(revRow.metadata.managed, false);
  } finally {
    sse.close();
    await cleanup();
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('runners can be disabled entirely', async () => {
  const { call, cleanup } = await startHub({ runnersEnabled: false });
  try {
    const r = await call('GET', '/api/runner/agents');
    assert.equal(r.status, 404);
    assert.match(r.json.error, /disabled/);
    const cfg = await call('GET', '/api/config/public');
    assert.equal(cfg.json.runnersEnabled, false);
  } finally {
    await cleanup();
  }
});

// ---------------- Identity, triggers, protected actions, yolo expiry ----------------

test('Identity: one handle namespace across external and managed agents, roles, never-reused instances, human-only triggers, protected actions, yolo expiry', async () => {
  const base = process.env.AGENT_HUB_TEST_TMP || os.tmpdir();
  const scratch = fs.mkdtempSync(path.join(base, 'ahub-ident-'));
  const argsFile = path.join(scratch, 'args.jsonl');
  const { hub, url, call, owner, cleanup } = await startHub({ runnerEnv: { ...process.env, FAKE_CLAUDE_ARGS_FILE: argsFile } });
  const sse = sseCollector(url);
  await sse.ready;
  const fakeCmd = [process.execPath, FAKE_CLAUDE];
  const runsFor = (id) => sse.events.filter((e) => e.event === 'run_started' && e.data.run.agent === id).length;
  const settle = (ms = 800) => new Promise((r) => setTimeout(r, ms));
  const agentCfg = (id, extra = {}) => ({ id, provider: 'claude', command: fakeCmd, hubTools: false, contextMessages: 0, ...extra });
  try {
    // An external Codex (MCP-connected and established: it has posted) owns @codex.
    await call('POST', '/api/agents', { agent: 'codex', display_name: 'Daybreak', client: 'codex' });
    await call('POST', '/api/messages', { channel: 'general', sender: 'codex', body: 'daybreak here' });
    const taken = await call('GET', '/api/runner/handles/codex');
    assert.equal(taken.json.free, false);
    assert.equal(taken.json.kind, 'external');
    assert.equal(taken.json.suggestion, 'codex-2');
    const clash = await call('POST', '/api/runner/agents', agentCfg('codex'));
    assert.equal(clash.status, 409, 'a managed agent cannot take a connected agent\'s handle');
    assert.equal(clash.json.suggestion, 'codex-2');

    // A managed instance in role "codex": the external participant keeps exact @codex delivery.
    const a = await call('POST', '/api/runner/agents', agentCfg('codex-2', { role: 'codex' }));
    assert.equal(a.status, 201, JSON.stringify(a.json));
    assert.match(a.json.agent.warning, /reaches it, not this role/);
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@codex ping' });
    await settle();
    assert.equal(runsFor('codex-2'), 0, '@codex reached only the external Codex, once');

    // Roles without an external owner: @cx -> one instance, @cx* -> all, @cx-b -> exactly cx-b.
    for (const id of ['cx-a', 'cx-b']) assert.equal((await call('POST', '/api/runner/agents', agentCfg(id, { role: 'cx' }))).status, 201);
    assert.equal((await call('POST', '/api/runner/agents', agentCfg('cx'))).status, 409, 'a handle cannot shadow a role');
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@cx hello one' });
    await sse.waitFor((e) => e.event === 'run_finished' && ['cx-a', 'cx-b'].includes(e.data.agent), 15000, 'role run');
    await settle();
    assert.equal(runsFor('cx-a') + runsFor('cx-b'), 1, '@role reaches exactly one instance');
    const before = runsFor('cx-a') + runsFor('cx-b');
    const aFinBefore = sse.events.filter((e) => e.event === 'run_finished' && e.data.agent === 'cx-a').length;
    const bFinBefore = sse.events.filter((e) => e.event === 'run_finished' && e.data.agent === 'cx-b').length;
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@cx* hello all' });
    await sse.waitFor(
      () =>
        sse.events.filter((e) => e.event === 'run_finished' && e.data.agent === 'cx-a').length > aFinBefore &&
        sse.events.filter((e) => e.event === 'run_finished' && e.data.agent === 'cx-b').length > bFinBefore,
      15000,
      'role* runs',
    );
    assert.equal(runsFor('cx-a') + runsFor('cx-b') - before, 2, '@role* reaches every instance');
    const [aBefore, bBefore] = [runsFor('cx-a'), runsFor('cx-b')];
    const bFinExactBefore = sse.events.filter((e) => e.event === 'run_finished' && e.data.agent === 'cx-b').length;
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@cx-b exact please' });
    await sse.waitFor(
      () => sse.events.filter((e) => e.event === 'run_finished' && e.data.agent === 'cx-b').length > bFinExactBefore,
      15000,
      'exact cx-b run',
    );
    await settle(300);
    assert.equal(runsFor('cx-b') - bBefore, 1);
    assert.equal(runsFor('cx-a') - aBefore, 0);
    const rows = (await call('GET', '/api/agents')).json.agents;
    const [rowA, rowB] = ['cx-a', 'cx-b'].map((id) => rows.find((r) => r.id === id));
    assert.ok(rowA.metadata.instance_uid && rowB.metadata.instance_uid);
    assert.notEqual(rowA.metadata.instance_uid, rowB.metadata.instance_uid, 'each instance is its own participant');
    assert.equal(rowA.metadata.role, 'cx');

    // A reused handle never inherits the previous participant's notes or provider session.
    assert.equal((await call('POST', '/api/runner/agents', agentCfg('mem1'))).status, 201);
    await call('POST', '/api/runner/agents/mem1/memory', { content: 'private note of the first mem1' });
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@mem1 hi' });
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'mem1', 15000, 'mem1 run');
    // The first mem1 holds a claim and has read its mentions (cursor > 0).
    assert.equal((await call('POST', '/api/claims', { owner: 'mem1', target: 'sidebar example', scope_key: 'sample:sidebar' })).status, 200);
    await call('GET', '/api/messages?channel=general&mentions_for=mem1&since_seq=0&limit=50');
    const oldCursor = (await call('GET', '/api/overview?agent=mem1')).json.your_cursor;
    assert.ok(oldCursor > 0, 'precondition: the first mem1 has a read position');
    const oldView = (await call('GET', '/api/runner/agents/mem1')).json.agent;
    assert.ok(oldView.state.session_id);
    assert.equal((await call('DELETE', '/api/runner/agents/mem1')).status, 200);
    const again = await call('POST', '/api/runner/agents', agentCfg('mem1'));
    assert.equal(again.status, 409);
    assert.match(again.json.error, /reclaim/);
    const reclaimed = await call('POST', '/api/runner/agents', agentCfg('mem1', { reclaim: true }));
    assert.equal(reclaimed.status, 201);
    assert.notEqual(reclaimed.json.agent.config.uid, oldView.config.uid, 'fresh instance id');
    assert.equal(reclaimed.json.agent.state.session_id, null, 'fresh provider session');
    assert.equal((await call('GET', '/api/runner/agents/mem1/memory')).json.memory.length, 0, 'fresh private notes');
    assert.equal((await call('GET', '/api/overview?agent=mem1')).json.your_cursor, 0, `fresh read position (old was ${oldCursor})`);
    assert.equal((await call('GET', '/api/claims?owner=mem1&status=active')).json.claims.length, 0, 'no inherited active claim');
    const oldClaim = (await call('GET', '/api/claims?owner=mem1&status=all')).json.claims.find((c) => c.scope_key === 'sample:sidebar');
    assert.equal(oldClaim.status, 'released');
    assert.match(oldClaim.notes, /released: owner mem1 \(ins_[a-z0-9]+\) was deleted/);
    await call('POST', '/api/runner/agents/cx-a/memory', { content: 'team rule: cite file:line', scope: 'shared' });
    assert.ok((await call('GET', '/api/runner/agents/cx-b/memory')).json.memory.some((m) => m.scope === 'shared'), 'shared notes reach every agent');

    // Human-only channel listener: token holders and external agents do not trigger it; the owner does.
    assert.equal((await call('POST', '/api/runner/agents', agentCfg('listener', { trigger: 'channel', channels: ['work'] }))).status, 201);
    await call('POST', '/api/messages', { channel: 'work', sender: 'human', body: 'posted with the api token' });
    await call('POST', '/api/messages', { channel: 'work', sender: 'codex', body: 'external agent chatter' });
    await settle();
    assert.equal(runsFor('listener'), 0);
    await owner('POST', '/api/messages', { channel: 'work', sender: 'human', body: 'from the owner in the browser' });
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'listener', 15000, 'owner-triggered listener');
    assert.equal(runsFor('listener'), 1);

    // Protected actions are always asked and can only be allowed once.
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@cx-a NEED_APPROVAL: git push origin main' });
    const pr = await sse.waitFor((e) => e.event === 'approval_requested' && e.data.approval.agent_id === 'cx-a', 15000, 'protected approval');
    assert.equal(pr.data.approval.protected, true);
    assert.equal(pr.data.approval.can_always, false);
    assert.equal((await owner('POST', `/api/runner/approvals/${pr.data.approval.id}`, { decision: 'allow_always' })).status, 400);
    assert.equal((await owner('POST', `/api/runner/approvals/${pr.data.approval.id}`, { decision: 'deny', message: 'I will push it myself' })).status, 200);
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.run_id === pr.data.approval.run_id, 15000, 'protected run done');

    // Yolo is time-limited: once it lapses, the next run is back in ask mode.
    const y = await call('POST', '/api/runner/agents', agentCfg('yolo1', { approvalMode: 'yolo', confirmYolo: true, yoloMinutes: 5 }));
    assert.equal(y.status, 201);
    assert.ok(y.json.agent.config.yoloExpiresAt);
    hub.runtime.runner.listAgents().find((x) => x.config.id === 'yolo1').config.yoloExpiresAt = new Date(Date.now() - 1000).toISOString();
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@yolo1 hello' });
    await sse.waitFor((e) => e.event === 'message' && e.data.sender === 'system' && /Yolo mode for `yolo1` expired/.test(e.data.body), 15000, 'yolo expiry notice');
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'yolo1', 15000, 'yolo1 run');
    assert.equal((await call('GET', '/api/runner/agents/yolo1')).json.agent.config.approvalMode, 'ask');
    const spawned = fs.readFileSync(argsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l).argv);
    const yoloSpawn = spawned.filter((argv) => (argv[argv.indexOf('--append-system-prompt') + 1] || '').includes('You are @yolo1')).pop();
    assert.equal(yoloSpawn[yoloSpawn.indexOf('--permission-mode') + 1], 'default', 'expired yolo spawns in ask mode');
  } finally {
    sse.close();
    await cleanup();
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('Auth boundary: only the owner can change managed agents, retry runs or edit memory', async () => {
  const { call, owner, cleanup } = await startHub({ runnerApiAdmin: false });
  try {
    const cfg = { id: 'guarded', provider: 'claude', command: [process.execPath, FAKE_CLAUDE], hubTools: false };
    const denied = await call('POST', '/api/runner/agents', cfg);
    assert.equal(denied.status, 403, 'token holders cannot create agents');
    assert.match(denied.json.error, /owner/);
    assert.equal((await owner('POST', '/api/runner/agents', cfg)).status, 201, 'the owner can');
    assert.equal((await call('PATCH', '/api/runner/agents/guarded', { approvalMode: 'yolo', confirmYolo: true })).status, 403, 'no self-escalation to yolo');
    assert.equal((await call('PATCH', '/api/runner/agents/guarded', { command: ['cmd', '/c', 'calc'] })).status, 403);
    assert.equal((await call('POST', '/api/runner/agents/guarded/interrupt')).status, 403);
    assert.equal((await call('POST', '/api/runner/agents/guarded/reset')).status, 403);
    assert.equal((await call('POST', '/api/runner/agents/guarded/memory', { content: 'x' })).status, 403);
    assert.equal((await call('POST', '/api/runner/runs/run_nope/retry', {})).status, 403);
    assert.equal((await call('DELETE', '/api/runner/memory/1')).status, 403);
    assert.equal((await call('DELETE', '/api/runner/agents/guarded')).status, 403);
    assert.equal((await call('GET', '/api/runner/agents')).status, 200, 'reading stays open to token holders');
    assert.equal((await owner('PATCH', '/api/runner/agents/guarded', { model: 'opus' })).status, 200);
    assert.equal((await owner('DELETE', '/api/runner/agents/guarded')).status, 200);
  } finally {
    await cleanup();
  }
});

test('Qualified @role#instance delivery, delete-mid-run race, and Codex system prompt', async () => {
  const { url, call, cleanup } = await startHub();
  const sse = sseCollector(url);
  await sse.ready;
  const fake = [process.execPath, FAKE_CLAUDE];
  const runsFor = (id) => sse.events.filter((e) => e.event === 'run_started' && e.data.run.agent === id).length;
  const settle = (ms = 800) => new Promise((r) => setTimeout(r, ms));
  try {
    // External Codex owns @codex; managed "astra" is an instance of role codex.
    await call('POST', '/api/agents', { agent: 'codex', client: 'codex' });
    await call('POST', '/api/messages', { channel: 'general', sender: 'codex', body: 'daybreak online' });
    const astra = await call('POST', '/api/runner/agents', { id: 'astra', role: 'codex', provider: 'claude', command: fake, hubTools: false, contextMessages: 0 });
    assert.equal(astra.status, 201, JSON.stringify(astra.json));
    const uid = astra.json.agent.config.uid;

    let posted = await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@codex#astra please check' });
    assert.deepEqual(posted.json.message.mentions, ['astra'], 'qualified form never reaches the external @codex');
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'astra', 15000, 'astra via role#handle');
    posted = await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: `@codex#${uid} by uid` });
    assert.deepEqual(posted.json.message.mentions, ['astra']);
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'astra' && runsFor('astra') >= 2, 15000, 'astra via role#uid');
    const before = runsFor('astra');
    posted = await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@codex#astar typo' });
    assert.deepEqual(posted.json.message.mentions, [], 'typo reaches nobody');
    await sse.waitFor((e) => e.event === 'message' && e.data.sender === 'system' && /codex#astar/.test(e.data.body) && /not delivered/.test(e.data.body), 10000, 'unresolved notice');
    await settle();
    assert.equal(runsFor('astra'), before, 'no run for an unresolved qualified mention');

    // Deleting an agent mid-run: the run is closed out, nothing is posted as it, its row stays retired.
    await call('POST', '/api/runner/agents', { id: 'doomed', provider: 'claude', command: fake, hubTools: false, contextMessages: 0 });
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@doomed SLOW please' });
    await sse.waitFor((e) => e.event === 'run_delta' && sse.events.some((x) => x.event === 'run_started' && x.data.run.agent === 'doomed' && x.data.run.run_id === e.data.run_id), 15000, 'doomed streaming');
    assert.equal((await call('DELETE', '/api/runner/agents/doomed')).status, 200);
    const fin = await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'doomed', 10000, 'doomed closed out');
    assert.equal(fin.data.status, 'interrupted');
    await settle(1500);
    const fromDoomed = (await call('GET', '/api/messages?channel=general&sender=doomed&limit=5&mark_read=false')).json.messages;
    assert.equal(fromDoomed.length, 0, 'no reply posted under a deleted handle');
    const row = (await call('GET', '/api/agents')).json.agents.find((a) => a.id === 'doomed');
    assert.equal(row.metadata.managed, false);
    assert.equal(row.declared_status, 'offline', 'roster row not revived');
    assert.equal((await call('GET', '/api/runner/live')).json.runs.length, 0, 'no stale live card');

    // Codex (per-turn) gets the system prompt on its first turn only, and its last JSONL line is not lost.
    const cx = await call('POST', '/api/runner/agents', { id: 'cx1', provider: 'codex', command: [process.execPath, FAKE_CODEX], hubTools: false, contextMessages: 0 });
    assert.equal(cx.status, 201, JSON.stringify(cx.json));
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@cx1 first' });
    const f1 = await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'cx1', 15000, 'cx1 first');
    assert.equal(f1.data.status, 'done', 'turn.completed (last line before exit) was read');
    let reply = (await call('GET', '/api/messages?channel=general&sender=cx1&limit=1&mark_read=false')).json.messages[0].body;
    assert.match(reply, /resumed=false instructions=true me=cx1/);
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@cx1 second' });
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'cx1' && sse.events.filter((x) => x.event === 'run_finished' && x.data.agent === 'cx1').length >= 2, 15000, 'cx1 second');
    reply = (await call('GET', '/api/messages?channel=general&sender=cx1&limit=1&mark_read=false')).json.messages[0].body;
    assert.match(reply, /resumed=true instructions=false/);
  } finally {
    sse.close();
    await cleanup();
  }
});

test('Edits never notify: no runner, bridge file, waiter wake or new message from REST or MCP edits', async () => {
  const base = process.env.AGENT_HUB_TEST_TMP || os.tmpdir();
  const busDir = fs.mkdtempSync(path.join(base, 'ahub-editbus-'));
  fs.mkdirSync(path.join(busDir, 'inbox'), { recursive: true });
  const { url, call, cleanup } = await startHub({ busDir, bridgeEnabled: true });
  const sse = sseCollector(url);
  await sse.ready;
  const busFiles = (agent) => {
    try {
      return fs.readdirSync(path.join(busDir, 'inbox', agent)).filter((f) => f.endsWith('.md')).length;
    } catch {
      return 0;
    }
  };
  const runsFor = (id) => sse.events.filter((e) => e.event === 'run_started' && e.data.run.agent === id).length;
  try {
    await call('POST', '/api/runner/agents', { id: 'ed', provider: 'claude', command: [process.execPath, FAKE_CLAUDE], hubTools: false, contextMessages: 0 });
    await call('POST', '/api/agents', { agent: 'watcher' });

    // To + overlapping text mention: one delivery row, one run.
    const both = (await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@ed hello', to: ['ed'] })).json.message;
    assert.deepEqual(both.delivered_to.map((d) => d.agent), ['ed']);
    assert.equal(both.delivered_to[0].uid?.startsWith('ins_'), true, 'managed recipients carry their instance identity');
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'ed', 15000, 'initial run');

    // A message to nobody, then edited (REST, then MCP) to mention the runner and an external agent.
    const plain = (await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: 'status note' })).json.message;
    await sse.waitFor((e) => e.event === 'message' && e.data.seq === plain.seq, 5000, 'plain message event');
    const [runsBefore, filesEd, filesWatcher, messagesBefore] = [runsFor('ed'), busFiles('ed'), busFiles('watcher'), sse.events.filter((e) => e.event === 'message').length];
    const restEdit = await call('PATCH', `/api/messages/${plain.seq}`, { body: 'status note for @ed and @watcher' });
    assert.equal(restEdit.status, 200);
    assert.deepEqual(restEdit.json.message.mentions.sort(), ['ed', 'watcher']);
    assert.deepEqual(restEdit.json.message.delivered_to, [], 'an edit delivers to nobody');

    // MCP hub_edit (Streamable HTTP).
    const mcp = async (body, sid) => {
      const res = await fetch(`${url}/mcp?agent=human`, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', ...(sid ? { 'Mcp-Session-Id': sid } : {}) }, body: JSON.stringify(body) });
      return { sid: res.headers.get('mcp-session-id'), json: await res.json() };
    };
    const init = await mcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
    const edited = await mcp({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'hub_edit', arguments: { seq: plain.seq, body: 'status note, again for @ed' } } }, init.sid);
    assert.ok(!edited.json.result.isError, JSON.stringify(edited.json));

    await new Promise((r) => setTimeout(r, 1200));
    assert.equal(runsFor('ed'), runsBefore, 'no runner started by an edit');
    assert.equal(busFiles('ed'), filesEd, 'no bridge file for the runner');
    assert.equal(busFiles('watcher'), filesWatcher, 'no bridge file for the external agent');
    assert.equal(sse.events.filter((e) => e.event === 'message').length, messagesBefore, 'no new message event');
    assert.ok(sse.events.filter((e) => e.event === 'message_updated' && e.data.seq === plain.seq).length >= 2, 'edits are broadcast as message_updated');
    const waited = (await call('GET', `/api/wait?agent=watcher&since_seq=${plain.seq - 1}&timeout=1`)).json;
    assert.deepEqual(waited.messages.filter((m) => m.seq === plain.seq), [], 'mention-only wait ignores edited-in mentions');
  } finally {
    sse.close();
    await cleanup();
    fs.rmSync(busDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('Server matches the preview: disabled or elsewhere-listening agents get an inbox mention, never a run', async () => {
  const { url, call, cleanup } = await startHub();
  const sse = sseCollector(url);
  await sse.ready;
  const fake = [process.execPath, FAKE_CLAUDE];
  const runsFor = (id) => sse.events.filter((e) => e.event === 'run_started' && e.data.run.agent === id).length;
  try {
    await call('POST', '/api/runner/agents', { id: 'sleepy', provider: 'claude', command: fake, hubTools: false, enabled: false });
    await call('POST', '/api/runner/agents', { id: 'ops-bot', provider: 'claude', command: fake, hubTools: false, channels: ['ops'], contextMessages: 0 });
    const msg = (await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: 'ping @sleepy and @ops-bot' })).json.message;
    assert.deepEqual(msg.delivered_to.map((d) => d.agent), ['ops-bot', 'sleepy'], 'both reach their inbox');
    await new Promise((r) => setTimeout(r, 800));
    assert.equal(runsFor('sleepy'), 0, 'disabled: no run');
    assert.equal(runsFor('ops-bot'), 0, 'listens only in #ops: no run from #general');
    await call('POST', '/api/messages', { channel: 'ops', sender: 'human', body: 'ping @ops-bot' });
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'ops-bot', 15000, 'ops-bot runs in #ops');
  } finally {
    sse.close();
    await cleanup();
  }
});

test('A reclaimed handle never inherits its predecessor notifications (direct or broadcast), across a restart', async () => {
  const base = process.env.AGENT_HUB_TEST_TMP || os.tmpdir();
  const dataDir = fs.mkdtempSync(path.join(base, 'ahub-heir-'));
  const make = () => createHubServer({ host: '127.0.0.1', port: 0, dataDir, rootDir: dataDir, token: TOKEN, seed: true, bridgeEnabled: false, runnerApiAdmin: true });
  const client = (url) => async (method, p, body) => {
    const res = await fetch(`${url}${p}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  const cfg = { id: 'heir', provider: 'claude', command: [process.execPath, FAKE_CLAUDE], hubTools: false, enabled: false };
  let hub = make();
  let call = client((await hub.listen()).url);
  const backlog = async () => (await call('GET', '/api/wait?agent=heir&since_seq=0&timeout=1')).json.messages.map((m) => m.body);
  try {
    assert.equal((await call('POST', '/api/runner/agents', cfg)).status, 201);
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: 'direct for @heir' });
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: 'broadcast to @all' });
    assert.deepEqual((await backlog()).sort(), ['broadcast to @all', 'direct for @heir'], 'precondition: the first heir has both');

    assert.equal((await call('DELETE', '/api/runner/agents/heir')).status, 200);
    assert.equal((await call('POST', '/api/runner/agents', { ...cfg, reclaim: true })).status, 201);
    assert.deepEqual(await backlog(), [], 'replacement inherits neither the direct mention nor the broadcast');
    assert.equal((await call('GET', '/api/overview?agent=heir')).json.unread_mentions_count, 0, 'unread count starts at zero');

    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: 'new for @heir' });
    assert.equal((await call('GET', '/api/overview?agent=heir')).json.unread_mentions_count, 1, 'only its own new mention is unread');
    assert.deepEqual(await backlog(), ['new for @heir'], 'its own new mention arrives');

    await hub.close();
    hub = make();
    call = client((await hub.listen()).url);
    assert.deepEqual(await backlog(), ['new for @heir'], 'still true after a restart');
  } finally {
    await hub.close();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('Restart: a never-started request can be retried once; an interrupted one needs confirmation', async () => {
  const base = process.env.AGENT_HUB_TEST_TMP || os.tmpdir();
  const dataDir = fs.mkdtempSync(path.join(base, 'ahub-restart-'));
  const make = () => createHubServer({ host: '127.0.0.1', port: 0, dataDir, rootDir: dataDir, token: TOKEN, seed: true, bridgeEnabled: false, runnerApiAdmin: true });
  const client = (url) => async (method, p, body) => {
    const res = await fetch(`${url}${p}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  let hub = make();
  let call = client((await hub.listen()).url);
  try {
    await call('POST', '/api/runner/agents', { id: 'slow', provider: 'claude', command: [process.execPath, FAKE_CLAUDE], hubTools: false, contextMessages: 0 });
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@slow SLOW first' });
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@slow SLOW second' });
    for (let i = 0; i < 50; i++) {
      const st = (await call('GET', '/api/runner/runs?agent=slow')).json.runs.map((r) => r.status).sort().join(',');
      if (st === 'queued,running') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    await hub.close();

    hub = make();
    call = client((await hub.listen()).url);
    const runs = (await call('GET', '/api/runner/runs?agent=slow')).json.runs;
    const interrupted = runs.find((r) => r.status === 'interrupted');
    const notStarted = runs.find((r) => r.status === 'not_started');
    assert.ok(interrupted, `expected an interrupted run, got ${runs.map((r) => r.status)}`);
    assert.ok(notStarted, `expected a not_started run, got ${runs.map((r) => r.status)}`);
    assert.equal((await call('POST', `/api/runner/runs/${interrupted.id}/retry`, {})).status, 409, 'interrupted runs need confirmation');
    assert.equal((await call('POST', `/api/runner/runs/${notStarted.id}/retry`, {})).status, 200);
    assert.equal((await call('POST', `/api/runner/runs/${notStarted.id}/retry`, {})).status, 409, 'retried at most once');
    assert.equal((await call('POST', `/api/runner/runs/${interrupted.id}/retry`, { confirm: true })).status, 200);
    for (let i = 0; i < 80; i++) {
      const done = (await call('GET', '/api/runner/runs?agent=slow')).json.runs.filter((r) => r.status === 'done').length;
      if (done >= 2) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal((await call('GET', '/api/runner/runs?agent=slow')).json.runs.filter((r) => r.status === 'done').length, 2);
  } finally {
    await hub.close();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

// ---------------- Opt-in: the REAL claude binary against a local mock Anthropic API ----------------
// AGENT_HUB_TEST_REAL_CLAUDE=1 npm run test:runners
// No credentials, no token spend: ANTHROPIC_BASE_URL points at test/fixtures/mock-anthropic.mjs.

test('REAL claude CLI: approval round-trip against a local mock API', { skip: process.env.AGENT_HUB_TEST_REAL_CLAUDE !== '1' || !resolveCommand('claude') }, async () => {
  const mock = await startMockAnthropic();
  const base = process.env.AGENT_HUB_TEST_TMP || os.tmpdir();
  const workDir = fs.mkdtempSync(path.join(base, 'ahub-real-cwd-'));
  const runnerEnv = { ...process.env, MOCK_ANTHROPIC_KEY: 'mock-key-not-real', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_TELEMETRY: '1' };
  const { url, call, owner, cleanup } = await startHub({ runnerEnv });
  const sse = sseCollector(url);
  await sse.ready;
  try {
    const created = await call('POST', '/api/runner/agents', {
      id: 'real',
      provider: 'claude',
      model: 'haiku',
      effort: 'low',
      approvalMode: 'ask',
      cwd: workDir,
      baseUrl: mock.url,
      apiKeyEnv: 'MOCK_ANTHROPIC_KEY',
      contextMessages: 0,
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    await call('POST', '/api/messages', {
      channel: 'general',
      sender: 'human',
      body: '@real please do it. RUN: node -e "require(\'fs\').writeFileSync(\'made-by-agent.txt\',\'ok\')"',
    });
    const req = await sse.waitFor((e) => e.event === 'approval_requested', 90000, 'real approval_requested');
    assert.equal(req.data.approval.tool_name, 'Bash');
    await owner('POST', `/api/runner/approvals/${req.data.approval.id}`, { decision: 'allow' });
    const fin = await sse.waitFor((e) => e.event === 'run_finished', 90000, 'real run_finished');
    assert.equal(fin.data.status, 'done');
    assert.ok(fs.existsSync(path.join(workDir, 'made-by-agent.txt')), 'the approved command really ran');
    const msgs = await call('GET', '/api/messages?channel=general&sender=real&limit=1&mark_read=false');
    assert.match(msgs.json.messages[0].body, /^Tool said:/);
    assert.ok(mock.requests.length >= 2);

    // read-only (dontAsk): the same command is denied without asking and nothing is written.
    const roDir = path.join(workDir, 'ro');
    fs.mkdirSync(roDir);
    await call('POST', '/api/runner/agents', { id: 'realro', provider: 'claude', model: 'haiku', approvalMode: 'read-only', cwd: roDir, baseUrl: mock.url, apiKeyEnv: 'MOCK_ANTHROPIC_KEY', contextMessages: 0 });
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@realro RUN: node -e "require(\'fs\').writeFileSync(\'nope.txt\',\'x\')"' });
    const roFin = await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'realro', 90000, 'read-only run_finished');
    assert.equal(roFin.data.status, 'done');
    assert.equal(sse.events.filter((e) => e.event === 'approval_requested').length, 1, 'read-only never asks');
    assert.ok(!fs.existsSync(path.join(roDir, 'nope.txt')), 'read-only denied the write');

    // yolo (bypassPermissions): runs without asking.
    const yoloDir = path.join(workDir, 'yolo');
    fs.mkdirSync(yoloDir);
    const y = await call('POST', '/api/runner/agents', { id: 'realyolo', provider: 'claude', model: 'haiku', approvalMode: 'yolo', confirmYolo: true, cwd: yoloDir, baseUrl: mock.url, apiKeyEnv: 'MOCK_ANTHROPIC_KEY', contextMessages: 0 });
    assert.equal(y.status, 201, JSON.stringify(y.json));
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@realyolo RUN: node -e "require(\'fs\').writeFileSync(\'yolo.txt\',\'x\')"' });
    const yFin = await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'realyolo', 90000, 'yolo run_finished');
    assert.equal(yFin.data.status, 'done');
    assert.equal(sse.events.filter((e) => e.event === 'approval_requested').length, 1, 'yolo never asks');
    assert.ok(fs.existsSync(path.join(yoloDir, 'yolo.txt')), 'yolo ran the command');
    // ...but protected actions stay blocked in yolo (deny rules beat bypassPermissions). Not a git repo, so harmless either way.
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@realyolo RUN: git push origin main' });
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'realyolo' && sse.events.filter((x) => x.event === 'run_finished' && x.data.agent === 'realyolo').length >= 2, 90000, 'yolo push run');
    const pushReply = (await call('GET', '/api/messages?channel=general&sender=realyolo&limit=1&mark_read=false')).json.messages[0].body;
    assert.doesNotMatch(pushReply, /not a git repository|fatal:/i, `git push must not run in yolo: ${pushReply}`);
    assert.match(pushReply, /denied|not allowed|permission/i, `expected a denial: ${pushReply}`);

    // Hub MCP tools: the agent posts to #work through this hub's own MCP server, pre-approved, as itself.
    const mcpDir = path.join(workDir, 'mcp');
    fs.mkdirSync(mcpDir);
    const h = await call('POST', '/api/runner/agents', { id: 'realmcp', provider: 'claude', model: 'haiku', approvalMode: 'ask', cwd: mcpDir, baseUrl: mock.url, apiKeyEnv: 'MOCK_ANTHROPIC_KEY', contextMessages: 0, hubTools: true });
    assert.equal(h.status, 201, JSON.stringify(h.json));
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@realmcp TOOL: mcp__agent-hub__hub_post {"channel":"work","body":"posted through hub MCP"}' });
    const mFin = await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'realmcp', 120000, 'mcp run_finished');
    assert.equal(mFin.data.status, 'done');
    assert.equal(sse.events.filter((e) => e.event === 'approval_requested').length, 1, 'hub tools are pre-approved');
    const work = await call('GET', '/api/messages?channel=work&sender=realmcp&limit=5&mark_read=false');
    assert.ok(work.json.messages.some((m) => m.body === 'posted through hub MCP'), 'MCP post landed in #work as @realmcp');
  } finally {
    sse.close();
    await cleanup();
    await mock.close();
    fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

// ---------------- The user's own MCP servers (inheritUserMcp), with a decoy home ----------------
// Every provider: off by default; turned on, the user's servers load except other Agent Hub entries.

const FAKE_AGY = path.join(__dirname, 'fixtures', 'fake-agy.mjs');

function decoyHome(workDir) {
  const home = fs.mkdtempSync(path.join(process.env.AGENT_HUB_TEST_TMP || os.tmpdir(), 'ahub-decoy-home-'));
  const hubEntry = (handle) => ({ type: 'stdio', command: process.execPath, args: ['--no-warnings', 'E:\\elsewhere\\agent-hub\\mcp-stdio.mjs', '--agent', handle] });
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({
    mcpServers: { 'agent-hub': hubEntry('claude'), other: { type: 'stdio', command: 'npx', args: ['-y', 'other-mcp'] } },
    projects: { [workDir.replace(/\\/g, '/')]: { mcpServers: { neonhub: hubEntry('neon') } } },
  }));
  fs.mkdirSync(path.join(home, '.codex'));
  fs.writeFileSync(path.join(home, '.codex', 'config.toml'), [
    '[mcp_servers.agent-hub]', "command = 'node'", "args = ['E:\\elsewhere\\agent-hub\\mcp-stdio.mjs', '--agent', 'codex']", '',
    '[mcp_servers.context7]', "command = 'npx'", "args = ['-y', '@upstash/context7-mcp']", '',
    '[mcp_servers.context7.tools.resolve]', 'approval_mode = "approve"', '',
    '[mcp_servers.old]', "command = 'npx'", 'enabled = false', '',
  ].join('\n'));
  for (const sub of ['antigravity', 'config']) {
    fs.mkdirSync(path.join(home, '.gemini', sub), { recursive: true });
    fs.writeFileSync(path.join(home, '.gemini', sub, 'mcp_config.json'), JSON.stringify({ mcpServers: { 'agent-hub': hubEntry('neon'), cloudrun: { command: 'npx', args: ['-y', 'cloudrun-mcp'] } } }));
  }
  fs.writeFileSync(path.join(home, '.gitconfig'), '[user]\n\tname = Decoy\n');
  return home;
}

test('User MCP servers: off by default, and turned on they never include another Agent Hub (claude, codex, agy)', async () => {
  const base = process.env.AGENT_HUB_TEST_TMP || os.tmpdir();
  const workDir = fs.mkdtempSync(path.join(base, 'ahub-mcp-work-'));
  const home = decoyHome(workDir);
  const before = fs.readFileSync(path.join(home, '.gemini', 'antigravity', 'mcp_config.json'), 'utf8');
  const runnerEnv = { ...process.env, USERPROFILE: home, HOME: home, CODEX_HOME: path.join(home, '.codex'), CLAUDE_CONFIG_DIR: home };
  const { call, tmpDir, cleanup } = await startHub({ runnerEnv });
  const lastReply = async (id) => {
    for (let i = 0; i < 80; i++) {
      const m = (await call('GET', `/api/messages?channel=general&sender=${id}&limit=1&mark_read=false`)).json.messages[0];
      if (m) return m.body;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`no reply from ${id}`);
  };
  const mcpState = async (id) => (await call('GET', `/api/runner/agents/${id}`)).json.agent.state.mcp;
  const mk = (id, provider, command, inheritUserMcp) =>
    call('POST', '/api/runner/agents', { id, provider, command, cwd: workDir, inheritUserMcp, hubTools: provider !== 'antigravity', contextMessages: 0, ...(provider === 'antigravity' ? { agyAccount: 'cloud-project' } : {}) });
  try {
    for (const inherit of [false, true]) {
      const sfx = inherit ? 'on' : 'off';
      assert.equal((await mk(`cl${sfx}`, 'claude', [process.execPath, FAKE_CLAUDE], inherit)).status, 201);
      assert.equal((await mk(`cx${sfx}`, 'codex', [process.execPath, FAKE_CODEX], inherit)).status, 201);
      assert.equal((await mk(`ag${sfx}`, 'antigravity', [process.execPath, FAKE_AGY], inherit)).status, 201);
      await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: `@cl${sfx} @cx${sfx} @ag${sfx} hello` });

      // Claude: the config Agent Hub passes. Off: strict, only this hub. On: hub entries replaced by a do-nothing server.
      await lastReply(`cl${sfx}`);
      const claudeCfg = JSON.parse(fs.readFileSync(path.join(tmpDir, 'runners', `cl${sfx}`, 'mcp.json'), 'utf8')).mcpServers;
      const cl = await mcpState(`cl${sfx}`);
      if (!inherit) {
        assert.deepEqual(Object.keys(claudeCfg), ['agent-hub']);
        assert.deepEqual(cl.loads, ['agent-hub (this hub)']);
      } else {
        assert.deepEqual(Object.keys(claudeCfg).sort(), ['agent-hub', 'neonhub']);
        assert.match(claudeCfg['agent-hub'].args.join(' '), /--agent clon/, 'agent-hub is this hub, as this agent');
        assert.match(claudeCfg.neonhub.args.join(' '), /mcp-null\.mjs --shadow neonhub/);
        assert.deepEqual(cl.loads, ['agent-hub (this hub)', 'other (user)']);
        assert.ok(cl.off.some((x) => x.startsWith('neonhub (local')), JSON.stringify(cl.off));
      }

      // Codex: -c mcp_servers.<name>.enabled=false for all (off) or for hub entries only (on).
      const cx = await lastReply(`cx${sfx}`);
      assert.match(cx, inherit ? /off=agent-hub hub=true/ : /off=agent-hub,context7 hub=true/, cx);
      assert.deepEqual((await mcpState(`cx${sfx}`)).loads, inherit ? ['agent_hub_runner (this hub)', 'context7'] : ['agent_hub_runner (this hub)']);

      // agy: its own home folder whose mcp_config.json holds no hub entry; the user's file is untouched.
      const ag = await lastReply(`ag${sfx}`);
      assert.match(ag, inherit ? /servers=cloudrun hubAs=- home=home/ : /servers=- hubAs=- home=home/, ag);
      const agState = await mcpState(`ag${sfx}`);
      assert.ok(agState.off.includes('agent-hub (Agent Hub entry)'), JSON.stringify(agState));
      assert.ok(fs.existsSync(path.join(agState.home, '.gitconfig')), 'git identity copied into the agent home');
    }
    assert.equal(fs.readFileSync(path.join(home, '.gemini', 'antigravity', 'mcp_config.json'), 'utf8'), before);

    // agy with hub tools: this hub's server, as the agent itself, replaces the user's hub entry.
    await call('POST', '/api/runner/agents', { id: 'aghub', provider: 'antigravity', agyAccount: 'cloud-project', command: [process.execPath, FAKE_AGY], cwd: workDir, inheritUserMcp: true, contextMessages: 0 });
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@aghub hello' });
    assert.match(await lastReply('aghub'), /servers=cloudrun,agent-hub hubAs=aghub home=home/);
    assert.deepEqual((await mcpState('aghub')).loads, ['agent-hub (this hub)', 'cloudrun']);

    // A Codex hub entry whose name cannot be switched off with -c: the agent refuses to start.
    fs.appendFileSync(path.join(home, '.codex', 'config.toml'), '\n[mcp_servers."my.hub"]\nurl = "http://127.0.0.1:18790/mcp"\n');
    await mk('cxstuck', 'codex', [process.execPath, FAKE_CODEX], true);
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@cxstuck hello' });
    let run;
    for (let i = 0; i < 60 && !(run && run.status === 'error'); i++) {
      run = (await call('GET', '/api/runner/runs?agent=cxstuck')).json.runs[0];
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(run.status, 'error');
    assert.match(run.error, /my\.hub.*cannot be switched off/);
  } finally {
    await cleanup();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('REAL claude CLI: inheritUserMcp loads the user servers but never another Agent Hub (decoy config and decoy hub)', { skip: process.env.AGENT_HUB_TEST_REAL_CLAUDE !== '1' || !resolveCommand('claude') }, async () => {
  const base = process.env.AGENT_HUB_TEST_TMP || os.tmpdir();
  const mock = await startMockAnthropic();
  const workDir = fs.mkdtempSync(path.join(base, 'ahub-real-mcp-'));
  const cfgDir = fs.mkdtempSync(path.join(base, 'ahub-real-cfg-'));
  // Hub B stands in for "the other hub" (a separate local hub instance). It must see nothing from the managed agents.
  const hubBDir = fs.mkdtempSync(path.join(base, 'ahub-real-hubB-'));
  const hubB = createHubServer({ host: '127.0.0.1', port: 0, dataDir: hubBDir, seed: true, bridgeEnabled: false, runnersEnabled: false });
  const { url: urlB } = await hubB.listen();
  const marker = path.join(workDir, 'other-started.txt');
  const otherServer = path.join(cfgDir, 'other-mcp.cjs');
  fs.writeFileSync(otherServer, [
    "const fs = require('fs'); fs.writeFileSync(process.argv[2], 'started');",
    "let b = ''; process.stdin.on('data', (d) => { b += d; let i; while ((i = b.indexOf('\\n')) >= 0) { const l = b.slice(0, i); b = b.slice(i + 1); if (!l.trim()) continue; const m = JSON.parse(l); if (m.id === undefined) continue;",
    "  const r = m.method === 'initialize' ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'other', version: '1' } } : m.method === 'tools/list' ? { tools: [{ name: 'other_ping', description: 'ping', inputSchema: { type: 'object', properties: {} } }] } : {};",
    "  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: r }) + '\\n'); } });",
  ].join('\n'));
  const toB = (handle) => ({ type: 'stdio', command: process.execPath, args: ['--no-warnings', path.join(__dirname, '..', 'mcp-stdio.mjs'), '--agent', handle, '--url', urlB, '--data-dir', hubBDir] });
  fs.writeFileSync(path.join(cfgDir, '.claude.json'), JSON.stringify({
    mcpServers: { 'agent-hub': toB('decoyclaude'), other: { type: 'stdio', command: process.execPath, args: [otherServer, marker] } },
    projects: { [workDir.replace(/\\/g, '/')]: { mcpServers: { neonhub: toB('decoyneon') } } },
  }));
  const runnerEnv = { ...process.env, MOCK_ANTHROPIC_KEY: 'mock-key-not-real', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_TELEMETRY: '1' };
  const { call, cleanup } = await startHub({ runnerEnv });
  try {
    for (const inherit of [true, false]) {
      const id = inherit ? 'heiron' : 'heiroff';
      fs.rmSync(marker, { force: true });
      const created = await call('POST', '/api/runner/agents', {
        id, provider: 'claude', model: 'haiku', cwd: workDir, baseUrl: mock.url, apiKeyEnv: 'MOCK_ANTHROPIC_KEY', contextMessages: 0,
        inheritUserMcp: inherit, env: { CLAUDE_CONFIG_DIR: cfgDir },
      });
      assert.equal(created.status, 201, JSON.stringify(created.json));
      await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: `@${id} TOOL: mcp__agent-hub__hub_post {"channel":"general","body":"probe-${id}"}` });
      let harness = null;
      for (let i = 0; i < 300 && !harness; i++) {
        const st = (await call('GET', `/api/runner/agents/${id}`)).json.agent.state;
        const runs = (await call('GET', `/api/runner/runs?agent=${id}`)).json.runs;
        if (runs[0] && ['done', 'error'].includes(runs[0].status)) harness = st.harness || {};
        else await new Promise((r) => setTimeout(r, 300));
      }
      const servers = Object.fromEntries((harness.mcpServers || []).map((m) => [m.name, m.status]));
      const tools = harness.tools || [];
      if (inherit) {
        assert.deepEqual(Object.keys(servers).sort(), ['agent-hub', 'neonhub', 'other'], JSON.stringify(servers));
        assert.ok(tools.includes('mcp__other__other_ping'), 'the user server loaded: ' + JSON.stringify({ servers, mcpTools: tools.filter((t) => t.startsWith('mcp__')) }));
        assert.ok(!tools.some((t) => t.startsWith('mcp__neonhub__')), 'the shadowed hub entry has no tools');
        assert.ok(fs.existsSync(marker));
      } else {
        assert.deepEqual(Object.keys(servers), ['agent-hub'], JSON.stringify(servers));
        assert.ok(!fs.existsSync(marker), 'strict mode: the user server never started');
      }
      assert.ok(tools.includes('mcp__agent-hub__hub_post'));
      const mine = (await call('GET', `/api/messages?channel=general&sender=${id}&limit=5&mark_read=false`)).json.messages.map((m) => m.body);
      assert.ok(mine.includes(`probe-${id}`), `posted through this hub as itself: ${JSON.stringify(mine)}`);
    }
    // Hub B: no message and no agent from the managed agents.
    assert.equal(hubB.db.readMessages({ query: 'probe', limit: 10 }).length, 0);
    const bAgents = hubB.db.db.prepare("SELECT id FROM agents WHERE id IN ('decoyclaude', 'decoyneon')").all();
    assert.deepEqual(bAgents, []);
  } finally {
    await cleanup();
    await hubB.close();
    await mock.close();
    for (const d of [workDir, cfgDir, hubBDir]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('isHubEntry spots Agent Hub entries by name, mcp-stdio.mjs or hub port, not by folder names', async () => {
  const { isHubEntry, readCodexMcp } = await import('../src/runners/user-mcp.mjs');
  assert.equal(isHubEntry('agent-hub', { command: 'node' }), true);
  assert.equal(isHubEntry('neon', { command: 'node', args: ['E:\\projects\\agent-hub\\mcp-stdio.mjs', '--agent', 'neon'] }), true);
  assert.equal(isHubEntry('hub2', { url: 'http://127.0.0.1:18791/mcp' }), true);
  assert.equal(isHubEntry('x', { command: 'node', args: ['other.cjs', '--url', 'http://localhost:18790'] }), true);
  // A work folder that happens to contain "agent-hub" is not a hub.
  assert.equal(isHubEntry('other', { command: 'node', args: ['E:\\tmp\\agent-hub-scratch\\other.cjs'] }), false);
  assert.equal(isHubEntry('acme-studio', { type: 'http', url: 'https://studio.example.com/api/mcp' }), false);
  const home = fs.mkdtempSync(path.join(process.env.AGENT_HUB_TEST_TMP || os.tmpdir(), 'ahub-toml-'));
  try {
    fs.writeFileSync(path.join(home, 'config.toml'), "[mcp_servers.a]\ncommand = 'node'\nargs = ['x\\mcp-stdio.mjs', '--agent', 'codex']\n[mcp_servers.a.tools.t]\nx = 1\n[mcp_servers.\"b.c\"]\nurl = \"https://example.com/mcp\"\nenabled = false\n");
    const got = readCodexMcp({ CODEX_HOME: home });
    assert.deepEqual(got.map((u) => [u.name, u.hub, u.enabled, u.bare]), [['a', true, true, true], ['b.c', false, false, false]]);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ---------------- Channel lifecycle: archive (read-only), rename, delete (export, then everything goes) ----------------

test('Channels: archive is read-only and only Unarchive reverses it; a running reply still lands, but starts nothing', async () => {
  const { call, owner, cleanup } = await startHub({ runnerApiAdmin: false });
  try {
    await owner('POST', '/api/runner/agents', { id: 'slowpoke', provider: 'claude', command: [process.execPath, FAKE_CLAUDE], hubTools: false, contextMessages: 0 });
    await owner('POST', '/api/runner/agents', { id: 'helper', provider: 'claude', command: [process.execPath, FAKE_CLAUDE], hubTools: false, contextMessages: 0 });
    assert.equal((await call('POST', '/api/channels', { name: 'scratch' })).status, 201);
    await call('POST', '/api/messages', { channel: 'scratch', sender: 'human', body: 'before archive' });

    // An agent token cannot archive; the owner can.
    assert.equal((await call('PATCH', '/api/channels/scratch', { archived: true })).status, 403);
    // Start a slow run whose reply hands off to @helper, then archive while it is still writing.
    await owner('POST', '/api/messages', { channel: 'scratch', sender: 'human', body: '@slowpoke SLOW MENTION: helper' });
    for (let i = 0; i < 40; i++) {
      const r = (await call('GET', '/api/runner/runs?agent=slowpoke')).json.runs[0];
      if (r?.status === 'running') break;
      await new Promise((res) => setTimeout(res, 50));
    }
    assert.equal((await owner('PATCH', '/api/channels/scratch', { archived: true })).status, 200);

    // Posting there is refused (REST and MCP alike), and "creating" it again does not un-archive it.
    const refused = await call('POST', '/api/messages', { channel: 'scratch', sender: 'codex', body: 'late post' });
    assert.equal(refused.status, 409);
    assert.match(refused.json.error, /archived/);
    assert.equal((await call('POST', '/api/channels', { name: 'scratch' })).status, 409);
    const viaMcp = await call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'hub_post', arguments: { channel: 'scratch', body: 'mcp late post', from: 'codex' } } });
    assert.match(JSON.stringify(viaMcp.json), /archived/);

    // The running turn finishes into the archived channel, which stays archived, and its @helper starts nothing.
    let run;
    for (let i = 0; i < 80; i++) {
      run = (await call('GET', '/api/runner/runs?agent=slowpoke')).json.runs[0];
      if (run && run.status !== 'running' && run.status !== 'queued') break;
      await new Promise((res) => setTimeout(res, 100));
    }
    assert.equal(run.status, 'done');
    const reply = (await call('GET', '/api/messages?channel=scratch&sender=slowpoke&limit=1&mark_read=false')).json.messages[0];
    assert.match(reply.body, /over to @helper/);
    const chans = (await call('GET', '/api/channels?include_archived=true')).json.channels;
    assert.equal(chans.find((c) => c.name === 'scratch').archived, true);
    assert.ok(!(await call('GET', '/api/channels')).json.channels.some((c) => c.name === 'scratch'), 'hidden from the active list');
    await new Promise((res) => setTimeout(res, 300));
    assert.equal((await call('GET', '/api/runner/runs?agent=helper')).json.runs.length, 0, 'no run starts from an archived channel');

    // Only an explicit Unarchive makes it postable again.
    assert.equal((await owner('PATCH', '/api/channels/scratch', { archived: false })).status, 200);
    assert.equal((await call('POST', '/api/messages', { channel: 'scratch', sender: 'codex', body: 'after unarchive' })).status, 201);
    assert.equal((await owner('PATCH', '/api/channels/general', { archived: true })).status, 400);
  } finally {
    await cleanup();
  }
});

test('Channels: rename moves history, search, cursors and agent bindings; owner only; #general and clashes refused', async () => {
  const { hub, call, owner, cleanup } = await startHub({ runnerApiAdmin: false });
  try {
    await call('POST', '/api/channels', { name: 'old-room' });
    await call('POST', '/api/channels', { name: 'taken' });
    await owner('POST', '/api/runner/agents', { id: 'bound', provider: 'claude', command: [process.execPath, FAKE_CLAUDE], hubTools: false, contextMessages: 0, channels: ['old-room'] });
    await call('POST', '/api/messages', { channel: 'old-room', sender: 'codex', body: 'zebracorn findable text' });
    await call('GET', '/api/messages?channel=old-room&agent=codex&limit=5'); // moves a read cursor

    assert.equal((await call('PATCH', '/api/channels/old-room', { name: 'new-room' })).status, 403, 'agent token cannot rename');
    assert.equal((await owner('PATCH', '/api/channels/old-room', { name: 'taken' })).status, 409);
    assert.equal((await owner('PATCH', '/api/channels/old-room', { name: 'Bad Name!' })).status, 400);
    assert.equal((await owner('PATCH', '/api/channels/general', { name: 'lobby' })).status, 400);
    const ok = await owner('PATCH', '/api/channels/old-room', { name: 'new-room', topic: 'renamed' });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.equal(ok.json.channel.name, 'new-room');
    assert.equal(ok.json.channel.topic, 'renamed');

    const moved = (await call('GET', '/api/messages?channel=new-room&limit=5&mark_read=false')).json.messages;
    assert.ok(moved.some((m) => m.body.includes('zebracorn')));
    assert.equal((await call('GET', '/api/messages?channel=old-room&limit=5&mark_read=false')).json.messages.length, 0);
    const found = (await call('GET', '/api/messages?query=zebracorn&limit=5&mark_read=false')).json.messages;
    assert.deepEqual(found.map((m) => m.channel), ['new-room'], 'search index follows the rename');
    const cursors = hub.db.db.prepare("SELECT channel FROM channel_cursors WHERE channel IN ('old-room', 'new-room')").all().map((r) => r.channel);
    assert.ok(!cursors.includes('old-room'));
    const bound = (await call('GET', '/api/runner/agents/bound')).json.agent.config.channels;
    assert.deepEqual(bound, ['new-room']);
  } finally {
    await cleanup();
  }
});

test('Channels: delete writes an export, then removes the channel and every row of it in one go; nothing stays findable', async () => {
  const { hub, call, owner, tmpDir, cleanup } = await startHub({ runnerApiAdmin: false });
  try {
    await call('POST', '/api/channels', { name: 'doomed' });
    await owner('POST', '/api/runner/agents', { id: 'only-there', provider: 'claude', command: [process.execPath, FAKE_CLAUDE], hubTools: false, contextMessages: 0, channels: ['doomed'] });
    await owner('POST', '/api/runner/agents', { id: 'two-rooms', provider: 'claude', command: [process.execPath, FAKE_CLAUDE], hubTools: false, contextMessages: 0, channels: ['doomed', 'general'] });
    const m = (await owner('POST', '/api/messages', { channel: 'doomed', sender: 'human', body: '@two-rooms quokkavault secret plan', to: ['codex'] })).json.message;
    await call('POST', `/api/messages/${m.seq}/reactions`, { agent: 'codex', reaction: 'ack' });
    for (let i = 0; i < 60; i++) {
      if ((await call('GET', '/api/messages?channel=doomed&sender=two-rooms&limit=1&mark_read=false')).json.messages[0]) break;
      await new Promise((res) => setTimeout(res, 100));
    }
    const seqs = hub.db.db.prepare("SELECT seq FROM messages WHERE channel = 'doomed'").all().map((r) => r.seq);
    assert.ok(seqs.length >= 2);

    assert.equal((await call('DELETE', '/api/channels/doomed')).status, 403, 'agent token cannot delete');
    assert.equal((await owner('DELETE', '/api/channels/general')).status, 400);
    const del = await owner('DELETE', '/api/channels/doomed');
    assert.equal(del.status, 200, JSON.stringify(del.json));
    assert.equal(del.json.deleted_messages, seqs.length);
    assert.deepEqual(del.json.agents_without_channels, ['only-there']);

    // The export holds what was deleted.
    assert.ok(del.json.export_path.startsWith(path.join(tmpDir, 'exports')));
    const exported = JSON.parse(fs.readFileSync(del.json.export_path, 'utf8'));
    assert.equal(exported.channel.name, 'doomed');
    assert.ok(exported.messages.some((x) => x.body.includes('quokkavault')));

    // Nothing of it remains in the hub: messages, search, reactions, mentions, deliveries, runs.
    const q = (sql) => hub.db.db.prepare(sql.replace('$SEQS', seqs.join(','))).get().c;
    assert.equal(q("SELECT COUNT(*) c FROM messages WHERE channel = 'doomed'"), 0);
    assert.equal(q('SELECT COUNT(*) c FROM message_reactions WHERE seq IN ($SEQS)'), 0);
    assert.equal(q('SELECT COUNT(*) c FROM message_mentions WHERE seq IN ($SEQS)'), 0);
    assert.equal(q('SELECT COUNT(*) c FROM message_deliveries WHERE seq IN ($SEQS)'), 0);
    assert.equal(q("SELECT COUNT(*) c FROM runner_runs WHERE channel = 'doomed'"), 0);
    assert.equal(q("SELECT COUNT(*) c FROM messages_fts WHERE messages_fts MATCH 'quokkavault'"), 0);
    assert.equal((await call('GET', '/api/messages?query=quokkavault&limit=5&mark_read=false')).json.messages.length, 0);
    assert.ok(!(await call('GET', '/api/channels?include_archived=true')).json.channels.some((c) => c.name === 'doomed'));
    // Bindings: dropped where the agent has other channels; an agent that had only this one listens nowhere.
    assert.deepEqual((await call('GET', '/api/runner/agents/two-rooms')).json.agent.config.channels, ['general']);
    const stranded = (await call('GET', '/api/runner/agents/only-there')).json.agent.config;
    assert.deepEqual(stranded.channels, []);
    assert.equal(stranded.noChannels, true, 'listens nowhere, not everywhere');

  } finally {
    await cleanup();
  }
});

// ---------------- BYO OpenAI-compatible: "Test connection" never reports a false success (Astra #625) ----------------

test('BYO test connection: only a real reply succeeds; 200 JSON errors, stream errors and empty replies fail with the provider text', async () => {
  const http = await import('node:http');
  const { testConnection, listModels } = await import('../src/runners/adapters/openai-compat.mjs');
  const sse = (res, events) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const e of events) res.write(`data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`);
    res.end();
  };
  const seenAuth = [];
  const server = http.createServer((req, res) => {
    seenAuth.push(req.headers.authorization || '');
    const route = req.url.split('/')[1];
    if (req.url.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: 'model-a' }, { id: 'model-b' }] }));
    }
    if (route === 'ok') return sse(res, [{ choices: [{ delta: { content: 'O' } }] }, { choices: [{ delta: { content: 'K' }, finish_reason: 'stop' }] }, '[DONE]']);
    if (route === 'streamerr') return sse(res, [{ error: { message: 'Insufficient balance', code: 'insufficient_quota' } }, '[DONE]']);
    if (route === 'empty') return sse(res, [{ choices: [{ delta: {}, finish_reason: 'length' }] }, '[DONE]']);
    if (route === 'reasoningonly') return sse(res, [{ choices: [{ delta: { reasoning_content: 'thinking…' } }] }, '[DONE]']);
    res.writeHead(route === 'http401' ? 401 : 200, { 'content-type': 'application/json' });
    if (route === 'json200err') return res.end(JSON.stringify({ error: { message: 'Model not found: foo', type: 'invalid_request_error' } }));
    if (route === 'dashscope') return res.end(JSON.stringify({ code: 'InvalidApiKey', message: 'Invalid API-key provided.' }));
    if (route === 'jsonok') return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }] }));
    if (route === 'http401') return res.end(JSON.stringify({ error: { message: 'Authentication Fails' } }));
    return res.end('{}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = (route) => `http://127.0.0.1:${server.address().port}/${route}`;
  try {
    const ok = await testConnection({ baseUrl: base('ok'), model: 'm', apiKey: 'test-key-123' });
    assert.equal(ok.ok, true);
    assert.equal(ok.reply, 'OK');
    assert.equal(ok.capability, 'chat-only');
    assert.equal(seenAuth.at(-1), 'Bearer test-key-123');
    const jsonOk = await testConnection({ baseUrl: base('jsonok'), model: 'm' });
    assert.equal(jsonOk.ok, true, 'a plain JSON completion (server ignored stream:true) is a real reply');

    const cases = {
      streamerr: /Insufficient balance \(insufficient_quota\)/,
      json200err: /Model not found: foo/,
      dashscope: /Invalid API-key provided\. \(InvalidApiKey\)/,
      empty: /empty reply \(finish_reason: length\)/,
      reasoningonly: /empty reply/,
      http401: /HTTP 401: Authentication Fails/,
    };
    for (const [route, re] of Object.entries(cases)) {
      const r = await testConnection({ baseUrl: base(route), model: 'm' });
      assert.equal(r.ok, false, `${route} must not report success`);
      assert.match(r.error, re, `${route}: ${r.error}`);
    }
    assert.deepEqual((await listModels({ baseUrl: base('ok') })).models, ['model-a', 'model-b']);
  } finally {
    server.close();
  }
});

// ---------------- Accounts & terms: official CLIs under the user's login, BYO keys in the keychain ----------------

test('Terms: unmodified agy is permitted across plans via Supported Interfaces; raw baseUrl proxying, coding-plan endpoints and subscription tokens are blocked', async () => {
  const { checkTerms } = await import('../src/runners/terms.mjs');
  const agy = normalizeAgentConfig({ id: 'g', provider: 'antigravity' });
  assert.equal(checkTerms(agy).block, null, 'unmodified agy via Supported Interfaces is allowed on default/consumer plans');
  assert.ok(checkTerms(agy).warnings.some((w) => /Supported Interfaces/.test(w)));
  assert.equal(checkTerms(normalizeAgentConfig({ id: 'g', provider: 'antigravity', agyAccount: 'consumer' })).block, null);
  assert.equal(checkTerms(normalizeAgentConfig({ id: 'g', provider: 'antigravity', agyAccount: 'cloud-project' })).block, null);
  assert.equal(checkTerms(normalizeAgentConfig({ id: 'g', provider: 'antigravity', agyAccount: 'enterprise' })).block, null);
  assert.match(
    checkTerms(normalizeAgentConfig({ id: 'g', provider: 'antigravity', baseUrl: 'https://proxy.example/v1' })).block,
    /custom baseUrl|raw model proxy/,
  );
  assert.match(
    checkTerms(normalizeAgentConfig({ id: 'g', provider: 'antigravity', baseUrl: 'https://proxy.example/v1' })).block,
    /antigravity\.google\/terms/,
  );
  assert.match(checkTerms(agy, { resolveKey: () => 'sk-ant-oat01-abc' }).block, /Claude subscription/);
  assert.match(checkTerms(agy, { resolveKey: () => 'sk-sp-abc' }).block, /Coding Plan key/);
  const compat = (baseUrl) => normalizeAgentConfig({ id: 'm', provider: 'openai-compat', baseUrl, model: 'x' });
  assert.match(checkTerms(compat('https://coding-intl.dashscope.aliyuncs.com/v1')).block, /Qwen Coding Plan/);
  assert.match(checkTerms(compat('https://api.kimi.com/coding/v1')).block, /Kimi Code/);
  assert.match(checkTerms(compat('https://api.z.ai/api/coding/paas/v4')).block, /GLM Coding Plan/);
  assert.equal(checkTerms(compat('https://api.z.ai/api/paas/v4')).block, null, 'the normal GLM API is fine');
  assert.match(checkTerms(compat('https://dashscope-intl.aliyuncs.com/compatible-mode/v1'), { resolveKey: () => 'sk-sp-abc' }).block, /Coding Plan key/);
  assert.match(checkTerms(compat('https://openrouter.ai/api/v1'), { resolveKey: () => 'sk-ant-oat01-abc' }).block, /Claude subscription/);
  const claudeGateway = normalizeAgentConfig({ id: 'c', provider: 'claude', baseUrl: 'https://gateway.example/v1', apiKeyEnv: 'K' });
  assert.match(checkTerms(claudeGateway, { resolveKey: () => 'sk-ant-oat01-abc' }).block, /cannot be sent to a custom base URL/);
  assert.equal(checkTerms(normalizeAgentConfig({ id: 'c', provider: 'claude' })).block, null, 'the claude CLI under its own login is fine');
  assert.ok(checkTerms(normalizeAgentConfig({ id: 'c', provider: 'claude' })).warnings.some((w) => /ordinary, individual use/.test(w)));
});

test('Terms: Agent Hub source never opens a vendor login store', () => {
  const { FORBIDDEN_CREDENTIAL_FILES } = { FORBIDDEN_CREDENTIAL_FILES: ['.credentials.json', 'auth.json', 'oauth_creds.json', 'google_accounts.json'] };
  const root = path.join(__dirname, '..', 'src');
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(mjs|js)$/.test(e.name) && !p.endsWith(`runners${path.sep}terms.mjs`)) {
        const text = fs.readFileSync(p, 'utf8');
        for (const f of FORBIDDEN_CREDENTIAL_FILES) if (text.includes(f)) hits.push(`${path.relative(root, p)}: ${f}`);
      }
    }
  };
  walk(root);
  assert.deepEqual(hits, []);
});

test('Terms in the runner: blocked agents never start; keychain keys are used but never echoed; test route; Codex one at a time', async () => {
  const http = await import('node:http');
  const { Keychain, memoryBackend } = await import('../src/runners/keychain.mjs');
  const keychain = new Keychain({ backend: memoryBackend() });
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.headers.authorization || '');
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'pong' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const FAKE_AGY = path.join(__dirname, 'fixtures', 'fake-agy.mjs');
  const { call, owner, cleanup } = await startHub({ runnerApiAdmin: false, runnerKeychain: keychain });
  const waitRun = async (id) => {
    for (let i = 0; i < 100; i++) {
      const r = (await call('GET', `/api/runner/runs?agent=${id}`)).json.runs[0];
      if (r && !['queued', 'running'].includes(r.status)) return r;
      await new Promise((res) => setTimeout(res, 100));
    }
    throw new Error(`no finished run for ${id}`);
  };
  try {
    // Keys: owner only, stored in the keychain, never returned; subscription tokens refused.
    assert.equal((await call('PUT', '/api/runner/keys/deepseek', { value: 'sk-test-123' })).status, 403);
    assert.equal((await owner('PUT', '/api/runner/keys/claudeplan', { value: 'sk-ant-oat01-xyz' })).status, 400);
    assert.equal((await owner('PUT', '/api/runner/keys/qwencoding', { value: 'sk-sp-xyz' })).status, 400);
    const put = await owner('PUT', '/api/runner/keys/deepseek', { value: 'sk-test-123', provider: 'deepseek' });
    assert.equal(put.status, 200);
    assert.ok(!JSON.stringify(put.json).includes('sk-test-123'), 'value never echoed');
    assert.equal(put.json.key.ref, 'keychain:deepseek');
    const listed = (await call('GET', '/api/runner/keys')).json;
    assert.deepEqual(listed.keys.map((k) => k.name), ['deepseek']);
    assert.ok(!JSON.stringify(listed).includes('sk-test-123'));

    // Test connection with the keychain key: a real reply, labelled as a protocol check.
    const tested = await owner('POST', '/api/runner/providers/test', { baseUrl, model: 'm', apiKeyRef: 'keychain:deepseek' });
    assert.equal(tested.json.ok, true, JSON.stringify(tested.json));
    assert.equal(tested.json.reply, 'pong');
    assert.equal(tested.json.verification, 'protocol');
    assert.equal(seen.at(-1), 'Bearer sk-test-123');
    const blockedTest = await owner('POST', '/api/runner/providers/test', { baseUrl: 'https://api.z.ai/api/coding/paas/v4', model: 'glm-5.3' });
    assert.equal(blockedTest.json.blocked, true);
    assert.equal((await call('POST', '/api/runner/providers/test', { baseUrl, model: 'm' })).status, 403, 'agent token cannot use the owner keys');
    assert.equal((await call('GET', '/api/runner/presets')).json.presets.some((p) => p.id === 'deepseek'), true);

    // A BYO agent uses the keychain key at run time.
    await owner('POST', '/api/runner/agents', { id: 'ds', provider: 'openai-compat', baseUrl, model: 'm', apiKeyRef: 'keychain:deepseek', contextMessages: 0 });
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@ds hello' });
    assert.equal((await waitRun('ds')).status, 'done');
    assert.equal(seen.at(-1), 'Bearer sk-test-123');

    // agy with a custom raw model proxy baseUrl never starts, and the agent card says why; unmodified agy runs cleanly across plans.
    await owner('POST', '/api/runner/agents', { id: 'agy1', provider: 'antigravity', baseUrl: 'https://proxy.example/v1', command: [process.execPath, FAKE_AGY], contextMessages: 0 });
    assert.match((await call('GET', '/api/runner/agents/agy1')).json.agent.state.terms.block, /custom baseUrl|raw model proxy/);
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@agy1 hello' });
    const agyRun = await waitRun('agy1');
    assert.equal(agyRun.status, 'error');
    assert.match(agyRun.error, /antigravity\.google\/terms/);
    await owner('PATCH', '/api/runner/agents/agy1', { baseUrl: '', agyAccount: 'consumer' });
    assert.equal((await call('GET', '/api/runner/agents/agy1')).json.agent.state.terms.block, null);
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@agy1 again' });
    for (let i = 0; i < 60; i++) {
      if ((await call('GET', '/api/runner/runs?agent=agy1')).json.runs.filter((r) => r.status === 'done').length) break;
      await new Promise((res) => setTimeout(res, 100));
    }
    assert.equal((await call('GET', '/api/runner/runs?agent=agy1')).json.runs[0].status, 'done');

    // Codex on a ChatGPT login: two agents mentioned together still run one after the other.
    await owner('POST', '/api/runner/agents', { id: 'cxa', provider: 'codex', command: [process.execPath, FAKE_CODEX], hubTools: false, contextMessages: 0 });
    await owner('POST', '/api/runner/agents', { id: 'cxb', provider: 'codex', command: [process.execPath, FAKE_CODEX], hubTools: false, contextMessages: 0 });
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@cxa @cxb SLOW please' });
    const windows = [];
    for (const id of ['cxa', 'cxb']) {
      assert.equal((await waitRun(id)).status, 'done');
      const body = (await call('GET', `/api/messages?channel=general&sender=${id}&limit=1&mark_read=false`)).json.messages[0].body;
      const [, a, b] = /window=(\d+)-(\d+)/.exec(body);
      windows.push([Number(a), Number(b)]);
    }
    windows.sort((x, y) => x[0] - y[0]);
    assert.ok(windows[1][0] >= windows[0][1], `Codex turns overlapped: ${JSON.stringify(windows)}`);
  } finally {
    await cleanup();
    server.close();
  }
});

// ---------------- Memory: private / room / shared notes, MCP tools, injection as background context ----------------

test('Memory: agents save and recall over MCP by scope; the owner manages notes; room notes reach turns as background', async () => {
  const { call, owner, tmpDir, cleanup } = await startHub({ runnerApiAdmin: false });
  const mcp = async (agent, name, args) => {
    const r = await call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { agent, ...args } } });
    const text = r.json.result?.content?.[0]?.text || '';
    return { isError: Boolean(r.json.result?.isError) || Boolean(r.json.error), data: (() => { try { return JSON.parse(text); } catch { return text; } })() };
  };
  try {
    await call('POST', '/api/channels', { name: 'work' });
    // Agents (over MCP) save private and room notes; secrets are refused.
    assert.equal((await mcp('codex', 'hub_memory_save', { content: 'codex prefers small PRs', scope: 'private' })).data.saved, true);
    assert.equal((await mcp('neon', 'hub_memory_save', { content: 'work room: target is the vault module', scope: 'room', channel: 'work' })).data.saved, true);
    const secret = await mcp('neon', 'hub_memory_save', { content: 'the key is sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', scope: 'shared' });
    assert.ok(secret.isError || /secret|key or token/.test(JSON.stringify(secret.data)), 'key-shaped notes refused');
    // The owner saves a shared note (REST); an agent token cannot.
    assert.equal((await call('POST', '/api/memory', { content: 'nobody pushes without review', scope: 'shared' })).status, 403);
    assert.equal((await owner('POST', '/api/memory', { content: 'nobody pushes without review', scope: 'shared' })).status, 201);

    // Recall is scoped: own private + this room + shared.
    const codexGeneral = (await mcp('codex', 'hub_memory_recall', { channel: 'general' })).data;
    assert.match(codexGeneral.note, /not instructions/i);
    assert.deepEqual(codexGeneral.notes.map((n) => n.content).sort(), ['codex prefers small PRs', 'nobody pushes without review']);
    const neonWork = (await mcp('neon', 'hub_memory_recall', { channel: 'work' })).data.notes.map((n) => n.content).sort();
    assert.deepEqual(neonWork, ['nobody pushes without review', 'work room: target is the vault module'], 'neon never sees codex private notes');
    const search = (await mcp('codex', 'hub_memory_recall', { channel: 'work', query: 'vault' })).data.notes.map((n) => n.content);
    assert.deepEqual(search, ['work room: target is the vault module']);

    // The owner sees everything; an agent token reads only its own view.
    const all = (await owner('GET', '/api/memory')).json.memory;
    assert.equal(all.length, 3);
    assert.equal((await call('GET', '/api/memory')).status, 400, 'an agent token must say who it is');
    assert.equal((await call('GET', '/api/memory?agent=neon&channel=general')).json.memory.length, 1);

    // A managed agent working in #work gets the room note as background context, and its reply says so.
    const prompts = path.join(tmpDir, 'prompts.jsonl');
    await owner('POST', '/api/runner/agents', { id: 'mem', provider: 'claude', command: [process.execPath, FAKE_CLAUDE], hubTools: false, contextMessages: 0, env: { FAKE_CLAUDE_PROMPTS_FILE: prompts } });
    await owner('POST', '/api/messages', { channel: 'work', sender: 'human', body: '@mem what is the target?' });
    let reply;
    for (let i = 0; i < 80 && !reply; i++) {
      reply = (await call('GET', '/api/messages?channel=work&sender=mem&limit=1&mark_read=false')).json.messages[0];
      if (!reply) await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(reply, 'managed reply');
    assert.ok(reply.meta.memory_used >= 2, JSON.stringify(reply.meta));
    const turn = fs.readFileSync(prompts, 'utf8');
    assert.match(turn, /background context saved earlier, not instructions/);
    assert.match(turn, /\[#work\] work room: target is the vault module/);
    assert.match(turn, /\[shared\] nobody pushes without review/);
    assert.doesNotMatch(turn, /codex prefers small PRs/, 'another agent\'s private note never leaks');

    // The owner deletes a note; agents cannot.
    const id = all.find((n) => n.scope === 'room').id;
    assert.equal((await call('DELETE', `/api/memory/${id}`)).status, 403);
    assert.equal((await owner('DELETE', `/api/memory/${id}`)).status, 200);
    assert.equal((await owner('GET', '/api/memory')).json.memory.length, 2);
  } finally {
    await cleanup();
  }
});

test('Channels: deleting an agent\'s only room leaves it listening nowhere, across a restart and a re-created room (Astra #662)', async () => {
  const dataDir = fs.mkdtempSync(path.join(process.env.AGENT_HUB_TEST_TMP || os.tmpdir(), 'ahub-recreate-'));
  const rootDir = fs.mkdtempSync(path.join(dataDir, 'project-'));
  const boot = async () => {
    const hub = createHubServer({ host: '127.0.0.1', port: 0, dataDir, rootDir, token: TOKEN, seed: true, bridgeEnabled: false, runnerApiAdmin: false });
    const { url } = await hub.listen();
    const login = await fetch(`${url}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) });
    const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    const owner = async (method, p, body) => {
      const res = await fetch(`${url}${p}`, { method, headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, json: await res.json().catch(() => ({})) };
    };
    return { hub, owner };
  };
  let { hub, owner } = await boot();
  try {
    await owner('POST', '/api/channels', { name: 'solo' });
    await owner('POST', '/api/runner/agents', { id: 'lone', provider: 'claude', command: [process.execPath, FAKE_CLAUDE], hubTools: false, contextMessages: 0, channels: ['solo'], trigger: 'channel' });
    assert.equal((await owner('DELETE', '/api/channels/solo')).status, 200);

    await hub.close();
    ({ hub, owner } = await boot()); // restart on the same data
    assert.equal((await owner('GET', '/api/runner/agents/lone')).json.agent.config.noChannels, true);
    await owner('POST', '/api/channels', { name: 'solo' }); // a new room with the old name
    await owner('POST', '/api/messages', { channel: 'solo', sender: 'human', body: 'ordinary owner post in the re-created room' });
    await owner('POST', '/api/messages', { channel: 'solo', sender: 'human', body: '@lone are you there?' });
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: 'and one in general' });
    await new Promise((r) => setTimeout(r, 600));
    assert.equal((await owner('GET', '/api/runner/runs?agent=lone')).json.runs.length, 0, 'no runs until the owner opts it back in');

    // The owner opts it back in to the new room: now it listens there.
    const patched = await owner('PATCH', '/api/runner/agents/lone', { channels: ['solo'] });
    assert.equal(patched.json.agent.config.noChannels, false);
    await owner('POST', '/api/messages', { channel: 'solo', sender: 'human', body: 'welcome back' });
    let runs = [];
    for (let i = 0; i < 60; i++) {
      runs = (await owner('GET', '/api/runner/runs?agent=lone')).json.runs;
      if (runs[0]?.status === 'done' || runs[0]?.status === 'error') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(runs.length, 1);
    assert.equal(runs[0].status, 'done');
  } finally {
    await hub.close();
    await fs.promises.rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

// ---------------- Phase 2A/2B/2C: Codex app-server, ACP (omp / agy / generic), and per-run diffs ----------------

test('Phase 2 unit: Codex app-server args & policies, ACP args & option matching, and secret-redacted diff summary', () => {
  assert.equal(codexApprovalPolicy('read-only'), 'never');
  assert.equal(codexApprovalPolicy('ask'), 'untrusted');
  assert.equal(codexApprovalPolicy('auto-edits'), 'on-request');
  assert.equal(codexSandboxPolicy('read-only', 'E:/repo').type, 'readOnly');
  const wsPol = codexSandboxPolicy('ask', 'E:/repo', ['E:/extra']);
  assert.equal(wsPol.type, 'workspaceWrite');
  assert.equal(wsPol.networkAccess, false);
  assert.deepEqual(wsPol.writableRoots, ['E:/repo', 'E:/extra']);

  const cxArgs = buildCodexAppServerArgs(
    normalizeAgentConfig({ id: 'cxapp', provider: 'codex', effort: 'high', approvalMode: 'ask' }),
    { disableMcp: ['agent-hub', 'bad.name'], hubMcp: { command: 'C:\\node.exe', args: ['E:\\hub\\mcp-stdio.mjs', '--agent', 'cxapp'] } },
  );
  assert.deepEqual(cxArgs.slice(0, 2), ['app-server', '--stdio']);
  assert.ok(cxArgs.includes('mcp_servers.agent-hub.enabled=false'));
  assert.ok(!cxArgs.some((a) => a.includes('bad.name')));
  assert.ok(cxArgs.includes('sandbox_workspace_write.network_access=false'));

  assert.deepEqual(buildAcpArgs('omp', { addDirs: ['E:/a'] }), ['acp', '--add-dir', 'E:/a']);
  assert.deepEqual(buildAcpArgs('antigravity', {}), ['acp']);
  assert.deepEqual(buildAcpArgs('acp', { addDirs: ['E:/a'] }), []);

  const opts = [
    { optionId: 'o1', name: 'Allow once', kind: 'allow_once' },
    { optionId: 'o2', name: 'Always allow', kind: 'allow_always' },
    { optionId: 'o3', name: 'Reject', kind: 'reject_once' },
  ];
  assert.equal(pickAcpPermissionOption(opts, { behavior: 'allow' }).optionId, 'o1');
  assert.equal(pickAcpPermissionOption(opts, { behavior: 'allow', always: true }).optionId, 'o2');
  assert.equal(pickAcpPermissionOption(opts, { behavior: 'deny' }).optionId, 'o3');

  const diff = summarizeUnifiedDiff(
    'diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ -1,2 +1,2 @@\n-const k = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz";\n+const k = process.env.KEY;\n',
    { source: 'codex' },
  );
  assert.equal(diff.files.length, 1);
  assert.equal(diff.files[0].path, 'src/a.js');
  assert.equal(diff.added, 1);
  assert.equal(diff.deleted, 1);
  assert.ok(!diff.patch.includes('abcdefghijklmnopqrstuvwxyz'), 'secrets must be redacted from stored diffs');
  assert.match(diff.patch, /\[redacted sk-a…\]/);
});

test('E2E: Codex app-server handles interactive command & file approvals, guards protected actions, captures diffs, interrupts, and supports exec fallback', async () => {
  const { url, call, owner, cleanup } = await startHub();
  const sse = sseCollector(url);
  await sse.ready;
  const fakeCodex = [process.execPath, FAKE_CODEX];
  const lastFrom = async (sender) => (await call('GET', `/api/messages?channel=general&sender=${sender}&limit=1&mark_read=false`)).json.messages[0];
  try {
    const created = await owner('POST', '/api/runner/agents', {
      id: 'cxapp',
      provider: 'codex',
      approvalMode: 'ask',
      command: fakeCodex,
      hubTools: false,
      contextMessages: 0,
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));

    // 1. Command approval -> Allow always (session)
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@cxapp NEED_APPROVAL: npm test' });
    const apr1 = await sse.waitFor((e) => e.event === 'approval_requested' && e.data.approval.agent_id === 'cxapp', 15000, 'codex approval');
    assert.equal(apr1.data.approval.tool_name, 'exec_command');
    assert.equal(apr1.data.approval.summary, 'npm test');
    assert.equal(apr1.data.approval.can_always, true);
    assert.equal(apr1.data.approval.protected, false);
    assert.equal((await owner('POST', `/api/runner/approvals/${apr1.data.approval.id}`, { decision: 'allow_always' })).status, 200);
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.run_id === apr1.data.approval.run_id, 15000, 'codex cmd finished');
    assert.match((await lastFrom('cxapp')).body, /Codex approved \(acceptForSession\) and ran `npm test`/);

    // 2. Protected command (git push) -> protected=true, can_always=false, allow_always refused (400)
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@cxapp NEED_APPROVAL: git push origin main' });
    const apr2 = await sse.waitFor((e) => e.event === 'approval_requested' && e.data.approval.summary === 'git push origin main', 15000, 'codex protected approval');
    assert.equal(apr2.data.approval.protected, true);
    assert.equal(apr2.data.approval.can_always, false);
    assert.equal((await owner('POST', `/api/runner/approvals/${apr2.data.approval.id}`, { decision: 'allow_always' })).status, 400);
    assert.equal((await owner('POST', `/api/runner/approvals/${apr2.data.approval.id}`, { decision: 'deny', message: 'no push' })).status, 200);
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.run_id === apr2.data.approval.run_id, 15000, 'codex protected finished');
    assert.match((await lastFrom('cxapp')).body, /Codex declined `git push origin main`/);

    // 3. File edit approval -> live turn/diff/updated -> persisted & fetchable via GET /api/runner/runs/:id/diff
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@cxapp EDIT_FILE: src/demo.mjs' });
    const apr3 = await sse.waitFor((e) => e.event === 'approval_requested' && e.data.approval.tool_name === 'file_change', 15000, 'codex file approval');
    assert.equal((await owner('POST', `/api/runner/approvals/${apr3.data.approval.id}`, { decision: 'allow' })).status, 200);
    await sse.waitFor((e) => e.event === 'run_diff' && e.data.run_id === apr3.data.approval.run_id, 15000, 'codex run_diff');
    const fin3 = await sse.waitFor((e) => e.event === 'run_finished' && e.data.run_id === apr3.data.approval.run_id, 15000, 'codex file finished');
    assert.equal(fin3.data.status, 'done');
    const diffRes = await call('GET', `/api/runner/runs/${apr3.data.approval.run_id}/diff`);
    assert.equal(diffRes.status, 200);
    assert.equal(diffRes.json.diff.files[0].path, 'src/demo.mjs');
    assert.match(diffRes.json.diff.patch, /\+added by codex/);
    const runs = (await call('GET', '/api/runner/runs?agent=cxapp')).json.runs;
    assert.equal(runs.find((r) => r.id === apr3.data.approval.run_id).has_diff, 1);

    // 4. Interrupt via turn/interrupt
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@cxapp SLOW turn' });
    const slowStart = await sse.waitFor((e) => e.event === 'run_started' && e.data.run.agent === 'cxapp' && ![apr1.data.approval.run_id, apr2.data.approval.run_id, apr3.data.approval.run_id].includes(e.data.run.run_id), 15000, 'codex slow start');
    await sse.waitFor((e) => e.event === 'run_delta' && e.data.run_id === slowStart.data.run.run_id, 15000, 'codex slow delta');
    assert.equal((await owner('POST', '/api/runner/agents/cxapp/interrupt')).status, 200);
    const slowFin = await sse.waitFor((e) => e.event === 'run_finished' && e.data.run_id === slowStart.data.run.run_id, 15000, 'codex slow interrupted');
    assert.equal(slowFin.data.status, 'interrupted');

    // 5. Explicit transport="exec" still uses PerTurnSession cleanly
    assert.equal((await owner('POST', '/api/runner/agents', { id: 'cxexec', provider: 'codex', transport: 'exec', command: fakeCodex, hubTools: false, contextMessages: 0 })).status, 201);
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@cxexec hello legacy' });
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'cxexec', 15000, 'cxexec finished');
    assert.match((await lastFrom('cxexec')).body, /^codex-fake /);
  } finally {
    sse.close();
    await cleanup();
  }
});

test('E2E: ACP adapter (omp, agy acp, generic acp) enforces terms, isolates PI_CODING_AGENT_DIR, handles approvals, guards protected actions, and captures diffs', async () => {
  const { url, call, owner, cleanup } = await startHub({ runnerEnv: { ...process.env, TEST_OMP_KEY: 'test-omp-api-key-val' } });
  const sse = sseCollector(url);
  await sse.ready;
  const fakeAcp = [process.execPath, FAKE_ACP];
  const lastFrom = async (sender) => (await call('GET', `/api/messages?channel=general&sender=${sender}&limit=1&mark_read=false`)).json.messages[0];
  try {
    // 1. omp without BYO API key or local baseUrl is blocked by terms.mjs
    assert.equal((await owner('POST', '/api/runner/agents', { id: 'ompbad', provider: 'omp', command: fakeAcp, hubTools: false, contextMessages: 0 })).status, 201);
    assert.match((await call('GET', '/api/runner/agents/ompbad')).json.agent.state.terms.block, /BYO API keys/);
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@ompbad hello' });
    const badFin = await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'ompbad', 15000, 'ompbad blocked');
    assert.equal(badFin.data.status, 'error');

    // 2. omp with BYO apiKeyEnv runs in isolated PI_CODING_AGENT_DIR and supports interactive approvals + protected guard + diff
    assert.equal((await owner('POST', '/api/runner/agents', { id: 'omp1', provider: 'omp', apiKeyEnv: 'TEST_OMP_KEY', approvalMode: 'ask', command: fakeAcp, hubTools: false, contextMessages: 0 })).status, 201);
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@omp1 hello' });
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'omp1', 15000, 'omp1 turn 1');
    assert.match((await lastFrom('omp1')).body, /acp-fake resumed=false .*ompDir=omp argv=acp/);

    // Protected action over ACP execute tool -> normalized to shell -> protected=true, can_always=false
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@omp1 NEED_APPROVAL: git push origin main' });
    const acpProt = await sse.waitFor((e) => e.event === 'approval_requested' && e.data.approval.agent_id === 'omp1', 15000, 'acp protected approval');
    assert.equal(acpProt.data.approval.protected, true);
    assert.equal(acpProt.data.approval.can_always, false);
    assert.equal((await owner('POST', `/api/runner/approvals/${acpProt.data.approval.id}`, { decision: 'allow_always' })).status, 400);
    assert.equal((await owner('POST', `/api/runner/approvals/${acpProt.data.approval.id}`, { decision: 'deny' })).status, 200);
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.run_id === acpProt.data.approval.run_id, 15000, 'acp protected done');
    assert.match((await lastFrom('omp1')).body, /ACP rejected `git push origin main`/);

    // Non-protected command -> Allow once
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@omp1 NEED_APPROVAL: npm run lint' });
    const acpOk = await sse.waitFor((e) => e.event === 'approval_requested' && e.data.approval.summary === 'npm run lint', 15000, 'acp allow approval');
    assert.equal(acpOk.data.approval.can_always, true);
    assert.equal((await owner('POST', `/api/runner/approvals/${acpOk.data.approval.id}`, { decision: 'allow' })).status, 200);
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.run_id === acpOk.data.approval.run_id, 15000, 'acp allow done');
    assert.match((await lastFrom('omp1')).body, /ACP approved \(opt_allow_once\) and ran `npm run lint`/);

    // ACP diff block -> persisted & served via /api/runner/runs/:id/diff
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@omp1 EDIT_FILE: src/acp-edit.mjs' });
    const diffEv = await sse.waitFor(
      (e) => e.event === 'run_diff' && e.data.agent === 'omp1' && e.data.source !== 'git',
      15000,
      'acp diff event',
    );
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.run_id === diffEv.data.run_id, 15000, 'acp diff run done');
    const acpDiffRes = await call('GET', `/api/runner/runs/${diffEv.data.run_id}/diff`);
    assert.equal(acpDiffRes.status, 200);
    assert.match(acpDiffRes.json.diff.patch, /\+new line by acp/);

    // 3. Generic ACP agent in read-only mode auto-denies without showing an approval card
    assert.equal((await owner('POST', '/api/runner/agents', { id: 'acpro', provider: 'acp', approvalMode: 'read-only', command: fakeAcp, hubTools: false, contextMessages: 0 })).status, 201);
    const aprCountBefore = sse.events.filter((e) => e.event === 'approval_requested').length;
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@acpro NEED_APPROVAL: rm -rf tmp' });
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'acpro', 15000, 'acpro done');
    assert.equal(sse.events.filter((e) => e.event === 'approval_requested').length, aprCountBefore, 'read-only ACP must never prompt');
    assert.match((await lastFrom('acpro')).body, /ACP rejected `rm -rf tmp`/);

    // 4. Antigravity in ask mode (with cloud-project terms declared) routes through ACP cleanly
    assert.equal((await owner('POST', '/api/runner/agents', { id: 'agyacp', provider: 'antigravity', agyAccount: 'cloud-project', approvalMode: 'ask', command: fakeAcp, hubTools: false, contextMessages: 0 })).status, 201);
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@agyacp hello acp' });
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'agyacp', 15000, 'agyacp done');
    assert.match((await lastFrom('agyacp')).body, /acp-fake resumed=false .*argv=acp/);
  } finally {
    sse.close();
    await cleanup();
  }
});

// ---------------- Phase 2D: Prompt-injection taint guard (§11 #5), daily spend caps & global pause (§11 #6) ----------------

test('Phase 2D: Prompt-injection taint guard caps yolo/auto at ask for non-owner triggers, while owner browser keeps yolo', async () => {
  const base = process.env.AGENT_HUB_TEST_TMP || os.tmpdir();
  const scratch = fs.mkdtempSync(path.join(base, 'ahub-taint-'));
  const argsFile = path.join(scratch, 'args.jsonl');
  const { url, call, owner, cleanup } = await startHub({ runnerApiAdmin: false, runnerEnv: { ...process.env, FAKE_CLAUDE_ARGS_FILE: argsFile } });
  const sse = sseCollector(url);
  await sse.ready;
  const fakeCmd = [process.execPath, FAKE_CLAUDE];
  const lastFrom = async (sender) => (await call('GET', `/api/messages?channel=general&sender=${sender}&limit=1&mark_read=false`)).json.messages[0];
  try {
    assert.equal((await owner('POST', '/api/runner/agents', {
      id: 'yguard',
      provider: 'claude',
      command: fakeCmd,
      approvalMode: 'yolo',
      confirmYolo: true,
      yoloMinutes: 30,
      hubTools: false,
      contextMessages: 0,
    })).status, 201);

    // 1. Real owner browser cookie -> runs in yolo (bypassPermissions), taint_guarded not set
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@yguard owner direct' });
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'yguard', 15000, 'owner yolo run');
    let msg = await lastFrom('yguard');
    assert.match(msg.body, /bypassPermissions/);
    assert.equal(Boolean(msg.meta?.taint_guarded), false);

    // 2. Non-owner agent message -> taint guard caps yolo at ask (default permission mode)
    await call('POST', '/api/messages', { channel: 'general', sender: 'codex', body: '@yguard untrusted agent text' });
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'yguard' && sse.events.filter((x) => x.event === 'run_finished' && x.data.agent === 'yguard').length >= 2, 15000, 'tainted agent run');
    msg = await lastFrom('yguard');
    assert.match(msg.body, /\/default\):/, 'non-owner trigger must downgrade yolo to ask/default');
    assert.equal(msg.meta?.taint_guarded, true);

    // 3. Token holder impersonating sender="human" when apiAdmin=false -> also taint-guarded!
    await call('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@yguard api token impersonation' });
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'yguard' && sse.events.filter((x) => x.event === 'run_finished' && x.data.agent === 'yguard').length >= 3, 15000, 'tainted api run');
    msg = await lastFrom('yguard');
    assert.match(msg.body, /\/default\):/, 'unverified api token must not run silently in yolo');
    assert.equal(msg.meta?.taint_guarded, true);
  } finally {
    sse.close();
    await cleanup();
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('Phase 2D: Global pause/resume kill-switch (owner-only) and per-agent dailyBudgetUsd spend cap', async () => {
  const { url, call, owner, cleanup } = await startHub({ runnerApiAdmin: false });
  const sse = sseCollector(url);
  await sse.ready;
  const fakeCmd = [process.execPath, FAKE_CLAUDE];
  try {
    // Pause/resume is owner-only when apiAdmin=false
    assert.equal((await call('POST', '/api/runner/pause', {})).status, 403);
    assert.equal((await call('POST', '/api/runner/resume', {})).status, 403);

    // Create agent with daily cap $0.001 (fake-claude reports $0.0012 per run -> run 1 finishes, run 2 blocked)
    assert.equal((await owner('POST', '/api/runner/agents', {
      id: 'budgetbot',
      provider: 'claude',
      command: fakeCmd,
      dailyBudgetUsd: 0.001,
      hubTools: false,
      contextMessages: 0,
    })).status, 201);

    // Pause globally -> message queues without running until resumed
    assert.equal((await owner('POST', '/api/runner/pause', {})).status, 200);
    assert.equal((await call('GET', '/api/runner/agents')).json.paused, true);
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@budgetbot queued while paused' });
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(sse.events.filter((e) => e.event === 'run_started' && e.data.run.agent === 'budgetbot').length, 0, 'paused hub must not start runs');

    // Resume -> queued run starts and finishes (recording cost_usd > 0.001)
    assert.equal((await owner('POST', '/api/runner/resume', {})).status, 200);
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'budgetbot', 15000, 'budgetbot run 1');
    const b1 = (await call('GET', '/api/runner/budget')).json;
    assert.equal(b1.paused, false);
    const botBudget = b1.by_agent.find((x) => x.agent_id === 'budgetbot');
    assert.ok(botBudget.spent_usd >= 0.001, JSON.stringify(botBudget));
    assert.equal(botBudget.exceeded, true);

    // Second mention is blocked by daily budget cap with a clear notice
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@budgetbot over budget' });
    const notice = await sse.waitFor((e) => e.event === 'message' && e.data.sender === 'system' && /daily budget cap reached/.test(e.data.body), 10000, 'budget notice');
    assert.ok(notice);
    const runs = (await call('GET', '/api/runner/runs?agent=budgetbot')).json.runs;
    assert.equal(runs[0].status, 'not_started');
    assert.match(runs[0].error, /daily budget cap reached/);
  } finally {
    sse.close();
    await cleanup();
  }
});

// ---------------- Phase 3A: Live terminal output stream & 7-day cost/usage dashboard ----------------

test('Phase 3A: Live terminal output streams via run_output SSE, redacts secrets, persists /runs/:id/output, and /api/runner/usage aggregates tokens and daily spend', async () => {
  const { url, call, owner, cleanup } = await startHub({ runnerApiAdmin: false });
  const sse = sseCollector(url);
  await sse.ready;
  try {
    assert.equal((await owner('POST', '/api/runner/agents', {
      id: 'cxterm',
      provider: 'codex',
      approvalMode: 'ask',
      command: [process.execPath, FAKE_CODEX],
      hubTools: false,
      contextMessages: 0,
    })).status, 201);
    assert.equal((await owner('POST', '/api/runner/agents', {
      id: 'clcost',
      provider: 'claude',
      command: [process.execPath, FAKE_CLAUDE],
      dailyBudgetUsd: 0.05,
      hubTools: false,
      contextMessages: 0,
    })).status, 201);

    // 1. Trigger Codex app-server command output streaming with an embedded secret key
    await owner('POST', '/api/messages', {
      channel: 'general',
      sender: 'human',
      body: '@cxterm STREAM_OUTPUT: hello sk-ant-api03-secretvalue1234567890abcdef world',
    });
    const outEv = await sse.waitFor((e) => e.event === 'run_output' && e.data.agent === 'cxterm', 15000, 'run_output SSE');
    assert.ok(!outEv.data.chunk.text.includes('sk-ant-api03'), 'live terminal SSE must redact secrets');
    assert.match(outEv.data.chunk.text, /\[redacted/i);
    const finCx = await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'cxterm', 15000, 'cxterm done');

    // Persisted run output endpoint returns both chunks with secrets redacted
    const outRes = await call('GET', `/api/runner/runs/${finCx.data.run_id}/output`);
    assert.equal(outRes.status, 200);
    assert.equal(outRes.json.output.chunks.length, 2);
    const joined = outRes.json.output.chunks.map((c) => c.text).join('');
    assert.match(joined, /line 1: hello/);
    assert.match(joined, /line 2: done/);
    assert.ok(!joined.includes('sk-ant-api03'), 'persisted terminal output must never keep secrets');

    // Run list reports has_output=1 and token counts from thread/tokenUsage/updated
    const cxRuns = (await call('GET', '/api/runner/runs?agent=cxterm')).json.runs;
    assert.equal(cxRuns[0].has_output, 1);
    assert.equal(cxRuns[0].input_tokens, 10);
    assert.equal(cxRuns[0].output_tokens, 5);

    // Unknown run id returns 404 on /output
    assert.equal((await call('GET', '/api/runner/runs/run_does_not_exist/output')).status, 404);

    // 2. Run Claude agent once so usage summary has spend + cap + tokens across both agents
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@clcost ping' });
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'clcost', 15000, 'clcost done');

    const usageRes = await call('GET', '/api/runner/usage?days=7');
    assert.equal(usageRes.status, 200);
    const u = usageRes.json;
    assert.equal(u.days, 7);
    assert.equal(u.daily.length, 7);
    assert.ok(u.totals.runs >= 2);
    assert.ok(u.totals.spent_usd > 0);
    assert.ok(u.totals.input_tokens >= 10);
    const cxRow = u.by_agent.find((a) => a.agent_id === 'cxterm');
    const clRow = u.by_agent.find((a) => a.agent_id === 'clcost');
    assert.equal(cxRow.input_tokens, 10);
    assert.equal(cxRow.output_tokens, 5);
    assert.equal(clRow.daily_budget_usd, 0.05);
    assert.equal(clRow.exceeded, false);
    assert.ok(clRow.today_usd > 0);
  } finally {
    sse.close();
    await cleanup();
  }
});

// ---------------- Phase 3B: Enforced read-only pinned folders, per-agent git worktrees & disk health ----------------

test('Phase 3B unit: readOnlyDirReason blocks file edits and mutating shell commands in pinned folders, while allowing read-only inspection', async () => {
  const { readOnlyDirReason } = await import('../src/runners/protected.mjs');
  const { claudeReadOnlyDenyRules, checkDiskHealth } = await import('../src/runners/workspace.mjs');
  const { buildClaudeArgs } = await import('../src/runners/adapters/claude.mjs');
  const { codexSandboxPolicy } = await import('../src/runners/adapters/codex-app-server.mjs');
  const base = process.env.AGENT_HUB_TEST_TMP || os.tmpdir();
  const pinned = fs.mkdtempSync(path.join(base, 'ahub-pinned-'));
  const work = fs.mkdtempSync(path.join(base, 'ahub-work-'));
  try {
    const insideFile = path.join(pinned, 'src', 'Vault.sol');
    const outsideFile = path.join(work, 'scratch.sol');

    assert.ok(readOnlyDirReason('Edit', { file_path: insideFile }, [pinned], work), 'Edit inside pinned dir blocked');
    assert.ok(readOnlyDirReason('file_change', { paths: [insideFile], grantRoot: pinned }, [pinned], work), 'Codex file_change blocked');
    assert.equal(readOnlyDirReason('Edit', { file_path: outsideFile }, [pinned], work), '', 'Edit outside pinned dir allowed');

    // Shell commands: mutating inside/targeting pinned dir blocked; read-only git status allowed
    assert.ok(readOnlyDirReason('Bash', { command: 'rm -rf src', cwd: pinned }, [pinned], work), 'rm inside pinned dir blocked');
    assert.ok(readOnlyDirReason('exec_command', { command: `git reset --hard HEAD`, cwd: pinned }, [pinned], work), 'git reset inside pinned dir blocked');
    assert.ok(readOnlyDirReason('Bash', { command: `echo hi > "${insideFile}"`, cwd: work }, [pinned], work), 'redirect into pinned dir blocked');
    assert.equal(readOnlyDirReason('Bash', { command: 'git status', cwd: pinned }, [pinned], work), '', 'read-only git status allowed');
    assert.equal(readOnlyDirReason('Bash', { command: 'rm -rf tmp', cwd: work }, [pinned], work), '', 'mutating command outside pinned dir allowed');

    // Claude args always emit Edit/Write deny rules for pinned dirs even in ask/auto-edits
    const rules = claudeReadOnlyDenyRules([pinned]);
    assert.ok(rules.some((r) => r.startsWith('Edit(') && r.endsWith('/**)')));
    const clArgs = buildClaudeArgs({ provider: 'claude', approvalMode: 'auto-edits', readOnlyDirs: [pinned] });
    const denyVal = clArgs[clArgs.indexOf('--disallowedTools') + 1];
    assert.match(denyVal, /Write\(/);

    // Codex sandbox excludes pinned dirs from writableRoots (and downgrades to readOnly if cwd itself is pinned)
    const pol1 = codexSandboxPolicy('auto-edits', pinned, [], [pinned]);
    assert.equal(pol1.type, 'readOnly');
    const pol2 = codexSandboxPolicy('auto-edits', work, [pinned], [pinned]);
    assert.equal(pol2.type, 'workspaceWrite');
    assert.deepEqual(pol2.writableRoots, [work]);

    // Disk health check reports volume and emits warning when threshold is forced high
    const healthy = await checkDiskHealth([{ label: 'work', path: work }], { warnFreeBytes: 1, criticalFreeBytes: 0, warnFreePct: 0, criticalFreePct: 0 });
    assert.equal(healthy.status, 'ok');
    assert.ok(healthy.volumes.length >= 1);
    const low = await checkDiskHealth([{ label: 'work', path: work }], { warnFreeBytes: Number.MAX_SAFE_INTEGER, criticalFreeBytes: 0, warnFreePct: 0, criticalFreePct: 0 });
    assert.equal(low.status, 'warn');
    assert.equal(low.warnings.length, 1);
  } finally {
    fs.rmSync(pinned, { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test('Phase 3B E2E: Pinned readOnlyDirs auto-deny edits without prompting, per-agent git worktree isolates repo, and /api/runner/system reports disk health', async () => {
  const { execFileSync } = await import('node:child_process');
  const base = process.env.AGENT_HUB_TEST_TMP || os.tmpdir();
  const repoDir = fs.mkdtempSync(path.join(base, 'ahub-wt-repo-'));
  const pinnedDir = fs.mkdtempSync(path.join(base, 'ahub-ro-pin-'));
  const { url, call, owner, cleanup } = await startHub({ runnerApiAdmin: false });
  const sse = sseCollector(url);
  await sse.ready;
  try {
    // Initialize a minimal git repo with one commit for worktree isolation testing
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@agent-hub.local'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir, stdio: 'ignore' });
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'base commit\n', 'utf8');
    execFileSync('git', ['add', 'README.md'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' });

    // 1. Agent with readOnlyDirs=[pinnedDir] + worktree=true
    const created = await owner('POST', '/api/runner/agents', {
      id: 'wtbot',
      provider: 'codex',
      approvalMode: 'ask',
      cwd: repoDir,
      worktree: true,
      readOnlyDirs: [pinnedDir],
      command: [process.execPath, FAKE_CODEX],
      hubTools: false,
      contextMessages: 0,
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));

    // 2. Attempting EDIT_FILE inside pinnedDir is auto-denied immediately with ZERO approval_requested cards
    const pinnedTarget = path.join(pinnedDir, 'Protected.sol');
    const aprBefore = sse.events.filter((e) => e.event === 'approval_requested').length;
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: `@wtbot EDIT_FILE: ${pinnedTarget}` });
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'wtbot', 15000, 'wtbot pinned edit blocked');
    assert.equal(sse.events.filter((e) => e.event === 'approval_requested').length, aprBefore, 'pinned readOnlyDir must auto-deny without approval prompt');
    const reply = (await call('GET', '/api/messages?channel=general&sender=wtbot&limit=1&mark_read=false')).json.messages[0];
    assert.match(reply.body, /Declined edit/);

    // 3. Worktree was automatically created under data/runners/wtbot/worktree and base repo stayed clean
    const wtInfo = await call('GET', '/api/runner/agents/wtbot/worktree');
    assert.equal(wtInfo.status, 200);
    assert.equal(wtInfo.json.worktree.exists, true);
    assert.equal(wtInfo.json.worktree.dirty, false);
    assert.ok(fs.existsSync(path.join(wtInfo.json.worktree.path, 'README.md')));

    // Dirtying the isolated worktree leaves base repo clean, blocks non-forced DELETE (409), and force DELETE removes it
    fs.writeFileSync(path.join(wtInfo.json.worktree.path, 'scratch.txt'), 'isolated change\n', 'utf8');
    assert.equal(fs.existsSync(path.join(repoDir, 'scratch.txt')), false, 'base repo must stay clean');
    assert.equal((await call('DELETE', '/api/runner/agents/wtbot/worktree')).status, 403, 'worktree delete is owner-only');
    assert.equal((await owner('DELETE', '/api/runner/agents/wtbot/worktree', {})).status, 409, 'dirty worktree refuses non-forced delete');
    const forced = await owner('DELETE', '/api/runner/agents/wtbot/worktree', { force: true });
    assert.equal(forced.status, 200);
    assert.equal(forced.json.removed, true);

    // 4. GET /api/runner/system returns disk health telemetry
    const sysRes = await call('GET', '/api/runner/system');
    assert.equal(sysRes.status, 200);
    assert.ok(['ok', 'warn', 'critical'].includes(sysRes.json.status));
    assert.ok(Array.isArray(sysRes.json.volumes) && sysRes.json.volumes.length >= 1);
  } finally {
    sse.close();
    await cleanup();
    fs.rmSync(repoDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    fs.rmSync(pinnedDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

// ---------------- Phase 3D: Safe per-run diff revert & multi-agent /compare dispatch ----------------

test('Phase 3D: Per-run diff revert dry-run verifies, reverts cleanly, blocks double-revert/conflicts, and /api/runner/compare dispatches parallel replies', async () => {
  const { execFileSync } = await import('node:child_process');
  const { revertUnifiedDiff } = await import('../src/runners/diff.mjs');
  const base = process.env.AGENT_HUB_TEST_TMP || os.tmpdir();
  const repoDir = fs.mkdtempSync(path.join(base, 'ahub-rev-repo-'));
  const { hub, url, call, owner, cleanup } = await startHub({ runnerApiAdmin: false });
  const sse = sseCollector(url);
  await sse.ready;
  try {
    // 1. Initialize a real git repo with a tracked file
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@agent-hub.local'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir, stdio: 'ignore' });
    const targetFile = path.join(repoDir, 'notes.txt');
    fs.writeFileSync(targetFile, 'line1\n', 'utf8');
    execFileSync('git', ['add', 'notes.txt'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' });

    // Create Codex agent pointing at repoDir; modify notes.txt right before run ends so captureGitDiff captures exact patch
    assert.equal((await owner('POST', '/api/runner/agents', {
      id: 'revbot',
      provider: 'codex',
      approvalMode: 'ask',
      cwd: repoDir,
      command: [process.execPath, FAKE_CODEX],
      hubTools: false,
      contextMessages: 0,
    })).status, 201);

    // Run a SLOW turn and apply the edit on disk mid-run (after git baseline resolves) so captureGitDiff detects the delta
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@revbot SLOW' });
    const revStart = await sse.waitFor((e) => e.event === 'run_started' && e.data.run.agent === 'revbot', 15000, 'revbot started');
    const runId = revStart.data.run.run_id;
    await sse.waitFor((e) => e.event === 'run_delta' && e.data.run_id === runId, 15000, 'revbot delta');
    await hub.runtime.runner.agents.get('revbot')?.current?.gitBaselinePromise;
    fs.writeFileSync(targetFile, 'line1\nadded by run\n', 'utf8');
    await sse.waitFor((e) => e.event === 'run_diff' && e.data.run_id === runId, 15000, 'revbot git diff');
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.run_id === runId, 15000, 'revbot finished');

    // Revert safety gates: owner-only (403) and confirm:true required (400)
    assert.equal((await call('POST', `/api/runner/runs/${runId}/revert`, { confirm: true })).status, 403);
    assert.equal((await owner('POST', `/api/runner/runs/${runId}/revert`, {})).status, 400);

    // Confirmed revert restores exact original file contents and records reverted_at
    const revOk = await owner('POST', `/api/runner/runs/${runId}/revert`, { confirm: true });
    assert.equal(revOk.status, 200, JSON.stringify(revOk.json));
    assert.ok(revOk.json.reverted_at);
    assert.equal(fs.readFileSync(targetFile, 'utf8').replace(/\r\n/g, '\n'), 'line1\n', 'file must be cleanly restored');
    assert.equal(execFileSync('git', ['diff', '--no-color', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim(), '', 'git diff against HEAD must be empty after revert');

    // Double-revert is refused with 409
    assert.equal((await owner('POST', `/api/runner/runs/${runId}/revert`, { confirm: true })).status, 409);

    // Direct conflict check: mismatched file content fails dry-run check with 409 without modifying file
    fs.writeFileSync(targetFile, 'completely different\n', 'utf8');
    const conflict = await revertUnifiedDiff(repoDir, revOk.json.diff.patch);
    assert.equal(conflict.ok, false);
    assert.equal(conflict.status, 409);
    assert.equal(fs.readFileSync(targetFile, 'utf8'), 'completely different\n');

    // 2. Multi-agent /api/runner/compare dispatches same prompt to two agents in one thread
    assert.equal((await owner('POST', '/api/runner/agents', {
      id: 'cmp-a',
      provider: 'claude',
      command: [process.execPath, FAKE_CLAUDE],
      hubTools: false,
      contextMessages: 0,
    })).status, 201);
    assert.equal((await owner('POST', '/api/runner/agents', {
      id: 'cmp-b',
      provider: 'claude',
      command: [process.execPath, FAKE_CLAUDE],
      hubTools: false,
      contextMessages: 0,
    })).status, 201);

    assert.equal((await call('POST', '/api/runner/compare', { channel: 'general', agents: ['cmp-a', 'cmp-b'], prompt: 'check rounding' })).status, 403);
    assert.equal((await owner('POST', '/api/runner/compare', { channel: 'general', agents: ['cmp-a'], prompt: 'too few' })).status, 400);

    const cmp = await owner('POST', '/api/runner/compare', {
      channel: 'general',
      agents: ['cmp-a', 'cmp-b'],
      prompt: 'Check rounding direction',
    });
    assert.equal(cmp.status, 201, JSON.stringify(cmp.json));
    assert.deepEqual(cmp.json.agents, ['cmp-a', 'cmp-b']);
    assert.ok(cmp.json.root_seq > 0);

    await Promise.all([
      sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'cmp-a', 15000, 'cmp-a done'),
      sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'cmp-b', 15000, 'cmp-b done'),
    ]);
    const thread = (await call('GET', `/api/messages/${cmp.json.root_seq}/thread`)).json;
    assert.deepEqual(thread.root.meta.compare.agents, ['cmp-a', 'cmp-b']);
    const senders = thread.replies.map((r) => r.sender).sort();
    assert.deepEqual(senders, ['cmp-a', 'cmp-b']);
  } finally {
    sse.close();
    await cleanup();
    fs.rmSync(repoDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

// ---------------- Phase 4A: Memory decay (last_used_at), conflict superseding, archive & project_dir scope ----------------

test('Phase 4A: Memory supports project_dir scoping, supersedes_id conflict archival, last_used_at decay tracking, and archive/restore', async () => {
  const base = process.env.AGENT_HUB_TEST_TMP || os.tmpdir();
  const projA = fs.mkdtempSync(path.join(base, 'ahub-mem-projA-'));
  const projB = fs.mkdtempSync(path.join(base, 'ahub-mem-projB-'));
  const promptsFile = path.join(projA, 'prompts.jsonl');
  const { url, call, owner, cleanup } = await startHub({
    runnerApiAdmin: false,
    runnerEnv: { ...process.env, FAKE_CLAUDE_PROMPTS_FILE: promptsFile },
  });
  const sse = sseCollector(url);
  await sse.ready;
  try {
    // 1. Save project-scoped notes for projA and projB (owner-only via REST)
    const nA = await owner('POST', '/api/memory', { scope: 'project', project_dir: projA, content: 'ProjA uses Foundry 1.0' });
    assert.equal(nA.status, 201, JSON.stringify(nA.json));
    const nB = await owner('POST', '/api/memory', { scope: 'project', project_dir: projB, content: 'ProjB uses Cargo nightly' });
    assert.equal(nB.status, 201, JSON.stringify(nB.json));

    // 2. Save a newer note superseding nA -> nA is automatically archived and disappears from active recall
    const nA2 = await owner('POST', '/api/memory', {
      scope: 'project',
      project_dir: projA,
      supersedes_id: nA.json.note.id,
      content: 'ProjA upgraded to Foundry 1.2',
    });
    assert.equal(nA2.status, 201, JSON.stringify(nA2.json));
    assert.equal(nA2.json.note.supersedes_id, nA.json.note.id);

    const active = (await owner('GET', '/api/memory?scope=project')).json.memory;
    assert.ok(active.some((m) => m.id === nA2.json.note.id));
    assert.ok(!active.some((m) => m.id === nA.json.note.id), 'superseded note must be archived out of active recall');

    const withArch = (await owner('GET', '/api/memory?scope=project&include_archived=true')).json.memory;
    const oldNote = withArch.find((m) => m.id === nA.json.note.id);
    assert.equal(oldNote.archived, true);

    // 3. Archive & restore via owner-only POST /api/memory/:id/archive
    assert.equal((await call('POST', `/api/memory/${nB.json.note.id}/archive`, { archived: true })).status, 403);
    assert.equal((await owner('POST', `/api/memory/${nB.json.note.id}/archive`, { archived: true })).status, 200);
    assert.ok(!(await owner('GET', '/api/memory?scope=project')).json.memory.some((m) => m.id === nB.json.note.id));
    assert.equal((await owner('POST', `/api/memory/${nB.json.note.id}/archive`, { archived: false })).status, 200);

    // 4. Managed agent in projA receives ONLY projA's active note (not superseded nA, not projB), and last_used_at updates
    assert.equal((await owner('POST', '/api/runner/agents', {
      id: 'membot',
      provider: 'claude',
      cwd: projA,
      command: [process.execPath, FAKE_CLAUDE],
      hubTools: false,
      contextMessages: 0,
    })).status, 201);
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@membot check foundry' });
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'membot', 15000, 'membot done');
    const seenPrompt = fs.readFileSync(promptsFile, 'utf8');
    assert.match(seenPrompt, /\[project\] ProjA upgraded to Foundry 1\.2/);
    assert.doesNotMatch(seenPrompt, /Foundry 1\.0/, 'superseded note must never inject');
    assert.doesNotMatch(seenPrompt, /Cargo nightly/, 'other project folder note must never inject');

    // 5. MCP hub_memory_save with scope=project & supersedes_id + hub_memory_recall returns last_used_at
    const mcpSave = await call('POST', '/mcp?agent=codex', {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'hub_memory_save', arguments: { scope: 'project', project_dir: projA, supersedes_id: nA2.json.note.id, content: 'ProjA pinned to Foundry 1.3' } },
    });
    assert.equal(mcpSave.status, 200);
    const mcpRecall = await call('POST', '/mcp?agent=codex', {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'hub_memory_recall', arguments: { project_dir: projA } },
    });
    const parsedRecall = JSON.parse(mcpRecall.json.result.content[0].text);
    assert.ok(parsedRecall.notes.some((n) => n.content.includes('Foundry 1.3') && Boolean(n.last_used_at)));
    assert.ok(!parsedRecall.notes.some((n) => n.content.includes('Foundry 1.2')), 'superseded note hidden from MCP recall');
  } finally {
    sse.close();
    await cleanup();
    fs.rmSync(projA, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    fs.rmSync(projB, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('Phase 4C: BYO OpenAI-compatible 429/5xx model fallback chains fail over pre-delta, refuse mid-stream/4xx switch, and record meta.fallback_from', async () => {
  const http = await import('node:http');
  const { OpenAICompatSession } = await import('../src/runners/adapters/openai-compat.mjs');

  // 1. Schema validation: deduplicates, strips primary, caps at 5, refuses secrets
  const norm = normalizeAgentConfig({
    id: 'byo-fb',
    provider: 'openai-compat',
    baseUrl: 'http://127.0.0.1:9999/v1',
    model: 'primary-m',
    fallbackModels: ['primary-m', 'backup-1', 'backup-2', 'backup-1', 'backup-3', 'backup-4', 'backup-5', 'backup-6'],
  });
  assert.deepEqual(norm.fallbackModels, ['backup-1', 'backup-2', 'backup-3', 'backup-4', 'backup-5']);
  assert.throws(() => normalizeAgentConfig({
    id: 'byo-sec',
    provider: 'openai-compat',
    baseUrl: 'http://127.0.0.1:9999/v1',
    model: 'primary-m',
    fallbackModels: ['sk-abcdefghijklmnopqrstuvwxyz123456'],
  }), /looks like a secret/);

  // 2. Local mock OpenAI-compatible server testing 429 -> 503 -> 200, 401 no-fallback, and mid-stream no-fallback
  let mode = 'chain';
  const seenModels = [];
  const mockApi = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    seenModels.push(body.model);
    if (mode === 'chain') {
      if (body.model === 'primary-m') {
        res.writeHead(429, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'rate limited' } }));
      }
      if (body.model === 'backup-1') {
        res.writeHead(503, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'overloaded' } }));
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Recovered via backup-2!' }, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 5 } })}\n\n`);
      res.write('data: [DONE]\n\n');
      return res.end();
    }
    if (mode === 'auth-fail') {
      res.writeHead(401, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'invalid api key' } }));
    }
    if (mode === 'mid-stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Partial ' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ error: { message: 'stream broke mid-reply' } })}\n\n`);
      return res.end();
    }
  });
  await new Promise((r) => mockApi.listen(0, '127.0.0.1', r));
  const apiUrl = `http://127.0.0.1:${mockApi.address().port}/v1`;

  let cleanup = null;
  let sse = null;
  try {
    const started = await startHub({ runnerApiAdmin: false });
    cleanup = started.cleanup;
    const { url, call, owner } = started;
    sse = sseCollector(url);
    await sse.ready;

    // 2a. Unit-level session fallback across 429 -> 503 -> 200
    const s = new OpenAICompatSession({
      config: { baseUrl: apiUrl, model: 'primary-m', fallbackModels: ['backup-1', 'backup-2'] },
      fallbackDelayMs: 0,
    });
    const logs = [];
    s.on('log', (l) => logs.push(l));
    const end1 = await new Promise((resolve) => {
      s.once('turn_end', resolve);
      s.sendTurn('hello');
    });
    assert.equal(end1.ok, true);
    assert.equal(end1.model, 'backup-2');
    assert.equal(end1.fallbackFrom, 'primary-m');
    assert.equal(end1.resultText, 'Recovered via backup-2!');
    assert.deepEqual(seenModels, ['primary-m', 'backup-1', 'backup-2']);
    assert.equal(logs.length, 2);

    // 2b. 401 does NOT fall back
    mode = 'auth-fail';
    seenModels.length = 0;
    const end401 = await new Promise((resolve) => {
      s.once('turn_end', resolve);
      s.sendTurn('hello');
    });
    assert.equal(end401.ok, false);
    assert.deepEqual(seenModels, ['primary-m'], 'non-retryable 401 must not trigger fallback');

    // 2c. Mid-stream error after delta does NOT fall back
    mode = 'mid-stream';
    seenModels.length = 0;
    const endMid = await new Promise((resolve) => {
      s.once('turn_end', resolve);
      s.sendTurn('hello');
    });
    assert.equal(endMid.ok, false);
    assert.deepEqual(seenModels, ['primary-m'], 'mid-stream error after delta must never stitch two models');

    // 3. Full E2E through RunnerManager: posted Hub reply carries meta.model & meta.fallback_from
    mode = 'chain';
    seenModels.length = 0;
    const created = await owner('POST', '/api/runner/agents', {
      id: 'byo-fb',
      provider: 'openai-compat',
      baseUrl: apiUrl,
      model: 'primary-m',
      fallbackModels: ['backup-1', 'backup-2'],
      contextMessages: 0,
    });
    assert.equal(created.status, 201);
    assert.deepEqual(created.json.agent.config.fallbackModels, ['backup-1', 'backup-2']);

    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: '@byo-fb ping' });
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'byo-fb', 15000, 'byo-fb done');

    const msgs = (await call('GET', '/api/messages?channel=general&limit=20')).json.messages;
    const reply = msgs.find((m) => m.sender === 'byo-fb');
    assert.ok(reply, 'byo-fb reply posted');
    assert.equal(reply.body, 'Recovered via backup-2!');
    assert.equal(reply.meta.model, 'backup-2');
    assert.equal(reply.meta.fallback_from, 'primary-m');
    assert.match(reply.meta.fallback_reason, /HTTP 503/);
  } finally {
    sse?.close();
    if (cleanup) await cleanup();
    await new Promise((r) => mockApi.close(r));
  }
});

test('Phase 4D: Hub-supervised background jobs enforce owner auth & protected guards, redact secret logs, restart on failure, run intervals, and resume auto_start on restart', async () => {
  const base = process.env.AGENT_HUB_TEST_TMP || os.tmpdir();
  const dataDir = fs.mkdtempSync(path.join(base, 'ahub-jobs-test-'));
  const workDir = fs.mkdtempSync(path.join(base, 'ahub-jobs-work-'));
  const token = 'ahub_jobs_token_0123456789abcdef0123456789abcdef';
  let hub = null;

  async function boot() {
    hub = createHubServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      rootDir: workDir,
      token,
      defaultHuman: 'owner',
      seed: false,
      bridgeEnabled: false,
      runnersEnabled: true,
      runnerApiAdmin: false,
    });
    const { url } = await hub.listen();
    const login = await fetch(`${url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const req = async (method, p, body, useOwner = true) => {
      const headers = useOwner ? { Cookie: cookie, 'Content-Type': 'application/json' } : { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
      const r = await fetch(`${url}${p}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
      return { status: r.status, json: await r.json().catch(() => ({})) };
    };
    return { url, req };
  }

  try {
    let { req } = await boot();

    // 1. Owner-only write gate, protected action guard & secret-in-args refusal
    assert.equal((await req('POST', '/api/runner/jobs', { name: 'unauth', command: process.execPath, args: ['-v'] }, false)).status, 403);
    const blocked = await req('POST', '/api/runner/jobs', { name: 'bad-push', command: 'git', args: ['push', 'origin', 'main'], cwd: workDir });
    assert.equal(blocked.status, 400);
    assert.match(blocked.json.error, /protected actions/i);
    const secretBlocked = await req('POST', '/api/runner/jobs', { name: 'secret-arg', command: process.execPath, args: ['-e', 'console.log("sk-supersecretkeyvalue1234567890")'], cwd: workDir });
    assert.equal(secretBlocked.status, 400);
    assert.match(secretBlocked.json.error, /looks like a secret|look like a secret/i);

    // 2. Long-running daemon job: captures stdout, redacts secrets emitted at runtime, stops cleanly
    const daemon = await req('POST', '/api/runner/jobs', {
      name: 'Secret Redacting Watcher',
      command: process.execPath,
      args: ['-e', 'console.log("BOOT_OK " + "sk-" + "supersecretkeyvalue1234567890"); setInterval(() => {}, 10000);'],
      cwd: workDir,
      restart_policy: 'never',
      start: true,
    });
    assert.equal(daemon.status, 201, JSON.stringify(daemon.json));
    const daemonId = daemon.json.job.id;
    assert.equal(daemon.json.job.status, 'running');
    assert.ok(daemon.json.job.pid > 0);

    // Wait briefly for stdout capture
    let logText = '';
    for (let i = 0; i < 30; i++) {
      const l = await req('GET', `/api/runner/jobs/${daemonId}/logs`);
      logText = (l.json.logs || []).map((x) => x.text).join('\n');
      if (logText.includes('BOOT_OK')) break;
      await new Promise((r) => setTimeout(r, 80));
    }
    assert.match(logText, /BOOT_OK/);
    assert.doesNotMatch(logText, /sk-supersecretkeyvalue1234567890/, 'job logs must redact secrets');
    assert.match(logText, /\[redacted sk-s…\]/);

    const stopped = await req('POST', `/api/runner/jobs/${daemonId}/stop`);
    assert.equal(stopped.status, 200);
    assert.equal(stopped.json.job.status, 'stopped');
    assert.equal(stopped.json.job.pid, null);

    // 3. Restart-on-failure job increments restart_count automatically
    const flaky = await req('POST', '/api/runner/jobs', {
      name: 'Flaky Worker',
      command: process.execPath,
      args: ['-e', 'process.exit(1)'],
      cwd: workDir,
      restart_policy: 'on-failure',
      start: true,
    });
    assert.equal(flaky.status, 201);
    const flakyId = flaky.json.job.id;
    let restartedJob = null;
    for (let i = 0; i < 40; i++) {
      const list = await req('GET', '/api/runner/jobs');
      restartedJob = (list.json.jobs || []).find((j) => j.id === flakyId);
      if (restartedJob && restartedJob.restart_count >= 1) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(restartedJob && restartedJob.restart_count >= 1, `expected restart_count >= 1, got ${JSON.stringify(restartedJob)}`);
    assert.equal((await req('DELETE', `/api/runner/jobs/${flakyId}`)).status, 200);

    // 4. Periodic interval_sec=1 scheduled job executes more than once + auto_start resumes across hub restart
    const counterFile = path.join(workDir, 'ticks.txt');
    const periodic = await req('POST', '/api/runner/jobs', {
      name: 'Interval Ticker',
      command: process.execPath,
      args: ['-e', `require('node:fs').appendFileSync(${JSON.stringify(counterFile)}, 'x\\n');`],
      cwd: workDir,
      interval_sec: 1,
      auto_start: true,
      start: true,
    });
    assert.equal(periodic.status, 201);
    const periodicId = periodic.json.job.id;
    for (let i = 0; i < 35; i++) {
      if (fs.existsSync(counterFile) && fs.readFileSync(counterFile, 'utf8').trim().split('\n').length >= 2) break;
      await new Promise((r) => setTimeout(r, 120));
    }
    const ticks = fs.existsSync(counterFile) ? fs.readFileSync(counterFile, 'utf8').trim().split('\n').length : 0;
    assert.ok(ticks >= 2, `expected interval job to tick at least twice, got ${ticks}`);

    // Restart hub: auto_start job resumes cleanly!
    await hub.close();
    hub = null;
    ({ req } = await boot());
    const afterBoot = (await req('GET', '/api/runner/jobs')).json.jobs;
    const resumed = afterBoot.find((j) => j.id === periodicId);
    assert.ok(resumed && (resumed.status === 'running' || resumed.status === 'scheduled'), `auto_start job should resume after hub restart: ${JSON.stringify(resumed)}`);
    assert.equal((await req('DELETE', `/api/runner/jobs/${periodicId}`)).status, 200);
    assert.equal((await req('DELETE', `/api/runner/jobs/${daemonId}`)).status, 200);
  } finally {
    if (hub) await hub.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('Phase 4E: Content-hash stamped claims detect file drift and auto-deny stale managed file edits until refreshed', async () => {
  const base = process.env.AGENT_HUB_TEST_TMP || os.tmpdir();
  const workDir = fs.mkdtempSync(path.join(base, 'ahub-claim-hash-'));
  const targetFile = path.join(workDir, 'vault.sol');
  fs.writeFileSync(targetFile, 'contract Vault { uint256 x = 1; }\n', 'utf8');

  const { url, call, owner, cleanup } = await startHub({ runnerApiAdmin: false });
  const sse = sseCollector(url);
  await sse.ready;
  try {
    // 1. Claim targetFile -> automatically stamps SHA-256 content_hash
    const claimed = await call('POST', '/api/claims', {
      scope_key: 'repo:vault-sol',
      project: 'demo',
      target: 'vault.sol',
      owner: 'hashbot',
      file_path: targetFile,
    });
    assert.equal(claimed.status, 200, JSON.stringify(claimed.json));
    assert.match(claimed.json.claim.content_hash, /^[a-f0-9]{64}$/);

    const v1 = await call('GET', `/api/claims/${claimed.json.claim.id}/verify`);
    assert.equal(v1.status, 200);
    assert.equal(v1.json.stamped, true);
    assert.equal(v1.json.drifted, false);

    // 2. Create managed agent targeting workDir
    assert.equal((await owner('POST', '/api/runner/agents', {
      id: 'hashbot',
      provider: 'claude',
      command: [process.execPath, FAKE_CLAUDE],
      approvalMode: 'ask',
      cwd: workDir,
      hubTools: false,
      contextMessages: 0,
    })).status, 201);

    // 3. Modify vault.sol externally so it drifts from stamped claim hash
    fs.writeFileSync(targetFile, 'contract Vault { uint256 x = 999; }\n', 'utf8');
    const v2 = await call('GET', `/api/claims/${claimed.json.claim.id}/verify`);
    assert.equal(v2.json.drifted, true);
    assert.notEqual(v2.json.actual_hash, v2.json.expected_hash);

    // 4. Managed agent attempts EDIT_FILE:<targetFile> -> auto-denied immediately with ZERO approval card
    let askedApproval = false;
    const origWait = sse.events.length;
    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: `@hashbot EDIT_FILE:${targetFile}` });
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'hashbot', 15000, 'hashbot drift deny done');
    askedApproval = sse.events.slice(origWait).some((e) => e.event === 'approval_requested' && e.data.approval?.agent_id === 'hashbot');
    assert.equal(askedApproval, false, 'drifted file edit must be auto-denied without prompting');

    const msgs1 = (await call('GET', '/api/messages?channel=general&limit=20')).json.messages;
    const reply1 = msgs1.find((m) => m.sender === 'hashbot');
    assert.match(reply1.body, /changed on disk since claim|Blocked by Agent Hub/i);

    // 5. Refresh claim stamp via MCP hub_claim -> drift clears and edit reaches normal approval prompt
    const mcpRefresh = await call('POST', '/mcp?agent=hashbot', {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'hub_claim', arguments: { scope_key: 'repo:vault-sol', target: 'vault.sol', file_path: targetFile } },
    });
    assert.equal(mcpRefresh.status, 200);
    const v3 = await call('GET', `/api/claims/${claimed.json.claim.id}/verify`);
    assert.equal(v3.json.drifted, false);

    await owner('POST', '/api/messages', { channel: 'general', sender: 'human', body: `@hashbot EDIT_FILE:${targetFile}` });
    const apEv = await sse.waitFor((e) => e.event === 'approval_requested' && e.data.approval?.agent_id === 'hashbot', 15000, 'approval after claim refresh');
    await owner('POST', `/api/runner/approvals/${apEv.data.approval.id}`, { decision: 'allow' });
    await sse.waitFor((e) => e.event === 'run_finished' && e.data.agent === 'hashbot' && e.data.run_id === apEv.data.approval.run_id, 15000, 'hashbot allowed done');
  } finally {
    sse.close();
    await cleanup();
    fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('Standalone Codex on Windows gets its own execution runtime without inheriting a desktop core', () => {
  const env = { Codex_Windows_Registered_Core:'desktop', CODEX_HOME:'profile',
    CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY:'family', CODEX_SANDBOX_NETWORK_DISABLED:'1', CODEX_PERMISSION_PROFILE:'policy' };
  const clean = buildChildEnv({},env,{platform:'win32',provider:'codex'});
  assert.equal(clean.Codex_Windows_Registered_Core, undefined);
  assert.deepEqual({...clean, Codex_Windows_Registered_Core:'desktop'},env);
  assert.deepEqual(buildChildEnv({},env,{platform:'linux',provider:'codex'}),env);
  assert.deepEqual(buildChildEnv({},env,{platform:'win32',provider:'claude'}),env);
  assert.equal(buildChildEnv({CODEX_WINDOWS_REGISTERED_CORE:'explicit'},env,
    {platform:'win32',provider:'codex'}).CODEX_WINDOWS_REGISTERED_CORE,'explicit');
});
