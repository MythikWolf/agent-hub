// Managed agents UI: live run cards (streaming text, tool activity, inline approvals), the Agents
// setup dialog (per-agent model / effort / speed / context / approval mode), and memory notes.
import { api, showToast } from './api.js';
import { iconSvg } from './icons.js';
import { escHtml, renderMarkdown } from './markdown.js';
import { agentHueClass, avatar, agentBadges, formatRelativeTime, renderRoomStage, renderStructuredToolCards } from './views.js';
import { bindRecentFolders, refreshRecentFolders, rememberWorkingFolder } from './recent-folders.js';

const $ = (id) => document.getElementById(id);

const MODE_LABELS = {
  ask: 'Ask me first',
  auto_safe: 'Auto-Safe',
  'auto-edits': 'Auto-edit files',
  auto: 'Provider decides',
  plan: 'Plan first',
  'read-only': 'Read-only',
  yolo: 'Timed full auto',
};
const OPTION_LABELS = { '': "Tool's default", standard: 'Standard', fast: 'Fast', ultrafast: 'Ultrafast', default: "Model's default", '1m': 'Extended (1M tokens)', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra' };

const rs = {
  enabled: false,
  paused: false,
  info: null, // providers + approval modes
  liveModels: new Map(), // providerId -> { models: [{id, label, efforts, speeds, isDefault}], source, note }
  modelLoadSeq: 0,
  agents: [], // [{config, state}]
  live: new Map(), // run_id -> run view
  failedRuns: new Map(), // run_id -> failed run recovery card
  approvals: new Map(), // id -> approval (pending only)
  queues: new Map(), // agent_id -> queued turn items
  editingId: null,
  dirty: new Set(),
  dirtyThinking: new Set(),
  frame: 0,
  ctx: null,
  recovery: [],
  openSteps: new Set(),
  openThinking: new Set(),
  openOutput: new Set(),
  eventVersion: 0,
  structuralVersion: 0,
  loadedStream: null,
  tick: 0,
};

function loadDismissed() {
  try {
    return new Set(JSON.parse(localStorage.getItem('ahub_recovery_dismissed') || '[]'));
  } catch {
    return new Set();
  }
}

function saveDismissed(set) {
  try {
    localStorage.setItem('ahub_recovery_dismissed', JSON.stringify([...set].slice(-200)));
  } catch {
    /* per-viewer convenience only */
  }
}

function fmtElapsed(startIso) {
  const sec = Math.max(0, Math.floor((Date.now() - Date.parse(startIso)) / 1000));
  return sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, '0')}s`;
}

export function managedAgentStates() {
  const map = Object.create(null);
  for (const a of rs.agents) map[a.config.id] = a;
  return map;
}

export function runnerSnapshot() {
  const queues = Object.create(null);
  for (const [aid, items] of rs.queues) queues[aid] = items;
  const live = [...rs.live.values()];
  return {
    enabled: rs.enabled,
    paused: rs.paused,
    info: rs.info,
    agents: rs.agents,
    live,
    liveRuns: live,
    failedRuns: [...rs.failedRuns.values()],
    approvals: [...rs.approvals.values()],
    queues,
    recovery: rs.recovery,
  };
}

export async function retryFailedRun(runId, { model = '', effort = '', persistModel = true, confirm = false } = {}) {
  const res = await api(`/api/runner/runs/${encodeURIComponent(runId)}/retry`, {
    method: 'POST',
    body: JSON.stringify({
      confirm: Boolean(confirm),
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(persistModel ? { persistModel: true } : {}),
    }),
  });
  rs.failedRuns.delete(runId);
  renderLiveRuns();
  notifyRunnerChange();
  return res;
}

export function dismissFailedRun(runId) {
  rs.failedRuns.delete(runId);
  renderLiveRuns();
  notifyRunnerChange();
}

export async function fetchAgentQueue(agentId) {
  if (!agentId) return [];
  try {
    const res = await api(`/api/runner/agents/${encodeURIComponent(agentId)}/queue`);
    const list = Array.isArray(res?.queue) ? res.queue : [];
    rs.queues.set(agentId, list);
    notifyRunnerChange();
    return list;
  } catch {
    return rs.queues.get(agentId) || [];
  }
}

export async function updateQueuedTurn(agentId, itemId, patch) {
  const res = await api(`/api/runner/agents/${encodeURIComponent(agentId)}/queue/${encodeURIComponent(itemId)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  if (Array.isArray(res?.queue)) rs.queues.set(agentId, res.queue);
  notifyRunnerChange();
  return res;
}

export async function reorderAgentQueue(agentId, orderedIds) {
  const res = await api(`/api/runner/agents/${encodeURIComponent(agentId)}/queue/reorder`, {
    method: 'POST',
    body: JSON.stringify({ order: orderedIds, ids: orderedIds }),
  });
  if (Array.isArray(res?.queue)) rs.queues.set(agentId, res.queue);
  notifyRunnerChange();
  return res;
}

export async function removeQueuedTurn(agentId, itemId) {
  const res = await api(`/api/runner/agents/${encodeURIComponent(agentId)}/queue/${encodeURIComponent(itemId)}`, {
    method: 'DELETE',
  });
  if (Array.isArray(res?.queue)) rs.queues.set(agentId, res.queue);
  else rs.queues.set(agentId, (rs.queues.get(agentId) || []).filter((q) => String(q.id) !== String(itemId)));
  notifyRunnerChange();
  return res;
}

export async function setChannelOverrides(agentId, channel, overrides) {
  const qs = channel ? `?channel=${encodeURIComponent(channel)}` : '';
  return api(`/api/runner/agents/${encodeURIComponent(agentId)}/overrides${qs}`, {
    method: 'PUT',
    body: JSON.stringify({ channel, ...overrides }),
  });
}

export async function compactAgentSession(agentId, channel = '') {
  return api(`/api/runner/agents/${encodeURIComponent(agentId)}/compact`, {
    method: 'POST',
    body: JSON.stringify({ channel }),
  });
}

export function getNextBlockedTarget(afterApprovalId = null) {
  const pending = [...rs.approvals.values()].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  if (pending.length) {
    let idx = 0;
    if (afterApprovalId) {
      const cur = pending.findIndex((a) => a.id === afterApprovalId);
      if (cur >= 0) idx = (cur + 1) % pending.length;
    }
    const target = pending[idx];
    const run = rs.live.get(target.run_id);
    return { kind: 'approval', id: target.id, agentId: target.agent_id, channel: run?.channel || target.channel || '' };
  }
  const waitingRun = [...rs.live.values()].find((r) => r.status === 'awaiting_approval');
  if (waitingRun) {
    return { kind: 'run', id: waitingRun.run_id, agentId: waitingRun.agent, channel: waitingRun.channel || '' };
  }
  return null;
}

export async function togglePauseRunners(pause, { interrupt = false } = {}) {
  const endpoint = pause ? '/api/runner/pause' : '/api/runner/resume';
  const res = await api(endpoint, { method: 'POST', body: JSON.stringify(pause ? { interrupt } : {}) });
  rs.paused = Boolean(res.paused);
  notifyRunnerChange();
  return res;
}

function notifyRunnerChange() {
  rs.ctx?.onRunnerStateChanged?.();
}

export async function openAgentsModal(agentId = null, quickProvider = null) {
  await openAgentsDialog(agentId, quickProvider);
}

export async function patchManagedAgent(id, patch) {
  const res = await api(`/api/runner/agents/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  const saved = res.agent;
  const idx = rs.agents.findIndex((a) => a.config.id === saved.config.id);
  if (idx >= 0) rs.agents[idx] = saved;
  else rs.agents.push(saved);
  updateAgentsBadge();
  rs.ctx?.renderRoster?.();
  notifyRunnerChange();
  rs.ctx?.afterAgentsChanged?.();
  return saved;
}

export async function resetManagedAgent(id) {
  await api(`/api/runner/agents/${encodeURIComponent(id)}/reset`, { method: 'POST' });
  const fresh = await api(`/api/runner/agents/${encodeURIComponent(id)}`).catch(() => null);
  if (fresh?.agent) {
    const idx = rs.agents.findIndex((a) => a.config.id === id);
    if (idx >= 0) rs.agents[idx] = fresh.agent;
  }
  notifyRunnerChange();
}

export async function interruptManagedAgent(id) {
  await api(`/api/runner/agents/${encodeURIComponent(id)}/interrupt`, { method: 'POST' });
  notifyRunnerChange();
}

export function jumpToApprovalById(approvalId) {
  const target = approvalId ? rs.approvals.get(approvalId) : null;
  if (!target) return jumpToFirstApproval();
  const run = rs.live.get(target.run_id);
  if (run) rs.ctx.openChannel(run.channel);
  requestAnimationFrame(() => {
    const el = document.querySelector(`[data-approval-id="${CSS.escape(target.id)}"]`);
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el?.querySelector('button')?.focus();
  });
}

export function initRunners(ctx) {
  rs.ctx = ctx;
  bindDialog();
  $('roomActivity').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-view-run]');
    if (!chip) return;
    const card = $('liveRuns').querySelector(`[data-run-id="${CSS.escape(chip.dataset.viewRun)}"]`);
    const target = card?.querySelector('.approval-card[data-approval-id]') || card;
    if (!target) return;
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'center', behavior: 'instant' });
  });
  $('liveRuns').addEventListener('click', onLiveClick);
  $('liveRuns').addEventListener('keydown', (e) => {
    const qaInp = e.target.closest?.('[data-qa-input]');
    if (qaInp && e.key === 'Enter') {
      e.preventDefault();
      const btn = qaInp.closest('[data-approval-id]')?.querySelector('[data-submit-qa]');
      btn?.click();
      return;
    }
    const note = e.target.closest?.('[data-deny-note]');
    if (note && e.key === 'Enter') {
      e.preventDefault();
      const card = note.closest('[data-approval-id]');
      const submitQa = card?.querySelector('[data-submit-qa]');
      if (submitQa) submitQa.click();
      else decide(note.dataset.denyNote, 'deny', note.value.trim());
    }
  });
  $('approvalsPill').addEventListener('click', jumpToFirstApproval);
  $('recoveryBanner').addEventListener('click', onRecoveryClick);
  $('liveRuns').addEventListener(
    'toggle',
    (e) => {
      const d = e.target.closest?.('details[data-steps-run]');
      if (d) {
        if (d.open) rs.openSteps.add(d.dataset.stepsRun);
        else rs.openSteps.delete(d.dataset.stepsRun);
        return;
      }
      const th = e.target.closest?.('details[data-thinking-run]');
      if (th) {
        if (th.open) rs.openThinking.add(th.dataset.thinkingRun);
        else rs.openThinking.delete(th.dataset.thinkingRun);
        return;
      }
      const out = e.target.closest?.('details[data-output-run]');
      if (out) {
        if (out.open) rs.openOutput.add(out.dataset.outputRun);
        else rs.openOutput.delete(out.dataset.outputRun);
      }
    },
    true,
  );
  $('acStarters').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-starter]');
    if (!chip) return;
    const box = $('acSystem');
    box.value = box.value.trim() ? `${box.value.trim()}\n${chip.dataset.starter}` : chip.dataset.starter;
    box.focus();
  });
  rs.tick = setInterval(() => {
    document.querySelectorAll('.run-elapsed[data-started]').forEach((el) => {
      el.textContent = fmtElapsed(el.dataset.started);
    });
  }, 1000);
  $('agentsBtn').addEventListener('click', () => openAgentsDialog());
  $('rosterList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-config-agent]');
    if (btn) openAgentsDialog(btn.dataset.configAgent);
  });
}

async function loadRunners(source) {
  if (source !== rs.ctx.state.es) return;
  rs.enabled = Boolean(rs.ctx.state.publicConfig.runnersEnabled);
  $('agentsBtn').classList.toggle('hidden', !rs.enabled);
  if (!rs.enabled) return;
  const version = rs.structuralVersion;
  const [agents, live, approvals] = await Promise.all([
    api('/api/runner/agents'),
    api('/api/runner/live'),
    api('/api/runner/approvals?status=pending'),
  ]);
  if (source !== rs.ctx.state.es) return;
  // A structural stream event (start/finish/approval/agents) can overtake these requests; ignore streaming text deltas so loadRunners never livelocks.
  if (version !== rs.structuralVersion) {
    setTimeout(() => refreshRunnerSnapshot(source), 600);
    return;
  }
  rs.agents = agents.agents || [];
  rs.paused = Boolean(agents.paused);
  rs.live = new Map((live.runs || []).map((r) => [r.run_id, r]));
  rs.approvals = new Map((approvals.approvals || []).map((a) => [a.id, a]));
  rs.loadedStream = source;
  for (const run of rs.live.values()) {
    run.approvals = (run.approvals || []).map((a) => rs.approvals.get(a.id) || a);
  }
  updateAgentsBadge();
  rs.ctx.renderRoster(); // managed badges and groups need the runner list
  renderLiveRuns();
  updateApprovalsPill();
  await loadRecovery();
  if (!rs.info) {
    loadProviders().then(() => notifyRunnerChange()).catch(() => {});
  }
  notifyRunnerChange();
}

// ---------------- Restart recovery ----------------

async function loadRecovery() {
  try {
    const { runs } = await api('/api/runner/runs?limit=100');
    const dismissed = loadDismissed();
    rs.recovery = (runs || []).filter((r) => (r.status === 'not_started' || r.status === 'interrupted') && !dismissed.has(r.id));
  } catch {
    rs.recovery = [];
  }
  renderRecovery();
}

function renderRecovery() {
  const el = $('recoveryBanner');
  if (!rs.recovery.length) {
    el.classList.add('hidden');
    el.innerHTML = '';
    return;
  }
  const n = rs.recovery.length;
  const items = rs.recovery
    .map((r) => {
      const where = r.trigger_seq ? `<button type="button" class="tag-pill clickable" data-recovery-jump="${r.trigger_seq}">#${r.trigger_seq}</button>` : '';
      const what =
        r.status === 'not_started'
          ? '<span>never started</span>'
          : '<span class="recovery-warn">stopped mid-run, so it may already have changed files</span>';
      const retry =
        r.status === 'not_started'
          ? `<button type="button" class="btn-primary btn-xs" data-recovery-retry="${escHtml(r.id)}">Retry now</button>`
          : `<button type="button" class="btn-secondary btn-xs" data-recovery-retry="${escHtml(r.id)}" data-confirm="1">Retry anyway</button>`;
      return `<li><strong>@${escHtml(r.agent_id)}</strong> in #${escHtml(r.channel)} ${where} ${what} ${retry}
        <button type="button" class="ghost-icon-btn" data-recovery-dismiss="${escHtml(r.id)}" aria-label="Dismiss">${iconSvg('close')}</button></li>`;
    })
    .join('');
  el.innerHTML = `<div class="recovery-head"><strong>The hub restarted while ${n} ${n === 1 ? 'request was' : 'requests were'} unfinished</strong>
      <button type="button" class="btn-secondary btn-xs" data-recovery-dismiss-all="1">Dismiss all</button></div><ul>${items}</ul>`;
  el.classList.remove('hidden');
}

