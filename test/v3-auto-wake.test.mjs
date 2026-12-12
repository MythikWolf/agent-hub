/**
 * Agent Hub v3.0.1 — Always-Reachable @mention Auto-Wake & Live Push Engine Test Suite
 *
 * Covers:
 *  1. 8-CLI alias & metadata mapping + GET /api/agents/reachability contract
 *  2. P1 cancellation (active hub_wait, configured managed runner, claim during grace window)
 *  3. P2 live push channel SSE tracking (?push_agent=) + grace fallback/cancellation
 *  4. P4 universal Auto-Wake after grace_ms, approvalMode:'auto_safe', runner reuse, burst coalescing, config persistence
 *  5. Manual 1-click POST /api/agents/:id/wake (bypass grace/disabled + reset circuit breaker + owner-only)
 *  6. Anti-loop & safety guards (last_woken_seq watermark, self-mention/status/alert/system skip, max_hops + human reset, 3-failure circuit breaker)
 *  7. P3 Claude Code & Antigravity loopback HTTP hooks (<2ms, subagent skip, Stop stop_hook_active < 2 cap, atomic watermark)
 *  8. GET/POST /api/setup/hooks install/uninstall, user hook preservation, .bak backups, requireLocalOwner guard
 *  9. mcp-stdio.mjs --claude-channel (2025-11-25 negotiation, experimental claude/channel capability, notifications/claude/channel framing)
 * 10. CLI hook-check (online + fail-open offline), hook-watch (exit 2 + stderr + lockfile dedup + offline exit 0), install-hooks, zero-stderr --version
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { VERSION } from '../src/config.mjs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { LOCAL_CLI_CATALOG, resolveCliSpec } from '../src/auto-wake.mjs';
import { createHubServer } from '../src/server.mjs';
import { applyHooksConfig, getHooksStatus } from '../src/setup-clients.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const CLI_PATH = path.join(ROOT_DIR, 'cli.mjs');
const MCP_STDIO_PATH = path.join(ROOT_DIR, 'mcp-stdio.mjs');

function makeTempDir(prefix = 'ahub-wake-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmSafe(dir) {
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 });
  } catch {
    /* ignore late Windows file handle release */
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(predicate, { timeoutMs = 4000, intervalMs = 25, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await predicate();
    if (val) return val;
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

/** Deterministic in-process mock RunnerSession for AutoWake integration tests (zero real CLI spawns). */
class FakeRunnerSession extends EventEmitter {
  constructor(provider, opts, behavior = {}) {
    super();
    this.provider = provider;
    this.opts = opts;
    this.behavior = behavior;
    this.alive = true;
    this.persistent = true;
    this.turns = [];
  }

  sendTurn(prompt) {
    this.turns.push(prompt);
    const delayMs = this.behavior.delayMs ?? 15;
    setTimeout(() => {
      if (!this.alive) return;
      const outcome =
        typeof this.behavior.onTurn === 'function'
          ? this.behavior.onTurn(prompt, this.turns.length, this)
          : { ok: true, text: `Reply from ${this.opts.config.id} (turn ${this.turns.length})` };
      if (outcome.ok !== false && outcome.text) {
        this.emit('text', { delta: outcome.text });
      }
      this.emit('turn_end', {
        ok: outcome.ok !== false,
        resultText: outcome.text || '',
        error: outcome.error || '',
        usage: { input_tokens: 10, output_tokens: 5 },
      });
    }, delayMs);
  }

  interrupt() {
    return true;
  }

  stop() {
    this.alive = false;
    this.emit('exit');
  }
}

function openSseStream(url, headers = {}) {
  const events = [];
  let req;
  let closed = false;
  const ready = new Promise((resolve, reject) => {
    const u = new URL(url);
    req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: `${u.pathname}${u.search}`,
        method: 'GET',
        headers: { Accept: 'text/event-stream', ...headers },
        agent: false,
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`SSE HTTP ${res.statusCode}`));
        }
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          buf += chunk;
          let sep;
          while ((sep = buf.search(/\r?\n\r?\n/)) !== -1) {
            const block = buf.slice(0, sep);
            const sepLen = buf.slice(sep).startsWith('\r\n\r\n') ? 4 : 2;
            buf = buf.slice(sep + sepLen);
            let evName = 'message';
            const dataLines = [];
            for (const line of block.split(/\r?\n/)) {
              if (!line || line.startsWith(':')) continue;
              if (line.startsWith('event:')) evName = line.slice(6).trim();
              else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
            }
            if (!dataLines.length) continue;
            let data = dataLines.join('\n');
            try {
              data = JSON.parse(data);
            } catch {
              /* raw */
            }
            events.push({ event: evName, data });
            if (evName === 'ready') resolve();
          }
        });
      },
    );
    req.on('error', (err) => {
      if (!closed) reject(err);
    });
    req.end();
  });

  return {
    events,
    ready,
    close() {
      closed = true;
      try {
        req?.destroy();
      } catch {
        /* ignore */
      }
    },
  };
}

