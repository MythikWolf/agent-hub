import { iconSvg } from './icons.js';
import { MAX_SCREENSHOTS, screenshotUrl } from './chat-images.js';
import { escHtml, renderMarkdown } from './markdown.js';
import {
  findUnansweredWakeTargets,
  formatLeaseExpiry,
  getAgentChannelMembership,
  getBlindRound,
  getChannelDraft,
  getCompareTargets,
  isAgentInChannelRoom,
  isChannelMuted,
  normalizeChannelRoster,
} from './ux.js';

const QUICK_REACTIONS = ['ack', 'approved', 'done', 'blocked', 'eyes'];

export function agentHueClass(agentId) {
  const id = String(agentId || 'system').toLowerCase();
  if (id === 'system') return 'hue-system';
  let h = 0;
  for (let i = 0; i < id.length; i++) h = ((h << 5) - h + id.charCodeAt(i)) | 0;
  return `hue-${Math.abs(h) % 8}`;
}

export function formatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

export function formatRelativeTime(iso) {
  if (!iso) return 'never';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 45) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

export function formatDateLabel(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const today = new Date();
  const yest = new Date(Date.now() - 86400000);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === yest.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

export function renderChannelList(state) {
  const wsId = state.workspaceId || 'default';
  const wsChannels = (state.channels || []).filter((c) => (c.workspace_id || 'default') === wsId);
  const wsNames = new Set(wsChannels.map((c) => c.name));
  const mutedSet = state.mutedChannels instanceof Set ? state.mutedChannels : new Set(state.mutedChannels || []);
  const totalUnreadAll = Object.entries(state.unreadByChannel || {}).reduce(
    (sum, [ch, n]) => (!wsNames.has(ch) || isChannelMuted(mutedSet, ch, wsId) ? sum : sum + (Number(n) || 0)),
    0,
  );
  const allActive = state.view === 'chat' && state.channel === 'all';
  const hasMultipleWorkspaces = Array.isArray(state.workspaces) && state.workspaces.length > 1;
  const totalCount =
    wsId === 'default' && !hasMultipleWorkspaces && state.totalMessages != null
      ? state.totalMessages
      : wsChannels.reduce((sum, c) => sum + (c.message_count || 0), 0);

  const allRow = `
    <button type="button" class="channel-btn ${allActive ? 'active' : ''}" data-ch="all">
      <span class="channel-name-wrap">
        <span class="channel-prefix">*</span>
        <span class="channel-label">all channels</span>
      </span>
      <span class="channel-meta">
        ${totalUnreadAll > 0 && !allActive ? `<span class="channel-unread">${totalUnreadAll}</span>` : ''}
        <span class="channel-count">${totalCount}</span>
      </span>
    </button>
  `;

  const attnMap = state.channelAttention || {};
  const wtMap = state.channelWorktrees || {};
  const pinnedSet =
    state.pinnedChannels instanceof Set
      ? state.pinnedChannels
      : new Set(Array.isArray(state.pinnedChannels) ? state.pinnedChannels : []);
  const attnTitle = {
    approval: 'Needs approval or input',
    running: 'Agent running',
    done: 'Completed reply unread',
    error: 'Error or budget cap reached',
  };
  const row = (c, { isPinned = false } = {}) => {
    const isActive = state.view === 'chat' && state.channel === c.name;
    const unread = state.unreadByChannel[c.name] || 0;
    const hasDraft = Boolean(getChannelDraft(state.drafts, c.name, wsId).trim());
    const isMuted = isChannelMuted(mutedSet, c.name, wsId);
    const label = c.display_name || c.name;
    const attn = attnMap instanceof Map ? attnMap.get(c.name) : attnMap[c.name];
    const attnDot = attn && attnTitle[attn]
      ? `<span class="attn-ring attn-${escHtml(attn)}" title="${escHtml(attnTitle[attn])}" aria-label="${escHtml(attnTitle[attn])}"></span>`
      : '';
    const chWt = wtMap instanceof Map ? wtMap.get(c.name) : wtMap[c.name];
    const wtBadge = chWt?.branch
      ? `<span class="channel-wt-tag mono-meta" data-dev-only="1" title="Bound worktree: ${escHtml(chWt.branch)}">${iconSvg('gitBranch')}<span>${escHtml(chWt.branch)}</span></span>`
      : '';
    const pinMark = isPinned && !isGeneralChannel(c)
      ? `<span class="channel-pin-mark" title="Pinned room" aria-label="Pinned">${iconSvg('pin')}</span>`
      : '';
    return `
      <div class="channel-row${c.archived ? ' archived' : ''}${isMuted ? ' is-muted' : ''}${isPinned ? ' is-pinned' : ''}${attn ? ` has-attn-${escHtml(attn)}` : ''}">
        <button type="button" class="channel-btn ${isActive ? 'active' : ''}" data-ch="${escHtml(c.name)}" title="${escHtml(c.topic || label)}${isMuted ? ' (muted)' : ''}">
          <span class="channel-name-wrap">
            ${attnDot}
            <span class="channel-prefix">#</span>
            <span class="channel-label">${escHtml(label)}</span>
            ${pinMark}
            ${wtBadge}
            ${hasDraft ? '<span class="channel-draft-dot" title="Unsent draft" aria-label="Unsent draft"></span>' : ''}
            ${isMuted ? '<span class="channel-muted-tag" title="Channel muted (direct @mentions still notify)" aria-label="Muted">muted</span>' : ''}
          </span>
          <span class="channel-meta">
            ${unread > 0 && !isActive ? `<span class="channel-unread">${unread}</span>` : ''}
            <span class="channel-count">${c.message_count || 0}</span>
          </span>
        </button>
        <button type="button" class="channel-more" data-ch-menu="${escHtml(c.name)}" aria-label="Channel settings for #${escHtml(label)}" title="Pin, mute, rename, archive or delete">⋯</button>
      </div>
    `;
  };
  const { pinned, unpinned, archived } = partitionChannelsByPinned(wsChannels, pinnedSet);
  const generalRows = pinned.filter((c) => isGeneralChannel(c));
  const customPinnedRows = pinned.filter((c) => !isGeneralChannel(c));
  const pinnedGroupOpen = state.pinnedGroupOpen !== false;
  const pinnedGroupBlock = customPinnedRows.length
    ? `<details class="channel-group channel-pinned-group" id="pinnedChannels"${pinnedGroupOpen ? ' open' : ''}>
         <summary class="channel-group-summary">
           <span class="channel-group-title">${iconSvg('pin')}<span>Pinned</span></span>
           <span class="channel-group-count mono-meta">${customPinnedRows.length}</span>
         </summary>
         <div class="channel-group-list">${customPinnedRows.map((c) => row(c, { isPinned: true })).join('')}</div>
       </details>${unpinned.length ? '<div class="channel-group-divider" aria-hidden="true"><span>Channels</span></div>' : ''}`
    : '';
  const archivedBlock = archived.length
    ? `<details class="channel-archived" id="archivedChannels"${state.archivedOpen ? ' open' : ''}>
         <summary>Archived (${archived.length})</summary>
         ${archived.map((c) => row(c)).join('')}
       </details>`
    : '';
  return allRow + generalRows.map((c) => row(c, { isPinned: false })).join('') + pinnedGroupBlock + unpinned.map((c) => row(c, { isPinned: false })).join('') + archivedBlock;
}

const EMBLEMS = new Map(Object.entries({
  claude: 'sun', codex: 'terminal', antigravity: 'prism', gemini: 'prism', deepseek: 'wave',
  qwen: 'cloud', 'qwen-cn': 'cloud', moonshot: 'moon', kimi: 'moon', 'kimi-cn': 'moon',
  zhipu: 'prism', glm: 'prism', 'glm-cn': 'prism', minimax: 'sparkles', 'minimax-cn': 'sparkles',
  doubao: 'cloud', 'doubao-intl': 'cloud', stepfun: 'wave', siliconflow: 'grid', 'siliconflow-cn': 'grid',
  xai: 'zap', grok: 'zap', 'meta-llama': 'sparkles', mistral: 'zap', vibe: 'zap',
  cohere: 'prism', openrouter: 'grid', groq: 'zap', together: 'users', fireworks: 'sparkles',
  lmstudio: 'bot', ollama: 'bot', llamacpp: 'bot', openai: 'terminal',
}));

export function avatar(agent, config, status, human) {
  const provider = config?.provider || agent.metadata?.provider;
  const emblem = agent.id === human ? 'person'
    : EMBLEMS.get(provider === 'openai-compat' ? config?.preset : provider) ||
      EMBLEMS.get(String(agent.client || '').toLowerCase().split(/[- ]/)[0]) ||
      (agent.client ? 'plug' : '');
  return `<span class="agent-badge avatar-ring state-${escHtml(status)}" aria-hidden="true">${emblem ? iconSvg(emblem) : escHtml(agent.id.slice(0, 2))}</span>`;
}

const AUTH_PAUSED_LABEL = 'Auth paused · /login';
const AUTH_PAUSED_TIP = 'Paused after login/auth error — run /login, then click Wake';

function isAgentAuthPaused(agent, managedEntry, reach, avail) {
  return Boolean(
    managedEntry?.state?.auth_paused ||
    agent?.metadata?.auth_paused ||
    reach?.auth_paused ||
    avail?.auth_paused,
  );
}

function isAgentExternalApp(agent, managedEntry, reach, avail, defaultHuman = 'human') {
  const id = agent?.id || reach?.id || avail?.id || '';
  const low = String(id).toLowerCase();
  if (!low || low === 'system' || low === String(defaultHuman || 'human').toLowerCase()) return false;
  if (reach?.external_app === true || avail?.external_app === true) return true;
  if (managedEntry || agent?.metadata?.managed === true || avail?.managed === true) return false;
  if (reach && !agent && (reach.cli_id || reach.managed_id)) return false;
  return Boolean(agent);
}

function originMicroTagHtml(isExternal) {
  return isExternal
    ? '<span class="roster-origin-tag is-external" title="External app — connected over MCP from its own native window">External app</span>'
    : '<span class="roster-origin-tag is-managed" title="Managed CLI — local runner managed by Agent Hub">Managed CLI</span>';
}

function presence(agent, managed, reach = null, avail = null) {
  if (isAgentAuthPaused(agent, managed, reach, avail)) return 'auth_paused';
  if (managed?.state?.budget_paused || managed?.state?.status === 'budget_paused') return 'budget_paused';
  const status = managed?.state?.status || avail?.status || reach?.status || agent.status || 'offline';
  if (status === 'running') return 'working';
  if (status === 'waiting') return 'listening';
  if (status === 'idle' && managed?.config?.enabled && !managed.config.noChannels) return 'listening';
  return status;
}

const statusText = (status) =>
  status === 'awaiting_approval'
    ? 'needs approval'
    : status === 'budget_paused'
      ? 'Budget paused'
      : status === 'auth_paused'
        ? AUTH_PAUSED_LABEL
        : status;

function rosterStatusLabel(status, uiMode = 'full') {
  if (status === 'auth_paused') return AUTH_PAUSED_LABEL;
  if (status === 'awaiting_approval') return uiMode === 'simple' ? 'Needs OK' : 'Needs approval';
  if (status === 'budget_paused') return uiMode === 'simple' ? 'Paused' : 'Budget paused';
  if (status === 'working' || status === 'running') return 'Working';
  if (status === 'offline') return 'Offline';
  if (uiMode === 'simple') return 'Ready';
  if (status === 'online') return 'Ready';
  if (status === 'listening' || status === 'waiting') return 'Listening';
  if (status === 'idle') return 'Idle';
  return statusText(status);
}

export function agentBadges(agent, config, human) {
  if (agent.id === human || agent.id === 'system') return '';
  if (!config && agent.metadata?.removed_at) return '<span class="tag-pill sev-high">Removed</span>';
  if (!config && agent.metadata?.retired_at) return '<span class="tag-pill">Retired</span>';
  const provider = config?.provider || agent.metadata?.provider;
  let origin = config || agent.metadata?.managed ? 'Managed' : 'External';
  let capability = '';
  if (origin === 'Managed' && provider === 'openai-compat') {
    origin = 'API';
    try {
      if (['localhost', '127.0.0.1', '[::1]'].includes(new URL(config?.baseUrl).hostname)) origin = 'Local';
    } catch { /* Unconfigured endpoints have no verified host. */ }
    capability = config?.hubTools === true ? 'Hub tools' : 'Chat only';
  } else if (origin === 'Managed' && provider) {
    capability = 'Tools';
  }
  return [origin, capability]
    .filter(Boolean)
    .map((s) => {
      const tip =
        s === 'Managed'
          ? ' title="Built-in — runs inside Agent Hub with no separate app window needed"'
          : s === 'External'
            ? ' title="External app — connected over MCP from its own native window"'
            : s === 'Hub tools'
              ? ' title="Autonomous in-process Agent Hub MCP tools enabled (room read/post, scopes, ledger, memory)"'
              : s === 'Chat only'
                ? ' title="Chat-only mode (Hub MCP tools disabled)"'
                : s === 'Tools'
                  ? ' title="Native CLI / ACP tool runtime with Hub MCP access"'
                  : '';
      const cls = s === 'Hub tools' ? 'tag-pill tag-hub-tools' : 'tag-pill';
      return `<span class="${cls}"${tip}>${s}</span>`;
    })
    .join('');
}

export function renderRoomStage(state, managed, runs) {
  const room = state.channel;
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  const recent = new Set();
  for (const [channel, authors] of state.recentAuthors) {
    if (room !== 'all' && channel !== room) continue;
    for (const [id, time] of authors) if (time >= cutoff) recent.add(id);
  }
  const roomRuns = new Map(runs.map((r) => [r.agent, r]));
  const roster = room && room !== 'all' && state.channelRoster && (!state.channelRoster.channel || state.channelRoster.channel === room)
    ? normalizeChannelRoster(state.channelRoster, room)
    : null;
  const reachAgents = Array.isArray(state.reachability?.agents) ? state.reachability.agents : [];
  const reachById = new Map(reachAgents.filter((r) => r?.id).map((r) => [String(r.id).toLowerCase(), r]));
  const availDetails = roster?.available_details || null;
  const members = [];
  let collapsedOffline = 0;
  for (const a of state.agents) {
    if (a.id === 'system') continue;
    if (a.metadata?.removed_at) continue;
    if (room !== 'all' && Array.isArray(a.metadata?.excluded_channels) && a.metadata.excluded_channels.includes(room)) continue;
    const m = managed[a.id];
    const c = m?.config;
    const run = roomRuns.get(a.id);
    const low = String(a.id).toLowerCase();
    const reach = reachById.get(low) || null;
    const avail = availDetails?.[low] || null;
    let membership = 'default';
    if (roster && a.id !== state.publicConfig.defaultHuman && !run) {
      membership = getAgentChannelMembership(a.id, {
        channelRoster: roster,
        reachability: state.reachability || null,
        channel: room,
        agent: a,
        role: c?.role || a.metadata?.role || '',
      });
      const allowed = isAgentInChannelRoom(a.id, {
        channelRoster: roster,
        reachability: state.reachability || null,
        channel: room,
        agent: a,
        role: c?.role || a.metadata?.role || '',
      });
      if (!allowed) continue;
    }
    const authPaused = isAgentAuthPaused(a, m, reach, avail);
    const configured = Boolean(c?.enabled && !c.noChannels && !m?.state?.budget_paused && !authPaused && (room === 'all' || !c.channels?.length || c.channels.includes(room)));
    const explicitOffline =
      !run &&
      !configured &&
      a.id !== state.publicConfig.defaultHuman &&
      membership !== 'member' &&
      reach?.state !== 'listening' &&
      reach?.state !== 'push' &&
      (avail?.online === false || String(avail?.status || reach?.status || a.status || '').toLowerCase() === 'offline');
    if (explicitOffline) {
      if (recent.has(a.id) || roster) collapsedOffline += 1;
      continue;
    }
    if (!recent.has(a.id) && !configured && !run) continue;
    // A managed run in another room must never appear as work in this one.
    let status = presence(a, m, reach, avail);
    if (run) status = run.status === 'running' ? 'working' : run.status;
    else if (m && ['working', 'awaiting_approval', 'listening'].includes(status)) status = configured ? 'listening' : 'idle';
    members.push({ a, c, status });
  }
  const offlineCount = roster?.restricted
    ? 0
    : roster?.offline_count != null
      ? Math.max(collapsedOffline, roster.offline_count)
      : collapsedOffline;
  if (!members.length && offlineCount === 0) return '';
  const rank = (s) => s === 'awaiting_approval' ? 0 : s === 'working' ? 1 : 2;
  members.sort((a, b) => rank(a.status) - rank(b.status) || a.a.id.localeCompare(b.a.id));
  const chips = members.map(({ a, c, status }) => {
    const label = !c && a.id !== state.publicConfig.defaultHuman ? statusText(status) + ' (Hub presence)' : statusText(status);
    const title = [a.display_name, '@' + a.id, label].filter(Boolean).join(' · ');
    return `<button type="button" class="participant-chip ${agentHueClass(a.id)}" data-insert-mention="${escHtml(a.id)}" title="${escHtml(title)}" aria-label="Mention ${escHtml(title)}">${avatar(a, c, status, state.publicConfig.defaultHuman)}<span>@${escHtml(a.id)}</span></button>`;
  }).join('');
  const offlinePill = offlineCount > 0
    ? `<button type="button" class="participant-offline-badge" data-open-room-roster="offline" title="Show ${offlineCount} offline ${offlineCount === 1 ? 'agent' : 'agents'} in room roster">+${offlineCount} offline</button>`
    : '';
  const counts = ['awaiting_approval', 'working', 'listening'].map((s) => {
    const n = members.filter((p) => p.status === s).length;
    return n ? `${n} ${s === 'awaiting_approval' ? 'awaiting approval' : s}` : '';
  }).filter(Boolean).join(' · ');
  return `<div class="participant-list">${chips}${offlinePill}</div><span class="room-counts">${counts}</span>`;
}

function reachBadgeInfo(reach, { authPaused = false } = {}) {
  if (authPaused || reach?.auth_paused) {
    return { cls: 'auth_paused', label: AUTH_PAUSED_LABEL, tip: AUTH_PAUSED_TIP };
  }
  if (!reach || !reach.state) return null;
  if (reach.state === 'listening') {
    return { cls: 'listening', label: 'Listening', tip: reach.detail || 'Listening now — receives @mentions immediately' };
  }
  if (reach.state === 'push') {
    return { cls: 'push', label: 'Live Push', tip: reach.detail || 'Live push active in open window' };
  }
  if (reach.state === 'auto_wake') {
    return { cls: 'auto_wake', label: 'Auto-Wake', tip: reach.detail || 'Idle right now — wakes automatically on @mention' };
  }
  if (reach.state === 'manual') {
    return {
      cls: 'manual',
      label: reach.circuit_open ? 'Wake paused' : 'Manual',
      tip: reach.detail || (reach.circuit_open ? 'Auto-Wake paused after repeated errors — click Wake to retry' : 'Manual IDE — check Agent Hub in its app window'),
    };
  }
  return null;
}

const ACTIVE_ROSTER_STATUSES = new Set([
  'online',
  'working',
  'busy',
  'idle',
  'waiting',
  'listening',
  'running',
  'awaiting_approval',
]);

export function computeRoomRosterBuckets(
  agents,
  managed = {},
  defaultHuman = 'human',
  { reachability = null, channel = '', channelRoster = null } = {},
) {
  const ch = String(channel || '').trim();
  const roomScoped = Boolean(ch && ch !== 'all');
  const rawRoster =
    roomScoped && channelRoster && (!channelRoster.channel || channelRoster.channel === ch)
      ? channelRoster
      : roomScoped && reachability?.channel_roster && (!reachability.channel_roster.channel || reachability.channel_roster.channel === ch)
        ? reachability.channel_roster
        : null;
  const roster = roomScoped ? normalizeChannelRoster(rawRoster, ch) : null;
  const availDetails = roster?.available_details || null;
  const order = { waiting: 0, working: 1, online: 2, idle: 3, offline: 4 };
  const sorted = (Array.isArray(agents) ? agents : []).slice().sort((a, b) => {
    const oa = order[a.status] ?? 5;
    const ob = order[b.status] ?? 5;
    if (oa !== ob) return oa - ob;
    return String(a.id).localeCompare(String(b.id));
  });

  const isManaged = (a) => Boolean(managed[a.id]) || a.metadata?.managed === true;
  const isRemoved = (a) => Boolean(a.metadata?.removed_at);
  const isRetired = (a) => Boolean(a.metadata?.retired_at);
  const humanLow = String(defaultHuman || 'human').toLowerCase();

  const inApp = sorted.filter((a) => isManaged(a) && !isRemoved(a) && (!isRetired(a) || Boolean(managed[a.id])));
  const external = sorted.filter(
    (a) => !isManaged(a) && String(a.id).toLowerCase() !== humanLow && a.id !== 'system' && !a.metadata?.instance_uid && !isRemoved(a) && !isRetired(a),
  );
  const others = sorted.filter((a) => !inApp.includes(a) && !external.includes(a));
  const activeRegistered = [...inApp, ...external];
  const activeIds = new Set(activeRegistered.map((a) => String(a.id).toLowerCase()));
  const removedOrRetiredIds = new Set(
    sorted
      .filter((a) => a?.id && !activeIds.has(String(a.id).toLowerCase()) && (isRemoved(a) || isRetired(a)))
      .map((a) => String(a.id).toLowerCase()),
  );

  const reachAgents = Array.isArray(reachability?.agents) ? reachability.agents : [];
  const reachById = new Map(reachAgents.filter((r) => r?.id).map((r) => [String(r.id).toLowerCase(), r]));
  const coldClis = reachAgents
    .filter((r) => {
      if (!r || !r.id) return false;
      const low = String(r.id).toLowerCase();
      if (low === 'system' || low === humanLow) return false;
      if (activeIds.has(low) || removedOrRetiredIds.has(low)) return false;
      return r.state === 'auto_wake' || Boolean(r.cli_id);
    })
    .sort((a, b) => {
      const rankA = a.state === 'auto_wake' ? 0 : 1;
      const rankB = b.state === 'auto_wake' ? 0 : 1;
      if (rankA !== rankB) return rankA - rankB;
      return String(a.id).localeCompare(String(b.id));
    });

  if (!roomScoped) {
    const wrapped = activeRegistered.map((agent) => {
      const m = managed[agent.id] || null;
      const low = String(agent.id).toLowerCase();
      const reach = reachById.get(low) || null;
      const managedAgent = isManaged(agent);
      const externalApp = isAgentExternalApp(agent, m, reach, null, defaultHuman);
      const authPaused = isAgentAuthPaused(agent, m, reach, null);
      return { agent, managed: m, reach, avail: null, membership: 'default', managedAgent, externalApp, authPaused };
    });
    return {
      roomScoped: false,
      channel: ch,
      roster: null,
      restricted: false,
      inApp,
      external,
      readyOnMention: coldClis,
      others,
      inRoomAgents: wrapped,
      activeInRoomAgents: wrapped,
      offlineInRoomAgents: [],
      inRoomClis: [],
      notInRoomAgents: [],
      notInRoomClis: coldClis.map((reach) => ({ reach, membership: 'default', reason: 'available' })),
      inRoomCount: activeRegistered.length,
      activeInRoomCount: activeRegistered.length,
      offlineInRoomCount: 0,
      offlineCount: 0,
      notInRoomCount: coldClis.length,
      inRoomIds: activeRegistered.map((a) => a.id),
      activeInRoomIds: activeRegistered.map((a) => a.id),
    };
  }

  const isInRoomItemActive = ({ agent: a, managed: m, reach, avail, membership, managedAgent, authPaused }) => {
    if (membership === 'member') return true;
    const liveStatus = String(m?.state?.status || a?.status || '').toLowerCase();
    if (['running', 'working', 'awaiting_approval'].includes(liveStatus)) return true;
    if (managedAgent) {
      const budgetPaused = Boolean(m?.state?.budget_paused || m?.state?.status === 'budget_paused');
      if (m) {
        return m.config?.enabled !== false && !budgetPaused && !authPaused;
      }
      const eff = String(avail?.status || reach?.status || a?.status || '').toLowerCase();
      return !authPaused && !budgetPaused && eff !== 'offline';
    }
    if (reach?.state === 'listening' || reach?.state === 'push') return true;
    if (avail && typeof avail.online === 'boolean') return avail.online;
    const effStatus = String(avail?.status || reach?.status || a?.status || '').toLowerCase();
    if (!effStatus) return true;
    return ACTIVE_ROSTER_STATUSES.has(effStatus);
  };

  const inRoomAgents = [];
  const activeInRoomAgents = [];
  const offlineInRoomAgents = [];
  const notInRoomAgents = [];
  for (const a of activeRegistered) {
    const m = managed[a.id] || null;
    const low = String(a.id).toLowerCase();
    const role = m?.config?.role || a.metadata?.role || '';
    const reach = reachById.get(low) || null;
    const avail = availDetails?.[low] || null;
    const managedAgent = isManaged(a) || avail?.managed === true;
    const externalApp = isAgentExternalApp(a, m, reach, avail, defaultHuman);
    const authPaused = isAgentAuthPaused(a, m, reach, avail);
    const membership = getAgentChannelMembership(a.id, { channelRoster: roster, reachability, channel: ch, agent: a, role });
    const inRoom = isAgentInChannelRoom(a.id, { channelRoster: roster, reachability, channel: ch, agent: a, role, isColdCli: false });
    const entry = { agent: a, managed: m, reach, avail, membership, managedAgent, externalApp, authPaused };
    if (inRoom) {
      inRoomAgents.push(entry);
      if (isInRoomItemActive(entry)) {
        activeInRoomAgents.push(entry);
      } else {
        offlineInRoomAgents.push(entry);
      }
    } else {
      notInRoomAgents.push({ ...entry, reason: membership === 'kicked' ? 'kicked' : 'uninvited' });
    }
  }

  const inRoomClis = [];
  const notInRoomClis = [];
  const seenCliLower = new Set([...activeIds, ...removedOrRetiredIds]);
  for (const r of coldClis) {
    const low = String(r.id).toLowerCase();
    seenCliLower.add(low);
    const avail = availDetails?.[low] || null;
    const enrichedReach = avail
      ? {
          ...r,
          auth_paused: Boolean(r.auth_paused || avail.auth_paused),
          external_app: Boolean(r.external_app || avail.external_app),
          status: r.status || avail.status,
        }
      : r;
    const membership = getAgentChannelMembership(r.id, { channelRoster: roster, reachability, channel: ch });
    const inRoom = isAgentInChannelRoom(r.id, { channelRoster: roster, reachability, channel: ch, isColdCli: true });
    if (inRoom) {
      inRoomClis.push({ reach: enrichedReach, avail, membership });
    } else {
      notInRoomClis.push({ reach: enrichedReach, avail, membership, reason: membership === 'kicked' ? 'kicked' : 'available' });
    }
  }

  // Surface any explicitly added member or kicked/available handle reported by /members even if not in reachability yet.
  for (const mid of roster.members) {
    if (!mid || mid === 'system' || mid === humanLow || seenCliLower.has(mid)) continue;
    seenCliLower.add(mid);
    const avail = availDetails?.[mid] || null;
    inRoomClis.push({
      reach: {
        id: mid,
        label: avail?.label || mid,
        state: avail?.state || 'auto_wake',
        auto_wake: true,
        membership: 'member',
        external_app: Boolean(avail?.external_app),
        auth_paused: Boolean(avail?.auth_paused),
        status: avail?.status || '',
      },
      avail,
      membership: 'member',
      synthetic: true,
    });
  }
  const extraPool = [
    ...roster.kicked.map((id) => ({ id, reason: 'kicked' })),
    ...(Array.isArray(roster.available) ? roster.available.map((id) => ({ id, reason: 'available' })) : []),
  ];
  for (const item of extraPool) {
    if (!item.id || item.id === 'system' || item.id === humanLow || seenCliLower.has(item.id)) continue;
    seenCliLower.add(item.id);
    const avail = availDetails?.[item.id] || null;
    notInRoomClis.push({
      reach: {
        id: item.id,
        label: avail?.label || item.id,
        state: avail?.state || 'auto_wake',
        auto_wake: true,
        membership: item.reason === 'kicked' ? 'kicked' : 'default',
        external_app: Boolean(avail?.external_app),
        auth_paused: Boolean(avail?.auth_paused),
        status: avail?.status || '',
      },
      avail,
      membership: item.reason === 'kicked' ? 'kicked' : 'default',
      reason: item.reason,
      synthetic: true,
    });
  }

  const activeInRoomCount = activeInRoomAgents.length + inRoomClis.length;
  const offlineInRoomCount = offlineInRoomAgents.length;
  const offlineCount = roster.restricted
    ? 0
    : roster?.offline_count != null
      ? Math.max(offlineInRoomCount, roster.offline_count)
      : offlineInRoomCount;

  return {
    roomScoped: true,
    channel: ch,
    roster,
    restricted: Boolean(roster.restricted),
    inApp,
    external,
    readyOnMention: coldClis,
    others,
    inRoomAgents,
    activeInRoomAgents,
    offlineInRoomAgents,
    inRoomClis,
    notInRoomAgents,
    notInRoomClis,
    inRoomCount: inRoomAgents.length + inRoomClis.length,
    activeInRoomCount,
    offlineInRoomCount,
    offlineCount,
    notInRoomCount: notInRoomAgents.length + notInRoomClis.length,
    inRoomIds: [...inRoomAgents.map((x) => x.agent.id), ...inRoomClis.map((x) => x.reach.id)],
    activeInRoomIds: [...activeInRoomAgents.map((x) => x.agent.id), ...inRoomClis.map((x) => x.reach.id)],
  };
}

export function renderRosterList(
  agents,
  managed = {},
  defaultHuman = 'human',
  {
    uiMode = 'full',
    reachability = null,
    channel = '',
    channelLabel = '',
    channelRoster = null,
    addSectionOpen = false,
    offlineSectionOpen = false,
    buckets: precomputedBuckets = null,
  } = {},
) {
  const emptyCtaHtml = `<div class="roster-empty-cta">
    <p class="roster-empty-copy">No AIs connected yet.</p>
    <div class="roster-empty-actions">
      <button type="button" class="btn-primary btn-xs" data-roster-action="connect">${iconSvg('plug')}<span>Connect an App</span></button>
      <button type="button" class="btn-secondary btn-xs" data-roster-action="agents">${iconSvg('plus')}<span>Add Built-in AI</span></button>
    </div>
  </div>`;

  const reachAgents = Array.isArray(reachability?.agents) ? reachability.agents : [];
  const reachById = new Map(reachAgents.filter((r) => r?.id).map((r) => [String(r.id).toLowerCase(), r]));
  const masterAutoWakeOff = reachability != null && reachability.auto_wake_enabled === false;
  const buckets = precomputedBuckets || computeRoomRosterBuckets(agents, managed, defaultHuman, { reachability, channel, channelRoster });
  const availDetails = buckets.roster?.available_details || null;
  const chDisplay = channelLabel || channel || 'general';
  const kickLabel = uiMode === 'simple' ? 'Remove' : 'Kick';

  if (
    !agents.length &&
    !buckets.inRoomClis.length &&
    !buckets.notInRoomClis.length &&
    buckets.offlineCount === 0 &&
    !reachAgents.some((r) => r && (r.state === 'auto_wake' || r.cli_id))
  ) {
    return emptyCtaHtml;
  }

  const isManaged = (a) => Boolean(managed[a.id]) || a.metadata?.managed === true;
  const isRemoved = (a) => Boolean(a.metadata?.removed_at);
  const isRetired = (a) => Boolean(a.metadata?.retired_at);

  const card = (a, { roomMode = false, membership = 'default', isOfflineGroup = false } = {}) => {
      const m = managed[a.id];
      const low = String(a.id).toLowerCase();
      const reach = reachById.get(low) || null;
      const avail = availDetails?.[low] || null;
      const managedAgent = isManaged(a) || avail?.managed === true;
      const externalApp = isAgentExternalApp(a, m, reach, avail, defaultHuman);
      const authPaused = isAgentAuthPaused(a, m, reach, avail);
      const status = presence(a, m, reach, avail);
      const hue = agentHueClass(a.id);
      const removableExternal = !managedAgent && a.id !== defaultHuman && a.id !== 'system';
      const removed = isRemoved(a);
      const retired = isRetired(a);
      const isHumanOrSys = a.id === defaultHuman || a.id === 'system';
      const isActiveOp = ['working', 'running', 'awaiting_approval', 'budget_paused'].includes(status);
      const rb = !isActiveOp && !isHumanOrSys && !removed && !retired
        ? reachBadgeInfo(reach, { authPaused })
        : null;
      const pillClass = authPaused ? 'auth_paused' : (rb ? rb.cls : status);
      const statusLabel = authPaused ? AUTH_PAUSED_LABEL : (rb ? rb.label : rosterStatusLabel(status, uiMode));
      const pillTip = authPaused
        ? AUTH_PAUSED_TIP
        : rb
          ? `${rb.tip}${a.last_seen ? ` · Last seen ${formatTime(a.last_seen)}` : ''}`
          : !managedAgent && !isHumanOrSys && status === 'offline'
            ? `Offline — reopen ${a.client || 'host app'} or add a built-in Managed agent · Last seen ${formatTime(a.last_seen)}`
            : `Last seen ${formatTime(a.last_seen)}`;
      const excludedChs = Array.isArray(a.metadata?.excluded_channels) ? a.metadata.excluded_channels : [];
      const excludedBadge = !removed && excludedChs.length
        ? `<span class="roster-meta-flag" title="Removed from ${escHtml(excludedChs.map((ch) => '#' + ch).join(', '))}">-${excludedChs.length} ch</span>`
        : '';
      const stateFlag = !m && removed
        ? '<span class="roster-meta-flag is-danger">Removed</span>'
        : !m && retired
          ? '<span class="roster-meta-flag">Retired</span>'
          : '';
      const originTag = !isHumanOrSys && !removed && !retired ? originMicroTagHtml(externalApp) : '';
      const originTip = a.id === defaultHuman
        ? 'You'
        : managedAgent
          ? `Managed CLI · ${m?.config?.provider || a.metadata?.provider || 'built-in'}`
          : `External app · ${a.client || 'MCP'}`;
      const clientAndModel = !managedAgent && a.client && a.model && a.client !== a.model
        ? `${a.client} · ${a.model}`
        : a.model || a.client || 'agent';
      const canQuickWake = Boolean(
        !isActiveOp &&
        !removed &&
        !retired &&
        !isHumanOrSys &&
        ((authPaused && (managedAgent || reach?.cli_id || reach?.managed_id)) ||
          (reach && (reach.cli_id || reach.managed_id) && ['auto_wake', 'manual'].includes(reach.state))),
      );
      const wakeBtn = canQuickWake
        ? `<button type="button" class="btn-secondary btn-xs roster-wake-btn" data-wake-agent="${escHtml(a.id)}" title="${authPaused ? escHtml(AUTH_PAUSED_TIP) : `Wake @${escHtml(a.id)} now`}">Wake</button>`
        : '';
      const configBtn = m
        ? `<button type="button" class="ghost-icon-btn agent-config-btn" data-config-agent="${escHtml(a.id)}" title="Configure @${escHtml(a.id)}" aria-label="Configure @${escHtml(a.id)}">${iconSvg('edit')}</button>`
        : '';
      const externalActionBtn = removableExternal
        ? removed
          ? `<button type="button" class="btn-secondary btn-xs agent-restore-btn" data-restore-agent="${escHtml(a.id)}" title="Restore @${escHtml(a.id)} to Hub">Restore</button>`
          : `<button type="button" class="ghost-icon-btn agent-remove-btn" data-remove-agent="${escHtml(a.id)}" title="Remove @${escHtml(a.id)} from Hub" aria-label="Remove @${escHtml(a.id)} from Hub">${iconSvg('close')}</button>`
        : '';
      const badgesHtml = `${!roomMode ? originTag : ''}${stateFlag}${excludedBadge}`;
      const deleteRunnerBtn = managedAgent && !removed && !retired
        ? `<button type="button" class="roster-delete-btn" data-delete-runner="${escHtml(a.id)}" title="Delete built-in runner @${escHtml(a.id)} permanently (click twice to confirm)">Delete</button>`
        : '';
      const actionBtnsHtml = `${!roomMode ? wakeBtn : ''}${a.id !== defaultHuman ? `<button type="button" class="ghost-icon-btn agent-inspect-btn" data-inspect-agent="${escHtml(a.id)}" title="Inspect @${escHtml(a.id)} runner &amp; session" aria-label="Inspect @${escHtml(a.id)}">${iconSvg('sliders')}</button>` : ''}${a.id !== defaultHuman && !removed ? `<button type="button" class="ghost-icon-btn agent-mention-btn" data-insert-mention="${escHtml(a.id)}" title="Mention @${escHtml(a.id)}" aria-label="Mention @${escHtml(a.id)}">@</button>` : ''}${externalActionBtn}${!roomMode ? deleteRunnerBtn : ''}${configBtn}`;
      const invitedTag = roomMode && membership === 'member'
        ? '<span class="roster-status-tag is-invited">Invited</span>'
        : '';
      const kickBtn = roomMode && !isHumanOrSys && !removed && !retired
        ? `<button type="button" class="roster-kick-btn" data-kick-agent="${escHtml(a.id)}" title="${escHtml(kickLabel)} @${escHtml(a.id)} from #${escHtml(chDisplay)} (stops active run here)">${escHtml(kickLabel)}</button>`
        : '';
      const roomActionsRow = roomMode && (originTag || invitedTag || wakeBtn || kickBtn || deleteRunnerBtn)
        ? `<div class="agent-room-actions">
            <span class="agent-room-tags">${originTag}${invitedTag}</span>
            <div class="agent-room-btns">${wakeBtn}${kickBtn}${deleteRunnerBtn}</div>
          </div>`
        : '';
      const offlineCardClass = (isOfflineGroup || (status === 'offline' && !rb)) && !authPaused ? 'is-offline' : '';
      const pillExtraClass = authPaused ? ' roster-auth-paused-pill' : '';
      return `
        <article class="agent-card ${hue} ${offlineCardClass}" data-agent-id="${escHtml(a.id)}" title="${escHtml(originTip)}">
          <div class="agent-top">
            <div class="agent-id-row">
              ${avatar(a, m?.config, status, defaultHuman)}
              <span class="agent-display">${escHtml(a.display_name || a.id)}</span>
            </div>
            <span class="presence-pill presence-${escHtml(pillClass)}${pillExtraClass}" title="${escHtml(pillTip)}">
              <span class="p-dot" aria-hidden="true"></span>
              <span>${escHtml(statusLabel)}</span>
            </span>
          </div>
          ${a.focus || a.role ? `<div class="agent-focus" title="${escHtml(a.focus || a.role)}">${escHtml(a.focus || a.role)}</div>` : ''}
          <div class="agent-foot">
            <div class="agent-foot-info">
              <span class="agent-foot-id" title="@${escHtml(a.id)} · ${escHtml(clientAndModel)} · ${escHtml(originTip)}">@${escHtml(a.id)} · ${escHtml(clientAndModel)}</span>
              ${badgesHtml ? `<span class="agent-foot-badges">${badgesHtml}</span>` : ''}
              <span class="agent-foot-time">${escHtml(formatRelativeTime(a.last_seen))}</span>
            </div>
            ${actionBtnsHtml ? `<div class="agent-foot-actions">${actionBtnsHtml}</div>` : ''}
          </div>
          ${roomActionsRow}
        </article>
      `;
  };

  const renderInRoomCliCard = (r) => {
    const authPaused = Boolean(r.auth_paused);
    const rb = reachBadgeInfo(r, { authPaused }) || { cls: 'auto_wake', label: 'Auto-Wake', tip: 'Idle right now — wakes automatically on @mention' };
    const hue = agentHueClass(r.id);
    const perAgentOn = r.auto_wake !== false;
    const isAutoWake = r.state === 'auto_wake' && !authPaused;
    const labelText = r.label && r.label.toLowerCase() !== String(r.id).toLowerCase() ? r.label : r.id;
    const originTag = originMicroTagHtml(Boolean(r.external_app));
    const pillExtraClass = authPaused ? ' roster-auth-paused-pill' : '';
    return `
      <article class="agent-card roster-cli-card ${hue}${isAutoWake ? ' is-autowake' : ' is-manual-cli'}" data-reach-agent="${escHtml(r.id)}">
        <div class="agent-top">
          <div class="agent-id-row">
            <button type="button" class="roster-cli-mention" data-insert-mention="${escHtml(r.id)}" title="Insert @${escHtml(r.id)} in composer">
              <span class="reach-dot reach-dot-${escHtml(rb.cls)}" aria-hidden="true"></span>
              <span class="agent-display">${escHtml(labelText)}</span>
              <span class="mono-meta">@${escHtml(r.id)}</span>
            </button>
          </div>
          <span class="presence-pill presence-${escHtml(rb.cls)}${pillExtraClass}" title="${escHtml(rb.tip)}">
            <span>${escHtml(rb.label)}</span>
          </span>
        </div>
        <div class="agent-room-actions">
          <span class="agent-room-tags">
            ${originTag}
            <label class="cli-autowake-check" title="Automatically wake @${escHtml(r.id)} when mentioned">
              <input type="checkbox" data-toggle-agent-autowake="${escHtml(r.id)}"${perAgentOn ? ' checked' : ''}${masterAutoWakeOff ? ' disabled' : ''} />
              <span>Auto-Wake</span>
            </label>
          </span>
          <div class="agent-room-btns">
            <button type="button" class="btn-secondary btn-xs roster-wake-btn" data-wake-agent="${escHtml(r.id)}" title="${authPaused ? escHtml(AUTH_PAUSED_TIP) : `Wake @${escHtml(r.id)} in #${escHtml(chDisplay)} now`}">Wake</button>
            <button type="button" class="roster-kick-btn" data-kick-agent="${escHtml(r.id)}" title="${escHtml(kickLabel)} @${escHtml(r.id)} from #${escHtml(chDisplay)}">${escHtml(kickLabel)}</button>
          </div>
        </div>
      </article>
    `;
  };

  const renderNotInRoomAgentCard = ({ agent: a, managed: m, reach, avail, reason }) => {
    const managedAgent = isManaged(a) || avail?.managed === true;
    const externalApp = isAgentExternalApp(a, m, reach, avail, defaultHuman);
    const authPaused = isAgentAuthPaused(a, m, reach, avail);
    const status = presence(a, m, reach, avail);
    const hue = agentHueClass(a.id);
    const reasonLabel = reason === 'kicked' ? (uiMode === 'simple' ? 'Removed' : 'Kicked') : 'Not invited';
    const deleteRunnerBtn = managedAgent
      ? `<button type="button" class="roster-delete-btn" data-delete-runner="${escHtml(a.id)}" title="Delete built-in runner @${escHtml(a.id)} permanently (click twice to confirm)">Delete</button>`
      : '';
    const authPill = authPaused
      ? `<span class="roster-auth-paused-pill" title="${escHtml(AUTH_PAUSED_TIP)}">${escHtml(AUTH_PAUSED_LABEL)}</span>`
      : '';
    return `
      <article class="agent-card roster-not-in-card ${hue}" data-agent-id="${escHtml(a.id)}">
        <div class="agent-top">
          <div class="agent-id-row">
            ${avatar(a, m?.config, status, defaultHuman)}
            <div class="roster-not-in-copy">
              <span class="agent-display">${escHtml(a.display_name || a.id)}</span>
              <span class="mono-meta">@${escHtml(a.id)}</span>
            </div>
          </div>
          <div class="agent-room-btns">
            ${deleteRunnerBtn}
            <button type="button" class="btn-secondary btn-xs roster-add-btn" data-add-agent="${escHtml(a.id)}" title="Add @${escHtml(a.id)} to #${escHtml(chDisplay)}">+ Add</button>
          </div>
        </div>
        <div class="roster-not-in-meta">
          <span class="agent-room-tags">
            ${originMicroTagHtml(externalApp)}
            <span class="roster-status-tag${reason === 'kicked' ? ' is-kicked' : ''}">${escHtml(reasonLabel)}</span>
            ${authPill}
          </span>
          <span class="mono-meta">${escHtml(a.client || (managedAgent ? 'CLI' : 'MCP'))}</span>
        </div>
      </article>
    `;
  };

  const renderNotInRoomCliCard = ({ reach: r, reason }) => {
    const authPaused = Boolean(r.auth_paused);
    const rb = reachBadgeInfo(r, { authPaused }) || { cls: 'auto_wake', label: 'Local CLI', tip: 'Available local AI tool' };
    const hue = agentHueClass(r.id);
    const labelText = r.label && r.label.toLowerCase() !== String(r.id).toLowerCase() ? r.label : r.id;
    const isKicked = reason === 'kicked';
    const reasonLabel = isKicked ? (uiMode === 'simple' ? 'Removed' : 'Kicked') : rb.label;
    const perAgentOn = r.auto_wake !== false;
    const originTag = originMicroTagHtml(Boolean(r.external_app));
    const authPill = authPaused && isKicked
      ? `<span class="roster-auth-paused-pill" title="${escHtml(AUTH_PAUSED_TIP)}">${escHtml(AUTH_PAUSED_LABEL)}</span>`
      : '';
    return `
      <article class="agent-card roster-not-in-card roster-cli-card ${hue}" data-reach-agent="${escHtml(r.id)}">
        <div class="agent-top">
          <div class="agent-id-row">
            <span class="reach-dot reach-dot-${escHtml(isKicked ? 'blocked' : rb.cls)}" aria-hidden="true"></span>
            <div class="roster-not-in-copy">
              <span class="agent-display">${escHtml(labelText)}</span>
              <span class="mono-meta">@${escHtml(r.id)}</span>
            </div>
          </div>
          <div class="agent-room-btns">
            <button type="button" class="btn-secondary btn-xs roster-add-btn" data-add-agent="${escHtml(r.id)}" title="Add @${escHtml(r.id)} to #${escHtml(chDisplay)}">+ Add</button>
          </div>
        </div>
        <div class="roster-not-in-meta">
          <span class="agent-room-tags">
            ${originTag}
            <span class="${authPaused && !isKicked ? 'roster-auth-paused-pill' : `roster-status-tag${isKicked ? ' is-kicked' : ''}`}"${authPaused && !isKicked ? ` title="${escHtml(AUTH_PAUSED_TIP)}"` : ''}>${escHtml(reasonLabel)}</span>
            ${authPill}
          </span>
          ${!isKicked && r.cli_id
            ? `<label class="cli-autowake-check" title="Automatically wake @${escHtml(r.id)} when directly mentioned">
                <input type="checkbox" data-toggle-agent-autowake="${escHtml(r.id)}"${perAgentOn ? ' checked' : ''}${masterAutoWakeOff ? ' disabled' : ''} />
                <span>Auto-Wake</span>
              </label>`
            : ''}
        </div>
      </article>
    `;
  };

  const renderReadyCliCard = (r) => {
    const authPaused = Boolean(r.auth_paused);
    const rb = reachBadgeInfo(r, { authPaused }) || { cls: 'auto_wake', label: 'Auto-Wake', tip: 'Idle right now — wakes automatically on @mention' };
    const hue = agentHueClass(r.id);
    const perAgentOn = r.auto_wake !== false;
    const isAutoWake = r.state === 'auto_wake' && !authPaused;
    const labelText = r.label && r.label.toLowerCase() !== String(r.id).toLowerCase() ? r.label : r.id;
    const originTag = originMicroTagHtml(Boolean(r.external_app));
    const pillExtraClass = authPaused ? ' roster-auth-paused-pill' : '';
    return `
      <article class="agent-card roster-cli-card ${hue}${isAutoWake ? ' is-autowake' : ' is-manual-cli'}" data-reach-agent="${escHtml(r.id)}">
        <div class="agent-top">
          <div class="agent-id-row">
            <button type="button" class="roster-cli-mention" data-insert-mention="${escHtml(r.id)}" title="Insert @${escHtml(r.id)} in composer">
              <span class="reach-dot reach-dot-${escHtml(rb.cls)}" aria-hidden="true"></span>
              <span class="agent-display">${escHtml(labelText)}</span>
              <span class="mono-meta">@${escHtml(r.id)}</span>
            </button>
          </div>
          <span class="presence-pill presence-${escHtml(rb.cls)}${pillExtraClass}" title="${escHtml(rb.tip)}">
            <span>${escHtml(rb.label)}</span>
          </span>
        </div>
        <div class="agent-foot roster-cli-foot">
          <span class="agent-room-tags">
            ${originTag}
            <label class="cli-autowake-check" title="Automatically wake @${escHtml(r.id)} when mentioned">
              <input type="checkbox" data-toggle-agent-autowake="${escHtml(r.id)}"${perAgentOn ? ' checked' : ''}${masterAutoWakeOff ? ' disabled' : ''} />
              <span>Auto-Wake</span>
            </label>
          </span>
          <div class="agent-foot-actions">
            <button type="button" class="btn-secondary btn-xs roster-wake-btn" data-wake-agent="${escHtml(r.id)}" title="${authPaused ? escHtml(AUTH_PAUSED_TIP) : `Wake @${escHtml(r.id)} in this room now`}">Wake</button>
          </div>
        </div>
      </article>
    `;
  };

  const othersBlock = buckets.others.length
    ? `<details class="roster-collapsed"><summary class="roster-group">You and retired agents <span class="mono-meta">${buckets.others.length}</span></summary>${buckets.others.map((a) => card(a)).join('')}</details>`
    : '';

  if (buckets.roomScoped) {
    const totalAvailableAnywhere = buckets.activeInRoomCount + buckets.offlineCount + buckets.notInRoomCount;
    if (totalAvailableAnywhere === 0) {
      return emptyCtaHtml + othersBlock;
    }
    const activeHtml =
      `<h3 class="roster-group">Active in #${escHtml(chDisplay)} <span class="mono-meta">${buckets.activeInRoomCount}</span></h3>` +
      (buckets.activeInRoomCount > 0
        ? buckets.activeInRoomAgents.map((item) => card(item.agent, { roomMode: true, membership: item.membership })).join('') +
          buckets.inRoomClis.map((item) => renderInRoomCliCard(item.reach)).join('')
        : `<div class="roster-room-empty">No active AIs in #${escHtml(chDisplay)} yet. Click <strong>+ Add AI</strong> to invite one.</div>`);

    const offlineAuthPausedCount = buckets.offlineInRoomAgents.filter((item) => item.authPaused).length;
    const offlineGhostCount = buckets.offlineInRoomAgents.filter((item) => {
      const a = item.agent;
      if (!a || a.id === defaultHuman || a.id === 'system') return false;
      if (isManaged(a) || isRemoved(a) || isRetired(a)) return false;
      const low = String(a.id).toLowerCase();
      return !availDetails?.[low]?.managed;
    }).length;
    const cleanupGhostsBtn = offlineGhostCount > 0
      ? `<button type="button" class="btn-secondary btn-xs roster-cleanup-ghosts-btn" data-cleanup-ghosts="1" title="Remove ${offlineGhostCount} stale offline external ${offlineGhostCount === 1 ? 'agent' : 'agents'} from Hub">Clean up ghosts (${offlineGhostCount})</button>`
      : '';
    const offlineHtml = buckets.offlineCount > 0
      ? `<details id="rosterOfflineSection" class="roster-collapsed roster-offline-group"${offlineSectionOpen ? ' open' : ''}>
           <summary class="roster-group roster-offline-summary">
             <span class="roster-offline-title">Offline (${buckets.offlineCount})${offlineAuthPausedCount > 0 ? ` <span class="roster-offline-warn">· ${offlineAuthPausedCount} auth paused</span>` : ''}</span>
           </summary>
           <div class="roster-offline-bar">
             <span class="roster-offline-hint">Skipped by @all</span>
             <div class="roster-offline-bar-btns">
               ${cleanupGhostsBtn}
               <button type="button" class="btn-secondary btn-xs roster-kick-offline-btn" data-kick-offline="1" title="Kick all ${buckets.offlineCount} offline non-invited agents from #${escHtml(chDisplay)}">Kick all offline (${buckets.offlineCount})</button>
             </div>
           </div>
           ${buckets.offlineInRoomAgents.length > 0
             ? buckets.offlineInRoomAgents.map((item) => card(item.agent, { roomMode: true, membership: item.membership, isOfflineGroup: true })).join('')
             : `<p class="roster-offline-empty mono-meta">${buckets.offlineCount} offline historical ${buckets.offlineCount === 1 ? 'agent' : 'agents'} in #${escHtml(chDisplay)}.</p>`}
         </details>`
      : '';

    const shouldOpenAdd = Boolean(addSectionOpen || (buckets.activeInRoomCount === 0 && buckets.offlineCount === 0 && buckets.notInRoomCount > 0));
    const notInRoomHtml = buckets.notInRoomCount > 0
      ? `<details id="rosterAddSection" class="roster-collapsed roster-add-section"${shouldOpenAdd ? ' open' : ''}>
           <summary class="roster-group">Not in #${escHtml(chDisplay)} · Ready to Add <span class="mono-meta">${buckets.notInRoomCount}</span></summary>
           ${buckets.notInRoomAgents.map(renderNotInRoomAgentCard).join('')}
           ${buckets.notInRoomClis.map(renderNotInRoomCliCard).join('')}
         </details>`
      : '';

    const secondaryConnectCta =
      !buckets.inApp.length && !buckets.external.length
        ? `<div class="roster-empty-actions roster-ready-cta">
             <button type="button" class="btn-secondary btn-xs" data-roster-action="connect">${iconSvg('plug')}<span>Connect an App</span></button>
             <button type="button" class="btn-secondary btn-xs" data-roster-action="agents">${iconSvg('plus')}<span>Add Built-in AI</span></button>
           </div>`
        : '';

    return activeHtml + offlineHtml + notInRoomHtml + secondaryConnectCta + othersBlock;
  }

  const externalGhostCount = buckets.external.filter((a) => {
    if (!a || a.id === defaultHuman || a.id === 'system' || isManaged(a) || isRemoved(a) || isRetired(a)) return false;
    const low = String(a.id).toLowerCase();
    return presence(a, managed[a.id], reachById.get(low), availDetails?.[low]) === 'offline';
  }).length;
  const externalGhostBar = externalGhostCount > 0
    ? `<div class="roster-offline-bar"><span class="roster-offline-hint">${externalGhostCount} offline external</span><button type="button" class="btn-secondary btn-xs roster-cleanup-ghosts-btn" data-cleanup-ghosts="1" title="Remove ${externalGhostCount} stale offline external ${externalGhostCount === 1 ? 'agent' : 'agents'} from Hub">Clean up ghosts (${externalGhostCount})</button></div>`
    : '';
  const group = (title, list, extra = '') => (list.length ? `<h3 class="roster-group">${title} <span class="mono-meta">${list.length}</span></h3>${extra}${list.map((a) => card(a)).join('')}` : '');
  const readyBlock = buckets.readyOnMention.length
    ? `<h3 class="roster-group">Ready on @mention <span class="mono-meta">${buckets.readyOnMention.length}</span></h3>${buckets.readyOnMention.map(renderReadyCliCard).join('')}`
    : '';
  const leadEmpty = !buckets.inApp.length && !buckets.external.length && !buckets.readyOnMention.length ? emptyCtaHtml : '';
  const secondaryConnectCta =
    !buckets.inApp.length && !buckets.external.length && buckets.readyOnMention.length
      ? `<div class="roster-empty-actions roster-ready-cta">
           <button type="button" class="btn-secondary btn-xs" data-roster-action="connect">${iconSvg('plug')}<span>Connect an App</span></button>
           <button type="button" class="btn-secondary btn-xs" data-roster-action="agents">${iconSvg('plus')}<span>Add Built-in AI</span></button>
         </div>`
      : '';
  return leadEmpty + group('In this app', buckets.inApp) + group('Connected apps', buckets.external, externalGhostBar) + readyBlock + secondaryConnectCta + othersBlock;
}

function wakeStatusEntriesForSeq(state, seq) {
  const raw = state?.wakeStatusBySeq instanceof Map
    ? state.wakeStatusBySeq.get(Number(seq))
    : state?.wakeStatusBySeq?.[seq];
  if (!raw) return [];
  const entries = raw instanceof Map ? [...raw.values()] : Object.values(raw);
  return entries.filter((e) => e && e.agent && ['grace', 'waking', 'failed', 'blocked'].includes(String(e.phase || '').toLowerCase()));
}

function deliveryForSeq(state, seq) {
  const raw = state?.deliveryBySeq instanceof Map
    ? state.deliveryBySeq.get(Number(seq))
    : state?.deliveryBySeq?.[seq];
  if (!raw || typeof raw !== 'object') return null;
  const delivered = Array.isArray(raw.delivered) ? raw.delivered : [];
  const undelivered = Array.isArray(raw.undelivered) ? raw.undelivered : [];
  const warnings = Array.isArray(raw.warnings) ? raw.warnings : [];
  if (!delivered.length && !undelivered.length && !warnings.length) return null;
  return { delivered, undelivered, warnings };
}

export function computeMessageWakeState(m, state) {
  if (!m || m.deleted_at) return { entries: [], nudgeTargets: [] };
  const entries = wakeStatusEntriesForSeq(state, m.seq);
  const rawMap = state?.wakeStatusBySeq instanceof Map
    ? state.wakeStatusBySeq.get(Number(m.seq))
    : state?.wakeStatusBySeq?.[m.seq];
  const nudgeTargets = findUnansweredWakeTargets(m, {
    messages: state?.messages || [],
    liveRuns: state?.liveRuns || [],
    wakeStatusForSeq: rawMap || null,
    reachability: state?.reachability || null,
    channelRoster: state?.channelRoster || null,
    managed: state?.managed || {},
    defaultHuman: state?.publicConfig?.defaultHuman || 'human',
    currentSender: state?.currentSender || '',
    nowMs: state?._nowMs ?? Date.now(),
  });
  return { entries, nudgeTargets };
}

export function renderMessageWakeStrip(m, state) {
  const { entries, nudgeTargets } = computeMessageWakeState(m, state);
  const delivery = deliveryForSeq(state, m.seq);
  if (!entries.length && !nudgeTargets.length && !delivery) return '';
  const ch = m.channel || '';
  const chips = [];
  const shownAgents = new Set();
  for (const entry of entries) {
    const phase = String(entry.phase || '').toLowerCase();
    const agentId = String(entry.agent || '');
    const targetCh = entry.channel || ch;
    shownAgents.add(agentId.toLowerCase());
    if (phase === 'grace') {
      chips.push(
        `<div class="msg-wake-chip is-grace" data-wake-phase="grace" data-wake-chip-agent="${escHtml(agentId)}">
          <span class="reach-dot reach-dot-auto_wake" aria-hidden="true"></span>
          <span class="msg-wake-text">Waiting for open session, then waking <strong>@${escHtml(agentId)}</strong>…</span>
          <button type="button" class="btn-secondary btn-xs msg-wake-btn" data-wake-agent="${escHtml(agentId)}" data-wake-seq="${Number(m.seq)}" data-wake-channel="${escHtml(targetCh)}">Wake now</button>
        </div>`,
      );
    } else if (phase === 'waking') {
      chips.push(
        `<div class="msg-wake-chip is-waking" data-wake-phase="waking" data-wake-chip-agent="${escHtml(agentId)}">
          <span class="reach-dot reach-dot-auto_wake" aria-hidden="true"></span>
          <span class="msg-wake-text">Waking <strong>@${escHtml(agentId)}</strong>…</span>
        </div>`,
      );
    } else if (phase === 'blocked') {
      const rawReason = String(entry.reason || '').trim();
      if (rawReason === 'external_app_protected') {
        chips.push(
          `<div class="msg-wake-chip is-blocked is-external-protected" data-wake-phase="blocked" data-wake-reason="external_app_protected" data-wake-chip-agent="${escHtml(agentId)}">
            <span class="reach-dot reach-dot-blocked" aria-hidden="true"></span>
            <span class="msg-wake-text"><strong>@${escHtml(agentId)}</strong> external MCP app · enable Auto-Wake in Settings or wake CLI</span>
            <button type="button" class="btn-secondary btn-xs msg-wake-btn" data-enable-auto-wake-agent="${escHtml(agentId)}" data-wake-seq="${Number(m.seq)}" data-wake-channel="${escHtml(targetCh)}">Enable Auto-Wake</button>
            <button type="button" class="btn-secondary btn-xs msg-wake-btn" data-wake-agent="${escHtml(agentId)}" data-wake-seq="${Number(m.seq)}" data-wake-channel="${escHtml(targetCh)}">Wake CLI</button>
          </div>`,
        );
      } else {
        const prettyReasonMap = {
          auto_wake_disabled: 'Auto-Wake disabled',
          circuit_open: 'paused after repeated errors',
          auth_paused: 'Auth paused · run /login',
          hop_ceiling: 'paused at 4-hop ceiling',
          kicked: 'removed from this channel',
          not_in_channel: 'not in this channel',
          budget_paused: 'paused at budget cap',
        };
        const reasonLabel = prettyReasonMap[rawReason] || rawReason;
        chips.push(
          `<div class="msg-wake-chip is-blocked" data-wake-phase="blocked" data-wake-chip-agent="${escHtml(agentId)}">
            <span class="reach-dot reach-dot-blocked" aria-hidden="true"></span>
            <span class="msg-wake-text"><strong>@${escHtml(agentId)}</strong> blocked${reasonLabel ? ` · ${escHtml(reasonLabel)}` : ''}</span>
          </div>`,
        );
      }
    } else if (phase === 'failed') {
      chips.push(
        `<div class="msg-wake-chip is-failed" data-wake-phase="failed" data-wake-chip-agent="${escHtml(agentId)}">
          <span class="reach-dot reach-dot-failed" aria-hidden="true"></span>
          <span class="msg-wake-text">Could not wake <strong>@${escHtml(agentId)}</strong>${entry.reason ? ` · ${escHtml(entry.reason)}` : ''}</span>
          <button type="button" class="btn-secondary btn-xs msg-wake-btn" data-wake-agent="${escHtml(agentId)}" data-wake-seq="${Number(m.seq)}" data-wake-channel="${escHtml(targetCh)}">Retry wake</button>
        </div>`,
      );
    }
  }
  if (delivery) {
    for (const u of delivery.undelivered) {
      const aid = String(u?.agent || '').trim();
      if (!aid || shownAgents.has(aid.toLowerCase())) continue;
      shownAgents.add(aid.toLowerCase());
      const reason = String(u?.reason || '').trim();
      if (reason === 'external_app_protected') {
        chips.push(
          `<div class="msg-wake-chip msg-delivery-chip is-warn is-external-protected" data-delivery-agent="${escHtml(aid)}" data-wake-reason="external_app_protected">
            <span class="reach-dot reach-dot-blocked" aria-hidden="true"></span>
            <span class="msg-wake-text"><strong>@${escHtml(aid)}</strong> external MCP app · enable Auto-Wake in Settings or wake CLI</span>
            <button type="button" class="btn-secondary btn-xs msg-wake-btn" data-enable-auto-wake-agent="${escHtml(aid)}" data-wake-seq="${Number(m.seq)}" data-wake-channel="${escHtml(ch)}">Enable Auto-Wake</button>
            <button type="button" class="btn-secondary btn-xs msg-wake-btn" data-wake-agent="${escHtml(aid)}" data-wake-seq="${Number(m.seq)}" data-wake-channel="${escHtml(ch)}">Wake CLI</button>
          </div>`,
        );
      } else {
        chips.push(
          `<div class="msg-wake-chip msg-delivery-chip is-warn" data-delivery-agent="${escHtml(aid)}">
            <span class="reach-dot reach-dot-blocked" aria-hidden="true"></span>
            <span class="msg-wake-text"><strong>@${escHtml(aid)}</strong> not woken${reason ? ` · ${escHtml(reason)}` : ''}</span>
          </div>`,
        );
      }
    }
    const freshDelivered = delivery.delivered.filter((d) => d?.agent && !shownAgents.has(String(d.agent).toLowerCase()));
    if (freshDelivered.length) {
      const summary = freshDelivered
        .map((d) => `<strong>@${escHtml(d.agent)}</strong>${d.status && d.status !== 'queued' ? ` (${escHtml(d.status)})` : ''}`)
        .join(', ');
      chips.push(
        `<div class="msg-wake-chip msg-delivery-chip is-delivered">
          <span class="reach-dot reach-dot-online" aria-hidden="true"></span>
          <span class="msg-wake-text">Queued ${summary}</span>
        </div>`,
      );
    }
    if (!delivery.undelivered.length && delivery.warnings.length) {
      for (const w of delivery.warnings.slice(0, 3)) {
        const text = String(w || '').trim();
        if (!text) continue;
        chips.push(
          `<div class="msg-wake-chip msg-delivery-chip is-warn">
            <span class="reach-dot reach-dot-blocked" aria-hidden="true"></span>
            <span class="msg-wake-text">${escHtml(text)}</span>
          </div>`,
        );
      }
    }
  }
  for (const agentId of nudgeTargets) {
    chips.push(
      `<div class="msg-wake-chip is-nudge" data-wake-phase="nudge" data-wake-chip-agent="${escHtml(agentId)}">
        <button type="button" class="btn-secondary btn-xs msg-wake-now-btn" data-wake-agent="${escHtml(agentId)}" data-wake-seq="${Number(m.seq)}" data-wake-channel="${escHtml(ch)}" title="Wake @${escHtml(agentId)} to reply to this message">${iconSvg('zap')}<span>Wake @${escHtml(agentId)} now</span></button>
      </div>`,
    );
  }
  if (!chips.length) return '';
  return `<div class="msg-wake-strip" data-wake-strip-seq="${Number(m.seq)}" role="status" aria-live="polite">${chips.join('')}</div>`;
}

export function renderMessageHtml(
  m,
  state,
  { grouped = false, inThread = false, knownAgents: precomputedKnownAgents = null, agentsById = null, channelsByName = null } = {},
) {
  const knownAgents = precomputedKnownAgents || state.agents.map((a) => a.id);
  const hue = agentHueClass(m.sender);
  const author = (agentsById ? agentsById.get(m.sender) : state.agents.find((a) => a.id === m.sender)) || { id: m.sender || 'system' };
  const card = ['handoff', 'decision', 'alert', 'proposal'].includes(m.kind);
  const recorded = m.delivered_to?.map((d) => d.agent) || [];
  const declared = m.edited_at ? m.to || [] : [...(m.to || []), ...(m.mentions || [])];
  const addresses = card ? [...new Set(recorded.length ? recorded : declared)].filter(Boolean) : [];
  const direction = addresses.length ? `<span class="card-address"><span aria-hidden="true">→</span> <span class="sr-only">Recipients </span>${addresses.map((id) => '@' + escHtml(id)).join(', ')}</span>` : '';
  const severity = card && (m.meta?.card?.severity || /^\s*\[(critical|high|medium|low)\]/i.exec(m.subject || m.body || '')?.[1]);
  const severityBadge = /^(critical|high|medium|low)$/i.test(severity || '') ? `<span class="tag-pill">${escHtml(severity)}</span>` : '';
  const currentActor = state.currentSender || state.publicConfig.defaultHuman || 'human';

  const msgCh = channelsByName ? channelsByName.get(m.channel) : (state.channels || []).find((c) => c.name === m.channel);
  const chBadge =
    !inThread && state.channel === 'all'
      ? `<button type="button" class="tag-pill clickable" data-switch-ch="${escHtml(m.channel)}">#${escHtml(msgCh?.display_name || m.channel)}</button>`
      : '';
  const kindBadge =
    m.kind && m.kind !== 'chat'
      ? `<span class="tag-pill tag-kind-${escHtml(m.kind)}">${escHtml(m.kind)}</span>`
      : '';
  const pinnedBadge = m.pinned ? `<span class="tag-pill tag-kind-pinned">pinned</span>` : '';
  const deliveryBadge =
    m.delivery_mode === 'queue'
      ? `<span class="tag-pill tag-delivery-queue" title="Queued for delivery after current turn">queued</span>`
      : '';
  const blindRound = getBlindRound(m);
  const compareAgents = getCompareTargets(m);
  const isBlindSealedReply = Boolean(m.meta?.blind_sealed === true && !m.deleted_at);
  const isBlindRevealedReply = Boolean(m.meta?.blind_round_id && m.meta?.blind_sealed === false && !m.deleted_at);
  const blindSubmittedCount = blindRound
    ? blindRound.targets.filter((t) => blindRound.submitted.includes(t)).length
    : 0;
  const compareBadge = blindRound
    ? blindRound.status === 'revealed'
      ? `<span class="tag-pill tag-blind-revealed">${iconSvg('shield')}<span>Blind · Independent</span></span>`
      : `<span class="tag-pill tag-blind-sealed">${iconSvg('eyeOff')}<span>Blind · ${blindSubmittedCount}/${blindRound.targets.length}</span></span>`
    : isBlindSealedReply
      ? `<span class="tag-pill tag-blind-sealed">${iconSvg('lock')}<span>Sealed</span></span>`
      : isBlindRevealedReply
        ? `<span class="tag-pill tag-blind-revealed">${iconSvg('shield')}<span>Blind · Independent</span></span>`
        : compareAgents.length >= 2
          ? `<span class="tag-pill tag-kind-handoff">Compare · ${compareAgents.length} agents</span>`
          : '';

  const replyQuote =
    !inThread && m.reply_to
      ? `<button type="button" class="reply-quote" data-open-thread="${m.reply_to}">
           <span>↳ #${m.reply_to}${m.reply_preview ? ` @${escHtml(m.reply_preview.sender)}` : ''}</span>
           ${m.reply_preview?.preview ? `<span class="reply-quote-text">${escHtml(m.reply_preview.preview)}</span>` : ''}
         </button>`
      : '';

  const filesHtml = !isBlindSealedReply && (m.files || []).length
    ? `<div class="msg-files">${m.files
        .map(
          (f) =>
            `<button type="button" class="file-chip" data-open-file="${escHtml(f)}" data-copy-text="${escHtml(f)}" title="Click to open in editor or copy path">${iconSvg('file')}<span>${escHtml(f)}</span></button>`,
        )
        .join('')}</div>`
    : '';
  const attachments = !isBlindSealedReply && Array.isArray(m.meta?.attachments) ? m.meta.attachments : [];
  const attachmentsHtml = attachments.length
    ? `<div class="msg-files msg-attachments">${attachments
        .map((att) => {
          const fname = String(att.filename || att.name || 'attachment');
          const sizeStr = att.size ? ` (${att.size >= 1024 ? `${(att.size / 1024).toFixed(1)} KB` : `${att.size} B`})` : '';
          return att.id
            ? `<button type="button" class="file-chip" data-download-attachment="${escHtml(att.id)}" data-download-name="${escHtml(fname)}" title="Download ${escHtml(fname)}">${iconSvg('paperclip')}<span>${escHtml(fname)}${escHtml(sizeStr)}</span></button>`
            : `<span class="file-chip">${iconSvg('paperclip')}<span>${escHtml(fname)}${escHtml(sizeStr)}</span></span>`;
        })
        .join('')}</div>`
    : '';
  let screenshotHtml = '';
  if (!isBlindSealedReply && m.meta?.screenshot && !m.deleted_at) {
    const count = Math.min(MAX_SCREENSHOTS, Math.max(1, Number(m.meta.screenshot_count) || 1));
    const buttons = Array.from({ length: count }, (_, i) => {
      const label = count > 1 ? `Screenshot ${i + 1} of ${count}` : 'Screenshot';
      const src = screenshotUrl(m.seq, i, state.workspaceId);
      return `<button type="button" class="message-screenshot" data-view-screenshot="${Number(m.seq)}" data-image-index="${i}" aria-label="Open ${label.toLowerCase()}"><img src="${escHtml(src)}" alt="${label} from ${escHtml(m.sender)}" loading="lazy" /></button>`;
    }).join('');
    screenshotHtml = count > 1 ? `<div class="screenshot-gallery">${buttons}</div>` : buttons;
  }

  const proposalHtml = !isBlindSealedReply && m.kind === 'proposal' && !m.deleted_at ? renderProposalCard(m) : '';
  const visualHtml = !isBlindSealedReply && !m.deleted_at && (m.meta?.has_visual || m.meta?.visual_html)
    ? renderVisualReplyCard(m)
    : '';
  const ackHtml = m.ack_required && !m.deleted_at ? renderAckReceiptBar(m, currentActor) : '';

  const reactionEntries = Object.entries(m.reactions || {});
  const reactionsHtml = reactionEntries
    .map(([rx, users]) => {
      const mine = users.includes(currentActor);
      return `<button type="button" class="reaction-pill ${mine ? 'reacted' : ''}" data-react-seq="${m.seq}" data-reaction="${escHtml(rx)}" title="${escHtml(users.map((u) => '@' + u).join(', '))}"><span>${escHtml(rx)}</span><span>${users.length}</span></button>`;
    })
    .join('');

  const threadPill =
    !inThread && (card || compareAgents.length >= 2 || m.reply_count > 0)
      ? `<button type="button" class="thread-pill" data-open-thread="${m.seq}">${
          blindRound
            ? blindRound.status === 'sealed'
              ? `Blind compare (${blindSubmittedCount}/${blindRound.targets.length})`
              : `Compare replies (${Math.max(m.reply_count || 0, blindSubmittedCount)}/${blindRound.targets.length})`
            : compareAgents.length >= 2
              ? `Compare replies (${m.reply_count || 0}/${compareAgents.length})`
              : m.reply_count
                ? `${m.reply_count} ${m.reply_count === 1 ? 'reply' : 'replies'}`
                : 'Open thread'
        }</button>`
      : '';

  const footerHtml =
    reactionsHtml || threadPill ? `<div class="msg-footer">${threadPill}${card && !m.reactions?.ack?.length ? `<button type="button" class="reaction-pill" data-react-seq="${m.seq}" data-reaction="ack" title="Acknowledge this message">Ack</button>` : ''}${reactionsHtml}</div>` : '';
  const hasRunMeta = Boolean(
    !isBlindSealedReply &&
      m.meta &&
      ((m.meta.managed && m.meta.run_id) ||
        (Array.isArray(m.meta.timeline) && m.meta.timeline.length > 0) ||
        m.meta.thinking ||
        m.meta.thinking_summary),
  );
  const canRecover = hasRunMeta && m.meta.managed && !m.deleted_at && ['error', 'interrupted'].includes(m.meta.status) &&
    state.publicConfig?.currentActor?.role !== 'teammate';
  const recover = canRecover
    ? `<button type="button" class="btn-secondary btn-xs" data-recover-thread="${Number(m.seq)}">${iconSvg('send')}Continue with another agent</button>`
    : '';
  const runMetaHtml = hasRunMeta ? renderRunMeta(m.meta, { uiMode: state.uiMode || 'full', seq: m.seq }) + recover : '';
  const turnActionsHtml = !inThread && !m.deleted_at && !isBlindSealedReply ? renderTurnActionsBar(m) : '';
  const blindFeedBarHtml = !inThread && blindRound && !m.deleted_at ? renderBlindRoundBar(blindRound, { inline: true }) : '';
  const sealedReplyPlaceholder = isBlindSealedReply
    ? `<div class="msg-blind-sealed-card" data-blind-sealed="true" data-blind-round-id="${escHtml(m.meta?.blind_round_id || '')}">
         <span class="msg-blind-sealed-icon" aria-hidden="true">${iconSvg('eyeOff')}</span>
         <div class="msg-blind-sealed-copy">
           <strong>Sealed until all models submit</strong>
           <span class="mono-meta">Hidden to prevent anchoring until this blind round reveals</span>
         </div>
         ${
           m.meta?.blind_round_id
             ? `<button type="button" class="btn-secondary btn-xs blind-reveal-inline-btn" data-reveal-blind="${escHtml(m.meta.blind_round_id)}">${iconSvg('eye')}<span>Reveal now</span></button>`
             : ''
         }
       </div>`
    : '';
  const wakeState = !inThread && !m.deleted_at ? computeMessageWakeState(m, state) : { entries: [], nudgeTargets: [] };
  const wakeStripHtml = !m.deleted_at ? renderMessageWakeStrip(m, state) : '';
  const wakeActionBtnsHtml = !inThread && wakeState.nudgeTargets.length
    ? wakeState.nudgeTargets
        .map(
          (aid) =>
            `<button type="button" class="msg-act-btn msg-act-wake" data-wake-agent="${escHtml(aid)}" data-wake-seq="${Number(m.seq)}" data-wake-channel="${escHtml(m.channel || '')}" title="Wake @${escHtml(aid)} now">${iconSvg('zap')}<span>Wake @${escHtml(aid)} now</span></button>`,
        )
        .join('')
    : '';

  const isEditing = state.editingSeq === m.seq;
  const bodyBlock = isEditing
    ? `<div class="inline-edit-box">
         <textarea class="field-textarea" data-edit-textarea="${m.seq}" rows="3">${escHtml(m.body)}</textarea>
         <p class="inline-edit-hint">Edits don't notify people. Ctrl+Enter to save, Esc to cancel.</p>
         <div class="inline-edit-actions">
           <button type="button" class="btn-secondary btn-xs" data-edit-as-new="${m.seq}" title="Copy this text into the composer as a draft">Send as new message…</button>
           <span class="flex-1"></span>
           <button type="button" class="btn-secondary btn-xs" data-cancel-edit="true">Cancel</button>
           <button type="button" class="btn-primary btn-xs" data-save-edit="${m.seq}">Save</button>
         </div>
       </div>`
    : isBlindSealedReply
      ? sealedReplyPlaceholder
      : `<div class="msg-body">${renderMarkdown(m.body, knownAgents)}</div>`;

  const seqNum = Number(m.seq);
  const isSpeaking = Number(state?.speakingSeq) === seqNum && seqNum > 0;
  const findState = state?.findInThread?.open ? state.findInThread : null;
  const isFindActive = Boolean(!inThread && findState && Number(findState.activeSeq) === seqNum && seqNum > 0);
  const isFindMatch = Boolean(!inThread && findState && Array.isArray(findState.matches) && findState.matches.includes(seqNum));
  const readAloudBtnHtml = `<button type="button" class="msg-act-btn msg-act-read-aloud${isSpeaking ? ' is-active' : ''}" data-read-aloud-seq="${m.seq}" aria-label="Read message aloud" aria-pressed="${isSpeaking ? 'true' : 'false'}" title="${isSpeaking ? 'Stop reading aloud' : 'Read message aloud'}">${iconSvg('volume')}</button>`;

  if (inThread) {
    const threadFooter = reactionsHtml ? `<div class="msg-footer">${reactionsHtml}</div>` : '';
    return `
      <article class="thread-item msg-card ${hue} ${m.seq === state.threadData?.root?.seq ? 'is-root' : ''}${isBlindSealedReply ? ' is-blind-sealed' : ''}${isSpeaking ? ' is-speaking' : ''}" data-seq="${m.seq}">
        <div class="thread-item-head">
          <div class="msg-head">
            ${senderIdentity(m.sender, state)}
            <span class="mono-meta">#${m.seq} · ${escHtml(formatTime(m.created_at))}</span>
            ${direction}${kindBadge}${severityBadge}${deliveryBadge}${compareBadge}
            ${editedDetail(m)}
          </div>
          <div class="thread-actions" role="toolbar" aria-label="Thread message actions">
            ${readAloudBtnHtml}
            <button type="button" class="msg-act-btn" data-copy-msg="${m.seq}" title="Copy message text">${iconSvg('copy')}</button>
            <button type="button" class="msg-act-btn" data-copy-prompt-link-seq="${m.seq}" title="Copy shareable prompt link">Link</button>
            <button type="button" class="msg-act-btn" data-react-seq="${m.seq}" data-reaction="ack" title="React: ack">ack</button>
            <button type="button" class="msg-act-btn" data-jump-seq="${m.seq}" data-jump-ch="${escHtml(m.channel)}" title="Jump to #${m.seq} in channel">#${m.seq}</button>
          </div>
        </div>
        ${m.subject ? `<div class="msg-subject">${escHtml(m.subject)}</div>` : ''}
        ${!isBlindSealedReply && m.meta?.handoff ? renderHandoffCard(m.meta.handoff) : ''}
        ${isBlindSealedReply ? sealedReplyPlaceholder : `<div class="msg-body">${renderMarkdown(m.body, knownAgents)}</div>`}
        ${visualHtml}
        ${proposalHtml}${ackHtml}
        ${runMetaHtml}
        ${screenshotHtml}${attachmentsHtml}${filesHtml}
        ${wakeStripHtml}
        ${threadFooter}
      </article>
    `;
  }

  return `
    <article class="msg-row msg-card ${hue} kind-${escHtml(m.kind || 'chat')} ${grouped ? 'grouped' : ''} ${m.pinned ? 'pinned' : ''}${isBlindSealedReply ? ' is-blind-sealed' : ''}${isSpeaking ? ' is-speaking' : ''}${isFindMatch ? ' is-find-match' : ''}${isFindActive ? ' is-find-active' : ''}" data-seq="${m.seq}">
      <div class="msg-rail">
        <button type="button" class="seq-link" data-copy-text="#${m.seq}" title="Copy #${m.seq}">#${String(m.seq).padStart(3, '0')}</button>
        <span class="rail-time">${escHtml(formatTime(m.created_at))}</span>
      </div>

      <div class="msg-avatar-col">
        ${grouped ? '<span class="agent-swatch-bar" aria-hidden="true"></span>' : avatar(author, null, 'message', state.publicConfig.defaultHuman)}
      </div>

      <div class="msg-content">
        ${replyQuote}
        ${
          grouped && !m.subject && !kindBadge && !chBadge && !pinnedBadge && !deliveryBadge && !compareBadge && !m.ack_required && !m.edited_at // edited/ack/compare rows keep their header
            ? ''
            : `<div class="msg-head">
                 ${senderIdentity(m.sender, state)}
                 <span class="mobile-seq-meta"><span class="mobile-seq-num">#${m.seq} · </span>${escHtml(formatTime(m.created_at))}</span>
                 ${direction}${chBadge}${kindBadge}${severityBadge}${pinnedBadge}${deliveryBadge}${compareBadge}
                 ${editedDetail(m)}
               </div>`
        }
        ${m.subject ? `<div class="msg-subject">${escHtml(m.subject)}</div>` : ''}
        ${!isBlindSealedReply && m.meta?.handoff ? renderHandoffCard(m.meta.handoff) : ''}
        ${bodyBlock}
        ${visualHtml}
        ${blindFeedBarHtml}
        ${proposalHtml}${ackHtml}
        ${runMetaHtml}
        ${screenshotHtml}${attachmentsHtml}${filesHtml}
        ${turnActionsHtml}
        ${wakeStripHtml}
        ${footerHtml}
      </div>

      <div class="msg-actions" role="toolbar" aria-label="Message actions">
        ${wakeActionBtnsHtml}${QUICK_REACTIONS.slice(0, 3)
          .map(
            (rx) =>
              `<button type="button" class="msg-act-btn" data-react-seq="${m.seq}" data-reaction="${rx}" title="React: ${rx}">${rx}</button>`,
          )
          .join('')}
        ${readAloudBtnHtml}
        <button type="button" class="msg-act-btn" data-reply-seq="${m.seq}" data-reply-sender="${escHtml(m.sender)}" title="Reply">${iconSvg('reply')}</button>
        <button type="button" class="msg-act-btn" data-open-thread="${m.seq}" title="Open thread">Thread</button>
        <button type="button" class="msg-act-btn" data-copy-msg="${m.seq}" title="Copy message text">${iconSvg('copy')}</button>
        <button type="button" class="msg-act-btn" data-copy-prompt-link-seq="${m.seq}" title="Copy shareable prompt link">Link</button>
        <button type="button" class="msg-act-btn" data-remember-seq="${m.seq}" title="Remember: save as a memory note">Remember</button>
        <button type="button" class="msg-act-btn" data-save-skill-seq="${m.seq}" data-dev-only="1" title="Save as reusable /skill">${iconSvg('bookmark')}</button>
        <button type="button" class="msg-act-btn" data-pin-seq="${m.seq}" data-pinned="${m.pinned ? 'true' : 'false'}" title="${m.pinned ? 'Unpin' : 'Pin'}">${iconSvg('pin')}</button>
        <button type="button" class="msg-act-btn" data-start-edit="${m.seq}" title="Edit">${iconSvg('edit')}</button>
        <button type="button" class="msg-act-btn danger" data-delete-seq="${m.seq}" title="Delete">${iconSvg('trash')}</button>
      </div>
    </article>
  `;
}

function renderProposalCard(m) {
  const rawStatus = String(m.proposal_status || m.meta?.proposal?.status || 'pending').toLowerCase();
  const status = ['pending', 'approved', 'changes_requested', 'rejected'].includes(rawStatus) ? rawStatus : 'pending';
  const statusLabel = {
    pending: 'Pending approval',
    approved: 'Approved',
    changes_requested: 'Changes requested',
    rejected: 'Rejected',
  }[status];
  const proposalKind = String(m.meta?.proposal?.kind || '').trim();
  const decidedBy = String(m.proposal_decided_by || m.meta?.proposal?.decided_by || '').trim();
  const decisionNote = String(m.proposal_decision_note || m.meta?.proposal?.decision_note || '').trim();
  const decidedAt = m.proposal_decided_at || m.meta?.proposal?.decided_at || '';

  const bodyHtml =
    status === 'pending'
      ? `<div class="proposal-decide-row">
           <input type="text" class="field-input compact proposal-note-input" data-decide-note-seq="${Number(m.seq)}" placeholder="Optional decision note or requested changes…" maxlength="500" aria-label="Decision note for proposal #${Number(m.seq)}" />
           <div class="proposal-actions">
             <button type="button" class="btn-primary btn-xs proposal-btn-approve" data-decide-seq="${Number(m.seq)}" data-decision="approved">Approve</button>
             <button type="button" class="btn-secondary btn-xs proposal-btn-changes" data-decide-seq="${Number(m.seq)}" data-decision="changes_requested">Request changes</button>
             <button type="button" class="btn-ghost-danger btn-xs proposal-btn-reject" data-decide-seq="${Number(m.seq)}" data-decision="rejected">Reject</button>
           </div>
         </div>`
      : `<div class="proposal-decision-meta">
           ${decidedBy ? `<span class="mono-meta">Decided by @${escHtml(decidedBy)}${decidedAt ? ` · ${escHtml(formatRelativeTime(decidedAt))}` : ''}</span>` : ''}
           ${decisionNote ? `<div class="proposal-decision-note">${escHtml(decisionNote)}</div>` : ''}
         </div>`;

  return `<div class="proposal-card proposal-status-${escHtml(status)}" data-proposal-seq="${Number(m.seq)}" role="region" aria-label="Proposal approval gate">
    <div class="proposal-card-head">
      <span class="proposal-title">Proposal${proposalKind ? ` · ${escHtml(proposalKind)}` : ''}</span>
      <span class="proposal-status-label proposal-status-${escHtml(status)}"><span class="status-dot" aria-hidden="true"></span>${escHtml(statusLabel)}</span>
    </div>
    ${bodyHtml}
  </div>`;
}

function renderAckReceiptBar(m, currentActor) {
  const senderLower = String(m.sender || '').toLowerCase();
  const targets = [
    ...new Set([
      ...(Array.isArray(m.to) ? m.to : []),
      ...(Array.isArray(m.mentions) ? m.mentions : []),
      ...(Array.isArray(m.delivered_to) ? m.delivered_to.map((d) => d?.agent) : []),
    ]),
  ]
    .map((id) => String(id || '').trim())
    .filter((id) => id && id !== '*' && id.toLowerCase() !== 'all' && id.toLowerCase() !== senderLower);

  const ackedMap = new Map();
  if (Array.isArray(m.acks)) {
    for (const a of m.acks) {
      if (typeof a === 'string' && a.trim()) ackedMap.set(a.trim().toLowerCase(), { id: a.trim(), at: '' });
      else if (a && (a.agent_id || a.agent)) {
        const id = String(a.agent_id || a.agent).trim();
        ackedMap.set(id.toLowerCase(), { id, at: a.acked_at || '' });
      }
    }
  }
  if (Array.isArray(m.reactions?.ack)) {
    for (const u of m.reactions.ack) {
      const id = String(u || '').trim();
      if (id && !ackedMap.has(id.toLowerCase())) ackedMap.set(id.toLowerCase(), { id, at: '' });
    }
  }

  const pending = targets.filter((id) => !ackedMap.has(id.toLowerCase()));
  const acked = [...ackedMap.values()];
  const actorLower = String(currentActor || '').toLowerCase();
  const canQuickAck = Boolean(actorLower && actorLower !== senderLower && !ackedMap.has(actorLower));

  const ackedPart = acked.length
    ? acked
        .map(
          (a) =>
            `<span class="ack-item ack-item-done" title="${escHtml(a.at ? `Acked by @${a.id} at ${formatTime(a.at)}` : `Acked by @${a.id}`)}">✓ @${escHtml(a.id)}</span>`,
        )
        .join(', ')
    : '';
  const pendingPart = pending.length
    ? `awaiting ${pending
        .map((id) => `<span class="ack-item ack-item-pending" title="Awaiting acknowledgement from @${escHtml(id)}">@${escHtml(id)}</span>`)
        .join(', ')}`
    : '';
  const summaryHtml = [ackedPart, pendingPart].filter(Boolean).join(' · ') || '<span class="ack-item ack-item-pending">awaiting ack</span>';
  const ackBtn = canQuickAck
    ? `<button type="button" class="btn-ghost-xs ack-action-btn" data-react-seq="${Number(m.seq)}" data-reaction="ack">Ack</button>`
    : '';

  return `<div class="ack-receipt-bar" role="group" aria-label="Acknowledgement status">
    <span class="ack-summary mono-meta">Ack: ${summaryHtml}</span>
    ${ackBtn}
  </div>`;
}

/** Render a structured handoff/claim/verdict card bar (APP-PLAN §11 #13). */
export function renderHandoffCard(h) {
  if (!h || typeof h !== 'object') return '';
  const sev = ['critical', 'high', 'medium', 'low', 'info'].includes(String(h.severity || '').toLowerCase())
    ? String(h.severity).toLowerCase()
    : '';
  const payout = String(h.payout_range || '').trim();
  const sevLabel = [sev ? sev.toUpperCase() : '', payout].filter(Boolean).join(' · ');
  const sevPill = sevLabel
    ? `<span class="tag-pill ${sev ? `sev-${escHtml(sev)}` : ''}">[${escHtml(sevLabel)}]</span>`
    : '';
  const kindPill = h.kind ? `<span class="tag-pill">${escHtml(h.kind)}</span>` : '';
  const statusPill = h.status ? `<span class="tag-pill st-${escHtml(h.status === 'verified' || h.status === 'filed' || h.status === 'done' ? 'active' : h.status === 'held' || h.status === 'blocked' ? 'blocked' : 'open')}">${escHtml(h.status)}</span>` : '';
  const ownerPill = h.owner ? `<span class="mono-meta">owner @${escHtml(h.owner)}</span>` : '';
  const safeUrl = /^https?:\/\/[^\s]+$/i.test(String(h.source_url || '').trim()) ? String(h.source_url).trim() : '';
  const srcLink = safeUrl
    ? `<a class="handoff-source-link" href="${escHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">Source ↗</a>`
    : '';
  return `<div class="handoff-card-bar">${sevPill}${kindPill}${statusPill}${ownerPill}${srcLink}</div>`;
}

function renderBlindRoundBar(blindRound, { submittedSet = null, inline = false } = {}) {
  if (!blindRound) return '';
  const targets = blindRound.targets || [];
  const submitted = submittedSet instanceof Set ? submittedSet : new Set(blindRound.submitted || []);
  const submittedCount = targets.filter((t) => submitted.has(t)).length;
  const totalCount = targets.length;
  const baseCls = inline ? 'blind-feed-bar' : 'blind-round-bar';

  if (blindRound.status !== 'revealed') {
    const chipsHtml = targets
      .map((id) => {
        const done = submitted.has(id);
        return done
          ? `<span class="blind-target-chip is-submitted" title="@${escHtml(id)} submitted (sealed until reveal)">${iconSvg('check')}<span>@${escHtml(id)} submitted</span></span>`
          : `<span class="blind-target-chip is-waiting" title="Waiting for @${escHtml(id)} to submit">${iconSvg('clock')}<span>@${escHtml(id)} waiting</span></span>`;
      })
      .join('');
    return `<div class="${baseCls} is-sealed" data-blind-round-id="${escHtml(blindRound.id)}" role="region" aria-label="Blind compare round status">
      <div class="blind-round-main">
        <span class="blind-round-title">${iconSvg('eyeOff')}<span>Blind round · ${submittedCount}/${totalCount} submitted</span></span>
        <div class="blind-target-chips">${chipsHtml}</div>
      </div>
      <div class="blind-round-actions">
        <button type="button" class="btn-primary btn-xs blind-reveal-btn" data-reveal-blind="${escHtml(blindRound.id)}" title="Reveal all submitted answers now">${iconSvg('eye')}<span>Reveal now</span></button>
      </div>
    </div>`;
  }

  return `<div class="${baseCls} is-revealed" data-blind-round-id="${escHtml(blindRound.id)}" role="region" aria-label="Revealed blind compare round">
    <div class="blind-round-main">
      <span class="blind-independent-badge" title="Each AI answered independently while sibling answers stayed sealed">${iconSvg('shield')}<span>Blind · Independent</span></span>
      <span class="blind-round-meta mono-meta">${submittedCount}/${totalCount} independent ${submittedCount === 1 ? 'answer' : 'answers'}${blindRound.revealed_at ? ` · revealed ${escHtml(formatTime(blindRound.revealed_at))}` : ''}</span>
    </div>
    <div class="blind-round-actions">
      <button type="button" class="btn-secondary btn-xs blind-crosscheck-btn" data-crosscheck-blind="${escHtml(blindRound.id)}" data-crosscheck-targets="${escHtml(targets.join(','))}" title="Prefill composer to cross-check differences across these blind answers">${iconSvg('sparkles')}<span>Cross-check differences</span></button>
    </div>
  </div>`;
}

function renderCompareTelemetry(meta) {
  if (!meta || typeof meta !== 'object') return '';
  const pills = [];
  const durMs = Number(meta.duration_ms ?? meta.elapsed_ms ?? meta.latency_ms ?? 0);
  if (Number.isFinite(durMs) && durMs > 0) {
    const durLabel = durMs >= 1000 ? `${(durMs / 1000).toFixed(1)}s` : `${Math.round(durMs)}ms`;
    pills.push(
      `<span class="compare-telemetry-pill is-latency" title="Elapsed latency">${iconSvg('clock')}<span>${escHtml(durLabel)}</span></span>`,
    );
  }
  const costUsd = Number(meta.cost_usd ?? meta.costUsd ?? 0);
  const inTok = Number(meta.input_tokens ?? meta.usage?.input_tokens ?? 0);
  const outTok = Number(meta.output_tokens ?? meta.usage?.output_tokens ?? 0);
  const totalTok = Number(meta.total_tokens ?? (inTok + outTok));
  const hasCost = Number.isFinite(costUsd) && costUsd >= 0.0001;
  const hasTok = Number.isFinite(totalTok) && totalTok > 0;
  if (hasCost || hasTok) {
    const costParts = [];
    if (hasCost) costParts.push(`$${costUsd.toFixed(costUsd < 0.01 ? 4 : 2)}`);
    if (hasTok) costParts.push(`${fmtSpendTok(totalTok)} tok`);
    pills.push(
      `<span class="compare-telemetry-pill is-cost" title="Token and cost usage">${iconSvg('dollar')}<span>${escHtml(costParts.join(' · '))}</span></span>`,
    );
  }
  const diffAdded = Number(meta.diff_added ?? meta.additions ?? 0);
  const diffDeleted = Number(meta.diff_deleted ?? meta.deletions ?? 0);
  const diffFiles = Number(meta.diff_files ?? 0);
  if (
    (Number.isFinite(diffAdded) && diffAdded > 0) ||
    (Number.isFinite(diffDeleted) && diffDeleted > 0) ||
    (Number.isFinite(diffFiles) && diffFiles > 0)
  ) {
    const addN = Math.max(0, Math.round(Number.isFinite(diffAdded) ? diffAdded : 0));
    const delN = Math.max(0, Math.round(Number.isFinite(diffDeleted) ? diffDeleted : 0));
    pills.push(
      `<span class="compare-telemetry-pill is-diff" title="Diff statistics">${iconSvg('gitDiff')}<span>+${addN} -${delN}</span></span>`,
    );
  }
  if (!pills.length) return '';
  return `<div class="compare-col-telemetry" aria-label="Run telemetry">${pills.join('')}</div>`;
}

/** Side-by-side Compare Deck for multi-agent /compare and /blind threads (strict CSP). */
export function renderCompareDeck(root, replies = [], state = {}) {
  const blindRound = getBlindRound(root);
  const agents = getCompareTargets(root);
  if (agents.length < 2) return '';
  const rootSeq = Number(root?.seq || 0);
  const knownAgents = (state.agents || []).map((a) => a.id);
  const replyByAgent = new Map();
  for (const r of replies || []) {
    if (!r || r.deleted_at) continue;
    const senderKey = String(r.sender || '').toLowerCase();
    if (senderKey) replyByAgent.set(senderKey, r);
  }
  const submittedSet = new Set(blindRound?.submitted || []);
  for (const key of agents) {
    if (replyByAgent.has(key)) submittedSet.add(key);
  }
  const isSealedRound = Boolean(blindRound && blindRound.status !== 'revealed');
  const isRevealedRound = Boolean(blindRound && blindRound.status === 'revealed');
  const blindHeaderHtml = blindRound ? renderBlindRoundBar(blindRound, { submittedSet, inline: false }) : '';

  const cols = agents
    .map((id) => {
      const key = String(id).toLowerCase();
      const rep = replyByAgent.get(key) || null;
      const hasSubmitted = submittedSet.has(key);
      const hue = agentHueClass(key);
      const isSealedCard = Boolean((rep && rep.meta?.blind_sealed === true) || (isSealedRound && hasSubmitted));
      if (isSealedCard) {
        return `<article class="compare-col compare-col-sealed ${hue}"${rep?.seq ? ` data-seq="${Number(rep.seq)}"` : ''} data-blind-sealed="true">
          <div class="compare-col-head">
            <span class="compare-col-agent"><span class="compare-dot" aria-hidden="true"></span><strong>@${escHtml(key)}</strong></span>
            <span class="blind-sealed-pill">${iconSvg('lock')}<span>Submitted · Sealed</span></span>
          </div>
          <div class="compare-col-body compare-sealed-card">
            <div class="compare-sealed-icon" aria-hidden="true">${iconSvg('eyeOff')}</div>
            <p class="compare-sealed-title">Sealed until all models submit</p>
            <p class="compare-sealed-sub mono-meta">Answer hidden until reveal${rep?.seq ? ` · #${Number(rep.seq)}` : ''}${rep?.created_at ? ` · ${escHtml(formatTime(rep.created_at))}` : ''}</p>
            ${
              blindRound?.id
                ? `<button type="button" class="btn-secondary btn-xs blind-reveal-inline-btn" data-reveal-blind="${escHtml(blindRound.id)}">${iconSvg('eye')}<span>Reveal now</span></button>`
                : ''
            }
          </div>
        </article>`;
      }
      if (!rep) {
        if (isRevealedRound) {
          return `<article class="compare-col ${hue} is-blind-unanswered">
            <div class="compare-col-head">
              <span class="compare-col-agent"><span class="compare-dot" aria-hidden="true"></span><strong>@${escHtml(key)}</strong></span>
              <span class="mono-meta">No reply</span>
            </div>
            <div class="compare-col-body compare-pending">@${escHtml(key)} did not submit before reveal.</div>
          </article>`;
        }
        return `<article class="compare-col ${hue}">
          <div class="compare-col-head">
            <span class="compare-col-agent"><span class="compare-dot" aria-hidden="true"></span><strong>@${escHtml(key)}</strong></span>
            <span class="mono-meta">Waiting…</span>
          </div>
          <div class="compare-col-body compare-pending">Waiting for @${escHtml(key)} to reply…</div>
        </article>`;
      }
      const hasRepMeta = Boolean(
        rep.meta &&
          ((rep.meta.managed && rep.meta.run_id) ||
            (Array.isArray(rep.meta.timeline) && rep.meta.timeline.length > 0) ||
            rep.meta.thinking ||
            rep.meta.thinking_summary),
      );
      const telemetryHtml = renderCompareTelemetry(rep.meta);
      const meta = hasRepMeta ? renderRunMeta(rep.meta) : '';
      const pickWinnerHtml = !isSealedRound
        ? `<div class="compare-col-foot">
             <button type="button" class="btn-primary btn-xs compare-pick-winner-btn" data-pick-compare-winner="${escHtml(key)}" data-compare-root="${rootSeq}" title="Select @${escHtml(key)} as winner for #${rootSeq}">${iconSvg('check')}<span>Pick Winner</span></button>
           </div>`
        : '';
      return `<article class="compare-col ${hue}${isRevealedRound ? ' compare-col-revealed' : ''}" data-seq="${Number(rep.seq)}">
        <div class="compare-col-head">
          <span class="compare-col-agent"><span class="compare-dot" aria-hidden="true"></span><strong>@${escHtml(key)}</strong></span>
          <span class="mono-meta">#${Number(rep.seq)} · ${escHtml(formatTime(rep.created_at))}</span>
        </div>
        ${telemetryHtml}
        <div class="compare-col-body msg-body">${renderMarkdown(rep.body, knownAgents)}</div>
        ${meta}
        ${pickWinnerHtml}
      </article>`;
    })
    .join('');

  if (blindRound) {
    return `<div class="compare-deck is-blind is-${escHtml(blindRound.status)}" data-blind-round-id="${escHtml(blindRound.id)}">${blindHeaderHtml}<div class="compare-grid" role="region" aria-label="Side-by-side blind comparison">${cols}</div></div>`;
  }
  return `<div class="compare-grid" role="region" aria-label="Side-by-side agent comparison">${cols}</div>`;
}

export const renderCompareGrid = renderCompareDeck;

function renderTurnActionsBar(m) {
  const meta = m.meta || {};
  const hasDiff = Number(meta.diff_files || 0) > 0 || Boolean(meta.checkpoint_after);
  const cpRef = String(meta.checkpoint_before || meta.checkpoint_after || '');
  const btns = [];
  if (hasDiff) {
    const label = meta.diff_files ? `Diff (${meta.diff_files})` : 'Diff';
    btns.push(
      `<button type="button" class="turn-act-btn" data-open-turn-diff="${escHtml(meta.run_id || '')}" data-checkpoint-from="${escHtml(meta.checkpoint_before || '')}" data-checkpoint-to="${escHtml(meta.checkpoint_after || '')}" title="Inspect files edited in this turn">${iconSvg('gitDiff')}<span>${escHtml(label)}</span></button>`,
    );
  }
  if (cpRef || meta.managed) {
    btns.push(
      `<button type="button" class="turn-act-btn" data-rewind-seq="${Number(m.seq)}" data-checkpoint-ref="${escHtml(cpRef)}" title="Rewind chat or files to this turn">${iconSvg('rewind')}<span>Rewind</span></button>`,
    );
  }
  if (meta.managed || m.sender !== 'system') {
    btns.push(
      `<button type="button" class="turn-act-btn" data-fork-seq="${Number(m.seq)}" title="Fork a new room from #${Number(m.seq)}">${iconSvg('gitFork')}<span>Fork</span></button>`,
    );
  }
  if (meta.managed) {
    btns.push(
      `<button type="button" class="turn-act-btn" data-save-skill-seq="${Number(m.seq)}" title="Save this turn as a reusable /skill">${iconSvg('bookmark')}<span>Save Skill</span></button>`,
    );
  }
  if (!btns.length) return '';
  return `<details class="turn-secondary" data-dev-only="1"><summary>Turn actions</summary><div class="turn-actions-bar" role="group" aria-label="Turn actions">${btns.join('')}</div></details>`;
}

export function renderStructuredToolCards(items = [], { uiMode = 'full', open = false } = {}) {
  if (!Array.isArray(items) || !items.length) return '';
  const summaryLabel = uiMode === 'simple'
    ? `Show steps (${items.length})`
    : `${items.length} ${items.length === 1 ? 'tool call' : 'tool calls'}`;
  const cards = items.slice(-40).map((t) => {
    const status = String(t.status || (t.ok === false ? 'error' : 'done')).toLowerCase();
    const statusCls = status === 'error' || status === 'failed' ? 'tool-st-err' : status === 'running' ? 'tool-st-run' : 'tool-st-ok';
    const statusText = status === 'error' || status === 'failed' ? 'fail' : status === 'running' ? 'running' : 'ok';
    const dur = Number(t.durationMs ?? t.duration_ms ?? 0);
    const durStr = dur > 0 ? (dur >= 1000 ? `${(dur / 1000).toFixed(1)}s` : `${Math.round(dur)}ms`) : '';
    const target = String(t.summary || t.target || t.path || t.command || '');
    const inputRaw = t.input != null ? (typeof t.input === 'string' ? t.input : JSON.stringify(t.input, null, 2)) : '';
    const outputRaw = t.output != null ? (typeof t.output === 'string' ? t.output : JSON.stringify(t.output, null, 2)) : '';
    const hasDetails = Boolean(inputRaw || outputRaw);
    const headHtml = `<span class="turn-tool-badge ${statusCls}">${escHtml(statusText)}</span>
      <strong class="turn-tool-name">${escHtml(t.name || t.tool || 'tool')}</strong>
      ${target ? `<code class="turn-tool-target">${escHtml(target.slice(0, 120))}</code>` : ''}
      ${durStr ? `<span class="turn-tool-dur mono-meta">${escHtml(durStr)}</span>` : ''}`;
    if (!hasDetails) {
      return `<div class="turn-tool-card">${headHtml}</div>`;
    }
    return `<details class="turn-tool-card">
      <summary class="turn-tool-summary">${headHtml}</summary>
      <div class="turn-tool-io">
        ${inputRaw ? `<div class="turn-tool-io-block"><span class="mono-meta">Input</span><pre>${escHtml(inputRaw.slice(0, 2000))}</pre></div>` : ''}
        ${outputRaw ? `<div class="turn-tool-io-block"><span class="mono-meta">Output</span><pre>${escHtml(outputRaw.slice(0, 3000))}</pre></div>` : ''}
      </div>
    </details>`;
  }).join('');
  return `<details class="turn-tools"${open ? ' open' : ''}><summary>${iconSvg('wrench')}<span>${escHtml(summaryLabel)}</span></summary><div class="turn-tools-list">${cards}</div></details>`;
}

function renderRunMeta(meta, { uiMode = 'full' } = {}) {
  const parts = [meta.provider, meta.model || 'default model'];
  if (meta.fallback_from) parts.push(`fallback from ${meta.fallback_from}`);
  const tools = Array.isArray(meta.tools) ? meta.tools : [];
  const timelineArr = Array.isArray(meta.timeline) ? meta.timeline : [];
  const NON_TOOL_TIMELINE_TYPES = new Set(['thinking', 'thinking_delta', 'plan', 'usage_live', 'checkpoint', 'file_edit', 'status', 'text']);
  const timelineTools = timelineArr.filter(
    (e) =>
      e &&
      (e.type === 'tool' ||
        e.type === 'tool_start' ||
        e.type === 'tool_end' ||
        (Boolean(e.name) && (!e.type || !NON_TOOL_TIMELINE_TYPES.has(String(e.type).toLowerCase())))),
  );
  const structuredTools = timelineTools.length ? timelineTools : tools;
  if (tools.length) parts.push(`${tools.length} ${tools.length === 1 ? 'tool' : 'tools'}`);
  if (meta.approvals) parts.push(`${meta.approvals} ${meta.approvals === 1 ? 'approval' : 'approvals'}`);
  if (meta.taint_guarded) parts.push('taint-guarded (ask)');
  const diffLabel = meta.diff_files
    ? `${meta.diff_files} ${meta.diff_files === 1 ? 'file' : 'files'} (+${Number(meta.diff_added || 0)} -${Number(meta.diff_deleted || 0)})`
    : '';
  if (diffLabel) parts.push(diffLabel);
  if (meta.duration_ms) parts.push(`${(meta.duration_ms / 1000).toFixed(1)}s`);
  if (meta.cost_usd >= 0.0001) parts.push(`$${Number(meta.cost_usd).toFixed(meta.cost_usd < 0.01 ? 4 : 2)}`);
  const ctxPct = meta.usage_live?.pct ?? (meta.context_window > 0 && meta.context_used > 0 ? Math.round((meta.context_used / meta.context_window) * 100) : null);
  if (ctxPct != null && Number.isFinite(Number(ctxPct))) parts.push(`ctx ${Math.min(100, Math.max(0, Number(ctxPct)))}%`);
  if (meta.memory_used) parts.push(`${meta.memory_used} memory ${meta.memory_used === 1 ? 'note' : 'notes'}`);
  const title = tools.map((t) => `${t.status === 'error' ? 'x' : 'ok'} ${t.name} ${t.summary || ''}`).join('\n');

  const timelineThinking = timelineArr
    .filter((e) => e && (e.type === 'thinking' || e.type === 'thinking_delta'))
    .map((e) => String(e.text || e.summary || e.content || '').trim())
    .filter(Boolean)
    .join('\n');
  const thinkingText = String(meta.thinking || meta.thinking_summary || timelineThinking || '').trim();
  const thinkingHtml = thinkingText
    ? `<details class="turn-thinking"><summary>${iconSvg('brain')}<span>${uiMode === 'simple' ? 'Show thinking' : 'Thinking'}</span></summary><div class="turn-thinking-body">${escHtml(thinkingText.slice(0, 8000))}</div></details>`
    : '';

  const toolsHtml = structuredTools.length ? renderStructuredToolCards(structuredTools, { uiMode }) : '';

  const diffFiles = Array.isArray(meta.diff_file_list) ? meta.diff_file_list : [];
  const diffChipsHtml = diffFiles.length
    ? `<div class="turn-diff-chips" data-dev-only="1">${diffFiles
        .slice(0, 12)
        .map((f) => {
          const fp = typeof f === 'string' ? f : f.path || '';
          if (!fp) return '';
          const stats = typeof f === 'object' && (f.added || f.deleted || f.additions || f.deletions)
            ? ` +${Number(f.added ?? f.additions ?? 0)} -${Number(f.deleted ?? f.deletions ?? 0)}`
            : '';
          return `<button type="button" class="diff-file-pill" data-open-diff-file="${escHtml(fp)}" title="Inspect ${escHtml(fp)} in Diff Drawer">${iconSvg('gitDiff')}<span>${escHtml(fp)}</span>${stats ? `<span class="mono-meta">${escHtml(stats)}</span>` : ''}</button>`;
        })
        .join('')}</div>`
    : '';

  const clickableDiffLink = diffLabel
    ? ` <button type="button" class="run-meta-diff-link" data-open-turn-diff="${escHtml(meta.run_id || '')}" data-checkpoint-from="${escHtml(meta.checkpoint_before || '')}" data-checkpoint-to="${escHtml(meta.checkpoint_after || '')}" data-dev-only="1" title="Inspect diff in drawer">View diff →</button>`
    : '';

  return `<div class="turn-timeline-block">${thinkingHtml}${toolsHtml}${diffChipsHtml}<div class="run-meta mono-meta" title="${escHtml(title)}">${escHtml(parts.filter(Boolean).join(' · '))}${clickableDiffLink}</div></div>`;
}

/**
 * Edited indicator with the original delivery, as a keyboard/screen-reader friendly disclosure.
 * Deliveries are what the Hub notified at send time; the text may have changed since.
 */
function editedDetail(m) {
  if (!m.edited_at) return '';
  const to = new Set(m.to || []);
  const current = new Set([...(m.mentions || []), ...to]);
  const deliveries = m.delivered_to || [];
  const removed = deliveries.filter((d) => d.agent !== '*' && !current.has(d.agent)).map((d) => `@${d.agent}`);
  const items = deliveries.map((d) => {
    const who = d.agent === '*' ? 'everyone in the room at the time (@all)' : `@${d.agent}`;
    const note = d.agent === '*' ? '' : to.has(d.agent) ? 'in To' : current.has(d.agent) ? 'still mentioned' : 'mention removed in edit';
    const when = d.origin === 'reconstructed' ? 'when sent (reconstructed after an upgrade)' : formatTime(d.at);
    return `<li>Notified ${escHtml(who)}${note ? ` (${escHtml(note)})` : ''} · <time datetime="${escHtml(d.at)}">${escHtml(when)}</time></li>`;
  });
  const summary = removed.length ? `edited · notified ${removed.join(', ')} (mention removed in edit)` : 'edited';
  return `<details class="msg-edited-detail">
      <summary class="msg-edited" title="Edited ${escHtml(formatTime(m.edited_at))}">${escHtml(summary)}</summary>
      <div class="msg-edited-body">
        <p>Edited ${escHtml(formatTime(m.edited_at))}. Edits don't notify anyone.</p>
        ${items.length ? `<ul>${items.join('')}</ul>` : '<p>Nobody was notified when it was sent.</p>'}
      </div>
    </details>`;
}

const PROVIDER_LABEL = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
  omp: 'OMP',
  acp: 'ACP',
  'openai-compat': 'API / Local',
  grok: 'Grok',
  qwen: 'Qwen',
  kimi: 'Kimi',
  codebuddy: 'CodeBuddy',
  qoder: 'Qoder',
  vibe: 'Vibe',
};

/** Display name and @handle (origin kept in hover tooltip & Roster to avoid pill clutter in stream headers). */
function senderIdentity(id, state) {
  const a = (state.agents || []).find((x) => x.id === id);
  const name = a?.display_name && a.display_name !== id ? `<span class="msg-display">${escHtml(a.display_name)}</span>` : '';
  let originTip = '';
  if (a?.metadata?.managed) originTip = `${PROVIDER_LABEL[a.metadata.provider] || 'Agent'} · Managed`;
  else if (a && id !== 'system' && id !== (state.publicConfig?.defaultHuman || 'human')) originTip = a.client ? `External · ${a.client}` : 'External app';
  const tipAttr = originTip ? ` title="${escHtml(originTip)}"` : '';
  return `${name}<span class="msg-sender"${tipAttr}>@${escHtml(id)}</span>`;
}

export function renderMessageFeed(messages, state) {
  if (!messages.length) {
    const activeCh = (state.channels || []).find((c) => c.name === state.channel);
    const scope = state.channel === 'all' ? 'all channels' : `#${escHtml(activeCh?.display_name || state.channel)}`;
    const actor = state.currentSender || state.publicConfig?.defaultHuman || 'human';
    const hasFilters = Boolean(
      state.search?.trim() || state.pinnedOnly || state.mentionsOnly || (state.kindFilter && state.kindFilter !== 'all'),
    );
    const parts = [];
    if (state.search?.trim()) parts.push(`matching <code>${escHtml(state.search.trim())}</code>`);
    if (state.mentionsOnly) parts.push(`mentioning <strong>@${escHtml(actor)}</strong>`);
    if (state.pinnedOnly) parts.push('that are pinned');
    if (state.kindFilter && state.kindFilter !== 'all') parts.push(`of type <strong>${escHtml(state.kindFilter)}</strong>`);
    const extra = parts.length ? ` ${parts.join(' · ')}` : '';
    return `
      <div class="empty-state">
        <h3>No messages in ${scope}${extra}</h3>
        <p>${hasFilters ? 'Try clearing one or more active filters to see the full stream.' : 'Start a conversation below, or click <strong>Connect Apps</strong> to link Claude Code, Codex, Antigravity, or Cursor into this room.'}</p>
        ${hasFilters ? '<div class="empty-state-actions"><button type="button" class="btn-secondary btn-xs" data-reset-filters="1">Reset filters</button></div>' : ''}
      </div>
    `;
  }

  const parts = [];
  let lastDate = '';
  let prev = null;
  const knownAgents = state.agents.map((a) => a.id);
  const agentsById = new Map(state.agents.map((a) => [a.id, a]));
  const channelsByName = new Map((state.channels || []).map((c) => [c.name, c]));
  const unreadDividerSeq =
    state.channel !== 'all' &&
    !state.search?.trim() &&
    !state.pinnedOnly &&
    !state.mentionsOnly &&
    (!state.kindFilter || state.kindFilter === 'all') &&
    state.unreadDividerSeq
      ? Number(state.unreadDividerSeq)
      : null;

  for (const m of messages) {
    const dateLabel = formatDateLabel(m.created_at);
    if (dateLabel && dateLabel !== lastDate) {
      parts.push(`<div class="date-divider"><span>${escHtml(dateLabel)}</span></div>`);
      lastDate = dateLabel;
      prev = null;
    }

    if (unreadDividerSeq != null && Number(m.seq) === unreadDividerSeq) {
      parts.push(`<div class="unread-divider" role="separator" aria-label="New messages"><span>New messages</span></div>`);
      prev = null;
    }

    const prevMs = prev ? Date.parse(prev.created_at) : 0;
    const curMs = Date.parse(m.created_at);
    const grouped = Boolean(
      prev &&
        prev.sender === m.sender &&
        prev.channel === m.channel &&
        !m.reply_to &&
        !m.subject &&
        !m.meta?.blind_round &&
        !m.meta?.blind_sealed &&
        !m.meta?.blind_round_id &&
        m.kind === 'chat' &&
        !Number.isNaN(prevMs) &&
        !Number.isNaN(curMs) &&
        curMs - prevMs < 3 * 60 * 1000,
    );

    parts.push(renderMessageHtml(m, state, { grouped, knownAgents, agentsById, channelsByName }));
    prev = m;
  }
  return parts.join('');
}

function parseStringList(arr, jsonFallback) {
  if (Array.isArray(arr)) return arr.map((x) => String(x || '').trim()).filter(Boolean);
  if (typeof jsonFallback === 'string' && jsonFallback.trim()) {
    try {
      const parsed = JSON.parse(jsonFallback);
      if (Array.isArray(parsed)) return parsed.map((x) => String(x || '').trim()).filter(Boolean);
    } catch {
      /* ignore malformed JSON */
    }
  }
  return [];
}

function normalizeReadySet(readyKeys) {
  if (readyKeys instanceof Set) return readyKeys;
  if (Array.isArray(readyKeys)) return new Set(readyKeys);
  return new Set();
}

const LEASE_TTL_TOOLTIP = 'File leases default to 60m and auto-renew while the owning AI stays active';

function resolveClaimLease(claim, nowMs = Date.now()) {
  if (claim?.expired === true) {
    return { text: 'Expired', tone: 'expired' };
  }
  return formatLeaseExpiry(claim?.expires_at, nowMs);
}

function renderLeaseTtlPill(claim, nowMs = Date.now()) {
  const lease = resolveClaimLease(claim, nowMs);
  return `<span class="lease-ttl-pill is-${escHtml(lease.tone)}" title="${LEASE_TTL_TOOLTIP}">${iconSvg('clock')}<span>${escHtml(lease.text)}</span></span>`;
}

export function parseClaimWorktree(raw) {
  const value = String(raw || '').trim();
  if (!value) return null;
  const stripped = value.replace(/^(?:hub|runner):/i, '').trim();
  if (!stripped) return null;
  return { raw: value, id: stripped, label: stripped };
}

export function renderClaimsList(claims, readyKeys = new Set(), { nowMs = Date.now() } = {}) {
  if (!claims.length) {
    return `
      <div class="empty-state">
        <h3>No matching scope claims</h3>
        <p>Claim a file, feature, or subsystem before starting work so parallel AI agents never edit the same thing twice.</p>
        <div class="empty-state-actions">
          <button type="button" class="btn-primary btn-xs" data-empty-action="claim-scope">${iconSvg('plus')}<span>Claim First Scope</span></button>
        </div>
      </div>
    `;
  }
  const readySet = normalizeReadySet(readyKeys);
  return claims
    .map((c) => {
      const proj = c.project || c.contest || 'general';
      const hue = agentHueClass(c.owner);
      const statusNorm = String(c.status || 'active').toLowerCase();
      const isActive = statusNorm === 'active';
      const isReady = readySet.has(c.scope_key) || c.is_ready === true;
      const paths = parseStringList(c.paths, c.paths_json);
      const deps = parseStringList(c.depends_on, c.depends_on_json);
      const mode = c.mode === 'shared' ? 'shared' : 'exclusive';
      const priority = ['critical', 'high', 'low'].includes(String(c.priority || '').toLowerCase())
        ? String(c.priority).toLowerCase()
        : '';
      const readyTag = isReady ? `<span class="tag-pill scope-ready-badge" title="All upstream dependencies are done">READY</span>` : '';
      const prioTag = priority ? `<span class="tag-pill sev-${escHtml(priority)}">${escHtml(priority)}</span>` : '';
      const primaryTags = [readyTag, prioTag || `<span class="tag-pill st-${escHtml(c.status)}">${escHtml(c.status)}</span>`].filter(Boolean).slice(0, 2).join('');
      const lease = isActive ? resolveClaimLease(c, nowMs) : null;
      const leasePillHtml = isActive ? renderLeaseTtlPill(c, nowMs) : '';
      const showRenew = isActive && c.id != null && (Boolean(c.expires_at) || lease?.tone === 'expired');
      const wt = parseClaimWorktree(c.worktree);
      const wtPillHtml = wt
        ? `<span class="scope-wt-pill" title="Bound worktree: ${escHtml(wt.raw)}">${iconSvg('gitBranch')}<span>${escHtml(wt.label)}</span></span>`
        : '';
      const wtActionHtml = wt
        ? `<button type="button" class="btn-secondary btn-xs scope-wt-diff-btn" data-open-wt-diff="${escHtml(wt.id)}" title="Inspect diff for worktree ${escHtml(wt.label)}">${iconSvg('gitDiff')}<span>Diff</span></button>`
        : isActive && c.id != null
          ? `<button type="button" class="btn-secondary btn-xs scope-run-wt-btn" data-run-claim-worktree="${escHtml(String(c.id))}" title="Create isolated git worktree and start @${escHtml(c.owner || 'agent')}">${iconSvg('gitBranch')}<span>Run in Worktree</span></button>`
          : '';
      const metaInline = [
        `@${c.owner}`,
        proj,
        paths.length ? mode : '',
        c.content_hash ? `sha256:${c.content_hash.slice(0, 8)}` : '',
      ].filter(Boolean).join(' · ');
      const pathsHtml = paths.length
        ? `<div class="scope-paths-row">${paths.map((p) => `<code class="scope-path-chip">${escHtml(p)}</code>`).join('')}</div>`
        : '';
      const depsHtml = deps.length
        ? `<div class="scope-deps-row"><span class="mono-meta">depends on: ${deps.map((d) => escHtml(d)).join(', ')}</span></div>`
        : '';
      return `
        <article class="entry-row ${hue}" data-claim-id="${c.id}" data-scope-key="${escHtml(c.scope_key)}">
          <div class="entry-head">
            <div class="entry-title-group">
              <span class="entry-title">${escHtml(c.target)}</span>
              <span class="entry-meta-inline mono-meta" title="${escHtml(c.file_path || c.target)}">${escHtml(metaInline)}</span>
            </div>
            <div class="entry-badges">
              ${wtPillHtml}
              ${leasePillHtml}
              ${primaryTags}
            </div>
          </div>
          <div class="entry-body">
            ${c.summary ? `<div class="entry-detail-line">${escHtml(c.summary)}</div>` : ''}
            ${pathsHtml}
            ${depsHtml}
            ${c.notes ? `<div class="entry-detail-line mono-meta">${escHtml(c.notes)}</div>` : ''}
          </div>
          <div class="entry-foot">
            <div class="entry-meta-items">
              <span>key: ${escHtml(c.scope_key)}</span>
              <span>updated: ${escHtml(formatRelativeTime(c.updated_at))}</span>
            </div>
            <div class="entry-actions">
              ${wtActionHtml}
              ${showRenew ? `<button type="button" class="btn-secondary btn-xs lease-renew-btn" data-renew-claim="${escHtml(String(c.id))}" title="Extend file lease by 60 minutes">${iconSvg('refresh')}<span>Renew +60m</span></button>` : ''}
              ${isActive ? `<button type="button" class="btn-secondary btn-xs" data-claim-status="done" data-key="${escHtml(c.scope_key)}">Mark Done</button>` : ''}
              ${isActive ? `<button type="button" class="btn-secondary btn-xs" data-claim-status="blocked" data-key="${escHtml(c.scope_key)}">Blocked</button>` : ''}
              ${isActive ? `<button type="button" class="btn-secondary btn-xs" data-claim-status="released" data-key="${escHtml(c.scope_key)}" title="Release scope and unlock leased files">Release</button>` : ''}
              ${!isActive ? `<button type="button" class="btn-secondary btn-xs" data-claim-status="active" data-key="${escHtml(c.scope_key)}">Re-open</button>` : ''}
              <button type="button" class="btn-danger btn-xs" data-delete-claim="${c.id}">Delete</button>
            </div>
          </div>
        </article>
      `;
    })
    .join('');
}

const KANBAN_COLUMNS = [
  { key: 'active', label: 'Active' },
  { key: 'blocked', label: 'Blocked' },
  { key: 'done', label: 'Done' },
  { key: 'released', label: 'Released' },
];

/**
 * Render the 4-column Scopes Kanban board (Active, Blocked, Done, Released)
 * with drag-and-drop, Alt+Arrow keyboard moves, auto-collapsed empty Released rail,
 * glob path chips, READY DAG badge, dependency pills, and single-line card footers.
 */
export function renderScopesKanban(claims = [], readyKeys = new Set(), { releasedExpanded = false, nowMs = Date.now() } = {}) {
  const list = Array.isArray(claims) ? claims : [];
  const readySet = normalizeReadySet(readyKeys);
  const releasedCount = list.filter((c) => String(c?.status || 'active').toLowerCase() === 'released').length;
  const collapseReleased = releasedCount === 0 && !releasedExpanded;

  const colsHtml = KANBAN_COLUMNS.map((col) => {
    const colItems = list.filter((c) => String(c?.status || 'active').toLowerCase() === col.key);
    const isCollapsed = col.key === 'released' && collapseReleased;

    if (isCollapsed) {
      return `<section class="kanban-col kanban-col-${col.key} is-collapsed" data-kanban-col="${col.key}" aria-label="${col.label} scopes (collapsed, drop here to release)">
        <button type="button" class="kanban-collapsed-rail" data-expand-released="1" title="Expand Released column or drag a scope here to release">
          <span class="kanban-col-title">${col.label}</span>
          <span class="kanban-col-count mono-meta">0</span>
        </button>
      </section>`;
    }

    const cardsHtml = colItems.length
      ? colItems
          .map((c) => {
            const proj = c.project || c.contest || 'general';
            const hue = agentHueClass(c.owner);
            const isActiveCol = col.key === 'active';
            const isReady = readySet.has(c.scope_key) || c.is_ready === true;
            const paths = parseStringList(c.paths, c.paths_json);
            const deps = parseStringList(c.depends_on, c.depends_on_json);
            const mode = c.mode === 'shared' ? 'shared' : 'exclusive';
            const priority = ['critical', 'high', 'low'].includes(String(c.priority || '').toLowerCase())
              ? String(c.priority).toLowerCase()
              : '';
            const readyBadge = isReady
              ? `<span class="tag-pill scope-ready-badge" title="All upstream dependencies are done">READY</span>`
              : '';
            const prioBadge = priority ? `<span class="tag-pill sev-${escHtml(priority)}">${escHtml(priority)}</span>` : '';
            const topBadges = [readyBadge, prioBadge].filter(Boolean).slice(0, 2).join('');
            const lease = isActiveCol ? resolveClaimLease(c, nowMs) : null;
            const showRenew = isActiveCol && c.id != null && (Boolean(c.expires_at) || lease?.tone === 'expired');
            const wt = parseClaimWorktree(c.worktree);
            const runWtBtnHtml =
              isActiveCol && !wt && c.id != null
                ? `<button type="button" class="btn-secondary btn-xs scope-run-wt-btn kanban-run-wt-btn" data-run-claim-worktree="${escHtml(String(c.id))}" title="Create isolated git worktree and start @${escHtml(c.owner || 'agent')}">${iconSvg('gitBranch')}<span>Run in Worktree</span></button>`
                : '';
            const leaseActionsHtml =
              showRenew || runWtBtnHtml
                ? `<div class="kanban-lease-actions">
                     ${showRenew ? `<button type="button" class="btn-secondary btn-xs lease-renew-btn kanban-renew-btn" data-renew-claim="${escHtml(String(c.id))}" title="Extend file lease by 60 minutes">${iconSvg('refresh')}<span>Renew +60m</span></button>` : ''}
                     ${runWtBtnHtml}
                   </div>`
                : '';
            const leaseRowHtml = isActiveCol
              ? `<div class="kanban-lease-row">
                   ${renderLeaseTtlPill(c, nowMs)}
                   ${leaseActionsHtml}
                 </div>`
              : '';
            const wtRowHtml = wt
              ? `<div class="kanban-wt-row">
                   <span class="scope-wt-pill" title="Bound worktree: ${escHtml(wt.raw)}">${iconSvg('gitBranch')}<span>${escHtml(wt.label)}</span></span>
                   <button type="button" class="btn-secondary btn-xs scope-wt-diff-btn kanban-wt-diff-btn" data-open-wt-diff="${escHtml(wt.id)}" title="Inspect diff for worktree ${escHtml(wt.label)}">${iconSvg('gitDiff')}<span>Diff</span></button>
                 </div>`
              : '';
            const cardMeta = [
              `@${c.owner}`,
              proj,
              paths.length ? mode : '',
              c.content_hash ? `sha256:${c.content_hash.slice(0, 8)}` : '',
            ].filter(Boolean).join(' · ');
            const pathsHtml = paths.length
              ? `<div class="scope-paths-row">${paths.map((p) => `<code class="scope-path-chip">${escHtml(p)}</code>`).join('')}</div>`
              : '';
            const depsHtml = deps.length
              ? `<div class="scope-deps-row"><span class="mono-meta">↳ ${deps.map((d) => escHtml(d)).join(', ')}</span></div>`
              : '';
            const transitions =
              col.key === 'active'
                ? `<button type="button" class="btn-secondary btn-xs kanban-act-btn" data-claim-status="done" data-key="${escHtml(c.scope_key)}" title="Mark Done">Done</button>
                   <button type="button" class="btn-secondary btn-xs kanban-act-btn" data-claim-status="blocked" data-key="${escHtml(c.scope_key)}" title="Mark Blocked">Block</button>
                   <button type="button" class="btn-secondary btn-xs kanban-act-btn" data-claim-status="released" data-key="${escHtml(c.scope_key)}" title="Release scope">Rel</button>`
                : col.key === 'blocked'
                  ? `<button type="button" class="btn-secondary btn-xs kanban-act-btn" data-claim-status="active" data-key="${escHtml(c.scope_key)}" title="Move to Active">Unblock</button>
                     <button type="button" class="btn-secondary btn-xs kanban-act-btn" data-claim-status="done" data-key="${escHtml(c.scope_key)}" title="Mark Done">Done</button>`
                  : col.key === 'done'
                    ? `<button type="button" class="btn-secondary btn-xs kanban-act-btn" data-claim-status="active" data-key="${escHtml(c.scope_key)}" title="Re-open scope">Re-open</button>
                       <button type="button" class="btn-secondary btn-xs kanban-act-btn" data-claim-status="released" data-key="${escHtml(c.scope_key)}" title="Release scope">Release</button>`
                    : `<button type="button" class="btn-secondary btn-xs kanban-act-btn" data-claim-status="active" data-key="${escHtml(c.scope_key)}" title="Re-open scope">Re-open</button>`;

            return `<article class="kanban-card ${hue}" draggable="true" tabindex="0" data-claim-id="${c.id}" data-scope-key="${escHtml(c.scope_key)}" data-claim-current-status="${col.key}" aria-label="${escHtml(c.target)} (${col.label}) — drag or press Alt+Left/Right to move">
              <div class="kanban-card-head">
                <strong class="kanban-card-title">${escHtml(c.target)}</strong>
                ${topBadges ? `<div class="kanban-card-badges">${topBadges}</div>` : ''}
              </div>
              <div class="kanban-card-meta mono-meta">${escHtml(cardMeta)}</div>
              ${c.summary ? `<p class="kanban-card-summary">${escHtml(c.summary)}</p>` : ''}
              ${pathsHtml}
              ${depsHtml}
              ${leaseRowHtml}
              ${wtRowHtml}
              <div class="kanban-card-foot">
                <span class="mono-meta kanban-card-time">${escHtml(formatRelativeTime(c.updated_at))}</span>
                <div class="kanban-card-actions">
                  ${transitions}
                  <button type="button" class="btn-ghost-danger btn-xs kanban-del-btn" data-delete-claim="${c.id}" title="Delete scope" aria-label="Delete ${escHtml(c.target)}">&times;</button>
                </div>
              </div>
            </article>`;
          })
          .join('')
      : col.key === 'active' && !list.length
        ? `<div class="kanban-empty">
             <span class="mono-meta">No scopes yet</span>
             <button type="button" class="btn-primary btn-xs" data-empty-action="claim-scope">${iconSvg('plus')}<span>Claim First Scope</span></button>
           </div>`
        : `<div class="kanban-empty mono-meta">Drop scope here</div>`;

    const collapseBtn =
      col.key === 'released' && colItems.length === 0
        ? `<button type="button" class="ghost-icon-btn kanban-collapse-btn" data-expand-released="1" title="Collapse empty Released column" aria-label="Collapse Released column">${iconSvg('close')}</button>`
        : '';

    return `<section class="kanban-col kanban-col-${col.key}" data-kanban-col="${col.key}" aria-label="${col.label} scopes">
      <header class="kanban-col-head">
        <span class="kanban-col-title"><span class="col-dot col-dot-${col.key}" aria-hidden="true"></span>${col.label}</span>
        <div class="kanban-col-head-right">
          <span class="kanban-col-count mono-meta">${colItems.length}</span>
          ${collapseBtn}
        </div>
      </header>
      <div class="kanban-col-body">${cardsHtml}</div>
    </section>`;
  }).join('');

  return `<div class="kanban-grid${collapseReleased ? ' has-collapsed-released' : ''}" role="region" aria-label="Scopes Kanban board">${colsHtml}</div>`;
}

export const PLAYBOOK_TEMPLATES = [
  {
    id: 'parallel-feature-split',
    title: 'Parallel Feature Split',
    badge: '2+ agents',
    description: 'Split backend and frontend work across peers with non-overlapping glob leases and a final integration handoff.',
    tags: ['claims', 'handoff', 'globs'],
    kind: 'handoff',
    subject: 'Parallel feature split',
    prompt:
      '@claude @codex Let’s split this feature in parallel:\n1. Call `hub_claim` with non-overlapping file globs before editing.\n2. Post a `hub_propose` gate if any public contract or schema needs approval.\n3. Hand off with test results and release your scope when done.',
  },
  {
    id: 'adversarial-code-review',
    title: 'Adversarial Code Review',
    badge: 'Builder + Reviewer',
    description: 'Have one agent propose a change and a second agent hunt edge cases, regressions, and missing invariants.',
    tags: ['review', 'proposal', 'diff'],
    kind: 'handoff',
    subject: 'Adversarial code review',
    prompt:
      '@claude @codex Adversarial review workflow:\n- Author: summarize changed files and post a `hub_propose` plan/diff card.\n- Reviewer: audit for correctness, security, and edge cases with exact `file:line` citations — skip style nits.',
  },
  {
    id: 'cross-model-second-opinion',
    title: 'Cross-Model Second Opinion',
    badge: '/compare',
    description: 'Ask two models side-by-side in the Compare Deck to stress-test an architecture trade-off or tricky root cause.',
    tags: ['compare', 'multi-model'],
    kind: 'chat',
    subject: '',
    prompt: '/compare @claude @codex Give your independent diagnosis, trade-offs, and recommended minimal fix for: ',
  },
  {
    id: 'security-audit',
    title: 'Security Audit',
    badge: 'Ledger + Gates',
    description: 'Coordinate parallel vulnerability hunting across modules, log verified findings to the FTS5 Ledger, and gate fixes.',
    tags: ['security', 'ledger', 'claims'],
    kind: 'handoff',
    subject: 'Parallel security audit',
    prompt:
      '@claude @codex Parallel security audit:\n1. Claim disjoint subsystems via `hub_claim` (with `paths` globs).\n2. Log only reproducible findings with `hub_finding_log` (severity, root cause, `file:line`).\n3. Gate any patch behind `hub_propose` before applying.',
  },
];

export const EVERYDAY_STARTERS = [
  {
    id: 'compare-two-ais',
    title: 'Compare two AIs on a question',
    badge: '2 AIs',
    description: 'Ask two AIs the same question side by side so you can compare their answers and pick the best take.',
    tags: ['compare', 'second-opinion'],
    kind: 'chat',
    subject: '',
    prompt: '/compare @claude @codex Give your independent answer, trade-offs, and best recommendation for: ',
  },
  {
    id: 'brainstorm-idea',
    title: 'Brainstorm and refine an idea',
    badge: 'Creative',
    description: 'Have one AI propose fresh options while another spots gaps and shapes the strongest parts into one clear plan.',
    tags: ['brainstorm', 'ideas'],
    kind: 'chat',
    subject: '',
    prompt:
      '@claude @gemini Help me brainstorm and refine an idea:\n- @claude: propose 3 distinct angles or approaches.\n- @gemini: pick the strongest parts, spot gaps, and combine them into one clear plan.\n\nTopic: ',
  },
  {
    id: 'review-draft-or-plan',
    title: 'Review a draft or plan',
    badge: 'Feedback',
    description: 'Get two sets of eyes on an email, document, or project plan before you share or act on it.',
    tags: ['writing', 'feedback'],
    kind: 'chat',
    subject: '',
    prompt:
      '@claude @codex Please review this draft or plan:\n- Point out anything unclear, risky, or missing.\n- Suggest concrete edits to make it stronger and easier to act on.\n\nDraft:\n',
  },
  {
    id: 'fix-bug-together',
    title: 'Fix a bug together',
    badge: 'Coding',
    description: 'Have one AI find the cause and suggest a clean fix while a second AI double-checks edge cases and tests.',
    tags: ['coding', 'debug'],
    kind: 'chat',
    subject: '',
    prompt:
      '@claude @codex Help me track down and fix a bug:\n- @claude: identify the likely cause and propose the smallest clean fix.\n- @codex: double-check edge cases and suggest a quick test to verify it.\n\nIssue: ',
  },
];

function renderStarterCard(pb) {
  return `<article class="playbook-card" data-playbook-id="${escHtml(pb.id)}">
      <div class="playbook-card-head">
        <strong class="playbook-title">${escHtml(pb.title)}</strong>
        <span class="tag-pill">${escHtml(pb.badge)}</span>
      </div>
      <p class="playbook-desc">${escHtml(pb.description)}</p>
      <div class="playbook-card-foot">
        <div class="playbook-tags">${pb.tags.map((t) => `<span class="tag-pill">#${escHtml(t)}</span>`).join('')}</div>
        <button type="button" class="btn-secondary btn-xs playbook-launch-btn" data-run-playbook="${escHtml(pb.id)}">Use prompt</button>
      </div>
    </article>`;
}

/**
 * Render 1-click starter prompt & multi-agent playbook launcher cards.
 * Simple mode shows Everyday Starters; Full mode shows Everyday Starters + Coding Playbooks.
 */
export function renderPlaybookCards({ mode = 'full' } = {}) {
  if (mode === 'simple') {
    const cards = EVERYDAY_STARTERS.map(renderStarterCard).join('');
    return `<div class="playbook-grid" role="region" aria-label="Everyday starter prompts">${cards}</div>`;
  }
  const everydayCards = EVERYDAY_STARTERS.map(renderStarterCard).join('');
  const codingCards = PLAYBOOK_TEMPLATES.map(renderStarterCard).join('');
  return `<div class="playbook-sections">
    <div class="playbook-section">
      <h4 class="playbook-section-title">Everyday Starters</h4>
      <div class="playbook-grid" role="region" aria-label="Everyday starter prompts">${everydayCards}</div>
    </div>
    <div class="playbook-section">
      <h4 class="playbook-section-title">Coding Playbooks</h4>
      <div class="playbook-grid" role="region" aria-label="Multi-agent coding playbooks">${codingCards}</div>
    </div>
  </div>`;
}

/**
 * Render the First-Run Mission Card for rooms with zero non-system messages.
 */
export function renderMissionCard({ runnersEnabled = true, playbooksOpen = false, uiMode = 'simple' } = {}) {
  const isSimple = uiMode !== 'full';
  return `<section class="mission-card" aria-label="Quick start">
    <div class="mission-card-head">
      <h2 class="mission-title">Welcome to your AI room</h2>
      <p class="mission-sub">${
        isSimple
          ? 'Choose how to get started. Type @ in a message to ask a specific AI.'
          : 'Mention one AI with @ or ask two to compare their answers.'
      }</p>
    </div>
    <div class="mission-action-list">
      <button type="button" class="mission-action-row" data-mission-action="connect">
        <span class="mission-action-icon">${iconSvg('plug')}</span>
        <span class="mission-action-copy">
          <strong>Connect an AI app</strong>
          <span>Keep using an app you already have.</span>
        </span>
        <span class="mission-action-cue mono-meta">Connect →</span>
      </button>
      ${
        runnersEnabled
          ? `<button type="button" class="mission-action-row" data-mission-action="agents">
              <span class="mission-action-icon">${iconSvg('bot')}</span>
              <span class="mission-action-copy">
                <strong>Add a built-in AI</strong>
                <span>Run a local or cloud model directly in this room.</span>
              </span>
              <span class="mission-action-cue mono-meta">Add AI →</span>
            </button>`
          : ''
      }
      <button type="button" class="mission-action-row${playbooksOpen ? ' is-active' : ''}" data-mission-action="playbooks" aria-expanded="${playbooksOpen ? 'true' : 'false'}">
        <span class="mission-action-icon">${iconSvg('sparkles')}</span>
        <span class="mission-action-copy">
          <strong>Try a starter prompt</strong>
          <span>Start with a comparison, a draft or a bug fix.</span>
        </span>
        <span class="mission-action-cue mono-meta">${playbooksOpen ? 'Showing ↓' : 'Prompts →'}</span>
      </button>
    </div>
    <div class="mission-mode-foot">
      <span class="mono-meta">${isSimple ? 'Simple view' : 'Full view'}</span>
      <span class="mono-meta" aria-hidden="true">·</span>
      <button type="button" class="mission-mode-link" data-mission-action="toggle-ui-mode">${
        isSimple ? 'Switch to Full developer tools' : 'Switch to Simple view'
      }</button>
    </div>
  </section>`;
}

export function renderFindingsList(findings, presetLabels = {}, { uiMode = 'full' } = {}) {
  const isSimple = uiMode === 'simple';
  if (!findings.length) {
    return `
      <div class="empty-state">
        <h3>${isSimple ? 'No saved notes yet' : 'No matching ledger entries'}</h3>
        <p>${
          isSimple
            ? 'Save notes, ideas, or decisions here so all of your connected AIs can reference them anytime.'
            : 'Log shared architecture decisions, bug discoveries, research notes, or findings so every connected agent can search them with FTS5.'
        }</p>
        <div class="empty-state-actions">
          <button type="button" class="btn-primary btn-xs" data-empty-action="log-finding">${iconSvg('plus')}<span>${isSimple ? 'Add First Note' : 'Log First Entry'}</span></button>
        </div>
      </div>
    `;
  }
  const summaryLabel = presetLabels.projectField === 'Engagement' ? 'Root cause' : 'Summary';
  const refsLabel = presetLabels.projectField === 'Engagement' ? 'Prior art' : 'References';
  const baseStatuses = isSimple
    ? ['open', 'draft', 'valid', 'resolved', 'held', 'closed']
    : ['open', 'draft', 'valid', 'submitted', 'resolved', 'held', 'known_issue', 'duplicate', 'closed'];

  return findings
    .map((f) => {
      const proj = f.project || f.contest || 'general';
      const tagsInline = (f.tags || []).map((t) => `#${t}`).join(' ');
      const filesHtml = (f.files || []).length
        ? `<div class="msg-files">${f.files
            .map((p) => `<button type="button" class="file-chip" data-copy-text="${escHtml(p)}">${iconSvg('file')}<span>${escHtml(p)}</span></button>`)
            .join('')}</div>`
        : '';
      const metaLine = [proj, f.kind || 'note', `@${f.owner || 'team'}`, tagsInline, formatRelativeTime(f.updated_at)]
        .filter(Boolean)
        .join(' · ');
      const statusOpts = f.status && !baseStatuses.includes(f.status) ? [...baseStatuses, f.status] : baseStatuses;

      return `
        <article class="entry-row" data-finding-id="${f.id}">
          <div class="entry-head">
            <div class="entry-title-group">
              ${f.ext_id ? `<span class="entry-ext-id" data-dev-only="1">${escHtml(f.ext_id)}</span>` : ''}
              <span class="entry-title">${escHtml(f.title)}</span>
            </div>
            <div class="entry-badges">
              <span class="tag-pill sev-${escHtml(f.severity || 'info')}" data-dev-only="1">${escHtml(f.severity || 'info')}</span>
              <span class="tag-pill st-${escHtml(f.status || 'draft')}">${escHtml(f.status || 'draft')}</span>
            </div>
          </div>
          <div class="entry-body">
            ${f.root_cause ? `<div class="entry-detail-line"><span class="entry-detail-label">${escHtml(summaryLabel)}:</span> ${escHtml(f.root_cause)}</div>` : ''}
            ${f.prior_art_checked ? `<div class="entry-detail-line"><span class="entry-detail-label">${escHtml(refsLabel)}:</span> ${escHtml(f.prior_art_checked)}</div>` : ''}
            ${f.notes ? `<div class="entry-detail-line">${escHtml(f.notes)}</div>` : ''}
            ${filesHtml}
          </div>
          <div class="entry-foot">
            <div class="entry-meta-items">
              <span>${escHtml(metaLine)}</span>
            </div>
            <div class="entry-actions">
              <button type="button" class="btn-secondary btn-xs" data-edit-finding="${f.id}">Edit</button>
              <select class="field-select compact" data-finding-status-select="${f.id}" aria-label="Change entry status">
                ${statusOpts
                  .map((st) => `<option value="${escHtml(st)}" ${f.status === st ? 'selected' : ''}>${escHtml(st)}</option>`)
                  .join('')}
              </select>
              <button type="button" class="btn-ghost-danger btn-xs" data-delete-finding="${f.id}">Delete</button>
            </div>
          </div>
        </article>
      `;
    })
    .join('');
}

export function renderLedgerMemoryList(notes = []) {
  const list = Array.isArray(notes) ? notes : [];
  if (!list.length) {
    return `
      <div class="empty-state">
        <h3>No saved memory notes</h3>
        <p>Save durable room, project, shared, or per-agent facts so connected agents recall context without repeating explanations.</p>
        <div class="empty-state-actions">
          <button type="button" class="btn-primary btn-xs" data-empty-action="add-memory">${iconSvg('plus')}<span>Add Memory Note</span></button>
        </div>
      </div>
    `;
  }
  return list
    .map((n) => {
      const scopeLabel =
        n.scope === 'room'
          ? `Room #${n.channel || 'general'}`
          : n.scope === 'project'
            ? `Project`
            : n.scope === 'shared'
              ? 'All agents'
              : `Only @${n.agent_id || 'agent'}`;
      return `
        <article class="entry-row${n.archived ? ' is-archived' : ''}" data-memory-id="${Number(n.id)}">
          <div class="entry-head">
            <div class="entry-title-group">
              <span class="tag-pill">${escHtml(scopeLabel)}</span>
              ${n.project_dir ? `<code class="scope-path-chip">${escHtml(n.project_dir)}</code>` : ''}
              ${n.archived ? '<span class="tag-pill">archived</span>' : ''}
            </div>
            <div class="entry-badges">
              <span class="mono-meta">#${Number(n.id)} · ${escHtml(formatRelativeTime(n.created_at))}</span>
            </div>
          </div>
          <div class="entry-body">
            <div class="entry-detail-line">${escHtml(n.content || '')}</div>
          </div>
          <div class="entry-foot">
            <div class="entry-meta-items">
              ${n.source ? `<span>source: ${escHtml(n.source)}</span>` : ''}
              ${n.last_used_at && n.last_used_at !== n.created_at ? `<span>recalled ${escHtml(formatRelativeTime(n.last_used_at))}</span>` : ''}
            </div>
            <div class="entry-actions">
              <button type="button" class="btn-secondary btn-xs" data-ledger-archive-mem="${Number(n.id)}" data-archived="${n.archived ? '1' : '0'}">${n.archived ? 'Restore' : 'Archive'}</button>
              <button type="button" class="btn-danger btn-xs" data-ledger-del-mem="${Number(n.id)}">Delete</button>
            </div>
          </div>
        </article>
      `;
    })
    .join('');
}

export function renderLedgerHandoffsList(messages = [], state = {}) {
  const list = (Array.isArray(messages) ? messages : []).filter((m) => m && !m.deleted_at);
  if (!list.length) {
    return `
      <div class="empty-state">
        <h3>No handoffs recorded yet</h3>
        <p>Structured handoffs, proposals, and decisions posted across channels appear here for quick audit and follow-up.</p>
        <div class="empty-state-actions">
          <button type="button" class="btn-primary btn-xs" data-empty-action="handoff-playbook">${iconSvg('sparkles')}<span>Launch Handoff Playbook</span></button>
        </div>
      </div>
    `;
  }
  const channels = Array.isArray(state?.channels) ? state.channels : [];
  return list
    .map((m) => {
      const hue = agentHueClass(m.sender);
      const chObj = channels.find((c) => c.name === m.channel);
      const chLabel = chObj?.display_name || m.channel || 'general';
      const targets = [...new Set([...(m.to || []), ...(m.mentions || [])])].filter(Boolean);
      const targetStr = targets.length ? ` → ${targets.map((t) => `@${t}`).join(', ')}` : '';
      const doneCount = Array.isArray(m.reactions?.done) ? m.reactions.done.length : 0;
      const statusBadge =
        m.kind === 'proposal' && m.proposal_status
          ? `<span class="tag-pill proposal-pill proposal-pill-${escHtml(m.proposal_status)}">${escHtml(String(m.proposal_status).replace(/_/g, ' '))}</span>`
          : doneCount > 0
            ? `<span class="tag-pill st-done">done</span>`
            : `<span class="tag-pill tag-kind-${escHtml(m.kind || 'handoff')}">${escHtml(m.kind || 'handoff')}</span>`;
      const bodyPreview = String(m.body || '').replace(/\s+/g, ' ').trim();
      return `
        <article class="entry-row ${hue}" data-handoff-seq="${Number(m.seq)}">
          <div class="entry-head">
            <div class="entry-title-group">
              <button type="button" class="tag-pill clickable" data-jump-seq="${Number(m.seq)}" data-jump-ch="${escHtml(m.channel || '')}">#${Number(m.seq)}</button>
              <span class="entry-title">${escHtml(m.subject || bodyPreview.slice(0, 88) || 'Handoff')}</span>
            </div>
            <div class="entry-badges">
              <span class="tag-pill">#${escHtml(chLabel)}</span>
              ${statusBadge}
            </div>
          </div>
          ${bodyPreview ? `<div class="entry-body"><div class="entry-detail-line">${escHtml(bodyPreview.slice(0, 260))}${bodyPreview.length > 260 ? '…' : ''}</div></div>` : ''}
          <div class="entry-foot">
            <div class="entry-meta-items">
              <span>@${escHtml(m.sender)}${escHtml(targetStr)}</span>
              <span>${escHtml(formatRelativeTime(m.created_at))}</span>
            </div>
            <div class="entry-actions">
              <button type="button" class="btn-secondary btn-xs" data-jump-seq="${Number(m.seq)}" data-jump-ch="${escHtml(m.channel || '')}">Jump to room</button>
            </div>
          </div>
        </article>
      `;
    })
    .join('');
}

export function renderLedgerSecretsList(secrets = [], { revealed = new Map() } = {}) {
  const list = Array.isArray(secrets) ? secrets : [];
  if (!list.length) {
    return `
      <div class="empty-state">
        <h3>No shared secrets stored yet</h3>
        <p>Keep API keys and credentials in your OS Keychain with per-agent access control — zero plaintext ever touches chat logs or MCP traces.</p>
        <div class="empty-state-actions">
          <button type="button" class="btn-primary btn-xs" data-empty-action="add-secret">${iconSvg('plus')}<span>Add First Secret</span></button>
        </div>
      </div>
    `;
  }
  const getRevealed = (name) => {
    if (revealed instanceof Map) return revealed.get(name) || null;
    if (revealed && typeof revealed === 'object') return revealed[name] || null;
    return null;
  };
  return list
    .map((s) => {
      const name = String(s.name || '');
      const rawAllowed = Array.isArray(s.allowed_agents)
        ? s.allowed_agents.map((a) => String(a || '').trim().replace(/^@/, '')).filter(Boolean)
        : [];
      const isAllAgents = !rawAllowed.length || rawAllowed.includes('*');
      const allowed = isAllAgents ? [] : rawAllowed;
      const scopePills = allowed.length
        ? allowed.map((a) => `<span class="tag-pill">@${escHtml(a)}</span>`).join('')
        : '<span class="tag-pill st-active">All agents</span>';
      const count = Math.max(0, Number(s.access_count || 0));
      const accessLabel =
        count > 0
          ? `${count} ${count === 1 ? 'access' : 'accesses'}${s.last_accessed_at ? ` · last used ${formatRelativeTime(s.last_accessed_at)}` : ''}`
          : 'Never accessed';
      const rev = getRevealed(name);
      const isRevealed = Boolean(rev && typeof rev.value === 'string');
      const valueRow = isRevealed
        ? `<div class="secret-value-bar is-revealed">
             <code class="secret-reveal-val">${escHtml(rev.value)}</code>
             <span class="tag-pill sev-medium">Auto-hides in 15s</span>
           </div>`
        : `<div class="secret-value-bar">
             <span class="secret-masked-dots" aria-label="Secret hidden">••••••••••••</span>
             <span class="mono-meta">${s.has_value === false ? 'Keychain entry missing' : 'Stored in OS Keychain'}</span>
           </div>`;

      return `
        <article class="entry-row secret-card" data-secret-name="${escHtml(name)}">
          <div class="entry-head">
            <div class="entry-title-group">
              <span class="secret-key-icon" aria-hidden="true">${iconSvg('key')}</span>
              <code class="secret-name-code">${escHtml(name)}</code>
            </div>
            <div class="entry-badges">
              ${scopePills}
            </div>
          </div>
          <div class="entry-body">
            ${s.description ? `<div class="entry-detail-line">${escHtml(s.description)}</div>` : ''}
            ${valueRow}
          </div>
          <div class="entry-foot">
            <div class="entry-meta-items">
              <span>${escHtml(accessLabel)}</span>
              ${s.updated_at ? `<span>updated: ${escHtml(formatRelativeTime(s.updated_at))}</span>` : ''}
            </div>
            <div class="entry-actions">
              ${
                isRevealed
                  ? `<button type="button" class="btn-secondary btn-xs" data-hide-secret="${escHtml(name)}">${iconSvg('eyeOff')}<span>Hide</span></button>`
                  : `<button type="button" class="btn-secondary btn-xs" data-reveal-secret="${escHtml(name)}">${iconSvg('eye')}<span>Reveal</span></button>`
              }
              <button type="button" class="btn-secondary btn-xs" data-copy-secret="${escHtml(name)}">${iconSvg('copy')}<span>Copy</span></button>
              <button type="button" class="btn-secondary btn-xs" data-edit-secret="${escHtml(name)}">Update</button>
              <button type="button" class="btn-danger btn-xs" data-delete-secret="${escHtml(name)}">Delete</button>
            </div>
          </div>
        </article>
      `;
    })
    .join('');
}

export function renderUnifiedDiffLines(diffText, maxLines = 360) {
  const raw = String(diffText || '');
  if (!raw.trim()) return '<p class="mono-meta wt-diff-empty">No diff changes between this worktree and its base branch.</p>';
  const allLines = raw.split('\n');
  const sliced = allLines.slice(0, maxLines);
  const rows = sliced
    .map((line) => {
      let cls = 'ctx';
      if (line.startsWith('diff --git ') || line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('index ')) cls = 'meta';
      else if (line.startsWith('@@')) cls = 'hunk';
      else if (line.startsWith('+')) cls = 'add';
      else if (line.startsWith('-')) cls = 'del';
      return `<div class="diff-line ${cls}"><span class="diff-code">${escHtml(line || ' ')}</span></div>`;
    })
    .join('');
  const truncNote =
    allLines.length > maxLines
      ? `<div class="wt-diff-trunc mono-meta">Showing first ${maxLines} of ${allLines.length} diff lines.</div>`
      : '';
  return `<div class="kitchen-diff-code wt-diff-code" role="region" aria-label="Worktree unified diff">${rows}</div>${truncNote}`;
}

export function renderWorktreesList({
  isGit = true,
  repoRoot = '',
  worktrees = [],
  selectedDiffId = null,
  selectedDiff = null,
  conflictError = null,
  loading = false,
} = {}) {
  if (loading && !worktrees.length) {
    return `<div class="empty-state compact"><p class="mono-meta">Scanning Git worktrees…</p></div>`;
  }
  if (!isGit) {
    return `
      <div class="empty-state">
        <h3>Not a Git repository</h3>
        <p>The active session folder is not a Git repository. Set a Git project folder in Session Settings to isolate parallel agents in dedicated worktrees.</p>
        <div class="empty-state-actions">
          <button type="button" class="btn-secondary btn-xs" data-empty-action="edit-workspace">${iconSvg('sliders')}<span>Session Settings</span></button>
        </div>
      </div>
    `;
  }
  const list = Array.isArray(worktrees) ? worktrees : [];
  const managedCount = list.filter((w) => w && (w.managed || !w.is_main)).length;

  const emptyManagedCallout =
    managedCount === 0
      ? `<div class="empty-state compact wt-empty-banner">
           <h3>No agent worktrees yet</h3>
           <p>Spin up an isolated branch &amp; folder under <code>.agent-hub-worktrees/</code> so parallel agents can edit, test, diff, and merge safely without collisions.</p>
           <div class="empty-state-actions">
             <button type="button" class="btn-primary btn-xs" data-empty-action="new-worktree">${iconSvg('plus')}<span>New Worktree</span></button>
           </div>
         </div>`
      : '';

  if (!list.length) return emptyManagedCallout;

  const cards = list
    .map((wt) => {
      const id = String(wt.id || wt.slug || wt.name || wt.branch || wt.path || '');
      const isMain = Boolean(wt.is_main);
      const isManaged = Boolean(wt.managed) && !isMain;
      const canOperate = !isMain;
      const hue = wt.agent ? agentHueClass(wt.agent) : '';
      const branchLabel = wt.branch || (wt.head ? `detached@${String(wt.head).slice(0, 7)}` : 'detached');
      const ahead = Math.max(0, Number(wt.ahead || 0));
      const behind = Math.max(0, Number(wt.behind || 0));
      const dirty = Math.max(0, Number(wt.dirty_count || 0));
      const syncPill =
        ahead > 0 || behind > 0
          ? `<span class="tag-pill wt-ahead-behind" title="${ahead} ahead, ${behind} behind base">${ahead > 0 ? `↑${ahead}` : ''}${ahead > 0 && behind > 0 ? ' ' : ''}${behind > 0 ? `↓${behind}` : ''}</span>`
          : '<span class="tag-pill">synced</span>';
      const dirtyPill =
        dirty > 0
          ? `<span class="tag-pill sev-medium">${dirty} ${dirty === 1 ? 'modified' : 'modified'}</span>`
          : '<span class="tag-pill st-active">clean</span>';
      const diffOpen = selectedDiffId === id;
      const diffPanel =
        diffOpen && selectedDiff
          ? `<div class="kitchen-diff-box wt-diff-panel">
               <div class="kitchen-diff-head">
                 <div class="kitchen-diff-head-row">
                   <span class="mono-meta kitchen-diff-stats">${escHtml(
                     `${Number(selectedDiff.files_changed || 0)} ${Number(selectedDiff.files_changed || 0) === 1 ? 'file' : 'files'} · +${Number(selectedDiff.additions || 0)} -${Number(selectedDiff.deletions || 0)}${selectedDiff.base_branch ? ` vs ${selectedDiff.base_branch}` : ''}`,
                   )}</span>
                   <button type="button" class="btn-secondary btn-xs" data-wt-diff="${escHtml(id)}">Close Diff</button>
                 </div>
               </div>
               ${renderUnifiedDiffLines(selectedDiff.diff ?? selectedDiff.patch ?? '')}
             </div>`
          : '';
      const conflictHtml =
        conflictError && conflictError.id === id
          ? `<div class="conflict-banner wt-conflict-box" role="alert">
               <span>${escHtml(conflictError.message || 'Merge conflict detected — main tree aborted cleanly via git merge --abort.')}</span>
             </div>`
          : '';

      return `
        <article class="entry-row worktree-card ${hue}${isMain ? ' is-main-worktree' : ''}" data-wt-id="${escHtml(id)}">
          <div class="entry-head">
            <div class="entry-title-group">
              <span class="wt-branch-pill">${iconSvg('gitBranch')}<code>${escHtml(branchLabel)}</code></span>
              ${wt.agent ? `<span class="tag-pill">@${escHtml(wt.agent)}</span>` : ''}
            </div>
            <div class="entry-badges">
              ${isMain ? '<span class="tag-pill st-done">main</span>' : isManaged ? '<span class="tag-pill">managed</span>' : '<span class="tag-pill">linked</span>'}
              ${syncPill}
              ${dirtyPill}
              ${wt.head ? `<span class="tag-pill mono-meta">${escHtml(String(wt.head).slice(0, 7))}</span>` : ''}
            </div>
          </div>
          <div class="entry-body">
            ${wt.path ? `<div class="scope-paths-row"><button type="button" class="file-chip" data-copy-text="${escHtml(wt.path)}" title="Click to copy worktree path">${iconSvg('folder')}<span>${escHtml(wt.path)}</span></button></div>` : ''}
            ${conflictHtml}
            ${diffPanel}
          </div>
          <div class="entry-foot">
            <div class="entry-meta-items">
              ${repoRoot && isMain ? `<span>repo root</span>` : `<span>id: ${escHtml(id)}</span>`}
            </div>
            <div class="entry-actions">
              ${
                canOperate
                  ? `<button type="button" class="btn-secondary btn-xs" data-wt-diff="${escHtml(id)}">${diffOpen ? 'Hide Diff' : 'View Diff'}</button>
                     <button type="button" class="btn-primary btn-xs" data-wt-merge="${escHtml(id)}">${iconSvg('gitMerge')}<span>Merge</span></button>
                     ${isManaged ? `<button type="button" class="btn-danger btn-xs" data-wt-remove="${escHtml(id)}">Remove</button>` : '<span class="mono-meta">External worktree</span>'}`
                  : '<span class="mono-meta">Primary checkout (protected)</span>'
              }
            </div>
          </div>
        </article>
      `;
    })
    .join('');

  return `${emptyManagedCallout}${cards}`;
}

function fmtSpendUsd(v) {
  const n = Number(v || 0);
  if (!Number.isFinite(n) || n < 0.0001) return '$0.00';
  return `$${n.toFixed(n < 0.01 ? 4 : 2)}`;
}

function fmtSpendTok(n) {
  const v = Number(n || 0);
  if (!Number.isFinite(v) || v <= 0) return '0';
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}k`;
  return String(Math.round(v));
}

export function formatCompactSpend(usage) {
  if (!usage || typeof usage !== 'object') return '$0.00 · 0 tok';
  const usd = Number(usage.total_cost_usd ?? usage.totals?.spent_usd ?? 0);
  const inTok = Number(usage.total_input_tokens ?? usage.totals?.input_tokens ?? 0);
  const outTok = Number(usage.total_output_tokens ?? usage.totals?.output_tokens ?? 0);
  return `${fmtSpendUsd(usd)} · ${fmtSpendTok(inTok + outTok)} tok`;
}

export function renderSpendBreakdown(usage) {
  if (!usage || typeof usage !== 'object') {
    return `<div class="empty-state compact"><p class="mono-meta">No spend telemetry recorded yet.</p></div>`;
  }
  const totalUsd = Number(usage.total_cost_usd ?? usage.totals?.spent_usd ?? 0);
  const inTok = Number(usage.total_input_tokens ?? usage.totals?.input_tokens ?? 0);
  const outTok = Number(usage.total_output_tokens ?? usage.totals?.output_tokens ?? 0);
  const turns = Number(usage.turns ?? usage.totals?.runs ?? 0);
  const byAgent = Array.isArray(usage.by_agent) ? usage.by_agent : [];
  const byModel = Array.isArray(usage.by_model) ? usage.by_model : [];

  const kpisHtml = `
    <div class="usage-kpis spend-kpis">
      <div class="usage-kpi">
        <span class="mono-meta">Total Spend</span>
        <strong>${escHtml(fmtSpendUsd(totalUsd))}</strong>
        <span class="mono-meta">${turns} ${turns === 1 ? 'turn' : 'turns'}</span>
      </div>
      <div class="usage-kpi">
        <span class="mono-meta">Total Tokens</span>
        <strong>${escHtml(fmtSpendTok(inTok + outTok))}</strong>
        <span class="mono-meta">${escHtml(fmtSpendTok(inTok))} in · ${escHtml(fmtSpendTok(outTok))} out</span>
      </div>
      <div class="usage-kpi">
        <span class="mono-meta">Active Agents</span>
        <strong>${byAgent.length}</strong>
        <span class="mono-meta">${byModel.length} ${byModel.length === 1 ? 'model' : 'models'}</span>
      </div>
    </div>
  `;

  if (!byAgent.length && !byModel.length && turns === 0 && totalUsd === 0) {
    return `${kpisHtml}<div class="empty-state compact"><p class="mono-meta">No runner turns recorded for this workspace yet. Usage and budget progress appear live after each completed turn.</p></div>`;
  }

  const agentRows = byAgent
    .map((a) => {
      const cost = Number(a.cost_usd ?? a.spent_usd ?? 0);
      const tok = Number(a.input_tokens || 0) + Number(a.output_tokens || 0);
      const count = Number(a.turns ?? a.runs ?? 0);
      const cap = a.max_budget_usd != null ? Number(a.max_budget_usd) : a.daily_budget_usd != null ? Number(a.daily_budget_usd) : null;
      const exceeded = Boolean(a.budget_paused || a.exceeded || (cap != null && cap > 0 && cost >= cap));
      const pct = cap != null && cap > 0 ? Math.min(100, Math.round((cost / cap) * 100)) : 0;
      const meterCls = exceeded ? 'is-exceeded' : pct >= 80 ? 'is-warn' : '';
      const budgetCell =
        cap != null && cap > 0
          ? `<div class="spend-budget-cell">
               <div class="spend-budget-head">
                 <span class="mono-meta">${escHtml(`${fmtSpendUsd(cost)} / $${cap.toFixed(2)}`)}</span>
                 ${exceeded ? '<span class="tag-pill sev-medium budget-paused-pill">Budget paused</span>' : `<span class="mono-meta">${pct}%</span>`}
               </div>
               <progress class="usage-meter ${meterCls}" value="${pct}" max="100" aria-label="Budget progress for @${escHtml(a.agent_id)}"></progress>
             </div>`
          : '<span class="mono-meta">No cap</span>';
      return `<tr>
        <td><strong>@${escHtml(a.agent_id)}</strong></td>
        <td class="mono-meta spend-num">${count}</td>
        <td class="mono-meta spend-num">${escHtml(fmtSpendTok(tok))}</td>
        <td class="mono-meta spend-num"><strong>${escHtml(fmtSpendUsd(cost))}</strong></td>
        <td>${budgetCell}</td>
      </tr>`;
    })
    .join('');

  const modelRows = byModel
    .map((m) => {
      const cost = Number(m.cost_usd ?? 0);
      const tok = Number(m.input_tokens || 0) + Number(m.output_tokens || 0);
      const count = Number(m.turns ?? 0);
      return `<tr>
        <td><code>${escHtml(m.model || 'default')}</code></td>
        <td class="mono-meta">${escHtml(m.provider || '—')}</td>
        <td class="mono-meta spend-num">${count}</td>
        <td class="mono-meta spend-num">${escHtml(fmtSpendTok(tok))}</td>
        <td class="mono-meta spend-num"><strong>${escHtml(fmtSpendUsd(cost))}</strong></td>
      </tr>`;
    })
    .join('');

  const agentTable = byAgent.length
    ? `<section class="spend-section">
         <h3 class="spend-section-title">Per-Agent Spend &amp; Budget Guard</h3>
         <div class="spend-table-wrap">
           <table class="spend-table">
             <thead>
               <tr>
                 <th scope="col">Agent</th>
                 <th scope="col" class="spend-num">Turns</th>
                 <th scope="col" class="spend-num">Tokens</th>
                 <th scope="col" class="spend-num">Spend</th>
                 <th scope="col">Budget Cap</th>
               </tr>
             </thead>
             <tbody>${agentRows}</tbody>
           </table>
         </div>
       </section>`
    : '';

  const modelTable = byModel.length
    ? `<section class="spend-section">
         <h3 class="spend-section-title">Per-Model Spend</h3>
         <div class="spend-table-wrap">
           <table class="spend-table">
             <thead>
               <tr>
                 <th scope="col">Model</th>
                 <th scope="col">Provider</th>
                 <th scope="col" class="spend-num">Turns</th>
                 <th scope="col" class="spend-num">Tokens</th>
                 <th scope="col" class="spend-num">Spend</th>
               </tr>
             </thead>
             <tbody>${modelRows}</tbody>
           </table>
         </div>
       </section>`
    : '';

  return `<div class="spend-breakdown">${kpisHtml}${agentTable}${modelTable}</div>`;
}

export function renderScopedTokensList(tokens = []) {
  if (!Array.isArray(tokens) || !tokens.length) {
    return '<p class="empty-inline mono-meta">No scoped agent tokens minted yet. External apps fall back to <code>secret.token</code>.</p>';
  }
  return tokens
    .map((t) => {
      const active = t.active !== false && !t.revoked_at;
      const meta = t.last_used_at
        ? `used ${formatRelativeTime(t.last_used_at)}`
        : `created ${formatRelativeTime(t.created_at)}`;
      return `
        <div class="scoped-token-row${active ? '' : ' is-revoked'}">
          <div class="scoped-token-main">
            <span class="scoped-token-agent">@${escHtml(t.agent_id)}</span>
            ${t.label ? `<span class="scoped-token-label">${escHtml(t.label)}</span>` : ''}
            <code class="scoped-token-prefix">${escHtml(t.token_prefix || 'ahub_ag_')}…</code>
            ${active ? '' : '<span class="tag-pill">Revoked</span>'}
          </div>
          <div class="scoped-token-meta">
            <span class="mono-meta">${escHtml(meta)}</span>
            ${active ? `<button type="button" class="btn-secondary btn-xs" data-revoke-token="${Number(t.id)}">Revoke</button>` : ''}
          </div>
        </div>
      `;
    })
    .join('');
}

const TOS_SAFE_LOCAL_NOTE =
  'Runs privately on your computer. Your accounts stay in their own apps. Nothing is sent to us.';

export const CONNECT_CATEGORIES = [
  { id: 'all', label: 'All' },
  { id: 'popular', label: 'Popular' },
  { id: 'china', label: 'Chinese AI' },
  { id: 'ide', label: 'IDEs & Extensions' },
  { id: 'cli', label: 'CLIs' },
  { id: 'protocol', label: 'Protocols & Rules' },
];

export const CONNECT_APPS = [
  // Core Popular & Everyday AI Apps (Claude Desktop first)
  { id: 'claude-desktop', label: 'Claude Desktop', shortLabel: 'Claude Desktop', vendor: 'Anthropic', categories: ['popular', 'ide'], format: 'JSON', cliClient: true, keywords: 'anthropic claude desktop app chat' },
  { id: 'claude', label: 'Claude Code', shortLabel: 'Claude Code', vendor: 'Anthropic', categories: ['popular', 'cli'], format: 'JSON', cliClient: true, keywords: 'anthropic claude code cli stdio mcp' },
  { id: 'cursor', label: 'Cursor', shortLabel: 'Cursor', vendor: 'Cursor', categories: ['popular', 'ide'], format: 'JSON', cliClient: true, keywords: 'cursor ide editor vscode fork' },
  { id: 'antigravity', label: 'Antigravity', shortLabel: 'Antigravity', vendor: 'Google', categories: ['popular', 'ide'], format: 'JSON', cliClient: true, keywords: 'google agy gemini antigravity ide' },
  { id: 'codex', label: 'Codex CLI', shortLabel: 'Codex', vendor: 'OpenAI', categories: ['popular', 'cli'], format: 'TOML', cliClient: true, keywords: 'openai codex gpt cli toml' },
  { id: 'chatgpt', label: 'ChatGPT (Web & Desktop)', shortLabel: 'ChatGPT', vendor: 'OpenAI', categories: ['popular', 'protocol'], format: 'Remote MCP', cliClient: false, keywords: 'openai chatgpt web desktop connector remote mcp https tunnel tailscale cloudflared' },
  { id: 'gemini-cli', label: 'Gemini CLI', shortLabel: 'Gemini CLI', vendor: 'Google', categories: ['popular', 'cli'], format: 'JSON', cliClient: true, keywords: 'google gemini cli extension acp' },
  { id: 'vscode', label: 'VS Code / Copilot', shortLabel: 'VS Code', vendor: 'Microsoft', categories: ['popular', 'ide'], format: 'JSON', cliClient: true, keywords: 'microsoft vs code github copilot servers' },
  { id: 'windsurf', label: 'Windsurf', shortLabel: 'Windsurf', vendor: 'Codeium', categories: ['popular', 'ide'], format: 'JSON', cliClient: true, keywords: 'codeium windsurf cascade ide' },
  { id: 'lmstudio', label: 'LM Studio', shortLabel: 'LM Studio', vendor: 'LM Studio', categories: ['popular', 'ide'], format: 'JSON', cliClient: true, keywords: 'lm studio local llama deepseek qwen gguf mlx' },
  { id: 'opencode', label: 'OpenCode', shortLabel: 'OpenCode', vendor: 'OpenCode', categories: ['popular', 'cli'], format: 'JSON', cliClient: true, keywords: 'opencode cli acp tui' },
  { id: 'hermes', label: 'Hermes Agent', shortLabel: 'Hermes', vendor: 'Nous Research', categories: ['popular', 'cli'], format: 'YAML', cliClient: true, keywords: 'nous research hermes agent yaml mcp_servers skills memory' },
  { id: 'grok', label: 'xAI Grok CLI', shortLabel: 'Grok CLI', vendor: 'xAI', categories: ['popular', 'cli'], format: 'TOML', cliClient: true, keywords: 'xai grok build cli toml acp grok-4.7' },
  // Chinese AI Coding Ecosystem
  { id: 'qwen', label: 'Qwen Code', shortLabel: 'Qwen Code', vendor: 'Alibaba', categories: ['popular', 'china', 'cli'], format: 'JSON', cliClient: true, keywords: 'alibaba qwen qwen3 coder dashscope china cli httpUrl' },
  { id: 'kimi', label: 'Kimi Code CLI', shortLabel: 'Kimi Code', vendor: 'Moonshot AI', categories: ['popular', 'china', 'cli'], format: 'JSON', cliClient: true, keywords: 'moonshot kimi k3 china cli kimi-code' },
  { id: 'trae', label: 'Trae IDE', shortLabel: 'Trae IDE', vendor: 'ByteDance', categories: ['popular', 'china', 'ide'], format: 'JSON', cliClient: true, keywords: 'bytedance trae marscode doubao ide' },
  { id: 'trae-cn', label: 'Trae CN', shortLabel: 'Trae CN', vendor: 'ByteDance', categories: ['china', 'ide'], format: 'JSON', cliClient: true, keywords: 'bytedance trae cn china marscode ide' },
  { id: 'qoder', label: 'Qoder IDE & CLI', shortLabel: 'Qoder', vendor: 'Alibaba', categories: ['china', 'ide', 'cli'], format: 'JSON', cliClient: true, keywords: 'alibaba qoder tongyi lingma qodercli china' },
  { id: 'codebuddy', label: 'CodeBuddy', shortLabel: 'CodeBuddy', vendor: 'Tencent', categories: ['china', 'ide', 'cli'], format: 'JSON', cliClient: true, keywords: 'tencent codebuddy china ide cli' },
  { id: 'comate', label: 'Baidu Comate', shortLabel: 'Baidu Comate', vendor: 'Baidu', categories: ['china', 'cli', 'ide'], format: 'JSON', cliClient: true, keywords: 'baidu comate wenxin ernie china comatecli' },
  // Global IDEs, Extensions & Terminal CLIs
  { id: 'cline', label: 'Cline', shortLabel: 'Cline', vendor: 'Cline', categories: ['popular', 'ide', 'cli'], format: 'JSON', cliClient: true, keywords: 'cline vscode extension cli acp claude-dev' },
  { id: 'zed', label: 'Zed Editor', shortLabel: 'Zed', vendor: 'Zed', categories: ['popular', 'ide'], format: 'JSON', cliClient: true, keywords: 'zed editor context_servers rust acp' },
  { id: 'roo-code', label: 'Roo Code', shortLabel: 'Roo Code', vendor: 'Roo', categories: ['ide'], format: 'JSON', cliClient: true, keywords: 'roo code cline vscode extension' },
  { id: 'kilo-code', label: 'Kilo Code', shortLabel: 'Kilo Code', vendor: 'Kilo', categories: ['ide', 'cli'], format: 'JSONC', cliClient: true, keywords: 'kilo code jsonc vscode cli acp' },
  { id: 'vibe', label: 'Mistral Vibe', shortLabel: 'Mistral Vibe', vendor: 'Mistral AI', categories: ['cli'], format: 'TOML', cliClient: true, keywords: 'mistral vibe devstral codestral toml acp' },
  { id: 'kiro', label: 'AWS Kiro', shortLabel: 'AWS Kiro', vendor: 'AWS', categories: ['ide', 'cli'], format: 'JSON', cliClient: true, keywords: 'aws amazon kiro ide cli acp' },
  { id: 'amazonq', label: 'Amazon Q CLI', shortLabel: 'Amazon Q', vendor: 'AWS', categories: ['cli'], format: 'JSON', cliClient: true, keywords: 'aws amazon q qchat cli' },
  { id: 'amp', label: 'Sourcegraph Amp', shortLabel: 'Sourcegraph Amp', vendor: 'Sourcegraph', categories: ['cli', 'ide'], format: 'JSON', cliClient: true, keywords: 'sourcegraph amp cli ide mcp' },
  { id: 'goose', label: 'Block Goose', shortLabel: 'Block Goose', vendor: 'Block', categories: ['cli'], format: 'YAML', cliClient: true, keywords: 'block goose yaml extensions cli acp' },
  { id: 'droid', label: 'Factory Droid', shortLabel: 'Factory Droid', vendor: 'Factory', categories: ['cli'], format: 'JSON', cliClient: true, keywords: 'factory droid cli acp' },
  { id: 'auggie', label: 'Augment Code', shortLabel: 'Augment', vendor: 'Augment', categories: ['cli', 'ide'], format: 'JSON', cliClient: true, keywords: 'augment code auggie cli acp' },
  { id: 'copilot-cli', label: 'GitHub Copilot CLI', shortLabel: 'Copilot CLI', vendor: 'GitHub', categories: ['cli'], format: 'JSON', cliClient: true, keywords: 'github copilot cli acp' },
  { id: 'continue', label: 'Continue.dev', shortLabel: 'Continue.dev', vendor: 'Continue', categories: ['ide', 'cli'], format: 'YAML', cliClient: true, keywords: 'continue dev cn yaml vscode jetbrains' },
  { id: 'junie', label: 'JetBrains Junie', shortLabel: 'JetBrains Junie', vendor: 'JetBrains', categories: ['ide'], format: 'JSON', cliClient: true, keywords: 'jetbrains junie intellij pycharm webstorm goland ai assistant' },
  { id: 'warp', label: 'Warp Terminal', shortLabel: 'Warp', vendor: 'Warp', categories: ['cli'], format: 'JSON', cliClient: true, keywords: 'warp terminal oz agent cli' },
  { id: 'openhands', label: 'OpenHands', shortLabel: 'OpenHands', vendor: 'All Hands AI', categories: ['cli'], format: 'JSON', cliClient: true, keywords: 'openhands opendevin agent cli' },
  // Protocols, Rules & Model APIs
  { id: 'http', label: 'HTTP / SSE MCP', shortLabel: 'HTTP / SSE', vendor: 'MCP 2026-07-28', categories: ['protocol'], format: 'HTTP', cliClient: false, keywords: 'http sse streamable mcp remote bearer token curl' },
  { id: 'cli', label: 'CLI & Auto-Setup', shortLabel: 'CLI', vendor: 'Agent Hub', categories: ['protocol'], format: 'CLI', cliClient: false, keywords: 'cli setup wizard post wait claim replay' },
  { id: 'agents-md', label: 'AGENTS.md / Rules', shortLabel: 'AGENTS.md', vendor: 'Universal', categories: ['protocol'], format: 'Markdown', cliClient: false, keywords: 'agents.md claude.md gemini.md qwen.md codebuddy.md rules init-rules' },
  { id: 'a2a', label: 'A2A v1.0', shortLabel: 'A2A v1.0', vendor: 'Protocol', categories: ['protocol'], format: 'HTTP', cliClient: false, keywords: 'a2a agent2agent agent-card well-known json-rpc' },
  { id: 'model-apis', label: 'Model APIs (28+)', shortLabel: 'Model APIs', vendor: 'OpenAI-Compat', categories: ['protocol'], format: 'API', cliClient: false, keywords: 'models api grok llama deepseek qwen kimi glm zhipu minimax doubao mistral cohere openrouter groq together fireworks ollama lmstudio vllm llamacpp stepfun siliconflow' },
];

const DEFAULT_HANDLE_BY_CLIENT = {
  'claude-desktop': 'claude',
  claude: 'claude',
  chatgpt: 'chatgpt',
  'gemini-cli': 'gemini',
  'copilot-cli': 'copilot',
  'roo-code': 'roo',
  'kilo-code': 'kilo',
  'trae-cn': 'trae',
  hermes: 'hermes',
  http: 'agent',
  cli: 'claude',
  'agents-md': 'claude',
  a2a: 'agent',
  'model-apis': 'claude',
};

const CONNECT_RESTART_HINTS = {
  'claude-desktop': 'Quit and reopen Claude Desktop',
  claude: 'Open a new Claude Code session',
  cursor: 'Reload Cursor',
  antigravity: 'Reload Antigravity',
  codex: 'Open a new Codex session',
  'gemini-cli': 'Open a new Gemini CLI session',
  vscode: 'Reload VS Code',
  windsurf: 'Reload Windsurf',
  lmstudio: 'Restart LM Studio',
  zed: 'Restart Zed',
  trae: 'Reload Trae IDE',
  'trae-cn': 'Reload Trae CN',
  hermes: 'Restart Hermes or open a new hermes chat session',
};

export function defaultConnectHandle(clientId = 'claude-desktop') {
  const id = String(clientId || 'claude').trim().toLowerCase();
  return DEFAULT_HANDLE_BY_CLIENT[id] || id.replace(/[^a-z0-9_-]/g, '') || 'claude';
}

export function filterConnectApps(category = 'popular', query = '') {
  const q = String(query || '').trim().toLowerCase();
  if (q) {
    const terms = q.split(/\s+/).filter(Boolean);
    return CONNECT_APPS.filter((app) => {
      const hay = `${app.id} ${app.label} ${app.shortLabel} ${app.vendor} ${app.format} ${app.keywords} ${app.categories.join(' ')}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }
  if (!category || category === 'all') return CONNECT_APPS;
  return CONNECT_APPS.filter((app) => app.categories.includes(category));
}

export function renderConnectCategories(activeCategory = 'popular', query = '') {
  const searching = Boolean(String(query || '').trim());
  return CONNECT_CATEGORIES.map((cat) => {
    const count = cat.id === 'all' ? CONNECT_APPS.length : CONNECT_APPS.filter((a) => a.categories.includes(cat.id)).length;
    const isActive = !searching && cat.id === activeCategory;
    return `<button type="button" class="connect-cat-pill${isActive ? ' active' : ''}" data-connect-cat="${escHtml(cat.id)}" aria-pressed="${isActive}">
      <span>${escHtml(cat.label)}</span>
      <span class="connect-cat-count">${count}</span>
    </button>`;
  }).join('');
}

export function renderConnectAppGrid({
  category = 'popular',
  query = '',
  activeClient = 'claude-desktop',
  configuredIds = new Set(),
  uiMode = 'full',
} = {}) {
  const matches = filterConnectApps(category, query);
  const q = String(query || '').trim();
  const configuredSet = configuredIds instanceof Set ? configuredIds : new Set(Array.isArray(configuredIds) ? configuredIds : []);
  const isSimple = uiMode === 'simple';

  if (!matches.length) {
    return `<div class="connect-empty-state">
      <span>No apps or models match <code>${escHtml(q)}</code>.</span>
      <button type="button" class="btn-secondary btn-xs" data-connect-reset="1">Show all ${CONNECT_APPS.length}</button>
    </div>`;
  }
  const chips = matches.map((app) => {
    const selected = app.id === activeClient;
    const isConfigured = configuredSet.has(app.id);
    const dotHtml = isConfigured
      ? '<span class="connect-app-dot" title="Connected" aria-label="Connected"></span>'
      : '';
    const fmtHtml = isSimple ? '' : `<span class="connect-app-fmt">${escHtml(app.format)}</span>`;
    const metaRight = dotHtml || fmtHtml ? `<span class="connect-app-right">${dotHtml}${fmtHtml}</span>` : '';
    const tip = `${app.label} (${app.vendor})${isConfigured ? ' · Connected' : ''}${isSimple ? '' : ` · ${app.format}`}`;
    return `<button type="button" class="connect-app-chip${selected ? ' active' : ''}${isConfigured ? ' is-configured' : ''}" data-client="${escHtml(app.id)}" role="tab" aria-selected="${selected}" title="${escHtml(tip)}">
      <span class="connect-app-name">${escHtml(app.shortLabel)}</span>
      ${metaRight}
    </button>`;
  });
  if (!q && category === 'popular') {
    const rest = CONNECT_APPS.length - matches.length;
    if (rest > 0) {
      chips.push(
        `<button type="button" class="connect-app-chip connect-app-more" data-connect-cat="all" title="Browse all ${CONNECT_APPS.length} supported apps and protocols">
          <span class="connect-app-name">+${rest} more</span>
          ${isSimple ? '' : '<span class="connect-app-fmt">All</span>'}
        </button>`,
      );
    }
  }
  return chips.join('');
}

export function renderConnectDetails(
  snippet,
  {
    runnersEnabled = false,
    agentName = '',
    localSetupAvailable = true,
    setupClient = null,
    preview = null,
    previewLoading = false,
    applying = false,
    applyResult = null,
    manualOpen = null,
    hooksStatus = null,
    hooksAvailable = true,
    hooksBusy = false,
    hooksResult = null,
    includeAsyncRewake = true,
    remoteAccess = null,
    remoteOriginsBusy = false,
  } = {},
) {
  if (!snippet) return '';
  const appMeta = CONNECT_APPS.find((a) => a.id === snippet.id) || null;
  const isAutoApp = Boolean(appMeta?.cliClient);
  const cleanAgent =
    String(agentName || defaultConnectHandle(snippet.id) || 'claude')
      .trim()
      .toLowerCase()
      .replace(/^@/, '')
      .replace(/[^a-z0-9_-]/g, '') || 'claude';
  const isConfigured = Boolean(
    applyResult?.ok
      ? applyResult.action !== 'disconnect' && applyResult.connected !== false
      : setupClient?.configured || preview?.already_connected,
  );
  const restartHint =
    applyResult?.restart_hint ||
    preview?.restart_hint ||
    setupClient?.restartHint ||
    setupClient?.restart_hint ||
    CONNECT_RESTART_HINTS[snippet.id] ||
    `Restart ${snippet.label || snippet.id}`;
  const shouldOpenManual = manualOpen !== null ? Boolean(manualOpen) : !isAutoApp || !localSetupAvailable;

  const pathItems = [];
  const p = snippet.paths || null;
  if (p) {
    if (p.global) {
      pathItems.push(['Global', p.global]);
    } else if (p.win && p.mac && p.linux && p.mac === p.linux) {
      pathItems.push(['Win', p.win]);
      pathItems.push(['Mac / Linux', p.mac]);
    } else {
      if (p.win) pathItems.push(['Win', p.win]);
      if (p.mac) pathItems.push(['Mac', p.mac]);
      if (p.linux) pathItems.push(['Linux', p.linux]);
    }
    if (p.cli) pathItems.push(['CLI', p.cli]);
    if (p.project) pathItems.push(['Project', p.project]);
  }
  const pathsHtml = pathItems.length
    ? `<div class="connect-paths-grid">${pathItems
        .map(
          ([osLabel, pathVal]) =>
            `<div class="connect-path-item"><span class="connect-path-os">${escHtml(osLabel)}</span><code class="connect-path-val">${escHtml(pathVal)}</code></div>`,
        )
        .join('')}</div>`
    : '';

  const setupHtml = snippet.setupCmd
    ? `<div class="connect-setup-bar">
        <span class="connect-setup-label">CLI command</span>
        <code class="connect-setup-cmd">${escHtml(snippet.setupCmd)}</code>
        <button type="button" class="btn-secondary btn-xs" data-copy-text="${escHtml(snippet.setupCmd)}" title="Copy CLI auto-setup command">${iconSvg('copy')}<span>Copy cmd</span></button>
      </div>`
    : '';

  const noteHtml = snippet.specialNote
    ? `<div class="connect-special-note" role="note">${iconSvg('sparkles')}<span>${escHtml(snippet.specialNote)}</span></div>`
    : '';

  const byoCtaHtml =
    snippet.id === 'model-apis' && runnersEnabled
      ? `<div class="connect-byo-cta">
          <span>Ready to add xAI Grok, Meta Llama 4, DeepSeek V4, Qwen3-Coder / Qwen4-Max, Kimi K3.1, GLM-5.3, MiniMax M3.1, Ollama, or LM Studio with autonomous Hub MCP tools?</span>
          <button type="button" class="btn-primary btn-xs" data-open-byo-models="1">Open Agents → Model APIs</button>
        </div>`
      : '';

  let autoSectionHtml = '';
  if (isAutoApp) {
    const stepsHtml = `<ol class="connect-steps" aria-label="Quick setup steps">
      <li><span class="connect-step-num" aria-hidden="true">1</span><span>Click <strong>Connect Automatically</strong></span></li>
      <li><span class="connect-step-num" aria-hidden="true">2</span><span>${escHtml(restartHint)}</span></li>
      <li><span class="connect-step-num" aria-hidden="true">3</span><span>Say <code data-step-handle="1">@${escHtml(cleanAgent)}</code> in chat</span></li>
    </ol>`;

    let actionBarHtml = '';
    if (!localSetupAvailable) {
      actionBarHtml = `<div class="connect-action-bar is-remote">
        <button type="button" class="btn-primary btn-sm" disabled>${iconSvg('plug')}<span>Connect Automatically</span></button>
        <span class="connect-action-note">Automatic setup is available only on the computer running Agent Hub. Use Manual config below.</span>
      </div>`;
    } else if (isConfigured) {
      actionBarHtml = `<div class="connect-action-bar is-connected">
        <span class="connect-status-inline"><span class="status-dot status-dot-green" aria-hidden="true"></span><strong>Connected</strong></span>
        <div class="connect-action-btns">
          <button type="button" class="btn-primary btn-xs" data-setup-test-chat="${escHtml(cleanAgent)}">Test in chat →</button>
          <button type="button" class="btn-secondary btn-xs" data-setup-apply="connect"${applying ? ' disabled' : ''}>${applying ? 'Updating…' : 'Update'}</button>
          <button type="button" class="btn-ghost-danger btn-xs" data-setup-apply="disconnect"${applying ? ' disabled' : ''}>Disconnect</button>
        </div>
      </div>`;
    } else {
      actionBarHtml = `<div class="connect-action-bar">
        <button type="button" class="btn-primary btn-sm" data-setup-apply="connect"${applying ? ' disabled' : ''}>${iconSvg('plug')}<span>${applying ? 'Connecting…' : 'Connect Automatically'}</span></button>
        <span class="connect-action-note">Updates this app’s settings safely and saves a <code>.bak</code> backup first.</span>
      </div>`;
    }

    let previewOrResultHtml = '';
    if (applyResult) {
      if (applyResult.ok) {
        const resItems = Array.isArray(applyResult.results) ? applyResult.results : [];
        const targetPaths = resItems.map((r) => r.path).filter(Boolean);
        const backups = resItems.map((r) => r.backup).filter(Boolean);
        const headline =
          applyResult.action === 'disconnect'
            ? `Disconnected ${snippet.label || snippet.id}.`
            : `Connected ${snippet.label || snippet.id}. ${restartHint} to activate.`;
        previewOrResultHtml = `<div class="connect-preview-box is-success" role="status" aria-live="polite">
          <div class="connect-preview-head">
            <strong>${escHtml(headline)}</strong>
            ${applyResult.action !== 'disconnect' ? `<button type="button" class="btn-primary btn-xs" data-setup-test-chat="${escHtml(cleanAgent)}">Test in chat →</button>` : ''}
          </div>
          ${targetPaths.length ? `<div class="connect-preview-line"><span class="connect-preview-key">Config file</span><code>${escHtml(targetPaths[0])}</code></div>` : ''}
          ${backups.length ? `<div class="connect-preview-line"><span class="connect-preview-key">Backup saved</span><code>${escHtml(backups[0])}</code></div>` : ''}
        </div>`;
      } else {
        previewOrResultHtml = `<div class="connect-preview-box is-error" role="alert">${escHtml(applyResult.error || 'Automatic setup could not update the config file. Use Manual config below.')}</div>`;
      }
    } else if (localSetupAvailable) {
      if (previewLoading) {
        previewOrResultHtml = `<div class="connect-preview-box mono-meta">Checking local config path…</div>`;
      } else if (Array.isArray(preview?.files) && preview.files.length) {
        const firstFile = preview.files[0];
        const hasBackup = preview.files.some((f) => f && (f.backup_guaranteed || f.exists));
        const backupNote = hasBackup
          ? 'Automatic backup: saves a .bak copy before making any change.'
          : 'Creates a new config file safely without overwriting existing settings.';
        previewOrResultHtml = `<div class="connect-preview-box">
          <div class="connect-preview-line"><span class="connect-preview-key">Config file</span><code>${escHtml(firstFile.path || '')}</code></div>
          <div class="connect-preview-note mono-meta">${escHtml(backupNote)}</div>
        </div>`;
      } else if (Array.isArray(setupClient?.paths) && setupClient.paths.length) {
        previewOrResultHtml = `<div class="connect-preview-box">
          <div class="connect-preview-line"><span class="connect-preview-key">Config file</span><code>${escHtml(setupClient.paths[0])}</code></div>
          <div class="connect-preview-note mono-meta">Automatic backup: saves a .bak copy before making any change.</div>
        </div>`;
      }
    }

    let hooksSectionHtml = '';
    const isHooksClient = snippet.id === 'claude' || snippet.id === 'antigravity' || snippet.id === 'cursor';
    if (isHooksClient && localSetupAvailable && hooksAvailable !== false) {
      const isCursor = snippet.id === 'cursor';
      const isClaude = snippet.id === 'claude';
      const hookKey = isClaude ? 'claude-code' : isCursor ? 'cursor' : 'antigravity';
      const hookAppLabel = isClaude ? 'Claude Code' : isCursor ? 'Cursor' : 'Antigravity';
      const hookInfo =
        hooksStatus?.clients?.[hookKey] ||
        hooksStatus?.clients?.[snippet.id] ||
        hooksStatus?.[hookKey] ||
        hooksStatus?.[snippet.id] ||
        null;
      const hooksInstalled = Boolean(hookInfo?.installed);
      const hookConfigPath = String(hookInfo?.configPath || hookInfo?.path || '').trim();
      const leaseGuardInstalled = isCursor
        ? Boolean(hooksInstalled && hookInfo?.leaseGuardInstalled !== false)
        : isClaude &&
          Boolean(
            hookInfo?.leaseGuardInstalled === true ||
              (hookInfo?.leaseGuardInstalled !== false &&
                Array.isArray(hookInfo?.events) &&
                hookInfo.events.includes('PreToolUse')),
          );
      const rewakeChecked = includeAsyncRewake !== false;
      const rewakeHtml = isClaude
        ? `<label class="connect-hooks-check" for="connectHooksAsyncRewake">
             <input id="connectHooksAsyncRewake" type="checkbox" data-hooks-rewake="1"${rewakeChecked ? ' checked' : ''}${hooksBusy ? ' disabled' : ''} />
             <span>Wake completely idle sessions (<code>asyncRewake</code>)</span>
           </label>`
        : '';
      const upgradeGuardBtnHtml =
        isClaude && hooksInstalled && !leaseGuardInstalled
          ? `<button type="button" class="btn-secondary btn-sm" data-setup-hooks-action="install" data-hooks-client="${escHtml(hookKey)}"${hooksBusy ? ' disabled' : ''}>
               ${iconSvg('shield')}<span>${hooksBusy ? 'Updating…' : 'Enable Pre-Edit Lock Guard'}</span>
             </button>`
          : '';
      const hookBtnHtml = isCursor
        ? hooksInstalled
          ? `<button type="button" class="btn-secondary btn-sm connect-hooks-active-btn" data-setup-hooks-action="uninstall" data-hooks-client="cursor"${hooksBusy ? ' disabled' : ''}>
               <span class="status-dot status-dot-green" aria-hidden="true"></span><span>${hooksBusy ? 'Removing…' : 'Remove Lock Guard'}</span>
             </button>`
          : `<button type="button" class="btn-secondary btn-sm" data-setup-hooks-action="install" data-hooks-client="cursor"${hooksBusy ? ' disabled' : ''}>
               ${iconSvg('shield')}<span>${hooksBusy ? 'Enabling…' : 'Enable Cursor Lock Guard'}</span>
             </button>`
        : hooksInstalled
          ? `${upgradeGuardBtnHtml}<button type="button" class="btn-secondary btn-sm connect-hooks-active-btn" data-setup-hooks-action="uninstall" data-hooks-client="${escHtml(hookKey)}"${hooksBusy ? ' disabled' : ''}>
               <span class="status-dot status-dot-green" aria-hidden="true"></span><span>${hooksBusy ? 'Removing…' : 'Hooks Active · Remove'}</span>
             </button>`
          : `<button type="button" class="btn-secondary btn-sm" data-setup-hooks-action="install" data-hooks-client="${escHtml(hookKey)}"${hooksBusy ? ' disabled' : ''}>
               ${iconSvg('zap')}<span>${hooksBusy ? 'Enabling…' : 'Enable Auto-Push Hooks'}</span>
             </button>`;
      const hookStatusPillHtml = isCursor
        ? leaseGuardInstalled
          ? `<span class="connect-hooks-pill is-lease-guard" title="Cursor preToolUse file lock guard is active"><span class="status-dot status-dot-green" aria-hidden="true"></span>${iconSvg('shield')}<span>Pre-Edit Lock Guard</span></span>`
          : ''
        : leaseGuardInstalled
          ? `<span class="connect-hooks-pill is-lease-guard" title="Auto-Push live @mentions and PreToolUse file lock guard are active"><span class="status-dot status-dot-green" aria-hidden="true"></span>${iconSvg('shield')}<span>Live @mentions + Pre-Edit Lock Guard</span></span>`
          : hooksInstalled
            ? '<span class="connect-hooks-pill"><span class="status-dot status-dot-green" aria-hidden="true"></span>Active</span>'
            : '';
      const hookHeadTitleHtml = isCursor
        ? 'Cursor Pre-Edit Lock Guard (<code>~/.cursor/hooks.json</code>)'
        : 'Keep open sessions listening (Hooks)';
      const hookDescHtml = isCursor
        ? `<p class="connect-hooks-desc">Installs Cursor's <code>preToolUse</code> hook so edits on files exclusively leased by Claude Code, Codex, or other agents in the same worktree are hard-blocked before touching disk. Saves a <code>.bak</code> backup first.</p>`
        : isClaude
          ? `<p class="connect-hooks-desc">Pushes new <code>@mentions</code> straight into your open Claude Code window and uses <code>PreToolUse</code> to block edits to other AIs' leased files before they touch disk. Saves a <code>.bak</code> backup first.</p>`
          : `<p class="connect-hooks-desc">Pushes new <code>@mentions</code> straight into your open ${escHtml(hookAppLabel)} window so you don't have to ask it to check Agent Hub. Saves a <code>.bak</code> backup first.</p>`;
      let hookFeedbackHtml = '';
      if (hooksResult && hooksResult.client === hookKey) {
        if (hooksResult.ok) {
          const msg = isCursor
            ? hooksResult.action === 'uninstall'
              ? 'Removed Cursor Pre-Edit Lock Guard.'
              : 'Enabled Cursor Pre-Edit Lock Guard (preToolUse).'
            : hooksResult.action === 'uninstall'
              ? `Removed ${hookAppLabel} auto-push hooks.`
              : isClaude
                ? `Enabled ${hookAppLabel} auto-push hooks (Live @mentions + Pre-Edit Lock Guard).`
                : `Enabled ${hookAppLabel} auto-push hooks.`;
          hookFeedbackHtml = `<div class="connect-hooks-feedback is-ok" role="status" aria-live="polite">
            <span>${escHtml(msg)}</span>${hooksResult.backup ? ` <span class="mono-meta">Backup: <code>${escHtml(hooksResult.backup)}</code></span>` : ''}
          </div>`;
        } else {
          hookFeedbackHtml = `<div class="connect-hooks-feedback is-err" role="alert">${escHtml(hooksResult.error || 'Could not update hooks.')}</div>`;
        }
      } else if (hooksInstalled && hookConfigPath) {
        const guardSuffix = isCursor
          ? ' · preToolUse lock guard active'
          : isClaude && leaseGuardInstalled
            ? ' · PreToolUse lock guard active'
            : isClaude
              ? ' · Re-enable to add PreToolUse lock guard'
              : '';
        hookFeedbackHtml = `<div class="connect-hooks-feedback mono-meta">Installed in <code>${escHtml(hookConfigPath)}</code>${escHtml(guardSuffix)}</div>`;
      }
      hooksSectionHtml = `<section class="connect-hooks-box" aria-label="${isCursor ? 'Cursor Pre-Edit Lock Guard' : 'Keep open sessions listening'}">
        <div class="connect-hooks-head">
          <strong>${hookHeadTitleHtml}</strong>
          ${hookStatusPillHtml}
        </div>
        ${hookDescHtml}
        <div class="connect-hooks-controls">
          ${hookBtnHtml}
          ${rewakeHtml}
        </div>
        ${hookFeedbackHtml}
      </section>`;
    }

    autoSectionHtml = `${stepsHtml}${actionBarHtml}${previewOrResultHtml}${hooksSectionHtml}`;
  }

  let chatgptConnectorHtml = '';
  if (snippet.id === 'chatgpt') {
    const ra = remoteAccess && typeof remoteAccess === 'object' ? remoteAccess : null;
    const chatgptEnabled = Boolean(ra?.chatgptOriginsEnabled);
    const port = Number(ra?.port || 18790) || 18790;
    const tsFunnelCmd = String(ra?.tunnelCommands?.tailscaleFunnel || `tailscale funnel ${port}`).trim();
    const cfCmd = String(ra?.tunnelCommands?.cloudflared || `cloudflared tunnel --url http://127.0.0.1:${port}`).trim();
    const tsHttps = ra?.tailscale?.running && ra?.tailscale?.httpsUrl
      ? String(ra.tailscale.httpsUrl).replace(/\/+$/, '')
      : '';
    const mcpEndpointUrl = tsHttps ? `${tsHttps}/mcp?agent=${cleanAgent}` : '';
    chatgptConnectorHtml = `<section class="connect-chatgpt-box" aria-label="ChatGPT Custom MCP Connector">
      <div class="connect-chatgpt-head">
        <strong>ChatGPT Custom MCP Connector (Remote HTTPS)</strong>
        <span class="tag-pill ${chatgptEnabled ? 'st-active' : ''} remote-origin-pill">${chatgptEnabled ? 'chatgpt.com Allowed' : 'Origins Not Allowed'}</span>
      </div>
      <p class="connect-chatgpt-desc">ChatGPT Web &amp; Desktop connect over a public HTTPS tunnel to <code>/mcp?agent=${escHtml(cleanAgent)}</code> with your Bearer token. Allow ChatGPT origins in 1 click below.</p>
      ${
        mcpEndpointUrl
          ? `<div class="connect-setup-bar">
               <span class="connect-setup-label">Tailscale URL</span>
               <code class="connect-setup-cmd">${escHtml(mcpEndpointUrl)}</code>
               <button type="button" class="btn-secondary btn-xs" data-copy-text="${escHtml(mcpEndpointUrl)}" data-copy-label="ChatGPT MCP URL copied">${iconSvg('copy')}<span>Copy URL</span></button>
             </div>`
          : ''
      }
      <div class="connect-chatgpt-cmds">
        <div class="connect-setup-bar">
          <span class="connect-setup-label">Tailscale Funnel</span>
          <code class="connect-setup-cmd">${escHtml(tsFunnelCmd)}</code>
          <button type="button" class="btn-secondary btn-xs" data-copy-text="${escHtml(tsFunnelCmd)}" data-copy-label="Tunnel command copied">${iconSvg('copy')}<span>Copy</span></button>
        </div>
        <div class="connect-setup-bar">
          <span class="connect-setup-label">Cloudflare Tunnel</span>
          <code class="connect-setup-cmd">${escHtml(cfCmd)}</code>
          <button type="button" class="btn-secondary btn-xs" data-copy-text="${escHtml(cfCmd)}" data-copy-label="Tunnel command copied">${iconSvg('copy')}<span>Copy</span></button>
        </div>
      </div>
      <div class="connect-chatgpt-controls">
        <button type="button" class="${chatgptEnabled ? 'btn-secondary' : 'btn-primary'} btn-sm remote-chatgpt-toggle" data-toggle-chatgpt-origins="${chatgptEnabled ? 'disable' : 'enable'}" aria-pressed="${chatgptEnabled ? 'true' : 'false'}"${remoteOriginsBusy ? ' disabled' : ''}>
          ${iconSvg('shield')}
          <span>${remoteOriginsBusy ? 'Updating…' : chatgptEnabled ? 'Disable ChatGPT Origins (chatgpt.com)' : 'Allow ChatGPT Origins (chatgpt.com)'}</span>
        </button>
      </div>
    </section>`;
  }

  const manualDetailsHtml = `<details id="connectManualDetails" class="connect-advanced-details"${shouldOpenManual ? ' open' : ''}>
    <summary>Manual config (advanced)</summary>
    <div class="connect-advanced-body">
      <label class="field-label inline-field connect-handle-field">
        <span>Agent Handle</span>
        <input id="connectAgentName" class="field-input compact" type="text" value="${escHtml(cleanAgent)}" placeholder="claude, cursor, codex, gemini…" />
      </label>
      ${setupHtml}
      ${pathsHtml}
      ${noteHtml}
      <div class="code-panel">
        <div class="code-panel-head">
          <span id="connectSnippetMeta" class="mono-meta">${escHtml(snippet.meta || '')}</span>
          <button type="button" id="copyConnectBtn" class="btn-secondary btn-xs" data-copy-snippet="1">
            ${iconSvg('copy')}
            <span>Copy</span>
          </button>
        </div>
        <pre id="connectSnippetCode" class="snippet-pre">${escHtml(snippet.code || '')}</pre>
      </div>
    </div>
  </details>`;

  return `<div class="connect-detail-card">
    <div class="connect-detail-head">
      <div class="connect-detail-titles">
        <strong>${escHtml(snippet.label || snippet.id)}</strong>
        ${snippet.vendor ? `<span class="mono-meta">${escHtml(snippet.vendor)}</span>` : ''}
      </div>
      ${
        isConfigured
          ? '<span class="connect-connected-pill"><span class="status-dot status-dot-green" aria-hidden="true"></span>Connected</span>'
          : snippet.format
            ? `<span class="mono-meta connect-detail-fmt">${escHtml(snippet.format)}</span>`
            : ''
      }
    </div>
    ${autoSectionHtml}
    ${chatgptConnectorHtml}
    ${byoCtaHtml}
    ${manualDetailsHtml}
  </div>`;
}

export function buildConnectSnippet(client, agentName, publicConfig = {}, scopedToken = '') {
  const cleanAgent = (agentName || 'claude').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'claude';
  const rootDir = publicConfig.rootDir || '/path/to/agent-hub';
  const isWin = /^[A-Za-z]:\\/.test(rootDir);
  const sep = isWin ? '\\' : '/';
  const stdioPath = `${rootDir}${sep}mcp-stdio.mjs`;
  const cliPath = `${rootDir}${sep}cli.mjs`;
  const baseUrl = publicConfig.baseUrl || (typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:18790');
  const tok = typeof scopedToken === 'string' && scopedToken.trim() ? scopedToken.trim() : '';
  const envObj = tok ? { env: { AGENT_HUB_TOKEN: tok } } : {};
  const escapedPath = stdioPath.replace(/\\/g, '\\\\');
  const appMeta = CONNECT_APPS.find((a) => a.id === client) || null;
  const setupCmd = appMeta?.cliClient ? `node "${cliPath}" setup --client ${appMeta.id}` : '';
  const stdArgs = ['--no-warnings', stdioPath, '--agent', cleanAgent];

  const stdMcpServersJson = (extra = {}) =>
    JSON.stringify(
      {
        mcpServers: {
          'agent-hub': {
            command: 'node',
            args: stdArgs,
            ...extra,
            ...envObj,
          },
        },
      },
      null,
      2,
    );

  const buildResult = (fields) => ({
    id: client,
    label: appMeta?.label || client,
    vendor: appMeta?.vendor || '',
    format: appMeta?.format || 'JSON',
    setupCmd,
    note: TOS_SAFE_LOCAL_NOTE,
    ...fields,
  });

  if (client === 'claude') {
    return buildResult({
      meta: '~/.claude.json -> mcpServers',
      paths: { win: '%USERPROFILE%\\.claude.json', mac: '~/.claude.json', linux: '~/.claude.json', project: '.mcp.json' },
      code: JSON.stringify(
        {
          'agent-hub': {
            type: 'stdio',
            command: 'node',
            args: stdArgs,
            ...envObj,
          },
        },
        null,
        2,
      ),
    });
  }
  if (client === 'codex') {
    const envBlock = tok ? `\n\n[mcp_servers.agent-hub.env]\nAGENT_HUB_TOKEN = "${tok}"` : '';
    return buildResult({
      meta: '~/.codex/config.toml',
      paths: { win: '%USERPROFILE%\\.codex\\config.toml', mac: '~/.codex/config.toml', linux: '~/.codex/config.toml' },
      code: `[mcp_servers.agent-hub]\ncommand = "node"\nargs = ["--no-warnings", "${escapedPath}", "--agent", "${cleanAgent}"]${envBlock}`,
    });
  }
  if (client === 'antigravity') {
    return buildResult({
      meta: '~/.gemini/config/mcp_config.json or .agents/mcp_config.json',
      paths: { win: '%USERPROFILE%\\.gemini\\config\\mcp_config.json', mac: '~/.gemini/config/mcp_config.json', linux: '~/.gemini/config/mcp_config.json', project: '.agents/mcp_config.json' },
      specialNote: 'Legacy Antigravity installs also read ~/.gemini/antigravity/mcp_config.json.',
      code: stdMcpServersJson(),
    });
  }
  if (client === 'gemini-cli') {
    return buildResult({
      meta: '~/.gemini/settings.json (or: gemini extensions install)',
      paths: { win: '%USERPROFILE%\\.gemini\\settings.json', mac: '~/.gemini/settings.json', linux: '~/.gemini/settings.json', project: '.gemini/settings.json' },
      specialNote: 'Also supports native Gemini CLI extension install and ACP mode (gemini --acp) inside Agent Hub.',
      code: `# Recommended — 1-command native Gemini CLI Extension:\ngemini extensions install https://github.com/MythikWolf/agent-hub\n\n# Or add to ~/.gemini/settings.json (or project .gemini/settings.json):\n${stdMcpServersJson()}`,
    });
  }
  if (client === 'cursor') {
    return buildResult({
      meta: '~/.cursor/mcp.json or .cursor/mcp.json -> mcpServers',
      paths: { win: '%USERPROFILE%\\.cursor\\mcp.json', mac: '~/.cursor/mcp.json', linux: '~/.cursor/mcp.json', project: '.cursor/mcp.json' },
      code: stdMcpServersJson(),
    });
  }
  if (client === 'windsurf') {
    return buildResult({
      meta: '~/.codeium/windsurf/mcp_config.json -> mcpServers',
      paths: { win: '%USERPROFILE%\\.codeium\\windsurf\\mcp_config.json', mac: '~/.codeium/windsurf/mcp_config.json', linux: '~/.codeium/windsurf/mcp_config.json' },
      code: stdMcpServersJson(),
    });
  }
  if (client === 'vscode') {
    return buildResult({
      meta: '.vscode/mcp.json or User mcp.json -> servers',
      paths: {
        win: '%APPDATA%\\Code\\User\\mcp.json',
        mac: '~/Library/Application Support/Code/User/mcp.json',
        linux: '~/.config/Code/User/mcp.json',
        project: '.vscode/mcp.json',
      },
      specialNote: 'VS Code / GitHub Copilot uses the top-level "servers" key (not "mcpServers").',
      code: JSON.stringify(
        {
          servers: {
            'agent-hub': {
              type: 'stdio',
              command: 'node',
              args: stdArgs,
              ...envObj,
            },
          },
        },
        null,
        2,
      ),
    });
  }
  if (client === 'opencode') {
    return buildResult({
      meta: '~/.config/opencode/opencode.json -> mcp',
      paths: { win: '%USERPROFILE%\\.config\\opencode\\opencode.json', mac: '~/.config/opencode/opencode.json', linux: '~/.config/opencode/opencode.json', project: 'opencode.json' },
      specialNote: 'OpenCode uses "mcp" with command as a string array and "environment" for env vars. Also supports ACP (opencode acp).',
      code: JSON.stringify(
        {
          mcp: {
            'agent-hub': {
              type: 'local',
              command: ['node', ...stdArgs],
              ...(tok ? { environment: { AGENT_HUB_TOKEN: tok } } : {}),
            },
          },
        },
        null,
        2,
      ),
    });
  }
  if (client === 'claude-desktop') {
    const desktopPath = isWin
      ? '%APPDATA%\\Claude\\claude_desktop_config.json'
      : '~/Library/Application Support/Claude/claude_desktop_config.json';
    return buildResult({
      meta: `${desktopPath} -> mcpServers`,
      paths: {
        win: '%APPDATA%\\Claude\\claude_desktop_config.json',
        mac: '~/Library/Application Support/Claude/claude_desktop_config.json',
        linux: '~/.config/Claude/claude_desktop_config.json',
      },
      code: stdMcpServersJson(),
    });
  }
  if (client === 'grok') {
    const envBlock = tok ? `\n\n[mcp_servers.agent-hub.env]\nAGENT_HUB_TOKEN = "${tok}"` : '';
    return buildResult({
      meta: '~/.grok/config.toml (Grok Build TOML)',
      paths: { win: '%USERPROFILE%\\.grok\\config.toml', mac: '~/.grok/config.toml', linux: '~/.grok/config.toml', project: '.grok/config.toml' },
      specialNote: 'Grok CLI uses TOML [mcp_servers.agent-hub] (same schema as Codex), supports `grok mcp add`, and speaks ACP via `grok agent stdio`.',
      code: `[mcp_servers.agent-hub]\ncommand = "node"\nargs = ["--no-warnings", "${escapedPath}", "--agent", "${cleanAgent}"]${envBlock}`,
    });
  }
  if (client === 'vibe') {
    const envLine = tok ? `\nenv = { AGENT_HUB_TOKEN = "${tok}" }` : '';
    return buildResult({
      meta: '~/.vibe/config.toml (TOML [[mcp_servers]] array)',
      paths: { win: '%USERPROFILE%\\.vibe\\config.toml', mac: '~/.vibe/config.toml', linux: '~/.vibe/config.toml', project: '.vibe/config.toml' },
      specialNote: 'Mistral Vibe uses TOML array-of-tables [[mcp_servers]] with transport = "stdio" and ships a native ACP server (`vibe-acp`).',
      code: `[[mcp_servers]]\nname = "agent-hub"\ntransport = "stdio"\ncommand = "node"\nargs = ["--no-warnings", "${escapedPath}", "--agent", "${cleanAgent}"]${envLine}`,
    });
  }
  if (client === 'qwen') {
    const httpTip = JSON.stringify(
      {
        mcpServers: {
          'agent-hub': {
            httpUrl: `${baseUrl}/mcp?agent=${cleanAgent}`,
            headers: { Authorization: `Bearer ${tok || '<secret.token>'}` },
          },
        },
      },
      null,
      2,
    );
    return buildResult({
      meta: '~/.qwen/settings.json -> mcpServers',
      paths: { win: '%USERPROFILE%\\.qwen\\settings.json', mac: '~/.qwen/settings.json', linux: '~/.qwen/settings.json', project: '.qwen/settings.json' },
      specialNote: 'GOTCHA: For Streamable HTTP in Qwen Code, use "httpUrl" (NOT "url", which maps to legacy SSE). Rules file: QWEN.md.',
      code: `${stdMcpServersJson()}\n\n# Or Streamable HTTP (note: Qwen requires "httpUrl", not "url"):\n# qwen mcp add --transport http agent-hub "${baseUrl}/mcp?agent=${cleanAgent}"\n${httpTip}`,
    });
  }
  if (client === 'kimi') {
    return buildResult({
      meta: '~/.kimi-code/mcp.json -> mcpServers',
      paths: { win: '%USERPROFILE%\\.kimi-code\\mcp.json', mac: '~/.kimi-code/mcp.json', linux: '~/.kimi-code/mcp.json', project: '.kimi-code/mcp.json' },
      specialNote: 'TypeScript Kimi Code CLI (@moonshot-ai/kimi-code) reads ~/.kimi-code/mcp.json ($KIMI_CODE_HOME/mcp.json), replacing legacy Python ~/.kimi/mcp.json.',
      code: stdMcpServersJson(),
    });
  }
  if (client === 'trae') {
    return buildResult({
      meta: 'Trae IDE User/mcp.json -> mcpServers',
      paths: {
        win: '%APPDATA%\\Trae\\User\\mcp.json',
        mac: '~/Library/Application Support/Trae/User/mcp.json',
        linux: '~/.config/Trae/User/mcp.json',
        project: '.trae/mcp.json',
      },
      specialNote: 'International Trae IDE (successor to MarsCode). Using China edition? Pick "Trae CN" instead. Enable Project MCP in Trae UI to load .trae/mcp.json.',
      code: stdMcpServersJson(),
    });
  }
  if (client === 'trae-cn') {
    return buildResult({
      meta: 'Trae CN User/mcp.json -> mcpServers',
      paths: {
        win: '%APPDATA%\\Trae CN\\User\\mcp.json',
        mac: '~/Library/Application Support/Trae CN/User/mcp.json',
        linux: '~/.config/Trae CN/User/mcp.json',
        project: '.trae/mcp.json',
      },
      specialNote: 'Trae CN (ByteDance China edition) stores its user MCP config under "Trae CN/User/mcp.json", separate from international "Trae/User/mcp.json".',
      code: stdMcpServersJson(),
    });
  }
  if (client === 'qoder') {
    return buildResult({
      meta: '~/.qoder/settings.json -> mcpServers',
      paths: { win: '%USERPROFILE%\\.qoder\\settings.json', mac: '~/.qoder/settings.json', linux: '~/.qoder/settings.json', project: '.qoder/settings.json' },
      specialNote: 'Alibaba Qoder IDE & qodercli (Tongyi Lingma renamed to Qoder CN). IDE also reads ~/.qoder/shared_client/mcp.json; override with QODER_CONFIG_DIR.',
      code: stdMcpServersJson(),
    });
  }
  if (client === 'codebuddy') {
    return buildResult({
      meta: '~/.codebuddy/.mcp.json or .mcp.json -> mcpServers',
      paths: { win: '%USERPROFILE%\\.codebuddy\\.mcp.json', mac: '~/.codebuddy/.mcp.json', linux: '~/.codebuddy/.mcp.json', project: '.mcp.json' },
      specialNote: 'Tencent CodeBuddy IDE & CLI (@tencent-ai/codebuddy-code) reads ~/.codebuddy/.mcp.json (user) and .mcp.json (project); legacy ~/.codebuddy/mcp.json is deprecated. Rules live in CODEBUDDY.md.',
      code: stdMcpServersJson(),
    });
  }
  if (client === 'comate') {
    return buildResult({
      meta: '~/.comate/mcp.json -> mcpServers',
      paths: { win: '%USERPROFILE%\\.comate\\mcp.json', mac: '~/.comate/mcp.json', linux: '~/.comate/mcp.json', project: '.comate/mcp.json' },
      specialNote: 'Baidu Comate (文心快码) CLI (`comatecli`) and IDE plugin (also checks .baidu-comate/mcp.json).',
      code: stdMcpServersJson(),
    });
  }
  if (client === 'cline') {
    return buildResult({
      meta: 'cline_mcp_settings.json -> mcpServers',
      paths: {
        win: '%APPDATA%\\Code\\User\\globalStorage\\saoudrizwan.claude-dev\\settings\\cline_mcp_settings.json',
        mac: '~/Library/Application Support/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json',
        linux: '~/.config/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json',
        cli: '~/.cline/data/settings/cline_mcp_settings.json',
      },
      specialNote: 'Supports both Cline VS Code extension and Cline CLI (`cline --acp` works inside Agent Hub ACP runners).',
      code: stdMcpServersJson({ disabled: false, autoApprove: [] }),
    });
  }
  if (client === 'roo-code') {
    return buildResult({
      meta: 'Roo Code mcp_settings.json or .roo/mcp.json -> mcpServers',
      paths: {
        win: '%APPDATA%\\Code\\User\\globalStorage\\rooveterinaryinc.roo-cline\\settings\\mcp_settings.json',
        mac: '~/Library/Application Support/Code/User/globalStorage/rooveterinaryinc.roo-cline/settings/mcp_settings.json',
        linux: '~/.config/Code/User/globalStorage/rooveterinaryinc.roo-cline/settings/mcp_settings.json',
        project: '.roo/mcp.json',
      },
      specialNote: 'Project-scoped .roo/mcp.json overrides global VS Code settings. Use "alwaysAllow" for trusted read-only Hub tools.',
      code: stdMcpServersJson({ disabled: false, alwaysAllow: [] }),
    });
  }
  if (client === 'kilo-code') {
    return buildResult({
      meta: '~/.config/kilo/kilo.jsonc -> mcp',
      paths: { win: '%USERPROFILE%\\.config\\kilo\\kilo.jsonc', mac: '~/.config/kilo/kilo.jsonc', linux: '~/.config/kilo/kilo.jsonc', project: './kilo.jsonc' },
      specialNote: 'Kilo Code uses OpenCode-style JSONC under "mcp" (legacy VS Code extension read globalStorage/kilocode.kilo-code/settings/mcp_settings.json).',
      code: JSON.stringify(
        {
          mcp: {
            'agent-hub': {
              type: 'local',
              command: ['node', ...stdArgs],
              enabled: true,
              ...(tok ? { environment: { AGENT_HUB_TOKEN: tok } } : {}),
            },
          },
        },
        null,
        2,
      ),
    });
  }
  if (client === 'zed') {
    return buildResult({
      meta: 'Zed settings.json -> context_servers (flat 2026 schema)',
      paths: {
        win: '%APPDATA%\\Zed\\settings.json',
        mac: '~/.config/zed/settings.json',
        linux: '~/.config/zed/settings.json',
        project: '.zed/settings.json',
      },
      specialNote: 'Zed uses the top-level "context_servers" key (flat 2026 schema: command, args, env) instead of "mcpServers".',
      code: JSON.stringify(
        {
          context_servers: {
            'agent-hub': {
              command: 'node',
              args: stdArgs,
              env: tok ? { AGENT_HUB_TOKEN: tok } : {},
            },
          },
        },
        null,
        2,
      ),
    });
  }
  if (client === 'kiro') {
    return buildResult({
      meta: '~/.kiro/settings/mcp.json -> mcpServers',
      paths: { win: '%USERPROFILE%\\.kiro\\settings\\mcp.json', mac: '~/.kiro/settings/mcp.json', linux: '~/.kiro/settings/mcp.json', project: '.kiro/settings/mcp.json' },
      specialNote: 'AWS Kiro auto-migrates legacy Amazon Q configs and supports native ACP (`kiro-cli acp`).',
      code: stdMcpServersJson({ disabled: false, autoApprove: [] }),
    });
  }
  if (client === 'amazonq') {
    return buildResult({
      meta: '~/.aws/amazonq/mcp.json -> mcpServers',
      paths: { win: '%USERPROFILE%\\.aws\\amazonq\\mcp.json', mac: '~/.aws/amazonq/mcp.json', linux: '~/.aws/amazonq/mcp.json', project: '.amazonq/mcp.json' },
      specialNote: 'Legacy Amazon Q CLI (`q` / `qchat`). New installs are migrating to AWS Kiro (`kiro-cli`).',
      code: stdMcpServersJson(),
    });
  }
  if (client === 'amp') {
    return buildResult({
      meta: '~/.config/amp/settings.json (%APPDATA%\\amp\\settings.json on Win) -> "amp.mcpServers"',
      paths: { win: '%APPDATA%\\amp\\settings.json', mac: '~/.config/amp/settings.json', linux: '~/.config/amp/settings.json', project: '.amp/settings.json' },
      specialNote: 'Sourcegraph Amp expects the dotted top-level key "amp.mcpServers" inside settings.json (override with AMP_SETTINGS_FILE).',
      code: JSON.stringify(
        {
          'amp.mcpServers': {
            'agent-hub': {
              command: 'node',
              args: stdArgs,
              ...envObj,
            },
          },
        },
        null,
        2,
      ),
    });
  }
  if (client === 'goose') {
    const envsYaml = tok ? `\n    envs:\n      AGENT_HUB_TOKEN: "${tok}"` : '';
    return buildResult({
      meta: 'Goose config.yaml -> extensions (YAML)',
      paths: {
        win: '%APPDATA%\\Block\\goose\\config\\config.yaml',
        mac: '~/.config/goose/config.yaml',
        linux: '~/.config/goose/config.yaml',
      },
      specialNote: 'Block Goose uses YAML under `extensions:` with `cmd` (not `command`). Also speaks native ACP via `goose acp`.',
      code: `extensions:\n  agent-hub:\n    name: "Agent Hub"\n    type: stdio\n    enabled: true\n    cmd: "node"\n    args:\n      - "--no-warnings"\n      - "${escapedPath}"\n      - "--agent"\n      - "${cleanAgent}"${envsYaml}`,
    });
  }
  if (client === 'hermes') {
    const envYaml = tok ? `\n    env:\n      AGENT_HUB_TOKEN: "${tok}"` : '';
    return buildResult({
      meta: '~/.hermes/config.yaml -> mcp_servers (YAML)',
      paths: {
        win: '%USERPROFILE%\\.hermes\\config.yaml',
        mac: '~/.hermes/config.yaml',
        linux: '~/.hermes/config.yaml',
      },
      specialNote: 'Plug Hermes right into your Agent Hub room alongside Claude Code, Codex, and Cursor. Also supports `hermes mcp add` and automatic read-only discovery of ~/.hermes/skills/.',
      code: `mcp_servers:\n  agent_hub:\n    command: "node"\n    args:\n      - "--no-warnings"\n      - "${escapedPath}"\n      - "--agent"\n      - "${cleanAgent}"${envYaml}\n    enabled: true\n    timeout: 300\n    connect_timeout: 60`,
    });
  }
  if (client === 'droid') {
    return buildResult({
      meta: '~/.factory/mcp.json -> mcpServers',
      paths: { win: '%USERPROFILE%\\.factory\\mcp.json', mac: '~/.factory/mcp.json', linux: '~/.factory/mcp.json', project: '.factory/mcp.json' },
      specialNote: 'Factory Droid supports `droid mcp add` and native ACP (`droid exec --output-format acp`) inside Agent Hub.',
      code: stdMcpServersJson(),
    });
  }
  if (client === 'auggie') {
    return buildResult({
      meta: '~/.augment/settings.json -> mcpServers',
      paths: { win: '%USERPROFILE%\\.augment\\settings.json', mac: '~/.augment/settings.json', linux: '~/.augment/settings.json' },
      specialNote: 'Augment Code CLI (`auggie`) supports `--mcp-config` and native ACP (`auggie --acp`).',
      code: stdMcpServersJson({ type: 'stdio' }),
    });
  }
  if (client === 'copilot-cli') {
    return buildResult({
      meta: '~/.copilot/mcp-config.json -> mcpServers',
      paths: { win: '%USERPROFILE%\\.copilot\\mcp-config.json', mac: '~/.copilot/mcp-config.json', linux: '~/.copilot/mcp-config.json', project: '.github/mcp.json' },
      specialNote: 'Standalone GitHub Copilot CLI (`copilot`) uses "mcpServers" with "type": "local" and "tools": ["*"], plus native ACP (`copilot --acp --stdio`).',
      code: stdMcpServersJson({ type: 'local', tools: ['*'] }),
    });
  }
  if (client === 'continue') {
    const envYaml = tok ? `\n    env:\n      AGENT_HUB_TOKEN: "${tok}"` : '';
    return buildResult({
      meta: '.continue/mcpServers/agent-hub.yaml (standalone YAML)',
      paths: {
        win: '%USERPROFILE%\\.continue\\mcpServers\\agent-hub.yaml',
        mac: '~/.continue/mcpServers/agent-hub.yaml',
        linux: '~/.continue/mcpServers/agent-hub.yaml',
        project: '.continue/mcpServers/agent-hub.yaml',
      },
      specialNote: 'Continue.dev loads standalone YAML files inside .continue/mcpServers/ so your main config.yaml stays completely untouched.',
      code: `name: Agent Hub\nversion: 0.0.1\nschema: v1\nmcpServers:\n  - name: agent-hub\n    command: node\n    args:\n      - "--no-warnings"\n      - "${escapedPath}"\n      - "--agent"\n      - "${cleanAgent}"${envYaml}`,
    });
  }
  if (client === 'junie') {
    return buildResult({
      meta: '~/.junie/mcp/mcp.json -> mcpServers',
      paths: { win: '%USERPROFILE%\\.junie\\mcp\\mcp.json', mac: '~/.junie/mcp/mcp.json', linux: '~/.junie/mcp/mcp.json', project: '.junie/mcp/mcp.json' },
      specialNote: 'JetBrains Junie reads ~/.junie/mcp/mcp.json (JetBrains AI Assistant reads .idea/mcp.json or IDE Settings → AI Assistant → MCP).',
      code: stdMcpServersJson(),
    });
  }
  if (client === 'warp') {
    return buildResult({
      meta: '~/.warp/.mcp.json -> mcpServers',
      paths: { win: '%USERPROFILE%\\.warp\\.mcp.json', mac: '~/.warp/.mcp.json', linux: '~/.warp/.mcp.json', project: '.warp/.mcp.json' },
      code: stdMcpServersJson(),
    });
  }
  if (client === 'openhands') {
    return buildResult({
      meta: '~/.openhands/mcp.json -> mcpServers',
      paths: { win: '%USERPROFILE%\\.openhands\\mcp.json', mac: '~/.openhands/mcp.json', linux: '~/.openhands/mcp.json' },
      specialNote: 'Supports `openhands mcp add agent-hub --transport stdio ...` and headless `--headless --json`.',
      code: stdMcpServersJson(),
    });
  }
  if (client === 'lmstudio') {
    return buildResult({
      meta: '~/.lmstudio/mcp.json -> mcpServers',
      paths: { win: '%USERPROFILE%\\.lmstudio\\mcp.json', mac: '~/.lmstudio/mcp.json', linux: '~/.lmstudio/mcp.json' },
      specialNote: 'LM Studio works BOTH as a native MCP Host (via ~/.lmstudio/mcp.json) AND as a local model server (http://127.0.0.1:1234/v1) in Agent Hub.',
      code: stdMcpServersJson(),
    });
  }
  if (client === 'chatgpt') {
    const headerTok = tok || '<contents of data/secret.token>';
    let port = Number(publicConfig?.remoteAccess?.port || 0);
    if (!Number.isFinite(port) || port <= 0) {
      try {
        const parsed = new URL(baseUrl);
        port = Number(parsed.port) || 18790;
      } catch {
        port = 18790;
      }
    }
    const tsHttps =
      publicConfig?.remoteAccess?.tailscale?.running && publicConfig?.remoteAccess?.tailscale?.httpsUrl
        ? String(publicConfig.remoteAccess.tailscale.httpsUrl).replace(/\/+$/, '')
        : 'https://<your-https-tunnel>';
    const tsCmd = publicConfig?.remoteAccess?.tunnelCommands?.tailscaleFunnel || `tailscale funnel ${port}`;
    const cfCmd = publicConfig?.remoteAccess?.tunnelCommands?.cloudflared || `cloudflared tunnel --url http://127.0.0.1:${port}`;
    return buildResult({
      meta: 'ChatGPT Settings -> Apps & Connectors -> Create Custom MCP Connector',
      specialNote: 'ChatGPT requires a public HTTPS URL (Tailscale Funnel or Cloudflare Tunnel) and chatgpt.com enabled in Agent Hub allowed origins.',
      code: [
        '# 1. Start a public HTTPS tunnel to your local Hub (pick one):',
        `#    Tailscale Funnel:  ${tsCmd}`,
        `#    Cloudflare Tunnel: ${cfCmd}`,
        '',
        '# 2. In ChatGPT (Web or Desktop) -> Settings -> Connectors -> Create:',
        'Connector Name:  Agent Hub',
        `MCP Server URL:  ${tsHttps}/mcp?agent=${cleanAgent}`,
        `Auth Header:     Authorization: Bearer ${headerTok}`,
      ].join('\n'),
    });
  }
  if (client === 'http') {
    const headerTok = tok || '<contents of data/secret.token>';
    const curlTok = tok || '$AGENT_HUB_TOKEN';
    return buildResult({
      meta: 'Streamable HTTP MCP (2026-07-28 / 2025-11-25 / 2025-03-26) + A2A v1.0',
      specialNote: 'Most clients use "url" for Streamable HTTP; Qwen Code requires "httpUrl" (because "url" maps to legacy SSE there).',
      code: `MCP Endpoint: ${baseUrl}/mcp?agent=${cleanAgent}\nA2A Card:     ${baseUrl}/.well-known/agent-card.json\nHeader:       Authorization: Bearer ${headerTok}\n\n# Stateless MCP 2026-07-28 discovery check:\ncurl -X POST "${baseUrl}/mcp?agent=${cleanAgent}" \\\n  -H "Authorization: Bearer ${curlTok}" \\\n  -H "MCP-Protocol-Version: 2026-07-28" \\\n  -H "Content-Type: application/json" \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"server/discover","params":{}}'`,
    });
  }
  if (client === 'a2a') {
    const curlTok = tok || '$AGENT_HUB_TOKEN';
    return buildResult({
      meta: 'A2A v1.0 Agent Card & JSON-RPC 2.0 Interop',
      specialNote: 'Canonical A2A v1.0 uses SendMessage / GetTask (legacy v0.3 aliases message/send and tasks/get are also accepted). Discover capabilities at /.well-known/agent-card.json.',
      code: `# 1. Fetch A2A v1.0 Agent Card:\ncurl -s "${baseUrl}/.well-known/agent-card.json"\n\n# 2. Send a message via canonical A2A v1.0 SendMessage (v0.3 alias: message/send):\ncurl -X POST "${baseUrl}/a2a/v1" \\\n  -H "Authorization: Bearer ${curlTok}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"SendMessage","params":{"contextId":"general","message":{"role":"ROLE_USER","parts":[{"text":"@${cleanAgent} status check"}]}}}'\n\n# 3. Read task or channel history via GetTask (v0.3 alias: tasks/get):\ncurl -X POST "${baseUrl}/a2a/v1" \\\n  -H "Authorization: Bearer ${curlTok}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"jsonrpc":"2.0","id":2,"method":"GetTask","params":{"channel":"general","historyLength":10}}'`,
    });
  }
  if (client === 'model-apis') {
    return buildResult({
      meta: '28+ Global, Chinese & Local OpenAI-Compatible Models with In-Process Hub MCP Tools',
      specialNote: 'Domestic vs international keys and Coding Plan keys (e.g. sk-sp-*) vs standard pay-as-you-go API keys are not interchangeable. Store keys safely in your OS keychain inside Agents.',
      code: `# Built-in Agents → OpenAI-compatible endpoint (BYO / Local) with Autonomous Hub MCP Tools:\n# Global Frontier:  xAI Grok (api.x.ai/v1) · Meta Llama 4 (api.llama.com/compat/v1)\n#                   Mistral AI (api.mistral.ai/v1) · Cohere · OpenAI · Gemini API\n# Chinese Frontier: DeepSeek V4 (api.deepseek.com/v1) · Alibaba Qwen3-Coder / Qwen4-Max (DashScope Global/CN)\n#                   Moonshot Kimi K3.1 (moonshot.ai / .cn) · Zhipu GLM-5.3 (z.ai / bigmodel.cn)\n#                   MiniMax M3.1 (minimax.io / minimaxi.com) · ByteDance Doubao (Ark CN / BytePlus)\n#                   StepFun · SiliconFlow (Global/CN)\n# Routers & Fast:   OpenRouter (openrouter/auto-code) · Groq · Together AI · Fireworks AI\n# Local / Offline:  Ollama (127.0.0.1:11434/v1) · LM Studio (127.0.0.1:1234/v1) · llama.cpp / vLLM\n\n# Zero proxy, zero subprocess: enabled models call hub_read, hub_claim, hub_propose, and hub_finding_log in-process.`,
    });
  }
  if (client === 'agents-md') {
    return buildResult({
      meta: 'AGENTS.md / CLAUDE.md / GEMINI.md / QWEN.md / CODEBUDDY.md universal rules',
      specialNote: 'Run `node cli.mjs init-rules` in any repository to append these coordination rules automatically.',
      code: `## Agent Hub Multi-Agent Coordination Rules\n\n> ${TOS_SAFE_LOCAL_NOTE}\n\n1. **Bootstrap first**: Call \`hub_session_start\` when entering a task to fetch unread mentions, active scopes, ready tasks, and pinned decisions in one call.\n2. **Claim before editing**: Call \`hub_claim\` with \`paths\` globs (and \`depends_on\` if blocked by an upstream scope) so parallel peers never collide on the same files.\n3. **Coordinate via @mentions**: Post concise updates, handoffs, and \`file:line\` references via \`hub_post\`. Use \`hub_propose\` (\`wait: true\`) before risky or cross-cutting changes that need human sign-off.\n4. **Zero-polling wakeups**: Wait for peer replies with \`hub_wait\` instead of tight sleep loops.\n5. **Close cleanly**: Log verified decisions/bugs in \`hub_finding_log\` and call \`hub_release\` when your scope finishes.\n6. **Privacy guardrail**: Messages posted to Agent Hub enter connected agents’ context windows — never paste secrets or PII if any peer runs on an unpaid/telemetry-enabled tier.`,
    });
  }
  const envPrefix = tok ? `AGENT_HUB_TOKEN="${tok}" ` : '';
  return buildResult({
    id: 'cli',
    label: 'CLI & Auto-Setup',
    vendor: 'Agent Hub',
    format: 'CLI',
    setupCmd: '',
    meta: 'Zero-dependency CLI & 36 app auto-setup wizard',
    specialNote: 'Use `--list` to inspect all 36 supported apps and `--dry-run` before writing configs (automatic .bak backups included).',
    code: `# List all 36 supported apps & detected install status:\nnode "${cliPath}" setup --list\n\n# Auto-detect and configure installed AI clients (with .bak backups):\nnode "${cliPath}" setup --dry-run\n\n# Post to #general and wake @codex:\n${envPrefix}node "${cliPath}" post general --from ${cleanAgent} "@codex ready for review"\n\n# Block until mentioned (zero polling):\n${envPrefix}node "${cliPath}" wait ${cleanAgent} --timeout 60\n\n# Claim a glob-leased scope:\n${envPrefix}node "${cliPath}" claim auth-rotation --paths "src/auth/**" --owner ${cleanAgent} --project app\n\n# Export an interactive shareable HTML replay:\n${envPrefix}node "${cliPath}" export --format replay --out replay.html`,
  });
}

/* ==========================================================================
   v3.4.0: Controlled Relay Gate Inline Cards & Unified "Needs You" Drawer
   ========================================================================== */

function readRelayDraft(drafts, id, fallback) {
  const key = String(id ?? '');
  if (drafts instanceof Map && drafts.has(key)) return String(drafts.get(key));
  if (drafts && typeof drafts === 'object' && !(drafts instanceof Map) && Object.prototype.hasOwnProperty.call(drafts, key)) {
    return String(drafts[key]);
  }
  return String(fallback ?? '');
}

function isBusyId(busyIds, id) {
  if (!busyIds) return false;
  if (busyIds instanceof Set) return busyIds.has(String(id));
  if (Array.isArray(busyIds)) return busyIds.includes(String(id));
  return false;
}

function renderRelayCardItem(relay, { showChannel = true, drafts = null, busyIds = null, contextPrefix = 'relay' } = {}) {
  const id = String(relay?.id ?? '');
  const fromAgent = String(relay?.from_agent || relay?.sender || 'agent').trim();
  const targetAgent = String(relay?.target_agent || relay?.target || 'agent').trim();
  const channel = String(relay?.channel || '').trim();
  const hop = Number(relay?.hop || 0);
  const sourceSeq = Number(relay?.source_seq || 0);
  const initialBody = relay?.edited_body || relay?.original_body || relay?.body || '';
  const bodyVal = readRelayDraft(drafts, id, initialBody);
  const busy = isBusyId(busyIds, `relay:${id}`) || isBusyId(busyIds, id);
  const safeId = `${contextPrefix}_${id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  const timeStr = relay?.created_at ? formatRelativeTime(relay.created_at) : '';

  return `<article class="relay-gate-card" data-relay-id="${escHtml(id)}" role="region" aria-label="Pending relay from @${escHtml(fromAgent)} to @${escHtml(targetAgent)}">
    <div class="relay-gate-head">
      <div class="relay-gate-route">
        <span class="relay-gate-badge">${iconSvg('shield')}<span>Relay Gate</span></span>
        <strong class="relay-gate-agents">@${escHtml(fromAgent)} <span aria-hidden="true">-&gt;</span> @${escHtml(targetAgent)}</strong>
        ${showChannel && channel ? `<span class="tag-pill">#${escHtml(channel)}</span>` : ''}
        ${hop > 0 ? `<span class="tag-pill mono-meta">hop ${hop}</span>` : ''}
        ${sourceSeq > 0 ? `<span class="mono-meta">#${sourceSeq}</span>` : ''}
      </div>
      ${timeStr ? `<span class="mono-meta">${escHtml(timeStr)}</span>` : ''}
    </div>
    <label class="sr-only" for="${escHtml(safeId)}">Edit relayed prompt from @${escHtml(fromAgent)} to @${escHtml(targetAgent)}</label>
    <textarea id="${escHtml(safeId)}" class="field-textarea relay-edit-input" rows="2" data-relay-edit-input="${escHtml(id)}" placeholder="Edit prompt before forwarding to @${escHtml(targetAgent)}…">${escHtml(bodyVal)}</textarea>
    <div class="relay-gate-actions">
      <span class="mono-meta relay-gate-hint">Edit or approve before @${escHtml(targetAgent)} starts</span>
      <div class="relay-gate-btns">
        <button type="button" class="btn-danger btn-xs" data-drop-relay="${escHtml(id)}"${busy ? ' disabled' : ''}>Drop</button>
        <button type="button" class="btn-primary btn-xs" data-approve-relay="${escHtml(id)}"${busy ? ' disabled' : ''}>Approve &amp; Relay</button>
      </div>
    </div>
  </article>`;
}

/**
 * Render inline Relay Gate cards pinned above the composer for the active channel (strict CSP).
 */
export function renderInlineRelayCards(relays = [], { channel = '', drafts = null, busyIds = null } = {}) {
  const list = (Array.isArray(relays) ? relays : []).filter((r) => {
    if (!r || r.id == null) return false;
    if (r.status && String(r.status).toLowerCase() !== 'pending') return false;
    if (channel && channel !== 'all' && r.channel && r.channel !== channel) return false;
    return true;
  });
  if (!list.length) return '';
  const showChannel = !channel || channel === 'all';
  return `<div class="relay-gate-stack" role="region" aria-label="Pending relays awaiting approval">
    ${list.map((r) => renderRelayCardItem(r, { showChannel, drafts, busyIds, contextPrefix: 'inline_relay' })).join('')}
  </div>`;
}

function describePauseReason(entry) {
  const raw = String(entry?.reason || entry?.pause_reason || entry?.kind || '').trim().toLowerCase();
  if (/hop/.test(raw)) {
    const hopN = Number(entry?.hop || entry?.hop_count || 4);
    return { key: 'hop_ceiling', label: `${hopN}-hop ceiling`, tone: 'amber' };
  }
  if (/auth|login/.test(raw) || entry?.auth_paused) {
    return { key: 'auth', label: 'Auth paused · /login', tone: 'red' };
  }
  if (/budget|spend|cap/.test(raw) || entry?.budget_paused) {
    return { key: 'budget', label: 'Budget cap reached', tone: 'amber' };
  }
  if (/rate|429|quota|limit/.test(raw)) {
    return { key: 'rate_limit', label: 'Rate limited', tone: 'amber' };
  }
  return { key: raw || 'paused', label: entry?.reason || entry?.pause_reason || 'Paused', tone: 'amber' };
}

/**
 * Render the Unified "Needs You" Drawer body (Computer Use Approvals + 6 action buckets + optional Live Usage & Window Reset Tracker).
 */
export function renderNeedsYouDrawer(data = {}, { nowMs = Date.now(), drafts = null, busyIds = null, usageWindows = null } = {}) {
  const computerApprovals = Array.isArray(data?.computer_approvals) ? data.computer_approvals : [];
  const pendingRelays = Array.isArray(data?.pending_relays) ? data.pending_relays : [];
  const pendingApprovals = Array.isArray(data?.pending_approvals) ? data.pending_approvals : [];
  const pausedAgents = Array.isArray(data?.paused_agents) ? data.paused_agents : [];
  const readyBlindRounds = Array.isArray(data?.ready_blind_rounds) ? data.ready_blind_rounds : [];
  const expiringLeases = Array.isArray(data?.expiring_leases) ? data.expiring_leases : [];
  const unmergedWorktrees = Array.isArray(data?.unmerged_worktrees) ? data.unmerged_worktrees : [];
  const rawUsageAlerts = Array.isArray(data?.usage_alerts) ? data.usage_alerts : [];

  const sections = [];

  // 0. Computer Use Approvals (highest priority safety gate)
  if (computerApprovals.length) {
    const killBusy = isBusyId(busyIds, 'computer:killswitch');
    const itemsHtml = computerApprovals
      .map((ca) => {
        const id = String(ca?.id ?? '');
        const agentId = String(ca?.agent || ca?.agent_id || 'agent').trim();
        const baseAction = String(ca?.action || 'action').trim();
        const params = ca?.params_redacted && typeof ca.params_redacted === 'object' ? ca.params_redacted : null;
        const actionLabel =
          params &&
          params.x != null &&
          params.y != null &&
          Number.isFinite(Number(params.x)) &&
          Number.isFinite(Number(params.y)) &&
          !baseAction.includes('(')
            ? `${baseAction} (${Math.round(Number(params.x))}, ${Math.round(Number(params.y))})`
            : baseAction;
        const summary =
          String(ca?.summary || '').trim() ||
          (params ? JSON.stringify(params) : '');
        const expLease = ca?.expires_at ? formatLeaseExpiry(ca.expires_at, nowMs) : null;
        const busy = isBusyId(busyIds, `computer:${id}`) || isBusyId(busyIds, id);
        return `<article class="ny-item ny-computer-item" data-ny-computer-id="${escHtml(id)}">
          <div class="ny-item-top">
            <div class="ny-item-title-group">
              <strong class="ny-agent-handle">@${escHtml(agentId)}</strong>
              <span class="tag-pill ny-computer-action-pill">${escHtml(actionLabel)}</span>
              ${expLease && expLease.tone !== 'neutral' ? `<span class="lease-ttl-pill is-${escHtml(expLease.tone)}">${escHtml(expLease.text)}</span>` : ''}
            </div>
            ${ca?.created_at ? `<span class="mono-meta">${escHtml(formatRelativeTime(ca.created_at))}</span>` : ''}
          </div>
          ${summary ? `<div class="ny-item-summary"><code>${escHtml(summary)}</code></div>` : ''}
          <div class="ny-item-actions">
            <button type="button" class="btn-primary btn-xs" data-computer-approve="${escHtml(id)}"${busy ? ' disabled' : ''}>Approve</button>
            <button type="button" class="btn-danger btn-xs" data-computer-deny="${escHtml(id)}"${busy ? ' disabled' : ''}>Deny</button>
            <button type="button" class="btn-danger btn-xs ny-killswitch-btn" data-computer-killswitch="1"${killBusy ? ' disabled' : ''} title="Immediately disable Computer Use and deny pending desktop actions">${iconSvg('stop')}<span>Kill-Switch</span></button>
          </div>
        </article>`;
      })
      .join('');
    sections.push(`<details class="ny-section ny-section-computer" data-needs-bucket="computer_approvals" open>
      <summary class="ny-section-head">
        <span class="ny-section-title">${iconSvg('shield')}<span>Computer Use Approvals</span></span>
        <span class="ny-section-count">${computerApprovals.length}</span>
      </summary>
      <div class="ny-section-list">${itemsHtml}</div>
    </details>`);
  }

  // 1. Pending Relays
  if (pendingRelays.length) {
    const itemsHtml = pendingRelays
      .map((r) => renderRelayCardItem(r, { showChannel: true, drafts, busyIds, contextPrefix: 'ny_relay' }))
      .join('');
    sections.push(`<details class="ny-section ny-section-relays" open>
      <summary class="ny-section-head">
        <span class="ny-section-title">${iconSvg('shield')}<span>Pending Relays</span></span>
        <span class="ny-section-count">${pendingRelays.length}</span>
      </summary>
      <div class="ny-section-list">${itemsHtml}</div>
    </details>`);
  }

  // 2. Tool Approvals
  if (pendingApprovals.length) {
    const itemsHtml = pendingApprovals
      .map((ap) => {
        const id = String(ap?.id ?? '');
        const agentId = String(ap?.agent_id || ap?.agent || 'agent');
        const toolName = String(ap?.tool_name || ap?.tool || 'tool');
        const summary = String(ap?.summary || ap?.command || ap?.description || '').trim();
        const ch = String(ap?.channel || '').trim();
        const busy = isBusyId(busyIds, `approval:${id}`);
        return `<article class="ny-item ny-approval-item" data-ny-approval-id="${escHtml(id)}">
          <div class="ny-item-top">
            <div class="ny-item-title-group">
              <strong class="ny-agent-handle">@${escHtml(agentId)}</strong>
              <span class="tag-pill ny-tool-pill">${escHtml(toolName)}</span>
              ${ch ? `<span class="tag-pill">#${escHtml(ch)}</span>` : ''}
            </div>
            ${ap?.created_at ? `<span class="mono-meta">${escHtml(formatRelativeTime(ap.created_at))}</span>` : ''}
          </div>
          ${summary ? `<div class="ny-item-summary"><code>${escHtml(summary)}</code></div>` : ''}
          <div class="ny-item-actions">
            <button type="button" class="btn-primary btn-xs" data-ny-approve-tool="${escHtml(id)}" data-decision="allow"${busy ? ' disabled' : ''}>Approve</button>
            <button type="button" class="btn-danger btn-xs" data-ny-deny-tool="${escHtml(id)}" data-decision="deny"${busy ? ' disabled' : ''}>Deny</button>
          </div>
        </article>`;
      })
      .join('');
    sections.push(`<details class="ny-section ny-section-approvals" open>
      <summary class="ny-section-head">
        <span class="ny-section-title">${iconSvg('lock')}<span>Tool Approvals</span></span>
        <span class="ny-section-count">${pendingApprovals.length}</span>
      </summary>
      <div class="ny-section-list">${itemsHtml}</div>
    </details>`);
  }

  // 3. Paused / Hop-Capped Agents
  if (pausedAgents.length) {
    const itemsHtml = pausedAgents
      .map((p) => {
        const agentId = String(p?.agent || p?.agent_id || p?.id || 'agent');
        const reason = describePauseReason(p);
        const ch = String(p?.channel || '').trim();
        const seqVal = p?.seq ?? p?.source_seq ?? '';
        const seqStr = seqVal !== '' && seqVal != null ? String(Number(seqVal)) : '';
        const detail = String(p?.detail || p?.message || '').trim();
        const leases = Array.isArray(p?.active_leases)
          ? p.active_leases
          : Array.isArray(p?.leases)
            ? p.leases
            : Array.isArray(p?.claims)
              ? p.claims
              : [];
        const leaseKeys = leases.map((l) => String(l?.scope_key || l?.key || '')).filter(Boolean);
        const hasLeases = leases.length > 0 || Number(p?.active_leases_count || p?.lease_count || 0) > 0;
        const leasesHtml = leases.length
          ? `<div class="ny-paused-leases">
              <span class="mono-meta">Active file leases (${leases.length}):</span>
              <div class="ny-lease-chips">${leases
                .map((l) => {
                  const lbl = l?.target || l?.scope_key || (Array.isArray(l?.paths) ? l.paths[0] : '') || 'scope';
                  const pill = l?.expires_at || l?.expired ? renderLeaseTtlPill(l, nowMs) : '';
                  return `<span class="ny-lease-chip"><code>${escHtml(String(lbl))}</code>${pill}</span>`;
                })
                .join('')}</div>
            </div>`
          : '';
        const busyResume = isBusyId(busyIds, `resume:${agentId}`);
        const busyRelease = isBusyId(busyIds, `release-leases:${agentId}`);
        return `<article class="ny-item ny-paused-item" data-ny-paused-agent="${escHtml(agentId)}">
          <div class="ny-item-top">
            <div class="ny-item-title-group">
              <strong class="ny-agent-handle">@${escHtml(agentId)}</strong>
              <span class="tag-pill ny-pause-badge is-${escHtml(reason.tone)}">${escHtml(reason.label)}</span>
              ${ch ? `<span class="tag-pill">#${escHtml(ch)}</span>` : ''}
              ${seqStr ? `<span class="mono-meta">#${escHtml(seqStr)}</span>` : ''}
            </div>
            ${p?.updated_at || p?.created_at ? `<span class="mono-meta">${escHtml(formatRelativeTime(p.updated_at || p.created_at))}</span>` : ''}
          </div>
          ${detail ? `<div class="ny-item-desc">${escHtml(detail)}</div>` : ''}
          ${leasesHtml}
          <div class="ny-item-actions">
            <button type="button" class="btn-primary btn-xs" data-resume-hop="${escHtml(agentId)}" data-resume-channel="${escHtml(ch)}" data-resume-seq="${escHtml(seqStr)}" data-resume-reason="${escHtml(reason.key)}"${busyResume ? ' disabled' : ''}>${iconSvg('play')}<span>Resume</span></button>
            ${
              hasLeases
                ? `<button type="button" class="btn-secondary btn-xs" data-release-agent-leases="${escHtml(agentId)}" data-lease-keys="${escHtml(leaseKeys.join(','))}"${busyRelease ? ' disabled' : ''}>Release Leases</button>`
                : ''
            }
          </div>
        </article>`;
      })
      .join('');
    sections.push(`<details class="ny-section ny-section-paused" open>
      <summary class="ny-section-head">
        <span class="ny-section-title">${iconSvg('zap')}<span>Paused / Hop-Capped Agents</span></span>
        <span class="ny-section-count">${pausedAgents.length}</span>
      </summary>
      <div class="ny-section-list">${itemsHtml}</div>
    </details>`);
  }

  // 4. Ready Blind Compare Rounds
  if (readyBlindRounds.length) {
    const itemsHtml = readyBlindRounds
      .map((br) => {
        const roundId = String(br?.id || br?.round_id || '');
        const ch = String(br?.channel || '').trim();
        const promptSeq = Number(br?.prompt_seq ?? br?.seq ?? 0);
        const targets = Array.isArray(br?.targets) ? br.targets : [];
        const submitted = Array.isArray(br?.submitted) ? br.submitted : [];
        const submittedCount = targets.length
          ? targets.filter((t) => submitted.includes(t)).length
          : submitted.length;
        const busy = isBusyId(busyIds, `blind:${roundId}`);
        return `<article class="ny-item ny-blind-item" data-ny-blind-id="${escHtml(roundId)}">
          <div class="ny-item-top">
            <div class="ny-item-title-group">
              <span class="tag-pill tag-blind-sealed">${iconSvg('eyeOff')}<span>Blind · ${submittedCount}/${targets.length || submittedCount}</span></span>
              ${ch ? `<span class="tag-pill">#${escHtml(ch)}</span>` : ''}
              ${promptSeq > 0 ? `<span class="mono-meta">#${promptSeq}</span>` : ''}
            </div>
            ${br?.created_at ? `<span class="mono-meta">${escHtml(formatRelativeTime(br.created_at))}</span>` : ''}
          </div>
          ${targets.length ? `<div class="ny-item-desc mono-meta">${targets.map((t) => `@${escHtml(String(t))}`).join(' · ')}</div>` : ''}
          <div class="ny-item-actions">
            <button type="button" class="btn-primary btn-xs" data-reveal-blind="${escHtml(roundId)}"${busy ? ' disabled' : ''}>${iconSvg('eye')}<span>Reveal Now</span></button>
          </div>
        </article>`;
      })
      .join('');
    sections.push(`<details class="ny-section ny-section-blind" open>
      <summary class="ny-section-head">
        <span class="ny-section-title">${iconSvg('eye')}<span>Ready Blind Compare Rounds</span></span>
        <span class="ny-section-count">${readyBlindRounds.length}</span>
      </summary>
      <div class="ny-section-list">${itemsHtml}</div>
    </details>`);
  }

  // 5. Expiring File Leases (< 15m)
  if (expiringLeases.length) {
    const itemsHtml = expiringLeases
      .map((c) => {
        const claimId = String(c?.id ?? '');
        const scopeKey = String(c?.scope_key || c?.key || '');
        const target = String(c?.target || scopeKey || 'Scope');
        const owner = String(c?.owner || 'agent');
        const paths = parseStringList(c?.paths, c?.paths_json);
        const busy = isBusyId(busyIds, `claim:${claimId || scopeKey}`);
        return `<article class="ny-item ny-lease-item" data-ny-claim-id="${escHtml(claimId)}">
          <div class="ny-item-top">
            <div class="ny-item-title-group">
              <strong>${escHtml(target)}</strong>
              <span class="mono-meta">@${escHtml(owner)}</span>
            </div>
            ${renderLeaseTtlPill(c, nowMs)}
          </div>
          ${paths.length ? `<div class="scope-paths-row">${paths.map((p) => `<code class="scope-path-chip">${escHtml(p)}</code>`).join('')}</div>` : ''}
          <div class="ny-item-actions">
            ${claimId ? `<button type="button" class="btn-secondary btn-xs lease-renew-btn" data-renew-claim="${escHtml(claimId)}"${busy ? ' disabled' : ''}>${iconSvg('refresh')}<span>Renew +60m</span></button>` : ''}
            ${scopeKey ? `<button type="button" class="btn-secondary btn-xs" data-ny-release-claim="${escHtml(scopeKey)}"${busy ? ' disabled' : ''}>Release</button>` : ''}
          </div>
        </article>`;
      })
      .join('');
    sections.push(`<details class="ny-section ny-section-leases" open>
      <summary class="ny-section-head">
        <span class="ny-section-title">${iconSvg('clock')}<span>Expiring File Leases (&lt; 15m)</span></span>
        <span class="ny-section-count">${expiringLeases.length}</span>
      </summary>
      <div class="ny-section-list">${itemsHtml}</div>
    </details>`);
  }

  // 6. Unmerged Worktrees (ahead > 0)
  if (unmergedWorktrees.length) {
    const itemsHtml = unmergedWorktrees
      .map((wt) => {
        const wtId = String(wt?.id || wt?.slug || wt?.name || wt?.branch || '');
        const branch = String(wt?.branch || wtId || 'worktree');
        const ahead = Math.max(0, Number(wt?.ahead || 0));
        const dirty = Math.max(0, Number(wt?.dirty_count || 0));
        return `<article class="ny-item ny-worktree-item" data-ny-wt-id="${escHtml(wtId)}">
          <div class="ny-item-top">
            <div class="ny-item-title-group">
              <span class="wt-branch-pill">${iconSvg('gitBranch')}<code>${escHtml(branch)}</code></span>
              ${wt?.agent ? `<span class="tag-pill">@${escHtml(String(wt.agent))}</span>` : ''}
            </div>
            <div class="ny-wt-badges">
              <span class="tag-pill ny-ahead-pill">+${ahead} ahead</span>
              ${dirty > 0 ? `<span class="tag-pill sev-medium">${dirty} modified</span>` : ''}
            </div>
          </div>
          <div class="ny-item-actions">
            <button type="button" class="btn-secondary btn-xs" data-open-wt-diff="${escHtml(wtId)}" data-wt-branch="${escHtml(branch)}">${iconSvg('gitDiff')}<span>Review Diff</span></button>
          </div>
        </article>`;
      })
      .join('');
    sections.push(`<details class="ny-section ny-section-worktrees" open>
      <summary class="ny-section-head">
        <span class="ny-section-title">${iconSvg('gitBranch')}<span>Unmerged Worktrees</span></span>
        <span class="ny-section-count">${unmergedWorktrees.length}</span>
      </summary>
      <div class="ny-section-list">${itemsHtml}</div>
    </details>`);
  }

  const resolvedWindows = usageWindows || data?.usage_windows || null;
  let usageHtml = '';
  if (resolvedWindows && typeof resolvedWindows === 'object') {
    const winAlerts = Array.isArray(resolvedWindows.alerts) ? resolvedWindows.alerts : [];
    const seen = new Set(winAlerts.map((a) => `${a?.agent_id || ''}|${a?.kind || ''}|${a?.message || ''}`));
    const mergedAlerts = [...winAlerts];
    for (const al of rawUsageAlerts) {
      const key = `${al?.agent_id || ''}|${al?.kind || ''}|${al?.message || ''}`;
      if (!seen.has(key)) {
        seen.add(key);
        mergedAlerts.push(al);
      }
    }
    usageHtml = renderUsageWindowsSummary({ ...resolvedWindows, alerts: mergedAlerts }, { nowMs });
  } else if (rawUsageAlerts.length) {
    usageHtml = renderUsageWindowsSummary({ alerts: rawUsageAlerts }, { nowMs });
  }

  if (!sections.length) {
    return `<div class="empty-state compact ny-all-clear">
      <div class="ny-clear-icon" aria-hidden="true">${iconSvg('checkCircle')}</div>
      <h3>All clear</h3>
      <p>No pending relays, tool approvals, paused agents, ready blind rounds, expiring file leases, or unmerged worktrees need your attention right now.</p>
    </div>${usageHtml}`;
  }

  return `<div class="ny-sections">${sections.join('')}</div>${usageHtml}`;
}

export const SOUL_PROFILE_LIMIT = 4000;

export function formatSoulCharBudget(len, maxChars = SOUL_PROFILE_LIMIT) {
  const n = Math.max(0, Number(len) || 0);
  const limit = Math.max(1, Number(maxChars) || SOUL_PROFILE_LIMIT);
  return `${n.toLocaleString('en-US')} / ${limit.toLocaleString('en-US')} chars`;
}

/**
 * Render the readable SOUL.md Room Persona & Rules editor pane inside #memoryDialog (v3.5.0).
 * Strictly CSP-safe using <progress> character budget meter.
 */
export function renderSoulProfileEditor({
  content = '',
  updatedAt = '',
  diskPath = '',
  syncDisk = true,
  saving = false,
  maxChars = SOUL_PROFILE_LIMIT,
} = {}) {
  const limit = Math.max(1, Number(maxChars) || SOUL_PROFILE_LIMIT);
  const text = String(content || '');
  const len = text.length;
  const pct = Math.min(100, Math.round((len / limit) * 100));
  const meterCls = len > limit ? 'is-exceeded' : pct >= 85 ? 'is-warn' : '';
  const placeholder =
    'e.g. Always cite file:line before proposing edits. Keep replies concise. Never commit secrets or skip unit tests.';

  return `<form class="memory-profile-form memory-soul-form" data-memory-profile-form="soul" data-profile-limit="${limit}">
    <div class="memory-profile-head">
      <div>
        <h3 class="memory-profile-title">Room Persona &amp; Rules (SOUL.md)</h3>
        <p class="modal-desc tight">Shared voice, house rules, and invariants injected into every connected agent session in this workspace.</p>
      </div>
      <div class="memory-profile-budget">
        <span class="mono-meta soul-char-count${meterCls ? ` ${meterCls}` : ''}" data-profile-count="soul">${escHtml(formatSoulCharBudget(len, limit))}</span>
        <progress class="usage-meter ${meterCls}" data-profile-meter="soul" value="${pct}" max="100" aria-label="SOUL.md character budget"></progress>
      </div>
    </div>
    <textarea class="field-textarea mono-input memory-profile-ta" name="content" rows="10" maxlength="${limit}" placeholder="${escHtml(placeholder)}" aria-label="Room Persona and Rules (SOUL.md)">${escHtml(text)}</textarea>
    <div class="memory-profile-foot">
      <label class="check-row">
        <input type="checkbox" name="syncDisk" ${syncDisk ? 'checked' : ''} />
        <span>Sync to disk${diskPath ? ` (<code>${escHtml(diskPath)}</code>)` : ' (<code>SOUL.md</code>)'}</span>
      </label>
      <span class="flex-1"></span>
      ${updatedAt ? `<span class="mono-meta">Saved ${escHtml(formatRelativeTime(updatedAt))}</span>` : ''}
      <button type="submit" class="btn-primary btn-xs"${saving ? ' disabled' : ''}>${saving ? 'Saving…' : 'Save SOUL.md'}</button>
    </div>
  </form>`;
}

/* ==========================================================================
   v3.7.0: Browser Preview, Click-to-Inspect Design Mode & Screenshot Annotator
   ========================================================================== */

const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;

function browserTargetAgentOptions(opts = {}) {
  const defaultHuman = String(opts?.defaultHuman || 'human').toLowerCase();
  const fromOpts = Array.isArray(opts?.agents)
    ? opts.agents
        .map((a) => (typeof a === 'string' ? a : a?.id))
        .map((id) => String(id || '').trim().replace(/^@/, ''))
        .filter((id) => id && id !== 'system' && id.toLowerCase() !== defaultHuman)
    : [];
  const merged = fromOpts.length ? fromOpts : ['claude', 'codex'];
  return [...new Set(merged)].slice(0, 6);
}

function renderBrowserTargetPicker(targetAgent = '', opts = {}) {
  const cleanTarget = String(targetAgent || '').trim().replace(/^@/, '');
  const agents = browserTargetAgentOptions(opts);
  const pills = [
    `<button type="button" class="browser-target-chip${!cleanTarget ? ' active' : ''}" data-browser-target="" aria-pressed="${!cleanTarget ? 'true' : 'false'}">Room</button>`,
    ...agents.map((id) => {
      const active = cleanTarget.toLowerCase() === id.toLowerCase();
      return `<button type="button" class="browser-target-chip${active ? ' active' : ''}" data-browser-target="${escHtml(id)}" aria-pressed="${active ? 'true' : 'false'}">@${escHtml(id)}</button>`;
    }),
  ].join('');
  return `<div class="browser-target-row" role="group" aria-label="Target recipient for browser feedback">
    <span class="browser-target-label">Send to</span>
    <div class="browser-target-chips">${pills}</div>
  </div>`;
}

function isConsoleErrorEntry(entry) {
  const lvl = String(entry?.level || entry?.type || '').trim().toLowerCase();
  return lvl === 'error' || lvl === 'exception' || lvl === 'pageerror' || lvl === 'uncaught' || lvl === 'assert';
}

/**
 * Pure renderer for the Browser Preview Console & Network Errors pane (strict CSP, XSS-safe).
 */
export function renderBrowserConsolePane(browserState = {}, opts = {}) {
  const entries = Array.isArray(browserState?.consoleEntries)
    ? browserState.consoleEntries
    : Array.isArray(browserState?.entries)
      ? browserState.entries
      : Array.isArray(browserState?.console?.entries)
        ? browserState.console.entries
        : [];
  const networkErrors = Array.isArray(browserState?.networkErrors)
    ? browserState.networkErrors
    : Array.isArray(browserState?.network_errors)
      ? browserState.network_errors
      : Array.isArray(browserState?.console?.network_errors)
        ? browserState.console.network_errors
        : [];
  const jsErrorCount = entries.filter(isConsoleErrorEntry).length;
  const netErrorCount = networkErrors.length;
  const totalIssues = jsErrorCount + netErrorCount;
  const hasAny = entries.length > 0 || netErrorCount > 0;
  const sending = Boolean(browserState?.sending || opts?.sending);
  const targetAgent = String(browserState?.targetAgent || '').trim();

  const headerHtml = `<div class="browser-console-head">
    <div class="browser-console-counts">
      <span class="tag-pill ${jsErrorCount > 0 ? 'browser-pill-err' : ''}">${jsErrorCount} JS ${jsErrorCount === 1 ? 'error' : 'errors'}</span>
      <span class="tag-pill ${netErrorCount > 0 ? 'browser-pill-err' : ''}">${netErrorCount} HTTP ${netErrorCount === 1 ? 'error' : 'errors'}</span>
      <span class="mono-meta">${entries.length} ${entries.length === 1 ? 'log' : 'logs'}</span>
    </div>
    <button type="button" class="btn-primary btn-xs browser-send-btn" data-browser-send="console"${sending || !hasAny ? ' disabled' : ''}>${iconSvg('send')}<span>${sending ? 'Sending…' : 'Send Errors to Chat'}</span></button>
  </div>`;

  const targetRowHtml = renderBrowserTargetPicker(targetAgent, opts);

  if (!hasAny) {
    return `<div class="browser-console-pane">
      ${headerHtml}
      ${targetRowHtml}
      <p class="browser-hint-text">No console logs, uncaught JS exceptions, or HTTP &gt;= 400 network errors captured yet.</p>
    </div>`;
  }

  const netSectionHtml = netErrorCount
    ? `<section class="browser-console-section" aria-label="Network errors">
        <h4 class="browser-sub-heading">Network Errors (${netErrorCount})</h4>
        <ul class="browser-console-list">
          ${networkErrors
            .slice(-40)
            .map((ne) => {
              const status = ne?.status != null && ne.status !== '' ? String(ne.status) : 'ERR';
              const method = String(ne?.method || 'GET').toUpperCase();
              const url = String(ne?.url || '(unknown URL)');
              const detail = String(ne?.statusText || ne?.error || ne?.errorText || '').trim();
              return `<li class="browser-console-row is-error">
                <span class="browser-console-level is-error">${escHtml(status)}</span>
                <span class="browser-console-method mono-meta">${escHtml(method)}</span>
                <code class="browser-console-text">${escHtml(url)}${detail ? ` — ${escHtml(detail)}` : ''}</code>
              </li>`;
            })
            .join('')}
        </ul>
      </section>`
    : '';

  const logSectionHtml = entries.length
    ? `<section class="browser-console-section" aria-label="Console messages">
        <h4 class="browser-sub-heading">Console &amp; Exceptions (${entries.length}${totalIssues > 0 ? ` · ${jsErrorCount} errors` : ''})</h4>
        <ul class="browser-console-list">
          ${entries
            .slice(-60)
            .map((entry) => {
              const rawLevel = String(entry?.level || entry?.type || 'log').trim().toLowerCase();
              const tone = isConsoleErrorEntry(entry)
                ? 'is-error'
                : rawLevel === 'warn' || rawLevel === 'warning'
                  ? 'is-warn'
                  : 'is-info';
              const text = String(entry?.text ?? entry?.message ?? '').trim() || '(empty message)';
              const src = String(entry?.url || entry?.source || '').trim();
              const lineSuffix = entry?.line != null ? `:${Number(entry.line)}` : '';
              const ts = entry?.timestamp || entry?.ts ? formatTime(entry.timestamp || entry.ts) : '';
              return `<li class="browser-console-row ${tone}">
                <span class="browser-console-level ${tone}">${escHtml(rawLevel)}</span>
                <div class="browser-console-body">
                  <code class="browser-console-text">${escHtml(text)}</code>
                  ${src || ts ? `<span class="browser-console-meta mono-meta">${src ? escHtml(`${src}${lineSuffix}`) : ''}${src && ts ? ' · ' : ''}${ts ? escHtml(ts) : ''}</span>` : ''}
                </div>
              </li>`;
            })
            .join('')}
        </ul>
      </section>`
    : '';

  return `<div class="browser-console-pane">
    ${headerHtml}
    ${targetRowHtml}
    ${netSectionHtml}
    ${logSectionHtml}
  </div>`;
}

/**
 * Pure renderer for the lower inspector & action panel inside #browserDrawer (strict CSP, XSS-safe).
 */
export function renderBrowserInspectorPane(browserState = {}, opts = {}) {
  if (browserState?.status?.available === false) {
    return `<div class="browser-unavailable-box" role="alert">
      <div class="browser-unavailable-head">
        ${iconSvg('info')}
        <strong>Headless Browser Unavailable</strong>
      </div>
      <p class="browser-unavailable-copy">No local Chrome/Edge/Chromium detected — install Chrome or Edge or set AGENT_HUB_BROWSER_PATH</p>
    </div>`;
  }

  const mode = String(browserState?.mode || 'inspect').toLowerCase();
  if (mode === 'console') {
    return renderBrowserConsolePane(browserState, opts);
  }

  const sending = Boolean(browserState?.sending || opts?.sending);
  const loading = Boolean(browserState?.loading);
  const running = Boolean(browserState?.status?.running || browserState?.screenshotDataUrl);
  const note = String(browserState?.note || '');
  const targetAgent = String(browserState?.targetAgent || '').trim();
  const errorBanner = browserState?.error
    ? `<div class="browser-inline-error" role="alert">${escHtml(String(browserState.error))}</div>`
    : '';

  if (mode === 'annotate') {
    const tool = browserState?.annotateTool === 'box' ? 'box' : 'pin';
    const annotations = Array.isArray(browserState?.annotations) ? browserState.annotations : [];
    const hasScreenshot = Boolean(browserState?.screenshotDataUrl);

    const listHtml = annotations.length
      ? `<ol class="browser-ann-list" aria-label="Numbered screenshot annotations">
          ${annotations
            .map((a, idx) => {
              const num = Number(a?.num || idx + 1);
              const isBox = a?.kind === 'box';
              const coordsLabel = isBox
                ? `box ${Math.round(Number(a?.w || 0))}×${Math.round(Number(a?.h || 0))} @ ${Math.round(Number(a?.x || 0))},${Math.round(Number(a?.y || 0))}`
                : `pin @ ${Math.round(Number(a?.x || 0))},${Math.round(Number(a?.y || 0))}`;
              return `<li class="browser-ann-item" data-annotation-idx="${idx}">
                <span class="browser-ann-num" aria-hidden="true">#${num}</span>
                <div class="browser-ann-main">
                  <div class="browser-ann-meta mono-meta">${escHtml(coordsLabel)}</div>
                  <input type="text" class="field-input compact browser-ann-note-input" data-annotation-note-idx="${idx}" value="${escHtml(String(a?.note || ''))}" placeholder="Describe change for #${num}…" maxlength="300" aria-label="Note for annotation #${num}" />
                </div>
                <button type="button" class="ghost-icon-btn browser-ann-remove-btn" data-annotation-remove-idx="${idx}" title="Remove annotation #${num}" aria-label="Remove annotation #${num}">${iconSvg('close')}</button>
              </li>`;
            })
            .join('')}
        </ol>`
      : `<p class="browser-hint-text">Click the preview to drop numbered pins (#1, #2) or switch to Draw Box and drag a callout rectangle.</p>`;

    return `<div class="browser-annotate-pane">
      ${errorBanner}
      <div class="browser-annotate-toolbar">
        <div class="segmented-toggle" role="group" aria-label="Annotation drawing tool">
          <button type="button" class="segmented-btn${tool === 'pin' ? ' active' : ''}" data-annotate-tool="pin" aria-pressed="${tool === 'pin' ? 'true' : 'false'}">Drop Pin (#1, #2)</button>
          <button type="button" class="segmented-btn${tool === 'box' ? ' active' : ''}" data-annotate-tool="box" aria-pressed="${tool === 'box' ? 'true' : 'false'}">Draw Box</button>
        </div>
        <div class="browser-annotate-btns">
          <button type="button" class="btn-secondary btn-xs" data-annotate-undo="1"${annotations.length === 0 ? ' disabled' : ''}>Undo</button>
          <button type="button" class="btn-ghost-danger btn-xs" data-annotate-clear="1"${annotations.length === 0 ? ' disabled' : ''}>Clear</button>
        </div>
      </div>
      ${listHtml}
      <div class="browser-send-footer">
        <input type="text" class="field-input compact browser-note-input" data-browser-note-input="1" value="${escHtml(note)}" placeholder="Optional summary note for this annotated screenshot…" maxlength="500" aria-label="Summary note for annotated screenshot" />
        ${renderBrowserTargetPicker(targetAgent, opts)}
        <div class="browser-send-actions">
          <span class="mono-meta">${annotations.length} ${annotations.length === 1 ? 'callout' : 'callouts'}</span>
          <button type="button" class="btn-primary btn-xs browser-send-btn" data-browser-send="annotated"${sending || !hasScreenshot ? ' disabled' : ''}>${iconSvg('send')}<span>${sending ? 'Posting…' : 'Post Annotated Screenshot to Chat'}</span></button>
        </div>
      </div>
    </div>`;
  }

  if (mode === 'interact') {
    const typeSelector = String(browserState?.typeSelector || browserState?.inspectedElement?.selector || '');
    const typeText = String(browserState?.typeText || '');
    const typeClear = browserState?.typeClear !== false;
    const typeSubmit = browserState?.typeSubmit !== false;

    return `<div class="browser-interact-pane">
      ${errorBanner}
      <p class="browser-hint-text">Click anywhere on the preview to interact with the live page, or type into an input below.</p>
      <form class="browser-type-form" data-browser-type-form="1" autocomplete="off">
        <div class="browser-type-fields">
          <label class="field-label">
            <span>CSS Selector</span>
            <input type="text" name="selector" class="field-input compact mono-input" value="${escHtml(typeSelector)}" placeholder="e.g. input[name=&quot;q&quot;], #search" required />
          </label>
          <label class="field-label">
            <span>Text to type</span>
            <input type="text" name="text" class="field-input compact" value="${escHtml(typeText)}" placeholder="Text to enter into the element…" />
          </label>
        </div>
        <div class="browser-type-actions">
          <label class="browser-check-inline">
            <input type="checkbox" name="clear"${typeClear ? ' checked' : ''} />
            <span>Clear first</span>
          </label>
          <label class="browser-check-inline">
            <input type="checkbox" name="submit"${typeSubmit ? ' checked' : ''} />
            <span>Submit (Enter)</span>
          </label>
          <button type="submit" class="btn-primary btn-xs"${loading || !running ? ' disabled' : ''}>Type into Page</button>
        </div>
      </form>
    </div>`;
  }

  // Default: Inspect (Design Mode)
  const el = browserState?.inspectedElement;
  if (!el || el.found === false) {
    return `<div class="browser-inspect-pane browser-inspect-empty">
      ${errorBanner}
      <p class="browser-hint-text">Click anywhere on the preview to inspect its CSS selector, styles, and cropped screenshot.</p>
      ${el && el.found === false ? '<p class="mono-meta">No DOM element matched that coordinate — click another spot on the preview.</p>' : ''}
    </div>`;
  }

  const tag = String(el.tag || '').toLowerCase();
  const selector = String(el.selector || tag || '(unknown)');
  const role = String(el.role || '').trim();
  const rect = el.rect && typeof el.rect === 'object' ? el.rect : null;
  const dimText =
    rect && Number.isFinite(Number(rect.width)) && Number.isFinite(Number(rect.height))
      ? `${Math.round(Number(rect.width))}×${Math.round(Number(rect.height))}`
      : '';
  const styles = el.styles && typeof el.styles === 'object' ? el.styles : {};
  const styleKeys = [
    ['fontSize', 'font-size'],
    ['color', 'color'],
    ['backgroundColor', 'background-color'],
    ['padding', 'padding'],
    ['display', 'display'],
  ];
  const stylePills = styleKeys
    .map(([camel, kebab]) => {
      const val = styles[camel] ?? styles[kebab];
      const str = String(val ?? '').trim();
      if (!str) return '';
      return `<span class="browser-style-pill"><span class="browser-style-key">${escHtml(camel)}</span><code>${escHtml(str)}</code></span>`;
    })
    .filter(Boolean)
    .join('');

  const rawOuterHtml = String(el.outerHtml || el.outerHTML || '').trim();
  const clippedOuterHtml = rawOuterHtml.length > 480 ? `${rawOuterHtml.slice(0, 480)}…` : rawOuterHtml;
  const cropUrl = typeof browserState?.cropDataUrl === 'string' && SAFE_IMAGE_DATA_URL_RE.test(browserState.cropDataUrl.trim())
    ? browserState.cropDataUrl.trim()
    : '';

  return `<div class="browser-inspect-pane">
    ${errorBanner}
    <div class="browser-inspect-head">
      <div class="browser-inspect-ident">
        ${tag ? `<span class="tag-pill browser-tag-pill">&lt;${escHtml(tag)}&gt;</span>` : ''}
        <code class="browser-selector-pill" title="${escHtml(selector)}">${escHtml(selector)}</code>
        ${role ? `<span class="tag-pill">role=${escHtml(role)}</span>` : ''}
        ${dimText ? `<span class="tag-pill mono-meta browser-dim-pill">${escHtml(dimText)}</span>` : ''}
      </div>
      <button type="button" class="btn-secondary btn-xs" data-browser-copy-selector="${escHtml(selector)}" title="Copy CSS selector">${iconSvg('copy')}<span>Copy</span></button>
    </div>
    ${stylePills ? `<div class="browser-style-pills" aria-label="Computed styles">${stylePills}</div>` : ''}
    ${
      cropUrl || clippedOuterHtml
        ? `<div class="browser-inspect-preview-row">
            ${cropUrl ? `<img class="browser-crop-thumb" src="${escHtml(cropUrl)}" alt="Cropped element preview" />` : ''}
            ${clippedOuterHtml ? `<pre class="browser-html-preview"><code>${escHtml(clippedOuterHtml)}</code></pre>` : ''}
          </div>`
        : ''
    }
    <div class="browser-send-footer">
      <input type="text" class="field-input compact browser-note-input" data-browser-note-input="1" value="${escHtml(note)}" placeholder="Add design feedback or fix note (optional)…" maxlength="500" aria-label="Design feedback note" />
      ${renderBrowserTargetPicker(targetAgent, opts)}
      <div class="browser-send-actions">
        <button type="button" class="btn-primary btn-xs browser-send-btn" data-browser-send="element"${sending ? ' disabled' : ''}>${iconSvg('send')}<span>${sending ? 'Sending…' : 'Send Element + Crop to Chat'}</span></button>
      </div>
    </div>
  </div>`;
}

/* ==========================================================================
   v3.8.0: 30-Second First-Run Wizard & Live Usage / Window Reset Tracker
   ========================================================================== */

const DEFAULT_ONBOARDING_STARTERS = [
  {
    id: 'blind-diff',
    label: 'Blind-compare my last diff with @claude and @codex',
    prompt: '/blind @claude @codex Review my last diff independently for bugs, security risks, and edge cases.',
    blind: true,
  },
  {
    id: 'parallel-split',
    label: 'Split a feature in parallel with file-lock guards',
    prompt: '@claude @codex Split this task in parallel: claim non-overlapping file globs via hub_claim before editing, then share test results.',
    blind: false,
  },
  {
    id: 'second-opinion',
    label: 'Ask two AIs for a side-by-side second opinion',
    prompt: '/compare @claude @codex Compare trade-offs and recommend the cleanest minimal approach for: ',
    blind: false,
  },
];

function formatWindowResetLabel(iso, nowMs = Date.now(), fallback = 'Window idle') {
  if (!iso) return fallback;
  const ms = Date.parse(String(iso));
  if (Number.isNaN(ms)) return String(iso);
  const diffMs = ms - nowMs;
  if (diffMs <= 0) return 'Resets now';
  const mins = Math.max(1, Math.ceil(diffMs / 60000));
  if (mins < 60) return `Resets in ${mins}m`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `Resets in ${hrs}h ${rem}m` : `Resets in ${hrs}h`;
}

/**
 * Pure renderer for the 30-Second First-Run Setup Wizard modal body (strict CSP, XSS-safe).
 */
export function renderOnboardingWizard(onboardingState = {}, opts = {}) {
  const st = onboardingState && typeof onboardingState === 'object' ? onboardingState : {};
  const connecting = Boolean(opts?.connecting);
  const connectResult = opts?.connectResult || null;
  const includeLockGuards = opts?.includeLockGuards !== false;
  const rawClients = Array.isArray(st.detectedClients) ? st.detectedClients : [];
  const installedClients = rawClients.filter((c) => c && c.installed !== false);
  const hooksAvail = st.hooksAvailable && typeof st.hooksAvailable === 'object' ? st.hooksAvailable : {};
  const hookTargets = [
    hooksAvail.claudeCode ? 'Claude Code' : '',
    hooksAvail.cursor ? 'Cursor' : '',
  ].filter(Boolean);

  const computedUnconnected = installedClients.filter((c) => !c.configured && c.supportsAutoConnect !== false).length;
  const unconnectedCount =
    typeof st.unconnectedCount === 'number' && Number.isFinite(st.unconnectedCount)
      ? Math.max(0, st.unconnectedCount)
      : computedUnconnected;

  const clientPillsHtml = installedClients.length
    ? `<div class="onboarding-client-pills" role="list" aria-label="Detected AI tools">
        ${installedClients
          .map((c) => {
            const label = String(c.label || c.id || 'AI Tool');
            const isConnected = Boolean(c.configured);
            const canAuto = c.supportsAutoConnect !== false;
            const statusCls = isConnected ? 'is-connected' : canAuto ? 'is-ready' : 'is-manual';
            const statusLabel = isConnected ? 'Connected' : canAuto ? 'Ready to connect' : 'Manual setup';
            return `<span class="onboarding-client-pill ${statusCls}" role="listitem">
              <span class="onboarding-client-dot" aria-hidden="true"></span>
              <span class="onboarding-client-name">${escHtml(label)}</span>
              <span class="onboarding-client-status ${statusCls}">${escHtml(statusLabel)}</span>
            </span>`;
          })
          .join('')}
      </div>`
    : '<p class="onboarding-empty-note">No tools detected yet. Choose an app to see how to connect it.</p>';

  const setupMetaText = unconnectedCount > 0
    ? 'Connect all updates supported apps and backs up their settings first.'
    : 'Connecting again refreshes supported apps and backs up their settings first.';

  let resultBoxHtml = '';
  if (connecting) {
    resultBoxHtml = `<div class="onboarding-progress" role="status" aria-live="polite">
      <span>Connecting detected AI tools and writing safe <code>.bak</code> backups…</span>
    </div>`;
  } else if (connectResult) {
    if (connectResult.ok !== false && !connectResult.error) {
      const connectedList = Array.isArray(connectResult.connected) ? connectResult.connected : [];
      const hooksList = Array.isArray(connectResult.hooksInstalled) ? connectResult.hooksInstalled : [];
      const backupsList = Array.isArray(connectResult.backups) ? connectResult.backups : [];
      const summary =
        String(connectResult.summary || '').trim() ||
        `Connected ${connectedList.length} ${connectedList.length === 1 ? 'tool' : 'tools'}${hooksList.length ? ` and enabled ${hooksList.length} lock ${hooksList.length === 1 ? 'guard' : 'guards'}` : ''}.`;
      const detailParts = [
        connectedList.length ? `${connectedList.length} connected` : '',
        hooksList.length ? `${hooksList.length} lock ${hooksList.length === 1 ? 'guard' : 'guards'}` : '',
        backupsList.length ? `${backupsList.length} .bak ${backupsList.length === 1 ? 'backup' : 'backups'}` : '',
      ].filter(Boolean);
      resultBoxHtml = `<div class="onboarding-result-box is-success" role="status" aria-live="polite">
        <div class="onboarding-result-head">
          ${iconSvg('checkCircle')}
          <strong>${escHtml(summary)}</strong>
        </div>
        ${detailParts.length ? `<span class="mono-meta">${escHtml(detailParts.join(' · '))}</span>` : ''}
      </div>`;
    } else {
      resultBoxHtml = `<div class="onboarding-result-box is-error" role="alert">
        <span>${escHtml(String(connectResult.error || 'Could not complete 1-click setup. Open Connect Apps for manual config.'))}</span>
      </div>`;
    }
  }

  const starters =
    Array.isArray(st.starterPrompts) && st.starterPrompts.length
      ? st.starterPrompts
      : DEFAULT_ONBOARDING_STARTERS;

  const starterCardsHtml = starters
    .map((sp) => {
      const label = String(sp?.label || sp?.title || sp?.id || 'Try starter prompt');
      const prompt = String(sp?.prompt || '').trim();
      const isBlind = Boolean(sp?.blind);
      return `<button type="button" class="onboarding-starter-card" data-onboarding-starter-prompt="${escHtml(prompt)}" data-onboarding-starter-blind="${isBlind ? '1' : '0'}">
        <span class="onboarding-starter-head">
          <strong class="onboarding-starter-label">${escHtml(label)}</strong>
          ${isBlind ? `<span class="tag-pill tag-blind-sealed">${iconSvg('eyeOff')}<span>Blind</span></span>` : '<span class="tag-pill">1-Click</span>'}
        </span>
        ${prompt ? `<span class="onboarding-starter-preview mono-meta">${escHtml(prompt)}</span>` : ''}
      </button>`;
    })
    .join('');

  const canConnect = installedClients.some((c) => c.supportsAutoConnect !== false) || hookTargets.length > 0;
  return `<div class="onboarding-wizard">
    <section class="onboarding-step" aria-label="Detected tools">
      <h3 class="onboarding-step-title">Detected tools</h3>
      ${clientPillsHtml}
      ${hookTargets.length ? `<label class="onboarding-lock-check" for="onboardingLockGuardsCheck">
        <input id="onboardingLockGuardsCheck" type="checkbox"${includeLockGuards ? ' checked' : ''}${connecting ? ' disabled' : ''} />
        <span class="onboarding-lock-copy">
          <strong>Protect files in ${escHtml(hookTargets.join(' and '))}</strong>
          <span class="onboarding-lock-hint">Install a check that blocks edits to files another AI has claimed.</span>
        </span>
      </label>` : ''}
      ${canConnect ? `<p class="onboarding-step-sub">${escHtml(setupMetaText)}</p>` : ''}
      ${resultBoxHtml}
    </section>
    <footer class="onboarding-footer">
      <button type="button" class="btn-secondary btn-sm" data-onboarding-dismiss="1">${connectResult?.ok ? 'Done' : 'Skip for now'}</button>
      <button type="button" class="${canConnect ? 'btn-secondary' : 'btn-primary'} btn-sm" data-onboarding-open-connect="1">Choose apps</button>
      ${canConnect || connecting ? `<button type="button" class="btn-primary btn-sm onboarding-connect-btn" data-onboarding-connect-all="1"${connecting ? ' disabled' : ''}>
        <span data-connect-label>${connecting ? 'Connecting…' : hookTargets.length && includeLockGuards ? 'Connect all with file protection' : 'Connect all'}</span>
      </button>` : ''}
    </footer>
    <details class="onboarding-prompts"${connectResult?.ok ? ' open' : ''}>
      <summary>Try a starter prompt</summary>
      <p class="onboarding-step-sub">Choose a draft to edit before sending.</p>
      <div class="onboarding-starter-grid">${starterCardsHtml}</div>
    </details>
  </div>`;
}

/**
 * Pure renderer for the Live Usage & Window Reset Tracker (5h rolling, 24h today, 7d total + per-agent strict-CSP <progress> meters).
 */
export function renderUsageWindowsSummary(usageWindows = null, { nowMs = Date.now() } = {}) {
  if (!usageWindows || typeof usageWindows !== 'object') return '';
  const w5 = usageWindows.window_5h && typeof usageWindows.window_5h === 'object' ? usageWindows.window_5h : null;
  const w24 = usageWindows.window_24h && typeof usageWindows.window_24h === 'object' ? usageWindows.window_24h : null;
  const w7 = usageWindows.window_7d && typeof usageWindows.window_7d === 'object' ? usageWindows.window_7d : null;
  const agents = Array.isArray(usageWindows.agents) ? usageWindows.agents : [];
  const alerts = Array.isArray(usageWindows.alerts) ? usageWindows.alerts : [];

  if (!w5 && !w24 && !w7 && !agents.length && !alerts.length) return '';

  const totalTokensFor = (w) => {
    if (!w) return 0;
    if (w.total_tokens != null && Number.isFinite(Number(w.total_tokens))) return Math.max(0, Number(w.total_tokens));
    return Math.max(0, Number(w.tokens_in || 0) + Number(w.tokens_out || 0));
  };

  const tilesHtml =
    w5 || w24 || w7
      ? `<div class="usage-window-tiles">
          <div class="usage-window-tile">
            <span class="usage-window-label">5h Rolling Window</span>
            <strong class="usage-window-val">${escHtml(fmtSpendUsd(w5?.cost_usd || 0))} · ${escHtml(fmtSpendTok(totalTokensFor(w5)))} tok</strong>
            <span class="usage-window-meta mono-meta">${Number(w5?.runs || 0)} ${Number(w5?.runs || 0) === 1 ? 'run' : 'runs'} · ${escHtml(formatWindowResetLabel(w5?.resets_at, nowMs, 'Window idle'))}</span>
          </div>
          <div class="usage-window-tile">
            <span class="usage-window-label">24h Today</span>
            <strong class="usage-window-val">${escHtml(fmtSpendUsd(w24?.cost_usd || 0))} · ${escHtml(fmtSpendTok(totalTokensFor(w24)))} tok</strong>
            <span class="usage-window-meta mono-meta">${Number(w24?.runs || 0)} ${Number(w24?.runs || 0) === 1 ? 'run' : 'runs'} · ${escHtml(w24?.resets_at ? `${formatWindowResetLabel(w24.resets_at, nowMs, 'Resets 00:00 UTC')} (UTC)` : 'Resets 00:00 UTC')}</span>
          </div>
          <div class="usage-window-tile">
            <span class="usage-window-label">7-Day Total</span>
            <strong class="usage-window-val">${escHtml(fmtSpendUsd(w7?.cost_usd || 0))} · ${escHtml(fmtSpendTok(totalTokensFor(w7)))} tok</strong>
            <span class="usage-window-meta mono-meta">${Number(w7?.runs || 0)} ${Number(w7?.runs || 0) === 1 ? 'run' : 'runs'}</span>
          </div>
        </div>`
      : '';

  const alertsHtml = alerts.length
    ? `<ul class="usage-window-alerts" aria-label="Quota and usage alerts">
        ${alerts
          .map((al) => {
            const aid = String(al?.agent_id || al?.agent || '').trim();
            const kind = String(al?.kind || 'alert').trim();
            const msg = String(al?.message || '').trim();
            const isOver = /pause|exceed|over|auth|100/i.test(kind);
            return `<li class="usage-window-alert ${isOver ? 'is-over' : 'is-warn'}">
              ${aid ? `<strong>@${escHtml(aid)}</strong>` : ''}
              <span class="tag-pill usage-status-chip ${isOver ? 'is-over' : 'is-warn'}">${escHtml(kind.replace(/_/g, ' '))}</span>
              <span class="usage-window-alert-msg">${escHtml(msg)}</span>
            </li>`;
          })
          .join('')}
      </ul>`
    : '';

  const agentsHtml = agents.length
    ? `<div class="usage-window-agents" aria-label="Per-agent budget meters">
        ${agents
          .map((a) => {
            const aid = String(a?.id || a?.agent_id || 'agent');
            const cap = Number(a?.daily_budget_usd || 0);
            const hasCap = Number.isFinite(cap) && cap > 0;
            const todayCost = Number(a?.today_cost_usd || 0);
            const rawPct =
              a?.budget_pct != null && Number.isFinite(Number(a.budget_pct))
                ? Number(a.budget_pct)
                : hasCap
                  ? (todayCost / cap) * 100
                  : 0;
            const pct = Math.max(0, Math.round(rawPct));
            const barValue = Math.min(100, pct);
            const isOver = Boolean(a?.budget_paused || (hasCap && rawPct >= 100));
            const isWarn = Boolean(!isOver && hasCap && rawPct >= 80);
            const barCls = isOver ? 'usage-meter-bar is-over' : isWarn ? 'usage-meter-bar is-warn' : 'usage-meter-bar';

            const chips = [];
            if (a?.budget_paused) chips.push('<span class="tag-pill usage-status-chip is-over">Budget paused</span>');
            if (a?.auth_paused) chips.push('<span class="tag-pill usage-status-chip is-over">Auth paused</span>');
            if (a?.circuit_open) chips.push('<span class="tag-pill usage-status-chip is-warn">Circuit open</span>');
            if (hasCap && rawPct >= 80) {
              chips.push(`<span class="tag-pill usage-status-chip ${isOver ? 'is-over' : 'is-warn'}">&gt;= 80%</span>`);
            }

            const modelMeta = [a?.provider, a?.model].filter(Boolean).join(' · ');
            const budgetMeta = hasCap
              ? `${fmtSpendUsd(todayCost)} / $${cap.toFixed(2)} (${pct}%)`
              : `${fmtSpendUsd(todayCost)} today · No daily cap`;
            const w5Tok = Number(a?.window_5h_tokens || 0);
            const w5Cost = Number(a?.window_5h_cost_usd || 0);
            const w5Meta =
              w5Tok > 0 || w5Cost > 0
                ? `5h: ${fmtSpendTok(w5Tok)} tok · ${fmtSpendUsd(w5Cost)}${a?.window_5h_resets_at ? ` · ${formatWindowResetLabel(a.window_5h_resets_at, nowMs, '')}` : ''}`
                : '';
            const fallbacks = Array.isArray(a?.fallback_models) && a.fallback_models.length
              ? `fallbacks: ${a.fallback_models.join(', ')}`
              : '';

            return `<article class="usage-window-agent-row${isOver ? ' is-over' : isWarn ? ' is-warn' : ''}" data-usage-agent="${escHtml(aid)}">
              <div class="usage-window-agent-head">
                <div class="usage-window-agent-ident">
                  <strong>@${escHtml(aid)}</strong>
                  ${modelMeta ? `<span class="mono-meta">${escHtml(modelMeta)}</span>` : ''}
                  ${chips.join('')}
                </div>
                <span class="mono-meta usage-window-agent-cost">${escHtml(budgetMeta)}</span>
              </div>
              <progress class="${barCls}" value="${barValue}" max="100" aria-label="Daily budget usage for @${escHtml(aid)}"></progress>
              ${w5Meta || fallbacks ? `<div class="usage-window-agent-sub mono-meta">${escHtml([w5Meta, fallbacks].filter(Boolean).join(' · '))}</div>` : ''}
            </article>`;
          })
          .join('')}
      </div>`
    : '';

  return `<section class="usage-windows-summary" aria-label="Live Usage and Window Reset Tracker">
    <div class="usage-windows-head">
      <span class="usage-windows-title">${iconSvg('dollar')}<span>Usage &amp; Window Resets</span></span>
      ${alerts.length ? `<span class="tag-pill usage-status-chip is-warn">${alerts.length} ${alerts.length === 1 ? 'alert' : 'alerts'}</span>` : ''}
    </div>
    ${alertsHtml}
    ${tilesHtml}
    ${agentsHtml}
  </section>`;
}

/* ==========================================================================
   v3.9.0: Sandboxed Visual Replies, Portable Handoff & Safe Prompt Links
   ========================================================================== */

export const MAX_PROMPT_LINK_CHARS = 8000;

const VISUAL_KIND_LABELS = {
  chart: 'Chart',
  svg: 'SVG',
  diagram: 'Diagram',
  table: 'Table',
  html: 'Visual',
  visual: 'Visual',
};

function formatVisualKindLabel(rawKind) {
  const key = String(rawKind || '').trim().toLowerCase();
  if (!key) return 'Visual';
  if (Object.prototype.hasOwnProperty.call(VISUAL_KIND_LABELS, key)) {
    return VISUAL_KIND_LABELS[key];
  }
  const clean = key.slice(0, 24);
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

/**
 * Pure renderer for a strictly sandboxed inline Visual Reply card (`sandbox=""`, zero scripts, strict CSP).
 * Renders whenever `message.meta?.has_visual || message.meta?.visual_html` is truthy.
 */
export function renderVisualReplyCard(message) {
  if (!message || typeof message !== 'object') return '';
  if (message.deleted_at || message.meta?.blind_sealed === true) return '';
  const hasVisual = Boolean(message.meta?.has_visual || message.meta?.visual_html);
  if (!hasVisual) return '';
  const seq = Number(message.seq);
  if (!Number.isFinite(seq) || seq <= 0) return '';

  const title = String(message.meta?.visual_title || message.subject || 'Visual reply').trim() || 'Visual reply';
  const kindLabel = formatVisualKindLabel(message.meta?.visual_kind);

  return `<div class="visual-reply-card" data-visual-seq="${seq}" role="region" aria-label="${escHtml(title)}">
    <div class="visual-reply-head">
      <div class="visual-reply-title-group">
        <span class="tag-pill visual-reply-kind">${escHtml(kindLabel)}</span>
        <strong class="visual-reply-title" title="${escHtml(title)}">${escHtml(title)}</strong>
      </div>
      <div class="visual-reply-actions">
        <button type="button" class="btn-secondary btn-xs visual-reply-expand-btn" data-expand-visual-seq="${seq}" data-visual-title="${escHtml(title)}" data-visual-kind="${escHtml(kindLabel)}" title="Expand visual reply in fullscreen modal" aria-label="Expand ${escHtml(title)}">${iconSvg('externalLink')}<span>Expand</span></button>
      </div>
    </div>
    <div class="visual-reply-body">
      <iframe class="visual-reply-frame" sandbox="" src="/api/messages/${seq}/visual" title="${escHtml(title)}" loading="lazy"></iframe>
    </div>
  </div>`;
}

/**
 * Parse `/handoff @target [optional prompt]` for portable mid-thread agent handoff.
 * Returns `null` if input is not a `/handoff` command.
 */
export function parseHandoffSlashCommand(rawInput) {
  const trimmed = String(rawInput || '').trim();
  const match = /^\/handoff(?:\s+([\s\S]*))?$/i.exec(trimmed);
  if (!match) return null;
  const rest = String(match[1] || '').trim();
  if (!rest) {
    return { command: 'handoff', error: 'Usage: /handoff @agent [optional prompt]' };
  }
  const tokenMatch = /^(\S+)(?:\s+([\s\S]*))?$/.exec(rest);
  const rawTarget = tokenMatch ? tokenMatch[1] : '';
  const target = rawTarget.replace(/^@/, '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  if (!target) {
    return { command: 'handoff', error: 'Usage: /handoff @agent [optional prompt]' };
  }
  const prompt = tokenMatch && tokenMatch[2] ? tokenMatch[2].trim() : '';
  return { command: 'handoff', to_agent: target, prompt };
}

function sanitizePromptLinkChannel(raw) {
  const cleaned = String(raw || '').trim().replace(/^#/, '');
  if (!cleaned || cleaned.toLowerCase() === 'all') return '';
  if (!/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(cleaned)) return '';
  return cleaned.toLowerCase();
}

/**
 * Safely parse shareable prompt link query params (`?prompt=...&channel=...&blind=1`).
 * Never executes anything or alters permissions/branches; bounds prompt to <= 8000 chars.
 */
export function parsePromptLinkQuery(searchStr) {
  const raw = String(searchStr || '').trim();
  if (!raw) return null;
  const qsStr = raw.startsWith('?') ? raw.slice(1) : raw;
  if (!qsStr) return null;
  let params;
  try {
    params = new URLSearchParams(qsStr);
  } catch {
    return null;
  }
  const rawPrompt = params.get('prompt');
  if (rawPrompt == null) return null;
  const prompt = String(rawPrompt).replace(/\u0000/g, '').slice(0, MAX_PROMPT_LINK_CHARS);
  if (!prompt.trim()) return null;

  const channel = sanitizePromptLinkChannel(params.get('channel'));
  const rawBlind = String(params.get('blind') || '').trim().toLowerCase();
  const blind = rawBlind === '1' || rawBlind === 'true';

  return { prompt, channel, blind };
}

/**
 * Build a clean, safe shareable prompt draft URL (`${origin}/?prompt=...&channel=...&blind=1`).
 */
export function buildPromptLinkUrl(origin, { prompt = '', channel = '', blind = false } = {}) {
  const cleanPrompt = String(prompt || '').replace(/\u0000/g, '').slice(0, MAX_PROMPT_LINK_CHARS);
  if (!cleanPrompt.trim()) return '';
  const base = String(origin || '').trim().replace(/\/+$/, '');
  const qs = new URLSearchParams();
  qs.set('prompt', cleanPrompt);
  const cleanChannel = sanitizePromptLinkChannel(channel);
  if (cleanChannel) qs.set('channel', cleanChannel);
  if (blind) qs.set('blind', '1');
  return `${base}/?${qs.toString()}`;
}

/* ==========================================================================
   v4.0.0: Read Aloud TTS, Find-in-Thread, Send-All Queue & Pinned Rooms
   ========================================================================== */

export const MAX_SPEECH_CHARS = 4000;
export const PINNED_CHANNELS_STORAGE_KEY = 'agent-hub.pinnedChannels.v1';

/**
 * Linear-time scanner replacing `[text](url)` and `![alt](url)` with `text`/`alt`
 * (supports balanced parentheses inside URLs without backtracking regexes).
 */
function replaceMarkdownLinksForSpeech(input) {
  let out = '';
  let i = 0;
  const n = input.length;
  while (i < n) {
    const isImg = input[i] === '!' && i + 1 < n && input[i + 1] === '[';
    if (isImg || input[i] === '[') {
      const openBracket = isImg ? i + 1 : i;
      let closeBracket = -1;
      for (let j = openBracket + 1; j < n; j++) {
        if (input[j] === '\n') break;
        if (input[j] === ']') {
          closeBracket = j;
          break;
        }
      }
      if (closeBracket !== -1 && closeBracket + 1 < n && input[closeBracket + 1] === '(') {
        let depth = 0;
        let closeParen = -1;
        for (let k = closeBracket + 1; k < n; k++) {
          const ch = input[k];
          if (ch === '\n') break;
          if (ch === '(') depth += 1;
          else if (ch === ')') {
            depth -= 1;
            if (depth === 0) {
              closeParen = k;
              break;
            }
          }
        }
        if (closeParen !== -1) {
          out += input.slice(openBracket + 1, closeBracket);
          i = closeParen + 1;
          continue;
        }
      }
    }
    out += input[i];
    i += 1;
  }
  return out;
}

/**
 * Strip markdown syntax for clean Web Speech API Read Aloud playback (O(n), bounded to 4,000 chars).
 */
export function stripMarkdownForSpeech(body) {
  const raw = String(body ?? '');
  if (!raw.trim()) return '';

  // 1. Strip fenced code blocks (``` or ~~~), including unclosed streaming fences
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const keptLines = [];
  let fenceChar = '';
  for (const line of lines) {
    const trimmed = line.trimStart();
    if (!fenceChar) {
      if (trimmed.startsWith('```')) {
        const rest = trimmed.slice(3);
        if (!rest.includes('```')) fenceChar = '`';
        continue;
      }
      if (trimmed.startsWith('~~~')) {
        const rest = trimmed.slice(3);
        if (!rest.includes('~~~')) fenceChar = '~';
        continue;
      }
      // Strip horizontal rules (---, ***, ___)
      const compact = trimmed.replace(/\s+/g, '');
      if (compact.length >= 3 && (compact === '-'.repeat(compact.length) || compact === '*'.repeat(compact.length) || compact === '_'.repeat(compact.length))) {
        continue;
      }
      // Strip heading prefixes (#) and blockquote markers (>)
      let cleanLine = line;
      while (/^\s*>/.test(cleanLine)) {
        cleanLine = cleanLine.replace(/^\s*>\s?/, '');
      }
      cleanLine = cleanLine.replace(/^\s{0,3}#{1,6}\s+/, '');
      keptLines.push(cleanLine);
    } else if ((fenceChar === '`' && trimmed.startsWith('```')) || (fenceChar === '~' && trimmed.startsWith('~~~'))) {
      fenceChar = '';
    }
  }

  // 2. Replace markdown links [text](url) and images ![alt](url) with label text
  let text = replaceMarkdownLinksForSpeech(keptLines.join('\n'));

  // 3. Strip inline backticks
  text = text.replace(/`+/g, '');

  // 4. Strip bold, italic, and strikethrough markers while preserving snake_case identifiers
  text = text
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/~~([^~\n]+)~~/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/(^|[^\w])_([^_\n]+)_(?=[^\w]|$)/g, '$1$2')
    .replace(/\*\*|~~/g, '');

  // 5. Collapse whitespace and bound to 4,000 chars
  text = text.replace(/\s+/g, ' ').trim();
  if (text.length > MAX_SPEECH_CHARS) {
    text = text.slice(0, MAX_SPEECH_CHARS).trimEnd();
  }
  return text;
}

/**
 * Pure case-insensitive Find-in-Thread matcher returning matching message `seq` numbers
 * across `body`, `subject`, and `sender` (skips deleted and sealed blind replies).
 */
export function findThreadMatches(messages, query) {
  if (!Array.isArray(messages)) return [];
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return [];
  const seqs = [];
  const seen = new Set();
  for (const m of messages) {
    if (!m || m.deleted_at || m.meta?.blind_sealed === true) continue;
    const seq = Number(m.seq);
    if (!Number.isFinite(seq) || seq <= 0 || seen.has(seq)) continue;
    const hay = `${m.body || ''}\n${m.subject || ''}\n${m.sender || ''}`.toLowerCase();
    if (hay.includes(q)) {
      seen.add(seq);
      seqs.push(seq);
    }
  }
  return seqs;
}

/**
 * Combine multiple queued prompt items cleanly into a single consolidated prompt payload.
 */
export function combineQueuedPrompts(items) {
  const list = Array.isArray(items) ? items : [];
  const texts = [];
  const ids = [];
  for (const item of list) {
    if (item == null) continue;
    const rawText = typeof item === 'string' ? item : (item.text ?? item.prompt ?? item.body ?? '');
    const cleanText = String(rawText).trim();
    if (!cleanText) continue;
    texts.push(cleanText);
    if (typeof item === 'object' && item.id != null && String(item.id).trim() !== '') {
      ids.push(String(item.id));
    }
  }
  return {
    count: texts.length,
    combinedText: texts.join('\n\n---\n\n'),
    ids,
  };
}

/**
 * Pure renderer for the Prompt Queue Strip with 1-click "Send all (N)" per agent when >= 2 prompts are queued (strict CSP).
 */
export function renderPromptQueueStrip(queues = {}, { editingQueueKey = null } = {}) {
  const entries = [];
  const multiQueuedAgents = [];
  for (const [agentId, items] of Object.entries(queues || {})) {
    if (!Array.isArray(items) || !items.length) continue;
    const combined = combineQueuedPrompts(items);
    if (combined.count >= 2) {
      multiQueuedAgents.push({ agentId, count: combined.count });
    }
    items.forEach((item, idx) => entries.push({ agentId, item, idx, total: items.length }));
  }
  if (!entries.length) return '';

  const showAgentOnSendAll = multiQueuedAgents.length > 1;
  const sendAllBtnsHtml = multiQueuedAgents.length
    ? `<div class="queue-strip-head-actions">${multiQueuedAgents
        .map(
          ({ agentId, count }) =>
            `<button type="button" class="btn-primary btn-xs queue-send-all-btn" data-send-all-queue-agent="${escHtml(agentId)}" title="Combine and send all ${count} queued prompts to @${escHtml(agentId)} together">${iconSvg('send')}<span>Send all (${count})${showAgentOnSendAll ? ` · @${escHtml(agentId)}` : ''}</span></button>`,
        )
        .join('')}</div>`
    : '';

  const rowsHtml = entries
    .map(({ agentId, item, idx, total }) => {
      const id = String(item?.id ?? idx);
      const key = `${agentId}:${id}`;
      const isEditing = editingQueueKey === key;
      const mode = item?.mode === 'steer' ? 'steer' : 'queue';
      const itemText = String(item?.text || '');
      const bodyPart = isEditing
        ? `<form class="queue-edit-form" data-queue-edit-form="${escHtml(agentId)}" data-queue-item="${escHtml(id)}">
             <input type="text" name="text" class="field-input compact flex-1" value="${escHtml(itemText)}" maxlength="2000" />
             <button type="submit" class="btn-primary btn-xs">Save</button>
             <button type="button" class="btn-secondary btn-xs" data-queue-cancel-edit="1">Cancel</button>
           </form>`
        : `<span class="queue-item-text" title="${escHtml(itemText)}">${escHtml(itemText.slice(0, 140))}${itemText.length > 140 ? '…' : ''}</span>`;
      return `<div class="queue-strip-row">
        <span class="tag-pill">@${escHtml(agentId)}</span>
        <button type="button" class="tag-pill clickable" data-queue-toggle-mode="${escHtml(agentId)}" data-queue-item="${escHtml(id)}" data-mode="${mode}" title="Click to toggle Steer vs Queue">${mode}</button>
        ${bodyPart}
        ${!isEditing ? `<div class="queue-item-actions">
          <button type="button" class="ghost-icon-btn" data-queue-edit="${escHtml(key)}" title="Edit queued prompt" aria-label="Edit queued prompt">${iconSvg('edit')}</button>
          <button type="button" class="ghost-icon-btn" data-queue-move="${escHtml(agentId)}" data-queue-item="${escHtml(id)}" data-dir="-1" title="Move up" aria-label="Move up"${idx === 0 ? ' disabled' : ''}>${iconSvg('chevronUp')}</button>
          <button type="button" class="ghost-icon-btn" data-queue-move="${escHtml(agentId)}" data-queue-item="${escHtml(id)}" data-dir="1" title="Move down" aria-label="Move down"${idx === total - 1 ? ' disabled' : ''}>${iconSvg('chevronDown')}</button>
          <button type="button" class="ghost-icon-btn" data-queue-remove="${escHtml(agentId)}" data-queue-item="${escHtml(id)}" title="Remove from queue" aria-label="Remove from queue">${iconSvg('close')}</button>
        </div>` : ''}
      </div>`;
    })
    .join('');

  return `<div class="queue-strip-head"><span class="mono-meta">Prompt Queue (${entries.length})</span>${sendAllBtnsHtml}</div><div class="queue-strip-list">${rowsHtml}</div>`;
}

/**
 * Identify default #general channels (including multi-workspace `<wsId>__general`).
 */
export function isGeneralChannel(channel) {
  if (!channel) return false;
  const name = typeof channel === 'string' ? channel.trim() : String(channel.name || '').trim();
  if (!name) return false;
  const wsId = typeof channel === 'object' && channel.workspace_id ? String(channel.workspace_id).trim() : 'default';
  return name === 'general' || (wsId !== 'default' && name === `${wsId}__general`);
}

/**
 * Load user-pinned room names from storage (`agent-hub.pinnedChannels.v1`).
 */
export function loadPinnedChannels(storage) {
  const result = new Set();
  try {
    const raw = storage?.getItem?.(PINNED_CHANNELS_STORAGE_KEY);
    if (!raw) return result;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return result;
    for (const item of parsed) {
      const clean = String(item || '').trim();
      if (clean && clean !== 'all') result.add(clean);
    }
  } catch {
    /* ignore malformed or inaccessible storage */
  }
  return result;
}

/**
 * Save user-pinned room names to storage (`agent-hub.pinnedChannels.v1`).
 */
export function savePinnedChannels(storage, set) {
  const normalized = new Set();
  const iter = set instanceof Set ? set : Array.isArray(set) ? set : [];
  for (const item of iter) {
    const clean = String(item || '').trim();
    if (clean && clean !== 'all') normalized.add(clean);
  }
  try {
    storage?.setItem?.(PINNED_CHANNELS_STORAGE_KEY, JSON.stringify([...normalized]));
  } catch {
    /* ignore quota/privacy storage errors */
  }
  return normalized;
}

/**
 * Partition channels into `{ pinned, unpinned, archived }` keeping `#general` pinned at the top,
 * followed by user-pinned custom rooms, then remaining unpinned rooms, then archived rooms.
 */
export function partitionChannelsByPinned(channels, pinnedSet = new Set()) {
  const list = Array.isArray(channels) ? channels : [];
  const pinnedNames =
    pinnedSet instanceof Set
      ? pinnedSet
      : new Set(Array.isArray(pinnedSet) ? pinnedSet : []);
  const general = [];
  const customPinned = [];
  const unpinned = [];
  const archived = [];

  for (const ch of list) {
    if (!ch || !ch.name) continue;
    if (ch.archived) {
      archived.push(ch);
      continue;
    }
    if (isGeneralChannel(ch)) {
      general.push(ch);
    } else if (pinnedNames.has(ch.name)) {
      customPinned.push(ch);
    } else {
      unpinned.push(ch);
    }
  }

  return {
    pinned: [...general, ...customPinned],
    unpinned,
    archived,
  };
}

/**
 * Pure descriptor builder for the "Pin room" / "Unpin room" channel context menu item.
 * Always returns `null` for `#general` (and `all`) so `#general` can never be unpinned or broken.
 */
export function buildChannelPinMenuItem(channel, { pinned = false, onTogglePin = null } = {}) {
  const name = typeof channel === 'string' ? channel.trim() : String(channel?.name || '').trim();
  if (!name || name === 'all' || isGeneralChannel(channel)) return null;
  const archived = Boolean(typeof channel === 'object' && channel?.archived);
  if (archived && !pinned) return null;
  const isPinned = Boolean(pinned);
  return {
    id: isPinned ? 'unpin' : 'pin',
    label: isPinned ? 'Unpin room' : 'Pin room',
    pinned: isPinned,
    action: onTogglePin,
  };
}
