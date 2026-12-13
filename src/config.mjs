import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPreset } from './presets.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');
export const PUBLIC_DIR = path.join(__dirname, 'public');
export const VERSION = '4.2.3';

export const SUPPORTED_SETUP_CLIENTS = [
  // Core (9)
  'claude',
  'codex',
  'antigravity',
  'gemini-cli',
  'cursor',
  'windsurf',
  'vscode',
  'opencode',
  'claude-desktop',
  // Chinese Ecosystem (7)
  'qwen',
  'kimi',
  'trae',
  'trae-cn',
  'qoder',
  'codebuddy',
  'comate',
  // Global CLIs & IDEs (19)
  'grok',
  'vibe',
  'lmstudio',
  'cline',
  'roo-code',
  'kilo-code',
  'zed',
  'kiro',
  'amazonq',
  'amp',
  'goose',
  'droid',
  'auggie',
  'copilot-cli',
  'continue',
  'junie',
  'warp',
  'openhands',
  'hermes',
];

function parseSemverParts(input) {
  const raw = String(input ?? '')
    .trim()
    .replace(/^v/i, '')
    .split('+')[0];
  if (!raw) return { core: [0, 0, 0], pre: [] };
  const dashIdx = raw.indexOf('-');
  const coreStr = dashIdx === -1 ? raw : raw.slice(0, dashIdx);
  const preStr = dashIdx === -1 ? '' : raw.slice(dashIdx + 1);
  const nums = coreStr.split('.').slice(0, 3).map((part) => {
    const n = Number.parseInt(part, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  });
  while (nums.length < 3) nums.push(0);
  const pre = preStr
    ? preStr
        .split('.')
        .filter(Boolean)
        .map((id) => (/^\d+$/.test(id) ? Number.parseInt(id, 10) : id))
    : [];
  return { core: nums, pre };
}

/**
 * Pure SemVer 2.0.0 comparator: returns -1 if a < b, 0 if a === b, 1 if a > b.
 * Accepts optional leading "v" prefix and prerelease/build tags.
 */
export function compareSemver(a, b) {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  for (let i = 0; i < 3; i++) {
    if (pa.core[i] !== pb.core[i]) return pa.core[i] > pb.core[i] ? 1 : -1;
  }
  const aHasPre = pa.pre.length > 0;
  const bHasPre = pb.pre.length > 0;
  if (!aHasPre && !bHasPre) return 0;
  if (!aHasPre && bHasPre) return 1;
  if (aHasPre && !bHasPre) return -1;

  const len = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < len; i++) {
    if (i >= pa.pre.length) return -1;
    if (i >= pb.pre.length) return 1;
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === y) continue;
    const xNum = typeof x === 'number';
    const yNum = typeof y === 'number';
    if (xNum && yNum) return x > y ? 1 : -1;
    if (xNum && !yNum) return -1;
    if (!xNum && yNum) return 1;
    return String(x) > String(y) ? 1 : -1;
  }
  return 0;
}

/**
 * Resolve default data directory when AGENT_HUB_DATA_DIR / options.dataDir is unset.
 * Preserves ./data inside git checkouts or when ./data already exists; defaults to
 * ~/.agent-hub for npx / global npm installs so data persists cleanly across runs.
 */
export function resolveDefaultDataDir(rootDir = ROOT_DIR) {
  const repoDataDir = path.join(rootDir, 'data');
  if (fs.existsSync(path.join(rootDir, '.git')) || fs.existsSync(repoDataDir)) {
    return repoDataDir;
  }
  return path.join(os.homedir(), '.agent-hub');
}

export const DEFAULT_ALIASES = {
  claude: 'claude',
  'claude-code': 'claude',
  codex: 'codex',
  openai: 'codex',
  gemini: 'gemini',
  antigravity: 'gemini',
  agy: 'gemini',
  cursor: 'cursor',
  windsurf: 'windsurf',
  grok: 'grok',
  xai: 'grok',
  opencode: 'opencode',
  hermes: 'hermes',
  'hermes-agent': 'hermes',
  aider: 'aider',
  human: 'human',
  user: 'human',
  me: 'human',
  system: 'system',
};

