/**
 * Agent Hub v3.0.2 — Per-Channel AI Roster, Only Invited Policy & Safe @all Test Suite
 *
 * Covers:
 *  1. @all NEVER cold-wakes uninvited detected local CLIs (even with all 8 local CLIs detected)
 *  2. Kicking an agent in #general excludes it from @all, blocks Auto-Wake on direct @mention,
 *     blocks managed runner dispatch (including role-alias codex-2), stops active runs & grace timers
 *     in #general, AND does NOT affect #other-room
 *  3. Adding an agent (action: 'add') enables it in #general (including @all & Auto-Wake) + reset
 *  4. Only-invited policy (PUT /api/channels/general/members/policy { restricted: true }) restricts
 *     @all, Auto-Wake, waiters, and managed runners strictly to explicit members + SSE broadcasts
 *  5. GET /api/agents/reachability?channel=general returns exact per-agent membership + channel_roster
 *  6. Auto-Wake reuses existing managed runners for (provider, role) instead of spawning -2/-3 duplicates
 *  7. Backward-compatible SQLite migration preserving existing data + owner auth + v3.0.2 CLI parity
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { VERSION } from '../src/config.mjs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { LOCAL_CLI_CATALOG } from '../src/auto-wake.mjs';
import { HubDB } from '../src/db.mjs';
import { createHubServer } from '../src/server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const CLI_PATH = path.join(ROOT_DIR, 'cli.mjs');

function makeTempDir(prefix = 'ahub-roster-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmSafe(dir) {
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 });
  } catch {
    /* ignore late Windows handle release */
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

class FakeRunnerSession extends EventEmitter {
  constructor(provider, opts, behavior = {}) {
    super();
    this.provider = provider;
    this.opts = opts;
    this.behavior = behavior;
    this.alive = true;
    this.persistent = true;
    this.turns = [];
    this.interruptedCount = 0;
    this.pendingTimers = new Set();
  }

  sendTurn(prompt) {
    this.turns.push(prompt);
    const delayMs = typeof this.behavior.delayMs === 'function' ? this.behavior.delayMs(prompt, this) : (this.behavior.delayMs ?? 15);
    const t = setTimeout(() => {
      this.pendingTimers.delete(t);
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
        usage: { input_tokens: 12, output_tokens: 6 },
      });
    }, delayMs);
    this.pendingTimers.add(t);
  }

  interrupt() {
    this.interruptedCount += 1;
    for (const t of [...this.pendingTimers]) {
      clearTimeout(t);
      this.pendingTimers.delete(t);
    }
    setImmediate(() => {
      if (!this.alive) return;
      this.emit('turn_end', { ok: false, resultText: '', error: 'interrupted' });
    });
    return true;
  }

  stop() {
    this.alive = false;
    for (const t of [...this.pendingTimers]) {
      clearTimeout(t);
      this.pendingTimers.delete(t);
    }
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

async function startRosterHub(extraOpts = {}) {
  const dataDir = extraOpts.dataDir || makeTempDir('ahub-roster-data-');
  const rootDir = extraOpts.rootDir || makeTempDir('ahub-roster-root-');
  const token = extraOpts.token || `rostertok_${crypto.randomBytes(12).toString('hex')}`;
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

  const detectedSet = new Set(
    extraOpts.detectedClis || ['claude', 'codex', 'gemini', 'agy', 'opencode', 'qwen', 'kimi', 'copilot'],
  );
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
    token,
    bridgeEnabled: false,
    runnersEnabled: extraOpts.runnersEnabled ?? true,
    runnerSessionFactory: sessionFactory,
    autoWakeDetectCliTools: extraOpts.autoWakeDetectCliTools || detectCliTools,
    autoWakeGraceMs: extraOpts.autoWakeGraceMs ?? 70,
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
    token,
    cookie,
    url: baseUrl,
    createdSessions,
    req,
    async cleanup() {
      await hub.close();
      if (!extraOpts.dataDir) rmSafe(dataDir);
      if (!extraOpts.rootDir) rmSafe(rootDir);
    },
  };
}

// ---------------------------------------------------------------------------
// 1. @all NEVER auto-wakes uninvited detected local CLIs
// ---------------------------------------------------------------------------

