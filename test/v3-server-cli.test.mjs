/**
 * Agent Hub v3.0 — Wave 2 Slice A Verification Suite
 * Covers: Desktop 5ms HMAC proof + PID write race fix + EADDRINUSE exit 1,
 * backward-compatible SQLite migrations + workspace-scoped claims + run pruning,
 * Git inspector/write/PR/checkpoints/rewind, worktree bind/fork/compact,
 * integrated worktree terminal + SSE events, @file search, bounded attachments,
 * self-improving skills + USER.md/MEMORY.md profiles + 29 MCP tools,
 * Cron/Hooks/No-Agent script automations, 35th client (Hermes YAML),
 * opt-in Telegram bridge + SSRF/redaction bridge hardening,
 * static ETag/304 + SSE replay truncation + login rate-limit + ?token= restriction + A2A streaming/cancel,
 * and CLI v3.0 (zero-stderr --version, doctor, setup hermes, worktree subcommands).
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { buildAgentCard } from '../src/a2a.mjs';
import { AgentBusBridge } from '../src/bridge.mjs';
import { VERSION } from '../src/config.mjs';
import { HubDB, USER_PROFILE_CHAR_CAP, WORKSPACE_MEMORY_CHAR_CAP } from '../src/db.mjs';
import { MCP_TOOLS } from '../src/mcp-core.mjs';
import { createHubServer } from '../src/server.mjs';
import {
  SUPPORTED_SETUP_CLIENTS,
  getClientRestartHint,
  isClientConfigured,
  setupClients,
} from '../src/setup-clients.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const CLI_PATH = path.join(ROOT_DIR, 'cli.mjs');
const SERVER_PATH = path.join(ROOT_DIR, 'src', 'server.mjs');

function makeTempDir(prefix = 'ahub-v3-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmSafe(dir) {
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  } catch {
    /* ignore late Windows file handle release */
  }
}

function initTempGitRepo(dir) {
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@agent-hub.local'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Agent Hub Test'], { cwd: dir, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'README.md'), '# Test Repo\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'app.js'), 'export const version = 1;\n', 'utf8');
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'tmp-repo', scripts: { test: 'node -e "console.log(1)"', build: 'node -e "console.log(2)"' } }, null, 2),
    'utf8',
  );
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
}

