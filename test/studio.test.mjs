import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createHubServer } from '../src/server.mjs';
import { codexUpdatePath } from '../src/runners/adapters/codex-app-server.mjs';
import { nextRound } from '../src/studio-board.mjs';
import { runProjectCheck } from '../src/studio-checks.mjs';

const channel = 'general';
const card = {
  title: 'First step', brief: 'Make the counter increment on open.', worker: 'claude', reviewer: 'gemini',
  files: ['counter.mjs'], depends: [], priority: 'normal',
};
const plan = { ids: ['S-1'], hours: 1, access: 'edit', checks: 'node', corrections: 1 };

function folder(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-')));
  t.after(() => fs.promises.rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }));
  return root;
}

async function fixture(t, handle = () => {}) {
  let closed = false;
  t.after(close);
  const root = folder(t);
  const dataDir = folder(t);
  const rootDir = folder(t);
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  const file = path.join(root, 'counter.mjs');
  fs.writeFileSync(file, 'export const value = 0;\n');
  fs.writeFileSync(path.join(root, 'counter.test.mjs'), [
    "import { value } from './counter.mjs';",
    "import assert from 'node:assert/strict';",
    'assert.ok(value > 0, "Counter must be positive");',
  ].join('\n'));
  git('add', '--', 'counter.mjs', 'counter.test.mjs');
  git('-c', 'user.name=Studio', '-c', 'user.email=studio@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Start');
  fs.writeFileSync(path.join(root, 'existing.txt'), 'unrelated local draft\n');
  const turns = [];
  const events = new EventEmitter();
  const options = {
    dataDir, rootDir, port: 0, host: '127.0.0.1', bridgeEnabled: false,
    runnerSessionFactory(kind, { config, readSource }) {
      const session = new EventEmitter();
      session.start = async () => {};
      session.stop = async () => { session.stopped = true; };
      session.close = async () => {};
      session.readSource = readSource;
      session.responses = [];
      session.respondPermission = (id, decision) => { session.responses.push({ id, ...decision }); return true; };
      session.interrupt = () => {
        session.emit('turn_end', { ok: false, error: 'Stopped' });
        return true;
      };
      session.sendTurn = (prompt, opts) => {
        const turn = {
          agent: config.id, session, config, prompt, opts, root, file,
          done: text => session.emit('turn_end', { ok: true, resultText: text }),
          error: error => session.emit('turn_end', { ok: false, error }),
        };
        turns.push(turn);
        events.emit('start', turn);
        handle(turn, turns.length);
      };
      return session;
    },
  };
  const hub = createHubServer(options);
  const { url } = await hub.listen();
  async function close() { if (!closed) { closed = true; await hub.close(); } }
  const runner = hub.runtime.runner;
  for (const [id, provider] of [['claude', 'claude'], ['gemini', 'acp'], ['other', 'claude']]) {
    const config = { id, role: id, provider, command: ['node'], cwd: root, enabled: true, hubTools: false, approvalMode: 'ask' };
    if (runner.agents.has(id)) runner.updateAgent(id, config);
    else runner.createAgent(config);
  }
  const headers = { Origin: url, 'Content-Type': 'application/json' };
  const login = await fetch(url + '/api/auth/login', { method: 'POST', headers, body: JSON.stringify({ token: hub.token }) });
  assert.equal(login.status, 200);
  const owner = { ...headers, Cookie: login.headers.get('set-cookie').split(';')[0] };
  let revision = 0;
  async function request(action = '', input = {}, status = 200) {
    const res = await fetch(url + '/api/studio?channel=general', action
      ? { method: 'POST', headers: owner, body: JSON.stringify({ channel, action, revision, ...input }) }
      : { headers: owner });
    const data = await res.json();
    assert.equal(res.status, status, JSON.stringify(data).slice(0, 1500));
    if (res.ok) revision = data.board.revision;
    return data;
  }
  async function finish() {
    const current = hub.runtime.studio.sessions.get(channel);
    if (current) await current.finished;
    return request();
  }
  await request('project', { root });
  return { request, finish, events, file, root, git, hub, turns, runner, url, headers, options, close };
}