async function onRecoveryClick(e) {
  const jump = e.target.closest('[data-recovery-jump]');
  if (jump) return rs.ctx.jumpToMessage(Number(jump.dataset.recoveryJump));
  const dismissAll = e.target.closest('[data-recovery-dismiss-all]');
  const dismissOne = e.target.closest('[data-recovery-dismiss]');
  if (dismissAll || dismissOne) {
    const set = loadDismissed();
    for (const r of dismissAll ? rs.recovery : rs.recovery.filter((x) => x.id === dismissOne.dataset.recoveryDismiss)) set.add(r.id);
    saveDismissed(set);
    rs.recovery = rs.recovery.filter((r) => !set.has(r.id));
    return renderRecovery();
  }
  const retry = e.target.closest('[data-recovery-retry]');
  if (!retry) return;
  const confirmNeeded = retry.dataset.confirm === '1';
  if (confirmNeeded && !window.confirm('This request was stopped mid-run and may already have changed files. Check its work first. Retry anyway?')) return;
  retry.disabled = true;
  try {
    await api(`/api/runner/runs/${encodeURIComponent(retry.dataset.recoveryRetry)}/retry`, { method: 'POST', body: JSON.stringify({ confirm: confirmNeeded }) });
    rs.recovery = rs.recovery.filter((r) => r.id !== retry.dataset.recoveryRetry);
    renderRecovery();
    showToast('Requeued', 'success', 1800);
  } catch (err) {
    showToast(err.message, 'error');
    if (retry.isConnected) retry.disabled = false;
  }
}

function refreshRunnerSnapshot(es) {
  loadRunners(es).catch(() => {
    if (es === rs.ctx.state.es && !$('authDialog').open) setTimeout(() => refreshRunnerSnapshot(es), 5000);
  });
}

export function attachRunnerSSE(es) {
  es.addEventListener('ready', () => refreshRunnerSnapshot(es));
  const STRUCTURAL_EVENTS = new Set([
    'run_started',
    'run_finished',
    'runners_updated',
    'approval_requested',
    'approval_resolved',
    'runner_budget_exceeded',
  ]);
  const on = (name, fn) =>
    es.addEventListener(name, (ev) => {
      try {
        rs.eventVersion++;
        if (STRUCTURAL_EVENTS.has(name)) rs.structuralVersion++;
        fn(JSON.parse(ev.data));
      } catch {
        /* ignore malformed */
      }
    });
  on('run_started', ({ run }) => {
    // Clear any stale failed recovery banner for the same agent in this channel when a new turn starts
    for (const [fid, f] of [...rs.failedRuns.entries()]) {
      if (f.agent === run.agent && f.channel === run.channel) rs.failedRuns.delete(fid);
    }
    rs.live.set(run.run_id, { ...run, approvals: run.approvals || [], activity: run.activity || [] });
    renderLiveRuns({ scroll: true });
    notifyRunnerChange();
  });
  on('run_delta', ({ run_id, delta }) => {
    const run = rs.live.get(run_id);
    if (!run) return;
    const wasEmpty = !run.text;
    run.text = (run.text || '') + delta;
    if (wasEmpty && run.text) renderRoomIndicators();
    scheduleText(run_id);
  });
  on('run_activity', ({ run_id, activity }) => {
    const run = rs.live.get(run_id);
    if (!run) return;
    run.activity = activity;
    patchCard(run_id);
    notifyRunnerChange();
  });
  on('run_diff', ({ run_id, files, added, deleted, truncated, source }) => {
    const run = rs.live.get(run_id);
    if (run) {
      run.diff_summary = { files: files || [], added: Number(added || 0), deleted: Number(deleted || 0), truncated: Boolean(truncated), source };
      patchCard(run_id);
    }
    notifyRunnerChange();
  });
  on('run_output', ({ run_id, chunk, truncated }) => {
    const run = rs.live.get(run_id);
    if (!run || !chunk) return;
    run.output_tail = [...(run.output_tail || []), chunk].slice(-120);
    run.output_truncated = Boolean(truncated);
    patchCard(run_id);
    notifyRunnerChange();
  });
  on('run_event', (ev) => {
    const run = rs.live.get(ev.run_id);
    if (!run) return;
    const type = String(ev.type || '');
    if (type === 'thinking_delta') {
      run.thinking = (run.thinking || '') + String(ev.delta ?? ev.text ?? '');
      scheduleThinking(ev.run_id);
      return;
    }
    if (type === 'thinking') {
      run.thinking = String(ev.text || ev.summary || run.thinking || '');
      patchCard(ev.run_id);
      return;
    }
    if (type === 'tool_start') {
      run.timeline = Array.isArray(run.timeline) ? run.timeline.slice() : [];
      const item = {
        id: ev.tool_id || ev.id || `${ev.name || 'tool'}_${ev.seq || run.timeline.length}`,
        name: ev.name || ev.tool || 'tool',
        summary: ev.summary || ev.target || '',
        input: ev.input,
        status: 'running',
        startedAt: ev.at || new Date().toISOString(),
      };
      const idx = run.timeline.findIndex((t) => t.id === item.id);
      if (idx >= 0) run.timeline[idx] = { ...run.timeline[idx], ...item };
      else run.timeline.push(item);
      patchCard(ev.run_id);
      return;
    }
    if (type === 'tool_end') {
      run.timeline = Array.isArray(run.timeline) ? run.timeline.slice() : [];
      const id = ev.tool_id || ev.id || '';
      const idx = id
        ? run.timeline.findIndex((t) => t.id === id)
        : run.timeline.findLastIndex((t) => t.name === (ev.name || ev.tool) && t.status === 'running');
      const patch = {
        status: ev.ok === false || ev.error ? 'error' : 'done',
        durationMs: ev.durationMs ?? ev.duration_ms ?? null,
        output: ev.output ?? ev.error ?? '',
      };
      if (idx >= 0) run.timeline[idx] = { ...run.timeline[idx], ...patch };
      else run.timeline.push({ id: id || `t_${run.timeline.length}`, name: ev.name || ev.tool || 'tool', summary: ev.summary || '', ...patch });
      if (ev.fileEdit?.path) {
        const cur = run.diff_summary || { files: [], added: 0, deleted: 0 };
        const files = (cur.files || []).filter((f) => f.path !== ev.fileEdit.path);
        files.push({ path: ev.fileEdit.path, added: Number(ev.fileEdit.added || 0), deleted: Number(ev.fileEdit.deleted || 0) });
        run.diff_summary = {
          ...cur,
          files,
          added: files.reduce((s, f) => s + Number(f.added || 0), 0),
          deleted: files.reduce((s, f) => s + Number(f.deleted || 0), 0),
        };
      }
      patchCard(ev.run_id);
      return;
    }
    if (type === 'plan') {
      run.plan = ev.plan || ev.steps || ev.text || '';
      patchCard(ev.run_id);
      return;
    }
    if (type === 'usage_live') {
      run.usage_live = {
        pct: ev.pct ?? (ev.contextWindow > 0 ? Math.round(((ev.contextUsed || 0) / ev.contextWindow) * 100) : null),
        contextUsed: ev.contextUsed ?? ev.context_used ?? 0,
        contextWindow: ev.contextWindow ?? ev.context_window ?? 0,
        costUsd: ev.costUsd ?? ev.cost_usd ?? 0,
      };
      patchCard(ev.run_id);
      notifyRunnerChange();
      return;
    }
    if (type === 'file_edit' && ev.path) {
      const cur = run.diff_summary || { files: [], added: 0, deleted: 0 };
      const files = (cur.files || []).filter((f) => f.path !== ev.path);
      files.push({ path: ev.path, added: Number(ev.added || 0), deleted: Number(ev.deleted || 0) });
      run.diff_summary = {
        ...cur,
        files,
        added: files.reduce((s, f) => s + Number(f.added || 0), 0),
        deleted: files.reduce((s, f) => s + Number(f.deleted || 0), 0),
      };
      patchCard(ev.run_id);
      return;
    }
    if (type === 'checkpoint') {
      run.checkpoint = ev.ref || ev.checkpoint || '';
      patchCard(ev.run_id);
    }
  });
  on('run_queue', (ev) => {
    const aid = ev?.agent_id || ev?.agent;
    if (!aid) return;
    rs.queues.set(aid, Array.isArray(ev.queue) ? ev.queue : []);
    notifyRunnerChange();
  });
  on('run_status', ({ run_id, status }) => {
    const run = rs.live.get(run_id);
    if (!run) return;
    run.status = status;
    patchCard(run_id);
    notifyRunnerChange();
  });
  on('approval_requested', ({ approval }) => {
    rs.approvals.set(approval.id, approval);
    const run = rs.live.get(approval.run_id);
    if (run) {
      const pane = $('viewChat');
      const nearBottom = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 200;
      run.approvals = [...(run.approvals || []).filter((a) => a.id !== approval.id), approval];
      run.status = 'awaiting_approval';
      patchCard(approval.run_id);
      if (nearBottom) pane.scrollTop = pane.scrollHeight;
    }
    updateApprovalsPill();
    notifyApproval(approval);
    notifyRunnerChange();
  });
  on('approval_resolved', ({ approval }) => {
    rs.approvals.delete(approval.id);
    const run = rs.live.get(approval.run_id);
    if (run) {
      run.approvals = (run.approvals || []).map((a) => (a.id === approval.id ? approval : a));
      patchCard(approval.run_id);
    }
    updateApprovalsPill();
    notifyRunnerChange();
  });
  on('run_finished', (payload) => {
    const { run_id } = payload || {};
    const prevRun = rs.live.get(run_id) || null;
    rs.live.delete(run_id);
    rs.openSteps.delete(run_id);
    rs.openThinking.delete(run_id);
    rs.openOutput.delete(run_id);
    for (const [id, a] of rs.approvals) if (a.run_id === run_id) rs.approvals.delete(id);
    if (payload?.status === 'error' && !payload?.fallback_retrying) {
      // Keep only the latest failed recovery card per agent+channel so users can Switch Model & Retry in 1 click.
      const agentId = payload.agent || prevRun?.agent || '';
      const ch = payload.channel || prevRun?.channel || '';
      for (const [fid, f] of [...rs.failedRuns.entries()]) {
        if (f.agent === agentId && f.channel === ch) rs.failedRuns.delete(fid);
      }
      rs.failedRuns.set(run_id, {
        run_id,
        agent: agentId,
        channel: ch,
        trigger_seq: payload.trigger_seq ?? prevRun?.trigger_seq ?? null,
        model: payload.model || prevRun?.model || '',
        error: payload.error || 'Run failed',
        error_kind: payload.error_kind || payload.recovery?.error_kind || 'unknown',
        recovery: payload.recovery || null,
        finished_at: new Date().toISOString(),
      });
      if (rs.failedRuns.size > 8) {
        const oldest = rs.failedRuns.keys().next().value;
        rs.failedRuns.delete(oldest);
      }
    }
    renderLiveRuns();
    updateApprovalsPill();
    notifyRunnerChange();
  });
  on('runners_updated', ({ agents, paused }) => {
    rs.agents = agents || [];
    if (paused !== undefined) rs.paused = Boolean(paused);
    updateAgentsBadge();
    rs.ctx.renderRoster();
    if ($('agentsDialog').open) renderManagedList();
    notifyRunnerChange();
  });
  on('runner_budget_exceeded', (payload) => {
    const aid = payload?.agent_id || payload?.agent;
    if (aid) {
      const target = rs.agents.find((a) => a.config.id === aid);
      if (target) {
        target.state = { ...target.state, status: 'budget_paused', budget_paused: true };
      }
    }
    updateAgentsBadge();
    rs.ctx.renderRoster();
    if ($('agentsDialog').open) renderManagedList();
    rs.ctx.onBudgetExceeded?.(payload);
    notifyRunnerChange();
  });
}

// ---------------- Live run cards ----------------

