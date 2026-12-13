import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { parseBusMarkdown } from '../src/bridge.mjs';
import { VERSION, acquireStartupLock, extractMentions, loadConfig, rotateLogIfLarge } from '../src/config.mjs';
import { DEFAULT_FILE_LEASE_TTL_MINUTES, HubDB, LEASE_RENEW_FLOOR_MINUTES, buildSafeFtsQuery } from '../src/db.mjs';
import { renderMarkdown } from '../src/public/assets/markdown.js';
import { parseAgyModelsOutput, parseCodexModelListResult } from '../src/runners/cli-tools.mjs';
import { resolveCommand } from '../src/runners/env.mjs';
import { classifyTurnError } from '../src/runners/manager.mjs';
import { normalizeAgentConfig } from '../src/runners/schema.mjs';
import { RunnerStore } from '../src/runners/store.mjs';
import { planUserMcp, readAgyServerMap, readCodexMcp, readOpenCodeMcp } from '../src/runners/user-mcp.mjs';
import { createHubServer, isMainModule, stripWindowsVerbatimPrefix } from '../src/server.mjs';

test('channel deletion exports the same messages it removes while another writer is active', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-channel-export-'));
  const file = path.join(dir, 'room.sqlite');
  const room = new HubDB(file);
  const other = new HubDB(file);
  t.after(() => {
    other.close();
    room.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  room.ensureChannel('art');
  room.postMessage({ channel: 'art', sender: 'artist', body: 'Saved sketch' });
  other.db.exec('PRAGMA busy_timeout = 0');
  const exportChannel = room.exportChannel.bind(room);
  room.exportChannel = (name) => {
    const snapshot = exportChannel(name);
    assert.throws(() => other.postMessage({ channel: name, sender: 'artist', body: 'Late sketch' }), /locked|busy/i);
    return snapshot;
  };
  assert.throws(() => room.deleteChannel('art', { exportDir: file }));
  assert.equal(room.readMessages({ channel: 'art' }).length, 1);
  const result = room.deleteChannel('art', { exportDir: dir });
  assert.equal(result.messages, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(result.exportPath, 'utf8')).messages.map(m => m.body), ['Saved sketch']);
  assert.equal(room.deleteChannel('art', { exportDir: dir }), null);
});

test('owner memory filters the room and audience before limiting results', () => {
  const db = new HubDB(':memory:');
  try {
    db.ensureChannel('art');
    db.ensureChannel('general');
    const note = db.saveMemory({ scope: 'room', channel: 'art', content: 'Draft caption' });
    db.saveMemory({ scope: 'room', channel: 'general', content: 'Draft layout' });
    db.saveMemory({ scope: 'shared', content: 'Draft schedule' });
    for (const query of ['', 'Draft']) {
      const results = db.recallMemory({ all: true, channel: 'art', scope: 'room', query, limit: 1 });
      assert.deepEqual(results.map((n) => n.id), [note.id]);
    }
  } finally {
    db.close();
  }
});

test('config layering respects preset, config file, and opt-in bridge defaults', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-cfg-'));
  try {
    const cfgPath = path.join(tmp, 'custom.json');
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        hubName: 'Team Desk',
        preset: 'security',
        port: 19001,
        aliases: { mybot: 'reviewer' },
      }),
      'utf8',
    );
    const cfg = loadConfig({ dataDir: path.join(tmp, 'data'), configPath: cfgPath });
    assert.equal(cfg.hubName, 'Team Desk');
    assert.equal(cfg.preset, 'security');
    assert.equal(cfg.port, 19001);
    assert.equal(cfg.aliases.mybot, 'reviewer');
    assert.equal(cfg.bridge.enabled, false, 'Bridge must stay disabled unless explicitly configured with a dir');

    const defaultCfg = loadConfig({ dataDir: path.join(tmp, 'data2'), configPath: path.join(tmp, 'missing.json') });
    assert.equal(defaultCfg.preset, 'general');
    assert.ok(defaultCfg.channels.some((c) => c.name === 'work'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('extractMentions resolves dynamic roster, aliases, @all, and ignores code blocks', () => {
  const body = 'Check `@claude` in code:\n```\n@codex inside fence\n```\nReal ping for @reviewer and @antigravity!';
  const { mentions, mentionAll } = extractMentions(body, [], {
    knownAgents: [{ id: 'reviewer' }, { id: 'gemini' }, { id: 'human' }],
    defaultHuman: 'human',
  });
  assert.equal(mentionAll, false);
  assert.deepEqual(mentions.sort(), ['gemini', 'reviewer']);

  const allRes = extractMentions('Heads up @all', [], {
    knownAgents: [{ id: 'claude' }, { id: 'codex' }, { id: 'human' }, { id: 'system' }],
    defaultHuman: 'human',
  });
  assert.equal(allRes.mentionAll, true);
  assert.deepEqual(allRes.mentions.sort(), ['claude', 'codex']);
});

test('HubDB FTS5 search handles multi-word and punctuation-heavy queries safely', () => {
  const db = new HubDB(':memory:');
  try {
    assert.equal(buildSafeFtsQuery('C++ #191 E:\\work\\file.ts'), '"C++"* AND "#191"* AND "E:\\work\\file.ts"*');
    db.postMessage({ channel: 'work', sender: 'claude', subject: 'Parser fix', body: 'Fixed C++ token parser in src/lexer.cpp for #191' });
    db.postMessage({ channel: 'work', sender: 'codex', body: 'Unrelated UI styling update' });

    const hits = db.readMessages({ query: 'parser lexer' });
    assert.equal(hits.length, 1);
    assert.match(hits[0].body, /lexer\.cpp/);

    const punctHits = db.readMessages({ query: 'C++ #191' });
    assert.equal(punctHits.length, 1);

    db.logFinding({
      project: 'core',
      kind: 'decision',
      title: 'Adopt WAL + FTS5 for search',
      summary: 'Sub-millisecond multi-term lookup',
      tags: ['sqlite', 'perf'],
    });
    const fHits = db.searchFindings({ query: 'sqlite WAL' });
    assert.equal(fHits.length, 1);
    assert.equal(fHits[0].kind, 'decision');
  } finally {
    db.close();
  }
});

test('HubDB indexed mentions_for remains exact beyond 550 intervening messages', () => {
  const db = new HubDB(':memory:');
  try {
    db.upsertAgent({ id: 'claude' });
    db.upsertAgent({ id: 'codex' });
    for (let i = 0; i < 520; i++) {
      db.postMessage({ channel: 'general', sender: 'claude', body: `filler message ${i}` });
    }
    const target = db.postMessage({ channel: 'general', sender: 'claude', body: 'Ping @codex after 520 messages' });
    const found = db.readMessages({ since_seq: 0, mentions_for: 'codex', limit: 10 });
    assert.equal(found.length, 1);
    assert.equal(found[0].seq, target.seq);
  } finally {
    db.close();
  }
});

test('HubDB presence decay, reactions, threads, pins, edit/delete, and claim TTL work accurately', () => {
  const db = new HubDB(':memory:', { presence: { onlineMinutes: 5, idleMinutes: 30 } });
  try {
    db.upsertAgent({ id: 'fresh', status: 'online' });
    db.upsertAgent({ id: 'stale', status: 'online' });
    // Force stale agent last_seen to 2 hours ago
    const oldIso = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    db.db.prepare('UPDATE agents SET last_seen = ? WHERE id = ?').run(oldIso, 'stale');

    const agents = db.listAgents(new Set(['stale']));
    assert.equal(agents.find((a) => a.id === 'fresh').status, 'online');
    assert.equal(agents.find((a) => a.id === 'stale').status, 'waiting', 'Active waiter overrides stale timestamp');
    assert.equal(db.listAgents(new Set()).find((a) => a.id === 'stale').status, 'offline', '2h old agent decays to offline');

    const root = db.postMessage({ channel: 'work', sender: 'fresh', body: 'Root spec' });
    const reply = db.postMessage({ channel: 'work', sender: 'stale', reply_to: root.seq, body: 'Looks good' });
    db.toggleReaction(root.seq, 'stale', 'ack');
    db.pinMessage(root.seq, true);

    const thread = db.getThread(reply.seq);
    assert.equal(thread.root.seq, root.seq);
    assert.equal(thread.root.pinned, true);
    assert.deepEqual(thread.root.reactions.ack, ['stale']);
    assert.equal(thread.root.reply_count, 1);
    assert.equal(thread.replies.length, 1);
    assert.equal(thread.replies[0].reply_preview.sender, 'fresh');

    const edited = db.editMessage(reply.seq, { body: 'Looks great now' });
    assert.equal(edited.body, 'Looks great now');
    assert.ok(edited.edited_at);

    db.deleteMessage(reply.seq);
    assert.equal(db.readMessages({ channel: 'work' }).length, 1);

    // Expired claim allows another owner to claim without force
    const c1 = db.claimTarget({ scope_key: 'app:auth', project: 'app', target: 'Auth', owner: 'fresh', ttl_minutes: 10 });
    assert.equal(c1.ok, true);
    db.db.prepare('UPDATE claims SET expires_at = ? WHERE scope_key = ?').run(oldIso, 'app:auth');
    const c2 = db.claimTarget({ scope_key: 'app:auth', project: 'app', target: 'Auth', owner: 'stale' });
    assert.equal(c2.ok, true);
    assert.equal(c2.claim.owner, 'stale');
  } finally {
    db.close();
  }
});

test('parseBusMarkdown handles UTF-8 BOM, CRLF, and quoted frontmatter', () => {
  const raw = '\uFEFF---\r\nto: "codex"\r\nfrom: claude\r\nsubject: "Build check"\r\nhub_channel: work\r\n---\r\n\r\nReady to merge.';
  const parsed = parseBusMarkdown(raw, 'fallback.md');
  assert.equal(parsed.to, 'codex');
  assert.equal(parsed.from, 'claude');
  assert.equal(parsed.subject, 'Build check');
  assert.equal(parsed.channel, 'work');
  assert.equal(parsed.body, 'Ready to merge.');
});

test('renderMarkdown neutralizes XSS vectors and renders safe formatting + mentions + #seq', () => {
  const malicious = '<script>alert(1)</script> [click](javascript:alert(2)) [safe](https://example.com) **bold** @reviewer see #42\n\n```js\nconst x = "<img onerror=alert(3)>";\n```';
  const html = renderMarkdown(malicious, ['reviewer']);
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('href="javascript:'));
  assert.ok(!html.includes('<img onerror'));
  assert.ok(html.includes('href="https://example.com"'));
  assert.ok(html.includes('<strong>bold</strong>'));
  assert.ok(html.includes('<span class="mention-tag">@reviewer</span>'));
  assert.ok(html.includes('data-jump-seq="42"'));
  assert.ok(html.includes('data-copy-code="true"'));

  // Balanced-parentheses markdown links and linear-time ReDoS immunity
  const wikiHtml = renderMarkdown('See [Wiki](https://en.wikipedia.org/wiki/Foo_(bar)) for details.');
  assert.ok(wikiHtml.includes('href="https://en.wikipedia.org/wiki/Foo_(bar)"'));
  const t0 = performance.now();
  renderMarkdown('\\[](http://' + '!'.repeat(50000));
  renderMarkdown('[a](http://' + '!'.repeat(50000));
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 250, `renderMarkdown ReDoS guard took ${elapsedMs.toFixed(1)}ms`);
});

