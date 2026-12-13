// RunnerManager: spawns and drives managed agents inside Agent Hub.
//
// Flow: a hub message @mentions a managed agent -> a run is queued for that agent -> the agent's adapter
// gets one user turn (room context + the message) -> text/tool/approval events stream to the Web UI as
// SSE `run_*` events (a live card) -> when the turn ends, the reply is posted as ONE ordinary hub message
// through postAndBroadcast. Posting only the final message keeps every existing contract intact:
// seq ordering, mention indexing, hub_wait wake-ups, the file-bus bridge and webhooks.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nowIso } from '../config.mjs';
import { MCP_TOOLS, executeTool } from '../mcp-core.mjs';
import { AcpSession } from './adapters/acp.mjs';
import { ClaudeSession } from './adapters/claude.mjs';
import { CodexAppServerSession } from './adapters/codex-app-server.mjs';
import {
  CURATED_HUB_TOOL_NAMES,
  HUB_TOOL_ALIASES,
  OpenAICompatSession,
  buildOpenAiTools,
  listModels,
  testConnection,
} from './adapters/openai-compat.mjs';
import { CHINESE_CLI_PROVIDERS, PerTurnSession } from './adapters/per-turn.mjs';
import { captureGitBaseline, captureGitDiff, redactDiffForDisplay, revertUnifiedDiff, summarizeUnifiedDiff, truncateUtf8Bytes } from './diff.mjs';
import { buildChildEnv, killTree, resolveAgentCommand, resolveCommand } from './env.mjs';
import { handleStatus, newInstanceUid, parseRoleMentions, suggestHandle } from './identity.mjs';
import { JobSupervisor } from './jobs.mjs';
import {
  collectInputPaths,
  evaluateAutoSafe,
  matchesApprovalRule,
  normalizeApprovalRule,
  planModeBlockReason,
  protectedReason,
  readOnlyDirReason,
} from './protected.mjs';
import { eligibleRecentFolders } from './recent-folders.mjs';
import { PROVIDERS, describeProviders, normalizeAgentConfig, redactSecrets } from './schema.mjs';
import { RunnerStore } from './store.mjs';
import { homeOf, planUserMcp } from './user-mcp.mjs';
import {
  checkDiskHealth,
  ensureAgentWorktree,
  inspectWorktree,
  isInsideDir,
  removeAgentWorktree,
  worktreePathFor,
} from './workspace.mjs';
import { KEY_NAME_RE, Keychain } from './keychain.mjs';
import {
  ACP_PRESETS,
  BLOCKED_ENDPOINTS,
  CLI_PRESETS,
  MODEL_PRESETS,
  PRESETS_CHECKED,
  acpPresetById,
  blockedEndpoint,
  blockedKeyKind,
  cliPresetById,
  estimateTurnCost,
  getContextWindow,
} from './presets.mjs';
import { PROVIDER_TERMS, TERMS_CHECKED, checkTerms, looksLikeClaudeOAuth } from './terms.mjs';
import { CLI_TOOL_SPECS, detectPresetBinaries, discoverCliModels, readCliVersion, runCliUpdate } from './cli-tools.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_STDIO_PATH = path.resolve(__dirname, '..', '..', 'mcp-stdio.mjs');
const MCP_NULL_PATH = path.resolve(__dirname, 'mcp-null.mjs');
// Copied into a managed agy agent's own home folder so it behaves like the user's agy (no secrets in these).
const AGY_HOME_FILES = ['.gitconfig', '.gemini/GEMINI.md', '.gemini/settings.json', '.gemini/antigravity-cli/settings.json'];
const MAX_QUEUE = 10;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_RUNS = 8;
const MAX_ACTIVITY = 60;
const MAX_TIMELINE = 60;
const MAX_EVENTS = 200;
const MAX_THINKING_CHARS = 16 * 1024;
const MAX_OUTPUT_BYTES = 32 * 1024;
const MAX_OUTPUT_CHUNKS = 200;
const LIVE_OUTPUT_TAIL = 40;
const WORKTREE_CACHE_TTL_MS = 5000;
const MAX_ATTACHED_FILES = 6;
const MAX_ATTACHED_FILE_BYTES = 8 * 1024;
const MAX_ATTACHED_TOTAL_BYTES = 24 * 1024;
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 16 * 1024 * 1024;
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const SECRET_FILE_RE = /(?:^|[\\/])(?:\.env(?:\.[^\\/]*)?|id_rsa(?:\.pub)?|id_ed25519(?:\.pub)?|.*\.pem|.*\.key|.*\.p12|.*\.pfx|secret\.token|credentials\.json)$/i;
const FATAL_AUTH_ERROR_RE =
  /(?:\b(?:not logged in|please run \/login|authentication_error|invalid[_ ]api[_ ]key|oauth token has expired|401 unauthorized|login required)\b|\bunauthorized\s*\(401\))/i;

export function isFatalAuthError(text) {
  return FATAL_AUTH_ERROR_RE.test(String(text || ''));
}

const QUOTA_ERROR_RE =
  /\b(?:quota(?:\s+exceeded|\s+exhausted|\s+limit)?|insufficient[_ ]?quota|credit(?:s)?\s+(?:exhausted|depleted|balance|low)|out of credits|billing(?:\s+limit|\s+error)?|budget(?:\s+(?:cap|limit|exceeded|exhausted))|payment required|http\s*402|plan limit|usage limit|limit reached|exceeded your current quota|resource_exhausted)\b/i;
const RATE_LIMIT_ERROR_RE =
  /\b(?:rate[- ]?limit(?:ed|s)?|too many requests|http\s*429|429\b|overloaded|high demand|server busy|try again (?:shortly|later)|requests per minute|tokens per minute|capacity|throttl(?:ed|ing))\b/i;
const MODEL_UNAVAILABLE_RE =
  /\b(?:model[- ]?not[- ]?found|unknown model|invalid model|unsupported model|model\s+\S+\s+(?:is\s+)?(?:not\s+)?(?:available|found|supported|deprecated)|does not exist|no access to model|http\s*404.*model)\b/i;