function visibleRuns() {
  const { state } = rs.ctx;
  if (state.view !== 'chat') return [];
  return [...rs.live.values()]
    .filter((r) => state.channel === 'all' || r.channel === state.channel)
    .sort((a, b) => String(a.started_at).localeCompare(String(b.started_at)));
}

// Keep button nodes (and keyboard focus) in place when a stream event leaves the controls unchanged.
const indicatorMarkup = new WeakMap();
function updateIndicator(el, html, key) {
  if (indicatorMarkup.get(el) === html) return;
  const focused = el.contains(document.activeElement) ? document.activeElement.getAttribute(key) : null;
  el.innerHTML = html;
  el.classList.toggle('hidden', !html);
  indicatorMarkup.set(el, html);
  if (focused) el.querySelector(`[${key}="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

export function renderRoomIndicators() {
  const { state } = rs.ctx;
  const current = state.roomConnected && (!state.publicConfig.runnersEnabled || rs.loadedStream === state.es);
  const runs = current ? visibleRuns() : [];
  const stage = current && state.view === 'chat' ? renderRoomStage(state, managedAgentStates(), runs) : '';
  updateIndicator($('roomParticipants'), stage, 'data-insert-mention');
  const chips = runs.map((r) => {
    const approval = r.approvals?.some((a) => a.status === 'pending');
    const step = r.activity?.findLast((a) => a.status === 'running');
    const label = approval ? 'Needs approval' : step ? step.name : r.text ? 'Writing a reply' : r.status === 'queued' ? 'Queued' : 'Working';
    return `<button type="button" class="activity-chip ${agentHueClass(r.agent)}${approval ? ' needs-approval' : ''}" data-view-run="${escHtml(r.run_id)}" title="${approval ? 'View pending approval' : 'View live activity'}">
      ${iconSvg(approval ? 'shield' : 'chat')}<strong>@${escHtml(r.agent)}</strong> <span>${escHtml(label)}</span>
      <span class="run-elapsed" data-started="${escHtml(r.started_at)}"></span></button>`;
  }).join('');
  updateIndicator($('roomActivity'), chips, 'data-view-run');
}

function visibleFailedRuns() {
  const { state } = rs.ctx;
  if (state.view !== 'chat') return [];
  return [...rs.failedRuns.values()].filter((r) => state.channel === 'all' || !r.channel || r.channel === state.channel);
}

const ERROR_KIND_LABEL = {
  quota: 'Quota exhausted',
  rate_limit: 'Rate limited',
  auth: 'Login / auth error',
  model_unavailable: 'Model unavailable',
  timeout: 'Timed out',
  process_crash: 'Process exited',
  unknown: 'Run failed',
};

function failedCardHtml(f) {
  const hue = agentHueClass(f.agent);
  const agentObj = rs.agents.find((a) => a.config.id === f.agent) || null;
  const provId = agentObj?.config?.provider || '';
  const presetKey = provId === 'acp' && agentObj?.config?.preset ? agentObj.config.preset : provId;
  const models = [];
  const seen = new Set();
  const pushModel = (id, label = '') => {
    const clean = String(id || '').trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    models.push({ id: clean, label: label || clean });
  };
  for (const m of f.recovery?.available_models || []) pushModel(typeof m === 'string' ? m : m?.id, typeof m === 'object' ? m.label : '');
  for (const m of agentObj?.state?.available_models || []) pushModel(typeof m === 'string' ? m : m?.id, typeof m === 'object' ? m.label : '');
  for (const m of getModelCatalogForProvider(presetKey)) pushModel(m.id, m.label);
  for (const m of getModelCatalogForProvider(provId)) pushModel(m.id, m.label);
  for (const m of agentObj?.config?.fallbackModels || []) pushModel(m, m);
  if (f.model) pushModel(f.model, f.model);

  const kindLabel = ERROR_KIND_LABEL[f.error_kind] || 'Run failed';
  const summary = f.recovery?.summary || '';
  const altModel = models.find((m) => m.id !== f.model)?.id || f.model || '';
  const modelSelect =
    models.length > 0
      ? `<select class="kitchen-select failed-model-select" data-failed-model-select="${escHtml(f.run_id)}" aria-label="Switch model for @${escHtml(f.agent)}">
           ${models.map((m) => `<option value="${escHtml(m.id)}"${m.id === altModel ? ' selected' : ''}>${escHtml(m.label)}${m.id === f.model ? ' (failed)' : ''}</option>`).join('')}
         </select>`
      : '';
  const canRetry = f.recovery?.can_retry !== false && Boolean(f.trigger_seq);
  const retryBtnLabel = models.length > 0 && altModel && altModel !== f.model ? 'Switch & Retry' : 'Retry';
  const retryBtn = canRetry
    ? `<button type="button" class="btn-primary btn-xs" data-failed-retry="${escHtml(f.run_id)}">${iconSvg('zap')}<span>${retryBtnLabel}</span></button>`
    : '';
  return `<article class="run-card run-card-failed ${hue}" data-failed-run-id="${escHtml(f.run_id)}" role="alert">
    <div class="run-main">
      <div class="msg-head">
        <span class="msg-sender">@${escHtml(f.agent)}</span>
        <span class="tag-pill sev-high">${escHtml(kindLabel)}</span>
        ${f.model ? `<span class="mono-meta">${escHtml(f.model)}</span>` : ''}
        ${f.trigger_seq ? `<button type="button" class="tag-pill clickable" data-jump-seq="${Number(f.trigger_seq)}">↳ #${Number(f.trigger_seq)}</button>` : ''}
        <span class="flex-1"></span>
        <button type="button" class="ghost-icon-btn" data-failed-dismiss="${escHtml(f.run_id)}" title="Dismiss" aria-label="Dismiss failure card">${iconSvg('close')}</button>
      </div>
      <div class="failed-run-error">${escHtml(String(f.error || '').slice(0, 420))}</div>
      ${summary ? `<div class="mono-meta failed-run-hint">${escHtml(summary)}</div>` : ''}
      <div class="failed-run-actions">
        ${modelSelect}
        ${retryBtn}
        <button type="button" class="btn-secondary btn-xs" data-config-agent="${escHtml(f.agent)}">Edit Agent</button>
      </div>
    </div>
  </article>`;
}

export function renderLiveRuns({ scroll = false } = {}) {
  const el = $('liveRuns');
  if (!el) return;
  const runs = visibleRuns();
  const failed = visibleFailedRuns();
  const pane = $('viewChat');
  const nearBottom = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 160;
  el.innerHTML = runs.map(cardHtml).join('') + failed.map(failedCardHtml).join('');
  renderRoomIndicators();
  if (scroll && nearBottom) pane.scrollTop = pane.scrollHeight;
}

function knownAgents() {
  return rs.ctx.state.agents.map((a) => a.id);
}

function statusPill(status) {
  const label = { running: 'working', awaiting_approval: 'needs approval', queued: 'queued' }[status] || status;
  const cls = status === 'awaiting_approval' ? 'presence-idle' : 'presence-working';
  return `<span class="presence-pill ${cls}"><span class="p-dot" aria-hidden="true"></span><span>${escHtml(label)}</span></span>`;
}

function activityHtml(activity = [], runId = '') {
  if (!activity.length) return '';
  const row = (a) => `<li class="run-act run-act-${escHtml(a.status)}">
        <span class="run-act-dot" aria-hidden="true"></span>
        <span class="run-act-name">${escHtml(a.name)}</span>
        <span class="run-act-sum">${escHtml(a.summary || '')}</span>
      </li>`;
  const last = activity[activity.length - 1];
  const earlier = activity.slice(0, -1).slice(-30);
  const fold = earlier.length
    ? `<details class="run-steps" data-steps-run="${escHtml(runId)}" ${rs.openSteps.has(runId) ? 'open' : ''}><summary>${earlier.length} earlier ${earlier.length === 1 ? 'step' : 'steps'}</summary><ul class="run-activity">${earlier.map(row).join('')}</ul></details>`
    : '';
  return `<div class="run-activity-wrap">${fold}<ul class="run-activity" aria-label="Current step">${row(last)}</ul></div>`;
}

function approvalHtml(a) {
  if (a.status !== 'pending') {
    const verdict = a.status === 'allowed' ? 'Allowed' : a.status === 'denied' ? 'Denied' : 'Expired';
    return `<div class="approval-card resolved approval-${escHtml(a.status)}">
      <span class="approval-tool">${escHtml(a.tool_name)}</span>
      <span class="approval-sum">${escHtml(a.summary || '')}</span>
      <span class="tag-pill">${verdict}${a.decided_by ? ` · @${escHtml(a.decided_by)}` : ''}</span>
    </div>`;
  }
  const isPlan = a.tool_name === 'ExitPlanMode';
  const isQuestion = a.tool_name === 'AskUserQuestion' || a.tool_name === 'requestUserInput';
  let detail = '';
  if (isPlan && a.input?.plan) {
    detail = `<div class="approval-plan msg-body">${renderMarkdown(String(a.input.plan).slice(0, 12000), knownAgents())}</div>`;
  } else if (isQuestion) {
    const questions = Array.isArray(a.input?.questions) ? a.input.questions : [];
    const qsHtml = questions
      .map((q, qi) => {
        const qText = String(q.question || q.prompt || q.header || `Question ${qi + 1}`);
        const opts = Array.isArray(q.options) ? q.options : [];
        const multi = Boolean(q.multiSelect);
        const optBtns = opts.length
          ? `<div class="qa-options-row" data-qa-multi="${multi ? '1' : '0'}">${opts
              .map((opt) => {
                const label = typeof opt === 'string' ? opt : opt.label || opt.value || '';
                const desc = typeof opt === 'object' && opt.description ? ` — ${opt.description}` : '';
                return `<button type="button" class="qa-opt-chip" data-qa-pick="${escHtml(a.id)}" data-qa-qidx="${qi}" data-qa-val="${escHtml(label)}" aria-pressed="false" title="${escHtml(label + desc)}">${escHtml(label)}</button>`;
              })
              .join('')}</div>`
          : '';
        return `<li class="qa-question-item" data-qa-item="${qi}">
          <div class="qa-question-text">${escHtml(qText)}</div>
          ${optBtns}
          <input type="text" class="field-input compact qa-answer-input" data-qa-input="${escHtml(a.id)}" data-qa-qidx="${qi}" data-qa-key="${escHtml(q.id || q.question || `q${qi}`)}" placeholder="Type answer or pick an option above…" maxlength="2000" />
        </li>`;
      })
      .join('');
    detail = questions.length
      ? `<ul class="approval-questions qa-interactive-list">${qsHtml}</ul>`
      : `<p class="approval-hint">Type your answer below and press Submit.</p>`;
  } else {
    const input = JSON.stringify(a.input || {}, null, 2);
    detail = `<details class="approval-input"><summary>${a.input?.truncated ? "Input preview (truncated)" : "Full input"}</summary><pre>${escHtml(input)}</pre></details>`;
  }
  const title = isPlan
    ? 'Approve this plan?'
    : isQuestion
      ? 'The agent needs your input'
      : a.protected
        ? `Protected action: allow ${escHtml(a.tool_name)} once?`
        : `Allow ${escHtml(a.tool_name)}?`;
  const actionsHtml = isQuestion
    ? `<div class="approval-actions">
        ${!(a.input?.questions || []).length ? `<input type="text" class="field-input compact flex-1" data-deny-note="${escHtml(a.id)}" placeholder="Your answer…" maxlength="2000" />` : '<span class="flex-1 mono-meta">Select options or type answers above</span>'}
        <button type="button" class="btn-primary btn-xs" data-submit-qa="${escHtml(a.id)}">Submit answer</button>
        <button type="button" class="btn-secondary btn-xs" data-approve="${escHtml(a.id)}" data-decision="deny">Dismiss</button>
      </div>`
    : `<div class="approval-actions">
        <button type="button" class="btn-primary btn-xs" data-approve="${escHtml(a.id)}" data-decision="allow">${isPlan ? 'Approve plan' : 'Allow once'}</button>
        ${a.can_always && !a.protected && !isPlan ? `<button type="button" class="btn-secondary btn-xs" data-approve="${escHtml(a.id)}" data-decision="allow_always" title="Allow this exact rule for the rest of this agent session">Always allow (session)</button>` : ''}
        ${!a.protected && !isPlan ? `<button type="button" class="btn-secondary btn-xs" data-approve="${escHtml(a.id)}" data-decision="allow" data-save-rule="1" title="Allow and save a persistent Agent Hub rule for this exact command in this folder">Save rule</button>` : ''}
        <input type="text" class="field-input compact flex-1" data-deny-note="${escHtml(a.id)}" placeholder="Optional: tell the agent what to do instead…" maxlength="2000" />
        <button type="button" class="btn-danger btn-xs" data-approve="${escHtml(a.id)}" data-decision="deny">Deny</button>
      </div>`;
  return `<div class="approval-card ${a.protected ? 'approval-protected' : ''}" data-approval-id="${escHtml(a.id)}">
    <div class="approval-head">
      ${iconSvg('shield')}
      <strong>${title}</strong>
      ${isPlan || isQuestion ? '' : `<code class="approval-sum">${escHtml(a.summary || '')}</code>`}
    </div>
    ${a.reason && !isPlan && !isQuestion ? `<p class="approval-reason">${escHtml(a.reason)}</p>` : ''}
    ${detail}
    ${actionsHtml}
  </div>`;
}

function liveDiffChipsHtml(diffSummary) {
  const files = Array.isArray(diffSummary?.files) ? diffSummary.files : [];
  if (!files.length) return '';
  const chips = files
    .slice(0, 12)
    .map((f) => {
      const fp = typeof f === 'string' ? f : f.path || '';
      if (!fp) return '';
      const add = Number(f.added ?? f.additions ?? 0);
      const del = Number(f.deleted ?? f.deletions ?? 0);
      const stat = f.untracked ? 'new' : `+${add} -${del}`;
      return `<button type="button" class="diff-file-pill" data-open-diff-file="${escHtml(fp)}" title="Open ${escHtml(fp)} in Diff Drawer">${iconSvg('gitDiff')}<span>${escHtml(fp)}</span><span class="mono-meta">${escHtml(stat)}</span></button>`;
    })
    .join('');
  return chips ? `<div class="turn-diff-chips live-diff-chips" data-dev-only="1">${chips}</div>` : '';
}

function liveOutputHtml(run) {
  const chunks = Array.isArray(run.output_tail) ? run.output_tail : [];
  if (!chunks.length) return '';
  const preview = chunks
    .slice(-40)
    .map((c) => escHtml(String(c.text || '')))
    .join('');
  return `<details class="run-output-disclosure" data-output-run="${escHtml(run.run_id)}" data-dev-only="1"${rs.openOutput.has(run.run_id) ? ' open' : ''}>
    <summary>${iconSvg('terminal')}<span>Command output (${chunks.length}${run.output_truncated ? '+' : ''})</span></summary>
    <pre class="kitchen-term-code">${preview}</pre>
  </details>`;
}

function cardHtml(run) {
  const hue = agentHueClass(run.agent);
  const uiMode = rs.ctx?.state?.uiMode || 'full';
  const metaParts = [run.provider, run.model || 'default model', MODE_LABELS[run.approvalMode] || run.approvalMode];
  if (run.usage_live?.pct != null) metaParts.push(`ctx ${Math.min(100, Math.max(0, Math.round(run.usage_live.pct)))}%`);
  if (run.usage_live?.costUsd >= 0.0001) metaParts.push(`$${Number(run.usage_live.costUsd).toFixed(run.usage_live.costUsd < 0.01 ? 4 : 2)}`);
  const meta = metaParts.filter(Boolean).join(' · ');
  const yolo = run.approvalMode === 'yolo' ? '<span class="tag-pill yolo-pill">YOLO</span>' : '';
  const waiting = run.status === 'awaiting_approval' ? 'Waiting for your approval' : 'Thinking';
  const text = run.text ? renderMarkdown(run.text, knownAgents()) : `<span class="run-thinking">${waiting}…</span>`;
  const thinkingBlock = run.thinking
    ? `<details class="turn-thinking" data-thinking-run="${escHtml(run.run_id)}"${rs.openThinking.has(run.run_id) ? ' open' : ''}><summary>${iconSvg('brain')}<span>${uiMode === 'simple' ? 'Show thinking' : 'Thinking'}</span></summary><div class="turn-thinking-body" data-thinking-body="${escHtml(run.run_id)}">${escHtml(String(run.thinking).slice(0, 8000))}</div></details>`
    : '';
  const toolsBlock = Array.isArray(run.timeline) && run.timeline.length
    ? renderStructuredToolCards(run.timeline, { uiMode, open: rs.openSteps.has(run.run_id) })
    : activityHtml(run.activity, run.run_id);
  const diffBlock = liveDiffChipsHtml(run.diff_summary);
  const outputBlock = liveOutputHtml(run);
  return `<article class="run-card ${hue} ${run.status === 'awaiting_approval' ? 'needs-approval' : ''}" data-run-id="${escHtml(run.run_id)}">
    <div class="msg-avatar-col">${avatar({ id: run.agent }, { provider: run.provider, preset: managedAgentStates()[run.agent]?.config.preset }, run.status === 'running' ? 'working' : run.status, rs.ctx.state.publicConfig.defaultHuman)}</div>
    <div class="run-main">
      <div class="msg-head">
        <span class="msg-sender">@${escHtml(run.agent)}</span>
        ${statusPill(run.status)}
        <span class="run-elapsed mono-meta" data-started="${escHtml(run.started_at)}" title="Time since it started">${fmtElapsed(run.started_at)}</span>
        ${yolo}
        <span class="mono-meta">${escHtml(meta)}</span>
        ${run.reply_to ? `<button type="button" class="tag-pill clickable" data-jump-seq="${run.reply_to}">↳ #${run.reply_to}</button>` : ''}
        <span class="flex-1"></span>
        <button type="button" class="btn-secondary btn-xs" data-stop-agent="${escHtml(run.agent)}" title="Interrupt this agent">${iconSvg('stop')}<span>Stop</span></button>
      </div>
      ${thinkingBlock}
      ${toolsBlock}
      ${diffBlock}
      ${outputBlock}
      <div class="msg-body run-text">${text}</div>
      <div class="run-approvals">${(run.approvals || []).map(approvalHtml).join('')}</div>
    </div>
  </article>`;
}

function patchCard(runId) {
  const run = rs.live.get(runId);
  const el = document.querySelector(`.run-card[data-run-id="${CSS.escape(runId)}"]`);
  if (!run || !el) return renderLiveRuns();
  renderRoomIndicators();
  // Preserve half-typed deny notes, Q&A answers, cursor selection, and open details across re-renders.
  const notes = {};
  el.querySelectorAll('[data-deny-note]').forEach((n) => (notes[n.dataset.denyNote] = n.value));
  const qaVals = {};
  el.querySelectorAll('[data-qa-input]').forEach((n) => {
    qaVals[`${n.dataset.qaInput}:${n.dataset.qaQidx}`] = n.value;
  });
  const active = document.activeElement;
  const focusInfo =
    active && el.contains(active)
      ? {
          denyNote: active.dataset?.denyNote || null,
          qaKey: active.dataset?.qaInput ? `${active.dataset.qaInput}:${active.dataset.qaQidx}` : null,
          selStart: typeof active.selectionStart === 'number' ? active.selectionStart : null,
          selEnd: typeof active.selectionEnd === 'number' ? active.selectionEnd : null,
        }
      : null;
  const openDetailIndices = [];
  el.querySelectorAll('details').forEach((d, idx) => {
    if (d.open) openDetailIndices.push(idx);
  });
  el.outerHTML = cardHtml(run);
  const fresh = document.querySelector(`.run-card[data-run-id="${CSS.escape(runId)}"]`);
  if (fresh && openDetailIndices.length) {
    const freshDetails = fresh.querySelectorAll('details');
    for (const idx of openDetailIndices) {
      if (freshDetails[idx]) freshDetails[idx].open = true;
    }
  }
  fresh?.querySelectorAll('[data-deny-note]').forEach((n) => {
    if (notes[n.dataset.denyNote]) n.value = notes[n.dataset.denyNote];
    if (focusInfo?.denyNote === n.dataset.denyNote) {
      n.focus();
      if (focusInfo.selStart != null) {
        try { n.setSelectionRange(focusInfo.selStart, focusInfo.selEnd ?? focusInfo.selStart); } catch { /* ignore */ }
      }
    }
  });
  fresh?.querySelectorAll('[data-qa-input]').forEach((n) => {
    const k = `${n.dataset.qaInput}:${n.dataset.qaQidx}`;
    if (qaVals[k]) n.value = qaVals[k];
    if (focusInfo?.qaKey === k) {
      n.focus();
      if (focusInfo.selStart != null) {
        try { n.setSelectionRange(focusInfo.selStart, focusInfo.selEnd ?? focusInfo.selStart); } catch { /* ignore */ }
      }
    }
  });
}

/**
 * Incremental block-level DOM patching so selecting/copying completed paragraphs mid-stream never resets selection.
 */
function patchMarkdownBlocks(container, html) {
  if (!container) return;
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const nextNodes = Array.from(tpl.content.childNodes);
  const curNodes = Array.from(container.childNodes);
  let i = 0;
  const minLen = Math.min(curNodes.length, nextNodes.length);
  while (i < minLen) {
    const a = curNodes[i];
    const b = nextNodes[i];
    const same =
      a.nodeType === b.nodeType &&
      (a.nodeType === 1 ? a.outerHTML === b.outerHTML : a.textContent === b.textContent);
    if (!same) break;
    i++;
  }
  // Remove stale trailing nodes from divergence point onward
  while (container.childNodes.length > i) {
    container.lastChild.remove();
  }
  // Append only changed/new trailing blocks
  for (let j = i; j < nextNodes.length; j++) {
    container.appendChild(nextNodes[j]);
  }
}

function flushStreamFrame() {
  rs.frame = 0;
  const pane = $('viewChat');
  const nearBottom = pane ? pane.scrollHeight - pane.scrollTop - pane.clientHeight < 160 : false;
  for (const id of rs.dirty) {
    const run = rs.live.get(id);
    const el = document.querySelector(`.run-card[data-run-id="${CSS.escape(id)}"] .run-text`);
    if (run && el) patchMarkdownBlocks(el, renderMarkdown(run.text || '', knownAgents()));
  }
  rs.dirty.clear();
  for (const id of rs.dirtyThinking) {
    const run = rs.live.get(id);
    const body = document.querySelector(`[data-thinking-body="${CSS.escape(id)}"]`);
    if (run && body) {
      body.textContent = String(run.thinking || '').slice(0, 8000);
    } else if (run) {
      patchCard(id);
    }
  }
  rs.dirtyThinking.clear();
  if (nearBottom && pane) pane.scrollTop = pane.scrollHeight;
}

function scheduleText(runId) {
  rs.dirty.add(runId);
  if (!rs.frame) rs.frame = requestAnimationFrame(flushStreamFrame);
}

function scheduleThinking(runId) {
  rs.dirtyThinking.add(runId);
  if (!rs.frame) rs.frame = requestAnimationFrame(flushStreamFrame);
}

async function decide(id, decision, message = '', { saveRule = false, updatedInput = null } = {}) {
  try {
    const payload = {
      decision,
      message,
      by: rs.ctx.state.currentSender || rs.ctx.state.publicConfig.defaultHuman,
      ...(saveRule ? { save_rule: true } : {}),
      ...(updatedInput ? { updatedInput } : {}),
    };
    const res = await api(`/api/runner/approvals/${encodeURIComponent(id)}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res?.saved_rule) showToast(`Allowed & saved hub rule (${res.saved_rule.pattern})`, 'success', 2600);
    return true;
  } catch (err) {
    showToast(err.message, 'error');
    return false;
  }
}