const AGENT_PALETTE = [
  '#e06c4b', // vermilion
  '#3b9eff', // cobalt
  '#2eb886', // emerald
  '#d49b35', // ochre
  '#9b7bff', // iris
  '#d95d89', // rose
  '#2aa8b8', // teal
  '#8cb84a', // olive
];

export function deterministicAgentColor(agentId) {
  const id = String(agentId || 'system').toLowerCase();
  if (id === 'system') return '#7d8590';
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = ((hash << 5) - hash + id.charCodeAt(i)) | 0;
  }
  return AGENT_PALETTE[Math.abs(hash) % AGENT_PALETTE.length];
}

function readJsonFileIfExists(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON in ${filePath}: ${err.message}`);
  }
}

/**
 * Parse and strictly validate opt-in allowed origins (e.g. Tailscale Serve HTTPS URLs).
 * Rejects wildcards, embedded credentials, non-http(s) schemes, and paths/queries.
 */
export function parseAllowedOrigins(raw) {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(/[,\s]+/)
      : [];
  const seen = new Set();
  for (const item of list) {
    const trimmed = String(item || '').trim();
    if (!trimmed || trimmed.includes('*')) continue;
    try {
      const u = new URL(trimmed);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
      if (u.username || u.password || u.search || u.hash) continue;
      if (u.pathname && u.pathname !== '/') continue;
      if (!u.hostname) continue;
      seen.add(u.origin);
    } catch {
      /* ignore malformed entry */
    }
  }
  return [...seen];
}

/**
 * Resolve runtime configuration cleanly with explicit layering:
 *   defaults -> preset -> hub.config.json -> environment variables -> programmatic options
 */
export function loadConfig(options = {}) {
  const rawDataDir = String(options.dataDir || process.env.AGENT_HUB_DATA_DIR || '').trim();
  const hasExplicitDataDir = Boolean(rawDataDir);
  const dataDir = path.resolve(rawDataDir || resolveDefaultDataDir());

  const explicitConfigPath = String(options.configPath || process.env.AGENT_HUB_CONFIG || '').trim();
  const candidateConfigPaths = explicitConfigPath
    ? [path.resolve(explicitConfigPath)]
    : hasExplicitDataDir
      ? [
          path.join(dataDir, 'hub.config.json'),
          path.join(ROOT_DIR, 'hub.config.json'),
        ]
      : [
          path.join(ROOT_DIR, 'hub.config.json'),
          path.join(dataDir, 'hub.config.json'),
        ];

  let loadedFilePath = null;
  let fileConfig = {};
  for (const p of candidateConfigPaths) {
    if (fs.existsSync(p)) {
      fileConfig = readJsonFileIfExists(p) || {};
      loadedFilePath = p;
      break;
    }
  }

  const presetName =
    options.preset ||
    process.env.AGENT_HUB_PRESET ||
    fileConfig.preset ||
    'general';
  const preset = getPreset(presetName);

  const host = String(options.host || process.env.AGENT_HUB_HOST || fileConfig.host || '').trim() || '127.0.0.1';
  const envPortRaw = process.env.AGENT_HUB_PORT !== undefined ? String(process.env.AGENT_HUB_PORT).trim() : '';
  const port =
    options.port !== undefined && options.port !== ''
      ? Number(options.port)
      : envPortRaw !== ''
        ? Number(envPortRaw)
        : fileConfig.port !== undefined && fileConfig.port !== ''
          ? Number(fileConfig.port)
          : 18790;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid Agent Hub port: ${options.port ?? envPortRaw ?? fileConfig.port}`);
  }

  const aliases = {
    ...DEFAULT_ALIASES,
    ...(fileConfig.aliases || {}),
    ...(options.aliases || {}),
  };

  const normalizedAliases = {};
  for (const [k, v] of Object.entries(aliases)) {
    const cleanKey = String(k).trim().toLowerCase().replace(/^@/, '');
    const cleanVal = String(v).trim().toLowerCase().replace(/^@/, '').replace(/[^a-z0-9_-]/g, '');
    if (cleanKey && cleanVal) normalizedAliases[cleanKey] = cleanVal;
  }

  const defaultHuman = normalizeAgentWithAliases(
    options.defaultHuman ||
      process.env.AGENT_HUB_HUMAN ||
      fileConfig.defaultHuman ||
      'human',
    normalizedAliases,
  ) || 'human';

  const busDir =
    options.busDir !== undefined
      ? options.busDir
      : process.env.AGENT_BUS_DIR ||
        fileConfig.bridge?.dir ||
        '';

  let bridgeEnabled = false;
  if (options.bridgeEnabled !== undefined) {
    bridgeEnabled = Boolean(options.bridgeEnabled);
  } else if (process.env.AGENT_HUB_BRIDGE !== undefined) {
    bridgeEnabled = process.env.AGENT_HUB_BRIDGE !== '0' && process.env.AGENT_HUB_BRIDGE !== 'false';
  } else if (fileConfig.bridge?.enabled !== undefined) {
    bridgeEnabled = Boolean(fileConfig.bridge.enabled);
  } else {
    // Opt-in automatically if a busDir was explicitly provided
    bridgeEnabled = Boolean(busDir);
  }

  const bridgeRoutingRules = Array.isArray(options.bridgeRoutingRules)
    ? options.bridgeRoutingRules
    : Array.isArray(fileConfig.bridge?.routingRules)
      ? fileConfig.bridge.routingRules
      : [];

  const bridgeWakeableAgents = Array.isArray(options.bridgeWakeableAgents)
    ? options.bridgeWakeableAgents.map((a) => normalizeAgentWithAliases(a, normalizedAliases)).filter(Boolean)
    : Array.isArray(fileConfig.bridge?.wakeableAgents)
      ? fileConfig.bridge.wakeableAgents.map((a) => normalizeAgentWithAliases(a, normalizedAliases)).filter(Boolean)
      : null; // null = any non-human, non-system agent

  const webhookUrl =
    options.webhookUrl ||
    process.env.AGENT_HUB_WEBHOOK_URL ||
    fileConfig.webhook?.url ||
    '';
  const webhookSecret =
    options.webhookSecret ||
    process.env.AGENT_HUB_WEBHOOK_SECRET ||
    fileConfig.webhook?.secret ||
    '';

  const allowedOrigins = parseAllowedOrigins(
    options.allowedOrigins !== undefined
      ? options.allowedOrigins
      : process.env.AGENT_HUB_ALLOWED_ORIGINS !== undefined
        ? process.env.AGENT_HUB_ALLOWED_ORIGINS
        : fileConfig.allowedOrigins,
  );

  const dbPath = options.dbPath || path.join(dataDir, 'hub.sqlite');
  const tokenPath = options.tokenPath || path.join(dataDir, 'secret.token');
  const pidPath = options.pidPath || path.join(dataDir, 'hub.pid');
  const logPath = options.logPath || path.join(dataDir, 'hub.log');

  return {
    rootDir: ROOT_DIR,
    publicDir: PUBLIC_DIR,
    dataDir,
    configPath: loadedFilePath,
    hubName: options.hubName || process.env.AGENT_HUB_NAME || fileConfig.hubName || 'Agent Hub Studio',
    preset: preset.id,
    presetSpec: preset,
    labels: {
      ...preset.labels,
      ...(fileConfig.labels || {}),
    },
    host,
    port,
    allowedOrigins,
    baseUrl: `http://${host}:${port}`,
    dbPath,
    tokenPath,
    pidPath,
    logPath,
    aliases: normalizedAliases,
    defaultHuman,
    channels: Array.isArray(fileConfig.channels) ? fileConfig.channels : preset.channels,
    roster: Array.isArray(fileConfig.agents) ? fileConfig.agents : preset.agents,
    welcomeMessage: fileConfig.welcomeMessage !== undefined ? fileConfig.welcomeMessage : preset.welcomeMessage,
    presence: {
      onlineMinutes: Number(fileConfig.presence?.onlineMinutes || 5),
      idleMinutes: Number(fileConfig.presence?.idleMinutes || 30),
    },
    bridge: {
      enabled: bridgeEnabled && Boolean(busDir),
      dir: busDir,
      pollMs: Math.max(500, Number(fileConfig.bridge?.pollMs || 2500)),
      routingRules: bridgeRoutingRules,
      wakeableAgents: bridgeWakeableAgents,
      cliCommand: fileConfig.bridge?.cliCommand || `node "${path.join(ROOT_DIR, 'cli.mjs')}"`,
    },
    runners: {
      // Managed agents (Agent Hub spawns and drives AI CLIs itself). Opt out with AGENT_HUB_RUNNERS=0.
      enabled:
        options.runnersEnabled !== undefined
          ? Boolean(options.runnersEnabled)
          : process.env.AGENT_HUB_RUNNERS !== undefined
            ? !['0', 'false', 'off'].includes(String(process.env.AGENT_HUB_RUNNERS).toLowerCase())
            : fileConfig.runners?.enabled !== false,
      maxHops: Math.max(1, Math.min(Number(options.runnerMaxHops || fileConfig.runners?.maxHops || 4), 20)),
      protectedFolders: Array.isArray(fileConfig.runners?.protectedFolders)
        ? fileConfig.runners.protectedFolders
            .filter((folder) => typeof folder === 'string' && folder.trim())
            .map((folder) => path.resolve(loadedFilePath ? path.dirname(loadedFilePath) : ROOT_DIR, folder.trim()))
        : [],
      // Approvals normally come only from the owner's browser session. Tests and automation can opt out.
      apiApprovals:
        options.runnerApiApprovals !== undefined
          ? Boolean(options.runnerApiApprovals)
          : process.env.AGENT_HUB_API_APPROVALS === '1' || fileConfig.runners?.apiApprovals === true,
      // Likewise, creating/changing/deleting managed agents, retrying runs and editing memory is owner-only.
      apiAdmin:
        options.runnerApiAdmin !== undefined
          ? Boolean(options.runnerApiAdmin)
          : process.env.AGENT_HUB_API_ADMIN === '1' || fileConfig.runners?.apiAdmin === true,
    },
    webhook: {
      url: webhookUrl,
      secret: webhookSecret,
      events: Array.isArray(fileConfig.webhook?.events)
        ? fileConfig.webhook.events
        : ['mention', 'alert', 'handoff'],
    },
  };
}

