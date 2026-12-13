// Child-process environment and command resolution for managed agents.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Kill a child and everything it started.
 * - Windows: `child.kill()` ends only the one process (and libuv lets grandchildren break away),
 *   so use `taskkill /T /F` for the tree.
 * - Unix: when spawned with `detached: true`, kill the whole process group (`-pid`) with SIGTERM,
 *   escalating to SIGKILL after `graceMs` if the process is still alive.
 * Errors are ignored (the process may already be gone).
 */
export function killTree(child, { graceMs = 1500 } = {}) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32' && child.pid) {
    try {
      const k = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      k.on('error', () => {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
      });
      return;
    } catch {
      /* fall through */
    }
  }
  const signalUnix = (sig) => {
    if (child.pid) {
      try {
        process.kill(-child.pid, sig);
        return;
      } catch {
        /* child may not be a process group leader; fall back to direct kill */
      }
    }
    try {
      child.kill(sig);
    } catch {
      /* ignore */
    }
  };
  signalUnix('SIGTERM');
  if (process.platform !== 'win32' && graceMs > 0) {
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        signalUnix('SIGKILL');
      }
    }, graceMs);
    timer.unref?.();
    const clear = () => clearTimeout(timer);
    child.once('exit', clear);
    child.once('close', clear);
  }
}

// When Agent Hub itself is launched from inside a Claude Code / Agent SDK host session, that host's
// session variables leak into every child. A nested `claude` then tries to use the host's auth bridge
// and fails with "Not logged in". Strip host-session variables (never user provider settings).
const HOST_SESSION_VAR_RE = /^(CLAUDECODE|CLAUDE_CODE_[A-Z0-9_]+|CLAUDE_AGENT_SDK_[A-Z0-9_]+|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_PREVIEW_[A-Z0-9_]+)$/;
const KEEP_PROVIDER_VAR_RE = /^CLAUDE_CODE_(USE_BEDROCK|USE_VERTEX|USE_FOUNDRY|SKIP_BEDROCK_AUTH|SKIP_VERTEX_AUTH|MAX_OUTPUT_TOKENS|API_KEY_HELPER_TTL_MS|GIT_BASH_PATH)$/;

export function isNestedInAgentHost(env = process.env) {
  return Boolean(env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT || env.CLAUDE_AGENT_SDK_VERSION);
}

/**
 * Build the environment for a managed agent process.
 * - copies the parent env
 * - strips host-session variables when nested inside another agent host
 * - applies `extra` (explicit values set by the runner, e.g. AGENT_HUB_* for the hub MCP bridge)
 */
export function buildChildEnv(extra = {}, baseEnv = process.env, { platform = process.platform, provider } = {}) {
  const nested = isNestedInAgentHost(baseEnv);
  const caseInsensitive = platform === 'win32';
  const out = {};
  const keyByLower = new Map();
  const removeKey = (name) => {
    if (caseInsensitive) {
      const lower = name.toLowerCase();
      const existing = keyByLower.get(lower);
      if (existing !== undefined) {
        delete out[existing];
        keyByLower.delete(lower);
      }
    }
    delete out[name];
  };
  const setKey = (name, val) => {
    if (caseInsensitive) removeKey(name);
    out[name] = val;
    if (caseInsensitive) keyByLower.set(name.toLowerCase(), name);
  };
  for (const [k, v] of Object.entries(baseEnv)) {
    if (v === undefined) continue;
    // A standalone CLI cannot use the Desktop parent's registered runtime
    // service. Keep the sandbox policy, package family and user profile intact.
    if (caseInsensitive && provider === 'codex' && k.toUpperCase() === 'CODEX_WINDOWS_REGISTERED_CORE') continue;
    if (nested && HOST_SESSION_VAR_RE.test(k) && !KEEP_PROVIDER_VAR_RE.test(k)) continue;
    // The host's base URL points at the host's private proxy, not at the user's endpoint.
    if (nested && (caseInsensitive ? k.toLowerCase() === 'anthropic_base_url' : k === 'ANTHROPIC_BASE_URL')) continue;
    setKey(k, v);
  }
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined || v === null) removeKey(k);
    else setKey(k, String(v));
  }
  // When running from a GUI desktop app (where Finder/Explorer passes a bare PATH), ensure existing
  // standard CLI/node directories are appended to child PATH so `#!/usr/bin/env node` shims succeed.
  if (baseEnv === process.env && !Object.keys(extra).some((k) => k.toLowerCase() === 'path')) {
    const augmented = augmentChildPath(out, {
      platform,
      extraDirs: getStandardCliDirs({ env: out, platform }),
    });
    if (augmented) {
      const pathKey = caseInsensitive ? keyByLower.get('path') || 'PATH' : 'PATH';
      setKey(pathKey, augmented);
    }
  }
  return out;
}

