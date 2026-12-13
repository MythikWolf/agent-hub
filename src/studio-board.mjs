import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { looksLikeSecret } from './runners/schema.mjs';
import { existingSource, project } from './runners/delegation.mjs';
import { checkLabels } from './studio-checks.mjs';

export function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function text(value, name, max, required = true) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if ((required && !clean) || clean.length > max || clean.includes('\0')) fail('Check ' + name + ' (up to ' + max + ' characters).');
  if (looksLikeSecret(clean)) fail('Remove credentials from ' + name + '.');
  return clean;
}

function choice(value, options, name) {
  if (!options.includes(value)) fail('Choose a valid ' + name + '.');
  return value;
}

function uniqueList(value, max, name) {
  if (!Array.isArray(value) || value.length > max || value.some(v => typeof v !== 'string')) fail('Check ' + name + '.');
  return [...new Set(value.map(v => v.trim()).filter(Boolean))];
}

function contains(root, other) {
  const rel = path.relative(root, other);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

export function projectRoot(config, input) {
  let root;
  try { root = project(text(input, 'project folder', 500)); }
  catch { fail('Choose an existing local project folder using an absolute path.'); }
  for (const directory of [config.rootDir, config.dataDir]) {
    const excluded = fs.realpathSync.native(directory);
    if (contains(root, excluded) || contains(excluded, root)) fail('Keep the running Hub and its data separate from this project.');
  }
  return root;
}

export function validateFiles(root, paths) {
  const files = uniqueList(paths, 12, 'the file list (up to 12 files)').map(file => file.replaceAll('\\', '/'));
  if (!files.length) fail('Name at least one source file relative to this project.');
  for (const file of files) {
    // A new leaf still needs normal approval before its first write.
    if (existingSource(root, file, { missingLeaf: true })) continue;
    fail('Use ordinary project-relative source paths. Check ' + file.slice(0, 120) + '.');
  }
  return [...new Set(files)];
}

export function getCard(board, id) {
  const card = board.cards.find(item => item.id === id);
  if (!card) fail('That card is no longer on this board.', 404);
  return card;
}

function verifyDependencies(board) {
  const seen = new Set();
  const visiting = new Set();
  function visit(card) {
    if (visiting.has(card.id)) fail('These dependencies would create a cycle.');
    if (seen.has(card.id)) return;
    visiting.add(card.id);
    for (const dep of card.depends) visit(getCard(board, dep));
    visiting.delete(card.id);
    seen.add(card.id);
  }
  for (const card of board.cards) visit(card);
}

export function saveCard(board, data, agents) {
  if (!board.root) fail('Set the project folder before adding cards.');
  if (!data.id && board.cards.length >= 200) fail('Archive finished cards to make space.');
  const current = data.id ? getCard(board, data.id) : null;
  if (current?.state === 'done') fail('Completed cards are part of the session record. Add a follow-up card.');
  const worker = choice(data.worker, agents, 'worker');
  const reviewer = choice(data.reviewer, agents, 'reviewer');
  if (worker === reviewer) fail('Choose a different agent to review the work.');
  const fallback = data.fallback ? choice(data.fallback, agents, 'backup worker') : '';
  if (fallback && [worker, reviewer].includes(fallback)) fail('The backup worker must be separate from the worker and reviewer.');
  const card = {
    id: current?.id || 'S-' + board.nextId++,
    title: text(data.title, 'a card title', 120),
    brief: text(data.brief, 'the task and acceptance criteria', 4000),
    worker, reviewer, fallback,
    priority: choice(data.priority, ['high', 'normal', 'low'], 'priority'),
    files: validateFiles(board.root, data.files),
    depends: uniqueList(data.depends, 50, 'dependencies'),
    state: 'ready', note: '',
  };
  card.writeFiles = data.writeFiles === undefined ? card.files : validateFiles(board.root, data.writeFiles);
  if (card.writeFiles.some(file => !card.files.includes(file))) fail('Every editable file must be in scope.');
  if (current) Object.assign(current, card);
  else board.cards.push(card);
  verifyDependencies(board);
}

export function removeCard(board, id) {
  const card = getCard(board, id);
  if (board.cards.some(other => other.state !== 'done' && other.depends.includes(id))) {
    fail('Another open card depends on this one. Edit that dependency first.');
  }
  board.cards.splice(board.cards.indexOf(card), 1);
  for (const other of board.cards) other.depends = other.depends.filter(dep => dep !== id);
}

export function sessionPlan(board, body) {
  const ids = uniqueList(body.ids, 50, 'the approved backlog (up to 50 cards)');
  if (!ids.length) fail('Select at least one card.');
  for (const id of ids) {
    const card = getCard(board, id);
    if (card.state !== 'ready') fail('Only ready cards can start. Review blocked work first.');
    if (card.depends.some(dep => !ids.includes(dep) && getCard(board, dep).state !== 'done')) {
      fail('Include all unfinished dependencies for ' + id + '.');
    }
    validateFiles(board.root, card.files);
  }
  const hours = choice(body.hours, [1, 4, 8, 12], 'time limit');
  const started = Date.now();
  return {
    id: crypto.randomUUID(), ids, started, expires: started + hours * 3600000, status: 'running',
    access: choice(body.access, ['ask', 'read', 'edit'], 'permission level'),
    checks: choice(body.checks, Object.keys(checkLabels), 'test command'),
    corrections: choice(body.corrections, [0, 1, 2], 'correction limit'),
    concurrency: choice(body.concurrency === undefined ? 1 : body.concurrency, [1, 2, 3], 'worker limit'),
    entries: [], current: '', locks: [], ended: null,
  };
}

// Select and reserve a whole round synchronously. Legacy cards own every file.
export function nextRound(board, run) {
  const order = { high: 0, normal: 1, low: 2 };
  const ready = board.cards.filter(card => run.ids.includes(card.id) && card.state === 'ready' &&
    card.depends.every(dep => getCard(board, dep).state === 'done'))
    .sort((a, b) => order[a.priority] - order[b.priority]);
  const selected = [];
  const readers = new Set();
  const writers = new Set();
  const key = file => file.replaceAll('\\', '/').normalize().toLowerCase();
  for (const card of ready) {
    if (selected.some(other => other.worker === card.worker)) continue;
    const write = card.writeFiles ?? card.files;
    if (card.files.some(file => writers.has(key(file))) || write.some(file => readers.has(key(file)))) continue;
    selected.push(card);
    for (const file of card.files) readers.add(key(file));
    for (const file of write) writers.add(key(file));
    if (selected.length === run.concurrency) break;
  }
  return selected;
}

export class StudioBoards {
  constructor(hub) {
    this.hub = hub;
    this.db = hub.db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS studio_boards (
        channel TEXT PRIMARY KEY REFERENCES channels(name) ON DELETE CASCADE,
        revision INTEGER NOT NULL, project_json TEXT NOT NULL, active_id TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS studio_reports (
        id TEXT PRIMARY KEY, channel TEXT NOT NULL REFERENCES studio_boards(channel) ON UPDATE CASCADE ON DELETE CASCADE,
        started INTEGER NOT NULL, report_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS studio_recent ON studio_reports(channel, started DESC);
    `);
  }

  load(channel) {
    const row = this.db.prepare('SELECT * FROM studio_boards WHERE channel=?').get(channel);
    if (!row) return { channel, revision: 0, root: '', nextId: 1, cards: [] };
    return { ...JSON.parse(row.project_json), channel, revision: row.revision };
  }

  save(board, run = null) {
    const { channel, revision, ...projectData } = board;
    const active = run?.status === 'running' ? run.id : '';
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = this.db.prepare(`
        INSERT INTO studio_boards (channel, revision, project_json, active_id) VALUES (?, ?, ?, ?)
        ON CONFLICT(channel) DO UPDATE SET revision=excluded.revision, project_json=excluded.project_json,
        active_id=excluded.active_id WHERE studio_boards.revision=?
      `).run(channel, revision + 1, JSON.stringify(projectData), active, revision);
      if (!result.changes) fail('The board changed. Refresh before saving.', 409);
      if (run) this.db.prepare(`
        INSERT INTO studio_reports (id,channel,started,report_json) VALUES (?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET report_json=excluded.report_json
      `).run(run.id, channel, run.started, JSON.stringify(run));
      this.db.exec('COMMIT');
      board.revision++;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  reports(channel) {
    return this.db.prepare(`
      SELECT id, started, json_extract(report_json,'$.status') AS status, json_extract(report_json,'$.ended') AS ended
      FROM studio_reports WHERE channel=? ORDER BY started DESC, rowid DESC LIMIT 20
    `).all(channel);
  }

  report(channel, id) {
    const row = this.db.prepare('SELECT report_json FROM studio_reports WHERE channel=? AND id=?').get(channel, id);
    return row ? JSON.parse(row.report_json) : null;
  }

  interrupted() {
    return this.db.prepare("SELECT channel, active_id FROM studio_boards WHERE active_id != ''").all();
  }

  memories(root) {
    if (!root) return [];
    return this.hub.recallMemory({ all: true, scope: 'project', project_dir: root, limit: 200 })
      .map(({ id, content, tags, source, created_at }) => ({ id, content, tags, source, created_at }));
  }

  remember(root, body) {
    if (!root) fail('Set a project folder first.');
    const previous = body.noteId && this.memories(root).find(note => note.id === body.noteId);
    if (body.noteId && !previous) fail('This note is no longer active for this project.', 409);
    if (body.action === 'forget') {
      if (!previous) fail('Select a note.');
      this.hub.archiveMemoryNote(previous.id);
      return;
    }
    const category = choice(body.category, ['Architecture', 'Art direction', 'Naming', 'Lesson', 'Decision'], 'category');
    this.hub.saveMemory({
      agent_id: this.hub.defaultHuman, scope: 'project', project_dir: root, tags: [category],
      source: 'studio', content: text(body.content, 'the project note', 1200), supersedes_id: previous?.id,
    });
  }
}