test('Studio is owner-only, validates scoped paths, identities, stale revisions and dependency cycles', async t => {
  const { hub, request, url, headers, root } = await fixture(t);
  const scoped = hub.db.createParticipantToken({ agent_id: 'codex' });
  for (const token of [hub.token, scoped.token]) {
    for (const method of ['GET', 'POST']) {
      const result = await fetch(url + '/api/studio?channel=general', {
        method, headers: { ...headers, Authorization: 'Bearer ' + token },
        body: method === 'POST' ? JSON.stringify({ channel, action: 'start', ...plan }) : undefined,
      });
      assert.equal(result.status, 403);
    }
  }
  await request('card', { ...card, revision: 0 }, 409);
  await request('card', { ...card, worker: 'gemini' }, 400);
  await request('card', { ...card, fallback: 'gemini' }, 400);
  fs.linkSync(path.join(root, 'existing.txt'), path.join(root, 'linked.txt'));
  for (const f of ['../x.js', '.git/hooks/a.js', 'secret.mjs', 'linked.txt', 'x.js/../a.js', 'x.js/../x.js', 'counter.mjs/nested.js', 'NUL.js', 'a\u0007.js', 'x/y.mjs', '/mnt/a.mjs']) {
    await request('card', { ...card, files: [f] }, 400);
  }
  await request('card', card);
  await request('card', { ...card, depends: ['S-1'] });
  await request('card', { ...card, id: 'S-1', depends: ['S-2'] }, 400);
  await request('remove', { id: 'S-1' }, 400);
  await request('start', { ...plan, ids: ['S-2'] }, 400);
  await request('start', { ...plan, checks: 'custom shell' }, 400);
  assert.equal((await request()).board.cards.length, 2);
});

test('Studio runs real Git checkpoints and Node checks, repairs a failure, requests review and records an independent pass', async t => {
  let works = 0;
  let reviews = 0;
  const f = await fixture(t, turn => {
    if (turn.agent === 'claude') {
      works++;
      turn.session.emit('permission', { requestId: 'edit', toolName: 'Edit',
        input: { file_path: 'counter.mjs', old_string: 'value', new_string: 'value2' } });
      fs.writeFileSync(turn.file, 'export const value = ' + (works === 1 ? -1 : works - 1) + ';\n');
      turn.done('Updated counter');
    } else {
      reviews++;
      turn.session.emit('permission', { requestId: 'edit', toolName: 'Edit',
        input: { file_path: 'counter.mjs', old_string: 'value', new_string: 'value2' } });
      turn.done(reviews === 1 ? 'STUDIO_CHANGES\nUse the agreed initial value.' : 'STUDIO_PASS\nThe value is correct and tests pass.');
    }
  });
  const { request, finish, turns } = f;
  await request('remember', { category: 'Architecture', content: 'Use one counter per project.' });
  await request('card', card);
  await request('start', { ...plan, corrections: 2 });
  const { board, report } = await finish();
  assert.equal(report.status, 'completed', JSON.stringify(report));
  assert.equal(board.cards[0].state, 'done');
  assert.equal(turns.length, 5);
  assert.ok(turns.every(turn => turn.session.stopped));
  for (const state of f.runner.agents.values()) assert.equal(state.sessionsByChannel.has(channel), false);
  assert.ok(turns.every(turn => turn.prompt.includes('one counter per project')));
  assert.equal(turns[0].session.responses[0].behavior, 'allow');
  assert.equal(turns[0].session.responses[0].always, false);
  assert.equal(turns[2].session.responses[0].behavior, 'deny');
  assert.equal(turns[2].opts.overrides.planMode, true);
  assert.match(turns[1].prompt, /Counter must be positive/);
  assert.match(turns[2].prompt, /diff --git a\/counter.mjs/);
  assert.match(turns[3].prompt, /Use the agreed initial value/);
  const entry = report.entries[0];
  assert.equal(entry.attempts[0].checks[1].ok, false);
  assert.equal(entry.attempts[1].review.passed, false);
  assert.equal(entry.attempts[2].review.passed, true);
  assert.match(report.summary, /approved by @gemini/);
  assert.equal(f.git('show', entry.before.ref + ':counter.mjs'), 'export const value = 0;\n');
  assert.equal(f.git('show', entry.after.ref + ':counter.mjs'), 'export const value = 2;\n');
  assert.equal(f.git('diff', '--cached', '--name-only'), '');
  assert.match(f.git('status', '--short'), /\?\? existing.txt/);
  await f.close();
  const reopened = createHubServer(f.options);
  try {
    const state = reopened.runtime.studio.view(channel);
    assert.equal(state.report.id, report.id);
    assert.equal(state.memory[0].content, 'Use one counter per project.');
    assert.equal(state.board.cards[0].state, 'done');
  } finally { await reopened.close(); }
});