async function onLiveClick(e) {
  const dismissFailed = e.target.closest('[data-failed-dismiss]');
  if (dismissFailed) {
    dismissFailedRun(dismissFailed.dataset.failedDismiss);
    return;
  }
  const retryFailed = e.target.closest('[data-failed-retry]');
  if (retryFailed) {
    const runId = retryFailed.dataset.failedRetry;
    const card = retryFailed.closest('[data-failed-run-id]');
    const modelSel = card?.querySelector('[data-failed-model-select]');
    const chosenModel = modelSel ? String(modelSel.value || '').trim() : '';
    retryFailed.disabled = true;
    try {
      const res = await retryFailedRun(runId, { model: chosenModel, persistModel: Boolean(chosenModel) });
      showToast(chosenModel ? `Switched to ${chosenModel} & retried` : `Retried @${res.agent || 'agent'}`, 'success', 2400);
    } catch (err) {
      showToast(err.message, 'error');
      if (retryFailed.isConnected) retryFailed.disabled = false;
    }
    return;
  }
  const cfgBtn = e.target.closest('[data-config-agent]');
  if (cfgBtn) {
    openAgentsDialog(cfgBtn.dataset.configAgent);
    return;
  }
  const diffFileBtn = e.target.closest('[data-open-diff-file]');
  if (diffFileBtn) {
    rs.ctx?.openDiffDrawer?.({ file: diffFileBtn.dataset.openDiffFile });
    return;
  }
  const qaPick = e.target.closest('[data-qa-pick]');
  if (qaPick) {
    const row = qaPick.closest('.qa-options-row');
    const multi = row?.dataset.qaMulti === '1';
    const pressed = qaPick.getAttribute('aria-pressed') === 'true';
    if (!multi) {
      row?.querySelectorAll('[data-qa-pick]').forEach((b) => {
        b.setAttribute('aria-pressed', 'false');
        b.classList.remove('active');
      });
    }
    const next = !pressed;
    qaPick.setAttribute('aria-pressed', String(next));
    qaPick.classList.toggle('active', next);
    const item = qaPick.closest('.qa-question-item');
    const input = item?.querySelector('[data-qa-input]');
    if (input) {
      const selected = [...(row?.querySelectorAll('[data-qa-pick][aria-pressed="true"]') || [])].map((b) => b.dataset.qaVal);
      input.value = selected.join(', ');
    }
    return;
  }
  const submitQa = e.target.closest('[data-submit-qa]');
  if (submitQa) {
    const id = submitQa.dataset.submitQa;
    const approval = rs.approvals.get(id);
    const card = submitQa.closest('[data-approval-id]');
    const answers = {};
    const inputs = card ? [...card.querySelectorAll('[data-qa-input]')] : [];
    for (const inp of inputs) {
      const key = inp.dataset.qaKey || `q${inp.dataset.qaQidx}`;
      answers[key] = inp.value.trim();
    }
    const fallbackNote = card?.querySelector(`[data-deny-note="${CSS.escape(id)}"]`)?.value.trim() || '';
    if (!inputs.length && fallbackNote) answers.answer = fallbackNote;
    submitQa.disabled = true;
    const updatedInput = { ...(approval?.input || {}), answers };
    const summaryText = Object.values(answers).filter(Boolean).join(' | ') || fallbackNote;
    const ok = await decide(id, 'allow', summaryText, { updatedInput });
    if (!ok && submitQa.isConnected) submitQa.disabled = false;
    return;
  }
  const approve = e.target.closest('[data-approve]');
  if (approve) {
    const id = approve.dataset.approve;
    const note = document.querySelector(`[data-deny-note="${CSS.escape(id)}"]`)?.value.trim() || '';
    approve.disabled = true;
    const ok = await decide(id, approve.dataset.decision, approve.dataset.decision === 'deny' ? note : '', {
      saveRule: approve.dataset.saveRule === '1',
    });
    if (!ok && approve.isConnected) approve.disabled = false; // let the owner try again
    return;
  }
  const stop = e.target.closest('[data-stop-agent]');
  if (stop) {
    stop.disabled = true;
    try {
      await api(`/api/runner/agents/${encodeURIComponent(stop.dataset.stopAgent)}/interrupt`, { method: 'POST' });
      showToast(`Interrupting @${stop.dataset.stopAgent}…`, 'info', 1800);
    } catch (err) {
      showToast(err.message, 'error');
      if (stop.isConnected) stop.disabled = false;
    }
    return;
  }
  const jump = e.target.closest('[data-jump-seq]');
  if (jump) rs.ctx.jumpToMessage(Number(jump.dataset.jumpSeq));
}