export function normalizeAgentWithAliases(name, aliases = DEFAULT_ALIASES) {
  if (!name || typeof name !== 'string') return '';
  const cleaned = name.trim().toLowerCase().replace(/^@/, '');
  if (!cleaned) return '';
  if (aliases[cleaned]) return aliases[cleaned];
  return cleaned.replace(/[^a-z0-9_-]/g, '');
}

export function normalizeAgent(name, aliases = DEFAULT_ALIASES) {
  return normalizeAgentWithAliases(name, aliases);
}

export function normalizeChannel(name) {
  if (!name || typeof name !== 'string') return 'general';
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/^#/, '')
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
  return cleaned || 'general';
}

const IGNORED_MENTION_ANNOTATIONS = new Set([
  'param',
  'returns',
  'return',
  'override',
  'media',
  'import',
  'deprecated',
  'type',
  'typedef',
  'ts-ignore',
  'ts-expect-error',
  'ts-nocheck',
  'ts-check',
  'dev',
  'notice',
  'inheritdoc',
  'author',
  'license',
  'keyframes',
  'layer',
  'supports',
  'charset',
  'tailwind',
  'apply',
  'property',
  'font-face',
  'page',
  'namespace',
  'see',
  'example',
  'throws',
  'throw',
  'async',
  'default',
  'readonly',
  'private',
  'protected',
  'public',
  'internal',
  'template',
  'callback',
  'satisfies',
  'link',
  'todo',
  'fixme',
  'note',
  'version',
  'since',
  'suppress',
  'jsx',
  'vite-ignore',
  'webpackignore',
  'eslint',
  'prettier-ignore',
  'classmethod',
  'staticmethod',
  'dataclass',
  'pytest',
  'abstractmethod',
  'derive',
  'cfg',
  'allow',
  'warn',
  'deny',
  'test',
  'tokio',
  'serde',
  'natspec',
  'title',
  'custom',
]);