test('Studio respects priorities and dependencies, switches worker once on quota and keeps the original reviewer', async t => {
  const f = await fixture(t, turn => {
    if (turn.agent === 'claude') return turn.error('rate limit exceeded, 429');
    if (turn.agent === 'gemini') return turn.done('STUDIO_PASS\nThe scoped change matches the task.');
    fs.appendFileSync(turn.file, '// reviewed update\n');
    turn.done('Implemented');
  });
  const { request, finish, turns } = f;
  await request('card', { ...card, priority: 'low', fallback: 'other' });
  await request('card', { ...card, worker: 'other', priority: 'high', depends: ['S-1'] });
  await request('card', { ...card, worker: 'other', title: 'Ready first', priority: 'normal' });
  await request('start', { ...plan, checks: 'git', ids: ['S-1','S-2','S-3'] });
  const { report } = await finish();
  assert.equal(report.status, 'completed', JSON.stringify(report));
  assert.deepEqual(report.entries.map(entry => entry.id), ['S-3','S-1','S-2']);
  assert.deepEqual(turns.map(turn => turn.agent), ['other','gemini','claude','other','gemini','other','gemini']);
  assert.match(turns[3].prompt, /quota handoff/);
  assert.equal(report.entries[1].attempts[0].review.agent, 'gemini');
});

test('Studio rejects an ambiguous review and stops on a change outside the card', async t => {
  const f = await fixture(t, turn => {
    if (turn.agent === 'gemini') return turn.done('I think it looks okay');
    fs.appendFileSync(turn.file, '// First change\n');
    turn.done('Made a change');
  });
  await f.request('card', card);
  await f.request('start', { ...plan, checks: 'git' });
  const first = await f.finish();
  assert.equal(first.board.cards[0].state, 'blocked');
  assert.match(first.report.reason, /clear verdict/);
  await f.request('retry', { id: 'S-1' });
  f.events.once('start', turn => fs.appendFileSync(path.join(turn.root, 'existing.txt'), 'unexpected update\n'));
  await f.request('start', { ...plan, checks: 'git' });
  const last = await f.finish();
  assert.equal(last.reports.length, 2);
  assert.match(last.report.reason, /outside the card/);
  assert.equal(f.turns.length, 3);
});

test('Studio revokes a timed file grant and stops only its own turn, leaving ordinary queued work intact', async t => {
  const f = await fixture(t);
  await f.request('card', card);
  const wait = once(f.events, 'start');
  const { active } = await f.request('start', plan);
  await f.request('start', plan, 409);
  await f.request('card', card, 409);
  await f.request('stop', { runId: 'stale' }, 409);
  const [turn] = await wait;
  const permission = (id, file) => turn.session.emit('permission', {
    requestId: id, toolName: 'Read', input: { file_path: file },
  });
  permission('file', 'counter.mjs');
  permission('other', 'existing.txt');
  assert.equal(turn.session.responses.length, 1);
  assert.equal(turn.session.responses[0].id, 'file');
  const [approvalId] = f.runner.pendingApprovals.keys();
  assert.ok(approvalId);
  assert.throws(() => f.runner.decideApproval(approvalId, { decision: 'allow_always' }), /only be allowed once/);
  const { message } = f.hub.runtime.postAndBroadcast({ sender: 'human', channel, body: 'Ordinary work', wake: false });
  const ordinary = f.runner.wakeAgent('claude', message);
  assert.ok(ordinary.queued);
  const next = once(f.events, 'start');
  await f.request('stop', { runId: active });
  const [after] = await next;
  assert.match(after.prompt, /Ordinary work/);
  turn.done('Late duplicate result');
  permission('late', 'counter.mjs');
  assert.equal(turn.session.responses.at(-1).behavior, 'deny');
  assert.equal(f.runner.agents.get('claude').current.run_id, ordinary.run_id);
  after.done('Ordinary reply');
  const { report, board } = await f.finish();
  assert.equal(report.status, 'stopped');
  assert.equal(report.entries[0].attempts[0].turns[0].grants.length, 1);
  assert.equal(board.cards[0].state, 'blocked');
});