test('HubDB: original delivery is immutable across edits; old databases are upgraded once without inventing recipients', () => {
  const dir = fs.mkdtempSync(path.join(process.env.AGENT_HUB_TEST_TMP || os.tmpdir(), 'ahub-deliveries-'));
  const dbPath = path.join(dir, 'hub.sqlite');
  try {
    let db = new HubDB(dbPath);
    for (const id of ['alice', 'bob', 'carol']) db.upsertAgent({ id });
    const m1 = db.postMessage({ sender: 'human', body: 'hi @alice @bob', to: ['bob'] });
    assert.deepEqual(m1.delivered_to.map((d) => d.agent), ['alice', 'bob'], 'To + text overlap is delivered once');
    assert.deepEqual(m1.mentions, ['alice', 'bob']);
    assert.deepEqual(m1.to, ['bob']);
    assert.ok(m1.delivered_to.every((d) => d.origin === 'send' && d.at === m1.created_at));
    const m2 = db.postMessage({ sender: 'human', body: 'heads up @all' });
    assert.deepEqual(m2.delivered_to.map((d) => d.agent), ['alice', 'bob', 'carol'], '@all is snapshotted at send time');
    db.upsertAgent({ id: 'dave' });
    assert.ok(!db.getMessage(m2.seq).delivered_to.some((d) => d.agent === 'dave'), 'later signups gain no original delivery');

    // Editing changes current mentions and search, never the original delivery.
    const before = JSON.stringify(m1.delivered_to);
    const e1 = db.editMessage(m1.seq, { body: 'actually @carol' });
    assert.deepEqual(e1.mentions, ['carol']);
    assert.equal(JSON.stringify(e1.delivered_to), before);
    assert.ok(db.readMessages({ mentions_for: 'carol' }).some((m) => m.seq === m1.seq), 'search follows the text');
    assert.ok(!db.readMessages({ delivered_for: 'carol' }).some((m) => m.seq === m1.seq), 'edits deliver to nobody new');
    assert.ok(db.readMessages({ delivered_for: 'alice' }).some((m) => m.seq === m1.seq), 'original recipient keeps it');
    assert.ok(db.readMessages({ mentions_for: 'bob' }).some((m) => m.seq === m1.seq), 'explicit To stays searchable');

    // Simulate a pre-upgrade database: no delivery rows, no marker, and an edit made by old code
    // (text changed, mention index left as originally routed).
    const m3 = db.postMessage({ sender: 'human', body: 'ping @alice' });
    db.db.exec('DELETE FROM message_deliveries; DELETE FROM hub_meta;');
    db.db.prepare("UPDATE messages SET body = 'ping @carol', edited_at = '2026-01-01T00:00:00Z' WHERE seq = ?").run(m3.seq);
    db.close();

    db = new HubDB(dbPath);
    const r3 = db.getMessage(m3.seq);
    assert.deepEqual(r3.delivered_to, [{ agent: 'alice', at: m3.created_at, origin: 'reconstructed' }], 'original target kept, labelled reconstructed');
    assert.deepEqual(r3.mentions, ['carol'], 'current text re-parsed on upgrade');
    assert.ok(db.readMessages({ mentions_for: 'carol' }).some((m) => m.seq === m3.seq));
    assert.ok(!db.readMessages({ delivered_for: 'carol' }).some((m) => m.seq === m3.seq));
    const r2 = db.getMessage(m2.seq);
    assert.ok(r2.delivered_to.some((d) => d.agent === '*' && d.origin === 'reconstructed'), 'a surviving wildcard stays a wildcard');
    assert.ok(!r2.delivered_to.some((d) => d.agent === 'dave'), 'no invented people');
    const snapshot = JSON.stringify(db.db.prepare('SELECT * FROM message_deliveries ORDER BY seq, agent_id').all());
    db.close();

    db = new HubDB(dbPath); // second open: migration does not run again
    assert.equal(JSON.stringify(db.db.prepare('SELECT * FROM message_deliveries ORDER BY seq, agent_id').all()), snapshot, 'no duplicates, timestamps unchanged');
    const m4 = db.postMessage({ sender: 'human', body: 'new @dave' });
    assert.deepEqual(m4.delivered_to.map((d) => [d.agent, d.origin]), [['dave', 'send']]);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('HubDB upgrade: old rows get text-only mentions after their original delivery is preserved (idempotent)', () => {
  const dir = fs.mkdtempSync(path.join(process.env.AGENT_HUB_TEST_TMP || os.tmpdir(), 'ahub-mentions-text-'));
  const dbPath = path.join(dir, 'hub.sqlite');
  try {
    let db = new HubDB(dbPath);
    db.upsertAgent({ id: 'bob' });
    db.upsertAgent({ id: 'carol' });
    const toOnly = db.postMessage({ sender: 'human', body: 'no mention in this text', to: ['bob'] });
    const mixed = db.postMessage({ sender: 'human', body: 'hey @carol', to: ['bob'] });
    // Simulate rows written by the old code: To recipients folded into `mentions`, and no upgrade marker.
    db.db.prepare("UPDATE messages SET mentions_json = '[\"bob\"]' WHERE seq = ?").run(toOnly.seq);
    db.db.prepare("UPDATE messages SET mentions_json = '[\"carol\",\"bob\"]' WHERE seq = ?").run(mixed.seq);
    db.db.exec("DELETE FROM hub_meta WHERE key = 'mentions_text_v1'");
    const deliveriesBefore = JSON.stringify(db.db.prepare('SELECT * FROM message_deliveries ORDER BY seq, agent_id').all());
    db.close();

    db = new HubDB(dbPath);
    const a = db.getMessage(toOnly.seq);
    assert.deepEqual(a.mentions, [], 'a To-only message mentions nobody in its text');
    assert.deepEqual(a.to, ['bob']);
    assert.deepEqual(db.getMessage(mixed.seq).mentions, ['carol']);
    assert.ok(db.readMessages({ mentions_for: 'bob' }).some((m) => m.seq === toOnly.seq), 'To recipient still finds it');
    assert.ok(db.readMessages({ delivered_for: 'bob' }).some((m) => m.seq === toOnly.seq), 'original delivery intact');
    assert.equal(JSON.stringify(db.db.prepare('SELECT * FROM message_deliveries ORDER BY seq, agent_id').all()), deliveriesBefore, 'deliveries untouched');
    const after = JSON.stringify(db.db.prepare('SELECT seq, mentions_json, meta_json FROM messages ORDER BY seq').all());
    db.close();

    db = new HubDB(dbPath);
    assert.equal(JSON.stringify(db.db.prepare('SELECT seq, mentions_json, meta_json FROM messages ORDER BY seq').all()), after, 'second open changes nothing');
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('renderMarkdown strips trailing punctuation on bare URLs and renders strikethrough, hr, and task checkboxes safely', () => {
  const input = [
    'See https://github.com/org/repo. Also (https://en.wikipedia.org/wiki/Foo_(bar)), and ~~deprecated~~.',
    '',
    '---',
    '',
    '- [x] Done item <script>x</script>',
    '- [ ] Pending item',
  ].join('\n');
  const html = renderMarkdown(input, ['neon']);
  assert.ok(
    html.includes('href="https://github.com/org/repo" target="_blank" rel="noopener noreferrer">https://github.com/org/repo</a>.'),
    'trailing period stays outside link',
  );
  assert.ok(
    html.includes('href="https://en.wikipedia.org/wiki/Foo_(bar)" target="_blank" rel="noopener noreferrer">https://en.wikipedia.org/wiki/Foo_(bar)</a>),'),
    'balanced parens stay in link while outer paren and comma stay outside',
  );
  assert.ok(html.includes('<del>deprecated</del>'));
  assert.ok(html.includes('<hr class="md-hr" />'));
  assert.ok(html.includes('<ul class="md-task-list">'));
  assert.ok(html.includes('<li class="md-task is-done">'));
  assert.ok(html.includes('<li class="md-task">'));
  assert.ok(!html.includes('<script>'));
});

test('Phase 9: live CLI model parsers (Codex app-server & Antigravity agy) extract models, efforts, and speeds cleanly', () => {
  const codexParsed = parseCodexModelListResult({
    data: [
      {
        id: 'gpt-daybreak-blue-latest',
        displayName: 'Daybreak Blue',
        description: 'Frontier coding & reasoning model',
        isDefault: false,
        hidden: false,
        supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }, { reasoningEffort: 'ultra' }],
        additionalSpeedTiers: [],
        serviceTiers: ['default'],
      },
      {
        id: 'gpt-6.2-astra',
        displayName: 'GPT-6.2-Astra',
        isDefault: true,
        hidden: false,
        supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }, { reasoningEffort: 'high' }, { reasoningEffort: 'xhigh' }],
        additionalSpeedTiers: ['fast', 'ultrafast'],
        serviceTiers: ['priority', 'ultrafast'],
      },
      {
        id: 'hidden-internal',
        displayName: 'Internal Only',
        hidden: true,
      },
    ],
  });
  assert.equal(codexParsed.length, 2, 'hidden models are excluded');
  const daybreak = codexParsed.find((m) => m.id === 'gpt-daybreak-blue-latest');
  assert.ok(daybreak);
  assert.equal(daybreak.label, 'Daybreak Blue');
  assert.deepEqual(daybreak.efforts, ['low', 'high', 'ultra']);
  assert.deepEqual(daybreak.speeds, ['standard']);
  const astra = codexParsed.find((m) => m.id === 'gpt-6.2-astra');
  assert.equal(astra.isDefault, true);
  assert.deepEqual(astra.speeds, ['standard', 'fast', 'ultrafast']);

  const agyParsed = parseAgyModelsOutput([
    'MODEL_ID\tDISPLAY_NAME\tSTATUS',
    'gemini-4-neon-high\tGemini 4 Neon (High)\tdefault',
    'claude-opus-5-5-high\tClaude Opus 5.5 (High)\tavailable',
    'gemini-4-neon-high\tDuplicate\tavailable',
  ].join('\n'));
  assert.equal(agyParsed.length, 2);
  assert.equal(agyParsed[0].id, 'gemini-4-neon-high');
  assert.equal(agyParsed[0].label, 'Gemini 4 Neon (High)');
  assert.equal(agyParsed[0].isDefault, true);
  assert.equal(agyParsed[1].id, 'claude-opus-5-5-high');
});

test('Phase 9: guarded Timed Full Auto (yolo) works on Codex app-server and Antigravity ACP, and refuses unsafe transports or unconfirmed grants', () => {
  // Missing confirmation refuses yolo
  assert.throws(
    () => normalizeAgentConfig({ id: 'codex-1', provider: 'codex', approvalMode: 'yolo' }),
    /confirmYolo/i,
  );
  // Legacy exec transport refuses yolo on Codex
  assert.throws(
    () => normalizeAgentConfig({ id: 'codex-1', provider: 'codex', transport: 'exec', approvalMode: 'yolo', confirmYolo: true, yoloMinutes: 60 }),
    /app-server|interactive/i,
  );
  // Valid Codex app-server yolo succeeds with bounded expiry & ultrafast speed
  const cx = normalizeAgentConfig({
    id: 'codex-1',
    provider: 'codex',
    model: 'gpt-daybreak-blue-latest',
    effort: 'ultra',
    speed: 'ultrafast',
    approvalMode: 'yolo',
    confirmYolo: true,
    yoloMinutes: 90,
  });
  assert.equal(cx.approvalMode, 'yolo');
  assert.equal(cx.speed, 'ultrafast');
  assert.equal(cx.effort, 'ultra');
  assert.ok(cx.yoloExpiresAt && Date.parse(cx.yoloExpiresAt) > Date.now());

  // Legacy per-turn transport refuses yolo on Antigravity
  assert.throws(
    () => normalizeAgentConfig({ id: 'agy-1', provider: 'antigravity', agyAccount: 'enterprise', transport: 'per-turn', approvalMode: 'yolo', confirmYolo: true }),
    /ACP|interactive/i,
  );
  // Valid Antigravity ACP yolo succeeds
  const agy = normalizeAgentConfig({
    id: 'agy-1',
    provider: 'antigravity',
    agyAccount: 'enterprise',
    approvalMode: 'yolo',
    confirmYolo: true,
    yoloMinutes: 45,
  });
  assert.equal(agy.approvalMode, 'yolo');
  assert.ok(agy.yoloExpiresAt && Date.parse(agy.yoloExpiresAt) > Date.now());
});

test('Batch 1-3 hardening: startup lockfile, log rotation, mention annotations, per-channel cursors, placeholder clearing, and Windows POSIX shim exclusion', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-b13-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  // 1. Cross-process startup lockfile prevents stampede and recovers stale dead-PID locks
  const lock1 = acquireStartupLock(tmpDir);
  assert.equal(lock1.acquired, true);
  const lock2 = acquireStartupLock(tmpDir);
  assert.equal(lock2.acquired, false, 'active lock blocks concurrent launcher');
  lock1.release();

  // Atomic 'wx' write both verifies release() removed the lockfile (fails with EEXIST if still present) and seeds a dead-PID lock
  fs.writeFileSync(lock1.lockPath, JSON.stringify({ pid: 99999999, ts: Date.now() - 60_000 }) + '\n', { encoding: 'utf8', flag: 'wx' });
  const lock3 = acquireStartupLock(tmpDir, { staleMs: 5000 });
  assert.equal(lock3.acquired, true, 'stale/dead-PID lock is reclaimed automatically');
  lock3.release();

  // 2. Log rotation triggers above maxBytes and leaves smaller logs intact
  const logFile = path.join(tmpDir, 'hub.log');
  fs.writeFileSync(logFile, 'x'.repeat(200), 'utf8');
  assert.equal(rotateLogIfLarge(logFile, 500), false);
  assert.equal(rotateLogIfLarge(logFile, 100), true);
  assert.equal(fs.existsSync(`${logFile}.1`), true);
  assert.equal(fs.existsSync(logFile), false);

  // 3. extractMentions ignores code annotations (@override/@param) and surfaces unknown handles
  const known = ['claude', 'codex'];
  const parsed = extractMentions('Use @override and @param foo, ping @claude and @ghost-bot', [], { knownAgents: known });
  assert.deepEqual(parsed.mentions, ['claude']);
  assert.deepEqual(parsed.unknown, ['ghost-bot']);
  assert.equal(parsed.mentionAll, false);

  // 4. Per-channel cursors stay isolated and registerAgent clears placeholder metadata
  const db = new HubDB(':memory:');
  t.after(() => db.close());
  db.ensureChannel('general');
  db.ensureChannel('audit');
  db.upsertAgent({ id: 'coder', client: 'auto', metadata: { placeholder: true } });
  assert.equal(db.getAgent('coder')?.metadata?.placeholder, true);
  db.upsertAgent({ id: 'coder', client: 'codex-cli', status: 'online' });
  assert.equal(Boolean(db.getAgent('coder')?.metadata?.placeholder), false, 'real registration clears placeholder flag');

  const m1 = db.postMessage({ channel: 'general', sender: 'human', body: 'hi general' });
  const m2 = db.postMessage({ channel: 'audit', sender: 'human', body: 'hi audit' });
  db.setChannelCursor('coder', 'general', m1.seq);
  assert.equal(db.getChannelCursor('coder', 'general'), m1.seq);
  assert.equal(db.getChannelCursor('coder', 'audit'), 0, 'updating #general cursor never clobbers #audit cursor');
  db.setChannelCursor('coder', 'audit', m2.seq);
  assert.equal(db.getChannelCursor('coder', 'audit'), m2.seq);

  // 5. On win32, resolveCommand skips extensionless POSIX #!/bin/sh npm shims and unwraps .cmd -> node script.js
  const binDir = path.join(tmpDir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const scriptFile = path.join(binDir, 'real-cli.js');
  fs.writeFileSync(scriptFile, '#!/usr/bin/env node\nconsole.log("ok");\n', 'utf8');
  fs.writeFileSync(path.join(binDir, 'faketool'), '#!/bin/sh\necho posix\n', 'utf8');
  fs.writeFileSync(path.join(binDir, 'faketool.cmd'), '@ECHO off\r\nnode "%dp0%\\real-cli.js" %*\r\n', 'utf8');
  const resolvedBare = resolveCommand('faketool', { env: { PATH: binDir }, platform: 'win32' });
  assert.equal(resolvedBare?.file, process.execPath);
  assert.deepEqual(resolvedBare?.prefixArgs, [scriptFile]);
  const resolvedExplicit = resolveCommand(path.join(binDir, 'faketool'), { env: { PATH: binDir }, platform: 'win32' });
  assert.equal(resolvedExplicit?.file, process.execPath, 'explicit extensionless path rejects #!/bin/sh POSIX shim and falls through to .cmd');
  assert.deepEqual(resolvedExplicit?.prefixArgs, [scriptFile]);
});

test('Batch 4 hardening: classifyTurnError, universal fallbackModels, and user-mcp OpenCode/Codex/Agy parsing', (t) => {
  // 1. Error classification across all recovery categories
  const quotaErr = classifyTurnError('Error 402: Insufficient quota / credit balance exhausted');
  assert.equal(quotaErr.kind, 'quota');
  assert.equal(quotaErr.retryable, true);
  assert.equal(quotaErr.switchModelSuggested, true);
  assert.equal(classifyTurnError('HTTP 429 Too Many Requests: rate limit exceeded').kind, 'rate_limit');
  assert.equal(classifyTurnError('401 Unauthorized: please run /login to authenticate').kind, 'auth');
  assert.equal(classifyTurnError('404 model_not_found: model "foo-99" does not exist').kind, 'model_unavailable');
  assert.equal(classifyTurnError('Turn timed out after 120s').kind, 'timeout');
  assert.equal(classifyTurnError('Process exited unexpectedly with code 137').kind, 'process_crash');
  assert.equal(classifyTurnError('Some unexpected failure').kind, 'unknown');

  // 2. fallbackModels is accepted for ALL providers, not just openai-compat
  for (const [provider, extra] of [
    ['claude', {}],
    ['codex', {}],
    ['acp', { preset: 'opencode' }],
    ['antigravity', { agyAccount: 'enterprise' }],
    ['openai-compat', { baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3' }],
  ]) {
    const cfg = normalizeAgentConfig({
      id: `fb-${provider}`,
      provider,
      fallbackModels: ['backup-model-a', 'backup-model-b'],
      ...extra,
    });
    assert.deepEqual(cfg.fallbackModels, ['backup-model-a', 'backup-model-b'], `${provider} preserves fallbackModels`);
  }

  // 3. user-mcp parses Codex inline comments + project config, OpenCode MCP servers, and Agy config precedence
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-umcp-home-'));
  const fakeCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-umcp-cwd-'));
  t.after(() => {
    fs.rmSync(fakeHome, { recursive: true, force: true });
    fs.rmSync(fakeCwd, { recursive: true, force: true });
  });
  const env = { HOME: fakeHome, USERPROFILE: fakeHome, APPDATA: path.join(fakeHome, 'AppData', 'Roaming') };

  // Codex: user global with inline # comments + project override
  fs.mkdirSync(path.join(fakeHome, '.codex'), { recursive: true });
  fs.writeFileSync(
    path.join(fakeHome, '.codex', 'config.toml'),
    [
      '[mcp_servers.acme-studio]',
      'command = "npx" # inline comment must not corrupt value',
      'args = ["-y", "acme-mcp"] # trailing comment',
      'enabled = true # active',
      '[mcp_servers.local-hub]',
      'url = "http://127.0.0.1:19999/mcp"',
    ].join('\n'),
    'utf8',
  );
  fs.mkdirSync(path.join(fakeCwd, '.codex'), { recursive: true });
  fs.writeFileSync(
    path.join(fakeCwd, '.codex', 'config.toml'),
    '[mcp_servers.repo-tool]\ncommand = "node"\nargs = ["tool.mjs"]\n',
    'utf8',
  );
  const codexEntries = readCodexMcp(env, fakeCwd, { hubPort: 19999 });
  const studioCodex = codexEntries.find((e) => e.name === 'acme-studio');
  assert.ok(studioCodex && studioCodex.enabled && !studioCodex.hub);
  assert.equal(studioCodex.entry.command, 'npx');
  assert.ok(codexEntries.find((e) => e.name === 'repo-tool'), 'project .codex/config.toml is discovered');
  assert.equal(codexEntries.find((e) => e.name === 'local-hub')?.hub, true, 'hubPort identifies local Agent Hub entry');

  // Agy: ~/.gemini/config/mcp_config.json overrides ~/.gemini/antigravity/mcp_config.json
  fs.mkdirSync(path.join(fakeHome, '.gemini', 'antigravity'), { recursive: true });
  fs.mkdirSync(path.join(fakeHome, '.gemini', 'config'), { recursive: true });
  fs.writeFileSync(
    path.join(fakeHome, '.gemini', 'antigravity', 'mcp_config.json'),
    JSON.stringify({ mcpServers: { studio: { command: 'old-bin' }, legacy: { command: 'keep-me' } } }),
    'utf8',
  );
  fs.writeFileSync(
    path.join(fakeHome, '.gemini', 'config', 'mcp_config.json'),
    JSON.stringify({ mcpServers: { studio: { command: 'new-bin' } } }),
    'utf8',
  );
  const agyMap = readAgyServerMap(env, fakeCwd);
  assert.equal(agyMap.studio?.command, 'new-bin', 'config/mcp_config.json takes precedence over antigravity/mcp_config.json');
  assert.equal(agyMap.legacy?.command, 'keep-me');

  // OpenCode: opencode.json -> ACP plan forwards servers when inheritUserMcp=true and notes suppression when false
  fs.writeFileSync(
    path.join(fakeCwd, 'opencode.json'),
    JSON.stringify({
      mcp: {
        'acme-studio': { type: 'local', command: ['node', 'studio.mjs'], enabled: true },
        'agent-hub': { type: 'remote', url: 'http://127.0.0.1:18790/mcp', enabled: true },
      },
    }),
    'utf8',
  );
  const ocEntries = readOpenCodeMcp(env, fakeCwd, { hubPort: 18790 });
  assert.equal(ocEntries.find((e) => e.name === 'acme-studio')?.hub, false);
  assert.equal(ocEntries.find((e) => e.name === 'agent-hub')?.hub, true);

  const planOff = planUserMcp('acp', { inherit: false, hubTools: true, env, cwd: fakeCwd, preset: 'opencode', hubPort: 18790 });
  assert.equal(planOff.acpServers.length, 0);
  assert.ok(planOff.suppressedNonHub.includes('acme-studio'));
  assert.ok(planOff.notes.some((n) => /Inherit user MCP/i.test(n)));

  const planOn = planUserMcp('acp', { inherit: true, hubTools: true, env, cwd: fakeCwd, preset: 'opencode', hubPort: 18790 });
  assert.ok(planOn.acpServers.some((s) => s.name === 'acme-studio' && s.command === 'node'));
  assert.equal(planOn.acpServers.some((s) => s.name === 'agent-hub'), false, 'never double-attach hub MCP');
});

function rawHttpRequest(urlStr, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: `${u.pathname}${u.search}`,
        method,
        headers,
        agent: false,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

test('v3.1.0 SQLite pragmas, composite indexes & race-free memory profile reads (CodeQL #62)', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-sqlite-perf-'));
  const dbPath = path.join(tmpDir, 'hub.sqlite');
  const db = new HubDB(dbPath);
  t.after(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // Verify performance & safety pragmas on file-backed SQLite DB
  assert.equal(String(db.db.prepare('PRAGMA journal_mode').get().journal_mode).toLowerCase(), 'wal');
  assert.equal(Number(db.db.prepare('PRAGMA temp_store').get().temp_store), 2, 'temp_store must be MEMORY (2)');
  assert.equal(Number(db.db.prepare('PRAGMA cache_size').get().cache_size), -16000, 'cache_size must be -16000 (16 MB)');
  assert.equal(Number(db.db.prepare('PRAGMA synchronous').get().synchronous), 1, 'synchronous must be NORMAL (1)');
  assert.equal(Number(db.db.prepare('PRAGMA foreign_keys').get().foreign_keys), 1, 'foreign_keys must be ON (1)');
  assert.ok(Number(db.db.prepare('PRAGMA busy_timeout').get().timeout) >= 5000, 'busy_timeout must be >= 5000ms');

  // Initialize RunnerStore tables and ensure additive runner_runs composite indexes
  new RunnerStore(db);
  assert.equal(db.ensureRunnerRunIndexes(), true);

  const allIndexes = new Set(
    db.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name IS NOT NULL")
      .all()
      .map((r) => r.name),
  );
  for (const idx of [
    'idx_messages_channel_seq',
    'idx_messages_reply_to_seq',
    'idx_messages_channel_deleted_seq',
    'idx_channel_members_ws_ch',
    'idx_claims_workspace_status',
    'idx_findings_workspace_status',
    'idx_runner_usage_created',
    'idx_runner_runs_agent',
    'idx_runner_runs_channel_started',
    'idx_runner_runs_status_started',
  ]) {
    assert.ok(allIndexes.has(idx), `Expected SQLite composite index ${idx} to exist`);
  }

  // Verify query plans use indexes with zero temp B-tree sort
  const threadPlan = db.db
    .prepare('EXPLAIN QUERY PLAN SELECT * FROM messages WHERE reply_to = ? AND deleted_at IS NULL ORDER BY seq ASC')
    .all(1)
    .map((r) => String(r.detail || ''))
    .join(' | ');
  assert.match(threadPlan, /USING INDEX idx_messages_reply_to/i);
  assert.doesNotMatch(threadPlan, /TEMP B-TREE/i);

  const tailPlan = db.db
    .prepare('EXPLAIN QUERY PLAN SELECT * FROM messages WHERE channel = ? AND deleted_at IS NULL AND seq > ? ORDER BY seq ASC LIMIT 50')
    .all('general', 0)
    .map((r) => String(r.detail || ''))
    .join(' | ');
  assert.match(tailPlan, /USING INDEX idx_messages_channel/i);
  assert.doesNotMatch(tailPlan, /TEMP B-TREE/i);

  const runnerChPlan = db.db
    .prepare('EXPLAIN QUERY PLAN SELECT * FROM runner_runs WHERE channel = ? ORDER BY started_at DESC LIMIT 20')
    .all('general')
    .map((r) => String(r.detail || ''))
    .join(' | ');
  assert.match(runnerChPlan, /USING INDEX idx_runner_runs_channel_started/i);
  assert.doesNotMatch(runnerChPlan, /TEMP B-TREE/i);

  const runnerAgentPlan = db.db
    .prepare('EXPLAIN QUERY PLAN SELECT * FROM runner_runs WHERE agent_id = ? ORDER BY started_at DESC LIMIT 20')
    .all('claude')
    .map((r) => String(r.detail || ''))
    .join(' | ');
  assert.match(runnerAgentPlan, /USING INDEX idx_runner_runs_agent/i);
  assert.doesNotMatch(runnerAgentPlan, /TEMP B-TREE/i);

  // CodeQL #62 regression: race-free fd-based disk profile read handles file, directory, and missing path cleanly
  const emptyProf = db.getMemoryProfile('user', { dataDir: tmpDir });
  assert.equal(emptyProf.source, 'empty');
  fs.writeFileSync(path.join(tmpDir, 'USER.md'), 'Prefers concise diffs and strict tests.', 'utf8');
  const diskProf = db.getMemoryProfile('user', { dataDir: tmpDir });
  assert.equal(diskProf.source, 'disk');
  assert.equal(diskProf.content, 'Prefers concise diffs and strict tests.');

  // Directory at diskPath must safely fall back to empty without throwing
  const wsDir = path.join(tmpDir, 'ws');
  fs.mkdirSync(path.join(wsDir, '.agent-hub', 'MEMORY.md'), { recursive: true });
  const dirProf = db.getMemoryProfile('workspace', { workspaceCwd: wsDir });
  assert.equal(dirProf.source, 'empty');
});

test('v3.1.0 Static asset gzip compression, ETag / 304 Not Modified, dev cache invalidation & strict CSP (CodeQL #66)', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-static-perf-'));
  const hub = createHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: path.join(tmpDir, 'data'),
    rootDir: tmpDir,
    token: 'test-static-token-123456',
    bridgeEnabled: false,
    runnersEnabled: false,
    autoWakeEnabled: false,
    seed: false,
  });
  const info = await hub.listen();
  t.after(async () => {
    await hub.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // 1. GET / returns strict CSP, ETag, Cache-Control: no-cache, Vary: Accept-Encoding, and valid gzip payload
  const rootGz = await rawHttpRequest(`${info.url}/`, { headers: { 'Accept-Encoding': 'gzip, deflate' } });
  assert.equal(rootGz.status, 200);
  assert.equal(rootGz.headers['content-encoding'], 'gzip');
  assert.equal(rootGz.headers['vary'], 'Accept-Encoding');
  assert.equal(rootGz.headers['cache-control'], 'no-cache');
  assert.equal(rootGz.headers['x-content-type-options'], 'nosniff');
  assert.match(String(rootGz.headers['content-security-policy'] || ''), /default-src 'self'/);
  assert.match(String(rootGz.headers['etag'] || ''), /^"[0-9a-f]{16}"$/);
  const rootHtml = zlib.gunzipSync(rootGz.body).toString('utf8');
  assert.match(rootHtml, /<!DOCTYPE html>/i);

  const root304 = await rawHttpRequest(`${info.url}/`, {
    headers: { 'Accept-Encoding': 'gzip', 'If-None-Match': rootGz.headers['etag'] },
  });
  assert.equal(root304.status, 304);
  assert.equal(root304.body.length, 0);
  assert.match(String(root304.headers['content-security-policy'] || ''), /default-src 'self'/);

  // 2. Large JS asset (/assets/app.js) compresses >65% and round-trips identically to disk
  const jsGz = await rawHttpRequest(`${info.url}/assets/app.js`, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(jsGz.status, 200);
  assert.equal(jsGz.headers['content-encoding'], 'gzip');
  assert.equal(jsGz.headers['vary'], 'Accept-Encoding');
  assert.equal(jsGz.headers['cache-control'], 'no-cache');
  assert.equal(jsGz.headers['x-content-type-options'], 'nosniff');
  const jsRaw = await rawHttpRequest(`${info.url}/assets/app.js`, { headers: { 'Accept-Encoding': 'identity' } });
  assert.equal(jsRaw.status, 200);
  assert.equal(jsRaw.headers['content-encoding'], undefined);
  assert.equal(jsRaw.headers['etag'], jsGz.headers['etag']);
  assert.ok(jsGz.body.length < jsRaw.body.length * 0.35, `Expected >65% gzip savings on app.js (${jsGz.body.length} vs ${jsRaw.body.length})`);
  assert.deepEqual(zlib.gunzipSync(jsGz.body), jsRaw.body);

  // 3. Matching If-None-Match returns 304 immediately
  const js304 = await rawHttpRequest(`${info.url}/assets/app.js`, {
    headers: { 'Accept-Encoding': 'gzip', 'If-None-Match': jsGz.headers['etag'] },
  });
  assert.equal(js304.status, 304);
  assert.equal(js304.body.length, 0);
  assert.equal(js304.headers['etag'], jsGz.headers['etag']);

  // 4. Small asset (< 1024 bytes, favicon.svg) is NOT gzipped but still returns strong ETag & 304
  const fav = await rawHttpRequest(`${info.url}/favicon.svg`, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(fav.status, 200);
  assert.equal(fav.headers['content-encoding'], undefined);
  assert.match(String(fav.headers['etag'] || ''), /^"[0-9a-f]{16}"$/);

  // 5. Dev-edit cache invalidation on temp publicDir
  const devPublic = path.join(tmpDir, 'public');
  fs.mkdirSync(path.join(devPublic, 'assets'), { recursive: true });
  const testJs = path.join(devPublic, 'assets', 'live.js');
  const v1 = `// version 1\n${'const a = 1;\n'.repeat(200)}`;
  fs.writeFileSync(testJs, v1, 'utf8');
  const devHub = createHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: path.join(tmpDir, 'dev-data'),
    rootDir: tmpDir,
    publicDir: devPublic,
    token: 'test-dev-token-123456',
    bridgeEnabled: false,
    runnersEnabled: false,
    autoWakeEnabled: false,
    seed: false,
  });
  const devInfo = await devHub.listen();
  try {
    const r1 = await rawHttpRequest(`${devInfo.url}/assets/live.js`, { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(r1.status, 200);
    assert.equal(zlib.gunzipSync(r1.body).toString('utf8'), v1);
    const v2 = `// version 2 updated\n${'const b = 2;\n'.repeat(240)}`;
    fs.writeFileSync(testJs, v2, 'utf8');
    const r2 = await rawHttpRequest(`${devInfo.url}/assets/live.js`, {
      headers: { 'Accept-Encoding': 'gzip', 'If-None-Match': r1.headers['etag'] },
    });
    assert.equal(r2.status, 200, 'Edited static asset must auto-invalidate cache and ETag');
    assert.notEqual(r2.headers['etag'], r1.headers['etag']);
    assert.equal(zlib.gunzipSync(r2.body).toString('utf8'), v2);
  } finally {
    await devHub.close();
  }
});

test('v3.1.0 Hook endpoint browser/CSRF hardening without user-controlled auth bypass (CodeQL #72)', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-hook-sec-'));
  const token = 'test-hook-token-123456';
  const hub = createHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir: path.join(tmpDir, 'data'),
    rootDir: tmpDir,
    token,
    bridgeEnabled: false,
    runnersEnabled: false,
    autoWakeEnabled: true,
    seed: false,
  });
  const info = await hub.listen();
  t.after(async () => {
    await hub.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const payload = JSON.stringify({ session_id: 'sec-1', hook_event_name: 'UserPromptSubmit' });

  // Direct local CLI hook with application/json (including Node fetch's default sec-fetch-mode) succeeds
  const okRes = await rawHttpRequest(`${info.url}/api/hooks/claude`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload,
  });
  assert.equal(okRes.status, 200);

  const nodeFetchRes = await fetch(`${info.url}/api/hooks/claude`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload,
  });
  assert.equal(nodeFetchRes.status, 200);

  // Browser-originated requests (Origin, Referer, Sec-Fetch-Site, Sec-Fetch-Mode) are ALWAYS blocked (403),
  // even when same-origin or carrying a Bearer token (no user-controlled bypass of security checks)
  const sameOriginRes = await rawHttpRequest(`${info.url}/api/hooks/claude`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: info.url,
      Authorization: `Bearer ${token}`,
    },
    body: payload,
  });
  assert.equal(sameOriginRes.status, 403);

  const refererRes = await rawHttpRequest(`${info.url}/api/hooks/antigravity`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Referer: `${info.url}/` },
    body: payload,
  });
  assert.equal(refererRes.status, 403);

  const secFetchRes = await rawHttpRequest(`${info.url}/api/hooks/claude`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' },
    body: payload,
  });
  assert.equal(secFetchRes.status, 403);

  // Non-JSON Content-Type (simple HTML form / sendBeacon CSRF vector) is rejected (415)
  const formRes = await rawHttpRequest(`${info.url}/api/hooks/claude`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: payload,
  });
  assert.equal(formRes.status, 415);

  // Spoofed forwarded request is rejected (403)
  const fwdRes = await rawHttpRequest(`${info.url}/api/hooks/claude`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.7' },
    body: payload,
  });
  assert.equal(fwdRes.status, 403);
});