function readEnvPath(env = process.env) {
  if (!env || typeof env !== 'object') return '';
  if (env.PATH) return String(env.PATH);
  if (env.Path) return String(env.Path);
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === 'path' && v) return String(v);
  }
  return '';
}

function readEnvInsensitive(env, key) {
  if (!env || typeof env !== 'object') return '';
  if (env[key]) return String(env[key]);
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === lower && v) return String(v);
  }
  return '';
}

function collectVersionedNvmBinDirs(nvmVersionsDir) {
  try {
    const entries = fs.readdirSync(nvmVersionsDir, { withFileTypes: true });
    const parsed = [];
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(ent.name);
      if (!m) continue;
      parsed.push({
        major: Number(m[1]),
        minor: Number(m[2]),
        patch: Number(m[3]),
        dir: path.join(nvmVersionsDir, ent.name, 'bin'),
      });
    }
    parsed.sort((a, b) => (b.major - a.major) || (b.minor - a.minor) || (b.patch - a.patch));
    return parsed.slice(0, 4).map((p) => p.dir);
  } catch {
    return [];
  }
}

/**
 * Standard per-OS CLI/package-manager directories that GUI-launched desktop apps
 * (macOS Finder .dmg, Linux .AppImage, Windows .exe) frequently omit from PATH.
 */
export function getStandardCliDirs({ env = process.env, platform = process.platform } = {}) {
  const dirs = [];
  const seen = new Set();
  const push = (d) => {
    const clean = String(d || '').trim().replace(/^"|"$/g, '');
    if (!clean) return;
    const key = platform === 'win32' ? clean.toLowerCase() : clean;
    if (seen.has(key)) return;
    seen.add(key);
    dirs.push(clean);
  };

  const isHostEnv = env === process.env;
  const home =
    readEnvInsensitive(env, platform === 'win32' ? 'USERPROFILE' : 'HOME') ||
    readEnvInsensitive(env, 'HOME') ||
    (isHostEnv ? process.env.HOME || process.env.USERPROFILE || '' : '');

  if (isHostEnv && process.execPath) {
    push(path.dirname(process.execPath));
  }

  if (platform === 'win32') {
    const appData = readEnvInsensitive(env, 'APPDATA');
    const localAppData = readEnvInsensitive(env, 'LOCALAPPDATA');
    const nvmSymlink = readEnvInsensitive(env, 'NVM_SYMLINK');
    if (appData) push(path.join(appData, 'npm'));
    if (localAppData) {
      push(path.join(localAppData, 'Programs', 'OpenAI', 'Codex', 'bin'));
      push(path.join(localAppData, 'pnpm'));
      push(path.join(localAppData, 'Programs', 'nodejs'));
    }
    if (nvmSymlink) push(nvmSymlink);
    if (home) {
      push(path.join(home, '.local', 'bin'));
      push(path.join(home, '.bun', 'bin'));
      push(path.join(home, '.volta', 'bin'));
      push(path.join(home, '.cargo', 'bin'));
      push(path.join(home, 'scoop', 'shims'));
      push(path.join(home, '.npm-global', 'bin'));
    }
    if (isHostEnv) push('C:\\Program Files\\nodejs');
  } else {
    if (isHostEnv || home) {
      if (platform === 'darwin') {
        push('/opt/homebrew/bin');
        push('/opt/homebrew/sbin');
        push('/Applications/Codex.app/Contents/Resources/bin');
      }
      push('/usr/local/bin');
    }
    if (home) {
      push(path.join(home, '.local', 'bin'));
      push(path.join(home, '.npm-global', 'bin'));
      push(path.join(home, '.npm', 'bin'));
      push(path.join(home, '.volta', 'bin'));
      push(path.join(home, '.bun', 'bin'));
      push(path.join(home, '.cargo', 'bin'));
      push(path.join(home, '.asdf', 'shims'));
      push(path.join(home, '.mise', 'shims'));
      if (platform === 'darwin') {
        push(path.join(home, 'Library', 'pnpm'));
      } else {
        push(path.join(home, '.local', 'share', 'pnpm'));
      }
      for (const nvmBin of collectVersionedNvmBinDirs(path.join(home, '.nvm', 'versions', 'node'))) {
        push(nvmBin);
      }
    }
  }
  return dirs;
}