export function extractMentions(text, explicitTo = [], { aliases = DEFAULT_ALIASES, knownAgents = [], defaultHuman = 'human' } = {}) {
  const found = new Set();
  let mentionAll = false;

  const knownSet = new Set(
    (knownAgents || [])
      .map((a) => (typeof a === 'string' ? a : a?.id))
      .map((id) => normalizeAgentWithAliases(id, aliases))
      .filter(Boolean),
  );
  // For qualified @role#instance mentions: instance uid -> handle, and handle -> role (managed agents).
  const uidToId = new Map();
  const idToRole = new Map();
  for (const a of knownAgents || []) {
    if (!a || typeof a !== 'object') continue;
    let meta = a.metadata;
    if (!meta && a.metadata_json) {
      try {
        meta = JSON.parse(a.metadata_json);
      } catch {
        meta = null;
      }
    }
    const id = normalizeAgentWithAliases(a.id, aliases);
    if (meta?.instance_uid) uidToId.set(String(meta.instance_uid).toLowerCase(), id);
    if (meta?.role) idToRole.set(id, String(meta.role).toLowerCase());
  }
  const unresolved = [];
  const unknownSet = new Set();
  const roleSet = new Set(idToRole.values());

  const list = Array.isArray(explicitTo)
    ? explicitTo
    : typeof explicitTo === 'string' && explicitTo.trim()
      ? explicitTo.split(/[,\s]+/)
      : [];

  for (const item of list) {
    const raw = String(item || '').trim().toLowerCase().replace(/^@/, '');
    if (!raw) continue;
    if (raw === 'all' || raw === 'everyone' || raw === 'team') {
      mentionAll = true;
      continue;
    }
    const norm = normalizeAgentWithAliases(raw, aliases);
    if (norm) found.add(norm);
  }

  if (typeof text === 'string' && text) {
    // Strip fenced code blocks and inline code so code annotations like @override don't trigger mentions
    const stripped = text
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/`[^`\n]+`/g, ' ');
    const re = /(?:^|[^a-zA-Z0-9_.-])@([a-zA-Z][a-zA-Z0-9_-]{0,31})(?:#([A-Za-z0-9_-]{1,40}))?\b/g;
    let m;
    while ((m = re.exec(stripped)) !== null) {
      const raw = m[1].toLowerCase();
      const qual = m[2] ? m[2].toLowerCase() : '';
      if (qual && /[a-z]/.test(qual)) {
        // Qualified @role#instance (handle or ins_ uid): only that instance, and only if it has that role.
        // Never falls back to @role, so a typo cannot reach the wrong participant. (@name#123 stays a #seq ref.)
        const target = knownSet.has(qual) ? qual : uidToId.get(qual) || '';
        const role = target ? idToRole.get(target) : '';
        if (target && (role === raw || target === raw)) found.add(target);
        else unresolved.push(`${raw}#${qual}`);
        continue;
      }
      if (raw === 'all' || raw === 'everyone' || raw === 'team') {
        mentionAll = true;
      } else if (aliases[raw]) {
        found.add(aliases[raw]);
      } else if (knownSet.has(raw)) {
        found.add(raw);
      } else {
        const afterChar = stripped[m.index + m[0].length] || '';
        if (!roleSet.has(raw) && afterChar !== '/' && afterChar !== '*' && !IGNORED_MENTION_ANNOTATIONS.has(raw)) {
          unknownSet.add(raw);
        }
      }
    }
  }

  if (mentionAll) {
    for (const id of knownSet) {
      if (id !== 'system' && id !== defaultHuman) found.add(id);
    }
  }

  return { mentions: [...found], mentionAll, unresolved, unknown: [...unknownSet] };
}

