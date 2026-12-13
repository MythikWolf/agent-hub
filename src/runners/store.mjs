// SQLite persistence for managed agents. Additive tables only: existing hub tables are untouched,
// so an older Agent Hub can still open a database that a newer one has used.
import crypto from 'node:crypto';
import { nowIso } from '../config.mjs';
import { buildSafeFtsQuery } from '../db.mjs';

function parse(s, fallback) {
  try {
    return s ? JSON.parse(s) : fallback;
  } catch {
    return fallback;
  }
}

// Keep complete JSON for ordinary file reviews. Slicing a serialized object
// used to turn larger approval requests into an empty object on reload.
function approvalInput(tool, input) {
  const json = JSON.stringify(input || {});
  const limit = tool === 'file_change' ? 131072 : 20000;
  if (json.length <= limit) return json;
  const summary = { truncated: true, originalLength: json.length };
  if (tool === 'file_change' && typeof input.Path === 'string') summary.Path = input.Path.slice(0, 512);
  // A preview is display-only. Never make it a partial command or an edit.
  return JSON.stringify({ ...summary, preview: json.slice(0, 8000) });
}

export class RunnerStore {
  constructor(hubDb) {
    this.hub = hubDb;
    this.db = hubDb.db;
    this.migrate();
  }

  migrate() {
    // Pre-release dev databases keyed sessions by handle. Those rows cannot be attributed to an instance
    // safely, so drop them (the feature was never released; provider sessions simply start fresh).
    const cols = this.db.prepare('PRAGMA table_info(runner_sessions)').all();
    if (cols.length && !cols.some((c) => c.name === 'instance_uid')) {
      this.db.exec('DROP TABLE runner_sessions;');
    } else if (cols.length && !cols.some((c) => c.name === 'channel_id')) {
      // v3.0 migration: scope runner_sessions by (instance_uid, channel_id) while preserving all existing
      // global rows under channel_id = '' so existing user databases upgrade with zero breakage.
      this.db.exec(`
        BEGIN;
        ALTER TABLE runner_sessions RENAME TO runner_sessions_v2_legacy;
        CREATE TABLE runner_sessions (
          instance_uid TEXT NOT NULL,
          channel_id TEXT NOT NULL DEFAULT '',
          agent_id TEXT NOT NULL,
          provider TEXT NOT NULL,
          session_id TEXT NOT NULL,
          prompt_hash TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL,
          PRIMARY KEY (instance_uid, channel_id)
        );
        INSERT INTO runner_sessions (instance_uid, channel_id, agent_id, provider, session_id, prompt_hash, updated_at)
        SELECT instance_uid, '', agent_id, provider, session_id, prompt_hash, updated_at FROM runner_sessions_v2_legacy;
        DROP TABLE runner_sessions_v2_legacy;
        COMMIT;
      `);
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS runner_agents (
        id TEXT PRIMARY KEY,
        config_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS runner_sessions (
        instance_uid TEXT NOT NULL,
        channel_id TEXT NOT NULL DEFAULT '',
        agent_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        session_id TEXT NOT NULL,
        prompt_hash TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL,
        PRIMARY KEY (instance_uid, channel_id)
      );
      CREATE INDEX IF NOT EXISTS idx_runner_sessions_uid ON runner_sessions(instance_uid);
      CREATE TABLE IF NOT EXISTS runner_turn_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_runner_turn_events_run ON runner_turn_events(run_id, seq);
      CREATE TABLE IF NOT EXISTS runner_runs (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        channel TEXT NOT NULL,
        trigger_seq INTEGER,
        reply_seq INTEGER,
        status TEXT NOT NULL,
        hop INTEGER NOT NULL DEFAULT 0,
        session_id TEXT NOT NULL DEFAULT '',
        cost_usd REAL NOT NULL DEFAULT 0,
        error TEXT NOT NULL DEFAULT '',
        started_at TEXT NOT NULL,
        ended_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_runner_runs_agent ON runner_runs(agent_id, started_at);
      CREATE TABLE IF NOT EXISTS runner_approvals (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        reply_seq INTEGER,
        tool_name TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        input_json TEXT NOT NULL DEFAULT '{}',
        reason TEXT NOT NULL DEFAULT '',
        can_always INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'pending',
        decided_by TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        decided_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_runner_approvals_status ON runner_approvals(status, created_at);
      CREATE TABLE IF NOT EXISTS agent_memory (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        agent_id TEXT NOT NULL,
        content TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        source TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_memory_agent ON agent_memory(agent_id, id);
      -- Names of API keys kept in the OS keychain. The values never touch this database.
      CREATE TABLE IF NOT EXISTS runner_keys (
        name TEXT PRIMARY KEY,
        provider TEXT NOT NULL DEFAULT '',
        label TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS runner_approval_rules (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL DEFAULT '*',
        tool_name TEXT NOT NULL,
        pattern TEXT NOT NULL,
        cwd_prefix TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_runner_rules_agent ON runner_approval_rules(agent_id, tool_name);
      CREATE TABLE IF NOT EXISTS runner_jobs (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        command TEXT NOT NULL,
        args_json TEXT NOT NULL DEFAULT '[]',
        cwd TEXT NOT NULL DEFAULT '',
        restart_policy TEXT NOT NULL DEFAULT 'on-failure',
        interval_sec INTEGER NOT NULL DEFAULT 0,
        auto_start INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'stopped',
        pid INTEGER,
        last_exit_code INTEGER,
        restart_count INTEGER NOT NULL DEFAULT 0,
        logs_json TEXT NOT NULL DEFAULT '[]',
        last_started_at TEXT,
        last_stopped_at TEXT,
        created_by TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    this.hub.addColumnIfMissing('runner_runs', 'instance_uid', "TEXT NOT NULL DEFAULT ''");
    this.hub.addColumnIfMissing('runner_runs', 'diff_json', "TEXT NOT NULL DEFAULT ''");
    this.hub.addColumnIfMissing('runner_runs', 'output_json', "TEXT NOT NULL DEFAULT ''");
    this.hub.addColumnIfMissing('runner_runs', 'input_tokens', 'INTEGER NOT NULL DEFAULT 0');
    this.hub.addColumnIfMissing('runner_runs', 'output_tokens', 'INTEGER NOT NULL DEFAULT 0');
    this.hub.addColumnIfMissing('runner_runs', 'cached_tokens', 'INTEGER NOT NULL DEFAULT 0');
    this.hub.addColumnIfMissing('runner_runs', 'context_used', 'INTEGER NOT NULL DEFAULT 0');
    this.hub.addColumnIfMissing('runner_runs', 'context_window', 'INTEGER NOT NULL DEFAULT 0');
    this.hub.addColumnIfMissing('runner_runs', 'timeline_json', "TEXT NOT NULL DEFAULT ''");
    this.hub.addColumnIfMissing('runner_runs', 'checkpoint_before', "TEXT NOT NULL DEFAULT ''");
    this.hub.addColumnIfMissing('runner_runs', 'checkpoint_after', "TEXT NOT NULL DEFAULT ''");
    this.hub.addColumnIfMissing('runner_runs', 'model', "TEXT NOT NULL DEFAULT ''");
    this.hub.addColumnIfMissing('runner_runs', 'error_kind', "TEXT NOT NULL DEFAULT ''");
    this.hub.addColumnIfMissing('runner_approvals', 'instance_uid', "TEXT NOT NULL DEFAULT ''");
    this.hub.addColumnIfMissing('runner_approvals', 'protected', 'INTEGER NOT NULL DEFAULT 0');
    this.hub.addColumnIfMissing('agent_memory', 'owner_uid', "TEXT NOT NULL DEFAULT ''");
    this.hub.addColumnIfMissing('agent_memory', 'scope', "TEXT NOT NULL DEFAULT 'private'");
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_agent_memory_owner ON agent_memory(owner_uid, id);');
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_runner_runs_uid ON runner_runs(instance_uid, started_at);');
    this.memoryFts = false;
    try {
      this.db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS agent_memory_fts USING fts5(content, tags_json, content='agent_memory', content_rowid='id', tokenize='unicode61');
        CREATE TRIGGER IF NOT EXISTS agent_memory_ai AFTER INSERT ON agent_memory BEGIN
          INSERT INTO agent_memory_fts(rowid, content, tags_json) VALUES (new.id, new.content, new.tags_json);
        END;
        CREATE TRIGGER IF NOT EXISTS agent_memory_ad AFTER DELETE ON agent_memory BEGIN
          INSERT INTO agent_memory_fts(agent_memory_fts, rowid, content, tags_json) VALUES ('delete', old.id, old.content, old.tags_json);
        END;
      `);
      this.memoryFts = true;
    } catch {
      this.memoryFts = false;
    }
    // Approvals left pending by a previous process can never be answered (the CLI that asked is gone).
    this.db.prepare("UPDATE runner_approvals SET status = 'expired', decided_at = ? WHERE status = 'pending'").run(nowIso());
    // A queued request never started: it can be retried once. A running one may have done work: inspect first.
    this.db.prepare("UPDATE runner_runs SET status = 'not_started', ended_at = ?, error = 'hub restarted before it started' WHERE status = 'queued'").run(nowIso());
    this.db.prepare("UPDATE runner_runs SET status = 'interrupted', ended_at = ?, error = 'hub restarted mid-run; check its work before retrying' WHERE status IN ('running','awaiting_approval')").run(nowIso());
    // Supervised background jobs from a previous hub process are no longer running; clear stale pids.
    this.db.prepare("UPDATE runner_jobs SET status = 'interrupted', pid = NULL, last_stopped_at = ? WHERE status IN ('running','scheduled')").run(nowIso());
  }

  // ---------------- Agent configs ----------------

  listAgentConfigs() {
    return this.db.prepare('SELECT * FROM runner_agents ORDER BY id ASC').all().map((r) => parse(r.config_json, null)).filter(Boolean);
  }

  getAgentConfig(id) {
    const r = this.db.prepare('SELECT config_json FROM runner_agents WHERE id = ?').get(id);
    return r ? parse(r.config_json, null) : null;
  }

  listKeys() {
    return this.db.prepare('SELECT name, provider, label, created_at, updated_at FROM runner_keys ORDER BY name').all();
  }

  recordKey(name, { provider = '', label = '' } = {}) {
    const ts = nowIso();
    this.db
      .prepare(`INSERT INTO runner_keys (name, provider, label, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(name) DO UPDATE SET provider = excluded.provider, label = excluded.label, updated_at = excluded.updated_at`)
      .run(name, String(provider).slice(0, 40), String(label).slice(0, 80), ts, ts);
  }

  forgetKey(name) {
    return this.db.prepare('DELETE FROM runner_keys WHERE name = ?').run(name).changes > 0;
  }

  saveAgentConfig(config) {
    const ts = nowIso();
    this.db
      .prepare(`
        INSERT INTO runner_agents (id, config_json, created_at, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET config_json = excluded.config_json, updated_at = excluded.updated_at
      `)
      .run(config.id, JSON.stringify(config), ts, ts);
    return this.getAgentConfig(config.id);
  }

  deleteAgentConfig(id, uid = '') {
    if (uid) this.db.prepare('DELETE FROM runner_sessions WHERE instance_uid = ?').run(uid);
    return this.db.prepare('DELETE FROM runner_agents WHERE id = ?').run(id).changes > 0;
  }

  // ---------------- Provider sessions (resume ids, per-channel with legacy global fallback) ----------------

  getSession(uid, channelId = '') {
    const ch = String(channelId || '');
    if (ch) {
      const exact = this.db.prepare('SELECT * FROM runner_sessions WHERE instance_uid = ? AND channel_id = ?').get(uid, ch);
      if (exact) return exact;
      // Preserve seamless resume for pre-v3.0 global rows when returning to #general.
      if (ch === 'general') {
        return this.db.prepare("SELECT * FROM runner_sessions WHERE instance_uid = ? AND channel_id = ''").get(uid) || null;
      }
      return null;
    }
    return this.db.prepare('SELECT * FROM runner_sessions WHERE instance_uid = ? ORDER BY updated_at DESC LIMIT 1').get(uid) || null;
  }

  listSessions(uid) {
    return this.db.prepare('SELECT * FROM runner_sessions WHERE instance_uid = ? ORDER BY updated_at DESC').all(uid);
  }

  setSession(uid, agentId, provider, sessionId, promptHash = '', channelId = '') {
    const ch = String(channelId || '');
    this.db
      .prepare(`
        INSERT INTO runner_sessions (instance_uid, channel_id, agent_id, provider, session_id, prompt_hash, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(instance_uid, channel_id) DO UPDATE SET provider = excluded.provider, session_id = excluded.session_id,
          prompt_hash = excluded.prompt_hash, updated_at = excluded.updated_at
      `)
      .run(uid, ch, agentId, provider, sessionId, promptHash, nowIso());
  }

  clearSession(uid, channelId = null) {
    if (channelId !== null && channelId !== undefined && String(channelId) !== '') {
      const ch = String(channelId);
      this.db.prepare('DELETE FROM runner_sessions WHERE instance_uid = ? AND channel_id = ?').run(uid, ch);
      if (ch === 'general') {
        this.db.prepare("DELETE FROM runner_sessions WHERE instance_uid = ? AND channel_id = ''").run(uid);
      }
      return;
    }
    this.db.prepare('DELETE FROM runner_sessions WHERE instance_uid = ?').run(uid);
  }

  renameSessionChannel(fromChannel, toChannel) {
    if (!fromChannel || !toChannel || fromChannel === toChannel) return;
    this.db
      .prepare('UPDATE OR REPLACE runner_sessions SET channel_id = ?, updated_at = ? WHERE channel_id = ?')
      .run(String(toChannel), nowIso(), String(fromChannel));
  }

  deleteSessionChannel(channel) {
    if (!channel) return;
    this.db.prepare('DELETE FROM runner_sessions WHERE channel_id = ?').run(String(channel));
  }

  // ---------------- Runs ----------------

  createRun({ agent_id, instance_uid = '', channel, trigger_seq, hop }) {
    const id = `run_${crypto.randomUUID().slice(0, 12)}`;
    this.db
      .prepare('INSERT INTO runner_runs (id, agent_id, instance_uid, channel, trigger_seq, status, hop, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, agent_id, instance_uid, channel, trigger_seq ?? null, 'queued', hop || 0, nowIso());
    return this.getRun(id);
  }

  updateRun(id, patch) {
    const allowed = [
      'reply_seq',
      'status',
      'session_id',
      'cost_usd',
      'error',
      'ended_at',
      'diff_json',
      'output_json',
      'input_tokens',
      'output_tokens',
      'cached_tokens',
      'context_used',
      'context_window',
      'timeline_json',
      'checkpoint_before',
      'checkpoint_after',
      'model',
      'error_kind',
    ];
    const sets = [];
    const vals = [];
    for (const k of allowed) {
      if (patch[k] !== undefined) {
        sets.push(`${k} = ?`);
        vals.push(patch[k]);
      }
    }
    if (sets.length) this.db.prepare(`UPDATE runner_runs SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
    return this.getRun(id);
  }

  getRun(id) {
    return (
      this.db
        .prepare(
          "SELECT id, agent_id, instance_uid, channel, trigger_seq, reply_seq, status, hop, session_id, model, error_kind, cost_usd, input_tokens, output_tokens, cached_tokens, context_used, context_window, checkpoint_before, checkpoint_after, error, started_at, ended_at, CASE WHEN diff_json != '' THEN 1 ELSE 0 END AS has_diff, CASE WHEN output_json != '' THEN 1 ELSE 0 END AS has_output, CASE WHEN timeline_json != '' THEN 1 ELSE 0 END AS has_timeline FROM runner_runs WHERE id = ?",
        )
        .get(id) || null
    );
  }

  getRunDiff(id) {
    const r = this.db.prepare('SELECT diff_json FROM runner_runs WHERE id = ?').get(id);
    if (!r) return undefined;
    return parse(r.diff_json, null);
  }

  getRunOutput(id) {
    const r = this.db.prepare('SELECT output_json FROM runner_runs WHERE id = ?').get(id);
    if (!r) return undefined;
    return parse(r.output_json, null);
  }

  getRunTimeline(id) {
    const r = this.db.prepare('SELECT timeline_json FROM runner_runs WHERE id = ?').get(id);
    if (!r) return undefined;
    return parse(r.timeline_json, []);
  }

  appendRunEvent(runId, seq, type, payload = {}) {
    try {
      this.db
        .prepare('INSERT INTO runner_turn_events (run_id, seq, type, payload_json, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(String(runId), Number(seq || 0), String(type || 'event').slice(0, 64), JSON.stringify(payload || {}).slice(0, 16000), nowIso());
    } catch {
      /* ignore write errors on closed db */
    }
  }

  getRunEvents(runId, { limit = 200 } = {}) {
    const run = this.getRun(runId);
    if (!run) return undefined;
    const lim = Math.max(1, Math.min(Number(limit) || 200, 500));
    const rows = this.db
      .prepare('SELECT seq, type, payload_json, created_at FROM runner_turn_events WHERE run_id = ? ORDER BY seq ASC, id ASC LIMIT ?')
      .all(String(runId), lim);
    return rows.map((r) => ({
      seq: Number(r.seq || 0),
      type: r.type,
      ...parse(r.payload_json, {}),
      created_at: r.created_at,
    }));
  }

  listRuns({ agent = null, limit = 50 } = {}) {
    const lim = Math.max(1, Math.min(Number(limit) || 50, 200));
    const cols =
      "id, agent_id, instance_uid, channel, trigger_seq, reply_seq, status, hop, session_id, model, error_kind, cost_usd, input_tokens, output_tokens, cached_tokens, context_used, context_window, checkpoint_before, checkpoint_after, error, started_at, ended_at, CASE WHEN diff_json != '' THEN 1 ELSE 0 END AS has_diff, CASE WHEN output_json != '' THEN 1 ELSE 0 END AS has_output, CASE WHEN timeline_json != '' THEN 1 ELSE 0 END AS has_timeline";
    if (agent) return this.db.prepare(`SELECT ${cols} FROM runner_runs WHERE agent_id = ? ORDER BY started_at DESC LIMIT ?`).all(agent, lim);
    return this.db.prepare(`SELECT ${cols} FROM runner_runs ORDER BY started_at DESC LIMIT ?`).all(lim);
  }

  lastFinishedRunSeq(uid, channel) {
    const r = this.db
      .prepare("SELECT MAX(reply_seq) AS s FROM runner_runs WHERE instance_uid = ? AND channel = ? AND status IN ('done','error','interrupted')")
      .get(uid, channel);
    return Number(r?.s || 0);
  }

  dailySpend(sinceIso) {
    return this.db
      .prepare('SELECT agent_id, COALESCE(SUM(cost_usd), 0) AS spent_usd, COUNT(*) AS runs FROM runner_runs WHERE started_at >= ? GROUP BY agent_id')
      .all(sinceIso);
  }

  agentDailySpend(agentId, sinceIso) {
    const r = this.db
      .prepare('SELECT COALESCE(SUM(cost_usd), 0) AS spent_usd, COUNT(*) AS runs FROM runner_runs WHERE agent_id = ? AND started_at >= ?')
      .get(agentId, sinceIso);
    return { spent_usd: Number(r?.spent_usd || 0), runs: Number(r?.runs || 0) };
  }

  usageSummary({ days = 7 } = {}) {
    const span = Math.max(1, Math.min(Math.floor(Number(days) || 7), 30));
    const now = new Date();
    const todayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const sinceMs = todayStart - (span - 1) * 86400_000;
    const sinceIso = new Date(sinceMs).toISOString();
    const todayIso = new Date(todayStart).toISOString();

    const dayRows = this.db
      .prepare(`
        SELECT substr(started_at, 1, 10) AS date,
               COALESCE(SUM(cost_usd), 0) AS spent_usd,
               COUNT(*) AS runs,
               COALESCE(SUM(input_tokens), 0) AS input_tokens,
               COALESCE(SUM(output_tokens), 0) AS output_tokens
        FROM runner_runs
        WHERE started_at >= ?
        GROUP BY substr(started_at, 1, 10)
        ORDER BY date ASC
      `)
      .all(sinceIso);
    const byDate = new Map(dayRows.map((r) => [r.date, r]));
    const daily = [];
    for (let i = 0; i < span; i++) {
      const date = new Date(sinceMs + i * 86400_000).toISOString().slice(0, 10);
      const r = byDate.get(date);
      daily.push({
        date,
        spent_usd: Number((Number(r?.spent_usd || 0)).toFixed(6)),
        runs: Number(r?.runs || 0),
        input_tokens: Number(r?.input_tokens || 0),
        output_tokens: Number(r?.output_tokens || 0),
      });
    }

    const agentRows = this.db
      .prepare(`
        SELECT agent_id,
               COALESCE(SUM(cost_usd), 0) AS spent_usd,
               COUNT(*) AS runs,
               COALESCE(SUM(input_tokens), 0) AS input_tokens,
               COALESCE(SUM(output_tokens), 0) AS output_tokens
        FROM runner_runs
        WHERE started_at >= ?
        GROUP BY agent_id
      `)
      .all(sinceIso);
    const todayRows = this.db
      .prepare(`
        SELECT agent_id,
               COALESCE(SUM(cost_usd), 0) AS spent_usd,
               COUNT(*) AS runs
        FROM runner_runs
        WHERE started_at >= ?
        GROUP BY agent_id
      `)
      .all(todayIso);

    return {
      days: span,
      since: sinceIso,
      today: todayIso.slice(0, 10),
      daily,
      agentRows,
      todayRows,
    };
  }

  // ---------------- Approvals ----------------

  createApproval({ id, run_id, agent_id, instance_uid = '', reply_seq, tool_name, summary, input, reason, can_always, protectedAction = false }) {
    this.db
      .prepare(`
        INSERT INTO runner_approvals (id, run_id, agent_id, instance_uid, reply_seq, tool_name, summary, input_json, reason, can_always, protected, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
      `)
      .run(id, run_id, agent_id, instance_uid, reply_seq ?? null, tool_name, summary || '', approvalInput(tool_name, input), reason || '', can_always ? 1 : 0, protectedAction ? 1 : 0, nowIso());
    return this.getApproval(id);
  }

  getApproval(id) {
    const r = this.db.prepare('SELECT * FROM runner_approvals WHERE id = ?').get(id);
    return r ? hydrateApproval(r) : null;
  }

  listApprovals({ status = 'pending', agent = null, limit = 100 } = {}) {
    const conds = [];
    const vals = [];
    if (status && status !== 'all') {
      conds.push('status = ?');
      vals.push(status);
    }
    if (agent) {
      conds.push('agent_id = ?');
      vals.push(agent);
    }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    return this.db
      .prepare(`SELECT * FROM runner_approvals ${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...vals, Math.max(1, Math.min(Number(limit) || 100, 500)))
      .map(hydrateApproval);
  }

  resolveApproval(id, { status, decided_by = '', note = '' }) {
    const info = this.db
      .prepare("UPDATE runner_approvals SET status = ?, decided_by = ?, note = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
      .run(status, decided_by, String(note || '').slice(0, 2000), nowIso(), id);
    return info.changes > 0 ? this.getApproval(id) : null;
  }

  // ---------------- Persistent hub approval rules ----------------

  listApprovalRules({ agent = null } = {}) {
    if (agent) {
      return this.db
        .prepare("SELECT * FROM runner_approval_rules WHERE agent_id = ? OR agent_id = '*' ORDER BY created_at DESC")
        .all(String(agent).toLowerCase());
    }
    return this.db.prepare('SELECT * FROM runner_approval_rules ORDER BY created_at DESC').all();
  }

  getApprovalRule(id) {
    return this.db.prepare('SELECT * FROM runner_approval_rules WHERE id = ?').get(id) || null;
  }

  createApprovalRule({ agent_id = '*', tool_name, pattern, cwd_prefix = '', created_by = '' }) {
    const existing = this.db
      .prepare('SELECT * FROM runner_approval_rules WHERE agent_id = ? AND tool_name = ? AND pattern = ? AND cwd_prefix = ?')
      .get(agent_id, tool_name, pattern, cwd_prefix);
    if (existing) return existing;
    const id = `rul_${crypto.randomUUID().slice(0, 12)}`;
    this.db
      .prepare('INSERT INTO runner_approval_rules (id, agent_id, tool_name, pattern, cwd_prefix, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, agent_id, tool_name, pattern, cwd_prefix, String(created_by || '').slice(0, 80), nowIso());
    return this.getApprovalRule(id);
  }

  deleteApprovalRule(id) {
    return this.db.prepare('DELETE FROM runner_approval_rules WHERE id = ?').run(String(id)).changes > 0;
  }

  // ---------------- Supervised background jobs (APP-PLAN §11 #7) ----------------

  createJob({ name, command, args = [], cwd = '', restart_policy = 'on-failure', interval_sec = 0, auto_start = false, created_by = '' }) {
    const id = `job_${crypto.randomUUID().slice(0, 10)}`;
    const ts = nowIso();
    this.db
      .prepare(`
        INSERT INTO runner_jobs (id, name, command, args_json, cwd, restart_policy, interval_sec, auto_start, status, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'stopped', ?, ?, ?)
      `)
      .run(id, name, command, JSON.stringify(args || []), cwd, restart_policy, Number(interval_sec || 0), auto_start ? 1 : 0, String(created_by || '').slice(0, 80), ts, ts);
    return this.getJob(id);
  }

  getJob(id) {
    const r = this.db.prepare('SELECT id, name, command, args_json, cwd, restart_policy, interval_sec, auto_start, status, pid, last_exit_code, restart_count, last_started_at, last_stopped_at, created_by, created_at, updated_at FROM runner_jobs WHERE id = ?').get(String(id));
    return r ? hydrateJob(r) : null;
  }

  getJobLogs(id) {
    const r = this.db.prepare('SELECT logs_json FROM runner_jobs WHERE id = ?').get(String(id));
    return r ? parse(r.logs_json, []) : [];
  }

  listJobs() {
    const rows = this.db
      .prepare('SELECT id, name, command, args_json, cwd, restart_policy, interval_sec, auto_start, status, pid, last_exit_code, restart_count, last_started_at, last_stopped_at, created_by, created_at, updated_at FROM runner_jobs ORDER BY created_at DESC')
      .all();
    return rows.map(hydrateJob);
  }

  updateJob(id, patch = {}) {
    const allowed = ['name', 'command', 'args_json', 'cwd', 'restart_policy', 'interval_sec', 'auto_start', 'status', 'pid', 'last_exit_code', 'restart_count', 'logs_json', 'last_started_at', 'last_stopped_at'];
    const sets = ['updated_at = ?'];
    const vals = [nowIso()];
    for (const k of allowed) {
      if (patch[k] !== undefined) {
        sets.push(`${k} = ?`);
        vals.push(k === 'auto_start' ? (patch[k] ? 1 : 0) : patch[k]);
      }
    }
    this.db.prepare(`UPDATE runner_jobs SET ${sets.join(', ')} WHERE id = ?`).run(...vals, String(id));
    return this.getJob(id);
  }

  deleteJob(id) {
    return this.db.prepare('DELETE FROM runner_jobs WHERE id = ?').run(String(id)).changes > 0;
  }

  // ---------------- Agent memory ----------------

  /** scope 'private' = only this instance (by uid); 'shared' = every managed agent. source = provenance. */
  addMemory({ agent_id, owner_uid = '', scope = 'private', content, tags = [], source = '' }) {
    const text = String(content || '').trim();
    if (!text) throw new Error('memory content cannot be empty');
    if (!['private', 'shared'].includes(scope)) throw new Error("scope must be 'private' or 'shared'");
    const info = this.db
      .prepare('INSERT INTO agent_memory (agent_id, owner_uid, scope, content, tags_json, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(agent_id, owner_uid, scope, text.slice(0, 4000), JSON.stringify((tags || []).map(String).slice(0, 12)), String(source).slice(0, 120), nowIso());
    return this.getMemory(Number(info.lastInsertRowid));
  }

  getMemory(id) {
    const r = this.db.prepare('SELECT * FROM agent_memory WHERE id = ?').get(id);
    return r ? { ...r, tags: parse(r.tags_json, []) } : null;
  }

  deleteMemory(id) {
    return this.db.prepare('DELETE FROM agent_memory WHERE id = ?').run(Number(id)).changes > 0;
  }

  listMemory(uid, { query = '', limit = 50 } = {}) {
    const lim = Math.max(1, Math.min(Number(limit) || 50, 200));
    const q = String(query || '').trim();
    let rows;
    if (q && this.memoryFts) {
      const expr = buildSafeFtsQuery(q.split(/\s+/).slice(0, 6).join(' '));
      try {
        rows = this.db
          .prepare(`
            SELECT m.* FROM agent_memory m JOIN agent_memory_fts f ON f.rowid = m.id
            WHERE ((m.owner_uid = ? AND m.owner_uid != '') OR m.scope = 'shared') AND agent_memory_fts MATCH ? ORDER BY m.id DESC LIMIT ?
          `)
          .all(uid, expr.replace(/ AND /g, ' OR '), lim);
      } catch {
        rows = null;
      }
    }
    if (!rows) {
      rows = this.db
        .prepare("SELECT * FROM agent_memory WHERE (owner_uid = ? AND owner_uid != '') OR scope = 'shared' ORDER BY id DESC LIMIT ?")
        .all(uid, lim);
    }
    return rows.map((r) => ({ ...r, tags: parse(r.tags_json, []) }));
  }
}

function hydrateJob(r) {
  return {
    id: r.id,
    name: r.name,
    command: r.command,
    args: parse(r.args_json, []),
    cwd: r.cwd || '',
    restart_policy: r.restart_policy || 'on-failure',
    interval_sec: Number(r.interval_sec || 0),
    auto_start: Boolean(r.auto_start),
    status: r.status || 'stopped',
    pid: r.pid == null ? null : Number(r.pid),
    last_exit_code: r.last_exit_code == null ? null : Number(r.last_exit_code),
    restart_count: Number(r.restart_count || 0),
    last_started_at: r.last_started_at || null,
    last_stopped_at: r.last_stopped_at || null,
    created_by: r.created_by || '',
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

function hydrateApproval(r) {
  return {
    id: r.id,
    run_id: r.run_id,
    agent_id: r.agent_id,
    reply_seq: r.reply_seq,
    tool_name: r.tool_name,
    summary: r.summary,
    input: parse(r.input_json, {}),
    reason: r.reason,
    can_always: Boolean(r.can_always),
    protected: Boolean(r.protected),
    status: r.status,
    decided_by: r.decided_by,
    note: r.note,
    created_at: r.created_at,
    decided_at: r.decided_at,
  };
}