function updateApprovalsPill() {
  const n = rs.approvals.size;
  $('approvalsPill').classList.toggle('hidden', n === 0);
  $('approvalsPillText').textContent = `${n} ${n === 1 ? 'approval' : 'approvals'}`;
  rs.ctx?.updateDocumentTitle?.();
}

function jumpToFirstApproval() {
  const first = [...rs.approvals.values()].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))[0];
  if (!first) return;
  const run = rs.live.get(first.run_id);
  if (run) rs.ctx.openChannel(run.channel);
  requestAnimationFrame(() => {
    const el = document.querySelector(`[data-approval-id="${CSS.escape(first.id)}"]`);
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el?.querySelector('button')?.focus();
  });
}

function notifyApproval(a) {
  if (document.visibilityState === 'visible') {
    showToast(`@${a.agent_id} needs approval: ${a.tool_name}`, 'info', 3200);
  }
}

function updateAgentsBadge() {
  const busy = rs.agents.filter((a) => a.state.status === 'running' || a.state.status === 'awaiting_approval').length;
  $('agentsBtnCount').textContent = String(busy);
  $('agentsBtnCount').classList.toggle('hidden', busy === 0);
}

// ---------------- Agents dialog ----------------

async function loadProviders(refresh = false) {
  rs.info = await api(`/api/runner/providers${refresh ? '?refresh=true' : ''}`);
  try {
    rs.presets = await api(`/api/runner/presets${refresh ? '?refresh=true' : ''}`);
  } catch {
    rs.presets = { presets: [], acpPresets: [], cliPresets: [], terms: {} };
  }
  return rs.info;
}

// ---------- Accounts & terms, and the BYO model panel ----------

function renderTermsBox(pid) {
  const t = rs.presets?.terms?.[pid];
  if (!t) {
    $('acTermsBox').innerHTML = '';
    return;
  }
  const lines = [`<span class="terms-ok">${escHtml(t.signIn)}</span>`];
  const agent = rs.agents.find((a) => a.config.id === rs.editingId);
  const block = agent?.state?.terms?.block || (pid === 'antigravity' && !['cloud-project', 'enterprise'].includes($('acAgyAccount').value) ? t.forbidden[0] : '');
  if (block) lines.push(`<span class="terms-block">Will not start: ${escHtml(block)}</span>`);
  for (const w of t.warnings || []) lines.push(`<span class="terms-warn">${escHtml(w)}</span>`);
  const linkLabel = (u) => {
    const x = new URL(u);
    const tail = x.pathname.split('/').filter(Boolean).pop() || '';
    return `${x.host}${tail ? `/…/${tail}` : ''}`;
  };
  if (t.sources?.length) lines.push(`<span>Terms: ${t.sources.map((u) => `<a href="${escHtml(u)}" target="_blank" rel="noopener noreferrer">${escHtml(linkLabel(u))}</a>`).join(' · ')}</span>`);
  const summaryLabel = block ? 'Action required: sign-in & terms' : 'Sign-in & plan terms';
  $('acTermsBox').innerHTML = `<details class="terms-disclosure${block ? ' has-block' : ''}"${block ? ' open' : ''}><summary>${escHtml(summaryLabel)}</summary><div class="terms-disclosure-body">${lines.join('')}</div></details>`;
}

const LEGACY_PRESET_ALIASES = { moonshot: 'kimi', zhipu: 'glm' };
const PRESET_GROUPS = [
  { id: 'frontier', label: 'Global Frontier' },
  { id: 'china', label: 'Chinese Frontier' },
  { id: 'router', label: 'Routers & Fast Inference' },
  { id: 'local', label: 'Local & Self-Hosted' },
  { id: 'other', label: 'API Providers' },
];

function presetFor(id) {
  const clean = LEGACY_PRESET_ALIASES[id] || id;
  return (rs.presets?.presets || []).find((p) => p.id === clean) || null;
}

function presetGroupOf(p) {
  const g = String(p?.group || '').toLowerCase();
  if (g === 'frontier' || g === 'china' || g === 'router' || g === 'local') return g;
  if (p?.isLocal === true) return 'local';
  return 'other';
}

function syncByoCapBadge() {
  const badge = $('acByoCapBadge');
  if (!badge) return;
  const enabled = Boolean($('acHubTools')?.checked);
  badge.textContent = enabled ? 'Hub tools' : 'Chat only';
  badge.className = `tag-pill ${enabled ? 'hub-tools-pill' : 'chat-only-pill'}`;
  badge.title = enabled
    ? 'Autonomous in-process Agent Hub MCP tools enabled (room read/post, claims, ledger, memory).'
    : 'Chat-only mode (Hub MCP tools disabled). Enable Hub tools to call room, scope, ledger, and memory tools.';
}

function renderPresetTiles(selected) {
  const presets = rs.presets?.presets || [];
  const cleanSelected = LEGACY_PRESET_ALIASES[selected] || selected || '';
  const query = String(rs.presetFilter || '').trim().toLowerCase();
  const terms = query ? query.split(/\s+/).filter(Boolean) : [];
  const filtered = terms.length
    ? presets.filter((p) => {
        const hay = `${p.id || ''} ${p.label || ''} ${p.group || ''} ${p.region || ''} ${p.note || ''} ${p.baseUrl || ''} ${(p.models || []).join(' ')} ${p.defaultModel || ''}`.toLowerCase();
        return terms.every((t) => hay.includes(t));
      })
    : presets;

  const tile = (p) => {
    const regionTag = p.region === 'china' ? '<span class="preset-region">CN</span>' : '';
    return `<button type="button" class="preset-tile" data-preset="${escHtml(p.id)}" aria-pressed="${p.id === cleanSelected}" title="${escHtml(p.note || p.baseUrl || p.label)}"><span>${escHtml(p.label)}</span>${regionTag}</button>`;
  };
  const renderGroup = (label, items) =>
    items.length
      ? `<fieldset class="preset-group"><legend>${escHtml(label)} <span class="mono-meta">${items.length}</span></legend><div class="preset-group-grid">${items.map(tile).join('')}</div></fieldset>`
      : '';

  const buckets = new Map(PRESET_GROUPS.map((g) => [g.id, []]));
  for (const p of filtered) {
    const key = presetGroupOf(p);
    (buckets.get(key) || buckets.get('other')).push(p);
  }
  const hasCustom = presets.some((p) => p.id === 'custom');
  const groupsHtml = PRESET_GROUPS.map((g) => renderGroup(g.label, buckets.get(g.id) || [])).join('');
  const fallbackCustom = !hasCustom && !terms.length ? `<div class="preset-group-grid">${tile({ id: '', label: 'Custom endpoint' })}</div>` : '';
  const emptyHtml =
    terms.length && !filtered.length
      ? `<div class="preset-empty mono-meta"><span>No providers match "${escHtml(query)}".</span> <button type="button" class="btn-secondary btn-xs" data-clear-preset-filter="1">Clear filter</button></div>`
      : '';

  const gallery = $('acPresetTiles');
  const restoreFocus = gallery.contains(document.activeElement);
  gallery.innerHTML = groupsHtml + fallbackCustom + emptyHtml;
  if (restoreFocus) gallery.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
}

function presetCommandLine(p) {
  if (!p) return '';
  if (typeof p.commandLine === 'string' && p.commandLine.trim()) return p.commandLine.trim();
  if (Array.isArray(p.fullCommand) && p.fullCommand.length) return p.fullCommand.join(' ');
  if (Array.isArray(p.command)) return p.command.join(' ');
  const args = Array.isArray(p.args) ? p.args.filter((a) => a && a !== '<prompt>') : [];
  return [p.command || p.cmd, ...args].filter(Boolean).join(' ');
}

function isCliPresetDetected(p) {
  if (!p) return false;
  if (typeof p.detected === 'boolean') return p.detected;
  if (p.detected && typeof p.detected === 'object' && 'found' in p.detected) return Boolean(p.detected.found);
  if (typeof p.installed === 'boolean') return p.installed;
  const cmd = String(Array.isArray(p.command) ? p.command[0] : p.command || '').toLowerCase();
  if (!cmd) return false;
  const provId = p.provider && p.provider !== 'acp' ? p.provider : '';
  return (rs.info?.providers || []).some(
    (prov) => prov.detected?.found && ((provId && prov.id === provId) || String(prov.command || '').toLowerCase() === cmd),
  );
}

function renderAcpPresetChips() {
  const box = $('acAcpPresetBox');
  const chipsEl = $('acAcpPresetChips');
  const noteEl = $('acAcpPresetNote');
  if (!box || !chipsEl) return;
  const acpList = Array.isArray(rs.presets?.acpPresets) ? rs.presets.acpPresets : [];
  const cliList = Array.isArray(rs.presets?.cliPresets) ? rs.presets.cliPresets : [];
  if (!acpList.length && !cliList.length) {
    box.classList.add('hidden');
    chipsEl.innerHTML = '';
    if (noteEl) noteEl.textContent = '';
    return;
  }
  const currentCmd = $('acCommand')?.value?.trim() || '';
  const chipHtml = (p, kind) => {
    const cmdLine = presetCommandLine(p);
    const active = Boolean(currentCmd && cmdLine && currentCmd === cmdLine);
    const detected = isCliPresetDetected(p);
    const tip = [p.vendor ? `${p.label} (${p.vendor})` : p.label, cmdLine, p.note, p.install ? `Install: ${p.install}` : ''].filter(Boolean).join(' · ');
    return `<button type="button" class="acp-preset-chip${detected ? ' is-detected' : ''}" data-acp-preset-kind="${escHtml(kind)}" data-acp-preset-id="${escHtml(p.id)}" aria-pressed="${active}" title="${escHtml(tip)}">
      ${detected ? '<span class="acp-preset-dot" aria-hidden="true"></span>' : ''}
      <span>${escHtml(p.label)}</span>
    </button>`;
  };
  const acpGroup = acpList.length
    ? `<div class="acp-preset-group"><span class="acp-preset-group-label">ACP v1 CLIs</span><div class="acp-preset-row">${acpList.map((p) => chipHtml(p, 'acp')).join('')}</div></div>`
    : '';
  const cliGroup = cliList.length
    ? `<div class="acp-preset-group"><span class="acp-preset-group-label">Native Headless CLIs</span><div class="acp-preset-row">${cliList.map((p) => chipHtml(p, 'cli')).join('')}</div></div>`
    : '';
  chipsEl.innerHTML = acpGroup + cliGroup;
  box.classList.remove('hidden');

  if (noteEl) {
    const matched = [...acpList, ...cliList].find((p) => presetCommandLine(p) === currentCmd);
    noteEl.textContent = matched
      ? [matched.note, matched.install ? `Install: ${matched.install}` : ''].filter(Boolean).join(' · ')
      : 'Click any preset to prefill its command & arguments (green dot = detected on this machine).';
  }
}

let probeVersion = 0;

function resetProviderTest() {
  ++probeVersion;
  const result = $('acTestResult');
  result.textContent = '';
  result.className = 'test-result';
}