test('v3.0.2 @all NEVER auto-wakes uninvited detected local CLIs (even with seeded placeholders & 8 CLIs)', async () => {
  const ctx = await startRosterHub({
    seed: true,
    detectedClis: ['claude', 'codex', 'gemini', 'agy', 'opencode', 'qwen', 'kimi', 'copilot'],
    autoWakeGraceMs: 50,
  });
  try {
    // Check GET /api/channels/general/members upfront: 0 effective_all, all 8 CLIs available
    const before = await ctx.req('GET', '/api/channels/general/members');
    assert.equal(before.status, 200);
    assert.equal(before.json.ok, true);
    assert.equal(before.json.channel, 'general');
    assert.equal(before.json.restricted, false);
    assert.deepEqual(before.json.members, []);
    assert.deepEqual(before.json.kicked, []);
    assert.deepEqual(before.json.effective_all, [], 'uninvited cold CLIs and placeholders must NOT be in effective_all');
    assert.equal(before.json.available.length, 8);

    // Post @all via body AND via explicit to:['all']
    const post1 = await ctx.req('POST', '/api/messages', { channel: 'general', body: '@all quick status check' });
    assert.equal(post1.status, 201);
    assert.deepEqual(post1.json.message.delivered_to, [], 'uninvited cold CLIs/placeholders must not receive @all delivery');

    const post2 = await ctx.req('POST', '/api/messages', { channel: 'general', to: ['all'], body: 'explicit to all ping' });
    assert.equal(post2.status, 201);

    // Wait well past grace_ms: ZERO sessions spawned, ZERO managed runners created!
    await sleep(220);
    assert.equal(ctx.createdSessions.length, 0, '@all must NEVER cold-boot uninvited detected CLIs');
    assert.equal(ctx.hub.runtime.runner.listAgents().length, 0, '@all must NEVER auto-create runners for uninvited CLIs');

    // Direct DB helper check matches exact contract
    assert.equal(
      ctx.hub.db.isAgentAllowedInChannel('general', 'kimi', { workspaceId: 'default', isBroadcastAll: true, isAutoWakePool: true }),
      false,
      'isAgentAllowedInChannel must block uninvited auto-wake pool on @all',
    );
    assert.equal(
      ctx.hub.db.isAgentAllowedInChannel('general', 'kimi', { workspaceId: 'default', isBroadcastAll: false, isAutoWakePool: true }),
      true,
      'direct @kimi on unrestricted non-kicked channel remains allowed',
    );
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 2. Kicking an agent in #general isolates #general without affecting #other-room
// ---------------------------------------------------------------------------

test('v3.0.2 Kicking an agent excludes it from @all, blocks Auto-Wake & managed runners in #general, stops active runs, and leaves #other-room untouched', async () => {
  const ctx = await startRosterHub({
    detectedClis: ['claude', 'codex', 'kimi'],
    autoWakeGraceMs: 60,
    sessionBehavior: (provider, opts) => ({
      delayMs: (prompt) => (prompt.includes('LONG_RUNNING_GENERAL') ? 2500 : 20),
      onTurn: (prompt, turn) => ({
        ok: true,
        text: `Reply from ${opts.config.id} (turn ${turn})`,
      }),
    }),
  });
  let sse = null;
  let waitAcGeneral = null;
  let waitAcOther = null;
  try {
    sse = openSseStream(`${ctx.url}/events`, { Cookie: ctx.cookie });
    await sse.ready;

    // Create #other-room
    const mkRoom = await ctx.req('POST', '/api/channels', { name: 'other-room', topic: 'Second room' });
    assert.equal(mkRoom.status, 201);

    // Create a managed runner `codex-2` with role 'codex' AND a managed runner `claude`
    const r1 = await ctx.req('POST', '/api/runner/agents', {
      id: 'codex-2',
      display_name: 'Codex Two',
      provider: 'codex',
      role: 'codex',
      enabled: true,
    });
    assert.equal(r1.status, 201);
    const r2 = await ctx.req('POST', '/api/runner/agents', {
      id: 'claude',
      display_name: 'Claude',
      provider: 'claude',
      role: 'claude',
      enabled: true,
    });
    assert.equal(r2.status, 201);

    // Register external waiter agent `cursor`
    await ctx.req('POST', '/api/agents', { agent: 'cursor', display_name: 'Cursor', client: 'cursor', status: 'online' });

    // Owner auth check: non-owner token cannot kick or update policy
    const unauthKick = await ctx.req(
      'POST',
      '/api/channels/general/members',
      { agent_id: 'kimi', action: 'kick' },
      { asOwner: false },
    );
    assert.equal(unauthKick.status, 403, 'non-owner must be rejected from POST /api/channels/:ch/members');

    // Start a long-running turn for `claude` in #general, then kick `claude` mid-run -> must interrupt cleanly!
    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@claude LONG_RUNNING_GENERAL task' });
    await waitFor(
      () => ctx.hub.runtime.runner.agents.get('claude')?.current?.channel === 'general',
      { label: 'claude active run in general' },
    );
    const claudeSess = ctx.createdSessions.find((s) => s.opts.config.id === 'claude');
    assert.ok(claudeSess, 'claude session created');

    const kickClaude = await ctx.req('POST', '/api/channels/general/members', {
      agent_id: 'claude',
      action: 'kick',
      stop_active_run: true,
    });
    assert.equal(kickClaude.status, 200);
    assert.equal(kickClaude.json.ok, true);
    assert.ok(kickClaude.json.kicked.includes('claude'));
    assert.equal(kickClaude.json.stopped_run?.interrupted, true, 'active run in #general must be interrupted on kick');
    assert.equal(claudeSess.interruptedCount >= 1, true, 'session interrupt() must be invoked');

    // Also kick `kimi` (detected cold CLI) and `codex` (role alias for `codex-2`) and `cursor` (external waiter) from #general
    const kickKimi = await ctx.req('POST', '/api/channels/general/members', { agent_id: 'kimi', action: 'kick' });
    assert.equal(kickKimi.status, 200);
    const kickCodex = await ctx.req('POST', '/api/channels/general/members', { agent_id: 'codex', action: 'kick' });
    assert.equal(kickCodex.status, 200);
    const kickCursor = await ctx.req('POST', '/api/channels/general/members', { agent_id: 'cursor', action: 'kick' });
    assert.equal(kickCursor.status, 200);

    // Check channel_members_updated & reachability_updated SSE events fired
    await waitFor(
      () =>
        sse.events.some((e) => e.event === 'channel_members_updated' && e.data?.channel === 'general' && e.data.kicked?.includes('kimi')) &&
        sse.events.some((e) => e.event === 'reachability_updated' && e.data?.channel_roster?.channel === 'general'),
      { label: 'SSE channel_members_updated & reachability_updated' },
    );

    // Check effective_all in #general is empty (claude, codex/codex-2, cursor, kimi all kicked),
    // while #other-room STILL includes claude, codex-2, cursor!
    const genMembers = await ctx.req('GET', '/api/channels/general/members');
    assert.deepEqual(genMembers.json.effective_all, [], 'all kicked agents + role alias codex-2 must be excluded from #general effective_all');
    assert.deepEqual(genMembers.json.kicked, ['claude', 'codex', 'cursor', 'kimi']);

    const otherMembers = await ctx.req('GET', '/api/channels/other-room/members');
    assert.deepEqual(otherMembers.json.kicked, []);
    assert.ok(otherMembers.json.effective_all.includes('claude'));
    assert.ok(otherMembers.json.effective_all.includes('codex-2'));
    assert.ok(otherMembers.json.effective_all.includes('cursor'));

    // Start a hub_wait waiter for `cursor` across ALL channels (channel=null)
    const latestBefore = ctx.hub.db.getLatestSeq();
    waitAcGeneral = new AbortController();
    const cursorWaitPromise = fetch(`${ctx.url}/api/wait?agent=cursor&since_seq=${latestBefore}&timeout=2`, {
      headers: { Authorization: `Bearer ${ctx.token}` },
      signal: waitAcGeneral.signal,
    }).then((r) => r.json());
    await waitFor(() => ctx.hub.runtime.getActiveWaiters().has('cursor'), { label: 'cursor waiter registered' });

    const claudeTurnsBefore = claudeSess.turns.length;

    // Post @all AND direct @kimi, @claude, @codex-2, @cursor in #general -> NONE should wake or reply!
    const pAll = await ctx.req('POST', '/api/messages', { channel: 'general', body: '@all nobody kicked should hear this' });
    assert.equal(pAll.status, 201);
    assert.deepEqual(pAll.json.message.delivered_to, []);

    const pDirect = await ctx.req('POST', '/api/messages', {
      channel: 'general',
      body: '@kimi @claude @codex-2 @cursor direct mentions while kicked',
    });
    assert.equal(pDirect.status, 201);
    assert.deepEqual(pDirect.json.message.delivered_to, []);

    await sleep(220);
    assert.equal(claudeSess.turns.length, claudeTurnsBefore, 'kicked managed runner claude must NOT run in #general');
    assert.equal(
      ctx.createdSessions.filter((s) => s.opts.config.id === 'codex-2').length,
      0,
      'role-aliased codex-2 must NOT run in #general when codex is kicked',
    );
    assert.equal(
      ctx.createdSessions.filter((s) => s.opts.config.id === 'kimi').length,
      0,
      'kicked kimi must NOT auto-wake on direct @kimi in #general',
    );
    // cursor waiter must STILL be waiting (did NOT wake on #general messages)
    assert.equal(ctx.hub.runtime.getActiveWaiters().has('cursor'), true, 'kicked cursor waiter must NOT wake for #general');

    // Now post in #other-room -> cursor waiter, claude, codex-2, AND kimi Auto-Wake MUST ALL work normally!
    await ctx.req('POST', '/api/messages', { channel: 'other-room', body: '@all hello other room' });
    const cursorWaitOut = await cursorWaitPromise;
    assert.equal(cursorWaitOut.woke, true, 'cursor waiter MUST still wake for @all in #other-room');
    assert.equal(cursorWaitOut.messages[0].channel, 'other-room');

    await waitFor(
      () => {
        const msgs = ctx.hub.db.readMessages({ channel: 'other-room', limit: 20 });
        return msgs.some((m) => m.sender === 'claude') && msgs.some((m) => m.sender === 'codex-2');
      },
      { label: 'claude and codex-2 replying in #other-room' },
    );

    // Direct @kimi in #other-room must auto-wake kimi cleanly!
    await ctx.req('POST', '/api/messages', { channel: 'other-room', body: '@kimi wake in other room' });
    await waitFor(
      () => ctx.hub.db.readMessages({ channel: 'other-room', limit: 30 }).some((m) => m.sender === 'kimi'),
      { label: 'kimi auto-waking in #other-room' },
    );

    // Verify kicking a running agent in #general does NOT interrupt an active run in #other-room!
    const otherSlow = await ctx.req('POST', '/api/messages', { channel: 'other-room', body: '@claude LONG_RUNNING_GENERAL in other' });
    assert.equal(otherSlow.status, 201);
    await waitFor(
      () => ctx.hub.runtime.runner.agents.get('claude')?.current?.channel === 'other-room',
      { label: 'claude active in #other-room' },
    );
    const interruptsBefore = claudeSess.interruptedCount;
    const stopRes = ctx.hub.runtime.runner.stopChannelRunsForAgent('claude', 'general');
    assert.equal(stopRes.interrupted, false, 'stopChannelRunsForAgent(general) must NOT interrupt run in #other-room');
    assert.equal(claudeSess.interruptedCount, interruptsBefore);
  } finally {
    waitAcGeneral?.abort();
    waitAcOther?.abort();
    sse?.close();
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 3 & 4 & 5. Add member, Restricted (Only invited) mode, & Reachability contract
// ---------------------------------------------------------------------------

test('v3.0.2 Adding an agent enables @all & Auto-Wake; restricted=true limits strictly to invited members; reachability reports membership + channel_roster', async () => {
  const ctx = await startRosterHub({
    detectedClis: ['claude', 'codex', 'kimi', 'qwen'],
    autoWakeGraceMs: 60,
  });
  let sse = null;
  let codexWaitAc = null;
  try {
    sse = openSseStream(`${ctx.url}/events`, { Cookie: ctx.cookie });
    await sse.ready;

    // Register external connected agent `codex` (listening via hub_wait)
    await ctx.req('POST', '/api/agents', { agent: 'codex', display_name: 'Codex', client: 'codex', status: 'online' });

    // Add `kimi` explicitly to #general, and kick `qwen` from #general
    const addKimi = await ctx.req('POST', '/api/channels/general/members', { agent_id: 'kimi', action: 'add' });
    assert.equal(addKimi.status, 200);
    assert.deepEqual(addKimi.json.members, ['kimi']);
    assert.ok(addKimi.json.effective_all.includes('kimi'), 'explicitly added kimi must be in effective_all');
    assert.ok(addKimi.json.effective_all.includes('codex'), 'connected codex in unrestricted channel is in effective_all');
    assert.ok(!addKimi.json.effective_all.includes('claude'), 'uninvited cold CLI claude must NOT be in effective_all');

    const kickQwen = await ctx.req('POST', '/api/channels/general/members', { agent_id: 'qwen', action: 'kick' });
    assert.equal(kickQwen.status, 200);

    // Check channel list exposes members_restricted, member_count, kicked_count
    const chList = await ctx.req('GET', '/api/channels');
    const genCh = chList.json.channels.find((c) => c.name === 'general');
    assert.equal(genCh.members_restricted, false);
    assert.equal(genCh.member_count, 1);
    assert.equal(genCh.kicked_count, 1);

    // Check GET /api/agents/reachability?channel=general contract!
    const reach1 = await ctx.req('GET', '/api/agents/reachability?channel=general');
    assert.equal(reach1.status, 200);
    assert.deepEqual(reach1.json.channel_roster, {
      channel: 'general',
      workspace_id: 'default',
      restricted: false,
      members: ['kimi'],
      kicked: ['qwen'],
    });
    const byId1 = new Map(reach1.json.agents.map((a) => [a.id, a]));
    assert.equal(byId1.get('kimi')?.membership, 'member');
    assert.equal(byId1.get('qwen')?.membership, 'kicked');
    assert.equal(byId1.get('claude')?.membership, 'default');
    assert.equal(byId1.get('codex')?.membership, 'default');

    // Post @all in #general -> MUST auto-wake `kimi` (explicit member), and MUST NOT wake `claude` or `qwen`!
    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@all hello invited kimi' });
    await waitFor(
      () => ctx.hub.db.readMessages({ channel: 'general', limit: 20 }).some((m) => m.sender === 'kimi'),
      { label: 'explicitly added kimi waking on @all' },
    );
    await sleep(160);
    assert.equal(
      ctx.createdSessions.filter((s) => s.opts.config.id === 'claude').length,
      0,
      'uninvited claude must NOT auto-wake on @all',
    );
    assert.equal(
      ctx.createdSessions.filter((s) => s.opts.config.id === 'qwen').length,
      0,
      'kicked qwen must NOT auto-wake on @all',
    );

    // Now turn ON Only invited mode (restricted: true)
    const unauthPolicy = await ctx.req(
      'PUT',
      '/api/channels/general/members/policy',
      { restricted: true },
      { asOwner: false },
    );
    assert.equal(unauthPolicy.status, 403, 'non-owner must be blocked from PUT /api/channels/:ch/members/policy');

    const badPolicy = await ctx.req('PUT', '/api/channels/general/members/policy', { restricted: 'yes' });
    assert.equal(badPolicy.status, 400, 'non-boolean restricted must return 400');

    const policyOn = await ctx.req('PUT', '/api/channels/general/members/policy', { restricted: true });
    assert.equal(policyOn.status, 200);
    assert.equal(policyOn.json.restricted, true);
    assert.deepEqual(policyOn.json.members, ['kimi']);
    assert.deepEqual(policyOn.json.effective_all, ['kimi'], 'restricted=true must limit effective_all strictly to invited members');

    const reach2 = await ctx.req('GET', '/api/agents/reachability?channel=general');
    assert.equal(reach2.json.channel_roster.restricted, true);

    // Start a hub_wait waiter for `codex` (NOT invited in restricted #general)
    const seqBeforeRestricted = ctx.hub.db.getLatestSeq();
    codexWaitAc = new AbortController();
    const codexWait = fetch(`${ctx.url}/api/wait?agent=codex&since_seq=${seqBeforeRestricted}&timeout=1`, {
      headers: { Authorization: `Bearer ${ctx.token}` },
      signal: codexWaitAc.signal,
    }).then((r) => r.json());
    await waitFor(() => ctx.hub.runtime.getActiveWaiters().has('codex'), { label: 'codex waiter registered' });

    const kimiMsgsBefore = ctx.hub.db.readMessages({ channel: 'general', limit: 30 }).filter((m) => m.sender === 'kimi').length;

    // Post @all AND direct @claude in restricted #general:
    // - kimi (invited member) MUST respond
    // - codex (connected waiter, NOT invited) MUST NOT receive @all
    // - claude (detected CLI, NOT invited) MUST NOT auto-wake even on direct @claude!
    const restrictedAll = await ctx.req('POST', '/api/messages', { channel: 'general', body: '@all restricted ping' });
    assert.equal(restrictedAll.status, 201);
    assert.deepEqual(restrictedAll.json.message.delivered_to.map((d) => d.agent), ['kimi']);

    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@claude direct mention while uninvited in restricted room' });

    await waitFor(
      () =>
        ctx.hub.db.readMessages({ channel: 'general', limit: 30 }).filter((m) => m.sender === 'kimi').length >=
        kimiMsgsBefore + 1,
      { label: 'invited kimi responding in restricted room' },
    );

    const codexWaitResult = await codexWait;
    assert.equal(codexWaitResult.woke, false, 'uninvited codex must NOT receive @all in restricted room');
    assert.equal(
      ctx.createdSessions.filter((s) => s.opts.config.id === 'claude').length,
      0,
      'uninvited claude must NOT auto-wake on direct @claude in restricted room',
    );

    // Test action: 'reset' removes override row cleanly
    const resetQwen = await ctx.req('POST', '/api/channels/general/members', { agent_id: 'qwen', action: 'reset' });
    assert.equal(resetQwen.status, 200);
    assert.deepEqual(resetQwen.json.kicked, []);
    const reach3 = await ctx.req('GET', '/api/agents/reachability?channel=general');
    assert.equal(reach3.json.agents.find((a) => a.id === 'qwen')?.membership, 'default');
  } finally {
    codexWaitAc?.abort();
    sse?.close();
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 6. Auto-Wake reuses existing managed runner for (provider, role) — zero -3 duplicates
// ---------------------------------------------------------------------------

test('v3.0.2 Auto-Wake reuses existing managed runner for (provider, role) instead of spawning claude-3/codex-3 duplicates', async () => {
  const ctx = await startRosterHub({
    detectedClis: ['claude', 'codex'],
    autoWakeGraceMs: 50,
  });
  try {
    // External `codex` and `claude` already hold the base handles in DB
    await ctx.req('POST', '/api/agents', { agent: 'codex', display_name: 'Codex Ext', client: 'codex', status: 'online' });
    await ctx.req('POST', '/api/agents', { agent: 'claude', display_name: 'Claude Ext', client: 'claude-code', status: 'online' });

    // Existing managed runners `codex-2` (provider:'codex', role:'codex') and `claude-2` (provider:'claude', role:'claude')
    const mkCodex2 = await ctx.req('POST', '/api/runner/agents', {
      id: 'codex-2',
      display_name: 'Codex Managed',
      provider: 'codex',
      role: 'codex',
      enabled: true,
    });
    assert.equal(mkCodex2.status, 201);

    const mkClaude2 = await ctx.req('POST', '/api/runner/agents', {
      id: 'claude-2',
      display_name: 'Claude Managed',
      provider: 'claude',
      role: 'claude',
      enabled: true,
    });
    assert.equal(mkClaude2.status, 201);

    assert.deepEqual(
      ctx.hub.runtime.runner.listAgents().map((a) => a.config.id).sort(),
      ['claude-2', 'codex-2'],
    );

    // Without per_agent opt-in, external codex & claude own those handles:
    // codex-2 and claude-2 MUST NOT steal @codex/@claude mentions!
    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@codex check build without opt-in' });
    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@claude review diff without opt-in' });
    await sleep(180);
    assert.equal(
      ctx.createdSessions.filter((s) => s.opts.config.id === 'codex-2' || s.opts.config.id === 'claude-2').length,
      0,
      'shadow managed runners must NOT steal mentions from external MCP apps without explicit opt-in',
    );

    // With explicit per_agent opt-in, Auto-Wake fires after grace_ms and MUST reuse codex-2 and claude-2
    // without creating codex-3 or claude-3!
    await ctx.req('PUT', '/api/auto-wake', { per_agent: { codex: true, claude: true } });
    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@codex check build' });
    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@claude review diff' });

    await waitFor(
      () => {
        const msgs = ctx.hub.db.readMessages({ channel: 'general', limit: 20 });
        return msgs.some((m) => m.sender === 'codex-2') && msgs.some((m) => m.sender === 'claude-2');
      },
      { label: 'codex-2 and claude-2 reused by auto-wake' },
    );

    const runnerIdsAfter = ctx.hub.runtime.runner.listAgents().map((a) => a.config.id).sort();
    assert.deepEqual(
      runnerIdsAfter,
      ['claude-2', 'codex-2'],
      `Auto-Wake must reuse existing (provider, role) runners instead of creating duplicates; got ${runnerIdsAfter.join(', ')}`,
    );

    // Manual wakeNow on @codex must also reuse codex-2
    const codexRepliesBefore = ctx.hub.db.readMessages({ channel: 'general', limit: 30 }).filter((m) => m.sender === 'codex-2').length;
    const wakeRes = await ctx.req('POST', '/api/agents/codex/wake', { channel: 'general', text: 'manual check' });
    assert.equal(wakeRes.status, 200);
    assert.equal(wakeRes.json.managed_id, 'codex-2');
    await waitFor(
      () =>
        ctx.hub.db.readMessages({ channel: 'general', limit: 30 }).filter((m) => m.sender === 'codex-2').length >=
        codexRepliesBefore + 1,
      { label: 'manual wakeNow codex-2 reply' },
    );
    assert.deepEqual(
      ctx.hub.runtime.runner.listAgents().map((a) => a.config.id).sort(),
      ['claude-2', 'codex-2'],
    );
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 7. Backward-compatible SQLite migration + pending grace cancel on kick + CLI version
// ---------------------------------------------------------------------------

test('v3.0.2 Backward-compatible migration preserves live data, kick cancels pending grace timer, and CLI reports the current version with empty stderr', async () => {
  // 1. CLI --version parity check
  const ver = spawnSync(process.execPath, [CLI_PATH, '--version'], { encoding: 'utf8' });
  assert.equal(ver.status, 0);
  assert.equal(ver.stdout.trim(), `agent-hub v${VERSION}`);
  assert.equal(ver.stderr, '', '--version must emit zero stderr');

  // 2. Simulate a pre-v3.0.2 SQLite DB without `channel_members` table or `channels.members_restricted` column
  const dir = makeTempDir('ahub-roster-mig-');
  const dbPath = path.join(dir, 'hub.sqlite');
  try {
    const raw = new DatabaseSync(dbPath);
    raw.exec(`
      CREATE TABLE workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        cwd TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        archived INTEGER NOT NULL DEFAULT 0
      );
      INSERT INTO workspaces VALUES ('default', 'Default', '', '', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 0);
      CREATE TABLE channels (
        name TEXT PRIMARY KEY,
        topic TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL DEFAULT 'system',
        created_at TEXT NOT NULL,
        archived INTEGER NOT NULL DEFAULT 0,
        workspace_id TEXT NOT NULL DEFAULT 'default',
        display_name TEXT NOT NULL DEFAULT ''
      );
      INSERT INTO channels VALUES ('general', 'Preserved topic', 'human', '2026-01-01T00:00:00Z', 0, 'default', '');
    `);
    raw.close();

    const db = new HubDB(dbPath);
    try {
      const ch = db.getChannel('general');
      assert.equal(ch.topic, 'Preserved topic', 'existing channel row preserved across migration');
      assert.equal(ch.members_restricted, false, 'members_restricted defaults to false');
      assert.equal(ch.member_count, 0);
      assert.equal(ch.kicked_count, 0);

      const r1 = db.setChannelMember('general', '@Kimi', 'add');
      assert.deepEqual(r1.members, ['kimi']);
      const r2 = db.setChannelMembersRestricted('general', true);
      assert.equal(r2.restricted, true);
      assert.equal(db.getChannel('general').members_restricted, true);
      assert.equal(db.getChannel('general').member_count, 1);
    } finally {
      db.close();
    }
  } finally {
    rmSafe(dir);
  }

  // 3. Kicking during grace window immediately cancels pending Auto-Wake timer!
  const ctx = await startRosterHub({
    detectedClis: ['kimi'],
    autoWakeGraceMs: 400,
  });
  let sse = null;
  try {
    sse = openSseStream(`${ctx.url}/events`, { Cookie: ctx.cookie });
    await sse.ready;

    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@kimi enter grace window' });
    await waitFor(
      () => sse.events.some((e) => e.event === 'auto_wake_status' && e.data?.agent === 'kimi' && e.data?.phase === 'grace'),
      { label: 'kimi entering grace phase' },
    );

    const kick = await ctx.req('POST', '/api/channels/general/members', { agent_id: 'kimi', action: 'kick' });
    assert.equal(kick.status, 200);
    assert.equal(kick.json.wake_cancelled, true, 'kick must cancel pending auto-wake timer');

    await waitFor(
      () =>
        sse.events.some(
          (e) => e.event === 'auto_wake_status' && e.data?.agent === 'kimi' && e.data?.phase === 'cancelled' && e.data?.reason === 'kicked',
        ),
      { label: 'kimi auto_wake_status cancelled with reason kicked' },
    );

    await sleep(500);
    assert.equal(ctx.createdSessions.length, 0, 'cancelled wake must never spawn a session');
  } finally {
    sse?.close();
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 8. Verifier regression tests: retired runners never leak & restricted role-alias parity
// ---------------------------------------------------------------------------

test('v3.0.2 Deleted/retired managed runners never leak into reachability/members/effective_all, and restricted=true never fires uninvited role-alias runners', async () => {
  const ctx = await startRosterHub({
    detectedClis: ['claude', 'codex'],
    autoWakeGraceMs: 60,
  });
  try {
    // Seed external `claude` & `codex` + managed runner `codex-2` (role: 'codex')
    await ctx.req('POST', '/api/agents', { agent: 'claude', display_name: 'Claude Ext', client: 'claude-code', status: 'online' });
    await ctx.req('POST', '/api/agents', { agent: 'codex', display_name: 'Codex Ext', client: 'codex', status: 'online' });
    const mk = await ctx.req('POST', '/api/runner/agents', {
      id: 'codex-2',
      display_name: 'Codex Two',
      provider: 'codex',
      role: 'codex',
      enabled: true,
    });
    assert.equal(mk.status, 201);

    // Part A: Restricted (`Only invited`) mode with members=['claude', 'codex'] (NOT 'codex-2')
    assert.equal((await ctx.req('POST', '/api/channels/general/members', { agent_id: 'claude', action: 'add' })).status, 200);
    assert.equal((await ctx.req('POST', '/api/channels/general/members', { agent_id: 'codex', action: 'add' })).status, 200);
    const pol = await ctx.req('PUT', '/api/channels/general/members/policy', { restricted: true });
    assert.equal(pol.status, 200);
    assert.deepEqual(pol.json.effective_all, ['claude', 'codex'], 'effective_all must exclude uninvited codex-2');

    // Post @all AND direct @codex-2 in restricted #general -> codex-2 MUST NOT fire (neither via RunnerManager nor AutoWake)
    const msgAll = await ctx.req('POST', '/api/messages', { channel: 'general', body: '@all restricted check with external codex' });
    assert.equal(msgAll.status, 201);
    assert.deepEqual(msgAll.json.message.delivered_to.map((d) => d.agent).sort(), ['claude', 'codex']);

    const msgDirect = await ctx.req('POST', '/api/messages', { channel: 'general', body: '@codex-2 direct while uninvited' });
    assert.equal(msgDirect.status, 201);

    await sleep(220);
    assert.equal(
      ctx.createdSessions.filter((s) => s.opts.config.id === 'codex-2').length,
      0,
      'uninvited codex-2 must NOT fire on @all or direct mention when restricted=true and only external codex is invited',
    );

    // Explicitly inviting codex-2 enables it in effective_all and allows @all dispatch
    const addCodex2 = await ctx.req('POST', '/api/channels/general/members', { agent_id: 'codex-2', action: 'add' });
    assert.equal(addCodex2.status, 200);
    assert.deepEqual(addCodex2.json.effective_all, ['claude', 'codex', 'codex-2']);
    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@all now codex-2 is invited' });
    await waitFor(
      () => ctx.hub.db.readMessages({ channel: 'general', limit: 30 }).some((m) => m.sender === 'codex-2'),
      { label: 'explicitly invited codex-2 replying in restricted room' },
    );

    // Part B: Delete managed runner `codex-2` -> must disappear completely from reachability, available, members, and effective_all!
    assert.equal((await ctx.req('PUT', '/api/channels/general/members/policy', { restricted: false })).status, 200);
    const delRes = await ctx.req('DELETE', '/api/runner/agents/codex-2');
    assert.equal(delRes.status, 200);

    const reachAfter = await ctx.req('GET', '/api/agents/reachability?channel=general');
    assert.equal(reachAfter.status, 200);
    assert.equal(
      reachAfter.json.agents.some((a) => a.id === 'codex-2'),
      false,
      'deleted/retired codex-2 must NOT appear in GET /api/agents/reachability',
    );
    assert.equal(
      reachAfter.json.channel_roster.members.includes('codex-2'),
      false,
      'deleted/retired codex-2 must be purged from channel_roster.members',
    );

    const membersAfter = await ctx.req('GET', '/api/channels/general/members');
    assert.equal(membersAfter.status, 200);
    assert.equal(
      membersAfter.json.available.some((a) => (typeof a === 'string' ? a : a.id) === 'codex-2'),
      false,
      'deleted codex-2 must NOT appear in members.available',
    );
    assert.equal(membersAfter.json.effective_all.includes('codex-2'), false, 'deleted codex-2 must NOT appear in members.effective_all');
    assert.equal(membersAfter.json.members.includes('codex-2'), false, 'deleted codex-2 must NOT appear in members.members');
    assert.equal(membersAfter.json.kicked.includes('codex-2'), false, 'deleted codex-2 must NOT appear in members.kicked');

    const postAfterDel = await ctx.req('POST', '/api/messages', { channel: 'general', body: '@all after deleting codex-2' });
    assert.equal(postAfterDel.status, 201);
    assert.equal(
      (postAfterDel.json.message.delivered_to || []).some((d) => d.agent === 'codex-2'),
      false,
      'deleted codex-2 must NOT receive @all deliveries',
    );
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 9. v3.0.3 Offline @all Hygiene, Enriched /members Payload, /kick-offline & /only-online
// ---------------------------------------------------------------------------

test('v3.0.3 @all skips offline non-invited agents, enriched /members exposes offline_count, and kick-offline & only-online work end-to-end', async () => {
  const ctx = await startRosterHub({
    detectedClis: ['claude', 'codex', 'kimi'],
    autoWakeGraceMs: 250,
  });
  let sse = null;
  let waiterAc = null;
  try {
    sse = openSseStream(`${ctx.url}/events`, { Cookie: ctx.cookie });
    await sse.ready;

    // Seed active external apps: online, working, idle (10 min ago), active waiter (offline in DB but on /api/wait), and explicitly invited offline
    await ctx.req('POST', '/api/agents', { agent: 'claude', display_name: 'Claude Ext', client: 'claude-code', status: 'online' });
    await ctx.req('POST', '/api/agents', { agent: 'codex', display_name: 'Codex Ext', client: 'codex', status: 'working' });
    await ctx.req('POST', '/api/agents', { agent: 'idle-ext', display_name: 'Idle Ext', client: 'cursor', status: 'online' });
    const tenMinAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    ctx.hub.db.db.prepare('UPDATE agents SET last_seen = ? WHERE id = ?').run(tenMinAgo, 'idle-ext');

    await ctx.req('POST', '/api/agents', { agent: 'waiter-ext', display_name: 'Waiter Ext', client: 'mcp', status: 'offline' });
    await ctx.req('POST', '/api/agents', { agent: 'invited-offline', display_name: 'Invited Off', client: 'mcp', status: 'offline' });
    assert.equal(
      (await ctx.req('POST', '/api/channels/general/members', { agent_id: 'invited-offline', action: 'add' })).status,
      200,
    );

    // Seed stale offline historical agents (declared offline + stale > 30min last_seen)
    await ctx.req('POST', '/api/agents', { agent: 'ghost-1', display_name: 'Ghost 1', client: 'mcp', status: 'offline' });
    await ctx.req('POST', '/api/agents', { agent: 'ghost-2', display_name: 'Ghost 2', client: 'mcp', status: 'offline' });
    await ctx.req('POST', '/api/agents', { agent: 'stale-old', display_name: 'Stale Old', client: 'mcp', status: 'online' });
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    ctx.hub.db.db.prepare('UPDATE agents SET last_seen = ? WHERE id = ?').run(twoHoursAgo, 'stale-old');

    // Seed 1 enabled managed runner + 1 disabled managed runner
    assert.equal(
      (
        await ctx.req('POST', '/api/runner/agents', {
          id: 'live-runner',
          display_name: 'Live Runner',
          provider: 'claude',
          role: 'builder',
          enabled: true,
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await ctx.req('POST', '/api/runner/agents', {
          id: 'dead-runner',
          display_name: 'Dead Runner',
          provider: 'codex',
          role: 'old-runner',
          enabled: false,
        })
      ).status,
      201,
    );

    // Start active hub_wait waiter for waiter-ext
    const latestSeq = ctx.hub.db.getLatestSeq();
    waiterAc = new AbortController();
    const waiterPromise = fetch(`${ctx.url}/api/wait?agent=waiter-ext&since_seq=${latestSeq}&timeout=10`, {
      headers: { Authorization: `Bearer ${ctx.token}` },
      signal: waiterAc.signal,
    }).catch(() => null);
    await waitFor(() => ctx.hub.runtime.getActiveWaiters().has('waiter-ext'), { label: 'waiter-ext registered' });

    // 1. Verify enriched GET /api/channels/general/members payload & offline_count
    const membersBefore = await ctx.req('GET', '/api/channels/general/members');
    assert.equal(membersBefore.status, 200);
    assert.equal(membersBefore.json.offline_count, 4, 'kickable offline count = ghost-1, ghost-2, stale-old, dead-runner');
    assert.ok(Array.isArray(membersBefore.json.available));
    const availById = new Map(membersBefore.json.available.map((a) => [a.id, a]));
    assert.equal(availById.get('claude')?.external_app, true);
    assert.equal(availById.get('claude')?.managed, false);
    assert.equal(availById.get('claude')?.online, true);
    assert.equal(availById.get('claude')?.status, 'online');
    assert.equal(availById.get('claude')?.auth_paused, false);
    assert.ok(availById.get('claude')?.last_seen);

    assert.equal(availById.get('ghost-1')?.external_app, true);
    assert.equal(availById.get('ghost-1')?.online, false);
    assert.equal(availById.get('ghost-1')?.status, 'offline');

    assert.equal(availById.get('live-runner')?.managed, true);
    assert.equal(availById.get('live-runner')?.external_app, false);
    assert.equal(availById.get('live-runner')?.online, true);

    assert.equal(availById.get('dead-runner')?.managed, true);
    assert.equal(availById.get('dead-runner')?.online, false);
    assert.equal(availById.get('dead-runner')?.status, 'offline');

    // effective_all must include online/working/idle/waiting/invited/enabled-runner and EXCLUDE offline non-invited agents
    const eff = membersBefore.json.effective_all;
    for (const expected of ['claude', 'codex', 'idle-ext', 'invited-offline', 'live-runner', 'waiter-ext']) {
      assert.ok(eff.includes(expected), `effective_all must include ${expected}`);
    }
    for (const excluded of ['ghost-1', 'ghost-2', 'stale-old', 'dead-runner', 'kimi']) {
      assert.ok(!eff.includes(excluded), `effective_all must exclude ${excluded}`);
    }

    // 2. Verify @all postMessage delivery skips offline non-invited agents!
    const allPost = await ctx.req('POST', '/api/messages', { channel: 'general', body: '@all hygiene check' });
    assert.equal(allPost.status, 201);
    const deliveredIds = (allPost.json.message.delivered_to || []).map((d) => d.agent).sort();
    for (const expected of ['claude', 'codex', 'idle-ext', 'invited-offline', 'live-runner', 'waiter-ext']) {
      assert.ok(deliveredIds.includes(expected), `@all delivered_to must include ${expected}; got ${deliveredIds.join(',')}`);
    }
    for (const excluded of ['ghost-1', 'ghost-2', 'stale-old', 'kimi']) {
      assert.ok(!deliveredIds.includes(excluded), `@all delivered_to must skip offline/cold ${excluded}`);
    }

    // Verify HubDB.getEffectiveChannelMembers matches
    const dbEff = ctx.hub.db.getEffectiveChannelMembers('general', { activeWaiters: ctx.hub.runtime.getActiveWaiters() });
    for (const excluded of ['ghost-1', 'ghost-2', 'stale-old', 'dead-runner']) {
      assert.ok(!dbEff.includes(excluded), `db.getEffectiveChannelMembers must exclude ${excluded}`);
    }
    for (const expected of ['claude', 'codex', 'idle-ext', 'invited-offline', 'live-runner']) {
      assert.ok(dbEff.includes(expected), `db.getEffectiveChannelMembers must include ${expected}`);
    }

    // 3. Owner-only auth check on bulk roster endpoints
    assert.equal(
      (await ctx.req('POST', '/api/channels/general/members/kick-offline', {}, { asOwner: false })).status,
      403,
      'non-owner must be rejected from POST /kick-offline',
    );
    assert.equal(
      (await ctx.req('POST', '/api/channels/general/members/only-online', {}, { asOwner: false })).status,
      403,
      'non-owner must be rejected from POST /only-online',
    );

    // 4. POST /api/channels/general/members/kick-offline kicks all 4 offline non-invited agents in 1 click!
    const kickOff = await ctx.req('POST', '/api/channels/general/members/kick-offline', {});
    assert.equal(kickOff.status, 200);
    assert.equal(kickOff.json.ok, true);
    assert.equal(kickOff.json.channel, 'general');
    assert.deepEqual(kickOff.json.kicked, ['dead-runner', 'ghost-1', 'ghost-2', 'stale-old']);
    assert.deepEqual(kickOff.json.roster.kicked, ['dead-runner', 'ghost-1', 'ghost-2', 'stale-old']);
    assert.equal(kickOff.json.offline_count, 0);
    assert.ok(kickOff.json.reachability?.agents);

    await waitFor(
      () =>
        sse.events.some((e) => e.event === 'channel_roster_updated' && e.data?.channel === 'general' && e.data.offline_count === 0) &&
        sse.events.some((e) => e.event === 'channel_members_updated' && e.data?.channel === 'general' && e.data.offline_count === 0),
      { label: 'SSE channel_roster_updated & channel_members_updated after kick-offline' },
    );

    // Idempotent second call kicks 0 additional agents
    const kickOffAgain = await ctx.req('POST', '/api/channels/general/members/kick-offline', {});
    assert.equal(kickOffAgain.status, 200);
    assert.deepEqual(kickOffAgain.json.kicked, []);
    assert.equal(kickOffAgain.json.offline_count, 0);

    // 5. POST /api/channels/:name/members/only-online locks a room strictly to currently active/online AIs & cancels disallowed wakes
    assert.equal((await ctx.req('POST', '/api/channels', { name: 'clean-room', topic: 'Online only' })).status, 201);
    // Start a pending auto-wake grace timer for uninvited cold CLI `kimi` in #clean-room
    await ctx.req('POST', '/api/messages', { channel: 'clean-room', body: '@kimi enter grace before only-online' });
    await waitFor(
      () => sse.events.some((e) => e.event === 'auto_wake_status' && e.data?.channel === 'clean-room' && e.data?.agent === 'kimi' && e.data?.phase === 'grace'),
      { label: 'kimi entering grace in #clean-room' },
    );

    const onlyOnline = await ctx.req('POST', '/api/channels/clean-room/members/only-online', {});
    assert.equal(onlyOnline.status, 200);
    assert.equal(onlyOnline.json.ok, true);
    assert.equal(onlyOnline.json.restricted, true);
    assert.equal(onlyOnline.json.roster.restricted, true);
    assert.equal(onlyOnline.json.offline_count, 0, 'only-online restricted channel must report offline_count: 0');
    const cleanMembers = await ctx.req('GET', '/api/channels/clean-room/members');
    assert.equal(cleanMembers.status, 200);
    assert.equal(cleanMembers.json.restricted, true);
    assert.equal(cleanMembers.json.offline_count, 0, 'GET /members on restricted channel must report offline_count: 0');
    for (const expected of ['claude', 'codex', 'idle-ext', 'live-runner']) {
      assert.ok(onlyOnline.json.invited.includes(expected), `only-online must invite ${expected}`);
      assert.ok(onlyOnline.json.members.includes(expected), `only-online members must include ${expected}`);
    }
    for (const excluded of ['ghost-1', 'ghost-2', 'stale-old', 'dead-runner', 'invited-offline', 'kimi']) {
      assert.ok(!onlyOnline.json.invited.includes(excluded), `only-online must NOT invite ${excluded}`);
    }

    // Disallowed pending kimi wake must have been cancelled!
    await waitFor(
      () =>
        sse.events.some(
          (e) =>
            e.event === 'auto_wake_status' &&
            e.data?.channel === 'clean-room' &&
            e.data?.agent === 'kimi' &&
            e.data?.phase === 'cancelled' &&
            e.data?.reason === 'channel_restricted',
        ),
      { label: 'kimi grace timer cancelled by only-online' },
    );

    await sleep(320);
    assert.equal(
      ctx.createdSessions.filter((s) => s.opts.config.id === 'kimi').length,
      0,
      'kimi must never spawn after only-online restricted #clean-room',
    );

    const cleanAll = await ctx.req('POST', '/api/messages', { channel: 'clean-room', body: '@all clean room check' });
    assert.equal(cleanAll.status, 201);
    assert.deepEqual(
      (cleanAll.json.message.delivered_to || []).map((d) => d.agent).sort(),
      onlyOnline.json.members,
    );

    waiterAc.abort();
    await waiterPromise;
  } finally {
    waiterAc?.abort();
    sse?.close();
    await ctx.cleanup();
  }
});