async function startWakeTestHub(extraOpts = {}) {
  const dataDir = extraOpts.dataDir || makeTempDir('ahub-wake-data-');
  const rootDir = extraOpts.rootDir || makeTempDir('ahub-wake-root-');
  const setupHomeDir = extraOpts.setupHomeDir || makeTempDir('ahub-wake-home-');
  const token = extraOpts.token || `waketok_${crypto.randomBytes(12).toString('hex')}`;
  const createdSessions = [];

  const sessionFactory =
    extraOpts.runnerSessionFactory ||
    ((provider, opts) => {
      const behavior =
        typeof extraOpts.sessionBehavior === 'function'
          ? extraOpts.sessionBehavior(provider, opts)
          : extraOpts.sessionBehavior || {};
      const sess = new FakeRunnerSession(provider, opts, behavior);
      createdSessions.push(sess);
      return sess;
    });

  const detectedSet = new Set(extraOpts.detectedClis || ['claude', 'codex', 'gemini', 'agy', 'opencode', 'qwen', 'kimi', 'copilot']);
  const detectCliTools = () =>
    LOCAL_CLI_CATALOG.map((c) => ({
      ...c,
      found: detectedSet.has(c.id),
      path: detectedSet.has(c.id) ? `/fake/bin/${c.command}` : null,
    }));

  const hub = createHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    rootDir,
    setupHomeDir,
    token,
    bridgeEnabled: false,
    runnersEnabled: extraOpts.runnersEnabled ?? true,
    runnerSessionFactory: sessionFactory,
    autoWakeDetectCliTools: extraOpts.autoWakeDetectCliTools || detectCliTools,
    autoWakeGraceMs: extraOpts.autoWakeGraceMs ?? 120,
    autoWakeCooldownMs: extraOpts.autoWakeCooldownMs ?? 0,
    autoWakeEnabled: extraOpts.autoWakeEnabled ?? true,
    seed: extraOpts.seed ?? false,
    ...extraOpts,
  });

  const info = await hub.listen();
  const baseUrl = info.url;

  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  assert.equal(loginRes.status, 200);
  const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];

  const req = async (method, p, body = undefined, { asOwner = true, auth = true, headers = {} } = {}) => {
    const h = {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(auth ? (asOwner ? { Cookie: cookie } : { Authorization: `Bearer ${token}` }) : {}),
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

  return {
    hub,
    dataDir,
    rootDir,
    setupHomeDir,
    token,
    cookie,
    url: baseUrl,
    port: info.port,
    createdSessions,
    req,
    async cleanup({ keepDataDir = false } = {}) {
      await hub.close();
      if (!keepDataDir && !extraOpts.dataDir) rmSafe(dataDir);
      if (!extraOpts.rootDir) rmSafe(rootDir);
      if (!extraOpts.setupHomeDir) rmSafe(setupHomeDir);
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Alias Mapping & GET /api/agents/reachability Contract
// ---------------------------------------------------------------------------

test('v3.0.1 CLI alias mapping & GET /api/agents/reachability truth states', async () => {
  assert.equal(resolveCliSpec('claude')?.id, 'claude');
  assert.equal(resolveCliSpec('claude-code')?.id, 'claude');
  assert.equal(resolveCliSpec('codex')?.id, 'codex');
  assert.equal(resolveCliSpec('codex-cli')?.id, 'codex');
  assert.equal(resolveCliSpec('gemini')?.id, 'gemini');
  assert.equal(resolveCliSpec('gemini-cli')?.id, 'gemini');
  assert.equal(resolveCliSpec('agy')?.id, 'agy');
  assert.equal(resolveCliSpec('antigravity')?.id, 'agy');
  assert.equal(resolveCliSpec('opencode')?.id, 'opencode');
  assert.equal(resolveCliSpec('qwen')?.id, 'qwen');
  assert.equal(resolveCliSpec('qwen-code')?.id, 'qwen');
  assert.equal(resolveCliSpec('kimi')?.id, 'kimi');
  assert.equal(resolveCliSpec('kimi-cli')?.id, 'kimi');
  assert.equal(resolveCliSpec('copilot')?.id, 'copilot');
  assert.equal(resolveCliSpec('github-copilot')?.id, 'copilot');
  assert.equal(resolveCliSpec('grok')?.id, 'grok');
  assert.equal(resolveCliSpec('grok-cli')?.id, 'grok');
  assert.equal(resolveCliSpec('xai')?.id, 'grok');
  assert.equal(resolveCliSpec('grok')?.provider, 'acp');
  assert.equal(resolveCliSpec('grok')?.preset, 'grok');
  assert.equal(resolveCliSpec('grok')?.command, 'grok');
  assert.deepEqual(resolveCliSpec('grok')?.acpCommand, ['grok', 'agent', 'stdio']);
  assert.equal(resolveCliSpec('grok')?.label, 'xAI Grok CLI');
  assert.equal(resolveCliSpec('grok')?.defaultRole, 'grok');

  const ctx = await startWakeTestHub({ detectedClis: ['claude', 'codex', 'gemini', 'agy', 'opencode', 'qwen', 'kimi', 'copilot', 'grok'] });
  let pushSse = null;
  let waitAc = null;
  try {
    // Register external GUI-only IDE agents: online cursor -> 'listening', offline windsurf -> 'manual'
    await ctx.req('POST', '/api/agents', { agent: 'cursor', display_name: 'Cursor IDE', client: 'cursor', status: 'online' });
    await ctx.req('POST', '/api/agents', { agent: 'windsurf', display_name: 'Windsurf IDE', client: 'windsurf', status: 'offline' });
    // Register a custom external handle with client metadata pointing to claude-code -> protected as external_app (NOT auto_wake unless opted in)
    await ctx.req('POST', '/api/agents', { agent: 'reviewer', display_name: 'Reviewer', client: 'claude-code', status: 'online' });
    // Create an openai-compat managed runner -> must report state='listening'
    const byoRes = await ctx.req('POST', '/api/runner/agents', {
      id: 'deepseek',
      display_name: 'DeepSeek',
      provider: 'openai-compat',
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'deepseek-chat',
      enabled: true,
    });
    assert.equal(byoRes.status, 201);

    // Connect a P2 live push subscriber for claude
    pushSse = openSseStream(`${ctx.url}/events?push_agent=claude&push_kind=claude_channel`, {
      Authorization: `Bearer ${ctx.token}`,
    });
    await pushSse.ready;

    // Start an active P1 hub_wait waiter for gemini
    waitAc = new AbortController();
    const waitPromise = fetch(`${ctx.url}/api/wait?agent=gemini&timeout=10`, {
      headers: { Authorization: `Bearer ${ctx.token}` },
      signal: waitAc.signal,
    }).catch(() => null);
    await waitFor(() => ctx.hub.runtime.getActiveWaiters().has('gemini'), { label: 'gemini active waiter' });

    const reachRes = await ctx.req('GET', '/api/agents/reachability?channel=general');
    assert.equal(reachRes.status, 200);
    const body = reachRes.json;
    assert.equal(body.ok, true);
    assert.equal(body.auto_wake_enabled, true);
    assert.equal(body.grace_ms, 120);
    assert.equal(body.max_hops, 6);
    assert.ok(Array.isArray(body.agents));

    const byId = new Map(body.agents.map((a) => [a.id, a]));
    assert.equal(byId.get('gemini')?.state, 'listening', 'active hub_wait waiter must be listening');
    assert.equal(byId.get('deepseek')?.state, 'listening', 'enabled managed openai-compat runner must be listening');
    assert.equal(byId.get('deepseek')?.managed_id, 'deepseek');
    assert.equal(byId.get('claude')?.state, 'push', 'connected push_agent SSE subscriber must be push');
    assert.equal(byId.get('codex')?.state, 'auto_wake', 'idle detected CLI must be auto_wake');
    assert.equal(byId.get('codex')?.cli_id, 'codex');
    assert.equal(byId.get('codex')?.auto_wake, true);
    assert.equal(byId.get('codex')?.circuit_open, false);
    assert.equal(byId.get('agy')?.state, 'auto_wake');
    assert.equal(byId.get('opencode')?.state, 'auto_wake');
    assert.equal(byId.get('qwen')?.state, 'auto_wake');
    assert.equal(byId.get('kimi')?.state, 'auto_wake');
    assert.equal(byId.get('copilot')?.state, 'auto_wake');
    assert.equal(byId.get('grok')?.state, 'auto_wake');
    assert.equal(byId.get('grok')?.cli_id, 'grok');
    assert.equal(byId.get('grok')?.label, 'xAI Grok CLI');
    assert.equal(byId.get('reviewer')?.state, 'listening', 'online external app must NOT report auto_wake unless opted in');
    assert.equal(byId.get('reviewer')?.external_app, true);
    assert.equal(byId.get('reviewer')?.status, 'online');
    assert.equal(byId.get('reviewer')?.auth_paused, false);
    assert.equal(byId.get('reviewer')?.auto_wake, false);
    assert.equal(byId.get('reviewer')?.cli_id, 'claude');
    assert.equal(byId.get('cursor')?.state, 'listening', 'online external MCP app reports listening');
    assert.equal(byId.get('cursor')?.external_app, true);
    assert.equal(byId.get('cursor')?.cli_id, null);
    assert.equal(byId.get('windsurf')?.state, 'manual', 'offline GUI-only IDE must be manual');
    assert.equal(byId.get('windsurf')?.external_app, true);
    assert.equal(byId.get('windsurf')?.status, 'offline');
    assert.equal(byId.get('windsurf')?.cli_id, null);
    for (const entry of body.agents) {
      assert.equal(typeof entry.external_app, 'boolean', `entry ${entry.id} must include boolean external_app`);
      assert.equal(typeof entry.status, 'string', `entry ${entry.id} must include string status`);
      assert.equal(typeof entry.auth_paused, 'boolean', `entry ${entry.id} must include boolean auth_paused`);
    }

    // Explicitly opting reviewer into per_agent allows auto_wake
    await ctx.req('PUT', '/api/auto-wake', { per_agent: { reviewer: true } });
    const reachOpt = await ctx.req('GET', '/api/auto-wake/reachability?channel=general');
    assert.equal(reachOpt.status, 200);
    const revOpt = reachOpt.json.agents.find((a) => a.id === 'reviewer');
    assert.equal(revOpt?.state, 'auto_wake', 'explicit per_agent opt-in enables auto_wake for external app handle');
    assert.equal(revOpt?.auto_wake, true);
    await ctx.req('PUT', '/api/auto-wake', { per_agent: { reviewer: null } });

    // Closing push SSE drops claude from 'push' back to 'auto_wake'
    pushSse.close();
    pushSse = null;
    await waitFor(
      async () => {
        const r = await ctx.req('GET', '/api/agents/reachability');
        return r.json.agents.find((a) => a.id === 'claude')?.state === 'auto_wake';
      },
      { label: 'claude reverting from push to auto_wake' },
    );

    waitAc.abort();
    await waitPromise;
  } finally {
    pushSse?.close();
    waitAc?.abort();
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 2. P1 Active Waiter & Grace-Window Claim Cancellation (Zero Duplicate Wake)
// ---------------------------------------------------------------------------

test('v3.0.1 P1 hub_wait and grace-window claim cancel Auto-Wake with zero duplicates', async () => {
  const ctx = await startWakeTestHub({ detectedClis: ['codex', 'claude'], autoWakeGraceMs: 250 });
  let sse = null;
  try {
    sse = openSseStream(`${ctx.url}/events`, { Cookie: ctx.cookie });
    await sse.ready;

    // Case A: @codex is actively waiting on /api/wait (P1) -> no runner should be auto-created
    const waitPromise = fetch(`${ctx.url}/api/wait?agent=codex&since_seq=0&timeout=10`, {
      headers: { Authorization: `Bearer ${ctx.token}` },
    }).then((r) => r.json());
    await waitFor(() => ctx.hub.runtime.getActiveWaiters().has('codex'), { label: 'codex waiter registered' });

    const post1 = await ctx.req('POST', '/api/messages', {
      channel: 'general',
      body: '@codex P1 active waiter test',
    });
    assert.equal(post1.status, 201);
    const waitRes = await waitPromise;
    assert.equal(waitRes.woke, true);
    assert.equal(waitRes.messages.length, 1);

    await sleep(350);
    assert.equal(ctx.createdSessions.length, 0, 'P1 waiter must prevent P4 auto-wake');
    assert.equal(ctx.hub.runtime.runner.listAgents().length, 0);

    // Case B: @claude is idle -> enters grace window -> external session reads /api/messages during grace -> cancelled!
    const post2 = await ctx.req('POST', '/api/messages', {
      channel: 'general',
      body: '@claude please grab this during grace window',
    });
    assert.equal(post2.status, 201);

    await waitFor(
      () => sse.events.some((e) => e.event === 'auto_wake_status' && e.data?.agent === 'claude' && e.data?.phase === 'grace'),
      { label: 'claude grace SSE event' },
    );

    // External claude session claims via GET /api/messages?agent=claude
    const readRes = await ctx.req('GET', '/api/messages?agent=claude&mentions_for=claude', undefined, { asOwner: false });
    assert.equal(readRes.status, 200);

    await waitFor(
      () => sse.events.some((e) => e.event === 'auto_wake_status' && e.data?.agent === 'claude' && e.data?.phase === 'cancelled'),
      { label: 'claude cancelled SSE event' },
    );

    await sleep(350);
    assert.equal(ctx.createdSessions.length, 0, 'Claiming during grace must cancel P4 wake');
  } finally {
    sse?.close();
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 3. P4 Auto-Wake After Grace, Runner Reuse, Burst Coalescing & Config Persistence
// ---------------------------------------------------------------------------

test('v3.0.1 P4 Auto-Wake creates auto_safe runner, coalesces bursts, reuses runner, and persists auto-wake.json', async () => {
  const sharedDataDir = makeTempDir('ahub-wake-persist-');
  const ctx = await startWakeTestHub({
    dataDir: sharedDataDir,
    detectedClis: ['codex', 'qwen'],
    autoWakeGraceMs: 120,
    autoWakeCooldownMs: 0,
  });
  let sse = null;
  try {
    sse = openSseStream(`${ctx.url}/events`, { Cookie: ctx.cookie });
    await sse.ready;

    // Send a rapid burst of 2 mentions for @codex inside grace_ms -> coalesces into 1 wake turn
    const p1 = await ctx.req('POST', '/api/messages', { channel: 'general', body: '@codex first burst message' });
    const p2 = await ctx.req('POST', '/api/messages', { channel: 'general', body: '@codex second burst message' });
    assert.equal(p1.status, 201);
    assert.equal(p2.status, 201);

    // Wait for Auto-Wake to fire and runner to reply
    await waitFor(
      () => {
        const msgs = ctx.hub.db.readMessages({ channel: 'general', limit: 20 });
        return msgs.some((m) => m.sender === 'codex' && m.body.includes('Reply from codex'));
      },
      { timeoutMs: 4000, label: 'codex auto-wake reply' },
    );

    const wakeEvents = sse.events.filter((e) => e.event === 'auto_wake_status' && e.data?.agent === 'codex');
    assert.ok(wakeEvents.some((e) => e.data.phase === 'grace'));
    assert.ok(wakeEvents.some((e) => e.data.phase === 'waking'));
    assert.ok(wakeEvents.some((e) => e.data.phase === 'done'));

    // Verify managed runner was created with approvalMode='auto_safe' and workspace cwd
    const runners = ctx.hub.runtime.runner.listAgents();
    assert.equal(runners.length, 1);
    assert.equal(runners[0].config.id, 'codex');
    assert.equal(runners[0].config.provider, 'codex');
    assert.equal(runners[0].config.approvalMode, 'auto_safe');
    assert.equal(ctx.createdSessions.length, 1, 'burst must coalesce into a single session/turn');
    assert.equal(ctx.createdSessions[0].turns.length, 1, 'burst must execute 1 turn');

    // Follow-up mention reuses existing runner (no duplicate runner created, P1 handles it)
    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@codex follow up check' });
    await waitFor(() => ctx.createdSessions[0].turns.length >= 2, { label: 'second codex turn' });
    assert.equal(ctx.hub.runtime.runner.listAgents().length, 1, 'existing codex runner must be reused');

    // Verify qwen (whose schema supports 'auto-edits' rather than 'auto_safe') wakes cleanly too!
    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@qwen inspect util' });
    await waitFor(
      () => ctx.hub.db.readMessages({ channel: 'general', limit: 30 }).some((m) => m.sender === 'qwen'),
      { label: 'qwen auto-wake reply' },
    );
    const qwenRunner = ctx.hub.runtime.runner.listAgents().find((a) => a.config.id === 'qwen');
    assert.equal(qwenRunner?.config.approvalMode, 'auto-edits');

    // PUT /api/auto-wake owner-only guard & persistence to data/auto-wake.json
    const unauthPut = await ctx.req('PUT', '/api/auto-wake', { enabled: false }, { asOwner: false });
    assert.equal(unauthPut.status, 403, 'non-owner API token must be blocked from PUT /api/auto-wake');

    const putRes = await ctx.req('PUT', '/api/auto-wake', {
      enabled: false,
      grace_ms: 1800,
      max_hops: 4,
      per_agent: { codex: false },
    });
    assert.equal(putRes.status, 200);
    assert.equal(putRes.json.enabled, false);
    assert.equal(putRes.json.grace_ms, 1800);
    assert.equal(putRes.json.max_hops, 4);
    assert.equal(putRes.json.per_agent.codex, false);

    const diskPath = path.join(sharedDataDir, 'auto-wake.json');
    assert.ok(fs.existsSync(diskPath), 'data/auto-wake.json must be persisted');
    const saved = JSON.parse(fs.readFileSync(diskPath, 'utf8'));
    assert.equal(saved.enabled, false);
    assert.equal(saved.grace_ms, 1800);
    assert.equal(saved.max_hops, 4);
    assert.equal(saved.per_agent.codex, false);

    // Reload in a fresh server instance against same dataDir
    sse.close();
    sse = null;
    await ctx.cleanup({ keepDataDir: true });

    const ctx2 = await startWakeTestHub({
      dataDir: sharedDataDir,
      autoWakeEnabled: undefined,
      autoWakeGraceMs: undefined,
      detectedClis: ['codex'],
    });
    try {
      const getRes = await ctx2.req('GET', '/api/auto-wake');
      assert.equal(getRes.status, 200);
      assert.equal(getRes.json.enabled, false);
      assert.equal(getRes.json.grace_ms, 1800);
      assert.equal(getRes.json.max_hops, 4);
      assert.equal(getRes.json.per_agent.codex, false);
    } finally {
      await ctx2.cleanup();
      rmSafe(sharedDataDir);
    }
  } finally {
    sse?.close();
    rmSafe(sharedDataDir);
  }
});

// ---------------------------------------------------------------------------
// 4. Manual 1-Click Wake, Anti-Loop Guards (Watermark, Self/Status, max_hops, Circuit Breaker)
// ---------------------------------------------------------------------------

test('v3.0.1 anti-loop guards: self/status skip, last_woken_seq, max_hops + human reset, circuit breaker & manual wakeNow', async () => {
  let failMode = true;
  const ctx = await startWakeTestHub({
    detectedClis: ['claude', 'codex', 'kimi', 'qwen'],
    autoWakeGraceMs: 40,
    autoWakeCooldownMs: 0,
    sessionBehavior: (provider, opts) => ({
      delayMs: 10,
      onTurn: () => {
        if (opts.config.id === 'kimi' && failMode) {
          return { ok: false, error: 'simulated CLI failure' };
        }
        return { ok: true, text: `OK from ${opts.config.id}` };
      },
    }),
  });

  try {
    // 1. Self-mention, status, alert, system messages NEVER wake
    await ctx.req('POST', '/api/messages', { channel: 'general', from: 'claude', body: '@claude talking to myself' }, { asOwner: false });
    await ctx.req('POST', '/api/messages', { channel: 'general', kind: 'status', body: '@qwen status update' });
    await ctx.req('POST', '/api/messages', { channel: 'general', kind: 'alert', body: '@qwen alert notice' });
    await ctx.req('POST', '/api/messages', { channel: 'general', from: 'system', body: '@qwen system notice' }, { asOwner: false });
    await sleep(160);
    assert.equal(ctx.createdSessions.length, 0, 'self-mention/status/alert/system must never trigger auto-wake');

    // 2. Monotonic last_woken_seq watermark prevents re-waking same message seq
    const firstMsg = await ctx.req('POST', '/api/messages', { channel: 'general', body: '@qwen check watermark' });
    assert.equal(firstMsg.status, 201);
    const qwenSess = await waitFor(
      () => {
        const s = ctx.createdSessions.find((x) => x.opts.config.provider === 'qwen');
        return s && s.turns.length >= 1 ? s : null;
      },
      { label: 'qwen first wake turn' },
    );
    assert.equal(qwenSess.turns.length, 1);
    // Re-feeding exact same message directly into autoWake.onMessage must be ignored by watermark
    ctx.hub.autoWake.onMessage(firstMsg.json.message);
    await sleep(100);
    assert.equal(qwenSess.turns.length, 1, 'last_woken_seq watermark must prevent re-waking same seq');

    // 3. Autonomous agent-to-agent bounce cap (max_hops = 2) resets on human message
    // Explicitly opt codex into per_agent so AutoWake controls each hop via grace (external codex owns the base handle)
    await ctx.req('PUT', '/api/auto-wake', { max_hops: 2, per_agent: { codex: true } });
    await ctx.req('POST', '/api/agents', { agent: 'codex', client: 'codex-cli', status: 'online' });
    // Non-human hop #1 -> allowed
    await ctx.req('POST', '/api/messages', { channel: 'general', from: 'claude', body: '@codex hop 1' }, { asOwner: false });
    const codexSess = await waitFor(
      () => {
        const s = ctx.createdSessions.find((x) => x.opts.config.provider === 'codex');
        return s && s.turns.length >= 1 ? s : null;
      },
      { label: 'codex hop 1 turn' },
    );
    assert.equal(codexSess.turns.length, 1);

    // Non-human hop #2 -> allowed
    await ctx.req('POST', '/api/messages', { channel: 'general', from: 'claude', body: '@codex hop 2' }, { asOwner: false });
    await waitFor(() => codexSess.turns.length >= 2, { label: 'codex hop 2' });

    // Non-human hop #3 -> BLOCKED by max_hops=2!
    await ctx.req('POST', '/api/messages', { channel: 'general', from: 'claude', body: '@codex hop 3 blocked' }, { asOwner: false });
    await sleep(160);
    assert.equal(codexSess.turns.length, 2, 'autonomous bounce must stop at max_hops=2');

    // Human message resets channel hop counter -> next agent bounce succeeds again!
    await ctx.req('POST', '/api/messages', { channel: 'general', body: 'Human checking in to reset hops' });
    await ctx.req('POST', '/api/messages', { channel: 'general', from: 'claude', body: '@codex hop after human reset' }, { asOwner: false });
    await waitFor(() => codexSess.turns.length >= 3, { label: 'codex wake after human hop reset' });

    // 4. Circuit breaker opens after 3 consecutive failed wakes for @kimi, then manual wakeNow resets it!
    for (let i = 1; i <= 3; i++) {
      await ctx.req('POST', '/api/messages', { channel: 'general', body: `@kimi failing run ${i}` });
      await waitFor(
        () => (ctx.hub.autoWake.consecutiveFailures.get('kimi') || 0) >= i,
        { timeoutMs: 3000, label: `kimi failure #${i}` },
      );
    }
    assert.equal(ctx.hub.autoWake.circuitOpen.get('kimi'), true, 'circuit breaker must open after 3 failures');

    const reachOpen = await ctx.req('GET', '/api/agents/reachability');
    const kimiReach = reachOpen.json.agents.find((a) => a.id === 'kimi');
    assert.equal(kimiReach.circuit_open, true);
    assert.equal(kimiReach.state, 'manual');

    // 4th automatic mention must NOT run while circuit is open
    const totalKimiTurns = () =>
      ctx.createdSessions.filter((s) => s.opts.config.id === 'kimi').reduce((sum, s) => sum + s.turns.length, 0);
    const turnsBeforeBlocked = totalKimiTurns();
    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@kimi should be blocked by breaker' });
    await sleep(160);
    assert.equal(totalKimiTurns(), turnsBeforeBlocked, 'open circuit breaker must block automatic wakes');

    // Non-owner cannot trigger manual POST /api/agents/:id/wake
    const deniedWake = await ctx.req('POST', '/api/agents/kimi/wake', { channel: 'general' }, { asOwner: false });
    assert.equal(deniedWake.status, 403);

    // Disable auto-wake globally & fix kimi -> manual 1-click wake MUST still bypass disabled flag AND reset breaker!
    await ctx.req('PUT', '/api/auto-wake', { enabled: false });
    failMode = false;
    const manualRes = await ctx.req('POST', '/api/agents/kimi/wake', {
      channel: 'general',
      text: 'Please respond after recovery',
    });
    assert.equal(manualRes.status, 200);
    assert.equal(manualRes.json.ok, true);
    assert.equal(ctx.hub.autoWake.circuitOpen.get('kimi'), undefined, 'manual wakeNow must reset circuit breaker');
    await waitFor(
      () =>
        totalKimiTurns() > turnsBeforeBlocked &&
        ctx.hub.db.readMessages({ channel: 'general', limit: 40 }).some((m) => m.sender === 'kimi' && m.body.includes('OK from kimi')),
      { label: 'kimi manual recovery turn' },
    );
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 5. P3 Claude Code & Antigravity Loopback HTTP Hooks (with Stop anti-loop cap)
// ---------------------------------------------------------------------------

test('v3.0.1 P3 Claude Code & Antigravity HTTP hooks: loopback-only, <2ms, subagent skip, Stop <2 cap', async () => {
  const ctx = await startWakeTestHub({ detectedClis: ['claude', 'agy'], autoWakeGraceMs: 300 });
  try {
    // Loopback-only guard: X-Forwarded-For must be rejected with 403
    const spoofed = await ctx.req(
      'POST',
      '/api/hooks/claude',
      { session_id: 's1', hook_event_name: 'UserPromptSubmit' },
      { auth: false, headers: { 'X-Forwarded-For': '203.0.113.5' } },
    );
    assert.equal(spoofed.status, 403);

    // Nothing unread -> returns {} without requiring bearer token on loopback
    const emptyHook = await ctx.req(
      'POST',
      '/api/hooks/claude',
      { session_id: 's1', hook_event_name: 'UserPromptSubmit' },
      { auth: false },
    );
    assert.equal(emptyHook.status, 200);
    assert.deepEqual(emptyHook.json, {});

    // Post mention for @claude (also starts grace timer which hook pull must cancel!)
    const m1 = await ctx.req('POST', '/api/messages', { channel: 'general', body: '@claude review hook context' });
    assert.equal(m1.status, 201);

    // Subagent invocation (agent_id present) MUST be skipped -> {}
    const subRes = await ctx.req(
      'POST',
      '/api/hooks/claude',
      { session_id: 's1', hook_event_name: 'PostToolUse', agent_id: 'sub-worker-1' },
      { auth: false },
    );
    assert.equal(subRes.status, 200);
    assert.deepEqual(subRes.json, {});

    // Main session UserPromptSubmit pulls unread mention & returns exact hookSpecificOutput
    const t0 = performance.now();
    const promptHook = await ctx.req(
      'POST',
      '/api/hooks/claude',
      { session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: 'continue' },
      { auth: false },
    );
    const elapsedMs = performance.now() - t0;
    assert.equal(promptHook.status, 200);
    assert.equal(promptHook.json.hookSpecificOutput?.hookEventName, 'UserPromptSubmit');
    assert.match(promptHook.json.hookSpecificOutput?.additionalContext || '', /review hook context/);
    assert.ok(elapsedMs < 200, `HTTP hook should be fast (took ${elapsedMs.toFixed(1)}ms)`);

    // Second call with no new messages returns {} (watermark atomically advanced)
    const repeatHook = await ctx.req(
      'POST',
      '/api/hooks/claude',
      { session_id: 's1', hook_event_name: 'PostToolUse' },
      { auth: false },
    );
    assert.deepEqual(repeatHook.json, {});

    // Self-authored message mentioning @claude must NEVER be injected back to @claude
    await ctx.req('POST', '/api/messages', { channel: 'general', from: 'claude', body: '@claude note to self' }, { asOwner: false });
    const selfHook = await ctx.req('POST', '/api/hooks/claude', { session_id: 's1', hook_event_name: 'PostToolUse' }, { auth: false });
    assert.deepEqual(selfHook.json, {});

    // Stop anti-loop cap (< 2 consecutive Stop continuations)
    // Stop #1 with new mention -> allowed (continuations becomes 1)
    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@claude stop mention 1' });
    const stop1 = await ctx.req(
      'POST',
      '/api/hooks/claude',
      { session_id: 's1', hook_event_name: 'Stop', stop_hook_active: false },
      { auth: false },
    );
    assert.equal(stop1.json.hookSpecificOutput?.hookEventName, 'Stop');
    assert.match(stop1.json.hookSpecificOutput?.additionalContext || '', /stop mention 1/);

    // Stop with stop_hook_active: true and NO newer mention -> {}
    const stopNoNew = await ctx.req(
      'POST',
      '/api/hooks/claude',
      { session_id: 's1', hook_event_name: 'Stop', stop_hook_active: true },
      { auth: false },
    );
    assert.deepEqual(stopNoNew.json, {});

    // Stop #2 with stop_hook_active: true AND strictly newer seq -> allowed (continuations becomes 2)
    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@claude stop mention 2' });
    const stop2 = await ctx.req(
      'POST',
      '/api/hooks/claude',
      { session_id: 's1', hook_event_name: 'Stop', stop_hook_active: true },
      { auth: false },
    );
    assert.equal(stop2.json.hookSpecificOutput?.hookEventName, 'Stop');
    assert.match(stop2.json.hookSpecificOutput?.additionalContext || '', /stop mention 2/);

    // Verify all hook-claimed mentions above cancelled P4 fallback!
    await sleep(350);
    assert.equal(ctx.createdSessions.length, 0, 'Hook pull must claim mentions and cancel P4 fallback');

    // Stop #3 with stop_hook_active: true EVEN WITH strictly newer seq -> BLOCKED (returns {}, cap < 2 reached!)
    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@claude stop mention 3 capped' });
    const stop3 = await ctx.req(
      'POST',
      '/api/hooks/claude',
      { session_id: 's1', hook_event_name: 'Stop', stop_hook_active: true },
      { auth: false },
    );
    assert.deepEqual(stop3.json, {}, '3rd consecutive Stop continuation must be capped');

    // Antigravity hook: PreInvocation & Stop with continuationActive (< 2 cap)
    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@agy check antigravity hook' });
    const agy1 = await ctx.req(
      'POST',
      '/api/hooks/antigravity',
      { session_id: 'agy-1', hook_event_name: 'Stop', continuationActive: false },
      { auth: false },
    );
    assert.equal(agy1.status, 200);
    assert.equal(agy1.json.decision, 'continue');
    assert.match(agy1.json.reason, /check antigravity hook/);

    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@agy second stop mention' });
    const agy2 = await ctx.req(
      'POST',
      '/api/hooks/antigravity',
      { session_id: 'agy-1', hook_event_name: 'Stop', continuationActive: true },
      { auth: false },
    );
    assert.equal(agy2.json.decision, 'continue');

    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@agy third stop mention capped' });
    const agy3 = await ctx.req(
      'POST',
      '/api/hooks/antigravity',
      { session_id: 'agy-1', hook_event_name: 'Stop', continuationActive: true },
      { auth: false },
    );
    assert.deepEqual(agy3.json, {}, 'Antigravity 3rd consecutive Stop continuation must be capped');
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 6. GET/POST /api/setup/hooks Install/Uninstall + .bak Backup + User Hook Preservation
// ---------------------------------------------------------------------------

test('v3.0.1 GET/POST /api/setup/hooks installs/uninstalls Claude & Antigravity hooks with .bak backups and local owner guard', async () => {
  const ctx = await startWakeTestHub();
  try {
    // Seed existing user settings & hooks in fake homeDir
    const claudeDir = path.join(ctx.setupHomeDir, '.claude');
    const claudeSettingsPath = path.join(claudeDir, 'settings.json');
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(
      claudeSettingsPath,
      JSON.stringify(
        {
          theme: 'dark',
          hooks: {
            UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'echo', args: ['user-custom-hook'] }] }],
          },
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );

    const agyDir = path.join(ctx.setupHomeDir, '.gemini', 'config');
    const agyHooksPath = path.join(agyDir, 'hooks.json');
    fs.mkdirSync(agyDir, { recursive: true });
    fs.writeFileSync(
      agyHooksPath,
      JSON.stringify(
        {
          hooks: {
            Stop: [{ hooks: [{ type: 'command', command: 'echo', args: ['my-agy-hook'] }] }],
          },
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );

    // Bearer API token (non-human) must get 403 on /api/setup/hooks
    const deniedGet = await ctx.req('GET', '/api/setup/hooks', undefined, { asOwner: false });
    assert.equal(deniedGet.status, 403);
    const deniedPost = await ctx.req('POST', '/api/setup/hooks', { client: 'claude-code', action: 'install' }, { asOwner: false });
    assert.equal(deniedPost.status, 403);
    // Proxied X-Forwarded-For owner request must get 403
    const deniedProxy = await ctx.req(
      'POST',
      '/api/setup/hooks',
      { client: 'claude-code', action: 'install' },
      { headers: { 'X-Forwarded-For': '198.51.100.4' } },
    );
    assert.equal(deniedProxy.status, 403);

    // Initial GET /api/setup/hooks
    const st0 = await ctx.req('GET', '/api/setup/hooks');
    assert.equal(st0.status, 200);
    assert.equal(st0.json.ok, true);
    assert.equal(st0.json.clients['claude-code'].installed, false);
    assert.equal(st0.json.clients.antigravity.installed, false);

    // Install Claude Code hooks (with asyncRewake: true)
    const instClaude = await ctx.req('POST', '/api/setup/hooks', {
      client: 'claude-code',
      action: 'install',
      includeAsyncRewake: true,
    });
    assert.equal(instClaude.status, 200);
    assert.equal(instClaude.json.ok, true);
    assert.equal(instClaude.json.installed, true);
    assert.equal(instClaude.json.includeAsyncRewake, true);
    assert.ok(instClaude.json.backup && fs.existsSync(instClaude.json.backup), 'must write .bak backup before modifying settings.json');

    const claudeJson = JSON.parse(fs.readFileSync(claudeSettingsPath, 'utf8'));
    assert.equal(claudeJson.theme, 'dark', 'existing user settings preserved');
    assert.equal(claudeJson.hooks.UserPromptSubmit.length, 2, 'user hook + Agent Hub hook both present');
    assert.equal(claudeJson.hooks.UserPromptSubmit[0].hooks[0].args[0], 'user-custom-hook');
    assert.equal(claudeJson.hooks.UserPromptSubmit[1].hooks[0].type, 'http');
    assert.match(claudeJson.hooks.UserPromptSubmit[1].hooks[0].url, /\/api\/hooks\/claude$/);
    assert.equal(claudeJson.hooks.PostToolUse[0].matcher, '*');
    assert.equal(claudeJson.hooks.Stop[0].hooks[0].type, 'http');
    assert.equal(claudeJson.hooks.SessionStart[0].hooks[0].asyncRewake, true);
    assert.ok(claudeJson.hooks.SessionStart[0].hooks[0].args.includes('hook-watch'));

    // Install Antigravity hooks
    const instAgy = await ctx.req('POST', '/api/setup/hooks', {
      client: 'antigravity',
      action: 'install',
    });
    assert.equal(instAgy.status, 200);
    assert.equal(instAgy.json.installed, true);
    assert.ok(instAgy.json.backup && fs.existsSync(instAgy.json.backup), 'must write .bak backup before modifying hooks.json');
    const agyJson = JSON.parse(fs.readFileSync(agyHooksPath, 'utf8'));
    assert.equal(agyJson.hooks.PreInvocation.length, 1);
    assert.equal(agyJson.hooks.Stop.length, 2, 'existing user Stop hook preserved alongside Agent Hub hook');

    // Status reflects both installed
    const st1 = await ctx.req('GET', '/api/setup/hooks');
    assert.equal(st1.json.clients['claude-code'].installed, true);
    assert.equal(st1.json.clients['claude-code'].includeAsyncRewake, true);
    assert.equal(st1.json.clients.antigravity.installed, true);

    // Uninstall Claude Code & Antigravity hooks -> user hooks remain intact!
    const unClaude = await ctx.req('POST', '/api/setup/hooks', { client: 'claude-code', action: 'uninstall' });
    assert.equal(unClaude.status, 200);
    assert.equal(unClaude.json.installed, false);
    assert.ok(unClaude.json.backup && fs.existsSync(unClaude.json.backup));
    const claudeAfter = JSON.parse(fs.readFileSync(claudeSettingsPath, 'utf8'));
    assert.equal(claudeAfter.theme, 'dark');
    assert.equal(claudeAfter.hooks.UserPromptSubmit.length, 1);
    assert.equal(claudeAfter.hooks.UserPromptSubmit[0].hooks[0].args[0], 'user-custom-hook');
    assert.equal(claudeAfter.hooks.PostToolUse, undefined);
    assert.equal(claudeAfter.hooks.SessionStart, undefined);

    const unAgy = await ctx.req('POST', '/api/setup/hooks', { client: 'antigravity', action: 'uninstall' });
    assert.equal(unAgy.status, 200);
    assert.equal(unAgy.json.installed, false);
    const agyAfter = JSON.parse(fs.readFileSync(agyHooksPath, 'utf8'));
    assert.equal(agyAfter.hooks.PreInvocation, undefined);
    assert.equal(agyAfter.hooks.Stop.length, 1);
    assert.equal(agyAfter.hooks.Stop[0].hooks[0].args[0], 'my-agy-hook');
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 7. mcp-stdio.mjs --claude-channel Protocol Negotiation & Notification Framing
// ---------------------------------------------------------------------------

test('v3.0.1 mcp-stdio.mjs --claude-channel negotiates 2025-11-25, declares claude/channel, and pushes notifications/claude/channel', async () => {
  const ctx = await startWakeTestHub({ detectedClis: ['claude'], runnersEnabled: false });
  const child = spawn(
    process.execPath,
    ['--no-warnings', MCP_STDIO_PATH, '--agent', 'claude', '--claude-channel', '--url', ctx.url, '--data-dir', ctx.dataDir],
    {
      env: { ...process.env, AGENT_HUB_TOKEN: ctx.token },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );

  try {
    const received = [];
    let outBuf = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      outBuf += chunk;
      let nl;
      while ((nl = outBuf.indexOf('\n')) !== -1) {
        const line = outBuf.slice(0, nl).trim();
        outBuf = outBuf.slice(nl + 1);
        if (!line) continue;
        received.push(JSON.parse(line));
      }
    });

    // Request 2026-07-28 from client -> --claude-channel MUST force legacy 2025-11-25 so Claude Code v2 accepts it!
    child.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2026-07-28',
          clientInfo: { name: 'claude-code', version: '2.1.333' },
          capabilities: {},
        },
      }) + '\n',
    );

    const initResp = await waitFor(() => received.find((m) => m.id === 1), { label: 'initialize response' });
    assert.equal(initResp.result.protocolVersion, '2025-11-25');
    assert.deepEqual(initResp.result.capabilities?.experimental?.['claude/channel'], {});
    assert.equal(initResp.result.capabilities?.experimental?.['claude/channel/permission'], undefined);
    assert.match(initResp.result.instructions || '', /<channel source="agent-hub"/);

    // Wait until server registers claude as active push subscriber ('push')
    await waitFor(
      async () => {
        const r = await ctx.req('GET', '/api/agents/reachability');
        return r.json.agents.find((a) => a.id === 'claude')?.state === 'push';
      },
      { timeoutMs: 3000, label: 'claude registered as push subscriber' },
    );

    // Post a message mentioning @claude -> must emit notifications/claude/channel with strict /^[a-zA-Z0-9_]+$/ meta keys
    const postRes = await ctx.req('POST', '/api/messages', {
      channel: 'general',
      from: 'codex',
      body: '@claude check the migration diff',
    }, { asOwner: false });
    assert.equal(postRes.status, 201);
    const postedSeq = postRes.json.message.seq;

    const notif = await waitFor(
      () => received.find((m) => m.method === 'notifications/claude/channel'),
      { timeoutMs: 3000, label: 'notifications/claude/channel push' },
    );
    assert.equal(notif.jsonrpc, '2.0');
    assert.equal(notif.id, undefined);
    assert.match(notif.params.content, /check the migration diff/);
    assert.equal(notif.params.meta.seq, String(postedSeq));
    assert.equal(notif.params.meta.from_agent, 'codex');
    assert.equal(notif.params.meta.channel_id, 'general');
    for (const [k, v] of Object.entries(notif.params.meta)) {
      assert.match(k, /^[a-zA-Z0-9_]+$/, `meta key '${k}' must match /^[a-zA-Z0-9_]+$/`);
      assert.equal(typeof v, 'string', `meta value for '${k}' must be a string`);
    }

    // Closing stdin cleanly exits child with code 0
    const exitCode = await new Promise((resolve) => {
      child.once('exit', (code) => resolve(code));
      child.stdin.end();
    });
    assert.equal(exitCode, 0);
  } finally {
    try {
      child.kill();
    } catch {
      /* already exited */
    }
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 8. CLI Commands: hook-check, hook-watch (exit 2 + lockfile), install-hooks, --version
// ---------------------------------------------------------------------------

function runChildAsync(args, { input = null, env = process.env, timeoutMs = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      reject(new Error(`Child timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
    if (input != null) child.stdin.write(input);
    child.stdin.end();
  });
}

test('v3.0.1 CLI hook-check, hook-watch (asyncRewake exit 2 + lockfile), install-hooks & zero-stderr --version', async () => {
  // Zero-stderr --version check
  const ver = spawnSync(process.execPath, [CLI_PATH, '--version'], { encoding: 'utf8' });
  assert.equal(ver.status, 0);
  assert.equal(ver.stdout.trim(), `agent-hub v${VERSION}`);
  assert.equal(ver.stderr, '', '--version must produce empty stderr');

  // hook-check fails open (exit 0) when Hub is offline
  const offlineCheck = await runChildAsync(
    ['--no-warnings', CLI_PATH, 'hook-check', '--client=claude', '--event=UserPromptSubmit', '--url=http://127.0.0.1:1'],
    { input: JSON.stringify({ session_id: 'off-1' }) },
  );
  assert.equal(offlineCheck.status, 0, 'hook-check must fail open with exit 0 when Hub is offline');
  assert.deepEqual(JSON.parse(offlineCheck.stdout.trim()), {});

  const ctx = await startWakeTestHub({ detectedClis: ['claude'], runnersEnabled: false });
  let watcher1 = null;
  try {
    // hook-check online: pulls unread @claude mention (async spawn so in-process Hub stays responsive)
    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@claude cli hook-check message' });
    const onlineCheck = await runChildAsync(
      ['--no-warnings', CLI_PATH, 'hook-check', '--client=claude', '--event=UserPromptSubmit', `--url=${ctx.url}`, `--data-dir=${ctx.dataDir}`],
      {
        input: JSON.stringify({ session_id: 'cli-sess-1', hook_event_name: 'UserPromptSubmit' }),
        env: { ...process.env, AGENT_HUB_TOKEN: ctx.token },
      },
    );
    assert.equal(onlineCheck.status, 0);
    const parsedCheck = JSON.parse(onlineCheck.stdout.trim());
    assert.equal(parsedCheck.hookSpecificOutput?.hookEventName, 'UserPromptSubmit');
    assert.match(parsedCheck.hookSpecificOutput?.additionalContext || '', /cli hook-check message/);

    // hook-watch: spawns watcher #1, verifies watcher #2 with same session_id exits 0 immediately (lockfile dedup),
    // then posts unread @claude mention and verifies watcher #1 writes stderr wake prompt and exits with code 2!
    const watchSession = `watch-${crypto.randomBytes(6).toString('hex')}`;
    watcher1 = spawn(
      process.execPath,
      [
        '--no-warnings',
        CLI_PATH,
        'hook-watch',
        '--agent=claude',
        `--session=${watchSession}`,
        `--url=${ctx.url}`,
        `--data-dir=${ctx.dataDir}`,
        '--timeout=15',
      ],
      {
        env: { ...process.env, AGENT_HUB_TOKEN: ctx.token },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );
    let w1Stderr = '';
    watcher1.stderr.setEncoding('utf8');
    watcher1.stderr.on('data', (d) => {
      w1Stderr += d;
    });

    // Wait for watcher1 to connect as push subscriber
    await waitFor(
      async () => {
        const r = await ctx.req('GET', '/api/agents/reachability');
        return r.json.agents.find((a) => a.id === 'claude')?.state === 'push';
      },
      { timeoutMs: 4000, label: 'hook-watch connected to SSE' },
    );

    // Duplicate watcher for same session must exit 0 immediately without replacing lock
    const dupWatcher = await runChildAsync(
      [
        '--no-warnings',
        CLI_PATH,
        'hook-watch',
        '--agent=claude',
        `--session=${watchSession}`,
        `--url=${ctx.url}`,
        `--data-dir=${ctx.dataDir}`,
        '--timeout=15',
      ],
      { env: { ...process.env, AGENT_HUB_TOKEN: ctx.token } },
    );
    assert.equal(dupWatcher.status, 0, 'duplicate hook-watch for same session_id must exit 0 immediately');

    // Post mention -> watcher1 must emit stderr wake prompt and exit with code 2!
    const w1ExitPromise = new Promise((resolve) => watcher1.once('exit', (code) => resolve(code)));
    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@claude wake idle session now' });
    const w1Code = await w1ExitPromise;
    watcher1 = null;
    assert.equal(w1Code, 2, `hook-watch must exit 2 to trigger Claude Code asyncRewake (got ${w1Code})`);
    assert.match(w1Stderr, /wake idle session now/);
    assert.match(w1Stderr, /hub_post/);

    // CLI install-hooks install & uninstall with --no-rewake and --home override
    const cliHome = makeTempDir('ahub-cli-hooks-');
    try {
      const instCli = await runChildAsync(
        ['--no-warnings', CLI_PATH, 'install-hooks', '--client=claude-code', '--no-rewake', `--home=${cliHome}`, `--url=${ctx.url}`, '--json'],
      );
      assert.equal(instCli.status, 0, `install-hooks failed: ${instCli.stderr}`);
      const instOut = JSON.parse(instCli.stdout.trim());
      assert.equal(instOut.installed, true);
      assert.equal(instOut.includeAsyncRewake, false);

      const unCli = await runChildAsync(
        ['--no-warnings', CLI_PATH, 'install-hooks', '--client=claude-code', '--uninstall', `--home=${cliHome}`, `--url=${ctx.url}`, '--json'],
      );
      assert.equal(unCli.status, 0);
      const unOut = JSON.parse(unCli.stdout.trim());
      assert.equal(unOut.installed, false);
      assert.ok(unOut.backup && fs.existsSync(unOut.backup));
    } finally {
      rmSafe(cliHome);
    }
  } finally {
    try {
      watcher1?.kill();
    } catch {
      /* ignore */
    }
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 9. v3.0.3 Shadow-Clone Protection, Kicked Managed Runner Guard & Fatal-Auth Circuit Breaker
// ---------------------------------------------------------------------------

test('v3.0.3 External MCP apps never auto-spawn -2 shadow clones or get stolen by codex-2, while explicit opt-in & manual wakeNow work', async () => {
  const ctx = await startWakeTestHub({
    detectedClis: ['claude', 'codex', 'kimi'],
    autoWakeGraceMs: 50,
    autoWakeCooldownMs: 0,
  });
  try {
    // Register real external MCP apps for claude (online) and codex (offline)
    await ctx.req('POST', '/api/agents', { agent: 'claude', display_name: 'Claude Desktop', client: 'claude-code', status: 'online' });
    await ctx.req('POST', '/api/agents', { agent: 'codex', display_name: 'Codex App', client: 'codex', status: 'offline' });

    // Reachability must be honest: external apps NEVER show state='auto_wake' unless per_agent[id] === true
    const reach1 = await ctx.req('GET', '/api/agents/reachability?channel=general');
    assert.equal(reach1.status, 200);
    const byId = new Map(reach1.json.agents.map((a) => [a.id, a]));
    assert.equal(byId.get('claude')?.external_app, true);
    assert.equal(byId.get('claude')?.status, 'online');
    assert.equal(byId.get('claude')?.state, 'listening');
    assert.equal(byId.get('claude')?.auto_wake, false);
    assert.match(byId.get('claude')?.detail || '', /won't spawn a duplicate CLI clone/i);

    assert.equal(byId.get('codex')?.external_app, true);
    assert.equal(byId.get('codex')?.status, 'offline');
    assert.equal(byId.get('codex')?.state, 'manual');
    assert.equal(byId.get('codex')?.auto_wake, false);
    assert.match(byId.get('codex')?.detail || '', /Wake via CLI/i);

    // Standalone cold CLI (kimi, no external app registered) STILL reports auto_wake
    assert.equal(byId.get('kimi')?.external_app, false);
    assert.equal(byId.get('kimi')?.state, 'auto_wake');
    assert.equal(byId.get('kimi')?.auto_wake, true);

    // Mention @claude, @claude-code, @codex, @codex-cli -> ZERO shadow -2 clones spawned!
    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@claude @claude-code check status' });
    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@codex @codex-cli review PR' });
    await sleep(220);
    assert.equal(ctx.createdSessions.length, 0, 'External MCP apps must NEVER auto-spawn shadow -2 CLI clones');
    assert.equal(ctx.hub.runtime.runner.listAgents().length, 0, 'No shadow managed runners created');

    // Explicit 1-click manual "Wake via CLI" (wakeNow) MUST still work on external claude!
    const manualWake = await ctx.req('POST', '/api/agents/claude/wake', { channel: 'general', text: 'Run CLI check' });
    assert.equal(manualWake.status, 200);
    assert.equal(manualWake.json.ok, true);
    assert.equal(manualWake.json.managed_id, 'claude-2');
    await waitFor(
      () => ctx.hub.db.readMessages({ channel: 'general', limit: 20 }).some((m) => m.sender === 'claude-2'),
      { label: 'manual wakeNow claude-2 reply' },
    );
    const claude2TurnsAfterManual = ctx.createdSessions
      .filter((s) => s.opts.config.id === 'claude-2')
      .reduce((n, s) => n + s.turns.length, 0);
    assert.equal(claude2TurnsAfterManual, 1);

    // Create a shadow managed runner `codex-2` (role: 'codex') alongside external `codex`
    const mkCodex2 = await ctx.req('POST', '/api/runner/agents', {
      id: 'codex-2',
      display_name: 'Codex Shadow',
      provider: 'codex',
      role: 'codex',
      enabled: true,
    });
    assert.equal(mkCodex2.status, 201);

    // Automatic @claude and @codex mentions MUST NOT be stolen by claude-2 or codex-2 when per_agent opt-in is unset!
    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@claude please answer in Desktop app' });
    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@codex please answer in Codex app' });
    await sleep(220);
    const claude2TurnsAfterMention = ctx.createdSessions
      .filter((s) => s.opts.config.id === 'claude-2')
      .reduce((n, s) => n + s.turns.length, 0);
    const codex2TurnsAfterMention = ctx.createdSessions
      .filter((s) => s.opts.config.id === 'codex-2')
      .reduce((n, s) => n + s.turns.length, 0);
    assert.equal(claude2TurnsAfterMention, claude2TurnsAfterManual, 'auto-created claude-2 must NOT steal @claude from external claude');
    assert.equal(codex2TurnsAfterMention, 0, 'codex-2 (role: codex) must NOT steal @codex from external codex');

    // Direct @codex-2 mention STILL reaches codex-2 directly
    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@codex-2 run directly' });
    await waitFor(
      () => ctx.hub.db.readMessages({ channel: 'general', limit: 30 }).some((m) => m.sender === 'codex-2'),
      { label: 'direct @codex-2 turn' },
    );

    // Explicit per_agent opt-in (`per_agent: { codex: true }`) enables automatic wake via codex-2 without creating codex-3
    await ctx.req('PUT', '/api/auto-wake', { per_agent: { codex: true } });
    const codex2TurnsBeforeOpt = ctx.createdSessions
      .filter((s) => s.opts.config.id === 'codex-2')
      .reduce((n, s) => n + s.turns.length, 0);
    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@codex opted-in wake' });
    await waitFor(
      () =>
        ctx.createdSessions
          .filter((s) => s.opts.config.id === 'codex-2')
          .reduce((n, s) => n + s.turns.length, 0) > codex2TurnsBeforeOpt,
      { label: 'opted-in @codex waking codex-2' },
    );
    assert.deepEqual(
      ctx.hub.runtime.runner.listAgents().map((a) => a.config.id).sort(),
      ['claude-2', 'codex-2'],
      'must not create codex-3',
    );
  } finally {
    await ctx.cleanup();
  }
});

test('v3.0.3 Kicked managed runner never wakes or re-enables on @claude, and fatalAuth opens circuit breaker on failure #1', async () => {
  let kimiFatalAuth = true;
  const ctx = await startWakeTestHub({
    detectedClis: ['claude', 'kimi'],
    autoWakeGraceMs: 50,
    autoWakeCooldownMs: 0,
    sessionBehavior: (provider, opts) => ({
      delayMs: 10,
      onTurn: () => {
        if (opts.config.id === 'kimi' && kimiFatalAuth) {
          return { ok: false, error: 'Not logged in · Please run /login' };
        }
        return { ok: true, text: `OK from ${opts.config.id}` };
      },
    }),
  });
  let sse = null;
  try {
    sse = openSseStream(`${ctx.url}/events`, { Cookie: ctx.cookie });
    await sse.ready;

    // Part A: Kicked managed runner `claude-2` in #general MUST NEVER wake or re-enable when @claude is mentioned
    await ctx.req('POST', '/api/agents', { agent: 'claude', display_name: 'Claude Ext', client: 'claude-code', status: 'online' });
    // Opt-in claude so shadow-clone guard doesn't mask the kicked-runner guard
    await ctx.req('PUT', '/api/auto-wake', { per_agent: { claude: true } });
    const wake1 = await ctx.req('POST', '/api/agents/claude/wake', { channel: 'general', text: 'boot claude-2' });
    assert.equal(wake1.status, 200);
    assert.equal(wake1.json.managed_id, 'claude-2');
    await waitFor(
      () => ctx.hub.db.readMessages({ channel: 'general', limit: 20 }).some((m) => m.sender === 'claude-2'),
      { label: 'claude-2 initial wake' },
    );

    // Disable and kick claude-2 in #general
    ctx.hub.runtime.runner.updateAgent('claude-2', { enabled: false });
    const kickRes = await ctx.req('POST', '/api/channels/general/members', { agent_id: 'claude-2', action: 'kick' });
    assert.equal(kickRes.status, 200);

    const claude2TurnsBefore = ctx.createdSessions
      .filter((s) => s.opts.config.id === 'claude-2')
      .reduce((n, s) => n + s.turns.length, 0);

    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@claude ping while claude-2 is kicked' });
    await sleep(220);

    const claude2TurnsAfter = ctx.createdSessions
      .filter((s) => s.opts.config.id === 'claude-2')
      .reduce((n, s) => n + s.turns.length, 0);
    assert.equal(claude2TurnsAfter, claude2TurnsBefore, 'kicked claude-2 must NEVER wake on @claude in #general');
    const claude2State = ctx.hub.runtime.runner.listAgents().find((a) => a.config.id === 'claude-2');
    assert.equal(claude2State?.config.enabled, false, 'kicked claude-2 must NEVER be re-enabled by Auto-Wake');
    assert.equal(
      ctx.hub.runtime.runner.listAgents().some((a) => a.config.id === 'claude-3'),
      false,
      'must NOT bypass kicked claude-2 by creating claude-3',
    );

    // Part B: End-to-end fatalAuth: true opens circuit breaker IMMEDIATELY on failure #1 (not 3!) and disables auto-created runner
    const reachEventsBefore = sse.events.filter((e) => e.event === 'reachability_updated').length;
    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@kimi trigger fatal auth on turn 1' });
    await waitFor(
      () => ctx.hub.autoWake.circuitOpen.get('kimi') === true,
      { timeoutMs: 3000, label: 'kimi fatalAuth circuit breaker opened on failure #1' },
    );

    const kimiTurnsAfter1 = ctx.createdSessions
      .filter((s) => s.opts.config.id === 'kimi')
      .reduce((n, s) => n + s.turns.length, 0);
    assert.equal(kimiTurnsAfter1, 1, 'circuit breaker must open immediately after 1 fatalAuth failure');
    assert.ok((ctx.hub.autoWake.consecutiveFailures.get('kimi') || 0) >= 3, 'consecutiveFailures set to threshold immediately');
    assert.equal(
      ctx.hub.runtime.runner.listAgents().find((a) => a.config.id === 'kimi')?.config.enabled,
      false,
      'fatalAuth must immediately disable auto-created runner',
    );
    await waitFor(
      () => sse.events.filter((e) => e.event === 'reachability_updated').length > reachEventsBefore,
      { label: 'reachability_updated broadcast after fatalAuth' },
    );

    // Reachability must report auth_paused: true, state: 'manual', and /login guidance
    const reachPaused = await ctx.req('GET', '/api/agents/reachability?channel=general');
    const kimiReach = reachPaused.json.agents.find((a) => a.id === 'kimi');
    assert.equal(kimiReach?.auth_paused, true);
    assert.equal(kimiReach?.circuit_open, true);
    assert.equal(kimiReach?.state, 'manual');
    assert.equal(kimiReach?.status, 'offline');
    assert.match(kimiReach?.detail || '', /\/login/);

    // Subsequent automatic mention is blocked immediately (zero extra turns!)
    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@kimi blocked after fatalAuth' });
    await sleep(180);
    const kimiTurnsBlocked = ctx.createdSessions
      .filter((s) => s.opts.config.id === 'kimi')
      .reduce((n, s) => n + s.turns.length, 0);
    assert.equal(kimiTurnsBlocked, 1, 'open fatalAuth circuit breaker must block automatic wakes');

    // Manual 1-click Wake after /login resets circuit breaker & auth_paused and recovers cleanly
    kimiFatalAuth = false;
    const recover = await ctx.req('POST', '/api/agents/kimi/wake', { channel: 'general', text: 'Retry after login' });
    assert.equal(recover.status, 200);
    assert.equal(recover.json.ok, true);
    await waitFor(
      () => ctx.hub.db.readMessages({ channel: 'general', limit: 30 }).some((m) => m.sender === 'kimi' && m.body.includes('OK from kimi')),
      { label: 'kimi recovery reply after manual wake' },
    );
  } finally {
    sse?.close();
    await ctx.cleanup();
  }
});

test('Batch 3 hardening: delivery receipts, unknown mentions, no duplicate bare-CLI reachability row, and @all managed isolation', async () => {
  const ctx = await startWakeTestHub({
    graceMs: 30,
    detectedClis: ['opencode', 'codex'],
    sessionBehavior: {
      onTurn: (_prompt, _n, session) => ({ ok: true, text: `Handled by ${session.opts.config.id}` }),
    },
  });
  try {
    // 1. Create a numbered managed runner for opencode (opencode-2) -> reachability must NOT show a duplicate phantom bare 'opencode' row
    const addOc = await ctx.req('POST', '/api/runner/agents', {
      id: 'opencode-2',
      provider: 'acp',
      preset: 'opencode',
      approvalMode: 'auto_safe',
    });
    assert.equal(addOc.status, 201);

    const reachRes = await ctx.req('GET', '/api/agents/reachability?channel=general');
    assert.equal(reachRes.status, 200);
    const ocManaged = reachRes.json.agents.find((a) => a.id === 'opencode-2');
    const ocPhantom = reachRes.json.agents.find((a) => a.id === 'opencode');
    assert.ok(ocManaged, 'managed opencode-2 appears in reachability');
    assert.equal(ocPhantom, undefined, 'bare CLI opencode is suppressed when managed opencode-2 already represents it');
    assert.ok(Array.isArray(ocManaged.cli_aliases) && ocManaged.cli_aliases.includes('opencode'));

    // 2. Posting with an unknown handle surfaces structured delivery.undelivered + warnings
    const unknownPost = await ctx.req('POST', '/api/messages', {
      channel: 'general',
      body: 'Hey @does-not-exist-xyz please check this',
    });
    assert.equal(unknownPost.status, 201);
    assert.ok(
      unknownPost.json.delivery?.undelivered?.some((u) => u.agent === 'does-not-exist-xyz'),
      'unknown mention appears in delivery.undelivered',
    );
    assert.ok(Array.isArray(unknownPost.json.warnings) && unknownPost.json.warnings.length > 0);

    // 3. Direct human mention to managed runner returns queued delivery receipt
    const okPost = await ctx.req('POST', '/api/messages', {
      channel: 'general',
      body: '@opencode-2 verify delivery receipt',
    });
    assert.equal(okPost.status, 201);
    assert.ok(
      okPost.json.delivery?.delivered?.some((d) => d.agent === 'opencode-2'),
      'direct mention reports opencode-2 in delivery.delivered',
    );
    await waitFor(
      () => ctx.hub.db.readMessages({ channel: 'general', limit: 30 }).some((m) => m.sender === 'opencode-2' && m.body.includes('Handled by opencode-2')),
      { label: 'opencode-2 reply' },
    );

    // 4. Managed runner posting "@all" must NOT wake other managed runners via @all broadcast
    const addCx = await ctx.req('POST', '/api/runner/agents', {
      id: 'codex-2',
      provider: 'codex',
      approvalMode: 'auto_safe',
    });
    assert.equal(addCx.status, 201);
    const cxTurnsBefore = ctx.createdSessions
      .filter((s) => s.opts.config.id === 'codex-2')
      .reduce((n, s) => n + s.turns.length, 0);

    await ctx.hub.runtime.postAndBroadcast({
      channel: 'general',
      sender: 'opencode-2',
      body: '@all status update from managed runner',
      wake: true,
    });
    await sleep(120);
    const cxTurnsAfter = ctx.createdSessions
      .filter((s) => s.opts.config.id === 'codex-2')
      .reduce((n, s) => n + s.turns.length, 0);
    assert.equal(cxTurnsAfter, cxTurnsBefore, 'managed runner @all must not wake other managed runners');
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 10. v3.3.0 Hard Pre-Edit File-Lease Enforcement (PreToolUse HTTP Hook) & Hooks Installer
// ---------------------------------------------------------------------------

test('v3.3.0 PreToolUse hard pre-edit file-lease enforcement for Claude Code (relative, Windows/POSIX absolute, subagents, owner/non-write/expired allow)', async () => {
  const ctx = await startWakeTestHub({ detectedClis: ['claude', 'codex'], runnersEnabled: false });
  try {
    // Seed exclusive leases for @codex (src/auth/**) and @claude (src/billing/**), plus shared lease for @codex (src/docs/**)
    const codexLease = await ctx.req('POST', '/api/claims', {
      scope_key: 'auth:core',
      target: 'Auth module',
      owner: 'codex',
      paths: ['src/auth/**'],
      mode: 'exclusive',
      ttl_minutes: 60,
    });
    assert.equal(codexLease.status, 200);
    assert.equal(codexLease.json.ok, true);

    const claudeLease = await ctx.req('POST', '/api/claims', {
      scope_key: 'billing:core',
      target: 'Billing module',
      owner: 'claude',
      paths: ['src/billing/**'],
      mode: 'exclusive',
      ttl_minutes: 60,
    });
    assert.equal(claudeLease.status, 200);

    const sharedLease = await ctx.req('POST', '/api/claims', {
      scope_key: 'docs:shared',
      target: 'Docs',
      owner: 'codex',
      paths: ['src/docs/**'],
      mode: 'shared',
      ttl_minutes: 60,
    });
    assert.equal(sharedLease.status, 200);

    // 1. Edit with relative path matching @codex's lease -> DENY
    const t0 = performance.now();
    const denyRel = await ctx.req(
      'POST',
      '/api/hooks/claude',
      {
        session_id: 'pre-1',
        hook_event_name: 'PreToolUse',
        tool_name: 'Edit',
        tool_input: { file_path: 'src/auth/tokens.mjs', old_string: 'a', new_string: 'b' },
      },
      { auth: false },
    );
    const elapsedMs = performance.now() - t0;
    assert.equal(denyRel.status, 200);
    assert.equal(denyRel.json.hookSpecificOutput?.hookEventName, 'PreToolUse');
    assert.equal(denyRel.json.hookSpecificOutput?.permissionDecision, 'deny');
    assert.match(denyRel.json.hookSpecificOutput?.permissionDecisionReason || '', /@codex/);
    assert.match(denyRel.json.hookSpecificOutput?.permissionDecisionReason || '', /src\/auth\/\*\*/);
    assert.match(denyRel.json.hookSpecificOutput?.permissionDecisionReason || '', /auth:core/);
    assert.match(denyRel.json.hookSpecificOutput?.permissionDecisionReason || '', /expires /);
    assert.ok(elapsedMs < 200, `PreToolUse lease check must be fast (took ${elapsedMs.toFixed(1)}ms)`);

    // 2. Write with Windows absolute path + Windows cwd -> DENY
    const denyWinAbs = await ctx.req(
      'POST',
      '/api/hooks/claude',
      {
        session_id: 'pre-1',
        hook_event_name: 'PreToolUse',
        tool_name: 'Write',
        cwd: 'C:\\repo',
        tool_input: { file_path: 'C:\\repo\\src\\auth\\tokens.mjs', content: 'export const x = 1;' },
      },
      { auth: false },
    );
    assert.equal(denyWinAbs.status, 200);
    assert.equal(denyWinAbs.json.hookSpecificOutput?.permissionDecision, 'deny');
    assert.match(denyWinAbs.json.hookSpecificOutput?.permissionDecisionReason || '', /@codex/);

    // 3. Edit with POSIX absolute path + POSIX cwd -> DENY
    const denyPosixAbs = await ctx.req(
      'POST',
      '/api/hooks/claude',
      {
        session_id: 'pre-1',
        hook_event_name: 'PreToolUse',
        tool_name: 'Edit',
        cwd: '/repo',
        tool_input: { file_path: '/repo/src/auth/tokens.mjs' },
      },
      { auth: false },
    );
    assert.equal(denyPosixAbs.status, 200);
    assert.equal(denyPosixAbs.json.hookSpecificOutput?.permissionDecision, 'deny');

    // 4. MultiEdit with edits[].file_path / edits[].path -> DENY
    const denyMulti = await ctx.req(
      'POST',
      '/api/hooks/claude',
      {
        session_id: 'pre-1',
        hook_event_name: 'PreToolUse',
        tool_name: 'MultiEdit',
        cwd: '/repo',
        tool_input: {
          edits: [
            { file_path: '/repo/src/unrelated.mjs' },
            { path: '/repo/src/auth/nested/jwt.mjs' },
          ],
        },
      },
      { auth: false },
    );
    assert.equal(denyMulti.status, 200);
    assert.equal(denyMulti.json.hookSpecificOutput?.permissionDecision, 'deny');

    // 5. NotebookEdit with notebook_path -> DENY
    const denyNotebook = await ctx.req(
      'POST',
      '/api/hooks/claude',
      {
        session_id: 'pre-1',
        hook_event_name: 'PreToolUse',
        tool_name: 'NotebookEdit',
        cwd: 'C:\\repo',
        tool_input: { notebook_path: 'C:\\repo\\src\\auth\\analysis.ipynb' },
      },
      { auth: false },
    );
    assert.equal(denyNotebook.status, 200);
    assert.equal(denyNotebook.json.hookSpecificOutput?.permissionDecision, 'deny');

    // 6. Workspace-matched cwd & non-default workspace lease (including omitted payload cwd matched via workspace cwd)
    ctx.hub.db.createWorkspace({ id: 'ws-core', name: 'Core Repo', cwd: 'C:\\projects\\core' });
    const wsClaim = ctx.hub.db.claimTarget({
      scope_key: 'core:pkg',
      workspace_id: 'ws-core',
      target: 'Core package',
      owner: 'codex',
      paths: ['packages/core/**'],
      ttl_minutes: 60,
    });
    assert.equal(wsClaim.ok, true);

    const denyWs = await ctx.req(
      'POST',
      '/api/hooks/claude',
      {
        session_id: 'pre-1',
        hook_event_name: 'PreToolUse',
        tool_name: 'Edit',
        cwd: 'C:\\projects\\core',
        tool_input: { file_path: 'C:\\projects\\core\\packages\\core\\index.mjs' },
      },
      { auth: false },
    );
    assert.equal(denyWs.status, 200);
    assert.equal(denyWs.json.hookSpecificOutput?.permissionDecision, 'deny');
    assert.match(denyWs.json.hookSpecificOutput?.permissionDecisionReason || '', /core:pkg/);

    // Non-default workspace with 0 conflicts falls back to 'default' leases too
    const denyWsDefaultFallback = await ctx.req(
      'POST',
      '/api/hooks/claude',
      {
        session_id: 'pre-1',
        hook_event_name: 'PreToolUse',
        tool_name: 'Edit',
        cwd: 'C:\\projects\\core',
        tool_input: { file_path: 'C:\\projects\\core\\src\\auth\\tokens.mjs' },
      },
      { auth: false },
    );
    assert.equal(denyWsDefaultFallback.status, 200);
    assert.equal(denyWsDefaultFallback.json.hookSpecificOutput?.permissionDecision, 'deny');
    assert.match(denyWsDefaultFallback.json.hookSpecificOutput?.permissionDecisionReason || '', /auth:core/);

    // 7. Claude Code subagent (agent_id: 'sub-1') is STILL denied on @codex's leased file!
    const denySubagent = await ctx.req(
      'POST',
      '/api/hooks/claude',
      {
        session_id: 'pre-1',
        agent_id: 'sub-1',
        hook_event_name: 'PreToolUse',
        tool_name: 'Edit',
        cwd: 'C:\\repo',
        tool_input: { file_path: 'C:\\repo\\src\\auth\\tokens.mjs' },
      },
      { auth: false },
    );
    assert.equal(denySubagent.status, 200);
    assert.equal(denySubagent.json.hookSpecificOutput?.hookEventName, 'PreToolUse');
    assert.equal(denySubagent.json.hookSpecificOutput?.permissionDecision, 'deny');
    assert.match(denySubagent.json.hookSpecificOutput?.permissionDecisionReason || '', /@codex/);

    // 8. Same owner (@claude) editing @claude's own lease is ALLOWED ({}) and touches presence
    const allowOwn = await ctx.req(
      'POST',
      '/api/hooks/claude',
      {
        session_id: 'pre-1',
        hook_event_name: 'PreToolUse',
        tool_name: 'Edit',
        cwd: '/repo',
        tool_input: { file_path: '/repo/src/billing/invoice.mjs' },
      },
      { auth: false },
    );
    assert.equal(allowOwn.status, 200);
    assert.deepEqual(allowOwn.json, {});
    const claudeAgent = ctx.hub.db.getAgent('claude');
    assert.equal(claudeAgent?.status, 'working');
    assert.equal(claudeAgent?.client, 'claude-code');

    // 9. Shared lease allows edit ({}), non-write tools (Read, Grep, Bash) return {} immediately
    const allowShared = await ctx.req(
      'POST',
      '/api/hooks/claude',
      {
        session_id: 'pre-1',
        hook_event_name: 'PreToolUse',
        tool_name: 'Write',
        tool_input: { file_path: 'src/docs/readme.md' },
      },
      { auth: false },
    );
    assert.deepEqual(allowShared.json, {});

    for (const tool_name of ['Read', 'Grep', 'Bash']) {
      const nonWrite = await ctx.req(
        'POST',
        '/api/hooks/claude',
        {
          session_id: 'pre-1',
          hook_event_name: 'PreToolUse',
          tool_name,
          tool_input: { file_path: 'src/auth/tokens.mjs', path: 'src/auth/tokens.mjs' },
        },
        { auth: false },
      );
      assert.equal(nonWrite.status, 200);
      assert.deepEqual(nonWrite.json, {}, `non-write tool ${tool_name} must always return {}`);
    }

    // 10. Expired lease allows edit ({})
    const expiredIso = new Date(Date.now() - 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    ctx.hub.db.db.prepare('UPDATE claims SET expires_at = ? WHERE scope_key = ?').run(expiredIso, 'auth:core');

    const allowExpired = await ctx.req(
      'POST',
      '/api/hooks/claude',
      {
        session_id: 'pre-1',
        hook_event_name: 'PreToolUse',
        tool_name: 'Edit',
        cwd: 'C:\\repo',
        tool_input: { file_path: 'C:\\repo\\src\\auth\\tokens.mjs' },
      },
      { auth: false },
    );
    assert.equal(allowExpired.status, 200);
    assert.deepEqual(allowExpired.json, {}, 'expired exclusive lease must not block PreToolUse edits');
  } finally {
    await ctx.cleanup();
  }
});

test('v3.3.0 applyHooksConfig & getHooksStatus install/uninstall PreToolUse lease guard and preserve user PreToolUse hooks', () => {
  const fakeHome = makeTempDir('ahub-pretool-hooks-');
  try {
    const claudeDir = path.join(fakeHome, '.claude');
    const settingsPath = path.join(claudeDir, 'settings.json');
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(
      settingsPath,
      `${JSON.stringify(
        {
          hooks: {
            PreToolUse: [
              {
                matcher: 'Bash',
                hooks: [{ type: 'command', command: 'echo', args: ['user-pretool-guard'] }],
              },
            ],
          },
        },
        null,
        2,
      )}\n`,
      'utf8',
    );

    // Before install: leaseGuardInstalled is false
    const before = getHooksStatus({ homeDir: fakeHome });
    assert.equal(before.clients['claude-code'].installed, false);
    assert.equal(before.clients['claude-code'].leaseGuardInstalled, false);

    // Install Claude Code hooks -> registers PreToolUse with Edit|Write|MultiEdit|NotebookEdit matcher
    const inst = applyHooksConfig({
      client: 'claude-code',
      action: 'install',
      hubUrl: 'http://127.0.0.1:18790',
      homeDir: fakeHome,
      includeAsyncRewake: false,
    });
    assert.equal(inst.ok, true);
    assert.equal(inst.installed, true);
    assert.equal(inst.leaseGuardInstalled, true);
    assert.equal(inst.clients['claude-code'].installed, true);
    assert.equal(inst.clients['claude-code'].leaseGuardInstalled, true);
    assert.ok(inst.clients['claude-code'].events.includes('PreToolUse'));

    const settingsInstalled = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    assert.equal(settingsInstalled.hooks.PreToolUse.length, 2, 'user PreToolUse + Agent Hub PreToolUse both present');
    assert.equal(settingsInstalled.hooks.PreToolUse[0].matcher, 'Bash');
    assert.equal(settingsInstalled.hooks.PreToolUse[0].hooks[0].args[0], 'user-pretool-guard');
    assert.equal(settingsInstalled.hooks.PreToolUse[1].matcher, 'Edit|Write|MultiEdit|NotebookEdit');
    assert.equal(settingsInstalled.hooks.PreToolUse[1].hooks[0].type, 'http');
    assert.equal(settingsInstalled.hooks.PreToolUse[1].hooks[0].url, 'http://127.0.0.1:18790/api/hooks/claude');

    const statusAfterInstall = getHooksStatus({ homeDir: fakeHome });
    assert.equal(statusAfterInstall.clients['claude-code'].leaseGuardInstalled, true);

    // Re-install is idempotent (no duplicate PreToolUse entry)
    const reinst = applyHooksConfig({
      client: 'claude-code',
      action: 'install',
      hubUrl: 'http://127.0.0.1:18790',
      homeDir: fakeHome,
      includeAsyncRewake: false,
    });
    assert.equal(reinst.changed, false);
    assert.equal(JSON.parse(fs.readFileSync(settingsPath, 'utf8')).hooks.PreToolUse.length, 2);

    // Uninstall removes Agent Hub's PreToolUse entry while preserving the user's Bash PreToolUse hook
    const uninst = applyHooksConfig({
      client: 'claude-code',
      action: 'uninstall',
      hubUrl: 'http://127.0.0.1:18790',
      homeDir: fakeHome,
    });
    assert.equal(uninst.ok, true);
    assert.equal(uninst.installed, false);
    assert.equal(uninst.leaseGuardInstalled, false);
    assert.equal(uninst.clients['claude-code'].installed, false);
    assert.equal(uninst.clients['claude-code'].leaseGuardInstalled, false);

    const settingsUninstalled = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    assert.equal(settingsUninstalled.hooks.PreToolUse.length, 1);
    assert.equal(settingsUninstalled.hooks.PreToolUse[0].matcher, 'Bash');
    assert.equal(settingsUninstalled.hooks.PreToolUse[0].hooks[0].args[0], 'user-pretool-guard');
    assert.equal(settingsUninstalled.hooks.PostToolUse, undefined);

    const statusAfterUninstall = getHooksStatus({ homeDir: fakeHome });
    assert.equal(statusAfterUninstall.clients['claude-code'].leaseGuardInstalled, false);
  } finally {
    rmSafe(fakeHome);
  }
});

// ---------------------------------------------------------------------------
// 11. v3.4.0 Worktree-Aware PreToolUse Lock Scoping
// ---------------------------------------------------------------------------

test('v3.4.0 PreToolUse worktree-aware lock scoping: same worktree denies, isolated worktrees do not block each other', async () => {
  const ctx = await startWakeTestHub({ detectedClis: ['claude', 'codex'], runnersEnabled: false });
  try {
    // 1. Lease on 'main' (empty worktree defaults to 'main')
    const mainLease = ctx.hub.db.claimTarget({
      scope_key: 'wt:main-auth',
      target: 'Main Auth',
      owner: 'codex',
      paths: ['src/auth/**'],
      mode: 'exclusive',
      ttl_minutes: 60,
    });
    assert.equal(mainLease.ok, true);

    // 2. Lease scoped to isolated Hub worktree 'hub:codex-billing'
    const hubLease = ctx.hub.db.claimTarget({
      scope_key: 'wt:hub-billing',
      target: 'Hub Billing',
      owner: 'codex',
      paths: ['src/billing/**'],
      mode: 'exclusive',
      worktree: 'hub:codex-billing',
      ttl_minutes: 60,
    });
    assert.equal(hubLease.ok, true);
    assert.equal(hubLease.claim.worktree, 'hub:codex-billing');

    // 3. Lease scoped to isolated Runner worktree 'runner:codex'
    const runnerLease = ctx.hub.db.claimTarget({
      scope_key: 'wt:runner-jobs',
      target: 'Runner Jobs',
      owner: 'codex',
      paths: ['src/jobs/**'],
      mode: 'exclusive',
      worktree: 'runner:codex',
      ttl_minutes: 60,
    });
    assert.equal(runnerLease.ok, true);
    assert.equal(runnerLease.claim.worktree, 'runner:codex');

    const callPreTool = (cwd, filePath) =>
      ctx.req(
        'POST',
        '/api/hooks/claude',
        {
          session_id: 'pre-wt-1',
          hook_event_name: 'PreToolUse',
          tool_name: 'Edit',
          cwd,
          tool_input: { file_path: filePath },
        },
        { auth: false },
      );

    // Case A: Both on 'main' -> DENY
    const mainVsMain = await callPreTool('C:\\repo', 'C:\\repo\\src\\auth\\tokens.mjs');
    assert.equal(mainVsMain.status, 200);
    assert.equal(mainVsMain.json.hookSpecificOutput?.permissionDecision, 'deny');

    // Case B: Caller in isolated hub worktree vs 'main' lease -> ALLOW
    const hubVsMain = await callPreTool(
      'C:\\repo\\.agent-hub-worktrees\\claude-auth',
      'C:\\repo\\.agent-hub-worktrees\\claude-auth\\src\\auth\\tokens.mjs',
    );
    assert.equal(hubVsMain.status, 200);
    assert.deepEqual(hubVsMain.json, {}, 'isolated hub worktree must not be blocked by main lease');

    // Case C: Caller in isolated runner worktree vs 'main' lease -> ALLOW
    const runnerVsMain = await callPreTool(
      '/data/runners/claude/worktree',
      '/data/runners/claude/worktree/src/auth/tokens.mjs',
    );
    assert.equal(runnerVsMain.status, 200);
    assert.deepEqual(runnerVsMain.json, {}, 'isolated runner worktree must not be blocked by main lease');

    // Case D: Caller on 'main' vs isolated hub worktree lease -> ALLOW
    const mainVsHub = await callPreTool('C:\\repo', 'C:\\repo\\src\\billing\\pay.mjs');
    assert.equal(mainVsHub.status, 200);
    assert.deepEqual(mainVsHub.json, {}, 'main worktree must not be blocked by isolated hub worktree lease');

    // Case E: Caller in DIFFERENT hub worktree vs 'hub:codex-billing' lease -> ALLOW
    const diffHub = await callPreTool(
      'C:\\repo\\.agent-hub-worktrees\\claude-billing',
      'src/billing/pay.mjs',
    );
    assert.equal(diffHub.status, 200);
    assert.deepEqual(diffHub.json, {}, 'separate isolated hub worktrees must not block each other');

    // Case F: Caller in SAME hub worktree ('hub:codex-billing') -> DENY
    const sameHub = await callPreTool(
      'C:\\repo\\.agent-hub-worktrees\\codex-billing',
      'C:\\repo\\.agent-hub-worktrees\\codex-billing\\src\\billing\\pay.mjs',
    );
    assert.equal(sameHub.status, 200);
    assert.equal(sameHub.json.hookSpecificOutput?.permissionDecision, 'deny');
    assert.match(sameHub.json.hookSpecificOutput?.permissionDecisionReason || '', /hub:codex-billing/);

    // Case G: Caller in SAME hub worktree (mixed case + nested subdir) -> DENY
    const sameHubNested = await callPreTool(
      'C:\\repo\\.AGENT-HUB-WORKTREES\\Codex-Billing\\src',
      'src/billing/pay.mjs',
    );
    assert.equal(sameHubNested.status, 200);
    assert.equal(sameHubNested.json.hookSpecificOutput?.permissionDecision, 'deny');

    // Case H: Caller in DIFFERENT runner worktree vs 'runner:codex' lease -> ALLOW
    const diffRunner = await callPreTool('/data/runners/claude/worktree', 'src/jobs/worker.mjs');
    assert.equal(diffRunner.status, 200);
    assert.deepEqual(diffRunner.json, {}, 'separate runner worktrees must not block each other');

    // Case I: Caller in SAME runner worktree ('runner:codex') -> DENY
    const sameRunner = await callPreTool('/data/runners/codex/worktree', 'src/jobs/worker.mjs');
    assert.equal(sameRunner.status, 200);
    assert.equal(sameRunner.json.hookSpecificOutput?.permissionDecision, 'deny');
    assert.match(sameRunner.json.hookSpecificOutput?.permissionDecisionReason || '', /runner:codex/);
  } finally {
    await ctx.cleanup();
  }
});