function applyPreset(id, cfg = {}) {
  resetProviderTest();
  $('acKeyValue').value = '';
  $('acKeyEnv').value = cfg.apiKeyEnv || '';
  const p = presetFor(id);
  const cleanId = p?.id || '';
  renderPresetTiles(cleanId);
  const urls = p?.baseUrl ? [{ label: p.label, baseUrl: p.baseUrl }, ...(p.altBaseUrls || [])] : [...(p?.altBaseUrls || [])];
  const current = cfg.baseUrl || p?.baseUrl || (cleanId === 'custom' ? '' : $('acBaseUrl').value);
  const opts = urls.map((u) => `<option value="${escHtml(u.baseUrl)}">${escHtml(u.label)} · ${escHtml(u.baseUrl)}</option>`);
  if (current && !urls.some((u) => u.baseUrl === current)) opts.push(`<option value="${escHtml(current)}">${escHtml(current)}</option>`);
  opts.push('<option value="__custom">Other URL…</option>');
  $('acBaseAlt').innerHTML = opts.join('');
  $('acBaseAlt').value = current || '__custom';
  $('acBaseUrl').value = current || '';
  $('acBaseUrlWrap').classList.toggle('hidden', $('acBaseAlt').value !== '__custom' && Boolean(p?.baseUrl));
  const models = [...new Set([p?.defaultModel, ...(p?.models || [])].filter(Boolean))];
  $('acModelList').innerHTML = models.map((m) => `<option value="${escHtml(m)}"></option>`).join('');
  if (!cfg.model && models.length && !$('acModel').value) $('acModel').value = p?.defaultModel || models[0];
  $('acPresetNote').textContent = [p?.note, p?.baseUrl ? `Models checked ${rs.presets?.checked || 'recently'}; Detect models asks the server for its current list.` : 'Any OpenAI-compatible endpoint: base URL ending in /v1 (or the provider\'s equivalent).'].filter(Boolean).join(' ');
  const isLocal = p?.group === 'local' || p?.isLocal === true;
  const keyMode = cfg.apiKeyRef ? 'keychain' : cfg.apiKeyEnv ? 'env' : isLocal ? 'none' : 'keychain';
  $('acKeyMode').value = keyMode;
  $('acKeyName').value = cfg.apiKeyRef ? cfg.apiKeyRef.slice(9) : (p?.id && p.id !== 'custom' ? p.id : '');
  const keyEnv = p?.keyEnv || p?.envKey || '';
  if (!cfg.apiKeyEnv && keyEnv) $('acKeyEnv').placeholder = keyEnv;
  rs.preset = cleanId;
  syncKeyMode();
  syncByoCapBadge();
}

function syncKeyMode() {
  const mode = $('acKeyMode').value;
  $('acKeychainRow').classList.toggle('hidden', mode !== 'keychain');
  $('acKeyEnvWrap').classList.toggle('hidden', mode !== 'env');
  const known = (rs.keys || []).some((k) => k.name === $('acKeyName').value.trim());
  $('acKeyHint').textContent =
    mode === 'keychain'
      ? known
        ? `Key "${$('acKeyName').value.trim()}" is saved in ${rs.presets?.keyStore || 'the keychain'}. Paste a new one to replace it.`
        : `Paste the key and press Save key. It goes to ${rs.presets?.keyStore || 'the OS keychain'} and is never shown again.`
      : mode === 'env'
        ? 'Name of an environment variable set before Agent Hub starts.'
        : 'Local servers usually need no key.';
}

async function loadKeys() {
  try {
    rs.keys = (await api('/api/runner/keys')).keys || [];
  } catch {
    rs.keys = [];
  }
}

function byoKeyFields() {
  const mode = $('acKeyMode').value;
  if (mode === 'keychain') return { apiKeyRef: `keychain:${$('acKeyName').value.trim()}`, apiKeyEnv: '' };
  if (mode === 'env') return { apiKeyEnv: $('acKeyEnv').value.trim(), apiKeyRef: '' };
  return { apiKeyEnv: '', apiKeyRef: '' };
}

function bindByo() {
  for (const id of ['acBaseUrl', 'acModel', 'acKeyName', 'acKeyValue', 'acKeyEnv']) {
    $(id).addEventListener('input', resetProviderTest);
  }
  $('agentsDialog').addEventListener('close', () => {
    $('acKeyValue').value = '';
    rs.presetFilter = '';
    if ($('acPresetSearch')) $('acPresetSearch').value = '';
    resetProviderTest();
  });
  $('acPresetSearch')?.addEventListener('input', (e) => {
    rs.presetFilter = e.target.value || '';
    renderPresetTiles(rs.preset || '');
  });
  $('acPresetTiles').addEventListener('click', (e) => {
    if (e.target.closest('[data-clear-preset-filter]')) {
      rs.presetFilter = '';
      if ($('acPresetSearch')) {
        $('acPresetSearch').value = '';
        $('acPresetSearch').focus();
      }
      renderPresetTiles(rs.preset || '');
      return;
    }
    const t = e.target.closest('[data-preset]');
    if (!t) return;
    if (t.dataset.preset === rs.preset && t.dataset.preset !== 'custom') return;
    const prevPreset = presetFor(rs.preset);
    const nextPreset = presetFor(t.dataset.preset);
    const prevModel = $('acModel').value.trim();
    const prevKnownModels = new Set([prevPreset?.defaultModel, ...(prevPreset?.models || [])].filter(Boolean));
    const nextModels = [...new Set([nextPreset?.defaultModel, ...(nextPreset?.models || [])].filter(Boolean))];
    const nextIsLocalOrCustom =
      nextPreset?.group === 'local' ||
      nextPreset?.isLocal === true ||
      nextPreset?.id === 'custom' ||
      !nextModels.length;
    if (nextIsLocalOrCustom) {
      // Preserve user-entered model names when clicking local/custom presets like Ollama / LM Studio / llama.cpp.
      if (!prevModel && nextPreset?.defaultModel) $('acModel').value = nextPreset.defaultModel;
      else if (prevModel && prevKnownModels.has(prevModel) && nextPreset?.defaultModel) $('acModel').value = nextPreset.defaultModel;
    } else if (!prevModel || prevKnownModels.has(prevModel)) {
      $('acModel').value = '';
    }
    applyPreset(t.dataset.preset, {});
  });
  $('acHubTools')?.addEventListener('change', () => {
    syncByoCapBadge();
  });
  $('acCommand')?.addEventListener('input', () => {
    if ($('acProvider')?.value === 'acp') renderAcpPresetChips();
  });
  $('acAcpPresetChips')?.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-acp-preset-id]');
    if (!chip) return;
    const kind = chip.dataset.acpPresetKind;
    const id = chip.dataset.acpPresetId;
    const list = kind === 'cli' ? (rs.presets?.cliPresets || []) : (rs.presets?.acpPresets || []);
    const p = list.find((item) => item.id === id);
    if (!p) return;
    if (kind === 'cli' && p.provider && p.provider !== 'acp' && provider(p.provider) && !rs.editingId) {
      $('acProvider').value = p.provider;
      $('acModel').value = '';
      applyProviderToForm(p.provider, {});
      showToast(`Selected ${p.label} native CLI runner`, 'info', 2200);
      return;
    }
    const cmdLine = presetCommandLine(p);
    if (cmdLine) $('acCommand').value = cmdLine;
    if (p.envKey && !$('acKeyEnv').value) $('acKeyEnv').placeholder = p.envKey;
    renderAcpPresetChips();
    $('acCommand').focus();
  });
  $('acBaseAlt').addEventListener('change', () => {
    resetProviderTest();
    const v = $('acBaseAlt').value;
    $('acBaseUrlWrap').classList.toggle('hidden', v !== '__custom');
    if (v !== '__custom') $('acBaseUrl').value = v;
    else $('acBaseUrl').focus();
  });
  $('acKeyMode').addEventListener('change', () => {
    resetProviderTest();
    $('acKeyValue').value = '';
    syncKeyMode();
  });
  $('acKeyName').addEventListener('input', syncKeyMode);
  $('acAgyAccount').addEventListener('change', () => renderTermsBox($('acProvider').value));
  $('acSaveKey').addEventListener('click', async () => {
    resetProviderTest();
    const preset = rs.preset;
    const name = $('acKeyName').value.trim();
    const value = $('acKeyValue').value;
    if (!name || !value) {
      $('acKeyHint').textContent = 'Give the key a name and paste the key.';
      return;
    }
    try {
      await api(`/api/runner/keys/${encodeURIComponent(name)}`, { method: 'PUT', body: JSON.stringify({ value, provider: rs.preset || 'custom' }) });
      if (rs.preset === preset && $('acKeyName').value.trim() === name && $('acKeyValue').value === value) {
        $('acKeyValue').value = '';
        resetProviderTest();
      }
      await loadKeys();
      syncKeyMode();
      showToast(`Key "${name}" saved to ${rs.presets?.keyStore || 'the keychain'}`, 'success');
    } catch (err) {
      $('acKeyHint').textContent = err.message;
    }
  });
  const probe = async (kind) => {
    const version = ++probeVersion;
    const out = $('acTestResult');
    out.className = 'test-result';
    if ($('acKeyMode').value === 'keychain' && $('acKeyValue').value) {
      out.textContent = 'Save the new key before testing this connection.';
      return;
    }
    out.textContent = kind === 'test' ? 'Testing…' : 'Asking for models…';
    try {
      const body = { baseUrl: $('acBaseUrl').value.trim(), model: $('acModel').value.trim(), ...byoKeyFields() };
      if (!body.apiKeyRef) delete body.apiKeyRef;
      if (!body.apiKeyEnv) delete body.apiKeyEnv;
      const r = await api(`/api/runner/providers/${kind === 'test' ? 'test' : 'models'}`, { method: 'POST', body: JSON.stringify(body) });
      if (version !== probeVersion) return;
      if (kind === 'models') {
        if (r.models?.length) {
          $('acModelList').innerHTML = r.models.map((m) => `<option value="${escHtml(m)}"></option>`).join('');
          out.className = 'test-result ok';
          out.textContent = `${r.models.length} models found: pick one in Model.`;
        } else {
          out.className = 'test-result bad';
          out.textContent = `No model list: ${r.error || 'empty'}. Type the model id.`;
        }
        return;
      }
      if (r.ok) {
        out.className = 'test-result ok';
        const capText = $('acHubTools')?.checked ? 'Hub tools enabled' : 'chat only';
        out.textContent = `Connected: the model replied "${r.reply}" in ${r.ms} ms (${capText}).`;
      } else {
        out.className = 'test-result bad';
        out.textContent = `${r.blocked ? 'Not allowed' : 'Failed'}: ${r.error}`;
      }
    } catch (err) {
      if (version !== probeVersion) return;
      out.className = 'test-result bad';
      out.textContent = err.message;
    }
  };
  $('acTestConn').addEventListener('click', () => probe('test'));
  $('acDetectModels').addEventListener('click', () => probe('models'));
}

function provider(id) {
  return rs.info?.providers.find((p) => p.id === id) || null;
}

async function openAgentsDialog(agentId = null, quickProvider = null) {
  if (!rs.enabled) return;
  $('newAgentBtn').disabled = true;
  $('agentConfigForm').inert = true;
  $('agentsDialog').showModal();
  try {
    rs.ctx?.refreshUsageTelemetry?.();
    if (!rs.info) {
      $('providerStrip').innerHTML = '<span class="mono-meta">Detecting installed AI tools…</span>';
      await loadProviders();
    }
    await loadKeys();
    renderProviderStrip();
    renderManagedList();
    if (quickProvider) {
      fillForm(null, quickProvider);
    } else {
      const existing = agentId ? rs.agents.find((a) => a.config.id === agentId) : rs.agents[0];
      fillForm(existing ? existing.config : null);
    }
    $('newAgentBtn').disabled = false;
    $('agentConfigForm').inert = false;
  } catch (err) {
    $('providerStrip').innerHTML = `<span class="form-error">${escHtml(err.message)}</span>`;
    $('newAgentBtn').disabled = false;
    $('agentConfigForm').inert = false;
  }
}

function renderProviderStrip() {
  const shortNames = {
    claude: 'Claude Code',
    codex: 'Codex CLI',
    antigravity: 'Antigravity (agy)',
    omp: 'Oh My Pi',
    acp: 'ACP CLI',
    'openai-compat': 'BYO / Local API',
    qwen: 'Qwen Code',
    kimi: 'Kimi Code',
    codebuddy: 'CodeBuddy',
    qoder: 'Qoder CLI',
    iflow: 'iFlow CLI',
    grok: 'Grok CLI',
  };
  const chips = rs.info.providers
    .filter((p) => !p.command || p.detected?.found)
    .map((p) => {
      const d = p.detected || {};
      const state = !p.command ? 'byo' : d.found ? 'found' : 'missing';
      const ver = d.version ? d.version.replace(/\(.*\)/, '').trim() : '';
      const tip = [p.label, ver, p.notes].filter(Boolean).join(' · ');
      return `<button type="button" class="provider-pill provider-${state}" data-quick-provider="${escHtml(p.id)}" title="${escHtml(tip)}">
        <span class="provider-pill-dot" aria-hidden="true"></span>
        <span>${escHtml(shortNames[p.id] || p.label)}</span>
      </button>`;
    })
    .join('');
  $('providerStrip').innerHTML = `<span class="provider-strip-label mono-meta">Quick add</span>${chips}<button type="button" class="ghost-icon-btn" data-refresh-providers="1" title="Detect installed tools again" aria-label="Detect installed tools again">${iconSvg('refresh')}</button>`;
}

function renderManagedList() {
  const list = $('managedAgentList');
  if (!rs.agents.length) {
    list.innerHTML = `<div class="empty-state compact"><p>No agents yet. Pick a detected tool above to add one in one click.</p></div>`;
    return;
  }
  list.innerHTML = rs.agents
    .map(({ config: c, state: s }) => {
      const active = c.id === rs.editingId;
      const isBudgetPaused = s.status === 'budget_paused' || Boolean(s.budget_paused);
      const statusBadge = isBudgetPaused
        ? '<span class="tag-pill sev-medium budget-paused-pill">Budget paused</span>'
        : `<span class="tag-pill">${escHtml(s.status === 'awaiting_approval' ? 'approval' : s.status)}</span>`;
      const capMeta = c.maxBudgetUsd > 0 ? ` · $${Number(c.maxBudgetUsd).toFixed(2)} cap` : '';
      return `<button type="button" class="managed-row ${agentHueClass(c.id)} ${active ? 'active' : ''}" data-edit-agent="${escHtml(c.id)}">
        ${avatar({ id: c.id }, c, isBudgetPaused ? 'budget_paused' : s.status === 'running' ? 'working' : s.status, rs.ctx.state.publicConfig.defaultHuman)}
        <span class="managed-row-main">
          <span class="managed-row-title">@${escHtml(c.id)} <span class="mono-meta">role @${escHtml(c.role)} · ${escHtml(provider(c.provider)?.label || c.provider)}</span></span>
          <span class="agent-origins">${agentBadges({ id: c.id }, c, rs.ctx.state.publicConfig.defaultHuman)}</span>
          <span class="mono-meta">${escHtml(c.model || 'default')}${c.effort ? ` · ${escHtml(c.effort)}` : ''} · ${escHtml(MODE_LABELS[c.approvalMode] || c.approvalMode)}${yoloLeft(c)}${capMeta}${s.queue ? ` · ${s.queue} queued` : ''}</span>
        </span>
        ${s.terms?.block ? '<span class="terms-flag" title="Blocked by the provider\'s terms; open to see why">blocked</span>' : ''}
        ${statusBadge}
      </button>`;
    })
    .join('');
}