export function ensureDataDir(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
}

export function loadOrCreateToken(config) {
  ensureDataDir(config.dataDir);
  if (process.env.AGENT_HUB_TOKEN && process.env.AGENT_HUB_TOKEN.trim().length >= 16) {
    return process.env.AGENT_HUB_TOKEN.trim();
  }
  const token = `ahub_${crypto.randomBytes(24).toString('hex')}`;
  try {
    fs.writeFileSync(config.tokenPath, `${token}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    return token;
  } catch (err) {
    if (err?.code !== 'EEXIST') throw err;
  }
  const existing = fs.readFileSync(config.tokenPath, 'utf8').trim();
  if (existing.length >= 16) return existing;
  fs.writeFileSync(config.tokenPath, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
  return token;
}

export function readExistingToken(config) {
  if (process.env.AGENT_HUB_TOKEN && process.env.AGENT_HUB_TOKEN.trim().length >= 16) {
    return process.env.AGENT_HUB_TOKEN.trim();
  }
  if (!config?.tokenPath) return '';
  try {
    return fs.readFileSync(config.tokenPath, 'utf8').trim();
  } catch (err) {
    if (err?.code === 'ENOENT') return '';
    throw err;
  }
}

export function timingSafeTokenEqual(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function nowIso() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/**
 * Cross-process startup lockfile so concurrent MCP/CLI launchers never stampede
 * into duplicate server spawns and EADDRINUSE log spam.
 */
export function acquireStartupLock(dataDir, { staleMs = 15000 } = {}) {
  ensureDataDir(dataDir);
  const lockPath = path.join(dataDir, 'hub.start.lock');
  const payload = JSON.stringify({ pid: process.pid, ts: Date.now() });
  const tryCreate = () => {
    fs.writeFileSync(lockPath, `${payload}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  };
  let acquired = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      tryCreate();
      acquired = true;
      break;
    } catch (err) {
      if (err?.code !== 'EEXIST') break;
      let stale = false;
      try {
        const raw = fs.readFileSync(lockPath, 'utf8');
        const info = JSON.parse(raw);
        const age = Date.now() - Number(info?.ts || 0);
        if (age > staleMs || !isPidAlive(Number(info?.pid))) stale = true;
      } catch {
        try {
          const st = fs.statSync(lockPath);
          if (Date.now() - st.mtimeMs > staleMs) stale = true;
        } catch {
          stale = true;
        }
      }
      if (!stale) break;
      try {
        fs.unlinkSync(lockPath);
      } catch {
        break;
      }
    }
  }
  return {
    acquired,
    lockPath,
    release() {
      if (!acquired) return;
      acquired = false;
      try {
        const cur = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
        if (Number(cur?.pid) === process.pid) fs.unlinkSync(lockPath);
      } catch {
        try {
          fs.unlinkSync(lockPath);
        } catch {
          /* ignore */
        }
      }
    },
  };
}

export function rotateLogIfLarge(logPath, maxBytes = 5 * 1024 * 1024) {
  if (!logPath) return false;
  try {
    const st = fs.statSync(logPath);
    if (st.size < maxBytes) return false;
    const backup = `${logPath}.1`;
    try {
      fs.unlinkSync(backup);
    } catch {
      /* ignore */
    }
    fs.renameSync(logPath, backup);
    return true;
  } catch {
    return false;
  }
}