/**
 * Ensure child processes launched from GUI desktop apps inherit node & standard CLI dirs in PATH
 * so `#!/usr/bin/env node` shims (e.g. codex, claude, gemini) work even when Finder strips PATH.
 */
export function augmentChildPath(envObj, { platform = process.platform, extraDirs = [] } = {}) {
  const delim = platform === 'win32' ? ';' : ':';
  const currentRaw = readEnvPath(envObj);
  const existing = currentRaw
    .split(delim)
    .map((d) => d.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);
  const seen = new Set(existing.map((d) => (platform === 'win32' ? d.toLowerCase() : d)));
  const merged = [...existing];
  for (const rawDir of extraDirs) {
    const clean = String(rawDir || '').trim().replace(/^"|"$/g, '');
    if (!clean) continue;
    const key = platform === 'win32' ? clean.toLowerCase() : clean;
    if (seen.has(key)) continue;
    try {
      if (!fs.statSync(clean).isDirectory()) continue;
    } catch {
      continue;
    }
    seen.add(key);
    merged.push(clean);
  }
  return merged.join(delim);
}

function isPeExecutable(file) {
  try {
    const buf = fs.readFileSync(file);
    return buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a; // "MZ"
  } catch {
    return false;
  }
}

function hasNodeShebang(file) {
  try {
    const buf = fs.readFileSync(file);
    const firstLine = buf.subarray(0, 128).toString('utf8').split(/\r?\n/, 1)[0] || '';
    return /^#!.*\bnode(?:\.exe)?\b/i.test(firstLine);
  } catch {
    return false;
  }
}

/**
 * Resolve a bare command name to an executable that `child_process.spawn` can run without a shell.
 * On Windows, npm installs `.cmd` shims, which cannot be spawned without `shell: true` (unsafe with
 * user text). We prefer `.exe`, and for `.cmd`/`.bat` shims we resolve the underlying `node script.js`.
 * Returns { file, prefixArgs } or null when not found.
 */
export function resolveCommand(name, { env = process.env, platform = process.platform, includeStandardDirs = true } = {}) {
  if (!name) return null;
  if (path.isAbsolute(name) || name.includes('/') || name.includes('\\')) {
    const probeExts = platform === 'win32' && !path.extname(name) ? ['', '.exe', '.com', '.cmd', '.bat'] : [''];
    for (const ext of probeExts) {
      const candidate = name + ext;
      const resolved = resolveWindowsShim(candidate, platform);
      if (resolved) return resolved;
    }
    return null;
  }
  const delim = platform === 'win32' ? ';' : ':';
  const rawPathDirs = readEnvPath(env)
    .split(delim)
    .map((d) => d.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);
  const dirs = [];
  const seen = new Set();
  const pushDir = (d) => {
    const key = platform === 'win32' ? d.toLowerCase() : d;
    if (!d || seen.has(key)) return;
    seen.add(key);
    dirs.push(d);
  };
  for (const d of rawPathDirs) pushDir(d);
  if (includeStandardDirs) {
    for (const d of getStandardCliDirs({ env, platform })) pushDir(d);
  }
  const hasExt = Boolean(path.extname(name));
  const exts = platform === 'win32' ? (hasExt ? [''] : ['.exe', '.com', '.cmd', '.bat']) : [''];
  // Dir-outer, ext-inner so earlier PATH directories win just like OS PATH resolution
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext);
      const resolved = resolveWindowsShim(candidate, platform);
      if (resolved) return resolved;
    }
  }
  return null;
}

function isRegularFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function resolveWindowsShim(file, platform) {
  if (platform !== 'win32') return isRegularFile(file) ? { file, prefixArgs: [] } : null;
  if (/\.(?:exe|com)$/i.test(file)) return isRegularFile(file) ? { file, prefixArgs: [] } : null;
  if (!/\.(?:cmd|bat)$/i.test(file)) {
    // Reject extensionless POSIX shell shims (e.g. npm's #!/bin/sh) on win32; only accept real PE binaries
    return isPeExecutable(file) ? { file, prefixArgs: [] } : null;
  }
  // Supports both npm-style "%dp0%\node_modules\..." AND standard batch "%~dp0\..." / "%~dp0..."
  // (pnpm, yarn, custom shims) for both JS scripts, extensionless node scripts, and native .exe wrappers.
  try {
    const text = fs.readFileSync(file, 'utf8');
    const dir = path.dirname(file);
    const jsPatterns = [
      /"%(?:~dp0%?|dp0%)[\\/]?([^"]+?\.(?:m?js|cjs))"/i,
      /(?:^|\s)%(?:~dp0%?|dp0%)[\\/]?([^\s"]+?\.(?:m?js|cjs))(?:\s|$)/i,
    ];
    for (const re of jsPatterns) {
      const m = re.exec(text);
      if (m) {
        const script = path.resolve(dir, m[1].replace(/\\/g, path.sep));
        if (isRegularFile(script)) return { file: process.execPath, prefixArgs: [script] };
      }
    }
    const exePatterns = [
      /"%(?:~dp0%?|dp0%)[\\/]?([^"]+?\.exe)"/i,
      /(?:^|\s)%(?:~dp0%?|dp0%)[\\/]?([^\s"]+?\.exe)(?:\s|$)/i,
    ];
    for (const re of exePatterns) {
      const mExe = re.exec(text);
      if (mExe) {
        const exe = path.resolve(dir, mExe[1].replace(/\\/g, path.sep));
        if (isRegularFile(exe)) return { file: exe, prefixArgs: [] };
      }
    }
    // Also handle extensionless Node CLI bin targets referenced via %dp0% / %~dp0 (e.g. node "%dp0%\node_modules\pkg\bin\cli")
    const genericPatterns = [
      /"%(?:~dp0%?|dp0%)[\\/]?([^"]+)"/gi,
      /(?:^|\s)%(?:~dp0%?|dp0%)[\\/]?([^\s"]+)(?:\s|$)/gi,
    ];
    for (const re of genericPatterns) {
      let mAny;
      while ((mAny = re.exec(text)) !== null) {
        const rel = mAny[1].replace(/\\/g, path.sep).replace(/["']+$/g, '');
        if (!rel || /\.(?:cmd|bat|exe|com|ps1)$/i.test(rel)) continue;
        const candidate = path.resolve(dir, rel);
        if (hasNodeShebang(candidate)) {
          return { file: process.execPath, prefixArgs: [candidate] };
        }
      }
    }
  } catch {
    /* fall through */
  }
  return null; // refuse to run arbitrary .cmd/.bat through a shell
}

/** Resolve the command for an agent config: explicit `command` array/string wins over provider default. */
export function resolveAgentCommand(config, providerCommand, opts = {}) {
  if (Array.isArray(config.command) && config.command.length) {
    const [first, ...rest] = config.command;
    const base = resolveCommand(first, opts);
    if (!base) return null;
    return { file: base.file, prefixArgs: [...base.prefixArgs, ...rest] };
  }
  return providerCommand ? resolveCommand(providerCommand, opts) : null;
}