function yoloLeft(c) {
  if (c.approvalMode !== 'yolo' || !c.yoloExpiresAt) return '';
  const mins = Math.max(0, Math.round((Date.parse(c.yoloExpiresAt) - Date.now()) / 60000));
  return ` (${mins} min left)`;
}

let handleTimer = 0;
async function checkHandleField() {
  const hint = $('acIdHint');
  const handle = $('acId').value.trim().toLowerCase().replace(/^@/, '');
  if (rs.editingId || !handle) {
    hint.textContent = '';
    hint.className = 'field-hint mono-meta';
    return null;
  }
  try {
    const r = await api(`/api/runner/handles/${encodeURIComponent(handle)}?base=${encodeURIComponent($('acRole').value.trim() || handle)}`);
    hint.textContent = r.free ? `@${r.handle} is free` : `${r.detail}. Try @${r.suggestion}`;
    hint.className = `field-hint mono-meta ${r.free ? 'hint-ok' : 'hint-bad'}`;
    // A retired name can be reused explicitly, always with a fresh identity.
    $('acReclaimWrap').classList.toggle('hidden', r.kind !== 'retired');
    if (r.kind !== 'retired') $('acReclaim').checked = false;
    return r;
  } catch {
    return null;
  }
}

function setOptions(select, values, current, wrapId = null) {
  select.disabled = values.length <= 1;
  select.replaceChildren(...values.map((value) => {
    const label = OPTION_LABELS[value] ?? value.charAt(0).toUpperCase() + value.slice(1);
    return new Option(select.disabled ? `${label} (fixed)` : label, value);
  }));
  select.value = values.includes(current) ? current : values[0];
  if (wrapId && $(wrapId)) $(wrapId).classList.toggle('hidden', values.length <= 1);
}

function getModelCatalogForProvider(pid) {
  const live = rs.liveModels.get(pid);
  if (live && Array.isArray(live.models) && live.models.length) return live.models;
  const p = provider(pid);
  return (p?.models || []).filter(Boolean).map((id) => ({ id, label: id }));
}

function syncModelOptionsUI(pid, currentModel, cfg = {}, { preserveCustom = false } = {}) {
  const p = provider(pid);
  if (!p) return;
  const sel = $('acModelSelect');
  const inp = $('acModel');
  const listEl = $('acModelList');
  const hint = $('acModelHint');
  const refreshBtn = $('acRefreshCliModels');
  const isByo = pid === 'openai-compat';
  const catalog = isByo ? [] : getModelCatalogForProvider(pid);
  const live = rs.liveModels.get(pid);

  if (refreshBtn) refreshBtn.classList.toggle('hidden', !p.supportsLiveModels);

  // Always keep datalist populated for keyboard users
  listEl.innerHTML = catalog
    .map((m) => `<option value="${escHtml(m.id)}" label="${escHtml(m.label || m.id)}"></option>`)
    .join('');

  if (sel && !isByo && catalog.length > 0) {
    const opts = [new Option("Tool's default", '')];
    for (const m of catalog) {
      const text = m.label && m.label !== m.id ? `${m.label} (${m.id})` : m.id;
      opts.push(new Option(`${text}${m.isDefault ? ' · default' : ''}`, m.id));
    }
    opts.push(new Option('Custom model ID…', '__custom'));
    sel.replaceChildren(...opts);
    sel.classList.remove('hidden');
    const cur = String(currentModel ?? inp.value ?? '').trim();
    if (preserveCustom) {
      sel.value = '__custom';
      inp.classList.remove('hidden');
    } else if (!cur) {
      sel.value = '';
      inp.classList.add('hidden');
    } else if (catalog.some((m) => m.id === cur)) {
      sel.value = cur;
      inp.classList.add('hidden');
    } else {
      sel.value = '__custom';
      inp.classList.remove('hidden');
    }
  } else if (sel) {
    sel.classList.add('hidden');
    inp.classList.remove('hidden');
  }

  // Dynamically narrow Reasoning Effort & Speed to what the selected model actually supports (#1433)
  const selectedId = String(currentModel ?? inp.value ?? '').trim();
  const modelMeta = catalog.find((m) => m.id === selectedId) || null;
  const effOpts = modelMeta?.efforts?.length ? ['', ...modelMeta.efforts] : p.efforts;
  const spdOpts = modelMeta?.speeds?.length ? modelMeta.speeds : p.speeds;
  const curEffort = $('acEffort').value || cfg.effort || '';
  const curSpeed = $('acSpeed').value || cfg.speed || 'standard';
  setOptions($('acEffort'), effOpts, curEffort, 'acEffortWrap');
  setOptions($('acSpeed'), spdOpts, curSpeed, 'acSpeedWrap');

  if (hint) {
    if (isByo) {
      hint.textContent = '';
    } else if (live?.source === 'cli' && catalog.length) {
      hint.textContent = modelMeta?.description
        ? `${modelMeta.description} (${catalog.length} live CLI models)`
        : `${catalog.length} live models loaded from ${p.command || pid}`;
    } else if (p.supportsLiveModels && !live) {
      hint.textContent = `Loading live models from ${p.command || pid}…`;
    } else if (live?.error) {
      hint.textContent = `Could not query live models (${live.error}). Type a model ID or leave blank for Tool's default.`;
    } else {
      hint.textContent = `Leave on "Tool's default" to automatically follow the latest default model.`;
    }
  }
}

async function fetchLiveCliModels(pid, { refresh = false, cfg = {} } = {}) {
  const p = provider(pid);
  if (!p?.supportsLiveModels) return;
  const seq = ++rs.modelLoadSeq;
  if ($('acModelHint') && refresh) $('acModelHint').textContent = `Refreshing live models from ${p.command || pid}…`;
  try {
    const res = await api(`/api/runner/providers/${encodeURIComponent(pid)}/models${refresh ? '?refresh=true' : ''}`);
    if (seq !== rs.modelLoadSeq || $('acProvider').value !== pid) return;
    rs.liveModels.set(pid, res);
    syncModelOptionsUI(pid, $('acModel').value, cfg);
  } catch (err) {
    if (seq !== rs.modelLoadSeq || $('acProvider').value !== pid) return;
    rs.liveModels.set(pid, { ok: false, models: [], source: 'preset', error: err.message });
    syncModelOptionsUI(pid, $('acModel').value, cfg);
  }
}

function applyProviderToForm(pid, cfg = {}) {
  const p = provider(pid);
  if (!p) return;
  resetProviderTest();
  $('acKeyValue').value = '';
  $('acKeyName').value = '';
  $('acKeyMode').value = 'none';
  $('acKeyEnv').value = cfg.apiKeyEnv || '';
  $('acBaseUrl').value = cfg.baseUrl || '';
  setOptions($('acEffort'), p.efforts, cfg.effort ?? '', 'acEffortWrap');
  setOptions($('acSpeed'), p.speeds, cfg.speed ?? 'standard', 'acSpeedWrap');
  setOptions($('acContext'), p.contexts, cfg.context ?? 'default', 'acContextWrap');
  syncModelOptionsUI(pid, cfg.model ?? '', cfg);
  if (p.supportsLiveModels && !rs.liveModels.has(pid)) {
    fetchLiveCliModels(pid, { refresh: false, cfg });
  }
  const preferredDefault = rs.ctx?.state?.publicConfig?.defaultApprovalMode;
  const fallbackMode = preferredDefault && p.approvalModes.includes(preferredDefault) ? preferredDefault : p.approvalModes[0];
  const mode = p.approvalModes.includes(cfg.approvalMode) ? cfg.approvalMode : fallbackMode;
  $('acApprovalModes').innerHTML = p.approvalModes
    .map(
      (m) => `<label class="mode-option ${m === 'yolo' ? 'mode-danger' : ''}">
        <input type="radio" name="acMode" value="${escHtml(m)}" ${m === mode ? 'checked' : ''} />
        <span class="mode-title">${escHtml(MODE_LABELS[m] || m)}</span>
        <span class="mode-desc">${escHtml(rs.info.approvalModes[m] || '')}</span>
      </label>`,
    )
    .join('');
  const isClaude = pid === 'claude';
  const isByo = pid === 'openai-compat';
  const isOmp = pid === 'omp';
  const isAcp = pid === 'acp';
  $('acAutocompactWrap').classList.toggle('hidden', !isClaude);
  $('acAutoPlanWrap').classList.toggle('hidden', !p.approvalModes.includes('plan') || !isClaude);
  const mcpCapable = isClaude || pid === 'codex' || pid === 'antigravity' || isOmp || isAcp || isByo || Boolean(p.command);
  $('acHubToolsWrap').classList.toggle('hidden', !mcpCapable);
  const hubToolsWrap = $('acHubToolsWrap');
  const byoActions = $('acByoBox')?.querySelector('.byo-actions');
  const advCheckGrid = $('acAdvanced')?.querySelector('.check-grid');
  if (hubToolsWrap && isByo && byoActions) {
    byoActions.before(hubToolsWrap);
  } else if (hubToolsWrap && advCheckGrid) {
    advCheckGrid.prepend(hubToolsWrap);
  }
  $('acUserMcpWrap').classList.toggle('hidden', !(isClaude || pid === 'codex' || pid === 'antigravity' || isAcp || isOmp));
  $('acWorktreeWrap').classList.toggle('hidden', isByo);
  $('acReadOnlyDirsWrap').classList.toggle('hidden', isByo);
  $('acCommandWrap').classList.toggle('hidden', !isAcp);
  $('acCommand').required = isAcp;
  if (isAcp) renderAcpPresetChips();
  else $('acAcpPresetBox')?.classList.add('hidden');
  const transportOpts = pid === 'codex'
    ? [['', 'App-server (interactive approvals)'], ['exec', 'Legacy exec (per-turn)']]
    : pid === 'antigravity'
      ? [['', 'Auto (ACP for Ask, per-turn otherwise)'], ['acp', 'ACP (interactive approvals)'], ['per-turn', 'Per-turn stream-json']]
      : [];
  $('acTransportWrap').classList.toggle('hidden', !transportOpts.length);
  if (transportOpts.length) {
    $('acTransport').replaceChildren(...transportOpts.map(([v, l]) => new Option(l, v)));
    $('acTransport').value = transportOpts.some(([v]) => v === (cfg.transport || '')) ? (cfg.transport || '') : '';
  }
  const showEndpoint = isByo || isClaude || isOmp || isAcp;
  $('acBaseUrlWrap').classList.toggle('hidden', !showEndpoint);
  $('acKeyEnvWrap').classList.toggle('hidden', !showEndpoint);
  $('acBaseUrl').placeholder = isByo ? 'https://openrouter.ai/api/v1' : isOmp ? 'Optional: local Ollama/LM Studio URL' : 'Optional: custom gateway URL';
  $('acKeyEnv').placeholder = isByo ? 'OPENROUTER_API_KEY' : isOmp ? 'Required unless local base URL (e.g. OPENAI_API_KEY)' : 'Optional: env var holding the key';
  // BYO models: endpoint and key move into the Model provider panel; others keep them under Advanced.
  $('acByoBox').classList.toggle('hidden', !isByo);
  const home = isByo ? $('acByoFields') : $('acAdvancedGrid');
  home.append($('acBaseUrlWrap'), $('acKeyEnvWrap'));
  if (isByo) applyPreset(cfg.preset ?? rs.preset ?? 'deepseek', cfg);
  syncByoCapBadge();
  $('acAgyAccountWrap').classList.toggle('hidden', pid !== 'antigravity');
  if (pid === 'antigravity') $('acAgyAccount').value = cfg.agyAccount || '';
  renderTermsBox(pid);
  updateYoloVisibility(cfg.approvalMode);
}

function updateYoloVisibility(prevMode) {
  const selected = document.querySelector('input[name="acMode"]:checked')?.value;
  const needConfirm = selected === 'yolo' && prevMode !== 'yolo';
  $('acYoloWrap').classList.toggle('hidden', !needConfirm);
  if (!needConfirm) $('acYoloConfirm').checked = false;
}