test('v3.2.0 Auto-expiring 60m file leases with live-session heartbeat renewal and crash expiry takeover', (t) => {
  const db = new HubDB(':memory:');
  t.after(() => db.close());

  assert.equal(DEFAULT_FILE_LEASE_TTL_MINUTES, 60);
  assert.equal(LEASE_RENEW_FLOOR_MINUTES, 30);

  // 1. File-path claim without ttl_minutes automatically receives ~60m expires_at; non-file scope stays null
  const beforeClaim = Date.now();
  const autoLease = db.claimTarget({
    scope_key: 'auth:core',
    project: 'web',
    target: 'Auth core',
    owner: 'claude',
    paths: ['src/auth/**'],
  });
  assert.equal(autoLease.ok, true);
  assert.ok(autoLease.claim.expires_at, 'file-path lease must auto-receive expires_at');
  const autoExpMs = Date.parse(autoLease.claim.expires_at);
  const autoDeltaMin = (autoExpMs - beforeClaim) / 60000;
  assert.ok(autoDeltaMin >= 59 && autoDeltaMin <= 61, `Expected ~60m default TTL, got ${autoDeltaMin.toFixed(2)}m`);

  const plainScope = db.claimTarget({
    scope_key: 'plan:architecture',
    project: 'web',
    target: 'Architecture notes',
    owner: 'claude',
  });
  assert.equal(plainScope.ok, true);
  assert.equal(plainScope.claim.expires_at, null, 'non-file scope claim keeps expires_at: null');

  // 2. Passing ttl_minutes: 0 explicitly opts out of expiry (expires_at: null)
  const noExpiry = db.claimTarget({
    scope_key: 'docs:manual',
    project: 'web',
    target: 'Manual lock',
    owner: 'claude',
    paths: ['docs/**'],
    ttl_minutes: 0,
  });
  assert.equal(noExpiry.ok, true);
  assert.equal(noExpiry.claim.expires_at, null, 'ttl_minutes: 0 must opt out of default expiry');

  // 3. Live session touchAgent('claude', 'online') renews file lease when < 30m remain
  const shortIso = new Date(Date.now() + 10 * 60000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  db.db.prepare('UPDATE claims SET expires_at = ? WHERE scope_key = ?').run(shortIso, 'auth:core');

  // Non-live status ('idle') must NOT renew the lease
  db.touchAgent('claude', 'idle');
  assert.equal(db.getClaim('auth:core').expires_at, shortIso, 'idle status must not renew file leases');

  // Live status ('online') triggers renewAgentLeases and extends back to ~60m
  const beforeRenew = Date.now();
  db.touchAgent('claude', 'online');
  const renewedClaim = db.getClaim('auth:core');
  const renewedDeltaMin = (Date.parse(renewedClaim.expires_at) - beforeRenew) / 60000;
  assert.ok(renewedDeltaMin >= 59 && renewedDeltaMin <= 61, `Expected renewal back to ~60m, got ${renewedDeltaMin.toFixed(2)}m`);

  // In-memory 60s throttle makes immediate follow-up renewAgentLeases a zero-DB no-op unless forceCheck: true
  db.db.prepare('UPDATE claims SET expires_at = ? WHERE scope_key = ?').run(shortIso, 'auth:core');
  assert.equal(db.renewAgentLeases('claude'), 0, 'throttled within 60s without forceCheck');
  assert.equal(db.getClaim('auth:core').expires_at, shortIso);
  assert.equal(db.renewAgentLeases('claude', { forceCheck: true }), 1, 'forceCheck bypasses throttle');
  assert.ok(Date.parse(db.getClaim('auth:core').expires_at) > Date.now() + 55 * 60000);

  // 4. Crashed session stops touching -> once expires_at passes, another agent claims same paths cleanly without force
  const expiredIso = new Date(Date.now() - 5 * 60000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  db.db.prepare('UPDATE claims SET expires_at = ? WHERE scope_key = ?').run(expiredIso, 'auth:core');
  assert.equal(db.renewAgentLeases('claude', { forceCheck: true }), 0, 'already-expired lease is never resurrected');

  const takeover = db.claimTarget({
    scope_key: 'auth:takeover',
    project: 'web',
    target: 'Auth core takeover',
    owner: 'codex',
    paths: ['src/auth/**'],
  });
  assert.equal(takeover.ok, true, 'expired file lease allows clean claim without force');
  assert.equal(takeover.conflict, false);
  assert.equal(takeover.claim.owner, 'codex');
  assert.ok(takeover.claim.expires_at, 'new owner file lease also defaults to 60m TTL');
});

test('v3.2.1 Windows verbatim path stripping, isMainModule matching, and verbatim child-process launch (#27)', async (t) => {
  // 1. Pure string normalization (cross-platform)
  assert.equal(
    stripWindowsVerbatimPrefix('\\\\?\\C:\\Users\\dev\\AppData\\Local\\Agent Hub\\runtime\\src\\server.mjs'),
    'C:\\Users\\dev\\AppData\\Local\\Agent Hub\\runtime\\src\\server.mjs',
  );
  assert.equal(
    stripWindowsVerbatimPrefix('\\\\?\\UNC\\server\\share\\dir'),
    '\\\\server\\share\\dir',
  );
  assert.equal(
    stripWindowsVerbatimPrefix('\\\\?\\unc\\fileserver\\rooms\\hub'),
    '\\\\fileserver\\rooms\\hub',
  );
  assert.equal(
    stripWindowsVerbatimPrefix('C:\\Users\\dev\\AppData\\Local\\Agent Hub\\runtime\\src\\server.mjs'),
    'C:\\Users\\dev\\AppData\\Local\\Agent Hub\\runtime\\src\\server.mjs',
  );
  assert.equal(stripWindowsVerbatimPrefix('\\\\server\\share\\dir'), '\\\\server\\share\\dir');
  assert.equal(stripWindowsVerbatimPrefix('/Users/dev/agent-hub/src/server.mjs'), '/Users/dev/agent-hub/src/server.mjs');
  assert.equal(stripWindowsVerbatimPrefix('\\\\?\\'), '\\\\?\\');
  assert.equal(stripWindowsVerbatimPrefix('\\\\?\\UNC\\'), '\\\\?\\UNC\\');
  assert.equal(stripWindowsVerbatimPrefix(''), '');
  assert.equal(stripWindowsVerbatimPrefix(null), '');

  // 2. isMainModule matches standard and \\?\ verbatim entry paths
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const serverAbs = path.join(repoRoot, 'src', 'server.mjs');
  const cliAbs = path.join(repoRoot, 'cli.mjs');
  const serverUrl = pathToFileURL(serverAbs).href;

  assert.equal(isMainModule(serverAbs, serverUrl), true);
  assert.equal(isMainModule(`\\\\?\\${serverAbs}`, serverUrl), true);
  assert.equal(isMainModule(cliAbs, serverUrl), false);
  assert.equal(isMainModule(`\\\\?\\${cliAbs}`, serverUrl), false);
  assert.equal(isMainModule('', serverUrl), false);
  if (process.platform === 'win32') {
    assert.equal(isMainModule(`\\\\?\\${serverAbs.toLowerCase()}`, serverUrl, 'win32'), true);
  }

  // 3. Real Windows child-process smoke tests launching via \\?\ verbatim paths.
  // Passing `--preserve-symlinks-main` ensures both Node 22 and Node 24 deliver the
  // literal `\\?\...` path in `process.argv[1]` (Node 24's default resolver otherwise
  // crashes in `fs.realpathSync` with `EISDIR lstat 'C:'` before user code runs).
  if (process.platform === 'win32') {
    const cliVerbatim = `\\\\?\\${cliAbs}`;
    const cliRes = spawnSync(
      process.execPath,
      ['--no-warnings', '--preserve-symlinks-main', cliVerbatim, '--version'],
      {
        cwd: repoRoot,
        encoding: 'utf8',
        timeout: 10_000,
      },
    );
    assert.equal(cliRes.status, 0, `verbatim cli.mjs failed: stderr=${cliRes.stderr}`);
    assert.equal(cliRes.stdout.trim(), `agent-hub v${VERSION}`);
    assert.equal(cliRes.stderr, '');

    const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-verbatim-srv-'));
    const serverVerbatim = `\\\\?\\${serverAbs}`;
    const child = spawn(
      process.execPath,
      ['--no-warnings', '--preserve-symlinks-main', serverVerbatim],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          AGENT_HUB_HOST: '127.0.0.1',
          AGENT_HUB_PORT: '0',
          AGENT_HUB_DATA_DIR: tmpDataDir,
          AGENT_HUB_RUNNERS: '0',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );

    t.after(async () => {
      if (child.exitCode === null && !child.killed) {
        child.kill();
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 3000);
          child.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      fs.rmSync(tmpDataDir, { recursive: true, force: true });
    });

    const listeningUrl = await new Promise((resolve, reject) => {
      let stdoutBuf = '';
      let stderrBuf = '';
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for verbatim server.mjs (stdout=${stdoutBuf}, stderr=${stderrBuf})`));
      }, 10_000);

      child.stdout.on('data', (chunk) => {
        stdoutBuf += chunk.toString('utf8');
        const m = stdoutBuf.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
      child.stderr.on('data', (chunk) => {
        stderrBuf += chunk.toString('utf8');
      });
      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        reject(
          new Error(
            `verbatim server.mjs exited prematurely (code=${code}, signal=${signal}, stdout=${stdoutBuf}, stderr=${stderrBuf})`,
          ),
        );
      });
    });

    const healthRes = await fetch(`${listeningUrl}/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.service, 'agent-hub');
    assert.equal(health.version, VERSION);
  }
});
test('Large file approval inputs stay readable and oversized previews explicitly report truncation', t => {
  const hub = new HubDB(':memory:');
  t.after(() => hub.close());
  const store = new RunnerStore(hub);
  const input = {Content: 'extends Control\n'.repeat(3200), Overwrite: true, Path: 'panel.gd', paths: ['panel.gd']};
  const base = {run_id:'fixture',agent_id:'gemini',tool_name:'file_change'};
  const normal = store.createApproval({...base, id:'ordinary', input});
  assert.deepEqual(normal.input,input);
  const big = store.createApproval({...base, id:'long', input:{...input, Content: '"'.repeat(200000)}});
  assert.equal(big.input.truncated,true);
  assert.equal(big.input.Path,input.Path);
  assert.ok(big.input.preview.length > 0 && JSON.stringify(big.input).length <= 131072);
  const shell = store.createApproval({...base, id:'shell',tool_name:'shell',input:{command:'x'.repeat(30000)}});
  assert.equal(shell.input.truncated,true);
  assert.equal(shell.input.command,undefined);
  assert.ok(JSON.stringify(shell.input).length <= 20000);
});
