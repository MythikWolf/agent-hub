import { execFile, spawn } from 'node:child_process';
import { Studio } from './studio.mjs';
import { Delegation } from './runners/delegation.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { URL, fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { buildAgentCard, buildAgentsDirectory, handleA2aRpc, handleA2aStream } from './a2a.mjs';
import {
  createAutomationEngine,
  deleteWorkspaceSkill,
  invalidateFileCache,
  listWorkspaceFiles,
  loadWorkspaceSkills,
  saveWorkspaceSkill,
  validateCron,
} from './automations.mjs';
import { AutoWakeEngine } from './auto-wake.mjs';
import { AgentBusBridge, TELEGRAM_TOKEN_KEY, TelegramBridge } from './bridge.mjs';
import { createBrowserCdpManager } from './browser-cdp.mjs';
import { createComputerUseManager, verifyComputerAuditChain } from './computer-use.mjs';
import {
  VERSION,
  compareSemver,
  ensureDataDir,
  loadConfig,
  loadOrCreateToken,
  normalizeAgent,
  normalizeChannel,
  nowIso,
  parseAllowedOrigins,
  resolveDefaultDataDir,
  timingSafeTokenEqual,
} from './config.mjs';
import { DEFAULT_FILE_LEASE_TTL_MINUTES, HubDB, extractReplayCsp } from './db.mjs';
import {
  checkoutBranch,
  commitChanges,
  createCheckpoint,
  createPr,
  diffCheckpoint,
  discardFiles,
  execGit,
  getGitDiff,
  getGitStatus,
  getPrDraft,
  getPrFeedback,
  getPrStatus,
  listBranches,
  listCheckpoints,
  listGitHubIssues,
  listGitHubPrs,
  parsePorcelainV2Z,
  pullBranch,
  pushBranch,
  resolveGitRoot,
  rewindToCheckpoint,
  stageFiles,
  unstageFiles,
} from './git.mjs';
import { MAX_SCREENSHOTS, MAX_SCREENSHOT_BYTES, MAX_GALLERY_BYTES } from './public/assets/chat-images.js';
import { desktopInventoryFile, readDesktopClients } from './desktop-clients.mjs';
import {
  SUPPORTED_HOOK_CLIENTS,
  SUPPORTED_SETUP_CLIENTS,
  applyHooksConfig,
  buildClientDefinitions,
  getClientRestartHint,
  getHooksStatus,
  isClientConfigured,
  listSetupClients,
  resolveHooksClientId,
  resolveSetupClientId,
  setupClients,
} from './setup-clients.mjs';
import {
  LATEST_MCP_VERSION,
  MCP_TOOLS,
  SUPPORTED_MCP_VERSIONS,
  createMcpTraceBuffer,
  executeTool,
  handleMcpRpc,
  stripVisualHtmlFromMessage,
} from './mcp-core.mjs';
import {
  discoverWorkspaceRepos,
  initProjectConfig,
  loadProjectConfig,
  resolveWorkspaceRepo,
} from './project-config.mjs';
import { Keychain, KEY_NAME_RE } from './runners/keychain.mjs';
import { prepareHandoff, RunnerManager } from './runners/manager.mjs';
import { prReviewMessage } from './public/assets/pr-review.js';
import { ACP_PRESETS, CLI_PRESETS, MODEL_PRESETS } from './runners/presets.mjs';
import { redactSecrets } from './runners/schema.mjs';
import { createTerminalManager, detectPresets } from './terminal.mjs';
import {
  createWorktree,
  getWorktreeDiff,
  listWorktrees,
  mergeWorktree,
  pruneCleanWorktrees,
  removeWorktree,
} from './worktrees.mjs';
import { WEBHOOK_TOKEN_KEY, sendWebhookNotification, validateWebhookConfigInput } from './notify.mjs';

export { compareSemver };

const CHATGPT_ORIGINS = Object.freeze(['https://chatgpt.com', 'https://chat.openai.com']);
const AUDIT_GENESIS_HASH = '0'.repeat(64);
const AUDIT_SHA256_RE = /^[0-9a-f]{64}$/;

function validateStrictHttpsOrigin(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 255 || trimmed.includes('*')) return null;
  let u;
  try {
    u = new URL(trimmed);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:') return null;
  if (u.username || u.password || u.search || u.hash) return null;
  if (u.pathname && u.pathname !== '/') return null;
  if (!u.hostname || u.origin !== trimmed) return null;
  return u.origin;
}

function detectLanUrls(portNum, netIfacesFn = os.networkInterfaces) {
  const urls = [];
  const seen = new Set();
  let ifaces = {};
  try {
    ifaces = netIfacesFn() || {};
  } catch {
    ifaces = {};
  }
  for (const list of Object.values(ifaces)) {
    if (!Array.isArray(list)) continue;
    for (const info of list) {
      if (!info || info.internal) continue;
      if (info.family !== 'IPv4' && info.family !== 4) continue;
      const ip = String(info.address || '').trim();
      if (!ip || ip === '127.0.0.1' || ip.startsWith('169.254.')) continue;
      const candidate = `http://${ip}:${portNum}`;
      if (!seen.has(candidate)) {
        seen.add(candidate);
        urls.push(candidate);
      }
    }
  }
  return urls;
}

function detectTailscaleStatus(execFileFn = execFile) {
  return new Promise((resolve) => {
    try {
      execFileFn(
        'tailscale',
        ['status', '--json'],
        { shell: false, windowsHide: true, timeout: 2000, maxBuffer: 1024 * 1024 },
        (err, stdout) => {
          if (err) {
            const notFound = err.code === 'ENOENT';
            return resolve({
              installed: !notFound,
              running: false,
              dnsName: null,
              httpsUrl: null,
              ip: null,
            });
          }
          try {
            const parsed = JSON.parse(String(stdout || '{}'));
            const rawDns = typeof parsed?.Self?.DNSName === 'string' ? parsed.Self.DNSName.trim() : '';
            const dnsName = rawDns.replace(/\.+$/, '') || null;
            const ipList = Array.isArray(parsed?.Self?.TailscaleIPs) ? parsed.Self.TailscaleIPs : [];
            const ip = typeof ipList[0] === 'string' && ipList[0].trim() ? ipList[0].trim() : null;
            const state = String(parsed?.BackendState || '');
            const running =
              state === 'Running' ||
              (state !== 'Stopped' &&
                state !== 'NeedsLogin' &&
                state !== 'NoState' &&
                Boolean(parsed?.Self?.Online || dnsName));
            const httpsUrl = dnsName ? `https://${dnsName}` : null;
            resolve({
              installed: true,
              running,
              dnsName,
              httpsUrl,
              ip,
            });
          } catch {
            resolve({
              installed: true,
              running: false,
              dnsName: null,
              httpsUrl: null,
              ip: null,
            });
          }
        },
      );
    } catch {
      resolve({
        installed: false,
        running: false,
        dnsName: null,
        httpsUrl: null,
        ip: null,
      });
    }
  });
}

export function buildAuditChainJsonl(
  messages = [],
  { hubName = 'Agent Hub', workspaceId = 'all', exportedAt = nowIso(), redact = true } = {},
) {
  const list = Array.isArray(messages) ? messages : [];
  const lines = [];
  let prevHash = AUDIT_GENESIS_HASH;

  for (let index = 0; index < list.length; index++) {
    const m = list[index] || {};
    const rawSubject = String(m.subject ?? '');
    const rawBody = String(m.body ?? '');
    const canonicalPayload = {
      type: 'message',
      index,
      seq: m.seq ?? null,
      channel: String(m.channel || 'general'),
      timestamp: String(m.created_at || m.timestamp || ''),
      sender: String(m.sender || ''),
      kind: String(m.kind || 'chat'),
      subject: redact !== false ? redactSecrets(rawSubject) : rawSubject,
      body: redact !== false ? redactSecrets(rawBody) : rawBody,
    };
    const entryHash = crypto
      .createHash('sha256')
      .update(`${prevHash}\n${JSON.stringify(canonicalPayload)}`)
      .digest('hex');
    lines.push(JSON.stringify({ ...canonicalPayload, prev_hash: prevHash, entry_hash: entryHash }));
    prevHash = entryHash;
  }

  const manifest = {
    type: 'audit_manifest',
    version: 1,
    hub_name: String(hubName || 'Agent Hub'),
    workspace_id: String(workspaceId || 'all'),
    entries: list.length,
    root_hash: prevHash,
    exported_at: String(exportedAt || nowIso()),
  };
  lines.push(JSON.stringify(manifest));
  return `${lines.join('\n')}\n`;
}

export function verifyAuditChainJsonl(jsonlText) {
  if (typeof jsonlText !== 'string' || !jsonlText.trim()) {
    return { ok: false, entries: 0, root_hash: null, error: 'Audit log is empty' };
  }
  const rawLines = jsonlText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (rawLines.length === 0) {
    return { ok: false, entries: 0, root_hash: null, error: 'Audit log has no records' };
  }

  const records = [];
  for (let i = 0; i < rawLines.length; i++) {
    try {
      const parsed = JSON.parse(rawLines[i]);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, entries: 0, root_hash: null, error: `Line ${i + 1} is not a JSON object` };
      }
      records.push(parsed);
    } catch {
      return { ok: false, entries: 0, root_hash: null, error: `Malformed JSON on line ${i + 1}` };
    }
  }

  const manifest = records[records.length - 1];
  if (manifest.type !== 'audit_manifest' || manifest.version !== 1) {
    return { ok: false, entries: 0, root_hash: null, error: 'Missing or unsupported audit_manifest trailer' };
  }

  const msgCount = records.length - 1;
  let prevHash = AUDIT_GENESIS_HASH;
  for (let index = 0; index < msgCount; index++) {
    const rec = records[index];
    if (rec.type !== 'message') {
      return { ok: false, entries: index, root_hash: null, error: `Unexpected record type at index ${index}` };
    }
    if (rec.index !== index) {
      return {
        ok: false,
        entries: index,
        root_hash: null,
        error: `Index mismatch at line ${index + 1}: expected ${index}, got ${rec.index}`,
      };
    }
    if (typeof rec.prev_hash !== 'string' || rec.prev_hash !== prevHash) {
      return { ok: false, entries: index, root_hash: null, error: `Hash chain broken (prev_hash mismatch) at index ${index}` };
    }
    if (typeof rec.entry_hash !== 'string' || !AUDIT_SHA256_RE.test(rec.entry_hash)) {
      return { ok: false, entries: index, root_hash: null, error: `Invalid entry_hash at index ${index}` };
    }
    const canonicalPayload = {
      type: 'message',
      index: rec.index,
      seq: rec.seq ?? null,
      channel: String(rec.channel ?? ''),
      timestamp: String(rec.timestamp ?? ''),
      sender: String(rec.sender ?? ''),
      kind: String(rec.kind ?? ''),
      subject: String(rec.subject ?? ''),
      body: String(rec.body ?? ''),
    };
    const expectedHash = crypto
      .createHash('sha256')
      .update(`${prevHash}\n${JSON.stringify(canonicalPayload)}`)
      .digest('hex');
    if (!timingSafeTokenEqual(rec.entry_hash, expectedHash)) {
      return { ok: false, entries: index, root_hash: null, error: `Tamper detected (entry_hash mismatch) at index ${index}` };
    }
    prevHash = expectedHash;
  }

  if (manifest.entries !== msgCount) {
    return {
      ok: false,
      entries: msgCount,
      root_hash: null,
      error: `Manifest entries count mismatch: expected ${msgCount}, got ${manifest.entries}`,
    };
  }
  if (typeof manifest.root_hash !== 'string' || !timingSafeTokenEqual(manifest.root_hash, prevHash)) {
    return { ok: false, entries: msgCount, root_hash: null, error: 'Manifest root_hash mismatch' };
  }

  return { ok: true, entries: msgCount, root_hash: prevHash };
}

const ABOUT_LINKS = Object.freeze({
  repo: 'https://github.com/MythikWolf/agent-hub',
  releases: 'https://github.com/MythikWolf/agent-hub/releases',
  docs: 'https://github.com/MythikWolf/agent-hub/blob/main/docs/STUDIO.md',
});
const GITHUB_RELEASES_LATEST_API = 'https://api.github.com/repos/MythikWolf/agent-hub/releases/latest';

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MCP_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const PATH_DIR_CACHE_TTL_MS = 30_000;

const pathDirCache = new Map(); // dir -> { at, entries: Map<lowerName, actualName> }

const ALLOWED_EDITORS = [
  { id: 'cursor', bins: ['cursor'], exeNames: ['Cursor.exe'], gotoArgs: (f, l) => (l ? ['--goto', `${f}:${l}`] : [f]) },
  { id: 'antigravity', bins: ['antigravity', 'agy'], exeNames: ['Antigravity.exe'], gotoArgs: (f, l) => (l ? ['--goto', `${f}:${l}`] : [f]) },
  { id: 'code', bins: ['code'], exeNames: ['Code.exe'], gotoArgs: (f, l) => (l ? ['--goto', `${f}:${l}`] : [f]) },
  { id: 'code-insiders', bins: ['code-insiders'], exeNames: ['Code - Insiders.exe'], gotoArgs: (f, l) => (l ? ['--goto', `${f}:${l}`] : [f]) },
  { id: 'windsurf', bins: ['windsurf'], exeNames: ['Windsurf.exe'], gotoArgs: (f, l) => (l ? ['--goto', `${f}:${l}`] : [f]) },
  { id: 'zed', bins: ['zed'], exeNames: ['zed.exe', 'Zed.exe'], gotoArgs: (f, l) => (l ? [`${f}:${l}`] : [f]) },
  { id: 'subl', bins: ['subl'], exeNames: ['subl.exe', 'sublime_text.exe'], gotoArgs: (f, l) => (l ? [`${f}:${l}`] : [f]) },
  { id: 'codium', bins: ['codium'], exeNames: ['VSCodium.exe'], gotoArgs: (f, l) => (l ? ['--goto', `${f}:${l}`] : [f]) },
];

function readCachedPathDir(dir) {
  const now = Date.now();
  const cached = pathDirCache.get(dir);
  if (cached && now - cached.at < PATH_DIR_CACHE_TTL_MS) {
    return cached.entries;
  }
  const entries = new Map();
  try {
    for (const name of fs.readdirSync(dir)) {
      entries.set(name.toLowerCase(), name);
    }
  } catch {
    /* ignore unreadable PATH entry */
  }
  pathDirCache.set(dir, { at: now, entries });
  return entries;
}

function isRegularFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

const WIN_CMD_UNSAFE_RE = /[&|<>^%!\r\n"]/;

function resolveEditorExecutable(candidatePath, spec, platform = process.platform) {
  if (platform !== 'win32') {
    return { file: candidatePath, prefixArgs: [] };
  }
  if (/\.(exe|com)$/i.test(candidatePath)) {
    return { file: candidatePath, prefixArgs: [] };
  }
  if (!/\.(cmd|bat)$/i.test(candidatePath)) {
    // On Windows, never select extensionless POSIX bash shims (they fail with ENOENT under shell: false).
    return null;
  }
  const dir = path.dirname(candidatePath);
  const searchDirs = [
    ...new Set([
      dir,
      path.resolve(dir, '..'),
      path.resolve(dir, '..', '..'),
      path.resolve(dir, '..', '..', '..'),
    ]),
  ];
  for (const exeName of spec.exeNames || []) {
    for (const candidateDir of searchDirs) {
      const exePath = path.join(candidateDir, exeName);
      if (isRegularFile(exePath)) return { file: exePath, prefixArgs: [] };
    }
  }
  try {
    const shim = fs.readFileSync(candidatePath, 'utf8');
    const exeMatch = /"%(?:~?dp0|dp0)%[\\/]([^"]+?\.(?:exe|com))"/i.exec(shim);
    if (exeMatch) {
      const exePath = path.resolve(dir, exeMatch[1]);
      if (isRegularFile(exePath)) return { file: exePath, prefixArgs: [] };
    }
    const jsMatch = /"%(?:~?dp0|dp0)%[\\/]([^"]+?\.(?:m?js|cjs))"/i.exec(shim);
    if (jsMatch) {
      const script = path.resolve(dir, jsMatch[1]);
      if (isRegularFile(script)) return { file: process.execPath, prefixArgs: [script] };
    }
  } catch {
    /* ignore */
  }
  // Fallback: invoke the .cmd/.bat shim via cmd.exe /d /c call (validated against metacharacters before spawn).
  const comspec = process.env.ComSpec || 'cmd.exe';
  return { file: comspec, prefixArgs: ['/d', '/c', 'call', candidatePath], viaCmd: true };
}

function detectInstalledEditors(env = process.env, platform = process.platform) {
  const rawPath = String(env.PATH || env.Path || '');
  const dirs = [...new Set(rawPath.split(path.delimiter).map((d) => d.trim()).filter(Boolean))];
  const dirMaps = dirs.map((dir) => ({ dir, entries: readCachedPathDir(dir) }));
  // On Windows, NEVER select extensionless POSIX bash shims (ext === '').
  const exts = platform === 'win32' ? ['.exe', '.com', '.cmd', '.bat'] : [''];
  const found = [];

  for (const spec of ALLOWED_EDITORS) {
    let hit = null;
    outer: for (const bin of spec.bins) {
      for (const ext of exts) {
        const needle = `${bin}${ext}`.toLowerCase();
        for (const { dir, entries } of dirMaps) {
          const actual = entries.get(needle);
          if (!actual) continue;
          const full = path.join(dir, actual);
          const resolved = resolveEditorExecutable(full, spec, platform);
          if (resolved) {
            hit = { id: spec.id, ...resolved, gotoArgs: spec.gotoArgs };
            break outer;
          }
        }
      }
    }
    if (hit) found.push(hit);
  }
  return found;
}

function isPathInsideRoot(targetPath, rootPath) {
  const normTarget = process.platform === 'win32' ? targetPath.toLowerCase() : targetPath;
  const normRoot = process.platform === 'win32' ? rootPath.toLowerCase() : rootPath;
  const trimmedRoot = normRoot.replace(/[\\/]+$/, '');
  return normTarget === trimmedRoot || normTarget.startsWith(`${trimmedRoot}${path.sep}`);
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const COMPRESSIBLE_STATIC_EXTS = new Set(['.html', '.css', '.js', '.mjs', '.svg', '.json', '.webmanifest']);
const STATIC_GZIP_MIN_BYTES = 1024;
const STATIC_CACHE_MAX_ENTRIES = 128;

function matchesIfNoneMatch(headerVal, etag) {
  const inm = String(headerVal || '').trim();
  if (!inm) return false;
  if (inm === '*') return true;
  const target = etag.replace(/^W\//, '');
  return inm
    .split(',')
    .map((part) => part.trim().replace(/^W\//, ''))
    .some((tag) => tag === target);
}

function acceptsGzip(req) {
  const ae = String(req.headers['accept-encoding'] || '').toLowerCase();
  if (!ae) return false;
  for (const part of ae.split(',')) {
    const [coding, ...params] = part.trim().split(';');
    if (coding.trim() !== 'gzip') continue;
    const qParam = params.find((p) => p.trim().startsWith('q='));
    if (qParam) {
      const q = Number.parseFloat(qParam.trim().slice(2));
      if (!Number.isNaN(q) && q <= 0) return false;
    }
    return true;
  }
  return false;
}

const BASE_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

const STRICT_HTML_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "connect-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function createResilientKeychain(dataDir, token) {
  const primary = new Keychain();
  const vaultPath = path.join(dataDir, 'secrets.vault.json');
  const encKey = crypto.createHash('sha256').update(`agent-hub-vault-v1:${String(token || '')}`).digest();
  const cache = new Map();
  const missingCache = new Map(); // name -> timestamp ms (avoids repeated OS keychain probes for absent keys)
  let usingFallback = false;

  const readVault = () => {
    try {
      const parsed = JSON.parse(fs.readFileSync(vaultPath, 'utf8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  };

  const writeVault = (entries) => {
    fs.mkdirSync(path.dirname(vaultPath), { recursive: true });
    const tmp = `${vaultPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(entries, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    try {
      fs.chmodSync(tmp, 0o600);
    } catch {
      /* chmod unsupported on Windows */
    }
    fs.renameSync(tmp, vaultPath);
  };

  const encryptVal = (plain) => {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', encKey, iv);
    const ct = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return { v: 1, iv: iv.toString('base64'), tag: tag.toString('base64'), ct: ct.toString('base64') };
  };

  const decryptVal = (rec) => {
    if (!rec || typeof rec !== 'object' || !rec.iv || !rec.tag || !rec.ct) return null;
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', encKey, Buffer.from(rec.iv, 'base64'));
      decipher.setAuthTag(Buffer.from(rec.tag, 'base64'));
      const out = Buffer.concat([decipher.update(Buffer.from(rec.ct, 'base64')), decipher.final()]);
      return out.toString('utf8');
    } catch {
      return null;
    }
  };

  return {
    get storeName() {
      return usingFallback ? 'Local Encrypted Vault (0600 fallback)' : primary.storeName;
    },
    set(name, secret) {
      if (!KEY_NAME_RE.test(name)) throw new Error('key names use a-z, 0-9, ., - and _ (up to 64)');
      const value = String(secret ?? '');
      if (!value.trim()) throw new Error('the key is empty');
      if (value.length > 8192) throw new Error('the key is too long');
      try {
        primary.set(name, value);
        missingCache.delete(name);
        cache.set(name, value);
        if (fs.existsSync(vaultPath)) {
          const v = readVault();
          if (Object.prototype.hasOwnProperty.call(v, name)) {
            delete v[name];
            writeVault(v);
          }
        }
        return true;
      } catch {
        usingFallback = true;
        const v = readVault();
        v[name] = encryptVal(value);
        writeVault(v);
        missingCache.delete(name);
        cache.set(name, value);
        return true;
      }
    },
    get(name) {
      if (!KEY_NAME_RE.test(name)) return null;
      if (cache.has(name)) return cache.get(name);
      const missedAt = missingCache.get(name);
      if (missedAt && Date.now() - missedAt < 30_000) return null;
      try {
        const val = primary.get(name);
        if (val != null) {
          missingCache.delete(name);
          cache.set(name, val);
          return val;
        }
      } catch {
        usingFallback = true;
      }
      const v = readVault();
      if (Object.prototype.hasOwnProperty.call(v, name)) {
        const dec = decryptVal(v[name]);
        if (dec != null) {
          usingFallback = true;
          missingCache.delete(name);
          cache.set(name, dec);
          return dec;
        }
      }
      missingCache.set(name, Date.now());
      return null;
    },
    delete(name) {
      cache.delete(name);
      missingCache.set(name, Date.now());
      if (!KEY_NAME_RE.test(name)) return false;
      let removed = false;
      try {
        if (primary.delete(name)) removed = true;
      } catch {
        /* ignore unavailable OS keyring on delete */
      }
      if (fs.existsSync(vaultPath)) {
        const v = readVault();
        if (Object.prototype.hasOwnProperty.call(v, name)) {
          delete v[name];
          writeVault(v);
          removed = true;
        }
      }
      return removed;
    },
    async setAsync(name, secret) {
      if (!KEY_NAME_RE.test(name)) throw new Error('key names use a-z, 0-9, ., - and _ (up to 64)');
      const value = String(secret ?? '');
      if (!value.trim()) throw new Error('the key is empty');
      if (value.length > 8192) throw new Error('the key is too long');
      try {
        if (typeof primary.setAsync === 'function') await primary.setAsync(name, value);
        else primary.set(name, value);
        missingCache.delete(name);
        cache.set(name, value);
        if (fs.existsSync(vaultPath)) {
          const v = readVault();
          if (Object.prototype.hasOwnProperty.call(v, name)) {
            delete v[name];
            writeVault(v);
          }
        }
        return true;
      } catch {
        usingFallback = true;
        const v = readVault();
        v[name] = encryptVal(value);
        writeVault(v);
        missingCache.delete(name);
        cache.set(name, value);
        return true;
      }
    },
    async getAsync(name) {
      if (!KEY_NAME_RE.test(name)) return null;
      if (cache.has(name)) return cache.get(name);
      const missedAt = missingCache.get(name);
      if (missedAt && Date.now() - missedAt < 30_000) return null;
      try {
        const val = typeof primary.getAsync === 'function' ? await primary.getAsync(name) : primary.get(name);
        if (val != null) {
          missingCache.delete(name);
          cache.set(name, val);
          return val;
        }
      } catch {
        usingFallback = true;
      }
      const v = readVault();
      if (Object.prototype.hasOwnProperty.call(v, name)) {
        const dec = decryptVal(v[name]);
        if (dec != null) {
          usingFallback = true;
          missingCache.delete(name);
          cache.set(name, dec);
          return dec;
        }
      }
      missingCache.set(name, Date.now());
      return null;
    },
    async deleteAsync(name) {
      cache.delete(name);
      missingCache.set(name, Date.now());
      if (!KEY_NAME_RE.test(name)) return false;
      let removed = false;
      try {
        const ok = typeof primary.deleteAsync === 'function' ? await primary.deleteAsync(name) : primary.delete(name);
        if (ok) removed = true;
      } catch {
        /* ignore unavailable OS keyring on delete */
      }
      if (fs.existsSync(vaultPath)) {
        const v = readVault();
        if (Object.prototype.hasOwnProperty.call(v, name)) {
          delete v[name];
          writeVault(v);
          removed = true;
        }
      }
      return removed;
    },
  };
}

function decodeScreenshot(base64) {
  if (typeof base64 !== 'string' || !base64.length) throw new HttpError(400, 'Missing screenshot data');
  if (base64.length > 4 * Math.ceil(MAX_SCREENSHOT_BYTES / 3)) throw new HttpError(413, 'Screenshot exceeds 8 MB');
  const image = Buffer.from(base64, 'base64');
  if (image.length > MAX_SCREENSHOT_BYTES) throw new HttpError(413, 'Screenshot exceeds 8 MB');
  if (image.toString('base64') !== base64) throw new HttpError(400, 'Invalid screenshot data');
  if (image.length >= 45 && image.readUInt32BE(0) === 0x89504e47 && image.readUInt32BE(4) === 0x0d0a1a0a &&
      image.toString('ascii', 12, 16) === 'IHDR' && image.toString('ascii', image.length - 8, image.length - 4) === 'IEND') {
    return { mime: 'image/png', image };
  }
  if (image.length >= 4 && image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff && image.readUInt16BE(image.length - 2) === 0xffd9) {
    return { mime: 'image/jpeg', image };
  }
  if (image.length >= 26 && ['GIF87a', 'GIF89a'].includes(image.toString('latin1', 0, 6)) &&
      image.readUInt16LE(6) > 0 && image.readUInt16LE(8) > 0 && image.at(-1) === 0x3b) {
    return { mime: 'image/gif', image };
  }
  if (image.length >= 24 && image.toString('latin1', 0, 4) === 'RIFF' &&
      image.readUInt32LE(4) === image.length - 8 && image.toString('latin1', 8, 12) === 'WEBP' &&
      ['VP8 ', 'VP8L', 'VP8X'].includes(image.toString('latin1', 12, 16)) &&
      image.readUInt32LE(16) > 0 && image.readUInt32LE(16) <= image.length - 20) {
    return { mime: 'image/webp', image };
  }
  throw new HttpError(400, 'Choose a PNG, JPEG, GIF or WebP image');
}

function parseCookies(header) {
  const out = new Map();
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const key = part.slice(0, idx).trim();
      if (!key) continue;
      const rawVal = part.slice(idx + 1).trim();
      try {
        out.set(key, decodeURIComponent(rawVal));
      } catch {
        out.set(key, rawVal);
      }
    }
  }
  return out;
}

function readJsonBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let failed = false;
    req.on('data', (chunk) => {
      if (failed) return;
      total += chunk.length;
      if (total > limit) {
        failed = true;
        reject(new HttpError(413, 'Request body too large'));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (failed) return;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object') {
          return reject(new HttpError(400, 'JSON payload must be an object or array'));
        }
        resolve(parsed);
      } catch {
        reject(new HttpError(400, 'Invalid JSON payload'));
      }
    });
    req.on('error', (err) => {
      if (!failed) reject(err);
    });
  });
}

function sendJson(res, status, data, extraHeaders = {}) {
  if (res.writableEnded) return;
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    ...BASE_SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

function sendText(res, status, text, contentType = 'text/plain; charset=utf-8', extraHeaders = {}) {
  if (res.writableEnded) return;
  res.writeHead(status, {
    ...BASE_SECURITY_HEADERS,
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(text);
}

export function createHubServer(options = {}) {
  const config = loadConfig(options);
  if (options.rootDir) config.rootDir = path.resolve(options.rootDir);
  if (options.publicDir) config.publicDir = path.resolve(options.publicDir);
  ensureDataDir(config.dataDir);
  const isBundledRuntime =
    !options.rootDir &&
    !fs.existsSync(path.join(config.rootDir, '.git')) &&
    !isPathInsideRoot(path.resolve(config.dataDir), path.resolve(config.rootDir));
  const host = config.host;
  const port = config.port;
  const db = new HubDB(config.dbPath, {
    aliases: config.aliases,
    defaultHuman: config.defaultHuman,
    presence: config.presence,
    screenshotDir: path.join(config.dataDir, 'screenshots'),
  });
  const token = options.token || loadOrCreateToken(config);
  const uiBuildHash = (() => {
    const h = crypto.createHash('sha256').update(String(VERSION));
    for (const rel of ['index.html', 'assets/app.js', 'assets/app.css', 'assets/studio.js', 'assets/studio.css']) {
      try {
        h.update('\0');
        h.update(fs.readFileSync(path.join(config.publicDir, rel)));
      } catch {
        /* ignore missing fixture asset */
      }
    }
    return h.digest('hex').slice(0, 12);
  })();
  const sessionSecret = crypto.createHash('sha256').update(`session:${token}`).digest('hex');
  // Browsers share cookies across ports. The data folder identifies this Hub even when its preview port changes.
  const folder = config.dataDir;
  const instance = crypto.createHash('sha256').update(process.platform === 'win32' ? folder.toLowerCase() : folder).digest('hex').slice(0, 20);
  const cookieName = `ahub_session_${instance}`;
  const inviteCookieName = `${cookieName}_invite`;

  const baseHubName = config.hubName;
  const baseDefaultHuman = config.defaultHuman;
  const baseMaxHops = config.runners.maxHops;
  const initialSettings = db.getHubSettings();
  if (initialSettings.hubName) config.hubName = initialSettings.hubName;
  if (initialSettings.defaultHuman) {
    config.defaultHuman = initialSettings.defaultHuman;
    db.defaultHuman = initialSettings.defaultHuman;
  }
  if (initialSettings.maxHops) config.runners.maxHops = initialSettings.maxHops;

  if (options.seed !== false) {
    db.seedWorkspace(isBundledRuntime ? { ...config, rootDir: config.dataDir } : config);
  }

  const sseClients = new Map();
  const mcpStreams = new Map(); // res -> { sid, agent }
  const mcpSubscriptions = new Map(); // sessionKey ('*' or sid) -> Set<uri>
  const mcpEventLog = []; // [{ id, uri, notification }]
  const MAX_MCP_EVENT_LOG = 200;
  let mcpEventSeq = 0;
  const mcpTraces = createMcpTraceBuffer(500);
  const waiters = new Set();
  const proposalWaiters = new Map(); // seq -> Set<waiter>
  const mcpSessions = new Map();
  let serverPort = port;
  const startedAtMs = Date.now();
  const startedAt = nowIso();

  function getActiveWaiters() {
    const set = new Set();
    for (const w of waiters) set.add(w.agent);
    for (const pSet of proposalWaiters.values()) {
      for (const w of pSet) {
        if (w.agent) set.add(w.agent);
      }
    }
    return set;
  }

  function subscribeResource(sessionKey, uri) {
    const key = sessionKey || '*';
    if (!mcpSubscriptions.has(key)) mcpSubscriptions.set(key, new Set());
    mcpSubscriptions.get(key).add(uri);
  }

  function unsubscribeResource(sessionKey, uri) {
    const key = sessionKey || '*';
    const set = mcpSubscriptions.get(key);
    if (!set) return;
    set.delete(uri);
    if (set.size === 0) mcpSubscriptions.delete(key);
  }

  function isStreamSubscribedTo(info, uri) {
    if (info?.sid && mcpSubscriptions.get(info.sid)?.has(uri)) return true;
    if (mcpSubscriptions.get('*')?.has(uri)) return true;
    return false;
  }

  function notifyResourceUpdated(uris = []) {
    if (!uris.length) return;
    const unique = [...new Set(uris.filter(Boolean))];
    for (const uri of unique) {
      const evId = ++mcpEventSeq;
      const notification = {
        jsonrpc: '2.0',
        method: 'notifications/resources/updated',
        params: { uri },
      };
      mcpEventLog.push({ id: evId, uri, notification });
      if (mcpEventLog.length > MAX_MCP_EVENT_LOG) {
        mcpEventLog.splice(0, mcpEventLog.length - MAX_MCP_EVENT_LOG);
      }
      if (!mcpStreams.size) continue;
      const chunk = `id: ${evId}\nevent: message\ndata: ${JSON.stringify(notification)}\n\n`;
      for (const [streamRes, info] of [...mcpStreams.entries()]) {
        if (!isStreamSubscribedTo(info, uri)) continue;
        try {
          streamRes.write(chunk);
        } catch {
          mcpStreams.delete(streamRes);
        }
      }
    }
  }

  function resourceUrisForEvent(event, data) {
    if (!data || typeof data !== 'object') return [];
    if (event === 'message' || event === 'message_updated' || event === 'message_deleted') {
      const uris = ['hub://overview'];
      if (data.channel) uris.push(`hub://channels/${data.channel}/messages`);
      const threadRoot = data.reply_to || data.seq;
      if (threadRoot) uris.push(`hub://threads/${threadRoot}`);
      if (data.sender) uris.push(`hub://agents/${data.sender}`);
      return uris;
    }
    if (event === 'agents_updated') return ['hub://overview', 'hub://agents'];
    if (event === 'channels_updated') return ['hub://overview', 'hub://channels'];
    if (event === 'claims_updated') {
      const uris = ['hub://overview', 'hub://claims'];
      if (data.claim?.owner) uris.push(`hub://agents/${data.claim.owner}`);
      return uris;
    }
    if (event === 'findings_updated') {
      const uris = ['hub://overview', 'hub://findings'];
      if (data.finding?.project) uris.push(`hub://projects/${data.finding.project}/findings`);
      return uris;
    }
    return [];
  }

  let lastSseMsgSeq = db.getLatestSeq();
  let sseSubSeq = 0;
  const BACKPRESSURE_DROP_EVENTS = new Set(['run_delta', 'run_event', 'term_chunk', 'mcp_trace']);

  function broadcastEvent(event, data, eventId = null, ownerOnly = false) {
    let resolvedId = eventId;
    if (resolvedId != null && /^\d+$/.test(String(resolvedId))) {
      const n = Number(resolvedId);
      if (n > lastSseMsgSeq) {
        lastSseMsgSeq = n;
        sseSubSeq = 0;
      }
    } else if (resolvedId == null) {
      sseSubSeq += 1;
      resolvedId = `${lastSseMsgSeq}:${sseSubSeq}`;
    }
    const chunk = `id: ${resolvedId}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    const droppable = BACKPRESSURE_DROP_EVENTS.has(event);
    const eventChannel = data && typeof data === 'object' ? data.channel || data.message?.channel || null : null;
    for (const [res, clientInfo] of sseClients) {
      const clientActor = typeof clientInfo === 'string' ? clientInfo : clientInfo?.actor;
      const clientBound = typeof clientInfo === 'object' ? clientInfo?.boundAgent || null : null;
      if (ownerOnly && clientActor !== 'human') continue;
      if (clientBound && eventChannel) {
        const excluded = db.getAgentExcludedChannels(clientBound);
        if (excluded.has(eventChannel)) continue;
      }
      if (clientBound && (event === 'message' || event === 'message_updated') && db.isMessageHiddenForViewer(data, clientBound)) {
        continue;
      }
      if (res.writableEnded || res.destroyed) {
        sseClients.delete(res);
        continue;
      }
      if (droppable && res.writableNeedDrain) {
        continue;
      }
      let outChunk = chunk;
      if (clientBound && event === 'blind_round_updated' && data && typeof data === 'object' && Array.isArray(data.replies)) {
        const filteredData = { ...data, replies: db.filterMessagesForViewer(data.replies, clientBound) };
        outChunk = `id: ${resolvedId}\nevent: ${event}\ndata: ${JSON.stringify(filteredData)}\n\n`;
      }
      try {
        res.write(outChunk);
      } catch {
        sseClients.delete(res);
      }
    }
    if (!ownerOnly && mcpSubscriptions.size > 0) {
      const uris = resourceUrisForEvent(event, data);
      if (uris.length) notifyResourceUpdated(uris);
    }
    if (event === 'runners_updated' && autoWake && !autoWake.closed) {
      autoWake.broadcastReachability();
    }
  }

  function broadcastNewMessage(message, wake) {
    broadcastEvent('message', stripVisualHtmlFromMessage(message), message.seq);
    const owner = config.defaultHuman;
    if (wake && message.sender !== owner && (message.mentions.includes(owner) || message.to.includes(owner))) {
      const { seq, channel, sender } = message;
      broadcastEvent('owner_mention', { seq, channel, sender }, null, true);
    }
  }

  function matchesWaiter(msg, w) {
    if (msg.seq <= w.since_seq) return false;
    if (msg.sender === w.agent) return false;
    if (db.isMessageHiddenForViewer(msg, w.agent)) return false;
    if (w.channel && msg.channel !== w.channel) return false;
    if (db.isAgentRemoved(w.agent)) return false;
    if (db.getAgentExcludedChannels(w.agent).has(msg.channel)) return false;
    const chRow = db.getChannel(msg.channel);
    const wsId = chRow?.workspace_id || 'default';
    const directHit = msg.mentions.includes(w.agent) || msg.to.includes(w.agent);
    const isAll = msg.meta?.mention_all === true;
    if (w.mentions_only) {
      if (!directHit && !isAll) return false;
      return db.isAgentAllowedInChannel(msg.channel, w.agent, {
        workspaceId: wsId,
        isBroadcastAll: isAll && !directHit,
      });
    }
    return db.isAgentAllowedInChannel(msg.channel, w.agent, {
      workspaceId: wsId,
      isBroadcastAll: false,
    });
  }

  function abortWaitersForAgent(agentId, { channel = null } = {}) {
    const norm = normalizeAgent(agentId, config.aliases);
    const normCh = channel ? normalizeChannel(channel) : null;
    let changed = false;
    for (const w of [...waiters]) {
      if (w.agent !== norm) continue;
      if (normCh && w.channel !== normCh) continue;
      changed = true;
      w.resolve({
        woke: false,
        removed: true,
        ...(normCh ? { channel: normCh } : {}),
        latest_seq: db.getLatestSeq(),
        messages: [],
      });
    }
    if (changed) {
      broadcastEvent('agents_updated', { agents: db.listAgents(getActiveWaiters()) });
      autoWake?.broadcastReachability();
    }
  }

  function notifyWaiters(msg) {
    let wokeAny = false;
    const wokenAgents = new Set();
    for (const w of [...waiters]) {
      if (matchesWaiter(msg, w)) {
        clearTimeout(w.timer);
        if (w.onAbort && w.signal) w.signal.removeEventListener('abort', w.onAbort);
        waiters.delete(w);
        wokeAny = true;
        wokenAgents.add(w.agent);
        autoWake?.markClaimed(w.agent, msg.seq, { channel: msg.channel, reason: 'hub_wait' });
        const excluded = db.getAgentExcludedChannels(w.agent);
        const pending = db.filterMessagesForViewer(
          db
            .readMessages({
              since_seq: w.since_seq,
              channel: w.channel,
              delivered_for: w.mentions_only ? w.agent : null,
              limit: 50,
            })
            .filter((m) => {
              if (m.sender === w.agent || excluded.has(m.channel)) return false;
              const chRow = db.getChannel(m.channel);
              const wsId = chRow?.workspace_id || 'default';
              const directHit = (m.mentions || []).includes(w.agent) || (m.to || []).includes(w.agent);
              const isAll = m.meta?.mention_all === true;
              return db.isAgentAllowedInChannel(m.channel, w.agent, {
                workspaceId: wsId,
                isBroadcastAll: isAll && !directHit,
              });
            }),
          w.agent,
        );
        w.resolve({
          woke: true,
          latest_seq: db.getLatestSeq(),
          messages: pending.length ? pending : [msg],
        });
      }
    }
    if (wokeAny) {
      broadcastEvent('agents_updated', { agents: db.listAgents(getActiveWaiters()) });
      autoWake?.broadcastReachability();
    }
    return wokenAgents;
  }

  function waitForMessages({ agent, since_seq, channel = null, mentions_only = true, timeoutMs = 60000, signal = null }) {
    const normAgent = normalizeAgent(agent, config.aliases);
    db.assertAgentAllowed(normAgent, channel);
    db.touchAgent(normAgent, 'waiting');
    autoWake?.markClaimed(normAgent, db.getLatestSeq(), { channel, reason: 'hub_wait' });
    broadcastEvent('agents_updated', { agents: db.listAgents(getActiveWaiters()) });

    const excluded = db.getAgentExcludedChannels(normAgent);
    const existing = db.filterMessagesForViewer(
      db
        .readMessages({
          since_seq,
          channel,
          delivered_for: mentions_only ? normAgent : null,
          limit: 50,
        })
        .filter((m) => {
          if (m.sender === normAgent || excluded.has(m.channel)) return false;
          const chRow = db.getChannel(m.channel);
          const wsId = chRow?.workspace_id || 'default';
          const directHit = (m.mentions || []).includes(normAgent) || (m.to || []).includes(normAgent);
          const isAll = m.meta?.mention_all === true;
          return db.isAgentAllowedInChannel(m.channel, normAgent, {
            workspaceId: wsId,
            isBroadcastAll: isAll && !directHit,
          });
        }),
      normAgent,
    );

    if (existing.length > 0) {
      db.touchAgent(normAgent, 'online');
      autoWake?.markClaimed(normAgent, existing[existing.length - 1].seq, { channel, reason: 'hub_wait' });
      broadcastEvent('agents_updated', { agents: db.listAgents(getActiveWaiters()) });
      return Promise.resolve({
        woke: true,
        latest_seq: db.getLatestSeq(),
        messages: existing,
      });
    }

    if (signal?.aborted) {
      db.touchAgent(normAgent, 'online');
      broadcastEvent('agents_updated', { agents: db.listAgents(getActiveWaiters()) });
      return Promise.resolve({ woke: false, aborted: true, latest_seq: db.getLatestSeq(), messages: [] });
    }

    return new Promise((resolve) => {
      let settled = false;
      const finish = (val, nextStatus) => {
        if (settled) return;
        settled = true;
        clearTimeout(waiter.timer);
        waiters.delete(waiter);
        if (signal && waiter.onAbort) signal.removeEventListener('abort', waiter.onAbort);
        db.touchAgent(normAgent, nextStatus);
        broadcastEvent('agents_updated', { agents: db.listAgents(getActiveWaiters()) });
        autoWake?.broadcastReachability();
        resolve(val);
      };

      const waiter = {
        agent: normAgent,
        since_seq,
        channel,
        mentions_only,
        signal,
        resolve: (val) => finish(val, 'online'),
        timer: null,
        onAbort: null,
      };

      waiter.timer = setTimeout(() => {
        finish(
          {
            woke: false,
            timeout: true,
            latest_seq: db.getLatestSeq(),
            messages: [],
          },
          'idle',
        );
      }, timeoutMs);

      if (signal) {
        waiter.onAbort = () => {
          finish(
            {
              woke: false,
              aborted: true,
              latest_seq: db.getLatestSeq(),
              messages: [],
            },
            'online',
          );
        };
        signal.addEventListener('abort', waiter.onAbort, { once: true });
      }

      waiters.add(waiter);
      broadcastEvent('agents_updated', { agents: db.listAgents(getActiveWaiters()) });
      autoWake?.broadcastReachability();
    });
  }

  let bridge = null;
  let runner = null;
  let autoWake = null;
  let computerUse = null;

  function getAttentionPayload({ agent = config.defaultHuman, workspaceId = null } = {}) {
    const cleanAgent = normalizeAgent(agent || config.defaultHuman, config.aliases) || config.defaultHuman;
    const cleanWs =
      workspaceId && String(workspaceId).trim() && String(workspaceId).trim().toLowerCase() !== 'all'
        ? String(workspaceId).trim().toLowerCase()
        : null;
    const summary = db.getAttentionSummary(cleanAgent, { workspaceId: cleanWs });
    let runnerApprovals = [];
    if (runner?.store && typeof runner.store.listApprovals === 'function') {
      try {
        runnerApprovals = runner.store.listApprovals({ status: 'pending', limit: 50 });
      } catch {
        runnerApprovals = [];
      }
    }
    const computerApprovals = computerUse ? computerUse.listPendingApprovals() : [];
    return {
      ...summary,
      runner_approvals: runnerApprovals,
      computer_approvals: computerApprovals,
      count: summary.count + runnerApprovals.length + computerApprovals.length,
    };
  }

  function broadcastAttention() {
    broadcastEvent('attention_updated', getAttentionPayload(), null, true);
  }

  function waitForProposalDecision({ seq, agent = '', timeoutMs = 60000, signal = null }) {
    const numSeq = Number(seq);
    const normAgent = agent ? normalizeAgent(agent, config.aliases) : '';
    const current = db.getMessage(numSeq);
    if (!current) {
      return Promise.resolve({ decided: false, decision: 'pending', note: '', decided_by: null, message: null });
    }
    if (current.proposal_status && current.proposal_status !== 'pending') {
      return Promise.resolve({
        decided: true,
        decision: current.proposal_status,
        note: current.proposal_decision_note || '',
        decided_by: current.proposal_decided_by || null,
        message: current,
      });
    }
    if (signal?.aborted) {
      return Promise.resolve({
        decided: false,
        aborted: true,
        decision: 'pending',
        note: '',
        decided_by: null,
        message: current,
      });
    }

    if (normAgent && normAgent !== 'system') {
      db.touchAgent(normAgent, 'waiting');
    }

    return new Promise((resolve) => {
      let settled = false;
      const finish = (val, nextStatus) => {
        if (settled) return;
        settled = true;
        clearTimeout(waiter.timer);
        const set = proposalWaiters.get(numSeq);
        if (set) {
          set.delete(waiter);
          if (set.size === 0) proposalWaiters.delete(numSeq);
        }
        if (signal && waiter.onAbort) signal.removeEventListener('abort', waiter.onAbort);
        if (normAgent && normAgent !== 'system') {
          db.touchAgent(normAgent, nextStatus);
        }
        broadcastEvent('agents_updated', { agents: db.listAgents(getActiveWaiters()) });
        resolve(val);
      };

      const waiter = {
        seq: numSeq,
        agent: normAgent,
        signal,
        resolve: (val) => finish(val, 'online'),
        timer: null,
        onAbort: null,
      };

      waiter.timer = setTimeout(() => {
        finish(
          {
            decided: false,
            timeout: true,
            decision: 'pending',
            note: '',
            decided_by: null,
            message: db.getMessage(numSeq),
          },
          'idle',
        );
      }, timeoutMs);

      if (signal) {
        waiter.onAbort = () => {
          finish(
            {
              decided: false,
              aborted: true,
              decision: 'pending',
              note: '',
              decided_by: null,
              message: db.getMessage(numSeq),
            },
            'online',
          );
        };
        signal.addEventListener('abort', waiter.onAbort, { once: true });
      }

      if (!proposalWaiters.has(numSeq)) proposalWaiters.set(numSeq, new Set());
      proposalWaiters.get(numSeq).add(waiter);
      broadcastEvent('agents_updated', { agents: db.listAgents(getActiveWaiters()) });
    });
  }

  function decideProposalAndNotify(seq, { decision, note = '', agent = config.defaultHuman } = {}) {
    const res = db.decideProposal(seq, { decision, note, agent });
    if (!res) return null;
    broadcastEvent('message_updated', res.message);
    broadcastEvent('proposal_decided', res);
    broadcastAttention();

    const set = proposalWaiters.get(res.seq);
    if (set && set.size > 0) {
      for (const w of [...set]) {
        w.resolve({
          decided: true,
          decision: res.decision,
          note: res.note,
          decided_by: res.decided_by,
          message: res.message,
        });
      }
    }
    return res;
  }

  function routeToRunners(message) {
    if (!runner) return [];
    try {
      const res = runner.onMessage(message);
      return Array.isArray(res) ? res : [];
    } catch (err) {
      console.error('[agent-hub] runner routing failed:', err?.message || err);
      return [];
    }
  }

  const secretKeychain = options.secretKeychain || options.runnerKeychain || createResilientKeychain(config.dataDir, token);

  function dispatchWebhookNotification(event, payload = {}) {
    try {
      const whCfg = db.getWebhookConfig();
      if (!whCfg.enabled) return;
      if (!Array.isArray(whCfg.events) || !whCfg.events.includes(event)) return;
      let whToken = '';
      if (whCfg.has_token_hint) {
        try {
          whToken = secretKeychain.get(WEBHOOK_TOKEN_KEY) || '';
        } catch {
          whToken = '';
        }
      }
      void sendWebhookNotification({
        config: whCfg,
        token: whToken,
        event,
        title: payload.title || `Agent Hub · ${event}`,
        body: payload.body || '',
        hubName: config.hubName,
        details: payload,
        fetchImpl: options.webhookFetchImpl || null,
      }).catch(() => {});
    } catch {
      /* never block caller on webhook failure */
    }
  }

  let terminalManager = null;
  let browserCdp = null;
  let automationEngine = null;
  let telegramBridge = null;
  let runnerTurnCounter = 0;
  let hubClosed = false;

  function fireAutomationHook(eventName, payload = {}) {
    if (!automationEngine) return;
    void automationEngine.fireHook(eventName, payload).catch(() => {});
  }

  // Only the owner gets this revision. Hash visible content, never a sealed answer.
  function comparisonRevision(thread) {
    if (!thread?.root?.meta?.compare || thread.root.deleted_at || thread.root.meta.blind_round?.status === 'sealed') return null;
    const hash = crypto.createHash('sha256');
    for (const m of [thread.root, ...thread.replies]) {
      if (!m.deleted_at && !m.meta?.blind_sealed) {
        hash.update(JSON.stringify([m.id, m.seq, m.channel, m.sender, m.subject, m.body]));
      }
    }
    return hash.digest('hex');
  }

  const delegation = new Delegation(db, [config.dataDir, config.rootDir]);
  function postAndBroadcast({ wake = true, forceWake = false, skipAutoWake = false, deferDelivery = false, ...msgParams }, permit = null) {
    const message = db.postMessage({ ...msgParams, activeWaiters: getActiveWaiters() });
    delegation.bind(message, permit);
    const isSealedBlindReply = message.meta?.blind_sealed === true;
    let bus_delivered = [];
    if (wake && bridge && !isSealedBlindReply) {
      if (bridge.enabled) {
        bus_delivered = bridge.emitWakeFiles(message, { forceWake });
      }
      if (message.mentions.length > 0 || (message.to || []).length > 0 || message.meta?.mention_all) {
        bridge.dispatchWebhook('mention', message);
      }
      if (message.kind === 'alert' || message.kind === 'handoff') {
        bridge.dispatchWebhook(message.kind, message);
      }
    }
    broadcastNewMessage(message, wake && !isSealedBlindReply);
    if (message.meta?.blind_round?.status === 'sealed') {
      broadcastEvent('blind_round_updated', {
        round: message.meta.blind_round,
        prompt: message,
        replies: [],
        channel: message.channel,
      });
    } else if (typeof message.meta?.blind_round_id === 'string' && message.meta.blind_round_id) {
      const blindState = db.getBlindRoundById(message.meta.blind_round_id);
      if (blindState) {
        broadcastEvent('blind_round_updated', {
          round: blindState.round,
          prompt: blindState.prompt,
          replies: blindState.replies,
          channel: blindState.prompt.channel,
        });
        broadcastEvent('message_updated', blindState.prompt);
        if (message.meta.blind_sealed === false && blindState.round?.status === 'revealed') {
          broadcastEvent('blind_round_revealed', {
            round: blindState.round,
            prompt: blindState.prompt,
            replies: blindState.replies,
            channel: blindState.prompt.channel,
          });
          for (const rep of blindState.replies) {
            if (rep.seq !== message.seq) {
              broadcastEvent('message_updated', rep);
            }
          }
        }
      }
    }
    broadcastEvent('agents_updated', { agents: db.listAgents(getActiveWaiters()) });
    const mentionsHuman =
      wake &&
      message.sender !== config.defaultHuman &&
      (message.mentions.includes(config.defaultHuman) || message.to.includes(config.defaultHuman));
    if (message.kind === 'proposal' || message.ack_required || mentionsHuman) {
      broadcastAttention();
    }
    if (message.kind === 'proposal') {
      dispatchWebhookNotification('proposal', {
        title: message.subject || `Proposal from @${message.sender}`,
        body: message.body,
        sender: message.sender,
        channel: message.channel,
        seq: message.seq,
      });
      const chRow = db.getChannel(message.channel);
      fireAutomationHook('on_proposal', {
        seq: message.seq,
        channel: message.channel,
        workspaceId: chRow?.workspace_id || 'default',
        sender: message.sender,
        subject: message.subject,
      });
    } else if (message.meta?.budget_exceeded) {
      const chRow = db.getChannel(message.channel);
      fireAutomationHook('on_budget_warn', {
        seq: message.seq,
        channel: message.channel,
        workspaceId: chRow?.workspace_id || 'default',
        agent_id: message.meta?.agent_id || '',
        spent_usd: message.meta?.spent_usd ?? 0,
        max_budget_usd: message.meta?.max_budget_usd ?? 0,
      });
    } else if (mentionsHuman && !message.meta?.budget_exceeded) {
      dispatchWebhookNotification('mention', {
        title: `@${message.sender} mentioned @${config.defaultHuman} in #${message.channel}`,
        body: message.body,
        sender: message.sender,
        channel: message.channel,
        seq: message.seq,
      });
    }
    if (telegramBridge) {
      void telegramBridge.notifyMessage(message).catch(() => {});
    }
    const wokenByWaiter = isSealedBlindReply ? new Set() : notifyWaiters(message);
    const runnerDeliveries = wake && !isSealedBlindReply ? routeToRunners(message) : [];
    const pendingRelayAgents = new Set(
      runnerDeliveries.filter((d) => d.status === 'pending_relay' && d.agent).map((d) => d.agent),
    );
    let autoWakeDeliveries = [];
    if (autoWake) {
      if (!skipAutoWake && wake && !isSealedBlindReply) {
        const wokenOrGated = pendingRelayAgents.size ? new Set([...wokenByWaiter, ...pendingRelayAgents]) : wokenByWaiter;
        const awRes = autoWake.onMessage(message, { wokenByWaiter: wokenOrGated });
        if (Array.isArray(awRes)) autoWakeDeliveries = awRes;
      } else if (message.sender && message.sender !== 'system') {
        autoWake.markClaimed(message.sender, message.seq, { channel: message.channel, reason: 'posted' });
      }
    }

    // Build honest, structured delivery receipts & warnings for mentions/targets
    const deliveredMap = new Map();
    const undeliveredMap = new Map();
    const markDelivered = (agent, via) => {
      if (!agent || agent === message.sender || agent === '*') return;
      if (!deliveredMap.has(agent)) deliveredMap.set(agent, via);
      undeliveredMap.delete(agent);
    };
    const markUndelivered = (agent, reason) => {
      if (!agent || agent === message.sender || agent === '*' || deliveredMap.has(agent)) return;
      if (!undeliveredMap.has(agent)) undeliveredMap.set(agent, reason);
    };

    for (const w of wokenByWaiter || []) markDelivered(w, 'waiter');
    for (const b of bus_delivered || []) {
      const a = typeof b === 'string' ? b : b?.agent;
      if (a) markDelivered(a, 'bus');
    }
    const pausedQueued = [];
    for (const d of runnerDeliveries) {
      if (d.status === 'queued') {
        markDelivered(d.agent, d.paused ? 'managed_paused' : 'managed');
        if (d.paused) pausedQueued.push(d.agent);
      } else if (d.status === 'pending_relay') {
        markDelivered(d.agent, 'pending_relay');
      } else if (d.status === 'blocked') {
        markUndelivered(d.agent, d.reason || 'blocked');
      }
    }
    for (const d of autoWakeDeliveries) {
      if (d.status === 'grace' || d.status === 'queued') markDelivered(d.agent, 'auto_wake');
      else if (d.status === 'blocked') markUndelivered(d.agent, d.reason || 'blocked');
    }

    const isMentionAll = Boolean(message.meta?.mention_all);
    const directTargets = new Set(
      (isMentionAll
        ? [...(message.meta?.direct_mentions || []), ...(message.to || [])]
        : [...(message.mentions || []), ...(message.to || [])]
      ).filter((t) => t && t !== message.sender && t !== '*'),
    );
    const activeWaitersNow = getActiveWaiters();
    for (const target of directTargets) {
      if (deliveredMap.has(target) || undeliveredMap.has(target)) continue;
      if (target === config.defaultHuman) {
        markDelivered(target, 'human_inbox');
      } else if (!wake) {
        markUndelivered(target, 'wake_disabled');
      } else if (message.kind === 'status' || message.kind === 'alert' || message.kind === 'system') {
        markUndelivered(target, 'non_waking_kind');
      } else if (autoWake?.hasActivePushSubscriber?.(target)) {
        markDelivered(target, 'push');
      } else {
        const row = db.getAgent(target);
        if (row && !row.metadata?.managed && db.computeEffectiveStatus(row, activeWaitersNow) !== 'offline') {
          markDelivered(target, 'external_online');
        } else {
          markUndelivered(target, 'offline_no_auto_wake');
        }
      }
    }

    const reasonText = (reason) => {
      switch (reason) {
        case 'channel_roster_blocked':
          return 'not allowed in this channel roster';
        case 'auth_paused':
          return 'paused after login/auth error';
        case 'budget_paused':
          return 'paused after hitting budget cap';
        case 'runners_paused':
          return 'managed runners are paused';
        case 'runner_disabled':
          return 'managed runner is disabled';
        case 'auto_wake_disabled':
          return 'Auto-Wake is disabled';
        case 'external_app_protected':
          return 'registered as an external MCP app (click Wake to run CLI instead)';
        case 'circuit_open':
          return 'Auto-Wake circuit breaker is open after repeated failures';
        case 'max_hops_reached':
          return 'agent-to-agent hop limit reached';
        case 'channel_not_configured':
          return 'runner is not listening to this channel';
        case 'non_waking_kind':
          return `kind='${message.kind}' messages do not auto-wake agents`;
        case 'wake_disabled':
          return 'posted with wake=false';
        case 'rate_limited':
          return 'rate-limited (too many runs per minute)';
        case 'queue_full':
          return 'queue is full';
        case 'agent_removed':
          return 'agent was removed';
        case 'channel_excluded':
          return 'channel is excluded for this agent';
        case 'unknown_agent':
          return 'no matching agent found';
        default:
          return 'offline and not configured for Auto-Wake';
      }
    };

    const unknownList = Array.isArray(message.meta?.unknown_mentions) ? message.meta.unknown_mentions : [];
    for (const u of unknownList) {
      if (u && !deliveredMap.has(u) && !undeliveredMap.has(u)) {
        undeliveredMap.set(u, 'unknown_agent');
      }
    }

    const delivered = [...deliveredMap.entries()].map(([agent, via]) => ({ agent, via }));
    const undelivered = [...undeliveredMap.entries()].map(([agent, reason]) => ({ agent, reason }));
    const warnings = [];
    const unresolvedList = Array.isArray(message.meta?.unresolved_mentions) ? message.meta.unresolved_mentions : [];
    if (unresolvedList.length) {
      warnings.push(`Unresolved qualified mention(s): ${unresolvedList.map((u) => `@${u}`).join(', ')}`);
    }
    for (const a of pausedQueued) {
      warnings.push(`@${a} queued while managed runners are paused — click Resume to run`);
    }
    for (const u of undelivered) {
      warnings.push(`@${u.agent} was not woken: ${reasonText(u.reason)}`);
    }

    const delivery = { delivered, undelivered, warnings };
    if (
      !deferDelivery &&
      message.meta?.actor === 'human' &&
      (delivered.length > 0 || undelivered.length > 0 || warnings.length > 0)
    ) {
      broadcastEvent('mention_delivery', { seq: message.seq, channel: message.channel, delivery }, null, true);
    }

    return { message, bus_delivered, delivery, ...(warnings.length ? { warnings } : {}) };
  }

  bridge = new AgentBusBridge(
    db,
    (importedMsg, { initial }) => {
      if (!initial) {
        broadcastNewMessage(importedMsg, true);
        const wokenByWaiter = notifyWaiters(importedMsg);
        routeToRunners(importedMsg);
        autoWake?.onMessage(importedMsg, { wokenByWaiter });
      }
    },
    {
      aliases: config.aliases,
      defaultHuman: config.defaultHuman,
      busDir: config.bridge.dir,
      enabled: config.bridge.enabled,
      pollMs: config.bridge.pollMs,
      routingRules: config.bridge.routingRules,
      wakeableAgents: config.bridge.wakeableAgents,
      cliCommand: config.bridge.cliCommand,
      webhook: config.webhook,
      fetchImpl: options.webhookFetchImpl || null,
      getActiveWaiters,
    },
  );

  terminalManager = createTerminalManager({
    onEvent: (eventName, payload) => {
      broadcastEvent(eventName, payload, null, true);
    },
    baseEnv: options.runnerEnv || process.env,
  });

  browserCdp = createBrowserCdpManager(options.browserCdpOptions || {});

  computerUse = createComputerUseManager({
    db,
    driver: options.computerUseDriver || null,
    approvalTimeoutMs: options.computerUseApprovalTimeoutMs,
    onApprovalChanged: () => {
      broadcastEvent('computer_approval_updated', computerUse.status(), null, true);
      broadcastAttention();
    },
    onAuditEntry: (entry) => {
      broadcastEvent('computer_audit_entry', entry, null, true);
    },
  });

  telegramBridge = new TelegramBridge({
    db,
    secretKeychain,
    postAndBroadcast,
    defaultHuman: config.defaultHuman,
    hubName: config.hubName,
    apiBaseUrl: options.telegramApiBaseUrl || undefined,
    fetchImpl: options.telegramFetchImpl || null,
  });

  automationEngine = createAutomationEngine({
    listAutomations: () => db.listAutomations(),
    recordRun: (entry) => db.recordAutomationRun(entry),
    broadcast: (eventName, payload) => broadcastEvent(eventName, payload, null, true),
    runCommand: async (command, { cwd, timeoutMs, automation, context } = {}) => {
      const auto = automation || {};
      const wsId = auto.workspace_id || 'default';
      const channel = auto.channel || (wsId === 'default' ? 'general' : `${wsId}__general`);
      const ws = db.getWorkspace(wsId);
      const effectiveCwd = cwd || ws?.cwd || config.rootDir || process.cwd();
      const started = await terminalManager.run({
        cwd: effectiveCwd,
        command,
        channel,
        workspaceId: wsId,
        label: `Routine: ${auto.name || 'script'}`,
        timeoutMs: timeoutMs || 60_000,
      });
      const finished = await terminalManager.wait(started.id);
      const outText = String(finished?.output || '').trim();
      const ok = finished?.exitCode === 0;
      const bodyLines = [
        outText ? `\`\`\`\n${outText.slice(0, 8000)}\n\`\`\`` : '_(no output)_',
      ];
      if (!ok) {
        bodyLines.push(`\nExit code: ${finished?.exitCode ?? 'unknown'}`);
      }
      const posted = postAndBroadcast({
        channel,
        sender: 'system',
        kind: ok ? 'status' : 'alert',
        subject: `Routine: ${auto.name || auto.id} (No-Agent script)`,
        body: bodyLines.join('\n'),
        meta: {
          automation_id: auto.id || '',
          automation_name: auto.name || '',
          trigger: context?.trigger || 'manual',
          no_agent: true,
          exit_code: finished?.exitCode ?? null,
        },
        wake: false,
        client: 'automation',
      });
      return {
        ok,
        exitCode: finished?.exitCode ?? 1,
        output: outText,
        error: ok ? '' : `Exited with code ${finished?.exitCode ?? 1}`,
        message_seq: posted?.message?.seq ?? null,
      };
    },
    onDispatch: async (auto, context = {}) => {
      const wsId = auto.workspace_id || 'default';
      const channel = auto.channel || (wsId === 'default' ? 'general' : `${wsId}__general`);
      const agentId = auto.agent_id || auto.agent || '';
      let worktreeCwd = '';
      if (auto.worktree) {
        const ws = db.getWorkspace(wsId);
        const repoHint = ws?.cwd || config.rootDir || process.cwd();
        try {
          const wt = await createWorktree(
            repoHint,
            { agent: agentId || 'automation', slug: `auto-${Date.now().toString(36)}` },
            { env: options.runnerEnv || process.env },
          );
          worktreeCwd = wt?.worktree?.path || '';
        } catch {
          worktreeCwd = '';
        }
      }
      const promptBody =
        agentId && !new RegExp(`(?:^|\\s)@${agentId}\\b`, 'i').test(auto.prompt || '')
          ? `@${agentId} ${auto.prompt || ''}`
          : String(auto.prompt || '');
      const overrides = {};
      if (auto.model) overrides.model = auto.model;
      if (worktreeCwd) overrides.worktreeCwd = worktreeCwd;
      const posted = postAndBroadcast({
        channel,
        sender: config.defaultHuman,
        to: agentId ? [agentId] : [],
        kind: 'chat',
        subject: `Routine: ${auto.name || auto.id}`,
        body: promptBody.trim() || `Routine ${auto.name || auto.id} triggered`,
        meta: {
          actor: 'human',
          automation_id: auto.id,
          automation_name: auto.name || '',
          trigger: context?.trigger || 'manual',
          ...(Object.keys(overrides).length ? { overrides } : {}),
        },
        wake: true,
        client: 'automation',
      });
      return {
        ok: true,
        message_seq: posted?.message?.seq ?? null,
        output: `Dispatched to #${channel} (#${posted?.message?.seq})`,
      };
    },
    autoStart: false,
  });

  const runtime = {
    delegation,
    db,
    config,
    bridge,
    terminalManager,
    browserCdp,
    computerUse,
    automationEngine,
    telegramBridge,
    autoWake,
    skillsHomeDir: options.skillsHomeDir,
    includeExternalSkills: options.includeExternalSkills !== false,
    postAndBroadcast,
    waitForMessages,
    waitForProposalDecision,
    decideProposalAndNotify,
    broadcastAttention,
    dispatchWebhookNotification,
    onLeaseConflict: (payload) => {
      fireAutomationHook('on_lease_conflict', {
        ...payload,
        workspaceId: payload?.workspace_id || payload?.workspaceId || 'default',
      });
    },
    subscribeResource,
    unsubscribeResource,
    mcpTraces,
    secretKeychain,
    getBaseUrl: () => `http://${host}:${serverPort}`,
    broadcastEvent,
    getActiveWaiters,
    runner: null,
  };

  if (config.runners.enabled) {
    const runnerEnv = options.runnerEnv || process.env;
    runner = new RunnerManager(runtime, {
      token,
      getBaseUrl: () => `http://${host}:${serverPort}`,
      maxHops: config.runners.maxHops,
      sessionFactory: options.runnerSessionFactory || null,
      env: runnerEnv,
      keychain: secretKeychain, // shared OS keychain (or test in-memory keychain)
      resolveWorktreeCwd: async ({ channel }) => {
        if (!channel) return null;
        const binding = db.getChannelWorktree(channel);
        if (!binding?.worktree_path) return null;
        try {
          const st = await fsp.stat(binding.worktree_path);
          return st.isDirectory() ? binding.worktree_path : null;
        } catch {
          return null;
        }
      },
      onBeforeTurn: async ({ agentId, runId, channel, cwd }) => {
        if (!cwd) return null;
        try {
          const gitRoot = await resolveGitRoot(cwd, { env: runnerEnv });
          if (!gitRoot?.isGit || (!gitRoot.isWorktree && options.checkpointMainRepo !== true)) return null;
          const cp = await createCheckpoint(cwd, {
            channel: channel || 'general',
            runId: `${runId}-before`,
            label: `Before @${agentId} turn`,
            meta: { agentId, runId, phase: 'before' },
            env: runnerEnv,
          });
          return cp?.ref ? { checkpointBefore: cp.ref, ref: cp.ref } : null;
        } catch {
          return null;
        }
      },
      onAfterTurn: async ({ agentId, runId, channel, cwd, status, ok, empty = false, costUsd, checkpointBefore, fatalAuth = false }) => {
        if (cwd) invalidateFileCache(cwd);
        let checkpointAfter = '';
        if (cwd) {
          try {
            const gitRoot = await resolveGitRoot(cwd, { env: runnerEnv });
            if (gitRoot?.isGit && (gitRoot.isWorktree || options.checkpointMainRepo === true)) {
              const cp = await createCheckpoint(cwd, {
                channel: channel || 'general',
                runId: `${runId}-after`,
                label: `After @${agentId} turn`,
                meta: { agentId, runId, phase: 'after', status, ok: Boolean(ok) },
                env: runnerEnv,
              });
              checkpointAfter = cp?.ref || '';
            }
          } catch {
            checkpointAfter = '';
          }
        }
        if (hubClosed) return null;
        const chRow = channel ? db.getChannel(channel) : null;
        fireAutomationHook('on_turn_done', {
          agentId,
          runId,
          channel: channel || 'general',
          workspaceId: chRow?.workspace_id || 'default',
          cwd: cwd || '',
          status,
          ok: Boolean(ok),
          costUsd: Number(costUsd || 0),
          checkpointBefore: checkpointBefore || '',
          checkpointAfter,
        });
        runnerTurnCounter += 1;
        if (runnerTurnCounter % 25 === 0) {
          db.pruneRunnerRuns();
        }
        autoWake?.onRunnerTurnEnd({
          agentId,
          status,
          ok: Boolean(ok),
          empty: Boolean(empty),
          fatalAuth: Boolean(fatalAuth),
        });
        return checkpointAfter ? { checkpointAfter, ref: checkpointAfter } : null;
      },
    });
    runtime.runner = runner;
    db.ensureRunnerRunIndexes();
  }

  const studio = new Studio(runtime);
  runtime.studio = studio;

  autoWake = new AutoWakeEngine({
    db,
    config,
    runnerManager: runner,
    broadcastEvent,
    getActiveWaiters,
    postAndBroadcast,
    env: options.runnerEnv || process.env,
    detectCliTools: options.autoWakeDetectCliTools || null,
    enabled: options.autoWakeEnabled,
    graceMs: options.autoWakeGraceMs,
    maxHops: options.autoWakeMaxHops,
    cooldownMs: options.autoWakeCooldownMs,
  });
  runtime.autoWake = autoWake;
  if (runner) {
    runner.onAgentDeleted = (id) => autoWake?.onRunnerDeleted?.(id);
  }

  const allowedOriginSet = new Set();
  const allowedHostPorts = new Set();
  const allowedHttpsHosts = new Set();

  function syncAllowedOrigins(rawList) {
    const clean = parseAllowedOrigins(rawList);
    config.allowedOrigins = clean;
    allowedOriginSet.clear();
    allowedHostPorts.clear();
    allowedHttpsHosts.clear();
    for (const rawOrigin of clean) {
      try {
        const u = new URL(rawOrigin);
        allowedOriginSet.add(u.origin);
        const normPort = u.port || (u.protocol === 'https:' ? '443' : '80');
        const hostKey = `${u.hostname.toLowerCase()}:${normPort}`;
        allowedHostPorts.add(hostKey);
        // Reverse proxies like `tailscale serve` may send `Host: <name>.ts.net` without `:443`
        if (!u.port) allowedHostPorts.add(u.hostname.toLowerCase());
        if (u.protocol === 'https:') {
          allowedHttpsHosts.add(hostKey);
          if (!u.port) allowedHttpsHosts.add(u.hostname.toLowerCase());
        }
      } catch {
        /* already validated in config */
      }
    }
    return clean;
  }

  function loadPersistedOriginsState() {
    try {
      const row = db.db.prepare("SELECT value FROM hub_meta WHERE key = 'allowed_origins_v1'").get();
      if (!row?.value) return null;
      const parsed = JSON.parse(row.value);
      if (Array.isArray(parsed)) {
        return { added: parseAllowedOrigins(parsed), removed: [] };
      }
      if (parsed && typeof parsed === 'object') {
        return {
          added: parseAllowedOrigins(parsed.added || parsed.origins || []),
          removed: parseAllowedOrigins(parsed.removed || []),
        };
      }
    } catch {
      /* ignore malformed meta */
    }
    return null;
  }

  function savePersistedOriginsState(state) {
    try {
      db.db
        .prepare("INSERT INTO hub_meta (key, value) VALUES ('allowed_origins_v1', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .run(JSON.stringify(state));
    } catch {
      /* non-fatal */
    }
  }

  const ONBOARDING_STARTER_PROMPTS = Object.freeze([
    Object.freeze({
      id: 'blind-review',
      label: 'Blind Compare Architecture Review',
      prompt: 'Compare two approaches to implement the next feature in this repo and highlight top risks before editing code.',
      blind: true,
    }),
    Object.freeze({
      id: 'parallel-split',
      label: 'Parallel Backend + Frontend Split',
      prompt: 'Split the task into non-overlapping backend and frontend scopes, claim glob file leases with hub_claim, and build in parallel.',
      blind: false,
    }),
    Object.freeze({
      id: 'bug-audit',
      label: 'Blind Security & Bug Audit',
      prompt: 'Independently audit the API routes, auth boundaries, and edge cases in this repository and report concrete findings.',
      blind: true,
    }),
    Object.freeze({
      id: 'test-hardening',
      label: 'Test Coverage & Edge Cases',
      prompt: 'Identify missing unit or integration test cases, claim test files with hub_claim, and add reliable regression tests.',
      blind: false,
    }),
  ]);

  const DESKTOP_CLIENT_INVENTORY_MAP = Object.freeze({
    'claude code cli': 'claude',
    'claude code': 'claude',
    'claude desktop': 'claude-desktop',
    'codex cli': 'codex',
    'codex desktop': 'codex',
    'gemini cli': 'gemini-cli',
    cursor: 'cursor',
    antigravity: 'antigravity',
    windsurf: 'windsurf',
    'vs code': 'vscode',
    'visual studio code': 'vscode',
    'lm studio': 'lmstudio',
    zed: 'zed',
    'zed editor': 'zed',
    'trae ide': 'trae',
    trae: 'trae',
    'trae cn': 'trae-cn',
    'warp terminal': 'warp',
    warp: 'warp',
  });

  function buildLocalSetupOptions({ scope = 'user', cwd = config.rootDir } = {}) {
    const defaultDataDir = path.resolve(resolveDefaultDataDir(config.rootDir));
    const currentDataDir = path.resolve(config.dataDir);
    const isDefaultDataDir =
      process.platform === 'win32'
        ? currentDataDir.toLowerCase() === defaultDataDir.toLowerCase()
        : currentDataDir === defaultDataDir;
    const explicitDataDir = isDefaultDataDir ? '' : currentDataDir;
    const isDefaultUrl = host === '127.0.0.1' && Number(serverPort) === 18790;
    const explicitUrl = isDefaultUrl ? '' : `http://${host}:${serverPort}`;

    const setupEnv = options.setupEnv || process.env;
    const setupHomeDir = options.setupHomeDir || undefined;
    const setupAppDataDir =
      options.setupAppDataDir ||
      (options.setupEnv && options.setupEnv.APPDATA) ||
      (setupHomeDir ? path.join(setupHomeDir, 'AppData', 'Roaming') : undefined);
    const detectCli =
      options.setupDetectCli !== undefined
        ? Boolean(options.setupDetectCli)
        : options.setupEnv !== undefined
          ? true
          : !setupHomeDir;

    return {
      config,
      port: serverPort,
      scope,
      cwd,
      homeDir: setupHomeDir,
      appDataDir: setupAppDataDir,
      env: setupEnv,
      detectCli,
      nodePath: process.execPath,
      stdioPath: path.join(config.rootDir, 'mcp-stdio.mjs'),
      explicitDataDir,
      explicitUrl,
    };
  }

  function readOnboardingMeta() {
    const defaults = { dismissed: false, completed: false, dismissed_at: null, completed_at: null };
    try {
      const row = db.db.prepare("SELECT value FROM hub_meta WHERE key = 'onboarding_v1'").get();
      if (!row?.value) return defaults;
      const parsed = JSON.parse(row.value);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return {
          dismissed: parsed.dismissed === true,
          completed: parsed.completed === true,
          dismissed_at: typeof parsed.dismissed_at === 'string' ? parsed.dismissed_at : null,
          completed_at: typeof parsed.completed_at === 'string' ? parsed.completed_at : null,
        };
      }
    } catch {
      /* ignore malformed meta */
    }
    return defaults;
  }

  function writeOnboardingMeta(next) {
    const clean = {
      dismissed: Boolean(next?.dismissed),
      completed: Boolean(next?.completed),
      dismissed_at: typeof next?.dismissed_at === 'string' ? next.dismissed_at : null,
      completed_at: typeof next?.completed_at === 'string' ? next.completed_at : null,
    };
    db.db
      .prepare("INSERT INTO hub_meta (key, value) VALUES ('onboarding_v1', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(JSON.stringify(clean));
    return clean;
  }

  function computeUsageWindowsPayload({ workspaceId = null } = {}) {
    const cleanWs =
      workspaceId && String(workspaceId).trim() && String(workspaceId).trim().toLowerCase() !== 'all'
        ? String(workspaceId).trim().toLowerCase()
        : null;
    const wsFilterSql = cleanWs ? ' AND channel IN (SELECT name FROM channels WHERE workspace_id = ?)' : '';
    const wsParams = cleanWs ? [cleanWs] : [];

    const nowMs = Date.now();
    const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
    const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
    const since5hIso = new Date(nowMs - FIVE_HOURS_MS).toISOString();
    const nowDate = new Date(nowMs);
    const todayStartMs = Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), nowDate.getUTCDate());
    const todayStartIso = new Date(todayStartMs).toISOString();
    const nextMidnightIso = new Date(todayStartMs + 24 * 60 * 60 * 1000).toISOString();
    const since7dIso = new Date(nowMs - SEVEN_DAYS_MS).toISOString();

    const emptyAgg = { tokens_in: 0, tokens_out: 0, total_tokens: 0, cost_usd: 0, runs: 0 };
    const hasRunsTable = db.hasTable('runner_runs');

    const queryAggregate = (sinceIso, includeOldest = false) => {
      if (!hasRunsTable) {
        return includeOldest ? { ...emptyAgg, oldest_started_at: null } : { ...emptyAgg };
      }
      const sql = includeOldest
        ? `SELECT COALESCE(SUM(input_tokens), 0) AS tokens_in,
                  COALESCE(SUM(output_tokens), 0) AS tokens_out,
                  COALESCE(SUM(cost_usd), 0) AS cost_usd,
                  COUNT(*) AS runs,
                  MIN(started_at) AS oldest_started_at
           FROM runner_runs
           WHERE started_at >= ?${wsFilterSql}`
        : `SELECT COALESCE(SUM(input_tokens), 0) AS tokens_in,
                  COALESCE(SUM(output_tokens), 0) AS tokens_out,
                  COALESCE(SUM(cost_usd), 0) AS cost_usd,
                  COUNT(*) AS runs
           FROM runner_runs
           WHERE started_at >= ?${wsFilterSql}`;
      const row = db.db.prepare(sql).get(sinceIso, ...wsParams) || {};
      const tokensIn = Number(row.tokens_in || 0);
      const tokensOut = Number(row.tokens_out || 0);
      const out = {
        tokens_in: tokensIn,
        tokens_out: tokensOut,
        total_tokens: tokensIn + tokensOut,
        cost_usd: Number(Number(row.cost_usd || 0).toFixed(6)),
        runs: Number(row.runs || 0),
      };
      if (includeOldest) out.oldest_started_at = row.oldest_started_at || null;
      return out;
    };

    const agg5h = queryAggregate(since5hIso, true);
    const oldest5hMs = agg5h.runs > 0 && agg5h.oldest_started_at ? Date.parse(agg5h.oldest_started_at) : NaN;
    const resets5hAt = Number.isFinite(oldest5hMs) ? new Date(oldest5hMs + FIVE_HOURS_MS).toISOString() : null;
    const window_5h = {
      since: since5hIso,
      tokens_in: agg5h.tokens_in,
      tokens_out: agg5h.tokens_out,
      total_tokens: agg5h.total_tokens,
      cost_usd: agg5h.cost_usd,
      runs: agg5h.runs,
      resets_at: resets5hAt,
      resets_in_ms: resets5hAt ? Math.max(0, Date.parse(resets5hAt) - nowMs) : null,
    };

    const agg24h = queryAggregate(todayStartIso, false);
    const window_24h = {
      since: todayStartIso,
      tokens_in: agg24h.tokens_in,
      tokens_out: agg24h.tokens_out,
      total_tokens: agg24h.total_tokens,
      cost_usd: agg24h.cost_usd,
      runs: agg24h.runs,
      resets_at: nextMidnightIso,
      resets_in_ms: Math.max(0, Date.parse(nextMidnightIso) - nowMs),
    };

    const agg7d = queryAggregate(since7dIso, false);
    const window_7d = {
      since: since7dIso,
      tokens_in: agg7d.tokens_in,
      tokens_out: agg7d.tokens_out,
      total_tokens: agg7d.total_tokens,
      cost_usd: agg7d.cost_usd,
      runs: agg7d.runs,
    };

    const byAgent5h = new Map();
    const byAgentToday = new Map();
    if (hasRunsTable) {
      const rows5h = db.db
        .prepare(
          `SELECT agent_id,
                  COALESCE(SUM(input_tokens), 0) AS tokens_in,
                  COALESCE(SUM(output_tokens), 0) AS tokens_out,
                  COALESCE(SUM(cost_usd), 0) AS cost_usd,
                  COUNT(*) AS runs,
                  MIN(started_at) AS oldest_started_at
           FROM runner_runs
           WHERE started_at >= ?${wsFilterSql}
           GROUP BY agent_id`,
        )
        .all(since5hIso, ...wsParams);
      for (const r of rows5h) {
        byAgent5h.set(r.agent_id, {
          tokens_in: Number(r.tokens_in || 0),
          tokens_out: Number(r.tokens_out || 0),
          cost_usd: Number(r.cost_usd || 0),
          runs: Number(r.runs || 0),
          oldest_started_at: r.oldest_started_at || null,
        });
      }

      const rowsToday = db.db
        .prepare(
          `SELECT agent_id,
                  COALESCE(SUM(cost_usd), 0) AS cost_usd,
                  COUNT(*) AS runs
           FROM runner_runs
           WHERE started_at >= ?${wsFilterSql}
           GROUP BY agent_id`,
        )
        .all(todayStartIso, ...wsParams);
      for (const r of rowsToday) {
        byAgentToday.set(r.agent_id, {
          cost_usd: Number(r.cost_usd || 0),
          runs: Number(r.runs || 0),
        });
      }
    }

    const managedList = runner && typeof runner.listAgents === 'function' ? runner.listAgents() : [];
    const agents = [];
    const seenAgentIds = new Set();

    for (const m of managedList) {
      const cfg = m?.config || {};
      const st = m?.state || {};
      const id = cfg.id;
      if (!id) continue;
      seenAgentIds.add(id);

      const dailyBudgetUsd = cfg.dailyBudgetUsd ?? null;
      const todayCostUsd = Number((byAgentToday.get(id)?.cost_usd || 0).toFixed(6));
      const budgetPct =
        dailyBudgetUsd != null && dailyBudgetUsd > 0
          ? Number(((todayCostUsd / dailyBudgetUsd) * 100).toFixed(1))
          : null;

      const w5 = byAgent5h.get(id);
      const w5OldestMs = w5 && w5.runs > 0 && w5.oldest_started_at ? Date.parse(w5.oldest_started_at) : NaN;
      const w5ResetsAt = Number.isFinite(w5OldestMs) ? new Date(w5OldestMs + FIVE_HOURS_MS).toISOString() : null;

      agents.push({
        id,
        provider: cfg.provider || '',
        model: cfg.model || '',
        daily_budget_usd: dailyBudgetUsd,
        today_cost_usd: todayCostUsd,
        budget_pct: budgetPct,
        window_5h_tokens: w5 ? w5.tokens_in + w5.tokens_out : 0,
        window_5h_cost_usd: Number((w5?.cost_usd || 0).toFixed(6)),
        window_5h_resets_at: w5ResetsAt,
        auth_paused: Boolean(st.auth_paused),
        budget_paused: Boolean(st.budget_paused),
        circuit_open: Boolean(autoWake?.circuitOpen?.get(id)),
        status: st.status || 'idle',
        fallback_models: Array.isArray(cfg.fallbackModels) ? [...cfg.fallbackModels] : [],
      });
    }

    // Include any non-managed agent_ids present in recent runs so totals reconcile
    for (const id of new Set([...byAgentToday.keys(), ...byAgent5h.keys()])) {
      if (seenAgentIds.has(id)) continue;
      const todayCostUsd = Number((byAgentToday.get(id)?.cost_usd || 0).toFixed(6));
      const w5 = byAgent5h.get(id);
      const w5OldestMs = w5 && w5.runs > 0 && w5.oldest_started_at ? Date.parse(w5.oldest_started_at) : NaN;
      const w5ResetsAt = Number.isFinite(w5OldestMs) ? new Date(w5OldestMs + FIVE_HOURS_MS).toISOString() : null;
      agents.push({
        id,
        provider: '',
        model: '',
        daily_budget_usd: null,
        today_cost_usd: todayCostUsd,
        budget_pct: null,
        window_5h_tokens: w5 ? w5.tokens_in + w5.tokens_out : 0,
        window_5h_cost_usd: Number((w5?.cost_usd || 0).toFixed(6)),
        window_5h_resets_at: w5ResetsAt,
        auth_paused: false,
        budget_paused: false,
        circuit_open: Boolean(autoWake?.circuitOpen?.get(id)),
        status: 'external',
        fallback_models: [],
      });
    }

    const alerts = [];
    for (const a of agents) {
      if (a.budget_paused) {
        alerts.push({
          agent_id: a.id,
          kind: 'budget_paused',
          severity: 'critical',
          message: `@${a.id} is paused (daily budget cap reached)`,
          budget_pct: a.budget_pct,
          today_cost_usd: a.today_cost_usd,
          daily_budget_usd: a.daily_budget_usd,
        });
      } else if (a.budget_pct !== null && a.budget_pct >= 80) {
        alerts.push({
          agent_id: a.id,
          kind: 'budget_high',
          severity: a.budget_pct >= 100 ? 'critical' : 'warning',
          message: `@${a.id} has used ${a.budget_pct}% of its $${a.daily_budget_usd} daily budget`,
          budget_pct: a.budget_pct,
          today_cost_usd: a.today_cost_usd,
          daily_budget_usd: a.daily_budget_usd,
        });
      }
      if (a.auth_paused) {
        alerts.push({
          agent_id: a.id,
          kind: 'auth_paused',
          severity: 'critical',
          message: `@${a.id} is paused due to an authentication error`,
        });
      }
      if (a.circuit_open) {
        alerts.push({
          agent_id: a.id,
          kind: 'circuit_open',
          severity: 'warning',
          message: `@${a.id} auto-wake circuit breaker is open`,
        });
      }
    }

    return {
      ok: true,
      generated_at: new Date(nowMs).toISOString(),
      window_5h,
      window_24h,
      window_7d,
      windows: {
        '5h': window_5h,
        '24h': window_24h,
        '7d': window_7d,
      },
      agents,
      alerts,
    };
  }

  const baseConfigOrigins = parseAllowedOrigins(config.allowedOrigins || []);
  let persistedOriginsState = loadPersistedOriginsState() || { added: [], removed: [] };
  syncAllowedOrigins([
    ...baseConfigOrigins.filter((o) => !persistedOriginsState.removed.includes(o)),
    ...persistedOriginsState.added,
  ]);

  function isLoopbackHost(hostname) {
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]' || hostname === '::1';
  }

  function isLoopbackRemoteIp(remoteAddress) {
    const ip = String(remoteAddress || '').trim().toLowerCase();
    return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  }

  function isDirectLoopbackRequest(req) {
    if (!isLoopbackRemoteIp(req.socket?.remoteAddress)) return false;
    if (req.headers['x-forwarded-for'] !== undefined || req.headers.forwarded !== undefined) return false;
    const h = (req.headers.host || '').trim();
    if (!h) return false;
    try {
      const parsed = new URL(`http://${h}`);
      return isLoopbackHost(parsed.hostname.toLowerCase());
    } catch {
      return false;
    }
  }

  function isValidHost(req) {
    const h = (req.headers.host || '').trim();
    if (!h) return req.httpVersionMajor < 1 || (req.httpVersionMajor === 1 && req.httpVersionMinor === 0);
    try {
      const parsed = new URL(`http://${h}`);
      const hostname = parsed.hostname.toLowerCase();
      if (isLoopbackHost(hostname)) return true;
      if (host !== '127.0.0.1' && hostname === host.toLowerCase()) return true;
      if (parsed.port) {
        if (allowedHostPorts.has(`${hostname}:${parsed.port}`)) return true;
      } else if (allowedHostPorts.has(hostname)) {
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  function isValidOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) return true; // Non-browser clients (CLI, MCP, scripts)
    try {
      const u = new URL(origin);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
      if (allowedOriginSet.has(u.origin)) return true;
      const hostname = u.hostname.toLowerCase();
      const okHost = isLoopbackHost(hostname) || (host !== '127.0.0.1' && hostname === host.toLowerCase());
      const effectivePort = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
      return okHost && effectivePort === Number(serverPort);
    } catch {
      return false;
    }
  }

  function isHttpsProxyRequest(req) {
    const origin = (req.headers.origin || '').trim();
    if (origin && origin.startsWith('https://') && allowedOriginSet.has(origin)) return true;
    const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    const h = (req.headers.host || '').trim();
    if (!h) return false;
    try {
      const parsed = new URL(`http://${h}`);
      const hostname = parsed.hostname.toLowerCase();
      const key = parsed.port ? `${hostname}:${parsed.port}` : hostname;
      if (allowedHttpsHosts.has(key)) return true;
      return proto === 'https' && (allowedHostPorts.has(key) || (isLoopbackHost(hostname) && allowedHttpsHosts.size > 0));
    } catch {
      return false;
    }
  }

  function sessionCookieHeader(req, value, maxAge = 2592000) {
    const secure = isHttpsProxyRequest(req) ? '; Secure' : '';
    return `${cookieName}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}`;
  }

  function inviteCookieHeader(req, value, maxAge = 2592000) {
    const secure = isHttpsProxyRequest(req) ? '; Secure' : '';
    const cleanVal = value && /^ahinv_[a-f0-9]{20,120}$/i.test(String(value)) ? String(value) : '';
    return `${inviteCookieName}=${cleanVal}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`;
  }

  /**
   * Authenticate an incoming request via master token, per-participant scoped token, owner session cookie,
   * or multi-human teammate invite header/cookie (checked strictly AFTER owner credentials so an owner never downgrades).
   * Query-string `?token=` is strictly restricted to `GET /` bootstrap (redirect + HttpOnly cookie) and
   * never accepted on `/api/*` or other endpoints so tokens do not leak in URLs/logs/referrers.
   * Returns { method, actor, boundAgent, tokenId, inviteId?, displayName? } or null.
   */
  function authenticateRequest(req, _urlObj) {
    const checkCandidate = (raw, method) => {
      if (!raw) return null;
      const candidate = String(raw).trim();
      if (!candidate) return null;
      if (timingSafeTokenEqual(candidate, token)) {
        return { method, actor: 'api', boundAgent: null, tokenId: null };
      }
      const scoped = db.verifyParticipantToken(candidate);
      if (scoped) {
        return { method, actor: 'api', boundAgent: scoped.agent_id, tokenId: scoped.id };
      }
      return null;
    };

    const auth = req.headers.authorization || '';
    if (auth.startsWith('Bearer ')) {
      const matched = checkCandidate(auth.slice(7), 'bearer');
      if (matched) return matched;
    }
    const headerTok = req.headers['x-hub-token'];
    if (typeof headerTok === 'string') {
      const matched = checkCandidate(headerTok, 'header');
      if (matched) return matched;
    }
    const cookies = parseCookies(req.headers.cookie || '');
    const sessionCookie = cookies.get(cookieName);
    if (sessionCookie && timingSafeTokenEqual(sessionCookie, sessionSecret)) {
      return { method: 'cookie', actor: 'human', boundAgent: null, tokenId: null };
    }
    const headerInvite = db.verifyHumanInviteToken(req.headers['x-invite-token']);
    if (headerInvite) {
      return {
        method: 'invite_header',
        actor: 'teammate',
        boundAgent: headerInvite.handle,
        tokenId: null,
        inviteId: headerInvite.id,
        displayName: headerInvite.display_name || headerInvite.handle,
      };
    }
    const cookieInvite = db.verifyHumanInviteToken(cookies.get(inviteCookieName));
    if (cookieInvite) {
      return {
        method: 'invite_cookie',
        actor: 'teammate',
        boundAgent: cookieInvite.handle,
        tokenId: null,
        inviteId: cookieInvite.id,
        displayName: cookieInvite.display_name || cookieInvite.handle,
      };
    }
    return null;
  }

  const staticAssetCache = new Map(); // fullPath -> { mtimeMs, size, etag, contentType, raw, gzip }

  async function readStaticAssetCached(fullPath) {
    let fh;
    try {
      fh = await fsp.open(fullPath, 'r');
      const st = await fh.stat();
      if (!st.isFile()) return null;
      const cached = staticAssetCache.get(fullPath);
      if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
        return cached;
      }
      const raw = await fh.readFile();
      const sha = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);
      const etag = `"${sha}"`;
      const ext = path.extname(fullPath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      let gzip = null;
      if (COMPRESSIBLE_STATIC_EXTS.has(ext) && raw.length >= STATIC_GZIP_MIN_BYTES) {
        const gz = zlib.gzipSync(raw, { level: 6 });
        if (gz.length < raw.length) gzip = gz;
      }
      const entry = { mtimeMs: st.mtimeMs, size: st.size, etag, contentType, raw, gzip };
      if (staticAssetCache.size >= STATIC_CACHE_MAX_ENTRIES) {
        const oldestKey = staticAssetCache.keys().next().value;
        staticAssetCache.delete(oldestKey);
      }
      staticAssetCache.set(fullPath, entry);
      return entry;
    } catch {
      staticAssetCache.delete(fullPath);
      return null;
    } finally {
      if (fh) {
        try {
          await fh.close();
        } catch {
          /* ignore */
        }
      }
    }
  }

  async function serveStaticAsset(req, res, relPath, extraHeaders = {}) {
    let decoded;
    try {
      decoded = decodeURIComponent(relPath);
    } catch {
      return sendJson(res, 400, { error: 'Malformed path' });
    }
    if (decoded.includes('\0') || decoded.includes('\\')) {
      return sendJson(res, 403, { error: 'Forbidden path' });
    }
    const publicRoot = path.resolve(config.publicDir);
    const cleaned = decoded.replace(/^\/+/, '');
    const fullPath = path.resolve(publicRoot, cleaned);
    if (!fullPath.startsWith(`${publicRoot}${path.sep}`)) {
      return sendJson(res, 403, { error: 'Forbidden path' });
    }
    const entry = await readStaticAssetCached(fullPath);
    if (!entry) {
      return sendJson(res, 404, { error: 'Asset not found' });
    }
    if (matchesIfNoneMatch(req.headers['if-none-match'], entry.etag)) {
      res.writeHead(304, {
        ...BASE_SECURITY_HEADERS,
        ETag: entry.etag,
        'Cache-Control': 'no-cache',
        ...(entry.gzip ? { Vary: 'Accept-Encoding' } : {}),
        ...extraHeaders,
      });
      return res.end();
    }
    const useGzip = Boolean(entry.gzip && acceptsGzip(req));
    const payload = useGzip ? entry.gzip : entry.raw;
    res.writeHead(200, {
      ...BASE_SECURITY_HEADERS,
      'Content-Type': entry.contentType,
      'Content-Length': String(payload.length),
      ETag: entry.etag,
      'Cache-Control': 'no-cache',
      ...(entry.gzip ? { Vary: 'Accept-Encoding' } : {}),
      ...(useGzip ? { 'Content-Encoding': 'gzip' } : {}),
      ...extraHeaders,
    });
    res.end(payload);
  }

  // Per-IP rate limiter for POST /api/auth/login (strict 10/min non-loopback; generous 120/min loopback)
  const loginRateBuckets = new Map();
  const LOGIN_WINDOW_MS = 60_000;
  const LOGIN_LIMIT_LOOPBACK = Math.max(1, Number(options.loginRateLimitLoopback) || 120);
  const LOGIN_LIMIT_REMOTE = Math.max(1, Number(options.loginRateLimitNonLoopback) || 10);

  function checkLoginRateLimit(req) {
    const directLoopback = isDirectLoopbackRequest(req);
    const limit = directLoopback ? LOGIN_LIMIT_LOOPBACK : LOGIN_LIMIT_REMOTE;
    const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    const ipKey = directLoopback
      ? `loopback:${req.socket?.remoteAddress || '127.0.0.1'}`
      : `remote:${xff || req.socket?.remoteAddress || 'unknown'}`;
    const nowMs = Date.now();
    let bucket = loginRateBuckets.get(ipKey);
    if (!bucket || nowMs >= bucket.resetAt) {
      bucket = { count: 0, resetAt: nowMs + LOGIN_WINDOW_MS };
      loginRateBuckets.set(ipKey, bucket);
      if (loginRateBuckets.size > 1000) {
        for (const [k, b] of loginRateBuckets) {
          if (nowMs >= b.resetAt) loginRateBuckets.delete(k);
        }
      }
    }
    bucket.count += 1;
    const remaining = Math.max(0, limit - bucket.count);
    const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - nowMs) / 1000));
    return {
      allowed: bucket.count <= limit,
      limit,
      remaining,
      retryAfterSec,
    };
  }

  function pruneMcpSessions() {
    const cutoff = Date.now() - MCP_SESSION_TTL_MS;
    for (const [sid, session] of mcpSessions.entries()) {
      if (session.lastActive < cutoff) mcpSessions.delete(sid);
    }
  }

  const sessionPruneTimer = setInterval(pruneMcpSessions, 60 * 60 * 1000);
  if (sessionPruneTimer.unref) sessionPruneTimer.unref();

  const server = http.createServer(async (req, res) => {
    try {
      if (!isValidHost(req)) {
        return sendJson(res, 403, { error: 'Forbidden host header' });
      }
      if (!isValidOrigin(req)) {
        return sendJson(res, 403, { error: 'Cross-origin request rejected' });
      }

      const urlObj = new URL(req.url || '/', `http://${req.headers.host || `${host}:${serverPort}`}`);
      const pathname = urlObj.pathname;

      // Health endpoint (minimal, unauthenticated for local probes; optional 5ms Desktop HMAC proof)
      if (req.method === 'GET' && pathname === '/health') {
        const rawNonce = urlObj.searchParams.get('nonce') || '';
        const healthPayload = {
          ok: true,
          service: 'agent-hub',
          version: VERSION,
          ui_hash: uiBuildHash,
          preset: config.preset,
          started_at: startedAt,
          latest_seq: db.getLatestSeq(),
          fts: db.ftsAvailable,
          pid: process.pid,
          instance_id: instance,
        };
        if (/^[0-9a-f]{16,64}$/i.test(rawNonce)) {
          healthPayload.proof = crypto
            .createHmac('sha256', String(token || '').trim())
            .update(rawNonce)
            .digest('hex');
        }
        return sendJson(res, 200, healthPayload);
      }

      // A2A v1.0 Agent Card discovery (public metadata only, zero secrets)
      if (req.method === 'GET' && (pathname === '/.well-known/agent-card.json' || pathname === '/.well-known/agent.json')) {
        const scheme = isHttpsProxyRequest(req) ? 'https' : 'http';
        const reqHost = (req.headers.host || `${host}:${serverPort}`).trim();
        return sendJson(res, 200, buildAgentCard(config, `${scheme}://${reqHost}`));
      }

      // Public static Web UI shell + assets (strict CSP, zero inline scripts/styles)
      if (req.method === 'GET' && pathname === '/') {
        const qTok = urlObj.searchParams.get('token');
        if (qTok !== null) {
          const valid = qTok && timingSafeTokenEqual(qTok.trim(), token);
          const nextParams = new URLSearchParams(urlObj.searchParams);
          nextParams.delete('token');
          const nextQs = nextParams.toString();
          const location = nextQs ? `/?${nextQs}` : '/';
          res.writeHead(302, {
            ...BASE_SECURITY_HEADERS,
            Location: location,
            ...(valid ? { 'Set-Cookie': sessionCookieHeader(req, sessionSecret) } : {}),
            'Cache-Control': 'no-store',
          });
          return res.end();
        }
        return serveStaticAsset(req, res, 'index.html', {
          'Content-Security-Policy': STRICT_HTML_CSP,
        });
      }

      if (req.method === 'GET' && (pathname === '/favicon.svg' || pathname === '/favicon.ico')) {
        return serveStaticAsset(req, res, 'favicon.svg');
      }

      if (req.method === 'GET' && pathname === '/manifest.webmanifest') {
        return serveStaticAsset(req, res, 'manifest.webmanifest');
      }

      if (req.method === 'GET' && pathname === '/sw.js') {
        return serveStaticAsset(req, res, 'sw.js', { 'Service-Worker-Allowed': '/' });
      }

      if (req.method === 'GET' && pathname.startsWith('/assets/')) {
        return serveStaticAsset(req, res, pathname);
      }

      // Auth endpoints
      if (req.method === 'POST' && pathname === '/api/auth/login') {
        const rl = checkLoginRateLimit(req);
        if (!rl.allowed) {
          return sendJson(
            res,
            429,
            { error: 'Too many login attempts — please wait a minute and try again.' },
            { 'Retry-After': String(rl.retryAfterSec) },
          );
        }
        const body = await readJsonBody(req);
        if (!timingSafeTokenEqual(String(body.token || '').trim(), token)) {
          return sendJson(res, 401, { error: 'Invalid access token' });
        }
        return sendJson(
          res,
          200,
          { ok: true },
          {
            'Set-Cookie': sessionCookieHeader(req, sessionSecret),
          },
        );
      }

      if (req.method === 'POST' && pathname === '/api/auth/logout') {
        return sendJson(
          res,
          200,
          { ok: true },
          {
            'Set-Cookie': [sessionCookieHeader(req, '', 0), inviteCookieHeader(req, '', 0)],
          },
        );
      }

      // Public multi-human teammate invite redemption (GET /join?invite=... and POST /api/auth/invite)
      if (req.method === 'GET' && pathname === '/join') {
        const rawInvite = String(urlObj.searchParams.get('invite') || '').trim();
        const invite = db.verifyHumanInviteToken(rawInvite);
        if (!invite) {
          const invalidHtml = [
            '<!doctype html>',
            '<html lang="en">',
            '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Invalid Invite — Agent Hub</title></head>',
            '<body><main><h1>Invite link unavailable</h1><p>Invalid, expired, or revoked invite link.</p></main></body>',
            '</html>',
          ].join('');
          return sendText(res, 401, invalidHtml, 'text/html; charset=utf-8', {
            'Content-Security-Policy': STRICT_HTML_CSP,
          });
        }
        db.registerAgent({
          id: invite.handle,
          display_name: invite.display_name || invite.handle,
          role: 'human',
          client: 'teammate',
          status: 'online',
          metadata: {
            teammate: true,
            display_name: invite.display_name || invite.handle,
          },
        });
        broadcastEvent('agents_updated', { agents: db.listAgents(getActiveWaiters()) });
        const maxAge = invite.expires_at
          ? Math.max(60, Math.min(31536000, Math.floor((invite.expires_at - Date.now()) / 1000)))
          : 2592000;
        res.writeHead(302, {
          ...BASE_SECURITY_HEADERS,
          Location: '/',
          'Set-Cookie': inviteCookieHeader(req, rawInvite, maxAge),
          'Cache-Control': 'no-store',
        });
        return res.end();
      }

      if (req.method === 'POST' && pathname === '/api/auth/invite') {
        const rl = checkLoginRateLimit(req);
        if (!rl.allowed) {
          return sendJson(
            res,
            429,
            { error: 'Too many invite attempts — please wait a minute and try again.' },
            { 'Retry-After': String(rl.retryAfterSec) },
          );
        }
        const body = await readJsonBody(req);
        const rawInvite = String(body.token || body.invite || '').trim();
        const invite = db.verifyHumanInviteToken(rawInvite);
        if (!invite) {
          return sendJson(res, 401, { error: 'Invalid, expired, or revoked invite token' });
        }
        db.registerAgent({
          id: invite.handle,
          display_name: invite.display_name || invite.handle,
          role: 'human',
          client: 'teammate',
          status: 'online',
          metadata: {
            teammate: true,
            display_name: invite.display_name || invite.handle,
          },
        });
        broadcastEvent('agents_updated', { agents: db.listAgents(getActiveWaiters()) });
        const maxAge = invite.expires_at
          ? Math.max(60, Math.min(31536000, Math.floor((invite.expires_at - Date.now()) / 1000)))
          : 2592000;
        return sendJson(
          res,
          200,
          {
            ok: true,
            actor: {
              role: 'teammate',
              handle: invite.handle,
              displayName: invite.display_name || invite.handle,
            },
          },
          {
            'Set-Cookie': inviteCookieHeader(req, rawInvite, maxAge),
          },
        );
      }

      // Loopback-only P3 turn-boundary HTTP hooks (<2ms; Claude Code, Antigravity & Cursor)
      if (
        req.method === 'POST' &&
        (pathname === '/api/hooks/claude' || pathname === '/api/hooks/antigravity' || pathname === '/api/hooks/cursor')
      ) {
        if (!isDirectLoopbackRequest(req)) {
          return sendJson(res, 403, { error: 'Hook endpoints are strictly loopback-only' });
        }
        // Reject browser-originated requests unconditionally (hooks are strictly for local CLI processes,
        // never web pages) and require application/json so simple HTML form / sendBeacon CSRF cannot fire.
        // Note: Node's built-in fetch (undici) attaches `sec-fetch-mode: cors` by default, so we key on
        // browser-exclusive headers (Origin, Referer, Sec-Fetch-Site, Sec-Fetch-Dest).
        if (
          req.headers.origin !== undefined ||
          req.headers.referer !== undefined ||
          req.headers['sec-fetch-site'] !== undefined ||
          req.headers['sec-fetch-dest'] !== undefined
        ) {
          return sendJson(res, 403, { error: 'Browser-originated hook requests are forbidden' });
        }
        const hookContentType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        if (hookContentType !== 'application/json') {
          return sendJson(res, 415, { error: 'Hook endpoints require Content-Type: application/json' });
        }
        const payload = await readJsonBody(req, 256 * 1024);
        const hookCtx = {
          agent: urlObj.searchParams.get('agent') || '',
          event: urlObj.searchParams.get('event') || '',
          sessionId: urlObj.searchParams.get('session_id') || '',
        };
        const out =
          pathname === '/api/hooks/claude'
            ? autoWake.handleClaudeHook(payload, hookCtx)
            : pathname === '/api/hooks/cursor'
              ? autoWake.handleCursorHook(payload, hookCtx)
              : autoWake.handleAntigravityHook(payload, hookCtx);
        return sendJson(res, 200, out);
      }

      // Everything below requires valid Bearer token (master or scoped participant token) or session cookie
      const auth = authenticateRequest(req, urlObj);
      if (!auth) {
        return sendJson(res, 401, { error: 'Unauthorized — supply Bearer token or login cookie' });
      }
      // Server-established actor type: only the owner's browser session (cookie) counts as the human.
      // Token holders (CLI, scripts, MCP clients, agents) are 'api'. Used for approvals and human-only triggers.
      const actor = auth.actor;
      const boundAgent = auth.boundAgent;
      const authCtx = boundAgent ? { boundAgent, actor, tokenId: auth.tokenId } : { actor };
      const requireOwner = (what) => {
        if (actor === 'teammate' || boundAgent || (actor !== 'human' && !config.runners?.apiAdmin)) {
          throw new HttpError(403, what);
        }
      };
      const requireLocalOwner = (
        reqObj,
        what,
        remoteWhat = 'Automatic app setup is only available directly on the computer running Agent Hub',
      ) => {
        requireOwner(what);
        if (boundAgent || actor !== 'human') {
          throw new HttpError(403, what);
        }
        if (!isDirectLoopbackRequest(reqObj)) {
          throw new HttpError(403, remoteWhat);
        }
      };
      const requireBoundMatch = (claimed, fieldName = 'agent') => {
        if (!boundAgent) return '';
        const norm = normalizeAgent(claimed || '', config.aliases);
        if (norm && norm !== boundAgent) {
          throw new HttpError(403, `Scoped token for @${boundAgent} cannot act as @${norm} (${fieldName})`);
        }
        return boundAgent;
      };

      // ---------------- A2A v1.0 Auth-Gated Endpoints ----------------
      if (req.method === 'GET' && pathname === '/.well-known/agents.json') {
        return sendJson(res, 200, buildAgentsDirectory(db, getActiveWaiters()));
      }

      if (req.method === 'POST' && pathname === '/a2a/v1') {
        if (actor === 'teammate') {
          throw new HttpError(403, 'Teammate invite sessions cannot access A2A endpoints; ask the room owner for a scoped agent token');
        }
        const payload = await readJsonBody(req);
        const explicitAgent = normalizeAgent(
          urlObj.searchParams.get('agent') || req.headers['x-hub-agent'] || '',
          config.aliases,
        );
        if (boundAgent) requireBoundMatch(explicitAgent, 'agent');
        const agentParam = boundAgent || explicitAgent || '';
        const t0 = performance.now();
        const reqBytes = Buffer.byteLength(JSON.stringify(payload || {}));

        if (payload?.method === 'message/stream' || payload?.method === 'SendStreamingMessage') {
          const streamRes = await handleA2aStream(runtime, payload, req, res, agentParam, authCtx);
          const trace = mcpTraces.record({
            agent: agentParam || payload?.params?.metadata?.sender || 'a2a',
            transport: 'a2a',
            protocol_version: '1.0',
            method: payload.method,
            tool: 'hub_post',
            latency_ms: performance.now() - t0,
            ok: Boolean(streamRes?.ok),
            error: streamRes?.error || '',
            request_bytes: reqBytes,
            response_bytes: 0,
          });
          broadcastEvent('mcp_trace', trace);
          return;
        }

        const response = await handleA2aRpc(runtime, payload, agentParam, authCtx);
        const resBytes = response ? Buffer.byteLength(JSON.stringify(response)) : 0;
        const trace = mcpTraces.record({
          agent: agentParam || payload?.params?.metadata?.sender || 'a2a',
          transport: 'a2a',
          protocol_version: '1.0',
          method: payload?.method || 'a2a',
          tool:
            payload?.method === 'message/send'
              ? 'hub_post'
              : payload?.method === 'tasks/get'
                ? 'hub_read'
                : payload?.method === 'tasks/cancel'
                  ? 'tasks/cancel'
                  : '',
          latency_ms: performance.now() - t0,
          ok: !response?.error,
          error: response?.error?.message || '',
          request_bytes: reqBytes,
          response_bytes: resBytes,
        });
        broadcastEvent('mcp_trace', trace);
        return sendJson(res, 200, response);
      }

      // ---------------- Streamable HTTP MCP Endpoint (/mcp) ----------------
      if (pathname === '/mcp') {
        if (actor === 'teammate') {
          throw new HttpError(403, 'Teammate invite sessions cannot access MCP endpoints; ask the room owner for a scoped agent token');
        }
        const reqSid = req.headers['mcp-session-id'] ? String(req.headers['mcp-session-id']) : null;
        const existingSession = reqSid ? mcpSessions.get(reqSid) : null;
        const headerProtocolVersion = req.headers['mcp-protocol-version']
          ? String(req.headers['mcp-protocol-version']).trim()
          : '';
        const transportName = String(req.headers['x-hub-transport'] || '').trim().toLowerCase() === 'stdio' ? 'stdio' : 'http';
        const explicitAgent = normalizeAgent(
          urlObj.searchParams.get('agent') || req.headers['x-hub-agent'] || '',
          config.aliases,
        );
        if (boundAgent) {
          requireBoundMatch(explicitAgent, 'agent');
          if (existingSession?.agent && existingSession.agent !== boundAgent) {
            throw new HttpError(403, `Scoped token for @${boundAgent} cannot reuse MCP session for @${existingSession.agent}`);
          }
        }
        const agentParam = boundAgent || explicitAgent || existingSession?.agent || '';

        if (headerProtocolVersion && !SUPPORTED_MCP_VERSIONS.includes(headerProtocolVersion)) {
          let rpcId = null;
          if (req.method === 'POST') {
            try {
              const badPayload = await readJsonBody(req);
              if (badPayload && !Array.isArray(badPayload)) rpcId = badPayload.id ?? null;
            } catch {
              /* ignore body read error on bad protocol version */
            }
          }
          const errBody = {
            jsonrpc: '2.0',
            id: rpcId,
            error: {
              code: -32022,
              message: `UnsupportedProtocolVersionError: Unsupported MCP-Protocol-Version '${headerProtocolVersion}'`,
              data: { requested: headerProtocolVersion, supported: SUPPORTED_MCP_VERSIONS },
            },
          };
          const trace = mcpTraces.record({
            agent: agentParam || 'anonymous',
            transport: transportName,
            protocol_version: headerProtocolVersion,
            method: 'protocol/version',
            tool: '',
            latency_ms: 0,
            ok: false,
            error: errBody.error.message,
            request_bytes: 0,
            response_bytes: Buffer.byteLength(JSON.stringify(errBody)),
          });
          broadcastEvent('mcp_trace', trace);
          return sendJson(res, 400, errBody);
        }

        if (req.method === 'DELETE') {
          if (reqSid) {
            mcpSessions.delete(reqSid);
            mcpSubscriptions.delete(reqSid);
          }
          res.writeHead(204, BASE_SECURITY_HEADERS);
          return res.end();
        }

        if (req.method === 'GET') {
          const streamInfo = { sid: reqSid || '*', agent: agentParam };
          res.writeHead(200, {
            ...BASE_SECURITY_HEADERS,
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
          });
          mcpStreams.set(res, streamInfo);
          res.write('retry: 3000\n: connected to agent-hub mcp\n\n');

          const lastEventRaw = req.headers['last-event-id'];
          const lastEventId = lastEventRaw != null && /^\d+$/.test(String(lastEventRaw).trim()) ? Number(lastEventRaw) : null;
          if (lastEventId != null && mcpEventLog.length > 0) {
            for (const ev of mcpEventLog) {
              if (ev.id <= lastEventId) continue;
              if (mcpSubscriptions.size > 0 && !isStreamSubscribedTo(streamInfo, ev.uri)) continue;
              res.write(`id: ${ev.id}\nevent: message\ndata: ${JSON.stringify(ev.notification)}\n\n`);
            }
          }

          const ka = setInterval(() => {
            try {
              res.write(': ping\n\n');
            } catch {
              clearInterval(ka);
              mcpStreams.delete(res);
            }
          }, 25000);
          req.on('close', () => {
            clearInterval(ka);
            mcpStreams.delete(res);
          });
          return;
        }

        if (req.method === 'POST') {
          const payload = await readJsonBody(req);
          const singleMetaVersion = !Array.isArray(payload)
            ? String(payload?.params?._meta?.['io.modelcontextprotocol/protocolVersion'] || '').trim()
            : '';
          const singleMethod = !Array.isArray(payload) ? payload?.method : '';
          const isStateless2026 =
            !reqSid &&
            (headerProtocolVersion === '2026-07-28' ||
              singleMetaVersion === '2026-07-28' ||
              singleMethod === 'server/discover');

          let sid = reqSid;
          const negotiatedVer = headerProtocolVersion || singleMetaVersion || existingSession?.protocolVersion || '';
          if (!isStateless2026) {
            if (!sid) {
              sid = crypto.randomUUID();
              mcpSessions.set(sid, {
                agent: agentParam,
                protocolVersion: negotiatedVer || '2025-03-26',
                created_at: nowIso(),
                lastActive: Date.now(),
              });
            } else {
              mcpSessions.set(sid, {
                agent: agentParam || existingSession?.agent || '',
                protocolVersion: negotiatedVer || existingSession?.protocolVersion || '2025-03-26',
                created_at: existingSession?.created_at || nowIso(),
                lastActive: Date.now(),
              });
            }
          }

          const ac = new AbortController();
          res.on('close', () => {
            if (!res.writableEnded) ac.abort();
          });

          const rpcOpts = {
            protocolVersion: headerProtocolVersion || undefined,
            sessionId: sid || '*',
          };

          const dispatchAndTrace = async (item) => {
            const t0 = performance.now();
            const reqBytes = Buffer.byteLength(JSON.stringify(item || {}));
            const r = await handleMcpRpc(runtime, item, agentParam, ac.signal, authCtx, rpcOpts);
            const serialized = r ? JSON.stringify(r) : '';
            const resBytes = serialized ? Buffer.byteLength(serialized, 'utf8') : 0;
            const itemVer =
              headerProtocolVersion ||
              item?.params?._meta?.['io.modelcontextprotocol/protocolVersion'] ||
              (item?.method === 'initialize' ? item?.params?.protocolVersion : '') ||
              existingSession?.protocolVersion ||
              '';
            if (sid && item?.method === 'initialize' && r?.result?.protocolVersion) {
              const cur = mcpSessions.get(sid);
              if (cur) cur.protocolVersion = r.result.protocolVersion;
            }
            const calledTool = item?.method === 'tools/call' ? item?.params?.name || '' : '';
            const isSecretRead = calledTool === 'hub_secret_get';
            const errMsg = r?.error?.message || (r?.result?.isError ? r?.result?.content?.[0]?.text || 'tool error' : '');
            const traceAgent = agentParam || item?.params?.arguments?.agent || item?.params?.arguments?.from || 'anonymous';
            if (
              autoWake &&
              !r?.error &&
              !r?.result?.isError &&
              (calledTool === 'hub_read' || calledTool === 'hub_wait' || calledTool === 'hub_post' || calledTool === 'hub_session_start')
            ) {
              const claimedAgent = normalizeAgent(traceAgent, config.aliases);
              if (claimedAgent && claimedAgent !== 'anonymous') {
                const sc = r?.result?.structuredContent;
                const msgs = Array.isArray(sc?.messages) ? sc.messages : Array.isArray(sc?.unread_mentions) ? sc.unread_mentions : [];
                const maxSeq = msgs.length > 0 ? msgs[msgs.length - 1]?.seq : sc?.message?.seq ?? db.getLatestSeq();
                autoWake.markClaimed(claimedAgent, maxSeq, { reason: `mcp:${calledTool}` });
              }
            }
            const trace = mcpTraces.record({
              agent: traceAgent,
              transport: transportName,
              protocol_version: itemVer,
              method: item?.method || 'unknown',
              tool: calledTool,
              latency_ms: performance.now() - t0,
              ok: !r?.error && !r?.result?.isError,
              error: errMsg ? redactSecrets(errMsg) : '',
              request_bytes: reqBytes,
              response_bytes: isSecretRead ? 0 : resBytes,
            });
            broadcastEvent('mcp_trace', trace);
            return { r, serialized };
          };

          const extraHeaders = {};
          if (sid) extraHeaders['Mcp-Session-Id'] = String(sid);

          if (Array.isArray(payload)) {
            const responses = [];
            for (const item of payload) {
              const { r } = await dispatchAndTrace(item);
              if (r !== null) responses.push(r);
            }
            if (responses.length === 0) {
              res.writeHead(202, { ...BASE_SECURITY_HEADERS, ...extraHeaders });
              return res.end();
            }
            return sendJson(res, 200, responses, extraHeaders);
          }

          const { r: response, serialized } = await dispatchAndTrace(payload);
          const respVersion =
            response?.result?.protocolVersion ||
            headerProtocolVersion ||
            singleMetaVersion ||
            (singleMethod === 'server/discover' ? '2026-07-28' : '');
          if (respVersion) extraHeaders['MCP-Protocol-Version'] = String(respVersion);
          if (response === null) {
            res.writeHead(202, { ...BASE_SECURITY_HEADERS, ...extraHeaders });
            return res.end();
          }
          const bodyBuf = Buffer.from(serialized || JSON.stringify(response), 'utf8');
          res.writeHead(200, {
            ...BASE_SECURITY_HEADERS,
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': bodyBuf.length,
            ...extraHeaders,
          });
          return res.end(bodyBuf);
        }

        return sendJson(res, 405, { error: 'Method not allowed on /mcp' });
      }

      // ---------------- Live SSE Stream (/events) with Last-Event-ID Replay ----------------
      if (req.method === 'GET' && pathname === '/events') {
        const rawPushAgent = urlObj.searchParams.get('push_agent') || '';
        let pushAgent = '';
        if (rawPushAgent) {
          pushAgent = boundAgent ? requireBoundMatch(rawPushAgent, 'push_agent') : normalizeAgent(rawPushAgent, config.aliases);
        }
        const pushKind = String(urlObj.searchParams.get('push_kind') || 'sse_push').trim().slice(0, 40);
        const pushSessionId = String(urlObj.searchParams.get('session_id') || '').trim().slice(0, 120);

        res.writeHead(200, {
          ...BASE_SECURITY_HEADERS,
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        sseClients.set(res, { actor, boundAgent });
        const unregisterPush = pushAgent
          ? autoWake?.registerPushSubscriber(pushAgent, { kind: pushKind, sessionId: pushSessionId })
          : null;

        const lastEventHeader = req.headers['last-event-id'];
        const sinceRaw = urlObj.searchParams.get('since_seq') ?? lastEventHeader;
        const sinceMatch = /^(\d+)(?::\d+)?$/.exec(String(sinceRaw ?? '').trim());
        const sinceSeq = sinceMatch ? Number(sinceMatch[1]) : null;
        const latestSeq = db.getLatestSeq();
        const sseExcluded = boundAgent ? db.getAgentExcludedChannels(boundAgent) : new Set();
        let missed = [];
        let truncated = false;
        if (sinceSeq != null && sinceSeq < latestSeq) {
          const probe = db.readMessages({ since_seq: sinceSeq, limit: 201 });
          if (probe.length > 200) {
            truncated = true;
            missed = probe.slice(0, 200);
          } else {
            missed = probe;
            if (missed.length === 200 && missed[missed.length - 1].seq < latestSeq) {
              truncated = true;
            }
          }
          if (sseExcluded.size) {
            missed = missed.filter((m) => !sseExcluded.has(m.channel));
          }
          if (boundAgent) {
            missed = db.filterMessagesForViewer(missed, boundAgent);
          }
        }

        sseSubSeq += 1;
        res.write(
          `retry: 3000\nid: ${lastSseMsgSeq}:${sseSubSeq}\nevent: ready\ndata: ${JSON.stringify({ latest_seq: latestSeq, version: VERSION, ui_hash: uiBuildHash, ts: nowIso(), truncated })}\n\n`,
        );

        for (const msg of missed) {
          res.write(`id: ${msg.seq}\nevent: message\ndata: ${JSON.stringify(stripVisualHtmlFromMessage(msg))}\n\n`);
        }
        if (truncated) {
          sseSubSeq += 1;
          res.write(
            `id: ${lastSseMsgSeq}:${sseSubSeq}\nevent: replay_truncated\ndata: ${JSON.stringify({ truncated: true, replayed: missed.length, latest_seq: latestSeq })}\n\n`,
          );
        }

        const cleanupSse = () => {
          clearInterval(ka);
          sseClients.delete(res);
          unregisterPush?.();
        };
        const ka = setInterval(() => {
          if (res.writableEnded || res.destroyed) {
            cleanupSse();
            return;
          }
          try {
            res.write(': keepalive\n\n');
          } catch {
            cleanupSse();
          }
        }, 20000);
        req.on('close', cleanupSse);
        return;
      }

      // ---------------- REST API (/api/*) ----------------

      if (req.method === 'GET' && pathname === '/api/config/public') {
        const s = db.getHubSettings();
        return sendJson(res, 200, {
          hubName: config.hubName,
          version: VERSION,
          uiHash: uiBuildHash,
          preset: config.preset,
          labels: config.labels,
          baseUrl: `http://${host}:${serverPort}`,
          rootDir: process.env.AGENT_HUB_DISPLAY_ROOT || config.rootDir,
          defaultHuman: config.defaultHuman,
          currentActor:
            auth.actor === 'teammate'
              ? {
                  role: 'teammate',
                  handle: auth.boundAgent,
                  displayName: auth.displayName || auth.boundAgent,
                }
              : {
                  role: 'owner',
                  handle: config.defaultHuman,
                  displayName: config.defaultHuman,
                },
          bridgeEnabled: Boolean(bridge?.enabled),
          runnersEnabled: Boolean(runner),
          aliases: config.aliases, // lets the composer preview resolve @aliases exactly like the server
          ftsAvailable: db.ftsAvailable,
          projects: db.listProjects(),
          workspaces: db.listWorkspaces(),
          defaultApprovalMode: s.defaultApprovalMode || 'ask',
          autoUpdateClis: Boolean(s.autoUpdateClis),
          a2aCardUrl: '/.well-known/agent-card.json',
          mcpProtocolVersions: SUPPORTED_MCP_VERSIONS,
        });
      }

      // ---------------- About & Diagnostics (Opt-In Update Check) ----------------
      if (req.method === 'GET' && pathname === '/api/about') {
        const stats = db.getDbStats();
        return sendJson(res, 200, {
          name: 'Agent Hub',
          version: VERSION,
          node: process.version,
          platform: process.platform,
          arch: process.arch,
          uptime_sec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
          bind: config.bind || host,
          port: serverPort,
          data_dir: config.dataDir,
          zero_telemetry: true,
          zero_dependencies: true,
          license: 'MIT',
          protocols: {
            mcp: LATEST_MCP_VERSION,
            mcp_apps: 'SEP-1865',
            a2a: '1.0',
          },
          counts: {
            mcp_tools: MCP_TOOLS.length,
            setup_clients: SUPPORTED_SETUP_CLIENTS.length,
            model_presets: MODEL_PRESETS.length,
            acp_presets: ACP_PRESETS.length,
            cli_presets: CLI_PRESETS.length,
            channels: stats.channels,
            messages: stats.messages,
            agents: stats.agents,
            claims: stats.claims,
            findings: stats.findings,
            memories: stats.memories,
            secrets: stats.secrets,
            skills: db.listSkills({}).length,
            automations: db.listAutomations({}).length,
          },
          links: ABOUT_LINKS,
        });
      }

      if (req.method === 'GET' && pathname === '/api/about/check-update') {
        const fetchFn = options.fetchImpl || globalThis.fetch;
        const apiUrl = options.updateCheckUrl || GITHUB_RELEASES_LATEST_API;
        try {
          const upstream = await fetchFn(apiUrl, {
            method: 'GET',
            headers: {
              Accept: 'application/vnd.github+json',
              'User-Agent': `agent-hub/${VERSION}`,
            },
            signal: AbortSignal.timeout(5000),
          });
          if (!upstream.ok) {
            const reason =
              upstream.status === 403 || upstream.status === 429
                ? 'GitHub API rate limit reached — try again later.'
                : `Release check returned HTTP ${upstream.status}.`;
            return sendJson(res, 200, {
              ok: false,
              current: VERSION,
              error: reason,
            });
          }
          const data = await upstream.json();
          const rawTag = String(data?.tag_name || '').trim();
          const latest = rawTag.replace(/^(?:studio-)?v/i, '');
          if (!latest || !/^\d+\.\d+\.\d+/.test(latest)) {
            return sendJson(res, 200, {
              ok: false,
              current: VERSION,
              error: 'Latest release tag could not be parsed.',
            });
          }
          const rawUrl = String(data?.html_url || '').trim();
          const releaseUrl = /^https:\/\/github\.com\/MythikWolf\/agent-hub\//i.test(rawUrl)
            ? rawUrl
            : ABOUT_LINKS.releases;
          return sendJson(res, 200, {
            ok: true,
            current: VERSION,
            latest,
            update_available: compareSemver(latest, VERSION) > 0,
            release_url: releaseUrl,
            published_at: typeof data?.published_at === 'string' ? data.published_at : null,
          });
        } catch (err) {
          const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
          return sendJson(res, 200, {
            ok: false,
            current: VERSION,
            error: isTimeout
              ? 'Update check timed out (offline or blocked network).'
              : 'Could not reach GitHub Releases (offline or network unavailable).',
          });
        }
      }

      // ---------------- Attention Inbox, MCP Traces & Open-File ----------------
      if (req.method === 'GET' && pathname === '/api/attention') {
        const rawAgent = urlObj.searchParams.get('agent') || '';
        const targetAgent =
          actor === 'teammate'
            ? boundAgent
            : boundAgent
              ? requireBoundMatch(rawAgent, 'agent')
              : normalizeAgent(rawAgent, config.aliases) || config.defaultHuman;
        const workspaceId = urlObj.searchParams.get('workspace_id') || urlObj.searchParams.get('workspaceId') || null;
        return sendJson(res, 200, getAttentionPayload({ agent: targetAgent, workspaceId }));
      }

      if (req.method === 'POST' && pathname === '/api/attention/read') {
        const body = await readJsonBody(req);
        const rawAgent = body?.agent || '';
        const targetAgent =
          actor === 'teammate'
            ? boundAgent
            : boundAgent
              ? requireBoundMatch(rawAgent, 'agent')
              : normalizeAgent(rawAgent || config.defaultHuman, config.aliases) || config.defaultHuman;
        const rawWs = body?.workspace_id ?? body?.workspaceId ?? null;
        const workspaceId =
          rawWs && String(rawWs).trim() && String(rawWs).trim().toLowerCase() !== 'all'
            ? String(rawWs).trim().toLowerCase()
            : null;
        let targetSeq;
        if (body?.seq !== undefined && body?.seq !== null && body?.seq !== '') {
          const parsedSeq = Number(body.seq);
          if (!Number.isInteger(parsedSeq) || parsedSeq < 0) {
            throw new HttpError(400, 'seq must be a non-negative integer');
          }
          targetSeq = parsedSeq;
        } else {
          targetSeq = db.getLatestSeq(workspaceId);
        }
        const cursor = db.setCursor(targetAgent, targetSeq);
        broadcastAttention();
        const summary = getAttentionPayload({ agent: targetAgent, workspaceId });
        return sendJson(res, 200, {
          ok: true,
          agent: targetAgent,
          cursor,
          ...summary,
        });
      }

      if (pathname === '/api/mcp/traces') {
        if (actor === 'teammate') {
          throw new HttpError(403, 'MCP protocol traces are limited to the room owner');
        }
        if (req.method === 'GET') {
          const traces = mcpTraces.list({
            limit: urlObj.searchParams.get('limit') || 150,
            agent: urlObj.searchParams.get('agent') || '',
            transport: urlObj.searchParams.get('transport') || '',
            method: urlObj.searchParams.get('method') || '',
            tool: urlObj.searchParams.get('tool') || '',
            query: urlObj.searchParams.get('query') || '',
          });
          return sendJson(res, 200, {
            count: traces.length,
            traces,
            stats: mcpTraces.stats(),
          });
        }
        if (req.method === 'DELETE') {
          if (boundAgent) throw new HttpError(403, 'Scoped agent tokens cannot clear MCP traces');
          mcpTraces.clear();
          return sendJson(res, 200, { ok: true, count: 0, traces: [], stats: mcpTraces.stats() });
        }
      }

      if (req.method === 'POST' && pathname === '/api/open-file') {
        if (boundAgent) {
          throw new HttpError(403, 'Scoped agent tokens cannot open files in a local editor');
        }
        const body = await readJsonBody(req);
        const rawFile = String(body.file_path ?? body.file ?? body.path ?? '').trim();
        if (!rawFile || rawFile.includes('\0')) {
          throw new HttpError(400, 'file_path is required');
        }

        const workspaces = db.listWorkspaces({ includeArchived: false });
        const allowedRoots = [];
        const addRoot = (dir) => {
          if (!dir || typeof dir !== 'string') return;
          try {
            const real = fs.realpathSync(path.resolve(dir));
            if (!allowedRoots.includes(real)) allowedRoots.push(real);
          } catch {
            const resolved = path.resolve(dir);
            if (!allowedRoots.includes(resolved)) allowedRoots.push(resolved);
          }
        };
        addRoot(config.rootDir);
        for (const ws of workspaces) {
          if (ws.cwd) addRoot(ws.cwd);
        }

        // Resolve relative file_path against selected workspace cwd or ROOT_DIR
        let baseDir = config.rootDir;
        if (body.workspace_id) {
          const ws = db.getWorkspace(body.workspace_id);
          if (ws?.cwd) baseDir = ws.cwd;
        }
        const candidatePath = path.isAbsolute(rawFile) ? path.resolve(rawFile) : path.resolve(baseDir, rawFile);
        if (!fs.existsSync(candidatePath)) {
          // Check containment before returning 404 so outside paths always get 403
          if (!allowedRoots.some((root) => isPathInsideRoot(candidatePath, root))) {
            throw new HttpError(403, 'Path is outside registered workspace roots');
          }
          throw new HttpError(404, `File not found: ${rawFile}`);
        }

        let targetReal;
        try {
          targetReal = fs.realpathSync(candidatePath);
        } catch {
          throw new HttpError(404, `File not found: ${rawFile}`);
        }
        if (!allowedRoots.some((root) => isPathInsideRoot(targetReal, root))) {
          throw new HttpError(403, 'Path is outside registered workspace roots');
        }
        let st;
        try {
          st = fs.statSync(targetReal);
        } catch {
          throw new HttpError(404, `File not found: ${rawFile}`);
        }
        if (!st.isFile()) {
          throw new HttpError(400, 'Target path must be a regular file');
        }

        const lineNum = body.line != null && Number.isInteger(Number(body.line)) && Number(body.line) > 0 ? Number(body.line) : null;
        const detected = detectInstalledEditors(process.env, process.platform);
        const requestedEditor = body.editor ? String(body.editor).trim().toLowerCase() : '';
        if (requestedEditor && !ALLOWED_EDITORS.some((e) => e.id === requestedEditor)) {
          throw new HttpError(400, `Unsupported editor '${requestedEditor}'`);
        }
        const chosen = requestedEditor ? detected.find((e) => e.id === requestedEditor) || null : detected[0] || null;
        const availableEditors = detected.map((e) => e.id);

        if (body.dry_run === true || body.detect_only === true) {
          return sendJson(res, 200, {
            ok: true,
            dry_run: true,
            file: targetReal,
            line: lineNum,
            editor: chosen ? chosen.id : null,
            available_editors: availableEditors,
          });
        }
        if (!chosen) {
          return sendJson(res, 404, {
            error: 'No supported local editor found on PATH',
            file: targetReal,
            available_editors: availableEditors,
          });
        }

        const args = [...chosen.prefixArgs, ...chosen.gotoArgs(targetReal, lineNum)];
        if (chosen.viaCmd && args.some((a) => WIN_CMD_UNSAFE_RE.test(String(a)))) {
          return sendJson(res, 500, {
            ok: false,
            error: `Cannot safely launch ${chosen.id} via .cmd shim for path containing shell metacharacters`,
          });
        }
        try {
          await new Promise((resolve, reject) => {
            let settled = false;
            const done = (fn, val) => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              fn(val);
            };
            const timer = setTimeout(() => done(resolve), 1500);
            timer.unref?.();
            let child;
            try {
              child = spawn(chosen.file, args, {
                detached: true,
                stdio: 'ignore',
                windowsHide: true,
                shell: false,
              });
            } catch (err) {
              return done(reject, err);
            }
            // Attach error handler BEFORE unref() so async spawn errors (e.g. ENOENT) never crash Node.
            child.on('error', (err) => {
              if (!settled) done(reject, err);
            });
            child.once('spawn', () => {
              try {
                child.unref();
              } catch {
                /* ignore */
              }
              done(resolve);
            });
          });
        } catch (err) {
          const errCode = typeof err?.code === 'string' && /^[A-Z0-9_]{1,32}$/.test(err.code) ? err.code : '';
          return sendJson(res, 500, {
            ok: false,
            error: errCode ? `Failed to launch ${chosen.id} (${errCode})` : `Failed to launch ${chosen.id}`,
          });
        }
        return sendJson(res, 200, {
          ok: true,
          file: targetReal,
          line: lineNum,
          editor: chosen.id,
          available_editors: availableEditors,
        });
      }

      // ---------------- Hub Settings & Online Backups (Phase 9, owner-only) ----------------
      if (pathname === '/api/settings' && req.method === 'GET') {
        requireOwner('Viewing full hub settings is limited to the owner in the web UI');
        const settings = db.getHubSettings();
        return sendJson(res, 200, {
          settings,
          effective: {
            hubName: config.hubName,
            defaultHuman: config.defaultHuman,
            maxHops: runner ? runner.maxHops : config.runners.maxHops,
            preset: config.preset,
            host,
            port: serverPort,
            baseUrl: `http://${host}:${serverPort}`,
            rootDir: process.env.AGENT_HUB_DISPLAY_ROOT || config.rootDir,
            version: VERSION,
            uiHash: uiBuildHash,
            allowedOrigins: config.allowedOrigins,
            bridgeEnabled: Boolean(bridge?.enabled),
            runnersEnabled: Boolean(runner),
            protectedFolders: config.runners.protectedFolders,
          },
          dbStats: db.getDbStats(),
          backups: db.listBackups(path.join(config.dataDir, 'backups')),
        });
      }
      if (pathname === '/api/settings' && req.method === 'PATCH') {
        requireOwner('Changing hub settings is limited to the owner in the web UI');
        const body = await readJsonBody(req);
        const settings = db.updateHubSettings(body);
        config.hubName = settings.hubName || baseHubName;
        config.defaultHuman = settings.defaultHuman || baseDefaultHuman;
        db.defaultHuman = config.defaultHuman;
        const effectiveMaxHops = settings.maxHops || baseMaxHops;
        config.runners.maxHops = effectiveMaxHops;
        if (runner) runner.maxHops = effectiveMaxHops;
        const effective = {
          hubName: config.hubName,
          defaultHuman: config.defaultHuman,
          maxHops: effectiveMaxHops,
          preset: config.preset,
          host,
          port: serverPort,
          baseUrl: `http://${host}:${serverPort}`,
          rootDir: process.env.AGENT_HUB_DISPLAY_ROOT || config.rootDir,
          version: VERSION,
          uiHash: uiBuildHash,
          allowedOrigins: config.allowedOrigins,
          bridgeEnabled: Boolean(bridge?.enabled),
          runnersEnabled: Boolean(runner),
          protectedFolders: config.runners.protectedFolders,
        };
        broadcastEvent('settings_updated', { settings, effective }, null, true);
        return sendJson(res, 200, { settings, effective });
      }

      // ---------------- v3.6 Remote / Mobile One-Tap Pairing & Tailscale / Origin Helper (owner-only) ----------------
      if (pathname === '/api/remote-access' && req.method === 'GET') {
        requireOwner('Viewing remote access settings is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        const tailscale = options.detectTailscale
          ? await options.detectTailscale()
          : await detectTailscaleStatus(options.tailscaleExecFile || execFile);
        const lanUrls = detectLanUrls(serverPort, options.networkInterfacesImpl || os.networkInterfaces);
        const localHost = host === '0.0.0.0' ? '127.0.0.1' : host;
        const chatgptOriginsEnabled = CHATGPT_ORIGINS.every((o) => allowedOriginSet.has(o));
        return sendJson(res, 200, {
          ok: true,
          port: serverPort,
          localUrl: `http://${localHost}:${serverPort}`,
          lanUrls,
          tailscale,
          allowedOrigins: [...config.allowedOrigins],
          chatgptOriginsEnabled,
          tunnelCommands: {
            tailscaleFunnel: `tailscale funnel ${serverPort}`,
            cloudflared: `cloudflared tunnel --url http://127.0.0.1:${serverPort}`,
          },
        });
      }

      if (pathname === '/api/remote-access/origins' && req.method === 'POST') {
        requireOwner('Updating allowed remote origins is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        const body = await readJsonBody(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          throw new HttpError(400, 'Request body must be a JSON object');
        }
        if (body.enableChatGPT !== undefined && typeof body.enableChatGPT !== 'boolean') {
          throw new HttpError(400, 'enableChatGPT must be a boolean');
        }

        const nextSet = new Set(config.allowedOrigins);
        const addedSet = new Set(persistedOriginsState.added);
        const removedSet = new Set(persistedOriginsState.removed);

        const addOriginEntry = (origin) => {
          nextSet.add(origin);
          addedSet.add(origin);
          removedSet.delete(origin);
        };
        const removeOriginEntry = (origin) => {
          nextSet.delete(origin);
          addedSet.delete(origin);
          if (baseConfigOrigins.includes(origin)) removedSet.add(origin);
        };

        if (body.addOrigin !== undefined) {
          const valid = validateStrictHttpsOrigin(body.addOrigin);
          if (!valid) {
            throw new HttpError(
              400,
              'addOrigin must be an exact https:// origin with no wildcards, credentials, paths, queries, or fragments',
            );
          }
          addOriginEntry(valid);
        }

        if (body.removeOrigin !== undefined) {
          if (typeof body.removeOrigin !== 'string' || !body.removeOrigin.trim()) {
            throw new HttpError(400, 'removeOrigin must be a non-empty origin string');
          }
          const trimmed = body.removeOrigin.trim();
          let normalized = trimmed;
          try {
            normalized = new URL(trimmed).origin;
          } catch {
            normalized = trimmed;
          }
          removeOriginEntry(trimmed);
          removeOriginEntry(normalized);
        }

        if (body.enableChatGPT === true) {
          for (const origin of CHATGPT_ORIGINS) addOriginEntry(origin);
        } else if (body.enableChatGPT === false) {
          for (const origin of CHATGPT_ORIGINS) removeOriginEntry(origin);
        }

        persistedOriginsState = { added: [...addedSet], removed: [...removedSet] };
        savePersistedOriginsState(persistedOriginsState);
        const allowedOrigins = syncAllowedOrigins([...nextSet]);
        const chatgptOriginsEnabled = CHATGPT_ORIGINS.every((o) => allowedOriginSet.has(o));
        broadcastEvent(
          'settings_updated',
          {
            settings: db.getHubSettings(),
            effective: {
              hubName: config.hubName,
              defaultHuman: config.defaultHuman,
              maxHops: runner ? runner.maxHops : config.runners.maxHops,
              preset: config.preset,
              host,
              port: serverPort,
              baseUrl: `http://${host}:${serverPort}`,
              rootDir: process.env.AGENT_HUB_DISPLAY_ROOT || config.rootDir,
              version: VERSION,
              uiHash: uiBuildHash,
              allowedOrigins: [...allowedOrigins],
              bridgeEnabled: Boolean(bridge?.enabled),
              runnersEnabled: Boolean(runner),
              protectedFolders: config.runners.protectedFolders,
            },
          },
          null,
          true,
        );
        return sendJson(res, 200, {
          ok: true,
          allowedOrigins,
          chatgptOriginsEnabled,
        });
      }
      if (pathname === '/api/backups' && req.method === 'GET') {
        requireOwner('Viewing backups is limited to the owner in the web UI');
        return sendJson(res, 200, { ok: true, backups: db.listBackups(path.join(config.dataDir, 'backups')) });
      }
      if (pathname === '/api/backups' && req.method === 'POST') {
        requireOwner('Creating backups is limited to the owner in the web UI');
        const backupsDir = path.join(config.dataDir, 'backups');
        const backup = db.createOnlineBackup(backupsDir);
        return sendJson(res, 201, {
          ok: true,
          name: backup.name,
          size_bytes: backup.size_bytes,
          bytes: backup.bytes,
          created_at: backup.created_at,
          sha256: backup.sha256,
          integrity: backup.integrity,
          backup,
          backups: db.listBackups(backupsDir),
        });
      }
      const backupDownloadMatch = /^\/api\/backups\/([^/]+)\/download$/.exec(pathname);
      if (backupDownloadMatch && req.method === 'GET') {
        requireOwner('Downloading backups is limited to the owner in the web UI');
        let rawName;
        try {
          rawName = decodeURIComponent(backupDownloadMatch[1]);
        } catch {
          throw new HttpError(400, 'Malformed backup filename');
        }
        const resolved = db.resolveBackupFile(path.join(config.dataDir, 'backups'), rawName);
        if (!resolved) throw new HttpError(404, `Backup '${rawName}' not found`);
        res.writeHead(200, {
          ...BASE_SECURITY_HEADERS,
          'Content-Type': 'application/x-sqlite3',
          'Content-Disposition': `attachment; filename="${resolved.name}"`,
          'Content-Length': String(resolved.size_bytes),
          'Cache-Control': 'no-store',
        });
        const stream = fs.createReadStream(resolved.fullPath);
        stream.on('error', () => {
          if (!res.writableEnded) res.end();
        });
        stream.pipe(res);
        return;
      }

      // ---------------- Shared Secrets Vault (OS Keychain-backed, async lookups, never plaintext in logs/traces) ----------------
      const keychainGet = async (k) => {
        if (!secretKeychain) return null;
        return typeof secretKeychain.getAsync === 'function' ? await secretKeychain.getAsync(k) : secretKeychain.get(k);
      };
      const keychainSet = async (k, v) => {
        if (!secretKeychain) return false;
        return typeof secretKeychain.setAsync === 'function' ? await secretKeychain.setAsync(k, v) : secretKeychain.set(k, v);
      };
      const keychainDelete = async (k) => {
        if (!secretKeychain) return false;
        return typeof secretKeychain.deleteAsync === 'function' ? await secretKeychain.deleteAsync(k) : secretKeychain.delete(k);
      };

      if (pathname === '/api/secrets' && req.method === 'GET') {
        if (actor === 'teammate') {
          throw new HttpError(403, 'Viewing shared secrets is limited to the owner in the web UI');
        }
        const agentFilter = boundAgent || (urlObj.searchParams.get('agent') ? normalizeAgent(urlObj.searchParams.get('agent'), config.aliases) : null);
        const rawSecrets = db.listSecrets({ agent: agentFilter });
        const secrets = await Promise.all(
          rawSecrets.map(async (s) => {
            let hasValue = false;
            try {
              hasValue = (await keychainGet(`secret.${s.name}`)) != null;
            } catch {
              hasValue = false;
            }
            return { ...s, has_value: hasValue };
          }),
        );
        return sendJson(
          res,
          200,
          {
            ok: true,
            store: secretKeychain.storeName,
            secrets,
          },
          { 'Cache-Control': 'no-store' },
        );
      }

      if (pathname === '/api/secrets' && req.method === 'POST') {
        requireOwner('Managing shared secrets is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        const body = await readJsonBody(req);
        const normName = db.normalizeSecretName(body.name);
        const existingMeta = db.getSecretMeta(normName);
        const hasNewValue = body.value !== undefined && String(body.value).trim() !== '';
        if (!hasNewValue && !existingMeta) {
          throw new HttpError(400, 'Secret value is required');
        }
        if (hasNewValue) {
          await keychainSet(`secret.${normName}`, String(body.value));
        }
        const createdBy = normalizeAgent(body.sender || body.created_by || config.defaultHuman, config.aliases) || config.defaultHuman;
        const allowedAgents =
          body.allowed_agents !== undefined ? body.allowed_agents : existingMeta ? existingMeta.allowed_agents : [];
        const description =
          body.description !== undefined ? body.description : existingMeta ? existingMeta.description : '';
        const { secret, rotated } = db.upsertSecretMeta({
          name: normName,
          description,
          allowed_agents: allowedAgents,
          created_by: createdBy,
        });
        const enrichedSecret = {
          ...secret,
          has_value: (await keychainGet(`secret.${normName}`)) != null,
        };
        broadcastEvent('secrets_updated', { name: normName, rotated });

        let announcement = null;
        if (body.announce === true) {
          const ch = normalizeChannel(body.channel || 'general');
          const unrestricted = !secret.allowed_agents.length || secret.allowed_agents.includes('*');
          const recipients = unrestricted ? [] : secret.allowed_agents;
          const targetText = unrestricted ? 'all connected agents' : recipients.map((a) => `@${a}`).join(', ');
          const verb = rotated ? 'rotated' : 'shared';
          const descNote = secret.description ? ` — ${secret.description}` : '';
          announcement = postAndBroadcast({
            channel: ch,
            sender: createdBy,
            to: recipients,
            kind: 'status',
            subject: `Secret ${verb}: ${normName}`,
            body: `Secret \`${normName}\` ${verb} with ${targetText}${descNote}. Value stored in ${secretKeychain.storeName} (not in chat/DB). Authorized agents: call \`hub_secret_get({ name: "${normName}" })\`.`,
            meta: {
              actor: actor === 'human' ? 'human' : 'api',
              secret_notice: normName,
              ...(unrestricted ? { mention_all: true } : {}),
            },
            wake: body.wake !== false,
            client: 'web',
          });
        }
        return sendJson(
          res,
          201,
          { ok: true, secret: enrichedSecret, rotated, announced_seq: announcement?.message?.seq ?? null },
          { 'Cache-Control': 'no-store' },
        );
      }

      const secretRevealMatch = /^\/api\/secrets\/([^/]+)\/reveal$/.exec(pathname);
      if (secretRevealMatch && req.method === 'POST') {
        requireOwner('Revealing secret values is limited to the owner in the web UI');
        let decodedName;
        try {
          decodedName = decodeURIComponent(secretRevealMatch[1]);
        } catch {
          throw new HttpError(400, 'Malformed secret name');
        }
        const normName = db.normalizeSecretName(decodedName);
        const meta = db.getSecretMeta(normName);
        if (!meta) throw new HttpError(404, `Secret "${normName}" not found`);
        const value = await keychainGet(`secret.${normName}`);
        if (value == null) throw new HttpError(404, `Secret "${normName}" is missing from OS Keychain`);
        db.recordSecretAccess(normName, config.defaultHuman, 'reveal');
        return sendJson(res, 200, { ok: true, name: normName, value }, { 'Cache-Control': 'no-store' });
      }

      const secretAuditMatch = /^\/api\/secrets\/([^/]+)\/audit$/.exec(pathname);
      if (secretAuditMatch && req.method === 'GET') {
        requireOwner('Viewing secret access audit logs is limited to the owner in the web UI');
        let decodedName;
        try {
          decodedName = decodeURIComponent(secretAuditMatch[1]);
        } catch {
          throw new HttpError(400, 'Malformed secret name');
        }
        const normName = db.normalizeSecretName(decodedName);
        return sendJson(res, 200, { ok: true, name: normName, log: db.listSecretAccessLog(normName) }, { 'Cache-Control': 'no-store' });
      }

      const secretItemMatch = /^\/api\/secrets\/([^/]+)$/.exec(pathname);
      if (secretItemMatch && req.method === 'DELETE') {
        requireOwner('Deleting shared secrets is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        let decodedName;
        try {
          decodedName = decodeURIComponent(secretItemMatch[1]);
        } catch {
          throw new HttpError(400, 'Malformed secret name');
        }
        const normName = db.normalizeSecretName(decodedName);
        const deleted = db.deleteSecretMeta(normName, config.defaultHuman);
        await keychainDelete(`secret.${normName}`);
        if (!deleted) throw new HttpError(404, `Secret "${normName}" not found`);
        broadcastEvent('secrets_updated', { name: normName, deleted: true });
        return sendJson(res, 200, { ok: true, deleted: true, name: normName }, { 'Cache-Control': 'no-store' });
      }

      // ---------------- Git Worktree Isolation & Merge Manager ----------------
      const resolveWorktreeRepoRoot = (workspaceId) => {
        const cleanWs = workspaceId && String(workspaceId).trim() && String(workspaceId).trim().toLowerCase() !== 'all'
          ? String(workspaceId).trim().toLowerCase()
          : '';
        if (cleanWs) {
          const ws = db.getWorkspace(cleanWs);
          if (ws?.cwd) return ws.cwd;
        }
        const defWs = db.getWorkspace('default');
        return defWs?.cwd || config.rootDir || process.cwd();
      };

      const resolveTargetCwd = async ({ cwd = '', channel = '', workspace = '', workspace_id = '', repo = '' } = {}) => {
        const cleanChannel = channel ? normalizeChannel(channel) : '';
        const chRow = cleanChannel ? db.getChannel(cleanChannel) : null;
        const cleanWs = String(workspace || workspace_id || chRow?.workspace_id || 'default').trim().toLowerCase() || 'default';
        const binding = cleanChannel ? db.getChannelWorktree(cleanChannel, cleanWs) : null;

        let targetCwd = '';
        let repoInfo = null;
        if (repo && String(repo).trim()) {
          const rawRepo = String(repo);
          if (/[\0\r\n]/.test(rawRepo)) throw new HttpError(400, 'Invalid repo parameter');
          const wsRoot = resolveWorktreeRepoRoot(cleanWs);
          const projCfg = loadProjectConfig(wsRoot);
          const matchedRepo = resolveWorkspaceRepo(wsRoot, rawRepo, {
            ignoreRepositories: projCfg.ignoreRepositories,
          });
          if (!matchedRepo) {
            throw new HttpError(403, 'Repository is outside discovered workspace repositories');
          }
          targetCwd = matchedRepo.path;
          repoInfo = matchedRepo;
        } else if (cwd && String(cwd).trim()) {
          const raw = String(cwd).trim();
          if (/[\0\r\n]/.test(raw)) throw new HttpError(400, 'Invalid cwd parameter');
          targetCwd = path.resolve(raw);
        } else if (binding?.worktree_path) {
          const exists = await fsp
            .stat(binding.worktree_path)
            .then((s) => s.isDirectory())
            .catch(() => false);
          if (exists) targetCwd = binding.worktree_path;
        }
        if (!targetCwd) {
          targetCwd = resolveWorktreeRepoRoot(cleanWs);
        }
        const st = await fsp.stat(targetCwd).catch(() => null);
        if (!st?.isDirectory()) {
          throw new HttpError(400, `Working directory does not exist: ${targetCwd}`);
        }
        return {
          cwd: targetCwd,
          channel: cleanChannel || (cleanWs === 'default' ? 'general' : `${cleanWs}__general`),
          workspaceId: cleanWs,
          worktreeBinding: binding,
          repoInfo,
        };
      };

      // ---------------- v3.9.0 Project Config (agent-hub.json / t3.json / .worktreeinclude) ----------------
      if (pathname === '/api/project-config' && req.method === 'GET') {
        requireOwner('Viewing project configuration is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        const wsId = urlObj.searchParams.get('workspace_id') || urlObj.searchParams.get('workspace') || '';
        const wsCwd = resolveWorktreeRepoRoot(wsId);
        const cfg = loadProjectConfig(wsCwd);
        return sendJson(res, 200, { ok: true, rootDir: wsCwd, ...cfg });
      }

      if (pathname === '/api/project-config/init' && req.method === 'POST') {
        requireLocalOwner(
          req,
          'Initializing agent-hub.json is limited to the local owner in the web UI',
          'Initializing project configuration is only available directly on the computer running Agent Hub',
        );
        const body = await readJsonBody(req).catch(() => ({}));
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          throw new HttpError(400, 'Request body must be a JSON object');
        }
        const wsId = body.workspace_id || body.workspace || '';
        const wsCwd = resolveWorktreeRepoRoot(wsId);
        const dryRun = Boolean(body.dryRun ?? body.dry_run);
        const overwrite = Boolean(body.overwrite);
        const result = initProjectConfig(wsCwd, { dryRun, overwrite });
        return sendJson(res, dryRun ? 200 : 201, result);
      }

      if (pathname === '/api/worktrees' && req.method === 'GET') {
        const wsId = urlObj.searchParams.get('workspace_id') || '';
        const repoHint = resolveWorktreeRepoRoot(wsId);
        const listing = await listWorktrees(repoHint, { env: options.runnerEnv || process.env, dataDir: config.dataDir });
        return sendJson(res, 200, listing);
      }

      if (pathname === '/api/worktrees' && req.method === 'POST') {
        requireOwner('Creating git worktrees is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        const body = await readJsonBody(req);
        const repoHint = resolveWorktreeRepoRoot(body.workspace_id || '');
        const created = await createWorktree(
          repoHint,
          {
            agent: body.agent,
            slug: body.slug,
            base_branch: body.base_branch || '',
            ...(body.bootstrap !== undefined ? { bootstrap: body.bootstrap !== false } : {}),
          },
          { env: options.runnerEnv || process.env, dataDir: config.dataDir },
        );
        broadcastEvent('worktrees_updated', { action: 'created', id: created.worktree.id, workspace_id: body.workspace_id || 'default' });
        return sendJson(res, 201, created);
      }

      if (pathname === '/api/worktrees/prune' && req.method === 'POST') {
        requireOwner('Pruning git worktrees is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        const body = await readJsonBody(req).catch(() => ({}));
        const wsId = body.workspace_id || body.workspace || '';
        const repoHint = resolveWorktreeRepoRoot(wsId);
        const result = await pruneCleanWorktrees(repoHint, {
          env: options.runnerEnv || process.env,
          dataDir: config.dataDir,
          maxAgeMs: Number(body.maxAgeMs ?? body.max_age_ms ?? 0) || 0,
        });
        broadcastEvent('worktrees_updated', { action: 'pruned', workspace_id: wsId || 'default', pruned: result.pruned?.length || 0 });
        return sendJson(res, 200, result);
      }

      const wtDiffMatch = /^\/api\/worktrees\/([^/]+)\/diff$/.exec(pathname);
      if (wtDiffMatch && req.method === 'GET') {
        let wtId;
        try {
          wtId = decodeURIComponent(wtDiffMatch[1]);
        } catch {
          throw new HttpError(400, 'Malformed worktree id');
        }
        const wsId = urlObj.searchParams.get('workspace_id') || '';
        const baseBranch = urlObj.searchParams.get('base_branch') || '';
        const repoHint = resolveWorktreeRepoRoot(wsId);
        const diff = await getWorktreeDiff(
          repoHint,
          wtId,
          { base_branch: baseBranch },
          { env: options.runnerEnv || process.env, dataDir: config.dataDir },
        );
        return sendJson(res, 200, diff);
      }

      const wtMergeMatch = /^\/api\/worktrees\/([^/]+)\/merge$/.exec(pathname);
      if (wtMergeMatch && req.method === 'POST') {
        requireOwner('Merging git worktrees is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        let wtId;
        try {
          wtId = decodeURIComponent(wtMergeMatch[1]);
        } catch {
          throw new HttpError(400, 'Malformed worktree id');
        }
        const body = await readJsonBody(req);
        const repoHint = resolveWorktreeRepoRoot(body.workspace_id || '');
        const result = await mergeWorktree(
          repoHint,
          wtId,
          { strategy: body.strategy || 'merge', remove_after: body.remove_after === true },
          { env: options.runnerEnv || process.env, dataDir: config.dataDir },
        );
        if (!result.ok && result.conflict) {
          return sendJson(res, 409, {
            ok: false,
            conflict: true,
            id: result.id,
            branch: result.branch,
            base_branch: result.base_branch,
            error: result.error,
          });
        }
        broadcastEvent('worktrees_updated', { action: 'merged', id: result.id, workspace_id: body.workspace_id || 'default' });
        return sendJson(res, 200, result);
      }

      const wtItemMatch = /^\/api\/worktrees\/([^/]+)$/.exec(pathname);
      if (wtItemMatch && req.method === 'DELETE') {
        requireOwner('Removing git worktrees is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        let wtId;
        try {
          wtId = decodeURIComponent(wtItemMatch[1]);
        } catch {
          throw new HttpError(400, 'Malformed worktree id');
        }
        const body = await readJsonBody(req).catch(() => ({}));
        const wsId = urlObj.searchParams.get('workspace_id') || body.workspace_id || '';
        const force =
          urlObj.searchParams.get('force') === 'true' ||
          urlObj.searchParams.get('force') === '1' ||
          body.force === true;
        const repoHint = resolveWorktreeRepoRoot(wsId);
        const result = await removeWorktree(
          repoHint,
          wtId,
          { force },
          { env: options.runnerEnv || process.env, dataDir: config.dataDir },
        );
        broadcastEvent('worktrees_updated', { action: 'removed', id: result.id, workspace_id: wsId || 'default' });
        return sendJson(res, 200, result);
      }

      // ---------------- v3.0 Git Inspector, Write, PR & Checkpoints (/api/git/*, owner-only) ----------------
      if (pathname.startsWith('/api/git/')) {
        requireOwner('Git inspector and write operations are limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        const gitEnv = options.runnerEnv || process.env;

        if (req.method === 'GET' && pathname === '/api/git/status') {
          const target = await resolveTargetCwd({
            cwd: urlObj.searchParams.get('cwd') || '',
            channel: urlObj.searchParams.get('channel') || '',
            workspace: urlObj.searchParams.get('workspace') || urlObj.searchParams.get('workspace_id') || '',
            repo: urlObj.searchParams.get('repo') || '',
          });
          const status = await getGitStatus(target.cwd, { env: gitEnv });
          return sendJson(res, 200, {
            ...status,
            worktree: target.worktreeBinding || null,
            channel_worktree: target.worktreeBinding || null,
            ...(target.repoInfo
              ? {
                  repo: {
                    id: target.repoInfo.id,
                    name: target.repoInfo.name,
                    relPath: target.repoInfo.relPath,
                    isRoot: target.repoInfo.isRoot,
                  },
                }
              : {}),
          });
        }

        if (req.method === 'GET' && pathname === '/api/git/diff') {
          const target = await resolveTargetCwd({
            cwd: urlObj.searchParams.get('cwd') || '',
            channel: urlObj.searchParams.get('channel') || '',
            workspace: urlObj.searchParams.get('workspace') || urlObj.searchParams.get('workspace_id') || '',
            repo: urlObj.searchParams.get('repo') || '',
          });
          const diff = await getGitDiff(target.cwd, {
            scope: urlObj.searchParams.get('scope') || 'unstaged',
            file: urlObj.searchParams.get('file') || '',
            base: urlObj.searchParams.get('base') || '',
            fromRef: urlObj.searchParams.get('from') || urlObj.searchParams.get('fromRef') || '',
            toRef: urlObj.searchParams.get('to') || urlObj.searchParams.get('toRef') || '',
            env: gitEnv,
          });
          return sendJson(res, 200, {
            ...diff,
            ...(target.repoInfo
              ? {
                  repo: {
                    id: target.repoInfo.id,
                    name: target.repoInfo.name,
                    relPath: target.repoInfo.relPath,
                    isRoot: target.repoInfo.isRoot,
                  },
                }
              : {}),
          });
        }

        if (req.method === 'POST' && pathname === '/api/git/stage') {
          const body = await readJsonBody(req);
          const target = await resolveTargetCwd(body);
          const result = await stageFiles(target.cwd, body.files || [], { env: gitEnv });
          invalidateFileCache(target.cwd);
          return sendJson(res, 200, result);
        }

        if (req.method === 'POST' && pathname === '/api/git/unstage') {
          const body = await readJsonBody(req);
          const target = await resolveTargetCwd(body);
          const result = await unstageFiles(target.cwd, body.files || [], { env: gitEnv });
          return sendJson(res, 200, result);
        }

        if (req.method === 'POST' && pathname === '/api/git/discard') {
          const body = await readJsonBody(req);
          const target = await resolveTargetCwd(body);
          const result = await discardFiles(target.cwd, body.files || [], {
            includeUntracked: Boolean(body.includeUntracked ?? body.include_untracked),
            env: gitEnv,
          });
          invalidateFileCache(target.cwd);
          return sendJson(res, 200, result);
        }

        if (req.method === 'POST' && pathname === '/api/git/commit') {
          const body = await readJsonBody(req);
          const target = await resolveTargetCwd(body);
          const result = await commitChanges(target.cwd, {
            message: body.message || '',
            amend: Boolean(body.amend),
            stageAll: Boolean(body.stageAll ?? body.stage_all),
            env: gitEnv,
          });
          invalidateFileCache(target.cwd);
          return sendJson(res, 200, result);
        }

        if (req.method === 'POST' && pathname === '/api/git/push') {
          const body = await readJsonBody(req);
          const target = await resolveTargetCwd(body);
          const result = await pushBranch(target.cwd, {
            remote: body.remote || 'origin',
            setUpstream: body.setUpstream !== false && body.set_upstream !== false,
            branch: body.branch || '',
            force: Boolean(body.force),
            env: gitEnv,
          });
          return sendJson(res, 200, result);
        }

        if (req.method === 'POST' && pathname === '/api/git/pull') {
          const body = await readJsonBody(req);
          const target = await resolveTargetCwd(body);
          const result = await pullBranch(target.cwd, {
            remote: body.remote || '',
            rebase: Boolean(body.rebase),
            env: gitEnv,
          });
          invalidateFileCache(target.cwd);
          return sendJson(res, 200, result);
        }

        if (req.method === 'GET' && pathname === '/api/git/branches') {
          const target = await resolveTargetCwd({
            cwd: urlObj.searchParams.get('cwd') || '',
            channel: urlObj.searchParams.get('channel') || '',
            workspace: urlObj.searchParams.get('workspace') || urlObj.searchParams.get('workspace_id') || '',
            repo: urlObj.searchParams.get('repo') || '',
          });
          const result = await listBranches(target.cwd, { env: gitEnv });
          return sendJson(res, 200, result);
        }

        if (req.method === 'POST' && pathname === '/api/git/checkout') {
          const body = await readJsonBody(req);
          const target = await resolveTargetCwd(body);
          const result = await checkoutBranch(target.cwd, {
            branch: body.branch || '',
            create: Boolean(body.create),
            base: body.base || '',
            env: gitEnv,
          });
          invalidateFileCache(target.cwd);
          return sendJson(res, 200, result);
        }

        if (req.method === 'GET' && (pathname === '/api/git/pr' || pathname === '/api/git/pr/draft')) {
          const target = await resolveTargetCwd({
            cwd: urlObj.searchParams.get('cwd') || '',
            channel: urlObj.searchParams.get('channel') || '',
            workspace: urlObj.searchParams.get('workspace') || urlObj.searchParams.get('workspace_id') || '',
            repo: urlObj.searchParams.get('repo') || '',
          });
          const result = pathname.endsWith('/draft')
            ? await getPrDraft(target.cwd, { base: urlObj.searchParams.get('base') || '', env: gitEnv })
            : await getPrStatus(target.cwd, { env: gitEnv, ghBin: options.ghBin });
          return sendJson(res, 200, result);
        }

        if (req.method === 'POST' && pathname === '/api/git/pr') {
          const body = await readJsonBody(req);
          const target = await resolveTargetCwd(body);
          const result = await createPr(target.cwd, {
            expectedBranch: body.expected_branch || '',
            expectedHead: body.expected_head || '',
            title: body.title || '',
            body: body.body || '',
            base: body.base || '',
            draft: Boolean(body.draft),
            env: gitEnv,
            ...(options.ghBin ? { ghBin: options.ghBin } : {}),
          });
          return sendJson(res, result.ok ? 201 : result.ghMissing ? 200 : 400, result);
        }

        const ghBinOpt = options.ghBin ? { ghBin: options.ghBin } : {};

        if (req.method === 'GET' && pathname === '/api/git/issues') {
          const target = await resolveTargetCwd({
            cwd: urlObj.searchParams.get('cwd') || '',
            channel: urlObj.searchParams.get('channel') || '',
            workspace: urlObj.searchParams.get('workspace') || urlObj.searchParams.get('workspace_id') || '',
            repo: urlObj.searchParams.get('repo') || '',
          });
          const result = await listGitHubIssues(target.cwd, {
            state: urlObj.searchParams.get('state') || 'open',
            limit: urlObj.searchParams.get('limit') || 25,
            env: gitEnv,
            ...ghBinOpt,
          });
          return sendJson(res, 200, result);
        }

        if (req.method === 'GET' && pathname === '/api/git/prs') {
          const target = await resolveTargetCwd({
            cwd: urlObj.searchParams.get('cwd') || '',
            channel: urlObj.searchParams.get('channel') || '',
            workspace: urlObj.searchParams.get('workspace') || urlObj.searchParams.get('workspace_id') || '',
            repo: urlObj.searchParams.get('repo') || '',
          });
          const result = await listGitHubPrs(target.cwd, {
            state: urlObj.searchParams.get('state') || 'open',
            limit: urlObj.searchParams.get('limit') || 25,
            env: gitEnv,
            ...ghBinOpt,
          });
          return sendJson(res, 200, result);
        }

        const prFeedbackMatch = /^\/api\/git\/prs\/([^/]+)\/feedback$/.exec(pathname);
        if (prFeedbackMatch && req.method === 'GET') {
          const rawNum = prFeedbackMatch[1];
          if (!/^[1-9]\d{0,6}$/.test(rawNum)) {
            throw new HttpError(400, 'PR number must be a positive integer');
          }
          const num = Number(rawNum);
          const target = await resolveTargetCwd({
            cwd: urlObj.searchParams.get('cwd') || '',
            channel: urlObj.searchParams.get('channel') || '',
            workspace: urlObj.searchParams.get('workspace') || urlObj.searchParams.get('workspace_id') || '',
            repo: urlObj.searchParams.get('repo') || '',
          });
          const result = await getPrFeedback(target.cwd, num, {
            env: gitEnv, ...ghBinOpt, review: urlObj.searchParams.get('review') === '1',
          });
          return sendJson(res, 200, result);
        }

        const prSendFeedbackMatch = /^\/api\/git\/prs\/([^/]+)\/send-feedback$/.exec(pathname);
        if (prSendFeedbackMatch && req.method === 'POST') {
          const rawNum = prSendFeedbackMatch[1];
          if (!/^[1-9]\d{0,6}$/.test(rawNum)) {
            throw new HttpError(400, 'PR number must be a positive integer');
          }
          const num = Number(rawNum);
          const body = await readJsonBody(req);
          const cleanAgent = normalizeAgent(String(body.agent || '').trim().replace(/^@/, ''), config.aliases);
          if (!cleanAgent || cleanAgent === 'system' || cleanAgent === config.defaultHuman) {
            throw new HttpError(400, 'A valid target agent handle is required');
          }
          const targetChannel = normalizeChannel(body.channel || 'general');
          const ch = db.getChannel(targetChannel) || (targetChannel === 'general' ? db.ensureChannel('general', '', 'system') : null);
          if (!ch) throw new HttpError(404, `Channel '${targetChannel}' not found`);
          if (ch.archived) throw new HttpError(409, `Channel '#${ch.name}' is archived`);

          const target = await resolveTargetCwd(body);
          const reviewed = body.selection !== undefined || body.review_id !== undefined;
          const fb = await getPrFeedback(target.cwd, num, { env: gitEnv, ...ghBinOpt, review: reviewed });
          if (!fb || fb.available === false) {
            return sendJson(res, fb?.ghMissing ? 200 : 400, {
              ok: false,
              available: false,
              error: fb?.reason || 'GitHub CLI unavailable',
              failedChecksCount: 0,
              reviewCommentsCount: 0,
            });
          }
          let failedChecksCount = fb.failedChecks?.length || 0;
          let reviewCommentsCount = fb.reviewComments?.length || 0;
          let msgBody;
          if (reviewed) {
            if (!fb.review || body.review_id !== fb.review.id) {
              throw new HttpError(409, 'The PR or its feedback changed. Reopen the review to choose the latest items.');
            }
            msgBody = prReviewMessage(fb.review, body.selection);
            if (!msgBody || msgBody.length > 16000) throw new HttpError(400, 'Select feedback within 16,000 characters.');
            failedChecksCount = body.selection.filter((i) => fb.review.items[i].kind === 'check').length;
            reviewCommentsCount = body.selection.length - failedChecksCount;
          } else {
            const summary = String(fb.summaryMarkdown || '').trim() ||
              `PR #${num} feedback (${failedChecksCount} failing check(s), ${reviewCommentsCount} review comment(s)).`;
            msgBody = `@${cleanAgent} Please address the latest CI & review feedback for PR #${num}:\n\n${summary}`;
          }
          const posted = postAndBroadcast({
            channel: ch.name,
            sender: config.defaultHuman,
            to: [cleanAgent],
            kind: 'chat',
            subject: `PR #${num} feedback${!reviewed && fb.pr?.title ? `: ${fb.pr.title}` : ''}`.slice(0, 200),
            body: msgBody,
            meta: {
              actor: actor === 'human' ? 'human' : 'api',
              human: true,
              pr_number: num,
            },
            wake: true,
            client: 'web',
          });
          return sendJson(res, 201, {
            ok: true,
            message: posted.message,
            failedChecksCount,
            reviewCommentsCount,
          });
        }

        const issueWorktreeMatch = /^\/api\/git\/issues\/([^/]+)\/worktree$/.exec(pathname);
        if (issueWorktreeMatch && req.method === 'POST') {
          const rawNum = issueWorktreeMatch[1];
          if (!/^[1-9]\d{0,6}$/.test(rawNum)) {
            throw new HttpError(400, 'Issue number must be a positive integer');
          }
          const num = Number(rawNum);
          const body = await readJsonBody(req);
          const cleanSingleAgent = normalizeAgent(String(body.agent || '').trim().replace(/^@/, ''), config.aliases);
          const rawAgents = Array.isArray(body.agents) ? body.agents : [];
          const cleanAgents = [
            ...new Set(
              rawAgents
                .map((a) => normalizeAgent(String(a || '').trim().replace(/^@/, ''), config.aliases))
                .filter((a) => a && a !== 'system' && a !== config.defaultHuman),
            ),
          ];
          if (
            cleanSingleAgent &&
            !cleanAgents.includes(cleanSingleAgent) &&
            cleanSingleAgent !== 'system' &&
            cleanSingleAgent !== config.defaultHuman
          ) {
            cleanAgents.unshift(cleanSingleAgent);
          }
          const isBlind = body.blind === true && cleanAgents.length >= 2;
          const primaryAgent = cleanSingleAgent || cleanAgents[0] || 'hub';
          const targetChannel = normalizeChannel(body.channel || 'general');
          const ch = db.getChannel(targetChannel) || (targetChannel === 'general' ? db.ensureChannel('general', '', 'system') : null);
          if (!ch) throw new HttpError(404, `Channel '${targetChannel}' not found`);
          if (ch.archived) throw new HttpError(409, `Channel '#${ch.name}' is archived`);

          const repoHint = body.repo
            ? (await resolveTargetCwd(body)).cwd
            : resolveWorktreeRepoRoot(body.workspace_id || body.workspace || ch.workspace_id);
          let issueTitle = String(body.title || '').trim();
          let issueUrl = String(body.url || '').trim();
          let issueBody = String(body.body || '').trim();
          if (!issueTitle) {
            try {
              const listed = await listGitHubIssues(repoHint, { state: 'all', limit: 50, env: gitEnv, ...ghBinOpt });
              const found = (listed?.issues || []).find((i) => Number(i.number) === num);
              if (found) {
                issueTitle = found.title || '';
                if (!issueUrl) issueUrl = found.url || '';
                if (!issueBody) issueBody = found.body || '';
              }
            } catch {
              /* best-effort issue lookup */
            }
          }
          if (!issueTitle) issueTitle = `Issue #${num}`;

          const created = await createWorktree(
            repoHint,
            {
              agent: primaryAgent,
              slug: `issue-${num}`,
              base_branch: body.base_branch || '',
              bootstrap: body.bootstrap !== false,
            },
            { env: gitEnv, dataDir: config.dataDir },
          );
          broadcastEvent('worktrees_updated', {
            action: 'created',
            id: created.worktree.id,
            workspace_id: ch.workspace_id || 'default',
          });

          const mentionTargets = isBlind ? cleanAgents : primaryAgent !== 'hub' ? [primaryAgent] : [];
          const mentionPrefix = mentionTargets.length ? `${mentionTargets.map((a) => `@${a}`).join(' ')} ` : '';
          const briefLines = [
            `${mentionPrefix}Work on GitHub Issue #${num}: **${issueTitle}**`,
            ...(issueUrl ? [`URL: ${issueUrl}`] : []),
            `Worktree: \`${created.worktree.path}\` (branch \`${created.worktree.branch}\`)`,
          ];
          if (issueBody) {
            briefLines.push('', issueBody.slice(0, 2000));
          }
          const posted = postAndBroadcast({
            channel: ch.name,
            sender: config.defaultHuman,
            to: mentionTargets,
            kind: 'chat',
            subject: `${isBlind ? 'Blind Compare — ' : ''}Issue #${num}: ${issueTitle}`.slice(0, 200),
            body: briefLines.join('\n'),
            meta: {
              actor: actor === 'human' ? 'human' : 'api',
              human: true,
              issue_number: num,
              worktree_id: created.worktree.id,
              worktree_path: created.worktree.path,
              ...(isBlind ? { compare: true, blind_compare: true } : {}),
            },
            wake: true,
            client: 'web',
          });
          return sendJson(res, 201, {
            ok: true,
            worktree: created.worktree,
            bootstrapped: created.bootstrapped || { copied: [], linked: [] },
            message: posted.message,
            blind_round: posted.message?.meta?.blind_round || null,
          });
        }

        if (req.method === 'GET' && pathname === '/api/git/checkpoints') {
          const target = await resolveTargetCwd({
            cwd: urlObj.searchParams.get('cwd') || '',
            channel: urlObj.searchParams.get('channel') || '',
            workspace: urlObj.searchParams.get('workspace') || urlObj.searchParams.get('workspace_id') || '',
          });
          const chFilter = urlObj.searchParams.get('channel') ? target.channel : '';
          const limit = Number(urlObj.searchParams.get('limit') || 100);
          const result = await listCheckpoints(target.cwd, chFilter, { limit, env: gitEnv });
          return sendJson(res, 200, result);
        }

        if (req.method === 'POST' && pathname === '/api/git/checkpoints') {
          const body = await readJsonBody(req);
          const target = await resolveTargetCwd(body);
          const result = await createCheckpoint(target.cwd, {
            channel: body.channel ? normalizeChannel(body.channel) : target.channel,
            runId: body.runId || body.run_id || '',
            label: body.label || '',
            meta: body.meta && typeof body.meta === 'object' ? body.meta : {},
            env: gitEnv,
          });
          return sendJson(res, 201, result);
        }

        if (req.method === 'GET' && pathname === '/api/git/checkpoints/diff') {
          const target = await resolveTargetCwd({
            cwd: urlObj.searchParams.get('cwd') || '',
            channel: urlObj.searchParams.get('channel') || '',
            workspace: urlObj.searchParams.get('workspace') || urlObj.searchParams.get('workspace_id') || '',
          });
          const fromRef = urlObj.searchParams.get('from') || urlObj.searchParams.get('fromRef') || '';
          const toRef = urlObj.searchParams.get('to') || urlObj.searchParams.get('toRef') || '';
          const result = await diffCheckpoint(target.cwd, fromRef, toRef, { env: gitEnv });
          return sendJson(res, 200, result);
        }

        if (req.method === 'POST' && pathname === '/api/git/checkpoints/rewind') {
          const body = await readJsonBody(req);
          const mode = String(body.mode || (body.ref ? 'files_and_chat' : 'chat')).trim().toLowerCase();
          if (mode !== 'chat' && mode !== 'files_and_chat') {
            throw new HttpError(400, "mode must be 'chat' or 'files_and_chat'");
          }
          const target = await resolveTargetCwd(body);
          let checkpointRes = null;
          if (mode === 'files_and_chat') {
            if (!body.ref) throw new HttpError(400, 'ref is required when mode is files_and_chat');
            checkpointRes = await rewindToCheckpoint(target.cwd, body.ref, {
              allowNonWorktree: Boolean(body.allowNonWorktree ?? body.allow_non_worktree),
              env: gitEnv,
            });
            invalidateFileCache(target.cwd);
          }
          let chatRes = null;
          if (body.up_to_seq !== undefined && body.up_to_seq !== null && body.up_to_seq !== '') {
            chatRes = db.rewindChannelMessages(target.channel, Number(body.up_to_seq));
          } else if (mode === 'chat') {
            throw new HttpError(400, 'up_to_seq is required for chat rewind');
          }
          broadcastEvent('channel_rewound', {
            channel: target.channel,
            mode,
            ref: body.ref || null,
            up_to_seq: chatRes?.up_to_seq ?? null,
            removed_count: chatRes?.removed_count ?? 0,
          });
          if (chatRes?.removed_count) {
            broadcastEvent('channels_updated', { channels: db.listChannels({ includeArchived: true }) });
          }
          return sendJson(res, 200, {
            ok: true,
            mode,
            channel: target.channel,
            checkpoint: checkpointRes,
            ...(chatRes ? { removed_count: chatRes.removed_count, removed_seqs: chatRes.removed_seqs, up_to_seq: chatRes.up_to_seq } : {}),
            reverted_prompt: chatRes?.reverted_prompt || '',
          });
        }
      }

      // ---------------- v3.0 Integrated Worktree Terminal (/api/terminal/*, owner-only) ----------------
      if (pathname.startsWith('/api/terminal/')) {
        requireOwner('Terminal execution is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');

        if (req.method === 'GET' && pathname === '/api/terminal/presets') {
          const target = await resolveTargetCwd({
            cwd: urlObj.searchParams.get('cwd') || '',
            channel: urlObj.searchParams.get('channel') || '',
            workspace: urlObj.searchParams.get('workspace') || urlObj.searchParams.get('workspace_id') || '',
          });
          const presets = await detectPresets(target.cwd);
          return sendJson(res, 200, { ok: true, cwd: target.cwd, presets });
        }

        if (req.method === 'GET' && pathname === '/api/terminal/runs') {
          const wsId = urlObj.searchParams.get('workspace') || urlObj.searchParams.get('workspace_id') || '';
          return sendJson(res, 200, { ok: true, runs: terminalManager.list(wsId) });
        }

        const termStopMatch = /^\/api\/terminal\/runs\/([^/]+)\/stop$/.exec(pathname);
        if (req.method === 'POST' && termStopMatch) {
          const runId = decodeURIComponent(termStopMatch[1]);
          const stopped = await terminalManager.stop(runId);
          if (!stopped) throw new HttpError(404, `Terminal run '${runId}' not found`);
          return sendJson(res, 200, { ok: true, run: stopped });
        }

        const termGetMatch = /^\/api\/terminal\/runs\/([^/]+)$/.exec(pathname);
        if (req.method === 'GET' && termGetMatch) {
          const runId = decodeURIComponent(termGetMatch[1]);
          const run = terminalManager.get(runId);
          if (!run) throw new HttpError(404, `Terminal run '${runId}' not found`);
          return sendJson(res, 200, { ok: true, run });
        }

        if (req.method === 'POST' && pathname === '/api/terminal/run') {
          const body = await readJsonBody(req);
          const target = await resolveTargetCwd(body);
          const run = await terminalManager.run({
            cwd: target.cwd,
            command: body.command,
            channel: target.channel,
            workspaceId: target.workspaceId,
            label: body.label || '',
            timeoutMs: body.timeoutMs ?? body.timeout_ms,
          });
          return sendJson(res, 201, { ok: true, run });
        }
      }

      // ---------------- v3.7.0 Native CDP Browser Preview & Design Mode (/api/browser/*, owner-only) ----------------
      if (pathname.startsWith('/api/browser/')) {
        requireOwner('Browser preview and design mode are limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');

        if (req.method === 'GET' && pathname === '/api/browser/status') {
          return sendJson(res, 200, browserCdp.status());
        }

        if (req.method === 'POST' && pathname === '/api/browser/open') {
          const body = await readJsonBody(req);
          const opened = await browserCdp.open({
            url: body.url,
            viewport: body.viewport,
            width: body.width,
            height: body.height,
            allowRemote: Boolean(body.allowRemote ?? body.allow_remote),
          });
          const shot = await browserCdp.screenshot();
          return sendJson(res, 200, {
            ...opened,
            screenshotDataUrl: shot.dataUrl,
            console: browserCdp.console({ limit: 30 }),
          });
        }

        if (req.method === 'POST' && pathname === '/api/browser/inspect') {
          const body = await readJsonBody(req);
          const inspected = await browserCdp.inspectAt({ x: body.x, y: body.y });
          return sendJson(res, 200, inspected);
        }

        if (req.method === 'POST' && pathname === '/api/browser/click') {
          const body = await readJsonBody(req);
          const clicked = await browserCdp.click({
            selector: body.selector,
            x: body.x,
            y: body.y,
          });
          const shot = await browserCdp.screenshot();
          return sendJson(res, 200, {
            ...clicked,
            screenshotDataUrl: shot.dataUrl,
            console: browserCdp.console({ limit: 30 }),
          });
        }

        if (req.method === 'POST' && pathname === '/api/browser/type') {
          const body = await readJsonBody(req);
          const typed = await browserCdp.type({
            selector: body.selector,
            text: body.text,
            clear: Boolean(body.clear),
            submit: Boolean(body.submit),
          });
          const shot = await browserCdp.screenshot();
          return sendJson(res, 200, {
            ...typed,
            screenshotDataUrl: shot.dataUrl,
            console: browserCdp.console({ limit: 30 }),
          });
        }

        if (req.method === 'GET' && pathname === '/api/browser/screenshot') {
          const fullPage = urlObj.searchParams.get('fullPage') === '1' || urlObj.searchParams.get('full_page') === '1';
          const shot = await browserCdp.screenshot({ fullPage });
          return sendJson(res, 200, {
            ok: true,
            url: shot.url,
            title: shot.title,
            viewport: shot.viewport,
            screenshotDataUrl: shot.dataUrl,
            console: browserCdp.console({ limit: 30 }),
          });
        }

        if (req.method === 'GET' && pathname === '/api/browser/console') {
          const limitRaw = urlObj.searchParams.get('limit');
          const limit = limitRaw != null && limitRaw !== '' ? Number(limitRaw) : 50;
          const level = urlObj.searchParams.get('level') || 'all';
          const clear = urlObj.searchParams.get('clear') === '1' || urlObj.searchParams.get('clear') === 'true';
          return sendJson(res, 200, browserCdp.console({ limit, level, clear }));
        }

        if (req.method === 'POST' && pathname === '/api/browser/send-to-chat') {
          const MAX_ANNOTATED_PNG_BYTES = 6 * 1024 * 1024;
          const body = await readJsonBody(req, 9 * 1024 * 1024);
          const channel = normalizeChannel(body.channel || 'general');
          const curStatus = browserCdp.status();
          const pageUrl = String(body.url || curStatus.url || '').trim().slice(0, 2048);
          const pageTitle = String(body.title || curStatus.title || '').trim().slice(0, 200);

          const rawTo = Array.isArray(body.to)
            ? body.to
            : typeof body.to === 'string' && body.to.trim()
              ? body.to.trim().split(/[,\s]+/)
              : [];
          const toList = rawTo
            .map((t) => String(t || '').trim().replace(/^@/, ''))
            .filter(Boolean);

          const lines = [];
          const note = String(body.note || '').trim().slice(0, 4000);
          if (note) {
            lines.push(note);
          } else {
            lines.push(`**Design inspection**${pageTitle ? ` — ${pageTitle}` : ''}`);
          }
          if (pageUrl) {
            lines.push(`- **Page:** ${pageUrl}`);
          }
          if (body.element && typeof body.element === 'object') {
            const el = body.element;
            const sel = String(el.selector || el.tag || '').trim().slice(0, 300);
            if (sel) lines.push(`- **Element:** \`${sel}\``);
            if (el.text) {
              lines.push(`- **Text:** "${String(el.text).trim().replace(/\s+/g, ' ').slice(0, 160)}"`);
            }
            if (el.rect && typeof el.rect === 'object') {
              const rx = Math.round(Number(el.rect.x) || 0);
              const ry = Math.round(Number(el.rect.y) || 0);
              const rw = Math.round(Number(el.rect.width) || 0);
              const rh = Math.round(Number(el.rect.height) || 0);
              lines.push(`- **Box:** ${rw}x${rh} at (${rx}, ${ry})`);
            }
            if (el.styles && typeof el.styles === 'object') {
              const styleKeys = [
                'display',
                'position',
                'fontFamily',
                'fontSize',
                'fontWeight',
                'color',
                'backgroundColor',
                'padding',
                'margin',
                'borderRadius',
                'width',
                'height',
                'gap',
                'zIndex',
              ];
              const stylePairs = [];
              for (const k of styleKeys) {
                const v = el.styles[k];
                if (v !== undefined && v !== null && String(v).trim() !== '') {
                  stylePairs.push(`${k}: ${String(v).trim().slice(0, 80)}`);
                }
              }
              if (stylePairs.length) {
                lines.push(`- **Styles:** \`${stylePairs.join('; ')}\``);
              }
            }
          }

          if (Array.isArray(body.annotations) && body.annotations.length > 0) {
            lines.push('');
            lines.push('**Annotations:**');
            const capped = body.annotations.slice(0, 30);
            for (let i = 0; i < capped.length; i++) {
              const ann = capped[i] || {};
              const num = Number.isInteger(ann.num) ? ann.num : i + 1;
              const kind = ann.kind === 'box' || ann.type === 'box' ? 'box' : 'pin';
              const label = String(ann.label || ann.note || ann.text || '').trim().slice(0, 240);
              const sel = String(ann.selector || '').trim().slice(0, 160);
              const annW = ann.width ?? ann.w;
              const annH = ann.height ?? ann.h;
              const coords =
                kind === 'box' && annW != null && annH != null
                  ? `(${Math.round(Number(ann.x) || 0)}, ${Math.round(Number(ann.y) || 0)}, ${Math.round(Number(annW) || 0)}x${Math.round(Number(annH) || 0)})`
                  : ann.x != null && ann.y != null
                    ? `(${Math.round(Number(ann.x) || 0)}, ${Math.round(Number(ann.y) || 0)})`
                    : '';
              const parts = [`${num}. [${kind}]`];
              if (sel) parts.push(`\`${sel}\``);
              if (coords) parts.push(coords);
              if (label) parts.push(`— ${label}`);
              lines.push(parts.join(' '));
            }
          }

          if (body.includeConsoleErrors === true || body.includeConsole === true) {
            const con = browserCdp.console({ limit: 10, level: 'error' });
            const errLines = [];
            for (const entry of con.entries || []) {
              errLines.push(`  - [console.${entry.level}] ${String(entry.text || '').slice(0, 240)}`);
            }
            for (const netErr of (con.network_errors || []).slice(-5)) {
              errLines.push(
                `  - [network ${netErr.status || 'ERR'}] ${String(netErr.url || '').slice(0, 200)} ${String(netErr.errorText || '').slice(0, 120)}`.trim(),
              );
            }
            if (errLines.length) {
              lines.push('');
              lines.push('**Recent console/network errors:**');
              lines.push(...errLines);
            }
          }

          const screenshots = [];
          if (typeof body.annotatedImageDataUrl === 'string' && body.annotatedImageDataUrl.trim()) {
            const rawDataUrl = body.annotatedImageDataUrl.trim();
            const match = /^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/.exec(rawDataUrl);
            if (!match) {
              throw new HttpError(400, 'annotatedImageDataUrl must be a valid data:image/png;base64,... URL');
            }
            const b64Clean = match[1].replace(/\s+/g, '');
            if (b64Clean.length > 4 * Math.ceil(MAX_ANNOTATED_PNG_BYTES / 3)) {
              throw new HttpError(413, 'Annotated screenshot exceeds 6 MB limit');
            }
            const decoded = decodeScreenshot(b64Clean);
            if (decoded.mime !== 'image/png') {
              throw new HttpError(400, 'Annotated screenshot must be a valid PNG image');
            }
            if (decoded.image.length > MAX_ANNOTATED_PNG_BYTES) {
              throw new HttpError(413, 'Annotated screenshot exceeds 6 MB limit');
            }
            screenshots.push(decoded);
          } else if (body.includeScreenshot !== false && curStatus.running) {
            const shot = await browserCdp.screenshot();
            screenshots.push(decodeScreenshot(shot.base64));
          }

          const messageBody = lines.join('\n').trim() || 'Browser design snapshot';
          const posted = postAndBroadcast({
            channel,
            sender: config.defaultHuman,
            to: toList,
            kind: 'chat',
            subject: pageTitle ? `Design note: ${pageTitle}`.slice(0, 160) : 'Browser design note',
            body: messageBody,
            screenshots,
            meta: {
              actor: actor === 'human' ? 'human' : 'api',
              browser_inspect: true,
              ...(pageUrl ? { browser_url: pageUrl } : {}),
              ...(body.element?.selector ? { browser_selector: String(body.element.selector).slice(0, 200) } : {}),
              ...(Array.isArray(body.annotations) && body.annotations.length
                ? { browser_annotations_count: body.annotations.length }
                : {}),
            },
            wake: body.wake !== false,
            client: actor === 'human' ? 'web' : 'api',
          });
          return sendJson(res, 201, { ok: true, message: posted.message, delivery: posted.delivery });
        }

        if (req.method === 'POST' && pathname === '/api/browser/close') {
          const closed = await browserCdp.close();
          return sendJson(res, 200, closed);
        }
      }

      // ---------------- v3.8.0 Opt-In Approval-Gated Computer Use (/api/computer/*, owner-only) ----------------
      if (pathname.startsWith('/api/computer/')) {
        if (req.method === 'GET' && pathname === '/api/computer/status') {
          requireOwner('Viewing Computer Use status is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
          return sendJson(res, 200, computerUse.status());
        }

        if (req.method === 'POST' && pathname === '/api/computer/toggle') {
          requireLocalOwner(
            req,
            'Toggling Computer Use is limited to the local owner in the web UI',
            'Computer Use controls are only available directly on the computer running Agent Hub',
          );
          const body = await readJsonBody(req);
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            throw new HttpError(400, 'Request body must be a JSON object');
          }
          if (typeof body.enabled !== 'boolean') {
            throw new HttpError(400, 'enabled must be a boolean');
          }
          if (body.requireApprovalForRead !== undefined && typeof body.requireApprovalForRead !== 'boolean') {
            throw new HttpError(400, 'requireApprovalForRead must be a boolean');
          }
          const updated = computerUse.setEnabled(body.enabled, {
            requireApprovalForRead: body.requireApprovalForRead,
            actor: config.defaultHuman || 'human',
          });
          broadcastEvent('computer_status_updated', updated, null, true);
          return sendJson(res, 200, updated);
        }

        if (req.method === 'GET' && pathname === '/api/computer/approvals') {
          requireOwner('Viewing Computer Use approvals is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
          return sendJson(res, 200, { ok: true, approvals: computerUse.listPendingApprovals() });
        }

        const cuApproveMatch = /^\/api\/computer\/approvals\/([^/]+)$/.exec(pathname);
        if (req.method === 'POST' && cuApproveMatch) {
          requireLocalOwner(
            req,
            'Deciding Computer Use approvals is limited to the local owner in the web UI',
            'Computer Use approval decisions are only available directly on the computer running Agent Hub',
          );
          let approvalId;
          try {
            approvalId = decodeURIComponent(cuApproveMatch[1]);
          } catch {
            throw new HttpError(400, 'Malformed approval id');
          }
          const body = await readJsonBody(req);
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            throw new HttpError(400, 'Request body must be a JSON object');
          }
          const approval = await computerUse.decideApproval(approvalId, {
            decision: body.decision,
            decidedBy: config.defaultHuman || 'human',
            note: typeof body.note === 'string' ? body.note : '',
          });
          return sendJson(res, 200, { ok: true, approval });
        }

        if (req.method === 'GET' && pathname === '/api/computer/audit') {
          requireOwner('Viewing Computer Use audit logs is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
          const allEntries = computerUse.getAuditLog();
          const check = verifyComputerAuditChain(allEntries);
          const rawLimit = urlObj.searchParams.get('limit');
          const limitNum =
            rawLimit != null && rawLimit !== ''
              ? Math.max(1, Math.min(Number(rawLimit) || allEntries.length, 500))
              : null;
          const entries = limitNum && allEntries.length > limitNum ? allEntries.slice(-limitNum) : allEntries;
          return sendJson(res, 200, {
            ok: true,
            entries,
            count: entries.length,
            total_count: allEntries.length,
            root_hash: check.root_hash ?? computerUse.status().auditRootHash,
            verified: check.ok,
          });
        }
      }

      // ---------------- v3.0 Attachments (Bounded 5MB Upload + Safe Retrieval) ----------------
      const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
      const BLOCKED_ATTACHMENT_EXTS = new Set([
        '.exe', '.dll', '.msi', '.bat', '.cmd', '.com', '.scr', '.pif', '.vbs', '.vbe', '.hta', '.jar', '.app', '.dmg', '.iso', '.lnk',
      ]);
      const ALLOWED_TEXT_EXTS = new Set([
        '.txt', '.md', '.markdown', '.json', '.jsonc', '.jsonl', '.yaml', '.yml', '.toml', '.csv', '.tsv', '.log',
        '.xml', '.html', '.htm', '.css', '.scss', '.less', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py',
        '.rs', '.go', '.java', '.kt', '.c', '.h', '.cpp', '.hpp', '.cs', '.rb', '.php', '.sh', '.bash', '.zsh',
        '.ps1', '.sql', '.graphql', '.proto', '.sol', '.cairo', '.move', '.diff', '.patch', '.ini', '.cfg', '.conf',
      ]);
      const ALLOWED_ATTACHMENT_MIMES = new Set([
        'application/json',
        'application/xml',
        'application/javascript',
        'application/typescript',
        'application/x-yaml',
        'application/yaml',
        'application/toml',
        'application/csv',
        'application/pdf',
        'image/png',
        'image/jpeg',
        'image/gif',
        'image/webp',
      ]);

      if (pathname === '/api/attachments' && req.method === 'POST') {
        const body = await readJsonBody(req, Math.ceil(MAX_ATTACHMENT_BYTES * 1.45) + 128 * 1024);
        const rawFilename = String(body.filename || body.name || '').trim();
        if (!rawFilename || rawFilename.includes('\0') || rawFilename.includes('..') || /[\\/]/.test(rawFilename)) {
          throw new HttpError(400, 'Valid filename (without path separators or "..") is required');
        }
        const safeFilename = path.basename(rawFilename).replace(/[\r\n"<>|:*?]/g, '_').slice(0, 180);
        const ext = path.extname(safeFilename).toLowerCase();
        if (BLOCKED_ATTACHMENT_EXTS.has(ext)) {
          throw new HttpError(400, `File extension '${ext}' is not allowed for attachments`);
        }
        const rawMime = String(body.mime || body.content_type || '').trim().toLowerCase().split(';')[0];
        const isTextMime = rawMime.startsWith('text/');
        const isAllowedMime =
          isTextMime ||
          ALLOWED_ATTACHMENT_MIMES.has(rawMime) ||
          ((!rawMime || rawMime === 'application/octet-stream') && ALLOWED_TEXT_EXTS.has(ext));
        if (!isAllowedMime) {
          throw new HttpError(400, `Unsupported attachment MIME type '${rawMime || 'unknown'}'`);
        }
        const effectiveMime = rawMime || (ext === '.pdf' ? 'application/pdf' : 'text/plain');

        let buf;
        const b64Str =
          typeof body.base64 === 'string' && body.base64.length > 0
            ? body.base64
            : typeof body.content_base64 === 'string' && body.content_base64.length > 0
              ? body.content_base64
              : typeof body.data === 'string' && body.data.length > 0
                ? body.data
                : '';
        if (b64Str) {
          buf = Buffer.from(b64Str, 'base64');
        } else if (typeof body.content === 'string') {
          buf = Buffer.from(body.content, 'utf8');
        } else {
          throw new HttpError(400, 'Attachment requires either content (UTF-8 text) or base64');
        }
        if (buf.length === 0) throw new HttpError(400, 'Attachment cannot be empty');
        if (buf.length > MAX_ATTACHMENT_BYTES) {
          throw new HttpError(413, 'Attachment exceeds 5 MB limit');
        }

        const wsId = String(body.workspace_id || body.workspace || 'default').trim().toLowerCase() || 'default';
        const attId = `att_${crypto.randomBytes(8).toString('hex')}`;
        const safeExt = /^[.][a-z0-9]{1,12}$/.test(ext) ? ext : '.bin';
        const attDir = path.join(config.dataDir, 'attachments');
        await fsp.mkdir(attDir, { recursive: true });
        const storagePath = path.join(attDir, `${attId}${safeExt}`);
        await fsp.writeFile(storagePath, buf);

        let textPreview = '';
        const treatAsText = isTextMime || ALLOWED_TEXT_EXTS.has(ext) || effectiveMime === 'application/json';
        if (treatAsText && !buf.subarray(0, Math.min(buf.length, 4096)).includes(0)) {
          textPreview = redactSecrets(buf.subarray(0, Math.min(buf.length, 8192)).toString('utf8')).slice(0, 4000);
        }

        const record = db.saveAttachment({
          id: attId,
          workspace_id: wsId,
          filename: safeFilename,
          mime: effectiveMime,
          size: buf.length,
          storage_path: storagePath,
          text_preview: textPreview,
        });
        return sendJson(res, 201, {
          ok: true,
          id: record.id,
          filename: record.filename,
          mime: record.mime,
          size: record.size,
          text_preview: record.text_preview,
          created_at: record.created_at,
          attachment: record,
        });
      }

      const attMatch = /^\/api\/attachments\/([a-zA-Z0-9_-]+)$/.exec(pathname);
      if (attMatch && req.method === 'GET') {
        const record = db.getAttachment(attMatch[1]);
        if (!record) throw new HttpError(404, 'Attachment not found');
        const attRoot = path.resolve(config.dataDir, 'attachments');
        const fullPath = path.resolve(record.storage_path || '');
        if (!fullPath.startsWith(`${attRoot}${path.sep}`)) {
          throw new HttpError(403, 'Forbidden attachment path');
        }
        let data;
        try {
          data = await fsp.readFile(fullPath);
        } catch {
          throw new HttpError(404, 'Attachment file missing');
        }
        const safeDispName = String(record.filename || 'attachment').replace(/["\\\r\n]/g, '_');
        res.writeHead(200, {
          ...BASE_SECURITY_HEADERS,
          'Content-Type': record.mime || 'application/octet-stream',
          'Content-Disposition': `attachment; filename="${safeDispName}"`,
          'Content-Length': String(data.length),
          'Cache-Control': 'private, no-store',
          'Content-Security-Policy': "default-src 'none'; sandbox",
        });
        return res.end(data);
      }

      const isReadOnlyFsError = (err) =>
        ['EACCES', 'EPERM', 'EROFS'].includes(String(err?.code || '').toUpperCase());

      const resolveWritableWorkspaceCwd = (cwd) => {
        if (!cwd) return config.dataDir;
        if (isBundledRuntime && isPathInsideRoot(path.resolve(cwd), path.resolve(config.rootDir))) {
          return config.dataDir;
        }
        return cwd;
      };

      const saveWorkspaceSkillSafe = async (cwd, skillData) => {
        const primaryCwd = resolveWritableWorkspaceCwd(cwd);
        try {
          return await saveWorkspaceSkill(primaryCwd, skillData);
        } catch (err) {
          if (isReadOnlyFsError(err) && path.resolve(primaryCwd) !== path.resolve(config.dataDir)) {
            ensureDataDir(config.dataDir);
            return await saveWorkspaceSkill(config.dataDir, skillData);
          }
          throw err;
        }
      };

      // ---------------- v3.0 Self-Improving Skills (/api/skills) ----------------
      if (pathname === '/api/skills' && req.method === 'GET') {
        const wsId = String(urlObj.searchParams.get('workspace') || urlObj.searchParams.get('workspace_id') || 'default').trim().toLowerCase() || 'default';
        const cwd = resolveWritableWorkspaceCwd(resolveWorktreeRepoRoot(wsId));
        const dbSkills = db.listSkills({ workspace_id: wsId });
        const merged = await loadWorkspaceSkills(cwd, dbSkills, {
          homeDir: options.skillsHomeDir,
          includeExternalSkills: options.includeExternalSkills !== false,
        });
        return sendJson(res, 200, { ok: true, workspace_id: wsId, count: merged.length, skills: merged });
      }

      if (pathname === '/api/skills' && req.method === 'POST') {
        requireOwner('Creating skills is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        const body = await readJsonBody(req);
        const wsId = String(body.workspace_id || body.workspace || 'default').trim().toLowerCase() || 'default';
        const cwd = resolveWorktreeRepoRoot(wsId);
        const kind = body.kind === 'command' ? 'command' : 'skill';
        let filePath = null;
        let source = 'db';
        if (body.write_disk !== false && cwd) {
          const savedDisk = await saveWorkspaceSkillSafe(cwd, {
            id: body.id || '',
            name: body.name || '',
            description: body.description || '',
            prompt: body.prompt || '',
            agent: body.agent || '',
            mode: body.mode || '',
            kind,
          });
          filePath = savedDisk.filePath;
          source = savedDisk.skill.source;
        }
        const skill = db.upsertSkill({
          id: body.id || body.name || '',
          workspace_id: wsId,
          name: body.name || body.id || '',
          description: body.description || '',
          prompt: body.prompt || '',
          agent: body.agent || '',
          mode: body.mode || '',
          source,
        });
        broadcastEvent('skills_updated', { id: skill.id, workspace_id: wsId });
        return sendJson(res, 201, { ok: true, skill, file_path: filePath });
      }

      const skillItemMatch = /^\/api\/skills\/([^/]+)$/.exec(pathname);
      if (skillItemMatch) {
        const skillId = decodeURIComponent(skillItemMatch[1]);
        if (req.method === 'PUT') {
          requireOwner('Updating skills is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
          const body = await readJsonBody(req);
          const wsId = String(body.workspace_id || body.workspace || 'default').trim().toLowerCase() || 'default';
          const cwd = resolveWorktreeRepoRoot(wsId);
          const kind = body.kind === 'command' ? 'command' : 'skill';
          let filePath = null;
          let source = body.source || 'db';
          if (body.write_disk !== false && cwd) {
            const savedDisk = await saveWorkspaceSkillSafe(cwd, {
              id: skillId,
              name: body.name || skillId,
              description: body.description || '',
              prompt: body.prompt || '',
              agent: body.agent || '',
              mode: body.mode || '',
              kind,
            });
            filePath = savedDisk.filePath;
            source = savedDisk.skill.source;
          }
          const skill = db.upsertSkill({
            id: skillId,
            workspace_id: wsId,
            name: body.name || skillId,
            description: body.description || '',
            prompt: body.prompt || '',
            agent: body.agent || '',
            mode: body.mode || '',
            source,
          });
          broadcastEvent('skills_updated', { id: skill.id, workspace_id: wsId });
          return sendJson(res, 200, { ok: true, skill, file_path: filePath });
        }
        if (req.method === 'DELETE') {
          requireOwner('Deleting skills is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
          const wsId = String(urlObj.searchParams.get('workspace') || urlObj.searchParams.get('workspace_id') || 'default').trim().toLowerCase() || 'default';
          const cwd = resolveWritableWorkspaceCwd(resolveWorktreeRepoRoot(wsId));
          const deletedDb = db.deleteSkill(skillId);
          let deletedDisk = false;
          for (const dir of [...new Set([cwd, config.dataDir].filter(Boolean))]) {
            try {
              const resDel = await deleteWorkspaceSkill(dir, skillId);
              if (resDel?.deleted) deletedDisk = true;
            } catch {
              /* ignore read-only or missing skill file */
            }
          }
          if (!deletedDb && !deletedDisk) {
            throw new HttpError(404, `Skill '${skillId}' not found`);
          }
          broadcastEvent('skills_updated', { id: skillId, deleted: true, workspace_id: wsId });
          return sendJson(res, 200, { ok: true, id: skillId, deleted: true });
        }
      }

      // ---------------- v3.0 Memory Profiles (USER.md & MEMORY.md) ----------------
      if (pathname === '/api/memory/profiles' && req.method === 'GET') {
        const wsId = String(urlObj.searchParams.get('workspace') || urlObj.searchParams.get('workspace_id') || 'default').trim().toLowerCase() || 'default';
        const cwd = resolveWritableWorkspaceCwd(resolveWorktreeRepoRoot(wsId));
        const profiles = db.getMemoryProfiles(wsId, { dataDir: config.dataDir, workspaceCwd: cwd });
        return sendJson(res, 200, { ok: true, ...profiles });
      }

      if (pathname === '/api/memory/profiles' && req.method === 'PUT') {
        requireOwner('Editing USER.md / MEMORY.md / SOUL.md profiles is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        const body = await readJsonBody(req);
        const wsId = String(body.workspace || body.workspace_id || 'default').trim().toLowerCase() || 'default';
        const cwd = resolveWritableWorkspaceCwd(resolveWorktreeRepoRoot(wsId));
        let profile;
        let effectiveCwd = cwd;
        try {
          profile = db.saveMemoryProfile({
            scope: body.scope || 'user',
            workspace_id: wsId,
            content: body.content ?? '',
            syncDisk: Boolean(body.syncDisk ?? body.sync_disk),
            dataDir: config.dataDir,
            workspaceCwd: cwd,
          });
        } catch (err) {
          if (isReadOnlyFsError(err) && path.resolve(cwd) !== path.resolve(config.dataDir)) {
            effectiveCwd = config.dataDir;
            profile = db.saveMemoryProfile({
              scope: body.scope || 'user',
              workspace_id: wsId,
              content: body.content ?? '',
              syncDisk: Boolean(body.syncDisk ?? body.sync_disk),
              dataDir: config.dataDir,
              workspaceCwd: config.dataDir,
            });
          } else {
            throw err;
          }
        }
        const profiles = db.getMemoryProfiles(wsId, { dataDir: config.dataDir, workspaceCwd: effectiveCwd });
        broadcastEvent('memory_updated', { profile: profile.scope, workspace_id: wsId });
        return sendJson(res, 200, { ok: true, profile, profiles });
      }

      // ---------------- v3.0 Routines / Cron Inbox & Automations (/api/automations*) ----------------
      if (pathname === '/api/automations/runs' && req.method === 'GET') {
        requireOwner('Viewing automation runs is limited to the owner in the web UI');
        const autoId = urlObj.searchParams.get('automation_id') || null;
        const limit = Number(urlObj.searchParams.get('limit') || 50);
        return sendJson(res, 200, { ok: true, runs: db.listAutomationRuns({ automation_id: autoId, limit }) });
      }

      const autoWebhookMatch = /^\/api\/automations\/webhook\/([^/]+)$/.exec(pathname);
      if (autoWebhookMatch && req.method === 'POST') {
        if (boundAgent) {
          throw new HttpError(403, `Scoped token for @${boundAgent} cannot trigger automation webhooks`);
        }
        const autoId = decodeURIComponent(autoWebhookMatch[1]);
        const body = await readJsonBody(req).catch(() => ({}));
        const existing = db.getAutomation(autoId);
        if (!existing) throw new HttpError(404, `Automation '${autoId}' not found`);
        if (existing.trigger_type !== 'webhook') {
          throw new HttpError(400, `Automation '${autoId}' is not a webhook automation`);
        }
        if (!existing.enabled) {
          throw new HttpError(409, `Automation '${autoId}' is disabled`);
        }
        const resRun = await automationEngine.triggerManual(autoId, { trigger: 'webhook', webhook: true, payload: body });
        return sendJson(res, 200, { ok: Boolean(resRun?.ok), skipped: Boolean(resRun?.skipped), run: resRun?.run || null });
      }

      const autoRunMatch = /^\/api\/automations\/([^/]+)\/run$/.exec(pathname);
      if (autoRunMatch && req.method === 'POST') {
        requireOwner('Running automations is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        const autoId = decodeURIComponent(autoRunMatch[1]);
        const body = await readJsonBody(req).catch(() => ({}));
        const resRun = await automationEngine.triggerManual(autoId, body);
        if (resRun?.notFound) throw new HttpError(404, resRun.error || `Automation '${autoId}' not found`);
        return sendJson(res, 200, { ok: Boolean(resRun?.ok), skipped: Boolean(resRun?.skipped), run: resRun?.run || null, reason: resRun?.reason || null });
      }

      if (pathname === '/api/automations' && req.method === 'GET') {
        requireOwner('Viewing automations is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        const wsId = urlObj.searchParams.get('workspace') || urlObj.searchParams.get('workspace_id') || null;
        return sendJson(res, 200, {
          ok: true,
          automations: db.listAutomations({ workspace_id: wsId }),
          status: automationEngine.getStatus(),
        });
      }

      if (pathname === '/api/automations' && req.method === 'POST') {
        requireOwner('Creating automations is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        const body = await readJsonBody(req);
        const trig = String(body.trigger_type || body.trigger_kind || 'cron').trim().toLowerCase();
        if (trig === 'cron') {
          const check = validateCron(body.cron_expr ?? body.cron ?? body.schedule ?? '');
          if (!check.ok) throw new HttpError(400, check.error);
        }
        const automation = db.createAutomation(body);
        await automationEngine.reload().catch(() => {});
        broadcastEvent('automations_updated', { id: automation.id, action: 'created' }, null, true);
        return sendJson(res, 201, { ok: true, automation });
      }

      const autoItemMatch = /^\/api\/automations\/([^/]+)$/.exec(pathname);
      if (autoItemMatch) {
        const autoId = decodeURIComponent(autoItemMatch[1]);
        if (req.method === 'PATCH') {
          requireOwner('Updating automations is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
          const body = await readJsonBody(req);
          const existing = db.getAutomation(autoId);
          if (!existing) throw new HttpError(404, `Automation '${autoId}' not found`);
          const nextTrig = String(body.trigger_type ?? body.trigger_kind ?? existing.trigger_type).trim().toLowerCase();
          if (nextTrig === 'cron' && (body.cron_expr !== undefined || body.cron !== undefined || body.trigger_type === 'cron')) {
            const check = validateCron(body.cron_expr ?? body.cron ?? existing.cron_expr);
            if (!check.ok) throw new HttpError(400, check.error);
          }
          const automation = db.updateAutomation(autoId, body);
          await automationEngine.reload().catch(() => {});
          broadcastEvent('automations_updated', { id: automation.id, action: 'updated' }, null, true);
          return sendJson(res, 200, { ok: true, automation });
        }
        if (req.method === 'DELETE') {
          requireOwner('Deleting automations is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
          const deleted = db.deleteAutomation(autoId);
          if (!deleted) throw new HttpError(404, `Automation '${autoId}' not found`);
          await automationEngine.reload().catch(() => {});
          broadcastEvent('automations_updated', { id: autoId, action: 'deleted' }, null, true);
          return sendJson(res, 200, { ok: true, deleted: true, id: autoId });
        }
      }

      // ---------------- v3.0 Opt-In Telegram Bridge (/api/bridges/telegram*, owner-only) ----------------
      if (pathname === '/api/bridges/telegram' && req.method === 'GET') {
        requireOwner('Viewing Telegram bridge settings is limited to the owner in the web UI');
        const st = telegramBridge.getStatus();
        return sendJson(res, 200, { ok: true, ...st, telegram: st }, { 'Cache-Control': 'no-store' });
      }

      if (pathname === '/api/bridges/telegram' && req.method === 'PUT') {
        requireOwner('Configuring Telegram bridge is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        const body = await readJsonBody(req);
        const cur = db.getTelegramConfig();
        let nextHasToken = Boolean(cur.has_token_hint);
        if (body.clear_token === true || body.token === null) {
          await keychainDelete(TELEGRAM_TOKEN_KEY);
          nextHasToken = false;
        } else if (typeof body.token === 'string' && body.token.trim()) {
          await keychainSet(TELEGRAM_TOKEN_KEY, body.token.trim());
          nextHasToken = true;
        }
        if (body.enabled === true && !nextHasToken) {
          throw new HttpError(400, 'Telegram bot token is required before enabling Telegram bridge');
        }
        db.saveTelegramConfig({ ...body, has_token_hint: nextHasToken });
        telegramBridge.reload();
        const st = telegramBridge.getStatus();
        broadcastEvent('telegram_updated', st, null, true);
        return sendJson(res, 200, { ok: true, ...st, telegram: st }, { 'Cache-Control': 'no-store' });
      }

      if (pathname === '/api/bridges/telegram/test' && req.method === 'POST') {
        requireOwner('Testing Telegram bridge is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        const body = await readJsonBody(req).catch(() => ({}));
        const result = await telegramBridge.testConnection({
          token: typeof body.token === 'string' ? body.token.trim() : '',
          chatId: body.chat_id || body.chatId || '',
        });
        return sendJson(res, result.ok ? 200 : 502, result, { 'Cache-Control': 'no-store' });
      }

      // ---------------- Token Usage & Cost Telemetry ----------------
      if (pathname === '/api/usage/windows' && req.method === 'GET') {
        requireOwner('Viewing live usage windows is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        const wsId = urlObj.searchParams.get('workspace_id') || null;
        return sendJson(res, 200, computeUsageWindowsPayload({ workspaceId: wsId }));
      }

      if (pathname === '/api/usage' && req.method === 'GET') {
        const wsId = urlObj.searchParams.get('workspace_id') || null;
        const runnerAgents = runner ? runner.listAgents() : [];
        return sendJson(res, 200, db.getUsageSummary({ workspace_id: wsId, runnerAgents }));
      }

      // ---------------- Opt-In Out-of-Band Push Webhooks (Strictly OFF by default) ----------------
      const toPublicWebhook = (cfg, hasToken) => ({
        enabled: Boolean(cfg.enabled),
        kind: cfg.kind,
        url: cfg.url,
        chat_id: cfg.chat_id,
        events: cfg.events,
        has_token: Boolean(hasToken),
      });

      const readWebhookHasToken = (cfg) => {
        if (!cfg?.has_token_hint) return false;
        try {
          return Boolean(secretKeychain.get(WEBHOOK_TOKEN_KEY));
        } catch {
          return false;
        }
      };

      if (pathname === '/api/webhooks' && req.method === 'GET') {
        if (boundAgent) {
          throw new HttpError(403, `Scoped token for @${boundAgent} cannot view webhook settings`);
        }
        const cfg = db.getWebhookConfig();
        const masked = toPublicWebhook(cfg, readWebhookHasToken(cfg));
        return sendJson(res, 200, { ok: true, ...masked, webhook: masked }, { 'Cache-Control': 'no-store' });
      }

      if (pathname === '/api/webhooks' && req.method === 'PUT') {
        requireOwner('Configuring push webhooks is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        const body = await readJsonBody(req);
        const existing = db.getWebhookConfig();
        const hasStoredToken = readWebhookHasToken(existing);
        const { config: nextCfg, nextToken, clearToken } = validateWebhookConfigInput(body, existing, { hasStoredToken });
        let nextHasToken = hasStoredToken;
        if (clearToken) {
          secretKeychain.delete(WEBHOOK_TOKEN_KEY);
          nextHasToken = false;
        } else if (nextToken) {
          secretKeychain.set(WEBHOOK_TOKEN_KEY, nextToken);
          nextHasToken = true;
        }
        const saved = db.saveWebhookConfig({ ...nextCfg, has_token_hint: nextHasToken });
        const masked = toPublicWebhook(saved, nextHasToken);
        broadcastEvent('webhooks_updated', masked, null, true);
        return sendJson(res, 200, { ok: true, ...masked, webhook: masked }, { 'Cache-Control': 'no-store' });
      }

      if (pathname === '/api/webhooks/test' && req.method === 'POST') {
        requireOwner('Testing push webhooks is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        const body = await readJsonBody(req).catch(() => ({}));
        const saved = db.getWebhookConfig();
        let storedToken = '';
        if (saved.has_token_hint) {
          try {
            storedToken = secretKeychain.get(WEBHOOK_TOKEN_KEY) || '';
          } catch {
            storedToken = '';
          }
        }
        const mergedCfg = {
          kind: body.kind !== undefined ? String(body.kind).trim().toLowerCase() : saved.kind,
          url: body.url !== undefined ? String(body.url).trim() : saved.url,
          chat_id: body.chat_id !== undefined ? String(body.chat_id).trim() : saved.chat_id,
        };
        const effectiveToken = typeof body.token === 'string' && body.token.trim() ? body.token.trim() : storedToken;
        const result = await sendWebhookNotification({
          config: mergedCfg,
          token: effectiveToken,
          event: 'test',
          title: `Test notification from ${config.hubName}`,
          body: 'Agent Hub push webhooks are connected and working.',
          hubName: config.hubName,
          details: { test: true },
          fetchImpl: options.webhookFetchImpl || null,
        });
        return sendJson(res, result.ok ? 200 : 502, result, { 'Cache-Control': 'no-store' });
      }

      // ---------------- Workspaces / Multi-Session Projects (Phase 8) ----------------
      if (pathname === '/api/workspaces/repos' && req.method === 'GET') {
        requireOwner('Discovering workspace repositories is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        const wsId = urlObj.searchParams.get('workspace_id') || urlObj.searchParams.get('workspace') || '';
        const wsCwd = resolveWorktreeRepoRoot(wsId);
        const projCfg = loadProjectConfig(wsCwd);
        const discovered = discoverWorkspaceRepos(wsCwd, {
          ignoreRepositories: projCfg.ignoreRepositories,
        });
        const gitEnv = options.runnerEnv || process.env;
        const repos = await Promise.all(
          discovered.repos.map(async (repo) => {
            let branch = '';
            let dirtyCount = 0;
            try {
              const st = await execGit(['status', '--porcelain=v2', '--branch', '-z'], repo.path, {
                env: gitEnv,
                timeout: 5000,
              });
              if (st.ok) {
                const parsed = parsePorcelainV2Z(st.stdout);
                branch = parsed.branch || '';
                dirtyCount = parsed.entries.length;
              }
            } catch {
              /* best-effort non-fatal */
            }
            return {
              ...repo,
              branch,
              dirtyCount,
              clean: dirtyCount === 0,
            };
          }),
        );
        return sendJson(res, 200, {
          ok: true,
          rootDir: discovered.rootDir,
          multiRepo: discovered.multiRepo,
          count: repos.length,
          repos,
        });
      }
      if (pathname === '/api/workspaces' && req.method === 'GET') {
        const includeArchived = urlObj.searchParams.get('include_archived') === 'true';
        return sendJson(res, 200, { workspaces: db.listWorkspaces({ includeArchived }) });
      }
      if (pathname === '/api/workspaces' && req.method === 'POST') {
        requireOwner('Creating a session is limited to the owner in the web UI');
        const body = await readJsonBody(req);
        const created = db.createWorkspace({
          name: body.name,
          id: body.id || '',
          cwd: body.cwd || '',
          description: body.description || '',
          createdBy: config.defaultHuman,
        });
        const createdAgents = [];
        const agentWarnings = [];
        if (Array.isArray(body.starter_providers) && body.starter_providers.length && runner) {
          const LABEL = { claude: 'Claude', codex: 'Codex', omp: 'Oh My Pi', antigravity: 'Antigravity', acp: 'ACP' };
          for (const rawProv of body.starter_providers.slice(0, 6)) {
            const prov = String(rawProv || '').trim().toLowerCase();
            if (!LABEL[prov]) continue;
            const baseHandle = `${prov}-${created.workspace.id}`.slice(0, 32);
            const check = runner.checkHandle(baseHandle);
            const handle = check.free ? baseHandle : check.suggestion;
            try {
              const a = runner.createAgent({
                id: handle,
                display_name: `${LABEL[prov]} (${created.workspace.name})`,
                provider: prov,
                role: prov,
                cwd: created.workspace.cwd || '',
                channels: [created.starter_channel.name],
                approvalMode: 'ask',
                enabled: true,
              });
              createdAgents.push(a);
            } catch (err) {
              const reason = typeof err?.message === 'string' && err.message ? err.message : 'could not be created';
              agentWarnings.push(`${prov}: ${reason}`);
            }
          }
        }
        const workspaces = db.listWorkspaces({ includeArchived: true });
        const channels = db.listChannels({ includeArchived: true });
        broadcastEvent('workspaces_updated', { workspaces });
        broadcastEvent('channels_updated', { channels });
        return sendJson(res, 201, {
          ...created,
          workspaces,
          channels,
          created_agents: createdAgents,
          agent_warnings: agentWarnings,
        });
      }
      const wsFilesMatch = /^\/api\/workspaces\/([^/]+)\/files$/.exec(pathname);
      if (wsFilesMatch && req.method === 'GET') {
        let wsId;
        try {
          wsId = decodeURIComponent(wsFilesMatch[1]).toLowerCase();
        } catch {
          throw new HttpError(400, 'Malformed workspace id');
        }
        const channelParam = urlObj.searchParams.get('channel') || '';
        let cwd = '';
        if (channelParam) {
          const target = await resolveTargetCwd({ channel: channelParam, workspace: wsId });
          cwd = target.cwd;
        } else {
          const ws = db.getWorkspace(wsId);
          if (!ws && wsId !== 'default') throw new HttpError(404, `Workspace '${wsId}' not found`);
          cwd = ws?.cwd || config.rootDir || process.cwd();
        }
        const query = urlObj.searchParams.get('q') ?? urlObj.searchParams.get('query') ?? '';
        const limit = Math.max(1, Math.min(Number(urlObj.searchParams.get('limit') || 30) || 30, 200));
        const resFiles = await listWorkspaceFiles(cwd, query, limit, {
          env: options.runnerEnv || process.env,
        });
        const files = Array.isArray(resFiles?.files) ? resFiles.files : [];
        return sendJson(res, 200, {
          ok: Boolean(resFiles?.ok !== false),
          workspace_id: wsId,
          cwd,
          query,
          total: Number(resFiles?.total ?? files.length),
          cached: Boolean(resFiles?.cached),
          count: files.length,
          files,
        });
      }

      const wsMatch = /^\/api\/workspaces\/([^/]+)$/.exec(pathname);
      if (wsMatch) {
        const wsId = decodeURIComponent(wsMatch[1]).toLowerCase();
        if (req.method === 'PATCH') {
          requireOwner('Updating a session is limited to the owner in the web UI');
          const body = await readJsonBody(req);
          const updated = db.updateWorkspace(wsId, {
            name: body.name,
            cwd: body.cwd,
            description: body.description,
            archived: body.archived,
          });
          if (!updated) throw new HttpError(404, `Session '${wsId}' not found`);
          const workspaces = db.listWorkspaces({ includeArchived: true });
          broadcastEvent('workspaces_updated', { workspaces });
          return sendJson(res, 200, { workspace: updated, workspaces });
        }
        if (req.method === 'DELETE') {
          requireOwner('Deleting a session is limited to the owner in the web UI');
          const existingChannels = db.listChannels({ includeArchived: true, workspace_id: wsId });
          const result = db.deleteWorkspace(wsId, { exportDir: path.join(config.dataDir, 'exports') });
          if (!result) throw new HttpError(404, `Session '${wsId}' not found`);
          if (runner) {
            for (const ch of existingChannels) runner.onChannelDeleted(ch.name);
          }
          const workspaces = db.listWorkspaces({ includeArchived: true });
          const channels = db.listChannels({ includeArchived: true });
          broadcastEvent('workspaces_updated', { workspaces });
          broadcastEvent('channels_updated', { channels });
          return sendJson(res, 200, { ...result, workspaces, channels });
        }
      }

      // ---------------- Scoped Participant Tokens (owner-only, APP-PLAN §11 #3) ----------------
      if (pathname === '/api/studio') {
        requireLocalOwner(req, 'Only the local owner can manage Studio sessions.', 'Open Studio on the computer hosting this room.');
        if (req.method === 'GET') {
          return sendJson(res, 200, studio.view(urlObj.searchParams.get('channel'), urlObj.searchParams.get('report')));
        }
        if (req.method !== 'POST') throw new HttpError(405, 'Unsupported method');
        const body = await readJsonBody(req, 64 * 1024);
        return sendJson(res, 200, await studio.change(body));
      }

      if (pathname === '/api/delegation') {
        requireLocalOwner(req, 'Delegation is limited to the local room owner.');
        if (req.method === 'DELETE') delegation.revoke();
        else if (req.method === 'POST') {
          const body = await readJsonBody(req);
          try { delegation.configure(body); }
          catch (error) { throw new HttpError(400, error.code ? 'Cannot open the project folder.' : error.message); }
        } else if (req.method !== 'GET') throw new HttpError(405, 'Unsupported method');
        return sendJson(res, 200, { grant: delegation.current() });
      }
      if (pathname === '/api/tokens' && req.method === 'GET') {
        requireOwner('Viewing scoped agent tokens is limited to the owner in the web UI');
        const includeRevoked = urlObj.searchParams.get('include_revoked') === 'true';
        const agentFilter = urlObj.searchParams.get('agent') || null;
        return sendJson(res, 200, { tokens: db.listParticipantTokens({ agent_id: agentFilter, include_revoked: includeRevoked }) });
      }
      if (pathname === '/api/tokens' && req.method === 'POST') {
        requireOwner('Creating scoped agent tokens is limited to the owner in the web UI');
        const body = await readJsonBody(req);
        const created = db.createParticipantToken({
          agent_id: body.agent_id || body.agent || '',
          label: body.label || '',
          created_by: config.defaultHuman,
        });
        broadcastEvent('tokens_updated', { id: created.record.id, agent_id: created.record.agent_id }, null, true);
        return sendJson(res, 201, created);
      }
      const tokenMatch = /^\/api\/tokens\/(\d+)$/.exec(pathname);
      if (tokenMatch && req.method === 'DELETE') {
        requireOwner('Revoking scoped agent tokens is limited to the owner in the web UI');
        const record = db.revokeParticipantToken(Number(tokenMatch[1]));
        if (!record) throw new HttpError(404, 'Scoped token not found');
        broadcastEvent('tokens_updated', { id: record.id, revoked: true }, null, true);
        return sendJson(res, 200, { ok: true, record });
      }

      // ---------------- Multi-Human Teammate Invite Links (/api/invites*, owner-only) ----------------
      if (pathname === '/api/invites' && req.method === 'GET') {
        requireOwner('Viewing teammate invite links is limited to the owner in the web UI');
        return sendJson(res, 200, { ok: true, invites: db.listHumanInvites() });
      }
      if (pathname === '/api/invites' && req.method === 'POST') {
        requireOwner('Creating teammate invite links is limited to the owner in the web UI');
        const body = await readJsonBody(req);
        const ttlHours = Object.prototype.hasOwnProperty.call(body, 'ttl_hours')
          ? body.ttl_hours
          : Object.prototype.hasOwnProperty.call(body, 'ttlHours')
            ? body.ttlHours
            : undefined;
        const created = db.createHumanInvite({
          handle: body.handle,
          display_name: body.display_name ?? body.displayName ?? '',
          created_by: config.defaultHuman || 'human',
          ttl_hours: ttlHours,
        });
        const scheme = isHttpsProxyRequest(req) ? 'https' : 'http';
        const reqHost = (req.headers.host || '').trim();
        const originBase = reqHost
          ? `${scheme}://${reqHost}`
          : String(config.baseUrl || `http://${host}:${serverPort}`).replace(/\/+$/, '');
        const join_url = `${originBase}/join?invite=${encodeURIComponent(created.raw_token)}`;
        broadcastEvent('invites_updated', { id: created.invite.id, handle: created.invite.handle }, null, true);
        return sendJson(res, 201, {
          ok: true,
          invite: created.invite,
          raw_token: created.raw_token,
          join_url,
        });
      }
      const inviteDeleteMatch = /^\/api\/invites\/([^/]+)$/.exec(pathname);
      if (inviteDeleteMatch && req.method === 'DELETE') {
        requireOwner('Revoking teammate invite links is limited to the owner in the web UI');
        let inviteId;
        try {
          inviteId = decodeURIComponent(inviteDeleteMatch[1]);
        } catch {
          throw new HttpError(400, 'Invalid invite id');
        }
        const invite = db.revokeHumanInvite(inviteId);
        if (!invite) throw new HttpError(404, 'Teammate invite not found');
        broadcastEvent('invites_updated', { id: invite.id, revoked: true }, null, true);
        return sendJson(res, 200, { ok: true, invite });
      }

      // ---------------- v3.8.0 30-Second First-Run Onboarding Wizard (/api/onboarding/*, owner-only) ----------------
      if (pathname.startsWith('/api/onboarding/')) {
        if (req.method === 'GET' && pathname === '/api/onboarding/status') {
          requireOwner('Viewing onboarding status is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
          const setupOpts = buildLocalSetupOptions({ scope: 'user' });
          const listing = listSetupClients({ ...setupOpts, port: serverPort });
          const clients = listing.clients.map((c) => ({
            ...c,
            detectedBy: [...c.detectedBy],
            configuredPaths: [...c.configuredPaths],
            restart_hint: c.restartHint,
            supports_auto_connect: c.supportsAutoConnect !== false,
          }));
          const byId = new Map(clients.map((c) => [c.id, c]));
          const byLowerLabel = new Map(clients.map((c) => [c.label.toLowerCase(), c]));
          try {
            const invFile =
              options.desktopInventoryFile !== undefined
                ? options.desktopInventoryFile
                : options.setupHomeDir
                  ? null
                  : desktopInventoryFile();
            if (invFile) {
              const inv = await readDesktopClients(invFile);
              if (inv.available && Array.isArray(inv.clients)) {
                for (const rawName of inv.clients) {
                  const key = String(rawName || '').trim().toLowerCase();
                  if (!key) continue;
                  const mappedId = DESKTOP_CLIENT_INVENTORY_MAP[key] || resolveSetupClientId(key);
                  const entry = (mappedId ? byId.get(mappedId) : null) || byLowerLabel.get(key) || null;
                  if (entry) {
                    entry.detected = true;
                    if (!entry.detectedBy.includes('desktop-app')) entry.detectedBy.push('desktop-app');
                  }
                }
              }
            }
          } catch {
            /* ignore optional desktop inventory errors */
          }

          const detectedClients = clients.filter((c) => c.detected);
          const unconnectedCount = detectedClients.filter((c) => c.supportsAutoConnect !== false && !c.configured).length;
          const effectiveHome = setupOpts.homeDir || os.homedir();
          const hooksStatus = getHooksStatus({
            hubUrl: `http://${host}:${serverPort}`,
            cliPath: path.join(config.rootDir, 'cli.mjs'),
            homeDir: effectiveHome,
          });
          const claudeDetected =
            detectedClients.some((c) => c.id === 'claude') || fs.existsSync(path.join(effectiveHome, '.claude'));
          const cursorDetected =
            detectedClients.some((c) => c.id === 'cursor') || fs.existsSync(path.join(effectiveHome, '.cursor'));

          const detectedClis = autoWake
            ? autoWake.listDetectedClis().map((c) => ({
                id: c.id,
                label: c.label,
                provider: c.provider,
                found: Boolean(c.found),
                path: c.path || null,
              }))
            : [];

          const meta = readOnboardingMeta();
          const totalMessages = db.getTotalMessageCount();
          const nonSystemMessages = Number(
            db.db.prepare("SELECT COUNT(*) AS c FROM messages WHERE deleted_at IS NULL AND sender != 'system'").get()?.c || 0,
          );
          const isFreshRoom = nonSystemMessages === 0;
          const showWizard = !meta.dismissed && !meta.completed && (isFreshRoom || unconnectedCount > 0);

          return sendJson(res, 200, {
            ok: true,
            dismissed: meta.dismissed,
            completed: meta.completed,
            showWizard,
            isFreshRoom,
            messageCount: totalMessages,
            nonSystemMessageCount: nonSystemMessages,
            detectedClients,
            detectedClis,
            unconnectedCount,
            hooksAvailable: {
              claudeCode: claudeDetected,
              cursor: cursorDetected,
            },
            hooksStatus: {
              claudeCode: hooksStatus.clients?.['claude-code'] || null,
              cursor: hooksStatus.clients?.cursor || null,
            },
            starterPrompts: ONBOARDING_STARTER_PROMPTS,
          });
        }

        if (req.method === 'POST' && pathname === '/api/onboarding/connect-all') {
          requireLocalOwner(
            req,
            'Connecting local AI apps is limited to the local owner in the web UI',
            'Automatic app setup is only available directly on the computer running Agent Hub',
          );
          const body = await readJsonBody(req).catch(() => ({}));
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            throw new HttpError(400, 'Request body must be a JSON object');
          }
          if (body.path !== undefined || body.targetPath !== undefined || body.homeDir !== undefined) {
            throw new HttpError(400, 'Raw config paths are not allowed');
          }
          const includeLockGuards = body.includeLockGuards !== false;
          const setupOpts = buildLocalSetupOptions({ scope: 'user' });
          const effectiveHome = setupOpts.homeDir || os.homedir();
          const listing = listSetupClients({ ...setupOpts, port: serverPort });

          const detectedAuto = listing.clients.filter((c) => c.detected && c.supportsAutoConnect !== false);
          const detectedManual = listing.clients.filter((c) => c.detected && c.supportsAutoConnect === false);
          const clientIds = detectedAuto.map((c) => c.id);

          const connected = [];
          const skipped = detectedManual.map((c) => ({
            client: c.id,
            label: c.label,
            reason: `${c.label} requires manual remote MCP connector setup`,
          }));
          const backups = [];
          const errors = [];

          if (clientIds.length > 0) {
            const report = setupClients({
              ...setupOpts,
              clients: clientIds,
              dryRun: false,
              uninstall: false,
            });
            for (const r of report.results) {
              if (r.backup) backups.push(r.backup);
              if (r.status === 'created' || r.status === 'updated' || r.status === 'unchanged') {
                connected.push({
                  client: r.client,
                  label: r.label,
                  agent: r.agent,
                  path: r.path,
                  format: r.format || null,
                  status: r.status,
                  backup: r.backup || null,
                });
              } else if (r.status === 'skipped') {
                skipped.push({
                  client: r.client,
                  label: r.label,
                  reason: r.reason || 'Skipped',
                });
              } else if (r.status === 'error') {
                errors.push({
                  client: r.client,
                  label: r.label,
                  error: r.error || 'Failed to configure client',
                });
              }
            }
          }

          const hooksInstalled = [];
          if (includeLockGuards) {
            const claudeDetected =
              clientIds.includes('claude') || fs.existsSync(path.join(effectiveHome, '.claude'));
            const cursorDetected =
              clientIds.includes('cursor') || fs.existsSync(path.join(effectiveHome, '.cursor'));

            for (const [shouldInstall, hookClient] of [
              [claudeDetected, 'claude-code'],
              [cursorDetected, 'cursor'],
            ]) {
              if (!shouldInstall) continue;
              try {
                const hookRes = applyHooksConfig({
                  client: hookClient,
                  action: 'install',
                  includeAsyncRewake: true,
                  hubUrl: `http://${host}:${serverPort}`,
                  cliPath: path.join(config.rootDir, 'cli.mjs'),
                  homeDir: effectiveHome,
                  nodePath: process.execPath,
                });
                if (hookRes.backup) backups.push(hookRes.backup);
                hooksInstalled.push({
                  client: hookRes.client,
                  path: hookRes.path,
                  installed: Boolean(hookRes.installed),
                  leaseGuardInstalled: Boolean(hookRes.leaseGuardInstalled),
                  backup: hookRes.backup || null,
                });
              } catch (err) {
                skipped.push({
                  client: hookClient,
                  label: hookClient === 'claude-code' ? 'Claude Code Lock Guard' : 'Cursor Lock Guard',
                  reason: err?.message || 'Failed to install lock guard hook',
                });
              }
            }
          }

          const curMeta = readOnboardingMeta();
          writeOnboardingMeta({
            ...curMeta,
            completed: true,
            completed_at: nowIso(),
          });

          broadcastEvent(
            'setup_updated',
            {
              onboarding: true,
              connected: connected.map((c) => c.client),
              hooksInstalled: hooksInstalled.map((h) => h.client),
            },
            null,
            true,
          );
          autoWake?.broadcastReachability();

          const summary = `Connected ${connected.length} app(s)${
            hooksInstalled.length ? `, installed ${hooksInstalled.length} lock guard(s)` : ''
          }${backups.length ? ` (${backups.length} backup(s) saved)` : ''}.`;

          return sendJson(res, 200, {
            ok: errors.length === 0,
            connected,
            skipped,
            hooksInstalled,
            backups,
            summary,
            ...(errors.length ? { errors } : {}),
          });
        }

        if (req.method === 'POST' && pathname === '/api/onboarding/dismiss') {
          requireOwner('Dismissing onboarding is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
          await readJsonBody(req).catch(() => ({}));
          const curMeta = readOnboardingMeta();
          const saved = writeOnboardingMeta({
            ...curMeta,
            dismissed: true,
            dismissed_at: nowIso(),
          });
          broadcastEvent('onboarding_updated', { dismissed: true }, null, true);
          return sendJson(res, 200, { ok: true, dismissed: true, dismissed_at: saved.dismissed_at });
        }
      }

      // ---------------- 1-Click Local App Auto-Setup (/api/setup/*, loopback owner-only) ----------------
      if (pathname.startsWith('/api/setup/')) {
        const parseSetupPayload = (body, { allowMultiple = false } = {}) => {
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            throw new HttpError(400, 'Request body must be a JSON object');
          }
          if (body.path !== undefined || body.targetPath !== undefined || body.cwd !== undefined) {
            throw new HttpError(400, 'Raw config paths and arbitrary cwd are not allowed; use workspace_id for project scope');
          }
          const action =
            body.action === undefined || body.action === ''
              ? 'connect'
              : String(body.action).trim().toLowerCase();
          if (action !== 'connect' && action !== 'disconnect') {
            throw new HttpError(400, `Unsupported setup action '${action}' (expected 'connect' or 'disconnect')`);
          }
          const scope =
            body.scope === undefined || body.scope === ''
              ? 'user'
              : String(body.scope).trim().toLowerCase();
          if (scope !== 'user' && scope !== 'project') {
            throw new HttpError(400, `Unsupported setup scope '${scope}' (expected 'user' or 'project')`);
          }
          let cwd = config.rootDir;
          if (scope === 'project') {
            const wsId = String(body.workspace_id || body.workspaceId || 'default').trim().toLowerCase();
            const ws = db.getWorkspace(wsId);
            if (!ws) throw new HttpError(404, `Workspace '${wsId}' not found`);
            cwd = ws.cwd || config.rootDir;
          }

          let agent = '';
          if (body.agent !== undefined && body.agent !== null && String(body.agent).trim() !== '') {
            const rawAgent = String(body.agent).trim();
            const normAgent = normalizeAgent(rawAgent, config.aliases);
            if (!normAgent || normAgent.length > 40) {
              throw new HttpError(400, `Invalid agent handle '${rawAgent}'`);
            }
            agent = normAgent;
          }

          const clientIds = [];
          const addClient = (raw) => {
            if (typeof raw !== 'string' || !raw.trim()) {
              throw new HttpError(400, 'Client ID must be a non-empty string');
            }
            const resolved = resolveSetupClientId(raw);
            if (!resolved) {
              throw new HttpError(
                400,
                `Unknown client '${raw}'. Must be one of the ${SUPPORTED_SETUP_CLIENTS.length} supported apps.`,
              );
            }
            if (!clientIds.includes(resolved)) clientIds.push(resolved);
          };

          if (allowMultiple && Array.isArray(body.clients)) {
            if (body.clients.length === 0) {
              throw new HttpError(400, 'clients array must not be empty');
            }
            if (body.clients.length > SUPPORTED_SETUP_CLIENTS.length) {
              throw new HttpError(400, 'Too many clients specified');
            }
            for (const item of body.clients) addClient(item);
          } else if (body.client !== undefined) {
            addClient(body.client);
          } else {
            throw new HttpError(400, allowMultiple ? 'client or clients is required' : 'client is required');
          }

          return { action, scope, cwd, agent, clientIds };
        };

        if (req.method === 'GET' && pathname === '/api/setup/clients') {
          requireOwner('Viewing automatic app setup is limited to the owner in the web UI');
          if (boundAgent || actor !== 'human') {
            throw new HttpError(403, 'Viewing automatic app setup is limited to the owner in the web UI');
          }
          if (!isDirectLoopbackRequest(req)) {
            return sendJson(res, 200, {
              ok: true,
              local_setup_available: false,
              total: 0,
              detected: 0,
              configured_count: 0,
              clients: [],
            });
          }

          const setupOpts = buildLocalSetupOptions({ scope: 'user' });
          const listing = listSetupClients({ ...setupOpts, port: serverPort });
          const clients = listing.clients.map((c) => ({
            ...c,
            detectedBy: [...c.detectedBy],
            configuredPaths: [...c.configuredPaths],
            restart_hint: c.restartHint,
            supports_auto_connect: c.supportsAutoConnect !== false,
          }));
          const byId = new Map(clients.map((c) => [c.id, c]));
          const byLowerLabel = new Map(clients.map((c) => [c.label.toLowerCase(), c]));

          try {
            const invFile =
              options.desktopInventoryFile !== undefined
                ? options.desktopInventoryFile
                : options.setupHomeDir
                  ? null
                  : desktopInventoryFile();
            if (invFile) {
              const inv = await readDesktopClients(invFile);
              if (inv.available && Array.isArray(inv.clients)) {
                for (const rawName of inv.clients) {
                  const key = String(rawName || '').trim().toLowerCase();
                  if (!key) continue;
                  const mappedId = DESKTOP_CLIENT_INVENTORY_MAP[key] || resolveSetupClientId(key);
                  const entry = (mappedId ? byId.get(mappedId) : null) || byLowerLabel.get(key) || null;
                  if (entry) {
                    entry.detected = true;
                    if (!entry.detectedBy.includes('desktop-app')) entry.detectedBy.push('desktop-app');
                  }
                }
              }
            }
          } catch {
            /* desktop inventory is optional; ignore unreadable inventory */
          }

          return sendJson(res, 200, {
            ok: true,
            local_setup_available: true,
            total: clients.length,
            detected: clients.filter((c) => c.detected).length,
            configured_count: clients.filter((c) => c.configured).length,
            clients,
          });
        }

        if (req.method === 'POST' && pathname === '/api/setup/preview') {
          requireLocalOwner(req, 'Automatic app setup is limited to the local owner in the web UI');
          const body = await readJsonBody(req);
          const { action, scope, cwd, agent, clientIds } = parseSetupPayload(body, { allowMultiple: false });
          const clientId = clientIds[0];
          const setupOpts = buildLocalSetupOptions({ scope, cwd });
          const defs = buildClientDefinitions({
            homeDir: setupOpts.homeDir || os.homedir(),
            cwd: setupOpts.cwd,
            platform: process.platform,
            appDataDir: setupOpts.appDataDir,
            env: setupOpts.env,
          });
          const def = defs.find((d) => d.id === clientId);
          const report = setupClients({
            ...setupOpts,
            clients: [clientId],
            agent,
            dryRun: true,
            uninstall: action === 'disconnect',
          });
          const files = report.results.map((r) => {
            const exists = Boolean(r.path && fs.existsSync(r.path));
            return {
              path: r.path,
              format: r.format,
              exists,
              status: r.status,
              backup_guaranteed: exists,
              preview: r.preview || '',
              ...(r.reason ? { reason: r.reason } : {}),
              ...(r.error ? { error: r.error } : {}),
            };
          });
          const alreadyConnected = files.some((f) => Boolean(f.path && f.format && isClientConfigured(f.path, f.format)));
          const label = def?.label || report.results[0]?.label || clientId;
          const resolvedAgent = agent || def?.defaultAgent || report.results[0]?.agent || clientId;
          const restartHint = getClientRestartHint(clientId, label);

          return sendJson(res, 200, {
            ok: report.ok,
            client: clientId,
            label,
            agent: resolvedAgent,
            action,
            already_connected: alreadyConnected,
            supports_auto_connect: def?.supportsAutoConnect !== false,
            restart_hint: restartHint,
            files,
          });
        }

        if (req.method === 'POST' && pathname === '/api/setup/apply') {
          requireLocalOwner(req, 'Automatic app setup is limited to the local owner in the web UI');
          const body = await readJsonBody(req);
          const { action, scope, cwd, agent, clientIds } = parseSetupPayload(body, { allowMultiple: true });
          const setupOpts = buildLocalSetupOptions({ scope, cwd });
          const defs = buildClientDefinitions({
            homeDir: setupOpts.homeDir || os.homedir(),
            cwd: setupOpts.cwd,
            platform: process.platform,
            appDataDir: setupOpts.appDataDir,
            env: setupOpts.env,
          });
          const report = setupClients({
            ...setupOpts,
            clients: clientIds,
            agent,
            dryRun: false,
            uninstall: action === 'disconnect',
          });
          const results = report.results.map((r) => ({
            client: r.client,
            label: r.label,
            agent: r.agent,
            path: r.path,
            format: r.format || null,
            status: r.status,
            backup: r.backup || null,
            ...(r.supportsAutoConnect === false ? { supports_auto_connect: false } : {}),
            ...(r.reason ? { reason: r.reason } : {}),
            ...(r.status === 'skipped' && r.preview ? { preview: r.preview } : {}),
            ...(r.error ? { error: r.error } : {}),
          }));
          const connected =
            action === 'connect'
              ? Boolean(
                  report.ok &&
                    results.some((r) => r.status === 'created' || r.status === 'updated' || r.status === 'unchanged'),
                )
              : false;
          const primaryDef = defs.find((d) => d.id === clientIds[0]);
          const restartHint =
            clientIds.length === 1
              ? getClientRestartHint(clientIds[0], primaryDef?.label || results[0]?.label || clientIds[0])
              : action === 'connect'
                ? 'Restart your newly connected AI apps to load Agent Hub'
                : 'Restart your disconnected AI apps to apply changes';

          broadcastEvent(
            'setup_updated',
            {
              action,
              clients: clientIds,
              connected,
              ok: report.ok,
            },
            null,
            true,
          );

          return sendJson(res, 200, {
            ok: report.ok,
            action,
            connected,
            restart_hint: restartHint,
            results,
          });
        }

        if (req.method === 'GET' && pathname === '/api/setup/hooks') {
          requireLocalOwner(req, 'Managing local IDE hooks is limited to the local owner in the web UI');
          const setupOpts = buildLocalSetupOptions({ scope: 'user' });
          const status = getHooksStatus({
            hubUrl: `http://${host}:${serverPort}`,
            cliPath: path.join(config.rootDir, 'cli.mjs'),
            homeDir: setupOpts.homeDir || os.homedir(),
          });
          return sendJson(res, 200, { ok: true, clients: status.clients });
        }

        if (req.method === 'POST' && pathname === '/api/setup/hooks') {
          requireLocalOwner(req, 'Managing local IDE hooks is limited to the local owner in the web UI');
          const body = await readJsonBody(req);
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            throw new HttpError(400, 'Request body must be a JSON object');
          }
          if (body.path !== undefined || body.targetPath !== undefined || body.homeDir !== undefined) {
            throw new HttpError(400, 'Raw config paths are not allowed');
          }
          const hookClient = resolveHooksClientId(body.client);
          if (!hookClient) {
            throw new HttpError(400, `Unsupported hooks client '${body.client}'. Supported: ${SUPPORTED_HOOK_CLIENTS.join(', ')}`);
          }
          const hookAction = String(body.action || 'install').trim().toLowerCase();
          if (hookAction !== 'install' && hookAction !== 'uninstall') {
            throw new HttpError(400, `Unsupported hooks action '${hookAction}' (expected 'install' or 'uninstall')`);
          }
          const setupOpts = buildLocalSetupOptions({ scope: 'user' });
          const result = applyHooksConfig({
            client: hookClient,
            action: hookAction,
            includeAsyncRewake: body.includeAsyncRewake !== false,
            hubUrl: `http://${host}:${serverPort}`,
            cliPath: path.join(config.rootDir, 'cli.mjs'),
            homeDir: setupOpts.homeDir || os.homedir(),
            nodePath: process.execPath,
          });
          broadcastEvent('setup_updated', { hooks: true, client: hookClient, action: hookAction, installed: result.installed }, null, true);
          autoWake?.broadcastReachability();
          return sendJson(res, 200, result);
        }
      }

      // Clipboard handoffs also work in an external-only Hub with runners disabled.
      if (req.method === 'POST' && pathname === '/api/handoff/brief') {
        requireOwner('Preparing a handoff is limited to the workspace owner');
        const body = await readJsonBody(req);
        const ch = db.getChannel(normalizeChannel(body.channel || 'general'));
        if (!ch) throw new HttpError(404, 'Channel not found');
        const brief = prepareHandoff(db, ch, {
          replyTo: body.reply_to, compact: body.compact === true, includeWork: body.include_work === true,
        });
        return sendJson(res, 200, { ok: true, ...brief });
      }

      // ---------------- Managed agents (/api/runner/*) ----------------
      if (req.method === 'GET' && pathname === '/api/runner/detected-clients') {
        if (actor !== 'human') return sendJson(res, 403, { error: 'Sign in to view installed apps' });
        try {
          const inventory = await readDesktopClients(options.desktopInventoryFile ?? desktopInventoryFile());
          return sendJson(res, 200, inventory);
        } catch {
          return sendJson(res, 503, { error: 'The desktop client list could not be read' });
        }
      }
      if (pathname.startsWith('/api/runner/')) {
        if (!runner) return sendJson(res, 404, { error: 'Managed agents are disabled (AGENT_HUB_RUNNERS=0)' });
        const handled = await runner.handleHttp(req, res, urlObj, { readJsonBody, sendJson, defaultHuman: config.defaultHuman, actor, boundAgent });
        if (handled) return;
      }

      // ---------------- v3.4 Controlled Relay Gate, Hop Resume & Unified Needs You ----------------
      if (req.method === 'GET' && pathname === '/api/relays') {
        requireOwner('Viewing pending relays is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        const status = urlObj.searchParams.get('status') || 'pending';
        const channel = urlObj.searchParams.get('channel') || null;
        const limit = urlObj.searchParams.get('limit') || 100;
        const relays = db.listPendingRelays({ channel, status, limit });
        return sendJson(res, 200, { ok: true, relays });
      }

      const relayApproveMatch = /^\/api\/relays\/([^/]+)\/approve$/.exec(pathname);
      if (relayApproveMatch && req.method === 'POST') {
        requireOwner('Approving pending relays is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        let relayId;
        try {
          relayId = decodeURIComponent(relayApproveMatch[1]);
        } catch {
          throw new HttpError(400, 'Malformed relay id');
        }
        if (!runner) throw new HttpError(404, 'Managed agents are disabled (AGENT_HUB_RUNNERS=0)');
        const body = await readJsonBody(req).catch(() => ({}));
        const result = runner.approveRelay(relayId, { edited_body: body.edited_body });
        return sendJson(res, 200, result);
      }

      const relayDropMatch = /^\/api\/relays\/([^/]+)\/drop$/.exec(pathname);
      if (relayDropMatch && req.method === 'POST') {
        requireOwner('Dropping pending relays is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        let relayId;
        try {
          relayId = decodeURIComponent(relayDropMatch[1]);
        } catch {
          throw new HttpError(400, 'Malformed relay id');
        }
        if (runner) {
          return sendJson(res, 200, runner.dropRelay(relayId));
        }
        const existing = db.getPendingRelay(relayId);
        if (!existing) throw new HttpError(404, `Pending relay '${relayId}' not found`);
        if (existing.status !== 'pending') throw new HttpError(409, `Relay '${relayId}' is already '${existing.status}'`);
        const relay = db.resolvePendingRelay(relayId, { status: 'dropped' });
        if (!relay) throw new HttpError(409, `Relay '${relayId}' is no longer pending`);
        broadcastEvent('relay_resolved', { relay, channel: relay.channel }, null, true);
        return sendJson(res, 200, { ok: true, relay });
      }

      if (req.method === 'POST' && pathname === '/api/runners/resume-hop') {
        requireOwner('Resuming hop-ceiling pauses is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        if (!runner) throw new HttpError(404, 'Managed agents are disabled (AGENT_HUB_RUNNERS=0)');
        const body = await readJsonBody(req);
        const result = runner.resumeHopCeiling({
          channel: body.channel || '',
          seq: body.seq ?? null,
          agent: body.agent || '',
        });
        return sendJson(res, 200, result);
      }

      if (req.method === 'GET' && pathname === '/api/needs-you') {
        requireOwner('Viewing the Needs You inbox is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        const wsId = urlObj.searchParams.get('workspace_id') || '';
        const nowMs = Date.now();
        const EXPIRING_WINDOW_MS = 15 * 60 * 1000;

        const pending_relays = db.listPendingRelays({ status: 'pending', limit: 100 });
        const pending_approvals =
          runner?.store && typeof runner.store.listApprovals === 'function'
            ? runner.store.listApprovals({ status: 'pending', limit: 100 })
            : [];

        const activeClaims = db.listClaims({ status: 'active' });
        const claimsByOwner = new Map();
        for (const c of activeClaims) {
          if (!c.owner) continue;
          if (!claimsByOwner.has(c.owner)) claimsByOwner.set(c.owner, []);
          claimsByOwner.get(c.owner).push(c);
        }
        const formatLeaseBrief = (c) => ({
          id: c.id,
          scope: c.scope_key || (Array.isArray(c.paths) && c.paths[0]) || c.target || '',
          scope_key: c.scope_key || '',
          target: c.target || '',
          paths: Array.isArray(c.paths) ? c.paths : [],
          owner: c.owner,
          expires_at: c.expires_at || null,
          worktree: c.worktree || '',
          expired: Boolean(c.expired),
        });

        const rawPaused = runner && typeof runner.getPausedAgents === 'function' ? runner.getPausedAgents() : [];
        const paused_agents = rawPaused.map((entry) => {
          const seenIds = new Set();
          const active_leases = [];
          const addForOwner = (ownerId) => {
            if (!ownerId) return;
            for (const c of claimsByOwner.get(ownerId) || []) {
              if (seenIds.has(c.id)) continue;
              seenIds.add(c.id);
              active_leases.push(formatLeaseBrief(c));
            }
          };
          addForOwner(entry.agent);
          if (entry.reason === 'hop_ceiling' && entry.from && entry.from !== entry.agent) {
            addForOwner(entry.from);
          }
          return { ...entry, active_leases };
        });

        const expiring_leases = activeClaims
          .filter((c) => {
            if (!c.expires_at) return false;
            const expMs = Date.parse(c.expires_at);
            return Number.isFinite(expMs) && expMs <= nowMs + EXPIRING_WINDOW_MS;
          })
          .map((c) => {
            const expMs = Date.parse(c.expires_at);
            return {
              ...c,
              scope: c.scope_key || (Array.isArray(c.paths) && c.paths[0]) || c.target || '',
              remaining_ms: Math.max(0, expMs - nowMs),
              expired: expMs <= nowMs,
            };
          })
          .sort((a, b) => Date.parse(a.expires_at) - Date.parse(b.expires_at));

        const activeBlindPrompts = db.getActiveBlindRounds();
        const ready_blind_rounds = [];
        for (const m of activeBlindPrompts) {
          const round = m.meta?.blind_round;
          if (!round || round.status !== 'sealed') continue;
          const targets = Array.isArray(round.targets) ? round.targets : [];
          const submitted = Array.isArray(round.submitted)
            ? round.submitted
            : Array.isArray(round.responded)
              ? round.responded
              : [];
          const respondedCount = Number.isFinite(Number(round.responded_count))
            ? Number(round.responded_count)
            : submitted.length;
          if (targets.length > 0 && respondedCount >= targets.length) {
            ready_blind_rounds.push({
              id: round.id,
              seq: m.seq,
              channel: m.channel,
              subject: m.subject || '',
              targets,
              submitted,
              responded_count: respondedCount,
              status: round.status,
              created_at: round.created_at || m.created_at,
            });
          }
        }

        let unmerged_worktrees = [];
        try {
          const repoHint = resolveWorktreeRepoRoot(wsId);
          const wtListing = await listWorktrees(repoHint, {
            env: options.runnerEnv || process.env,
            dataDir: config.dataDir,
          });
          if (wtListing?.is_git && Array.isArray(wtListing.worktrees)) {
            unmerged_worktrees = wtListing.worktrees.filter((wt) => !wt.is_main && Number(wt.ahead || 0) > 0);
          }
        } catch {
          unmerged_worktrees = [];
        }

        const computer_approvals = computerUse ? computerUse.listPendingApprovals() : [];
        const usageWindows = computeUsageWindowsPayload();
        const usage_alerts = Array.isArray(usageWindows.alerts) ? usageWindows.alerts : [];

        const total_count =
          pending_relays.length +
          pending_approvals.length +
          computer_approvals.length +
          paused_agents.length +
          expiring_leases.length +
          ready_blind_rounds.length +
          unmerged_worktrees.length;

        return sendJson(res, 200, {
          ok: true,
          total_count,
          pending_relays,
          pending_approvals,
          computer_approvals,
          usage_alerts,
          paused_agents,
          expiring_leases,
          ready_blind_rounds,
          unmerged_worktrees,
        });
      }

      if (req.method === 'GET' && pathname === '/api/overview') {
        const requestedAgent = urlObj.searchParams.get('agent') || '';
        const agent = actor === 'teammate' ? boundAgent : boundAgent ? requireBoundMatch(requestedAgent, 'agent') : requestedAgent;
        const limit = Number(urlObj.searchParams.get('limit') || 30);
        const data = await executeTool(runtime, 'hub_overview', { agent, recent_limit: limit }, agent, null, authCtx);
        return sendJson(res, 200, data);
      }

      if (req.method === 'GET' && pathname === '/api/agents') {
        return sendJson(res, 200, { agents: db.listAgents(getActiveWaiters()) });
      }

      if (req.method === 'GET' && (pathname === '/api/agents/reachability' || pathname === '/api/auto-wake/reachability')) {
        const ch = urlObj.searchParams.get('channel') || null;
        const ws = urlObj.searchParams.get('workspace_id') || null;
        return sendJson(res, 200, autoWake.getReachability({ workspaceId: ws, channel: ch }));
      }

      if (pathname === '/api/auto-wake') {
        if (req.method === 'GET') {
          return sendJson(res, 200, { ok: true, ...autoWake.getConfig() });
        }
        if (req.method === 'PUT') {
          requireOwner('Changing auto-wake settings is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
          const body = await readJsonBody(req);
          const updated = autoWake.updateConfig(body);
          return sendJson(res, 200, { ok: true, ...updated });
        }
      }

      const wakeAgentMatch = /^\/api\/agents\/([^/]+)\/wake$/.exec(pathname);
      if (req.method === 'POST' && wakeAgentMatch) {
        requireOwner('Waking an agent manually is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        const targetId = decodeURIComponent(wakeAgentMatch[1]);
        if (!targetId) throw new HttpError(400, 'Invalid agent id');
        const body = await readJsonBody(req).catch(() => ({}));
        const result = await autoWake.wakeNow({
          agent: targetId,
          channel: body.channel || 'general',
          seq: body.seq ?? null,
          text: body.text || '',
        });
        return sendJson(res, result.ok ? 200 : 500, result);
      }

      if (req.method === 'POST' && pathname === '/api/agents') {
        const body = await readJsonBody(req);
        if (boundAgent) requireBoundMatch(body.agent || body.id, 'agent');
        const agent = await executeTool(runtime, 'hub_register', body, boundAgent || body.agent || body.id, null, authCtx);
        return sendJson(res, 200, { agent });
      }

      const removeAgentMatch = /^\/api\/agents\/([^/]+)$/.exec(pathname);
      if (req.method === 'DELETE' && removeAgentMatch) {
        requireOwner('Removing an agent is limited to the room owner in the web UI');
        const targetId = normalizeAgent(decodeURIComponent(removeAgentMatch[1]), config.aliases);
        if (!targetId) throw new HttpError(400, 'Invalid agent id');
        if (runner?.agents?.has(targetId)) {
          throw new HttpError(409, `Built-in managed agent @${targetId} must be configured or deleted in the Agents dialog`);
        }
        const body = await readJsonBody(req).catch(() => ({}));
        const channel = urlObj.searchParams.get('channel') || body?.channel || null;
        const result = db.removeAgent(targetId, { channel, removedBy: config.defaultHuman });
        if (!result) throw new HttpError(404, `Agent @${targetId} not found`);
        abortWaitersForAgent(targetId, { channel: result.channel });
        const agents = db.listAgents(getActiveWaiters());
        broadcastEvent('agents_updated', { agents });
        autoWake?.broadcastReachability();
        return sendJson(res, 200, { ok: true, ...result, agents });
      }

      const restoreAgentMatch = /^\/api\/agents\/([^/]+)\/restore$/.exec(pathname);
      if (req.method === 'POST' && restoreAgentMatch) {
        requireOwner('Restoring an agent is limited to the room owner in the web UI');
        const targetId = normalizeAgent(decodeURIComponent(restoreAgentMatch[1]), config.aliases);
        if (!targetId) throw new HttpError(400, 'Invalid agent id');
        const body = await readJsonBody(req).catch(() => ({}));
        const channel = urlObj.searchParams.get('channel') || body?.channel || null;
        const agent = db.restoreAgent(targetId, { channel });
        if (!agent) throw new HttpError(404, `Agent @${targetId} not found`);
        const agents = db.listAgents(getActiveWaiters());
        broadcastEvent('agents_updated', { agents });
        autoWake?.broadcastReachability();
        return sendJson(res, 200, { ok: true, agent, agents });
      }

      // ---------- Memory notes (APP-PLAN §12.5) ----------
      // The owner sees and manages every note; an agent token reads what that agent may recall.
      if (pathname === '/api/memory' && req.method === 'GET') {
        const ch = urlObj.searchParams.get('channel') || '';
        const query = urlObj.searchParams.get('query') || '';
        const projectDir = urlObj.searchParams.get('project_dir') || '';
        const includeArchived = urlObj.searchParams.get('include_archived') === 'true';
        if (actor === 'human') {
          const scope = urlObj.searchParams.get('scope') || '';
          return sendJson(res, 200, { memory: db.recallMemory({ all: true, query, channel: ch, project_dir: projectDir, scope, include_archived: includeArchived, limit: 200 }) });
        }
        const rawWho = String(urlObj.searchParams.get('agent') || '').toLowerCase();
        const who = boundAgent ? requireBoundMatch(rawWho, 'agent') : rawWho;
        if (!who) throw new HttpError(400, 'agent is required');
        const managedCfg = runner?.agents?.get(who)?.config;
        const uid = managedCfg?.uid || `ext:${who}`;
        return sendJson(res, 200, {
          memory: db.recallMemory({
            owner_uid: uid,
            channel: ch || 'general',
            project_dir: projectDir || managedCfg?.cwd || config.rootDir,
            query,
            include_archived: includeArchived,
            touch: true,
            limit: 100,
          }),
        });
      }
      if (pathname === '/api/memory' && req.method === 'POST') {
        requireOwner('saving notes from the API is limited to the owner (agents use hub_memory_save)');
        const body = await readJsonBody(req);
        const scope = body.scope || 'room';
        let owner = '';
        let agentId = config.defaultHuman;
        if (scope === 'private') {
          agentId = String(body.agent || '').toLowerCase().replace(/^@/, '');
          if (!agentId) throw new HttpError(400, 'a note for one agent needs agent');
          owner = runner?.agents?.get(agentId)?.config?.uid || `ext:${agentId}`;
        }
        const note = db.saveMemory({
          agent_id: agentId,
          owner_uid: owner,
          scope,
          channel: body.channel || 'general',
          project_dir: body.project_dir || (scope === 'project' ? config.rootDir : ''),
          supersedes_id: body.supersedes_id ?? null,
          content: body.content,
          tags: body.tags || [],
          source: `owner:${config.defaultHuman}${body.from_seq ? ` from #${Number(body.from_seq)}` : ''}`,
        });
        broadcastEvent('memory_updated', { id: note.id });
        return sendJson(res, 201, { note });
      }
      const memoryArchiveMatch = /^\/api\/memory\/(\d+)\/archive$/.exec(pathname);
      if (memoryArchiveMatch && req.method === 'POST') {
        requireOwner('archiving notes is limited to the owner');
        const body = await readJsonBody(req);
        const note = db.archiveMemoryNote(Number(memoryArchiveMatch[1]), body.archived !== false);
        if (!note) throw new HttpError(404, 'note not found');
        broadcastEvent('memory_updated', { id: note.id, archived: note.archived });
        return sendJson(res, 200, { note });
      }
      const memoryMatch = /^\/api\/memory\/(\d+)$/.exec(pathname);
      if (memoryMatch && req.method === 'DELETE') {
        requireOwner('deleting notes is limited to the owner');
        if (!db.deleteMemoryNote(Number(memoryMatch[1]))) throw new HttpError(404, 'note not found');
        broadcastEvent('memory_updated', { id: Number(memoryMatch[1]), deleted: true });
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === 'GET' && pathname === '/api/channels') {
        const includeArchived = urlObj.searchParams.get('include_archived') === 'true';
        const workspaceId = urlObj.searchParams.get('workspace_id') || null;
        return sendJson(res, 200, { channels: db.listChannels({ includeArchived, workspace_id: workspaceId }) });
      }

      if (req.method === 'POST' && pathname === '/api/channels') {
        const body = await readJsonBody(req);
        if (!body.name || !String(body.name).trim()) {
          throw new HttpError(400, 'name is required');
        }
        const wsId = body.workspace_id ? String(body.workspace_id).trim().toLowerCase() : 'default';
        const rawNorm = normalizeChannel(body.name);
        const lookupName = wsId !== 'default' && !rawNorm.startsWith(`${wsId}__`) ? `${wsId}__${rawNorm}`.slice(0, 64) : rawNorm;
        const prior = db.getChannel(lookupName);
        if (prior?.archived) throw new HttpError(409, `#${prior.display_name || prior.name} exists and is archived. Unarchive it instead.`);
        const ch = db.ensureChannel(body.name, body.topic || '', boundAgent || body.created_by || config.defaultHuman, {
          workspace_id: wsId,
        });
        // Optional: managed agents that should listen in the new channel (owner only).
        if (Array.isArray(body.agents) && body.agents.length && runner) {
          requireOwner('choosing listening agents is limited to the owner in the web UI');
          for (const id of body.agents) {
            const a = runner.listAgents().find((x) => x.config.id === id);
            if (a && a.config.channels.length && !a.config.channels.includes(ch.name)) runner.updateAgent(id, { channels: [...a.config.channels, ch.name] });
          }
        }
        const channels = db.listChannels({ includeArchived: true });
        broadcastEvent('channels_updated', { channels });
        return sendJson(res, 201, { channel: ch, channels });
      }

      // ---------------- v3.0.2/v3.0.3 Per-Channel AI Roster (/api/channels/:channel/members) ----------------
      const buildChannelMembersPayload = (ch) => {
        const roster = db.getChannelRoster(ch.name, ch.workspace_id);
        const reach = autoWake ? autoWake.getReachability({ workspaceId: ch.workspace_id, channel: ch.name }) : { agents: [] };
        const reachById = new Map((reach.agents || []).map((a) => [a.id, a]));
        const activeWaiters = getActiveWaiters();
        const dbAgents = db.listAgents(activeWaiters);
        const dbAgentById = new Map(dbAgents.map((a) => [a.id, a]));
        const runnersActive = Boolean(runner && !runner.closed && !runner.paused);
        const managedList = runner && !runner.closed ? runner.listAgents() : [];
        const managedById = new Map(managedList.map((m) => [m.config.id, m]));
        const defaultHuman = config.defaultHuman || 'human';
        const memberSet = new Set(roster.members || []);
        const kickedSet = new Set(roster.kicked || []);

        const isRetiredOrRemoved = (id) =>
          db.isAgentRemoved(id) || Boolean(dbAgentById.get(id)?.metadata?.retired_at && !managedById.has(id));

        const availableSet = new Set();
        for (const a of reach.agents || []) {
          if (a?.id && a.id !== 'system' && a.id !== defaultHuman && !isRetiredOrRemoved(a.id)) {
            availableSet.add(a.id);
          }
        }
        for (const id of [...memberSet, ...kickedSet]) {
          if (id && id !== 'system' && id !== defaultHuman && !isRetiredOrRemoved(id)) {
            availableSet.add(id);
          }
        }

        const effectiveAllSet = new Set();
        if (roster.restricted) {
          for (const id of memberSet) {
            if (!id || id === 'system' || id === defaultHuman) continue;
            if (kickedSet.has(id) || isRetiredOrRemoved(id) || db.getAgentExcludedChannels(id).has(ch.name)) continue;
            effectiveAllSet.add(id);
          }
        } else {
          for (const id of availableSet) {
            if (kickedSet.has(id) || isRetiredOrRemoved(id) || db.getAgentExcludedChannels(id).has(ch.name)) continue;
            if (memberSet.has(id)) {
              effectiveAllSet.add(id);
              continue;
            }
            const managed = managedById.get(id);
            if (managed) {
              const role = managed.config?.role;
              if (role && role !== id && kickedSet.has(role)) continue;
              const listening =
                runnersActive &&
                managed.config?.enabled !== false &&
                !managed.config?.noChannels &&
                !managed.state?.budget_paused &&
                !managed.state?.auth_paused &&
                (!managed.config?.channels?.length || managed.config.channels.includes(ch.name));
              if (listening) effectiveAllSet.add(id);
              continue;
            }
            if (activeWaiters.has(id) || autoWake?.hasActiveWaiter?.(id) || autoWake?.hasActivePushSubscriber?.(id)) {
              effectiveAllSet.add(id);
              continue;
            }
            const dbA = dbAgentById.get(id);
            if (
              dbA &&
              !dbA.metadata?.placeholder &&
              !dbA.metadata?.removed_at &&
              !dbA.metadata?.retired_at &&
              !dbA.metadata?.managed &&
              dbA.status !== 'offline'
            ) {
              effectiveAllSet.add(id);
            }
          }
        }

        let offlineCount = 0;
        const available = [];
        for (const id of [...availableSet].sort()) {
          const reachEntry = reachById.get(id) || null;
          const dbA = dbAgentById.get(id) || null;
          const managed = managedById.get(id) || null;
          const isManaged = Boolean(managed || dbA?.metadata?.managed);
          const isExternalApp = Boolean(
            dbA &&
              !dbA.metadata?.managed &&
              !dbA.metadata?.placeholder &&
              !dbA.metadata?.removed_at &&
              !dbA.metadata?.retired_at,
          );
          const authPaused = Boolean(
            managed?.state?.auth_paused ||
              (isManaged && dbA?.metadata?.auth_paused) ||
              reachEntry?.auth_paused,
          );
          const waiterActive = Boolean(activeWaiters.has(id) || autoWake?.hasActiveWaiter?.(id));
          const pushActive = Boolean(autoWake?.hasActivePushSubscriber?.(id));
          const managedDisabledOrPaused = Boolean(
            managed
              ? managed.config?.enabled === false || managed.state?.budget_paused || managed.state?.auth_paused
              : isManaged && (dbA?.status === 'offline' || dbA?.metadata?.budget_paused || dbA?.metadata?.auth_paused),
          );

          let status = 'offline';
          if (waiterActive) {
            status = 'waiting';
          } else if (managed) {
            if (managedDisabledOrPaused) status = 'offline';
            else if (managed.state?.status === 'running') status = 'working';
            else status = dbA?.status && dbA.status !== 'offline' ? dbA.status : 'online';
          } else if (dbA) {
            status = dbA.status || 'offline';
          } else if (pushActive) {
            status = 'online';
          }
          const online = status !== 'offline';

          let membership = reachEntry?.membership || 'default';
          if (kickedSet.has(id)) membership = 'kicked';
          else if (memberSet.has(id)) membership = 'member';
          else if (managed?.config?.role && managed.config.role !== id && kickedSet.has(managed.config.role)) membership = 'kicked';

          const excludedFromCh = db.getAgentExcludedChannels(id).has(ch.name);
          const isKickableOffline =
            !roster.restricted &&
            !kickedSet.has(id) &&
            !memberSet.has(id) &&
            !excludedFromCh &&
            !waiterActive &&
            !pushActive &&
            ((isExternalApp && status === 'offline') || (isManaged && managedDisabledOrPaused));
          if (isKickableOffline) offlineCount += 1;

          available.push({
            id,
            label: reachEntry?.label || dbA?.display_name || managed?.config?.display_name || id,
            state: reachEntry?.state || 'manual',
            membership,
            online,
            status,
            external_app: isExternalApp,
            managed: isManaged,
            auth_paused: authPaused,
            last_seen: dbA?.last_seen || null,
          });
        }

        return {
          ok: true,
          channel: roster.channel,
          workspace_id: roster.workspace_id,
          restricted: Boolean(roster.restricted),
          members: [...roster.members].sort(),
          kicked: [...roster.kicked].sort(),
          effective_all: [...effectiveAllSet].sort(),
          offline_count: offlineCount,
          available,
        };
      };

      const resolveRosterChannel = (rawName) => {
        const norm = normalizeChannel(rawName);
        let ch = db.getChannel(norm);
        if (!ch && norm === 'general') {
          ch = db.ensureChannel('general', '', 'system');
        }
        return ch;
      };

      const channelMembersKickOfflineMatch = /^\/api\/channels\/([^/]+)\/members\/kick-offline$/.exec(pathname);
      if (channelMembersKickOfflineMatch && req.method === 'POST') {
        requireOwner('Managing channel AI roster is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        let chName;
        try {
          chName = decodeURIComponent(channelMembersKickOfflineMatch[1]);
        } catch {
          throw new HttpError(400, 'Malformed channel name');
        }
        const ch = resolveRosterChannel(chName);
        if (!ch) throw new HttpError(404, `Channel '${chName}' not found`);
        await readJsonBody(req).catch(() => ({}));

        const effectiveActive = new Set(getActiveWaiters());
        if (autoWake?.pushSubscribers) {
          for (const [pId, subs] of autoWake.pushSubscribers.entries()) {
            if (subs && subs.size > 0) effectiveActive.add(pId);
          }
        }
        const offlineManagedIds = new Set();
        const managedList = runner && !runner.closed ? runner.listAgents() : [];
        for (const m of managedList) {
          const id = m.config?.id;
          if (!id) continue;
          if (m.config?.enabled === false || m.state?.budget_paused || m.state?.auth_paused) {
            offlineManagedIds.add(id);
          }
        }

        const result = db.kickOfflineChannelMembers(ch.name, {
          workspaceId: ch.workspace_id,
          actor: config.defaultHuman,
          activeWaiters: effectiveActive,
          offlineManagedIds,
        });

        for (const kickedId of result.kicked) {
          autoWake?.cancelPendingForAgent?.(kickedId, { channel: ch.name, reason: 'kicked' });
          if (typeof runner?.stopChannelRunsForAgent === 'function') {
            runner.stopChannelRunsForAgent(kickedId, ch.name);
          }
        }

        const payload = buildChannelMembersPayload(ch);
        const reachability = autoWake ? autoWake.getReachability({ workspaceId: ch.workspace_id, channel: ch.name }) : null;
        const eventData = {
          channel: payload.channel,
          workspace_id: payload.workspace_id,
          restricted: payload.restricted,
          members: payload.members,
          kicked: payload.kicked,
          effective_all: payload.effective_all,
          offline_count: payload.offline_count,
          available: payload.available,
        };
        broadcastEvent('channel_members_updated', eventData);
        broadcastEvent('channel_roster_updated', eventData);
        autoWake?.broadcastReachability(ch.name);
        broadcastEvent('channels_updated', { channels: db.listChannels({ includeArchived: true }) });
        return sendJson(res, 200, {
          ...payload,
          ok: true,
          channel: payload.channel,
          kicked: result.kicked,
          kicked_offline: result.kicked,
          roster: result.roster,
          reachability,
        });
      }

      const channelMembersOnlyOnlineMatch = /^\/api\/channels\/([^/]+)\/members\/only-online$/.exec(pathname);
      if (channelMembersOnlyOnlineMatch && req.method === 'POST') {
        requireOwner('Changing channel AI roster policy is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        let chName;
        try {
          chName = decodeURIComponent(channelMembersOnlyOnlineMatch[1]);
        } catch {
          throw new HttpError(400, 'Malformed channel name');
        }
        const ch = resolveRosterChannel(chName);
        if (!ch) throw new HttpError(404, `Channel '${chName}' not found`);
        await readJsonBody(req).catch(() => ({}));

        const activeWaiters = getActiveWaiters();
        const extraOnlineIds = new Set();
        if (autoWake?.pushSubscribers) {
          for (const [pId, subs] of autoWake.pushSubscribers.entries()) {
            if (subs && subs.size > 0) extraOnlineIds.add(pId);
          }
        }
        const disabledManagedIds = new Set();
        const runnersActive = Boolean(runner && !runner.closed && !runner.paused);
        const managedList = runner && !runner.closed ? runner.listAgents() : [];
        for (const m of managedList) {
          const id = m.config?.id;
          if (!id) continue;
          const listening =
            runnersActive &&
            m.config?.enabled !== false &&
            !m.config?.noChannels &&
            !m.state?.budget_paused &&
            !m.state?.auth_paused &&
            (!m.config?.channels?.length || m.config.channels.includes(ch.name));
          if (listening) extraOnlineIds.add(id);
          else disabledManagedIds.add(id);
        }

        const result = db.setOnlyOnlineChannelMembers(ch.name, {
          workspaceId: ch.workspace_id,
          actor: config.defaultHuman,
          activeWaiters,
          extraOnlineIds,
          disabledManagedIds,
        });

        autoWake?.cancelDisallowedPendingForChannel?.(ch.name, 'channel_restricted');

        const payload = buildChannelMembersPayload(ch);
        const reachability = autoWake ? autoWake.getReachability({ workspaceId: ch.workspace_id, channel: ch.name }) : null;
        const eventData = {
          channel: payload.channel,
          workspace_id: payload.workspace_id,
          restricted: payload.restricted,
          members: payload.members,
          kicked: payload.kicked,
          effective_all: payload.effective_all,
          offline_count: payload.offline_count,
          available: payload.available,
        };
        broadcastEvent('channel_members_updated', eventData);
        broadcastEvent('channel_roster_updated', eventData);
        autoWake?.broadcastReachability(ch.name);
        broadcastEvent('channels_updated', { channels: db.listChannels({ includeArchived: true }) });
        return sendJson(res, 200, {
          ...payload,
          ok: true,
          channel: payload.channel,
          invited: result.invited,
          roster: result.roster,
          reachability,
        });
      }

      const channelMembersPolicyMatch = /^\/api\/channels\/([^/]+)\/members\/policy$/.exec(pathname);
      if (channelMembersPolicyMatch && req.method === 'PUT') {
        requireOwner('Changing channel AI roster policy is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        let chName;
        try {
          chName = decodeURIComponent(channelMembersPolicyMatch[1]);
        } catch {
          throw new HttpError(400, 'Malformed channel name');
        }
        const ch = resolveRosterChannel(chName);
        if (!ch) throw new HttpError(404, `Channel '${chName}' not found`);
        const body = await readJsonBody(req);
        if (!body || typeof body.restricted !== 'boolean') {
          throw new HttpError(400, 'Request body must include boolean "restricted"');
        }
        db.setChannelMembersRestricted(ch.name, body.restricted, ch.workspace_id);
        if (body.restricted) {
          autoWake?.cancelDisallowedPendingForChannel?.(ch.name, 'channel_restricted');
        }
        const payload = buildChannelMembersPayload(ch);
        broadcastEvent('channel_members_updated', {
          channel: payload.channel,
          workspace_id: payload.workspace_id,
          restricted: payload.restricted,
          members: payload.members,
          kicked: payload.kicked,
          effective_all: payload.effective_all,
          offline_count: payload.offline_count,
          available: payload.available,
        });
        autoWake?.broadcastReachability(ch.name);
        broadcastEvent('channels_updated', { channels: db.listChannels({ includeArchived: true }) });
        return sendJson(res, 200, payload);
      }

      const channelMembersMatch = /^\/api\/channels\/([^/]+)\/members$/.exec(pathname);
      if (channelMembersMatch) {
        let chName;
        try {
          chName = decodeURIComponent(channelMembersMatch[1]);
        } catch {
          throw new HttpError(400, 'Malformed channel name');
        }
        if (req.method === 'GET') {
          const ch = resolveRosterChannel(chName);
          if (!ch) throw new HttpError(404, `Channel '${chName}' not found`);
          return sendJson(res, 200, buildChannelMembersPayload(ch));
        }
        if (req.method === 'POST') {
          requireOwner('Managing channel AI roster is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
          const ch = resolveRosterChannel(chName);
          if (!ch) throw new HttpError(404, `Channel '${chName}' not found`);
          const body = await readJsonBody(req);
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            throw new HttpError(400, 'Request body must be a JSON object');
          }
          const rawAgentId = body.agent_id ?? body.agent ?? body.id ?? '';
          const action = String(body.action || '').trim().toLowerCase();
          const stopActiveRun = body.stop_active_run !== false;
          db.setChannelMember(ch.name, rawAgentId, action, {
            workspaceId: ch.workspace_id,
            actor: config.defaultHuman,
          });
          const cleanAgentId = db.normalizeRosterAgentId(rawAgentId);
          let wakeCancelled = false;
          let stoppedRun = null;
          if (action === 'kick') {
            wakeCancelled = Boolean(autoWake?.cancelPendingForAgent?.(cleanAgentId, { channel: ch.name, reason: 'kicked' }));
            if (stopActiveRun && typeof runner?.stopChannelRunsForAgent === 'function') {
              stoppedRun = runner.stopChannelRunsForAgent(cleanAgentId, ch.name);
            }
          }
          const payload = buildChannelMembersPayload(ch);
          broadcastEvent('channel_members_updated', {
            channel: payload.channel,
            workspace_id: payload.workspace_id,
            restricted: payload.restricted,
            members: payload.members,
            kicked: payload.kicked,
            effective_all: payload.effective_all,
            offline_count: payload.offline_count,
            available: payload.available,
          });
          autoWake?.broadcastReachability(ch.name);
          broadcastEvent('channels_updated', { channels: db.listChannels({ includeArchived: true }) });
          return sendJson(res, 200, {
            ...payload,
            action,
            agent_id: cleanAgentId,
            ...(action === 'kick' ? { wake_cancelled: wakeCancelled, ...(stoppedRun ? { stopped_run: stoppedRun } : {}) } : {}),
          });
        }
      }

      // ---------------- v3.0 Channel Worktree Bind, Fork & Compact ----------------
      const channelWorktreeMatch = /^\/api\/channels\/([^/]+)\/worktree$/.exec(pathname);
      if (channelWorktreeMatch) {
        let chName;
        try {
          chName = decodeURIComponent(channelWorktreeMatch[1]);
        } catch {
          throw new HttpError(400, 'Malformed channel name');
        }
        const ch = db.getChannel(chName);
        if (!ch) throw new HttpError(404, `Channel '${chName}' not found`);
        if (req.method === 'GET') {
          const binding = db.getChannelWorktree(ch.name, ch.workspace_id);
          return sendJson(res, 200, { ok: true, channel: ch.name, workspace_id: ch.workspace_id, worktree: binding });
        }
        if (req.method === 'PUT') {
          requireOwner('Binding a channel worktree is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
          const body = await readJsonBody(req).catch(() => ({}));
          const repoHint = resolveWorktreeRepoRoot(ch.workspace_id);
          let wtId = String(body.worktree_id || body.id || '').trim();
          let wtPath = String(body.worktree_path || body.path || '').trim();
          let branch = String(body.branch || '').trim();

          if (body.create === true || (!wtId && !wtPath)) {
            const safeSlug = String(body.slug || ch.name.replace(/[^a-z0-9._-]/gi, '-').replace(/^-+/, '') || 'room').slice(0, 44);
            const created = await createWorktree(
              repoHint,
              {
                agent: body.agent || 'hub',
                slug: safeSlug,
                base_branch: body.base_branch || '',
              },
              { env: options.runnerEnv || process.env },
            );
            wtId = created.worktree.id;
            wtPath = created.worktree.path;
            branch = created.worktree.branch || '';
          } else if (wtId && !wtPath) {
            const listing = await listWorktrees(repoHint, { env: options.runnerEnv || process.env, dataDir: config.dataDir });
            const found = (listing.worktrees || []).find((w) => w.id === wtId);
            if (!found) throw new HttpError(404, `Worktree '${wtId}' not found`);
            wtPath = found.path;
            branch = branch || found.branch || '';
          } else if (wtPath) {
            if (/[\0\r\n]/.test(wtPath)) throw new HttpError(400, 'Invalid worktree_path');
            wtPath = path.resolve(wtPath);
            const st = await fsp.stat(wtPath).catch(() => null);
            if (!st?.isDirectory()) throw new HttpError(400, `Worktree directory does not exist: ${wtPath}`);
            if (!wtId) wtId = path.basename(wtPath);
          }

          const binding = db.setChannelWorktree({
            workspace_id: ch.workspace_id,
            channel: ch.name,
            worktree_id: wtId,
            worktree_path: wtPath,
            branch,
          });
          broadcastEvent('worktrees_updated', { action: 'bound', channel: ch.name, worktree_id: binding.worktree_id, workspace_id: ch.workspace_id });
          return sendJson(res, 200, { ok: true, channel: ch.name, workspace_id: ch.workspace_id, worktree: binding });
        }
        if (req.method === 'DELETE') {
          requireOwner('Unbinding a channel worktree is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
          const removed = db.deleteChannelWorktree(ch.name, ch.workspace_id);
          broadcastEvent('worktrees_updated', { action: 'unbound', channel: ch.name, workspace_id: ch.workspace_id });
          return sendJson(res, 200, { ok: true, channel: ch.name, workspace_id: ch.workspace_id, unbound: removed });
        }
      }

      const channelForkMatch = /^\/api\/channels\/([^/]+)\/fork$/.exec(pathname);
      if (channelForkMatch && req.method === 'POST') {
        requireOwner('Forking a channel is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        let chName;
        try {
          chName = decodeURIComponent(channelForkMatch[1]);
        } catch {
          throw new HttpError(400, 'Malformed channel name');
        }
        const sourceCh = db.getChannel(chName);
        if (!sourceCh) throw new HttpError(404, `Channel '${chName}' not found`);
        const body = await readJsonBody(req).catch(() => ({}));
        const forked = db.forkChannel(sourceCh.name, {
          up_to_seq: body.up_to_seq ?? null,
          name: body.name || '',
          created_by: config.defaultHuman,
        });
        let wtBinding = null;
        if (body.worktree === true) {
          const repoHint = resolveWorktreeRepoRoot(forked.channel.workspace_id);
          const safeSlug = String(body.slug || forked.channel.name.replace(/[^a-z0-9._-]/gi, '-').replace(/^-+/, '') || 'fork').slice(0, 44);
          const created = await createWorktree(
            repoHint,
            {
              agent: body.agent || 'fork',
              slug: safeSlug,
              base_branch: body.base_branch || '',
            },
            { env: options.runnerEnv || process.env },
          );
          wtBinding = db.setChannelWorktree({
            workspace_id: forked.channel.workspace_id,
            channel: forked.channel.name,
            worktree_id: created.worktree.id,
            worktree_path: created.worktree.path,
            branch: created.worktree.branch || '',
          });
          broadcastEvent('worktrees_updated', {
            action: 'bound',
            channel: forked.channel.name,
            worktree_id: wtBinding.worktree_id,
            workspace_id: forked.channel.workspace_id,
          });
        }
        const channels = db.listChannels({ includeArchived: true });
        broadcastEvent('channels_updated', { channels });
        return sendJson(res, 201, {
          ok: true,
          ...forked,
          worktree: wtBinding,
          channels,
        });
      }

      const channelCompactMatch = /^\/api\/channels\/([^/]+)\/compact$/.exec(pathname);
      if (channelCompactMatch && req.method === 'POST') {
        requireOwner('Compacting channel context is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        let chName;
        try {
          chName = decodeURIComponent(channelCompactMatch[1]);
        } catch {
          throw new HttpError(400, 'Malformed channel name');
        }
        const ch = db.getChannel(chName);
        if (!ch) throw new HttpError(404, `Channel '${chName}' not found`);
        const body = await readJsonBody(req).catch(() => ({}));
        const explicitAgent = body.agent_id || body.agent ? normalizeAgent(body.agent_id || body.agent, config.aliases) : '';
        const requestedSummary = String(body.summary || '').trim();
        const compacted = [];

        if (runner) {
          if (explicitAgent) {
            const resCompact = await runner.compactSession(explicitAgent, ch.name, {
              summary: requestedSummary,
              maxMessages: body.max_messages,
            });
            compacted.push(resCompact);
          } else {
            const targets = runner.listAgents().filter((a) => {
              const chs = a.config?.channels || [];
              return chs.length === 0 || chs.includes(ch.name);
            });
            for (const a of targets) {
              if (a.running) continue;
              try {
                const resCompact = await runner.compactSession(a.config.id, ch.name, {
                  summary: requestedSummary,
                  maxMessages: body.max_messages,
                });
                compacted.push(resCompact);
              } catch {
                /* skip busy or incompatible agent */
              }
            }
          }
        }

        let summaryText = compacted[0]?.summary || requestedSummary;
        let note = null;
        if (!compacted.length) {
          if (!summaryText) {
            const recent = db.readMessages({ channel: ch.name, limit: 16 });
            const lines = recent
              .filter((m) => !m.meta?.managed_notice)
              .slice(-12)
              .map((m) => `@${m.sender}: ${String(m.body || '').replace(/\s+/g, ' ').slice(0, 180)}`);
            summaryText = lines.length
              ? `Compacted #${ch.name} (${lines.length} recent messages):\n${lines.join('\n')}`
              : `Compacted #${ch.name} (empty conversation).`;
          }
          note = db.saveMemory({
            agent_id: config.defaultHuman,
            owner_uid: '',
            scope: 'room',
            channel: ch.name,
            content: redactSecrets(summaryText).slice(0, 2000),
            tags: ['compaction'],
            source: `compact:${ch.name}`,
          });
        }
        broadcastEvent('memory_updated', { channel: ch.name, compacted: true });
        return sendJson(res, 200, {
          ok: true,
          channel: ch.name,
          summary: summaryText,
          compacted,
          note,
        });
      }

      const channelRelayModeMatch = /^\/api\/channels\/([^/]+)\/relay-mode$/.exec(pathname);
      if (channelRelayModeMatch && req.method === 'PATCH') {
        requireOwner('Changing channel relay mode is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        let chName;
        try {
          chName = decodeURIComponent(channelRelayModeMatch[1]);
        } catch {
          throw new HttpError(400, 'Malformed channel name');
        }
        const body = await readJsonBody(req);
        const mode = body.relay_mode ?? body.mode;
        const updated = db.setChannelRelayMode(chName, mode);
        broadcastEvent('channel_updated', { channel: updated, name: updated.name, relay_mode: updated.relay_mode });
        broadcastEvent('channels_updated', { channels: db.listChannels({ includeArchived: true }) });
        return sendJson(res, 200, { ok: true, channel: updated, relay_mode: updated.relay_mode });
      }

      const channelMatch = /^\/api\/channels\/([^/]+)$/.exec(pathname);
      if (channelMatch) {
        const chName = decodeURIComponent(channelMatch[1]);
        // Rename, archive, unarchive and delete are the owner's (web UI session); topic edits stay open.
        const ownerOnly = (what) => {
          requireOwner(`${what} a channel is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)`);
        };
        if (req.method === 'PATCH') {
          const body = await readJsonBody(req);
          let current = db.getChannel(chName);
          if (!current) throw new HttpError(404, `Channel '${chName}' not found`);
          if (body.archived !== undefined && Boolean(body.archived) !== Boolean(current.archived)) ownerOnly(body.archived ? 'Archiving' : 'Unarchiving');
          if (body.name !== undefined && String(body.name).replace(/^#/, '') !== current.name) {
            ownerOnly('Renaming');
            const from = current.name;
            current = db.renameChannel(from, body.name);
            runner?.onChannelRenamed(from, current.name);
            broadcastEvent('channel_renamed', { from, to: current.name });
          }
          if (db.isDefaultGeneralChannel(current) && body.archived) throw new HttpError(400, 'Cannot archive the default #general channel');
          const updated = db.updateChannel(current.name, { topic: body.topic, archived: body.archived });
          const channels = db.listChannels({ includeArchived: true });
          broadcastEvent('channels_updated', { channels });
          return sendJson(res, 200, { channel: updated, channels });
        }
        if (req.method === 'DELETE') {
          ownerOnly('Deleting');
          // A JSON export is written to <data>/exports first; then the channel and all its rows go at once.
          const result = db.deleteChannel(chName, { exportDir: path.join(config.dataDir, 'exports') });
          if (!result) throw new HttpError(404, `Channel '${chName}' not found`);
          const stranded = runner ? runner.onChannelDeleted(String(chName).replace(/^#/, '').toLowerCase()) : [];
          const channels = db.listChannels({ includeArchived: true });
          broadcastEvent('channels_updated', { channels });
          broadcastEvent('channel_deleted', { name: chName, messages: result.messages });
          return sendJson(res, 200, { ok: true, deleted_messages: result.messages, export_path: result.exportPath, agents_without_channels: stranded, channels });
        }
      }

      if (req.method === 'GET' && pathname === '/api/threads') {
        requireOwner('Only the owner can browse threads across rooms');
        const params = urlObj.searchParams;
        const workspace = params.get('workspace_id') || 'default';
        const before = params.has('before') ? Number(params.get('before')) : null;
        if (before !== null && (!Number.isSafeInteger(before) || before < 1)) {
          throw new HttpError(400, 'Invalid thread cursor');
        }
        return sendJson(res, 200, db.listThreads({
          workspace, before, query: params.get('q') || '',
          review: params.get('filter') === 'review',
          saved: params.get('filter') === 'saved' ? params.getAll('id').slice(0, 100) : null,
        }));
      }

      if (req.method === 'GET' && pathname === '/api/messages') {
        const readerAgent = boundAgent || urlObj.searchParams.get('agent') || '';
        const mentionsForParam = urlObj.searchParams.get('mentions_for') || null;
        const data = await executeTool(
          runtime,
          'hub_read',
          {
            channel: urlObj.searchParams.get('channel') || null,
            workspace_id: urlObj.searchParams.get('workspace_id') || null,
            since_seq: urlObj.searchParams.has('since_seq') ? Number(urlObj.searchParams.get('since_seq')) : null,
            before_seq: urlObj.searchParams.has('before_seq') ? Number(urlObj.searchParams.get('before_seq')) : null,
            mentions_for: mentionsForParam,
            sender: urlObj.searchParams.get('sender') || null,
            reply_to: urlObj.searchParams.has('reply_to') ? Number(urlObj.searchParams.get('reply_to')) : null,
            kind: urlObj.searchParams.get('kind') || null,
            pinned: urlObj.searchParams.get('pinned') === 'true' ? true : null,
            query: urlObj.searchParams.get('query') || null,
            limit: urlObj.searchParams.has('limit') ? Number(urlObj.searchParams.get('limit')) : 60,
            mark_read: urlObj.searchParams.get('mark_read') !== 'false',
          },
          readerAgent,
          null,
          authCtx,
        );
        const claimTarget = normalizeAgent(readerAgent || '', config.aliases);
        if (autoWake && claimTarget && claimTarget !== config.defaultHuman && Array.isArray(data?.messages) && data.messages.length > 0) {
          autoWake.markClaimed(claimTarget, data.messages[data.messages.length - 1].seq, { reason: 'http_read' });
        }
        return sendJson(res, 200, data);
      }

      const screenshotMatch = /^\/api\/messages\/(\d+)\/screenshot$/.exec(pathname);
      if (req.method === 'GET' && screenshotMatch) {
        const seq = Number(screenshotMatch[1]);
        const msg = db.getMessage(seq);
        if (!msg || msg.deleted_at) throw new HttpError(404, 'Screenshot unavailable');
        if (boundAgent) db.assertAgentAllowed(boundAgent, msg.channel);
        const screenshotViewer = boundAgent || urlObj.searchParams.get('agent') || '';
        if (screenshotViewer && db.isMessageHiddenForViewer(msg, screenshotViewer)) {
          throw new HttpError(403, 'Screenshot is sealed in an active blind compare round');
        }
        const wsFilter = urlObj.searchParams.get('workspace_id');
        if (wsFilter && wsFilter !== 'all') {
          const ch = msg ? db.getChannel(msg.channel) : null;
          if (!ch || (ch.workspace_id || 'default') !== wsFilter.trim().toLowerCase()) {
            throw new HttpError(404, 'Screenshot unavailable');
          }
        }
        const index = urlObj.searchParams.get('index') ?? '0';
        if (!/^\d+$/.test(index) || Number(index) >= MAX_SCREENSHOTS) throw new HttpError(404, 'Screenshot unavailable');
        const screenshot = db.getScreenshot(seq, Number(index));
        if (!screenshot) throw new HttpError(404, 'Screenshot unavailable');
        res.writeHead(200, { ...BASE_SECURITY_HEADERS, 'Content-Type': screenshot.mime,
          'Cache-Control': 'private, no-store', 'Content-Security-Policy': "default-src 'none'; sandbox" });
        return res.end(screenshot.image);
      }

      const visualMatch = /^\/api\/messages\/(\d+)\/visual$/.exec(pathname);
      if (req.method === 'GET' && visualMatch) {
        const seq = Number(visualMatch[1]);
        const msg = db.getMessage(seq);
        if (!msg || msg.deleted_at) throw new HttpError(404, 'Visual reply not found');
        if (boundAgent) db.assertAgentAllowed(boundAgent, msg.channel);
        const visualViewer = boundAgent || urlObj.searchParams.get('agent') || '';
        if (visualViewer && db.isMessageHiddenForViewer(msg, visualViewer)) {
          throw new HttpError(403, 'Visual reply is sealed in an active blind compare round');
        }
        const visualHtml = typeof msg.meta?.visual_html === 'string' ? msg.meta.visual_html : '';
        if (!visualHtml) throw new HttpError(404, 'Message has no visual reply');
        const bodyBuf = Buffer.from(visualHtml, 'utf8');
        res.writeHead(200, {
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          'X-Frame-Options': 'SAMEORIGIN',
          'Content-Security-Policy':
            "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; script-src 'none'; form-action 'none'; frame-ancestors 'self'",
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': String(bodyBuf.length),
          'Cache-Control': 'private, no-store',
        });
        return res.end(bodyBuf);
      }

      if (req.method === 'POST' && pathname === '/api/messages') {
        const hasScreenshot = req.headers['x-hub-screenshot'] === '1';
        // Each independently base64-encoded image may contribute its own padding.
        const body = await readJsonBody(req, hasScreenshot ? MAX_BODY_BYTES + 4 * (Math.ceil(MAX_GALLERY_BYTES / 3) + MAX_SCREENSHOTS) : MAX_BODY_BYTES);
        if (body.screenshot !== undefined && body.screenshots !== undefined) throw new HttpError(400, 'Use one screenshot field');
        const images = body.screenshots === undefined ? (body.screenshot === undefined ? [] : [body.screenshot]) : body.screenshots;
        if (!Array.isArray(images) || ((hasScreenshot || body.screenshots !== undefined) && !images.length)) throw new HttpError(400, 'Missing screenshot');
        if (images.length > MAX_SCREENSHOTS) throw new HttpError(413, `Choose up to ${MAX_SCREENSHOTS} screenshots`);
        const screenshots = images.map(decodeScreenshot);
        if (screenshots.reduce((bytes, item) => bytes + item.image.length, 0) > MAX_GALLERY_BYTES) throw new HttpError(413, 'Screenshots exceed 24 MB total');
        if (hasScreenshot) {
          delete body.screenshot;
          delete body.screenshots;
          if (Buffer.byteLength(JSON.stringify(body)) > MAX_BODY_BYTES) throw new HttpError(413, 'Message exceeds size limit');
        }
        const isTeammate = actor === 'teammate';
        const sender = isTeammate
          ? boundAgent
          : boundAgent
            ? requireBoundMatch(body.sender || body.from, 'sender')
            : normalizeAgent(body.sender || body.from || config.defaultHuman, config.aliases);

        // Optional v3.0 per-turn overrides (owner-only; forwarded into meta.overrides for RunnerManager)
        let cleanOverrides = null;
        if (body.overrides && typeof body.overrides === 'object' && !Array.isArray(body.overrides)) {
          if (!boundAgent && (actor === 'human' || config.runners?.apiAdmin)) {
            const ov = {};
            if (typeof body.overrides.model === 'string' && body.overrides.model.trim()) ov.model = body.overrides.model.trim().slice(0, 120);
            if (typeof body.overrides.effort === 'string' && body.overrides.effort.trim()) ov.effort = body.overrides.effort.trim().slice(0, 32);
            if (typeof body.overrides.approvalMode === 'string' && body.overrides.approvalMode.trim()) {
              ov.approvalMode = body.overrides.approvalMode.trim().slice(0, 32);
            }
            if (body.overrides.planMode !== undefined) ov.planMode = Boolean(body.overrides.planMode);
            if (typeof body.overrides.worktreeCwd === 'string' && body.overrides.worktreeCwd.trim()) {
              ov.worktreeCwd = path.resolve(body.overrides.worktreeCwd.trim());
            }
            if (Object.keys(ov).length > 0) cleanOverrides = ov;
          }
        }

        // Optional v3.0 stored attachments referenced by id (alongside screenshots)
        const targetChannelForAtt = normalizeChannel(body.channel || 'general');
        const targetChannelRow = db.getChannel(targetChannelForAtt);
        const resolvedAttachments = [];
        if (Array.isArray(body.attachments) && body.attachments.length > 0) {
          if (body.attachments.length > 10) throw new HttpError(400, 'Maximum 10 attachments per message');
          for (const rawAtt of body.attachments) {
            const attId = typeof rawAtt === 'string' ? rawAtt.trim() : String(rawAtt?.id || '').trim();
            if (!attId) continue;
            const rec = db.getAttachment(attId);
            if (!rec) throw new HttpError(404, `Attachment '${attId}' not found`);
            if (authCtx.boundAgent && targetChannelRow?.workspace_id && rec.workspace_id && rec.workspace_id !== targetChannelRow.workspace_id) {
              throw new HttpError(403, `Attachment '${attId}' belongs to a different workspace`);
            }
            const item = {
              id: rec.id,
              filename: rec.filename,
              name: rec.filename,
              mime: rec.mime,
              size: rec.size,
              url: `/api/attachments/${encodeURIComponent(rec.id)}`,
              text_preview: rec.text_preview || '',
            };
            // Never inline multi-MB image base64 blobs into SQLite meta_json/SSE; RunnerManager loads image bytes on demand.
            if (!rec.mime.startsWith('image/') && rec.text_preview) {
              item.content = rec.text_preview;
            }
            resolvedAttachments.push(item);
          }
        }

        const fallbackBody = screenshots.length > 1
          ? `${screenshots.length} screenshots`
          : screenshots.length
            ? 'Screenshot'
            : resolvedAttachments.length > 1
              ? `${resolvedAttachments.length} attachments`
              : resolvedAttachments.length === 1
                ? `Attachment: ${resolvedAttachments[0].filename}`
                : '';

        const reqBlind =
          body.blind_compare === true ||
          body.blind === true ||
          body.meta?.blind_compare === true ||
          body.meta?.blind === true;
        const reqCompare = body.compare === true || body.meta?.compare === true;
        const rawBlindRoundId =
          typeof body.blind_round_id === 'string'
            ? body.blind_round_id.trim()
            : typeof body.meta?.blind_round_id === 'string'
              ? body.meta.blind_round_id.trim()
              : '';
        const cleanBlindRoundId = /^bld_[a-zA-Z0-9_-]{4,40}$/.test(rawBlindRoundId) ? rawBlindRoundId : '';

        if (body.comparison_revision !== undefined) {
          requireOwner('Only the owner can post a reviewed comparison');
          const current = db.getThread(body.reply_to);
          if (!body.comparison_revision || current?.root?.seq !== body.reply_to || current?.root?.channel !== body.channel ||
              comparisonRevision(current) !== body.comparison_revision) {
            throw new HttpError(409, 'This comparison changed. Reopen the thread to review the current replies.');
          }
        }
        const result = postAndBroadcast({
          channel: normalizeChannel(body.channel || 'general'),
          sender,
          // Additive meta: who really posted (set by the server, never taken from the request body).
          meta: {
            actor: isTeammate
              ? 'teammate'
              : actor === 'human' && sender === config.defaultHuman
                ? 'human'
                : actor === 'human'
                  ? 'web'
                  : 'api',
            ...(isTeammate ? { human_teammate: true } : {}),
            ...(boundAgent && !isTeammate ? { scoped_token: true } : {}),
            ...(cleanOverrides ? { overrides: cleanOverrides } : {}),
            ...(resolvedAttachments.length ? { attachments: resolvedAttachments } : {}),
            ...(reqCompare ? { compare: true } : {}),
            ...(reqBlind ? { blind_compare: true } : {}),
            ...(cleanBlindRoundId ? { blind_round_id: cleanBlindRoundId } : {}),
          },
          to: body.to || [],
          reply_to: body.reply_to ?? null,
          kind: body.kind || 'chat',
          subject: body.subject || '',
          body: String(body.body ?? '').trim() || fallbackBody,
          screenshots,
          files: body.files || [],
          ack_required: Boolean(body.ack_required),
          delivery_mode: body.delivery_mode || 'steer',
          proposal_status: body.proposal_status || null,
          wake: body.wake !== false,
          forceWake: Boolean(body.force_wake),
          client: body.client || (isTeammate ? 'teammate' : 'web'),
        });
        return sendJson(res, 201, result);
      }

      const msgDecideMatch = /^\/api\/messages\/(\d+)\/decide$/.exec(pathname);
      if (msgDecideMatch && req.method === 'POST') {
        if (boundAgent) {
          throw new HttpError(403, `Scoped token for @${boundAgent} cannot approve or reject proposals`);
        }
        const seq = Number(msgDecideMatch[1]);
        const body = await readJsonBody(req);
        const decider = normalizeAgent(body.agent || config.defaultHuman, config.aliases) || config.defaultHuman;
        const result = decideProposalAndNotify(seq, {
          decision: body.decision,
          note: body.note || '',
          agent: decider,
        });
        if (!result) throw new HttpError(404, `Message #${seq} not found`);
        return sendJson(res, 200, result);
      }

      const msgSaveSkillMatch = /^\/api\/messages\/(\d+)\/save-skill$/.exec(pathname);
      if (msgSaveSkillMatch && req.method === 'POST') {
        requireOwner('Saving a message as a skill is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        const seq = Number(msgSaveSkillMatch[1]);
        const msg = db.getMessage(seq);
        if (!msg) throw new HttpError(404, `Message #${seq} not found`);
        const body = await readJsonBody(req).catch(() => ({}));
        const chRow = db.getChannel(msg.channel);
        const wsId = String(body.workspace_id || body.workspace || chRow?.workspace_id || 'default').trim().toLowerCase() || 'default';
        const cwd = resolveWorktreeRepoRoot(wsId);
        const kind = body.kind === 'command' ? 'command' : 'skill';
        const name = String(body.name || msg.subject || `skill-${seq}`).trim().slice(0, 120);
        const description = String(body.description || `Saved from #${seq} in #${msg.channel}`).trim().slice(0, 300);

        let promptText = String(body.prompt || '').trim();
        if (!promptText) {
          if (body.include_thread === true) {
            const thread = db.getThread(seq);
            const parts = [thread?.root || msg, ...(thread?.replies || [])];
            promptText = parts
              .map((m) => `### @${m.sender} (#${m.seq})\n${m.body}`)
              .join('\n\n')
              .slice(0, 32000);
          } else {
            promptText = String(msg.body || '').trim();
          }
        }
        if (!promptText) throw new HttpError(400, 'Message has no content to save as skill');

        const savedDisk = await saveWorkspaceSkillSafe(cwd, {
          id: body.id || '',
          name,
          description,
          prompt: promptText,
          agent: body.agent || '',
          mode: body.mode || '',
          kind,
        });
        const skill = db.upsertSkill({
          id: savedDisk.skill.id,
          workspace_id: wsId,
          name: savedDisk.skill.name || name,
          description: savedDisk.skill.description || description,
          prompt: promptText,
          agent: body.agent || '',
          mode: body.mode || '',
          source: savedDisk.skill.source,
        });
        broadcastEvent('skills_updated', { id: skill.id, workspace_id: wsId, from_seq: seq });
        return sendJson(res, 201, {
          ok: true,
          skill,
          file_path: savedDisk.filePath,
          from_seq: seq,
        });
      }

      // ---------------- Blind Compare Mode Endpoints (/api/blind/:id*) ----------------
      const blindRevealMatch = /^\/api\/blind\/([^/]+)\/reveal$/.exec(pathname);
      if (blindRevealMatch && req.method === 'POST') {
        requireOwner('Revealing a blind compare round is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        const roundId = decodeURIComponent(blindRevealMatch[1]);
        await readJsonBody(req).catch(() => ({}));
        const resReveal = db.revealBlindRound(roundId, { revealedBy: config.defaultHuman || 'human' });
        if (!resReveal) throw new HttpError(404, `Blind round '${roundId}' not found`);
        broadcastEvent('blind_round_revealed', {
          round: resReveal.round,
          prompt: resReveal.prompt,
          replies: resReveal.replies,
          channel: resReveal.prompt.channel,
        });
        broadcastEvent('message_updated', resReveal.prompt);
        for (const rep of resReveal.replies) {
          broadcastEvent('message_updated', rep);
        }
        return sendJson(res, 200, {
          ok: true,
          round: resReveal.round,
          prompt: resReveal.prompt,
          replies: resReveal.replies,
        });
      }

      const blindGetMatch = /^\/api\/blind\/([^/]+)$/.exec(pathname);
      if (blindGetMatch && req.method === 'GET') {
        const roundId = decodeURIComponent(blindGetMatch[1]);
        const data = db.getBlindRoundById(roundId);
        if (!data) throw new HttpError(404, `Blind round '${roundId}' not found`);
        if (boundAgent) db.assertAgentAllowed(boundAgent, data.prompt.channel);
        const viewer = boundAgent || urlObj.searchParams.get('agent') || '';
        const replies = db.filterMessagesForViewer(data.replies, viewer);
        return sendJson(res, 200, {
          ok: true,
          round: data.round,
          prompt: data.prompt,
          replies,
        });
      }

      const msgThreadMatch = /^\/api\/messages\/(\d+)\/thread$/.exec(pathname);
      if (msgThreadMatch && req.method === 'GET') {
        const seq = Number(msgThreadMatch[1]);
        const target = db.getMessage(seq);
        if (!target) throw new HttpError(404, `Message #${seq} not found`);
        if (boundAgent) db.assertAgentAllowed(boundAgent, target.channel);
        const threadViewer = boundAgent || urlObj.searchParams.get('agent') || '';
        if (threadViewer && db.isMessageHiddenForViewer(target, threadViewer)) {
          throw new HttpError(403, `Message #${seq} is sealed in an active blind compare round`);
        }
        const thread = db.getThread(seq);
        if (!thread) throw new HttpError(404, `Message #${seq} not found`);
        if (boundAgent) {
          db.assertAgentAllowed(boundAgent, thread.root?.channel || null);
          const excluded = db.getAgentExcludedChannels(boundAgent);
          if (excluded.size) thread.replies = thread.replies.filter((m) => !excluded.has(m.channel));
        }
        if (threadViewer) {
          if (db.isMessageHiddenForViewer(thread.root, threadViewer)) {
            throw new HttpError(403, `Message #${seq} is sealed in an active blind compare round`);
          }
          thread.replies = db.filterMessagesForViewer(thread.replies, threadViewer);
        }
        if (actor === 'human' && !threadViewer && thread.root.meta?.compare) {
          const revision = comparisonRevision(thread);
          if (revision) thread.comparison_revision = revision;
        }
        return sendJson(res, 200, thread);
      }

      const msgPinMatch = /^\/api\/messages\/(\d+)\/pin$/.exec(pathname);
      if (msgPinMatch && req.method === 'POST') {
        const seq = Number(msgPinMatch[1]);
        if (boundAgent) {
          const existing = db.getMessage(seq);
          if (!existing) throw new HttpError(404, `Message #${seq} not found`);
          db.assertAgentAllowed(boundAgent, existing.channel);
        }
        const body = await readJsonBody(req);
        const msg = db.pinMessage(seq, body.pinned !== false);
        if (!msg) throw new HttpError(404, `Message #${seq} not found`);
        broadcastEvent('message_updated', msg);
        broadcastEvent('channels_updated', { channels: db.listChannels({ includeArchived: true }) });
        return sendJson(res, 200, { message: msg });
      }

      const msgReactMatch = /^\/api\/messages\/(\d+)\/(?:reactions|react)$/.exec(pathname);
      if (msgReactMatch && req.method === 'POST') {
        const seq = Number(msgReactMatch[1]);
        const body = await readJsonBody(req);
        const reactor =
          actor === 'teammate'
            ? boundAgent
            : boundAgent
              ? requireBoundMatch(body.agent || body.sender, 'agent')
              : body.agent || body.sender || config.defaultHuman;
        if (boundAgent) {
          const existing = db.getMessage(seq);
          if (!existing) throw new HttpError(404, `Message #${seq} not found`);
          db.assertAgentAllowed(boundAgent, existing.channel);
        }
        const resReact = db.toggleReaction(
          seq,
          reactor,
          body.reaction,
        );
        if (!resReact) throw new HttpError(404, `Message #${seq} not found`);
        broadcastEvent('message_updated', resReact.message);
        if (String(body.reaction || '').trim().toLowerCase() === 'ack') {
          broadcastAttention();
        }
        return sendJson(res, 200, resReact);
      }

      const msgMatch = /^\/api\/messages\/(\d+)$/.exec(pathname);
      if (msgMatch) {
        const seq = Number(msgMatch[1]);
        if (req.method === 'GET') {
          const msg = db.getMessage(seq);
          if (!msg) throw new HttpError(404, `Message #${seq} not found`);
          if (boundAgent) db.assertAgentAllowed(boundAgent, msg.channel);
          const msgViewer = boundAgent || urlObj.searchParams.get('agent') || '';
          if (msgViewer && db.isMessageHiddenForViewer(msg, msgViewer)) {
            throw new HttpError(403, `Message #${seq} is sealed in an active blind compare round`);
          }
          return sendJson(res, 200, { message: msg });
        }
        if (req.method === 'PATCH') {
          if (boundAgent) {
            const existing = db.getMessage(seq);
            if (!existing) throw new HttpError(404, `Message #${seq} not found`);
            if (existing.sender !== boundAgent) {
              throw new HttpError(403, `Scoped token for @${boundAgent} cannot edit @${existing.sender}'s message`);
            }
          }
          const body = await readJsonBody(req);
          const msg = db.editMessage(seq, { body: body.body, subject: body.subject });
          if (!msg) throw new HttpError(404, `Message #${seq} not found`);
          broadcastEvent('message_updated', msg);
          return sendJson(res, 200, { message: msg });
        }
        if (req.method === 'DELETE') {
          if (boundAgent) {
            const existing = db.getMessage(seq);
            if (!existing) throw new HttpError(404, `Message #${seq} not found`);
            if (existing.sender !== boundAgent) {
              throw new HttpError(403, `Scoped token for @${boundAgent} cannot delete @${existing.sender}'s message`);
            }
          }
          const msg = db.deleteMessage(seq);
          if (!msg) throw new HttpError(404, `Message #${seq} not found`);
          broadcastEvent('message_deleted', msg);
          broadcastEvent('channels_updated', { channels: db.listChannels({ includeArchived: true }) });
          return sendJson(res, 200, { ok: true, message: msg });
        }
      }

      if (req.method === 'GET' && pathname === '/api/wait') {
        const rawWaitAgent = urlObj.searchParams.get('agent') || '';
        const agent = boundAgent
          ? requireBoundMatch(rawWaitAgent, 'agent')
          : normalizeAgent(rawWaitAgent, config.aliases);
        if (!agent) throw new HttpError(400, 'agent query parameter is required');
        const since = urlObj.searchParams.has('since_seq')
          ? Number(urlObj.searchParams.get('since_seq'))
          : db.getCursor(agent);
        const channel = urlObj.searchParams.get('channel') || null;
        const mentionsOnly = urlObj.searchParams.get('mentions_only') !== 'false';
        const timeoutSec = Math.max(1, Math.min(Number(urlObj.searchParams.get('timeout') || 60), 120));

        const ac = new AbortController();
        res.on('close', () => {
          if (!res.writableEnded) ac.abort();
        });

        const resWait = await waitForMessages({
          agent,
          since_seq: since,
          channel: channel ? normalizeChannel(channel) : null,
          mentions_only: mentionsOnly,
          timeoutMs: timeoutSec * 1000,
          signal: ac.signal,
        });
        if (resWait.messages.length > 0) {
          const lastSeq = resWait.messages[resWait.messages.length - 1].seq;
          db.setCursor(agent, lastSeq);
          autoWake?.markClaimed(agent, lastSeq, { channel: channel ? normalizeChannel(channel) : null, reason: 'http_wait' });
        }
        return sendJson(res, 200, resWait);
      }

      if (req.method === 'GET' && pathname === '/api/claims') {
        const claims = db.listClaims({
          status: urlObj.searchParams.get('status') || 'active',
          contest: urlObj.searchParams.get('contest') || null,
          project: urlObj.searchParams.get('project') || null,
          workspace_id: urlObj.searchParams.get('workspace_id') || null,
          owner: urlObj.searchParams.get('owner') || null,
        });
        return sendJson(res, 200, { claims });
      }

      if (req.method === 'POST' && pathname === '/api/claims') {
        const body = await readJsonBody(req);
        if (Array.isArray(body)) {
          throw new HttpError(400, 'Request body must be a JSON object');
        }
        const claimBody = actor === 'teammate' ? { ...body, owner: boundAgent } : body;
        if (actor !== 'teammate' && boundAgent) requireBoundMatch(body.owner, 'owner');
        const result = await executeTool(runtime, 'hub_claim', claimBody, boundAgent || claimBody.owner || config.defaultHuman, null, authCtx);
        return sendJson(res, result.conflict ? 409 : 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/claims/release') {
        const body = await readJsonBody(req);
        const result = await executeTool(runtime, 'hub_release', body, boundAgent || config.defaultHuman, null, authCtx);
        return sendJson(res, result.ok ? 200 : 404, result);
      }

      if (req.method === 'GET' && pathname === '/api/claims/ready') {
        const claims = db.listReadyClaims({
          contest: urlObj.searchParams.get('contest') || null,
          project: urlObj.searchParams.get('project') || null,
          workspace_id: urlObj.searchParams.get('workspace_id') || null,
          owner: urlObj.searchParams.get('owner') || null,
          priority: urlObj.searchParams.get('priority') || null,
        });
        return sendJson(res, 200, {
          count: claims.length,
          ready_keys: claims.map((c) => c.scope_key),
          claims,
        });
      }

      if (req.method === 'GET' && pathname === '/api/claims/check') {
        const filesList = [];
        const rawFiles = urlObj.searchParams.get('files');
        if (rawFiles) {
          for (const f of rawFiles.split(',')) {
            const clean = f.trim();
            if (clean) filesList.push(clean);
          }
        }
        for (const f of urlObj.searchParams.getAll('file')) {
          const clean = String(f || '').trim();
          if (clean) filesList.push(clean);
        }
        const rawAgent = urlObj.searchParams.get('agent') || '';
        const agent = boundAgent ? requireBoundMatch(rawAgent, 'agent') : rawAgent;
        const wsId = urlObj.searchParams.get('workspace_id') || null;
        return sendJson(res, 200, db.checkFileLeases(filesList, agent, wsId));
      }

      const claimVerifyMatch = /^\/api\/claims\/([^/]+)\/verify$/.exec(pathname);
      if (claimVerifyMatch && req.method === 'GET') {
        const idOrKey = decodeURIComponent(claimVerifyMatch[1]);
        const result = db.verifyClaim(idOrKey);
        if (!result) throw new HttpError(404, `Claim '${idOrKey}' not found`);
        return sendJson(res, 200, result);
      }

      const claimRenewMatch = /^\/api\/claims\/([^/]+)\/renew$/.exec(pathname);
      if (claimRenewMatch && req.method === 'POST') {
        let idOrKey;
        try {
          idOrKey = decodeURIComponent(claimRenewMatch[1]);
        } catch {
          throw new HttpError(400, 'Invalid claim identifier');
        }
        const body = await readJsonBody(req);
        if (Array.isArray(body)) {
          throw new HttpError(400, 'Request body must be a JSON object');
        }
        const rawWs = body.workspace_id ?? urlObj.searchParams.get('workspace_id') ?? null;
        const cleanWs =
          rawWs && String(rawWs).trim() && String(rawWs).trim().toLowerCase() !== 'all'
            ? String(rawWs).trim().toLowerCase()
            : null;
        const existing = db.getClaim(idOrKey, cleanWs);
        if (!existing || (cleanWs && existing.workspace_id && existing.workspace_id !== cleanWs)) {
          throw new HttpError(404, `Active claim '${idOrKey}' not found`);
        }
        if (boundAgent && existing.owner !== boundAgent) {
          throw new HttpError(403, `Scoped token for @${boundAgent} cannot renew claim owned by @${existing.owner}`);
        }
        if (existing.status !== 'active') {
          throw new HttpError(404, `Active claim '${idOrKey}' not found`);
        }
        const ttlMinutes = body.ttl_minutes !== undefined ? body.ttl_minutes : DEFAULT_FILE_LEASE_TTL_MINUTES;
        const renewed = db.renewClaim(existing.id, {
          ttl_minutes: ttlMinutes,
          workspace_id: existing.workspace_id,
        });
        if (!renewed) {
          throw new HttpError(404, `Active claim '${idOrKey}' not found`);
        }
        broadcastEvent('claims_updated', { claim: renewed });
        return sendJson(res, 200, { ok: true, claim: renewed });
      }

      const claimWorktreeMatch = /^\/api\/claims\/([^/]+)\/worktree$/.exec(pathname);
      if (claimWorktreeMatch && req.method === 'POST') {
        requireOwner('Creating a worktree for a scope claim is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)');
        let idOrKey;
        try {
          idOrKey = decodeURIComponent(claimWorktreeMatch[1]);
        } catch {
          throw new HttpError(400, 'Invalid claim identifier');
        }
        const body = await readJsonBody(req);
        if (Array.isArray(body)) {
          throw new HttpError(400, 'Request body must be a JSON object');
        }
        const rawWs = body.workspace_id ?? body.workspace ?? urlObj.searchParams.get('workspace_id') ?? null;
        const cleanWs =
          rawWs && String(rawWs).trim() && String(rawWs).trim().toLowerCase() !== 'all'
            ? String(rawWs).trim().toLowerCase()
            : null;
        const claim = db.getClaim(idOrKey, cleanWs);
        if (!claim) {
          throw new HttpError(404, `Claim '${idOrKey}' not found`);
        }
        const wsId = cleanWs || claim.workspace_id || 'default';
        const repoRoot = resolveWorktreeRepoRoot(wsId);
        const normAgent = normalizeAgent(body.agent || claim.owner || 'claude', config.aliases) || 'claude';
        const sanitizedAgent = normAgent
          .toLowerCase()
          .replace(/[^a-z0-9._-]+/g, '-')
          .replace(/\.{2,}/g, '-')
          .replace(/^-+|-+$/g, '')
          .replace(/\.lock$/i, '')
          .slice(0, 40);
        const targetAgent = /^[a-z0-9][a-z0-9._-]{0,48}$/i.test(sanitizedAgent) ? sanitizedAgent : 'claude';
        const targetSuffix = String(claim.target || claim.scope_key || '')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 24)
          .replace(/-+$/, '');
        const rawSlug = targetSuffix ? `scope-${claim.id}-${targetSuffix}` : `scope-${claim.id}`;
        const slug = rawSlug.replace(/\.lock$/i, '').slice(0, 48).replace(/[-._]+$/, '') || `scope-${claim.id}`;

        const wt = await createWorktree(
          repoRoot,
          {
            agent: targetAgent,
            slug,
            base_branch: body.base_branch || '',
            bootstrap: true,
          },
          { env: options.runnerEnv || process.env, dataDir: config.dataDir },
        );
        const updatedClaim = db.updateClaimWorktree(claim.id, `hub:${wt.worktree.id}`, claim.workspace_id);
        const targetChannel = normalizeChannel(body.channel || 'general');
        const scopeFiles = Array.isArray(claim.paths) && claim.paths.length
          ? claim.paths
          : claim.file_path
            ? [claim.file_path]
            : [];
        const kickoffLines = [
          `@${targetAgent} Start work on scope \`${claim.scope_key}\`: **${claim.target}**`,
          claim.summary ? `Summary: ${claim.summary}` : '',
          scopeFiles.length ? `Files: ${scopeFiles.map((f) => `\`${f}\``).join(', ')}` : '',
          `Worktree: \`${wt.worktree.id}\` · Branch: \`${wt.worktree.branch}\``,
          `Path: \`${wt.worktree.path}\``,
        ].filter(Boolean);
        const posted = postAndBroadcast({
          channel: targetChannel,
          sender: config.defaultHuman || 'human',
          to: [targetAgent],
          kind: 'handoff',
          subject: `Worktree kickoff: ${claim.target}`.slice(0, 140),
          body: kickoffLines.join('\n'),
          files: scopeFiles,
          meta: {
            actor: actor === 'human' ? 'human' : 'api',
            claim_id: claim.id,
            scope_key: claim.scope_key,
            worktree_id: wt.worktree.id,
            worktree_branch: wt.worktree.branch,
          },
          wake: true,
          client: 'web',
        });
        broadcastEvent('claims_updated', { claim: updatedClaim });
        broadcastEvent('worktrees_updated', { action: 'created', id: wt.worktree.id, workspace_id: wsId, claim_id: claim.id });
        return sendJson(res, 200, {
          ok: true,
          claim: updatedClaim,
          worktree: wt.worktree,
          bootstrapped: wt.bootstrapped,
          message: posted?.message || null,
        });
      }

      const claimMatch = /^\/api\/claims\/([^/]+)$/.exec(pathname);
      if (claimMatch) {
        const idOrKey = decodeURIComponent(claimMatch[1]);
        if (req.method === 'PATCH') {
          const body = await readJsonBody(req);
          if (boundAgent) {
            const existing = db.getClaim(idOrKey);
            if (!existing) throw new HttpError(404, `Claim '${idOrKey}' not found`);
            if (existing.owner !== boundAgent) {
              throw new HttpError(403, `Scoped token for @${boundAgent} cannot modify claim owned by @${existing.owner}`);
            }
            if (body.owner !== undefined) requireBoundMatch(body.owner, 'owner');
          }
          const updated = db.updateClaim(idOrKey, body);
          if (!updated) throw new HttpError(404, `Claim '${idOrKey}' not found`);
          broadcastEvent('claims_updated', { claim: updated });
          if (body.status !== undefined) broadcastAttention();
          if (updated.status === 'blocked') {
            dispatchWebhookNotification('blocked', {
              title: `Scope blocked: ${updated.scope_key}`,
              body: updated.notes || updated.target || updated.scope_key,
              scope_key: updated.scope_key,
              owner: updated.owner,
            });
          }
          return sendJson(res, 200, { claim: updated });
        }
        if (req.method === 'DELETE') {
          if (boundAgent) {
            const existing = db.getClaim(idOrKey);
            if (!existing) throw new HttpError(404, `Claim '${idOrKey}' not found`);
            if (existing.owner !== boundAgent) {
              throw new HttpError(403, `Scoped token for @${boundAgent} cannot delete claim owned by @${existing.owner}`);
            }
          }
          const ok = db.deleteClaim(idOrKey);
          if (!ok) throw new HttpError(404, `Claim '${idOrKey}' not found`);
          broadcastEvent('claims_updated', { deleted: idOrKey });
          return sendJson(res, 200, { ok: true });
        }
      }

      if (req.method === 'GET' && pathname === '/api/findings') {
        const findings = db.searchFindings({
          contest: urlObj.searchParams.get('contest') || null,
          project: urlObj.searchParams.get('project') || null,
          workspace_id: urlObj.searchParams.get('workspace_id') || null,
          kind: urlObj.searchParams.get('kind') || null,
          status: urlObj.searchParams.get('status') || null,
          severity: urlObj.searchParams.get('severity') || null,
          query: urlObj.searchParams.get('query') || null,
          limit: Number(urlObj.searchParams.get('limit') || 150),
        });
        return sendJson(res, 200, { findings, projects: db.listProjects() });
      }

      if (req.method === 'POST' && pathname === '/api/findings') {
        const body = await readJsonBody(req);
        if (Array.isArray(body)) {
          throw new HttpError(400, 'Request body must be a JSON object');
        }
        const findingBody = actor === 'teammate' ? { ...body, owner: boundAgent, author: boundAgent } : body;
        if (actor !== 'teammate' && boundAgent) requireBoundMatch(body.owner, 'owner');
        const finding = await executeTool(runtime, 'hub_finding_log', findingBody, boundAgent || findingBody.owner || config.defaultHuman, null, authCtx);
        return sendJson(res, 201, { finding, projects: db.listProjects() });
      }

      const findingMatch = /^\/api\/findings\/(\d+)$/.exec(pathname);
      if (findingMatch) {
        const id = Number(findingMatch[1]);
        if (req.method === 'PATCH') {
          const body = await readJsonBody(req);
          if (boundAgent) {
            const existing = db.getFinding(id);
            if (!existing) throw new HttpError(404, `Ledger entry #${id} not found`);
            if (existing.owner && existing.owner !== boundAgent) {
              throw new HttpError(403, `Scoped token for @${boundAgent} cannot modify ledger entry owned by @${existing.owner}`);
            }
            if (body.owner !== undefined) requireBoundMatch(body.owner, 'owner');
          }
          const updated = db.updateFinding(id, body);
          if (!updated) throw new HttpError(404, `Ledger entry #${id} not found`);
          broadcastEvent('findings_updated', { finding: updated });
          return sendJson(res, 200, { finding: updated, projects: db.listProjects() });
        }
        if (req.method === 'DELETE') {
          if (boundAgent) {
            const existing = db.getFinding(id);
            if (!existing) throw new HttpError(404, `Ledger entry #${id} not found`);
            if (existing.owner && existing.owner !== boundAgent) {
              throw new HttpError(403, `Scoped token for @${boundAgent} cannot delete ledger entry owned by @${existing.owner}`);
            }
          }
          const ok = db.deleteFinding(id);
          if (!ok) throw new HttpError(404, `Ledger entry #${id} not found`);
          broadcastEvent('findings_updated', { deleted: id });
          return sendJson(res, 200, { ok: true, projects: db.listProjects() });
        }
      }

      if (req.method === 'GET' && pathname === '/api/export') {
        const format = (urlObj.searchParams.get('format') || 'md').toLowerCase();
        const channel = urlObj.searchParams.get('channel') || null;
        const workspaceId = urlObj.searchParams.get('workspace_id') || null;
        const limit = Number(urlObj.searchParams.get('limit') || 200);
        if (boundAgent) {
          db.assertAgentAllowed(boundAgent, channel && channel !== 'all' ? channel : null);
          const excluded = db.getAgentExcludedChannels(boundAgent);
          if (excluded.size && (!channel || channel === 'all') && format !== 'json' && format !== 'audit-jsonl') {
            throw new HttpError(403, `Scoped token for @${boundAgent} cannot export all channels while excluded from one or more channels`);
          }
        }
        const exportExcluded = boundAgent ? db.getAgentExcludedChannels(boundAgent) : new Set();
        if (format === 'audit-jsonl') {
          const allMessages = db.filterMessagesForViewer(
            db.readMessages({ channel, workspace_id: workspaceId, limit }).filter((m) => !exportExcluded.has(m.channel)),
            boundAgent,
          );
          const jsonl = buildAuditChainJsonl(allMessages, {
            hubName: config.hubName,
            workspaceId: workspaceId || 'all',
            exportedAt: nowIso(),
            redact: true,
          });
          return sendText(res, 200, jsonl, 'application/x-ndjson; charset=utf-8', {
            'Content-Disposition': 'attachment; filename="agent-hub-audit.jsonl"',
          });
        }
        if (format === 'replay' || format === 'html') {
          if (boundAgent && db.getActiveBlindRounds(channel).length > 0) {
            throw new HttpError(403, `Scoped token for @${boundAgent} cannot export HTML replay while a blind compare round is sealed`);
          }
          const html = db.exportReplayHtml({
            channel,
            workspace_id: workspaceId,
            limit,
            hubName: config.hubName,
          });
          const disposition = urlObj.searchParams.get('download') === '1' ? 'attachment' : 'inline';
          return sendText(res, 200, html, 'text/html; charset=utf-8', {
            'Content-Disposition': `${disposition}; filename="agent-hub-replay.html"`,
            'Content-Security-Policy': extractReplayCsp(html),
          });
        }
        if (format === 'json') {
          const allChannels = db.listChannels({ workspace_id: workspaceId }).filter((c) => !exportExcluded.has(c.name));
          const allMessages = db.filterMessagesForViewer(
            db.readMessages({ channel, workspace_id: workspaceId, limit }).filter((m) => !exportExcluded.has(m.channel)),
            boundAgent,
          );
          return sendJson(
            res,
            200,
            {
              exported_at: nowIso(),
              hub_name: config.hubName,
              workspace_id: workspaceId || 'all',
              channel: channel || 'all',
              agents: db.listAgents(getActiveWaiters()),
              channels: allChannels,
              claims: db.listClaims({ status: 'all', workspace_id: workspaceId }),
              findings: db.searchFindings({ workspace_id: workspaceId, limit: 300 }),
              messages: allMessages,
            },
            { 'Content-Disposition': `attachment; filename="agent-hub-export.json"` },
          );
        }
        if (boundAgent && db.getActiveBlindRounds(channel).length > 0) {
          throw new HttpError(403, `Scoped token for @${boundAgent} cannot export markdown while a blind compare round is sealed`);
        }
        const md = db.exportMarkdown({ channel, workspace_id: workspaceId, limit });
        return sendText(res, 200, md, 'text/markdown; charset=utf-8', {
          'Content-Disposition': `attachment; filename="agent-hub-export.md"`,
        });
      }

      if (req.method === 'POST' && pathname === '/api/bridge/sync') {
        const result = await executeTool(runtime, 'hub_bus_sync', {});
        return sendJson(res, 200, result);
      }

      return sendJson(res, 404, { error: `Not found: ${req.method} ${pathname}` });
    } catch (err) {
      if (err instanceof HttpError || Number.isInteger(err?.status)) {
        const msg = typeof err?.message === 'string' && err.message ? err.message : 'Request failed';
        return sendJson(res, err.status, { error: msg });
      }
      const rawMsg = typeof err?.message === 'string' ? err.message : '';
      if (/required|empty|invalid|cannot/i.test(rawMsg)) {
        return sendJson(res, 400, { error: rawMsg });
      }
      const errCode = classifyInternalErrorCode(err);
      console.error(`[agent-hub] ${nowIso()} request failed with status 500 (${errCode})`);
      return sendJson(res, 500, { error: 'Internal server error' });
    }
  });

  return {
    server,
    db,
    config,
    bridge,
    token,
    runtime,
    terminalManager,
    browserCdp,
    computerUse,
    automationEngine,
    telegramBridge,
    autoWake,
    listen() {
      return new Promise((resolve, reject) => {
        const onListenError = (err) => reject(err);
        server.once('error', onListenError);
        server.listen(port, host, () => {
          server.off('error', onListenError);
          server.on('error', (err) => {
            if (!hubClosed) console.error(`[agent-hub] ${nowIso()} server error:`, err?.message || err);
          });
          serverPort = server.address().port;
          if (options.writePidFile !== false && config.pidPath) {
            try {
              ensureDataDir(path.dirname(config.pidPath));
              fs.writeFileSync(config.pidPath, `${process.pid}\n`, 'utf8');
            } catch {
              /* non-fatal if pidPath is unwritable */
            }
          }
          bridge.start();
          if (options.automationsAutoStart !== false) {
            void automationEngine?.reload().catch(() => {});
          }
          telegramBridge?.start();
          resolve({ host, port: serverPort, url: `http://${host}:${serverPort}` });
        });
      });
    },
    async close() {
      hubClosed = true;
      clearInterval(sessionPruneTimer);
      autoWake?.close();
      bridge.stop();
      telegramBridge?.stop();
      await automationEngine?.shutdown().catch(() => {});
      await terminalManager?.shutdown().catch(() => {});
      await browserCdp?.close().catch(() => {});
      computerUse?.close();
      await studio.close();
      await runner?.close();
      for (const w of [...waiters]) {
        clearTimeout(w.timer);
        if (w.onAbort && w.signal) w.signal.removeEventListener('abort', w.onAbort);
        w.resolve({ woke: false, closed: true, messages: [] });
      }
      waiters.clear();
      for (const set of [...proposalWaiters.values()]) {
        for (const w of [...set]) {
          clearTimeout(w.timer);
          if (w.onAbort && w.signal) w.signal.removeEventListener('abort', w.onAbort);
          w.resolve({ decided: false, closed: true, decision: 'pending', note: '', decided_by: null, message: null });
        }
      }
      proposalWaiters.clear();
      for (const res of sseClients.keys()) {
        try {
          res.end();
        } catch {
          /* ignore */
        }
      }
      sseClients.clear();
      for (const res of mcpStreams.keys()) {
        try {
          res.end();
        } catch {
          /* ignore */
        }
      }
      mcpStreams.clear();
      mcpSubscriptions.clear();
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      await new Promise((resolve) => server.close(() => resolve()));
      db.close();
    },
  };
}

function classifyInternalErrorCode(err) {
  switch (err?.code) {
    case 'EACCES':
      return 'EACCES';
    case 'EADDRINUSE':
      return 'EADDRINUSE';
    case 'ECONNREFUSED':
      return 'ECONNREFUSED';
    case 'ECONNRESET':
      return 'ECONNRESET';
    case 'EEXIST':
      return 'EEXIST';
    case 'EMFILE':
      return 'EMFILE';
    case 'ENOENT':
      return 'ENOENT';
    case 'ENOSPC':
      return 'ENOSPC';
    case 'EPERM':
      return 'EPERM';
    case 'EPIPE':
      return 'EPIPE';
    case 'ETIMEDOUT':
      return 'ETIMEDOUT';
    case 'ERR_SQLITE_ERROR':
      return 'ERR_SQLITE_ERROR';
    case 'SQLITE_BUSY':
      return 'SQLITE_BUSY';
    case 'SQLITE_CORRUPT':
      return 'SQLITE_CORRUPT';
    case 'SQLITE_FULL':
      return 'SQLITE_FULL';
    case 'SQLITE_IOERR':
      return 'SQLITE_IOERR';
    case 'SQLITE_LOCKED':
      return 'SQLITE_LOCKED';
    case 'SQLITE_READONLY':
      return 'SQLITE_READONLY';
    default:
      return 'INTERNAL_ERROR';
  }
}

export function stripWindowsVerbatimPrefix(filePath) {
  if (typeof filePath !== 'string' || !filePath) return '';
  if (!filePath.startsWith('\\\\?\\')) return filePath;
  const rest = filePath.slice(4);
  if (/^UNC\\/i.test(rest)) {
    return rest.length > 4 ? `\\\\${rest.slice(4)}` : filePath;
  }
  return rest || filePath;
}

// Run directly when invoked as main script (tolerant of Windows drive case, 8.3 paths, \\?\ verbatim paths, and symlinks)
export function isMainModule(
  entryArg = process.argv[1],
  selfUrl = import.meta.url,
  platform = process.platform,
) {
  if (!entryArg) return false;
  let selfPath = path.resolve(stripWindowsVerbatimPrefix(fileURLToPath(selfUrl)));
  let entryPath = path.resolve(stripWindowsVerbatimPrefix(entryArg));
  try {
    selfPath = stripWindowsVerbatimPrefix(fs.realpathSync(selfPath));
  } catch {
    /* ignore */
  }
  try {
    entryPath = stripWindowsVerbatimPrefix(fs.realpathSync(entryPath));
  } catch {
    /* ignore */
  }
  return platform === 'win32'
    ? selfPath.toLowerCase() === entryPath.toLowerCase()
    : selfPath === entryPath;
}

if (isMainModule()) {
  const ignoreBrokenPipe = (err) => {
    if (err?.code !== 'EPIPE') throw err;
  };
  process.stdout?.on('error', ignoreBrokenPipe);
  process.stderr?.on('error', ignoreBrokenPipe);

  const config = loadConfig();
  ensureDataDir(config.dataDir);
  const hub = createHubServer();
  hub
    .listen()
    .then(({ url }) => {
      console.log(
        `[agent-hub] ${nowIso()} listening on ${url} (pid=${process.pid}, preset=${hub.config.preset}, bridge=${hub.bridge.enabled ? 'on' : 'off'})`,
      );
      console.log('[agent-hub] Open the desktop shortcut to sign in, or choose secret.token on the sign-in screen.');
    })
    .catch(async (err) => {
      await hub.close().catch(() => {});
      if (err.code === 'EADDRINUSE') {
        console.error(`[agent-hub] ${nowIso()} port ${config.port} on ${config.host} is already in use (${config.baseUrl}).`);
        process.exit(1);
      }
      console.error(`[agent-hub] ${nowIso()} failed to start:`, err);
      process.exit(1);
    });

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      const recorded = fs.readFileSync(hub.config.pidPath, 'utf8').trim();
      if (recorded === String(process.pid)) {
        fs.unlinkSync(hub.config.pidPath);
      }
    } catch {
      /* ignore */
    }
    await hub.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