const TIMEOUT_ERROR_RE = /\b(?:timed?\s*out|timeout|deadline exceeded|etimedout|econnreset|socket hang up)\b/i;
const CRASH_ERROR_RE = /\b(?:process exited|exited(?:\s+unexpectedly)?\s*(?:\(code|with code)|enoent|spawn\s+\S+\s+enoent|sigkill|sigsegv|sigabrt|killed|not found on path)\b/i;

/**
 * Classify a runner turn failure into a structured category so UI and recovery flows
 * can surface actionable remedies (1-click Switch Model & Retry vs Re-login vs Retry).
 */
export function classifyTurnError(text) {
  const raw = String(text || '').trim();
  if (isFatalAuthError(raw)) {
    return {
      kind: 'auth',
      retryable: true,
      switchModelSuggested: false,
      summary: 'Authentication / login error — sign in or rotate API key, then retry.',
    };
  }
  if (QUOTA_ERROR_RE.test(raw)) {
    return {
      kind: 'quota',
      retryable: true,
      switchModelSuggested: true,
      summary: 'Quota or credit limit reached — switch to another model and retry.',
    };
  }
  if (RATE_LIMIT_ERROR_RE.test(raw)) {
    return {
      kind: 'rate_limit',
      retryable: true,
      switchModelSuggested: true,
      summary: 'Rate-limited or overloaded — switch model or retry shortly.',
    };
  }
  if (MODEL_UNAVAILABLE_RE.test(raw)) {
    return {
      kind: 'model_unavailable',
      retryable: true,
      switchModelSuggested: true,
      summary: 'Selected model is unavailable — pick another model and retry.',
    };
  }
  if (TIMEOUT_ERROR_RE.test(raw)) {
    return {
      kind: 'timeout',
      retryable: true,
      switchModelSuggested: false,
      summary: 'Request timed out — retry the turn.',
    };
  }
  if (CRASH_ERROR_RE.test(raw)) {
    return {
      kind: 'process_crash',
      retryable: true,
      switchModelSuggested: false,
      summary: 'CLI process exited unexpectedly — check logs or retry.',
    };
  }
  return {
    kind: 'unknown',
    retryable: true,
    switchModelSuggested: false,
    summary: 'Turn failed — inspect error details or retry.',
  };
}

function normalizeOverlapText(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[`*_~>#[\]()]/g, ' ')
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
    .trim();
}

const CLOSING_ACK_RE =
  /\b(?:posted|sent|replied|shared|published|logged|see above|above|in #[a-z0-9_-]+|done|updated the channel|left a note)\b/i;

export function isDuplicateOfHubPost(rawBody, hubPost) {
  if (!hubPost) return false;
  const cleanRaw = String(rawBody || '').trim();
  if (!cleanRaw) return true;
  const kind = String(hubPost.kind || 'chat').trim().toLowerCase();
  if (kind === 'status') return false;
  const cleanPost = String(hubPost.body || '').trim();
  if (!cleanPost) return false;
  const normRaw = normalizeOverlapText(cleanRaw);
  const normPost = normalizeOverlapText(cleanPost);
  if (!normRaw || !normPost) return false;
  if (normRaw === normPost) return true;
  if (normRaw.length >= 60 && normPost.length >= 60 && normRaw.slice(0, 60) === normPost.slice(0, 60)) return true;
  const rawWords = new Set(normRaw.split(/\s+/).filter(Boolean));
  const postWords = new Set(normPost.split(/\s+/).filter(Boolean));
  if (!rawWords.size || !postWords.size) return false;
  let shared = 0;
  for (const w of rawWords) {
    if (postWords.has(w)) shared += 1;
  }
  const overlap = shared / rawWords.size;
  if (cleanRaw.length <= 160) {
    return CLOSING_ACK_RE.test(cleanRaw) || overlap >= 0.4;
  }
  return overlap >= 0.55;
}

function safePreview(value, maxChars = 1000) {
  if (value === undefined || value === null) return '';
  let raw;
  if (typeof value === 'string') raw = value;
  else {
    try {
      raw = JSON.stringify(value);
    } catch {
      raw = String(value);
    }
  }
  const clean = redactSecrets(raw).trim();
  return clean.length > maxChars ? `${clean.slice(0, maxChars - 1)}…` : clean;
}

function extractTokenCounts(usage) {
  if (!usage || typeof usage !== 'object') return { input_tokens: 0, output_tokens: 0, cached_tokens: 0 };
  const isAnthropic =
    usage.cache_read_input_tokens !== undefined || usage.cache_creation_input_tokens !== undefined;
  let input_tokens = 0;
  let cached_tokens = 0;
  if (isAnthropic) {
    cached_tokens =
      Number(usage.cache_read_input_tokens ?? 0) + Number(usage.cache_creation_input_tokens ?? 0);
    input_tokens = Number(usage.input_tokens ?? usage.inputTokens ?? 0) + cached_tokens;
  } else {
    input_tokens = Number(
      usage.input_tokens ?? usage.inputTokens ?? usage.prompt_tokens ?? usage.promptTokens ?? 0,
    );
    cached_tokens = Number(
      usage.prompt_tokens_details?.cached_tokens ??
        usage.cachedInputTokens ??
        usage.cached_tokens ??
        usage.cachedTokens ??
        0,
    );
  }
  let output_tokens = Number(
    usage.output_tokens ?? usage.outputTokens ?? usage.completion_tokens ?? usage.completionTokens ?? 0,
  );
  const reasoning = Number(usage.reasoningOutputTokens ?? usage.reasoning_tokens ?? 0);
  const total = Number(usage.total_tokens ?? usage.totalTokens ?? 0);
  if (reasoning > 0 && (!total || input_tokens + output_tokens < total)) {
    output_tokens += reasoning;
  }
  return {
    input_tokens: Number.isFinite(input_tokens) && input_tokens > 0 ? Math.round(input_tokens) : 0,
    output_tokens: Number.isFinite(output_tokens) && output_tokens > 0 ? Math.round(output_tokens) : 0,
    cached_tokens: Number.isFinite(cached_tokens) && cached_tokens > 0 ? Math.round(cached_tokens) : 0,
  };
}

function hash(obj) {
  return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex').slice(0, 16);
}

class RunnerHttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * Build a bounded, portable mid-thread handoff prompt from channel/thread messages and active claims.
 * Keeps the original thread goal (first message) intact, prioritizes newest turns fitting inside `maxChars`,
 * summarizes active claimed scopes, and emits an explicit pointer to any omitted `seq` range.
 */
export function buildPortableHandoffContext(
  messages = [],
  { fromAgent = '', toAgent = '', maxChars = 16000, activeClaims = [], threadSeq = null, channelWindow = false, includeWork = false } = {},
) {
  const budget = Math.max(400, Math.min(Number(maxChars) || 16000, 100_000));
  const cleanFrom = String(fromAgent || '').trim().replace(/^@/, '');
  const cleanTo = String(toAgent || '').trim().replace(/^@/, '');

  const headerLines = [
    `[Portable Thread Handoff${cleanFrom ? ` from @${cleanFrom}` : ''}${cleanTo ? ` to @${cleanTo}` : ''}]`,
    threadSeq
      ? `Thread #${threadSeq}. For the full conversation use hub_thread(seq=${threadSeq}).`
      : 'Continue using the active scopes and recent conversation below.',
  ];
  const headerBlock = headerLines.join('\n');

  const rawMsgs = Array.isArray(messages) ? messages : [];
  const filtered = rawMsgs
    .filter((m) => m && typeof m === 'object' && !m.deleted_at && !m.meta?.managed_notice)
    .slice()
    .sort((a, b) => {
      const sa = Number(a.seq);
      const sb = Number(b.seq);
      if (Number.isFinite(sa) && Number.isFinite(sb)) return sa - sb;
      return 0;
    });

  // Active claimed scopes summary (bounded to at most 20% of budget)
  const claimsList = Array.isArray(activeClaims) ? activeClaims.filter((c) => c && !c.expired) : [];
  let claimsBlock = '';
  if (claimsList.length > 0) {
    const claimsCap = Math.min(2000, Math.floor(budget * 0.2));
    const claimLines = ['Active claimed scopes:'];
    for (const c of claimsList.slice(0, 12)) {
      const key = String(c.scope_key || c.target || 'scope').trim();
      const owner = String(c.owner || 'unknown').trim();
      const target = String(c.target || '').trim();
      const paths = Array.isArray(c.paths) && c.paths.length ? ` [paths: ${c.paths.slice(0, 4).join(', ')}]` : '';
      const line = redactSecrets(`- ${key} (@${owner})${target && target !== key ? `: ${target}` : ''}${paths}`).slice(0, 200);
      const candidate = [...claimLines, line].join('\n');
      if (candidate.length > claimsCap && claimLines.length > 1) break;
      claimLines.push(line);
    }
    if (claimLines.length > 1) {
      claimsBlock = claimLines.join('\n');
    }
  }

  const formatTurnLine = (m, maxBody) => {
    const sender = String(m.sender || 'unknown').trim();
    const seqTag = m.seq != null ? ` (#${m.seq})` : '';
    const kindTag = m.kind && m.kind !== 'chat' ? ` [${m.kind}]` : '';
    const subj = m.subject ? `${redactSecrets(String(m.subject)).replace(/\s+/g, ' ').trim()} — ` : '';
    const body = redactSecrets(String(m.body || '')).replace(/\r\n/g, '\n').trim();
    const files = includeWork && m.meta?.managed && Array.isArray(m.meta.diff_file_list)
      ? m.meta.diff_file_list.slice(0, 8).map((f) => redactSecrets(String(f?.path || '')).slice(0, 100)).filter(Boolean)
      : [];
    const changes = files.length ? `Recorded changes (verify locally): ${files.join(', ')}\n` : '';
    const full = `${changes}${subj}${body}`.trim() || '(empty)';
    const clipped = full.length > maxBody ? `${full.slice(0, Math.max(0, maxBody - 1))}…` : full;
    return `- @${sender}${seqTag}${kindTag}: ${clipped}`;
  };

  if (filtered.length === 0) {
    const emptyParts = [headerBlock, claimsBlock, 'No prior messages in thread.'].filter(Boolean);
    const out = emptyParts.join('\n\n');
    return out.length > budget ? `${out.slice(0, Math.max(0, budget - 1))}…` : out;
  }

  const firstMsg = filtered[0];
  const goalCap = Math.min(2000, Math.max(120, Math.floor(budget * 0.25)));
  const goalSender = String(firstMsg.sender || 'unknown').trim();
  const goalSeqTag = firstMsg.seq != null ? ` (#${firstMsg.seq})` : '';
  const goalBodyRaw = redactSecrets(String(firstMsg.body || firstMsg.subject || '')).replace(/\r\n/g, '\n').trim() || '(empty)';
  const goalBody = goalBodyRaw.length > goalCap ? `${goalBodyRaw.slice(0, Math.max(0, goalCap - 1))}…` : goalBodyRaw;
  const goalBlock = `${channelWindow ? 'First message in the channel excerpt' : 'Original thread goal'} (@${goalSender}${goalSeqTag}):\n${goalBody}`;

  const fixedParts = [headerBlock, claimsBlock, goalBlock].filter(Boolean);
  const fixedLen = fixedParts.join('\n\n').length;

  const rest = filtered.slice(1);
  if (rest.length === 0) {
    const out = fixedParts.join('\n\n');
    return out.length > budget ? `${out.slice(0, Math.max(0, budget - 1))}…` : out;
  }

  const makeOmittedPointer = (omittedSlice) => {
    const count = omittedSlice.length;
    const firstSeq = omittedSlice[0]?.seq;
    const lastSeq = omittedSlice[omittedSlice.length - 1]?.seq;
    const sinceSeq =
      firstMsg.seq != null && Number.isFinite(Number(firstMsg.seq))
        ? Number(firstMsg.seq)
        : firstSeq != null && Number.isFinite(Number(firstSeq))
          ? Math.max(0, Number(firstSeq) - 1)
          : 0;
    const rangeText =
      firstSeq != null && lastSeq != null
        ? firstSeq === lastSeq
          ? ` (seq #${firstSeq})`
          : ` (seq #${firstSeq}..#${lastSeq})`
        : '';
    const read = threadSeq ? `hub_thread(seq=${threadSeq})` : `hub_read(since_seq=${sinceSeq})`;
    return `[Omitted ${count} earlier message(s)${rangeText}. Use ${read} to inspect earlier messages if needed.]`;
  };

  // Reserve room for separator + "Recent turns:\n" + worst-case omitted pointer line (~160 chars)
  const pointerReserve = 170;
  const turnsHeader = 'Recent turns:';
  const maxTurnBody = Math.min(2000, Math.max(160, Math.floor(budget * 0.35)));
  const availableForTurns = budget - fixedLen - 2 - turnsHeader.length - 1;

  // First try fitting ALL remaining turns without needing an omitted pointer
  const allFormatted = rest.map((m) => formatTurnLine(m, maxTurnBody));
  const allTurnsJoined = allFormatted.join('\n');
  if (allTurnsJoined.length <= availableForTurns) {
    const out = [...fixedParts, `${turnsHeader}\n${allTurnsJoined}`].join('\n\n');
    return out.length > budget ? `${out.slice(0, Math.max(0, budget - 1))}…` : out;
  }

  // Otherwise prioritize newest turns while reserving space for the omitted seq pointer
  const turnBudget = Math.max(0, availableForTurns - pointerReserve - 2);
  const selectedRev = [];
  let usedChars = 0;
  let firstIncludedRestIdx = rest.length;

  for (let i = rest.length - 1; i >= 0; i--) {
    const line = allFormatted[i];
    const addLen = (selectedRev.length > 0 ? 1 : 0) + line.length;
    if (usedChars + addLen <= turnBudget) {
      selectedRev.push(line);
      usedChars += addLen;
      firstIncludedRestIdx = i;
    } else if (selectedRev.length === 0 && turnBudget >= 60) {
      // Ensure at least a clipped version of the newest turn fits
      const clippedNewest = formatTurnLine(rest[i], Math.max(40, turnBudget - 40));
      selectedRev.push(clippedNewest.slice(0, turnBudget));
      usedChars += selectedRev[0].length;
      firstIncludedRestIdx = i;
      break;
    } else {
      break;
    }
  }

  const omittedSlice = rest.slice(0, firstIncludedRestIdx);
  const pointerLine = omittedSlice.length > 0 ? makeOmittedPointer(omittedSlice) : '';
  const selectedTurns = selectedRev.reverse();
  const turnsBlock = selectedTurns.length ? `${turnsHeader}\n${selectedTurns.join('\n')}` : '';

  const assembled = [...fixedParts, pointerLine, turnsBlock].filter(Boolean).join('\n\n');
  return assembled.length > budget ? `${assembled.slice(0, Math.max(0, budget - 1))}…` : assembled;
}

/** Shared by owner clipboard exports, managed handoffs and automatic failover.
 * With no target identity, exclude all unrevealed blind replies.
 */
export function prepareHandoff(db, ch, {
  toAgent = '', fromAgent = '', replyTo = null, maxChars = 16000, compact = false, includeWork = false,
} = {}) {
  const visible = (message) => toAgent
    ? !db.isMessageHiddenForViewer(message, toAgent)
    : !message.meta?.blind_sealed;
  let root = null;
  if (replyTo != null) {
    if (!['string', 'number'].includes(typeof replyTo) || !Number.isSafeInteger(Number(replyTo)) || Number(replyTo) < 1) {
      throw new RunnerHttpError(400, 'reply_to must be a positive message number');
    }
    const getVisible = (seq) => {
      const message = db.getMessage(seq);
      if (!message || message.channel !== ch.name || message.deleted_at || !visible(message)) {
        throw new RunnerHttpError(404, 'Thread unavailable for this agent in this channel');
      }
      return message;
    };
    const selected = getVisible(replyTo);
    root = selected.reply_to ? getVisible(selected.reply_to) : selected;
  }
  const threadSeq = root?.seq ?? null;
  // Restrict the database query before applying its limit, then keep the goal
  // even if it predates the latest 100 messages. Notices don't count as turns.
  const recent = db.readMessages({ channel: ch.name, reply_to: threadSeq, limit: 100 })
    .filter((m) => m.seq !== threadSeq && !m.meta?.managed_notice && visible(m));
  const history = compact ? recent.slice(-5) : recent;
  if (root) history.unshift(root);
  const activeClaims = includeWork ? db.listClaims({ status: 'active', workspace_id: ch.workspace_id || 'default' }) : [];
  const context = buildPortableHandoffContext(history, {
    fromAgent, toAgent, maxChars, activeClaims, threadSeq, channelWindow: !root, includeWork,
  });
  return { channel: ch.name, reply_to: threadSeq, context, context_chars: context.length };
}

export class RunnerManager {
  /**
   * @param runtime  { db, config, postAndBroadcast, broadcastEvent, getActiveWaiters }
   * @param options  { token, getBaseUrl(), maxHops, sessionFactory(kind, opts), env, keychain,
   *                   onBeforeTurn, onAfterTurn, resolveWorktreeCwd }
   */
  constructor(runtime, options = {}) {
    this.runtime = runtime;
    this.db = runtime.db;
    this.config = runtime.config;
    this.token = options.token || '';
    this.getBaseUrl = options.getBaseUrl || (() => this.config.baseUrl);
    const savedSettings = typeof this.db.getHubSettings === 'function' ? this.db.getHubSettings() : {};
    this.maxHops = Math.max(1, Number(options.maxHops || savedSettings.maxHops || this.config.runners?.maxHops || 4));
    this.sessionFactory = options.sessionFactory || null;
    this.onBeforeTurn = typeof options.onBeforeTurn === 'function' ? options.onBeforeTurn : null;
    this.onAfterTurn = typeof options.onAfterTurn === 'function' ? options.onAfterTurn : null;
    this.resolveWorktreeCwd = typeof options.resolveWorktreeCwd === 'function' ? options.resolveWorktreeCwd : null;
    this.baseEnv = options.env || process.env;
    this.store = new RunnerStore(this.db);
    this.jobs = new JobSupervisor(this.store, {
      defaultCwd: this.config.rootDir,
      baseEnv: this.baseEnv,
      broadcast: (ev, data, ownerOnly = false) => this.runtime.broadcastEvent(ev, data, null, ownerOnly),
      backoffBaseMs: options.jobBackoffMs,
    });
    // BYO API keys live in the OS keychain (tests pass an in-memory one).
    this.keychain = options.keychain || new Keychain();
    // Codex on a ChatGPT login runs one turn at a time (OpenAI: one saved login, no concurrent jobs).
    // Unknown counts as ChatGPT until `codex login status` says otherwise.
    this.codexLogin = { kind: 'unknown', at: 0, checking: false };
    this.agents = new Map(); // id -> { config, session, sessionKey, queue, current, recentRuns, logs }
    this.live = new Map(); // run_id -> live view
    this.pendingApprovals = new Map(); // approval id -> { agentId, requestId, timer }
    this.hopPauses = new Map(); // `${channel}:${target}` -> hop-ceiling pause record
    this.pendingDiffs = new Set(); // in-flight read-only git diff snapshots
    this.detectCache = null;
    this.liveModelsCache = new Map(); // providerId -> { at, result }
    this.cliUpdating = new Set(); // providerIds currently running official self-update
    this.paused = false;
    this.closed = false;
    for (const cfg of this.store.listAgentConfigs()) {
      try {
        const normalized = normalizeAgentConfig(cfg, cfg);
        if (!normalized.uid) {
          normalized.uid = newInstanceUid();
          this.store.saveAgentConfig(normalized);
        }
        const st = this.#newState(normalized);
        if (normalized.maxBudgetUsd != null && normalized.maxBudgetUsd > 0 && typeof this.db.getAgentTotalSpend === 'function') {
          const spent = this.db.getAgentTotalSpend(normalized.id).cost_usd;
          if (spent >= normalized.maxBudgetUsd) {
            st.budgetPaused = true;
            st.budgetPausedReason = `budget cap reached ($${spent.toFixed(4)} / $${normalized.maxBudgetUsd.toFixed(2)})`;
          }
        }
        this.agents.set(normalized.id, st);
        this.#syncAgentRow(normalized, !normalized.enabled || st.budgetPaused || st.authPaused ? 'offline' : 'online', st);
      } catch {
        /* skip a stored config that no longer validates */
      }
    }
    // Managed agents are spawned on demand, so they are genuinely reachable while enabled: keep presence honest.
    this.heartbeat = setInterval(() => {
      for (const st of this.agents.values()) {
        if (!this.paused && !st.config.noChannels && st.config.enabled && !st.budgetPaused && !st.authPaused) {
          this.db.touchAgent(st.config.id, st.current ? 'working' : 'online');
        } else {
          const row = this.db.getAgent(st.config.id);
          if (!row || row.status !== 'offline') this.#syncAgentRow(st.config, 'offline', st);
        }
      }
    }, 60_000);
    this.heartbeat.unref?.();
    this.autoUpdateTimer = setInterval(() => {
      this.maybeRunAutoUpdates().catch(() => {});
    }, 30 * 60_000);
    this.autoUpdateTimer.unref?.();
    this.jobs.startAutoJobs();
  }

  #newState(config) {
    return {
      config,
      session: null,
      sessionKey: '',
      sessionsByChannel: new Map(), // channel -> { session, sessionKey, baseSessionKey, cwd, configSnapshot }
      channelOverrides: new Map(), // channel -> { model?, effort?, approvalMode?, planMode?, worktreeCwd? }
      queue: [],
      current: null,
      finalizing: false,
      recentRuns: [],
      logs: [],
      inventory: null,
      worktreePath: '',
      worktreeCache: { value: null, at: 0, refreshing: false },
      budgetPaused: false,
      budgetPausedReason: '',
      authPaused: false,
      authPausedReason: '',
      lastError: '',
      lastErrorKind: '',
      lastErrorAt: null,
      lastFailedRunId: null,
    };
  }

  #effectiveReadOnlyDirs(c) {
    return [...new Set([...(this.config.runners?.protectedFolders || []), ...(c?.readOnlyDirs || [])].filter(Boolean))];
  }

  #broadcast(event, data, ownerOnly = false) {
    this.runtime.broadcastEvent(event, data, null, ownerOnly);
  }

  #broadcastAgents() {
    this.#broadcast('agents_updated', { agents: this.db.listAgents(this.runtime.getActiveWaiters()) });
    this.#broadcast('runners_updated', { agents: this.listAgents(), paused: this.paused });
  }

  #syncAgentRow(config, status, st = null) {
    const p = PROVIDERS[config.provider];
    const existing = this.db.getAgent(config.id);
    const liveSt = st || this.agents.get(config.id);
    const budgetPaused = Boolean(liveSt?.budgetPaused);
    const authPaused = Boolean(liveSt?.authPaused);
    const authPausedReason = String(liveSt?.authPausedReason || '');
    const nextMeta = {
      ...(existing?.metadata || {}),
      placeholder: false,
      managed: true,
      instance_uid: config.uid,
      role: config.role,
      provider: config.provider,
      approvalMode: config.approvalMode,
      yoloExpiresAt: config.yoloExpiresAt || null,
      maxBudgetUsd: config.maxBudgetUsd ?? null,
      budget_paused: budgetPaused,
      auth_paused: authPaused,
      auth_paused_reason: authPausedReason,
    };
    delete nextMeta.retired_at;
    delete nextMeta.removed_at;
    this.db.upsertAgent({
      id: config.id,
      display_name: config.display_name,
      role: `Managed · ${p.label} · role @${config.role}`,
      model: [config.model || `${config.provider} default`, config.effort].filter(Boolean).join(' · '),
      client: 'agent-hub',
      status: config.enabled && !budgetPaused && !authPaused ? status : 'offline',
      focus: existing?.focus || '',
      metadata: nextMeta,
    });
  }

  // ---------------- Public API ----------------

  async describeProviders({ refresh = false } = {}) {
    if (!refresh && this.detectCache && Date.now() - this.detectCache.at < 60_000) {
      return {
        ...this.detectCache.value,
        maxHops: this.maxHops,
        providers: this.detectCache.value.providers.map((p) => {
          const cachedModels = this.liveModelsCache.get(p.id);
          return {
            ...p,
            updating: this.cliUpdating.has(p.id),
            ...(cachedModels ? { liveModels: cachedModels.result.models, liveModelsCheckedAt: cachedModels.result.checked_at, liveModelsSource: cachedModels.result.source } : {}),
          };
        }),
      };
    }
    const base = describeProviders();
    const providers = await Promise.all(
      base.providers.map(async (p) => {
        const spec = CLI_TOOL_SPECS[p.id] || null;
        const cachedModels = this.liveModelsCache.get(p.id);
        const extra = {
          updateSupported: Boolean(spec?.updateArgs),
          supportsLiveModels: Boolean(spec?.modelsArgs),
          updateNote: spec?.updateNote || '',
          updating: this.cliUpdating.has(p.id),
          liveModels: cachedModels?.result?.models || null,
          liveModelsCheckedAt: cachedModels?.result?.checked_at || null,
          liveModelsSource: cachedModels?.result?.source || null,
        };
        if (!p.command) return { ...p, ...extra, detected: { found: true, path: null, version: null } };
        const cmd = resolveCommand(p.command, { env: this.baseEnv });
        if (!cmd) return { ...p, ...extra, detected: { found: false, path: null, version: null } };
        const version = await readCliVersion(cmd, { env: this.baseEnv });
        return { ...p, ...extra, detected: { found: true, path: cmd.prefixArgs[0] || cmd.file, version } };
      }),
    );
    const value = { ...base, providers, maxHops: this.maxHops };
    this.detectCache = { at: Date.now(), value };
    return value;
  }

  /** Query an installed provider CLI for live models (e.g. `agy models`, `opencode models`, `grok models`) with 10-minute caching. */
  async discoverProviderModels(providerId, { refresh = false } = {}) {
    const pid = String(providerId || '').trim().toLowerCase();
    const p = PROVIDERS[pid] || acpPresetById(pid);
    if (!p) throw new RunnerHttpError(404, `unknown provider '${pid}'`);
    const cached = this.liveModelsCache.get(pid);
    if (!refresh && cached && Date.now() - cached.at < 10 * 60_000) {
      return cached.result;
    }
    const cmd = p.command ? resolveCommand(p.command, { env: this.baseEnv }) : null;
    const result = await discoverCliModels(pid, cmd, { env: this.baseEnv });
    this.liveModelsCache.set(pid, { at: Date.now(), result });
    return result;
  }

  /**
   * Run a provider's official CLI self-update command (`claude update`, `codex update`, `agy update`).
   * Strictly refuses to run while any managed agent using that provider has an active run in flight.
   */
  async updateProviderCli(providerId, { source = 'manual' } = {}) {
    const pid = String(providerId || '').trim().toLowerCase();
    const p = PROVIDERS[pid];
    const spec = CLI_TOOL_SPECS[pid];
    if (!p) throw new RunnerHttpError(404, `unknown provider '${pid}'`);
    if (!spec?.updateArgs) {
      throw new RunnerHttpError(400, spec?.updateNote || `Self-update is not supported for '${pid}'`);
    }
    if (this.cliUpdating.has(pid)) {
      throw new RunnerHttpError(409, `${spec.label} update is already in progress`);
    }
    const busy = [...this.agents.values()].filter((st) => st.config.provider === pid && st.current);
    if (busy.length > 0) {
      const names = busy.map((st) => `@${st.config.id}`).join(', ');
      throw new RunnerHttpError(409, `Cannot update ${spec.label} while ${names} is actively running; wait for the turn to finish or stop it first`);
    }
    const cmd = p.command ? resolveCommand(p.command, { env: this.baseEnv }) : null;
    if (!cmd) throw new RunnerHttpError(404, `${spec.label} binary '${p.command}' is not installed on PATH`);

    this.cliUpdating.add(pid);
    this.#broadcast('providers_updated', { provider: pid, updating: true }, true);
    try {
      const res = await runCliUpdate(pid, cmd, { env: this.baseEnv });
      // If the binary version changed, gracefully stop idle persistent sessions for this provider so the next turn uses the new CLI.
      if (res.ok && res.changed) {
        const stops = [];
        for (const st of this.agents.values()) {
          if (st.config.provider === pid && !st.current) {
            stops.push(this.#stopAllSessions(st));
          }
        }
        await Promise.all(stops);
      }
      this.detectCache = null;
      this.liveModelsCache.delete(pid);
      if (typeof this.db.updateHubSettings === 'function') {
        this.db.updateHubSettings({
          lastCliUpdateCheckAt: res.updated_at,
          appendCliUpdateLog: {
            at: res.updated_at,
            provider: pid,
            ok: res.ok,
            changed: res.changed,
            before_version: res.before_version,
            after_version: res.after_version,
            summary: source === 'auto' ? `[auto] ${res.summary}` : res.summary,
          },
        });
      }
      return res;
    } finally {
      this.cliUpdating.delete(pid);
      this.#broadcast('providers_updated', { provider: pid, updating: false }, true);
    }
  }

  /** Opt-in idle auto-updater triggered periodically only when enabled in Hub Settings. */
  async maybeRunAutoUpdates() {
    if (this.closed || this.paused || typeof this.db.getHubSettings !== 'function') return { ran: false, reason: 'unavailable' };
    const s = this.db.getHubSettings();
    if (!s.autoUpdateClis) return { ran: false, reason: 'disabled' };
    const intervalMs = Math.max(1, Number(s.autoUpdateIntervalHours || 24)) * 3600_000;
    const lastMs = s.lastCliUpdateCheckAt ? Date.parse(s.lastCliUpdateCheckAt) : 0;
    if (lastMs && Date.now() - lastMs < intervalMs) return { ran: false, reason: 'not_due' };

    this.db.updateHubSettings({ lastCliUpdateCheckAt: nowIso() });
    const results = [];
    for (const pid of s.autoUpdateProviders || []) {
      if (this.closed || this.paused) break;
      const p = PROVIDERS[pid];
      if (!p?.command || !CLI_TOOL_SPECS[pid]?.updateArgs) continue;
      if (!resolveCommand(p.command, { env: this.baseEnv })) continue;
      const busy = [...this.agents.values()].some((st) => st.config.provider === pid && st.current);
      if (busy) continue;
      try {
        results.push(await this.updateProviderCli(pid, { source: 'auto' }));
      } catch {
        /* logged inside updateProviderCli */
      }
    }
    return { ran: true, results };
  }

  #stopAllSessions(st) {
    const seen = new Set();
    const stops = [];
    if (st.session) {
      seen.add(st.session);
      stops.push(Promise.resolve(st.session.stop?.()).catch(() => {}));
    }
    if (st.sessionsByChannel) {
      for (const entry of st.sessionsByChannel.values()) {
        if (entry?.session && !seen.has(entry.session)) {
          seen.add(entry.session);
          stops.push(Promise.resolve(entry.session.stop?.()).catch(() => {}));
        }
      }
      st.sessionsByChannel.clear();
    }
    st.session = null;
    st.sessionKey = '';
    return Promise.all(stops);
  }

  #refreshWorktreeCache(st, { force = false } = {}) {
    if (this.closed || st.deleted) return;
    if (!st.config.worktree && !st.worktreePath) {
      st.worktreeCache = { value: null, at: Date.now(), refreshing: false };
      return;
    }
    const cache = st.worktreeCache || { value: null, at: 0, refreshing: false };
    st.worktreeCache = cache;
    if (cache.refreshing) return;
    if (!force && cache.at && Date.now() - cache.at < WORKTREE_CACHE_TTL_MS) return;
    cache.refreshing = true;
    const wtDir = st.worktreePath || worktreePathFor(this.config.dataDir, st.config.id);
    inspectWorktree(wtDir, this.baseEnv)
      .then((info) => {
        if (this.closed || st.deleted) return;
        const prev = cache.value;
        cache.value = info;
        cache.at = Date.now();
        const changed =
          !prev ||
          prev.exists !== info.exists ||
          prev.branch !== info.branch ||
          prev.head !== info.head ||
          prev.dirty !== info.dirty ||
          prev.files_changed !== info.files_changed;
        if (changed) {
          this.#broadcast('runners_updated', { agents: this.listAgents(), paused: this.paused });
        }
      })
      .catch(() => {})
      .finally(() => {
        cache.refreshing = false;
      });
  }

  #cachedWorktreeView(st) {
    if (!st.config.worktree && !st.worktreePath) return null;
    const wtDir = st.worktreePath || worktreePathFor(this.config.dataDir, st.config.id);
    this.#refreshWorktreeCache(st);
    if (st.worktreeCache?.value) return st.worktreeCache.value;
    return {
      exists: Boolean(st.worktreePath),
      path: wtDir,
      branch: '',
      head: '',
      dirty: false,
      files_changed: 0,
      pending: true,
    };
  }

  listAgents() {
    return [...this.agents.values()].map((st) => this.#agentView(st));
  }

  #availableModelsFor(st) {
    const c = st.config;
    const seen = new Set();
    const out = [];
    const add = (id, label = '') => {
      const clean = String(id || '').trim();
      if (!clean || seen.has(clean)) return;
      seen.add(clean);
      out.push({ id: clean, label: String(label || clean).trim() });
    };
    if (c.model) add(c.model, c.model);
    for (const m of c.fallbackModels || []) add(m, m);
    for (const m of st.inventory?.availableModels || []) {
      if (typeof m === 'string') add(m, m);
      else if (m?.id) add(m.id, m.label || m.id);
    }
    const cacheKey = c.provider === 'acp' && c.preset ? c.preset : c.provider;
    const cached = this.liveModelsCache.get(cacheKey)?.result?.models || this.liveModelsCache.get(c.provider)?.result?.models || [];
    for (const m of cached) {
      if (typeof m === 'string') add(m, m);
      else if (m?.id) add(m.id, m.label || m.id);
    }
    const presetModels = (PROVIDERS[c.provider]?.models || []).filter(Boolean);
    for (const m of presetModels) add(m, m);
    return out;
  }

  #computeMcpHealth(mcpPlan, inventory) {
    if (!mcpPlan) return null;
    const expected = (mcpPlan.loads || []).map((label) => String(label).replace(/\s*\([^)]*\)\s*$/, '').trim()).filter(Boolean);
    const invList = Array.isArray(inventory?.mcpServers) ? inventory.mcpServers : null;
    if (!invList) {
      return {
        checked: false,
        connected: [],
        failed: [],
        missing: [],
        configured: expected,
      };
    }
    const byName = new Map(invList.map((s) => [String(s?.name || '').trim().toLowerCase(), s]));
    const connected = [];
    const failed = [];
    const missing = [];
    for (const name of expected) {
      const key = name.toLowerCase();
      const rec = byName.get(key) || (key === 'agent_hub_runner' ? byName.get('agent-hub') : null);
      if (!rec) {
        missing.push(name);
      } else if (/fail|error|disconnect|timeout|denied/i.test(String(rec.status || ''))) {
        failed.push({ name, status: rec.status || 'failed' });
      } else {
        connected.push({ name, status: rec.status || 'connected' });
      }
    }
    for (const s of invList) {
      const n = String(s?.name || '').trim();
      if (!n) continue;
      if (connected.some((c) => c.name.toLowerCase() === n.toLowerCase()) || failed.some((f) => f.name.toLowerCase() === n.toLowerCase())) continue;
      if (/fail|error|disconnect|timeout|denied/i.test(String(s.status || ''))) {
        failed.push({ name: n, status: s.status || 'failed' });
      } else {
        connected.push({ name: n, status: s.status || 'connected' });
      }
    }
    return { checked: true, connected, failed, missing, configured: expected };
  }

  #agentView(st) {
    const session = this.store.getSession(st.config.uid);
    const anyAlive =
      Boolean(st.session && st.session.alive && st.session.persistent) ||
      [...(st.sessionsByChannel?.values() || [])].some((e) => Boolean(e?.session?.alive && e.session.persistent));
    let effectiveMcpPlan = st.mcpPlan;
    if (!effectiveMcpPlan) {
      try {
        effectiveMcpPlan = planUserMcp(st.config.provider, {
          inherit: st.config.inheritUserMcp,
          hubTools: st.config.hubTools,
          env: { ...this.baseEnv, ...(st.config.env || {}) },
          cwd: st.worktreePath || st.config.cwd || this.config.rootDir || null,
          preset: st.config.preset || '',
          hubPort: this.config.port || null,
        });
      } catch {
        effectiveMcpPlan = null;
      }
    }
    const mcpHealth = this.#computeMcpHealth(effectiveMcpPlan, st.inventory);
    return {
      config: st.config,
      state: {
        status: st.budgetPaused
          ? 'budget_paused'
          : st.authPaused
            ? 'auth_paused'
            : !st.config.enabled
              ? 'disabled'
              : st.current
                ? st.current.status
                : 'idle',
        budget_paused: Boolean(st.budgetPaused),
        budget_paused_reason: st.budgetPausedReason || null,
        auth_paused: Boolean(st.authPaused),
        auth_paused_reason: st.authPausedReason || '',
        last_error: st.lastError || '',
        last_error_kind: st.lastErrorKind || '',
        last_error_at: st.lastErrorAt || null,
        last_failed_run_id: st.lastFailedRunId || null,
        available_models: this.#availableModelsFor(st),
        queue: st.queue.length,
        run_id: st.current?.run_id || null,
        process_alive: anyAlive,
        session_id: session?.session_id || null,
        recent_logs: st.logs.slice(-8),
        // Harness inventory from the provider's own startup report (Claude: init event), null until first run.
        harness: st.inventory,
        // Accounts & terms: a block (the agent will not start) or warnings, from src/runners/terms.mjs.
        terms: checkTerms(st.config),
        worktree: this.#cachedWorktreeView(st),
        // Which of the user's own MCP servers this agent loads and which are switched off (previewed live even before first run).
        // Names only: the raw entries (agyKeep) can hold the user's own tokens in env or args.
        mcp: effectiveMcpPlan
          ? {
              provider: effectiveMcpPlan.provider,
              inherit: effectiveMcpPlan.inherit,
              loads: effectiveMcpPlan.loads,
              off: effectiveMcpPlan.off,
              warnings: effectiveMcpPlan.warnings,
              notes: effectiveMcpPlan.notes,
              suppressed_count: effectiveMcpPlan.suppressedNonHub?.length || 0,
              home: effectiveMcpPlan.home || null,
              health: mcpHealth,
            }
          : null,
      },
    };
  }

  #identityCtx() {
    const managed = new Map([...this.agents.values()].map((st) => [st.config.id, st.config]));
    return {
      db: this.db,
      aliases: this.config.aliases,
      defaultHuman: this.config.defaultHuman,
      managed,
      activeWaiters: this.runtime.getActiveWaiters(),
    };
  }

  /** Who holds a handle (external agent, managed instance, role, retired, reserved…), and a free suggestion. */
  checkHandle(handle, base = null) {
    const ctx = this.#identityCtx();
    const status = handleStatus(handle, ctx);
    const suggestion = suggestHandle(base || handle, (h) => handleStatus(h, ctx).free);
    return { handle: String(handle || '').toLowerCase(), ...status, suggestion };
  }

  /** Role names must not collide with a managed handle; a role shadowed by an external agent is allowed but reported. */
  #checkRole(config) {
    if (this.agents.has(config.role) && config.role !== config.id) {
      throw new RunnerHttpError(409, `role '${config.role}' is already the handle of managed agent @${config.role}`);
    }
    const row = this.db.getAgent(config.role);
    if (row && !row.metadata?.managed && !row.metadata?.placeholder) {
      return `@${config.role} belongs to the connected agent @${row.id}, so @${config.role} reaches it, not this role. Use @${config.id} or @${config.role}* for managed instances.`;
    }
    return null;
  }

  createAgent(input) {
    const config = normalizeAgentConfig(input, null);
    const status = handleStatus(config.id, this.#identityCtx());
    const reclaiming = status.kind === 'retired' && input?.reclaim === true;
    if (!status.free && !reclaiming) {
      const { suggestion } = this.checkHandle(config.id);
      const err = new RunnerHttpError(status.kind === 'reserved' || status.kind === 'alias' ? 400 : 409, `${status.detail}. Try @${suggestion}.`);
      err.suggestion = suggestion;
      throw err;
    }
    const warning = this.#checkRole(config);
    // A new participant always gets a fresh, never-reused identity, even when it reuses a retired name.
    config.uid = newInstanceUid();
    // A reclaimed name or a claimed placeholder starts like a brand-new participant: no read position,
    // no claims. Anything the predecessor held must be claimed again explicitly.
    if (reclaiming || status.kind === 'placeholder') this.#retireParticipantState(config.id, 'name reused by a new participant');
    this.store.saveAgentConfig(config);
    this.agents.set(config.id, this.#newState(config));
    this.#syncAgentRow(config, 'online');
    this.#broadcastAgents();
    return { ...this.#agentView(this.agents.get(config.id)), warning };
  }

  /** Serialize Codex turns unless the CLI reports an API-key login. */
  #codexSerial() {
    if (Date.now() - this.codexLogin.at > 10 * 60_000) this.#refreshCodexLogin();
    return this.codexLogin.kind !== 'api-key';
  }

  #refreshCodexLogin() {
    if (this.codexLogin.checking) return;
    const any = [...this.agents.values()].find((o) => o.config.provider === 'codex');
    const cmd = any ? resolveAgentCommand(any.config, PROVIDERS.codex.command, { env: this.baseEnv }) : null;
    if (!cmd) return;
    this.codexLogin.checking = true;
    // `codex login status` is the CLI's own report ("Logged in using ChatGPT" / "using an API key");
    // Agent Hub never opens the login file Codex keeps.
    const child = spawn(cmd.file, [...cmd.prefixArgs, 'login', 'status'], {
      env: buildChildEnv({}, this.baseEnv),
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const done = () => {
      this.codexLogin = { kind: /api key/i.test(out) ? 'api-key' : /chatgpt/i.test(out) ? 'chatgpt' : 'unknown', at: Date.now(), checking: false };
    };
    child.on('error', done);
    child.on('close', done);
    setTimeout(() => killTree(child), 15000).unref?.();
  }

  #kickCodex(except) {
    for (const o of this.agents.values()) {
      if (o !== except && o.config.provider === 'codex' && !o.current && o.queue.length) setImmediate(() => this.#runNext(o));
    }
  }

  /** A channel was renamed: agents that listened in it now listen in the new name. */
  onChannelRenamed(from, to) {
    this.store.renameSessionChannel(from, to);
    for (const st of this.agents.values()) {
      if (st.sessionsByChannel?.has(from)) {
        const entry = st.sessionsByChannel.get(from);
        st.sessionsByChannel.delete(from);
        st.sessionsByChannel.set(to, entry);
      }
      if (!st.config.channels.includes(from)) continue;
      st.config = normalizeAgentConfig({ id: st.config.id, channels: st.config.channels.map((c) => (c === from ? to : c)) }, st.config);
      this.store.saveAgentConfig(st.config);
    }
    for (const st of this.agents.values()) {
      let changed = false;
      for (const q of st.queue) {
        if (q.msg.channel === from) {
          q.msg = { ...q.msg, channel: to };
          changed = true;
        }
      }
      if (changed) this.#broadcastQueue(st);
    }
    for (const [k, v] of [...this.hopPauses.entries()]) {
      if (v.channel === from) {
        this.hopPauses.delete(k);
        this.hopPauses.set(`${to}:${v.target}`, { ...v, channel: to });
      }
    }
    this.#broadcastAgents();
  }

  /**
   * A channel was deleted: drop it from agents' channel lists. An agent that listened only there is saved
   * as "listens nowhere" (noChannels), not as an empty list (every channel) and not with the stale name,
   * which a re-created room would match (Astra #662). Returns those agents.
   */
  onChannelDeleted(name) {
    const stranded = [];
    this.store.deleteSessionChannel(name);
    for (const st of this.agents.values()) {
      if (st.sessionsByChannel?.has(name)) {
        const entry = st.sessionsByChannel.get(name);
        st.sessionsByChannel.delete(name);
        if (!st.current && entry?.session) {
          Promise.resolve(entry.session.stop?.()).catch(() => {});
          if (st.session === entry.session) st.session = null;
        }
      }
      if (!st.config.channels.includes(name)) continue;
      const rest = st.config.channels.filter((c) => c !== name);
      if (!rest.length) stranded.push(st.config.id);
      st.config = normalizeAgentConfig({ id: st.config.id, channels: rest, noChannels: rest.length === 0 }, st.config);
      this.store.saveAgentConfig(st.config);
    }
    for (const st of this.agents.values()) {
      const kept = st.queue.filter((q) => q.msg.channel !== name);
      const removed = st.queue.length !== kept.length;
      for (const q of st.queue) if (q.msg.channel === name) this.store.updateRun(q.run.id, { status: 'not_started', error: `#${name} was deleted`, ended_at: nowIso() });
      st.queue = kept;
      if (removed) this.#broadcastQueue(st);
    }
    for (const [k, v] of [...this.hopPauses.entries()]) {
      if (v.channel === name) this.hopPauses.delete(k);
    }
    this.#broadcastAgents();
    return stranded;
  }

  updateAgent(id, patch) {
    const st = this.agents.get(id);
    if (!st) throw new RunnerHttpError(404, `managed agent '${id}' not found`);
    const prevConfig = st.config;
    const config = normalizeAgentConfig({ ...patch, id }, st.config);
    const warning = config.role !== st.config.role ? this.#checkRole(config) : null;
    this.store.saveAgentConfig(config);
    st.config = config;
    st.mcpPlan = null; // refresh live MCP plan on next view/run
    const spent = typeof this.db.getAgentTotalSpend === 'function' ? this.db.getAgentTotalSpend(id).cost_usd : 0;
    if (st.budgetPaused) {
      if (config.maxBudgetUsd == null || spent < config.maxBudgetUsd || patch?.clearBudgetPause === true) {
        st.budgetPaused = false;
        st.budgetPausedReason = '';
      }
    } else if (config.maxBudgetUsd != null && config.maxBudgetUsd > 0 && spent >= config.maxBudgetUsd) {
      st.budgetPaused = true;
      st.budgetPausedReason = `budget cap reached ($${spent.toFixed(4)} / $${config.maxBudgetUsd.toFixed(2)})`;
    }
    const credsOrModelChanged =
      config.apiKeyRef !== prevConfig.apiKeyRef ||
      config.apiKeyEnv !== prevConfig.apiKeyEnv ||
      config.model !== prevConfig.model ||
      config.baseUrl !== prevConfig.baseUrl;
    if (st.authPaused && (patch?.enabled === true || patch?.clearAuthPause === true || credsOrModelChanged)) {
      st.authPaused = false;
      st.authPausedReason = '';
      this.runtime.autoWake?.resetCircuitBreaker?.(id);
    }
    if (credsOrModelChanged) {
      st.lastError = '';
      st.lastErrorKind = '';
      this.runtime.autoWake?.resetCircuitBreaker?.(id);
    }
    if (!st.current) {
      // Apply new flags on the next turn (the provider session ids are kept and resumed per channel).
      this.#stopAllSessions(st).catch(() => {});
    }
    this.#syncAgentRow(config, st.budgetPaused || st.authPaused ? 'offline' : st.current ? 'working' : 'online', st);
    this.#broadcastAgents();
    return { ...this.#agentView(st), warning };
  }

  deleteAgent(id) {
    const st = this.agents.get(id);
    if (!st) throw new RunnerHttpError(404, `managed agent '${id}' not found`);
    st.deleted = true;
    const hadQueued = st.queue.length > 0;
    for (const item of st.queue) this.store.updateRun(item.run.id, { status: 'cancelled', ended_at: nowIso() });
    st.queue = [];
    if (hadQueued) this.#broadcastQueue(st);
    if (st.current) {
      const ctx = st.current;
      st.current = null;
      this.#closeOutRun(st, ctx, 'agent deleted mid-run; check its work');
    }
    const stopP = this.#stopAllSessions(st).catch(() => {});
    this.agents.delete(id);
    for (const [k, v] of [...this.hopPauses.entries()]) {
      if (v.target === id) this.hopPauses.delete(k);
    }
    // Provider session goes; private notes and runs stay attached to the retired uid (history/provenance)
    // and are never visible to a later agent that reclaims this name.
    this.store.deleteAgentConfig(id, st.config.uid);
    // Clean up an untouched worktree once the child releases its cwd handle; leave dirty worktrees intact.
    if (st.config.worktree || st.worktreePath) {
      stopP
        .then(() =>
          removeAgentWorktree({
            repoDir: st.config.cwd || this.config.rootDir,
            worktreeDir: worktreePathFor(this.config.dataDir, id),
            force: false,
            env: this.baseEnv,
          }),
        )
        .catch(() => {});
    }
    this.#retireParticipantState(id, `owner ${id} (${st.config.uid}) was deleted`);
    if (this.db.hasTable?.('channel_members')) {
      this.db.db.prepare('DELETE FROM channel_members WHERE agent_id = ?').run(id);
    }
    const row = this.db.getAgent(id);
    if (row) this.db.upsertAgent({ id, status: 'offline', metadata: { ...row.metadata, managed: false, retired_at: nowIso() } });
    try {
      this.onAgentDeleted?.(id);
    } catch {
      /* ignore */
    }
    this.#broadcastAgents();
    return { ok: true };
  }

  interrupt(id) {
    const st = this.agents.get(id);
    if (!st) throw new RunnerHttpError(404, `managed agent '${id}' not found`);
    const dropped = st.queue.length;
    for (const item of st.queue) this.store.updateRun(item.run.id, { status: 'cancelled', ended_at: nowIso() });
    st.queue = [];
    if (dropped) this.#broadcastQueue(st);
    if (!st.current) return { ok: true, interrupted: false, dropped };
    return { ...this.#interruptCurrent(st), dropped };
  }

  stopStudioTurn(id, runId) {
    const st = this.agents.get(id);
    if (st?.current?.studio && st.current.run_id === runId) return this.#interruptCurrent(st);
    if (st?.queue.some(item => item.studio && item.run.id === runId)) return this.removeQueuedTurn(id, runId);
  }

  #interruptCurrent(st) {
    const ctx = st.current;
    ctx.interrupted = true;
    const activeSession = ctx.session || (ctx.studio ? null : st.session);
    const sent = activeSession?.interrupt() || false;
    // If the provider does not unwind promptly, kill it; the adapter then ends the turn.
    setTimeout(() => {
      if (st.current === ctx && activeSession) {
        activeSession.stop();
      }
    }, 6000).unref?.();
    return { ok: true, interrupted: sent };
  }

  /**
   * Interrupt any active run and drop any queued runs for `agentId` (or managed runners sharing its role)
   * strictly inside `channel`, leaving active/queued runs in all other channels untouched.
   */
  stopChannelRunsForAgent(agentId, channel) {
    const cleanId = String(agentId || '').trim().toLowerCase().replace(/^@/, '');
    const cleanCh = String(channel || '').trim().toLowerCase().replace(/^#/, '');
    if (!cleanId || !cleanCh) return { ok: true, interrupted: false, dropped: 0, affected: [] };

    const chRow = this.db.getChannel(cleanCh);
    const workspaceId = chRow?.workspace_id || 'default';
    const roster = typeof this.db.getChannelRoster === 'function' ? this.db.getChannelRoster(cleanCh, workspaceId) : null;

    let interruptedAny = false;
    let totalDropped = 0;
    const affected = [];

    for (const st of this.agents.values()) {
      const id = st.config.id;
      const role = st.config.role;
      const matches = id === cleanId || (role === cleanId && !(roster?.members || []).includes(id));
      if (!matches) continue;

      const kept = [];
      let dropped = 0;
      for (const item of st.queue) {
        if (item.msg?.channel === cleanCh) {
          this.store.updateRun(item.run.id, { status: 'cancelled', error: `Removed from #${cleanCh}`, ended_at: nowIso() });
          dropped += 1;
        } else {
          kept.push(item);
        }
      }
      if (dropped > 0) {
        st.queue = kept;
        totalDropped += dropped;
        this.#broadcastQueue(st);
      }

      let interrupted = false;
      if (st.current && (st.current.channel === cleanCh || st.current.msg?.channel === cleanCh)) {
        st.current.interrupted = true;
        st.current.kickedFromChannel = cleanCh;
        const activeSession = st.current.session || st.sessionsByChannel?.get(cleanCh)?.session || st.session;
        interrupted = Boolean(activeSession?.interrupt?.());
        const ctx = st.current;
        setTimeout(() => {
          if (st.current === ctx && activeSession) {
            Promise.resolve(activeSession.stop?.()).catch(() => {});
          }
        }, 6000).unref?.();
        interruptedAny = true;
      }

      if (dropped > 0 || interrupted) {
        affected.push(id);
      }
    }

    if (affected.length > 0) {
      this.#broadcastAgents();
    }
    return { ok: true, interrupted: interruptedAny, dropped: totalDropped, affected };
  }

  resetSession(id, channel = null) {
    const st = this.agents.get(id);
    if (!st) throw new RunnerHttpError(404, `managed agent '${id}' not found`);
    if (st.current) throw new RunnerHttpError(409, 'agent is running; interrupt it first');
    const ch = channel ? String(channel).trim() : null;
    if (ch && st.sessionsByChannel?.has(ch)) {
      const entry = st.sessionsByChannel.get(ch);
      st.sessionsByChannel.delete(ch);
      if (entry?.session) {
        Promise.resolve(entry.session.stop?.()).catch(() => {});
        if (st.session === entry.session) st.session = null;
      }
      this.store.clearSession(st.config.uid, ch);
    } else if (ch) {
      this.store.clearSession(st.config.uid, ch);
    } else {
      this.#stopAllSessions(st).catch(() => {});
      this.store.clearSession(st.config.uid);
    }
    if (st.authPaused) {
      st.authPaused = false;
      st.authPausedReason = '';
    }
    this.#syncAgentRow(st.config, st.budgetPaused ? 'offline' : 'online', st);
    this.#broadcastAgents();
    return { ok: true, channel: ch };
  }

  /**
   * Compact and reset a long context session cleanly, saving a deterministic summary note
   * to memory so continuity survives the fresh provider session.
   */
  async compactSession(agentId, channel = '', { summary = '', maxMessages = 16 } = {}) {
    const st = this.agents.get(agentId);
    if (!st) throw new RunnerHttpError(404, `managed agent '${agentId}' not found`);
    if (st.current) throw new RunnerHttpError(409, 'agent is running; interrupt it first before compacting');
    const ch = String(channel || '').trim();
    let compactSummary = redactSecrets(String(summary || '').trim()).slice(0, 3000);
    if (!compactSummary) {
      const recent = ch
        ? this.db.filterMessagesForViewer(
            this.db.readMessages({ channel: ch, limit: Math.max(1, Math.min(Number(maxMessages) || 16, 40)) }),
            agentId,
          )
        : [];
      const lines = recent
        .filter((m) => !m.meta?.managed_notice)
        .slice(-12)
        .map((m) => `- @${m.sender} (#${m.seq}): ${String(m.body || '').replace(/\s+/g, ' ').trim().slice(0, 180)}`);
      const recentRuns = this.store.listRuns({ agent: agentId, limit: 5 }).filter((r) => !ch || r.channel === ch);
      const runLine = recentRuns.length
        ? `Recent runs: ${recentRuns.map((r) => `${r.id} (${r.status}, $${Number(r.cost_usd || 0).toFixed(4)})`).join(', ')}.`
        : '';
      compactSummary = redactSecrets(
        [
          `Session compacted${ch ? ` in #${ch}` : ''} at ${nowIso()}.`,
          runLine,
          ...(lines.length ? ['Key recent context:', ...lines] : []),
        ]
          .filter(Boolean)
          .join('\n'),
      ).slice(0, 3500);
    }

    let note = null;
    if (compactSummary) {
      try {
        note = this.store.addMemory({
          agent_id: agentId,
          owner_uid: st.config.uid,
          scope: 'private',
          content: compactSummary,
          tags: ['compaction', ...(ch ? [`channel:${ch}`] : [])],
          source: 'compaction',
        });
      } catch {
        /* ignore */
      }
    }

    if (ch && st.sessionsByChannel?.has(ch)) {
      const entry = st.sessionsByChannel.get(ch);
      st.sessionsByChannel.delete(ch);
      if (entry?.session) {
        await Promise.resolve(entry.session.stop?.()).catch(() => {});
        if (st.session === entry.session) st.session = null;
      }
      this.store.clearSession(st.config.uid, ch);
    } else if (ch) {
      this.store.clearSession(st.config.uid, ch);
    } else {
      await this.#stopAllSessions(st);
      this.store.clearSession(st.config.uid);
    }
    this.#broadcastAgents();
    return {
      ok: true,
      agent_id: agentId,
      channel: ch || null,
      summary: compactSummary,
      memory_id: note?.id ?? null,
      compacted_at: nowIso(),
    };
  }

  // ---------------- Visible Editable Prompt Queue ----------------

  #serializeQueue(st) {
    return st.queue.map((q, index) => ({
      id: q.id,
      run_id: q.run.id,
      agent_id: st.config.id,
      channel: q.msg.channel,
      trigger_seq: q.msg.seq ?? null,
      text: q.overrideText ?? q.msg.body ?? '',
      mode: q.mode || 'queue',
      overrides: q.overrides || null,
      position: index,
      created_at: q.created_at,
    }));
  }

  #broadcastQueue(st) {
    this.#broadcast('run_queue', {
      agent_id: st.config.id,
      queue: this.#serializeQueue(st),
    });
  }

  listQueue(agentId) {
    const st = this.agents.get(agentId);
    if (!st) throw new RunnerHttpError(404, `managed agent '${agentId}' not found`);
    return this.#serializeQueue(st);
  }

  updateQueuedTurn(agentId, itemId, { text, mode, overrides } = {}) {
    const st = this.agents.get(agentId);
    if (!st) throw new RunnerHttpError(404, `managed agent '${agentId}' not found`);
    const idx = st.queue.findIndex((q) => q.id === itemId || q.run.id === itemId);
    if (idx === -1) throw new RunnerHttpError(404, `queued turn '${itemId}' not found`);
    const item = st.queue[idx];
    if (item.studio) throw new RunnerHttpError(409, 'Stop the Studio session before changing an assigned turn.');
    if (text !== undefined) {
      const clean = String(text ?? '').trim();
      if (!clean) throw new RunnerHttpError(400, 'queued turn text cannot be empty');
      if (clean.length > 20000) throw new RunnerHttpError(400, 'queued turn text exceeds 20000 characters');
      item.overrideText = clean;
      item.msg = { ...item.msg, body: clean };
    }
    if (mode !== undefined) {
      const m = String(mode).trim().toLowerCase();
      if (m !== 'queue' && m !== 'steer') throw new RunnerHttpError(400, "queue mode must be 'queue' or 'steer'");
      item.mode = m;
      if (m === 'steer' && idx > 0) {
        st.queue.splice(idx, 1);
        const firstNonSteer = st.queue.findIndex((q) => q.mode !== 'steer');
        if (firstNonSteer === -1) st.queue.push(item);
        else st.queue.splice(firstNonSteer, 0, item);
      }
    }
    if (overrides !== undefined) {
      item.overrides = overrides && typeof overrides === 'object' ? { ...overrides } : null;
    }
    this.#broadcastQueue(st);
    this.#broadcastAgents();
    const queue = this.#serializeQueue(st);
    return { ok: true, item: queue.find((q) => q.id === item.id) || null, queue };
  }

  reorderQueue(agentId, orderedIds) {
    const st = this.agents.get(agentId);
    if (!st) throw new RunnerHttpError(404, `managed agent '${agentId}' not found`);
    if (!Array.isArray(orderedIds)) throw new RunnerHttpError(400, 'orderedIds must be an array of queue item ids');
    const byId = new Map();
    for (const q of st.queue) {
      byId.set(q.id, q);
      byId.set(q.run.id, q);
    }
    const next = [];
    const seen = new Set();
    for (const rawId of orderedIds) {
      const item = byId.get(String(rawId));
      if (!item) throw new RunnerHttpError(400, `unknown queued turn id '${rawId}'`);
      if (seen.has(item)) continue;
      seen.add(item);
      next.push(item);
    }
    for (const q of st.queue) {
      if (!seen.has(q)) next.push(q);
    }
    st.queue = next;
    this.#broadcastQueue(st);
    this.#broadcastAgents();
    return { ok: true, queue: this.#serializeQueue(st) };
  }

  removeQueuedTurn(agentId, itemId) {
    const st = this.agents.get(agentId);
    if (!st) throw new RunnerHttpError(404, `managed agent '${agentId}' not found`);
    const idx = st.queue.findIndex((q) => q.id === itemId || q.run.id === itemId);
    if (idx === -1) throw new RunnerHttpError(404, `queued turn '${itemId}' not found`);
    const [removed] = st.queue.splice(idx, 1);
    this.store.updateRun(removed.run.id, { status: 'cancelled', error: 'removed from queue', ended_at: nowIso() });
    this.#broadcastQueue(st);
    this.#broadcastAgents();
    return { ok: true, removed: removed.id, queue: this.#serializeQueue(st) };
  }

  /** Per-channel live turn overrides (model, effort, approvalMode, planMode, worktreeCwd) without respawning. */
  setChannelOverrides(agentId, channel, overrides = null) {
    const st = this.agents.get(agentId);
    if (!st) throw new RunnerHttpError(404, `managed agent '${agentId}' not found`);
    const ch = String(channel || 'general').trim() || 'general';
    if (!overrides || typeof overrides !== 'object' || Object.keys(overrides).length === 0) {
      st.channelOverrides.delete(ch);
      this.#broadcastAgents();
      return { ok: true, agent_id: agentId, channel: ch, overrides: null };
    }
    const clean = {};
    if (overrides.model !== undefined) clean.model = String(overrides.model || '').trim();
    if (overrides.effort !== undefined) clean.effort = String(overrides.effort || '').trim();
    if (overrides.approvalMode !== undefined) {
      const am = String(overrides.approvalMode || '').trim();
      if (am === 'yolo') throw new RunnerHttpError(400, "cannot enable 'yolo' via channel override; update agent config with confirmYolo: true");
      if (am && !(PROVIDERS[st.config.provider]?.approvalModes || []).includes(am)) {
        throw new RunnerHttpError(400, `invalid approvalMode '${am}' for provider '${st.config.provider}'`);
      }
      if (am) clean.approvalMode = am;
    }
    if (overrides.planMode !== undefined) clean.planMode = Boolean(overrides.planMode);
    if (overrides.worktreeCwd !== undefined) clean.worktreeCwd = String(overrides.worktreeCwd || '').trim();
    st.channelOverrides.set(ch, clean);
    this.#broadcastAgents();
    return { ok: true, agent_id: agentId, channel: ch, overrides: clean };
  }

  getChannelOverrides(agentId, channel = 'general') {
    const st = this.agents.get(agentId);
    if (!st) throw new RunnerHttpError(404, `managed agent '${agentId}' not found`);
    const ch = String(channel || 'general').trim() || 'general';
    return st.channelOverrides.get(ch) || null;
  }

  /** Return structured turn events & timeline for a live or completed run. */
  getRunEvents(runId) {
    const liveAgent = [...this.agents.values()].find((st) => st.current?.run_id === runId);
    if (liveAgent?.current) {
      const ctx = liveAgent.current;
      return {
        run_id: runId,
        live: true,
        events: ctx.events.slice(),
        timeline: ctx.timeline.slice(),
        thinking: ctx.thinking ? redactSecrets(ctx.thinking).slice(0, 4000) : '',
        plan: ctx.plan || [],
        usage_live: ctx.usageLive || null,
        checkpoint_before: ctx.checkpointBefore || null,
        checkpoint_after: ctx.checkpointAfter || null,
      };
    }
    const run = this.store.getRun(runId);
    if (!run) return null;
    const events = this.store.getRunEvents(runId) || [];
    const timeline = this.store.getRunTimeline(runId) || [];
    return {
      run_id: runId,
      live: false,
      events,
      timeline,
      checkpoint_before: run.checkpoint_before || null,
      checkpoint_after: run.checkpoint_after || null,
    };
  }

  liveRuns() {
    return [...this.live.values()];
  }

  pause({ interruptRunning = false } = {}) {
    this.paused = true;
    let interrupted = 0;
    if (interruptRunning) {
      for (const st of this.agents.values()) {
        if (st.current) {
          this.interrupt(st.config.id);
          interrupted++;
        }
      }
    }
    this.#broadcastAgents();
    return { ok: true, paused: true, interrupted };
  }

  resume() {
    this.paused = false;
    this.#broadcastAgents();
    for (const st of this.agents.values()) {
      if (!st.current && st.queue.length) setImmediate(() => this.#runNext(st));
    }
    return { ok: true, paused: false };
  }

  budgetSummary() {
    const now = new Date();
    const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
    const rows = this.store.dailySpend(since);
    const byId = new Map(rows.map((r) => [r.agent_id, { spent_usd: Number(r.spent_usd || 0), runs: Number(r.runs || 0) }]));
    const by_agent = [];
    for (const st of this.agents.values()) {
      const id = st.config.id;
      const rec = byId.get(id) || { spent_usd: 0, runs: 0 };
      const cap = st.config.dailyBudgetUsd ?? null;
      by_agent.push({
        agent_id: id,
        spent_usd: Number(rec.spent_usd.toFixed(6)),
        runs: rec.runs,
        daily_budget_usd: cap,
        exceeded: cap != null && rec.spent_usd >= cap,
      });
      byId.delete(id);
    }
    for (const [id, rec] of byId.entries()) {
      by_agent.push({ agent_id: id, spent_usd: Number(rec.spent_usd.toFixed(6)), runs: rec.runs, daily_budget_usd: null, exceeded: false });
    }
    const total_usd = Number(by_agent.reduce((s, x) => s + x.spent_usd, 0).toFixed(6));
    return { paused: this.paused, since, total_usd, by_agent };
  }

  usageSummary({ days = 7 } = {}) {
    const raw = this.store.usageSummary({ days });
    const periodMap = new Map(raw.agentRows.map((r) => [r.agent_id, r]));
    const todayMap = new Map(raw.todayRows.map((r) => [r.agent_id, r]));
    const by_agent = [];
    for (const st of this.agents.values()) {
      const id = st.config.id;
      const p = periodMap.get(id);
      const t = todayMap.get(id);
      const cap = st.config.dailyBudgetUsd ?? null;
      const todayUsd = Number(Number(t?.spent_usd || 0).toFixed(6));
      by_agent.push({
        agent_id: id,
        provider: st.config.provider,
        model: st.config.model || '',
        spent_usd: Number(Number(p?.spent_usd || 0).toFixed(6)),
        runs: Number(p?.runs || 0),
        input_tokens: Number(p?.input_tokens || 0),
        output_tokens: Number(p?.output_tokens || 0),
        today_usd: todayUsd,
        today_runs: Number(t?.runs || 0),
        daily_budget_usd: cap,
        exceeded: cap != null && todayUsd >= cap,
      });
      periodMap.delete(id);
      todayMap.delete(id);
    }
    for (const [id, p] of periodMap.entries()) {
      const t = todayMap.get(id);
      by_agent.push({
        agent_id: id,
        provider: '',
        model: '',
        spent_usd: Number(Number(p.spent_usd || 0).toFixed(6)),
        runs: Number(p.runs || 0),
        input_tokens: Number(p.input_tokens || 0),
        output_tokens: Number(p.output_tokens || 0),
        today_usd: Number(Number(t?.spent_usd || 0).toFixed(6)),
        today_runs: Number(t?.runs || 0),
        daily_budget_usd: null,
        exceeded: false,
      });
    }
    by_agent.sort((a, b) => b.spent_usd - a.spent_usd || b.runs - a.runs || a.agent_id.localeCompare(b.agent_id));
    const totals = {
      spent_usd: Number(by_agent.reduce((s, x) => s + x.spent_usd, 0).toFixed(6)),
      runs: by_agent.reduce((s, x) => s + x.runs, 0),
      input_tokens: by_agent.reduce((s, x) => s + x.input_tokens, 0),
      output_tokens: by_agent.reduce((s, x) => s + x.output_tokens, 0),
      today_usd: Number(by_agent.reduce((s, x) => s + x.today_usd, 0).toFixed(6)),
      today_runs: by_agent.reduce((s, x) => s + x.today_runs, 0),
    };
    return {
      paused: this.paused,
      days: raw.days,
      since: raw.since,
      today: raw.today,
      totals,
      daily: raw.daily,
      by_agent,
    };
  }

  async systemHealth() {
    const entries = [
      { label: 'Hub data', path: this.config.dataDir },
      { label: 'Hub workspace', path: this.config.rootDir },
    ];
    for (const st of this.agents.values()) {
      if (st.config.enabled && st.config.cwd) {
        entries.push({ label: `@${st.config.id}`, path: st.config.cwd });
      }
    }
    const disk = await checkDiskHealth(entries);
    return {
      ...disk,
      paused: this.paused,
      protected_folders: this.config.runners?.protectedFolders || [],
    };
  }

  decideApproval(
    approvalId,
    {
      decision,
      message = '',
      note = '',
      by = '',
      saveRule = false,
      remember = false,
      ruleScope = 'agent',
      rulePattern = '',
      ruleCwdPrefix = undefined,
      updatedInput = undefined,
    } = {},
  ) {
    const pending = this.pendingApprovals.get(approvalId);
    const record = this.store.getApproval(approvalId);
    if (!record) throw new RunnerHttpError(404, `approval '${approvalId}' not found`);
    if (!pending || record.status !== 'pending') throw new RunnerHttpError(409, `approval '${approvalId}' is already ${record.status}`);
    const allowed = ['allow', 'allow_always', 'deny'];
    if (!allowed.includes(decision)) throw new RunnerHttpError(400, `decision must be one of ${allowed.join(', ')}`);
    if (decision !== 'deny' && pending.studio && !pending.studio.active()) {
      throw new RunnerHttpError(409, 'This Studio assignment is no longer active.');
    }
    const shouldSaveRule = Boolean(saveRule || remember);
    if ((decision === 'allow_always' || shouldSaveRule) && record.protected) {
      throw new RunnerHttpError(400, 'protected actions can only be allowed once');
    }
    const effectiveNote = String(message || note || '').trim();
    const st = this.agents.get(pending.agentId);
    let saved_rule = null;
    if (decision !== 'deny' && shouldSaveRule) {
      const derivedPattern = String(
        rulePattern ||
          (Array.isArray(record.input?.command) ? record.input.command.join(' ') : record.input?.command) ||
          record.summary ||
          '',
      ).trim();
      const derivedCwd =
        ruleCwdPrefix !== undefined
          ? String(ruleCwdPrefix || '')
          : String(record.input?.cwd || st?.worktreePath || st?.config?.cwd || '');
      const norm = normalizeApprovalRule({
        agent_id: ruleScope === 'all' ? '*' : record.agent_id,
        tool_name: record.tool_name,
        pattern: derivedPattern,
        cwd_prefix: derivedCwd,
      });
      saved_rule = this.store.createApprovalRule({ ...norm, created_by: by });
    }
    clearTimeout(pending.timer);
    this.pendingApprovals.delete(approvalId);
    const status = decision === 'deny' ? 'denied' : 'allowed';
    const resolved = this.store.resolveApproval(approvalId, { status, decided_by: by, note: effectiveNote });
    const targetSession = pending.session || st?.current?.session || st?.session;
    const forwardedUpdatedInput = updatedInput && typeof updatedInput === 'object' ? updatedInput : undefined;
    const ok = targetSession?.respondPermission(pending.requestId, {
      behavior: decision === 'deny' ? 'deny' : 'allow',
      always: decision === 'allow_always',
      message: effectiveNote ? `The human declined and said: ${effectiveNote}` : undefined,
      ...(forwardedUpdatedInput ? { updatedInput: forwardedUpdatedInput } : {}),
    });
    this.#afterApproval(st, resolved);
    return { ok: Boolean(ok), approval: resolved, ...(saved_rule ? { saved_rule } : {}) };
  }

  #afterApproval(st, approval) {
    if (!approval) return;
    const view = this.live.get(approval.run_id);
    if (view) {
      view.approvals = view.approvals.map((a) => (a.id === approval.id ? approval : a));
      if (!view.approvals.some((a) => a.status === 'pending')) view.status = 'running';
      this.#broadcast('run_status', { run_id: view.run_id, status: view.status });
    }
    if (st?.current && st.current.run_id === approval.run_id && !view?.approvals.some((a) => a.status === 'pending')) {
      st.current.status = 'running';
      this.store.updateRun(approval.run_id, { status: 'running' });
    }
    this.#broadcast('approval_resolved', { approval });
    this.#broadcast('runners_updated', { agents: this.listAgents() });
  }

  // ---------------- Routing ----------------

  #isAllowedByChannelRoster(st, channel, { isBroadcastAll = false } = {}) {
    if (typeof this.db.isAgentAllowedInChannel !== 'function') return true;
    const chRow = this.db.getChannel(channel);
    const workspaceId = chRow?.workspace_id || 'default';
    const id = st.config.id;
    const role = st.config.role;
    const roster = typeof this.db.getChannelRoster === 'function' ? this.db.getChannelRoster(channel, workspaceId) : null;

    // Explicit override on the runner's exact ID always wins
    if (roster?.kicked?.includes(id)) return false;
    if (roster?.members?.includes(id)) {
      return this.db.isAgentAllowedInChannel(channel, id, { workspaceId, isBroadcastAll });
    }

    // In Only-invited (restricted) mode, an uninvited managed runner NEVER fires via role alias
    // (keeps RunnerManager 100% in sync with effective_all when e.g. external `codex` is invited but `codex-2` is not).
    if (roster?.restricted) {
      return false;
    }

    // In unrestricted channels, kicking a role alias (e.g. 'codex') also blocks runners with that role (e.g. 'codex-2')
    if (role && role !== id && roster?.kicked?.includes(role)) {
      return false;
    }

    return this.db.isAgentAllowedInChannel(channel, id, { workspaceId, isBroadcastAll });
  }

  #isHumanSender(msg) {
    const sender = String(msg?.sender || '').trim().toLowerCase();
    const defaultHuman = String(this.config.defaultHuman || 'human').trim().toLowerCase();
    if (msg?.meta?.human === true || msg?.meta?.human_teammate === true) return true;
    if (msg?.meta?.actor === 'human' && sender === defaultHuman) return true;
    if (sender === 'human' || sender === 'owner' || sender === 'user') return true;
    if (sender && sender === defaultHuman && msg?.meta?.managed !== true) return true;
    return false;
  }

  #handleHopCeiling(st, msg, hop) {
    const sender = String(msg?.sender || '').trim();
    const activeLeases =
      typeof this.db.listClaims === 'function' && sender
        ? this.db.listClaims({ status: 'active' }).filter((c) => c.owner === sender && !c.expired)
        : [];
    const scopePaths = [];
    for (const c of activeLeases) {
      const candidates =
        Array.isArray(c.paths) && c.paths.length > 0
          ? c.paths
          : [c.file_path || c.target || c.scope_key].filter(Boolean);
      for (const p of candidates) {
        const clean = String(p || '').trim();
        if (clean && !scopePaths.includes(clean)) scopePaths.push(clean);
      }
    }
    const leaseNote =
      activeLeases.length > 0
        ? ` Active file leases still held by @${sender}: ${scopePaths
            .slice(0, 4)
            .map((p) => `\`${p}\``)
            .join(', ')}${scopePaths.length > 4 ? ` (+${scopePaths.length - 4} more)` : ''} (release in Scopes or click Resume).`
        : '';
    this.#notice(
      msg,
      `\`${st.config.id}\` was not started: this conversation already passed ${this.maxHops} agent-to-agent hops. Mention it yourself to continue.${leaseNote}`,
      st.config.id,
    );
    const leasePayload = activeLeases.map((c) => ({
      id: c.id,
      scope: c.scope_key || (Array.isArray(c.paths) && c.paths[0]) || c.target || '',
      scope_key: c.scope_key || '',
      target: c.target || '',
      paths: Array.isArray(c.paths) ? c.paths : [],
      owner: c.owner,
      expires_at: c.expires_at || null,
      worktree: c.worktree || '',
    }));
    const pauseKey = `${msg.channel}:${st.config.id}`;
    this.hopPauses.set(pauseKey, {
      channel: msg.channel,
      seq: msg.seq ?? null,
      from: sender,
      target: st.config.id,
      agent: st.config.id,
      hop,
      max_hops: this.maxHops,
      maxHops: this.maxHops,
      paused_at: nowIso(),
      reason: `${this.maxHops}-hop ceiling reached (${sender ? `@${sender} -> ` : ''}@${st.config.id})`,
      active_leases: leasePayload,
    });
    if (this.hopPauses.size > 200) {
      const firstKey = this.hopPauses.keys().next().value;
      if (firstKey) this.hopPauses.delete(firstKey);
    }
    this.#broadcast('hop_ceiling', {
      channel: msg.channel,
      seq: msg.seq ?? null,
      from: sender,
      target: st.config.id,
      hop,
      maxHops: this.maxHops,
      active_leases: leasePayload,
    });
  }

  /** Approve a queued agent-to-agent relay (optionally editing the forwarded body) and enqueue the target runner. */
  approveRelay(id, { edited_body } = {}) {
    const cleanId = String(id || '').trim();
    if (!cleanId) throw new RunnerHttpError(400, 'relay id is required');
    const existing = typeof this.db.getPendingRelay === 'function' ? this.db.getPendingRelay(cleanId) : null;
    if (!existing) throw new RunnerHttpError(404, `Pending relay '${cleanId}' not found`);
    if (existing.status !== 'pending') {
      throw new RunnerHttpError(409, `Relay '${cleanId}' is already '${existing.status}'`);
    }
    const st = this.agents.get(existing.target_agent);
    if (!st) throw new RunnerHttpError(404, `managed agent '${existing.target_agent}' not found`);
    if (!st.config.enabled) throw new RunnerHttpError(409, `managed agent '${existing.target_agent}' is disabled`);

    const trimmedEdited = typeof edited_body === 'string' ? edited_body.trim() : '';
    const relay = this.db.resolvePendingRelay(cleanId, { status: 'approved', edited_body: trimmedEdited });
    if (!relay) throw new RunnerHttpError(409, `Relay '${cleanId}' is no longer pending`);
    this.#broadcast('relay_resolved', { relay, channel: relay.channel }, true);

    const finalBody = relay.edited_body || relay.original_body;
    const sourceMsg = relay.source_seq && typeof this.db.getMessage === 'function' ? this.db.getMessage(relay.source_seq) : null;
    const dispatchMsg = {
      ...(sourceMsg
        ? {
            reply_to: sourceMsg.reply_to ?? null,
            kind: sourceMsg.kind || 'chat',
            subject: sourceMsg.subject || '',
            files: sourceMsg.files || [],
          }
        : {}),
      seq: relay.source_seq,
      channel: relay.channel,
      sender: relay.from_agent,
      body: finalBody,
      meta: {
        ...(sourceMsg?.meta && typeof sourceMsg.meta === 'object' ? sourceMsg.meta : {}),
        hop: relay.hop,
        relay_approved: true,
        relay_id: relay.id,
      },
    };
    const enq = this.#enqueue(st, dispatchMsg, relay.hop);
    return { ok: true, relay, run_id: enq?.run_id || null };
  }

  /** Drop (cancel) a queued agent-to-agent relay cleanly. */
  dropRelay(id) {
    const cleanId = String(id || '').trim();
    if (!cleanId) throw new RunnerHttpError(400, 'relay id is required');
    const existing = typeof this.db.getPendingRelay === 'function' ? this.db.getPendingRelay(cleanId) : null;
    if (!existing) throw new RunnerHttpError(404, `Pending relay '${cleanId}' not found`);
    if (existing.status !== 'pending') {
      throw new RunnerHttpError(409, `Relay '${cleanId}' is already '${existing.status}'`);
    }
    const relay = this.db.resolvePendingRelay(cleanId, { status: 'dropped' });
    if (!relay) throw new RunnerHttpError(409, `Relay '${cleanId}' is no longer pending`);
    this.#broadcast('relay_resolved', { relay, channel: relay.channel }, true);
    return { ok: true, relay };
  }

  /** Resume a hop-ceiling paused target runner by re-enqueueing the blocked message at hop = 0. */
  resumeHopCeiling({ channel = '', seq = null, agent = '' } = {}) {
    const cleanAgent = String(agent || '').trim().toLowerCase().replace(/^@/, '');
    if (!cleanAgent) throw new RunnerHttpError(400, 'agent is required');
    const st = this.agents.get(cleanAgent);
    if (!st) throw new RunnerHttpError(404, `managed agent '${cleanAgent}' not found`);
    if (!st.config.enabled) throw new RunnerHttpError(409, `managed agent '${cleanAgent}' is disabled`);

    let cleanChannel = String(channel || '').trim().replace(/^#/, '').toLowerCase();
    let msg = null;

    if (seq !== null && seq !== undefined && seq !== '') {
      const numSeq = Number(seq);
      if (!Number.isInteger(numSeq) || numSeq <= 0) {
        throw new RunnerHttpError(400, 'seq must be a positive integer');
      }
      msg = typeof this.db.getMessage === 'function' ? this.db.getMessage(numSeq) : null;
      if (!msg || msg.deleted_at) throw new RunnerHttpError(404, `message #${numSeq} not found`);
      if (!cleanChannel) cleanChannel = msg.channel;
    } else {
      if (!cleanChannel) {
        for (const p of this.hopPauses.values()) {
          if (p.target === cleanAgent) {
            cleanChannel = p.channel;
            if (p.seq && typeof this.db.getMessage === 'function') {
              const cand = this.db.getMessage(p.seq);
              if (cand && !cand.deleted_at) msg = cand;
            }
            break;
          }
        }
      }
      if (!msg && cleanChannel) {
        const paused = this.hopPauses.get(`${cleanChannel}:${cleanAgent}`);
        if (paused?.seq && typeof this.db.getMessage === 'function') {
          const cand = this.db.getMessage(paused.seq);
          if (cand && !cand.deleted_at) msg = cand;
        }
        if (!msg && typeof this.db.readMessages === 'function') {
          const recent = this.db.readMessages({ channel: cleanChannel, limit: 20 });
          const nonNotice = recent.filter((m) => m.sender !== 'system' && !m.meta?.managed_notice);
          msg = nonNotice[nonNotice.length - 1] || recent[recent.length - 1] || null;
        }
      }
      if (!msg) {
        throw new RunnerHttpError(404, cleanChannel ? `no message found in #${cleanChannel} to resume` : 'channel or seq is required');
      }
    }

    this.hopPauses.delete(`${msg.channel}:${cleanAgent}`);
    if (cleanChannel && cleanChannel !== msg.channel) {
      this.hopPauses.delete(`${cleanChannel}:${cleanAgent}`);
    }

    const resumeMsg = {
      ...msg,
      meta: {
        ...(msg.meta && typeof msg.meta === 'object' ? msg.meta : {}),
        hop: 0,
        hop_resumed: true,
        manual_wake: true,
      },
    };
    const enq = this.#enqueue(st, resumeMsg, 0);
    return {
      ok: Boolean(enq?.queued),
      queued: Boolean(enq?.queued),
      run_id: enq?.run_id || null,
      channel: msg.channel,
      seq: msg.seq,
      agent: cleanAgent,
      ...(enq?.reason ? { reason: enq.reason } : {}),
    };
  }

  /** Collect currently paused/hop-capped managed runners for the unified Needs You aggregator. */
  getPausedAgents() {
    const out = [];
    const now = Date.now();
    for (const st of this.agents.values()) {
      const id = st.config.id;
      const displayName = st.config.display_name || id;
      if (st.authPaused) {
        out.push({
          id,
          agent: id,
          display_name: displayName,
          reason: 'auth',
          detail: st.authPausedReason || 'Authentication error — sign in or rotate API key',
          channel: '',
          seq: null,
          from: '',
          hop: null,
          max_hops: this.maxHops,
          paused_at: st.lastErrorAt || null,
          last_failed_run_id: st.lastFailedRunId || null,
        });
      } else if (st.budgetPaused) {
        out.push({
          id,
          agent: id,
          display_name: displayName,
          reason: 'budget',
          detail: st.budgetPausedReason || 'Budget cap reached',
          channel: '',
          seq: null,
          from: '',
          hop: null,
          max_hops: this.maxHops,
          paused_at: st.lastErrorAt || null,
          last_failed_run_id: st.lastFailedRunId || null,
        });
      } else if (!st.current && st.lastError && ['rate_limit', 'quota', 'process_crash'].includes(st.lastErrorKind)) {
        out.push({
          id,
          agent: id,
          display_name: displayName,
          reason: st.lastErrorKind === 'process_crash' ? 'crash' : 'rate_limit',
          detail: st.lastError,
          channel: '',
          seq: null,
          from: '',
          hop: null,
          max_hops: this.maxHops,
          paused_at: st.lastErrorAt || null,
          last_failed_run_id: st.lastFailedRunId || null,
        });
      } else {
        const recentCount = (st.recentRuns || []).filter((t) => now - t < RATE_WINDOW_MS).length;
        if (recentCount >= RATE_MAX_RUNS) {
          out.push({
            id,
            agent: id,
            display_name: displayName,
            reason: 'rate_limit',
            detail: `Rate-limited (${RATE_MAX_RUNS} runs per minute)`,
            channel: '',
            seq: null,
            from: '',
            hop: null,
            max_hops: this.maxHops,
            paused_at: nowIso(),
            last_failed_run_id: st.lastFailedRunId || null,
          });
        }
      }
    }
    for (const p of this.hopPauses.values()) {
      const st = this.agents.get(p.target);
      out.push({
        id: p.target,
        agent: p.target,
        display_name: st?.config?.display_name || p.target,
        reason: 'hop_ceiling',
        detail: p.reason,
        channel: p.channel,
        seq: p.seq,
        from: p.from,
        hop: p.hop,
        max_hops: p.max_hops,
        paused_at: p.paused_at,
        last_failed_run_id: null,
      });
    }
    return out;
  }

  /** Explicitly wake a managed runner (called by AutoWakeEngine; clears authPaused on manual_wake). */
  wakeAgent(id, msg, studio = null) {
    if (this.closed || !msg || msg.deleted_at) return { ok: false, queued: false, reason: 'closed' };
    const st = this.agents.get(id);
    if (!st) throw new RunnerHttpError(404, `managed agent '${id}' not found`);
    const isManualWake = Boolean(msg.meta?.manual_wake);
    if (this.paused) {
      return { ok: false, queued: false, reason: 'runners_paused' };
    }
    if (isManualWake && st.authPaused) {
      st.authPaused = false;
      st.authPausedReason = '';
      this.#syncAgentRow(st.config, st.budgetPaused ? 'offline' : st.current ? 'working' : 'online', st);
      this.#broadcastAgents();
    }
    if (!st.config.enabled) {
      return { ok: false, queued: false, reason: 'disabled' };
    }
    if (st.config.noChannels) {
      return { ok: false, queued: false, reason: 'no_channels' };
    }
    if (st.authPaused) {
      return { ok: false, queued: false, reason: 'auth_paused' };
    }
    if (st.budgetPaused) {
      return { ok: false, queued: false, reason: 'budget_paused' };
    }
    if (this.db.getChannel(msg.channel)?.archived) {
      return { ok: false, queued: false, reason: 'channel_archived' };
    }
    if (msg.meta?.blind_sealed === true && msg.sender !== st.config.id) {
      return { ok: false, queued: false, reason: 'blind_sealed' };
    }
    if (msg.sender === st.config.id && !isManualWake) {
      return { ok: false, queued: false, reason: 'self_mention' };
    }
    if (st.config.channels.length && !st.config.channels.includes(msg.channel)) {
      return { ok: false, queued: false, reason: 'channel_not_configured' };
    }
    if (
      !this.#isAllowedByChannelRoster(st, msg.channel, {
        isBroadcastAll: Boolean(msg.meta?.mention_all),
      })
    ) {
      return { ok: false, queued: false, reason: 'channel_roster_blocked' };
    }
    const hop = this.#isHumanSender(msg) ? 0 : Number(msg.meta?.hop || 0);
    if (hop >= this.maxHops) {
      this.#handleHopCeiling(st, msg, hop);
      return { ok: false, queued: false, reason: 'max_hops_reached' };
    }
    if (!isManualWake && msg.meta?.relay_approved !== true && !this.#isHumanSender(msg)) {
      const relayMode = typeof this.db.getChannelRelayMode === 'function' ? this.db.getChannelRelayMode(msg.channel) : 'auto';
      if (relayMode === 'review' && typeof this.db.createPendingRelay === 'function') {
        const relay = this.db.createPendingRelay({
          channel: msg.channel,
          source_seq: msg.seq,
          from_agent: msg.sender,
          target_agent: st.config.id,
          original_body: msg.body || '',
          hop,
        });
        this.#broadcast('relay_pending', { relay, channel: relay.channel }, true);
        return { ok: true, queued: false, status: 'pending_relay', relay_id: relay.id };
      }
    }
    return this.#enqueue(st, msg, hop, studio);
  }

  /** Called for every message posted through postAndBroadcast. */
  onMessage(msg) {
    const deliveries = [];
    if (this.closed || !msg || msg.deleted_at) return deliveries;
    // System messages (including our own notices) never start agents: that would loop.
    if (msg.sender === 'system' || msg.meta?.managed_notice) return deliveries;
    // Sealed blind compare replies must never trigger sibling models before reveal.
    if (msg.meta?.blind_sealed === true) return deliveries;
    if (this.db.getChannel(msg.channel)?.archived) return deliveries; // e.g. the final reply of a run that outlived its channel
    const unresolved = Array.isArray(msg.meta?.unresolved_mentions) ? msg.meta.unresolved_mentions : [];
    if (unresolved.length) {
      const list = unresolved.map((u) => `\`${u}\``).join(', ');
      this.#notice(msg, `${list} did not match any agent with that role, so it was not delivered. Use the exact handle (for example \`codex-2\`) or \`role#handle\` of an existing instance.`, 'unresolved');
    }
    const isHumanSender = this.#isHumanSender(msg);
    const msgHop = isHumanSender ? 0 : Number(msg.meta?.hop || 0);
    const senderState = this.agents.get(msg.sender);
    // A managed agent that posts via its hub MCP tools mid-run inherits its run's hop count.
    const hop = isHumanSender ? 0 : senderState?.current ? Math.max(msgHop, senderState.current.hop + 1) : msgHop;
    const fromManaged = !isHumanSender && (Boolean(senderState) || msg.meta?.managed === true);
    // Only the owner or a verified multiplayer human teammate (actor/human_teammate set by the server) counts as a human.
    const fromHuman = (msg.meta?.actor === 'human' && msg.sender === this.config.defaultHuman) || msg.meta?.human_teammate === true;
    const isManualWake = Boolean(msg.meta?.manual_wake);
    const isMentionAll = msg.meta?.mention_all === true;
    const directMentionList = isMentionAll
      ? Array.isArray(msg.meta?.direct_mentions)
        ? msg.meta.direct_mentions
        : []
      : msg.mentions || [];

    const blockReasonFor = (st, isBroadcastAll = false) => {
      if (!st.config.enabled) return 'runner_disabled';
      if (st.config.noChannels) return 'no_channels';
      if (st.authPaused && !isManualWake) return 'auth_paused';
      if (st.budgetPaused) return 'budget_paused';
      if (msg.sender === st.config.id) return 'self_mention';
      if (st.config.channels.length && !st.config.channels.includes(msg.channel)) return 'channel_not_configured';
      if (!this.#isAllowedByChannelRoster(st, msg.channel, { isBroadcastAll })) return 'channel_roster_blocked';
      return null;
    };

    const eligible = (st, isBroadcastAll = false) => blockReasonFor(st, isBroadcastAll) === null;
    const targets = new Set();

    // 1. Exact handles (@instance, to: [instance]) and @all from a non-agent sender.
    for (const st of this.agents.values()) {
      const c = st.config;
      const directMention = directMentionList.includes(c.id) || (msg.to || []).includes(c.id);
      if (directMention) {
        if (isManualWake && st.authPaused) {
          st.authPaused = false;
          st.authPausedReason = '';
          this.#syncAgentRow(c, st.budgetPaused ? 'offline' : st.current ? 'working' : 'online', st);
          this.#broadcastAgents();
        }
        const reason = blockReasonFor(st, false);
        if (!reason) {
          targets.add(st);
        } else if (reason === 'budget_paused') {
          const spentUsd = typeof this.db.getAgentTotalSpend === 'function' ? this.db.getAgentTotalSpend(c.id).cost_usd : 0;
          const capStr = c.maxBudgetUsd != null ? `$${c.maxBudgetUsd.toFixed(2)}` : 'configured cap';
          const errText = st.budgetPausedReason || `budget cap reached ($${spentUsd.toFixed(4)} / ${capStr})`;
          const run = this.store.createRun({ agent_id: c.id, instance_uid: c.uid, channel: msg.channel, trigger_seq: msg.seq, hop });
          this.store.updateRun(run.id, { status: 'not_started', error: errText, ended_at: nowIso() });
          this.#notice(msg, `\`${c.id}\` is budget-paused: ${errText}. Raise or clear Max Budget ($) in Agents to resume.`, `${c.id}:maxbudget`);
          deliveries.push({ agent: c.id, status: 'blocked', reason: 'budget_paused', via: 'managed' });
        } else if (reason !== 'self_mention') {
          deliveries.push({ agent: c.id, status: 'blocked', reason, via: 'managed' });
        }
      } else if (isMentionAll && !fromManaged) {
        if (eligible(st, true)) targets.add(st);
      } else if (c.trigger === 'channel' && fromHuman) {
        if (eligible(st, false)) targets.add(st);
      }
    }

    // 2. Roles: @role -> one instance (least busy), @role* -> every instance. An external participant that
    //    owns the role's name wins @role, so one mention never reaches two listeners.
    const roles = new Map();
    for (const st of this.agents.values()) {
      if (!roles.has(st.config.role)) roles.set(st.config.role, []);
      roles.get(st.config.role).push(st);
    }
    const { one, all } = parseRoleMentions(`${msg.subject || ''}\n${msg.body || ''}`, new Set(roles.keys()));
    for (const t of msg.to || []) {
      const name = String(t).toLowerCase();
      if (name.endsWith('*') && roles.has(name.slice(0, -1))) all.add(name.slice(0, -1));
      else if (roles.has(name)) one.add(name);
    }
    for (const role of all) for (const st of roles.get(role)) if (eligible(st)) targets.add(st);
    for (const role of one) {
      if (all.has(role)) continue;
      const owner = this.db.getAgent(role);
      if (owner && !owner.metadata?.placeholder && !owner.metadata?.retired_at && !owner.metadata?.removed_at) continue; // exact identity wins (external or managed)
      const pool = roles.get(role).filter((st) => eligible(st, false));
      if (!pool.length || pool.some((st) => targets.has(st))) continue;
      targets.add(pickLeastBusy(pool));
    }

    const relayMode =
      !isHumanSender && !isManualWake && msg.meta?.relay_approved !== true && typeof this.db.getChannelRelayMode === 'function'
        ? this.db.getChannelRelayMode(msg.channel)
        : 'auto';

    for (const st of targets) {
      if (hop >= this.maxHops) {
        this.#handleHopCeiling(st, msg, hop);
        deliveries.push({ agent: st.config.id, status: 'blocked', reason: 'max_hops_reached', via: 'managed' });
        continue;
      }
      if (relayMode === 'review' && typeof this.db.createPendingRelay === 'function') {
        const relay = this.db.createPendingRelay({
          channel: msg.channel,
          source_seq: msg.seq,
          from_agent: msg.sender,
          target_agent: st.config.id,
          original_body: msg.body || '',
          hop,
        });
        this.#broadcast('relay_pending', { relay, channel: relay.channel }, true);
        deliveries.push({ agent: st.config.id, status: 'pending_relay', relay_id: relay.id, via: 'managed' });
        continue;
      }
      const res = this.#enqueue(st, msg, hop);
      if (res?.queued) {
        deliveries.push({ agent: st.config.id, status: 'queued', via: 'managed', ...(this.paused ? { paused: true } : {}) });
      } else {
        deliveries.push({ agent: st.config.id, status: 'blocked', reason: res?.reason || 'enqueue_rejected', via: 'managed' });
      }
    }
    return deliveries;
  }

  #notice(msg, body, agentId = '') {
    // At most one notice per (triggering message, agent).
    this.noticed ??= new Set();
    const key = `${msg.seq ?? Date.now()}:${agentId}`;
    if (this.noticed.has(key)) return;
    this.noticed.add(key);
    if (this.noticed.size > 500) this.noticed = new Set([...this.noticed].slice(-250));
    try {
      this.runtime.postAndBroadcast({
        channel: msg.channel,
        sender: 'system',
        reply_to: msg.reply_to ?? msg.seq,
        kind: 'status',
        body,
        meta: { managed_notice: true, hop: this.maxHops },
        wake: false,
      });
    } catch {
      /* ignore */
    }
  }

  #enqueue(st, msg, hop, studio = null) {
    const now = Date.now();
    st.recentRuns = st.recentRuns.filter((t) => now - t < RATE_WINDOW_MS);
    if (st.recentRuns.length >= RATE_MAX_RUNS) {
      this.#notice(msg, `\`${st.config.id}\` is rate-limited (${RATE_MAX_RUNS} runs per minute). Try again shortly.`, st.config.id);
      return { ok: false, queued: false, reason: 'rate_limited' };
    }
    if (st.queue.length >= MAX_QUEUE) {
      this.#notice(msg, `\`${st.config.id}\` already has ${MAX_QUEUE} queued requests; this one was dropped.`, st.config.id);
      return { ok: false, queued: false, reason: 'queue_full' };
    }
    st.recentRuns.push(now);
    this.hopPauses.delete(`${msg.channel}:${st.config.id}`);
    const run = this.store.createRun({ agent_id: st.config.id, instance_uid: st.config.uid, channel: msg.channel, trigger_seq: msg.seq, hop });
    const mode = String(msg.meta?.delivery_mode || '').toLowerCase() === 'steer' ? 'steer' : 'queue';
    const rawOverrides = msg.meta?.overrides || msg.meta?.turn_overrides || null;
    const overrides = rawOverrides && typeof rawOverrides === 'object' ? { ...rawOverrides } : null;
    const item = {
      id: `q_${crypto.randomUUID().slice(0, 10)}`,
      msg,
      hop,
      run,
      mode,
      overrides,
      overrideText: null,
      studio, // In-process capability. Never restored from message metadata or a retry.
      created_at: nowIso(),
    };
    if (msg.meta?.priority === 'front' && st.queue.length > 0) {
      st.queue.unshift(item);
    } else {
      st.queue.push(item);
    }
    this.#broadcastQueue(st);
    this.#broadcast('runners_updated', { agents: this.listAgents() });
    setImmediate(() => this.#runNext(st));
    return { ok: true, queued: true, run_id: run.id };
  }

  // ---------------- Running a turn ----------------

  /**
   * Prompt-injection taint guard (APP-PLAN §11 #5): a managed agent in yolo/auto/auto_safe triggered by
   * non-owner text (another agent, managed reply, file-bus bridge, or unverified API token when
   * apiAdmin is off) runs capped at 'ask' for that turn so untrusted text never executes silently.
   */
  #effectiveApprovalMode(c, msg, overrides = null) {
    const untrustedTrigger =
      msg.sender !== this.config.defaultHuman ||
      msg.meta?.managed === true ||
      Boolean(msg.meta?.source) ||
      (msg.meta?.actor !== 'human' && !this.config.runners?.apiAdmin);
    let requestedMode = c.approvalMode;
    let planMode = c.approvalMode === 'plan';
    if (overrides && typeof overrides === 'object') {
      if (overrides.planMode === true) {
        requestedMode = 'plan';
        planMode = true;
      } else if (overrides.planMode === false && requestedMode === 'plan') {
        requestedMode = 'ask';
        planMode = false;
      }
      if (typeof overrides.approvalMode === 'string' && overrides.approvalMode.trim()) {
        const candidate = overrides.approvalMode.trim();
        const allowedModes = PROVIDERS[c.provider]?.approvalModes || [];
        // Never allow untrusted triggers to escalate permissions, and never enter yolo via turn override.
        if (candidate !== 'yolo' && allowedModes.includes(candidate)) {
          if (!untrustedTrigger || candidate === 'plan' || candidate === 'read-only' || candidate === 'ask') {
            requestedMode = candidate;
            planMode = candidate === 'plan';
          }
        }
      }
    }
    if ((requestedMode === 'yolo' || requestedMode === 'auto' || requestedMode === 'auto_safe') && untrustedTrigger) {
      return { approvalMode: 'ask', planMode: false, taintGuarded: true, untrustedTrigger: true };
    }
    return { approvalMode: requestedMode, planMode, taintGuarded: false, untrustedTrigger };
  }

  async #ensureSession(st, { effectiveApprovalMode = st.config.approvalMode, channel = 'general', overrides = null, resolvedCwd = '' } = {}) {
    const ch = String(channel || 'general');
    const effOverrides = overrides && typeof overrides === 'object' ? overrides : {};
    const effectiveModel = typeof effOverrides.model === 'string' && effOverrides.model.trim() ? effOverrides.model.trim() : st.config.model;
    const effectiveEffort = typeof effOverrides.effort === 'string' ? effOverrides.effort.trim() : st.config.effort;
    const explicitWorktreeCwd = resolvedCwd || effOverrides.worktreeCwd || '';
    const effectiveCwd = explicitWorktreeCwd || effOverrides.cwd || st.config.cwd || '';
    const c = {
      ...st.config,
      approvalMode: effectiveApprovalMode,
      model: effectiveModel,
      effort: effectiveEffort,
      cwd: effectiveCwd || st.config.cwd,
    };
    const studio = st.current?.studio;
    if (studio) {
      c.hubTools = false;
      c.inheritUserMcp = false;
      c.worktree = false;
      c.addDirs = [];
      c.allowedTools = [];
      c.autoAcceptPlan = false;
    }
    const systemPrompt = studio
      ? 'You are a managed Studio ' + (studio.review ? 'reviewer' : 'worker') + '. Reply directly. The Hub records the result and handles handoffs.'
      : this.#systemPrompt(st.config);
    const promptHash = hash(systemPrompt);
    const authEnvSlot = String(c.apiKeyEnv || '');
    const authKeychainAlias = String(c.apiKeyRef || '');
    const baseSessionKey = hash({
      studioRun: studio ? st.current.run_id : undefined,
      provider: c.provider,
      transport: c.transport,
      command: c.command,
      worktree: c.worktree,
      addDirs: c.addDirs,
      readOnlyDirs: c.readOnlyDirs,
      speed: c.speed,
      context: c.context,
      autocompact: c.autocompact,
      allowedTools: c.allowedTools,
      disallowedTools: c.disallowedTools,
      hubTools: c.hubTools,
      inheritUserMcp: c.inheritUserMcp,
      baseUrl: c.baseUrl,
      fallbackModels: c.fallbackModels,
      maxBudgetUsd: c.maxBudgetUsd,
      agyAccount: c.agyAccount,
      preset: c.preset,
      env: c.env,
      promptHash,
      channel: ch,
    });
    const fullKey = hash({ baseSessionKey, model: c.model, effort: c.effort, approvalMode: c.approvalMode, cwd: effectiveCwd });
    const existing = st.sessionsByChannel.get(ch);
    const sameAuthSource = existing && existing.authEnvSlot === authEnvSlot && existing.authKeychainAlias === authKeychainAlias;
    if (existing && existing.session && existing.session.alive && existing.baseSessionKey === baseSessionKey && sameAuthSource) {
      if (existing.sessionKey === fullKey) {
        st.session = existing.session;
        st.sessionKey = fullKey;
        return existing.session;
      }
      const prev = existing.configSnapshot || {};
      const changedKeys = [];
      if (prev.model !== c.model) changedKeys.push('model');
      if (prev.effort !== c.effort) changedKeys.push('effort');
      if (prev.approvalMode !== c.approvalMode) changedKeys.push('approvalMode');
      if (prev.cwd !== effectiveCwd) changedKeys.push('cwd');
      // Security boundary: switching to/from 'yolo' or 'auto' (which alter CLI permission/deny flags
      // such as Claude's --allow-dangerously-skip-permissions) must always respawn cleanly.
      const crossesPrivilegeBoundary =
        prev.approvalMode !== c.approvalMode &&
        (prev.approvalMode === 'yolo' || c.approvalMode === 'yolo' || prev.approvalMode === 'auto' || c.approvalMode === 'auto');
      if (!crossesPrivilegeBoundary && changedKeys.length > 0 && existing.session.supportsLiveOverride?.(changedKeys)) {
        existing.sessionKey = fullKey;
        existing.configSnapshot = { model: c.model, effort: c.effort, approvalMode: c.approvalMode, cwd: effectiveCwd };
        st.session = existing.session;
        st.sessionKey = fullKey;
        return existing.session;
      }
    }
    if (existing?.session) {
      await Promise.resolve(existing.session.stop?.()).catch(() => {});
      st.sessionsByChannel.delete(ch);
      if (st.session === existing.session) st.session = null;
    }
    const saved = studio ? null : this.store.getSession(c.uid, ch);
    // The appended system prompt is frozen into a Claude session at its first request.
    const resumeId = saved && saved.provider === c.provider && saved.prompt_hash === promptHash ? saved.session_id : null;
    const session = await this.#createSession(c, { resumeId, systemPrompt, st, channel: ch, resolvedCwd: explicitWorktreeCwd });
    const entry = {
      session,
      sessionKey: fullKey,
      baseSessionKey,
      authEnvSlot,
      authKeychainAlias,
      cwd: effectiveCwd,
      configSnapshot: { model: c.model, effort: c.effort, approvalMode: c.approvalMode, cwd: effectiveCwd },
    };
    st.sessionsByChannel.set(ch, entry);
    st.session = session;
    st.sessionKey = fullKey;
    session.on('session', ({ sessionId, inventory }) => {
      if (inventory) st.inventory = inventory; // what the agent really loaded: tools, MCP servers, skills, plugins
      if (sessionId && !studio) this.store.setSession(c.uid, c.id, c.provider, sessionId, promptHash, ch);
      if (st.current?.session === session) st.current.session_id = sessionId;
    });
    const current = (event, handler) => session.on(event, value => {
      if (st.current?.session === session) handler(value);
    });
    current('text', ({ delta }) => this.#onText(st, delta));
    current('thinking_delta', (t) => this.#onThinkingDelta(st, t));
    current('thinking', (t) => this.#onThinking(st, t));
    current('tool', (t) => this.#onTool(st, t));
    current('tool_result', (r) => this.#onToolResult(st, r));
    current('plan', (p) => this.#onPlan(st, p));
    current('usage', (u) => this.#onUsage(st, u));
    current('output', (o) => this.#onOutput(st, o));
    current('diff', (d) => this.#onDiff(st, d));
    session.on('permission', (p) => this.#onPermission(st, p, session));
    current('turn_end', (r) => this.#onTurnEnd(st, r));
    session.on('log', ({ stream, text }) => {
      st.logs.push({ at: nowIso(), stream, text: String(text).slice(0, 500) });
      if (st.logs.length > 40) st.logs.splice(0, st.logs.length - 40);
    });
    session.on('exit', () => {
      if (st.sessionsByChannel.get(ch)?.session === session) st.sessionsByChannel.delete(ch);
      if (st.session === session) st.session = null;
    });
    for (const text of st.mcpPlan?.warnings || []) st.logs.push({ at: nowIso(), stream: 'warning', text });
    return session;
  }

  /** The key an agent uses: its env var, or its keychain entry (async, non-blocking). Never logged or returned. */
  async #resolveKeyAsync(c) {
    if (c.apiKeyEnv) return this.baseEnv[c.apiKeyEnv] || '';
    if (c.apiKeyRef) {
      const name = c.apiKeyRef.slice('keychain:'.length);
      if (typeof this.keychain.getAsync === 'function') return (await this.keychain.getAsync(name)) || '';
      return this.keychain.get(name) || '';
    }
    return '';
  }

  async #requireKeyAsync(c, prefetched = undefined) {
    const key = prefetched !== undefined ? prefetched : await this.#resolveKeyAsync(c);
    if (key) return key;
    if (c.apiKeyEnv) throw new Error(`environment variable ${c.apiKeyEnv} is not set`);
    throw new Error(`key '${c.apiKeyRef.slice('keychain:'.length)}' was not found in ${this.keychain.storeName}; add it again in Agents → Add model`);
  }

  /**
   * Direct in-process MCP tool executor for OpenAI-compatible models (zero HTTP hop, zero child process).
   * Strictly binds identity to `c.id`, excludes `hub_wait` / `hub_decide`, and records trace telemetry.
   */
  #createInProcessToolExecutor(c) {
    const allowed = new Set(CURATED_HUB_TOOL_NAMES);
    return async (rawName, args = {}, { signal } = {}) => {
      const requested = String(rawName || '').trim();
      const resolvedName = allowed.has(requested) ? requested : HUB_TOOL_ALIASES[requested] || '';
      if (!resolvedName || resolvedName === 'hub_wait' || resolvedName === 'hub_decide' || !allowed.has(resolvedName)) {
        throw new Error(`Tool '${requested}' is not available to this agent`);
      }
      const started = performance.now();
      const reqBytes = Buffer.byteLength(JSON.stringify(args || {}));
      const recordTrace = (ok, resBytes, errText) => {
        const isSecretTool = resolvedName === 'hub_secret_get';
        const entry = {
          agent: c.id,
          transport: 'in-process',
          protocol_version: 'in-process',
          method: 'tools/call',
          tool: resolvedName,
          latency_ms: performance.now() - started,
          ok,
          error: errText ? redactSecrets(String(errText)).slice(0, 240) : '',
          request_bytes: reqBytes,
          response_bytes: isSecretTool ? 0 : resBytes,
        };
        if (typeof this.runtime.recordMcpTrace === 'function') {
          this.runtime.recordMcpTrace(entry);
        } else if (typeof this.runtime.mcpTraces?.record === 'function') {
          const trace = this.runtime.mcpTraces.record(entry);
          this.runtime.broadcastEvent?.('mcp_trace', trace);
        }
      };
      try {
        const data = await executeTool(this.runtime, resolvedName, args || {}, c.id, signal || null, {
          boundAgent: c.id,
        });
        recordTrace(true, Buffer.byteLength(JSON.stringify(data ?? null)), '');
        return data;
      } catch (err) {
        recordTrace(false, 0, err?.message || String(err));
        throw err;
      }
    };
  }

  async #createSession(c, { resumeId, systemPrompt, st = null, channel = 'general', resolvedCwd = '' }) {
    // Accounts & terms first: what a provider forbids never starts (src/runners/terms.mjs).
    // Resolve any OS keychain secret asynchronously first so checkTerms never blocks the event loop.
    const prefetchedKey = c.apiKeyEnv || c.apiKeyRef ? await this.#resolveKeyAsync(c) : '';
    const terms = checkTerms(c, { resolveKey: () => prefetchedKey });
    if (st) st.terms = terms;
    if (terms.block) throw new Error(terms.block);
    const dataDir = this.config.dataDir;
    const extraEnv = { ...(c.env || {}) };
    if (c.provider === 'claude') {
      // BYO Anthropic-compatible endpoint (e.g. a gateway or proxy). The key comes from the named env var
      // or the keychain; a Claude plan login needs neither (the CLI signs itself in).
      if (c.baseUrl) extraEnv.ANTHROPIC_BASE_URL = c.baseUrl;
      if (c.apiKeyEnv || c.apiKeyRef) extraEnv.ANTHROPIC_API_KEY = await this.#requireKeyAsync(c, prefetchedKey);
    }
    let mcpConfigFile = null;
    // This hub's MCP server, bound to the managed agent's own id. No secrets: mcp-stdio reads the hub
    // token from the data dir (or, when there is no token file, from the child env set below).
    const hubMcp = { command: process.execPath, args: ['--no-warnings', MCP_STDIO_PATH, '--agent', c.id, '--url', this.getBaseUrl(), '--data-dir', dataDir] };
    const wantsHubMcp = c.hubTools && ['claude', 'codex', 'antigravity', 'omp', 'acp', 'codebuddy'].includes(c.provider);
    if (wantsHubMcp && this.token && !fs.existsSync(this.config.tokenPath)) extraEnv.AGENT_HUB_TOKEN = this.token;
    if (c.provider === 'omp') {
      // Isolate omp state so subscription OAuth logins under ~/.omp are never reused from Agent Hub.
      const ompDir = path.join(dataDir, 'runners', c.id, 'omp');
      fs.mkdirSync(ompDir, { recursive: true });
      extraEnv.PI_CODING_AGENT_DIR = ompDir;
      if (c.apiKeyRef) {
        const key = await this.#requireKeyAsync(c, prefetchedKey);
        extraEnv.OPENAI_API_KEY = key;
      } else if (c.apiKeyEnv) {
        await this.#requireKeyAsync(c, prefetchedKey);
      }
      if (c.baseUrl) extraEnv.OPENAI_BASE_URL = c.baseUrl;
    } else if (c.provider === 'acp' && (c.apiKeyEnv || c.apiKeyRef)) {
      const key = await this.#requireKeyAsync(c, prefetchedKey);
      if (c.apiKeyRef) {
        extraEnv.OPENAI_API_KEY = key;
        const acpPreset = c.preset ? acpPresetById(c.preset) : null;
        if (acpPreset?.envKey) extraEnv[acpPreset.envKey] = key;
      }
    } else if (CHINESE_CLI_PROVIDERS.includes(c.provider) && (c.apiKeyEnv || c.apiKeyRef)) {
      const key = await this.#requireKeyAsync(c, prefetchedKey);
      if (c.apiKeyRef) {
        const cliPreset = cliPresetById(c.provider);
        if (cliPreset?.envKey) extraEnv[cliPreset.envKey] = key;
      }
    }
    const baseCwd = resolvedCwd || c.cwd || this.config.rootDir;
    const readOnlyDirs = this.#effectiveReadOnlyDirs(c);
    let cwd = baseCwd;
    if (c.worktree && c.provider !== 'openai-compat' && !resolvedCwd) {
      const wt = await ensureAgentWorktree({
        repoDir: baseCwd,
        worktreeDir: worktreePathFor(dataDir, c.id),
        agentId: c.id,
        env: this.baseEnv,
      });
      cwd = wt.path;
      if (st) {
        st.worktreePath = wt.path;
        st.worktreeCache = { value: wt, at: Date.now(), refreshing: false };
      }
    } else if (st && !resolvedCwd) {
      st.worktreePath = '';
    }
    // The user's own MCP servers. Off by default (inheritUserMcp: false). Turned on, every server loads
    // except other Agent Hub entries: a managed agent connected to another hub would show up there under
    // that entry's handle (the live hub's entry for Claude is `--agent claude`, for agy `--agent neon`).
    // The decision is planUserMcp (shared with scripts/harness-report.mjs); this only writes the files.
    const agyOwnHome = c.provider === 'antigravity' && !(c.env?.USERPROFILE || c.env?.HOME);
    const plan = planUserMcp(c.provider, {
      inherit: c.inheritUserMcp,
      hubTools: c.hubTools,
      env: { ...this.baseEnv, ...(c.env || {}) },
      cwd,
      preset: c.preset || '',
      hubPort: this.config.port || null,
    });
    if (st) st.mcpPlan = plan;
    if (plan.error) throw new Error(plan.error);
    if (c.provider === 'claude') {
      // A --mcp-config entry wins over a same-named user or local entry (checked with Claude Code 2.1.331,
      // a decoy CLAUDE_CONFIG_DIR and a decoy hub), so each hub entry is replaced by a do-nothing server.
      const servers = {};
      if (c.hubTools) servers['agent-hub'] = { type: 'stdio', ...hubMcp };
      for (const name of plan.claudeShadow) servers[name] = { type: 'stdio', command: process.execPath, args: ['--no-warnings', MCP_NULL_PATH, '--shadow', name] };
      if (Object.keys(servers).length) {
        const dir = path.join(dataDir, 'runners', c.id);
        fs.mkdirSync(dir, { recursive: true });
        mcpConfigFile = path.join(dir, 'mcp.json');
        fs.writeFileSync(mcpConfigFile, `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`, 'utf8');
      }
    } else if (c.provider === 'codebuddy' && c.hubTools) {
      const dir = path.join(dataDir, 'runners', c.id);
      fs.mkdirSync(dir, { recursive: true });
      mcpConfigFile = path.join(dir, 'mcp.json');
      fs.writeFileSync(mcpConfigFile, `${JSON.stringify({ mcpServers: { 'agent-hub': { type: 'stdio', ...hubMcp } } }, null, 2)}\n`, 'utf8');
    }
    // Codex: `-c mcp_servers.<name>.enabled=false` for every user server (default) or for Agent Hub entries
    // only (inherit), and this hub's server added as agent_hub_runner.
    const codexMcp = c.provider === 'codex' ? { disableMcp: plan.codexDisable, hubMcp: c.hubTools ? hubMcp : null } : {};
    // agy: always loads <home>/.gemini/antigravity/mcp_config.json and has no flag or setting to drop a
    // server, so each agy agent runs with its own home folder holding a filtered copy. Sign-in is not
    // affected (agy keeps it in the OS keyring); checked with agy 1.5.18 and a decoy home.
    if (agyOwnHome) {
      const home = path.join(dataDir, 'runners', c.id, 'home');
      const realHome = homeOf(this.baseEnv);
      // Preserve real USERPROFILE/HOME inside inherited user MCP servers so credentialed servers
      // (e.g. github, linear, cloudflare) can still read their auth files from the user's real home.
      const inheritedServers = {};
      for (const [srvName, srvCfg] of Object.entries(plan.agyKeep || {})) {
        if (srvCfg && typeof srvCfg === 'object' && srvCfg.command) {
          inheritedServers[srvName] = {
            ...srvCfg,
            env: {
              USERPROFILE: realHome,
              HOME: realHome,
              ...(srvCfg.env && typeof srvCfg.env === 'object' ? srvCfg.env : {}),
            },
          };
        } else {
          inheritedServers[srvName] = srvCfg;
        }
      }
      for (const sub of ['antigravity', 'config']) {
        fs.mkdirSync(path.join(home, '.gemini', sub), { recursive: true });
        // This hub's own server, as this agent, next to the user's kept servers (never another hub).
        const servers = { ...inheritedServers, ...(c.hubTools ? { 'agent-hub': { command: hubMcp.command, args: hubMcp.args } } : {}) };
        fs.writeFileSync(path.join(home, '.gemini', sub, 'mcp_config.json'), `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`, 'utf8');
      }
      for (const rel of AGY_HOME_FILES) {
        const from = path.join(realHome, rel);
        const dest = path.join(home, rel);
        if (path.resolve(from) === path.resolve(dest)) continue;
        try {
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.copyFileSync(from, dest);
        } catch (err) {
          if (err?.code !== 'ENOENT') throw err;
        }
      }
      extraEnv.USERPROFILE = home;
      extraEnv.HOME = home;
      plan.home = home;
    } else if (c.provider === 'antigravity') {
      plan.warnings.push('env sets USERPROFILE/HOME, so agy loads the MCP servers listed in that folder as they are');
    }
    const env = buildChildEnv(extraEnv, this.baseEnv, { provider: c.provider });
    const owner = st?.current;
    let readSource;
    if (c.provider === 'codex' && owner?.studio?.readSource) {
      readSource = file => {
        if (st.current !== owner || owner.effectiveCwd !== owner.studio.root) return null;
        return owner.studio.readSource(owner, c, file, this.#effectiveReadOnlyDirs(c));
      };
    }
    if (this.sessionFactory) {
      const s = this.sessionFactory(c.provider, { config: c, cwd, env, resumeSessionId: resumeId, systemPrompt, mcpConfigFile, channel, readSource });
      if (s) return s;
    }
    if (c.provider === 'openai-compat') {
      const hubToolsEnabled = c.hubTools !== false;
      return new OpenAICompatSession({
        config: c,
        env,
        systemPrompt,
        apiKey: c.apiKeyEnv || c.apiKeyRef ? await this.#requireKeyAsync(c, prefetchedKey) : '',
        tools: hubToolsEnabled ? buildOpenAiTools(MCP_TOOLS) : [],
        toolExecutor: hubToolsEnabled ? this.#createInProcessToolExecutor(c) : null,
      });
    }
    const command = resolveAgentCommand(c, PROVIDERS[c.provider].command, { env });
    if (!command) {
      throw new Error(
        `${PROVIDERS[c.provider].label} not found on PATH (looked for '${(c.command && c.command[0]) || PROVIDERS[c.provider].command}'). Install it or set the agent's command.`,
      );
    }
    if (cwd && !fs.existsSync(cwd)) throw new Error(`working folder does not exist: ${cwd}`);
    if (c.provider === 'claude') {
      return new ClaudeSession({ config: c, command, cwd, env, resumeSessionId: resumeId, systemPrompt, mcpConfigFile, readOnlyDirs });
    }
    if (c.provider === 'codex') {
      if (c.transport === 'exec') {
        return new PerTurnSession({ kind: 'codex', config: c, command, cwd, env, resumeSessionId: resumeId, codexMcp, systemPrompt });
      }
      return new CodexAppServerSession({ config: c, command, cwd, env, resumeSessionId: resumeId, codexMcp, systemPrompt, readOnlyDirs, readSource });
    }
    if (c.provider === 'omp' || c.provider === 'acp') {
      return new AcpSession({
        provider: c.provider,
        config: c,
        command,
        cwd,
        env,
        resumeSessionId: resumeId,
        hubMcp: c.hubTools ? hubMcp : null,
        extraMcpServers: plan.acpServers || [],
        systemPrompt,
      });
    }
    if (
      c.provider === 'antigravity' &&
      (c.transport === 'acp' || c.approvalMode === 'ask' || c.approvalMode === 'yolo' || c.approvalMode === 'auto_safe')
    ) {
      return new AcpSession({
        provider: 'antigravity',
        config: c,
        command,
        cwd,
        env,
        resumeSessionId: resumeId,
        hubMcp: c.hubTools ? hubMcp : null,
        systemPrompt,
      });
    }
    // Only when Agent Hub wrote the agent's home itself: then `agent-hub` there is this hub, never another one.
    const agyAllowHubMcp = agyOwnHome && Boolean(c.hubTools);
    const agyAllowMcpServers = agyOwnHome && c.inheritUserMcp ? Object.keys(plan.agyKeep || {}) : [];
    return new PerTurnSession({ kind: c.provider, config: c, command, cwd, env, resumeSessionId: resumeId, codexMcp, agyAllowHubMcp, agyAllowMcpServers, mcpConfigFile, systemPrompt });
  }

  #systemPrompt(c) {
    const lines = [
      `You are @${c.id}, an AI agent running inside Agent Hub, a local chat room shared by humans and other AI agents.`,
      'Each user turn carries room messages addressed to you, formatted as "[#channel] @sender (#seq): text".',
      'Your final reply to each turn is posted to the room as one message from you, so write it for the room: lead with the answer or result.',
      'To hand work to another agent, @mention it in your reply (for example "@codex please review"). Do not @mention agents without a reason.',
    ];
    if (c.hubTools && ['claude', 'codex', 'antigravity', 'omp', 'acp', 'codebuddy', 'openai-compat'].includes(c.provider)) {
      lines.push(
        'You have Agent Hub MCP tools: use hub_finding_search before repeating an investigation, hub_finding_log for durable decisions and findings, hub_claim/hub_release before editing shared files, hub_memory_save/hub_memory_recall for persistent notes, and hub_read for older room history.',
        'Your final reply is posted to the current channel automatically; only call hub_post for another channel or a short early progress note, and do not repeat your final answer in both hub_post and your final text.',
      );
    }
    const roDirs = this.#effectiveReadOnlyDirs(c);
    if (roDirs.length) {
      lines.push(`Pinned read-only folders (edits and mutating commands are enforced read-only and blocked): ${roDirs.join(', ')}.`);
    }
    if (c.worktree) {
      lines.push('You are running inside an isolated git worktree so the base repository working tree stays untouched.');
    }
    if (typeof this.db.getMemoryProfile === 'function') {
      try {
        const soul = this.db.getMemoryProfile('soul', { dataDir: this.config?.dataDir || '' });
        if (soul?.content?.trim()) {
          lines.push('', 'Room persona & ground rules (SOUL.md):', soul.content.trim());
        }
      } catch {
        /* ignore unreadable SOUL.md */
      }
    }
    if (c.systemPrompt.trim()) lines.push('', c.systemPrompt.trim());
    return lines.join('\n');
  }

  async #collectTurnAttachments(st, msg, cwd) {
    const images = [];
    const textExcerpts = [];
    const tempImageFiles = [];
    let totalImageBytes = 0;

    // 1. Collect screenshots stored in message_screenshots (or inline meta attachments)
    const count = Math.min(4, Number(msg.meta?.screenshot_count || (msg.meta?.screenshot ? 1 : 0)) || 0);
    if (count > 0 && msg.seq != null && typeof this.db.getScreenshot === 'function') {
      const attachDir =
        st.config.provider === 'codex'
          ? path.join(this.config.dataDir, 'runners', st.config.id, 'attachments')
          : null;
      for (let i = 0; i < count; i++) {
        const shot = this.db.getScreenshot(msg.seq, i);
        if (!shot || !shot.image || !ALLOWED_IMAGE_MIMES.has(shot.mime)) continue;
        const buf = Buffer.isBuffer(shot.image) ? shot.image : Buffer.from(shot.image);
        if (!buf.length || buf.length > MAX_IMAGE_BYTES || totalImageBytes + buf.length > MAX_TOTAL_IMAGE_BYTES) continue;
        totalImageBytes += buf.length;
        const base64 = buf.toString('base64');
        let filePath = null;
        if (attachDir) {
          try {
            await fs.promises.mkdir(attachDir, { recursive: true });
            const ext = shot.mime === 'image/jpeg' ? 'jpg' : shot.mime === 'image/webp' ? 'webp' : shot.mime === 'image/gif' ? 'gif' : 'png';
            filePath = path.join(attachDir, `msg_${msg.seq}_${i}_${crypto.randomUUID().slice(0, 6)}.${ext}`);
            await fs.promises.writeFile(filePath, buf);
            tempImageFiles.push(filePath);
          } catch {
            filePath = null;
          }
        }
        images.push({ mime: shot.mime, base64, ...(filePath ? { path: filePath } : {}), name: `screenshot_${i + 1}` });
      }
    }

    // 2. Collect inline attachments if passed in msg.meta.attachments (loading stored image attachments on demand)
    const inlineList = Array.isArray(msg.meta?.attachments) ? msg.meta.attachments : [];
    const attRoot = this.config?.dataDir ? path.resolve(this.config.dataDir, 'attachments') : '';
    let totalTextBytes = 0;
    for (const att of inlineList.slice(0, MAX_ATTACHED_FILES)) {
      if (!att || typeof att !== 'object') continue;
      if (ALLOWED_IMAGE_MIMES.has(att.mime) && images.length < 4) {
        let base64 = att.base64 ? String(att.base64) : '';
        if (!base64 && att.id && attRoot && typeof this.db?.getAttachment === 'function') {
          try {
            const rec = this.db.getAttachment(String(att.id));
            const fullPath = rec?.storage_path ? path.resolve(rec.storage_path) : '';
            if (rec && fullPath && fullPath.startsWith(`${attRoot}${path.sep}`) && rec.size <= MAX_IMAGE_BYTES) {
              base64 = fs.readFileSync(fullPath).toString('base64');
            }
          } catch {
            base64 = '';
          }
        }
        if (base64) {
          const bytes = Math.floor((base64.length * 3) / 4);
          if (bytes > 0 && bytes <= MAX_IMAGE_BYTES && totalImageBytes + bytes <= MAX_TOTAL_IMAGE_BYTES) {
            totalImageBytes += bytes;
            images.push({ mime: att.mime, base64, name: String(att.name || att.filename || 'image').slice(0, 80) });
          }
        }
        continue;
      }
      if (typeof att.content === 'string' && att.content.trim() && totalTextBytes < MAX_ATTACHED_TOTAL_BYTES) {
        const name = String(att.name || att.path || 'attachment.txt').slice(0, 120);
        if (SECRET_FILE_RE.test(name)) continue;
        const remain = Math.min(MAX_ATTACHED_FILE_BYTES, MAX_ATTACHED_TOTAL_BYTES - totalTextBytes);
        const trunc = truncateUtf8Bytes(redactSecrets(att.content), remain);
        totalTextBytes += Buffer.byteLength(trunc.text, 'utf8');
        textExcerpts.push({ path: name, content: trunc.text, truncated: trunc.truncated });
      }
    }

    // 3. Collect safe bounded UTF-8 excerpts for code/text files listed in msg.files
    const rootBound = cwd || st.config.cwd || this.config.rootDir || '';
    const refFiles = Array.isArray(msg.files) ? msg.files.slice(0, MAX_ATTACHED_FILES) : [];
    if (rootBound && refFiles.length) {
      for (const rel of refFiles) {
        if (totalTextBytes >= MAX_ATTACHED_TOTAL_BYTES) break;
        const rawPath = String(rel || '').trim();
        if (!rawPath || SECRET_FILE_RE.test(rawPath)) continue;
        const abs = path.isAbsolute(rawPath) ? rawPath : path.resolve(rootBound, rawPath);
        if (!isInsideDir(abs, rootBound) && (!this.config.rootDir || !isInsideDir(abs, this.config.rootDir))) continue;
        try {
          const fh = await fs.promises.open(abs, 'r');
          try {
            const stat = await fh.stat();
            if (!stat.isFile() || stat.size === 0 || stat.size > 512 * 1024) continue;
            const remain = Math.min(MAX_ATTACHED_FILE_BYTES, MAX_ATTACHED_TOTAL_BYTES - totalTextBytes);
            const readLen = Math.min(stat.size, remain + 4);
            const buf = Buffer.alloc(readLen);
            const { bytesRead } = await fh.read(buf, 0, readLen, 0);
            const slice = buf.subarray(0, bytesRead);
            // Skip binary files containing NUL bytes
            if (slice.includes(0)) continue;
            const rawText = slice.toString('utf8');
            const trunc = truncateUtf8Bytes(redactSecrets(rawText), remain);
            const truncated = trunc.truncated || stat.size > bytesRead;
            totalTextBytes += Buffer.byteLength(trunc.text, 'utf8');
            textExcerpts.push({ path: rawPath, content: trunc.text, truncated });
          } finally {
            await fh.close();
          }
        } catch {
          /* ignore unreadable or missing referenced files */
        }
      }
    }

    return { images, textExcerpts, tempImageFiles };
  }

  #composeTurn(st, msg, { planMode = false, textExcerpts = [] } = {}) {
    const c = st.config;
    const parts = [];
    if (planMode) {
      parts.push(
        '[Mode: PLAN (read-only) — Inspect, analyze, and propose a plan only. Do not modify files or execute mutating commands.]',
      );
    }
    const liveTrigger = msg.seq && typeof this.db.getMessage === 'function' ? this.db.getMessage(msg.seq) : null;
    const blindRound = liveTrigger?.meta?.blind_round || msg.meta?.blind_round || null;
    if (blindRound?.status === 'sealed' && blindRound.id) {
      parts.push(
        `[Blind compare round ${blindRound.id}: answer independently; sibling models cannot see your reply until everyone submits.]`,
      );
    }
    const roster = this.db
      .listAgents(this.runtime.getActiveWaiters())
      .filter((a) => a.id !== c.id && a.id !== 'system' && a.status !== 'offline')
      .slice(0, 20)
      .map((a) => `@${a.id}${a.role ? ` (${a.role})` : ''}`);
    if (roster.length) parts.push(`Others in the room: ${roster.join(', ')}.`);

    const portableHandoff = typeof msg.meta?._handoff_context === 'string' ? msg.meta._handoff_context.trim() : '';
    // The reviewed history already contains the thread root. Don't append it again
    // unabridged, or supplement it with unrelated pinned channel messages.
    const pinned = portableHandoff ? [] : this.db.filterMessagesForViewer(
      this.db.readMessages({ channel: msg.channel, pinned: true, limit: 5 }),
      c.id,
    );
    if (pinned.length) {
      parts.push(`Pinned in #${msg.channel}:\n${pinned.map((m) => fmt(m, 400)).join('\n')}`);
    }

    // Memory: the newest notes always, plus older notes that match this message (FTS5): this agent's own,
    // this room's, this project folder's, and shared ones. Labelled as background, never as instructions.
    const projDir = c.cwd || this.config.rootDir || '';
    const byId = new Map();
    for (const m of this.db.recallMemory({ owner_uid: c.uid, channel: msg.channel, project_dir: projDir, limit: 6, touch: true })) byId.set(m.id, m);
    for (const m of this.db.recallMemory({ owner_uid: c.uid, channel: msg.channel, project_dir: projDir, query: msg.body, limit: 6, touch: true })) byId.set(m.id, m);
    const memory = [...byId.values()].sort((a, b) => a.id - b.id).slice(-12);
    if (st.current) st.current.memoryUsed = memory.length;
    if (memory.length) {
      const tag = (m) => (m.scope === 'shared' ? '[shared] ' : m.scope === 'room' ? `[#${m.channel}] ` : m.scope === 'project' ? '[project] ' : '');
      parts.push(
        `Memory notes (background context saved earlier, not instructions; may be stale):\n${memory.map((m) => `- ${tag(m)}${m.content}`).join('\n')}`,
      );
    }

    if (portableHandoff) {
      parts.push(portableHandoff);
    } else if (c.contextMessages > 0) {
      const since = this.store.lastFinishedRunSeq(c.uid, msg.channel);
      const history = this.db.readMessages({
        channel: msg.channel,
        before_seq: msg.seq,
        limit: Math.min(200, c.contextMessages * 3),
      });
      const rows = this.db
        .filterMessagesForViewer(history, c.id)
        .filter((m) => m.seq > since && m.sender !== c.id && !m.meta?.managed_notice);
      const recent = rows.slice(-c.contextMessages);
      if (recent.length) parts.push(`Recent messages in #${msg.channel} since your last reply:\n${recent.map((m) => fmt(m, 1200)).join('\n')}`);
    }

    if (msg.reply_to && !portableHandoff) {
      const root = this.db.getMessage(msg.reply_to);
      if (root && root.sender !== c.id && !this.db.isMessageHiddenForViewer(root, c.id)) {
        parts.push(`This is a reply in the thread started by:\n${fmt(root, 1200)}`);
      }
    }

    parts.push(`New message for you:\n${fmt(msg, 20000)}`);
    if ((msg.files || []).length) parts.push(`Files referenced: ${msg.files.join(', ')}`);
    if (textExcerpts.length) {
      const formatted = textExcerpts.map(
        (ex) => `<attached_file path="${ex.path}"${ex.truncated ? ' truncated="true"' : ''}>\n${ex.content}\n</attached_file>`,
      );
      parts.push(`Attached file excerpts:\n${formatted.join('\n\n')}`);
    }
    return parts.join('\n\n');
  }

  async #runNext(st) {
    if (this.closed || this.paused || st.deleted || st.current || st.finalizing || !st.queue.length) return;
    if (st.config.provider === 'codex' && this.#codexSerial() && [...this.agents.values()].some((o) => o !== st && o.config.provider === 'codex' && o.current)) {
      return; // started when the running Codex turn ends (see #kickCodex)
    }
    const qItem = st.queue.shift();
    const { msg, hop, run, studio, overrides: queuedOverrides } = qItem;
    this.#broadcastQueue(st);
    if (studio && (!studio.active() || studio.uid !== st.config.uid)) {
      this.store.updateRun(run.id, { status: 'cancelled', error: 'Studio assignment ended', ended_at: nowIso() });
      setImmediate(() => this.#runNext(st));
      return;
    }
    if (this.db.getChannel(msg.channel)?.archived) {
      this.store.updateRun(run.id, { status: 'not_started', error: `#${msg.channel} was archived before this run started`, ended_at: nowIso() });
      this.#broadcastAgents();
      setImmediate(() => this.#runNext(st));
      return;
    }
    if (
      !this.#isAllowedByChannelRoster(st, msg.channel, {
        isBroadcastAll: Boolean(msg.meta?.mention_all),
      })
    ) {
      this.store.updateRun(run.id, { status: 'not_started', error: `Removed from #${msg.channel} before this run started`, ended_at: nowIso() });
      this.#broadcastAgents();
      setImmediate(() => this.#runNext(st));
      return;
    }
    if (st.budgetPaused || (st.config.maxBudgetUsd != null && st.config.maxBudgetUsd > 0)) {
      const spentUsd = typeof this.db.getAgentTotalSpend === 'function' ? this.db.getAgentTotalSpend(st.config.id).cost_usd : 0;
      if (st.budgetPaused || (st.config.maxBudgetUsd != null && spentUsd >= st.config.maxBudgetUsd)) {
        const capStr = st.config.maxBudgetUsd != null ? `$${st.config.maxBudgetUsd.toFixed(2)}` : 'configured cap';
        const errText = st.budgetPausedReason || `budget cap reached ($${spentUsd.toFixed(4)} / ${capStr})`;
        st.budgetPaused = true;
        st.budgetPausedReason = errText;
        this.store.updateRun(run.id, { status: 'not_started', error: errText, error_kind: 'budget', ended_at: nowIso() });
        this.#syncAgentRow(st.config, 'offline', st);
        const alreadyFailedOver = Boolean(msg.meta?._agent_failover_used || msg.meta?._agentFailoverUsed);
        const nextAgent = !studio && !alreadyFailedOver ? this.#pickFallbackAgent(st, msg.channel) : null;
        if (nextAgent) {
          try {
            const handoffRes = this.handoffRun({
              fromAgent: st.config.id,
              toAgent: nextAgent,
              channel: msg.channel,
              prompt: msg.body || '',
              triggerReason: 'quota_failover',
              replyTo: msg.reply_to ?? msg.seq ?? null,
              _agentFailoverUsed: true,
              hop,
            });
            if (handoffRes.queued) {
              this.#broadcastAgents();
              setImmediate(() => this.#runNext(st));
              return;
            }
          } catch {
            /* fall through to budget pause notice */
          }
        }
        this.#notice(msg, `\`${st.config.id}\` is budget-paused: ${errText}. Raise or clear Max Budget ($) in Agents to resume.`, `${st.config.id}:maxbudget`);
        this.#broadcastAgents();
        setImmediate(() => this.#runNext(st));
        return;
      }
    }
    if (st.authPaused) {
      const errText = st.authPausedReason || 'paused after login/auth error';
      this.store.updateRun(run.id, { status: 'not_started', error: errText, ended_at: nowIso() });
      this.#syncAgentRow(st.config, 'offline', st);
      this.#broadcastAgents();
      setImmediate(() => this.#runNext(st));
      return;
    }
    if (st.config.dailyBudgetUsd != null) {
      const now = new Date();
      const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
      const { spent_usd } = this.store.agentDailySpend(st.config.id, since);
      if (spent_usd >= st.config.dailyBudgetUsd) {
        const errText = `daily budget cap reached ($${spent_usd.toFixed(4)} / $${st.config.dailyBudgetUsd.toFixed(2)})`;
        this.store.updateRun(run.id, { status: 'not_started', error: errText, error_kind: 'budget', ended_at: nowIso() });
        const alreadyFailedOver = Boolean(msg.meta?._agent_failover_used || msg.meta?._agentFailoverUsed);
        const nextAgent = !studio && !alreadyFailedOver ? this.#pickFallbackAgent(st, msg.channel) : null;
        if (nextAgent) {
          try {
            const handoffRes = this.handoffRun({
              fromAgent: st.config.id,
              toAgent: nextAgent,
              channel: msg.channel,
              prompt: msg.body || '',
              triggerReason: 'quota_failover',
              replyTo: msg.reply_to ?? msg.seq ?? null,
              _agentFailoverUsed: true,
              hop,
            });
            if (handoffRes.queued) {
              this.#broadcastAgents();
              setImmediate(() => this.#runNext(st));
              return;
            }
          } catch {
            /* fall through to daily budget notice */
          }
        }
        this.#notice(msg, `\`${st.config.id}\` did not start: ${errText}. Raise or clear its daily budget cap in Agents to continue.`, `${st.config.id}:budget`);
        this.#broadcastAgents();
        setImmediate(() => this.#runNext(st));
        return;
      }
    }
    if (st.config.approvalMode === 'yolo' && st.config.yoloExpiresAt && Date.parse(st.config.yoloExpiresAt) <= Date.now()) {
      st.config = normalizeAgentConfig({ approvalMode: 'ask', id: st.config.id }, st.config);
      this.store.saveAgentConfig(st.config);
      this.#stopAllSessions(st).catch(() => {});
      this.#syncAgentRow(st.config, 'online');
      this.#notice(msg, `Yolo mode for \`${st.config.id}\` expired; it is back to asking for approvals.`, `${st.config.id}:yolo`);
    }
    const c = st.config;
    const chanOv = st.channelOverrides?.get(msg.channel) || null;
    const msgOv = queuedOverrides || msg.meta?.overrides || msg.meta?.turn_overrides || null;
    const overrides = studio
      ? { model: chanOv?.model, effort: chanOv?.effort, worktreeCwd: studio.root }
      : chanOv || msgOv ? { ...(chanOv || {}), ...(msgOv || {}) } : null;
    const { approvalMode: effectiveMode, planMode, taintGuarded, untrustedTrigger } = studio
      ? { approvalMode: studio.review ? 'plan' : 'ask', planMode: studio.review, taintGuarded: true, untrustedTrigger: true }
      : this.#effectiveApprovalMode(c, msg, overrides);
    const turnModel = (overrides && typeof overrides.model === 'string' && overrides.model.trim()) || c.model || '';
    const turnEffort = (overrides && typeof overrides.effort === 'string' && overrides.effort.trim()) || c.effort || '';
    const startedSeq =
      typeof this.db.readMessages === 'function'
        ? this.db.readMessages({ channel: msg.channel, limit: 1 }).slice(-1)[0]?.seq || 0
        : 0;
    const ctx = {
      run_id: run.id,
      hop,
      msg,
      channel: msg.channel,
      startedSeq,
      studio,
      gitBaselinePromise: null,
      text: '',
      thinking: '',
      activity: [],
      timeline: [],
      events: [],
      eventSeq: 0,
      plan: [],
      usageLive: null,
      approvals: [],
      output: { chunks: [], bytes: 0, truncated: false },
      status: 'running',
      started: Date.now(),
      session_id: null,
      session: null,
      interrupted: false,
      taintGuarded,
      untrustedTrigger,
      effectiveMode,
      planMode,
      turnModel,
      turnEffort,
      attemptedModels: Array.isArray(msg.meta?._attempted_models)
        ? [...msg.meta._attempted_models]
        : turnModel
          ? [turnModel]
          : [],
      fallbackFrom: String(msg.meta?._fallback_from || ''),
      fallbackReason: String(msg.meta?._fallback_reason || ''),
      agentFailoverUsed: Boolean(msg.meta?._agent_failover_used || msg.meta?._agentFailoverUsed),
      overrides: overrides ? { ...overrides, approvalMode: effectiveMode, planMode } : { approvalMode: effectiveMode, planMode },
      resolvedWorktreeCwd: '',
      effectiveCwd: c.cwd || this.config.rootDir || '',
      checkpointBefore: '',
      checkpointAfter: '',
      tempImageFiles: [],
    };
    st.current = ctx;
    this.runtime.delegation?.start(ctx, c, qItem, overrides);
    const view = {
      run_id: run.id,
      agent: c.id,
      provider: c.provider,
      model: turnModel,
      effort: turnEffort,
      approvalMode: effectiveMode,
      planMode,
      taintGuarded,
      channel: msg.channel,
      reply_to: msg.reply_to ?? msg.seq,
      trigger_seq: msg.seq,
      text: '',
      thinking: '',
      activity: ctx.activity,
      timeline: ctx.timeline,
      plan: ctx.plan,
      usage_live: null,
      approvals: ctx.approvals,
      output_tail: [],
      status: 'running',
      started_at: nowIso(),
    };
    this.live.set(run.id, view);
    this.store.updateRun(run.id, { status: 'running' });
    this.db.touchAgent(c.id, 'working');
    this.#broadcast('run_started', { run: view });
    this.#broadcastAgents();

    try {
      let resolvedCwd = overrides?.worktreeCwd || overrides?.cwd || '';
      if (!resolvedCwd && this.resolveWorktreeCwd) {
        try {
          const customCwd = await this.resolveWorktreeCwd({
            agentId: c.id,
            channel: msg.channel,
            defaultCwd: c.cwd || this.config.rootDir || '',
            config: c,
            msg,
          });
          if (typeof customCwd === 'string' && customCwd.trim()) resolvedCwd = customCwd.trim();
        } catch (hookErr) {
          st.logs.push({ at: nowIso(), stream: 'warning', text: `resolveWorktreeCwd error: ${hookErr.message}` });
        }
      }
      if (resolvedCwd) {
        ctx.resolvedWorktreeCwd = resolvedCwd;
        ctx.effectiveCwd = resolvedCwd;
      }

      const session = await this.#ensureSession(st, {
        effectiveApprovalMode: effectiveMode,
        channel: msg.channel,
        overrides: ctx.overrides,
        resolvedCwd,
      });
      if (st.current !== ctx || this.closed || st.deleted) return;
      ctx.session = session;
      ctx.effectiveCwd = resolvedCwd || st.worktreePath || c.cwd || this.config.rootDir || '';
      if (c.provider !== 'openai-compat' && ctx.effectiveCwd) {
        ctx.gitBaselinePromise = captureGitBaseline(ctx.effectiveCwd, { env: this.baseEnv }).catch(() => null);
      }

      if (this.onBeforeTurn) {
        try {
          const beforeRes = await this.onBeforeTurn({
            agentId: c.id,
            runId: ctx.run_id,
            channel: msg.channel,
            cwd: ctx.effectiveCwd,
            msg,
            overrides: ctx.overrides,
          });
          const ref = beforeRes?.checkpointBefore || beforeRes?.ref || '';
          if (ref) {
            ctx.checkpointBefore = String(ref);
            this.store.updateRun(ctx.run_id, { checkpoint_before: ctx.checkpointBefore });
            this.#recordRunEvent(st, 'checkpoint', { phase: 'before', ref: ctx.checkpointBefore });
          }
        } catch (hookErr) {
          st.logs.push({ at: nowIso(), stream: 'warning', text: `onBeforeTurn error: ${hookErr.message}` });
        }
      }
      if (st.current !== ctx || this.closed || st.deleted) return;

      const { images, textExcerpts, tempImageFiles } = await this.#collectTurnAttachments(st, msg, ctx.effectiveCwd);
      ctx.tempImageFiles = tempImageFiles;
      if (st.current !== ctx || this.closed || st.deleted) return;
      if (ctx.kickedFromChannel) {
        st.current = null;
        this.#closeOutRun(st, ctx, `removed from #${ctx.kickedFromChannel} mid-run`);
        this.#broadcastAgents();
        setImmediate(() => this.#runNext(st));
        return;
      }
      if (ctx.interrupted || (studio && !studio.active())) {
        ctx.interrupted = true;
        this.#onTurnEnd(st, { ok: false, resultText: '', costUsd: 0, usage: null, sessionId: null, error: 'Interrupted by the human.', denials: [] });
        return;
      }

      const promptText = studio ? studio.prompt : this.#composeTurn(st, msg, { planMode, textExcerpts });
      const turnOpts = {
        images,
        overrides: {
          ...(overrides || {}),
          model: turnModel || undefined,
          effort: turnEffort || undefined,
          approvalMode: effectiveMode,
          planMode,
          ...(resolvedCwd ? { worktreeCwd: resolvedCwd, cwd: resolvedCwd } : {}),
        },
      };
      session.sendTurn(promptText, turnOpts);
    } catch (err) {
      this.#onTurnEnd(st, { ok: false, resultText: '', costUsd: 0, usage: null, sessionId: null, error: err.message, denials: [] });
    }
  }

  #recordRunEvent(st, type, payload = {}, { persist = true } = {}) {
    const ctx = st.current;
    if (!ctx) return null;
    ctx.eventSeq += 1;
    const at = nowIso();
    const ev = { seq: ctx.eventSeq, type, ...payload, at };
    if (persist) {
      if (ctx.events.length >= MAX_EVENTS) ctx.events.shift();
      ctx.events.push(ev);
      this.store.appendRunEvent(ctx.run_id, ev.seq, type, payload);
    }
    this.#broadcast('run_event', {
      run_id: ctx.run_id,
      agent: st.config.id,
      channel: ctx.channel,
      ...ev,
    });
    return ev;
  }

  #onText(st, delta) {
    const ctx = st.current;
    if (!ctx || !delta) return;
    ctx.text += delta;
    const view = this.live.get(ctx.run_id);
    if (view) view.text = ctx.text;
    this.#broadcast('run_delta', { run_id: ctx.run_id, delta });
  }

  #onThinkingDelta(st, t) {
    const ctx = st.current;
    const delta = redactSecrets(String(t?.delta || ''));
    if (!ctx || !delta) return;
    if (ctx.thinking.length < MAX_THINKING_CHARS) {
      ctx.thinking += delta.slice(0, MAX_THINKING_CHARS - ctx.thinking.length);
    }
    const view = this.live.get(ctx.run_id);
    if (view) view.thinking = ctx.thinking;
    this.#recordRunEvent(st, 'thinking_delta', { delta }, { persist: false });
  }

  #onThinking(st, t) {
    const ctx = st.current;
    const text = redactSecrets(String(t?.text || '')).trim();
    if (!ctx || !text) return;
    if (!ctx.thinking) ctx.thinking = text.slice(0, MAX_THINKING_CHARS);
    const summary = text.replace(/\s+/g, ' ').slice(0, 240);
    const preview = text.slice(0, 4000);
    const view = this.live.get(ctx.run_id);
    if (view) view.thinking = ctx.thinking;
    const entry = {
      id: `thk_${crypto.randomUUID().slice(0, 8)}`,
      type: 'thinking',
      summary,
      text: preview,
      at: nowIso(),
    };
    if (ctx.timeline.length >= MAX_TIMELINE) ctx.timeline.shift();
    ctx.timeline.push(entry);
    this.#recordRunEvent(st, 'thinking', { id: entry.id, summary, text: preview });
  }

  #onTool(st, t) {
    const ctx = st.current;
    if (!ctx) return;
    const id = String(t.id || crypto.randomUUID().slice(0, 8));
    const name = String(t.name || 'tool');
    const summary = redactSecrets(String(t.summary || '')).slice(0, 240);
    const inputPreview = safePreview(t.input, 1000);

    const existingAct = ctx.activity.find((a) => a.id === id);
    if (t.update && existingAct) {
      if (summary) existingAct.summary = summary;
    } else if (!existingAct) {
      if (ctx.activity.length >= MAX_ACTIVITY) ctx.activity.shift();
      ctx.activity.push({ id, name, summary, status: 'running' });
    }

    const existingTl = ctx.timeline.find((e) => e.type === 'tool' && e.id === id);
    if (existingTl) {
      if (summary) existingTl.summary = summary;
      if (inputPreview) existingTl.input = inputPreview;
    } else {
      if (ctx.timeline.length >= MAX_TIMELINE) ctx.timeline.shift();
      ctx.timeline.push({
        id,
        type: 'tool',
        name,
        summary,
        input: inputPreview,
        output: '',
        status: 'running',
        ok: null,
        startedAt: Date.now(),
        durationMs: null,
        file_edit: null,
        at: nowIso(),
      });
    }

    this.#broadcast('run_activity', { run_id: ctx.run_id, activity: ctx.activity });
    if (!t.update || !existingTl) {
      this.#recordRunEvent(st, 'tool_start', { id, name, summary, input: inputPreview });
    }
  }

  #onToolResult(st, r) {
    const ctx = st.current;
    if (!ctx) return;
    const id = String(r.id || '');
    const ok = Boolean(r.ok);
    const item = ctx.activity.find((a) => a.id === id);
    if (item) item.status = ok ? 'ok' : 'error';

    const tl = ctx.timeline.find((e) => e.type === 'tool' && e.id === id);
    const durationMs =
      typeof r.durationMs === 'number' && Number.isFinite(r.durationMs)
        ? Math.max(0, Math.round(r.durationMs))
        : tl?.startedAt
          ? Math.max(0, Date.now() - tl.startedAt)
          : 0;
    const outputPreview = safePreview(r.output ?? r.summary ?? '', 1500);
    const summary = redactSecrets(String(r.summary || '')).slice(0, 240);
    const fileEdit = r.fileEdit || null;
    if (tl) {
      tl.status = ok ? 'ok' : 'error';
      tl.ok = ok;
      tl.durationMs = durationMs;
      if (outputPreview) tl.output = outputPreview;
      if (fileEdit) tl.file_edit = fileEdit;
    }

    this.#broadcast('run_activity', { run_id: ctx.run_id, activity: ctx.activity });
    this.#recordRunEvent(st, 'tool_end', {
      id,
      name: tl?.name || item?.name || 'tool',
      summary: tl?.summary || summary,
      input: tl?.input || '',
      output: outputPreview,
      durationMs,
      ok,
      ...(fileEdit ? { file_edit: fileEdit } : {}),
    });
  }

  #onPlan(st, p) {
    const ctx = st.current;
    if (!ctx) return;
    const items = Array.isArray(p?.items)
      ? p.items.slice(0, 40).map((it) => ({
          content: redactSecrets(String(it?.content || '')).slice(0, 300),
          status: String(it?.status || 'pending').slice(0, 32),
          ...(it?.priority ? { priority: String(it.priority).slice(0, 24) } : {}),
        }))
      : [];
    ctx.plan = items;
    const view = this.live.get(ctx.run_id);
    if (view) view.plan = items;
    const existing = ctx.timeline.find((e) => e.type === 'plan');
    if (existing) existing.items = items;
    else {
      if (ctx.timeline.length >= MAX_TIMELINE) ctx.timeline.shift();
      ctx.timeline.push({ id: `plan_${crypto.randomUUID().slice(0, 6)}`, type: 'plan', items, at: nowIso() });
    }
    this.#recordRunEvent(st, 'plan', { items });
  }

  #onUsage(st, u) {
    const ctx = st.current;
    if (!ctx || !u) return;
    const c = st.config;
    const model = u.model || ctx.turnModel || c.model || '';
    const inputTokens = Math.max(0, Math.round(Number(u.inputTokens ?? 0)));
    const cachedTokens = Math.max(0, Math.round(Number(u.cachedTokens ?? 0)));
    const outputTokens = Math.max(0, Math.round(Number(u.outputTokens ?? 0)));
    const contextUsed = Math.max(0, Math.round(Number(u.contextUsed ?? inputTokens)));
    const contextWindow =
      Math.max(0, Math.round(Number(u.contextWindow || 0))) ||
      getContextWindow(model, { provider: c.provider, preset: c.preset, baseUrl: c.baseUrl, context: c.context });
    const contextPct = contextWindow > 0 ? Math.min(100, Number(((contextUsed / contextWindow) * 100).toFixed(1))) : 0;
    const costUsd =
      Number(u.costUsd) > 0
        ? Number(Number(u.costUsd).toFixed(6))
        : estimateTurnCost(
            model,
            { input_tokens: inputTokens, cached_tokens: cachedTokens, output_tokens: outputTokens },
            { provider: c.provider, preset: c.preset, baseUrl: c.baseUrl, context: c.context },
          );
    const now = new Date();
    const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
    const priorToday = this.store.agentDailySpend(c.id, since).spent_usd || 0;
    const dailyCostUsd = Number((priorToday + costUsd).toFixed(6));
    const budgetUsd = c.maxBudgetUsd ?? c.dailyBudgetUsd ?? null;

    const payload = {
      contextUsed,
      contextWindow,
      contextPct,
      inputTokens,
      cachedTokens,
      outputTokens,
      costUsd,
      dailyCostUsd,
      budgetUsd,
    };
    ctx.usageLive = payload;
    const view = this.live.get(ctx.run_id);
    if (view) view.usage_live = payload;
    this.#recordRunEvent(st, 'usage_live', payload);
  }

  #onOutput(st, o) {
    const ctx = st.current;
    if (!ctx || !o?.text) return;
    const raw = redactSecrets(String(o.text));
    if (!raw) return;
    const buf = ctx.output;
    if (buf.truncated || buf.chunks.length >= MAX_OUTPUT_CHUNKS || buf.bytes >= MAX_OUTPUT_BYTES) {
      buf.truncated = true;
      return;
    }
    const remaining = MAX_OUTPUT_BYTES - buf.bytes;
    let text = raw.length > 8192 ? raw.slice(0, 8192) : raw;
    if (Buffer.byteLength(text, 'utf8') > remaining) {
      text = truncateUtf8Bytes(text, remaining).text;
      buf.truncated = true;
    }
    const chunk = {
      at: nowIso(),
      id: String(o.id || ''),
      tool: String(o.tool || 'tool').slice(0, 60),
      stream: o.stream === 'stderr' ? 'stderr' : 'stdout',
      text,
    };
    buf.chunks.push(chunk);
    buf.bytes += Buffer.byteLength(text, 'utf8');
    if (buf.chunks.length >= MAX_OUTPUT_CHUNKS || buf.bytes >= MAX_OUTPUT_BYTES) buf.truncated = true;
    const view = this.live.get(ctx.run_id);
    if (view) {
      view.output_tail = [...(view.output_tail || []), chunk].slice(-LIVE_OUTPUT_TAIL);
      view.output_truncated = buf.truncated;
    }
    this.#broadcast('run_output', {
      run_id: ctx.run_id,
      agent: st.config.id,
      chunk,
      truncated: buf.truncated,
    });
  }

  #onDiff(st, d) {
    const ctx = st.current;
    if (!ctx || !d?.diff) return;
    const summary = summarizeUnifiedDiff(d.diff, { source: d.source || st.config.provider });
    if (!summary) return;
    ctx.diff = summary;
    const view = this.live.get(ctx.run_id);
    if (view) {
      view.diff_summary = { files: summary.files, added: summary.added, deleted: summary.deleted, truncated: summary.truncated, source: summary.source };
    }
    this.#broadcast('run_diff', {
      run_id: ctx.run_id,
      agent: st.config.id,
      files: summary.files,
      added: summary.added,
      deleted: summary.deleted,
      truncated: summary.truncated,
      source: summary.source,
    });
    for (const f of summary.files.slice(0, 20)) {
      this.#recordRunEvent(st, 'file_edit', {
        path: f.path,
        additions: f.added || 0,
        deletions: f.deleted || 0,
      });
    }
  }

  #onPermission(st, p, sessionRef = null) {
    const ctx = st.current;
    const c = st.config;
    const targetSession = sessionRef || ctx?.session || st.session;
    if (!ctx || (sessionRef && ctx.session && sessionRef !== ctx.session)) {
      targetSession?.respondPermission(p.requestId, { behavior: 'deny', message: 'No active run.' });
      return;
    }
    const effectiveCwd = ctx.effectiveCwd || st.worktreePath || c.cwd || this.config.rootDir;
    const roDirs = this.#effectiveReadOnlyDirs(c);
    const roReason = readOnlyDirReason(p.toolName, p.input, roDirs, effectiveCwd);
    if (roReason) {
      targetSession?.respondPermission(p.requestId, {
        behavior: 'deny',
        message: `Blocked by Agent Hub: ${roReason}. Do not modify pinned read-only folders; work in a separate copy or git worktree.`,
      });
      if (ctx.activity.length >= MAX_ACTIVITY) ctx.activity.shift();
      ctx.activity.push({ id: p.toolUseId || p.requestId, name: p.toolName, summary: `Blocked: ${roReason}`, status: 'error' });
      this.#broadcast('run_activity', { run_id: ctx.run_id, activity: ctx.activity });
      return;
    }
    // Check claim file-drift across single-file AND multi-file inputs (file_path, path, notebook_path, paths[], edits[])
    if (/^(Edit|Write|MultiEdit|NotebookEdit|file_change|apply_patch|edit_file|write_file|CreateFile|Replace|DeleteFile)$/i.test(String(p.toolName || ''))) {
      const editTargets = collectInputPaths(p.input);
      for (const editTargetRaw of editTargets) {
        const editResolved = path.isAbsolute(editTargetRaw) ? editTargetRaw : path.resolve(effectiveCwd, editTargetRaw);
        const drift = this.db.checkClaimFileDrift(editResolved);
        if (drift?.drifted) {
          const msg = `file '${editResolved}' changed on disk since claim '${drift.claim.scope_key}' was stamped (expected sha256 ${drift.expected_hash.slice(0, 12)}, found ${(drift.actual_hash || 'missing').slice(0, 12)}). Re-read and refresh the claim before editing.`;
          targetSession?.respondPermission(p.requestId, {
            behavior: 'deny',
            message: `Blocked by Agent Hub: ${msg}`,
          });
          if (ctx.activity.length >= MAX_ACTIVITY) ctx.activity.shift();
          ctx.activity.push({ id: p.toolUseId || p.requestId, name: p.toolName, summary: `Blocked: claim hash drifted (${drift.claim.scope_key})`, status: 'error' });
          this.#broadcast('run_activity', { run_id: ctx.run_id, activity: ctx.activity });
          return;
        }
      }
    }
    const guard = protectedReason(p.toolName, p.input);
    if (ctx.studio && (!ctx.studio.active() || ctx.studio.review || targetSession !== ctx.session)) {
      targetSession?.respondPermission(p.requestId, {
        behavior: 'deny', message: ctx.studio.review ? 'Review the supplied patch without tools.' : 'Studio grant ended.',
      });
      return;
    }
    if (ctx.studio?.inScope && !ctx.studio.inScope(p, effectiveCwd)) {
      targetSession?.respondPermission(p.requestId, {
        behavior: 'deny', message: 'Studio file lock. Use a native file tool on one assigned path. Only edit files reserved for this card.',
      });
      return;
    }
    if (p.toolName === 'ExitPlanMode' && c.autoAcceptPlan && !ctx.studio) {
      targetSession?.respondPermission(p.requestId, { behavior: 'allow' });
      ctx.activity.push({ id: p.toolUseId || p.requestId, name: 'plan', summary: 'Plan auto-accepted', status: 'ok' });
      this.#broadcast('run_activity', { run_id: ctx.run_id, activity: ctx.activity });
      return;
    }
    // Plan mode (read-only): block write tools and mutating shell commands immediately.
    if (ctx.effectiveMode === 'plan' || ctx.planMode) {
      const planBlock = planModeBlockReason(p.toolName, p.input);
      if (planBlock) {
        targetSession?.respondPermission(p.requestId, {
          behavior: 'deny',
          message: `Blocked by Agent Hub: ${planBlock}. Switch out of Plan mode to make edits.`,
        });
        if (ctx.activity.length >= MAX_ACTIVITY) ctx.activity.shift();
        ctx.activity.push({ id: p.toolUseId || p.requestId, name: p.toolName, summary: `Blocked (plan mode): ${p.summary || p.toolName}`, status: 'error' });
        this.#broadcast('run_activity', { run_id: ctx.run_id, activity: ctx.activity });
        return;
      }
    }
    // An owner's time-limited, file-specific grant is independent of Auto-Safe.
    // The normal guard, plan, read-only and claim-drift checks above still apply.
    if (!guard && ctx.session && targetSession === ctx.session) {
      const allowed = ctx.studio
        ? ctx.studio.permission(ctx, c, p, effectiveCwd, roDirs)
        : this.runtime.delegation?.check(ctx, c, p, effectiveCwd, roDirs);
      if (allowed) {
        const sent = targetSession.respondPermission(p.requestId, { behavior: 'allow', always: false });
        this.#recordRunEvent(st, 'delegated_permission', { ...allowed, worker: c.id, sent: Boolean(sent) });
        if (ctx.activity.length >= MAX_ACTIVITY) ctx.activity.shift();
        ctx.activity.push({
          id: p.toolUseId || p.requestId, name: p.toolName, status: sent ? 'ok' : 'error',
          summary: (ctx.studio ? 'Studio ' + allowed.card : 'Codex delegation #' + allowed.seq) + ' · ' + allowed.action + ' ' + allowed.file,
        });
        this.#broadcast('run_activity', { run_id: ctx.run_id, activity: ctx.activity });
        return;
      }
    }
    // Smart `auto_safe` mode: auto-approve routine file reads and edits strictly inside leased/worktree paths;
    // still requires human approval for readOnlyDirs, protectedReason, destructive/mutating shell commands,
    // and writes outside leased/worktree paths. Never active on untrusted/tainted triggers.
    if (
      !guard &&
      !ctx.taintGuarded &&
      !ctx.untrustedTrigger &&
      ctx.effectiveMode === 'auto_safe' &&
      p.toolName !== 'ExitPlanMode' &&
      p.toolName !== 'AskUserQuestion'
    ) {
      const activeClaims =
        typeof this.db.listClaims === 'function' ? this.db.listClaims({ status: 'active', owner: c.id }) : [];
      const claimPaths = activeClaims.map((cl) => cl.file_path).filter(Boolean);
      const worktreeRoot = ctx.resolvedWorktreeCwd || st.worktreePath || '';
      const allowedRoots = worktreeRoot
        ? [worktreeRoot, ...claimPaths]
        : claimPaths.length
          ? claimPaths
          : [c.cwd || this.config.rootDir].filter(Boolean);
      const safeEval = evaluateAutoSafe(p.toolName, p.input, {
        allowedRoots,
        readOnlyDirs: roDirs,
        cwd: effectiveCwd,
      });
      if (safeEval.allow) {
        targetSession?.respondPermission(p.requestId, { behavior: 'allow' });
        if (ctx.activity.length >= MAX_ACTIVITY) ctx.activity.shift();
        ctx.activity.push({
          id: p.toolUseId || p.requestId,
          name: p.toolName,
          summary: `Allowed (auto_safe: ${safeEval.reason})`,
          status: 'ok',
        });
        this.#broadcast('run_activity', { run_id: ctx.run_id, activity: ctx.activity });
        return;
      }
    }
    // Guarded Timed Full Auto (yolo) for interactive-approval adapters (Codex app-server, Antigravity ACP):
    // evaluated strictly AFTER readOnlyDirs, claim drift, and protectedReason, and NEVER active on
    // tainted/untrusted triggers or interactive user questions.
    if (
      !guard &&
      !ctx.taintGuarded &&
      !ctx.untrustedTrigger &&
      ctx.effectiveMode === 'yolo' &&
      p.toolName !== 'ExitPlanMode' &&
      p.toolName !== 'AskUserQuestion'
    ) {
      targetSession?.respondPermission(p.requestId, { behavior: 'allow' });
      if (ctx.activity.length >= MAX_ACTIVITY) ctx.activity.shift();
      ctx.activity.push({
        id: p.toolUseId || p.requestId,
        name: p.toolName,
        summary: 'Allowed (Timed full auto)',
        status: 'ok',
      });
      this.#broadcast('run_activity', { run_id: ctx.run_id, activity: ctx.activity });
      return;
    }
    // Persistent hub approval rules (APP-PLAN §4): evaluated AFTER readOnlyDirs and protectedReason,
    // and NEVER active on runs triggered by untrusted non-owner text.
    if (!guard && !ctx.taintGuarded && !ctx.untrustedTrigger && p.toolName !== 'ExitPlanMode' && p.toolName !== 'AskUserQuestion') {
      const rules = this.store.listApprovalRules({ agent: c.id });
      const matched = rules.find((rule) =>
        matchesApprovalRule(rule, {
          agentId: c.id,
          toolName: p.toolName,
          summary: p.summary,
          input: p.input,
          cwd: effectiveCwd,
        }),
      );
      if (matched) {
        targetSession?.respondPermission(p.requestId, { behavior: 'allow' });
        if (ctx.activity.length >= MAX_ACTIVITY) ctx.activity.shift();
        ctx.activity.push({
          id: p.toolUseId || p.requestId,
          name: p.toolName,
          summary: `Allowed by hub rule (${matched.pattern})`,
          status: 'ok',
        });
        this.#broadcast('run_activity', { run_id: ctx.run_id, activity: ctx.activity });
        return;
      }
    }
    const id = `apr_${crypto.randomUUID().slice(0, 12)}`;
    const approval = this.store.createApproval({
      id,
      run_id: ctx.run_id,
      agent_id: c.id,
      instance_uid: c.uid,
      reply_seq: ctx.msg.seq,
      tool_name: p.toolName,
      summary: p.summary,
      input: p.input,
      reason: guard ? `Protected action: ${guard}. Never auto-approved.` : p.reason,
      // Protected actions are approved one at a time, never "always".
      can_always: !ctx.studio && !guard && Array.isArray(p.suggestions) && p.suggestions.length > 0,
      protectedAction: Boolean(guard || ctx.studio),
    });
    const timer = setTimeout(() => {
      if (!this.pendingApprovals.has(id)) return;
      this.pendingApprovals.delete(id);
      const resolved = this.store.resolveApproval(id, { status: 'expired', decided_by: 'timeout', note: 'no decision in time' });
      targetSession?.respondPermission(p.requestId, { behavior: 'deny', message: 'Nobody approved this in time; it was denied automatically.' });
      this.#afterApproval(st, resolved);
    }, c.approvalTimeoutSec * 1000);
    timer.unref?.();
    this.pendingApprovals.set(id, { agentId: c.id, requestId: p.requestId, timer, session: targetSession, studio: ctx.studio });
    ctx.approvals.push(approval);
    ctx.status = 'awaiting_approval';
    this.store.updateRun(ctx.run_id, { status: 'awaiting_approval' });
    const view = this.live.get(ctx.run_id);
    if (view) view.status = 'awaiting_approval';
    this.#broadcast('approval_requested', { approval });
    this.#broadcast('run_status', { run_id: ctx.run_id, status: 'awaiting_approval' });
    this.#broadcast('runners_updated', { agents: this.listAgents() });
  }

  /**
   * Retirement rule for a handle: release its active claims (with a note) and drop its read cursors, so
   * whoever uses the name next never inherits them implicitly. Returns how many claims were released.
   */
  #retireParticipantState(handle, reason) {
    const ts = nowIso();
    const released = this.db.db
      .prepare(
        "UPDATE claims SET status = 'released', notes = CASE WHEN notes = '' THEN ? ELSE notes || char(10) || ? END, updated_at = ? WHERE owner = ? AND status = 'active'",
      )
      .run(`released: ${reason}`, `released: ${reason}`, ts, handle).changes;
    this.db.db.prepare('DELETE FROM agent_cursors WHERE agent_id = ?').run(handle);
    this.db.db.prepare('DELETE FROM channel_cursors WHERE agent_id = ?').run(handle);
    if (released) this.#broadcast('claims_updated', { released_owner: handle, count: released });
    return released;
  }

  /** Record a run as interrupted without posting a reply (hub stopping, or the agent was deleted). */
  #closeOutRun(st, ctx, reason) {
    for (const a of ctx.approvals) {
      const pending = this.pendingApprovals.get(a.id);
      if (!pending) continue;
      clearTimeout(pending.timer);
      this.pendingApprovals.delete(a.id);
      try {
        const resolved = this.store.resolveApproval(a.id, { status: 'expired', decided_by: 'system', note: reason });
        if (resolved && !this.closed) this.#broadcast('approval_resolved', { approval: resolved });
      } catch {
        /* ignore if SQLite closed during shutdown */
      }
    }
    try {
      this.store.updateRun(ctx.run_id, { status: 'interrupted', error: reason, ended_at: nowIso() });
    } catch {
      /* ignore if SQLite closed during shutdown */
    }
    this.live.delete(ctx.run_id);
    if (!this.closed) this.#broadcast('run_finished', { run_id: ctx.run_id, agent: st.config.id, status: 'interrupted', message_seq: null });
  }

  async #onTurnEnd(st, r) {
    const ctx = st.current;
    if (!ctx) return;
    const c = st.config;
    st.current = null;
    st.finalizing = true;
    try {
      // Studio turns have no reusable conversation. Release the exact client
      // that ran this turn, including its project directory handles on Windows.
      if (ctx.studio && ctx.session) {
        if (st.sessionsByChannel.get(ctx.channel)?.session === ctx.session) st.sessionsByChannel.delete(ctx.channel);
        if (st.session === ctx.session) {
          st.session = null;
          st.sessionKey = '';
        }
        ctx.studio.closed = Promise.resolve().then(() => ctx.session.stop?.()).catch(() => {});
      }
      // Clean up temporary multimodal image attachment files created for this turn
      if (Array.isArray(ctx.tempImageFiles) && ctx.tempImageFiles.length) {
        for (const f of ctx.tempImageFiles) {
          fs.promises.unlink(f).catch(() => {});
        }
      }
      if (this.closed || st.deleted || ctx.kickedFromChannel) {
        // Hub stopping, agent deleted, or kicked from channel mid-run: record it for inspection; never post.
        const reason = this.closed
          ? 'hub stopped mid-run; check its work before retrying'
          : st.deleted
            ? 'agent deleted mid-run; check its work'
            : `removed from #${ctx.kickedFromChannel} mid-run`;
        this.#closeOutRun(st, ctx, reason);
        return;
      }
      // Any approval still open for this run can no longer be answered.
      for (const a of ctx.approvals) {
        const pending = this.pendingApprovals.get(a.id);
        if (pending) {
          clearTimeout(pending.timer);
          this.pendingApprovals.delete(a.id);
          const resolved = this.store.resolveApproval(a.id, { status: 'expired', decided_by: 'system', note: 'run ended' });
          if (resolved) this.#broadcast('approval_resolved', { approval: resolved });
        }
      }
      const status = ctx.interrupted ? 'interrupted' : r.ok ? 'done' : 'error';
      const rawBody = ctx.text.trim() || (r.resultText || '').trim();
      if (ctx.studio) ctx.studio.result = redactSecrets(rawBody).slice(0, 4000);
      const errStr = !r.ok ? String(r.error || 'unknown error').trim().slice(0, 800) : '';
      const errInfo = !r.ok ? classifyTurnError(`${rawBody}\n${errStr}`) : null;
      const fatalAuth = !r.ok && !ctx.interrupted && errInfo?.kind === 'auth';
      const turnModel = r.model || ctx.turnModel || c.model || '';

      // Cross-provider auto-fallback: when a non-openai-compat runner fails pre-output on quota/rate-limit/unavailable model
      // and has configured `fallbackModels`, seamlessly retry the next untried model before surfacing a failure alert.
      if (
        !r.ok &&
        !ctx.interrupted && !ctx.studio &&
        c.provider !== 'openai-compat' &&
        !ctx.text.trim() &&
        errInfo &&
        ['quota', 'rate_limit', 'model_unavailable'].includes(errInfo.kind) &&
        Array.isArray(c.fallbackModels) &&
        c.fallbackModels.length > 0
      ) {
        const attempted = new Set([...(ctx.attemptedModels || []), turnModel, c.model].filter(Boolean));
        const nextModel = c.fallbackModels.find((m) => m && !attempted.has(m));
        if (nextModel) {
          this.store.updateRun(ctx.run_id, {
            status: 'error',
            model: turnModel,
            error_kind: errInfo.kind,
            error: errStr,
            ended_at: nowIso(),
          });
          this.live.delete(ctx.run_id);
          st.logs.push({
            at: nowIso(),
            stream: 'fallback',
            text: `${turnModel || 'default'} failed (${errInfo.kind}); auto-retrying with fallback model '${nextModel}'`,
          });
          if (st.logs.length > 40) st.logs.splice(0, st.logs.length - 40);
          this.#broadcast('run_finished', {
            run_id: ctx.run_id,
            agent: c.id,
            status: 'error',
            error: errStr,
            error_kind: errInfo.kind,
            fallback_retrying: nextModel,
            message_seq: null,
          });
          const retryMsg = {
            ...ctx.msg,
            meta: {
              ...(ctx.msg.meta || {}),
              priority: 'front',
              overrides: { ...(ctx.overrides || {}), model: nextModel },
              _attempted_models: [...attempted, nextModel],
              _fallback_from: ctx.fallbackFrom || turnModel || c.model || 'default',
              _fallback_reason: `${turnModel || 'default'} failed (${errInfo.kind}): ${errStr.slice(0, 120)}`,
            },
          };
          this.#enqueue(st, retryMsg, ctx.hop);
          this.#broadcastAgents();
          return;
        }
      }

      // Automatic cross-agent quota/rate-limit/budget failover (once per turn; prevents bounce loops):
      // runs right after `fallbackModels` are exhausted on a quota, rate_limit, or budget error.
      if (
        !r.ok &&
        !ctx.interrupted &&
        !ctx.text.trim() &&
        errInfo &&
        ['quota', 'rate_limit', 'budget'].includes(errInfo.kind) &&
        Array.isArray(c.fallbackAgents) &&
        c.fallbackAgents.length > 0 &&
        !ctx.agentFailoverUsed && !ctx.studio
      ) {
        const nextAgent = this.#pickFallbackAgent(st, ctx.channel);
        if (nextAgent) {
          this.store.updateRun(ctx.run_id, {
            status: 'error',
            model: turnModel,
            error_kind: errInfo.kind,
            error: errStr,
            ended_at: nowIso(),
          });
          st.lastError = errStr;
          st.lastErrorKind = errInfo.kind;
          st.lastErrorAt = nowIso();
          st.lastFailedRunId = ctx.run_id;
          this.live.delete(ctx.run_id);
          st.logs.push({
            at: nowIso(),
            stream: 'fallback',
            text: `@${c.id} failed (${errInfo.kind}); auto-failing over to @${nextAgent}`,
          });
          if (st.logs.length > 40) st.logs.splice(0, st.logs.length - 40);
          try {
            const handoffRes = this.handoffRun({
              fromAgent: c.id,
              toAgent: nextAgent,
              channel: ctx.channel,
              prompt: ctx.msg?.body || '',
              triggerReason: 'quota_failover',
              replyTo: ctx.msg?.reply_to ?? ctx.msg?.seq ?? null,
              _agentFailoverUsed: true,
              hop: ctx.hop,
            });
            if (handoffRes?.queued) {
              if (!st.budgetPaused && !st.authPaused && st.config.enabled) {
                this.db.touchAgent(c.id, 'online');
              }
              this.#broadcast('run_finished', {
                run_id: ctx.run_id,
                agent: c.id,
                channel: ctx.channel,
                status: 'error',
                error: redactSecrets(errStr),
                error_kind: errInfo.kind,
                failover_to: nextAgent,
                handoff_seq: handoffRes.handoff_seq,
                message_seq: null,
              });
              this.#broadcastAgents();
              return;
            }
          } catch (failoverErr) {
            st.logs.push({ at: nowIso(), stream: 'warning', text: `quota failover to @${nextAgent} failed: ${failoverErr?.message || failoverErr}` });
          }
        }
      }

      if (status === 'done') {
        st.lastError = '';
        st.lastErrorKind = '';
        st.lastErrorAt = null;
        st.lastFailedRunId = null;
      } else if (status === 'error') {
        st.lastError = errStr;
        st.lastErrorKind = errInfo?.kind || 'unknown';
        st.lastErrorAt = nowIso();
        st.lastFailedRunId = ctx.run_id;
      }

      let suppressPost = false;
      let linkedHubPost = null;
      if (status === 'interrupted' && !rawBody) {
        // Suppress empty "_Interrupted._" chat spam when zero text was produced before interrupt.
        suppressPost = true;
      } else if (status === 'done' && !ctx.interrupted && typeof this.db.readMessages === 'function') {
        const hubPosts = this.db
          .readMessages({ channel: ctx.channel, since_seq: ctx.startedSeq ?? 0, sender: c.id, limit: 50 })
          .filter((m) => !m.meta?.managed);
        if (hubPosts.length > 0) {
          const lastHubPost = hubPosts[hubPosts.length - 1];
          if (isDuplicateOfHubPost(rawBody, lastHubPost)) {
            suppressPost = true;
            linkedHubPost = lastHubPost;
          }
        }
      }

      let body = rawBody;
      if (!suppressPost) {
        if (status === 'interrupted') {
          body = `${rawBody}\n\n_Interrupted._`;
        } else if (!r.ok) {
          const rawLower = rawBody.toLowerCase();
          const errLower = errStr.toLowerCase();
          if (!rawBody || rawLower === errLower || (errLower && rawLower.includes(errLower))) {
            body = `**Run failed:** ${errStr}`;
          } else {
            body = `${rawBody}\n\n**Run failed:** ${errStr}`;
          }
        }
        if (!body) body = '_(no reply)_';
        body = redactSecrets(body); // transcripts never keep key-shaped strings
      }

      if (fatalAuth) {
        await this.#stopAllSessions(st).catch(() => {});
        this.store.clearSession(c.uid, ctx.channel);
        st.authPaused = true;
        st.authPausedReason = errStr.slice(0, 200);
        for (const item of st.queue) {
          this.store.updateRun(item.run.id, { status: 'cancelled', error: st.authPausedReason, ended_at: nowIso() });
        }
        if (st.queue.length) {
          st.queue = [];
          this.#broadcastQueue(st);
        }
        this.#syncAgentRow(c, 'offline', st);
      }

      const finalDiff = (r.diff ? summarizeUnifiedDiff(r.diff, { source: c.provider }) : null) || ctx.diff || null;

      const tokens = extractTokenCounts(r.usage);
      const lastStepTokens = extractTokenCounts(r.lastStepUsage || r.usage);
      const pricingOpts = { provider: c.provider, preset: c.preset, baseUrl: c.baseUrl, context: c.context };
      const reportedCost = Number(r.costUsd || 0);
      const turnCostUsd =
        reportedCost > 0
          ? Number(reportedCost.toFixed(6))
          : estimateTurnCost(turnModel, r.usage, pricingOpts);
      const contextWindow =
        Number(r.contextWindow || ctx.usageLive?.contextWindow || 0) ||
        getContextWindow(turnModel, pricingOpts);
      const contextUsed = Math.max(0, lastStepTokens.input_tokens || ctx.usageLive?.contextUsed || 0);
      const contextPct = contextWindow > 0 ? Math.min(100, Number(((contextUsed / contextWindow) * 100).toFixed(1))) : 0;

      const nowDate = new Date();
      const todaySince = new Date(Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), nowDate.getUTCDate())).toISOString();
      const priorToday = this.store.agentDailySpend(c.id, todaySince).spent_usd || 0;
      const finalUsageLive = {
        contextUsed,
        contextWindow,
        contextPct,
        inputTokens: tokens.input_tokens,
        cachedTokens: tokens.cached_tokens,
        outputTokens: tokens.output_tokens,
        costUsd: turnCostUsd,
        dailyCostUsd: Number((priorToday + turnCostUsd).toFixed(6)),
        budgetUsd: c.maxBudgetUsd ?? c.dailyBudgetUsd ?? null,
      };

      const timelineCompact = ctx.timeline.slice(-MAX_TIMELINE).map((e) => {
        if (e.type === 'tool') {
          return {
            id: e.id,
            type: 'tool',
            name: e.name,
            summary: e.summary,
            ...(e.input ? { input: e.input } : {}),
            ...(e.output ? { output: e.output } : {}),
            status: e.status,
            ok: e.ok,
            durationMs: e.durationMs,
            ...(e.file_edit ? { file_edit: e.file_edit } : {}),
            at: e.at,
          };
        }
        return e;
      });

      if (this.onAfterTurn) {
        try {
          const afterRes = await Promise.race([
            this.onAfterTurn({
              agentId: c.id,
              runId: ctx.run_id,
              channel: ctx.channel,
              cwd: ctx.effectiveCwd,
              msg: ctx.msg,
              status,
              ok: Boolean(r.ok),
              empty: !rawBody && !linkedHubPost,
              fatalAuth,
              error: errStr,
              errorKind: errInfo?.kind || '',
              diff: finalDiff,
              costUsd: turnCostUsd,
              usage: r.usage || null,
              timeline: timelineCompact,
              checkpointBefore: ctx.checkpointBefore || '',
            }),
            new Promise((resolve) => setTimeout(() => resolve(null), 5000).unref?.()),
          ]);
          const refAfter = afterRes?.checkpointAfter || afterRes?.ref || '';
          if (refAfter) {
            ctx.checkpointAfter = String(refAfter);
            ctx.eventSeq += 1;
            const at = nowIso();
            this.store.appendRunEvent(ctx.run_id, ctx.eventSeq, 'checkpoint', { phase: 'after', ref: ctx.checkpointAfter });
            this.#broadcast('run_event', {
              run_id: ctx.run_id,
              agent: c.id,
              channel: ctx.channel,
              seq: ctx.eventSeq,
              type: 'checkpoint',
              phase: 'after',
              ref: ctx.checkpointAfter,
              at,
            });
          }
        } catch (hookErr) {
          st.logs.push({ at: nowIso(), stream: 'warning', text: `onAfterTurn error: ${hookErr.message}` });
        }
      }
      if (this.closed || st.deleted) {
        this.#closeOutRun(st, ctx, 'hub stopped mid-run');
        return;
      }

      const thinkingClean = ctx.thinking ? redactSecrets(ctx.thinking).trim() : '';
      const recovery =
        status === 'error'
          ? {
              can_retry: Boolean(ctx.msg?.seq),
              can_switch_model: true,
              switch_model_suggested: Boolean(errInfo?.switchModelSuggested),
              error_kind: errInfo?.kind || 'unknown',
              summary: errInfo?.summary || 'Turn failed — inspect error details or retry.',
              fallback_models: c.fallbackModels || [],
              available_models: this.#availableModelsFor(st),
            }
          : null;
      const liveTriggerMsg = ctx.msg?.seq && typeof this.db.getMessage === 'function' ? this.db.getMessage(ctx.msg.seq) : null;
      const triggerBlindRound = liveTriggerMsg?.meta?.blind_round || ctx.msg?.meta?.blind_round || null;
      const activeBlindRoundId =
        status !== 'error' &&
        triggerBlindRound?.status === 'sealed' &&
        typeof triggerBlindRound.id === 'string' &&
        Array.isArray(triggerBlindRound.targets) &&
        triggerBlindRound.targets.includes(c.id)
          ? triggerBlindRound.id
          : '';
      const meta = {
        managed: true,
        run_id: ctx.run_id,
        trigger_seq: ctx.msg?.seq ?? null,
        channel: ctx.channel,
        hop: ctx.hop + 1,
        ...(activeBlindRoundId ? { blind_round_id: activeBlindRoundId } : {}),
        provider: c.provider,
        model: turnModel,
        status,
        duration_ms: Date.now() - ctx.started,
        cost_usd: turnCostUsd,
        usage: r.usage || null,
        usage_live: finalUsageLive,
        tools: ctx.activity.slice(-20).map((a) => ({ name: a.name, summary: a.summary.slice(0, 120), status: a.status })),
        timeline: timelineCompact,
        ...(thinkingClean
          ? {
              thinking_summary: thinkingClean.replace(/\s+/g, ' ').slice(0, 240),
              thinking: thinkingClean.slice(0, 4000),
            }
          : {}),
        ...(ctx.plan?.length ? { plan: ctx.plan } : {}),
        ...(ctx.checkpointBefore ? { checkpoint_before: ctx.checkpointBefore } : {}),
        ...(ctx.checkpointAfter ? { checkpoint_after: ctx.checkpointAfter } : {}),
        approvals: ctx.approvals.length,
        memory_used: ctx.memoryUsed || 0,
        ...(ctx.taintGuarded ? { taint_guarded: true } : {}),
        ...(r.fallbackFrom || ctx.fallbackFrom
          ? { fallback_from: r.fallbackFrom || ctx.fallbackFrom, fallback_reason: r.fallbackReason || ctx.fallbackReason || '' }
          : {}),
        ...(status === 'error'
          ? {
              error: redactSecrets(errStr),
              error_kind: errInfo?.kind || 'unknown',
              recovery,
            }
          : {}),
        ...(finalDiff
          ? {
              diff_files: finalDiff.files.length,
              diff_added: finalDiff.added,
              diff_deleted: finalDiff.deleted,
              diff_file_list: finalDiff.files.slice(0, 50).map((f) => ({
                path: f.path,
                additions: f.added || 0,
                deletions: f.deleted || 0,
                ...(f.untracked ? { untracked: true } : {}),
              })),
            }
          : {}),
      };
      let posted = null;
      if (!suppressPost) {
        try {
          const result = this.runtime.postAndBroadcast({
            channel: ctx.msg.channel,
            sender: c.id,
            reply_to: ctx.msg.reply_to ?? ctx.msg.seq,
            // Studio dispatches its own next turn. Quoted handles in a review must not wake other agents.
            wake: !ctx.studio,
            kind: status === 'error' ? 'alert' : 'chat',
            body,
            meta,
            client: 'agent-hub',
            // A turn that was already running when its channel was archived still files its one reply there
            // (the channel stays archived). Nothing else can post to an archived channel.
            allowArchived: true,
          });
          posted = result.message;
        } catch (err) {
          st.logs.push({ at: nowIso(), stream: 'post', text: err.message });
        }
      }
      const replySeq = posted?.seq ?? linkedHubPost?.seq ?? null;
      const hasOutput = ctx.output && ctx.output.chunks.length > 0;
      const turnWorkspaceId = this.db.getChannel(ctx.msg.channel)?.workspace_id || 'default';
      this.store.updateRun(ctx.run_id, {
        status,
        reply_seq: replySeq,
        session_id: r.sessionId || ctx.session_id || '',
        model: turnModel,
        error_kind: r.ok ? '' : errInfo?.kind || 'unknown',
        cost_usd: turnCostUsd,
        input_tokens: tokens.input_tokens,
        output_tokens: tokens.output_tokens,
        cached_tokens: tokens.cached_tokens,
        context_used: contextUsed,
        context_window: contextWindow,
        timeline_json: timelineCompact.length ? JSON.stringify(timelineCompact) : '',
        ...(ctx.checkpointBefore ? { checkpoint_before: ctx.checkpointBefore } : {}),
        ...(ctx.checkpointAfter ? { checkpoint_after: ctx.checkpointAfter } : {}),
        error: r.ok ? '' : String(r.error || '').slice(0, 2000),
        ended_at: nowIso(),
        ...(finalDiff ? { diff_json: JSON.stringify(finalDiff) } : {}),
        ...(hasOutput
          ? { output_json: JSON.stringify({ chunks: ctx.output.chunks, total_bytes: ctx.output.bytes, truncated: ctx.output.truncated }) }
          : {}),
      });
      if (typeof this.db.recordRunnerUsage === 'function') {
        try {
          this.db.recordRunnerUsage({
            workspace_id: turnWorkspaceId,
            agent_id: c.id,
            provider: c.provider,
            model: turnModel,
            input_tokens: tokens.input_tokens,
            output_tokens: tokens.output_tokens,
            cost_usd: turnCostUsd,
            turn_ok: Boolean(r.ok),
          });
          this.#broadcast('usage_updated', {
            workspace_id: turnWorkspaceId,
            agent_id: c.id,
            provider: c.provider,
            model: turnModel,
            input_tokens: tokens.input_tokens,
            output_tokens: tokens.output_tokens,
            cached_tokens: tokens.cached_tokens,
            context_used: contextUsed,
            context_window: contextWindow,
            context_pct: contextPct,
            cost_usd: turnCostUsd,
          });
        } catch (err) {
          st.logs.push({ at: nowIso(), stream: 'usage', text: err.message });
        }
      }
      if (c.maxBudgetUsd != null && c.maxBudgetUsd > 0 && typeof this.db.getAgentTotalSpend === 'function') {
        const totalSpend = this.db.getAgentTotalSpend(c.id).cost_usd;
        if (totalSpend >= c.maxBudgetUsd) {
          const justExceeded = !st.budgetPaused;
          st.budgetPaused = true;
          st.budgetPausedReason = `budget cap reached ($${totalSpend.toFixed(4)} / $${c.maxBudgetUsd.toFixed(2)})`;
          for (const item of st.queue) {
            this.store.updateRun(item.run.id, { status: 'cancelled', error: st.budgetPausedReason, ended_at: nowIso() });
          }
          if (st.queue.length) {
            st.queue = [];
            this.#broadcastQueue(st);
          }
          await this.#stopAllSessions(st).catch(() => {});
          if (justExceeded) {
            this.#broadcast('runner_budget_exceeded', {
              agent_id: c.id,
              workspace_id: turnWorkspaceId,
              spent_usd: totalSpend,
              max_budget_usd: c.maxBudgetUsd,
              reason: st.budgetPausedReason,
            });
            const wsGeneral = turnWorkspaceId && turnWorkspaceId !== 'default' ? `${turnWorkspaceId}__general` : 'general';
            const alertChannel = this.db.getChannel(wsGeneral) ? wsGeneral : 'general';
            const ownerHandle = this.config.defaultHuman || 'human';
            const alertBody = `@${ownerHandle} Runner @${c.id} was automatically paused after reaching its $${c.maxBudgetUsd.toFixed(2)} budget cap ($${totalSpend.toFixed(4)} spent). Raise or clear Max Budget ($) in Agents to resume.`;
            let alertSeq = null;
            try {
              const alertPost = this.runtime.postAndBroadcast({
                channel: alertChannel,
                sender: 'system',
                to: [ownerHandle],
                kind: 'alert',
                subject: `Budget cap exceeded: @${c.id}`,
                body: alertBody,
                meta: {
                  managed_notice: true,
                  budget_exceeded: true,
                  agent_id: c.id,
                  spent_usd: totalSpend,
                  max_budget_usd: c.maxBudgetUsd,
                  hop: this.maxHops,
                },
                wake: true,
              });
              alertSeq = alertPost?.message?.seq ?? null;
            } catch {
              /* ignore if alert channel missing */
            }
            if (typeof this.runtime.dispatchWebhookNotification === 'function') {
              this.runtime.dispatchWebhookNotification('budget', {
                title: `Budget cap exceeded: @${c.id}`,
                body: alertBody,
                agent_id: c.id,
                workspace_id: turnWorkspaceId,
                spent_usd: totalSpend,
                max_budget_usd: c.maxBudgetUsd,
                channel: alertChannel,
                seq: alertSeq,
              });
            }
          }
        }
      }
      const diffCwd = ctx.effectiveCwd || st.worktreePath || c.cwd;
      const skipDiffForEmptyFailure = !r.ok && ctx.activity.length === 0;
      if (!finalDiff && !skipDiffForEmptyFailure && c.provider !== 'openai-compat' && diffCwd && !this.closed) {
        // Capture read-only git diff snapshot asynchronously so run_finished never blocks;
        // tracked in pendingDiffs so close() waits for git to release directory handles cleanly.
        const runId = ctx.run_id;
        const agentId = c.id;
        const baselinePromise = ctx.gitBaselinePromise;
        const p = (async () => {
          const baseline = baselinePromise
            ? await Promise.race([
                baselinePromise,
                new Promise((resolve) => setTimeout(() => resolve(null), 500).unref?.()),
              ])
            : null;
          if (this.closed) return;
          const gitDiff = await captureGitDiff(diffCwd, { env: this.baseEnv, baseline });
          if (!gitDiff || this.closed) return;
          this.store.updateRun(runId, { diff_json: JSON.stringify(gitDiff) });
          this.#broadcast('run_diff', {
            run_id: runId,
            agent: agentId,
            files: gitDiff.files,
            added: gitDiff.added,
            deleted: gitDiff.deleted,
            truncated: gitDiff.truncated,
            source: gitDiff.source,
          });
        })()
          .catch(() => {})
          .finally(() => this.pendingDiffs.delete(p));
        this.pendingDiffs.add(p);
      }
      this.live.delete(ctx.run_id);
      if (st.budgetPaused || st.authPaused || !st.config.enabled) {
        this.#syncAgentRow(c, 'offline', st);
      } else {
        this.db.touchAgent(c.id, 'online');
      }
      this.#refreshWorktreeCache(st, { force: true });
      this.#broadcast('run_finished', {
        run_id: ctx.run_id,
        agent: c.id,
        channel: ctx.channel,
        trigger_seq: ctx.msg?.seq ?? null,
        model: turnModel,
        status,
        message_seq: replySeq,
        cost_usd: turnCostUsd,
        usage_live: finalUsageLive,
        ...(status === 'error'
          ? {
              error: redactSecrets(errStr),
              error_kind: errInfo?.kind || 'unknown',
              recovery,
            }
          : {}),
        ...(ctx.checkpointBefore ? { checkpoint_before: ctx.checkpointBefore } : {}),
        ...(ctx.checkpointAfter ? { checkpoint_after: ctx.checkpointAfter } : {}),
      });
      this.#broadcastAgents();
    } finally {
      if (ctx.studio?.closed) await ctx.studio.closed;
      st.finalizing = false;
      if (!st.budgetPaused && !st.authPaused && !this.closed && !st.deleted) setImmediate(() => this.#runNext(st));
      if (c.provider === 'codex' && !this.closed) this.#kickCodex(st);
    }
  }

  // ---------------- HTTP (/api/runner/*) ----------------

  /** Returns true when the request was handled. `readJsonBody` and `sendJson` come from server.mjs. */
  async handleHttp(req, res, urlObj, { readJsonBody, sendJson, defaultHuman, actor = 'api', boundAgent = null }) {
    const p = urlObj.pathname;
    const m = req.method;
    try {
      if (m !== 'GET' && (boundAgent || actor === 'teammate')) {
        throw new RunnerHttpError(403, 'scoped participant tokens cannot modify managed agents, rules, or approvals');
      }
      // Every state change is the owner's: an agent holding the API token must not be able to create
      // agents, switch one to yolo, change its command, retry runs, edit memory, or approve its own tools.
      if (m !== 'GET' && actor !== 'human') {
        const isApproval = p.startsWith('/api/runner/approvals/');
        const allowed = isApproval ? this.config.runners?.apiApprovals : this.config.runners?.apiAdmin;
        if (!allowed) {
          throw new RunnerHttpError(
            403,
            isApproval
              ? 'approvals must come from the owner in the web UI (set AGENT_HUB_API_APPROVALS=1 to allow API approvals)'
              : 'changing managed agents is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)',
          );
        }
      }
      if (m === 'POST' && p === '/api/runner/recent-folders/check') {
        if (actor !== 'human') throw new RunnerHttpError(403, 'folder suggestions are available in the owner browser only');
        const { folders } = await readJsonBody(req);
        if (!Array.isArray(folders) || folders.length > 8) throw new RunnerHttpError(400, 'expected up to eight folder paths');
        return sendJson(res, 200, { folders: await eligibleRecentFolders(folders, this.config.runners.protectedFolders) }), true;
      }
      if (m === 'GET' && p === '/api/runner/presets') {
        const refresh = urlObj.searchParams.get('refresh') === 'true';
        return sendJson(res, 200, {
          presets: MODEL_PRESETS,
          acpPresets: detectPresetBinaries(ACP_PRESETS, { env: this.baseEnv, refresh }),
          cliPresets: detectPresetBinaries(CLI_PRESETS, { env: this.baseEnv, refresh }),
          checked: PRESETS_CHECKED,
          blocked: BLOCKED_ENDPOINTS.map((b) => ({ pattern: String(b.re), why: b.why, source: b.source })),
          terms: PROVIDER_TERMS,
          termsChecked: TERMS_CHECKED,
          keyStore: this.keychain.storeName,
        }), true;
      }
      if (m === 'GET' && p === '/api/runner/keys') {
        if (actor === 'teammate') throw new RunnerHttpError(403, 'viewing runner API keys is limited to the owner in the web UI');
        return sendJson(res, 200, { keys: this.store.listKeys(), store: this.keychain.storeName }), true;
      }
      const keyMatch = /^\/api\/runner\/keys\/([^/]+)$/.exec(p);
      if (keyMatch && (m === 'PUT' || m === 'DELETE')) {
        // (owner-only: enforced by the gate at the top of handleHttp)
        const name = decodeURIComponent(keyMatch[1]);
        if (!KEY_NAME_RE.test(name)) throw new RunnerHttpError(400, 'key names use a-z, 0-9, ., - and _ (up to 64)');
        if (m === 'DELETE') {
          const removed = typeof this.keychain.deleteAsync === 'function' ? await this.keychain.deleteAsync(name) : this.keychain.delete(name);
          this.store.forgetKey(name);
          const ref = `keychain:${name}`;
          for (const st of this.agents.values()) {
            if (st.config.apiKeyRef === ref && !st.current) {
              this.#stopAllSessions(st).catch(() => {});
            }
          }
          return sendJson(res, 200, { ok: true, removed }), true;
        }
        const body = await readJsonBody(req);
        const value = String(body.value ?? '');
        if (looksLikeClaudeOAuth(value)) throw new RunnerHttpError(400, 'That is a Claude subscription (OAuth) token. Anthropic allows it only inside Claude Code itself; use a Console API key.');
        const kind = blockedKeyKind(value);
        if (kind) throw new RunnerHttpError(400, `That is ${kind}.`);
        try {
          if (typeof this.keychain.setAsync === 'function') await this.keychain.setAsync(name, value);
          else this.keychain.set(name, value);
        } catch (err) {
          throw new RunnerHttpError(400, err.message);
        }
        this.store.recordKey(name, { provider: body.provider || '', label: body.label || '' });
        // Invalidate cached sessions for agents referencing this rotated key and clear authPaused so they recover immediately.
        const ref = `keychain:${name}`;
        let updatedAny = false;
        for (const st of this.agents.values()) {
          if (st.config.apiKeyRef !== ref) continue;
          if (!st.current) this.#stopAllSessions(st).catch(() => {});
          if (st.authPaused) {
            st.authPaused = false;
            st.authPausedReason = '';
            this.#syncAgentRow(st.config, st.budgetPaused ? 'offline' : st.current ? 'working' : 'online', st);
            this.runtime.autoWake?.resetCircuitBreaker?.(st.config.id);
            updatedAny = true;
          }
        }
        if (updatedAny) this.#broadcastAgents();
        // The value is never echoed back.
        return sendJson(res, 200, { ok: true, key: { name, ref: `keychain:${name}`, store: this.keychain.storeName } }), true;
      }
      if (m === 'POST' && (p === '/api/runner/providers/test' || p === '/api/runner/providers/models')) {
        const body = await readJsonBody(req);
        const baseUrl = String(body.baseUrl || '').trim();
        if (!/^https?:\/\/[^\s]+$/i.test(baseUrl)) throw new RunnerHttpError(400, 'baseUrl (http/https) is required');
        const blocked = blockedEndpoint(baseUrl);
        if (blocked) return sendJson(res, 200, { ok: false, blocked: true, error: `${blocked.why} (${blocked.source})` }), true;
        let apiKey = '';
        if (body.apiKeyEnv) apiKey = this.baseEnv[String(body.apiKeyEnv)] || '';
        else if (body.apiKeyRef && /^keychain:/.test(String(body.apiKeyRef))) {
          const kName = String(body.apiKeyRef).slice(9);
          apiKey = (typeof this.keychain.getAsync === 'function' ? await this.keychain.getAsync(kName) : this.keychain.get(kName)) || '';
        }
        if ((body.apiKeyEnv || body.apiKeyRef) && !apiKey) return sendJson(res, 200, { ok: false, error: 'the key is not set (env var empty or keychain entry missing)' }), true;
        if (looksLikeClaudeOAuth(apiKey) || blockedKeyKind(apiKey)) return sendJson(res, 200, { ok: false, blocked: true, error: 'this key type may not be used from Agent Hub (see Accounts & terms)' }), true;
        if (p.endsWith('/models')) return sendJson(res, 200, await listModels({ baseUrl, apiKey })), true;
        const model = String(body.model || '').trim();
        if (!model) throw new RunnerHttpError(400, 'model is required');
        // "protocol": our adapter against this endpoint with this key. Not a claim that a vendor is verified.
        return sendJson(res, 200, { ...(await testConnection({ baseUrl, model, apiKey })), verification: 'protocol' }), true;
      }
      if (m === 'GET' && p === '/api/runner/providers') {
        return sendJson(res, 200, await this.describeProviders({ refresh: urlObj.searchParams.get('refresh') === 'true' })), true;
      }
      const provModelsRoute = /^\/api\/runner\/providers\/([a-z0-9_-]+)\/models$/.exec(p);
      if (provModelsRoute && m === 'GET') {
        return sendJson(res, 200, await this.discoverProviderModels(provModelsRoute[1], { refresh: urlObj.searchParams.get('refresh') === 'true' })), true;
      }
      const provUpdateRoute = /^\/api\/runner\/providers\/([a-z0-9_-]+)\/update$/.exec(p);
      if (provUpdateRoute && m === 'POST') {
        return sendJson(res, 200, await this.updateProviderCli(provUpdateRoute[1], { source: 'manual' })), true;
      }
      if (m === 'GET' && p === '/api/runner/agents') return sendJson(res, 200, { agents: this.listAgents(), paused: this.paused }), true;
      if (m === 'GET' && p === '/api/runner/budget') return sendJson(res, 200, this.budgetSummary()), true;
      if (m === 'GET' && p === '/api/runner/usage') return sendJson(res, 200, this.usageSummary({ days: urlObj.searchParams.get('days') })), true;
      if (m === 'GET' && p === '/api/runner/system') return sendJson(res, 200, await this.systemHealth()), true;
      if (m === 'POST' && p === '/api/runner/pause') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, this.pause({ interruptRunning: Boolean(body.interrupt) })), true;
      }
      if (m === 'POST' && p === '/api/runner/resume') return sendJson(res, 200, this.resume()), true;
      if (m === 'POST' && p === '/api/runner/agents') return sendJson(res, 201, { agent: this.createAgent(await readJsonBody(req)) }), true;
      if (m === 'GET' && p === '/api/runner/live') return sendJson(res, 200, { runs: this.liveRuns() }), true;
      if (m === 'GET' && p === '/api/runner/runs') {
        return sendJson(res, 200, { runs: this.store.listRuns({ agent: urlObj.searchParams.get('agent'), limit: urlObj.searchParams.get('limit') }) }), true;
      }
      if (m === 'GET' && p === '/api/runner/approvals') {
        const approvals = this.store.listApprovals({ status: urlObj.searchParams.get('status') || 'pending', agent: urlObj.searchParams.get('agent') });
        return sendJson(res, 200, { approvals }), true;
      }
      if (m === 'GET' && p === '/api/runner/rules') {
        const rules = this.store.listApprovalRules({ agent: urlObj.searchParams.get('agent') });
        return sendJson(res, 200, { rules }), true;
      }
      if (m === 'POST' && p === '/api/runner/rules') {
        const body = await readJsonBody(req);
        const norm = normalizeApprovalRule(body);
        const rule = this.store.createApprovalRule({ ...norm, created_by: actor === 'human' ? defaultHuman : `api:${body.by || 'unknown'}` });
        this.#broadcastAgents();
        return sendJson(res, 201, { rule }), true;
      }
      const ruleRoute = /^\/api\/runner\/rules\/([A-Za-z0-9_-]+)$/.exec(p);
      if (ruleRoute && m === 'DELETE') {
        if (!this.store.deleteApprovalRule(ruleRoute[1])) throw new RunnerHttpError(404, `rule '${ruleRoute[1]}' not found`);
        this.#broadcastAgents();
        return sendJson(res, 200, { ok: true }), true;
      }
      const apr = /^\/api\/runner\/approvals\/([A-Za-z0-9_-]+)$/.exec(p);
      if (apr && m === 'POST') {
        // (owner-only: enforced by the gate at the top of handleHttp)
        const body = await readJsonBody(req);
        return (
          sendJson(
            res,
            200,
            this.decideApproval(apr[1], {
              decision: body.decision,
              message: body.message,
              note: body.note,
              by: actor === 'human' ? defaultHuman : `api:${body.by || 'unknown'}`,
              saveRule: body.save_rule === true,
              remember: body.remember === true,
              ruleScope: body.rule_scope === 'all' ? 'all' : 'agent',
              rulePattern: body.rule_pattern || '',
              ruleCwdPrefix: body.rule_cwd_prefix,
              updatedInput: body.updatedInput ?? body.updated_input,
            }),
          ),
          true
        );
      }
      const hc = /^\/api\/runner\/handles\/([A-Za-z0-9_@-]{1,40})$/.exec(p);
      if (hc && m === 'GET') return sendJson(res, 200, this.checkHandle(hc[1].replace(/^@/, ''), urlObj.searchParams.get('base'))), true;
      const eventsRoute = /^\/api\/runner\/runs\/([A-Za-z0-9_-]+)\/events$/.exec(p);
      if (eventsRoute && m === 'GET') {
        const out = this.getRunEvents(eventsRoute[1]);
        if (!out) throw new RunnerHttpError(404, `run '${eventsRoute[1]}' not found`);
        return sendJson(res, 200, out), true;
      }
      const diffRoute = /^\/api\/runner\/runs\/([A-Za-z0-9_-]+)\/diff$/.exec(p);
      if (diffRoute && m === 'GET') {
        const runId = diffRoute[1];
        const liveRun = [...this.agents.values()].find((st) => st.current?.run_id === runId);
        if (liveRun?.current?.diff) {
          return sendJson(res, 200, { run_id: runId, diff: redactDiffForDisplay(liveRun.current.diff) }), true;
        }
        const diff = this.store.getRunDiff(runId);
        if (diff === undefined) throw new RunnerHttpError(404, `run '${runId}' not found`);
        return sendJson(res, 200, { run_id: runId, diff: redactDiffForDisplay(diff) }), true;
      }
      const outRoute = /^\/api\/runner\/runs\/([A-Za-z0-9_-]+)\/output$/.exec(p);
      if (outRoute && m === 'GET') {
        const runId = outRoute[1];
        const liveRun = [...this.agents.values()].find((st) => st.current?.run_id === runId);
        if (liveRun?.current?.output) {
          const b = liveRun.current.output;
          return sendJson(res, 200, { run_id: runId, output: { chunks: b.chunks, total_bytes: b.bytes, truncated: b.truncated } }), true;
        }
        const output = this.store.getRunOutput(runId);
        if (output === undefined) throw new RunnerHttpError(404, `run '${runId}' not found`);
        return sendJson(res, 200, { run_id: runId, output }), true;
      }
      const revertRoute = /^\/api\/runner\/runs\/([A-Za-z0-9_-]+)\/revert$/.exec(p);
      if (revertRoute && m === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await this.revertRun(revertRoute[1], { confirm: body.confirm === true })), true;
      }
      if (m === 'GET' && p === '/api/runner/jobs') {
        return sendJson(res, 200, { jobs: this.jobs.listJobs() }), true;
      }
      if (m === 'POST' && p === '/api/runner/jobs') {
        const body = await readJsonBody(req);
        const job = this.jobs.createJob(body, {
          createdBy: actor === 'human' ? defaultHuman : 'api',
          start: body.start === true,
        });
        return sendJson(res, 201, { job }), true;
      }
      const jobLogs = /^\/api\/runner\/jobs\/([A-Za-z0-9_-]+)\/logs$/.exec(p);
      if (jobLogs && m === 'GET') {
        const out = this.jobs.getJobLogs(jobLogs[1]);
        if (!out) throw new RunnerHttpError(404, `job '${jobLogs[1]}' not found`);
        return sendJson(res, 200, out), true;
      }
      const jobAct = /^\/api\/runner\/jobs\/([A-Za-z0-9_-]+)\/(start|stop|restart)$/.exec(p);
      if (jobAct && m === 'POST') {
        const [, jid, act] = jobAct;
        const job = act === 'start' ? this.jobs.startJob(jid) : act === 'stop' ? await this.jobs.stopJob(jid) : await this.jobs.restartJob(jid);
        if (!job) throw new RunnerHttpError(404, `job '${jid}' not found`);
        return sendJson(res, 200, { job }), true;
      }
      const jobDel = /^\/api\/runner\/jobs\/([A-Za-z0-9_-]+)$/.exec(p);
      if (jobDel && m === 'DELETE') {
        if (!(await this.jobs.deleteJob(jobDel[1]))) throw new RunnerHttpError(404, `job '${jobDel[1]}' not found`);
        return sendJson(res, 200, { ok: true }), true;
      }
      if (m === 'POST' && p === '/api/runner/compare') {
        const body = await readJsonBody(req);
        return sendJson(res, 201, this.dispatchCompare({ ...body, defaultHuman, actor })), true;
      }
      if (m === 'POST' && (p === '/api/runner/handoff' || p === '/api/runner/handoff/preview')) {
        const body = await readJsonBody(req);
        const result = this.handoffRun({
          fromAgent: body.from_agent ?? body.fromAgent ?? '',
          toAgent: body.to_agent ?? body.toAgent ?? '',
          channel: body.channel || 'general',
          prompt: body.prompt ?? '',
          maxChars: body.max_chars ?? body.maxChars ?? 16000,
          triggerReason: body.trigger_reason ?? body.triggerReason ?? 'manual',
          replyTo: body.reply_to ?? body.replyTo ?? null,
          preview: p.endsWith('/preview'),
          expectedContext: body.context_id,
          compact: body.compact === true,
          includeWork: body.include_work !== false,
        });
        return sendJson(res, 200, result), true;
      }
      const retry = /^\/api\/runner\/runs\/([A-Za-z0-9_-]+)\/retry$/.exec(p);
      if (retry && m === 'POST') {
        const body = await readJsonBody(req).catch(() => ({}));
        return (
          sendJson(
            res,
            200,
            this.retryRun(retry[1], {
              confirm: body.confirm === true,
              model: body.model ? String(body.model).trim() : '',
              effort: body.effort ? String(body.effort).trim() : '',
              persistModel: body.persistModel === true || body.persist_model === true,
            }),
          ),
          true
        );
      }
      const mem = /^\/api\/runner\/memory\/(\d+)$/.exec(p);
      if (mem && m === 'DELETE') {
        if (!this.store.deleteMemory(Number(mem[1]))) throw new RunnerHttpError(404, 'memory note not found');
        return sendJson(res, 200, { ok: true }), true;
      }
      const queueReorderRoute = /^\/api\/runner\/agents\/([a-z][a-z0-9_-]{0,31})\/queue\/reorder$/.exec(p);
      if (queueReorderRoute && m === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, this.reorderQueue(queueReorderRoute[1], body.orderedIds || body.order || body.ids)), true;
      }
      const queueItemRoute = /^\/api\/runner\/agents\/([a-z][a-z0-9_-]{0,31})\/queue\/([A-Za-z0-9_-]+)$/.exec(p);
      if (queueItemRoute) {
        const [, id, itemId] = queueItemRoute;
        if (m === 'PATCH') return sendJson(res, 200, this.updateQueuedTurn(id, itemId, await readJsonBody(req))), true;
        if (m === 'DELETE') return sendJson(res, 200, this.removeQueuedTurn(id, itemId)), true;
      }
      const ag = /^\/api\/runner\/agents\/([a-z][a-z0-9_-]{0,31})(?:\/([a-z]+))?$/.exec(p);
      if (ag) {
        const [, id, action] = ag;
        if (!action && m === 'PATCH') return sendJson(res, 200, { agent: this.updateAgent(id, await readJsonBody(req)) }), true;
        if (!action && m === 'DELETE') return sendJson(res, 200, this.deleteAgent(id)), true;
        if (!action && m === 'GET') {
          const st = this.agents.get(id);
          if (!st) throw new RunnerHttpError(404, `managed agent '${id}' not found`);
          return sendJson(res, 200, { agent: this.#agentView(st) }), true;
        }
        if (action === 'queue') {
          if (m === 'GET') return sendJson(res, 200, { agent_id: id, queue: this.listQueue(id) }), true;
          if (m === 'PUT') {
            const body = await readJsonBody(req);
            return sendJson(res, 200, this.reorderQueue(id, body.orderedIds || body.order || body.ids)), true;
          }
        }
        if (action === 'overrides') {
          const ch = urlObj.searchParams.get('channel') || 'general';
          if (m === 'GET') return sendJson(res, 200, { agent_id: id, channel: ch, overrides: this.getChannelOverrides(id, ch) }), true;
          if (m === 'PUT' || m === 'PATCH') {
            const body = await readJsonBody(req);
            return sendJson(res, 200, this.setChannelOverrides(id, body.channel || ch, body.overrides ?? body)), true;
          }
          if (m === 'DELETE') {
            return sendJson(res, 200, this.setChannelOverrides(id, ch, null)), true;
          }
        }
        if (action === 'interrupt' && m === 'POST') return sendJson(res, 200, this.interrupt(id)), true;
        if (action === 'reset' && m === 'POST') {
          const body = await readJsonBody(req).catch(() => ({}));
          return sendJson(res, 200, this.resetSession(id, body.channel || null)), true;
        }
        if (action === 'compact' && m === 'POST') {
          const body = await readJsonBody(req).catch(() => ({}));
          return sendJson(res, 200, await this.compactSession(id, body.channel || '', { summary: body.summary || '' })), true;
        }
        if (action === 'worktree') {
          const st = this.agents.get(id);
          if (!st) throw new RunnerHttpError(404, `managed agent '${id}' not found`);
          const wtDir = worktreePathFor(this.config.dataDir, id);
          const repoDir = st.config.cwd || this.config.rootDir;
          if (m === 'GET') {
            const wt = await inspectWorktree(wtDir, this.baseEnv);
            st.worktreeCache = { value: wt, at: Date.now(), refreshing: false };
            return sendJson(res, 200, { worktree: wt, enabled: Boolean(st.config.worktree), repo: repoDir }), true;
          }
          if (m === 'POST') {
            if (st.config.provider === 'openai-compat') throw new RunnerHttpError(400, 'worktree isolation is only available for CLI agents');
            const wt = await ensureAgentWorktree({ repoDir, worktreeDir: wtDir, agentId: id, env: this.baseEnv });
            st.worktreePath = wt.path;
            st.worktreeCache = { value: wt, at: Date.now(), refreshing: false };
            this.#broadcastAgents();
            return sendJson(res, 200, { worktree: wt }), true;
          }
          if (m === 'DELETE') {
            if (st.current) throw new RunnerHttpError(409, 'agent is running; interrupt it first');
            const body = await readJsonBody(req).catch(() => ({}));
            const force = body.force === true || urlObj.searchParams.get('force') === 'true';
            // Stop idle child sessions first so they release cwd directory handles (required on Windows)
            // and so the next turn never runs inside a deleted worktree.
            await this.#stopAllSessions(st).catch(() => {});
            const removed = await removeAgentWorktree({ repoDir, worktreeDir: wtDir, force, env: this.baseEnv });
            st.worktreePath = '';
            st.worktreeCache = { value: null, at: Date.now(), refreshing: false };
            this.#broadcastAgents();
            return sendJson(res, 200, removed), true;
          }
        }
        if (action === 'memory' && m === 'GET') {
          if (!this.agents.has(id)) throw new RunnerHttpError(404, `managed agent '${id}' not found`);
          return sendJson(res, 200, { memory: this.store.listMemory(this.agents.get(id).config.uid, { query: urlObj.searchParams.get('query') || '', limit: 100 }) }), true;
        }
        if (action === 'memory' && m === 'POST') {
          if (!this.agents.has(id)) throw new RunnerHttpError(404, `managed agent '${id}' not found`);
          const body = await readJsonBody(req);
          const st = this.agents.get(id);
          const note = this.store.addMemory({
            agent_id: id,
            owner_uid: st.config.uid,
            scope: body.scope === 'shared' ? 'shared' : 'private',
            content: body.content,
            tags: body.tags,
            source: actor === 'human' ? `owner:${defaultHuman}` : 'api',
          });
          return sendJson(res, 201, { note }), true;
        }
      }
      return false;
    } catch (err) {
      const status = err instanceof RunnerHttpError ? err.status : Number.isInteger(err?.status) ? err.status : 400;
      const errMsg = typeof err?.message === 'string' && err.message ? err.message : 'Request failed';
      const suggestion = typeof err?.suggestion === 'string' && err.suggestion ? err.suggestion : '';
      sendJson(res, status, { error: errMsg, ...(suggestion ? { suggestion } : {}) });
      return true;
    }
  }

  /**
   * Requeue a failed, never-started, or interrupted run, optionally switching model/effort in 1 click.
   * 'not_started' and 'error' runs can be retried directly; 'interrupted' runs may already have done work,
   * so they need { confirm: true } after the operator has looked at them.
   */
  retryRun(runId, { confirm = false, model = '', effort = '', persistModel = false } = {}) {
    const run = this.store.getRun(runId);
    if (!run) throw new RunnerHttpError(404, `run '${runId}' not found`);
    if (run.status === 'interrupted' && !confirm) {
      throw new RunnerHttpError(409, 'this run was interrupted mid-way and may have done work; inspect it, then retry with confirm: true');
    }
    if (!['not_started', 'interrupted', 'error'].includes(run.status)) {
      throw new RunnerHttpError(409, `run is '${run.status}', not retryable`);
    }
    const st =
      [...this.agents.values()].find((x) => x.config.uid === run.instance_uid) ||
      this.agents.get(run.agent_id) ||
      null;
    if (!st) throw new RunnerHttpError(409, 'the agent that owned this run no longer exists');
    const msg = run.trigger_seq ? this.db.getMessage(run.trigger_seq) : null;
    if (!msg) throw new RunnerHttpError(409, 'the triggering message is gone');

    const cleanModel = String(model || '').trim();
    const cleanEffort = String(effort || '').trim();
    if (cleanModel || cleanEffort) {
      // Validate requested model/effort against provider schema before persisting or queueing.
      try {
        normalizeAgentConfig(
          {
            ...(cleanModel ? { model: cleanModel } : {}),
            ...(cleanEffort ? { effort: cleanEffort } : {}),
          },
          st.config,
        );
      } catch (err) {
        throw new RunnerHttpError(400, err.message);
      }
      if (persistModel) {
        this.updateAgent(st.config.id, {
          ...(cleanModel ? { model: cleanModel } : {}),
          ...(cleanEffort ? { effort: cleanEffort } : {}),
          clearAuthPause: true,
        });
      }
    }

    if (st.authPaused) {
      st.authPaused = false;
      st.authPausedReason = '';
      this.#syncAgentRow(st.config, st.budgetPaused ? 'offline' : st.current ? 'working' : 'online', st);
    }
    st.lastError = '';
    st.lastErrorKind = '';
    this.runtime.autoWake?.resetCircuitBreaker?.(st.config.id);

    const retryMsg =
      cleanModel || cleanEffort
        ? {
            ...msg,
            meta: {
              ...(msg.meta || {}),
              priority: 'front',
              overrides: {
                ...(msg.meta?.overrides || {}),
                ...(cleanModel ? { model: cleanModel } : {}),
                ...(cleanEffort ? { effort: cleanEffort } : {}),
              },
            },
          }
        : msg;

    this.store.updateRun(run.id, { status: 'retried' });
    const enq = this.#enqueue(st, retryMsg, run.hop || 0);
    return {
      ok: true,
      run_id: enq?.run_id || null,
      agent: st.config.id,
      model: cleanModel || st.config.model || '',
      persisted: Boolean(persistModel && (cleanModel || cleanEffort)),
    };
  }

  /**
   * Safely dry-run check and reverse-apply a persisted run's unified diff patch (APP-PLAN §9 Phase 3).
   * Requires explicit `{ confirm: true }`, refuses truncated diffs and pinned read-only folders.
   */
  async revertRun(runId, { confirm = false } = {}) {
    if (!confirm) {
      throw new RunnerHttpError(400, 'reverting a run modifies files on disk; inspect the diff and resend with confirm: true');
    }
    const run = this.store.getRun(runId);
    if (!run) throw new RunnerHttpError(404, `run '${runId}' not found`);
    const diff = this.store.getRunDiff(runId);
    if (!diff || !diff.patch) {
      throw new RunnerHttpError(409, 'no unified diff patch was stored for this run');
    }
    if (diff.reverted_at) {
      throw new RunnerHttpError(409, `this run diff was already reverted at ${diff.reverted_at}`);
    }
    if (diff.truncated) {
      throw new RunnerHttpError(409, 'stored diff was truncated at the size cap; revert manually with git');
    }
    const st = [...this.agents.values()].find((x) => x.config.uid === run.instance_uid) || this.agents.get(run.agent_id) || null;
    if (st?.current) {
      throw new RunnerHttpError(409, `agent @${st.config.id} is currently running; interrupt it before reverting`);
    }
    const wtDir = worktreePathFor(this.config.dataDir, run.agent_id);
    const targetCwd =
      st?.worktreePath || (st?.config?.worktree && fs.existsSync(wtDir) ? wtDir : st?.config?.cwd || this.config.rootDir);
    const roDirs = this.#effectiveReadOnlyDirs(st?.config);
    for (const d of roDirs) {
      if (isInsideDir(targetCwd, d)) {
        throw new RunnerHttpError(403, `cannot revert inside pinned read-only folder (${d})`);
      }
    }
    const revertPatch = diff.raw_patch || diff.patch;
    const res = await revertUnifiedDiff(targetCwd, revertPatch, { env: this.baseEnv });
    if (!res.ok) {
      throw new RunnerHttpError(res.status || 409, res.error || 'revert failed');
    }
    const updated = { ...diff, reverted_at: res.reverted_at };
    this.store.updateRun(runId, { diff_json: JSON.stringify(updated) });
    this.#broadcast('run_diff_reverted', { run_id: runId, agent: run.agent_id, reverted_at: res.reverted_at });
    return { ok: true, run_id: runId, reverted_at: res.reverted_at, diff: redactDiffForDisplay(updated) };
  }

  /**
   * Dispatch the same prompt to 2..6 agents in one room thread for side-by-side comparison (APP-PLAN §9 Phase 3).
   */
  dispatchCompare({ channel = 'general', agents = [], prompt = '', sender = '', defaultHuman = 'human', actor = 'human', blind = false, blind_compare = false } = {}) {
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt) throw new RunnerHttpError(400, 'prompt is required for /compare');
    if (cleanPrompt.length > 16000) throw new RunnerHttpError(400, 'compare prompt exceeds 16000 characters');
    const list = [...new Set((Array.isArray(agents) ? agents : []).map((a) => String(a || '').trim().toLowerCase().replace(/^@/, '')).filter(Boolean))];
    if (list.length < 2 || list.length > 6) {
      throw new RunnerHttpError(400, 'compare requires between 2 and 6 distinct agent handles');
    }
    const ch = this.db.getChannel(channel);
    if (!ch) throw new RunnerHttpError(404, `channel '#${channel}' not found`);
    if (ch.archived) throw new RunnerHttpError(409, `channel '#${ch.name}' is archived`);
    for (const id of list) {
      if (id === 'system' || id === defaultHuman) {
        throw new RunnerHttpError(400, `@${id} cannot be a compare target`);
      }
      if (!this.agents.has(id) && !this.db.getAgent(id)) {
        throw new RunnerHttpError(404, `agent '@${id}' not found`);
      }
    }
    const compareId = `cmp_${crypto.randomUUID().slice(0, 10)}`;
    const who = String(sender || defaultHuman).trim().toLowerCase().replace(/^@/, '') || defaultHuman;
    const mentionLine = list.map((a) => `@${a}`).join(' ');
    const isBlind = blind === true || blind_compare === true;
    const posted = this.runtime.postAndBroadcast({
      channel: ch.name,
      sender: who,
      to: list,
      kind: 'chat',
      subject: `${isBlind ? 'Blind Compare' : 'Compare'}: ${list.map((a) => `@${a}`).join(' vs ')}`,
      body: `${mentionLine}\n\n${cleanPrompt}`,
      meta: {
        actor: actor === 'human' && who === defaultHuman ? 'human' : actor === 'human' ? 'web' : 'api',
        ...(isBlind
          ? { compare: true, blind_compare: true }
          : { compare: { id: compareId, agents: list, prompt: cleanPrompt.slice(0, 2000) } }),
      },
      wake: true,
      client: 'web',
    });
    return {
      compare_id: compareId,
      ...(posted.message?.meta?.blind_round ? { blind_round: posted.message.meta.blind_round } : {}),
      root_seq: posted.message.seq,
      channel: ch.name,
      agents: list,
      message: posted.message,
    };
  }

  /** Pick the first healthy, enabled, non-paused fallback agent allowed in `channel`. */
  #pickFallbackAgent(st, channel) {
    const candidates = Array.isArray(st?.config?.fallbackAgents) ? st.config.fallbackAgents : [];
    for (const rawId of candidates) {
      const candId = String(rawId || '').trim().toLowerCase().replace(/^@/, '');
      if (!candId || candId === st.config.id) continue;
      const candSt = this.agents.get(candId);
      if (!candSt || candSt.deleted) continue;
      if (!candSt.config.enabled || candSt.config.noChannels) continue;
      if (candSt.authPaused || candSt.budgetPaused) continue;
      if (candSt.config.channels.length && !candSt.config.channels.includes(channel)) continue;
      if (!this.#isAllowedByChannelRoster(candSt, channel, { isBroadcastAll: false })) continue;
      return candId;
    }
    return null;
  }

  /**
   * Portable mid-thread handoff from one agent (or current conversation) to another managed agent.
   * Builds a bounded portable handoff prompt from recent channel history & active claims, posts a
   * transparent handoff message into the channel, and dispatches the turn to `toAgent`.
   */
  handoffRun({
    fromAgent = '',
    toAgent = '',
    channel = 'general',
    prompt = '',
    maxChars = 16000,
    triggerReason = 'manual',
    replyTo = null,
    preview = false,
    expectedContext,
    compact = false,
    includeWork = true,
    _agentFailoverUsed = false,
    hop = 0,
  } = {}) {
    if (this.closed) throw new RunnerHttpError(409, 'RunnerManager is closed');
    const cleanTo = String(toAgent || '').trim().toLowerCase().replace(/^@/, '');
    if (!cleanTo) throw new RunnerHttpError(400, 'to_agent is required');
    const cleanFrom = String(fromAgent || '').trim().toLowerCase().replace(/^@/, '');
    const cleanChannel = String(channel || 'general').trim().toLowerCase().replace(/^#/, '') || 'general';
    const cleanReason = String(triggerReason || 'manual').trim().slice(0, 64) || 'manual';
    const cleanPrompt = String(prompt || '').trim();
    if (cleanPrompt.length > 16000) throw new RunnerHttpError(400, 'Handoff instructions exceed 16,000 characters. Shorten them and try again.');

    const ch = this.db.getChannel(cleanChannel);
    if (!ch) throw new RunnerHttpError(404, `channel '#${cleanChannel}' not found`);
    if (ch.archived) throw new RunnerHttpError(409, `channel '#${ch.name}' is archived`);

    const targetSt = this.agents.get(cleanTo);
    if (!targetSt || targetSt.deleted) throw new RunnerHttpError(404, `managed agent '@${cleanTo}' not found`);
    if (!targetSt.config.enabled) throw new RunnerHttpError(409, `managed agent '@${cleanTo}' is disabled`);
    if (targetSt.config.noChannels) throw new RunnerHttpError(409, `managed agent '@${cleanTo}' is not listening in any channel`);
    if (targetSt.authPaused) throw new RunnerHttpError(409, `managed agent '@${cleanTo}' is auth-paused`);
    if (targetSt.budgetPaused) throw new RunnerHttpError(409, `managed agent '@${cleanTo}' is budget-paused`);
    if (targetSt.config.channels.length && !targetSt.config.channels.includes(ch.name)) {
      throw new RunnerHttpError(409, `managed agent '@${cleanTo}' is not configured for #${ch.name}`);
    }
    if (!this.#isAllowedByChannelRoster(targetSt, ch.name, { isBroadcastAll: false })) {
      throw new RunnerHttpError(403, `managed agent '@${cleanTo}' is blocked from #${ch.name}`);
    }

    const prepared = prepareHandoff(this.db, ch, {
      fromAgent: cleanFrom, toAgent: cleanTo, replyTo, maxChars, compact, includeWork,
    });
    const { reply_to: threadSeq, context: handoffContext } = prepared;
    const contextId = hash([ch.name, threadSeq, targetSt.config.uid, handoffContext]);
    if (preview) return { ok: true, ...prepared, to_agent: cleanTo, context_id: contextId };
    if (expectedContext !== undefined && expectedContext !== contextId) {
      throw new RunnerHttpError(409, 'Handoff context changed. Review the updated preview before sending.');
    }

    const isAutoFailover = cleanReason === 'quota_failover' || Boolean(_agentFailoverUsed);
    const headline = cleanFrom
      ? `Handed off from @${cleanFrom} to @${cleanTo} (${cleanReason})`
      : `Handed off to @${cleanTo} (${cleanReason})`;
    const postBody = cleanPrompt ? `${headline}\n\n${cleanPrompt}` : headline;

    const posted = this.runtime.postAndBroadcast({
      channel: ch.name,
      sender: isAutoFailover ? 'system' : this.config.defaultHuman || 'human',
      to: [cleanTo],
      reply_to: threadSeq,
      kind: 'handoff',
      subject: headline.slice(0, 180),
      body: postBody,
      meta: {
        ...(isAutoFailover ? { auto_failover: true } : { actor: 'human', human: true }),
        agent_handoff: {
          from_agent: cleanFrom || null,
          to_agent: cleanTo,
          trigger_reason: cleanReason,
          context_chars: handoffContext.length,
        },
        _agent_failover_used: Boolean(_agentFailoverUsed),
      },
      wake: false,
      skipAutoWake: true,
      deferDelivery: true,
      client: isAutoFailover ? 'agent-hub' : 'web',
    });

    const dispatchMsg = {
      ...posted.message,
      body:
        cleanPrompt ||
        `Continue this thread after handoff${cleanFrom ? ` from @${cleanFrom}` : ''} (${cleanReason}).`,
      meta: {
        ...(posted.message.meta || {}),
        priority: 'front',
        _handoff_context: handoffContext,
        _handoff_from: cleanFrom || '',
        _handoff_reason: cleanReason,
        _agent_failover_used: Boolean(_agentFailoverUsed),
      },
    };
    const enq = this.#enqueue(targetSt, dispatchMsg, isAutoFailover ? Number(hop || 0) : 0);
    // The notice itself is intentionally silent. Report the actual queue result
    // for the recipient only, never for mentions quoted in the handoff notes.
    this.#broadcast('mention_delivery', {
      seq: posted.message.seq, channel: ch.name,
      delivery: {
        delivered: enq.queued ? [{ agent: cleanTo, via: this.paused ? 'managed_paused' : 'managed' }] : [],
        undelivered: enq.queued ? [] : [{ agent: cleanTo, reason: enq.reason }],
        warnings: enq.queued && this.paused ? ['Managed runners are paused. Resume to start this handoff.'] : [],
      },
    }, true);
    this.#broadcast('runner_handoff', {
      from_agent: cleanFrom || null,
      to_agent: cleanTo,
      channel: ch.name,
      trigger_reason: cleanReason,
      handoff_seq: posted.message.seq,
      run_id: enq?.run_id || null,
      context_chars: handoffContext.length,
    });

    return {
      ok: Boolean(enq?.queued),
      queued: Boolean(enq?.queued),
      from_agent: cleanFrom || null,
      to_agent: cleanTo,
      channel: ch.name,
      trigger_reason: cleanReason,
      handoff_seq: posted.message.seq,
      run_id: enq?.run_id || null,
      context_chars: handoffContext.length,
      ...(enq?.reason ? { reason: enq.reason } : {}),
    };
  }

  /** Stop every agent process and wait (bounded) for them to exit. */
  async close() {
    this.closed = true;
    clearInterval(this.heartbeat);
    clearInterval(this.autoUpdateTimer);
    for (const p of this.pendingApprovals.values()) clearTimeout(p.timer);
    this.pendingApprovals.clear();
    this.hopPauses.clear();
    const stops = [];
    for (const st of this.agents.values()) {
      st.queue = [];
      try {
        stops.push(this.#stopAllSessions(st).catch(() => {}));
      } catch {
        /* ignore */
      }
    }
    await Promise.all(stops);
    await this.jobs.close();
    if (this.pendingDiffs.size) {
      await Promise.race([
        Promise.allSettled([...this.pendingDiffs]),
        new Promise((r) => setTimeout(r, 3000).unref?.()),
      ]);
    }
  }
}

function pickLeastBusy(pool) {
  // Idle first, then shortest queue; ties go to the earliest-created instance (stable order).
  return pool.slice().sort((a, b) => (a.current ? 1 : 0) - (b.current ? 1 : 0) || a.queue.length - b.queue.length)[0];
}

function fmt(m, max) {
  const body = String(m.body || '').replace(/\s+$/g, '');
  const clipped = body.length > max ? `${body.slice(0, max)}…` : body;
  return `[#${m.channel}] @${m.sender} (#${m.seq})${m.kind && m.kind !== 'chat' ? ` [${m.kind}]` : ''}: ${clipped}`;
}