async function startTestHub(extraOpts = {}) {
  const dataDir = makeTempDir('ahub-v3-data-');
  const rootDir = extraOpts.rootDir || makeTempDir('ahub-v3-root-');
  const token = extraOpts.token || `v3tok_${crypto.randomBytes(12).toString('hex')}`;
  const hub = createHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    rootDir,
    token,
    bridgeEnabled: false,
    runnersEnabled: extraOpts.runnersEnabled ?? false,
    seed: extraOpts.seed ?? false,
    ...extraOpts,
  });
  const info = await hub.listen();
  const baseUrl = info.url;

  // Owner browser login -> capture HttpOnly session cookie
  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  assert.equal(loginRes.status, 200);
  const setCookie = loginRes.headers.get('set-cookie') || '';
  const cookie = setCookie.split(';')[0];

  const req = async (method, p, body = undefined, { asOwner = true, headers = {} } = {}) => {
    const h = {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(asOwner ? { Cookie: cookie } : { Authorization: `Bearer ${token}` }),
      ...headers,
    };
    const res = await fetch(`${baseUrl}${p}`, {
      method,
      headers: h,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* non-json */
    }
    return { status: res.status, headers: res.headers, text, json };
  };

  const mcpRpc = async (method, params = {}, extraHeaders = {}) => {
    return req(
      'POST',
      '/mcp?agent=claude',
      { jsonrpc: '2.0', id: 1, method, params },
      {
        asOwner: false,
        headers: {
          Accept: 'application/json, text/event-stream',
          'MCP-Protocol-Version': '2026-07-28',
          ...extraHeaders,
        },
      },
    );
  };

  return {
    hub,
    dataDir,
    rootDir,
    token,
    cookie,
    url: baseUrl,
    port: info.port,
    req,
    mcpRpc,
    async cleanup() {
      await hub.close();
      rmSafe(dataDir);
      if (!extraOpts.rootDir) {
        rmSafe(rootDir);
      }
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Desktop 5ms HMAC Proof + Synchronous hub.pid + EADDRINUSE Exit Code 1
// ---------------------------------------------------------------------------

test('v3.0 Desktop 5ms HMAC proof, synchronous hub.pid write, and EADDRINUSE exit 1', async () => {
  const ctx = await startTestHub();
  try {
    // hub.pid must already exist right after listen() resolves
    assert.ok(fs.existsSync(ctx.hub.config.pidPath), 'hub.pid must be written before listen() resolves');
    assert.equal(fs.readFileSync(ctx.hub.config.pidPath, 'utf8').trim(), String(process.pid));

    // Valid 32-hex nonce returns HMAC-SHA256 proof + pid + instance_id
    const nonce = crypto.randomBytes(16).toString('hex');
    const expectedProof = crypto.createHmac('sha256', ctx.token.trim()).update(nonce).digest('hex');
    const healthRes = await fetch(`${ctx.url}/health?nonce=${nonce}`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.version, VERSION);
    assert.equal(health.pid, process.pid);
    assert.ok(typeof health.instance_id === 'string' && health.instance_id.length >= 16);
    assert.equal(health.proof, expectedProof);

    // Malformed nonces must NOT return proof
    const bad1 = await (await fetch(`${ctx.url}/health?nonce=tooshort`)).json();
    assert.equal(bad1.proof, undefined);
    const bad2 = await (await fetch(`${ctx.url}/health?nonce=zzzzzzzzzzzzzzzzzzzz`)).json();
    assert.equal(bad2.proof, undefined);

    // Spawning src/server.mjs on an already-bound port must exit with code 1 (not 0)
    const clashDataDir = makeTempDir('ahub-v3-clash-');
    try {
      const res = spawnSync(process.execPath, ['--no-warnings', SERVER_PATH], {
        cwd: ROOT_DIR,
        env: {
          ...process.env,
          AGENT_HUB_HOST: '127.0.0.1',
          AGENT_HUB_PORT: String(ctx.port),
          AGENT_HUB_DATA_DIR: clashDataDir,
          AGENT_HUB_RUNNERS: '0',
        },
        encoding: 'utf8',
        timeout: 10_000,
      });
      assert.equal(res.status, 1, `Expected exit code 1 on EADDRINUSE, got ${res.status} (stderr=${res.stderr})`);
      assert.match(res.stderr, /already in use/i);
    } finally {
      fs.rmSync(clashDataDir, { recursive: true, force: true });
    }
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 2. DB Backward-Compatible Migrations, Indexes, Workspace-Scoped Claims & Run Pruning
// ---------------------------------------------------------------------------

test('v3.0 DB migrations: preserve legacy claims while scoping per workspace, composite indexes, and runner_runs pruning', () => {
  const dir = makeTempDir('ahub-v3-db-');
  const dbPath = path.join(dir, 'legacy-hub.sqlite');
  try {
    // Build a synthetic v2.5 schema with global UNIQUE(scope_key) on claims + 520 runner_runs
    const raw = new DatabaseSync(dbPath);
    raw.exec(`
      CREATE TABLE claims (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope_key TEXT NOT NULL UNIQUE,
        contest TEXT DEFAULT '',
        target TEXT NOT NULL,
        owner TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        summary TEXT DEFAULT '',
        notes TEXT DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        expires_at TEXT
      );
      CREATE TABLE runner_runs (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        channel TEXT NOT NULL,
        trigger_seq INTEGER,
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        elapsed_ms INTEGER,
        cost_usd REAL,
        output_tokens INTEGER,
        diff_json TEXT,
        output_json TEXT,
        timeline_json TEXT,
        error TEXT
      );
    `);
    const ts = new Date().toISOString();
    raw
      .prepare('INSERT INTO claims (scope_key, contest, target, owner, status, summary, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('auth-scope', 'proj', 'src/auth.mjs', 'claude', 'active', 'Legacy lease', '', ts, ts);

    const insRun = raw.prepare(`
      INSERT INTO runner_runs (id, agent_id, channel, trigger_seq, status, started_at, ended_at, diff_json, output_json, timeline_json)
      VALUES (?, 'claude', 'general', ?, 'done', ?, ?, ?, ?, ?)
    `);
    const bigBlob = JSON.stringify({ huge: 'x'.repeat(2000) });
    for (let i = 1; i <= 520; i++) {
      const t = new Date(Date.now() - (600 - i) * 1000).toISOString();
      insRun.run(`run_${String(i).padStart(4, '0')}`, i, t, t, bigBlob, bigBlob, bigBlob);
    }
    raw.close();

    // Open via v3 HubDB — migration must run cleanly without dropping existing claim
    const db = new HubDB(dbPath);
    try {
      const legacy = db.getClaim('auth-scope', 'default');
      assert.ok(legacy, 'Legacy claim must survive workspace_id migration');
      assert.equal(legacy.owner, 'claude');
      assert.equal(legacy.workspace_id, 'default');

      // Same scope_key in a different workspace must succeed without conflict
      db.createWorkspace({ id: 'ws2', name: 'Workspace 2', cwd: dir });
      const ws2Claim = db.claimTarget({
        scope_key: 'auth-scope',
        target: 'src/auth.mjs',
        owner: 'codex',
        workspace_id: 'ws2',
      });
      assert.equal(ws2Claim.conflict, false);
      assert.equal(ws2Claim.claim.workspace_id, 'ws2');
      assert.equal(ws2Claim.claim.owner, 'codex');

      // Claiming same scope_key in 'default' still conflicts with @claude
      const conflictClaim = db.claimTarget({
        scope_key: 'auth-scope',
        target: 'src/auth.mjs',
        owner: 'gemini',
        workspace_id: 'default',
      });
      assert.equal(conflictClaim.conflict, true);

      // Composite indexes exist
      const idxNames = new Set(
        db.db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map((r) => r.name),
      );
      assert.ok(idxNames.has('idx_messages_proposal'));
      assert.ok(idxNames.has('idx_messages_ack'));

      // All v3 tables exist
      const tblNames = new Set(
        db.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name),
      );
      for (const tbl of ['memory_profiles', 'skills', 'automations', 'automation_runs', 'channel_worktrees', 'attachments']) {
        assert.ok(tblNames.has(tbl), `Missing v3 table: ${tbl}`);
      }

      // runner_runs pruned to <= 500 and older blobs trimmed
      const countRow = db.db.prepare('SELECT COUNT(*) AS c FROM runner_runs').get();
      assert.ok(countRow.c <= 500, `Expected <= 500 runner_runs after pruning, got ${countRow.c}`);
      const oldestKept = db.db.prepare('SELECT id, diff_json FROM runner_runs ORDER BY started_at ASC LIMIT 1').get();
      assert.equal(oldestKept.diff_json, '', 'Old kept runner_runs must have inline blobs trimmed');
      const newestKept = db.db.prepare('SELECT id, diff_json FROM runner_runs ORDER BY started_at DESC LIMIT 1').get();
      assert.ok(newestKept.diff_json.length > 100, 'Newest runner_runs must retain inline blobs');
    } finally {
      db.close();
    }
  } finally {
    rmSafe(dir);
  }
});

// ---------------------------------------------------------------------------
// 3. Git Inspector, Write, PR, Checkpoints, Rewind, Worktree Bind, Fork & Compact
// ---------------------------------------------------------------------------

test('v3.0 Git routes, checkpoints/rewind, channel worktree bind, channel fork & compact', async () => {
  const repoDir = makeTempDir('ahub-v3-git-');
  initTempGitRepo(repoDir);
  const ctx = await startTestHub({ rootDir: repoDir, seed: true });
  try {
    // Non-owner bearer token is denied 403 on git routes
    const unauthGit = await ctx.req('GET', '/api/git/status', undefined, { asOwner: false });
    assert.equal(unauthGit.status, 403);

    // Modify file + add untracked file
    fs.writeFileSync(path.join(repoDir, 'app.js'), 'export const version = 2;\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'note.txt'), 'hello git\n', 'utf8');

    const statusRes = await ctx.req('GET', '/api/git/status');
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.json.isGit, true);
    assert.ok(Array.isArray(statusRes.json.files));
    assert.ok(statusRes.json.files.some((f) => f.path === 'app.js' && f.unstaged));
    assert.ok(statusRes.json.files.some((f) => f.path === 'note.txt' && f.untracked));

    const unstagedDiff = await ctx.req('GET', '/api/git/diff?scope=unstaged');
    assert.equal(unstagedDiff.status, 200);
    assert.match(unstagedDiff.json.diff, /version = 2/);

    const stageRes = await ctx.req('POST', '/api/git/stage', { files: ['app.js'] });
    assert.equal(stageRes.status, 200);
    const stagedDiff = await ctx.req('GET', '/api/git/diff?scope=staged');
    assert.match(stagedDiff.json.diff, /version = 2/);

    const unstageRes = await ctx.req('POST', '/api/git/unstage', { files: ['app.js'] });
    assert.equal(unstageRes.status, 200);

    const commitRes = await ctx.req('POST', '/api/git/commit', { message: 'feat: bump version to 2', stageAll: true });
    assert.equal(commitRes.status, 200);
    assert.equal(commitRes.json.ok, true);

    const branchesRes = await ctx.req('GET', '/api/git/branches');
    assert.equal(branchesRes.status, 200);
    assert.equal(branchesRes.json.current, 'main');

    const checkoutRes = await ctx.req('POST', '/api/git/checkout', { branch: 'feat/v3-test', create: true });
    assert.equal(checkoutRes.status, 200);
    assert.equal(checkoutRes.json.branch, 'feat/v3-test');

    // PR status degrades gracefully without remote / gh
    const prRes = await ctx.req('GET', '/api/git/pr');
    assert.equal(prRes.status, 200);
    assert.equal(typeof prRes.json.ok, 'boolean');

    // Bind fresh worktree to #general
    const bindRes = await ctx.req('PUT', '/api/channels/general/worktree', {
      create: true,
      agent: 'codex',
      slug: 'general-wt',
    });
    assert.equal(bindRes.status, 200);
    assert.ok(bindRes.json.worktree?.worktree_path);
    const wtPath = bindRes.json.worktree.worktree_path;
    assert.ok(fs.existsSync(wtPath));

    const getBind = await ctx.req('GET', '/api/channels/general/worktree');
    assert.equal(getBind.status, 200);
    assert.equal(getBind.json.worktree.worktree_id, bindRes.json.worktree.worktree_id);

    const statusWithWt = await ctx.req('GET', '/api/git/status?channel=general');
    assert.equal(statusWithWt.status, 200);
    assert.equal(statusWithWt.json.worktree?.worktree_id, bindRes.json.worktree.worktree_id);
    assert.equal(statusWithWt.json.channel_worktree?.worktree_id, bindRes.json.worktree.worktree_id);

    // Checkpoints + Rewind in the bound worktree
    const cp1 = await ctx.req('POST', '/api/git/checkpoints', { channel: 'general', label: 'before-edit' });
    assert.equal(cp1.status, 201);
    assert.ok(cp1.json.ref);

    fs.writeFileSync(path.join(wtPath, 'app.js'), 'export const version = 999;\n', 'utf8');
    const cp2 = await ctx.req('POST', '/api/git/checkpoints', { channel: 'general', label: 'after-edit' });
    assert.equal(cp2.status, 201);

    const cpList = await ctx.req('GET', '/api/git/checkpoints?channel=general');
    assert.equal(cpList.status, 200);
    assert.ok(cpList.json.checkpoints.length >= 2);

    const cpDiff = await ctx.req(
      'GET',
      `/api/git/checkpoints/diff?channel=general&from=${encodeURIComponent(cp1.json.ref)}&to=${encodeURIComponent(cp2.json.ref)}`,
    );
    assert.equal(cpDiff.status, 200);
    assert.match(cpDiff.json.diff, /version = 999/);

    // Post 2 messages and rewind files + chat to message 1
    const m1 = await ctx.req('POST', '/api/messages', { channel: 'general', body: 'Keep this message' });
    const m2 = await ctx.req('POST', '/api/messages', { channel: 'general', body: 'Rewind this prompt please' });
    assert.equal(m1.status, 201);
    assert.equal(m2.status, 201);

    const rewindRes = await ctx.req('POST', '/api/git/checkpoints/rewind', {
      channel: 'general',
      ref: cp1.json.ref,
      mode: 'files_and_chat',
      up_to_seq: m1.json.message.seq,
    });
    assert.equal(rewindRes.status, 200);
    assert.equal(rewindRes.json.ok, true);
    assert.equal(rewindRes.json.removed_count, 1);
    assert.equal(rewindRes.json.reverted_prompt, 'Rewind this prompt please');
    assert.equal(fs.readFileSync(path.join(wtPath, 'app.js'), 'utf8').trim(), 'export const version = 2;');

    // Fork channel with fresh worktree
    const forkRes = await ctx.req('POST', '/api/channels/general/fork', {
      up_to_seq: m1.json.message.seq,
      name: 'general-forked',
      worktree: true,
    });
    assert.equal(forkRes.status, 201);
    assert.equal(forkRes.json.channel.name, 'general-forked');
    assert.equal(forkRes.json.copied_messages, 2); // seeded welcome + m1
    assert.ok(forkRes.json.worktree?.worktree_path);

    // Compact channel context
    const compactRes = await ctx.req('POST', '/api/channels/general/compact', {
      summary: 'Key decision: stick with version 2',
    });
    assert.equal(compactRes.status, 200);
    assert.equal(compactRes.json.ok, true);
    assert.match(compactRes.json.summary, /version 2/);

    // Unbind worktree & prune clean worktrees
    const unbindRes = await ctx.req('DELETE', '/api/channels/general/worktree');
    assert.equal(unbindRes.status, 200);
    assert.equal(unbindRes.json.unbound, true);

    const pruneRes = await ctx.req('POST', '/api/worktrees/prune', {});
    assert.equal(pruneRes.status, 200);
    assert.equal(pruneRes.json.ok, true);
  } finally {
    await ctx.cleanup();
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 4. Integrated Worktree Terminal (/api/terminal/*) + Owner SSE Events
// ---------------------------------------------------------------------------

test('v3.0 Integrated Terminal: presets, run, stop, owner-only guard & SSE term_* events', async () => {
  const repoDir = makeTempDir('ahub-v3-term-');
  initTempGitRepo(repoDir);
  const ctx = await startTestHub({ rootDir: repoDir });
  try {
    // Non-owner blocked
    const forbidden = await ctx.req('POST', '/api/terminal/run', { command: 'node -v' }, { asOwner: false });
    assert.equal(forbidden.status, 403);

    // Presets detected from package.json
    const presetsRes = await ctx.req('GET', '/api/terminal/presets');
    assert.equal(presetsRes.status, 200);
    assert.ok(Array.isArray(presetsRes.json.presets));
    assert.ok(presetsRes.json.presets.some((p) => /npm run test|npm test/i.test(p.command)));

    // Open owner SSE stream to observe term_start, term_chunk, term_exit
    const sseAbort = new AbortController();
    const sseEvents = [];
    const ssePromise = (async () => {
      const res = await fetch(`${ctx.url}/events`, {
        headers: { Cookie: ctx.cookie },
        signal: sseAbort.signal,
      });
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) !== -1) {
          const frame = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const evMatch = /^event:\s*(.+)$/m.exec(frame);
          if (evMatch) sseEvents.push(evMatch[1].trim());
          if (sseEvents.includes('term_exit')) {
            sseAbort.abort();
            return;
          }
        }
      }
    })().catch(() => {});

    // Give SSE connection a moment to register
    await new Promise((r) => setTimeout(r, 80));

    const runRes = await ctx.req('POST', '/api/terminal/run', {
      command: 'node -e "console.log(\'V3_TERMINAL_OK\')"',
      label: 'v3-smoke',
    });
    assert.equal(runRes.status, 201);
    const runId = runRes.json.run.id;
    await ctx.hub.terminalManager.wait(runId);
    await Promise.race([ssePromise, new Promise((r) => setTimeout(r, 1000))]);
    sseAbort.abort();

    const getRun = await ctx.req('GET', `/api/terminal/runs/${encodeURIComponent(runId)}`);
    assert.equal(getRun.status, 200);
    assert.equal(getRun.json.run.exitCode, 0);
    assert.match(getRun.json.run.output, /V3_TERMINAL_OK/);

    const listRuns = await ctx.req('GET', '/api/terminal/runs');
    assert.equal(listRuns.status, 200);
    assert.ok(listRuns.json.runs.some((r) => r.id === runId));

    assert.ok(sseEvents.includes('term_start'), `Expected term_start in ${sseEvents.join(',')}`);
    assert.ok(sseEvents.includes('term_exit'), `Expected term_exit in ${sseEvents.join(',')}`);

    // Stop an active run
    const longRun = await ctx.req('POST', '/api/terminal/run', {
      command: 'node -e "setTimeout(() => {}, 15000)"',
      label: 'stoppable',
    });
    assert.equal(longRun.status, 201);
    const stopRes = await ctx.req('POST', `/api/terminal/runs/${encodeURIComponent(longRun.json.run.id)}/stop`, {});
    assert.equal(stopRes.status, 200);
    assert.equal(stopRes.json.ok, true);
  } finally {
    await ctx.cleanup();
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 5. @file Search, Bounded Attachments & POST /api/messages Overrides/Attachments
// ---------------------------------------------------------------------------

test('v3.0 @file workspace search, bounded attachments & POST /api/messages overrides/attachments', async () => {
  const repoDir = makeTempDir('ahub-v3-files-');
  initTempGitRepo(repoDir);
  const ctx = await startTestHub({ rootDir: repoDir });
  try {
    // @file workspace search
    const filesRes = await ctx.req('GET', '/api/workspaces/default/files?q=app&limit=10');
    assert.equal(filesRes.status, 200);
    assert.ok(Array.isArray(filesRes.json.files));
    assert.ok(filesRes.json.files.some((f) => f.path === 'app.js'));

    // Reject blocked executable extension & traversal filename
    const badExt = await ctx.req('POST', '/api/attachments', {
      filename: 'malware.exe',
      mime: 'application/octet-stream',
      content: 'MZ',
    });
    assert.equal(badExt.status, 400);

    const badTrav = await ctx.req('POST', '/api/attachments', {
      filename: '../escape.txt',
      mime: 'text/plain',
      content: 'nope',
    });
    assert.equal(badTrav.status, 400);

    // Upload valid TypeScript attachment
    const up = await ctx.req('POST', '/api/attachments', {
      filename: 'snippet.ts',
      mime: 'text/plain',
      content: 'export const greet = (n: string) => `hi ${n}`;\n',
    });
    assert.equal(up.status, 201);
    assert.ok(up.json.id.startsWith('att_'));
    assert.equal(up.json.filename, 'snippet.ts');
    assert.match(up.json.text_preview, /greet/);

    // Download attachment safely with strict sandbox CSP
    const dl = await ctx.req('GET', `/api/attachments/${up.json.id}`);
    assert.equal(dl.status, 200);
    assert.match(dl.headers.get('content-security-policy') || '', /sandbox/);
    assert.match(dl.headers.get('content-disposition') || '', /attachment/);
    assert.match(dl.text, /export const greet/);

    // Owner POST /api/messages forwards overrides & attachments into meta
    const msgRes = await ctx.req('POST', '/api/messages', {
      channel: 'general',
      body: 'Review this snippet',
      overrides: { model: 'claude-sonnet-4-6', effort: 'high', planMode: true },
      attachments: [up.json.id],
    });
    assert.equal(msgRes.status, 201);
    const meta = msgRes.json.message.meta;
    assert.deepEqual(meta.overrides, { model: 'claude-sonnet-4-6', effort: 'high', planMode: true });
    assert.equal(meta.attachments.length, 1);
    assert.equal(meta.attachments[0].id, up.json.id);
    assert.match(meta.attachments[0].content, /greet/);

    // Non-owner bearer token cannot inject overrides
    const nonOwnerMsg = await ctx.req(
      'POST',
      '/api/messages',
      {
        channel: 'general',
        body: 'From api',
        overrides: { model: 'evil-override' },
      },
      { asOwner: false },
    );
    assert.equal(nonOwnerMsg.status, 201);
    assert.equal(nonOwnerMsg.json.message.meta.overrides, undefined);
  } finally {
    await ctx.cleanup();
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 6. Skills, USER.md / MEMORY.md Profiles & 29 MCP Tools
// ---------------------------------------------------------------------------

test('v3.0 Self-improving skills, USER.md/MEMORY.md profiles (caps + disk sync) & 29 MCP tools', async () => {
  const repoDir = makeTempDir('ahub-v3-skills-');
  const fakeHome = makeTempDir('ahub-v3-home-');
  // Seed an external ~/.hermes/skills/hermes-triage/SKILL.md to prove cross-ecosystem portability
  const hermesSkillDir = path.join(fakeHome, '.hermes', 'skills', 'hermes-triage');
  fs.mkdirSync(hermesSkillDir, { recursive: true });
  fs.writeFileSync(
    path.join(hermesSkillDir, 'SKILL.md'),
    '---\nname: hermes-triage\ndescription: Triage bugs Hermes-style\n---\n\nInspect logs and bisect.\n',
    'utf8',
  );

  const ctx = await startTestHub({ rootDir: repoDir, skillsHomeDir: fakeHome });
  try {
    // USER.md & MEMORY.md cap enforcement
    const tooBigUser = await ctx.req('PUT', '/api/memory/profiles', {
      scope: 'user',
      content: 'a'.repeat(USER_PROFILE_CHAR_CAP + 1),
    });
    assert.equal(tooBigUser.status, 400);

    const tooBigMem = await ctx.req('PUT', '/api/memory/profiles', {
      scope: 'workspace',
      content: 'b'.repeat(WORKSPACE_MEMORY_CHAR_CAP + 1),
    });
    assert.equal(tooBigMem.status, 400);

    // Save USER.md & MEMORY.md with disk sync
    const saveUser = await ctx.req('PUT', '/api/memory/profiles', {
      scope: 'user',
      content: 'Owner prefers concise diffs and strict TypeScript.',
      syncDisk: true,
    });
    assert.equal(saveUser.status, 200);
    assert.ok(fs.existsSync(path.join(ctx.dataDir, 'USER.md')));
    assert.match(fs.readFileSync(path.join(ctx.dataDir, 'USER.md'), 'utf8'), /strict TypeScript/);

    const saveMem = await ctx.req('PUT', '/api/memory/profiles', {
      scope: 'workspace',
      workspace: 'default',
      content: 'Auth uses Ed25519 tokens; run npm test before push.',
      syncDisk: true,
    });
    assert.equal(saveMem.status, 200);
    assert.ok(fs.existsSync(path.join(repoDir, '.agent-hub', 'MEMORY.md')));

    const getProfiles = await ctx.req('GET', '/api/memory/profiles?workspace=default');
    assert.equal(getProfiles.status, 200);
    assert.equal(getProfiles.json.user.limit, 1500);
    assert.equal(getProfiles.json.workspace.limit, 2500);
    assert.match(getProfiles.json.user.content, /strict TypeScript/);
    assert.match(getProfiles.json.workspace.content, /Ed25519/);

    // Skills CRUD + Hermes external scan + 1-click Save as Skill from message
    const createSkill = await ctx.req('POST', '/api/skills', {
      name: 'release-check',
      description: 'Verify manifest versions and tests',
      prompt: 'Run npm run check:repo && npm test.',
    });
    assert.equal(createSkill.status, 201);
    assert.ok(fs.existsSync(createSkill.json.file_path));

    const listSkills = await ctx.req('GET', '/api/skills?workspace=default');
    assert.equal(listSkills.status, 200);
    const ids = new Set(listSkills.json.skills.map((s) => s.id));
    assert.ok(ids.has('release-check'));
    assert.ok(ids.has('hermes-triage'), 'External ~/.hermes/skills must be discovered');

    const msg = await ctx.req('POST', '/api/messages', {
      channel: 'general',
      subject: 'Audit checklist',
      body: '1. Check auth boundaries\n2. Verify SQLite WAL mode',
    });
    const savedFromMsg = await ctx.req('POST', `/api/messages/${msg.json.message.seq}/save-skill`, {
      name: 'audit-checklist',
      description: 'Saved from chat',
    });
    assert.equal(savedFromMsg.status, 201);
    assert.equal(savedFromMsg.json.skill.id, 'audit-checklist');
    assert.ok(fs.existsSync(savedFromMsg.json.file_path));

    // MCP: verify 45 tools + progressive disclosure + hub_session_start memory/skills injection
    assert.equal(MCP_TOOLS.length, 45);
    const mcpList = await ctx.mcpRpc('tools/list');
    assert.equal(mcpList.status, 200);
    assert.equal(mcpList.json.result.tools.length, 45);
    const toolNames = new Set(mcpList.json.result.tools.map((t) => t.name));
    assert.ok(toolNames.has('hub_skill_list'));
    assert.ok(toolNames.has('hub_skill_get'));
    assert.ok(toolNames.has('hub_skill_save'));

    const mcpSave = await ctx.mcpRpc('tools/call', {
      name: 'hub_skill_save',
      arguments: {
        name: 'mcp-learned',
        description: 'Learned via MCP tool',
        prompt: 'Always check ETag headers.',
      },
    });
    assert.equal(Boolean(mcpSave.json.result.isError), false);
    assert.equal(mcpSave.json.result.structuredContent.skill.id, 'mcp-learned');

    const mcpSkillList = await ctx.mcpRpc('tools/call', {
      name: 'hub_skill_list',
      arguments: {},
    });
    const indexItems = mcpSkillList.json.result.structuredContent.skills;
    const learnedSummary = indexItems.find((s) => s.id === 'mcp-learned');
    assert.ok(learnedSummary);
    assert.equal(learnedSummary.prompt, undefined, 'hub_skill_list must return concise metadata only');

    const mcpSkillGet = await ctx.mcpRpc('tools/call', {
      name: 'hub_skill_get',
      arguments: { id: 'mcp-learned' },
    });
    assert.match(mcpSkillGet.json.result.structuredContent.prompt, /Always check ETag/);

    const sessionStart = await ctx.mcpRpc('tools/call', {
      name: 'hub_session_start',
      arguments: { agent: 'claude' },
    });
    const ss = sessionStart.json.result.structuredContent;
    assert.match(ss.user_profile, /strict TypeScript/);
    assert.match(ss.workspace_memory, /Ed25519/);
    assert.ok(Array.isArray(ss.skills_index) && ss.skills_index.some((s) => s.id === 'mcp-learned'));

    // Update & Delete skill
    const updSkill = await ctx.req('PUT', '/api/skills/release-check', {
      name: 'release-check',
      description: 'Updated description',
      prompt: 'Run npm test',
    });
    assert.equal(updSkill.status, 200);
    const delSkill = await ctx.req('DELETE', '/api/skills/release-check');
    assert.equal(delSkill.status, 200);
    assert.equal(delSkill.json.deleted, true);
  } finally {
    await ctx.cleanup();
    fs.rmSync(repoDir, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 7. Automations: Cron Validation, No-Agent Script Routine, Webhook & Hooks
// ---------------------------------------------------------------------------

test('v3.0 Automations: cron validation, No-Agent zero-LLM script routine, webhook & on_proposal hook', async () => {
  const ctx = await startTestHub();
  try {
    // Invalid cron expression rejected
    const badCron = await ctx.req('POST', '/api/automations', {
      name: 'bad-cron',
      trigger_type: 'cron',
      cron_expr: 'not a cron',
      action_type: 'command',
      command: 'echo hi',
    });
    assert.equal(badCron.status, 400);

    // No-Agent zero-LLM script routine posts stdout verbatim to #general
    const scriptAuto = await ctx.req('POST', '/api/automations', {
      name: 'nightly-disk-check',
      trigger_type: 'manual',
      action_type: 'command',
      channel: 'general',
      command: 'node -e "console.log(\'NO_AGENT_ROUTINE_STDOUT_42\')"',
    });
    assert.equal(scriptAuto.status, 201);
    const autoId = scriptAuto.json.automation.id;

    const runNow = await ctx.req('POST', `/api/automations/${autoId}/run`, {});
    assert.equal(runNow.status, 200);
    assert.equal(runNow.json.ok, true);
    assert.match(runNow.json.run.output, /NO_AGENT_ROUTINE_STDOUT_42/);

    // Verify stdout was posted verbatim to #general with meta.no_agent === true
    const msgs = await ctx.req('GET', '/api/messages?channel=general');
    const routineMsg = msgs.json.messages.find((m) => m.meta?.no_agent === true && m.body.includes('NO_AGENT_ROUTINE_STDOUT_42'));
    assert.ok(routineMsg, 'No-Agent script routine must post stdout verbatim into the channel');
    assert.equal(routineMsg.sender, 'system');

    // Webhook trigger
    const whAuto = await ctx.req('POST', '/api/automations', {
      name: 'ci-webhook',
      trigger_type: 'webhook',
      action_type: 'command',
      channel: 'general',
      command: 'node -e "console.log(\'WEBHOOK_TRIGGERED_OK\')"',
    });
    assert.equal(whAuto.status, 201);
    const whFire = await ctx.req('POST', `/api/automations/webhook/${whAuto.json.automation.id}`, { ref: 'main' });
    assert.equal(whFire.status, 200);
    assert.equal(whFire.json.ok, true);

    // Hook trigger on_proposal
    const hookAuto = await ctx.req('POST', '/api/automations', {
      name: 'proposal-hook',
      trigger_type: 'hook',
      hook_event: 'on_proposal',
      action_type: 'command',
      channel: 'general',
      command: 'node -e "console.log(\'HOOK_PROPOSAL_FIRED\')"',
    });
    assert.equal(hookAuto.status, 201);
    await ctx.req('POST', '/api/messages', {
      channel: 'general',
      kind: 'proposal',
      subject: 'Ship v3.0',
      body: 'Ready for approval',
    });

    // Wait briefly for async hook command to finish
    let hookRunFound = null;
    for (let i = 0; i < 30; i++) {
      const runs = await ctx.req('GET', `/api/automations/runs?automation_id=${hookAuto.json.automation.id}`);
      if (runs.json.runs.length > 0) {
        hookRunFound = runs.json.runs[0];
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(hookRunFound, 'on_proposal hook automation must record a run');
    assert.equal(hookRunFound.status, 'succeeded');

    // PATCH + DELETE automation
    const patched = await ctx.req('PATCH', `/api/automations/${autoId}`, { enabled: false });
    assert.equal(patched.status, 200);
    assert.equal(patched.json.automation.enabled, false);

    const deleted = await ctx.req('DELETE', `/api/automations/${autoId}`);
    assert.equal(deleted.status, 200);
    assert.equal(deleted.json.deleted, true);
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 8. 35th MCP Client: Hermes (~/.hermes/config.yaml)
// ---------------------------------------------------------------------------

test('v3.0 Hermes client setup: 35th app, zero-dep YAML upsert/idempotency/uninstall & sibling preservation', () => {
  assert.equal(SUPPORTED_SETUP_CLIENTS.length, 36);
  assert.ok(SUPPORTED_SETUP_CLIENTS.includes('hermes'));
  assert.ok(SUPPORTED_SETUP_CLIENTS.includes('chatgpt'));
  assert.match(getClientRestartHint('hermes'), /hermes/i);

  const fakeHome = makeTempDir('ahub-v3-hermes-');
  try {
    const hermesCfgPath = path.join(fakeHome, '.hermes', 'config.yaml');
    fs.mkdirSync(path.dirname(hermesCfgPath), { recursive: true });
    fs.writeFileSync(
      hermesCfgPath,
      [
        'model:',
        '  default: anthropic/claude-sonnet-4-6',
        'mcp_servers:',
        '  filesystem:',
        '    command: "npx"',
        '    args:',
        '      - "-y"',
        '      - "@modelcontextprotocol/server-filesystem"',
        '    enabled: true',
        '',
      ].join('\n'),
      'utf8',
    );

    const first = setupClients({
      clients: ['hermes'],
      homeDir: fakeHome,
      cwd: fakeHome,
      platform: 'linux',
      detectCli: false,
      dryRun: false,
    });
    assert.equal(first.ok, true);
    assert.equal(first.results.length, 1);
    assert.equal(first.results[0].status, 'updated');
    assert.equal(isClientConfigured(hermesCfgPath, 'yaml-hermes'), true);

    const yamlAfter = fs.readFileSync(hermesCfgPath, 'utf8');
    assert.match(yamlAfter, /default: anthropic\/claude-sonnet-4-6/);
    assert.match(yamlAfter, /filesystem:/);
    assert.match(yamlAfter, /agent_hub:/);
    assert.match(yamlAfter, /timeout: 300/);
    assert.match(yamlAfter, /connect_timeout: 60/);

    // Second run is idempotent
    const second = setupClients({
      clients: ['hermes'],
      homeDir: fakeHome,
      cwd: fakeHome,
      platform: 'linux',
      detectCli: false,
      dryRun: false,
    });
    assert.equal(second.results[0].status, 'unchanged');

    // Uninstall removes agent_hub while keeping filesystem sibling
    const uninst = setupClients({
      clients: ['hermes'],
      homeDir: fakeHome,
      cwd: fakeHome,
      platform: 'linux',
      detectCli: false,
      dryRun: false,
      uninstall: true,
    });
    assert.equal(uninst.results[0].status, 'removed');
    assert.equal(isClientConfigured(hermesCfgPath, 'yaml-hermes'), false);
    const yamlRemoved = fs.readFileSync(hermesCfgPath, 'utf8');
    assert.match(yamlRemoved, /filesystem:/);
    assert.doesNotMatch(yamlRemoved, /agent_hub:/);
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 9. Telegram Bridge (Opt-In, Allowlist, Token Security) & Bridge SSRF/Redaction
// ---------------------------------------------------------------------------

test('v3.0 Telegram bridge opt-in allowlist + secret safety & AgentBusBridge SSRF/redaction', async () => {
  const sentCalls = [];
  const mockTelegramFetch = async (url, init = {}) => {
    const u = String(url);
    const body = init.body ? JSON.parse(init.body) : {};
    sentCalls.push({ url: u, body });
    if (u.endsWith('/getMe')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, result: { username: 'hub_test_bot', first_name: 'HubBot' } }),
      };
    }
    if (u.endsWith('/sendMessage')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, result: { message_id: 77 } }),
      };
    }
    if (u.includes('/getUpdates')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, result: [] }),
      };
    }
    return { ok: false, status: 404, json: async () => ({ ok: false, description: 'not found' }) };
  };

  const ctx = await startTestHub({ telegramFetchImpl: mockTelegramFetch });
  try {
    // Strictly OFF by default
    const initStatus = await ctx.req('GET', '/api/bridges/telegram');
    assert.equal(initStatus.status, 200);
    assert.equal(initStatus.json.enabled, false);
    assert.equal(initStatus.json.has_token, false);

    // Cannot enable without token
    const noTok = await ctx.req('PUT', '/api/bridges/telegram', { enabled: true });
    assert.equal(noTok.status, 400);

    // Save bot token + allowlist (keep enabled: false so polling doesn't spin in test, then test direct methods)
    const secretBotToken = '9999999:AAFakeTelegramTokenSecret123456';
    const saveCfg = await ctx.req('PUT', '/api/bridges/telegram', {
      enabled: false,
      token: secretBotToken,
      allowed_chat_ids: ['12345'],
      default_channel: 'general',
      outbound_enabled: true,
    });
    assert.equal(saveCfg.status, 200);
    assert.equal(saveCfg.json.has_token, true);
    assert.doesNotMatch(saveCfg.text, /AAFakeTelegramTokenSecret123456/, 'Bot token must never appear in API responses');

    // Test connection endpoint
    const testRes = await ctx.req('POST', '/api/bridges/telegram/test', { chat_id: '12345' });
    assert.equal(testRes.status, 200);
    assert.equal(testRes.json.ok, true);
    assert.equal(testRes.json.bot?.username, 'hub_test_bot');
    assert.equal(testRes.json.sent, true);

    // Inbound update processing enforces allowed_chat_ids strictly
    const processed = await ctx.hub.telegramBridge.processUpdates([
      {
        update_id: 101,
        message: {
          message_id: 1,
          chat: { id: 99999 },
          from: { username: 'stranger' },
          text: 'Unauthorized injection attempt',
        },
      },
      {
        update_id: 102,
        message: {
          message_id: 2,
          chat: { id: 12345 },
          from: { username: 'owner_tg' },
          text: 'Hello from allowed Telegram chat',
        },
      },
    ]);
    assert.equal(processed.processed, 1);
    assert.equal(processed.ignored, 1);

    const msgs = await ctx.req('GET', '/api/messages?channel=general');
    assert.ok(msgs.json.messages.some((m) => m.body === 'Hello from allowed Telegram chat' && m.meta?.source === 'telegram'));
    assert.ok(!msgs.json.messages.some((m) => m.body.includes('Unauthorized injection')));

    // Bridge dispatchWebhook blocks SSRF metadata/private targets & redacts secrets with redirect: 'error'
    let webhookFetchCalled = false;
    const blockedBridge = new AgentBusBridge(ctx.hub.db, () => {}, {
      enabled: false,
      webhook: { url: 'http://169.254.169.254/latest/meta-data', events: ['mention'] },
      fetchImpl: async () => {
        webhookFetchCalled = true;
        return { ok: true };
      },
    });
    blockedBridge.dispatchWebhook('mention', { seq: 1, channel: 'general', sender: 'a', body: 'hi' });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(webhookFetchCalled, false);

    let capturedReq = null;
    const redactingBridge = new AgentBusBridge(ctx.hub.db, () => {}, {
      enabled: false,
      webhook: { url: 'https://hooks.example.com/agent-hub', events: ['mention'] },
      fetchImpl: async (u, init) => {
        capturedReq = { url: u, init };
        return { ok: true };
      },
    });
    redactingBridge.dispatchWebhook('mention', {
      seq: 2,
      channel: 'general',
      sender: 'a',
      body: 'leaked key sk-ant-api03-abcdefghijklmnopqrstuvwxyz1234',
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(capturedReq, 'Allowed webhook URL must dispatch');
    assert.equal(capturedReq.init.redirect, 'error');
    assert.doesNotMatch(capturedReq.init.body, /abcdefghijklmnopqrstuvwxyz1234/);
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 10. Security, Perf & A2A Hardening (ETag/304, SSE truncation, Login 429, ?token=, Async Secrets, A2A Stream/Cancel)
// ---------------------------------------------------------------------------

test('v3.0 Hardening: ETag/304 static assets, SSE replay truncation, login 429, ?token= restriction, async secrets & A2A stream/cancel', async () => {
  let asyncSecretLookups = 0;
  const memVault = new Map();
  const mockKeychain = {
    storeName: 'mock-async-vault',
    get: (k) => memVault.get(k) ?? null,
    set: (k, v) => {
      memVault.set(k, v);
      return true;
    },
    delete: (k) => memVault.delete(k),
    getAsync: async (k) => {
      asyncSecretLookups += 1;
      return memVault.get(k) ?? null;
    },
    setAsync: async (k, v) => {
      memVault.set(k, v);
      return true;
    },
    deleteAsync: async (k) => memVault.delete(k),
  };

  const ctx = await startTestHub({ secretKeychain: mockKeychain });
  try {
    // Static asset ETag + 304 Not Modified
    const asset1 = await fetch(`${ctx.url}/assets/app.js`);
    assert.equal(asset1.status, 200);
    const etag = asset1.headers.get('etag');
    assert.ok(etag && (etag.startsWith('"') || etag.startsWith('W/"')), `Expected valid ETag, got ${etag}`);
    const asset2 = await fetch(`${ctx.url}/assets/app.js`, { headers: { 'If-None-Match': etag } });
    assert.equal(asset2.status, 304);
    assert.equal(await asset2.text(), '');

    // ?token= restricted to GET / bootstrap only (preserves desktop=1 while stripping token); rejected on /api/*
    const bootRes = await fetch(`${ctx.url}/?desktop=1&token=${ctx.token}`, { redirect: 'manual' });
    assert.equal(bootRes.status, 302);
    assert.equal(bootRes.headers.get('location'), '/?desktop=1');
    assert.match(bootRes.headers.get('set-cookie') || '', /ahub_session[_a-f0-9]*=/);

    const apiQueryGet = await fetch(`${ctx.url}/api/messages?token=${ctx.token}`);
    assert.equal(apiQueryGet.status, 401);
    const apiQueryPost = await fetch(`${ctx.url}/api/messages?token=${ctx.token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'general', body: 'should fail' }),
    });
    assert.equal(apiQueryPost.status, 401);

    // Async GET /api/secrets uses getAsync
    await ctx.req('POST', '/api/secrets', { name: 'ASYNC_KEY', value: 'super_secret_123', description: 'test' });
    const prevLookups = asyncSecretLookups;
    const listSec = await ctx.req('GET', '/api/secrets');
    assert.equal(listSec.status, 200);
    assert.ok(asyncSecretLookups > prevLookups, 'GET /api/secrets must use async keychain lookup');
    assert.equal(listSec.json.secrets[0].has_value, true);

    // Login rate limiting on non-loopback X-Forwarded-For (10/min -> 11th returns 429)
    for (let i = 0; i < 10; i++) {
      const r = await fetch(`${ctx.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.42' },
        body: JSON.stringify({ token: 'wrong-token' }),
      });
      assert.equal(r.status, 401);
    }
    const r11 = await fetch(`${ctx.url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.42' },
      body: JSON.stringify({ token: 'wrong-token' }),
    });
    assert.equal(r11.status, 429);
    assert.ok(Number(r11.headers.get('retry-after')) >= 1);

    // A2A v1.0 streaming capability + message/stream SSE + tasks/cancel
    assert.equal(buildAgentCard({}, ctx.url).capabilities.streaming, true);
    const card = await (await fetch(`${ctx.url}/.well-known/agent-card.json`)).json();
    assert.equal(card.capabilities.streaming, true);

    const streamRes = await fetch(`${ctx.url}/a2a/v1?agent=claude`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ctx.token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'stream-1',
        method: 'message/stream',
        params: {
          message: { role: 'user', parts: [{ kind: 'text', text: 'Streaming task ping' }] },
          metadata: { channel: 'general', follow_ms: 0 },
        },
      }),
    });
    assert.equal(streamRes.status, 200);
    assert.match(streamRes.headers.get('content-type') || '', /text\/event-stream/);
    const streamBody = await streamRes.text();
    assert.match(streamBody, /TASK_STATE_WORKING/);
    assert.match(streamBody, /TASK_STATE_COMPLETED/);
    assert.match(streamBody, /"final":true/);

    // A2A tasks/cancel on a pending proposal
    const prop = await ctx.req('POST', '/api/messages', {
      channel: 'general',
      kind: 'proposal',
      subject: 'Cancelable proposal',
      body: 'Approve me or cancel me',
    });
    const cancelRes = await ctx.req(
      'POST',
      '/a2a/v1?agent=claude',
      {
        jsonrpc: '2.0',
        id: 'cancel-1',
        method: 'tasks/cancel',
        params: { id: String(prop.json.message.seq), reason: 'Superseded' },
      },
      { asOwner: false },
    );
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.json.result.status.state, 'TASK_STATE_CANCELED');

    // SSE replay truncation marker when >200 messages missed
    for (let i = 0; i < 205; i++) {
      ctx.hub.db.postMessage({ channel: 'general', sender: 'bot', body: `bulk-${i}` });
    }
    const ac = new AbortController();
    const sseRes = await fetch(`${ctx.url}/events?since_seq=0`, {
      headers: { Cookie: ctx.cookie },
      signal: ac.signal,
    });
    const reader = sseRes.body.getReader();
    const dec = new TextDecoder();
    let sseText = '';
    while (!sseText.includes('event: replay_truncated')) {
      const { value, done } = await reader.read();
      if (done) break;
      sseText += dec.decode(value, { stream: true });
    }
    ac.abort();
    assert.match(sseText, /"truncated":true/);
    assert.match(sseText, /event: replay_truncated/);
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 11. CLI v3.0 Subprocess Checks (--version zero stderr, setup hermes, doctor, worktree)
// ---------------------------------------------------------------------------

test('v3.0 CLI: --version zero stderr, setup hermes, mcp-config hermes, doctor & worktree subcommands', () => {
  // Zero-stderr --version check (no --no-warnings flag!)
  const ver = spawnSync(process.execPath, [CLI_PATH, '--version'], { encoding: 'utf8' });
  assert.equal(ver.status, 0);
  assert.equal(ver.stdout.trim(), `agent-hub v${VERSION}`);
  assert.equal(ver.stderr, '', `Expected empty stderr from node cli.mjs --version, got: ${ver.stderr}`);

  // setup --client hermes --dry-run prints restart hint
  const fakeHome = makeTempDir('ahub-v3-cli-home-');
  const tmpRepo = makeTempDir('ahub-v3-cli-repo-');
  try {
    initTempGitRepo(tmpRepo);

    const setupDry = spawnSync(process.execPath, ['--no-warnings', CLI_PATH, 'setup', '--client', 'hermes', '--dry-run'], {
      cwd: tmpRepo,
      env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome },
      encoding: 'utf8',
    });
    assert.equal(setupDry.status, 0, setupDry.stderr);
    assert.match(setupDry.stdout, /Hermes Agent/i);
    assert.match(setupDry.stdout, /next:\s+Restart Hermes/i);

    const mcpCfg = spawnSync(process.execPath, ['--no-warnings', CLI_PATH, 'mcp-config', '--client', 'hermes'], {
      cwd: tmpRepo,
      encoding: 'utf8',
    });
    assert.equal(mcpCfg.status, 0, mcpCfg.stderr);
    assert.match(mcpCfg.stdout, /hermes mcp add/);
    assert.match(mcpCfg.stdout, /mcp_servers:/);

    const doc = spawnSync(process.execPath, ['--no-warnings', CLI_PATH, 'doctor'], {
      cwd: tmpRepo,
      env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome },
      encoding: 'utf8',
    });
    assert.equal(doc.status, 0, doc.stderr);
    assert.match(doc.stdout, /Git CLI:/);
    assert.match(doc.stdout, /GitHub CLI \(gh\):/);
    assert.match(doc.stdout, /Connected MCP clients \(36 supported\)/);

    // worktree create -> list -> diff -> remove -> prune
    const wtCreate = spawnSync(
      process.execPath,
      ['--no-warnings', CLI_PATH, 'worktree', 'create', 'cli-smoke', '--dir', tmpRepo, '--agent', 'codex', '--json'],
      { encoding: 'utf8' },
    );
    assert.equal(wtCreate.status, 0, wtCreate.stderr);
    const createdObj = JSON.parse(wtCreate.stdout);
    assert.equal(createdObj.ok, true);
    const wtId = createdObj.worktree.id;

    const wtList = spawnSync(
      process.execPath,
      ['--no-warnings', CLI_PATH, 'worktree', 'list', '--dir', tmpRepo, '--json'],
      { encoding: 'utf8' },
    );
    assert.equal(wtList.status, 0, wtList.stderr);
    const listedObj = JSON.parse(wtList.stdout);
    assert.ok(listedObj.worktrees.some((w) => w.id === wtId));

    const wtRemove = spawnSync(
      process.execPath,
      ['--no-warnings', CLI_PATH, 'worktree', 'remove', wtId, '--dir', tmpRepo, '--json'],
      { encoding: 'utf8' },
    );
    assert.equal(wtRemove.status, 0, wtRemove.stderr);
    assert.equal(JSON.parse(wtRemove.stdout).ok, true);

    const wtPrune = spawnSync(
      process.execPath,
      ['--no-warnings', CLI_PATH, 'worktree', 'prune', '--dir', tmpRepo, '--json'],
      { encoding: 'utf8' },
    );
    assert.equal(wtPrune.status, 0, wtPrune.stderr);
    assert.equal(JSON.parse(wtPrune.stdout).ok, true);
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 12. Bundled Desktop Runtime: Separate Read-Only Runtime + AGENT_HUB_DATA_DIR
// ---------------------------------------------------------------------------

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function listTreeRelative(dir, base = dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    const rel = path.relative(base, full).replace(/\\/g, '/');
    out.push(ent.isDirectory() ? `${rel}/` : rel);
    if (ent.isDirectory()) out.push(...listTreeRelative(full, base));
  }
  return out.sort();
}

test('v3.0.1 Bundled Desktop runtime: AGENT_HUB_DATA_DIR auto-creates data/token/sqlite, survives closed stdin, returns HMAC proof, zero runtime writes', async () => {
  const sandbox = makeTempDir('ahub-v301-bundled-');
  const runtimeDir = path.join(sandbox, 'resources', 'runtime');
  const dataDir = path.join(sandbox, 'appdata', 'room', 'data'); // intentionally does not exist yet
  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.cpSync(path.join(ROOT_DIR, 'src'), path.join(runtimeDir, 'src'), { recursive: true });
  fs.copyFileSync(path.join(ROOT_DIR, 'package.json'), path.join(runtimeDir, 'package.json'));
  fs.copyFileSync(path.join(ROOT_DIR, 'mcp-stdio.mjs'), path.join(runtimeDir, 'mcp-stdio.mjs'));

  const runtimeSnapshotBefore = listTreeRelative(runtimeDir);
  const port = await getFreePort();
  const childEnv = { ...process.env };
  delete childEnv.AGENT_HUB_TOKEN;
  delete childEnv.AGENT_HUB_CONFIG;
  delete childEnv.AGENT_HUB_URL;
  childEnv.AGENT_HUB_DATA_DIR = dataDir;
  childEnv.AGENT_HUB_HOST = '127.0.0.1';
  childEnv.AGENT_HUB_PORT = String(port);
  childEnv.AGENT_HUB_RUNNERS = '0';

  const bundledServerPath = path.join(runtimeDir, 'src', 'server.mjs');
  // Exercise Windows case-insensitive main-module detection by lowercasing drive letter when on win32
  const invokedServerPath =
    process.platform === 'win32'
      ? bundledServerPath.replace(/^([A-Z]):/, (_, d) => `${d.toLowerCase()}:`)
      : bundledServerPath;

  const child = spawn(process.execPath, ['--no-warnings', invokedServerPath], {
    cwd: runtimeDir,
    env: childEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });
  // Immediately close stdin to prove server.mjs never exits on EOF / /dev/null
  child.stdin.end();

  try {
    const baseUrl = `http://127.0.0.1:${port}`;
    const nonce = crypto.randomBytes(16).toString('hex');
    let health = null;
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`Bundled server exited early with code ${child.exitCode}: ${stderr}`);
      }
      try {
        const res = await fetch(`${baseUrl}/health?nonce=${nonce}`);
        if (res.status === 200) {
          health = await res.json();
          break;
        }
      } catch {
        /* still starting */
      }
      await new Promise((r) => setTimeout(r, 100));
    }

    assert.ok(health, `Bundled server failed to answer /health within 10s (stderr=${stderr})`);
    assert.equal(health.ok, true);
    assert.equal(health.version, VERSION);
    assert.equal(health.pid, child.pid);

    // Verify AGENT_HUB_DATA_DIR was auto-created with secret.token, hub.sqlite, and hub.pid
    const tokenPath = path.join(dataDir, 'secret.token');
    const dbPath = path.join(dataDir, 'hub.sqlite');
    const pidPath = path.join(dataDir, 'hub.pid');
    assert.ok(fs.existsSync(tokenPath), 'secret.token must be auto-generated in AGENT_HUB_DATA_DIR');
    assert.ok(fs.existsSync(dbPath), 'hub.sqlite must be created in AGENT_HUB_DATA_DIR');
    assert.ok(fs.existsSync(pidPath), 'hub.pid must be written in AGENT_HUB_DATA_DIR');

    const token = fs.readFileSync(tokenPath, 'utf8').trim();
    assert.ok(token.length >= 16, 'auto-generated secret.token must be non-empty');
    const expectedProof = crypto.createHmac('sha256', token).update(nonce).digest('hex');
    assert.equal(health.proof, expectedProof, '/health?nonce= proof must match HMAC-SHA256(secret.token, nonce)');

    // Validate auto-generated token strictly against allowed token alphabet before authenticating over loopback
    const SAFE_TOKEN_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._~+/=-';
    let safeToken = '';
    for (let i = 0; i < token.length; i++) {
      const idx = SAFE_TOKEN_CHARS.indexOf(token[i]);
      assert.notEqual(idx, -1, 'auto-generated secret.token must contain only safe token characters');
      safeToken += SAFE_TOKEN_CHARS[idx];
    }

    // Authenticate and exercise write endpoints (attachments, USER.md, MEMORY.md, skills, backups)
    const loginRes = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: safeToken }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];

    const attRes = await fetch(`${baseUrl}/api/attachments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ filename: 'hello.txt', mime: 'text/plain', content: 'bundled ok' }),
    });
    assert.equal(attRes.status, 201);

    const userMdRes = await fetch(`${baseUrl}/api/memory/profiles`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ scope: 'user', content: 'Bundled user profile', syncDisk: true }),
    });
    assert.equal(userMdRes.status, 200);
    assert.ok(fs.existsSync(path.join(dataDir, 'USER.md')));

    const memMdRes = await fetch(`${baseUrl}/api/memory/profiles`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ scope: 'workspace', content: 'Bundled workspace notes', syncDisk: true }),
    });
    assert.equal(memMdRes.status, 200);
    assert.ok(fs.existsSync(path.join(dataDir, '.agent-hub', 'MEMORY.md')));

    const skillRes = await fetch(`${baseUrl}/api/skills`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        name: 'bundled-skill',
        description: 'Stored strictly in data dir',
        prompt: 'Check status cleanly.',
      }),
    });
    assert.equal(skillRes.status, 201);
    const skillJson = await skillRes.json();
    assert.ok(
      path.resolve(skillJson.file_path).toLowerCase().startsWith(path.resolve(dataDir).toLowerCase()),
      `Expected skill file under AGENT_HUB_DATA_DIR, got ${skillJson.file_path}`,
    );

    const backupRes = await fetch(`${baseUrl}/api/backups`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    assert.equal(backupRes.status, 201);
    assert.ok(fs.existsSync(path.join(dataDir, 'backups')));

    // Confirm server stayed alive after closed stdin with zero stderr, and ZERO writes touched runtimeDir
    assert.equal(child.exitCode, null, 'server.mjs must remain alive with closed stdin');
    assert.equal(stderr, '', `Expected empty stderr, got: ${stderr}`);
    const runtimeSnapshotAfter = listTreeRelative(runtimeDir);
    assert.deepEqual(
      runtimeSnapshotAfter,
      runtimeSnapshotBefore,
      'Bundled runtime directory must remain completely untouched (zero writes)',
    );
  } finally {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const t = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            /* ignore */
          }
          resolve();
        }, 3000);
        child.once('exit', () => {
          clearTimeout(t);
          resolve();
        });
      });
    }
    rmSafe(sandbox);
  }
});

// ---------------------------------------------------------------------------
// 13. v3.3.0 1-Click Claim Renewal (POST /api/claims/:id/renew & db.renewClaim)
// ---------------------------------------------------------------------------

test('v3.3.0 POST /api/claims/:id/renew extends expires_at, broadcasts claims_updated, enforces scoped-agent 403, and 404s unknown/released claims', async () => {
  const ctx = await startTestHub();
  const sseAbort = new AbortController();
  const sseEvents = [];
  try {
    // Open owner SSE stream to observe claims_updated broadcast on renew
    const sseReady = new Promise((resolve) => {
      (async () => {
        const res = await fetch(`${ctx.url}/events`, {
          headers: { Cookie: ctx.cookie },
          signal: sseAbort.signal,
        });
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n\n')) !== -1) {
            const frame = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            const evMatch = /^event:\s*(.+)$/m.exec(frame);
            const dataMatch = /^data:\s*(.+)$/m.exec(frame);
            const evName = evMatch ? evMatch[1].trim() : '';
            if (evName === 'ready') resolve();
            if (evName && dataMatch) {
              try {
                sseEvents.push({ event: evName, data: JSON.parse(dataMatch[1]) });
              } catch {
                sseEvents.push({ event: evName, data: dataMatch[1] });
              }
            }
          }
        }
      })().catch(() => resolve());
    });
    await sseReady;

    // Create active file-lease claim owned by @codex with short 10m TTL
    const created = await ctx.req('POST', '/api/claims', {
      scope_key: 'lease:auth-renew',
      target: 'Auth tokens',
      owner: 'codex',
      paths: ['src/auth/**'],
      ttl_minutes: 10,
    });
    assert.equal(created.status, 200);
    assert.equal(created.json.ok, true);
    const claimId = created.json.claim.id;
    const initialExpMs = Date.parse(created.json.claim.expires_at);
    assert.ok(Number.isFinite(initialExpMs));

    // Mint scoped participant tokens for @codex (owner of claim) and @claude (different agent)
    const tokCodexRes = await ctx.req('POST', '/api/tokens', { agent_id: 'codex', label: 'codex-renew' });
    const tokClaudeRes = await ctx.req('POST', '/api/tokens', { agent_id: 'claude', label: 'claude-renew' });
    assert.equal(tokCodexRes.status, 201);
    assert.equal(tokClaudeRes.status, 201);
    const codexToken = tokCodexRes.json.token;
    const claudeToken = tokClaudeRes.json.token;

    // 1. Different scoped agent (@claude) renewing @codex's claim -> 403 Forbidden
    const deniedOther = await ctx.req(
      'POST',
      `/api/claims/${claimId}/renew`,
      { ttl_minutes: 120 },
      { asOwner: false, headers: { Authorization: `Bearer ${claudeToken}` } },
    );
    assert.equal(deniedOther.status, 403);

    // 2. Matching scoped claim owner (@codex) renewing with ttl_minutes: 120 -> 200 OK
    const beforeOwnRenew = Date.now();
    const ownRenew = await ctx.req(
      'POST',
      `/api/claims/${claimId}/renew`,
      { ttl_minutes: 120 },
      { asOwner: false, headers: { Authorization: `Bearer ${codexToken}` } },
    );
    assert.equal(ownRenew.status, 200);
    assert.equal(ownRenew.json.ok, true);
    assert.equal(ownRenew.json.claim.id, claimId);
    const ownExpMs = Date.parse(ownRenew.json.claim.expires_at);
    assert.ok(ownExpMs > initialExpMs, 'renewed expires_at must extend past initial 10m expiry');
    const ownDeltaMin = (ownExpMs - beforeOwnRenew) / 60000;
    assert.ok(ownDeltaMin >= 119 && ownDeltaMin <= 121, `Expected ~120m TTL, got ${ownDeltaMin.toFixed(2)}m`);

    // 3. Owner cookie renewing with empty body defaults to 60m and broadcasts claims_updated
    const beforeDefaultRenew = Date.now();
    const ownerRenew = await ctx.req('POST', `/api/claims/${claimId}/renew`, {});
    assert.equal(ownerRenew.status, 200);
    assert.equal(ownerRenew.json.ok, true);
    const defDeltaMin = (Date.parse(ownerRenew.json.claim.expires_at) - beforeDefaultRenew) / 60000;
    assert.ok(defDeltaMin >= 59 && defDeltaMin <= 61, `Expected default ~60m TTL, got ${defDeltaMin.toFixed(2)}m`);

    // Wait briefly for SSE claims_updated event
    for (let i = 0; i < 20 && !sseEvents.some((e) => e.event === 'claims_updated' && e.data?.claim?.id === claimId); i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(
      sseEvents.some((e) => e.event === 'claims_updated' && e.data?.claim?.id === claimId),
      'POST /api/claims/:id/renew must broadcast claims_updated',
    );

    // 4. Renew by scope_key with ttl_minutes: 0 clears expiry (expires_at: null)
    const noExpRenew = await ctx.req('POST', `/api/claims/${encodeURIComponent('lease:auth-renew')}/renew`, {
      ttl_minutes: 0,
    });
    assert.equal(noExpRenew.status, 200);
    assert.equal(noExpRenew.json.ok, true);
    assert.equal(noExpRenew.json.claim.expires_at, null);

    // 5. DB-level clamping: >10080 clamps to 10080, <1 (non-zero) clamps to 1
    const tClamp = Date.now();
    const clampedMax = ctx.hub.db.renewClaim(claimId, { ttl_minutes: 99999 });
    const maxDeltaMin = (Date.parse(clampedMax.expires_at) - tClamp) / 60000;
    assert.ok(maxDeltaMin >= 10079 && maxDeltaMin <= 10081, `Expected clamped 10080m, got ${maxDeltaMin.toFixed(2)}m`);
    const tClampMin = Date.now();
    const clampedMin = ctx.hub.db.renewClaim(claimId, { ttl_minutes: -10 });
    const minDeltaMin = (Date.parse(clampedMin.expires_at) - tClampMin) / 60000;
    assert.ok(minDeltaMin >= 0.8 && minDeltaMin <= 2, `Expected clamped 1m, got ${minDeltaMin.toFixed(2)}m`);

    // 6. Unknown claim returns 404
    const missingId = await ctx.req('POST', '/api/claims/999999/renew', { ttl_minutes: 60 });
    assert.equal(missingId.status, 404);
    const missingKey = await ctx.req('POST', '/api/claims/does-not-exist/renew', { ttl_minutes: 60 });
    assert.equal(missingKey.status, 404);

    // 7. Released/inactive claim returns 404
    const rel = await ctx.req('POST', '/api/claims/release', { scope_key: 'lease:auth-renew', status: 'released' });
    assert.equal(rel.status, 200);
    const renewReleased = await ctx.req('POST', `/api/claims/${claimId}/renew`, { ttl_minutes: 60 });
    assert.equal(renewReleased.status, 404);
    assert.equal(ctx.hub.db.renewClaim(claimId, { ttl_minutes: 60 }), null);
  } finally {
    sseAbort.abort();
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 14. v3.4.0 Route Smoke Checks (relay-mode, relays, needs-you, git issues/prs)
// ---------------------------------------------------------------------------

test('v3.4.0 Route smoke: channel relay-mode, relays list, needs-you empty inbox, and GitHub issues/prs graceful fallback', async () => {
  const ctx = await startTestHub({ seed: true });
  try {
    // Owner-only guards on new v3.4 routes
    assert.equal((await ctx.req('PATCH', '/api/channels/general/relay-mode', { relay_mode: 'review' }, { asOwner: false })).status, 403);
    assert.equal((await ctx.req('GET', '/api/relays', undefined, { asOwner: false })).status, 403);
    assert.equal((await ctx.req('GET', '/api/needs-you', undefined, { asOwner: false })).status, 403);
    assert.equal((await ctx.req('GET', '/api/git/issues', undefined, { asOwner: false })).status, 403);
    assert.equal((await ctx.req('GET', '/api/git/prs', undefined, { asOwner: false })).status, 403);

    // Relay mode toggle roundtrip
    const setReview = await ctx.req('PATCH', '/api/channels/general/relay-mode', { relay_mode: 'review' });
    assert.equal(setReview.status, 200);
    assert.equal(setReview.json.ok, true);
    assert.equal(setReview.json.relay_mode, 'review');

    const setAuto = await ctx.req('PATCH', '/api/channels/general/relay-mode', { relay_mode: 'auto' });
    assert.equal(setAuto.status, 200);
    assert.equal(setAuto.json.relay_mode, 'auto');

    // Relays & Needs You empty state
    const relays = await ctx.req('GET', '/api/relays?status=pending');
    assert.equal(relays.status, 200);
    assert.equal(relays.json.ok, true);
    assert.deepEqual(relays.json.relays, []);

    const needsYou = await ctx.req('GET', '/api/needs-you');
    assert.equal(needsYou.status, 200);
    assert.equal(needsYou.json.ok, true);
    assert.equal(needsYou.json.total_count, 0);
    assert.deepEqual(needsYou.json.pending_relays, []);
    assert.deepEqual(needsYou.json.pending_approvals, []);
    assert.deepEqual(needsYou.json.paused_agents, []);
    assert.deepEqual(needsYou.json.expiring_leases, []);
    assert.deepEqual(needsYou.json.ready_blind_rounds, []);
    assert.deepEqual(needsYou.json.unmerged_worktrees, []);

    // Non-git root degrades gracefully on /api/git/issues and /api/git/prs
    const issues = await ctx.req('GET', '/api/git/issues');
    assert.equal(issues.status, 200);
    assert.equal(issues.json.ok, true);
    assert.equal(issues.json.available, false);
    assert.deepEqual(issues.json.issues, []);

    const prs = await ctx.req('GET', '/api/git/prs');
    assert.equal(prs.status, 200);
    assert.equal(prs.json.ok, true);
    assert.equal(prs.json.available, false);
    assert.deepEqual(prs.json.prs, []);
  } finally {
    await ctx.cleanup();
  }
});