test('Studio holds dependent cards when a check fails and the correction allowance is exhausted', async t => {
  const f = await fixture(t, turn => {
    fs.writeFileSync(turn.file, 'export const value = -12;\n');
    turn.done('Updated');
  });
  await f.request('card', card);
  await f.request('card', { ...card, depends: ['S-1'] });
  await f.request('start', { ...plan, ids: ['S-1','S-2'], corrections: 0 });
  const { report, board } = await f.finish();
  assert.equal(report.status, 'needs attention');
  assert.deepEqual(board.cards.map(item => item.state), ['blocked', 'ready']);
  assert.equal(f.turns.length, 1);
  assert.match(board.cards[1].note, /Waiting for S-1/);
});

test('Studio recovers a persisted active session without replaying its authority, and follows channel renames', async t => {
  const f = await fixture(t);
  const studio = f.hub.runtime.studio;
  f.hub.db.ensureChannel('release');
  const fresh = studio.store.load('release');
  fresh.root = f.root;
  fresh.cards.push({ ...card, id: 'S-1', state: 'working' });
  const active = { id: 'interrupted-batch', status: 'running', started: Date.now(), current: 'S-1', ids: ['S-1'], entries: [] };
  studio.store.save(fresh, active);
  assert.throws(() => f.hub.db.renameChannel('release', 'qa'), /Stop the Studio/);
  await f.close();
  const reopened = createHubServer(f.options);
  try {
    const restored = reopened.runtime.studio.view('release');
    assert.equal(restored.active, '');
    assert.equal(restored.report.status, 'interrupted');
    assert.equal(restored.board.cards[0].state, 'blocked');
    reopened.db.renameChannel('release', 'qa');
    assert.equal(reopened.runtime.studio.view('qa').report.id, active.id);
    reopened.db.deleteChannel('qa');
    assert.equal(reopened.runtime.studio.store.reports('qa').length, 0);
  } finally { await reopened.close(); }
});

test('Studio cancels a running check and reports its timeout', async t => {
  const dir = folder(t);
  fs.writeFileSync(path.join(dir, 'slow.test.mjs'), 'setTimeout(() => {}, 60000);');
  const controller = new AbortController();
  const testRun = runProjectCheck(dir, 'node', controller.signal, 500);
  const result = await testRun;
  assert.equal(result.ok, false);
  assert.match(result.output, /time limit/);
  const cancelled = runProjectCheck(dir, 'node', controller.signal);
  await delay(100);
  controller.abort();
  assert.match((await cancelled).output, /stopped/);
});

test('Codex one-shot permission requires a current single-file update with no rename, delete or root grant', () => {
  const scope = { threadId: 'thread', turnId: 'turn', itemId: 'item' };
  const update = { path: 'counter.mjs', kind: { type: 'update', move_path: null }, diff: '@@ -1 +1 @@\n-old\n+new\n' };
  const resolve = (params, changes = [update]) => codexUpdatePath({ ...scope, ...params }, changes, 'thread', 'turn');
  assert.equal(resolve({}), update.path);
  for (const extra of [{ threadId: 'old' }, { turnId: 'old' }, { itemId: '' }, { grantRoot: '.' }, { fileChanges: [] }]) {
    assert.equal(resolve(extra), '');
  }
  for (const extra of [{ kind: { type: 'update', move_path: 'old.mjs' } }, { kind: { type: 'delete' } },
    { kind: { type: 'add' } }, { movePath: 'old.mjs' }, { diff: '@@ -1 +1 @@\n-old\n' }, { diff: '' }]) {
    assert.equal(resolve({}, [{ ...update, ...extra }]), '');
  }
  assert.equal(resolve({}, [update, update]), '');
  assert.equal(resolve({}, []), '');
});