function fillForm(cfg, quickProvider = null) {
  rs.editingId = cfg?.id || null;
  rs.presetFilter = '';
  if ($('acPresetSearch')) $('acPresetSearch').value = '';
  const pid = cfg?.provider || quickProvider || 'claude';
  const p = provider(pid);
  const role = cfg?.role || p?.defaultRole || pid;
  $('acRole').value = role;
  $('acId').value = cfg?.id || `${role}-1`;
  $('acId').disabled = Boolean(cfg);
  if (!cfg) {
    // Ask the server for a handle nobody holds (managed or connected), e.g. claude-1, claude-2…
    checkHandleField().then((r) => {
      if (r && !r.free && r.kind !== 'retired' && r.suggestion) {
        $('acId').value = r.suggestion;
        checkHandleField();
      }
    });
  } else {
    $('acIdHint').textContent = `instance ${cfg.uid || ''}`;
    $('acIdHint').className = 'field-hint mono-meta';
  }
  $('acName').value = cfg?.display_name && cfg.display_name !== cfg.id ? cfg.display_name : '';
  $('acProvider').innerHTML = rs.info.providers.map((p) => `<option value="${escHtml(p.id)}">${escHtml(p.label)}</option>`).join('');
  $('acProvider').value = pid;
  $('acProvider').disabled = Boolean(cfg);
  $('acModel').value = cfg?.model || '';
  if ($('acFallbackModels')) $('acFallbackModels').value = (cfg?.fallbackModels || []).join(', ');
  $('acAutocompact').value = cfg?.autocompact || '';
  $('acCommand').value = Array.isArray(cfg?.command) ? cfg.command.join(' ') : '';
  $('acDailyBudget').value = cfg?.dailyBudgetUsd ?? '';
  if ($('acMaxBudget')) $('acMaxBudget').value = cfg?.maxBudgetUsd ?? '';
  $('acCwd').value = cfg?.cwd || '';
  refreshRecentFolders();
  $('acChannels').value = (cfg?.channels || []).join(', ');
  $('acNoChannels').checked = Boolean(cfg?.noChannels);
  $('acNoChannelsWrap').classList.toggle('hidden', !cfg?.noChannels);
  $('acChannels').placeholder = cfg?.noChannels ? 'No channels: listens nowhere' : 'All channels';
  $('acTrigger').value = cfg?.trigger || 'mention';
  $('acBaseUrl').value = cfg?.baseUrl || '';
  $('acKeyEnv').value = cfg?.apiKeyEnv || '';
  $('acSystem').value = cfg?.systemPrompt || '';
  if ($('acPromptDrawer')) $('acPromptDrawer').open = Boolean(cfg?.systemPrompt?.trim());
  $('acHubTools').checked = cfg ? cfg.hubTools !== false : true;
  $('acUserMcp').checked = Boolean(cfg?.inheritUserMcp);
  $('acWorktree').checked = Boolean(cfg?.worktree);
  $('acReadOnlyDirs').value = (cfg?.readOnlyDirs || []).join('\n');
  $('acEnabled').checked = cfg ? cfg.enabled !== false : true;
  $('acAutoPlan').checked = Boolean(cfg?.autoAcceptPlan);
  applyProviderToForm(pid, cfg || {});
  $('acAdvanced').open = Boolean(
    pid === 'omp' ||
      (cfg &&
        (cfg.channels?.length ||
          cfg.trigger !== 'mention' ||
          cfg.baseUrl ||
          cfg.apiKeyEnv ||
          cfg.autocompact ||
          cfg.dailyBudgetUsd ||
          cfg.transport ||
          cfg.worktree ||
          cfg.readOnlyDirs?.length ||
          cfg.inheritUserMcp ||
          cfg.noChannels ||
          cfg.hubTools === false ||
          (cfg.role && cfg.role !== provider(cfg.provider)?.defaultRole))),
  );
  $('acSaveBtn').textContent = cfg ? 'Save changes' : 'Create agent';
  $('acDeleteBtn').classList.toggle('hidden', !cfg);
  $('acResetBtn').classList.toggle('hidden', !cfg);
  $('acMemorySection').classList.toggle('hidden', !cfg);
  $('acError').textContent = '';
  renderManagedList();
  if (cfg) loadMemory(cfg.id);
}

function readForm() {
  const pid = $('acProvider').value;
  const body = {
    id: $('acId').value.trim().toLowerCase().replace(/^@/, ''),
    role: $('acRole').value.trim().toLowerCase().replace(/^@/, ''),
    display_name: $('acName').value.trim(),
    provider: pid,
    model: $('acModel').value.trim(),
    effort: $('acEffort').value,
    speed: $('acSpeed').value,
    context: $('acContext').value,
    approvalMode: document.querySelector('input[name="acMode"]:checked')?.value,
    autoAcceptPlan: $('acAutoPlan').checked,
    cwd: $('acCwd').value.trim(),
    channels: $('acChannels').value.split(',').map((s) => s.trim().replace(/^#/, '')).filter(Boolean),
    noChannels: !$('acNoChannelsWrap').classList.contains('hidden') && $('acNoChannels').checked,
    trigger: $('acTrigger').value,
    systemPrompt: $('acSystem').value,
    hubTools: $('acHubTools').checked,
    inheritUserMcp: $('acUserMcp').checked,
    worktree: pid !== 'openai-compat' && $('acWorktree').checked,
    readOnlyDirs: pid !== 'openai-compat' ? $('acReadOnlyDirs').value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [],
    enabled: $('acEnabled').checked,
    baseUrl: $('acBaseUrl').value.trim(),
    apiKeyEnv: $('acKeyEnv').value.trim(),
  };
  if (pid === 'openai-compat') {
    Object.assign(body, byoKeyFields(), {
      preset: rs.preset || '',
      fallbackModels: ($('acFallbackModels')?.value || '').split(',').map((s) => s.trim()).filter(Boolean),
    });
  }
  else if (rs.agents.some(a => a.config.id === rs.editingId && a.config.provider !== pid)) body.apiKeyRef = '';
  if (pid === 'antigravity') body.agyAccount = $('acAgyAccount').value;
  if (pid === 'claude') body.autocompact = $('acAutocompact').value ? Number($('acAutocompact').value) : null;
  if (pid === 'acp') {
    const parts = $('acCommand').value.trim().split(/\s+/).filter(Boolean);
    if (parts.length) body.command = parts;
  }
  if (!$('acTransportWrap').classList.contains('hidden')) body.transport = $('acTransport').value;
  body.dailyBudgetUsd = $('acDailyBudget').value ? Number($('acDailyBudget').value) : null;
  if ($('acMaxBudget')) body.maxBudgetUsd = $('acMaxBudget').value ? Number($('acMaxBudget').value) : null;
  if (!rs.editingId && $('acReclaim').checked) body.reclaim = true;
  if ($('acYoloConfirm').checked) {
    body.confirmYolo = true;
    body.yoloMinutes = Number($('acYoloMinutes').value) || 60;
  }
  return body;
}

async function saveForm(e) {
  e.preventDefault();
  $('acError').textContent = '';
  const body = readForm();
  const editing = rs.editingId;
  if (body.approvalMode === 'yolo' && !$('acYoloWrap').classList.contains('hidden') && !body.confirmYolo) {
    $('acError').textContent = 'Tick the yolo confirmation to save this mode.';
    return;
  }
  try {
    const res = editing
      ? await api(`/api/runner/agents/${encodeURIComponent(editing)}`, { method: 'PATCH', body: JSON.stringify(body) })
      : await api('/api/runner/agents', { method: 'POST', body: JSON.stringify(body) });
    const saved = res.agent;
    const idx = rs.agents.findIndex((a) => a.config.id === saved.config.id);
    if (idx >= 0) rs.agents[idx] = saved;
    else rs.agents.push(saved);
    showToast(editing ? `Saved @${saved.config.id}` : `@${saved.config.id} is ready. Mention it in any channel.`, 'success');
    if (res.agent.warning) showToast(res.agent.warning, 'info', 6000);
    fillForm(saved.config);
    rememberWorkingFolder(saved.config.cwd);
    rs.ctx.afterAgentsChanged();
  } catch (err) {
    $('acError').textContent = err.message;
    if (err.data?.suggestion && !editing) {
      $('acId').value = err.data.suggestion;
      checkHandleField();
    }
  }
}

async function loadMemory(id) {
  try {
    const { memory } = await api(`/api/runner/agents/${encodeURIComponent(id)}/memory`);
    $('acMemoryList').innerHTML = memory.length
      ? memory
          .map(
            (m) => `<li class="memory-item">
              <span class="memory-text">${m.scope === 'shared' ? '<span class="tag-pill">shared</span> ' : ''}${escHtml(m.content)}</span>
              <span class="mono-meta">${escHtml(formatRelativeTime(m.created_at))}${m.source ? ` · ${escHtml(m.source)}` : ''}</span>
              <button type="button" class="ghost-icon-btn" data-del-memory="${m.id}" aria-label="Delete note">${iconSvg('trash')}</button>
            </li>`,
          )
          .join('')
      : '<li class="mono-meta">No notes yet. Agents with hub tools can also save their own.</li>';
  } catch (err) {
    $('acMemoryList').innerHTML = `<li class="form-error">${escHtml(err.message)}</li>`;
  }
}

function bindDialog() {
  bindRecentFolders();
  bindByo();
  $('closeAgentsBtn').addEventListener('click', () => $('agentsDialog').close());
  $('agentsSpendBadge')?.addEventListener('click', () => {
    const panel = $('agentsSpendPanel');
    if (panel) {
      panel.open = !panel.open;
      if (panel.open) panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  });
  $('agentConfigForm').addEventListener('submit', saveForm);
  $('acProvider').addEventListener('change', () => {
    $('acModel').value = ''; // a model id belongs to one tool
    applyProviderToForm($('acProvider').value, {});
  });
  $('acModelSelect')?.addEventListener('change', () => {
    const val = $('acModelSelect').value;
    const pid = $('acProvider').value;
    if (val === '__custom') {
      $('acModel').classList.remove('hidden');
      syncModelOptionsUI(pid, $('acModel').value, {}, { preserveCustom: true });
      $('acModel').focus();
    } else {
      $('acModel').value = val;
      $('acModel').classList.add('hidden');
      syncModelOptionsUI(pid, $('acModel').value, {});
    }
  });
  $('acModel')?.addEventListener('input', () => {
    const pid = $('acProvider').value;
    if (pid !== 'openai-compat') {
      syncModelOptionsUI(pid, $('acModel').value, {}, { preserveCustom: $('acModelSelect')?.value === '__custom' });
    }
  });
  $('acRefreshCliModels')?.addEventListener('click', () => {
    fetchLiveCliModels($('acProvider').value, { refresh: true, cfg: {} });
  });
  const debouncedCheck = () => {
    clearTimeout(handleTimer);
    handleTimer = setTimeout(checkHandleField, 250);
  };
  $('acId').addEventListener('input', debouncedCheck);
  $('acRole').addEventListener('input', debouncedCheck);
  $('acApprovalModes').addEventListener('change', () => {
    const cfg = rs.agents.find((a) => a.config.id === rs.editingId)?.config;
    updateYoloVisibility(cfg?.approvalMode);
  });
  $('newAgentBtn').addEventListener('click', () => fillForm(null));
  $('managedAgentList').addEventListener('click', (e) => {
    const row = e.target.closest('[data-edit-agent]');
    if (!row) return;
    const found = rs.agents.find((a) => a.config.id === row.dataset.editAgent);
    if (found) fillForm(found.config);
  });
  $('providerStrip').addEventListener('click', async (e) => {
    if (e.target.closest('[data-refresh-providers]')) {
      $('providerStrip').innerHTML = '<span class="mono-meta">Detecting…</span>';
      await loadProviders(true);
      renderProviderStrip();
      if ($('acProvider')?.value === 'acp') renderAcpPresetChips();
      return;
    }
    const chip = e.target.closest('[data-quick-provider]');
    if (chip) {
      fillForm(null, chip.dataset.quickProvider);
      if (chip.dataset.quickProvider === 'acp') $('acCommand')?.focus();
      else if (chip.dataset.quickProvider === 'openai-compat') $('acPresetSearch')?.focus();
      else $('acModel')?.focus();
    }
  });
  $('acDeleteBtn').addEventListener('click', async () => {
    const id = rs.editingId;
    if (!id || !window.confirm(`Delete managed agent @${id}? Its messages stay in the room.`)) return;
    try {
      await api(`/api/runner/agents/${encodeURIComponent(id)}`, { method: 'DELETE' });
      rs.agents = rs.agents.filter((a) => a.config.id !== id);
      fillForm(rs.agents[0]?.config || null);
      rs.ctx.afterAgentsChanged();
    } catch (err) {
      $('acError').textContent = err.message;
    }
  });
  $('acResetBtn').addEventListener('click', async () => {
    const id = rs.editingId;
    if (!id) return;
    try {
      await api(`/api/runner/agents/${encodeURIComponent(id)}/reset`, { method: 'POST' });
      showToast(`@${id} will start a fresh conversation next time`, 'success');
    } catch (err) {
      $('acError').textContent = err.message;
    }
  });
  $('acMemoryAddBtn').addEventListener('click', async () => {
    const id = rs.editingId;
    const content = $('acMemoryInput').value.trim();
    if (!id || !content) return;
    try {
      await api(`/api/runner/agents/${encodeURIComponent(id)}/memory`, { method: 'POST', body: JSON.stringify({ content, scope: $('acMemoryScope').value }) });
      $('acMemoryInput').value = '';
      loadMemory(id);
    } catch (err) {
      $('acError').textContent = err.message;
    }
  });
  $('acMemoryInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      $('acMemoryAddBtn').click();
    }
  });
  $('acMemoryList').addEventListener('click', async (e) => {
    const del = e.target.closest('[data-del-memory]');
    if (!del || !rs.editingId) return;
    try {
      await api(`/api/runner/memory/${del.dataset.delMemory}`, { method: 'DELETE' });
      loadMemory(rs.editingId);
    } catch (err) {
      $('acError').textContent = err.message;
    }
  });
}