test('Studio allows Codex to edit one approved existing file once and keeps broader requests manual', async t => {
  const f = await fixture(t);
  const config = { id: 'codex', provider: 'codex', command: ['node'], cwd: f.root, enabled: true, role: 'test' };
  if (f.runner.agents.has('codex')) f.runner.updateAgent('codex', config);
  else f.runner.createAgent(config);
  f.runner.updateAgent('codex', { approvalMode: 'read-only' });
  await f.request('card', { ...card, worker: 'codex' }, 400);
  f.runner.updateAgent('codex', { approvalMode: 'ask' });
  await f.request('card', { ...card, worker: 'codex' });
  const wait = once(f.events, 'start');
  const { active } = await f.request('start', plan);
  const [turn] = await wait;
  const patch = { toolName: 'file_change', toolUseId: 'item', input: { grantRoot: '', itemId: 'item', paths: ['counter.mjs'] } };
  for (const [index, extra] of [
    {}, { codexUpdatePath: 'existing.txt' }, { codexUpdatePath: 'counter.mjs', input: { ...patch.input, grantRoot: '.' } },
    { codexUpdatePath: 'counter.mjs' },
  ].entries()) turn.session.emit('permission', { ...patch, ...extra, requestId: String(index) });
  assert.deepEqual(turn.session.responses.map(p => [p.id, p.behavior, p.always]), [['3', 'allow', false]]);
  assert.equal(f.runner.pendingApprovals.size, 3);
  await f.request('stop', { runId: active });
  assert.equal((await f.finish()).report.status, 'stopped');
});

test('Studio rejects ignored paths and stops when the index changes, preserving the actual staged edits', async t => {
  const f = await fixture(t, turn => {
    fs.writeFileSync(turn.file, 'export const value = 1;\n');
    f.git('add', '--', 'counter.mjs');
    turn.done('Staged the update');
  });
  fs.writeFileSync(path.join(f.root, '.gitignore'), 'ignored.mjs\n');
  fs.writeFileSync(path.join(f.root, 'ignored.mjs'), 'This file is outside checkpoints');
  await f.request('project', { root: folder(t) }, 400);
  await f.request('card', { ...card, files: ['ignored.mjs'] }, 400);
  await f.request('card', card);
  await f.request('start', plan);
  const { report, board } = await f.finish();
  assert.equal(report.status, 'interrupted');
  assert.match(report.reason, /staged files changed/);
  assert.equal(board.cards[0].state, 'blocked');
  assert.equal(f.git('show', ':counter.mjs'), 'export const value = 1;\n');
  assert.equal(f.turns.length, 1);
});

test('Studio enforces the per-turn cap, session expiry and exact room binding without replaying grants', async t => {
  const f = await fixture(t);
  await f.request('card', card);
  const wait = once(f.events, 'start');
  await f.request('start', { ...plan, access: 'read' });
  const [turn] = await wait;
  const read = i => turn.session.emit('permission', { requestId: 'r' + i, toolName: 'Read', input: { file_path: turn.file } });
  for (let i = 0; i < 25; i++) read(i);
  assert.equal(turn.session.responses.length, 24);
  assert.equal(f.runner.pendingApprovals.size, 1);
  const session = f.hub.runtime.studio.sessions.get(channel);
  session.run.expires = Date.now() - 1;
  const [key] = f.runner.pendingApprovals.keys();
  assert.throws(() => f.runner.decideApproval(key, { decision: 'allow' }), /no longer active/);
  read(26);
  assert.equal(turn.session.responses.at(-1).behavior, 'deny');
  const state = await f.finish();
  assert.equal(state.report.status, 'expired');
  assert.equal(state.active, '');
  assert.equal(state.report.entries[0].attempts[0].turns[0].grants.length, 24);
  assert.equal(state.board.cards[0].state, 'blocked');
  assert.equal(state.grant, null);
});

test('Studio remembers the selected check, keeps project notes current and serves the chosen report without switching projects', async t => {
  const f = await fixture(t, turn => {
    if (turn.agent === 'gemini') return turn.done('STUDIO_PASS\nScoped change and test both match.');
    fs.writeFileSync(turn.file, 'export const value = ' + (f.turns.length === 1 ? -1 : 2) + ';\n');
    turn.done('Done');
  });
  const note = await f.request('remember', { category: 'Art direction', content: 'First draft' });
  const revised = await f.request('remember', { category: 'Art direction', content: 'Painted backgrounds', noteId: note.memory[0].id });
  assert.equal(revised.memory.length, 1);
  assert.equal(revised.memory[0].content, 'Painted backgrounds');
  await f.request('card', card);
  await f.request('start', { ...plan, corrections: 0 });
  const first = await f.finish();
  assert.equal(first.board.checks, 'node');
  assert.equal(first.report.status, 'needs attention');
  await f.request('retry', { id: 'S-1' });
  await f.request('start', { ...plan, checks: 'git' });
  const last = await f.finish();
  assert.equal(last.report.status, 'completed');
  assert.equal(last.reports.length, 2);
  assert.equal(last.board.checks, 'git');
  const old = f.hub.runtime.studio.view(channel, first.report.id);
  assert.equal(old.report.status, 'needs attention');
  assert.equal(old.report.checks, 'node');
  assert.ok(f.turns.every(turn => turn.prompt.includes('Painted backgrounds') && !turn.prompt.includes('First draft')));
  const recent = f.hub.db.readMessages({ channel, limit: 10 });
  const finished = recent.filter(m => m.meta?.studio_ended);
  assert.equal(finished.length, 2);
  for (const msg of finished) {
    assert.equal(msg.sender, 'system');
    assert.ok(!msg.body.includes(f.root));
    assert.ok(!msg.body.includes('Painted backgrounds'));
  }
  const cleared = await f.request('forget', { noteId: revised.memory[0].id });
  assert.equal(cleared.memory.length, 0);
});

test('Studio Codex worker reads only its assigned source during the live grant', async t => {
  const f = await fixture(t);
  const config = { id:'codex', provider:'codex', command:['node'], cwd:f.root, enabled:true, role:'test', approvalMode:'ask' };
  if (f.runner.agents.has('codex')) f.runner.updateAgent('codex',config);
  else f.runner.createAgent(config);
  await f.request('card',{...card,worker:'codex'});
  const wait = once(f.events,'start');
  const {active} = await f.request('start',plan);
  const [turn] = await wait;
  const read = turn.session.readSource;
  assert.equal(typeof read,'function');
  assert.equal(read('counter.mjs'),'export const value = 0;\n');
  for (const path of ['existing.txt','../counter.mjs',turn.file,'counter.test.mjs','',null])
    assert.equal(read(path),null);
  assert.equal(f.runner.pendingApprovals.size,0);
  const session = f.hub.runtime.studio.sessions.get(channel);
  assert.equal(session.run.entries[0].attempts[0].turns[0].grants.length,1);
  fs.writeFileSync(turn.file,'const key = "sk-' + 'a'.repeat(28) + '";');
  assert.match(read('counter.mjs'),/redacted/);
  fs.writeFileSync(turn.file,'x'.repeat(512*1024+1));
  assert.equal(read('counter.mjs'),null);
  fs.writeFileSync(turn.file,'export const value = 0;\n');
  await f.request('stop',{runId:active});
  assert.equal(read('counter.mjs'),null);
  await f.finish();
});

const parallelPlan = { ...plan, ids: ['S-1', 'S-2', 'S-3'], concurrency: 3 };
const owners = ['claude', 'gemini', 'other'];
const targets = ['counter.mjs', 'left[1].mjs', 'right.mjs'];

async function parallelBoard(f) {
  for (const [i, file] of targets.entries()) {
    if (i) fs.writeFileSync(path.join(f.root, file), '// draft\n');
    await f.request('card', {
      ...card, worker: owners[i], reviewer: owners[(i + 1) % 3],
      files: [file, 'existing.txt'], writeFiles: [file],
    });
  }
}

test('Studio holds three concurrent write locks, shares reads and isolates reviews and retries', { timeout: 30000 }, async t => {
  const ready = Promise.withResolvers();
  let reviewed = 0;
  const f = await fixture(t, (turn, count) => {
    if (count <= 3) {
      if (count === 3) ready.resolve();
      return;
    }
    if (turn.prompt.includes('STUDIO_PASS')) {
      reviewed++;
      return turn.done(reviewed === 2 ? 'STUDIO_CHANGES\nCorrect the left draft.' : 'STUDIO_PASS\nPatch is scoped.');
    }
    fs.appendFileSync(path.join(turn.root, targets[1]), '// corrected\n');
    turn.done('Corrected');
  });
  await parallelBoard(f);
  await f.request('start', { ...parallelPlan, concurrency: 4 }, 400);
  await f.request('start', parallelPlan);
  await ready.promise;
  const live = await f.request();
  assert.deepEqual(live.report.locks.map(lock => lock.write), targets.map(file => [file]));
  assert.ok(live.board.cards.every(c => c.state === 'working'));
  const { session } = f.turns.find(turn => turn.agent === 'claude');
  session.emit('permission', { requestId: 'read', toolName: 'Read', input: { file_path: 'existing.txt' } });
  for (const file of ['existing.txt', targets[1], targets[0]]) {
    session.emit('permission', { requestId: file, toolName: 'Edit',
      input: { file_path: file, old_string: 'value', new_string: 'new' } });
  }
  assert.deepEqual(session.responses.map(r => r.behavior), ['allow', 'deny', 'deny', 'allow']);
  for (const turn of f.turns.slice(0, 3)) {
    const i = owners.indexOf(turn.agent);
    fs.writeFileSync(path.join(f.root, targets[i]), 'export const value = ' + (i + 1) + ';\n');
    turn.done('Changed');
  }
  const { report } = await f.finish();
  assert.equal(report.status, 'completed', report.reason);
  assert.deepEqual(report.locks, []);
  assert.deepEqual(report.entries.map(e => e.attempts.length), [1, 2, 1]);
  assert.equal(f.turns[6].agent, 'gemini');
  const reviews = f.turns.filter(turn => turn.prompt.includes('STUDIO_PASS'));
  assert.equal(reviews.length, 4);
  for (const [i, review] of reviews.entries()) {
    const own = targets[i === 3 ? 1 : i];
    assert.ok(review.prompt.includes('diff --git a/' + own));
    assert.equal(review.prompt.match(/diff --git/g).length, 1);
  }
  assert.deepEqual(report.entries.map(e => e.attempts.at(-1).changed), targets.map(file => [file]));
  assert.equal(new Set(report.entries.map(e => e.attempts[0].checks[1].elapsed)).size, 1);
});

test('Studio revokes all running workers on stop, leaves queued work ready and releases locks', { timeout: 15000 }, async t => {
  const ready = Promise.withResolvers();
  const f = await fixture(t, (_, count) => { if (count === 2) ready.resolve(); });
  await parallelBoard(f);
  const { active } = await f.request('start', { ...parallelPlan, concurrency: 2 });
  await ready.promise;
  await f.request('stop', { runId: active });
  const { report, board } = await f.finish();
  assert.deepEqual(board.cards.map(c => c.state), ['blocked', 'blocked', 'ready']);
  assert.deepEqual(report.locks, []);
  assert.equal(f.turns.length, 2);
  assert.ok(f.turns.every(turn => turn.session.stopped));
});

test('Studio waits for exclusive paths, readers, dependencies and repeated workers', () => {
  const cards = [
    ['a', ['main.js', 'shared.js'], ['main.js']],
    ['b', ['MAIN.js']],
    ['c', ['other.js', 'main.js'], ['other.js']],
    ['d', ['shared.js']],
    ['a', ['free.js']],
    ['e', ['later.js'], undefined, ['S-1']],
    ['f', ['open.js', 'shared.js'], ['open.js']],
  ].map(([worker, files, writeFiles, depends = []], i) => ({
    ...card, id: 'S-' + (i + 1), state: 'ready', worker, files, writeFiles, depends,
  }));
  const next = () => nextRound({ cards }, { ids: cards.map(c => c.id), concurrency: 3 }).map(c => c.id);
  assert.deepEqual(next(), ['S-1', 'S-7']);
  cards[0].state = 'done';
  assert.deepEqual(next(), ['S-2', 'S-4', 'S-5']);
});

test('Studio rejects invalid write subsets and detects unmediated context edits across a round', async t => {
  const f = await fixture(t, turn => {
    if (turn.agent === 'claude') fs.appendFileSync(path.join(turn.root, 'existing.txt'), 'unexpected');
    turn.done('Finished');
  });
  await f.request('card', { ...card, writeFiles: ['existing.txt'] }, 400);
  await f.request('card', { ...card, writeFiles: [] }, 400);
  await parallelBoard(f);
  await f.request('start', parallelPlan);
  const { report } = await f.finish();
  assert.match(report.reason, /outside the card.*existing.txt/);
  assert.deepEqual(report.locks, []);
});
